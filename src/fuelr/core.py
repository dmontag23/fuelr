"""What the `propose` and `approve` commands do.

The output of the commands is in cli.py.
"""

import enum
import json
import sqlite3
from collections.abc import Collection, Iterator
from contextlib import closing
from dataclasses import dataclass, replace
from datetime import date, datetime
from functools import partial

import httpx

from fuelr import feedr, llm, picker, store

# What the model is told when the model judges the sides of a menu.
_SIDE_JUDGING_INSTRUCTIONS = """\
You judge the sides on the menu of an office lunch service. An app proposes a \
lunch from the menu and uses the rest of the lunch's credit on sides and \
drinks. The app leaves out every side that you judge to be eaten only with \
other food.

For each side, answer true when a person would eat the side on its own, as a \
dish or a snack. Answer false when a person would eat the side only with other \
food.

Answer true for, e.g., fries, chips, a bag of crisps, slaw, mochi, and other \
desserts. Answer false for sauces, dips, dressings, and garnishes, e.g. a green \
chutney or green chillies, and for a side of plain rice.

The input is a JSON list of the sides. Each side has a key, the name that the \
vendor gives the side, and the vendor's short description of the side. The \
description can repeat the name. Answer with the key of every side.
"""

# What the model is told when the model finds the lunch day that a message to
# `ask` is about.
_DAY_FINDING_INSTRUCTIONS = """\
You find the lunch day that a user's message is about. The input is JSON with \
the message, today's date, and the lunch days that the user can ask about, \
each with a key.

In days, give the key of each lunch day that the message could mean:
- A date, e.g. "the 15th" or "15 December", means the lunch day on that date.
- A weekday, e.g. "Tuesday", means the first lunch day on that weekday. When \
the message says which week, e.g. "Tuesday next week", the weekday means the \
lunch day on that weekday in that week. "Next Tuesday" can mean either of two \
lunch days, so give the key of each.
- "Today" and "tomorrow" mean the lunch day on that date.
Give no key when the message names no day. Never give the key of a day that \
the message does not name.
"""

# What the model is told when the model answers a message to `ask` about the
# lunch of one day.
_DAY_REPLY_INSTRUCTIONS = """\
You help a user with their office lunch for one day. An app proposes the \
lunch: a main, and then sides and drinks that use the rest of the user's \
credit for the day. The user can ask a question about the day's menu, or ask \
the app to change the lunch.

The input is JSON with these fields:
- message: what the user wrote.
- day: the day of the lunch.
- credit: the user's credit for the day. The app never proposes a lunch that \
costs more than the credit.
- menu: every item on the menu of the day. Each item has a key, a category \
(main, side, or drink), the vendor's name and short description, the price, \
the allergens that the vendor declares, which are null when the vendor gives \
no allergen information, the dietary labels, whether the item is sold out, \
and whether the item has options, such as a choice of base.
- lunch: the items of the lunch that the app proposes now, by key, each with \
a quantity and the options chosen for the item. The list is empty when the \
app proposes no lunch.
- earlier_changes: the changes that the user asked for earlier for this day, \
in the form of your answer.
- options: only when you opened items, the options of those items. Each \
option group has a key, a name, the number of choices that the user has to \
take, the maximum number of choices that the user can take, which is null \
when there is no maximum, and its choices. Each choice has a key, a name, a \
price, the allergens, and the dietary labels.

The menu does not list the options of an item. When you need the options of \
items to answer the message or to make the change, e.g. to list the bases of \
a bowl, to change a base, or to find the mains that come with chicken, give \
the items in items_to_open and leave everything else empty. Open only the \
items that the message needs. The app then sends the message again with the \
options of those items.

When the message asks to change the lunch, give only the change that the \
message asks for. The app keeps the earlier changes, and picks the main and \
fills the credit itself.
- included_items: each item that the user asks for, with how many of the item \
the lunch should have. For "another lemonade", when the lunch has one \
lemonade, give the lemonade with 2.
- option_groups of an included item: each option group of the item that the \
user asks to change, with every choice that the group should have, also the \
choices of the lunch that stay. For "focaccia instead of the greens", give \
the focaccia and the other base of the lunch. An empty list of choices \
removes the choices of a group that the user can leave empty, e.g. "no \
sauce". Keep to the maximum number of choices of each group. The app makes \
the choices of the other option groups.
- left_out_items: each item that the user asks to remove or does not want.
- To swap an item for another, include the new item and leave out the old one.
- number_of_sides and number_of_drinks: how many sides or drinks the lunch \
should have, when the message asks for a number of sides or drinks, e.g. 0 \
drinks for "no drink", or 0 drinks and one more side than the lunch has for \
"another side instead of the drink". Otherwise null.
- forget_earlier_changes: true when the user asks to undo the earlier \
changes, e.g. "go back to the original lunch". The app then forgets the \
earlier changes before it makes the change that you give.

When the message asks a question, answer the question in answer, from the \
menu, the lunch, and the options. Keep the answer short, in plain text \
without Markdown, because the app prints the answer in a terminal. You do not \
know the user's allergies or dietary preferences, which the app checks \
itself, so never say that an item or a choice is safe for the user to eat. \
When the message names an item or a choice that the menu or the options do \
not have, or that could be more than one, change nothing and say so in \
answer.

When the message asks for no change, give empty lists, nulls, and false. When \
the message asks for a change and nothing else, leave answer empty.
"""

