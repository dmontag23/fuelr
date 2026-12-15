"""Picks what fuelr proposes for one lunch day. The picker is plain code."""

import enum
from collections.abc import Callable, Collection
from dataclasses import dataclass, replace
from datetime import date

from fuelr import feedr

# Reads the option groups of a menu item from Feedr. Each read is one request
# to Feedr, so the picker reads the option groups only of an item that the
# picker is about to propose.
type ReadOptionGroups = Callable[[feedr.MenuItem], list[feedr.OptionGroup]]


class ReasonItemIsLeftOut(enum.Enum):
    """Why an item that fits the user's dietary preferences cannot be proposed.

    The reasons are in the order in which the picker checks an item.
    """

    SOLD_OUT = enum.auto()
    CONTAINS_ALLERGEN_OF_USER = enum.auto()
    HAS_NO_ALLERGEN_DATA = enum.auto()
    HAS_ALLERGEN_NAME_UNKNOWN_TO_FUELR = enum.auto()
    COSTS_MORE_THAN_CREDIT = enum.auto()
    HAS_REQUIRED_OPTION_WITHOUT_FITTING_CHOICE = enum.auto()


@dataclass(frozen=True)
class ReasonsItemsAreLeftOut:
    """Why none of a number of items can be proposed to the user.

    The items are the mains of a lunch day when fuelr proposes no lunch for the
    day. The items are one item when `approve` finds that the item can no
    longer be proposed.
    """

    # The dietary labels that an item needs in order to fit the user's dietary
    # preferences, e.g. "kosher".
    required_dietary_labels: frozenset[str]
    # Why the items that have the required dietary labels cannot be proposed.
    # The set is empty when no item has the required dietary labels.
    reasons_items_are_left_out: frozenset[ReasonItemIsLeftOut]
    # For each item that is left out because of `CONTAINS_ALLERGEN_OF_USER`,
    # the allergens of the user that the vendor declares for the item, e.g.
    # {"milk", "sesame"}. Items with the same allergens of the user share one
    # entry. There is no entry when no item is left out for that reason.
    allergens_of_user_in_each_item: frozenset[frozenset[str]]


@dataclass(frozen=True)
class ChosenChoice:
    """A choice that the user asked for from an option group, e.g. "Focaccia bread"."""

    choice_id: str
    # The name of the choice when the user asked for the choice. fuelr names the
    # choice by this name when the item no longer offers the choice.
    name: str


@dataclass(frozen=True)
class ChosenOptionGroup:
    """The choices that the user asked for from one option group of an item."""

    group_id: str
    group_name: str
    # The choices in the order in which the user asked for them. Empty when the
    # user asked for no choice from the option group, e.g. after "no sauce".
    choices: tuple[ChosenChoice, ...]


@dataclass(frozen=True)
class IncludedItem:
    """An item that the user asked for on one day, e.g. with "add the fries"."""

    item_id: str
    # The name of the item when the user asked for the item. fuelr names the
    # item by this name when the menu of the day no longer lists the item.
    name: str
    # How many of the item the user asked for, e.g. 2 for two of the same drink.
    quantity: int
    # The option groups from which the user asked for choices, e.g. focaccia
    # bread as a base. The picker makes the choices of the other option groups.
    option_groups: tuple[ChosenOptionGroup, ...] = ()


@dataclass(frozen=True)
class LeftOutItem:
    """An item that the user asked to leave out of the lunch of one day."""

    item_id: str
    # The name of the item when the user asked to leave the item out. No code
    # reads the name. The name is saved because the id of the item does not
    # tell a person who reads the database which item the user left out.
    name: str


@dataclass(frozen=True)
class LunchOverrides:
    """The changes that the user asked for to the lunch of one day.

    The picker makes the lunch of the day from the menu with these changes, so
    a change stays when `propose` runs again, e.g. in the daily scheduled job.
    """

    # The items that the user asked for, in the order in which the user asked
    # for the items.
    included_items: tuple[IncludedItem, ...] = ()
    left_out_items: tuple[LeftOutItem, ...] = ()
    # The number of sides and the number of drinks that the lunch should have,
    # e.g. 0 drinks after "no drink". None when the user has not asked for a
    # number, and the fill then adds as many as fit the credit.
    number_of_sides: int | None = None
    number_of_drinks: int | None = None


