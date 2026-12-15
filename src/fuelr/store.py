"""What fuelr saves on this Mac: a SQLite database, and secrets in the Keychain."""

import json
import sqlite3
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import keyring

from fuelr import feedr, picker

DB_PATH = Path.home() / "Library" / "Application Support" / "fuelr" / "fuelr.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  user_id  TEXT PRIMARY KEY    -- Feedr user id
);

-- A row of `lunch_proposals` saves the day of the lunch in two forms, `date`
-- and `feedr_date`.
--
-- `date` is the delivery day, which is the day that `propose` prints for the
-- lunch. `approve` reads `date` to find the lunch for a day number that the
-- user types, e.g. the 14 in `fuelr approve 14`, and to name the lunch in the
-- output of `approve`, e.g. "Mon 14 Dec". With the saved `date`, `approve` can
-- also name a lunch whose day Feedr no longer lists, for which `approve` reads
-- no menu.
--
-- `feedr_date` is the name that Feedr gives to the day, e.g.
-- "2026-12-14T00:00:00.000Z". `approve` finds the day in Feedr's list of lunch
-- days by `feedr_date`, because the requests to Feedr for the menu of the day
-- and for the order are built from the name that Feedr gives to the day.
-- `propose` keeps an ordered lunch for as long as `feedr_date` is the name of
-- a day that has an order on Feedr.
--
-- Neither form is worked out from the other, because that would assume how
-- Feedr builds the name of a day. In the browser recording, the name of every
-- day is midnight UTC on the delivery day. The browser recording is from
-- December and from an office in the timezone Europe/London, so the browser
-- recording does not show how Feedr names a day during British Summer Time or
-- for an office in another timezone.
--
-- `picks` is the lunch that the picker made, and `overrides` holds the changes
-- that the user asked for to the lunch of the day through `ask`. The two are
-- saved apart, because `propose` makes the lunch of the day again on every
-- run, e.g. in the daily scheduled job. `propose` makes the new lunch from the
-- menu with the saved changes, so a change that the user asked for stays.
CREATE TABLE IF NOT EXISTS lunch_proposals (
  user_id       TEXT NOT NULL,       -- Feedr user id
  date          TEXT NOT NULL,       -- delivery day, e.g. 2026-12-14
  feedr_date    TEXT NOT NULL,       -- the day as Feedr names it
  status        TEXT NOT NULL CHECK (status IN ('proposed', 'ordered')),
  credit_pence  INTEGER NOT NULL,    -- the credit that Feedr reported for the day
  picks         TEXT NOT NULL,       -- JSON list of the proposed items
  overrides     TEXT,                -- JSON object; NULL means no change
  PRIMARY KEY (user_id, date)
);

-- A row of `items` saves the LLM's judgement of one side that `propose` has
-- found on a menu: whether a person eats the side on its own, e.g. fries or a
-- dessert, or eats the side only with other food, e.g. a sauce, a dip, a
-- dressing, a garnish, or a side of plain rice. `propose` asks the LLM to judge
-- a side only once and uses the saved judgement for every later menu that lists
-- the side. The judgement does not depend on the user, so the table has no user
-- id.
--
-- `name` is saved because Feedr's id for the side does not tell a person who
-- reads the database which side a judgement is for.
CREATE TABLE IF NOT EXISTS items (
  core_id              TEXT PRIMARY KEY,   -- Feedr's id for the side, liveMenuItem._id
  name                 TEXT NOT NULL,      -- the side's name when the LLM judged it
  is_eaten_on_its_own  INTEGER NOT NULL CHECK (is_eaten_on_its_own IN (0, 1))
);
"""

_KEYCHAIN_SERVICE_NAME = "fuelr"
_REFRESH_TOKEN_ACCOUNT_NAME = "feedr-refresh-token"
_OPENAI_API_KEY_ACCOUNT_NAME = "openai-api-key"


@dataclass(frozen=True)
class SavedOptionChoice:
    """One option choice for an item of a saved lunch proposal."""

    # The id of the option group and the id of the choice. `approve` finds the
    # option choice among the option choices that Feedr offers by the two ids.
    group_id: str
    choice_id: str
    group_name: str
    name: str
    price_pence: int


@dataclass(frozen=True)
class SavedPick:
    """One item of a saved lunch proposal."""

    item_id: str
    name: str
    vendor_name: str
    # The price of one of the item without the option choices.
    price_pence: int
    option_choices: list[SavedOptionChoice]
    # How many of the item the lunch has, e.g. 2 for two of the same drink.
    quantity: int


@dataclass(frozen=True)
class SavedLunchProposal:
    """A lunch proposal that `propose` or `ask` saved."""

    day: date
    # The day as Feedr names it, e.g. "2026-12-14T00:00:00.000Z".
    feedr_date: str
    # Whether `approve` has ordered the lunch.
    is_ordered: bool
    # The list is empty when the lunch has no main.
    picks: list[SavedPick]
    overrides: picker.LunchOverrides


@dataclass(frozen=True)
class SideJudgement:
    """The LLM's judgement of whether a person eats a side on its own."""

    # Feedr's id for the side, which is the same on every menu that lists the
    # side.
    core_id: str
    name: str
    is_eaten_on_its_own: bool