# The sentence with which `LLMError` reports an answer that fuelr cannot read,
# e.g. an answer that does not match the answer schema, or an answer that names
# a choice that fuelr has not sent.
_UNREADABLE_ANSWER = "fuelr could not read the response sent by OpenAI."


class ReasonLunchIsNotOrdered(enum.Enum):
    """Why `approve` did not order a proposed lunch."""

    DAY_HAS_ORDER = enum.auto()
    ORDERING_IS_CLOSED = enum.auto()
    PICK_IS_NOT_ON_MENU = enum.auto()
    PICK_CANNOT_BE_PROPOSED = enum.auto()
    PICK_CANNOT_BE_ORDERED_WITH_PROPOSED_OPTIONS = enum.auto()
    LUNCH_COSTS_MORE_THAN_CREDIT = enum.auto()
    FEEDR_DID_NOT_PLACE_ORDER = enum.auto()
    FEEDR_DID_NOT_CONFIRM_ORDER = enum.auto()


@dataclass(frozen=True)
class OrderedLunch:
    """A proposed lunch that `approve` ordered."""

    day: date
    # The items that Feedr ordered, with the prices at the time of the order.
    picks: list[feedr.OrderItem]
    # What Feedr charged for the order. None when Feedr placed the order and
    # fuelr could not read what the order cost.
    cost: feedr.OrderCost | None


@dataclass(frozen=True)
class PickThatCannotBeProposed:
    """A pick of a proposed lunch that `propose` would no longer propose."""

    item: feedr.MenuItem
    reasons: picker.ReasonsItemsAreLeftOut
    # The credit of the day, which the explanation "costs more than your
    # credit" needs.
    credit_pence: int


@dataclass(frozen=True)
class PriceAboveCredit:
    """The price of a proposed lunch that costs more than the credit of the day."""

    price_pence: int
    credit_pence: int


@dataclass(frozen=True)
class LunchNotOrdered:
    """A proposed lunch that `approve` did not order."""

    day: date
    reason: ReasonLunchIsNotOrdered
    # The name of the pick that kept the lunch from being ordered. None unless
    # the reason is `PICK_IS_NOT_ON_MENU` or
    # `PICK_CANNOT_BE_ORDERED_WITH_PROPOSED_OPTIONS`.
    name_of_pick: str | None = None
    # None unless the reason is `PICK_CANNOT_BE_PROPOSED`.
    pick_that_cannot_be_proposed: PickThatCannotBeProposed | None = None
    # None unless the reason is `LUNCH_COSTS_MORE_THAN_CREDIT`.
    price_above_credit: PriceAboveCredit | None = None
    # The error that Feedr returned for the order. None unless the reason is
    # `FEEDR_DID_NOT_PLACE_ORDER`.
    error_returned_by_feedr: str | None = None


@dataclass(frozen=True)
class DayIsUnclear:
    """A message to `ask` for which fuelr cannot tell which lunch day the message
    is about.
    """

    # The lunch days that the message could mean, e.g. two Tuesdays. Empty when
    # the message names no lunch day that the user can ask about.
    days_message_could_mean: list[date]
    # The lunch days that the user can ask about. Empty when fuelr has saved no
    # lunch proposal for a day that Feedr still lists.
    days_to_ask_about: list[date]


class ReasonLunchIsNotChanged(enum.Enum):
    """Why `ask` did not change the lunch of a day."""

    MENU_IS_NOT_AVAILABLE = enum.auto()
    DAY_HAS_ORDER = enum.auto()
    ORDERING_IS_CLOSED = enum.auto()


@dataclass(frozen=True)
class ReplyAboutDay:
    """What `ask` replies to a message about the lunch of one day."""

    day: date
    # The model's answer to a question in the message. Empty when the message
    # asks no question.
    answer: str
    # The changed lunch proposal. None when the message asks for no change or
    # the lunch was not changed.
    lunch_proposal: picker.LunchProposal | None
    # Why the lunch was not changed. None when the lunch was changed or the
    # message asks for no change.
    reason_lunch_is_not_changed: ReasonLunchIsNotChanged | None


@dataclass(frozen=True)
class _ChangeToLunch:
    """The change to the lunch of one day that a message asks for."""

    included_items: list[picker.IncludedItem]
    left_out_items: list[picker.LeftOutItem]
    number_of_sides: int | None
    number_of_drinks: int | None
    forget_earlier_changes: bool


class NoLunchProposalForDay(Exception):
    """A day that the user gave to `approve` has no lunch proposal to approve."""

    def __init__(self, day_of_month: int) -> None:
        super().__init__(day_of_month)
        self.day_of_month = day_of_month


