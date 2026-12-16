"""What the `propose`, `ask`, and `approve` commands do.

The output of the commands is in cli.py.
"""

import enum
import json
import sqlite3
from collections import Counter
from collections.abc import Collection, Iterator, Mapping
from contextlib import closing
from dataclasses import asdict, dataclass, field, replace
from datetime import date, datetime
from functools import partial

import httpx
import keyring.errors

from fuelr import feedr, llm, order_checks, picker, profile_requests, store
from fuelr.goals import GOAL_AIMS, GOAL_NUTRIENTS, Goal
from fuelr.menus import MenuChecks, MenuPreferences
from fuelr.nutrition import Nutrition

# The first request finds what the message is about. A message can ask about
# one lunch, the user's profile, or both.
_MESSAGE_INSTRUCTIONS = """\
You read a user's message to an office lunch app. The input is JSON with the \
message, today's date, and the lunch days that the user can ask about, each \
with a key. Report only what the user asks for. The app will answer questions \
and ask the user before saving anything in their profile.

Set asks_about_day for a question about a menu or a change to a lunch, even \
when the day is missing ("swap the main") or unavailable. A request about \
the profile alone needs no lunch day. A nutrition goal for a particular \
day is a change to that lunch. For "maximize protein on Tuesday", set \
asks_about_day and give Tuesday, leaving both standing goal lists empty.
Set show_full_menu when the only lunch request is to list the whole menu, \
with or without nutrition figures, e.g. "Show me the full menu with macros \
for Thursday". Also set asks_about_day. The message can still ask about \
the profile. Leave show_full_menu false for a question about part of the \
menu, a comparison, or any change to the lunch.
In days, give the key of each lunch day that the message could mean:
- A date, e.g. "the 15th" or "15 December", means the lunch day on that date.
- A weekday, e.g. "Tuesday", means the first lunch day on that weekday. When \
the message says which week, e.g. "Tuesday next week", the weekday means the \
lunch day on that weekday in that week. "Next Tuesday" can mean either of two \
lunch days, so give the key of each.
- "Today" and "tomorrow" mean the lunch day on that date.
Give no key when the message names no day. Never give the key of a day that \
the message does not name.

Set show_profile when the user asks to see what the app has saved about \
their foods, drinks, or goals. Set use_feedr_profile when the user reports \
an allergy, an intolerance, or a dietary preference such as vegetarian, \
vegan, halal, or kosher. These belong in Feedr. Never turn them into foods, \
drinks, or goals.

Give only standing changes in the following lists. Leave every other list \
empty. A change for a named day, e.g. "no pork on Monday", applies only to \
that lunch. "I don't eat pork" or "no mushrooms" with no day is a standing \
preference. A message can have both parts. For "Is there a higher protein \
main on Tuesday? I'm aiming for 150 g of protein a day" give Tuesday and \
the daily goal.
- foods_not_eaten and drinks_not_drunk contain only names of foods and \
drinks, in the user's words. Avoiding a food, e.g. dairy, applies to every \
item. "I don't drink orange juice" applies only to drinks.
- foods_eaten_again and drinks_drunk_again name only exclusions the user \
explicitly asks to remove.
- goals contains one goal per nutrient the user wants to set or replace. \
Give amounts per day, in kcal or grams. Use target for a specific amount, \
minimize for as little as possible, and maximize for as much as possible. \
Give a positive daily_amount, or null for minimize or maximize without an \
amount. Give priority only when the user gives an order, with 1 first and \
ties allowed. Otherwise give null. When the user changes only the priority \
or amount of an existing goal, give null for the aim and the other field \
that stays the same. For "2,000 kcal and 150 g of protein a day, maximize protein \
first, then minimize calories" give protein_g maximize 150 priority 1 and \
kcal minimize 2000 priority 2.
- goals_to_remove names nutrients whose goals the user asks to remove.
Leave out hard limits, other nutrients, and goals for one day. Never include \
body measurements, age, health information, or reasons in any field.
"""

# What the model is told when the model answers a message to `ask` about the
# lunch of one day.
_DAY_REPLY_INSTRUCTIONS = """\
You help a user with their office lunch for one day. An app proposes the \
lunch within the user's credit for the day, taking account of their goals. \
The user can ask a question about the day's menu, or ask the app to change \
the lunch.

The input is JSON with these fields:
- message: what the user wrote.
- profile: the foods the user does not eat, drinks the user does not drink, \
and daily goals the user has already saved. Use these to answer questions. \
Only handle the part of the message about this lunch. The app handles \
profile requests and standing changes separately. Never claim to save a \
change, place an order, or cancel an order.
- day: the day of the lunch.
- credit: the user's credit for the day. The app never proposes a lunch that \
costs more than the credit.
- menu: every item on the menu of the day. Each item has a key, a category \
(main, side, or drink), the vendor's name and short description, the price, \
the allergens that the vendor declares, which are null when the vendor gives \
no allergen information, the dietary labels, whether the item is sold out, \
and whether the item has options, such as a choice of base.
- lunch: the items of the lunch now, by key, each with a quantity, the \
options chosen for the item, and whether the user ordered the item on Feedr's \
website. The app keeps an item that the user ordered on Feedr's website \
unless the user asks to remove it, and then cancels it. The list is empty \
when the lunch has no items.
- earlier_changes: the changes that the user asked for earlier for this day, \
including goals for this day alone. Those goals take priority over profile \
goals and replace profile goals for the same nutrients.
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
message asks for. A change to a goal lets the app reconsider its picks, \
including the main, but the app keeps items the user specifically requested. \
Other changes keep the rest of the lunch. A main that you include replaces \
the main of the lunch. For a second main, e.g. "add the salad too", include \
the main of the lunch as well. When a change leaves credit, the app suggests \
sides and drinks that fit it.
- included_items: each item that the user asks for, with how many of the item \
the lunch should have. For "another lemonade", when the lunch has one \
lemonade, give the lemonade with 2. If the user explicitly asks to keep \
the main, include that main with its current quantity. Otherwise leave an \
unchanged main out of included_items.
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
drinks for "no drink", one more drink than the lunch has for "another drink", \
or 0 drinks and one more side than the lunch has for "another side instead of \
the drink". Otherwise null.
- forget_earlier_changes: true when the user asks to undo the earlier \
changes, e.g. "go back to the original lunch". The app then forgets the \
earlier changes before it makes the change that you give.
- no_lunch: true when the user asks for no lunch on the day, e.g. "no lunch \
on Thursday, I'm out with friends". false when the user asks for lunch again \
on a day for which the earlier changes ask for no lunch. Otherwise null.
- goals: only goals that the message asks to set or change for this day. \
Give one entry per nutrient. Use maximize for as much as possible, minimize \
for as little as possible, and target for a specific amount. Give amounts in \
kcal or grams for the whole day. The app aims for one third at lunch, so \
"50 g of protein at lunch on Monday" is protein_g target 150 and "2,100 kcal \
for the day on Monday" is kcal target 2100. Give null for daily_amount when \
minimizing or maximizing without an amount. Give priority only for an \
explicit order, starting at 1 with ties allowed, otherwise null. For a change \
to just the priority or amount, leave the aim and other unchanged field null.
- goals_to_remove: the nutrients whose goals for this day the user asks to \
remove, e.g. all the goals in earlier_changes for "use my usual goals".
For a goal alone, leave the item lists empty. The app compares the items \
itself. Leave both goal lists empty for questions, standing goals, and goals \
for another day. Leave out hard limits and unsupported nutrients. Never \
include body measurements, age, health information, or reasons in the reply.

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

    # The user ordered on the day on Feedr's website, and fuelr did not place an
    # order on that same day, so `approve` does not order the lunch that
    # `propose` proposed for the day.
    DAY_HAS_ITEMS_NOT_ORDERED_BY_FUELR = enum.auto()
    ORDERING_IS_CLOSED = enum.auto()
    PICK_IS_NOT_ON_MENU = enum.auto()
    PICK_NEEDS_PROFILE_CHECK = enum.auto()
    PICK_CANNOT_BE_PROPOSED = enum.auto()
    PICK_CANNOT_BE_ORDERED_WITH_PROPOSED_OPTIONS = enum.auto()
    LUNCH_COSTS_MORE_THAN_CREDIT = enum.auto()
    ORDERED_ITEM_CANNOT_BE_CANCELLED = enum.auto()
    FEEDR_DID_NOT_CANCEL_ORDERED_ITEM = enum.auto()
    FEEDR_DID_NOT_PLACE_ORDER = enum.auto()
    FEEDR_DID_NOT_CONFIRM_ORDER = enum.auto()


@dataclass(frozen=True)
class OrderedLunch:
    """A proposed lunch that `approve` ordered, or that `approve` made the order
    of the day on Feedr match.
    """

    day: date
    # The items that Feedr has ordered for the day now, with the prices at the
    # time that fuelr proposed each item. The list is empty when `approve`
    # cancelled every item of the order of the day.
    picks: list[store.SavedPick]
    # The items of the day's order that fuelr did not order and that the user
    # keeps, e.g. a drink that the user added on Feedr's website.
    items_kept_by_user: list[feedr.OrderedItem]
    # Whether the user ordered on the day on Feedr's website, and fuelr did not
    # place an order on that same day. The items that the user keeps are then
    # the lunch, which the items that fuelr ordered are added to.
    ordered_by_user: bool
    # The items of the day's order that `approve` cancelled, because the user
    # changed the lunch through `ask` after fuelr had ordered the lunch, or
    # asked fuelr to cancel an item that fuelr did not order.
    cancelled_items: list[feedr.OrderedItem]
    # What the lunch cost the credit of the day and the user. None when Feedr
    # placed an order and fuelr could not read Feedr's confirmation of the
    # order.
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
    # Whether the lunch proposal changes the order that the day has on Feedr,
    # e.g. an order that fuelr placed for the day. Feedr keeps that order, or
    # the part of that order that `approve` did not cancel.
    changes_order_on_feedr: bool = False
    # The items of the day's order that `approve` cancelled before `approve`
    # stopped, e.g. because Feedr then refused to order the new items.
    cancelled_items: list[feedr.OrderedItem] = field(default_factory=list)
    # The name of the item that kept the lunch from being ordered. None unless
    # the reason is `PICK_IS_NOT_ON_MENU`, `PICK_NEEDS_PROFILE_CHECK`,
    # `PICK_CANNOT_BE_ORDERED_WITH_PROPOSED_OPTIONS`,
    # `ORDERED_ITEM_CANNOT_BE_CANCELLED`, or `FEEDR_DID_NOT_CANCEL_ORDERED_ITEM`.
    name_of_pick: str | None = None
    # The items of the day's order that fuelr did not order. Empty unless the
    # reason is `DAY_HAS_ITEMS_NOT_ORDERED_BY_FUELR`.
    items_not_ordered_by_fuelr: list[feedr.OrderedItem] = field(default_factory=list)
    # None unless the reason is `PICK_CANNOT_BE_PROPOSED`.
    pick_that_cannot_be_proposed: PickThatCannotBeProposed | None = None
    # None unless the reason is `LUNCH_COSTS_MORE_THAN_CREDIT`.
    price_above_credit: PriceAboveCredit | None = None
    # The error that Feedr returned. None unless the reason is
    # `FEEDR_DID_NOT_PLACE_ORDER` or `FEEDR_DID_NOT_CANCEL_ORDERED_ITEM`.
    error_returned_by_feedr: str | None = None


@dataclass(frozen=True)
class ItemsNotOrderedByFuelr:
    """Items of the order of a day that fuelr did not order and that the user
    has not said whether to keep, e.g. a drink that the user added on Feedr's
    website to a lunch that fuelr ordered.

    `ask` and `approve` return the items before they change the day, and change
    nothing, so that the caller asks the user whether to keep each item and
    calls `ask` or `approve` again with the answers. `propose` returns the
    items in place of a lunch proposal for the day, because `propose` runs in
    the daily scheduled job, which runs without user interaction.
    """

    day: date
    items: list[feedr.OrderedItem]


@dataclass(frozen=True)
class AnswersAboutItemsNotOrderedByFuelr:
    """The user's answers about the items of `ItemsNotOrderedByFuelr`."""

    day: date
    # Whether the user keeps each item, by Feedr's id for the item of the order.
    # `approve` cancels each item that the user does not keep.
    keep_by_order_item_id: Mapping[int, bool]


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
    ORDERING_IS_CLOSED = enum.auto()
    SUGGESTION_CHANGED = enum.auto()


@dataclass(frozen=True)
class ReplyAboutDay:
    """What `ask` replies to a message about a lunch or a yes to a suggestion."""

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
    # Whether `approve` has to change the order of the day on Feedr for the
    # changed lunch proposal, e.g. to cancel an item of the order that fuelr
    # placed, to cancel an item that the user asked fuelr to cancel, or to add a
    # side to the lunch that the user ordered on Feedr's website. Feedr keeps
    # the order until `approve` changes the order.
    changes_order_on_feedr: bool = False


@dataclass(frozen=True)
class FullMenu:
    """All the items on a day's menu, with figures per serving and per choice."""

    day: date
    items: list[feedr.MenuItem]
    nutrition_by_id: dict[str, Nutrition]
    choices_by_id: dict[str, dict[str, Nutrition]]


@dataclass(frozen=True)
class ProfileChange:
    """What the user would save with a yes, for the user who asked."""

    user_id: str
    before: store.Profile
    after: store.Profile


class ProfileChanged(Exception):
    """Another change was saved while the user was deciding."""


