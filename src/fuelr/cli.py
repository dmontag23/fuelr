"""The `fuelr` command."""

import argparse
import getpass
import os
import sys
from datetime import date

import httpx
import keyring.errors

from fuelr import core, feedr, llm, picker, store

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
        description=(
            "Picks and orders your weekly Feedr lunches to fit your nutrition goals."
        ),
    )
    commands = parser.add_subparsers(dest="command", required=True, metavar="command")
    commands.add_parser("login", help="sign in to Feedr").set_defaults(run=login)
    commands.add_parser(
        "propose", help="propose a lunch for each day that is open for ordering"
    ).set_defaults(run=propose)
    ask_parser = commands.add_parser(
        "ask", help="ask about the menu of a day, or change the lunch of a day"
    )
    ask_parser.add_argument(
        "message",
        nargs="+",
        help=(
            "your question or change in your own words, with the day, "
            'for example "swap the main for the beef on Tuesday"'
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
        run(**arguments)
    except core.NoLunchProposalForDay as error:
        print(
            "fuelr has no lunch proposal to approve for day "
            f"{error.day_of_month} of the month. "
            "Run `fuelr propose` to see the lunch proposals.",
            file=sys.stderr,
        )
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
    """Proposes a lunch for each open lunch day and prints the lunch proposals."""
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
            for lunch_proposal in lunch_proposals
        )
    )


def ask(message: list[str]) -> None:
    """Answers a message about the lunch of one day and prints the reply."""
    # The words of a message that the user typed without quotes reach fuelr as
    # separate arguments, e.g. `fuelr ask no drink on Tuesday`.
    reply = core.respond_to_message(" ".join(message))
    if isinstance(reply, core.DayIsUnclear):
        print(_ask_which_day(reply))
        return
    parts = []
    if reply.answer:
        parts.append(reply.answer)
    if reply.reason_lunch_is_not_changed is not None:
        parts.append(_explain_why_lunch_is_not_changed(reply))
    if reply.lunch_proposal is not None:
        parts.append(_describe_lunch_proposal(reply.lunch_proposal))
    if not parts:
        parts.append(
            "fuelr found no question and no change about "
            f"{_name_day(reply.day)} in your message."
        )
    print("\n\n".join(parts))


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
        if isinstance(lunch, core.OrderedLunch):
            print(_describe_ordered_lunch(lunch))
        else:
            print(_describe_lunch_not_ordered(lunch))
    if nothing_was_approved:
        print(
            "There is nothing to approve. Run `fuelr propose` for new lunch proposals."
        )


def _describe_lunch_proposal(lunch_proposal: picker.LunchProposal) -> str:
    """Describes a lunch proposal in lines of text.

    Each kind of information has one style: the day is bold, the vendor is cyan,
    the total against the credit is green, and a day with no lunch is yellow.
    """
    day = _name_day(lunch_proposal.day)
    if lunch_proposal.reasons_for_no_main is not None:
        reasons = _explain_reasons_for_no_main(
            lunch_proposal.reasons_for_no_main, lunch_proposal.credit_pence
        )
        lines = [
            day,
            f"  {_style_text(f'No lunch proposed, because {reasons}.', _YELLOW)}",
        ]
    else:
        vendor_name = _style_text(lunch_proposal.picks[0].item.vendor_name, _CYAN)
        lines = [f"{day} · {vendor_name}"]
        for pick in lunch_proposal.picks:
            lines.extend(_describe_pick(pick))
        total_pence = sum(pick.price_pence for pick in lunch_proposal.picks)
        total = _style_text(_right_align_price(total_pence), _BOLD_GREEN)
        credit = _style_text(
            f"of your {_to_pounds(lunch_proposal.credit_pence)} credit", _GREEN
        )
        lines.append(f"{total}  {credit}")
    # An item that the user asked for through `ask` can fail to be added on a
    # later run of `propose` too, e.g. because the item has sold out since.
    for included_item_not_added in lunch_proposal.included_items_not_added:
        explanation = _explain_why_included_item_was_not_added(included_item_not_added)
        lines.append(f"  {_style_text(explanation, _YELLOW)}")
    for option_choice_not_used in lunch_proposal.option_choices_not_used:
        explanation = _explain_why_option_choice_was_not_used(option_choice_not_used)
        lines.append(f"  {_style_text(explanation, _YELLOW)}")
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


def _explain_why_lunch_is_not_changed(reply: core.ReplyAboutDay) -> str:
    """Explains in a sentence why `ask` did not change the lunch of a day."""
    day = _name_day(reply.day)
    reason = reply.reason_lunch_is_not_changed
    if reason is core.ReasonLunchIsNotChanged.MENU_IS_NOT_AVAILABLE:
        explanation = f"Feedr has no menu for {day}."
    elif reason is core.ReasonLunchIsNotChanged.DAY_HAS_ORDER:
        explanation = (
            f"fuelr did not change the lunch, because {day} already has an order "
            "on Feedr. To change the lunch, cancel the order on Feedr's website "
            "and ask again."
        )
    else:
        explanation = (
            f"fuelr did not change the lunch, because ordering for {day} has closed."
        )
    return _style_text(explanation, _YELLOW)