def connect() -> sqlite3.Connection:
    """Opens the database, creating it on first use."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.executescript(_SCHEMA)
    return db


def save_lunch_proposals(
    db: sqlite3.Connection,
    user_id: str,
    lunch_proposals: list[picker.LunchProposal],
    lunch_days_with_order: list[feedr.LunchDay],
) -> None:
    """Saves the lunch proposals of one run of `propose`.

    The lunch proposals replace every lunch proposal that an earlier run saved
    for the user and that `approve` has not ordered. An earlier lunch proposal
    can be out of date, for example because the user has since ordered the
    lunch of the day on Feedr's website.

    A lunch proposal with no picks is saved too. `ask` finds the days that the
    user can ask about among the saved lunch proposals, and the changes that
    the user asks for to a day with no lunch, e.g. a main that the user picks
    from the menu, have to stay for the next run of `propose`.

    A lunch that `approve` ordered stays saved for as long as Feedr has an order
    for the day. `propose` makes no lunch proposal for a day that has an order,
    so without the saved lunch fuelr would no longer know which lunch fuelr
    ordered for the day. The ordered lunch of any other day is removed, because
    the day has passed or the user has cancelled the order on Feedr's website.
    """
    feedr_dates_with_order = [lunch_day.date for lunch_day in lunch_days_with_order]
    # The statement names each day that has an order with one "?". When no day
    # has an order, the list after IN is empty. SQLite accepts an empty list
    # after IN, and no row matches an empty list, so the statement then deletes
    # every row of the user.
    placeholders = ", ".join("?" for _ in feedr_dates_with_order)
    with db:
        db.execute(
            "DELETE FROM lunch_proposals WHERE user_id = ?"
            f" AND NOT (status = 'ordered' AND feedr_date IN ({placeholders}))",
            (user_id, *feedr_dates_with_order),
        )
        db.executemany(
            _INSERT_LUNCH_PROPOSAL,
            [
                _to_saved_lunch_proposal(user_id, lunch_proposal)
                for lunch_proposal in lunch_proposals
            ],
        )


def save_lunch_proposal(
    db: sqlite3.Connection, user_id: str, lunch_proposal: picker.LunchProposal
) -> None:
    """Saves the lunch proposal that `ask` made for one day.

    The lunch proposal replaces the earlier lunch proposal of the day.
    """
    with db:
        db.execute(
            _INSERT_LUNCH_PROPOSAL, _to_saved_lunch_proposal(user_id, lunch_proposal)
        )


def load_lunch_proposals(
    db: sqlite3.Connection, user_id: str
) -> list[SavedLunchProposal]:
    """Reads the user's saved lunch proposals, in the order of the days."""
    return [
        SavedLunchProposal(
            day=date.fromisoformat(day),
            feedr_date=feedr_date,
            is_ordered=status == "ordered",
            picks=[_read_saved_pick(pick) for pick in json.loads(picks)],
            overrides=_read_overrides(overrides),
        )
        for day, feedr_date, status, picks, overrides in db.execute(
            "SELECT date, feedr_date, status, picks, overrides FROM lunch_proposals"
            " WHERE user_id = ? ORDER BY date",
            (user_id,),
        )
    ]


def mark_lunch_proposal_as_ordered(
    db: sqlite3.Connection, user_id: str, day: date
) -> None:
    """Records that Feedr has placed the order for the lunch proposal of a day."""
    with db:
        db.execute(
            "UPDATE lunch_proposals SET status = 'ordered'"
            " WHERE user_id = ? AND date = ?",
            (user_id, day.isoformat()),
        )


def load_side_judgements(db: sqlite3.Connection) -> dict[str, bool]:
    """Reads every saved judgement of a side.

    Returns whether each side is eaten on its own, by Feedr's id for the side.
    """
    return {
        core_id: bool(is_eaten_on_its_own)
        for core_id, is_eaten_on_its_own in db.execute(
            "SELECT core_id, is_eaten_on_its_own FROM items"
        )
    }


def save_side_judgements(
    db: sqlite3.Connection, side_judgements: list[SideJudgement]
) -> None:
    """Saves the LLM's judgements of sides."""
    with db:
        db.executemany(
            "INSERT INTO items (core_id, name, is_eaten_on_its_own) VALUES (?, ?, ?)",
            [
                (
                    side_judgement.core_id,
                    side_judgement.name,
                    side_judgement.is_eaten_on_its_own,
                )
                for side_judgement in side_judgements
            ],
        )