@dataclass(frozen=True)
class FeedrProfile:
    """The account and both sets of settings the user saw on Feedr."""

    user_id: str
    allergens: frozenset[str]
    required_dietary_labels: frozenset[str]

    @classmethod
    def from_user(cls, user: feedr.CanteenUser) -> FeedrProfile:
        return cls(user.user_id, user.allergens, user.required_dietary_labels)

    def preview(self, request: profile_requests.Request) -> FeedrProfile:
        """Applies only the named settings to the profile read from Feedr."""
        return replace(
            self,
            allergens=(self.allergens | request.add_allergens)
            - request.remove_allergens,
            required_dietary_labels=(self.required_dietary_labels | request.add_labels)
            - request.remove_labels,
        )


@dataclass(frozen=True)
class FeedrProfileUpdate:
    """The checks after a verified update. None means the recalculation failed."""

    recalculated: int | None
    changed_lunches: list[picker.LunchProposal]
    order_warnings: list[order_checks.OrderWarning]


@dataclass(frozen=True)
class MessageReply:
    """The reply to each part of a message.

    A change to one lunch takes effect even if the user says no to the
    standing change in the same message.
    """

    day_reply: (
        DayIsUnclear | FullMenu | ReplyAboutDay | ItemsNotOrderedByFuelr | None
    ) = None
    profile: store.Profile | None = None
    profile_change: ProfileChange | None = None
    use_feedr_profile: bool = False
    feedr_request: profile_requests.Request | None = None
    feedr_profile: FeedrProfile | None = None


@dataclass(frozen=True)
class _ChangeToLunch:
    """The change to the lunch of one day that a message asks for, or that a yes
    to the suggested sides and drinks asks for.
    """

    included_items: list[picker.IncludedItem]
    left_out_items: list[picker.LeftOutItem]
    number_of_sides: int | None
    number_of_drinks: int | None
    forget_earlier_changes: bool
    # True when the message asks for no lunch on the day, and False when the
    # message asks for lunch again. None when the message asks for neither.
    no_lunch: bool | None
    # None keeps the earlier goals of the day. An empty tuple removes them.
    goals: tuple[Goal, ...] | None = None


# A change that changes nothing in the lunch. `ask` makes it when the user has
# answered whether to keep items that fuelr did not order and the message asks
# only a question, so that the lunch is made again with the answers.
_NO_CHANGE_TO_LUNCH = _ChangeToLunch(
    included_items=[],
    left_out_items=[],
    number_of_sides=None,
    number_of_drinks=None,
    forget_earlier_changes=False,
    no_lunch=None,
)


@dataclass(frozen=True)
class _OrderOfDay:
    """The items that Feedr lists as ordered for one day, by who ordered them.

    The items that fuelr did not order, e.g. items that the user ordered on
    Feedr's website, are split by the user's answer about each item.
    """

    items_ordered_by_fuelr: list[feedr.OrderedItem]
    # The items that the user keeps, which are part of the lunch.
    items_kept_by_user: list[feedr.OrderedItem]
    # The items that the user asked fuelr to cancel. `approve` cancels them.
    items_user_asked_to_cancel: list[feedr.OrderedItem]
    # The items that the user has not answered about yet.
    items_without_answer: list[feedr.OrderedItem]
    # Whether the user ordered on the day on Feedr's website, and fuelr did not
    # place an order on that same day. The items that the user keeps are then
    # the lunch, and fuelr adds to the lunch only what the user asks for.
    ordered_by_user: bool

    @property
    def is_users_own_order(self) -> bool:
        """Whether the user ordered on the day on Feedr's website, and fuelr did
        not place an order on that same day, and fuelr has not saved the items
        that the user ordered as the lunch of the day yet: Feedr lists no item
        that fuelr ordered, and the user has answered about none of the items.
        """
        return (
            not self.items_ordered_by_fuelr
            and not self.items_kept_by_user
            and not self.items_user_asked_to_cancel
            and bool(self.items_without_answer)
        )


# The order of a day that has no order on Feedr.
_NO_ORDER_OF_DAY = _OrderOfDay(
    items_ordered_by_fuelr=[],
    items_kept_by_user=[],
    items_user_asked_to_cancel=[],
    items_without_answer=[],
    ordered_by_user=False,
)


@dataclass(frozen=True)
class _DayToChange:
    """What fuelr reads from Feedr to change the lunch of one day."""

    # The lunch proposal of the day as saved.
    lunch_proposal: store.SavedLunchProposal
    # The menu of the day, with the credit and the stock that the order of the
    # day holds. A changed lunch can use them, because `approve` cancels the
    # items of the order that the changed lunch no longer has before `approve`
    # orders the new items, and the items that the user keeps are part of the
    # lunch.
    menu: feedr.DayMenu
    order_of_day: _OrderOfDay


@dataclass(frozen=True)
class _ChangeToOrder:
    """What `approve` does on Feedr to make the order of one day the lunch of a
    lunch proposal.
    """

    day: date
    # The menu of the day, with the credit and the stock that cancelling the
    # items to cancel gives back.
    menu: feedr.DayMenu
    # The lunch that Feedr has ordered once `approve` has made the change, in
    # the order of the lunch proposal.
    lunch: list[store.SavedPick]
    # The items of the order that fuelr did not order and that the user keeps.
    # `approve` does not change them.
    items_kept_by_user: list[feedr.OrderedItem]
    # Whether the user ordered on the day on Feedr's website, and fuelr did not
    # place an order on that same day.
    ordered_by_user: bool
    # The items that fuelr has ordered and that the order keeps, with the items
    # that the user asked fuelr to cancel and then asked for again.
    kept_items: list[feedr.OrderedItem]
    # The items that `approve` cancels: items that fuelr has ordered, and items
    # that the user asked fuelr to cancel.
    items_to_cancel: list[feedr.OrderedItem]
    # The items that `approve` orders.
    order_items: list[feedr.OrderItem]
    # Whether the change changes the order that the day has on Feedr, e.g. an
    # order that fuelr placed for the day.
    changes_order_on_feedr: bool


class NoLunchProposalForDay(Exception):
    """A day that the user gave to `approve` has no lunch proposal to approve."""

    def __init__(self, day_of_month: int) -> None:
        super().__init__(day_of_month)
        self.day_of_month = day_of_month


@dataclass(frozen=True)
class ProposalChange:
    """The items of a new or changed proposal for the daily notification.

    A new day has no previous proposal. An empty tuple means that the picker
    could not propose a lunch.
    """

    day: date
    before: tuple[str, ...] | None
    after: tuple[str, ...]


def daily_proposals() -> list[ProposalChange]:
    """Checks the same menus as `propose` and reports changes saved by this run."""
    with store.lunch_session(daily=True):
        _, changes = _propose_lunches()
    return changes


def propose_lunches() -> list[picker.LunchProposal | ItemsNotOrderedByFuelr]:
    """Proposes a lunch for each lunch day that is open and has no order yet.

    Also proposes a lunch again for a day whose lunch fuelr ordered and the user
    has since changed through `ask`. Saves the lunch proposals and returns the
    lunch proposals in the order of the days.

    For a day whose lunch fuelr ordered and whose order has items that fuelr
    did not order and that the user has not answered about, e.g. a drink that
    the user added on Feedr's website, returns the items in place of a lunch
    proposal and leaves the lunch as it is, because `propose` cannot ask the
    user whether to keep the items.
    """
    proposals, _ = _propose_lunches()
    return proposals


def _propose_lunches() -> tuple[
    list[picker.LunchProposal | ItemsNotOrderedByFuelr], list[ProposalChange]
]:
    # Read the OpenAI API key before anything else, so that a missing key is
    # reported at once. Otherwise a missing key would be reported only when a
    # menu needs a judgement or an estimate, which can first happen
    # in a run of the daily scheduled job, which runs without user interaction.
    openai_api_key = _load_openai_api_key()
    with feedr.client() as http:
        session = _renew_saved_session(http)
        user = feedr.canteen_user(http, session)
        menus_by_feedr_date = {}
        # The order of each day whose lunch fuelr ordered and proposes again.
        orders_of_days_by_feedr_date: dict[str, _OrderOfDay] = {}
        # The items that the user has not answered about, for each day of an
        # order that fuelr placed and that has such items.
        items_without_answer_by_feedr_date: dict[str, ItemsNotOrderedByFuelr] = {}
        lunch_days_with_order = []
        for lunch_day in user.lunch_days:
            if not lunch_day.menu_is_published:
                continue
            if lunch_day.has_order:
                lunch_days_with_order.append(lunch_day)
                continue
            menu = feedr.day_menu(http, session, lunch_day)
            if menu is not None and menu.orders_are_open:
                menus_by_feedr_date[lunch_day.date] = menu
        # The database is opened once the menus of the days without an order are
        # read, so that a run that fails to read from Feedr, e.g. for a user who
        # has not signed in, writes nothing to the Mac.
        with closing(store.connect()) as db:
            saved_lunch_proposals = {
                lunch_proposal.feedr_date: lunch_proposal
                for lunch_proposal in store.load_lunch_proposals(db, user.user_id)
            }
            for lunch_day in lunch_days_with_order:
                saved_lunch_proposal = saved_lunch_proposals.get(lunch_day.date)
                # When the whole lunch comes from Feedr's website, fuelr keeps
                # whatever the user orders there. Read the menu again if fuelr
                # added an item, because the user can cancel just that item.
                if (
                    saved_lunch_proposal is not None
                    and saved_lunch_proposal.ordered_by_user
                    and saved_lunch_proposal.status is store.LunchProposalStatus.ORDERED
                    and not saved_lunch_proposal.order_item_ids
                    and not saved_lunch_proposal.overrides.no_lunch
                ):
                    continue
                # Read the menu of every other day that has an order on Feedr,
                # with the items that Feedr lists as ordered for the day. A day
                # whose lunch the user has changed through `ask` since the lunch
                # was ordered gets a new lunch proposal, which has to follow the
                # menu, as the lunch proposal of a day without an order does,
                # e.g. when an item that the user asked for sells out. For a day
                # with an unconfirmed order, fuelr finds the items that Feedr
                # placed. For a day whose lunch fuelr ordered, fuelr finds the
                # items that the user has added on Feedr's website since. For a
                # day for which fuelr has placed no order, fuelr finds the order
                # that the user placed on Feedr's website.
                menu = feedr.day_menu(http, session, lunch_day)
                if menu is None or not menu.orders_are_open:
                    continue
                # Save the items that Feedr lists as the lunch of a day with no
                # saved lunch proposal. The user placed the order of such a day
                # on Feedr's website, e.g. before any run of `propose` proposed a
                # lunch for the day.
                if saved_lunch_proposal is None:
                    _save_lunch_ordered_by_user(
                        db,
                        user.user_id,
                        menu.delivery_day(user.timezone),
                        lunch_day,
                        menu,
                    )
                    continue
                order_of_day, saved_lunch_proposal = _read_order_of_day(
                    db, user.user_id, saved_lunch_proposal, menu
                )
                # Save the items that the user ordered as the lunch of the day when
                # the user ordered on the day on Feedr's website, and fuelr did
                # not place an order on that same day, e.g. after the user
                # ordered on Feedr's website the lunch that `propose` proposed
                # for the day. `propose` then makes no lunch proposal for the
                # day.
                if order_of_day.is_users_own_order:
                    _save_lunch_ordered_by_user(
                        db, user.user_id, saved_lunch_proposal.day, lunch_day, menu
                    )
                    continue
                # `propose` cannot ask whether to keep an item that fuelr did not
                # order, so the lunch stays as it is, and `approve` asks. The
                # lunch proposal is set to `proposed`, so that `fuelr approve`
                # with no day finds the day.
                if order_of_day.items_without_answer:
                    store.save_order_item_ids(
                        db,
                        user.user_id,
                        saved_lunch_proposal.day,
                        saved_lunch_proposal.order_item_ids,
                        store.LunchProposalStatus.PROPOSED,
                    )
                    items_without_answer_by_feedr_date[lunch_day.date] = (
                        ItemsNotOrderedByFuelr(
                            saved_lunch_proposal.day, order_of_day.items_without_answer
                        )
                    )
                    continue
                if saved_lunch_proposal.status is store.LunchProposalStatus.ORDERED:
                    continue
                menus_by_feedr_date[lunch_day.date] = _menu_for_lunch(
                    menu, order_of_day
                )
                orders_of_days_by_feedr_date[lunch_day.date] = order_of_day
            menus = [
                menus_by_feedr_date[lunch_day.date]
                for lunch_day in user.lunch_days
                if lunch_day.date in menus_by_feedr_date
            ]
            # When OpenAI fails, e.g. because OpenAI cannot be reached or does
            # not accept the key, `propose` stops before `propose` saves any
            # lunch proposal, so the lunch proposals of the earlier run stay
            # saved. Without the judgements of the model, `propose` could
            # propose a sauce or a garnish, which the user could then approve
            # without noticing.
            checks, menus = _check_menus(
                http, session, db, user.user_id, openai_api_key, menus
            )

            # Make each lunch with the changes that the user asked for to the
            # lunch of the day through `ask`, so that a change stays when
            # `propose` runs again.
            lunch_proposals = []
            changes = []
            for menu in menus:
                order_of_day = orders_of_days_by_feedr_date.get(
                    menu.lunch_day.date, _NO_ORDER_OF_DAY
                )
                saved = saved_lunch_proposals.get(menu.lunch_day.date)
                overrides = saved.overrides if saved else picker.LunchOverrides()
                previous = None
                previous_picks = ()
                if saved and saved.status is store.LunchProposalStatus.PROPOSED:
                    previous = saved.picks
                    # Recheck the last picks without recording any automatic
                    # choice as a new request by the user.
                    if previous:
                        previous_picks = _keep_lunch(
                            overrides, previous, keep_free_choices=True
                        ).included_items
                lunch = checks.propose_lunch(
                    http,
                    session,
                    menu,
                    user,
                    overrides,
                    order_of_day.items_kept_by_user,
                    order_of_day.items_user_asked_to_cancel,
                    order_of_day.ordered_by_user,
                    previous_picks=previous_picks,
                )
                lunch_proposals.append(lunch)
                if change := _proposal_change(previous, lunch):
                    changes.append(change)
            store.save_lunch_proposals(
                db,
                user.user_id,
                lunch_proposals,
                [lunch_day for lunch_day in user.lunch_days if lunch_day.has_order],
            )
    lunch_proposals_by_feedr_date = {
        lunch_proposal.lunch_day.date: lunch_proposal
        for lunch_proposal in lunch_proposals
    }
    proposals = [
        lunch_proposals_by_feedr_date.get(lunch_day.date)
        or items_without_answer_by_feedr_date[lunch_day.date]
        for lunch_day in user.lunch_days
        if lunch_day.date in lunch_proposals_by_feedr_date
        or lunch_day.date in items_without_answer_by_feedr_date
    ]
    return proposals, changes