def propose_lunches() -> list[picker.LunchProposal]:
    """Proposes a lunch for each lunch day that is open and has no order yet.

    Saves the lunch proposals and returns the lunch proposals in the order of
    the days.
    """
    # Read the OpenAI API key before anything else, so that a missing key is
    # reported at once. Otherwise a missing key would be reported only when a
    # menu has a side that the model has not judged yet, which can first happen
    # in a run of the daily scheduled job, which runs without user interaction.
    openai_api_key = _load_openai_api_key()
    with feedr.client() as http:
        session = _renew_saved_session(http)
        user = feedr.canteen_user(http, session)
        menus = []
        for lunch_day in user.lunch_days:
            if not lunch_day.menu_is_published or lunch_day.has_order:
                continue
            menu = feedr.day_menu(http, session, lunch_day)
            if menu is None or not menu.orders_are_open:
                continue
            menus.append(menu)
        with closing(store.connect()) as db:
            # When OpenAI fails, e.g. because OpenAI cannot be reached or does
            # not accept the key, `propose` stops before `propose` saves any
            # lunch proposal, so the lunch proposals of the earlier run stay
            # saved. Without the judgements of the model, `propose` could
            # propose a sauce or a garnish, which the user could then approve
            # without noticing.
            core_ids_of_sides_not_eaten_on_their_own = (
                _find_sides_not_eaten_on_their_own(http, db, openai_api_key, menus)
            )
            # Make each lunch with the changes that the user asked for to the
            # lunch of the day through `ask`, so that a change stays when
            # `propose` runs again.
            overrides_by_feedr_date = {
                lunch_proposal.feedr_date: lunch_proposal.overrides
                for lunch_proposal in store.load_lunch_proposals(db, user.user_id)
            }
            lunch_proposals = [
                picker.propose_lunch(
                    menu,
                    user,
                    partial(feedr.option_groups, http, session),
                    core_ids_of_sides_not_eaten_on_their_own,
                    overrides_by_feedr_date.get(
                        menu.lunch_day.date, picker.LunchOverrides()
                    ),
                )
                for menu in menus
            ]
            store.save_lunch_proposals(
                db,
                user.user_id,
                lunch_proposals,
                [lunch_day for lunch_day in user.lunch_days if lunch_day.has_order],
            )
    return lunch_proposals


def approve_lunch_proposals(
    days_of_month: Collection[int] = (),
) -> Iterator[OrderedLunch | LunchNotOrdered]:
    """Orders the lunch proposals that the user has not approved yet.

    Orders only the lunch proposals for the given days of the month, e.g. 17
    for the next lunch on the 17th. Orders every lunch proposal when no day is
    given. Raises `NoLunchProposalForDay` before anything is ordered when a
    given day has no lunch proposal.

    Gives what happened to each lunch proposal as soon as it is known, in the
    order of the days. A caller that shows each result straight away has then
    told the user about every order that Feedr placed, even when a later order
    fails, for example because the network goes down.
    """
    with feedr.client() as http:
        session = _renew_saved_session(http)
        user = feedr.canteen_user(http, session)
        lunch_days = {lunch_day.date: lunch_day for lunch_day in user.lunch_days}
        with closing(store.connect()) as db:
            lunch_proposals = _select_lunch_proposals(
                [
                    lunch_proposal
                    for lunch_proposal in store.load_lunch_proposals(db, user.user_id)
                    # A lunch proposal with no picks has nothing to order.
                    if not lunch_proposal.is_ordered and lunch_proposal.picks
                ],
                days_of_month,
            )
            for lunch_proposal in lunch_proposals:
                yield _approve_lunch_proposal(
                    http,
                    session,
                    db,
                    user,
                    lunch_days.get(lunch_proposal.feedr_date),
                    lunch_proposal,
                )


def _select_lunch_proposals(
    lunch_proposals: list[store.SavedLunchProposal], days_of_month: Collection[int]
) -> list[store.SavedLunchProposal]:
    """Selects the lunch proposals for the days of the month that the user named.

    Returns every lunch proposal when the user named no day.
    """
    if not days_of_month:
        return lunch_proposals
    # The lunch proposals are in the order of the days, so the first lunch
    # proposal on a day of the month is the next lunch on that day of the
    # month. A later lunch on the same day of the month is a month away.
    next_lunch_proposals: dict[int, store.SavedLunchProposal] = {}
    for lunch_proposal in lunch_proposals:
        next_lunch_proposals.setdefault(lunch_proposal.day.day, lunch_proposal)
    for day_of_month in days_of_month:
        if day_of_month not in next_lunch_proposals:
            raise NoLunchProposalForDay(day_of_month)
    return sorted(
        (next_lunch_proposals[day_of_month] for day_of_month in set(days_of_month)),
        key=lambda lunch_proposal: lunch_proposal.day,
    )