@dataclass(frozen=True)
class IncludedItemNotAdded:
    """An item that the user asked for and that the picker did not add."""

    included_item: IncludedItem
    # The item on the menu of the day. None when the menu no longer lists the
    # item.
    item: feedr.MenuItem | None
    # Why the item cannot be proposed. None when the menu no longer lists the
    # item.
    reasons: ReasonsItemsAreLeftOut | None
    # The credit that was left when the picker tried to add the item, which the
    # explanation "costs more than the £2.40 left of your credit" needs.
    credit_left_pence: int


@dataclass(frozen=True)
class OptionChoiceNotUsed:
    """A choice that the user asked for and that the picker did not use."""

    item_name: str
    choice_name: str
    # Why the choice cannot be proposed, e.g. because the choice contains one
    # of the user's allergens. None when the item no longer offers the choice.
    reasons: ReasonsItemsAreLeftOut | None


@dataclass(frozen=True)
class LunchProposal:
    """What fuelr proposes for one lunch day."""

    # The lunch day as Feedr lists it. `approve` finds the lunch day in Feedr's
    # list again by the name that Feedr gives to the day.
    lunch_day: feedr.LunchDay
    day: date
    # The credit that Feedr reported for the day when fuelr made the proposal.
    credit_pence: int
    # The items that fuelr proposes, each with the option choices for the item.
    # A main is the first item. The list is empty when the lunch has no main,
    # because no main on the menu of the day can be proposed to the user.
    picks: list[feedr.OrderItem]
    # Why fuelr proposes no main for the day, which `propose` tells the user.
    # None when fuelr proposes a main.
    reasons_for_no_main: ReasonsItemsAreLeftOut | None
    # The changes that the user asked for to the lunch of the day, with which
    # the picker made the lunch.
    overrides: LunchOverrides
    # The items that the user asked for and that the picker did not add, which
    # `propose` and `ask` tell the user.
    included_items_not_added: list[IncludedItemNotAdded]
    # The choices that the user asked for and that the picker did not use, which
    # `propose` and `ask` tell the user. The picker makes another choice in
    # place of a choice that the option group needs.
    option_choices_not_used: list[OptionChoiceNotUsed]