def _proposal_change(
    previous: list[store.SavedPick] | None, lunch: picker.LunchProposal
) -> ProposalChange | None:
    """Ignores changes to prices, nutrition, and the order of the picks."""
    if lunch.overrides.no_lunch:
        return None
    picks = [store.SavedPick.from_order_item(pick) for pick in lunch.picks]
    if previous is not None and Counter(map(_proposal_item_key, previous)) == Counter(
        map(_proposal_item_key, picks)
    ):
        return None
    return ProposalChange(
        lunch.day,
        None if previous is None else tuple(map(_name_pick, previous)),
        tuple(map(_name_pick, picks)),
    )


def _proposal_item_key(
    pick: store.SavedPick,
) -> tuple[str, int, tuple[tuple[str, str, str], ...]]:
    # Both proposals have the ids of the choices. Two choices can have
    # the same name in different groups.
    choices = sorted(
        (choice.group_id, choice.choice_id, choice.name)
        for choice in pick.option_choices
    )
    return pick.core_id, pick.quantity, tuple(choices)


def _name_pick(pick: store.SavedPick) -> str:
    name = pick.name if pick.quantity == 1 else f"{pick.quantity} × {pick.name}"
    if pick.option_choices:
        name += f" ({', '.join(choice.name for choice in pick.option_choices)})"
    return name