def _approve_lunch_proposal(
    http: httpx.Client,
    session: feedr.Session,
    db: sqlite3.Connection,
    user: feedr.CanteenUser,
    lunch_day: feedr.LunchDay | None,
    lunch_proposal: store.SavedLunchProposal,
) -> OrderedLunch | LunchNotOrdered:
    """Orders one lunch proposal, unless the lunch can no longer be ordered.

    `lunch_day` is the day of the lunch proposal in Feedr's list of lunch days,
    and None when Feedr no longer lists the day.
    """
    day = lunch_proposal.day
    if lunch_day is None or not lunch_day.menu_is_published:
        return LunchNotOrdered(day, ReasonLunchIsNotOrdered.ORDERING_IS_CLOSED)
    # The user can order on Feedr's website after `propose` has saved a lunch
    # proposal. A second order for the day would give the user two lunches.
    if lunch_day.has_order:
        return LunchNotOrdered(day, ReasonLunchIsNotOrdered.DAY_HAS_ORDER)
    # Read the menu of the day again, because the menu, the user's Feedr
    # profile, and the credit can all change between the proposal and the
    # order. Every pick has to pass the checks of `propose` again with what
    # Feedr says now, so that `approve` never orders an item that `propose`
    # would no longer propose, such as a main that has since sold out.
    menu = feedr.day_menu(http, session, lunch_day)
    if menu is None or not menu.orders_are_open:
        return LunchNotOrdered(day, ReasonLunchIsNotOrdered.ORDERING_IS_CLOSED)
    items_by_item_id = {item.item_id: item for item in menu.items}
    order_items = []
    for pick in lunch_proposal.picks:
        item = items_by_item_id.get(pick.item_id)
        if item is None:
            return LunchNotOrdered(
                day, ReasonLunchIsNotOrdered.PICK_IS_NOT_ON_MENU, name_of_pick=pick.name
            )
        reasons = picker.find_reasons_item_cannot_be_proposed(
            item, user, menu.credit_pence
        )
        if reasons is not None:
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.PICK_CANNOT_BE_PROPOSED,
                pick_that_cannot_be_proposed=PickThatCannotBeProposed(
                    item, reasons, menu.credit_pence
                ),
            )
        option_choices = picker.find_proposed_option_choices(
            item,
            [(choice.group_id, choice.choice_id) for choice in pick.option_choices],
            user,
            partial(feedr.option_groups, http, session),
        )
        if option_choices is None:
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.PICK_CANNOT_BE_ORDERED_WITH_PROPOSED_OPTIONS,
                name_of_pick=item.name,
            )
        order_items.append(feedr.OrderItem(item, option_choices, pick.quantity))
    # An order above the credit is charged to the user. Each pick costs no
    # more than the credit, but the picks can together cost more than the
    # credit, because a price or the credit can change between the proposal and
    # the order.
    price_pence = sum(order_item.price_pence for order_item in order_items)
    if price_pence > menu.credit_pence:
        return LunchNotOrdered(
            day,
            ReasonLunchIsNotOrdered.LUNCH_COSTS_MORE_THAN_CREDIT,
            price_above_credit=PriceAboveCredit(price_pence, menu.credit_pence),
        )
    try:
        cost = feedr.place_order(http, session, menu, order_items)
    except feedr.OrderNotConfirmed:
        return LunchNotOrdered(day, ReasonLunchIsNotOrdered.FEEDR_DID_NOT_CONFIRM_ORDER)
    except feedr.OrderNotPlaced as error:
        return LunchNotOrdered(
            day,
            ReasonLunchIsNotOrdered.FEEDR_DID_NOT_PLACE_ORDER,
            error_returned_by_feedr=str(error),
        )
    store.mark_lunch_proposal_as_ordered(db, user.user_id, day)
    return OrderedLunch(day, order_items, cost)


def respond_to_message(message: str) -> DayIsUnclear | ReplyAboutDay:
    """Answers a message about the lunch of one day, and makes the change that the
    message asks for.

    The message has to name the day. A question about the menu of the day gets
    an answer and changes nothing. A change is saved with the earlier changes
    of the day, and the lunch of the day is made again from the menu with the
    changes.
    """
    openai_api_key = _load_openai_api_key()
    with feedr.client() as http:
        session = _renew_saved_session(http)
        user = feedr.canteen_user(http, session)
        published_lunch_days = {
            lunch_day.date: lunch_day
            for lunch_day in user.lunch_days
            if lunch_day.menu_is_published
        }
        with closing(store.connect()) as db:
            # The user can ask about each day of a saved lunch proposal that
            # Feedr still lists. `propose` saves a lunch proposal for each day
            # that is open for ordering, also for a day with no lunch, so the
            # saved lunch proposals name each day as the user's office sees
            # the day, e.g. "Tue 15 Dec", without a request to Feedr for each
            # day.
            lunch_proposals = [
                lunch_proposal
                for lunch_proposal in store.load_lunch_proposals(db, user.user_id)
                if lunch_proposal.feedr_date in published_lunch_days
            ]
            days_to_ask_about = [
                lunch_proposal.day for lunch_proposal in lunch_proposals
            ]
            if not lunch_proposals:
                return DayIsUnclear([], [])
            days = _ask_model_to_find_days(
                http,
                openai_api_key,
                message,
                datetime.now(user.timezone).date(),
                days_to_ask_about,
            )
            # The model never picks a day for the user. A message that names no
            # day, or that could mean two days, e.g. "Tuesday" when Feedr lists
            # two Tuesdays, gets the question "which day?".
            if len(days) != 1:
                return DayIsUnclear(days, days_to_ask_about)
            (lunch_proposal,) = [
                lunch_proposal
                for lunch_proposal in lunch_proposals
                if lunch_proposal.day == days[0]
            ]
            day = lunch_proposal.day
            lunch_day = published_lunch_days[lunch_proposal.feedr_date]
            menu = feedr.day_menu(http, session, lunch_day)
            if menu is None:
                return ReplyAboutDay(
                    day, "", None, ReasonLunchIsNotChanged.MENU_IS_NOT_AVAILABLE
                )
            answer, change = _ask_model_about_day(
                http, session, openai_api_key, message, menu, lunch_proposal
            )
            if change is None:
                return ReplyAboutDay(day, answer, None, None)
            # `approve` cannot change an order yet, so a changed lunch for a day
            # that has an order could not be ordered. A second order for the
            # day would give the user two lunches.
            if lunch_day.has_order:
                return ReplyAboutDay(
                    day, answer, None, ReasonLunchIsNotChanged.DAY_HAS_ORDER
                )
            if not menu.orders_are_open:
                return ReplyAboutDay(
                    day, answer, None, ReasonLunchIsNotChanged.ORDERING_IS_CLOSED
                )
            changed_lunch_proposal = picker.propose_lunch(
                menu,
                user,
                partial(feedr.option_groups, http, session),
                _find_sides_not_eaten_on_their_own(http, db, openai_api_key, [menu]),
                _apply_change(lunch_proposal.overrides, change),
            )
            store.save_lunch_proposal(db, user.user_id, changed_lunch_proposal)
            return ReplyAboutDay(day, answer, changed_lunch_proposal, None)