def propose_lunch(
    menu: feedr.DayMenu,
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
    core_ids_of_sides_not_eaten_on_their_own: frozenset[str],
    overrides: LunchOverrides,
) -> LunchProposal:
    """Proposes a main, and sides and drinks for the credit that the main leaves.

    Makes the lunch with the changes that the user asked for. The mains that
    the user asked for come first, and the picker picks a main only when the
    user asked for no main that can be added. The other items that the user
    asked for come next, and the fill then uses the credit that is left. The
    picker never adds an item that the user left out.

    Proposes nothing when the lunch has no main.
    `core_ids_of_sides_not_eaten_on_their_own` holds the ids of the sides that
    the LLM has judged to be eaten only with other food, such as a sauce or a
    garnish. The fill never adds such a side.
    """
    items_by_item_id = {item.item_id: item for item in menu.items}
    left_out_item_ids = {
        left_out_item.item_id for left_out_item in overrides.left_out_items
    }
    # The user asks for a main to have that main in place of the main that the
    # picker would pick, so the mains that the user asked for are added before
    # the picker picks a main. The other items that the user asked for are
    # added after the main, so that a side that the user asked for does not
    # take the credit that the main needs. A side that does not fit the credit
    # that the main leaves is not added, and the user is told why, e.g. "Fries
    # was not added, because Fries costs more than the £2.40 left of your
    # credit."
    included_mains = [
        included_item
        for included_item in overrides.included_items
        if _is_main(items_by_item_id.get(included_item.item_id))
    ]
    included_sides_and_drinks = [
        included_item
        for included_item in overrides.included_items
        if not _is_main(items_by_item_id.get(included_item.item_id))
    ]
    picks, included_items_not_added, option_choices_not_used = _prepare_included_items(
        included_mains,
        items_by_item_id,
        user,
        menu.credit_pence,
        read_option_groups,
    )
    reasons_for_no_main = None
    if not picks:
        main, reasons_for_no_main = _pick_main(
            menu, user, left_out_item_ids, read_option_groups
        )
        picks = [] if main is None else [main]
    if picks:
        included_picks, more_included_items_not_added, more_option_choices_not_used = (
            _prepare_included_items(
                included_sides_and_drinks,
                items_by_item_id,
                user,
                menu.credit_pence - sum(pick.price_pence for pick in picks),
                read_option_groups,
            )
        )
        picks.extend(included_picks)
        included_items_not_added.extend(more_included_items_not_added)
        option_choices_not_used.extend(more_option_choices_not_used)
        picks.extend(
            _fill_credit(
                menu,
                user,
                picks,
                menu.credit_pence - sum(pick.price_pence for pick in picks),
                read_option_groups,
                core_ids_of_sides_not_eaten_on_their_own,
                overrides,
            )
        )
    return LunchProposal(
        lunch_day=menu.lunch_day,
        # Feedr gives the start of the delivery slot in UTC. The delivery day
        # is the day of that moment at the user's office, which is not always
        # the day in UTC. A lunch at an office in Auckland, for example, starts
        # on the evening before in UTC.
        day=menu.delivery_start.astimezone(user.timezone).date(),
        credit_pence=menu.credit_pence,
        picks=picks,
        reasons_for_no_main=reasons_for_no_main,
        overrides=overrides,
        included_items_not_added=included_items_not_added,
        option_choices_not_used=option_choices_not_used,
    )


def find_reasons_item_cannot_be_proposed(
    item: feedr.MenuItem, user: feedr.CanteenUser, credit_pence: int
) -> ReasonsItemsAreLeftOut | None:
    """Finds why an item that fuelr proposed earlier can no longer be proposed.

    Returns None when the item can still be proposed. `approve` asks this
    before `approve` orders an item, because the item, the user's Feedr
    profile, and the credit can all change between the proposal and the order.
    An item that sold out after the proposal, for example, can no longer be
    proposed.

    The option choices for the item are not checked here.
    `find_proposed_option_choices` checks the option choices.
    """
    fitting_items, reasons_item_is_left_out = _find_fitting_items(
        [item], user, credit_pence
    )
    return None if fitting_items else reasons_item_is_left_out


def find_proposed_option_choices(
    item: feedr.MenuItem,
    ids_of_proposed_option_choices: Collection[tuple[str, str]],
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
) -> list[feedr.OptionChoice] | None:
    """Finds the option choices that fuelr proposed earlier for an item.

    `ids_of_proposed_option_choices` holds the id of the option group and the
    id of the choice for each option choice that fuelr proposed. Returns the
    proposed option choices as Feedr offers the option choices now.

    Returns None when the item can no longer be ordered with the proposed
    option choices: Feedr no longer offers one of the option choices, one of
    the option choices can no longer be proposed to the user, or Feedr now
    requires more choices from an option group than fuelr proposed. `approve`
    asks this before `approve` orders an item, because the option groups of
    the item and the user's Feedr profile can change between the proposal and
    the order.
    """
    if not item.needs_option_choice and not ids_of_proposed_option_choices:
        return []
    option_groups = read_option_groups(item)
    offered_option_choices = {
        (choice.group_id, choice.choice_id): choice
        for option_group in option_groups
        for choice in option_group.choices
    }
    option_choices = []
    for ids_of_option_choice in ids_of_proposed_option_choices:
        choice = offered_option_choices.get(ids_of_option_choice)
        if choice is None or not _can_propose_option_choice(choice, user):
            return None
        option_choices.append(choice)
    for option_group in option_groups:
        number_of_choices = sum(
            choice.group_id == option_group.group_id for choice in option_choices
        )
        if number_of_choices < option_group.number_of_required_choices:
            return None
    return option_choices