def approve_lunch_proposals(
    days_of_month: Collection[int] = (),
) -> Iterator[OrderedLunch | LunchNotOrdered | ItemsNotOrderedByFuelr]:
    """Orders the lunch proposals that the user has not approved yet.

    For a day whose lunch fuelr ordered and the user has since changed through
    `ask`, makes Feedr's order of the day match the changed lunch: cancels the
    items that the changed lunch no longer has, and orders the items that the
    changed lunch adds. Also cancels the items of the order that fuelr did not
    order and that the user asked fuelr to cancel.

    For a day whose lunch fuelr ordered and whose order has items that fuelr
    did not order and that the user has not answered about, gives the items and
    changes nothing for the day. The caller asks the user whether to keep each
    item, and calls `approve_lunch_proposal_after_answers` with the answers.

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
        dates_with_order = {day.date for day in user.lunch_days if day.has_order}
        with closing(store.connect()) as db:
            lunch_proposals = _select_lunch_proposals(
                [
                    lunch_proposal
                    for lunch_proposal in store.load_lunch_proposals(db, user.user_id)
                    # A day that the user names is approved also when the lunch
                    # is ordered, so that `approve` asks whether to keep an item
                    # that the user has added on Feedr's website since.
                    if (
                        lunch_proposal.status is not store.LunchProposalStatus.ORDERED
                        or lunch_proposal.day.day in days_of_month
                    )
                    # A lunch proposal with no picks has nothing to order,
                    # unless fuelr has ordered items for the day that the
                    # changed lunch no longer has, e.g. after the user asked for
                    # no lunch on the day. A day on which the user ordered on
                    # Feedr's website has an order to change too, e.g. a Coke
                    # that the user asked fuelr to cancel, and `fuelr approve
                    # 24` shows the items that the user ordered, also when the
                    # user placed a new order after cancelling the whole lunch.
                    and (
                        lunch_proposal.picks
                        or lunch_proposal.order_item_ids
                        or lunch_proposal.ordered_by_user
                        or (
                            lunch_proposal.day.day in days_of_month
                            and lunch_proposal.feedr_date in dates_with_order
                        )
                    )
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


def approve_lunch_proposal_after_answers(
    answers: AnswersAboutItemsNotOrderedByFuelr,
) -> OrderedLunch | LunchNotOrdered | ItemsNotOrderedByFuelr:
    """Saves the user's answers about the items of a day's order that fuelr did
    not order, and then makes the order of the day match the lunch proposal of
    the day, as `approve_lunch_proposals` does.

    `approve` calls this after `approve_lunch_proposals` gave the items and the
    user answered whether to keep each item. Gives the items again when the
    order has an item that the user has not answered about, e.g. an item that
    the user ordered on Feedr's website while fuelr asked.
    """
    with feedr.client() as http:
        session = _renew_saved_session(http)
        user = feedr.canteen_user(http, session)
        lunch_days = {lunch_day.date: lunch_day for lunch_day in user.lunch_days}
        with closing(store.connect()) as db:
            lunch_proposal = next(
                (
                    lunch_proposal
                    for lunch_proposal in store.load_lunch_proposals(db, user.user_id)
                    if lunch_proposal.day == answers.day
                ),
                None,
            )
            # The lunch proposal of the day can be gone, e.g. after a run of
            # `propose` in the daily scheduled job removed the lunch proposal of
            # a day that has passed.
            if lunch_proposal is None:
                return LunchNotOrdered(
                    answers.day, ReasonLunchIsNotOrdered.ORDERING_IS_CLOSED
                )
            return _approve_lunch_proposal(
                http,
                session,
                db,
                user,
                lunch_days.get(lunch_proposal.feedr_date),
                lunch_proposal,
                answers,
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
    answers: AnswersAboutItemsNotOrderedByFuelr | None = None,
) -> OrderedLunch | LunchNotOrdered | ItemsNotOrderedByFuelr:
    """Orders one lunch proposal, unless the lunch can no longer be ordered.

    For a day whose lunch fuelr has ordered, cancels the items of the order that
    the lunch proposal no longer has, and orders the items that the lunch
    proposal adds. Cancels the items of the order that fuelr did not order and
    that the user asked fuelr to cancel, and keeps the items that the user
    keeps. Gives the items that the user has not answered about, and changes
    nothing, when the order has such items.

    `lunch_day` is the day of the lunch proposal in Feedr's list of lunch days,
    and None when Feedr no longer lists the day. `answers` are the user's
    answers about items that fuelr did not order, which are saved first.
    """
    day = lunch_proposal.day
    # The day has an order on Feedr when fuelr has ordered items for the day, or
    # when the user ordered on the day on Feedr's website.
    changes_order_on_feedr = bool(
        lunch_proposal.order_item_ids or lunch_proposal.ordered_by_user
    )
    if lunch_day is None or not lunch_day.menu_is_published:
        return LunchNotOrdered(
            day, ReasonLunchIsNotOrdered.ORDERING_IS_CLOSED, changes_order_on_feedr
        )
    # Read the menu of the day again, because the menu, the user's Feedr
    # profile, and the credit can all change between the proposal and the
    # order. Every pick has to pass the checks of `propose` again with what
    # Feedr says now, so that `approve` never orders an item that `propose`
    # would no longer propose, such as a main that has since sold out.
    menu = feedr.day_menu(http, session, lunch_day)
    if menu is None or not menu.orders_are_open:
        return LunchNotOrdered(
            day, ReasonLunchIsNotOrdered.ORDERING_IS_CLOSED, changes_order_on_feedr
        )
    order_of_day, lunch_proposal = _read_order_of_day(
        db, user.user_id, lunch_proposal, menu
    )
    if answers is not None:
        order_of_day, lunch_proposal = _save_answers_about_items_not_ordered_by_fuelr(
            db,
            user.user_id,
            lunch_proposal,
            order_of_day,
            answers.keep_by_order_item_id,
        )
        # The answers change the lunch of the day, so the lunch stays as the user
        # saw the lunch, as after a change through `ask`. Without this, a later
        # run of `propose` could pick the lunch of the day again, and replace a
        # main that fuelr has ordered, e.g. when `approve` then fails to cancel
        # an item that the user does not keep.
        lunch_proposal = replace(
            lunch_proposal,
            overrides=_keep_lunch(lunch_proposal.overrides, lunch_proposal.picks),
        )
        store.save_overrides(
            db, user.user_id, lunch_proposal.day, lunch_proposal.overrides
        )
    # The user ordered on the day on Feedr's website, and fuelr did not place an
    # order on that same day, e.g. after a run of `propose` proposed a lunch for
    # the day, and before the next run of `propose`. `approve` does not order
    # the lunch that `propose` proposed, which would give the user two lunches,
    # and the items that the user ordered become the lunch of the day.
    if order_of_day.is_users_own_order:
        _save_lunch_ordered_by_user(db, user.user_id, day, lunch_day, menu)
        return LunchNotOrdered(
            day,
            ReasonLunchIsNotOrdered.DAY_HAS_ITEMS_NOT_ORDERED_BY_FUELR,
            items_not_ordered_by_fuelr=order_of_day.items_without_answer,
        )
    if order_of_day.items_without_answer:
        return ItemsNotOrderedByFuelr(day, order_of_day.items_without_answer)
    # The items that the user keeps stay ordered, unless the user asked for no
    # lunch on the day, which cancels them too.
    items_kept_by_user = (
        [] if lunch_proposal.overrides.no_lunch else order_of_day.items_kept_by_user
    )
    items_kept_by_user_to_cancel = (
        order_of_day.items_kept_by_user if lunch_proposal.overrides.no_lunch else []
    )
    # Feedr's order of the day is the lunch, e.g. after an unconfirmed order that
    # Feedr placed, or for `fuelr approve 24` after the user ordered on the 24th
    # on Feedr's website. The order of the day then needs no change, unless the
    # user asked fuelr to cancel an item that fuelr did not order.
    if (
        lunch_proposal.status is store.LunchProposalStatus.ORDERED
        and not order_of_day.items_user_asked_to_cancel
        and not items_kept_by_user_to_cancel
    ):
        return OrderedLunch(
            day,
            lunch_proposal.picks,
            items_kept_by_user,
            order_of_day.ordered_by_user,
            [],
            feedr.OrderCost(
                paid_by_credit_pence=sum(
                    item.paid_by_credit_pence
                    for item in order_of_day.items_ordered_by_fuelr + items_kept_by_user
                ),
                paid_by_user_pence=0,
            ),
        )
    # The change is a change to an order that the day has on Feedr when Feedr
    # lists items for the day, e.g. the items that fuelr ordered, or the items
    # that the user ordered on Feedr's website.
    changes_order_on_feedr = bool(
        order_of_day.items_ordered_by_fuelr
        or order_of_day.items_kept_by_user
        or order_of_day.items_user_asked_to_cancel
    )
    # The credit for the items of the order that `approve` keeps or orders: the
    # credit of the day without the items that the user keeps, which stay
    # ordered.
    menu = _menu_for_lunch(menu, order_of_day)
    menu = replace(
        menu,
        credit_pence=menu.credit_pence
        - sum(item.paid_by_credit_pence for item in items_kept_by_user),
    )
    # An item that fuelr has ordered stays ordered when the lunch proposal has
    # the same item, with the same quantity and the same option choices. Every
    # other item that fuelr has ordered is cancelled, e.g. a lemonade after the
    # user asked for two still waters in place of the lemonade, and every other
    # pick is ordered. The same holds for an item that the user asked fuelr to
    # cancel: when the user then asked for the item again, e.g. "keep the Coke
    # after all", the order keeps the item, which becomes an item that fuelr
    # ordered.
    items_to_cancel = (
        order_of_day.items_ordered_by_fuelr
        + order_of_day.items_user_asked_to_cancel
        + items_kept_by_user_to_cancel
    )
    # The lunch that Feedr has ordered once `approve` has made the order match
    # the lunch proposal, in the order of the lunch proposal.
    lunch: list[store.SavedPick] = []
    kept_items: list[feedr.OrderedItem] = []
    order_items: list[feedr.OrderItem] = []
    # Approval uses the saved marks and never calls the model. A sauce
    # that the user asked for is allowed, but a food the user avoids is not.
    preferences = _load_menu_preferences(db, user.user_id)
    items_by_core_id = {
        item.core_id: preferences.mark_item(item) for item in menu.items
    }
    for pick in lunch_proposal.picks:
        kept_item = next(
            (
                ordered_item
                for ordered_item in items_to_cancel
                if _key_of_ordered_item(ordered_item) == _key_of_pick(pick)
            ),
            None,
        )
        if kept_item is not None:
            items_to_cancel.remove(kept_item)
            kept_items.append(kept_item)
            lunch.append(pick)
            continue
        item = items_by_core_id.get(pick.core_id)
        if item is None:
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.PICK_IS_NOT_ON_MENU,
                changes_order_on_feedr,
                name_of_pick=pick.name,
            )
        # Changing the profile leaves a day with an order alone. A pending
        # addition to that order may still need checking against the new
        # profile before fuelr can place the order or cancel any other item.
        if preferences.needs_check(item):
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.PICK_NEEDS_PROFILE_CHECK,
                changes_order_on_feedr,
                name_of_pick=item.name,
            )
        reasons = picker.find_reasons_item_cannot_be_proposed(
            item, user, menu.credit_pence
        )
        if reasons is not None:
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.PICK_CANNOT_BE_PROPOSED,
                changes_order_on_feedr,
                pick_that_cannot_be_proposed=PickThatCannotBeProposed(
                    item, reasons, menu.credit_pence
                ),
            )
        option_choices = picker.find_proposed_option_choices(
            item,
            [(choice.group_id, choice.choice_id) for choice in pick.option_choices],
            user,
            partial(preferences.read_option_groups, http, session),
        )
        if option_choices is None:
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.PICK_CANNOT_BE_ORDERED_WITH_PROPOSED_OPTIONS,
                changes_order_on_feedr,
                name_of_pick=item.name,
            )
        order_item = feedr.OrderItem(item, option_choices, pick.quantity)
        order_items.append(order_item)
        lunch.append(store.SavedPick.from_order_item(order_item))
    # Check every item to cancel before `approve` cancels any item, so that an
    # item that Feedr does not let the user cancel leaves the order unchanged.
    for ordered_item in items_to_cancel:
        if not ordered_item.can_cancel:
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.ORDERED_ITEM_CANNOT_BE_CANCELLED,
                changes_order_on_feedr,
                name_of_pick=ordered_item.name,
            )
    # An order above the credit is charged to the user. Each pick costs no
    # more than the credit, but the picks can together cost more than the
    # credit, because a price or the credit can change between the proposal and
    # the order. The credit of the menu includes the credit that the items that
    # fuelr has ordered used, which cancelling the items gives back. An item
    # that the order keeps costs the credit that the item used.
    price_pence = sum(item.paid_by_credit_pence for item in kept_items) + sum(
        order_item.price_pence for order_item in order_items
    )
    if price_pence > menu.credit_pence:
        return LunchNotOrdered(
            day,
            ReasonLunchIsNotOrdered.LUNCH_COSTS_MORE_THAN_CREDIT,
            changes_order_on_feedr,
            price_above_credit=PriceAboveCredit(price_pence, menu.credit_pence),
        )
    return _change_order_of_day(
        http,
        session,
        db,
        user.user_id,
        _ChangeToOrder(
            day,
            menu,
            lunch,
            items_kept_by_user,
            order_of_day.ordered_by_user,
            kept_items,
            items_to_cancel,
            order_items,
            changes_order_on_feedr,
        ),
    )


def _change_order_of_day(
    http: httpx.Client,
    session: feedr.Session,
    db: sqlite3.Connection,
    user_id: str,
    change: _ChangeToOrder,
) -> OrderedLunch | LunchNotOrdered:
    """Makes a change to the order of one day on Feedr.

    Cancels the items to cancel, one request after another, and then places one
    order for the items to order. Records Feedr's ids for the items that fuelr
    has ordered for the day after each step that can fail, so that a later read
    of the order of the day knows which items in Feedr's list of ordered items
    fuelr ordered.
    """
    day = change.day
    ids_of_kept_items = [item.order_item_id for item in change.kept_items]
    cancelled_items: list[feedr.OrderedItem] = []
    for ordered_item in change.items_to_cancel:
        try:
            feedr.cancel_order_item(http, session, ordered_item)
        except feedr.SignInRequired:
            raise
        except (feedr.FeedrError, httpx.HTTPError) as error:
            # The item that Feedr did not cancel stays recorded as an item that
            # fuelr ordered, because Feedr can have cancelled the item without
            # fuelr hearing back, e.g. when the connection drops. A later read
            # of the order of the day finds the item in Feedr's list of ordered
            # items, or does not.
            store.save_order_item_ids(
                db,
                user_id,
                day,
                ids_of_kept_items
                + [
                    item.order_item_id
                    for item in change.items_to_cancel
                    if item not in cancelled_items
                ],
                store.LunchProposalStatus.PROPOSED,
            )
            return LunchNotOrdered(
                day,
                ReasonLunchIsNotOrdered.FEEDR_DID_NOT_CANCEL_ORDERED_ITEM,
                change.changes_order_on_feedr,
                cancelled_items,
                name_of_pick=ordered_item.name,
                error_returned_by_feedr=str(error)
                if isinstance(error, feedr.FeedrError)
                else "Feedr did not answer.",
            )
        cancelled_items.append(ordered_item)
    # The credit that the items that the order keeps used, the items that the
    # user keeps included.
    paid_by_credit_for_kept_items_pence = sum(
        item.paid_by_credit_pence
        for item in change.kept_items + change.items_kept_by_user
    )
    if not change.order_items:
        if not change.kept_items and not change.items_kept_by_user:
            store.save_cancelled_lunch(db, user_id, day)
        else:
            store.save_order_item_ids(
                db, user_id, day, ids_of_kept_items, store.LunchProposalStatus.ORDERED
            )
        return OrderedLunch(
            day,
            change.lunch,
            change.items_kept_by_user,
            change.ordered_by_user,
            cancelled_items,
            feedr.OrderCost(
                paid_by_credit_pence=paid_by_credit_for_kept_items_pence,
                paid_by_user_pence=0,
            ),
        )
    # Record that fuelr sends an order for the lunch before fuelr sends the
    # order, because Feedr can place the order without fuelr hearing back, e.g.
    # when the connection drops. A later read of the order of the day then
    # takes the items of the lunch that Feedr lists as items that fuelr
    # ordered, and `approve` does not order the items again.
    store.save_order_item_ids(
        db, user_id, day, ids_of_kept_items, store.LunchProposalStatus.UNCONFIRMED
    )
    try:
        confirmation = feedr.place_order(http, session, change.menu, change.order_items)
    # Feedr refused the order request because the session has ended, so Feedr
    # places no order.
    except feedr.SignInRequired:
        store.save_order_item_ids(
            db, user_id, day, ids_of_kept_items, store.LunchProposalStatus.PROPOSED
        )
        raise
    except feedr.OrderNotConfirmed:
        return LunchNotOrdered(
            day,
            ReasonLunchIsNotOrdered.FEEDR_DID_NOT_CONFIRM_ORDER,
            change.changes_order_on_feedr,
            cancelled_items,
        )
    except feedr.OrderNotPlaced as error:
        store.save_order_item_ids(
            db, user_id, day, ids_of_kept_items, store.LunchProposalStatus.PROPOSED
        )
        return LunchNotOrdered(
            day,
            ReasonLunchIsNotOrdered.FEEDR_DID_NOT_PLACE_ORDER,
            change.changes_order_on_feedr,
            cancelled_items,
            error_returned_by_feedr=str(error),
        )
    if confirmation is None:
        return OrderedLunch(
            day,
            change.lunch,
            change.items_kept_by_user,
            change.ordered_by_user,
            cancelled_items,
            None,
        )
    # Feedr has placed the order. A confirmation that does not give one id for
    # each item of the order does not tell which items of the order are which,
    # so the order stays unconfirmed until a later read of the order of the day
    # finds the items.
    if len(confirmation.order_item_ids) == len(change.order_items):
        store.save_order_item_ids(
            db,
            user_id,
            day,
            ids_of_kept_items + confirmation.order_item_ids,
            store.LunchProposalStatus.ORDERED,
        )
    return OrderedLunch(
        day,
        change.lunch,
        change.items_kept_by_user,
        change.ordered_by_user,
        cancelled_items,
        feedr.OrderCost(
            paid_by_credit_pence=paid_by_credit_for_kept_items_pence
            + confirmation.cost.paid_by_credit_pence,
            paid_by_user_pence=confirmation.cost.paid_by_user_pence,
        ),
    )


def _read_order_of_day(
    db: sqlite3.Connection,
    user_id: str,
    lunch_proposal: store.SavedLunchProposal,
    menu: feedr.DayMenu,
) -> tuple[_OrderOfDay, store.SavedLunchProposal]:
    """Splits the items that Feedr lists as ordered for the day of a lunch
    proposal into the items that fuelr ordered and the other items.

    fuelr ordered an item when the lunch proposal holds Feedr's id for the item.
    For an unconfirmed order, also takes each other item that is an item of the
    lunch as an item that fuelr ordered, and saves the ids of those items.
    Splits the other items by the user's answer about each item. Returns the
    lunch proposal as saved.
    """
    items_ordered_by_fuelr = [
        item
        for item in menu.ordered_items
        if item.order_item_id in lunch_proposal.order_item_ids
    ]
    items_not_ordered_by_fuelr = [
        item
        for item in menu.ordered_items
        if item.order_item_id not in lunch_proposal.order_item_ids
    ]
    # Only an ordered lunch has to match Feedr's order. A proposed lunch can
    # have a drink that the user has asked for and has yet to approve.
    if lunch_proposal.status is store.LunchProposalStatus.ORDERED:
        # When none of fuelr's items remain, the items on Feedr's website are
        # the lunch. This includes a new order after `approve` cancelled the
        # whole lunch. The old request for no lunch must not cancel it too.
        if (
            menu.ordered_items
            and not items_ordered_by_fuelr
            and (
                not lunch_proposal.ordered_by_user or lunch_proposal.overrides.no_lunch
            )
        ):
            return _save_lunch_ordered_by_user(
                db, user_id, lunch_proposal.day, menu.lunch_day, menu
            )
        # A day without an order gets a fresh proposal. Do not leave out all
        # the items of the old lunch when `propose` next picks the lunch.
        if not menu.ordered_items:
            store.save_cancelled_lunch(db, user_id, lunch_proposal.day)
            return _NO_ORDER_OF_DAY, replace(
                lunch_proposal,
                picks=[],
                order_item_ids=[],
                kept_order_item_ids=[],
                order_item_ids_to_cancel=[],
                ordered_by_user=False,
            )
        if len(items_ordered_by_fuelr) < len(lunch_proposal.order_item_ids):
            lunch_proposal = _remove_cancelled_picks(
                lunch_proposal, items_ordered_by_fuelr
            )
            store.save_lunch_after_website_cancellation(db, user_id, lunch_proposal)
    if lunch_proposal.status is not store.LunchProposalStatus.UNCONFIRMED:
        return (
            _split_order_of_day(
                items_ordered_by_fuelr, items_not_ordered_by_fuelr, lunch_proposal
            ),
            lunch_proposal,
        )
    # fuelr sent an order for the items of the lunch that the items that fuelr
    # had ordered did not cover. An item that Feedr lists and that is one of
    # those items is an item of that order, which Feedr placed. An item that
    # the user has answered about is not, because Feedr listed the item before
    # fuelr sent the order, e.g. a Coke that the user ordered on Feedr's
    # website and keeps, on a day for which fuelr sent an order with a Coke.
    keys_of_items_sent = [_key_of_pick(pick) for pick in lunch_proposal.picks]
    for ordered_item in items_ordered_by_fuelr:
        if _key_of_ordered_item(ordered_item) in keys_of_items_sent:
            keys_of_items_sent.remove(_key_of_ordered_item(ordered_item))
    ids_of_items_with_answer = set(
        lunch_proposal.kept_order_item_ids + lunch_proposal.order_item_ids_to_cancel
    )
    for ordered_item in list(items_not_ordered_by_fuelr):
        if ordered_item.order_item_id in ids_of_items_with_answer:
            continue
        if _key_of_ordered_item(ordered_item) in keys_of_items_sent:
            keys_of_items_sent.remove(_key_of_ordered_item(ordered_item))
            items_not_ordered_by_fuelr.remove(ordered_item)
            items_ordered_by_fuelr.append(ordered_item)
    # Feedr's order is the lunch when Feedr lists every item of the order that
    # fuelr sent. Otherwise Feedr did not place the order, and the lunch is
    # proposed again.
    status = (
        store.LunchProposalStatus.PROPOSED
        if keys_of_items_sent
        else store.LunchProposalStatus.ORDERED
    )
    order_item_ids = [item.order_item_id for item in items_ordered_by_fuelr]
    store.save_order_item_ids(db, user_id, lunch_proposal.day, order_item_ids, status)
    lunch_proposal = replace(
        lunch_proposal, status=status, order_item_ids=order_item_ids
    )
    return (
        _split_order_of_day(
            items_ordered_by_fuelr, items_not_ordered_by_fuelr, lunch_proposal
        ),
        lunch_proposal,
    )


def _remove_cancelled_picks(
    lunch_proposal: store.SavedLunchProposal,
    items_ordered_by_fuelr: list[feedr.OrderedItem],
) -> store.SavedLunchProposal:
    """Removes the picks that the user cancelled on Feedr's website.

    A pick holds the whole quantity of one menu item. Match by the menu item,
    because Feedr's ids for the items of an order can be in a different order
    from the picks, e.g. after `approve` kept a drink and replaced the main.
    """
    core_ids = {item.core_id for item in items_ordered_by_fuelr}
    names_without_core_id = {
        item.name for item in items_ordered_by_fuelr if item.core_id is None
    }
    cancelled = [
        pick
        for pick in lunch_proposal.picks
        if pick.core_id not in core_ids and pick.name not in names_without_core_id
    ]
    cancelled_core_ids = {pick.core_id for pick in cancelled}
    categories = {pick.category for pick in cancelled}
    picks = [
        pick for pick in lunch_proposal.picks if pick.core_id not in cancelled_core_ids
    ]
    # A cancellation replaces an earlier request for the item, or for a
    # number of items of its category. Otherwise "two drinks" could add
    # another drink in place of a lemonade that the user just cancelled.
    overrides = lunch_proposal.overrides
    overrides = replace(
        overrides,
        included_items=tuple(
            item
            for item in overrides.included_items
            if item.core_id not in cancelled_core_ids
        ),
        left_out_items=overrides.left_out_items
        + tuple(picker.LeftOutItem(pick.core_id, pick.name) for pick in cancelled),
        number_of_sides=None
        if feedr.ItemCategory.SIDE in categories
        else overrides.number_of_sides,
        number_of_drinks=None
        if feedr.ItemCategory.DRINK in categories
        else overrides.number_of_drinks,
    )
    return replace(
        lunch_proposal,
        picks=picks,
        overrides=_keep_lunch(overrides, picks),
        order_item_ids=[item.order_item_id for item in items_ordered_by_fuelr],
    )


def _split_order_of_day(
    items_ordered_by_fuelr: list[feedr.OrderedItem],
    items_not_ordered_by_fuelr: list[feedr.OrderedItem],
    lunch_proposal: store.SavedLunchProposal,
) -> _OrderOfDay:
    """Splits the items that fuelr did not order by the user's answers that the
    lunch proposal holds.

    On a day on which the user ordered on Feedr's website, and fuelr did not
    place an order on that same day, fuelr keeps each item that the user
    ordered without asking, e.g. a drink that the user orders for the day on
    Feedr's website later, unless the user asked fuelr to cancel the item.
    """
    items_user_asked_to_cancel = [
        item
        for item in items_not_ordered_by_fuelr
        if item.order_item_id in lunch_proposal.order_item_ids_to_cancel
    ]
    if lunch_proposal.ordered_by_user:
        return _OrderOfDay(
            items_ordered_by_fuelr=items_ordered_by_fuelr,
            items_kept_by_user=[
                item
                for item in items_not_ordered_by_fuelr
                if item not in items_user_asked_to_cancel
            ],
            items_user_asked_to_cancel=items_user_asked_to_cancel,
            items_without_answer=[],
            ordered_by_user=True,
        )
    return _OrderOfDay(
        items_ordered_by_fuelr=items_ordered_by_fuelr,
        items_kept_by_user=[
            item
            for item in items_not_ordered_by_fuelr
            if item.order_item_id in lunch_proposal.kept_order_item_ids
        ],
        items_user_asked_to_cancel=items_user_asked_to_cancel,
        items_without_answer=[
            item
            for item in items_not_ordered_by_fuelr
            if item.order_item_id not in lunch_proposal.kept_order_item_ids
            and item.order_item_id not in lunch_proposal.order_item_ids_to_cancel
        ],
        ordered_by_user=False,
    )


def _save_lunch_ordered_by_user(
    db: sqlite3.Connection,
    user_id: str,
    day: date,
    lunch_day: feedr.LunchDay,
    menu: feedr.DayMenu,
) -> tuple[_OrderOfDay, store.SavedLunchProposal]:
    """Saves the lunch of a day on which the user ordered on Feedr's website, and
    fuelr did not place an order on that same day: the items that Feedr lists
    as ordered for the day, which fuelr keeps without asking.

    The saved lunch replaces an earlier lunch proposal of the day, e.g. the
    lunch that `propose` proposed before the user ordered on Feedr's website,
    so that `approve` does not order that lunch too. Returns the order of the
    day and the lunch proposal as saved.
    """
    order_of_day = _OrderOfDay(
        items_ordered_by_fuelr=[],
        items_kept_by_user=list(menu.ordered_items),
        items_user_asked_to_cancel=[],
        items_without_answer=[],
        ordered_by_user=True,
    )
    store.save_lunch_ordered_by_user(
        db,
        user_id,
        day,
        lunch_day.date,
        _menu_for_lunch(menu, order_of_day).credit_pence,
    )
    return order_of_day, store.SavedLunchProposal(
        day=day,
        feedr_date=lunch_day.date,
        status=store.LunchProposalStatus.ORDERED,
        picks=[],
        overrides=picker.LunchOverrides(),
        order_item_ids=[],
        kept_order_item_ids=[],
        order_item_ids_to_cancel=[],
        ordered_by_user=True,
    )


def _save_answers_about_items_not_ordered_by_fuelr(
    db: sqlite3.Connection,
    user_id: str,
    lunch_proposal: store.SavedLunchProposal,
    order_of_day: _OrderOfDay,
    keep_by_order_item_id: Mapping[int, bool],
) -> tuple[_OrderOfDay, store.SavedLunchProposal]:
    """Saves the user's answers about the items of the order of a day that fuelr
    did not order.

    An answer replaces an earlier answer about the same item. An answer about an
    item that Feedr no longer lists is not saved. Returns the order of the day,
    split by the answers, and the lunch proposal as saved.
    """
    ids_of_items_not_ordered_by_fuelr = {
        item.order_item_id
        for item in order_of_day.items_kept_by_user
        + order_of_day.items_user_asked_to_cancel
        + order_of_day.items_without_answer
    }
    answers = {
        order_item_id: keep
        for order_item_id, keep in keep_by_order_item_id.items()
        if order_item_id in ids_of_items_not_ordered_by_fuelr
    }
    kept_order_item_ids = [
        order_item_id
        for order_item_id in lunch_proposal.kept_order_item_ids
        if order_item_id not in answers
    ] + [order_item_id for order_item_id, keep in answers.items() if keep]
    order_item_ids_to_cancel = [
        order_item_id
        for order_item_id in lunch_proposal.order_item_ids_to_cancel
        if order_item_id not in answers
    ] + [order_item_id for order_item_id, keep in answers.items() if not keep]
    store.save_answers_about_items_not_ordered_by_fuelr(
        db,
        user_id,
        lunch_proposal.day,
        kept_order_item_ids,
        order_item_ids_to_cancel,
    )
    lunch_proposal = replace(
        lunch_proposal,
        kept_order_item_ids=kept_order_item_ids,
        order_item_ids_to_cancel=order_item_ids_to_cancel,
    )
    return (
        _split_order_of_day(
            order_of_day.items_ordered_by_fuelr,
            order_of_day.items_kept_by_user
            + order_of_day.items_user_asked_to_cancel
            + order_of_day.items_without_answer,
            lunch_proposal,
        ),
        lunch_proposal,
    )


def _menu_for_lunch(menu: feedr.DayMenu, order_of_day: _OrderOfDay) -> feedr.DayMenu:
    """The menu of a day for the lunch of the day: the menu as the user could
    order from the menu if the order of the day had none of the items that fuelr
    ordered, that the user keeps, or that the user asked fuelr to cancel.

    The credit is the credit that Feedr gives, plus the credit that those items
    used. Cancelling an item that fuelr ordered or that the user asked fuelr to
    cancel gives the credit of the item back, and an item that the user keeps
    is part of the lunch, which uses the credit of the day. An item that fuelr
    ordered or that the user asked fuelr to cancel is not sold out, e.g. when
    the vendor can serve no more lunches that day, because cancelling the item
    frees the item for the user.
    """
    items_to_free = (
        order_of_day.items_ordered_by_fuelr + order_of_day.items_user_asked_to_cancel
    )
    core_ids_to_free = {item.core_id for item in items_to_free}
    return replace(
        menu,
        credit_pence=menu.credit_pence
        + sum(
            item.paid_by_credit_pence
            for item in items_to_free + order_of_day.items_kept_by_user
        ),
        items=[
            replace(item, is_sold_out=False)
            if item.core_id in core_ids_to_free
            else item
            for item in menu.items
        ],
    )


# What makes two items of an order the same: the menu item, the quantity, and
# the names of the option choices. Feedr names the option choices of an ordered
# item by name, so a pick and an ordered item are compared by the names of
# their option choices.
type _ItemKey = tuple[str | None, int, tuple[str, ...]]


def _key_of_pick(pick: store.SavedPick) -> _ItemKey:
    """The key of a pick, by which the pick is compared with an ordered item."""
    return (
        pick.core_id,
        pick.quantity,
        tuple(sorted(choice.name for choice in pick.option_choices)),
    )


def _key_of_ordered_item(ordered_item: feedr.OrderedItem) -> _ItemKey:
    """The key of an ordered item, by which the item is compared with a pick."""
    return (
        ordered_item.core_id,
        ordered_item.quantity,
        tuple(sorted(ordered_item.option_choice_names)),
    )


def _order_matches_lunch(
    items_ordered_by_fuelr: list[feedr.OrderedItem], picks: list[feedr.OrderItem]
) -> bool:
    """Whether the items that fuelr has ordered for a day are the picks of a
    lunch, each with the same quantity and the same option choices.
    """
    return Counter(map(_key_of_ordered_item, items_ordered_by_fuelr)) == Counter(
        _key_of_pick(store.SavedPick.from_order_item(pick)) for pick in picks
    )


def respond_to_message(
    message: str, answers: AnswersAboutItemsNotOrderedByFuelr | None = None
) -> MessageReply:
    """Answers a message about a lunch, the user's profile, or both.

    A standing change waits for a yes and a call to `save_profile_change`.
    The user can ask about their profile even with no lunch day to ask about.

    A request about a lunch has to name the day. A question about the menu gets
    an answer and changes nothing. A change is saved with the earlier changes
    of the day, and the lunch of the day is made again from the menu with the
    changes.

    A request for the full menu alone skips the order of the day. Otherwise,
    when the order of the day has items that fuelr did not order and that the
    user has not answered about, e.g. a drink that the user added on Feedr's
    website, gives the items and changes nothing. The caller asks the user
    whether to keep each item and calls this again with the same message and
    `answers`, which name the day that the first call found. The answers are
    saved, and the lunch is made again with them, also for a message that asks
    only a question.
    """
    # Resolve explicit requests about Feedr settings locally. Neither the
    # message nor the settings from Feedr belong in a model request.
    if answers is None and (request := profile_requests.parse_request(message)):
        if request.action in ("list", "clarify"):
            return MessageReply(feedr_request=request)
        with feedr.client() as http:
            user = feedr.canteen_user(http, _renew_saved_session(http))
        return MessageReply(
            feedr_request=request, feedr_profile=FeedrProfile.from_user(user)
        )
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
            profile = store.load_profile(db, user.user_id)
            if answers is None:
                days, show_full_menu, reply = _ask_model_about_message(
                    http,
                    openai_api_key,
                    message,
                    datetime.now(user.timezone).date(),
                    days_to_ask_about,
                    user.user_id,
                    profile,
                )
                if days is None:
                    return reply
            # The first call found the day of the message, so the model is not
            # asked again. The caller keeps any standing change from that call.
            else:
                days = [answers.day] if answers.day in days_to_ask_about else []
                show_full_menu = False
                reply = MessageReply()
            # The model never picks a day for the user. A message that names no
            # day, or that could mean two days, e.g. "Tuesday" when Feedr lists
            # two Tuesdays, gets the question "which day?".
            if len(days) != 1:
                return replace(reply, day_reply=DayIsUnclear(days, days_to_ask_about))
            (lunch_proposal,) = [
                lunch_proposal
                for lunch_proposal in lunch_proposals
                if lunch_proposal.day == days[0]
            ]
            menu = feedr.day_menu(
                http, session, published_lunch_days[lunch_proposal.feedr_date]
            )
            if menu is None:
                return replace(
                    reply,
                    day_reply=ReplyAboutDay(
                        lunch_proposal.day,
                        "",
                        None,
                        ReasonLunchIsNotChanged.MENU_IS_NOT_AVAILABLE,
                    ),
                )
            if show_full_menu:
                checks, (menu,) = _check_menus(
                    http, session, db, user.user_id, openai_api_key, [menu]
                )
                return replace(
                    reply,
                    day_reply=FullMenu(
                        lunch_proposal.day,
                        menu.items,
                        {
                            item.core_id: checks.items[item.core_id].nutrition
                            for item in menu.items
                        },
                        checks.choices_by_id,
                    ),
                )
            day_to_change = _read_day_to_change(
                db, user.user_id, lunch_proposal, menu, answers
            )
            order_of_day = day_to_change.order_of_day
            if order_of_day.items_without_answer:
                return replace(
                    reply,
                    day_reply=ItemsNotOrderedByFuelr(
                        lunch_proposal.day, order_of_day.items_without_answer
                    ),
                )
            answer, change = _ask_model_about_day(
                http,
                session,
                openai_api_key,
                message,
                profile,
                day_to_change.menu,
                day_to_change.lunch_proposal,
                order_of_day.items_kept_by_user,
            )
            if change is None:
                if answers is None:
                    return replace(
                        reply,
                        day_reply=ReplyAboutDay(lunch_proposal.day, answer, None, None),
                    )
                change = _NO_CHANGE_TO_LUNCH
            day_reply = _change_lunch_of_day(
                http, session, db, user, openai_api_key, day_to_change, change, answer
            )
            return replace(reply, day_reply=day_reply)


def _load_menu_preferences(db: sqlite3.Connection, user_id: str) -> MenuPreferences:
    return MenuPreferences(
        store.load_profile(db, user_id), store.load_item_preferences(db, user_id)
    )


def _check_menus(
    http: httpx.Client,
    session: feedr.Session,
    db: sqlite3.Connection,
    user_id: str,
    openai_api_key: str,
    menus: list[feedr.DayMenu],
) -> tuple[MenuChecks, list[feedr.DayMenu]]:
    """Checks all the menus before saving any lunch proposal."""
    preferences = _load_menu_preferences(db, user_id)
    checks = MenuChecks(db, preferences)
    checked = []
    for menu in menus:
        known = set(preferences.excluded)
        checked.append(checks.check_menu(http, session, db, openai_api_key, menu))
        new_marks = {
            key: preferences.excluded[key]
            for key in preferences.excluded.keys() - known
        }
        if new_marks and not store.save_item_preferences(
            db, user_id, preferences.profile, new_marks
        ):
            raise ProfileChanged
    return checks, checked


def save_feedr_profile_change(
    before: FeedrProfile, after: FeedrProfile
) -> FeedrProfileUpdate:
    """Saves one group of Feedr settings after the user's confirmation.

    Feedr accepts a complete set of flags for each group. Read them again
    before writing so a change on Feedr while the user was deciding does
    not clear another setting. Never retry an uncertain write.
    """
    change_allergens = after.allergens != before.allergens
    change_diet = after.required_dietary_labels != before.required_dietary_labels
    if before.user_id != after.user_id or change_allergens == change_diet:
        raise ValueError("Expected one changed group for the same Feedr account.")
    with feedr.client() as http:
        session = _renew_saved_session(http)
        if FeedrProfile.from_user(feedr.canteen_user(http, session)) != before:
            raise feedr.FeedrError(
                "Your Feedr account or settings changed. Nothing was saved. "
                "Ask again to review your current settings."
            )
        try:
            if change_allergens:
                feedr.update_user_allergens(
                    http, session, before.user_id, after.allergens
                )
            else:
                feedr.update_user_dietary_preferences(
                    http, session, before.user_id, after.required_dietary_labels
                )
        except feedr.FeedrError, httpx.HTTPError:
            # A response can be lost after Feedr has saved the change. The
            # fresh read below can still confirm what is on the account.
            pass
        try:
            user = feedr.canteen_user(http, session)
        except (feedr.FeedrError, httpx.HTTPError) as error:
            raise feedr.FeedrError(
                "fuelr could not confirm the update. Check your settings and "
                "orders on Feedr before trying again."
            ) from error
        if FeedrProfile.from_user(user) != after:
            raise feedr.FeedrError(
                "Your Feedr settings do not match the requested change. "
                "Check your profile and orders on Feedr."
            )

        # The setting is already saved on Feedr. Report the two checks
        # separately so a failed menu refresh cannot hide an order warning.
        warnings = order_checks.check_orders(http, session, user)
        try:
            recalculated, changed = _recalculate_pending_lunches(http, session, user)
        except (
            feedr.FeedrError,
            httpx.HTTPError,
            keyring.errors.KeyringError,
            llm.LLMError,
            sqlite3.Error,
            ProfileChanged,
        ):
            recalculated, changed = None, []
        return FeedrProfileUpdate(recalculated, changed, warnings)


def _pending_lunches(
    saved: list[store.SavedLunchProposal],
) -> dict[str, store.SavedLunchProposal]:
    """Finds proposals without an order, leaving skipped days alone."""
    return {
        lunch.feedr_date: lunch
        for lunch in saved
        if lunch.status is store.LunchProposalStatus.PROPOSED
        and not lunch.order_item_ids
        and not lunch.ordered_by_user
        and not lunch.overrides.no_lunch
    }


def _recalculate_pending_lunches(
    http: httpx.Client, session: feedr.Session, user: feedr.CanteenUser
) -> tuple[int, list[picker.LunchProposal]]:
    """Picks again from every eligible item after adding or removing a restriction."""
    with closing(store.connect()) as db:
        previous = store.load_lunch_proposals(db, user.user_id)
        pending = _pending_lunches(previous)
        menus = []
        for day in user.lunch_days:
            if day.date not in pending or day.has_order or not day.menu_is_published:
                continue
            menu = feedr.day_menu(http, session, day)
            if menu is not None and menu.orders_are_open and not menu.ordered_items:
                menus.append(menu)
        if not menus:
            return 0, []
        checks, menus = _check_menus(
            http, session, db, user.user_id, _load_openai_api_key(), menus
        )
        refreshed = []
        changed = []
        for menu in menus:
            saved = pending[menu.lunch_day.date]
            # Pick from the whole menu again. On an edited day, choose
            # fuelr's main around the sides and drinks the edit kept. Keep
            # a main the user chose explicitly whenever the main still fits.
            overrides = replace(
                saved.overrides,
                included_items=tuple(
                    item
                    for item in saved.overrides.included_items
                    if not item.picked_by_fuelr
                    or item.category is not feedr.ItemCategory.MAIN
                ),
            )
            lunch = checks.propose_lunch(
                http, session, menu, user, overrides, [], [], False
            )
            # Only the picks change. A side kept by the last edit can
            # come back when the user removes the restriction.
            lunch = replace(lunch, overrides=saved.overrides)
            refreshed.append(lunch)
            if _proposal_change(saved.picks, lunch):
                changed.append(lunch)
        if not store.save_refreshed_lunches(
            db, user.user_id, checks.preferences.profile, previous, refreshed
        ):
            raise ProfileChanged
        return len(refreshed), changed


def save_profile_change(change: ProfileChange) -> list[picker.LunchProposal]:
    """Saves the confirmed profile and returns the lunches that changed.

    Check all the menus first, so a failure leaves the old profile and
    lunches together. A change to goals alone keeps the food and drink
    checks that still apply.
    """
    with closing(store.connect()) as db:
        previous = store.load_lunch_proposals(db, change.user_id)
        pending = _pending_lunches(previous)
        if not pending:
            if not store.save_profile(db, change.user_id, change.before, change.after):
                raise ProfileChanged
            return []

        exclusions = (
            store.load_item_preferences(db, change.user_id)
            if change.before.exclusions == change.after.exclusions
            else {}
        )
        preferences = MenuPreferences(change.after, exclusions)
        checks = MenuChecks(db, preferences)
        goals_changed = change.before.goals != change.after.goals
        refreshed = []
        changed = []
        openai_api_key = _load_openai_api_key()
        with feedr.client() as http:
            session = _renew_saved_session(http)
            user = feedr.canteen_user(http, session)
            if user.user_id != change.user_id:
                raise ProfileChanged
            for day in user.lunch_days:
                saved = pending.get(day.date)
                if saved is None or day.has_order or not day.menu_is_published:
                    continue
                menu = feedr.day_menu(http, session, day)
                if menu is None or not menu.orders_are_open or menu.ordered_items:
                    continue
                menu = checks.check_menu(http, session, db, openai_api_key, menu)
                lunch = checks.propose_lunch(
                    http,
                    session,
                    menu,
                    user,
                    saved.overrides,
                    [],
                    [],
                    False,
                    switch_for_goals=goals_changed,
                )
                picks = [store.SavedPick.from_order_item(pick) for pick in lunch.picks]
                if goals_changed:
                    lunch = _note_main_change(saved, lunch)
                    # Keep a paid choice that came with a switch on an edited
                    # day. The main remains fuelr's pick for future goals.
                    if (
                        lunch.previous_main is not None
                        and lunch.overrides.has_item_changes
                    ):
                        lunch = replace(
                            lunch, overrides=_keep_lunch(lunch.overrides, picks)
                        )
                refreshed.append(lunch)
                if picks != saved.picks:
                    changed.append(lunch)
        if not store.save_profile(
            db,
            change.user_id,
            change.before,
            change.after,
            refreshed=refreshed,
            exclusions=preferences.excluded,
            previous_lunches=previous,
        ):
            raise ProfileChanged
        return changed


def add_sides_and_drinks_to_lunch(
    day: date, sides_and_drinks: Collection[feedr.OrderItem]
) -> ReplyAboutDay:
    """Adds sides and drinks to the lunch of one day, as items that the user
    asked for.

    `ask` calls this when the user answers yes to the sides and drinks that
    fuelr suggests for the credit that a changed lunch leaves. The lunch of
    the day is made again from the menu, so a side or a drink that can no
    longer be added, e.g. because the item has sold out since, is not added,
    and the user is told why.
    """
    return _accept_suggestion(day, sides_and_drinks)


def switch_main_of_lunch(lunch: picker.LunchProposal) -> ReplyAboutDay:
    """Switches to the main the user accepted, keeping the rest of the lunch."""
    if lunch.better_main is None:
        raise ValueError("The lunch has no suggested main.")
    return _accept_suggestion(lunch.day, [lunch.better_main.pick], switching=lunch)


def _accept_suggestion(
    day: date,
    items: Collection[feedr.OrderItem],
    *,
    switching: picker.LunchProposal | None = None,
) -> ReplyAboutDay:
    """Reads the menu and order again before the picker makes the change."""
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
            lunch_proposal = next(
                (
                    lunch_proposal
                    for lunch_proposal in store.load_lunch_proposals(db, user.user_id)
                    if lunch_proposal.day == day
                    and lunch_proposal.feedr_date in published_lunch_days
                ),
                None,
            )
            menu = (
                None
                if lunch_proposal is None
                else feedr.day_menu(
                    http, session, published_lunch_days[lunch_proposal.feedr_date]
                )
            )
            if lunch_proposal is None or menu is None:
                return ReplyAboutDay(
                    day, "", None, ReasonLunchIsNotChanged.MENU_IS_NOT_AVAILABLE
                )
            day_to_change = _read_day_to_change(db, user.user_id, lunch_proposal, menu)
            expected_picks = None
            if switching is not None:
                # A yes replaces just the main the user saw. Another terminal
                # or an order on the website can have changed that lunch.
                saved = day_to_change.lunch_proposal
                order = day_to_change.order_of_day
                if (
                    saved.overrides != switching.overrides
                    or saved.picks
                    != [store.SavedPick.from_order_item(p) for p in switching.picks]
                    or order.items_without_answer
                    or order.items_kept_by_user != switching.items_kept_by_user
                ):
                    return ReplyAboutDay(
                        day, "", None, ReasonLunchIsNotChanged.SUGGESTION_CHANGED
                    )
                expected_picks = [*items, *switching.picks[1:]]
            change = replace(
                _NO_CHANGE_TO_LUNCH,
                included_items=[_accepted_item(item) for item in items],
            )
            return _change_lunch_of_day(
                http,
                session,
                db,
                user,
                openai_api_key,
                day_to_change,
                change,
                "",
                expected_picks=expected_picks,
            )


def _accepted_item(pick: feedr.OrderItem) -> picker.IncludedItem:
    """Keeps the choices in the price the user accepted, e.g. a paid base."""
    return picker.IncludedItem(
        core_id=pick.item.core_id,
        name=pick.item.name,
        category=pick.item.category,
        quantity=pick.quantity,
        option_groups=_chosen_option_groups(pick.option_choices),
    )


def _read_day_to_change(
    db: sqlite3.Connection,
    user_id: str,
    lunch_proposal: store.SavedLunchProposal,
    menu: feedr.DayMenu,
    answers: AnswersAboutItemsNotOrderedByFuelr | None = None,
) -> _DayToChange:
    """Reads the order of the day from the menu that Feedr sent.

    Saves the user's answers about the items of the order that fuelr did not
    order first, when there are answers.
    """
    order_of_day, lunch_proposal = _read_order_of_day(db, user_id, lunch_proposal, menu)
    if answers is not None:
        order_of_day, lunch_proposal = _save_answers_about_items_not_ordered_by_fuelr(
            db, user_id, lunch_proposal, order_of_day, answers.keep_by_order_item_id
        )
    # The user ordered on the day on Feedr's website, and fuelr did not place an
    # order on that same day, e.g. after a run of `propose` proposed a lunch for
    # the day, and before the next run of `propose`. The items that the user
    # ordered become the lunch of the day, which the change starts from.
    if order_of_day.is_users_own_order:
        order_of_day, lunch_proposal = _save_lunch_ordered_by_user(
            db, user_id, lunch_proposal.day, menu.lunch_day, menu
        )
    return _DayToChange(
        lunch_proposal, _menu_for_lunch(menu, order_of_day), order_of_day
    )


def _change_lunch_of_day(
    http: httpx.Client,
    session: feedr.Session,
    db: sqlite3.Connection,
    user: feedr.CanteenUser,
    openai_api_key: str,
    day_to_change: _DayToChange,
    change: _ChangeToLunch,
    answer: str,
    *,
    expected_picks: list[feedr.OrderItem] | None = None,
) -> ReplyAboutDay:
    """Makes a change to the lunch of one day, saves the changed lunch, and
    returns the reply that `ask` prints, with the model's answer.
    """
    lunch_proposal = day_to_change.lunch_proposal
    menu = day_to_change.menu
    order_of_day = day_to_change.order_of_day
    day = lunch_proposal.day
    if not menu.orders_are_open:
        return ReplyAboutDay(
            day, answer, None, ReasonLunchIsNotChanged.ORDERING_IS_CLOSED
        )
    checks, (menu,) = _check_menus(
        http, session, db, user.user_id, openai_api_key, [menu]
    )
    # The change starts from the lunch that the user has seen. "Go back to the
    # original lunch" asks for the lunch that `propose` proposes for a day that
    # the user has not changed, so another change in the same message, e.g.
    # the "no drink" of "go back to the original lunch, but no drink", starts
    # from that lunch. "Go back to the original lunch" alone keeps no lunch, so
    # that the day has no changes.
    lunch = lunch_proposal.picks
    changes_items = bool(
        change.included_items
        or change.left_out_items
        or change.number_of_sides is not None
        or change.number_of_drinks is not None
        or change.no_lunch
    )
    if change.forget_earlier_changes:
        lunch = []
        if changes_items:
            original_lunch_proposal = checks.propose_lunch(
                http,
                session,
                menu,
                user,
                picker.LunchOverrides(goals=change.goals or ()),
                order_of_day.items_kept_by_user,
                order_of_day.items_user_asked_to_cancel,
                order_of_day.ordered_by_user,
            )
            lunch = [
                store.SavedPick.from_order_item(pick)
                for pick in original_lunch_proposal.picks
            ]
    elif (
        change.goals is not None
        and not changes_items
        and not lunch_proposal.overrides.has_item_changes
        and order_of_day == _NO_ORDER_OF_DAY
    ):
        # A goal alone leaves fuelr free to pick the whole lunch, including
        # sides and drinks, until the user changes an item or has an order.
        lunch = []
    overrides, items_kept_by_user_to_cancel = _apply_change(
        lunch_proposal.overrides, change, lunch, order_of_day.items_kept_by_user, menu
    )
    # A change can remove an item that the user keeps, e.g. "cancel the Coke",
    # or "no drink" for a lunch whose drink the user ordered on Feedr's
    # website. fuelr saves the change as the user's answer to cancel the item,
    # so that the next `approve` cancels the item. "Go back to the original
    # lunch" then does not bring the item back, as for an item that the user
    # did not keep when fuelr asked.
    if items_kept_by_user_to_cancel:
        order_of_day, lunch_proposal = _save_answers_about_items_not_ordered_by_fuelr(
            db,
            user.user_id,
            lunch_proposal,
            order_of_day,
            {item.order_item_id: False for item in items_kept_by_user_to_cancel},
        )
    goals_changed = overrides.goals != lunch_proposal.overrides.goals
    changed_lunch_proposal = checks.propose_lunch(
        http,
        session,
        menu,
        user,
        overrides,
        order_of_day.items_kept_by_user,
        order_of_day.items_user_asked_to_cancel,
        order_of_day.ordered_by_user,
        switch_for_goals=goals_changed,
    )
    # Restoring the original lunch also clears the day's goals. Only mention
    # a goal change on a reset if the user also set new goals.
    if goals_changed and (not change.forget_earlier_changes or change.goals):
        changed_lunch_proposal = _note_main_change(
            lunch_proposal, changed_lunch_proposal
        )
    # A switch must still fit next to the other items at the price offered.
    # A price rise while the user was deciding could otherwise remove a side.
    if expected_picks is not None and changed_lunch_proposal.picks != expected_picks:
        return ReplyAboutDay(day, "", None, ReasonLunchIsNotChanged.SUGGESTION_CHANGED)
    # Keep the lunch that `ask` shows the user, so that the lunch stays as the
    # user sees the lunch now, e.g. with the main that fuelr picks after "not
    # the chicken", or with the drink that fuelr picks for "another drink".
    # After "go back to the original lunch", the day has no changes, and
    # `propose` proposes the lunch of a day that the user has not changed.
    if overrides.has_item_changes:
        changed_lunch_proposal = replace(
            changed_lunch_proposal,
            overrides=_keep_lunch(
                changed_lunch_proposal.overrides,
                [
                    store.SavedPick.from_order_item(pick)
                    for pick in changed_lunch_proposal.picks
                ],
            ),
        )
    store.save_lunch_proposal(db, user.user_id, changed_lunch_proposal)
    # The items of the order that `approve` cancels, other than items that fuelr
    # ordered: the items that the user asked fuelr to cancel, and, on a day with
    # no lunch, the items that the user keeps.
    items_to_cancel_for_user = order_of_day.items_user_asked_to_cancel + (
        order_of_day.items_kept_by_user if overrides.no_lunch else []
    )
    # The change is a change to an order that the day has on Feedr when Feedr
    # lists items for the day: the items that fuelr ordered, the items that the
    # user keeps, e.g. the lunch that the user ordered on Feedr's website, and
    # the items that the user asked fuelr to cancel. `ask` then tells the user
    # that `approve` has to change the order.
    changes_order_on_feedr = bool(
        order_of_day.items_ordered_by_fuelr
        or order_of_day.items_kept_by_user
        or order_of_day.items_user_asked_to_cancel
    )
    # The changed lunch can be the lunch that fuelr has ordered, e.g. after "go
    # back to the original lunch", or after a change that the picker cannot
    # make, such as a side that has sold out. Feedr's order then needs no
    # change, so the lunch proposal stays ordered, and `ask` does not tell the
    # user to run `approve`, which would change nothing.
    if (
        changes_order_on_feedr
        and not items_to_cancel_for_user
        and _order_matches_lunch(
            order_of_day.items_ordered_by_fuelr, changed_lunch_proposal.picks
        )
    ):
        store.save_order_item_ids(
            db,
            user.user_id,
            day,
            [item.order_item_id for item in order_of_day.items_ordered_by_fuelr],
            store.LunchProposalStatus.ORDERED,
        )
        changes_order_on_feedr = False
    return ReplyAboutDay(
        day,
        answer,
        changed_lunch_proposal,
        None,
        changes_order_on_feedr=changes_order_on_feedr,
    )


def _note_main_change(
    saved: store.SavedLunchProposal, lunch: picker.LunchProposal
) -> picker.LunchProposal:
    """Names the old main when a change of goals switched fuelr's pick."""
    if (
        saved.picks
        and lunch.picks
        and saved.picks[0].category is feedr.ItemCategory.MAIN
        and lunch.picks[0].item.category is feedr.ItemCategory.MAIN
        and saved.picks[0].core_id != lunch.picks[0].item.core_id
        and not any(
            missed.included_item.category is feedr.ItemCategory.MAIN
            for missed in lunch.included_items_not_added
        )
        and not any(
            item.category is feedr.ItemCategory.MAIN and not item.picked_by_fuelr
            for item in lunch.overrides.included_items
        )
    ):
        return replace(lunch, previous_main=saved.picks[0].name)
    return lunch


