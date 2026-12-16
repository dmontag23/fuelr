"""The `fuelr` command."""

import argparse
import getpass
import os
import shutil
import sys
import textwrap
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date

import httpx
import keyring.errors

from fuelr import core, feedr, llm, picker, profile_requests, store
from fuelr.goals import Goal
from fuelr.nutrition import Nutrition

# The codes that a terminal reads as text styles.
_BOLD = "1"
_BOLD_GREEN = "1;32"
_GREEN = "32"
_YELLOW = "33"
_CYAN = "36"

# The width of the longest price that fits in the price column, "£999.99".
_PRICE_COLUMN_WIDTH = 7


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="fuelr",
        description="Picks and orders your weekly Feedr lunches.",
    )
    commands = parser.add_subparsers(dest="command", required=True, metavar="command")
    commands.add_parser("login", help="sign in to Feedr").set_defaults(run=login)
    commands.add_parser(
        "propose", help="propose a lunch for each day that is open for ordering"
    ).set_defaults(run=propose)
    ask_parser = commands.add_parser(
        "ask", help="ask about a menu, change a lunch, or view or update your profile"
    )
    ask_parser.add_argument(
        "message",
        nargs="+",
        help=(
            'your message, for example "swap the main for the beef on Tuesday", '
            '"show the full menu for Thursday", "show my profile", '
            '"edit my Feedr profile", '
            '"I don\'t eat pork", "maximize protein on Friday", '
            'or "I aim for 150 g of protein a day"'
        ),
    )
    ask_parser.set_defaults(run=ask)
    approve_parser = commands.add_parser("approve", help="order the proposed lunches")
    approve_parser.add_argument(
        "days_of_month",
        metavar="day",
        nargs="*",
        type=int,
        help=(
            "the day of the month of a lunch to order, for example 17; "
            "with no day, fuelr orders every proposed lunch"
        ),
    )
    approve_parser.set_defaults(run=approve)
    # Apart from the command and the function that runs the command, what the
    # parser returns are the arguments of the command.
    arguments = vars(parser.parse_args(argv))
    del arguments["command"]
    run = arguments.pop("run")
    try:
        with store.lunch_session():
            run(**arguments)
    except store.DailyCheckInProgress:
        print(
            "The daily check is updating your lunches. "
            "Run `fuelr propose` in a minute to review them.",
            file=sys.stderr,
        )
        return 1
    except core.NoLunchProposalForDay as error:
        print(
            "fuelr has no lunch proposal to approve for day "
            f"{error.day_of_month} of the month. "
            "Run `fuelr propose` to see the lunch proposals.",
            file=sys.stderr,
        )
        return 1
    except core.ProfileChanged:
        print(
            "Your profile changed while you were deciding. "
            "Ask again to review the new profile.",
            file=sys.stderr,
        )
        return 1
    # A request to Feedr's API can fail once and then work when fuelr sends the
    # same request again, e.g. a request that failed with "HTTP fetch failed
    # from 'menu-manager': 502: Bad Gateway". Tell the user to try again,
    # because sending the request again is the only thing that the user can do
    # about the error.
    except feedr.RequestFailed as error:
        print(f"{error} Try again in a minute.", file=sys.stderr)
        return 1
    except (feedr.FeedrError, llm.LLMError) as error:
        print(error, file=sys.stderr)
        return 1
    except httpx.HTTPError:
        print(
            "Could not reach Feedr. Check your connection and try again.",
            file=sys.stderr,
        )
        return 1
    except keyring.errors.KeyringError:
        print(
            "fuelr could not use the macOS Keychain. "
            "If macOS asks whether Python can use the item, choose Always Allow.",
            file=sys.stderr,
        )
        return 1
    except KeyboardInterrupt:
        print(file=sys.stderr)
        return 130
    return 0


def login() -> None:
    """Signs in to Feedr and saves the session, so later commands need no password."""
    email = input("Feedr email: ").strip()
    password = getpass.getpass("Feedr password: ")
    with feedr.client() as http:
        refresh_token = feedr.sign_in(http, email, password)
        # Every later command starts by renewing the session. Renew the session
        # here as well to ensure this process works. This ensures any renewal
        # failure is reported now and not discovered by e.g. the daily scheduled job,
        # which runs without user interaction, making failures potentially
        # harder to notice.
        try:
            session = feedr.renew_session(http, refresh_token)
            me = feedr.me(http, session)
        except feedr.SignInRequired as error:
            raise feedr.FeedrError(
                "Feedr accepted your password but then refused the session "
                f"({error.reason}), so fuelr cannot stay signed in."
            ) from error
    store.save_refresh_token(session.refresh_token)
    print(f"Signed in as {me.first_name} at {me.account_name}.")


def propose() -> None:
    """Proposes a lunch for each open lunch day and prints the lunch proposals.

    Also prints each day whose order has items that fuelr did not order and that
    the user has not answered about, with the items.
    """
    lunch_proposals = core.propose_lunches()
    if not lunch_proposals:
        print(
            "There is nothing to propose. No lunch day is open for ordering, "
            "or every open lunch day already has an order."
        )
        return
    print(
        "\n\n".join(
            _describe_lunch_proposal(lunch_proposal)
            if isinstance(lunch_proposal, picker.LunchProposal)
            else _describe_items_not_ordered_by_fuelr(lunch_proposal)
            for lunch_proposal in lunch_proposals
        )
    )


def ask(message: list[str]) -> None:
    """Answers a message about a day's lunch, the user's profile, or both."""
    # The words of a message that the user typed without quotes reach fuelr as
    # separate arguments, e.g. `fuelr ask no drink on Tuesday`.
    text = " ".join(message)
    reply = core.respond_to_message(text)
    if reply.feedr_request is not None:
        _answer_feedr_request(reply.feedr_request, reply.feedr_profile)
        return
    # A change to one lunch takes effect even when the user decides against
    # saving a change to the profile in the same message.
    _show_reply_about_day(text, reply.day_reply)

    parts = []
    if reply.use_feedr_profile:
        parts.append(_CLARIFY_FEEDR_SETTINGS)
    if reply.profile is not None:
        parts.append(_describe_profile("Your saved fuelr profile", reply.profile))
    change = reply.profile_change
    if change is not None:
        parts.append(
            _describe_profile("Your fuelr profile after this change", change.after)
        )
    if not parts:
        if reply.day_reply is None:
            print(
                "fuelr could not find a lunch request or a profile change. "
                "Ask about a day's lunch, ask to see your profile, or tell fuelr "
                "which foods or drinks you avoid. For calories, protein, carbs, "
                "and fat, you can set a daily target or ask for more or less. "
                "fuelr does not support hard limits."
            )
        return
    if reply.day_reply is not None:
        print()
    print("\n\n".join(parts))
    if change is not None:
        if _ask_for_confirmation("Save this profile?"):
            changed_proposals = core.save_profile_change(change)
            print("Profile saved.")
            for proposal in changed_proposals:
                print()
                print(_describe_lunch_proposal(proposal))
        else:
            print("Profile not saved.")


_CLARIFY_FEEDR_SETTINGS = (
    "Which Feedr setting do you mean? "
    'Run `fuelr ask "Edit my Feedr profile"` to choose an exact setting. '
    "No Feedr settings changed."
)

_ALLERGY_NAMES = {
    key: label.capitalize() for key, label in feedr.ALLERGEN_NAMES_IN_WEB_APP.items()
}
_DIETARY_NAMES = feedr.DIETARY_NAMES_IN_WEB_APP


def _name_settings(names: dict[str, str], selected: frozenset[str]) -> str:
    return ", ".join(name for key, name in names.items() if key in selected) or "None"