def _pick_main(
    menu: feedr.DayMenu,
    user: feedr.CanteenUser,
    left_out_item_ids: set[str],
    read_option_groups: ReadOptionGroups,
) -> tuple[feedr.OrderItem | None, ReasonsItemsAreLeftOut | None]:
    """Picks the main that uses the most of the day's credit.

    Never picks a main that the user left out. Returns the main with the option
    choices for the main, and None. When no main can be proposed to the user,
    returns None and the reasons.
    """
    fitting_mains, reasons_for_no_main = _find_fitting_items(
        [
            item
            for item in menu.items
            if _is_main(item) and item.item_id not in left_out_item_ids
        ],
        user,
        menu.credit_pence,
    )
    reasons_mains_are_left_out = set(reasons_for_no_main.reasons_items_are_left_out)
    # Try the mains from the highest price to the lowest. `sorted` keeps mains
    # with the same price in the order in which Feedr lists the mains, so of
    # two mains with the same price, the main that Feedr lists first is tried
    # first.
    for main in sorted(fitting_mains, key=lambda main: -main.price_pence):
        option_choices_and_choices_not_used = _choose_option_choices(
            main, user, read_option_groups
        )
        if option_choices_and_choices_not_used is None:
            reasons_mains_are_left_out.add(
                ReasonItemIsLeftOut.HAS_REQUIRED_OPTION_WITHOUT_FITTING_CHOICE
            )
            continue
        option_choices, _ = option_choices_and_choices_not_used
        main_with_option_choices = feedr.OrderItem(main, option_choices)
        # An option choice can add to the price of the main, e.g. a main that
        # is served with roast vegetables for £0.75 more.
        if main_with_option_choices.price_pence > menu.credit_pence:
            reasons_mains_are_left_out.add(ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT)
            continue
        return main_with_option_choices, None
    return None, replace(
        reasons_for_no_main,
        reasons_items_are_left_out=frozenset(reasons_mains_are_left_out),
    )