def _ask_model_about_message(
    http: httpx.Client,
    openai_api_key: str,
    message: str,
    today: date,
    days_to_ask_about: list[date],
    user_id: str,
    profile: store.Profile,
) -> tuple[list[date] | None, bool, MessageReply]:
    """Finds the lunch days, whether to list the menu, and any profile requests.

    None means the message asks nothing about a lunch. An empty list means
    the user asked about a lunch but named no day that fuelr can find.
    """
    days_by_key = {
        f"day_{number}": day for number, day in enumerate(days_to_ask_about, start=1)
    }
    answer = llm.ask_model(
        http,
        openai_api_key,
        _MESSAGE_INSTRUCTIONS,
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
        _message_schema(list(days_by_key)),
    )
    flags = ("asks_about_day", "show_full_menu", "show_profile", "use_feedr_profile")
    if not all(isinstance(answer.get(key), bool) for key in flags):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    keys = answer.get("days")
    if (
        not isinstance(keys, list)
        or not all(isinstance(key, str) and key in days_by_key for key in keys)
        or ((keys or answer["show_full_menu"]) and not answer["asks_about_day"])
    ):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    days = (
        sorted({days_by_key[key] for key in keys}) if answer["asks_about_day"] else None
    )
    after = _read_profile_change(answer, profile)
    # Show what is already saved instead of asking the user to save the same
    # thing again, e.g. when the user already has a goal of 150 g of protein.
    show_profile = answer["show_profile"] or after == profile
    return (
        days,
        answer["show_full_menu"],
        MessageReply(
            profile=profile if show_profile else None,
            profile_change=(
                ProfileChange(user_id, profile, after)
                if after is not None and after != profile
                else None
            ),
            use_feedr_profile=answer["use_feedr_profile"],
        ),
    )