# The statement that saves a lunch proposal. A lunch proposal replaces the
# earlier lunch proposal of the same day, so that `ask` can save a changed
# lunch with the same statement as `propose`.
_INSERT_LUNCH_PROPOSAL = (
    "INSERT OR REPLACE INTO lunch_proposals"
    " (user_id, date, feedr_date, status, credit_pence, picks, overrides)"
    " VALUES (?, ?, ?, 'proposed', ?, ?, ?)"
)


def _to_saved_lunch_proposal(
    user_id: str, lunch_proposal: picker.LunchProposal
) -> tuple[str, str, str, int, str, str | None]:
    overrides = lunch_proposal.overrides
    return (
        user_id,
        lunch_proposal.day.isoformat(),
        lunch_proposal.lunch_day.date,
        lunch_proposal.credit_pence,
        # `ensure_ascii=False` keeps a name such as "Jalapeño wrap" readable in
        # the database.
        json.dumps(
            [_to_saved_pick(pick) for pick in lunch_proposal.picks],
            ensure_ascii=False,
        ),
        None
        if overrides == picker.LunchOverrides()
        else json.dumps(
            {
                "included_items": [
                    {
                        "item_id": included_item.item_id,
                        "name": included_item.name,
                        "quantity": included_item.quantity,
                        "option_groups": [
                            {
                                "group_id": option_group.group_id,
                                "group_name": option_group.group_name,
                                "choices": [
                                    {"choice_id": choice.choice_id, "name": choice.name}
                                    for choice in option_group.choices
                                ],
                            }
                            for option_group in included_item.option_groups
                        ],
                    }
                    for included_item in overrides.included_items
                ],
                "left_out_items": [
                    {"item_id": left_out_item.item_id, "name": left_out_item.name}
                    for left_out_item in overrides.left_out_items
                ],
                "number_of_sides": overrides.number_of_sides,
                "number_of_drinks": overrides.number_of_drinks,
            },
            ensure_ascii=False,
        ),
    )


def _to_saved_pick(pick: feedr.OrderItem) -> dict:
    return {
        "item_id": pick.item.item_id,
        "name": pick.item.name,
        "vendor_name": pick.item.vendor_name,
        "price_pence": pick.item.price_pence,
        "option_choices": [
            {
                "group_id": choice.group_id,
                "choice_id": choice.choice_id,
                "group_name": choice.group_name,
                "name": choice.name,
                "price_pence": choice.price_pence,
            }
            for choice in pick.option_choices
        ],
        "quantity": pick.quantity,
    }


def _read_saved_pick(pick: dict) -> SavedPick:
    return SavedPick(
        item_id=pick["item_id"],
        name=pick["name"],
        vendor_name=pick["vendor_name"],
        price_pence=pick["price_pence"],
        option_choices=[
            SavedOptionChoice(**option_choice)
            for option_choice in pick["option_choices"]
        ],
        quantity=pick["quantity"],
    )


def _read_overrides(overrides: str | None) -> picker.LunchOverrides:
    if overrides is None:
        return picker.LunchOverrides()
    saved = json.loads(overrides)
    return picker.LunchOverrides(
        included_items=tuple(
            picker.IncludedItem(
                item_id=included_item["item_id"],
                name=included_item["name"],
                quantity=included_item["quantity"],
                option_groups=tuple(
                    picker.ChosenOptionGroup(
                        group_id=option_group["group_id"],
                        group_name=option_group["group_name"],
                        choices=tuple(
                            picker.ChosenChoice(**choice)
                            for choice in option_group["choices"]
                        ),
                    )
                    for option_group in included_item["option_groups"]
                ),
            )
            for included_item in saved["included_items"]
        ),
        left_out_items=tuple(
            picker.LeftOutItem(**left_out_item)
            for left_out_item in saved["left_out_items"]
        ),
        number_of_sides=saved["number_of_sides"],
        number_of_drinks=saved["number_of_drinks"],
    )


def save_refresh_token(token: str) -> None:
    """Saves the Feedr refresh token in the Keychain, replacing any earlier one."""
    keyring.set_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME, token)


def load_refresh_token() -> str | None:
    """Reads the Feedr refresh token from the Keychain.

    Returns None when no refresh token is saved.
    """
    return keyring.get_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME)


def load_openai_api_key() -> str | None:
    """Reads the OpenAI API key from the Keychain.

    Returns None when no OpenAI API key is saved. fuelr never writes the OpenAI
    API key. The operator saves the key with the command in the README's
    install steps.
    """
    return keyring.get_password(_KEYCHAIN_SERVICE_NAME, _OPENAI_API_KEY_ACCOUNT_NAME)