def _fill_credit(
    menu: feedr.DayMenu,
    user: feedr.CanteenUser,
    picks: list[feedr.OrderItem],
    credit_left_pence: int,
    read_option_groups: ReadOptionGroups,
    core_ids_of_sides_not_eaten_on_their_own: frozenset[str],
    overrides: LunchOverrides,
) -> list[feedr.OrderItem]:
    """Fills the credit that the lunch leaves with sides and drinks.

    `picks` are the items that the lunch has already: the main and the items
    that the user asked for. The fill keeps the lunch balanced: when the lunch
    has as many sides as drinks, the fill adds a side and a drink together, and
    otherwise the fill first adds an item of the category that the lunch has
    fewer of. A side and a drink that fit the credit together are therefore
    added even when one side or one drink alone would use more of the credit.

    Never adds more sides or more drinks than the user asked for, and never
    adds an item that the user left out or that the lunch has already. Stops
    when no other side or drink fits the credit that is left. A side or a drink
    is added at most once.
    """
    left_out_item_ids = {
        left_out_item.item_id for left_out_item in overrides.left_out_items
    }
    item_ids_in_lunch = {pick.item.item_id for pick in picks}
    fitting_sides_and_drinks, _ = _find_fitting_items(
        [
            item
            for item in menu.items
            if not _is_main(item)
            and item.item_id not in left_out_item_ids
            and item.item_id not in item_ids_in_lunch
            # A side that a person eats only with other food, such as the
            # green chutney and the green chilli that a vendor sells as sides
            # for 66p each, would use up the credit without being a part of
            # the lunch that the user would eat.
            and item.core_id not in core_ids_of_sides_not_eaten_on_their_own
        ],
        user,
        credit_left_pence,
    )
    # The sides and drinks that can still be added, by the id of the item and
    # in the order in which Feedr lists the items.
    candidates = {
        item.item_id: feedr.OrderItem(item, []) for item in fitting_sides_and_drinks
    }
    # The candidates that need an option choice and have none yet. fuelr makes
    # the option choices of a candidate only when the candidate is about to be
    # added, because fuelr has to ask Feedr for the option groups of the
    # candidate, and each read is one request to Feedr.
    ids_of_candidates_without_option_choices = {
        item.item_id for item in fitting_sides_and_drinks if item.needs_option_choice
    }
    # How many sides and how many drinks the lunch has. Two of the same drink
    # count as two drinks.
    numbers_in_lunch = {
        category: sum(pick.quantity for pick in picks if pick.item.category is category)
        for category in (feedr.ItemCategory.SIDE, feedr.ItemCategory.DRINK)
    }
    # The most sides and the most drinks that the lunch may have. None when the
    # user has not asked for a number.
    largest_numbers = {
        feedr.ItemCategory.SIDE: overrides.number_of_sides,
        feedr.ItemCategory.DRINK: overrides.number_of_drinks,
    }
    sides_and_drinks = []
    while True:
        categories_with_room = {
            category
            for category, largest_number in largest_numbers.items()
            if largest_number is None or numbers_in_lunch[category] < largest_number
        }
        next_sides_and_drinks = _find_next_sides_and_drinks(
            [
                candidate
                for candidate in candidates.values()
                if candidate.item.category in categories_with_room
            ],
            credit_left_pence,
            numbers_in_lunch,
        )
        if not next_sides_and_drinks:
            return sides_and_drinks
        without_option_choices = [
            order_item.item
            for order_item in next_sides_and_drinks
            if order_item.item.item_id in ids_of_candidates_without_option_choices
        ]
        if not without_option_choices:
            sides_and_drinks.extend(next_sides_and_drinks)
            for order_item in next_sides_and_drinks:
                credit_left_pence -= order_item.price_pence
                numbers_in_lunch[order_item.item.category] += 1
                del candidates[order_item.item.item_id]
            continue
        # Make the option choices, and then find the next side and drink again.
        # An option choice can add to the price of a candidate, and a candidate
        # can have a required option with no choice that can be proposed to the
        # user, so another side and drink can now use more of the credit.
        for item in without_option_choices:
            ids_of_candidates_without_option_choices.remove(item.item_id)
            option_choices_and_choices_not_used = _choose_option_choices(
                item, user, read_option_groups
            )
            if option_choices_and_choices_not_used is None:
                del candidates[item.item_id]
            else:
                option_choices, _ = option_choices_and_choices_not_used
                candidates[item.item_id] = feedr.OrderItem(item, option_choices)


def _find_next_sides_and_drinks(
    candidates: list[feedr.OrderItem],
    credit_left_pence: int,
    numbers_in_lunch: dict[feedr.ItemCategory, int],
) -> list[feedr.OrderItem]:
    """Finds the side, the drink, or the side and the drink that the fill adds next.

    When the lunch has as many sides as drinks, finds the side and the drink
    that together use the most of the credit. When the lunch has fewer sides
    than drinks, finds the side that uses the most of the credit, and the other
    way round. When nothing of that kind fits the credit, finds the one side or
    drink that uses the most of the credit. Returns nothing when no candidate
    fits the credit.
    """
    sides = [
        candidate
        for candidate in candidates
        if candidate.item.category is feedr.ItemCategory.SIDE
    ]
    drinks = [
        candidate
        for candidate in candidates
        if candidate.item.category is feedr.ItemCategory.DRINK
    ]
    number_of_sides = numbers_in_lunch[feedr.ItemCategory.SIDE]
    number_of_drinks = numbers_in_lunch[feedr.ItemCategory.DRINK]
    if number_of_sides == number_of_drinks:
        pairs_that_fit_credit = [
            [side, drink]
            for side in sides
            for drink in drinks
            if side.price_pence + drink.price_pence <= credit_left_pence
        ]
        # `max` returns the first of several candidates with the same price. Of
        # two pairs with the same price, the pair with the side that Feedr
        # lists first is therefore taken.
        if pairs_that_fit_credit:
            return max(
                pairs_that_fit_credit,
                key=lambda pair: sum(candidate.price_pence for candidate in pair),
            )
        candidates_of_category_with_fewer_items = []
    elif number_of_sides < number_of_drinks:
        candidates_of_category_with_fewer_items = sides
    else:
        candidates_of_category_with_fewer_items = drinks
    for candidates_to_try in (candidates_of_category_with_fewer_items, candidates):
        candidates_that_fit_credit = [
            candidate
            for candidate in candidates_to_try
            if candidate.price_pence <= credit_left_pence
        ]
        if candidates_that_fit_credit:
            return [
                max(
                    candidates_that_fit_credit,
                    key=lambda candidate: candidate.price_pence,
                )
            ]
    return []