def _message_schema(day_keys: list[str]) -> dict:
    """The answer schema for the first request about a message."""
    # A list of allowed keys cannot be empty. With no days, the user can
    # still ask about the profile, and the only valid list of days is empty.
    if day_keys:
        days = {"type": "array", "items": {"type": "string", "enum": day_keys}}
    else:
        days = {"type": "array", "items": {"type": "string"}, "maxItems": 0}
    names = {"type": "array", "items": {"type": "string"}}
    properties = {
        "asks_about_day": {"type": "boolean"},
        "days": days,
        "show_full_menu": {"type": "boolean"},
        "show_profile": {"type": "boolean"},
        "use_feedr_profile": {"type": "boolean"},
        "foods_not_eaten": names,
        "drinks_not_drunk": names,
        "foods_eaten_again": names,
        "drinks_drunk_again": names,
        **_goal_changes_schema(),
    }
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def _goal_changes_schema() -> dict:
    """A goal has the same fields for a day and for the saved profile."""
    nutrient = {"type": "string", "enum": list(GOAL_NUTRIENTS)}
    goal = {
        "nutrient": nutrient,
        "aim": {"type": ["string", "null"], "enum": [*GOAL_AIMS, None]},
        "daily_amount": {"type": ["number", "null"]},
        "priority": {"type": ["integer", "null"]},
    }
    return {
        "goals": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": goal,
                "required": list(goal),
                "additionalProperties": False,
            },
        },
        "goals_to_remove": {"type": "array", "items": nutrient},
    }