def _choose_feedr_setting(
    profile: core.FeedrProfile,
) -> profile_requests.Request | None:
    """Lets the user choose a setting without typing it into the shell."""
    if not sys.stdin.isatty():
        print("Run this command in a terminal to edit your Feedr profile.")
        return None
    choices = {}
    for title, names, selected in (
        ("Allergies", _ALLERGY_NAMES, profile.allergens),
        ("Dietary preferences", _DIETARY_NAMES, profile.required_dietary_labels),
    ):
        print(_style_text(title, _BOLD))
        for key, name in names.items():
            number = len(choices) + 1
            choices[str(number)] = key
            mark = "x" if key in selected else " "
            print(f"  {number:2}  [{mark}] {name}")
    try:
        answer = input("Choose one number to switch on or off, or Enter to cancel. ")
    except EOFError:
        print()
        return None
    key = choices.get(answer.strip())
    if key is None:
        if answer.strip():
            print("Choose a single number from the list.")
        return None
    setting = frozenset({key})
    if key in _ALLERGY_NAMES:
        if key in profile.allergens:
            return profile_requests.Request("change", remove_allergens=setting)
        return profile_requests.Request("change", add_allergens=setting)
    if key in profile.required_dietary_labels:
        return profile_requests.Request("change", remove_labels=setting)
    return profile_requests.Request("change", add_labels=setting)


def _answer_feedr_request(
    request: profile_requests.Request, profile: core.FeedrProfile | None
) -> None:
    """Shows the current Feedr settings or asks before changing one group."""
    if request.action == "list":
        print(_style_text("Feedr allergies", _BOLD))
        print("  " + ", ".join(_ALLERGY_NAMES.values()))
        print(_style_text("Feedr dietary preferences", _BOLD))
        print("  " + ", ".join(_DIETARY_NAMES.values()))
        print('Run `fuelr ask "Edit my Feedr profile"` to choose a setting.')
        return
    if profile is None:
        print(_CLARIFY_FEEDR_SETTINGS)
        return
    if request.action == "edit":
        choice = _choose_feedr_setting(profile)
        if choice is None:
            print("Feedr profile unchanged.")
            return
        request = choice
    after = profile.preview(request)
    if after == profile:
        print(_style_text("Your Feedr profile", _BOLD))
        print(f"  Allergies: {_name_settings(_ALLERGY_NAMES, profile.allergens)}")
        labels = _name_settings(_DIETARY_NAMES, profile.required_dietary_labels)
        print(f"  Dietary preferences: {labels}")
        if request.action == "change":
            print("Your settings already match. Nothing changed.")
        return

    if profile.allergens != after.allergens:
        title = "Feedr allergies"
        names = _ALLERGY_NAMES
        old, new = profile.allergens, after.allergens
    else:
        title = "Feedr dietary preferences"
        names = _DIETARY_NAMES
        old, new = profile.required_dietary_labels, after.required_dietary_labels
    print(_style_text(title, _BOLD))
    for key, name in names.items():
        if key in new - old:
            print(f"  + {name}")
        elif key in old - new:
            print(_style_text(f"  - {name} (remove)", _YELLOW))
        elif key in old:
            print(f"    {name} (unchanged)")
    print(f"  After saving: {_name_settings(names, new)}")
    print("fuelr will recalculate open proposals and leave placed orders unchanged.")
    if not _ask_for_confirmation("Update your Feedr profile?"):
        print("Feedr profile unchanged.")
        return
    result = core.save_feedr_profile_change(profile, after)
    print("Feedr profile updated and verified.")
    if result.order_warnings:
        print(_style_text("Review these orders on Feedr. No orders changed.", _YELLOW))
        for warning in result.order_warnings:
            day = _name_day(warning.day) if warning.day else "Upcoming order"
            item = f" · {warning.item_name}" if warning.item_name else ""
            print(f"  {day}{item}  {warning.reason}")
    if result.recalculated:
        noun = "lunch" if result.recalculated == 1 else "lunches"
        print(
            f"Recalculated {result.recalculated} proposed {noun}. "
            f"{len(result.changed_lunches)} changed."
        )
    elif result.recalculated == 0:
        print("No open proposals to recalculate.")
    for proposal in result.changed_lunches:
        print()
        print(_describe_lunch_proposal(proposal))
    failures = []
    if any(warning.request_failed for warning in result.order_warnings):
        failures.append(
            "fuelr could not check all placed orders. Review them on Feedr."
        )
    if result.recalculated is None:
        failures.append(
            "fuelr could not refresh your proposals. Run `fuelr propose` "
            "before approving any lunches."
        )
    if failures:
        raise feedr.FeedrError(" ".join(failures))


def _describe_profile(heading: str, profile: store.Profile) -> str:
    """Shows every part of the profile, including what a change would clear."""
    foods = _join_in_words(list(profile.foods_not_eaten), "and") or "none"
    drinks = _join_in_words(list(profile.drinks_not_drunk), "and") or "none"
    lines = [
        _style_text(heading, _BOLD),
        f"  Foods you avoid: {foods}",
        f"  Drinks you avoid: {drinks}",
        "  Goals:" if profile.goals else "  Goals: none",
    ]
    for goal in sorted(profile.goals, key=lambda goal: goal.priority):
        lines.append(f"    Priority {goal.priority}: {_describe_goal(goal)}")
    return "\n".join(lines)


def _describe_goal(goal: Goal) -> str:
    """Names the aim, the daily amount, and what a target means for lunch."""
    nutrient = {
        "kcal": "calories",
        "protein_g": "protein",
        "carbs_g": "carbs",
        "fat_g": "fat",
    }[goal.nutrient]
    if goal.daily_amount is None:
        return f"{goal.aim} {nutrient}"
    amount = f"{goal.daily_amount:,}".removesuffix(".0")
    unit = "kcal" if goal.nutrient == "kcal" else "g"
    if goal.aim == "target" and goal.lunch_amount is not None:
        daily = f"{amount} kcal" if unit == "kcal" else f"{amount} g of {nutrient}"
        lunch = f"{goal.lunch_amount:,.1f}".removesuffix(".0")
        return f"target {daily} a day ({lunch} {unit} at lunch)"
    return f"{goal.aim} {nutrient} ({amount} {unit} a day)"


def _show_reply_about_day(
    text: str,
    reply: core.DayIsUnclear
    | core.ItemsNotOrderedByFuelr
    | core.ReplyAboutDay
    | core.FullMenu
    | None,
) -> None:
    """Handles the questions about one day's lunch and prints the result."""
    # `ask` asks whether to keep each item of the day's order that fuelr did not
    # order before `ask` handles the message, because the answer decides what
    # the lunch has, e.g. whether a drink that the user added on Feedr's
    # website counts for "another drink". The order can have another such item
    # by the time that the user has answered, which gets its own question.
    while isinstance(reply, core.ItemsNotOrderedByFuelr):
        answers = _ask_whether_to_keep_items(reply)
        if answers is None:
            print(_describe_items_not_ordered_by_fuelr(reply))
            return
        reply = core.respond_to_message(text, answers).day_reply
    if reply is None:
        return
    if isinstance(reply, core.DayIsUnclear):
        print(_ask_which_day(reply))
        return
    if isinstance(reply, core.FullMenu):
        print(_describe_full_menu(reply))
        return
    parts = [reply.answer] if reply.answer else []
    lunch_proposal = reply.lunch_proposal
    # When the user cannot answer a question, e.g. when a script reads
    # messages from a file, the proposal tells the user how to ask instead.
    if (
        lunch_proposal is None
        or (
            lunch_proposal.better_main is None
            and not lunch_proposal.suggested_sides_and_drinks
        )
        or not sys.stdin.isatty()
    ):
        parts.extend(_describe_reply_about_day(reply))
        if not parts:
            parts.append(
                "fuelr found no question and no change about "
                f"{_name_day(reply.day)} in your message."
            )
        print("\n\n".join(parts))
        return
    parts.append(_describe_lunch_proposal(lunch_proposal, asking=True))
    print("\n\n".join(parts))
    # A switch can leave room for a side that did not fit before. Wait
    # for the user's answer before offering any sides and drinks.
    if lunch_proposal.better_main is not None and _ask_for_confirmation(
        f"  Switch the main on {_name_day(reply.day)} to "
        f"{_name_and_price(lunch_proposal.better_main.pick)}?"
    ):
        reply = core.switch_main_of_lunch(lunch_proposal)
        print()
        lunch_proposal = reply.lunch_proposal
        if lunch_proposal is None:
            print("\n\n".join(_describe_reply_about_day(reply)))
            return
        print(_describe_lunch_proposal(lunch_proposal, asking=True))
    if (
        lunch_proposal.suggested_sides_and_drinks
        and _ask_whether_to_add_sides_and_drinks(lunch_proposal)
    ):
        reply = core.add_sides_and_drinks_to_lunch(
            reply.day, lunch_proposal.suggested_sides_and_drinks
        )
        print()
        print("\n\n".join(_describe_reply_about_day(reply)))
        return
    reminder = _remind_to_approve(reply)
    if reminder is not None:
        print()
        print(reminder)