def _ask_model_to_find_days(
    http: httpx.Client,
    openai_api_key: str,
    message: str,
    today: date,
    days_to_ask_about: list[date],
) -> list[date]:
    """Asks the model which of the lunch days that the user can ask about the
    message could mean.

    Returns the days in order. Returns no day when the message names no day.
    """
    days_by_key = {
        f"day_{number}": day for number, day in enumerate(days_to_ask_about, start=1)
    }
    answer = llm.ask_model(
        http,
        openai_api_key,
        _DAY_FINDING_INSTRUCTIONS,
        json.dumps(
            {
                "message": message,
                # Today's date at the user's office, which "today" and
                # "tomorrow" in the message are relative to.
                "today": _name_date(today),
                "lunch_days": [
                    {"key": key, "date": _name_date(day)}
                    for key, day in days_by_key.items()
                ],
            },
            ensure_ascii=False,
        ),
        {
            "type": "object",
            "properties": {
                "days": {
                    "type": "array",
                    "items": {"type": "string", "enum": list(days_by_key)},
                }
            },
            "required": ["days"],
            "additionalProperties": False,
        },
    )
    keys = answer.get("days")
    if not isinstance(keys, list) or not all(key in days_by_key for key in keys):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    return sorted({days_by_key[key] for key in keys})