def _prepare_included_items(
    included_items: list[IncludedItem],
    items_by_item_id: dict[str, feedr.MenuItem],
    user: feedr.CanteenUser,
    credit_left_pence: int,
    read_option_groups: ReadOptionGroups,
) -> tuple[
    list[feedr.OrderItem], list[IncludedItemNotAdded], list[OptionChoiceNotUsed]
]:
    """Prepares the items that the user asked for, in the order of the list.

    Returns the items that can be added, each with the option choices for the
    item, the items that cannot be added, and the choices that the user asked
    for and that cannot be used. An item can be added when the item passes
    every check of `propose` and fits the credit that the items before it
    leave.
    """
    picks = []
    included_items_not_added = []
    option_choices_not_used = []
    for included_item in included_items:
        item = items_by_item_id.get(included_item.item_id)
        pick_or_reasons = _prepare_included_item(
            included_item, item, user, credit_left_pence, read_option_groups
        )
        if isinstance(pick_or_reasons, tuple):
            pick, more_option_choices_not_used = pick_or_reasons
            picks.append(pick)
            option_choices_not_used.extend(more_option_choices_not_used)
            credit_left_pence -= pick.price_pence
        else:
            included_items_not_added.append(
                IncludedItemNotAdded(
                    included_item, item, pick_or_reasons, credit_left_pence
                )
            )
    return picks, included_items_not_added, option_choices_not_used


def _prepare_included_item(
    included_item: IncludedItem,
    item: feedr.MenuItem | None,
    user: feedr.CanteenUser,
    credit_left_pence: int,
    read_option_groups: ReadOptionGroups,
) -> tuple[feedr.OrderItem, list[OptionChoiceNotUsed]] | ReasonsItemsAreLeftOut | None:
    """Prepares one item that the user asked for.

    Returns the item with the option choices for the item, and the choices that
    the user asked for and that cannot be used. Returns None when the menu no
    longer lists the item, and the reasons when the item cannot be added.
    """
    if item is None:
        return None
    # The user asking for an item does not change the checks. `approve` orders
    # an item only when the item passes every check of `propose`, so an item
    # that, e.g., contains one of the user's allergens would never be ordered.
    fitting_items, reasons = _find_fitting_items([item], user, credit_left_pence)
    if not fitting_items:
        return reasons
    option_choices_and_choices_not_used = _choose_option_choices(
        item, user, read_option_groups, included_item.option_groups
    )
    if option_choices_and_choices_not_used is None:
        return replace(
            reasons,
            reasons_items_are_left_out=frozenset(
                {ReasonItemIsLeftOut.HAS_REQUIRED_OPTION_WITHOUT_FITTING_CHOICE}
            ),
        )
    option_choices, option_choices_not_used = option_choices_and_choices_not_used
    pick = feedr.OrderItem(item, option_choices, included_item.quantity)
    # The option choices and a quantity above 1 can take the price above the
    # credit that is left.
    if pick.price_pence > credit_left_pence:
        return replace(
            reasons,
            reasons_items_are_left_out=frozenset(
                {ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT}
            ),
        )
    return pick, option_choices_not_used


def _is_main(item: feedr.MenuItem | None) -> bool:
    return item is not None and item.category is feedr.ItemCategory.MAIN