def _explain_why_included_item_was_not_added(
    included_item_not_added: picker.IncludedItemNotAdded,
) -> str:
    """Explains in a sentence why an item that the user asked for was not added,
    e.g. "Fries was not added, because Fries is sold out."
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
    return f"{name} was not added, because {name} {why_not}."


def _describe_ordered_lunch(lunch: core.OrderedLunch) -> str:
    """Describes a lunch that Feedr has ordered in lines of text.

    The styles are the styles of a lunch proposal. An amount that Feedr charges
    to the user is yellow.
    """
    vendor_name = _style_text(lunch.picks[0].item.vendor_name, _CYAN)
    lines = [f"{_name_day(lunch.day)} · {vendor_name}"]
    for pick in lunch.picks:
        lines.extend(_describe_pick(pick))
    if lunch.cost is None:
        total_pence = sum(pick.price_pence for pick in lunch.picks)
        total = _style_text(_right_align_price(total_pence), _BOLD_GREEN)
        lines.append(f"{total}  {_style_text('ordered', _GREEN)}")
        could_not_read_cost = _style_text(
            "fuelr could not read what Feedr charged for the order. "
            "Look at the order on Feedr's website.",
            _YELLOW,
        )
        lines.append(f"  {could_not_read_cost}")
        return "\n".join(lines)
    paid_by_credit = _style_text(
        _right_align_price(lunch.cost.paid_by_credit_pence), _BOLD_GREEN
    )
    lines.append(
        f"{paid_by_credit}  {_style_text('ordered and paid by your credit', _GREEN)}"
    )
    # fuelr never orders a lunch that costs more than the credit of the day.
    # The credit can still pay less than the whole order, e.g. when the credit
    # went down between the moment fuelr read the credit and the moment Feedr
    # placed the order. Feedr then potentially takes the rest from the money
    # that the user has added to their Feedr wallet.
    if lunch.cost.paid_by_user_pence > 0:
        paid_by_user = _right_align_price(lunch.cost.paid_by_user_pence)
        lines.append(_style_text(f"{paid_by_user}  charged to you", _YELLOW))
    return "\n".join(lines)


def _describe_lunch_not_ordered(lunch: core.LunchNotOrdered) -> str:
    """Describes in lines of text why a proposed lunch was not ordered."""
    reason = lunch.reason
    if reason is core.ReasonLunchIsNotOrdered.FEEDR_DID_NOT_CONFIRM_ORDER:
        # Feedr could still place the order, so the sentence does not say that
        # the lunch was not ordered.
        explanation = (
            "Feedr has not confirmed the order. Look at your orders on Feedr's "
            "website before you run `fuelr approve` again."
        )
    elif reason is core.ReasonLunchIsNotOrdered.DAY_HAS_ORDER:
        explanation = "Not ordered, because the day already has an order on Feedr."
    elif reason is core.ReasonLunchIsNotOrdered.ORDERING_IS_CLOSED:
        explanation = "Not ordered, because ordering for the day has closed."
    elif reason is core.ReasonLunchIsNotOrdered.FEEDR_DID_NOT_PLACE_ORDER:
        explanation = (
            "Not ordered, because Feedr refused the order. "
            f"{lunch.error_returned_by_feedr}"
        )
    else:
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
        else:
            why_not = (
                f"{lunch.name_of_pick} can no longer be ordered "
                "with the proposed options"
            )
        explanation = (
            f"Not ordered, because {why_not}. "
            "Run `fuelr propose` for a new lunch proposal."
        )
    return f"{_name_day(lunch.day)}\n  {_style_text(explanation, _YELLOW)}"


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


def _describe_pick(pick: feedr.OrderItem) -> list[str]:
    """Describes one item of a lunch in lines of text.

    The first line has the item. Each option choice for the item has a line of
    its own under the item, e.g. "Served with: Steamed rice".
    """
    # Put the price before the name of the item, so that the prices form one
    # column. A price that came after the name could not be lined up, because
    # a vendor can put emoji in the name of an item, for example "Mango lassi 🥭",
    # and terminals do not agree on how wide an emoji is.
    price = _right_align_price(pick.item.price_pence * pick.quantity)
    lines = [f"{price}  {_name_with_quantity(pick.item.name, pick.quantity)}"]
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
    names = {
        "vegan": "Vegan",
        "vegetarian": "Vegetarian",
        "halal": "Halal",
        "kosher": "Kosher",
    }
    names_of_required_labels = [
        name for label, name in names.items() if label in required_dietary_labels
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