def approve(days_of_month: list[int]) -> None:
    """Orders the proposed lunches and prints what happened to each lunch."""
    nothing_was_approved = True
    # Print what happened to a lunch before the next lunch is ordered. An order
    # can fail after Feedr has placed the orders before it, for example because
    # the network goes down, and the user has to know about every order that
    # Feedr placed.
    for lunch in core.approve_lunch_proposals(days_of_month):
        if not nothing_was_approved:
            print()
        nothing_was_approved = False
        # `approve` asks whether to keep each item of the day's order that fuelr
        # did not order before `approve` changes the order of the day.
        while isinstance(lunch, core.ItemsNotOrderedByFuelr):
            answers = _ask_whether_to_keep_items(lunch)
            if answers is None:
                break
            lunch = core.approve_lunch_proposal_after_answers(answers)
        if isinstance(lunch, core.ItemsNotOrderedByFuelr):
            print(_describe_items_not_ordered_by_fuelr(lunch))
        elif isinstance(lunch, core.OrderedLunch):
            print(_describe_ordered_lunch(lunch))
        else:
            print(_describe_lunch_not_ordered(lunch))
    if nothing_was_approved:
        print(
            "There is nothing to approve. Run `fuelr propose` for new lunch proposals."
        )


def _describe_lunch_proposal(
    lunch_proposal: picker.LunchProposal, *, asking: bool = False
) -> str:
    """Describes a lunch proposal in lines of text.

    Each kind of information has one style: the day is bold, the vendor is cyan,
    the total against the credit is green, and a day with no lunch is yellow.
    """
    day = _name_day(lunch_proposal.day)
    if lunch_proposal.overrides.no_lunch:
        return f"{day}\n  {_style_text('No lunch, as you asked.', _YELLOW)}"
    if lunch_proposal.reasons_for_no_main is not None:
        # The mains had to fit the credit that the items that the user keeps
        # leave, e.g. after a drink that the user ordered on Feedr's website.
        reasons = _explain_reasons_for_no_main(
            lunch_proposal.reasons_for_no_main,
            lunch_proposal.credit_pence - lunch_proposal.credit_used_pence,
        )
        lines = [
            day,
            f"  {_style_text(f'No lunch proposed, because {reasons}.', _YELLOW)}",
        ]
    else:
        # A lunch whose main the user ordered on Feedr's website can have no
        # item that fuelr proposes, and the day is then named without a vendor.
        lines = [_name_day_with_vendor(lunch_proposal.day, lunch_proposal.picks)]
        lines.extend(_describe_proposed_items(lunch_proposal))
    # An item that the lunch keeps can fail to be added on a later run of
    # `propose` too, e.g. because the item has sold out since.
    for included_item_not_added in lunch_proposal.included_items_not_added:
        explanation = _explain_why_included_item_was_not_added(included_item_not_added)
        lines.append(f"  {_style_text(explanation, _YELLOW)}")
    for option_choice_not_used in lunch_proposal.option_choices_not_used:
        explanation = _explain_why_option_choice_was_not_used(option_choice_not_used)
        lines.append(f"  {_style_text(explanation, _YELLOW)}")
    for number_not_reached in lunch_proposal.numbers_not_reached:
        explanation = _explain_why_number_was_not_reached(number_not_reached)
        lines.append(f"  {_style_text(explanation, _YELLOW)}")
    if goals := lunch_proposal.overrides.goals:
        lines.append("  Goals for this day only")
        for goal in sorted(goals, key=lambda goal: goal.priority):
            lines.append(f"    Priority {goal.priority}: {_describe_goal(goal)}")
    if lunch_proposal.previous_main is not None:
        lines.append(
            f"  Switched from {lunch_proposal.previous_main} to "
            f"{lunch_proposal.picks[0].item.name} after your goal change."
        )
    if lunch_proposal.better_main is not None:
        lines.append(
            "  "
            + _suggest_main(lunch_proposal.better_main, lunch_proposal.picks[0])
            + ("" if asking else " fuelr switches to it if you ask.")
        )
    if lunch_proposal.suggested_sides_and_drinks and not asking:
        lines.append(f"  {_suggest_sides_and_drinks(lunch_proposal)}")
    return "\n".join(lines)


def _name_and_price(pick: feedr.OrderItem) -> str:
    """Names a suggestion with the choices included in its price."""
    name = _name_with_quantity(pick.item.name, pick.quantity)
    price = _to_pounds(pick.price_pence)
    if pick.option_choices:
        choices = _join_in_words([choice.name for choice in pick.option_choices], "and")
        return f"{name} ({choices} · {price})"
    return f"{name} ({price})"


def _suggest_main(suggestion: picker.BetterMain, current: feedr.OrderItem) -> str:
    """Explains how much the proposed switch would change the lunch."""
    amount = f"{abs(suggestion.difference):.1f}".removesuffix(".0")
    if amount == "0":
        amount = "less than 0.1"
    elif suggestion.estimated:
        amount = "~" + amount
    if suggestion.nutrient == "kcal":
        comparison = "more" if suggestion.difference > 0 else "fewer"
        difference = f"{amount} {comparison} calories"
    else:
        comparison = "more" if suggestion.difference > 0 else "less"
        nutrient = suggestion.nutrient.removesuffix("_g")
        difference = f"{amount} g {comparison} {nutrient}"
    return (
        f"{_name_and_price(suggestion.pick)} fits your goals better than "
        f"{current.item.name}, with {difference}."
    )


@dataclass(frozen=True)
class _NutritionRow:
    """One menu item or option choice, for the quantity shown."""

    price: str
    name: str
    figures: Nutrition | None