def _ask_model_about_day(
    http: httpx.Client,
    session: feedr.Session,
    openai_api_key: str,
    message: str,
    menu: feedr.DayMenu,
    lunch_proposal: store.SavedLunchProposal,
) -> tuple[str, _ChangeToLunch | None]:
    """Asks the model to answer a message about the lunch of one day.

    Returns the model's answer to a question in the message, which is empty
    when the message asks no question, and the change that the message asks
    for, which is None when the message asks for no change.

    Feedr's menu does not list the choices of an option group, so the model
    first answers with the items whose options the model needs, e.g. the steak
    for "which bases does the steak come with?", or every main for "which mains
    come with chicken?". fuelr then reads the option groups of those items, as
    Feedr's web app does when the user opens an item, and asks the model again
    with the option groups.
    """
    # The input and the answer name each item, option group, and choice by a
    # short key, e.g. "item_1", in place of Feedr's id, which is longer. The
    # answer schema lists the keys of the items, so the model can only name an
    # item that fuelr has sent. The answer schema gives only the form of the
    # keys of option groups and choices, e.g. "choice_17", because OpenAI
    # accepts at most 1,000 listed values in one answer schema. The model can
    # open every item with options on a day's menu, e.g. 35 items, and one item
    # can have 7 option groups with 24 choices between them, so a list of the
    # keys of every option group and choice could hold more than 1,000 keys.
    # `_read_reply_about_day` checks that each key names an option group or a
    # choice that fuelr has sent.
    items_by_key = {
        f"item_{number}": item for number, item in enumerate(menu.items, start=1)
    }
    keys_by_item_id = {item.item_id: key for key, item in items_by_key.items()}
    overrides = lunch_proposal.overrides
    given: dict = {
        "message": message,
        "day": _name_date(lunch_proposal.day),
        "credit": _to_pounds(menu.credit_pence),
        "menu": [
            {
                "key": key,
                "category": item.category.value,
                "name": item.name,
                "description": item.short_description,
                "price": _to_pounds(item.price_pence),
                "allergens": _name_allergens(item.allergens),
                "dietary_labels": sorted(item.dietary_labels),
                "sold_out": item.is_sold_out,
                "has_options": item.has_option_groups,
            }
            for key, item in items_by_key.items()
        ],
        # An item that the menu no longer lists has no key, so the model is not
        # told about the item.
        "lunch": [
            {
                "item": keys_by_item_id[pick.item_id],
                "quantity": pick.quantity,
                "options": [
                    f"{choice.group_name}: {choice.name}"
                    for choice in pick.option_choices
                ],
            }
            for pick in lunch_proposal.picks
            if pick.item_id in keys_by_item_id
        ],
        "earlier_changes": {
            "included_items": [
                {
                    "item": keys_by_item_id[included_item.item_id],
                    "quantity": included_item.quantity,
                    "options": [
                        f"{option_group.group_name}: {choice.name}"
                        for option_group in included_item.option_groups
                        for choice in option_group.choices
                    ]
                    + [
                        f"{option_group.group_name}: no choice"
                        for option_group in included_item.option_groups
                        if not option_group.choices
                    ],
                }
                for included_item in overrides.included_items
                if included_item.item_id in keys_by_item_id
            ],
            "left_out_items": [
                keys_by_item_id[left_out_item.item_id]
                for left_out_item in overrides.left_out_items
                if left_out_item.item_id in keys_by_item_id
            ],
            "number_of_sides": overrides.number_of_sides,
            "number_of_drinks": overrides.number_of_drinks,
        },
    }
    answer = llm.ask_model(
        http,
        openai_api_key,
        _DAY_REPLY_INSTRUCTIONS,
        json.dumps(given, ensure_ascii=False),
        _day_reply_schema(
            list(items_by_key),
            [key for key, item in items_by_key.items() if item.has_option_groups],
            offers_option_groups=False,
        ),
    )
    keys_of_items_to_open = _read_items_to_open(answer, items_by_key)
    if not keys_of_items_to_open:
        return _read_reply_about_day(answer, items_by_key, {}, {})
    option_groups_by_key: dict[str, tuple[str, feedr.OptionGroup]] = {}
    choices_by_key: dict[str, tuple[str, feedr.OptionChoice]] = {}
    options_of_opened_items = []
    for item_key in keys_of_items_to_open:
        option_groups = []
        for option_group in feedr.option_groups(http, session, items_by_key[item_key]):
            group_key = f"group_{len(option_groups_by_key) + 1}"
            option_groups_by_key[group_key] = (item_key, option_group)
            choices = []
            for choice in option_group.choices:
                choice_key = f"choice_{len(choices_by_key) + 1}"
                choices_by_key[choice_key] = (group_key, choice)
                choices.append(
                    {
                        "key": choice_key,
                        "name": choice.name,
                        "price": _to_pounds(choice.price_pence),
                        "allergens": _name_allergens(choice.allergens),
                        "dietary_labels": sorted(choice.dietary_labels),
                    }
                )
            option_groups.append(
                {
                    "key": group_key,
                    "name": option_group.name,
                    "number_of_required_choices": (
                        option_group.number_of_required_choices
                    ),
                    "maximum_number_of_choices": option_group.maximum_number_of_choices,
                    "choices": choices,
                }
            )
        options_of_opened_items.append(
            {"item": item_key, "option_groups": option_groups}
        )
    given["options"] = options_of_opened_items
    # The second request offers no item to open, so the model answers.
    answer = llm.ask_model(
        http,
        openai_api_key,
        _DAY_REPLY_INSTRUCTIONS,
        json.dumps(given, ensure_ascii=False),
        _day_reply_schema(
            list(items_by_key), [], offers_option_groups=bool(option_groups_by_key)
        ),
    )
    return _read_reply_about_day(
        answer, items_by_key, option_groups_by_key, choices_by_key
    )


def _day_reply_schema(
    item_keys: list[str], keys_of_items_to_open: list[str], offers_option_groups: bool
) -> dict:
    """The answer schema for the model's answer to a message about one day.

    The schema offers `items_to_open` only when `keys_of_items_to_open` names
    an item, because a list of keys in a schema cannot be empty. The schema
    offers the option groups of an included item only when `offers_option_groups`
    is true, which is when fuelr has sent option groups, because before then the
    model has no key of an option group to give.
    """
    properties_of_included_item: dict = {
        "item": {"type": "string", "enum": item_keys},
        "quantity": {"type": "integer"},
    }
    if offers_option_groups:
        properties_of_included_item["option_groups"] = {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "group": {"type": "string", "pattern": "^group_[0-9]+$"},
                    "choices": {
                        "type": "array",
                        "items": {"type": "string", "pattern": "^choice_[0-9]+$"},
                    },
                },
                "required": ["group", "choices"],
                "additionalProperties": False,
            },
        }
    properties: dict = {
        "answer": {"type": "string"},
        "included_items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": properties_of_included_item,
                "required": list(properties_of_included_item),
                "additionalProperties": False,
            },
        },
        "left_out_items": {
            "type": "array",
            "items": {"type": "string", "enum": item_keys},
        },
        "number_of_sides": {"type": ["integer", "null"]},
        "number_of_drinks": {"type": ["integer", "null"]},
        "forget_earlier_changes": {"type": "boolean"},
    }
    if keys_of_items_to_open:
        properties["items_to_open"] = {
            "type": "array",
            "items": {"type": "string", "enum": keys_of_items_to_open},
        }
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def _read_items_to_open(
    answer: dict, items_by_key: dict[str, feedr.MenuItem]
) -> list[str]:
    """Reads the keys of the items that the model opened."""
    keys = answer.get("items_to_open", [])
    if not isinstance(keys, list) or not all(
        key in items_by_key and items_by_key[key].has_option_groups for key in keys
    ):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    # `dict.fromkeys` drops a key that the model gave twice and keeps the order.
    return list(dict.fromkeys(keys))