def _read_profile_change(answer: dict, profile: store.Profile) -> store.Profile | None:
    """Applies only the changes in the message to a copy of the saved profile.

    Returns None for a message that asks for no standing change.
    """

    def names(field: str) -> list[str]:
        values = answer.get(field)
        if not isinstance(values, list) or not all(
            isinstance(name, str) and name.strip() and name.isprintable()
            for name in values
        ):
            raise llm.LLMError(_UNREADABLE_ANSWER)
        return [name.strip() for name in values]

    foods = names("foods_not_eaten")
    drinks = names("drinks_not_drunk")
    foods_eaten_again = names("foods_eaten_again")
    drinks_drunk_again = names("drinks_drunk_again")
    # Do not offer to save an allergy as a food the user avoids, even when
    # the model gives the food as well as the request for the Feedr profile.
    if answer["use_feedr_profile"]:
        foods, drinks, foods_eaten_again, drinks_drunk_again = [], [], [], []

    goals = _read_goal_changes(answer, profile.goals)
    if not (
        foods or drinks or foods_eaten_again or drinks_drunk_again or goals is not None
    ):
        return None
    return store.Profile(
        foods_not_eaten=_change_names(
            profile.foods_not_eaten, foods, foods_eaten_again
        ),
        drinks_not_drunk=_change_names(
            profile.drinks_not_drunk, drinks, drinks_drunk_again
        ),
        goals=profile.goals if goals is None else goals,
    )


def _read_goal_changes(
    answer: dict, saved: tuple[Goal, ...], standing: tuple[Goal, ...] = ()
) -> tuple[Goal, ...] | None:
    """Returns the updated goals, or None when the user left the goals alone."""
    changes = answer.get("goals")
    removed = answer.get("goals_to_remove")
    if (
        not isinstance(changes, list)
        or not isinstance(removed, list)
        or any(nutrient not in GOAL_NUTRIENTS for nutrient in removed)
        or len(set(removed)) != len(removed)
    ):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    if not changes and not removed:
        return None
    goals = {goal.nutrient: goal for goal in saved if goal.nutrient not in removed}
    changed = set(removed)
    for change in changes:
        if not isinstance(change, dict) or change.keys() != {
            "nutrient",
            "aim",
            "daily_amount",
            "priority",
        }:
            raise llm.LLMError(_UNREADABLE_ANSWER)
        nutrient = change["nutrient"]
        if nutrient not in GOAL_NUTRIENTS or nutrient in changed:
            raise llm.LLMError(_UNREADABLE_ANSWER)
        changed.add(nutrient)
        # "Make protein my first priority on Monday" keeps the aim and the
        # amount of Monday's goal, or the standing goal if Monday has none.
        previous = goals.get(nutrient)
        aim = change["aim"]
        amount = change["daily_amount"]
        priority = change["priority"]
        if aim is None:
            original = previous or next(
                (goal for goal in standing if goal.nutrient == nutrient), None
            )
            if original is None:
                raise llm.LLMError(_UNREADABLE_ANSWER)
            aim = original.aim
            if amount is None:
                amount = original.daily_amount
        if priority is None:
            priority = previous.priority if previous is not None else 1
        try:
            goals[nutrient] = Goal(nutrient, aim, amount, priority)
        except ValueError as error:
            raise llm.LLMError(_UNREADABLE_ANSWER) from error
    return tuple(goals.values())


def _change_names(
    saved: tuple[str, ...], added: list[str], removed: list[str]
) -> tuple[str, ...]:
    """Keeps a food or a drink once, even if the user capitalises it differently."""
    names = {name.casefold(): name for name in saved}
    to_remove = {name.casefold() for name in removed}
    for name in added:
        if name.casefold() in to_remove:
            raise llm.LLMError(_UNREADABLE_ANSWER)
        names.setdefault(name.casefold(), name)
    return tuple(name for key, name in names.items() if key not in to_remove)