def _rows_of_lunch(lunch: picker.LunchProposal) -> list[_NutritionRow]:
    """Keeps each choice immediately below the item it belongs to."""
    picks = []
    for pick, amounts in zip(lunch.picks, lunch.nutrition.picks, strict=True):
        picks.append(
            _NutritionRow(
                _to_pounds(pick.item.price_pence * pick.quantity),
                _name_with_quantity(pick.item.name, pick.quantity),
                amounts.item,
            )
        )
        for choice, figures in zip(pick.option_choices, amounts.choices, strict=True):
            price = choice.price_pence * pick.quantity
            picks.append(
                _NutritionRow(
                    _to_pounds(price) if price else "",
                    f"  {choice.group_name}: {choice.name}",
                    figures,
                )
            )
    kept = []
    for item, amounts in zip(
        lunch.items_kept_by_user, lunch.nutrition.kept, strict=True
    ):
        # Feedr gives a single price for the whole order item, including
        # the choices. The choices still contribute their own calories.
        kept.append(
            _NutritionRow(
                _to_pounds(item.paid_by_credit_pence),
                f"{_name_with_quantity(item.name, item.quantity)} (ordered on Feedr)",
                amounts.item,
            )
        )
        for name, figures in zip(
            item.option_choice_names, amounts.choices, strict=True
        ):
            kept.append(_NutritionRow("", f"  {name}", figures))
    return kept + picks if lunch.ordered_by_user else picks + kept


def _describe_proposed_items(lunch: picker.LunchProposal) -> list[str]:
    rows = _rows_of_lunch(lunch)
    total = _NutritionRow(
        _to_pounds(lunch.credit_used_pence),
        f"Total · {_to_pounds(lunch.credit_pence)} credit",
        lunch.nutrition.total,
    )
    width = _output_width()
    if len(rows) > 1:
        lines = _nutrition_table(rows, width, total)
    else:
        # With just one item there is no need to print its figures twice.
        lines = []
        if rows:
            (row,) = rows
            lines = textwrap.wrap(
                row.name,
                width,
                initial_indent=f"{row.price:>{_PRICE_COLUMN_WIDTH}}  ",
                subsequent_indent=" " * (_PRICE_COLUMN_WIDTH + 2),
                break_on_hyphens=False,
            )
        price = _style_text(_right_align_price(lunch.credit_used_pence), _BOLD_GREEN)
        credit = _style_text(f"of your {_to_pounds(lunch.credit_pence)} credit", _GREEN)
        lines.append(f"{price}  {credit}")
        if total.figures is not None:
            lines.extend(_nutrition_lines(total.figures, width))
    if rows and total.figures is None:
        lines.append("  Nutrition unavailable for this lunch.")
    lines.extend(_explain_estimates(rows, width))
    return lines


def _output_width() -> int:
    """Keeps the columns together even in a very wide terminal."""
    if not sys.stdout.isatty():
        return 80
    return min(104, shutil.get_terminal_size().columns)


def _explain_estimates(rows: list[_NutritionRow], width: int) -> list[str]:
    figures = [row.figures for row in rows if row.figures is not None]
    if not any(value.estimated for value in figures):
        return []
    note = "  ~ estimated"
    if all(len(value.estimated) == 4 for value in figures):
        return [note]
    source = "unmarked figures from Feedr"
    if len(note) + 3 + len(source) <= width:
        return [f"{note} · {source}"]
    return [
        note,
        *textwrap.wrap(source, width, initial_indent="  ", subsequent_indent="  "),
    ]


def _nutrition_figures(figures: Nutrition) -> tuple[str, str, str, str]:
    """Marks individual estimates, including a macro derived from known calories."""

    def figure(amount: float, nutrient: str) -> str:
        mark = "~" if nutrient in figures.estimated else ""
        return mark + f"{amount:.1f}".removesuffix(".0")

    return (
        figure(figures.kcal, "kcal"),
        figure(figures.protein_g, "protein_g") + " g",
        figure(figures.carbs_g, "carbs_g") + " g",
        figure(figures.fat_g, "fat_g") + " g",
    )


def _nutrition_lines(figures: Nutrition, width: int, indent: str = "  ") -> list[str]:
    """Keeps a figure and its label together on narrow terminals."""
    kcal, protein, carbs, fat = _nutrition_figures(figures)
    lines = [f"{indent}{kcal} kcal"]
    for label in (f"{protein} protein", f"{carbs} carbs", f"{fat} fat"):
        if len(lines[-1]) + 3 + len(label) <= width:
            lines[-1] += f" · {label}"
        else:
            lines.append(f"{indent}{label}")
    return lines


def _nutrition_table(
    rows: Sequence[_NutritionRow], width: int, total: _NutritionRow | None = None
) -> list[str]:
    """Puts figures below each name when the columns would not fit."""
    # Leave two spaces after the price and 37 columns after the name for
    # the four figures and their spacing. Terminals disagree on the width
    # of an emoji, so the figures go below names that contain one.
    name_column = _PRICE_COLUMN_WIDTH + 2
    name_width = width - name_column - 37
    stacked = name_width < 24 or any(
        unicodedata.east_asian_width(char) in ("W", "F") or unicodedata.combining(char)
        for row in rows
        for char in row.name
    )

    def cells(price: str, name: str, values: tuple[str, str, str, str]) -> str:
        kcal, protein, carbs, fat = values
        return (
            f"{price:>{_PRICE_COLUMN_WIDTH}}  {name:<{name_width}}  {kcal:>6} "
            f"{protein:>9} {carbs:>9} {fat:>8}"
        )

    def render(row: _NutritionRow) -> list[str]:
        indent = "  " if row.name.startswith("  ") else ""
        names = textwrap.wrap(
            row.name.strip(),
            max(1, width - name_column if stacked else name_width),
            initial_indent=indent,
            subsequent_indent=indent,
            break_on_hyphens=False,
        ) or [""]
        continuation = [" " * name_column + name for name in names[1:]]
        if stacked:
            padding = " " * name_column + indent
            return [
                f"{row.price:>{_PRICE_COLUMN_WIDTH}}  {names[0]}",
                *continuation,
                *(
                    _nutrition_lines(row.figures, width, padding)
                    if row.figures
                    else [padding + "Nutrition unavailable."]
                ),
            ]
        figures = (
            _nutrition_figures(row.figures) if row.figures else ("—", "—", "—", "—")
        )
        return [cells(row.price, names[0], figures), *continuation]

    lines = []
    if not stacked:
        price, item = (
            ("Price", "Item") if any(row.price for row in rows) else ("", "Option")
        )
        lines.append(
            _style_text(cells(price, item, ("kcal", "Protein", "Carbs", "Fat")), _BOLD)
        )
    for row in rows:
        lines.extend(render(row))
    if total is not None:
        lines.append("─" * width)
        lines.extend(_style_text(line, _BOLD_GREEN) for line in render(total))
    return lines


def _describe_full_menu(menu: core.FullMenu) -> str:
    """Lists the price and nutrition of one serving before any choices are added."""
    width = _output_width()
    lines = [f"{_name_day(menu.day)} · Full menu"]
    if not menu.items:
        return lines[0] + "\n  No items on the menu."
    lines.extend(
        textwrap.wrap(
            "Per serving, before options. Includes items outside your preferences.",
            width,
            initial_indent="  ",
            subsequent_indent="  ",
        )
    )
    all_rows = []
    vendors = {item.vendor_id: item.vendor_name for item in menu.items}
    for vendor_id, vendor in vendors.items():
        for category, heading in (
            (feedr.ItemCategory.MAIN, "Mains"),
            (feedr.ItemCategory.SIDE, "Sides"),
            (feedr.ItemCategory.DRINK, "Drinks"),
        ):
            rows = []
            items_by_choices: dict[tuple[_NutritionRow, ...], list[str]] = {}
            for item in menu.items:
                if item.vendor_id != vendor_id or item.category is not category:
                    continue
                name = item.name
                if item.is_sold_out:
                    name += " (sold out)"
                if item.excluded_by_profile:
                    name += " (you avoid)"
                rows.append(
                    _NutritionRow(
                        _to_pounds(item.price_pence),
                        name,
                        menu.nutrition_by_id[item.core_id],
                    )
                )
                # Several mains can offer the same bases. List those choices
                # once, with the names of the mains they belong to.
                choices = menu.choices_by_id.get(item.core_id)
                if choices:
                    options = tuple(
                        _NutritionRow("", choice, amounts)
                        for choice, amounts in choices.items()
                    )
                    items_by_choices.setdefault(options, []).append(item.name)
            if not rows:
                continue
            lines.extend(["", f"{_style_text(vendor, _CYAN)} · {heading}"])
            lines.extend(_nutrition_table(rows, width))
            all_rows.extend(rows)
            for options, parents in items_by_choices.items():
                label = (
                    f"all {heading.lower()}"
                    if len(rows) == len(parents) > 1
                    else _join_in_words(parents, "and")
                )
                lines.extend(["", *textwrap.wrap(f"Options for {label}", width)])
                lines.extend(_nutrition_table(options, width))
                all_rows.extend(options)
    lines.extend(_explain_estimates(all_rows, width))
    return "\n".join(lines)