def _read_reply_about_day(
    answer: dict,
    items_by_key: dict[str, feedr.MenuItem],
    option_groups_by_key: dict[str, tuple[str, feedr.OptionGroup]],
    choices_by_key: dict[str, tuple[str, feedr.OptionChoice]],
) -> tuple[str, _ChangeToLunch | None]:
    """Reads the model's answer and the change from the response of the model."""
    # OpenAI returns an answer that matches the answer schema. fuelr still
    # checks the answer, because a change is saved and stays for every later
    # run of `propose`. The schema gives only the form of the keys of option
    # groups and choices, so fuelr checks that each option group is an option
    # group of the item that the answer names, and that each choice is a choice
    # of the option group.
    try:
        text = answer["answer"]
        included_items = [
            (
                items_by_key[included_item["item"]],
                included_item["quantity"],
                tuple(
                    _read_chosen_option_group(
                        option_group,
                        included_item["item"],
                        option_groups_by_key,
                        choices_by_key,
                    )
                    for option_group in included_item.get("option_groups", [])
                ),
            )
            for included_item in answer["included_items"]
        ]
        left_out_items = [items_by_key[key] for key in answer["left_out_items"]]
        numbers = [answer["number_of_sides"], answer["number_of_drinks"]]
        forget_earlier_changes = answer["forget_earlier_changes"]
    except (KeyError, TypeError, ValueError) as error:
        raise llm.LLMError(_UNREADABLE_ANSWER) from error
    if (
        not isinstance(text, str)
        or not all(type(quantity) is int for _, quantity, _ in included_items)
        or not all(
            number is None or (type(number) is int and number >= 0)
            for number in numbers
        )
        or not isinstance(forget_earlier_changes, bool)
    ):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    change = _ChangeToLunch(
        included_items=[
            picker.IncludedItem(item.item_id, item.name, quantity, option_groups)
            for item, quantity, option_groups in included_items
            if quantity >= 1
        ],
        # An item that the user wants none of, e.g. after "no lemonade", is
        # left out.
        left_out_items=[
            picker.LeftOutItem(item.item_id, item.name)
            for item in left_out_items
            + [item for item, quantity, _ in included_items if quantity < 1]
        ],
        number_of_sides=numbers[0],
        number_of_drinks=numbers[1],
        forget_earlier_changes=forget_earlier_changes,
    )
    if change == _ChangeToLunch([], [], None, None, False):
        return text, None
    return text, change


def _read_chosen_option_group(
    option_group: dict,
    item_key: str,
    option_groups_by_key: dict[str, tuple[str, feedr.OptionGroup]],
    choices_by_key: dict[str, tuple[str, feedr.OptionChoice]],
) -> picker.ChosenOptionGroup:
    """Reads the choices that the model gave for one option group of an item.

    Raises KeyError when a key names no option group or choice that fuelr has
    sent, and ValueError when the option group is not an option group of the
    item, or a choice is not a choice of the option group.
    """
    group_key = option_group["group"]
    group_item_key, feedr_option_group = option_groups_by_key[group_key]
    choices = [choices_by_key[choice_key] for choice_key in option_group["choices"]]
    if group_item_key != item_key or any(
        choice_group_key != group_key for choice_group_key, _ in choices
    ):
        raise ValueError(group_key)
    return picker.ChosenOptionGroup(
        group_id=feedr_option_group.group_id,
        group_name=feedr_option_group.name,
        choices=tuple(
            picker.ChosenChoice(choice.choice_id, choice.name) for _, choice in choices
        ),
    )


def _name_allergens(allergens: frozenset[str] | None) -> list[str] | None:
    """Names the allergens that a vendor declares as Feedr's web app names them.

    Returns None when the vendor gives no allergen information.
    """
    if allergens is None:
        return None
    return sorted(
        feedr.ALLERGEN_NAMES_IN_WEB_APP.get(allergen, allergen)
        for allergen in allergens
    )


def _apply_change(
    overrides: picker.LunchOverrides, change: _ChangeToLunch
) -> picker.LunchOverrides:
    """Adds a change that the user asked for to the earlier changes of the day.

    A change to an item replaces an earlier change to the same item, e.g. an
    item that the user left out earlier and asks for now is no longer left out.
    """
    if change.forget_earlier_changes:
        overrides = picker.LunchOverrides()
    # Each dictionary keeps the order in which the user asked for the items.
    # Asking for an item again, e.g. "another lemonade", keeps the item in its
    # place and changes the quantity.
    included_items = {
        included_item.item_id: included_item
        for included_item in overrides.included_items
    }
    left_out_items = {
        left_out_item.item_id: left_out_item
        for left_out_item in overrides.left_out_items
    }
    for included_item in change.included_items:
        left_out_items.pop(included_item.item_id, None)
        earlier_included_item = included_items.get(included_item.item_id)
        if earlier_included_item is not None:
            # A change to the choices of one option group, e.g. another base,
            # keeps the choices that the user asked for earlier from the other
            # option groups of the item, e.g. a sauce.
            option_groups = {
                option_group.group_id: option_group
                for option_group in earlier_included_item.option_groups
                + included_item.option_groups
            }
            included_item = replace(
                included_item, option_groups=tuple(option_groups.values())
            )
        included_items[included_item.item_id] = included_item
    for left_out_item in change.left_out_items:
        included_items.pop(left_out_item.item_id, None)
        left_out_items[left_out_item.item_id] = left_out_item
    return picker.LunchOverrides(
        included_items=tuple(included_items.values()),
        left_out_items=tuple(left_out_items.values()),
        number_of_sides=overrides.number_of_sides
        if change.number_of_sides is None
        else change.number_of_sides,
        number_of_drinks=overrides.number_of_drinks
        if change.number_of_drinks is None
        else change.number_of_drinks,
    )