def _ask_model_about_day(
    http: httpx.Client,
    session: feedr.Session,
    openai_api_key: str,
    message: str,
    profile: store.Profile,
    menu: feedr.DayMenu,
    lunch_proposal: store.SavedLunchProposal,
    items_kept_by_user: list[feedr.OrderedItem],
) -> tuple[str, _ChangeToLunch | None]:
    """Asks the model to answer a message about the lunch of one day.

    `items_kept_by_user` are the items of the day's order that fuelr did not
    order and that the user keeps, which are part of the lunch.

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
    keys_by_core_id = {item.core_id: key for key, item in items_by_key.items()}
    overrides = lunch_proposal.overrides
    given: dict = {
        "message": message,
        "profile": asdict(profile),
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
        # The lunch has the items that the user keeps too, e.g. a drink that
        # the user added on Feedr's website, so that the model can answer a
        # question about the lunch, count the drinks of the lunch for "another
        # drink", and leave the drink out for "cancel the Coke". Feedr names the
        # option choices of an ordered item without their option groups. An
        # item that the menu no longer lists has no key, so the model is not
        # told about the item.
        "lunch": [
            {
                "item": keys_by_core_id[pick.core_id],
                "quantity": pick.quantity,
                "options": [
                    f"{choice.group_name}: {choice.name}"
                    for choice in pick.option_choices
                ],
                "ordered_on_feedr_website": False,
            }
            for pick in lunch_proposal.picks
            if pick.core_id in keys_by_core_id
        ]
        + [
            {
                "item": keys_by_core_id[item.core_id],
                "quantity": item.quantity,
                "options": item.option_choice_names,
                "ordered_on_feedr_website": True,
            }
            for item in items_kept_by_user
            if item.core_id in keys_by_core_id
        ],
        "earlier_changes": {
            "included_items": [
                {
                    "item": keys_by_core_id[included_item.core_id],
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
                # The earlier changes are the changes that the user asked for.
                # A side or a drink that fuelr picked and that a change left in
                # the lunch is in the lunch that the model is given.
                if included_item.core_id in keys_by_core_id
                and not included_item.picked_by_fuelr
            ],
            "left_out_items": [
                keys_by_core_id[left_out_item.core_id]
                for left_out_item in overrides.left_out_items
                if left_out_item.core_id in keys_by_core_id
            ],
            "number_of_sides": overrides.number_of_sides,
            "number_of_drinks": overrides.number_of_drinks,
            "no_lunch": overrides.no_lunch,
            "goals": [asdict(goal) for goal in overrides.goals],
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
        return _read_reply_about_day(
            answer, items_by_key, {}, {}, overrides.goals, profile.goals
        )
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
        answer,
        items_by_key,
        option_groups_by_key,
        choices_by_key,
        overrides.goals,
        profile.goals,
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
        "no_lunch": {"type": ["boolean", "null"]},
        **_goal_changes_schema(),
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
    goals_of_day: tuple[Goal, ...],
    standing_goals: tuple[Goal, ...],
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
        no_lunch = answer["no_lunch"]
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
        or not (no_lunch is None or isinstance(no_lunch, bool))
    ):
        raise llm.LLMError(_UNREADABLE_ANSWER)
    change = _ChangeToLunch(
        included_items=[
            picker.IncludedItem(
                core_id=item.core_id,
                name=item.name,
                category=item.category,
                quantity=quantity,
                option_groups=option_groups,
            )
            for item, quantity, option_groups in included_items
            if quantity >= 1
        ],
        # An item that the user wants none of, e.g. after "no lemonade", is
        # left out.
        left_out_items=[
            picker.LeftOutItem(item.core_id, item.name)
            for item in left_out_items
            + [item for item, quantity, _ in included_items if quantity < 1]
        ],
        number_of_sides=numbers[0],
        number_of_drinks=numbers[1],
        forget_earlier_changes=forget_earlier_changes,
        no_lunch=no_lunch,
        goals=_read_goal_changes(
            answer, () if forget_earlier_changes else goals_of_day, standing_goals
        ),
    )
    if change == _NO_CHANGE_TO_LUNCH:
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
    overrides: picker.LunchOverrides,
    change: _ChangeToLunch,
    lunch: list[store.SavedPick],
    items_kept_by_user: list[feedr.OrderedItem],
    menu: feedr.DayMenu,
) -> tuple[picker.LunchOverrides, list[feedr.OrderedItem]]:
    """Adds a change that the user asked for to the earlier changes of the day.

    `lunch` is the lunch of the day before the change, which the user has seen.
    The items of the lunch stay in the lunch unless the change removes them,
    e.g. the main, or a side that fuelr proposed in place of a side that had
    sold out. A change to an item replaces an earlier change to the same item,
    e.g. an item that the user left out earlier and asks for now is no longer
    left out. A number of sides or drinks replaces the earlier number, and also
    applies to the sides or the drinks that the lunch keeps. An item that the
    user asks for on a day with no lunch brings the lunch back, because the
    user wants the item.

    `items_kept_by_user` are the items of the day's order that fuelr did not
    order and that the user keeps. They are part of the lunch too, so the
    change can remove them, e.g. "cancel the Coke". Returns the changes of the
    day with the change, and the items that the user keeps and that the change
    removes, which the user then asks fuelr to cancel.
    """
    if change.forget_earlier_changes:
        overrides = picker.LunchOverrides()
    items_kept_by_user = list(items_kept_by_user)
    items_kept_by_user_to_cancel: list[feedr.OrderedItem] = []

    def cancel_items_kept_by_user(core_id: str) -> None:
        for item in list(items_kept_by_user):
            if item.core_id == core_id:
                items_kept_by_user.remove(item)
                items_kept_by_user_to_cancel.append(item)

    # The model gives the number of an item that the lunch should have, and the
    # items that the user keeps are part of the lunch. "Another Coke" for a
    # lunch with a Coke that the user keeps therefore asks for two Cokes, and
    # fuelr adds one Coke. A change to the option choices of an item that the
    # user keeps, or fewer of the item than the user keeps, cancels the kept
    # item, and fuelr orders the item as the change asks for it, because Feedr
    # cannot change an item of an order.
    included_items_of_change = []
    for included_item in change.included_items:
        quantity_kept_by_user = sum(
            item.quantity
            for item in items_kept_by_user
            if item.core_id == included_item.core_id
        )
        if not quantity_kept_by_user:
            included_items_of_change.append(included_item)
        elif (
            included_item.option_groups
            or included_item.quantity < quantity_kept_by_user
        ):
            cancel_items_kept_by_user(included_item.core_id)
            included_items_of_change.append(included_item)
        elif included_item.quantity > quantity_kept_by_user:
            included_items_of_change.append(
                replace(
                    included_item,
                    quantity=included_item.quantity - quantity_kept_by_user,
                )
            )
    for left_out_item in change.left_out_items:
        cancel_items_kept_by_user(left_out_item.core_id)
    # Keep the lunch that the user has seen, so that a change changes only what
    # the user asks for. Without this, the picker would pick the main, the
    # sides, and the drinks again, and "no drink" would replace the Smacked
    # Cucumbers with Crinkle Cut Fries, because the fries use more of the
    # credit that the drink leaves. The kept items come before the items that
    # the change asks for, so that an item that the change asks for and that
    # does not fit the credit is not added, and the user is told why.
    overrides = _keep_lunch(overrides, lunch)
    # Each dictionary keeps the order of the items. Asking for an item again,
    # e.g. "another lemonade", keeps the item in its place and changes the
    # quantity.
    included_items = {
        included_item.core_id: included_item
        for included_item in overrides.included_items
    }
    left_out_items = {
        left_out_item.core_id: left_out_item
        for left_out_item in overrides.left_out_items
    }
    for included_item in included_items_of_change:
        left_out_items.pop(included_item.core_id, None)
        earlier_included_item = included_items.get(included_item.core_id)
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
        included_items[included_item.core_id] = included_item
    for left_out_item in change.left_out_items:
        included_items.pop(left_out_item.core_id, None)
        left_out_items[left_out_item.core_id] = left_out_item
    # A number of sides or of drinks is the number that the lunch should have,
    # so the number also limits the sides or the drinks that the lunch keeps:
    # first the items that the user asked for in earlier messages, in the order
    # in which the user asked for the items, and then the items that fuelr
    # picked. The picker adds every item that the lunch keeps and keeps only
    # the fill to the number, so without the limit "no drink" after "only one
    # Fanta" would keep the Fanta. "Only one drink" after "two lemonades" keeps
    # one lemonade, and "another drink" after "one lemonade" keeps the
    # lemonade. The items that the change asks for stay as the change asks for
    # them, e.g. the Coke of "a Coke and no other drink". The items that the
    # user keeps count before the other items of the lunch, because the user
    # ordered them, and the number cancels a kept item that does not fit it,
    # e.g. a drink that the user ordered on Feedr's website after "no drink".
    core_ids_in_change = {
        included_item.core_id for included_item in included_items_of_change
    }
    categories_by_core_id = {item.core_id: item.category for item in menu.items}
    for category, number in (
        (feedr.ItemCategory.SIDE, change.number_of_sides),
        (feedr.ItemCategory.DRINK, change.number_of_drinks),
    ):
        if number is None:
            continue
        number_left = number - sum(
            included_item.quantity
            for included_item in included_items_of_change
            if included_item.category is category
        )
        for item in list(items_kept_by_user):
            if categories_by_core_id.get(item.core_id) is not category:
                continue
            if item.quantity <= number_left:
                number_left -= item.quantity
            else:
                items_kept_by_user.remove(item)
                items_kept_by_user_to_cancel.append(item)
        items_to_limit = sorted(
            (
                included_item
                for included_item in included_items.values()
                if included_item.core_id not in core_ids_in_change
                and included_item.category is category
            ),
            # `sorted` keeps the items with the same key in their order.
            key=lambda included_item: included_item.picked_by_fuelr,
        )
        for included_item in items_to_limit:
            quantity = min(included_item.quantity, max(number_left, 0))
            number_left -= quantity
            if quantity == 0:
                del included_items[included_item.core_id]
            else:
                included_items[included_item.core_id] = replace(
                    included_item, quantity=quantity
                )
    return (
        picker.LunchOverrides(
            included_items=tuple(included_items.values()),
            left_out_items=tuple(left_out_items.values()),
            number_of_sides=overrides.number_of_sides
            if change.number_of_sides is None
            else change.number_of_sides,
            number_of_drinks=overrides.number_of_drinks
            if change.number_of_drinks is None
            else change.number_of_drinks,
            no_lunch=change.no_lunch
            if change.no_lunch is not None
            else overrides.no_lunch and not change.included_items,
            goals=overrides.goals if change.goals is None else change.goals,
        ),
        items_kept_by_user_to_cancel,
    )


def _chosen_option_groups(
    choices: list[store.SavedOptionChoice] | list[feedr.OptionChoice],
) -> tuple[picker.ChosenOptionGroup, ...]:
    """Groups the choices of an item as the picker expects them in a change."""
    names = {choice.group_id: choice.group_name for choice in choices}
    return tuple(
        picker.ChosenOptionGroup(
            group_id,
            name,
            tuple(
                picker.ChosenChoice(choice.choice_id, choice.name)
                for choice in choices
                if choice.group_id == group_id
            ),
        )
        for group_id, name in names.items()
    )


def _keep_lunch(
    overrides: picker.LunchOverrides,
    lunch: list[store.SavedPick],
    *,
    keep_free_choices: bool = False,
) -> picker.LunchOverrides:
    """Keeps the items of a lunch in the changes of the day, so that the lunch
    stays as the user saw the lunch.

    An item of the lunch that the user asked for stays as the user asked for
    the item. Every other item of the lunch, e.g. the main, is kept as an item
    that fuelr picked, in place of the items that fuelr picked for the day
    before. The items that the user asked for and that the lunch does not have,
    e.g. a side that has sold out, come after the items of the lunch, so that
    the picker adds them when they can be added again.

    Changes nothing when the lunch has no items, e.g. on a day with no lunch,
    so that "lunch on Tuesday after all" brings back the lunch from before.
    """
    if not lunch:
        return overrides
    items_asked_for = {
        included_item.core_id: included_item
        for included_item in overrides.included_items
        if not included_item.picked_by_fuelr
    }
    items_of_lunch = []
    for pick in lunch:
        item = items_asked_for.pop(pick.core_id, None) or picker.IncludedItem(
            core_id=pick.core_id,
            name=pick.name,
            category=pick.category,
            quantity=pick.quantity,
            picked_by_fuelr=True,
        )
        # Keep a paid choice that fuelr picked. Otherwise a request to leave
        # out the drink could also remove the extra chicken the user saw
        # with the main. A group the user chose takes precedence.
        # On a menu refresh, keep free choices too, e.g. the rice when
        # the vendor changes the order of the bases. These choices belong
        # only to this proposal, so a new goal can still change the base.
        groups_to_keep = {
            choice.group_id
            for choice in pick.option_choices
            if keep_free_choices or choice.price_pence
        }
        if groups_to_keep:
            kept = {group.group_id: group for group in item.option_groups}
            for group in _chosen_option_groups(pick.option_choices):
                if group.group_id in groups_to_keep:
                    kept.setdefault(group.group_id, group)
            item = replace(item, option_groups=tuple(kept.values()))
        items_of_lunch.append(item)
    return replace(
        overrides,
        included_items=tuple(items_of_lunch + list(items_asked_for.values())),
    )


def _name_date(day: date) -> str:
    """Names a day in full for the model, e.g. "Tuesday 15 December 2026"."""
    return f"{day:%A} {day.day} {day:%B %Y}"


def _to_pounds(pence: int) -> str:
    return f"£{pence // 100}.{pence % 100:02d}"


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


class NotSignedIn(feedr.FeedrError):
    """The Keychain has no saved Feedr session."""


def _renew_saved_session(http: httpx.Client) -> feedr.Session:
    """Renews the Feedr session with the saved refresh token."""
    refresh_token = store.load_refresh_token()
    if refresh_token is None:
        raise NotSignedIn("You are not signed in to Feedr. Run `fuelr login`.")
    session = feedr.renew_session(http, refresh_token)
    # Cognito can replace the refresh token when Cognito renews a session.
    # Cognito then stops accepting the replaced refresh token, so save the
    # replacement for the next command to use.
    if session.refresh_token != refresh_token:
        store.save_refresh_token(session.refresh_token)
    return session