def _ask_which_day(reply: core.DayIsUnclear) -> str:
    """Asks which day a message is about, e.g. "Which day do you mean, Tue 15 Dec
    or Tue 22 Dec?"
    """
    if not reply.days_to_ask_about:
        return "fuelr has no lunch days to ask about. Run `fuelr propose` first."
    if reply.days_message_could_mean:
        days = _join_in_words(
            [_name_day(day) for day in reply.days_message_could_mean], "or"
        )
        return f"Which day do you mean, {days}? Name the date in your message."
    days = _join_in_words([_name_day(day) for day in reply.days_to_ask_about], "or")
    return f"Which day do you mean? Name the day in your message, e.g. {days}."


def _describe_reply_about_day(reply: core.ReplyAboutDay) -> list[str]:
    """Describes in paragraphs what `ask` did to the lunch of a day: why the lunch
    was not changed, or the changed lunch, and when the user has to run
    `approve` for the change.
    """
    parts = []
    if reply.reason_lunch_is_not_changed is not None:
        parts.append(_explain_why_lunch_is_not_changed(reply))
    if reply.lunch_proposal is not None:
        parts.append(_describe_lunch_proposal(reply.lunch_proposal))
    reminder = _remind_to_approve(reply)
    if reminder is not None:
        parts.append(reminder)
    return parts


def _remind_to_approve(reply: core.ReplyAboutDay) -> str | None:
    """Tells the user to run `approve` when a changed lunch changes the order
    that the day has on Feedr. Returns None when the user does not need to run
    `approve`.
    """
    # Feedr keeps the order of the day, e.g. the order that fuelr placed, until
    # `approve` changes the order, so the user has to run `approve` for the
    # change. A changed lunch with no items, e.g. after the user asked for no
    # lunch on the day, cancels the order.
    if not reply.changes_order_on_feedr or reply.lunch_proposal is None:
        return None
    change = (
        "change it"
        if reply.lunch_proposal.picks or reply.lunch_proposal.items_kept_by_user
        else "cancel it"
    )
    return (
        "Your order on Feedr has not changed yet. "
        f"Run `fuelr approve {reply.day.day}` to {change}."
    )


def _ask_whether_to_add_sides_and_drinks(lunch_proposal: picker.LunchProposal) -> bool:
    """Asks the user whether to add the sides and drinks that fuelr suggests for
    the credit that a changed lunch leaves, e.g. "£2.49 of your credit is left.
    Add Spicy Edamame (£2.00) to Thu 24 Dec? [y/N]".

    Returns True when the user answers yes. Every other answer is no, and so is
    no answer at all, e.g. when the user presses Ctrl-D, because fuelr adds no
    item that the user does not ask for.
    """
    credit_left_pence = lunch_proposal.credit_pence - lunch_proposal.credit_used_pence
    sides_and_drinks = _join_in_words(
        [_name_and_price(item) for item in lunch_proposal.suggested_sides_and_drinks],
        "and",
    )
    return _ask_for_confirmation(
        f"  {_to_pounds(credit_left_pence)} of your credit is left. "
        f"Add {sides_and_drinks} to {_name_day(lunch_proposal.day)}?"
    )


def _ask_for_confirmation(question: str) -> bool:
    """Returns True only when the user answers yes in a terminal."""
    if not sys.stdin.isatty():
        return False
    try:
        answer = input(f"{question} [y/N] ")
    except EOFError:
        # The terminal shows no new line after Ctrl-D, so print one to end the
        # line of the question.
        print()
        return False
    return answer.strip().lower() in ("y", "yes")


def _explain_why_lunch_is_not_changed(reply: core.ReplyAboutDay) -> str:
    """Explains in a sentence why `ask` did not change the lunch of a day."""
    day = _name_day(reply.day)
    reason = reply.reason_lunch_is_not_changed
    if reason is core.ReasonLunchIsNotChanged.MENU_IS_NOT_AVAILABLE:
        explanation = f"Feedr has no menu for {day}."
    elif reason is core.ReasonLunchIsNotChanged.SUGGESTION_CHANGED:
        explanation = (
            f"The lunch or menu for {day} changed. fuelr did not switch the main. "
            "Ask again to see the latest options."
        )
    else:
        explanation = (
            f"fuelr did not change the lunch, because ordering for {day} has closed."
        )
    return _style_text(explanation, _YELLOW)


def _explain_why_included_item_was_not_added(
    included_item_not_added: picker.IncludedItemNotAdded,
) -> str:
    """Explains in a sentence why an item that the lunch keeps was not added.

    For an item that fuelr proposes another item in place of, the sentence
    names the other item, e.g. "Crunchy slaw is sold out, so fuelr proposes
    Fries in its place." For a side or a drink that fuelr picked and that no
    other item can take the place of, the sentence says why, e.g. "Crunchy
    slaw is sold out, and no other side that fuelr can propose to you fits the
    £1.55 left of your credit." For an item that the user asked for, e.g.
    "Fries was not added, because Fries is sold out."
    """
    included_item = included_item_not_added.included_item
    name = _name_with_quantity(included_item.name, included_item.quantity)
    item = included_item_not_added.item
    reasons = included_item_not_added.reasons
    if item is None or reasons is None:
        why_not = "is no longer on the menu"
    elif not reasons.reasons_items_are_left_out:
        required_dietary_labels = reasons.required_dietary_labels
        why_not = (
            f"is not a {_name_items(required_dietary_labels, item.category.value)}"
        )
    elif (
        picker.ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT
        in reasons.reasons_items_are_left_out
    ):
        credit_left = _to_pounds(included_item_not_added.credit_left_pence)
        why_not = f"costs more than the {credit_left} left of your credit"
    else:
        # An included item is one item, and an item has one reason, so there is
        # one explanation.
        (why_not,) = _explain_reasons_items_are_left_out(
            reasons, included_item_not_added.credit_left_pence
        )
    replacement = included_item_not_added.replacement
    if replacement is not None:
        return (
            f"{name} {why_not}, so fuelr proposes {replacement.item.name} in its place."
        )
    credit_left_for_replacement_pence = (
        included_item_not_added.credit_left_for_replacement_pence
    )
    if credit_left_for_replacement_pence is not None:
        # The value of a category is the word for one item of the category,
        # e.g. "side".
        category = included_item.category.value
        credit_left = _to_pounds(credit_left_for_replacement_pence)
        return (
            f"{name} {why_not}, and no other {category} that fuelr can propose to "
            f"you fits the {credit_left} left of your credit."
        )
    return f"{name} was not added, because {name} {why_not}."