def _choose_option_choices(
    item: feedr.MenuItem,
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
    chosen_option_groups: tuple[ChosenOptionGroup, ...] = (),
) -> tuple[list[feedr.OptionChoice], list[OptionChoiceNotUsed]] | None:
    """Makes the option choices that Feedr requires for an item, with the choices
    that the user asked for.

    From an option group that the user asked for choices from, takes the
    user's choices that Feedr still offers and that can be proposed to the
    user, at most as many as Feedr allows. From each option group, then takes
    as many more choices as Feedr requires, starting with the choice that Feedr
    lists first and skipping every choice that cannot be proposed to the user.
    Takes no other choice from an option group that the user can leave empty.

    Returns the option choices, and the choices that the user asked for and
    that cannot be used. Returns None when an option group has fewer choices
    that can be proposed to the user than Feedr requires.
    """
    # Feedr's menu says whether an item needs an option choice, so fuelr asks
    # Feedr for the option groups only of an item that needs an option choice
    # or for which the user asked for choices.
    if not item.needs_option_choice and not chosen_option_groups:
        return [], []
    chosen_option_groups_by_group_id = {
        chosen_option_group.group_id: chosen_option_group
        for chosen_option_group in chosen_option_groups
    }
    option_choices = []
    option_choices_not_used = []
    for option_group in read_option_groups(item):
        offered_choices = {choice.choice_id: choice for choice in option_group.choices}
        choices_of_group = []
        chosen_option_group = chosen_option_groups_by_group_id.get(
            option_group.group_id
        )
        for chosen_choice in chosen_option_group.choices if chosen_option_group else ():
            choice = offered_choices.get(chosen_choice.choice_id)
            if choice is None:
                option_choices_not_used.append(
                    OptionChoiceNotUsed(item.name, chosen_choice.name, None)
                )
            elif not _can_propose_option_choice(choice, user):
                option_choices_not_used.append(
                    OptionChoiceNotUsed(
                        item.name,
                        chosen_choice.name,
                        _find_reasons_option_choice_cannot_be_proposed(choice, user),
                    )
                )
            # The model is told to keep to the maximum number of choices of the
            # option group, and fuelr checks the maximum as well. Feedr's web app
            # does not let a user take more choices than the maximum, so Feedr
            # potentially refuses an order with more choices.
            elif (
                option_group.maximum_number_of_choices is None
                or len(choices_of_group) < option_group.maximum_number_of_choices
            ):
                choices_of_group.append(choice)
        for choice in option_group.choices:
            if len(choices_of_group) >= option_group.number_of_required_choices:
                break
            if choice not in choices_of_group and _can_propose_option_choice(
                choice, user
            ):
                choices_of_group.append(choice)
        if len(choices_of_group) < option_group.number_of_required_choices:
            return None
        option_choices.extend(choices_of_group)
    return option_choices, option_choices_not_used


def _find_reasons_option_choice_cannot_be_proposed(
    choice: feedr.OptionChoice, user: feedr.CanteenUser
) -> ReasonsItemsAreLeftOut:
    """Finds why an option choice cannot be proposed to the user.

    The reasons have the shape of the reasons for an item, so that `propose`
    and `ask` explain a choice in the words of an item, e.g. "contains sesame".
    """
    reason_about_allergens = (
        _find_reason_about_allergens(choice.allergens, user)
        if user.required_dietary_labels <= choice.dietary_labels
        else None
    )
    return ReasonsItemsAreLeftOut(
        required_dietary_labels=user.required_dietary_labels,
        # No reason means that the choice lacks the label of a dietary
        # preference that the user has set, as for an item.
        reasons_items_are_left_out=frozenset(
            () if reason_about_allergens is None else (reason_about_allergens,)
        ),
        allergens_of_user_in_each_item=frozenset(
            {_find_allergens_of_user(choice.allergens, user)}
            if reason_about_allergens is ReasonItemIsLeftOut.CONTAINS_ALLERGEN_OF_USER
            else ()
        ),
    )


