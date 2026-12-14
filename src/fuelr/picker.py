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
class LunchProposal:
    """What fuelr proposes for one lunch day."""

    # The lunch day as Feedr lists it. `approve` finds the lunch day in Feedr's
    # list again by the name that Feedr gives to the day.
    lunch_day: feedr.LunchDay
    day: date
    # The credit that Feedr reported for the day when fuelr made the proposal.
    credit_pence: int
    # The items that fuelr proposes, each with the option choices for the item.
    # The main is the first item. The list is empty when no main on the menu of
    # the day can be proposed to the user.
    picks: list[feedr.OrderItem]
    # Why fuelr proposes no main for the day, which `propose` tells the user.
    # None when fuelr proposes a main.
    reasons_for_no_main: ReasonsItemsAreLeftOut | None


def propose_lunch(
    menu: feedr.DayMenu,
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
    core_ids_of_sides_not_eaten_on_their_own: frozenset[str],
) -> LunchProposal:
    """Proposes a main, and sides and drinks for the credit that the main leaves.

    Proposes nothing when no main on the menu can be proposed to the user.
    `core_ids_of_sides_not_eaten_on_their_own` holds the ids of the sides that
    the LLM has judged to be eaten only with other food, such as a sauce or a
    garnish. The picker never proposes such a side.
    """
    main, reasons_for_no_main = _pick_main(menu, user, read_option_groups)
    picks = []
    if main is not None:
        credit_left_pence = menu.credit_pence - main.price_pence
        sides_and_drinks = _fill_credit(
            menu,
            user,
            credit_left_pence,
            read_option_groups,
            core_ids_of_sides_not_eaten_on_their_own,
        )
        picks = [main, *sides_and_drinks]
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
    menu: feedr.DayMenu, user: feedr.CanteenUser, read_option_groups: ReadOptionGroups
) -> tuple[feedr.OrderItem | None, ReasonsItemsAreLeftOut | None]:
    """Picks the main that uses the most of the day's credit.

    Returns the main with the option choices for the main, and None. When no
    main can be proposed to the user, returns None and the reasons.
    """
    fitting_mains, reasons_for_no_main = _find_fitting_items(
        [item for item in menu.items if item.category is feedr.ItemCategory.MAIN],
        user,
        menu.credit_pence,
    )
    reasons_mains_are_left_out = set(reasons_for_no_main.reasons_items_are_left_out)
    # Try the mains from the highest price to the lowest. `sorted` keeps mains
    # with the same price in the order in which Feedr lists the mains, so of
    # two mains with the same price, the main that Feedr lists first is tried
    # first.
    for main in sorted(fitting_mains, key=lambda main: -main.price_pence):
        option_choices = _choose_option_choices(main, user, read_option_groups)
        if option_choices is None:
            reasons_mains_are_left_out.add(
                ReasonItemIsLeftOut.HAS_REQUIRED_OPTION_WITHOUT_FITTING_CHOICE
            )
            continue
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
    credit_left_pence: int,
    read_option_groups: ReadOptionGroups,
    core_ids_of_sides_not_eaten_on_their_own: frozenset[str],
) -> list[feedr.OrderItem]:
    """Fills the credit that the main leaves with sides and drinks.

    Adds one side and one drink at a time, so that the lunch has a side and a
    drink before the lunch has a second side or a second drink. A side and a
    drink that fit the credit together are therefore added even when one side
    or one drink alone would use more of the credit. Stops when no other side
    or drink fits the credit that is left. A side or a drink is added at most
    once.
    """
    fitting_sides_and_drinks, _ = _find_fitting_items(
        [
            item
            for item in menu.items
            if item.category is not feedr.ItemCategory.MAIN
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
    sides_and_drinks = []
    while True:
        next_side_and_drink = _find_side_and_drink_that_use_most_credit(
            list(candidates.values()), credit_left_pence
        )
        if not next_side_and_drink:
            return sides_and_drinks
        without_option_choices = [
            order_item.item
            for order_item in next_side_and_drink
            if order_item.item.item_id in ids_of_candidates_without_option_choices
        ]
        if not without_option_choices:
            sides_and_drinks.extend(next_side_and_drink)
            for order_item in next_side_and_drink:
                credit_left_pence -= order_item.price_pence
                del candidates[order_item.item.item_id]
            continue
        # Make the option choices, and then find the next side and drink again.
        # An option choice can add to the price of a candidate, and a candidate
        # can have a required option with no choice that can be proposed to the
        # user, so another side and drink can now use more of the credit.
        for item in without_option_choices:
            ids_of_candidates_without_option_choices.remove(item.item_id)
            option_choices = _choose_option_choices(item, user, read_option_groups)
            if option_choices is None:
                del candidates[item.item_id]
            else:
                candidates[item.item_id] = feedr.OrderItem(item, option_choices)


def _find_side_and_drink_that_use_most_credit(
    candidates: list[feedr.OrderItem], credit_left_pence: int
) -> list[feedr.OrderItem]:
    """Finds the side and the drink that together use the most of the credit.

    When no side and drink fit the credit together, returns the one side or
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
    pairs_that_fit_credit = [
        [side, drink]
        for side in sides
        for drink in drinks
        if side.price_pence + drink.price_pence <= credit_left_pence
    ]
    # `max` returns the first of several candidates with the same price. Of
    # two pairs with the same price, the pair with the side that Feedr lists
    # first is therefore taken.
    if pairs_that_fit_credit:
        return max(
            pairs_that_fit_credit,
            key=lambda pair: sum(candidate.price_pence for candidate in pair),
        )
    candidates_that_fit_credit = [
        candidate
        for candidate in candidates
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


def _choose_option_choices(
    item: feedr.MenuItem, user: feedr.CanteenUser, read_option_groups: ReadOptionGroups
) -> list[feedr.OptionChoice] | None:
    """Makes the option choices that Feedr requires for an item.

    From each option group, takes as many choices as Feedr requires, starting
    with the choice that Feedr lists first and skipping every choice that
    cannot be proposed to the user. Takes no choice from an option group that
    the user can leave empty.

    Returns None when an option group has fewer choices that can be proposed to
    the user than Feedr requires.
    """
    # Feedr's menu says whether an item needs an option choice, so fuelr asks
    # Feedr for the option groups only of an item that needs an option choice.
    if not item.needs_option_choice:
        return []
    option_choices = []
    for option_group in read_option_groups(item):
        fitting_choices = [
            choice
            for choice in option_group.choices
            if _can_propose_option_choice(choice, user)
        ]
        if len(fitting_choices) < option_group.number_of_required_choices:
            return None
        option_choices.extend(
            fitting_choices[: option_group.number_of_required_choices]
        )
    return option_choices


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