def _suggest_sides_and_drinks(lunch_proposal: picker.LunchProposal) -> str:
    """Suggests in a sentence the sides and drinks that fit the credit that a
    lunch that the user has changed leaves, e.g. "£2.49 of your credit is left,
    enough for Spicy Edamame (£2.00), which fuelr adds if you ask."
    """
    credit_left_pence = lunch_proposal.credit_pence - lunch_proposal.credit_used_pence
    sides_and_drinks = _join_in_words(
        [_name_and_price(item) for item in lunch_proposal.suggested_sides_and_drinks],
        "and",
    )
    return (
        f"{_to_pounds(credit_left_pence)} of your credit is left, enough for "
        f"{sides_and_drinks}, which fuelr adds if you ask."
    )


def _explain_why_number_was_not_reached(
    number_not_reached: picker.NumberNotReached,
) -> str:
    """Explains in a sentence why the lunch has fewer sides or drinks than the
    user asked for, e.g. "Another drink was not added, because no other drink
    that fuelr can propose to you fits the £1.55 left of your credit."
    """
    # The value of a category is the word for one item of the category, e.g.
    # "drink".
    noun = number_not_reached.category.value
    number_missing = (
        number_not_reached.number_asked_for - number_not_reached.number_in_lunch
    )
    credit_left = _to_pounds(number_not_reached.credit_left_pence)
    if not number_not_reached.number_in_lunch:
        what_was_not_added = f"No {noun} was added"
        items_that_do_not_fit = noun
    elif number_missing == 1:
        what_was_not_added = f"Another {noun} was not added"
        items_that_do_not_fit = f"other {noun}"
    else:
        what_was_not_added = f"{number_missing} more {noun}s were not added"
        items_that_do_not_fit = f"other {noun}"
    return (
        f"{what_was_not_added}, because no {items_that_do_not_fit} that fuelr can "
        f"propose to you fits the {credit_left} left of your credit."
    )


def _describe_ordered_lunch(lunch: core.OrderedLunch) -> str:
    """Describes a lunch that Feedr has ordered in lines of text.

    The styles are the styles of a lunch proposal. An amount that Feedr charges
    to the user is yellow.
    """
    # `approve` can have cancelled every item of the order of the day, e.g.
    # after the user asked for no lunch on the day, or left out the main and no
    # other main could be proposed.
    if not lunch.picks and not lunch.items_kept_by_user:
        lines = [_name_day(lunch.day)]
        if not lunch.cancelled_items:
            lines.append("  You have no order on Feedr for this day.")
    else:
        lines = [_name_day_with_vendor(lunch.day, lunch.picks)]
        lines.extend(
            _describe_items_of_lunch(
                lunch.picks, lunch.items_kept_by_user, lunch.ordered_by_user
            )
        )
        lines.extend(_describe_cost_of_ordered_lunch(lunch))
    for cancelled_item in lunch.cancelled_items:
        lines.append(f"  {_describe_cancelled_item(cancelled_item)}")
    return "\n".join(lines)


def _describe_cost_of_ordered_lunch(lunch: core.OrderedLunch) -> list[str]:
    """Describes in lines of text what an ordered lunch cost the credit and the
    user.
    """
    if lunch.cost is None:
        total_pence = sum(pick.total_price_pence for pick in lunch.picks) + sum(
            item.paid_by_credit_pence for item in lunch.items_kept_by_user
        )
        total = _style_text(_right_align_price(total_pence), _BOLD_GREEN)
        could_not_read_cost = _style_text(
            "fuelr could not read what Feedr charged for the order. "
            "Look at the order on Feedr's website.",
            _YELLOW,
        )
        return [
            f"{total}  {_style_text('ordered', _GREEN)}",
            f"  {could_not_read_cost}",
        ]
    paid_by_credit = _style_text(
        _right_align_price(lunch.cost.paid_by_credit_pence), _BOLD_GREEN
    )
    lines = [
        f"{paid_by_credit}  {_style_text('ordered and paid by your credit', _GREEN)}"
    ]
    # fuelr never orders a lunch that costs more than the credit of the day.
    # The credit can still pay less than the whole order, e.g. when the credit
    # went down between the moment fuelr read the credit and the moment Feedr
    # placed the order. Feedr then potentially takes the rest from the money
    # that the user has added to their Feedr wallet.
    if lunch.cost.paid_by_user_pence > 0:
        paid_by_user = _right_align_price(lunch.cost.paid_by_user_pence)
        lines.append(_style_text(f"{paid_by_user}  charged to you", _YELLOW))
    return lines


def _ask_whether_to_keep_items(
    items: core.ItemsNotOrderedByFuelr,
) -> core.AnswersAboutItemsNotOrderedByFuelr | None:
    """Asks the user whether to keep each item of a day's order that fuelr did
    not order, e.g. "Your order on Feedr for Thu 17 Dec has Coke 330ml, which
    fuelr did not order. Keep it? [Y/n]".

    Every answer but no keeps the item, and so does pressing Enter, because the
    user ordered the item, and keeping the item changes nothing on Feedr.
    Returns None when the user cannot answer, e.g. when a script runs fuelr
    with its input from a file, or when the user presses Ctrl-D.
    """
    if not sys.stdin.isatty():
        return None
    keep_by_order_item_id = {}
    for item in items.items:
        try:
            answer = input(
                f"Your order on Feedr for {_name_day(items.day)} has "
                f"{_name_ordered_item(item)}, which fuelr did not order. "
                "Keep it? [Y/n] "
            )
        except EOFError:
            # The terminal shows no new line after Ctrl-D, so print one to end
            # the line of the question.
            print()
            return None
        keep_by_order_item_id[item.order_item_id] = answer.strip().lower() not in (
            "n",
            "no",
        )
    return core.AnswersAboutItemsNotOrderedByFuelr(items.day, keep_by_order_item_id)


def _describe_items_not_ordered_by_fuelr(items: core.ItemsNotOrderedByFuelr) -> str:
    """Describes in lines of text the items of a day's order that fuelr did not
    order and that the user has not answered about, and how the user answers.
    """
    explanation = (
        f"Your order on Feedr also has {_name_ordered_items(items.items)}, which "
        f"fuelr did not order. `fuelr approve {items.day.day}` asks whether to "
        f"keep {_refer_to_items(items.items)}."
    )
    return f"{_name_day(items.day)}\n  {_style_text(explanation, _YELLOW)}"


def _describe_items_of_lunch(
    picks: list[store.SavedPick],
    items_kept_by_user: list[feedr.OrderedItem],
    ordered_by_user: bool,
) -> list[str]:
    """Describes the items that fuelr ordered and the items that the user
    ordered on Feedr's website and keeps.

    The items that fuelr ordered come first, and the user's items follow, e.g.
    a drink that the user added to a lunch that fuelr ordered. On a day on which
    the user ordered on Feedr's website, and fuelr did not place an order on
    that same day, the user's items come first, because the items that fuelr
    ordered are added to them, e.g. a side that the user asked for.
    """
    lines_of_picks = [line for pick in picks for line in _describe_pick(pick)]
    lines_of_items_kept_by_user = [
        _describe_item_kept_by_user(item) for item in items_kept_by_user
    ]
    if ordered_by_user:
        return lines_of_items_kept_by_user + lines_of_picks
    return lines_of_picks + lines_of_items_kept_by_user


def _describe_item_kept_by_user(item: feedr.OrderedItem) -> str:
    """Describes in a line of text an item of a lunch that the user ordered on
    Feedr's website and keeps, e.g. " £2.35  Coke 330ml, which you ordered on
    Feedr's website".

    The price is the credit that the item used.
    """
    return (
        f"{_right_align_price(item.paid_by_credit_pence)}  "
        f"{_name_ordered_item(item)}, which you ordered on Feedr's website"
    )