def _name_date(day: date) -> str:
    """Names a day in full for the model, e.g. "Tuesday 15 December 2026"."""
    return f"{day:%A} {day.day} {day:%B %Y}"


def _to_pounds(pence: int) -> str:
    return f"£{pence // 100}.{pence % 100:02d}"


def _find_sides_not_eaten_on_their_own(
    http: httpx.Client,
    db: sqlite3.Connection,
    openai_api_key: str,
    menus: list[feedr.DayMenu],
) -> frozenset[str]:
    """Finds the sides on the menus that a person eats only with other food.

    Returns the ids of the sides. Asks the model to judge the sides that the
    model has not judged before, in one request for each menu, and saves the
    judgements.
    """
    is_eaten_on_its_own = store.load_side_judgements(db)
    for menu in menus:
        # The sides to judge are keyed by Feedr's id for the side, because the
        # database saves one judgement for each id.
        sides_to_judge = {
            item.core_id: item
            for item in menu.items
            if item.category is feedr.ItemCategory.SIDE
            and item.core_id not in is_eaten_on_its_own
        }
        if not sides_to_judge:
            continue
        side_judgements = _ask_model_to_judge_sides(
            http, openai_api_key, list(sides_to_judge.values())
        )
        # Save the judgements of each menu as soon as the model answers, so
        # that a later failure, e.g. OpenAI not answering for the next menu,
        # does not make the model judge the same sides again.
        store.save_side_judgements(db, side_judgements)
        for side_judgement in side_judgements:
            is_eaten_on_its_own[side_judgement.core_id] = (
                side_judgement.is_eaten_on_its_own
            )
    return frozenset(
        item.core_id
        for menu in menus
        for item in menu.items
        if item.category is feedr.ItemCategory.SIDE
        and not is_eaten_on_its_own[item.core_id]
    )


def _ask_model_to_judge_sides(
    http: httpx.Client, openai_api_key: str, sides: list[feedr.MenuItem]
) -> list[store.SideJudgement]:
    """Asks the model whether a person eats each of the sides on its own."""
    # The input and the answer name each side by a short key, e.g. "side_1",
    # in place of Feedr's id for the side, e.g. "64c0ffee0000000000000104",
    # which would make the input and the answer longer. The answer schema lists
    # every key as required, so OpenAI returns a judgement for every side.
    sides_by_key = {
        f"side_{number}": side for number, side in enumerate(sides, start=1)
    }
    answer = llm.ask_model(
        http,
        openai_api_key,
        _SIDE_JUDGING_INSTRUCTIONS,
        json.dumps(
            [
                {"key": key, "name": side.name, "description": side.short_description}
                for key, side in sides_by_key.items()
            ],
            ensure_ascii=False,
        ),
        {
            "type": "object",
            "properties": {key: {"type": "boolean"} for key in sides_by_key},
            "required": list(sides_by_key),
            "additionalProperties": False,
        },
    )
    # OpenAI returns an answer that matches the answer schema. fuelr still
    # checks the answer, because `propose` saves each judgement and uses the
    # judgement for every later menu that lists the side.
    if not all(isinstance(answer.get(key), bool) for key in sides_by_key):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    return [
        store.SideJudgement(side.core_id, side.name, answer[key])
        for key, side in sides_by_key.items()
    ]


def _load_openai_api_key() -> str:
    """Reads the OpenAI API key that the operator saved.

    No command asks for the key, because saving the key is part of installing
    fuelr, which the operator does, and not something that a user does.
    """
    openai_api_key = store.load_openai_api_key()
    if openai_api_key is None:
        raise llm.LLMError(
            "An OpenAI API key has not been configured. "
            "The README's install steps explain how to configure one."
        )
    return openai_api_key


def _renew_saved_session(http: httpx.Client) -> feedr.Session:
    """Renews the Feedr session with the saved refresh token."""
    refresh_token = store.load_refresh_token()
    if refresh_token is None:
        raise feedr.FeedrError("You are not signed in to Feedr. Run `fuelr login`.")
    session = feedr.renew_session(http, refresh_token)
    # Cognito can replace the refresh token when Cognito renews a session.
    # Cognito then stops accepting the replaced refresh token, so save the
    # replacement for the next command to use.
    if session.refresh_token != refresh_token:
        store.save_refresh_token(session.refresh_token)
    return session