def _can_propose_option_choice(
    choice: feedr.OptionChoice, user: feedr.CanteenUser
) -> bool:
    """Says whether an option choice passes the checks that an item passes.

    A vendor declares the allergens and the dietary labels of a choice apart
    from the allergens and the dietary labels of the item, so the allergens
    and the dietary labels of an item do not cover the choices for the item.
    """
    return (
        user.required_dietary_labels <= choice.dietary_labels
        and _find_reason_about_allergens(choice.allergens, user) is None
    )


def _find_fitting_items(
    items: list[feedr.MenuItem], user: feedr.CanteenUser, credit_pence: int
) -> tuple[list[feedr.MenuItem], ReasonsItemsAreLeftOut]:
    """Finds the items that can be proposed to the user without option choices.

    Returns the items that can be proposed, and the reasons that the other
    items cannot be proposed. The option choices for an item are not checked
    here, because fuelr has to ask Feedr for the option groups of each item.
    """
    items_with_required_dietary_labels = [
        item
        for item in items
        # An item fits a dietary preference only when the vendor has put the
        # label of the preference on the item. An item without the label could
        # contain something that the user does not eat, so such an item is
        # never proposed to a user who has set the preference.
        if user.required_dietary_labels <= item.dietary_labels
    ]
    fitting_items = []
    reasons_items_are_left_out = set()
    allergens_of_user_in_each_item = set()
    for item in items_with_required_dietary_labels:
        reason = _find_reason_to_leave_item_out(item, user, credit_pence)
        if reason is None:
            fitting_items.append(item)
        else:
            reasons_items_are_left_out.add(reason)
        if reason is ReasonItemIsLeftOut.CONTAINS_ALLERGEN_OF_USER:
            allergens_of_user_in_each_item.add(
                _find_allergens_of_user(item.allergens, user)
            )
    return fitting_items, ReasonsItemsAreLeftOut(
        required_dietary_labels=user.required_dietary_labels,
        reasons_items_are_left_out=frozenset(reasons_items_are_left_out),
        allergens_of_user_in_each_item=frozenset(allergens_of_user_in_each_item),
    )


def _find_reason_to_leave_item_out(
    item: feedr.MenuItem, user: feedr.CanteenUser, credit_pence: int
) -> ReasonItemIsLeftOut | None:
    """Finds why an item cannot be proposed to the user.

    Returns None when the item can be proposed. An item can fail more than one
    check, but the reason the user sees is the first check that the item fails.
    """
    if item.is_sold_out:
        return ReasonItemIsLeftOut.SOLD_OUT
    reason_about_allergens = _find_reason_about_allergens(item.allergens, user)
    if reason_about_allergens is not None:
        return reason_about_allergens
    # An order above the credit is charged to the user, so an item that costs
    # more than the credit is never proposed.
    if item.price_pence > credit_pence:
        return ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT
    return None


def _find_reason_about_allergens(
    allergens: frozenset[str] | None, user: feedr.CanteenUser
) -> ReasonItemIsLeftOut | None:
    """Finds why the allergens of an item or of an option choice keep the item
    or the option choice from the user.

    `allergens` are the allergens that the vendor declares, and None when the
    vendor entered nothing. Returns None when the allergens keep nothing from
    the user.
    """
    if _find_allergens_of_user(allergens, user):
        return ReasonItemIsLeftOut.CONTAINS_ALLERGEN_OF_USER
    if user.allergens:
        # An item with no allergen data could contain one of the user's
        # allergens. Such an item is never proposed to a user who has
        # allergens.
        if allergens is None:
            return ReasonItemIsLeftOut.HAS_NO_ALLERGEN_DATA
        # An allergen name that fuelr does not know could be another name for
        # one of the user's allergens, e.g. "soya" for "soybeans". An item with
        # such an allergen name is never proposed to a user who has allergens.
        if not allergens <= set(feedr.ALLERGENS):
            return ReasonItemIsLeftOut.HAS_ALLERGEN_NAME_UNKNOWN_TO_FUELR
    return None


def _find_allergens_of_user(
    allergens: frozenset[str] | None, user: feedr.CanteenUser
) -> frozenset[str]:
    """Finds the allergens of the user among the allergens that a vendor declares."""
    if allergens is None:
        return frozenset()
    return allergens & user.allergens