def _name_day_with_vendor(
    day: date, picks: list[feedr.OrderItem] | list[store.SavedPick]
) -> str:
    """Names the day of a lunch with the vendor of the lunch, e.g. "Thu 17 Dec ·
    Example Kitchen". Names the day alone when the lunch has no item that fuelr
    proposes.
    """
    if not picks:
        return _name_day(day)
    first_pick = picks[0]
    vendor_name = (
        first_pick.item.vendor_name
        if isinstance(first_pick, feedr.OrderItem)
        else first_pick.vendor_name
    )
    return f"{_name_day(day)} · {_style_text(vendor_name, _CYAN)}"


def _describe_cancelled_item(cancelled_item: feedr.OrderedItem) -> str:
    """Says in a sentence that `approve` cancelled an item, e.g. "fuelr cancelled
    Bavette Steak Plate (Zero Waste Greens and Mixed Grains)."
    """
    return f"fuelr cancelled {_name_ordered_item(cancelled_item)}."


def _describe_lunch_not_ordered(lunch: core.LunchNotOrdered) -> str:
    """Describes in lines of text why a proposed lunch was not ordered.

    The lines also name each item that `approve` cancelled before `approve`
    stopped.
    """
    lines = [_name_day(lunch.day)]
    for cancelled_item in lunch.cancelled_items:
        lines.append(f"  {_describe_cancelled_item(cancelled_item)}")
    explanation = _explain_why_lunch_was_not_ordered(lunch)
    lines.append(f"  {_style_text(explanation, _YELLOW)}")
    return "\n".join(lines)


def _explain_why_lunch_was_not_ordered(lunch: core.LunchNotOrdered) -> str:
    """Explains in a sentence why `approve` did not order a lunch, or did not
    make the whole change to the order of the day.
    """
    reason = lunch.reason
    if reason is core.ReasonLunchIsNotOrdered.FEEDR_DID_NOT_CONFIRM_ORDER:
        # Feedr could still place the order, so the sentence does not say that
        # the lunch was not ordered.
        return (
            "Feedr has not confirmed the order. Look at your orders on Feedr's "
            "website before you run `fuelr approve` again."
        )
    # The sentence starts with what happened to the order of the day. For a day
    # that has an order on Feedr, e.g. a lunch that fuelr ordered, Feedr keeps
    # that order, or the part of that order that `approve` did not cancel.
    if lunch.cancelled_items:
        outcome = "The rest of the change was not made"
    elif lunch.changes_order_on_feedr:
        outcome = "Your order was not changed"
    else:
        outcome = "Not ordered"
    # The user ordered the lunch of the day on Feedr's website, so the sentence
    # does not tell the user to cancel the lunch.
    if reason is core.ReasonLunchIsNotOrdered.DAY_HAS_ITEMS_NOT_ORDERED_BY_FUELR:
        return (
            f"{outcome}, because the day already has an order on Feedr: "
            f"{_name_ordered_items(lunch.items_not_ordered_by_fuelr)}."
        )
    if reason is core.ReasonLunchIsNotOrdered.ORDERING_IS_CLOSED:
        return f"{outcome}, because ordering for the day has closed."
    if reason is core.ReasonLunchIsNotOrdered.FEEDR_DID_NOT_PLACE_ORDER:
        return (
            f"{outcome}, because Feedr refused the order. "
            f"{lunch.error_returned_by_feedr}"
        )
    if reason is core.ReasonLunchIsNotOrdered.ORDERED_ITEM_CANNOT_BE_CANCELLED:
        return (
            f"{outcome}, because Feedr no longer lets you cancel {lunch.name_of_pick}."
        )
    if reason is core.ReasonLunchIsNotOrdered.FEEDR_DID_NOT_CANCEL_ORDERED_ITEM:
        return (
            f"{outcome}, because Feedr did not cancel {lunch.name_of_pick}. "
            f"{lunch.error_returned_by_feedr}"
        )
    if lunch.pick_that_cannot_be_proposed is not None:
        pick = lunch.pick_that_cannot_be_proposed
        why_not = f"{pick.item.name} {_explain_why_pick_cannot_be_proposed(pick)}"
    elif lunch.price_above_credit is not None:
        price_above_credit = lunch.price_above_credit
        why_not = (
            f"the lunch costs {_to_pounds(price_above_credit.price_pence)}, "
            "which is more than your credit of "
            f"{_to_pounds(price_above_credit.credit_pence)}"
        )
    elif reason is core.ReasonLunchIsNotOrdered.PICK_IS_NOT_ON_MENU:
        why_not = f"{lunch.name_of_pick} is no longer on the menu"
    elif reason is core.ReasonLunchIsNotOrdered.PICK_NEEDS_PROFILE_CHECK:
        why_not = (
            f"fuelr has yet to check {lunch.name_of_pick} against your current profile"
        )
    else:
        why_not = (
            f"{lunch.name_of_pick} can no longer be ordered with the proposed options"
        )
    return (
        f"{outcome}, because {why_not}. Run `fuelr propose` for a new lunch proposal."
    )


def _explain_why_pick_cannot_be_proposed(pick: core.PickThatCannotBeProposed) -> str:
    """Explains in words why a pick can no longer be proposed, e.g. "is sold out"."""
    if not pick.reasons.reasons_items_are_left_out:
        required_dietary_labels = pick.reasons.required_dietary_labels
        # The value of a category is the word for one item of the category,
        # e.g. "side".
        category = pick.item.category.value
        return f"is not a {_name_items(required_dietary_labels, category)}"
    # A pick is one item, and an item has one reason, so there is one explanation.
    (explanation,) = _explain_reasons_items_are_left_out(
        pick.reasons, pick.credit_pence
    )
    return explanation


def _explain_why_option_choice_was_not_used(
    option_choice_not_used: picker.OptionChoiceNotUsed,
) -> str:
    """Explains in a sentence why a choice that the user asked for was not used,
    e.g. "Focaccia bread was not chosen for Bavette Steak Plate, because
    Focaccia bread contains sesame."
    """
    item_name = option_choice_not_used.item_name
    choice_name = option_choice_not_used.choice_name
    reasons = option_choice_not_used.reasons
    if reasons is None:
        why_not = f"{item_name} is no longer offered with {choice_name}"
    elif not reasons.reasons_items_are_left_out:
        choice = _name_items(reasons.required_dietary_labels, "choice")
        why_not = f"{choice_name} is not a {choice}"
    else:
        # A choice has one reason, so there is one explanation. A choice is not
        # checked against the credit, so the explanation needs no credit.
        (explanation,) = _explain_reasons_items_are_left_out(reasons, 0)
        why_not = f"{choice_name} {explanation}"
    return f"{choice_name} was not chosen for {item_name}, because {why_not}."


def _describe_pick(pick: store.SavedPick) -> list[str]:
    """Describes one item of a lunch in lines of text.

    The first line has the item. Each option choice for the item has a line of
    its own under the item, e.g. "Served with: Steamed rice".
    """
    # Put the price before the name of the item, so that the prices form one
    # column. A price that came after the name could not be lined up, because
    # a vendor can put emoji in the name of an item, for example "Mango lassi 🥭",
    # and terminals do not agree on how wide an emoji is.
    price = _right_align_price(pick.price_pence * pick.quantity)
    lines = [f"{price}  {_name_with_quantity(pick.name, pick.quantity)}"]
    for choice in pick.option_choices:
        # An option choice that adds to the price of the item has the amount in
        # the price column, so that the prices in the column add up to the
        # total. A free option choice leaves the price column empty. A pick of
        # two of the same item has each option choice twice.
        price = (
            _right_align_price(choice.price_pence * pick.quantity)
            if choice.price_pence
            else " " * _PRICE_COLUMN_WIDTH
        )
        lines.append(f"{price}    {choice.group_name}: {choice.name}")
    return lines


