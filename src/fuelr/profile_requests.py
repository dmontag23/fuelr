"""Recognise requests about the user's Feedr settings before asking OpenAI."""

import re
from dataclasses import dataclass
from typing import Literal

from fuelr import feedr


@dataclass(frozen=True)
class Request:
    """A request to see or edit the profile, or a change to preview."""

    action: Literal["show", "list", "edit", "change", "clarify"]
    add_allergens: frozenset[str] = frozenset()
    remove_allergens: frozenset[str] = frozenset()
    add_labels: frozenset[str] = frozenset()
    remove_labels: frozenset[str] = frozenset()


# Use the names a user sees on Feedr. In particular, the flag called
# "nuts" means tree nuts, so "nuts" alone cannot select the right flags.
_ALLERGENS = {name: key for key, name in feedr.ALLERGEN_NAMES_IN_WEB_APP.items()} | {
    "egg": "eggs",
    "peanut": "peanuts",
    "tree nut": "nuts",
    "soy": "soybeans",
    "soya": "soybeans",
    "sulfites": "sulphur",
}
_LABELS = {
    name.casefold(): label for label, name in feedr.DIETARY_NAMES_IN_WEB_APP.items()
}
_SETTINGS = r"(?:allergies|allergens|dietary preferences|dietary restrictions)"
_PROFILE = rf"(?:feedr profile|(?:feedr )?{_SETTINGS})"


def _parse_change(names: str, *, allergies: bool, remove: bool) -> Request:
    """Require every name in a request to match a setting of the same kind."""
    settings = _ALLERGENS if allergies else _LABELS
    parts = re.split(r", (?:and )?| and ", names)
    if any(name not in settings for name in parts):
        return Request("clarify")
    selected = frozenset(settings[name] for name in parts)
    if allergies:
        if remove:
            return Request("change", remove_allergens=selected)
        return Request("change", add_allergens=selected)
    if remove:
        return Request("change", remove_labels=selected)
    return Request("change", add_labels=selected)


def parse_request(message: str) -> Request | None:
    """Handle explicit Feedr settings locally. Leave other requests to `ask`."""
    text = " ".join(message.casefold().replace("’", "'").split()).rstrip(".!")
    text = text.removeprefix("please ").removesuffix(" please")
    if re.fullmatch(
        rf"(?:what|which) {_SETTINGS} "
        r"(?:can i set(?: on feedr)?|does feedr support)\??",
        text,
    ):
        return Request("list")
    if re.fullmatch(
        rf"(?:show(?: me)?|list|view|what are|what is|what's) my {_PROFILE}\??", text
    ):
        return Request("show")
    if re.fullmatch(rf"(?:edit|manage|change|update) my {_PROFILE}", text):
        return Request("edit")

    if match := re.fullmatch(
        rf"(add|remove) (.+) (to|from) (?:my )?(?:feedr )?({_SETTINGS})", text
    ):
        verb, names, preposition, setting = match.groups()
        if (verb == "remove") != (preposition == "from"):
            return Request("clarify")
        return _parse_change(
            names, allergies=setting.startswith("allerg"), remove=verb == "remove"
        )
    if match := re.fullmatch(r"(?:i'm|i am) (now |no longer )?allergic to (.+)", text):
        return _parse_change(match[2], allergies=True, remove=match[1] == "no longer ")
    if match := re.fullmatch(r"i have (?:an allergy|allergies) to (.+)", text):
        return _parse_change(match[1], allergies=True, remove=False)
    if match := re.fullmatch(r"(i have|add|remove) (?:(?:an?|my) )?(.+) allergy", text):
        return _parse_change(match[2], allergies=True, remove=match[1] == "remove")
    if match := re.fullmatch(
        r"((?:i'm|i am)(?: now| no longer)?|turn on|turn off|enable|disable) "
        r"(?:a )?(.+?)(?: now)?(?: on feedr)?",
        text,
    ):
        verb, names = match.groups()
        first = re.split(r"[,.;?]| and | or | but ", names, maxsplit=1)[0]
        if first in _LABELS:
            return _parse_change(
                names,
                allergies=False,
                remove=verb.endswith("no longer") or verb in ("turn off", "disable"),
            )

    # Keep uncertain personal disclosures local, including mixed requests.
    # A menu question about vegan dishes or allergens still goes to `ask`.
    if re.search(
        r"\b(?:allergic|allergy|allergies|intolerant|intolerances?)\b"
        rf"|\b(?:my {_PROFILE}|feedr {_SETTINGS})\b"
        r"|\bmy dietary (?:preference|restriction)\b",
        text,
    ):
        return Request("clarify")
    return None