def _name_ordered_items(ordered_items: list[feedr.OrderedItem]) -> str:
    """Names items of an order, e.g. "Chocolate brownie and 2 × Lemonade"."""
    return _join_in_words([_name_ordered_item(item) for item in ordered_items], "and")


def _name_ordered_item(ordered_item: feedr.OrderedItem) -> str:
    """Names an item of an order with the quantity and the option choices, e.g.
    "Slow-cooked beef with mash (Steamed rice)".

    The name has the option choices, so that the user can tell the item from
    the same menu item with other option choices. The option choices are in
    brackets, because the name of an item often has the word "with" in it, e.g.
    "Slow-cooked beef with mash".
    """
    name = _name_with_quantity(ordered_item.name, ordered_item.quantity)
    if not ordered_item.option_choice_names:
        return name
    return f"{name} ({_join_in_words(ordered_item.option_choice_names, 'and')})"


def _refer_to_items(ordered_items: list[feedr.OrderedItem]) -> str:
    """Refers to items that a sentence has named, with "it" for one item and
    "them" for more.
    """
    return "it" if len(ordered_items) == 1 else "them"


def _name_with_quantity(name: str, quantity: int) -> str:
    """Names an item with the quantity when there is more than one, e.g.
    "2 × Lemonade".
    """
    return name if quantity == 1 else f"{quantity} × {name}"


def _name_day(day: date) -> str:
    """Names a day as fuelr prints the day, e.g. "Thu 17 Dec", in bold."""
    return _style_text(f"{day:%a} {day.day} {day:%b}", _BOLD)


def _explain_reasons_for_no_main(
    reasons_for_no_main: picker.ReasonsItemsAreLeftOut, credit_pence: int
) -> str:
    """Explains in words why fuelr proposes no main for a day."""
    required_dietary_labels = reasons_for_no_main.required_dietary_labels
    if not reasons_for_no_main.reasons_items_are_left_out:
        return f"the menu has no {_name_items(required_dietary_labels, 'mains')}"
    reasons_in_words = _explain_reasons_items_are_left_out(
        reasons_for_no_main, credit_pence
    )
    return (
        f"every {_name_items(required_dietary_labels, 'main')} "
        f"{_join_in_words(reasons_in_words, 'or')}"
    )


def _explain_reasons_items_are_left_out(
    reasons_items_are_left_out: picker.ReasonsItemsAreLeftOut, credit_pence: int
) -> list[str]:
    """Explains in words each reason that an item is left out, e.g. "is sold out".

    The explanations are in the order in which the picker checks an item.
    """
    # A reason has one explanation, except `CONTAINS_ALLERGEN_OF_USER`, which has
    # one explanation for each set of the user's allergens that an item contains,
    # e.g. "contains milk" and "contains milk and sesame". One explanation for
    # the allergens of all the items together, e.g. "contains milk or sesame",
    # would not say whether an item contains milk, sesame, or milk and sesame.
    explanations = {
        picker.ReasonItemIsLeftOut.SOLD_OUT: ["is sold out"],
        # The sets of allergens are sorted by the number of allergens and then
        # by the names of the allergens, e.g. "contains milk", "contains sesame",
        # and then "contains milk and sesame". The sets of allergens have no
        # order, so without the sort `propose` could print the explanations in
        # a different order on each run.
        picker.ReasonItemIsLeftOut.CONTAINS_ALLERGEN_OF_USER: [
            f"contains {_name_allergens(allergens)}"
            for allergens in sorted(
                reasons_items_are_left_out.allergens_of_user_in_each_item,
                key=lambda allergens: (len(allergens), _name_allergens(allergens)),
            )
        ],
        picker.ReasonItemIsLeftOut.HAS_NO_ALLERGEN_DATA: [
            "has no allergen information"
        ],
        picker.ReasonItemIsLeftOut.HAS_ALLERGEN_NAME_UNKNOWN_TO_FUELR: [
            "lists an allergen under a name that fuelr does not know"
        ],
        picker.ReasonItemIsLeftOut.EXCLUDED_BY_PROFILE: [
            "contains a food or drink you avoid"
        ],
        picker.ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT: [
            f"costs more than your credit of {_to_pounds(credit_pence)}"
        ],
        # A required option is an option group from which Feedr makes the user
        # take a choice, e.g. "Served with". A choice fits the user's Feedr
        # profile when the choice passes the allergen filter and the dietary
        # filter, which use the allergens and the dietary preferences that the
        # user has set in their Feedr profile.
        picker.ReasonItemIsLeftOut.HAS_REQUIRED_OPTION_WITHOUT_FITTING_CHOICE: [
            "has a required option with no choice that fits your Feedr profile"
        ],
        picker.ReasonItemIsLeftOut.HAS_REQUIRED_OPTION_EXCLUDED_BY_PROFILE: [
            "has a required option with no choice that fits your fuelr profile"
        ],
    }
    return [
        explanation
        for reason in picker.ReasonItemIsLeftOut
        if reason in reasons_items_are_left_out.reasons_items_are_left_out
        for explanation in explanations[reason]
    ]


def _name_items(required_dietary_labels: frozenset[str], noun: str) -> str:
    """Names the items that have the dietary labels, e.g. "Kosher mains"."""
    # The names are the names that Feedr's profile page gives to the dietary
    # preferences.
    names_of_required_labels = [
        name
        for label, name in _DIETARY_NAMES.items()
        if label in required_dietary_labels and label != "noRefinedSugar"
    ]
    if names_of_required_labels:
        noun = f"{_join_in_words(names_of_required_labels, 'and')} {noun}"
    if "noRefinedSugar" in required_dietary_labels:
        noun = f"{noun} with no added refined sugar"
    return noun


def _name_allergens(allergens: frozenset[str]) -> str:
    """Names the allergens in alphabetical order, e.g. "milk, sesame, and tree nuts".

    The names are the names that Feedr's web app gives to the allergens.
    """
    return _join_in_words(
        sorted(feedr.ALLERGEN_NAMES_IN_WEB_APP[allergen] for allergen in allergens),
        "and",
    )


def _join_in_words(words: list[str], conjunction: str) -> str:
    """Joins words into a list such as "Vegan, Vegetarian, and Halal"."""
    if len(words) <= 2:
        return f" {conjunction} ".join(words)
    # A comma inside a word, e.g. in "contains celery, milk, and sesame", could
    # be read as the separator between two words. The separator is therefore a
    # semicolon when a word has a comma. The last word is not checked, because
    # the last word comes after the conjunction, and no separator comes after
    # the conjunction.
    separator = ";" if any("," in word for word in words[:-1]) else ","
    return f"{separator} ".join([*words[:-1], f"{conjunction} {words[-1]}"])


def _to_pounds(pence: int) -> str:
    return f"£{pence // 100}.{pence % 100:02d}"


def _right_align_price(pence: int) -> str:
    """Right-aligns a price in the price column, so that the pence line up."""
    return f"{_to_pounds(pence):>{_PRICE_COLUMN_WIDTH}}"


def _style_text(text: str, style: str) -> str:
    """Adds the codes that make a terminal show the text in a style."""
    if not _should_style_output():
        return text
    return f"\x1b[{style}m{text}\x1b[0m"


def _should_style_output() -> bool:
    """Says whether fuelr's output goes to a terminal that shows styles."""
    # Style the output only when the output goes to a terminal. A terminal reads
    # the style codes and shows bold or coloured text. Anything else that
    # receives the output would show the style codes as text such as "[1m", for
    # example the notification of the daily scheduled job, which runs without a
    # terminal. Also leave the output plain for a user who has set NO_COLOR to
    # any value, which is the convention (https://no-color.org) for asking
    # command-line tools for plain text.
    return sys.stdout.isatty() and not os.environ.get("NO_COLOR")
