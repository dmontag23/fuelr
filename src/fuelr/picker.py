"""Picks what fuelr proposes for one lunch day. The picker is plain code."""

import enum
from collections.abc import Callable, Collection
from dataclasses import dataclass, replace
from datetime import date
from itertools import combinations, product

from fuelr import feedr
from fuelr.goals import Goal
from fuelr.nutrition import LunchNutrition
from fuelr.ranking import Ranking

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
    EXCLUDED_BY_PROFILE = enum.auto()
    COSTS_MORE_THAN_CREDIT = enum.auto()
    HAS_REQUIRED_OPTION_WITHOUT_FITTING_CHOICE = enum.auto()
    HAS_REQUIRED_OPTION_EXCLUDED_BY_PROFILE = enum.auto()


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
    """An item that the lunch of one day keeps: an item that the user asked for,
    e.g. with "add the fries", or an item that fuelr picked for the lunch, e.g.
    the main, and that a change kept, so that the lunch stays as the user saw
    the lunch.
    """

    # The `core_id` of the menu item.
    core_id: str
    # The name of the item when the user asked for the item, or when a change
    # kept the item. fuelr names the item by this name when the menu of the day
    # no longer lists the item.
    name: str
    # The category of the item when the user asked for the item, or when a
    # change kept the item. The picker needs the category of an item that the
    # menu of the day no longer lists, e.g. to propose another main in place of
    # a main that the vendor has taken off the menu.
    category: feedr.ItemCategory
    # How many of the item the user asked for, e.g. 2 for two of the same drink.
    quantity: int
    # The option groups from which the user asked for choices, e.g. focaccia
    # bread as a base. The picker makes the choices of the other option groups.
    option_groups: tuple[ChosenOptionGroup, ...] = ()
    # True for an item that fuelr picked, and False for an item that the user
    # asked for. When an item that fuelr picked can no longer be proposed, e.g.
    # because the item has sold out, fuelr proposes another item in its place.
    # fuelr proposes no item in place of a side or a drink that the user asked
    # for, because the user chose the item. A number of sides or drinks that
    # the user asks for keeps the items that the user asked for before the
    # items that fuelr picked.
    picked_by_fuelr: bool = False


@dataclass(frozen=True)
class LeftOutItem:
    """An item that the user asked to leave out of the lunch of one day."""

    # The `core_id` of the menu item.
    core_id: str
    # The name of the item when the user asked to leave the item out. No code
    # reads the name. The name is saved because the id of the item does not
    # tell a person who reads the database which item the user left out.
    name: str


@dataclass(frozen=True)
class LunchOverrides:
    """The changes that the user asked for to the lunch of one day, with the
    items of the lunch that each change kept.

    The picker makes the lunch of the day from the menu with these changes, so
    a change stays when `propose` runs again, e.g. in the daily scheduled job.
    """

    # The items of the lunch that the last change kept, in the order of the
    # lunch, and then the items that the user asked for and that the lunch did
    # not have, e.g. a side that had sold out.
    included_items: tuple[IncludedItem, ...] = ()
    left_out_items: tuple[LeftOutItem, ...] = ()
    # The number of sides and the number of drinks that the lunch should have,
    # e.g. 0 drinks after "no drink". None when the user has not asked for a
    # number, and the fill then adds as many as fit the credit.
    number_of_sides: int | None = None
    number_of_drinks: int | None = None
    # Whether the user asked for no lunch on the day, e.g. because the user has
    # lunch with friends. The picker then proposes nothing for the day. The
    # other changes stay, so that they apply again when the user asks for lunch
    # again.
    no_lunch: bool = False
    # Goals for the day take precedence over standing goals.
    goals: tuple[Goal, ...] = ()

    @property
    def has_item_changes(self) -> bool:
        """A goal alone leaves the picker free to choose the whole lunch."""
        return replace(self, goals=()) != LunchOverrides()


@dataclass(frozen=True)
class IncludedItemNotAdded:
    """An item that the lunch keeps and that the picker did not add, because the
    item can no longer be proposed.

    The item is an item that the user asked for, or an item that fuelr picked.
    fuelr proposes another main in place of the main of the lunch, and another
    side or drink in place of a side or a drink that fuelr picked.
    """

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
    # The item that fuelr proposes in place of the item. None when fuelr
    # proposes no item in its place.
    replacement: feedr.OrderItem | None = None
    # The credit that was left when fuelr looked for an item to propose in
    # place of a side or a drink that fuelr picked, and found none that fits.
    # The explanation "no other side that fuelr can propose to you fits the
    # £1.55 left of your credit" needs the credit. None when fuelr did not look
    # for such an item.
    credit_left_for_replacement_pence: int | None = None


@dataclass(frozen=True)
class OptionChoiceNotUsed:
    """A choice that the user asked for and that the picker did not use."""

    item_name: str
    choice_name: str
    # Why the choice cannot be proposed, e.g. because the choice contains one
    # of the user's allergens. None when the item no longer offers the choice.
    reasons: ReasonsItemsAreLeftOut | None


@dataclass(frozen=True)
class NumberNotReached:
    """A number of sides or drinks that the user asked for and that the lunch
    does not have, because no other side or drink that fuelr can propose to
    the user fits the credit.
    """

    category: feedr.ItemCategory
    # The number of sides or drinks that the user asked for, e.g. 2 after
    # "another drink" for a lunch with one drink.
    number_asked_for: int
    # The number of sides or drinks that the lunch has.
    number_in_lunch: int
    # The credit that was left when the picker found no other side or drink
    # that fits the credit, which the explanation "fits the £1.55 left of your
    # credit" needs. The lunch can leave less credit, because the picker can
    # add a side after the picker found no drink, and the other way round.
    credit_left_pence: int


@dataclass(frozen=True)
class BetterMain:
    """A main that fits the rest of the lunch and improves the deciding goal."""

    pick: feedr.OrderItem
    nutrient: str
    difference: float
    estimated: bool


@dataclass(frozen=True)
class LunchProposal:
    """What fuelr proposes for one lunch day."""

    # The lunch day as Feedr lists it. `approve` finds the lunch day in Feedr's
    # list again by the name that Feedr gives to the day.
    lunch_day: feedr.LunchDay
    day: date
    # The credit of the day when fuelr made the proposal, without the items of
    # the day's order: the credit that Feedr reported, plus the credit that the
    # items of the order used. The lunch can use the credit of an item of the
    # order, because `approve` cancels an item that the lunch no longer has, and
    # an item that the user keeps is part of the lunch.
    credit_pence: int
    # The items that fuelr proposes, each with the option choices for the item.
    # A main is the first item. The list is empty when the user asked for no
    # lunch on the day, or when no main on the menu of the day can be proposed
    # to the user. The list has no main when the user keeps a main that fuelr
    # did not order.
    picks: list[feedr.OrderItem]
    # The items of the day's order that fuelr did not order and that the user
    # keeps, e.g. a drink that the user added on Feedr's website. They are part
    # of the lunch, and each uses the credit that the item used when the user
    # ordered it. The list is empty when the user asked for no lunch on the
    # day, because `approve` then cancels them.
    items_kept_by_user: list[feedr.OrderedItem]
    # Whether the user ordered on the day on Feedr's website, and fuelr did not
    # place an order on that same day. The items that the user keeps are then
    # the lunch, which the items that fuelr proposes are added to.
    ordered_by_user: bool
    # Why fuelr proposes no main for the day, which `propose` tells the user.
    # None when fuelr proposes a main, or when the user asked for no lunch.
    reasons_for_no_main: ReasonsItemsAreLeftOut | None
    # The changes that the user asked for to the lunch of the day, which the
    # picker made the lunch with, and which the next run of `propose` uses.
    overrides: LunchOverrides
    # The items that the lunch keeps and that the picker did not add, which
    # `propose` and `ask` tell the user: the main of the lunch, the sides and
    # drinks that fuelr picked, and the items that the user asked for. The
    # main comes first, and the other items are in the order of the lunch.
    included_items_not_added: list[IncludedItemNotAdded]
    # The choices that the user asked for and that the picker did not use, which
    # `propose` and `ask` tell the user. The picker makes another choice in
    # place of a choice that the option group needs.
    option_choices_not_used: list[OptionChoiceNotUsed]
    # The numbers of sides and drinks that the user asked for and that the
    # lunch does not have, which `propose` and `ask` tell the user.
    numbers_not_reached: list[NumberNotReached]
    # The sides and drinks that fit the credit that the lunch leaves and that
    # fuelr does not add, because the user has changed the lunch of the day and
    # did not ask for them. `propose` and `ask` name them, and the user can ask
    # for them. Empty for a lunch that the user has not changed, because the
    # picker fills the credit of such a lunch.
    suggested_sides_and_drinks: list[feedr.OrderItem]
    # The figures for the lunch exclude the sides and drinks that fuelr only
    # suggests. MenuChecks adds the figures once the picker has made the lunch.
    nutrition: LunchNutrition = LunchNutrition()
    better_main: BetterMain | None = None
    previous_main: str | None = None

    @property
    def credit_used_pence(self) -> int:
        """The credit of the day that the lunch uses: the price of each pick, and
        the credit that each item that the user keeps used.
        """
        return sum(pick.price_pence for pick in self.picks) + sum(
            item.paid_by_credit_pence for item in self.items_kept_by_user
        )


def propose_lunch(
    menu: feedr.DayMenu,
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
    core_ids_of_sides_not_eaten_on_their_own: frozenset[str],
    overrides: LunchOverrides,
    items_kept_by_user: Collection[feedr.OrderedItem],
    items_user_asked_to_cancel: Collection[feedr.OrderedItem],
    ordered_by_user: bool,
    ranking: Ranking | None = None,
    *,
    switch_for_goals: bool = False,
    previous_picks: tuple[IncludedItem, ...] = (),
) -> LunchProposal:
    """Proposes a main, and sides and drinks for the credit that the main leaves.

    Makes the lunch with the changes that the user asked for. The mains that
    the user asked for come first. The main that fuelr picked for a lunch that
    the user has changed comes next, and the picker picks a main only when
    neither can be added. The sides and drinks that the lunch keeps come next,
    and the fill then uses the credit that is left. The picker never adds an
    item that the user left out.

    `previous_picks` keeps the picks of the last proposal, including the
    choices that fuelr made. Each item must still pass the checks below.
    The saved overrides stay separate so a change of goals can pick again.

    Proposes nothing when the user asked for no lunch on the day, or when the
    lunch has no main. `core_ids_of_sides_not_eaten_on_their_own` holds the ids
    of the sides that the LLM has judged to be eaten only with other food, such
    as a sauce or a garnish. The fill never adds such a side.

    `items_kept_by_user` are the items of the day's order that fuelr did not
    order and that the user keeps, e.g. a drink that the user added on Feedr's
    website. The picker makes the rest of the lunch around them with the credit
    that they leave: a kept main means that the picker adds no main, and a kept
    side or drink counts as a side or a drink of the lunch.

    `items_user_asked_to_cancel` are the items of the day's order that fuelr did
    not order and that the user asked fuelr to cancel. The picker never adds
    such an item unless the user asks for the item, as for an item that the
    user left out.

    `ordered_by_user` is True for a day on which the user ordered on Feedr's
    website, and fuelr did not place an order on that same day. The picker then
    adds only the items that the user asked for: no main, no side, and no drink
    of the picker's own, also when the lunch has no main. The picker suggests
    sides and drinks for the credit that is left, as for a lunch that the user
    has changed.
    """
    day = menu.delivery_day(user.timezone)
    if overrides.no_lunch:
        return LunchProposal(
            lunch_day=menu.lunch_day,
            day=day,
            credit_pence=menu.credit_pence,
            picks=[],
            items_kept_by_user=[],
            ordered_by_user=ordered_by_user,
            reasons_for_no_main=None,
            overrides=overrides,
            included_items_not_added=[],
            option_choices_not_used=[],
            numbers_not_reached=[],
            suggested_sides_and_drinks=[],
        )
    read_option_groups = _read_option_groups_once(read_option_groups)
    items_by_core_id = {item.core_id: item for item in menu.items}
    # The picker does not add an item that the user asked fuelr to cancel, e.g.
    # a Coke that the user ordered on Feedr's website and does not keep. Without
    # this, the fill could add the Coke in the credit that cancelling the Coke
    # gives back.
    left_out_core_ids = {
        left_out_item.core_id for left_out_item in overrides.left_out_items
    } | {
        item.core_id for item in items_user_asked_to_cancel if item.core_id is not None
    }
    items_kept_by_user = list(items_kept_by_user)
    # The credit of the menu includes the credit that the items that the user
    # keeps used, so that the lunch, with those items, uses the credit of the
    # day. The items that fuelr proposes use the rest.
    credit_pence = menu.credit_pence - sum(
        item.paid_by_credit_pence for item in items_kept_by_user
    )
    user_keeps_main = any(
        _is_main(items_by_core_id.get(item.core_id)) for item in items_kept_by_user
    )
    # The user asks for a main to have that main in place of the main of the
    # lunch, so the mains that the user asked for are added before the main
    # that fuelr picked. The sides and drinks are added after the main, so
    # that a side does not take the credit that the main needs. A side that the
    # user asked for and that does not fit the credit that the main leaves is
    # not added, and the user is told why, e.g. "Fries was not added, because
    # Fries costs more than the £2.40 left of your credit."
    included_items = previous_picks or overrides.included_items
    mains_asked_for = [
        included_item
        for included_item in included_items
        if included_item.category is feedr.ItemCategory.MAIN
        and not included_item.picked_by_fuelr
    ]
    mains_picked_by_fuelr = [
        included_item
        for included_item in included_items
        if included_item.category is feedr.ItemCategory.MAIN
        and included_item.picked_by_fuelr
    ]
    sides_and_drinks = [
        included_item
        for included_item in included_items
        if included_item.category is not feedr.ItemCategory.MAIN
    ]
    # When the main has a choice of bases, compare them with the rest of
    # the lunch. A paid upgrade must not displace a side the user kept.
    kept_sides = []
    if (
        (ranking is not None or previous_picks)
        and sides_and_drinks
        and any(
            (item := items_by_core_id.get(main.core_id)) is not None
            and (item.needs_option_choice or main.option_groups)
            for main in mains_asked_for + mains_picked_by_fuelr
        )
    ):
        kept_sides, _, _ = _prepare_included_items(
            sides_and_drinks,
            items_by_core_id,
            user,
            credit_pence,
            read_option_groups,
            None,
        )
    picks, included_items_not_added, option_choices_not_used = _prepare_included_items(
        mains_asked_for,
        items_by_core_id,
        user,
        credit_pence,
        read_option_groups,
        ranking,
        kept_sides,
    )
    # The main of the lunch when the main can no longer be proposed, e.g.
    # because the main has sold out: the main that fuelr picked, or else the
    # first main that the user asked for. fuelr proposes another main in its
    # place, because a lunch needs a main.
    main_not_added = None
    if not picks and mains_picked_by_fuelr:
        picks, mains_not_added, more_option_choices_not_used = _prepare_included_items(
            mains_picked_by_fuelr,
            items_by_core_id,
            user,
            credit_pence,
            read_option_groups,
            ranking,
            kept_sides,
        )
        option_choices_not_used.extend(more_option_choices_not_used)
        main_not_added = next(iter(mains_not_added), None)
    if not picks and main_not_added is None and included_items_not_added:
        main_not_added = included_items_not_added.pop(0)
    reasons_for_no_main = None
    # A main that the user keeps is the main of the lunch, so fuelr adds no main
    # and proposes no main in place of a main that can no longer be proposed.
    # On a day on which the user ordered on Feedr's website, fuelr adds no main
    # that the user did not ask for, e.g. after the user ordered only a drink,
    # or cancelled the main that the user ordered. The user is told why a main
    # that the user asked for was not added.
    # The user can cancel the main on Feedr's website and leave a side or a
    # drink ordered. A change to that lunch keeps it without a main, unless
    # the user asks for a main or goes back to the original lunch.
    order_has_no_main = bool(menu.ordered_items) and all(
        item.core_id in items_by_core_id
        and not _is_main(items_by_core_id[item.core_id])
        for item in menu.ordered_items
    )
    main_is_optional = (
        user_keeps_main
        or ordered_by_user
        or (order_has_no_main and overrides.has_item_changes)
    )
    if not picks and main_is_optional:
        if main_not_added is not None:
            included_items_not_added.insert(0, main_not_added)
    elif not picks:
        credit_for_main_pence = credit_pence
        sides_and_drinks_that_fit = []
        # For a lunch the user has seen, the main that fuelr picks has to
        # fit next to the sides and drinks that the lunch keeps, so that a main
        # that has sold out, or "not the chicken", does not cost the user a
        # side or a drink that the user has seen in the lunch.
        if sides_and_drinks:
            sides_and_drinks_that_fit, _, _ = _prepare_included_items(
                sides_and_drinks,
                items_by_core_id,
                user,
                credit_pence,
                read_option_groups,
                ranking,
            )
            credit_for_main_pence -= sum(
                pick.price_pence for pick in sides_and_drinks_that_fit
            )
        main, reasons_for_no_main = _pick_main(
            menu,
            user,
            left_out_core_ids,
            read_option_groups,
            credit_for_main_pence,
            ranking,
            sides_and_drinks_that_fit,
        )
        # When no main fits next to the sides and drinks, fuelr picks from every
        # main that fits the credit. The sides and drinks that then no longer
        # fit are not added, and the user is told why.
        if main is None and credit_for_main_pence < credit_pence:
            main, reasons_for_no_main = _pick_main(
                menu,
                user,
                left_out_core_ids,
                read_option_groups,
                credit_pence,
                ranking,
                [],
            )
        if main is not None:
            picks = [main]
            if main_not_added is not None:
                included_items_not_added.insert(
                    0, replace(main_not_added, replacement=main)
                )
        # With no main, the day has no lunch, and the user is told why no main
        # can be proposed. The user is also told why a main that the user asked
        # for was not added.
        elif (
            main_not_added is not None
            and not main_not_added.included_item.picked_by_fuelr
        ):
            included_items_not_added.insert(0, main_not_added)
    numbers_not_reached = []
    suggested_sides_and_drinks = []
    # A lunch that the user has changed through `ask` has overrides. The user
    # sees each change that `ask` makes, so a side or a drink that the user did
    # not ask for would change the lunch behind the user's back, e.g. a side
    # that uses the credit that "no drink" leaves. The overrides are empty
    # again after "go back to the original lunch", which asks for the lunch
    # that `propose` would propose. On a day on which the user ordered on
    # Feedr's website, the lunch is what the user ordered, so fuelr adds no side
    # or drink that the user did not ask for.
    adds_unasked_items = not overrides.has_item_changes and not ordered_by_user
    better_main = None
    if picks or main_is_optional:
        included_picks, sides_and_drinks_not_added, more_option_choices_not_used = (
            _prepare_included_items(
                sides_and_drinks,
                items_by_core_id,
                user,
                credit_pence - sum(pick.price_pence for pick in picks),
                read_option_groups,
                ranking,
                picks,
            )
        )
        picks.extend(included_picks)
        option_choices_not_used.extend(more_option_choices_not_used)
        # Only reconsider a main that a previous edit kept from fuelr's
        # picks. A main the user named, or ordered directly, stays put.
        can_switch = (
            overrides.has_item_changes
            and not mains_asked_for
            and not user_keeps_main
            and not ordered_by_user
            and bool(picks)
            and any(
                kept.core_id == picks[0].item.core_id for kept in mains_picked_by_fuelr
            )
        )

        def find_better_main() -> BetterMain | None:
            if not can_switch or ranking is None:
                return None
            remaining = credit_pence - sum(pick.price_pence for pick in picks[1:])
            alternative, _ = _pick_main(
                menu,
                user,
                left_out_core_ids | {picks[0].item.core_id},
                read_option_groups,
                remaining,
                ranking,
                picks[1:],
            )
            if alternative is None:
                return None
            change = ranking.improvement(picks, [alternative, *picks[1:]])
            return BetterMain(alternative, *change) if change is not None else None

        if switch_for_goals and (replacement := find_better_main()) is not None:
            # A change of goals asks for a new pick. Save the switch as
            # fuelr's choice so that another change of goals can switch it
            # again. Recalculate the remaining credit before suggesting sides.
            old_id = picks[0].item.core_id
            picks[0] = replacement.pick
            new_main = replacement.pick.item
            overrides = replace(
                overrides,
                included_items=tuple(
                    IncludedItem(
                        new_main.core_id,
                        new_main.name,
                        new_main.category,
                        1,
                        picked_by_fuelr=True,
                    )
                    if kept.core_id == old_id
                    else kept
                    for kept in overrides.included_items
                ),
            )
        # A new side on the menu or a lower price can leave room for more
        # food. Keep the whole proposal when all its items still fit. For
        # an edited lunch the fill still checks the numbers the user asked
        # for and suggests other items without adding them.
        if (
            not previous_picks
            or not adds_unasked_items
            or main_not_added
            or sides_and_drinks_not_added
            or option_choices_not_used
        ):
            filled_credit = _fill_credit(
                menu,
                user,
                picks,
                items_kept_by_user,
                credit_pence - sum(pick.price_pence for pick in picks),
                read_option_groups,
                core_ids_of_sides_not_eaten_on_their_own,
                overrides,
                left_out_core_ids,
                adds_unasked_items,
                sides_and_drinks_not_added,
                ranking,
            )
            picks.extend(filled_credit.sides_and_drinks)
            included_items_not_added.extend(filled_credit.sides_and_drinks_not_added)
            suggested_sides_and_drinks = filled_credit.suggested_sides_and_drinks
            numbers_not_reached = filled_credit.numbers_not_reached
        if not switch_for_goals:
            # An unrelated edit keeps the chosen main. Offer a switch only
            # if it leaves room for the sides and drinks the user just added.
            better_main = find_better_main()
    return LunchProposal(
        lunch_day=menu.lunch_day,
        day=day,
        credit_pence=menu.credit_pence,
        picks=picks,
        items_kept_by_user=items_kept_by_user,
        ordered_by_user=ordered_by_user,
        reasons_for_no_main=reasons_for_no_main,
        overrides=overrides,
        included_items_not_added=included_items_not_added,
        option_choices_not_used=option_choices_not_used,
        numbers_not_reached=numbers_not_reached,
        suggested_sides_and_drinks=suggested_sides_and_drinks,
        better_main=better_main,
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
    requires more choices or allows fewer than fuelr proposed. `approve`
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
        maximum = option_group.maximum_number_of_choices
        if maximum is not None and number_of_choices > maximum:
            return None
    return option_choices


def _pick_main(
    menu: feedr.DayMenu,
    user: feedr.CanteenUser,
    left_out_core_ids: set[str],
    read_option_groups: ReadOptionGroups,
    credit_pence: int,
    ranking: Ranking | None,
    other_picks: list[feedr.OrderItem],
) -> tuple[feedr.OrderItem | None, ReasonsItemsAreLeftOut | None]:
    """Picks the main that fits the goals, breaking ties by price and menu order.

    The credit is the credit of the day, or the credit that the sides and
    drinks of a lunch leave. Never picks a main that the user left out. Returns
    the main with the option choices for the main, and None. When no main can
    be proposed to the user, returns None and the reasons.
    """
    fitting_mains, reasons_for_no_main = _find_fitting_items(
        [
            item
            for item in menu.items
            if _is_main(item) and item.core_id not in left_out_core_ids
        ],
        user,
        credit_pence,
    )
    reasons_mains_are_left_out = set(reasons_for_no_main.reasons_items_are_left_out)
    # Try the mains from the highest price to the lowest. `sorted` keeps mains
    # with the same price in the order in which Feedr lists the mains, so of
    # two mains with the same price, the main that Feedr lists first is tried
    # first.
    candidates = []
    for main in sorted(fitting_mains, key=lambda main: -main.price_pence):
        choices_or_reason = _choose_option_choices(
            main,
            user,
            read_option_groups,
            ranking=ranking,
            credit_pence=credit_pence,
            other_picks=other_picks,
        )
        if isinstance(choices_or_reason, ReasonItemIsLeftOut):
            reasons_mains_are_left_out.add(choices_or_reason)
            continue
        option_choices, _ = choices_or_reason
        main_with_option_choices = feedr.OrderItem(main, option_choices)
        # An option choice can add to the price of the main, e.g. a main that
        # is served with roast vegetables for £0.75 more.
        if main_with_option_choices.price_pence > credit_pence:
            reasons_mains_are_left_out.add(ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT)
            continue
        if ranking is None:
            return main_with_option_choices, None
        candidates.append(main_with_option_choices)
    if candidates and ranking is not None:
        return ranking.best(candidates, lambda pick: [pick, *other_picks]), None
    return None, replace(
        reasons_for_no_main,
        reasons_items_are_left_out=frozenset(reasons_mains_are_left_out),
    )


@dataclass(frozen=True)
class _FilledCredit:
    """What the fill adds to a lunch, what the fill suggests, and what the fill
    could not add.
    """

    # The sides and the drinks that the fill adds.
    sides_and_drinks: list[feedr.OrderItem]
    # The sides and the drinks that fit the credit and that the fill does not
    # add, because the user has changed the lunch and did not ask for them.
    suggested_sides_and_drinks: list[feedr.OrderItem]
    # Each number of sides or drinks that the user asked for and that the lunch
    # does not have.
    numbers_not_reached: list[NumberNotReached]
    # The sides and the drinks that the lunch keeps and that the picker could
    # not add, in the order of the lunch, each side and drink that fuelr picked
    # with the item that fuelr proposes in its place.
    sides_and_drinks_not_added: list[IncludedItemNotAdded]


def _fill_credit(
    menu: feedr.DayMenu,
    user: feedr.CanteenUser,
    picks: list[feedr.OrderItem],
    items_kept_by_user: list[feedr.OrderedItem],
    credit_left_pence: int,
    read_option_groups: ReadOptionGroups,
    core_ids_of_sides_not_eaten_on_their_own: frozenset[str],
    overrides: LunchOverrides,
    left_out_core_ids: set[str],
    adds_unasked_items: bool,
    sides_and_drinks_not_added: list[IncludedItemNotAdded],
    ranking: Ranking | None,
) -> _FilledCredit:
    """Fills the credit that the lunch leaves with sides, drinks, and paid extras.

    `picks` are the items that the lunch has already: the main and the items
    that the lunch keeps. `items_kept_by_user` are the items of the day's order
    that fuelr did not order and that the user keeps. A kept side or drink
    counts as a side or a drink of the lunch. `left_out_core_ids` are the ids of
    the items that the fill never adds: the items that the user left out, and
    the items that the user asked fuelr to cancel. `adds_unasked_items` is
    False for a lunch to which fuelr adds only what the user asks for.

    `sides_and_drinks_not_added` are the sides and the drinks that the lunch
    keeps and that the picker could not add, e.g. because a side has sold out.
    The fill first adds a side in place of each side that fuelr picked and
    could not add, and a drink in place of each such drink. When the user asked
    for a number of sides or drinks that the lunch does not have yet, e.g. two
    drinks after "another drink", the fill also first adds sides or drinks
    until the lunch has the number.

    With goals, the fill compares each addition with the lunch so far. A paid
    extra can take the place of a side or drink on a lunch that the user has
    not changed. The fill adds an extra by replacing the pick it belongs to.

    Without goals, the fill keeps the lunch balanced. When it has as many sides as
    drinks, the fill adds a side and a drink together, and otherwise the fill
    first adds an item of the category that the lunch has fewer of. A side and
    a drink that fit the credit together are therefore added even when one
    side or one drink alone would use more of the credit. When
    `adds_unasked_items` is False, the fill suggests these sides and drinks and
    does not add them, because the user did not ask for them.

    Never adds more sides or more drinks than the user asked for, and never
    adds an item of `left_out_core_ids` or an item that the lunch has already.
    Stops when nothing else fits the credit. A side or a drink is added at
    most once.
    """
    core_ids_in_lunch = {pick.item.core_id for pick in picks} | {
        item.core_id for item in items_kept_by_user
    }
    fitting_sides_and_drinks, _ = _find_fitting_items(
        [
            item
            for item in menu.items
            if not _is_main(item)
            and item.core_id not in left_out_core_ids
            and item.core_id not in core_ids_in_lunch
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
        item.core_id: feedr.OrderItem(item, []) for item in fitting_sides_and_drinks
    }
    # Without goals, fuelr can wait to read an item's option groups from Feedr
    # until it is about to add the item. With goals, the fill needs the figures
    # of the required choices when it compares the items.
    ids_of_candidates_without_option_choices = {
        item.core_id
        for item in fitting_sides_and_drinks
        if ranking is None and item.needs_option_choice
    }
    categories = (feedr.ItemCategory.SIDE, feedr.ItemCategory.DRINK)
    # The category and the quantity of each item that the user keeps. An item
    # that the menu no longer lists has no category and counts in no category.
    items_by_core_id = {item.core_id: item for item in menu.items}
    categories_and_quantities_kept_by_user = [
        (items_by_core_id[item.core_id].category, item.quantity)
        for item in items_kept_by_user
        if item.core_id in items_by_core_id
    ]
    # How many sides and how many drinks the lunch has. Two of the same drink
    # count as two drinks.
    numbers_in_lunch = {
        category: sum(pick.quantity for pick in picks if pick.item.category is category)
        + sum(
            quantity
            for category_kept, quantity in categories_and_quantities_kept_by_user
            if category_kept is category
        )
        for category in categories
    }
    # The numbers of sides and drinks that the user asked for, which the lunch
    # should have and never has more of. None when the user has not asked for
    # a number.
    numbers_asked_for = {
        feedr.ItemCategory.SIDE: overrides.number_of_sides,
        feedr.ItemCategory.DRINK: overrides.number_of_drinks,
    }
    # The sides and the drinks that fuelr picked and that the picker could not
    # add, for each of which the fill adds another item of the same category.
    numbers_to_replace = {
        category: sum(
            item_not_added.included_item.picked_by_fuelr
            and item_not_added.included_item.category is category
            for item_not_added in sides_and_drinks_not_added
        )
        for category in categories
    }
    # The numbers of sides and drinks that the fill adds items for before any
    # other item: the number that the user asked for, or else the number that
    # the lunch would have with an item in place of each side and drink that
    # fuelr picked and that the picker could not add.
    numbers_to_reach = {
        category: numbers_in_lunch[category] + numbers_to_replace[category]
        if number is None
        else number
        for category, number in numbers_asked_for.items()
    }
    # The items that the fill adds for the numbers to reach, by category and in
    # the order in which the fill adds them.
    items_added_for_numbers: dict[feedr.ItemCategory, list[feedr.OrderItem]] = {
        category: [] for category in categories
    }
    # For each category whose number the lunch does not reach, the credit that
    # was left when the fill found no other item of the category that fits the
    # credit. The explanation for the user gives this credit, because the fill
    # can add items of the other category after that, which leave less credit.
    credit_left_when_number_was_not_reached: dict[feedr.ItemCategory, int] = {}
    sides_and_drinks = []
    suggested_sides_and_drinks = []
    while True:
        # The categories whose number the lunch does not have yet, e.g. drinks
        # after "another drink" for a lunch with one drink. The fill adds the
        # items of those categories before any other item. A balanced fill
        # would add a side before a second drink to a lunch with one drink and
        # no side, and the side could use the credit that the second drink
        # needs.
        categories_below_number = {
            category
            for category, number in numbers_to_reach.items()
            if numbers_in_lunch[category] < number
        }
        candidates_with_room = [
            candidate
            for candidate in candidates.values()
            if (limit := numbers_asked_for[candidate.item.category]) is None
            or numbers_in_lunch[candidate.item.category] < limit
        ]
        if ranking is None:
            next_sides_and_drinks = _find_next_sides_and_drinks(
                [
                    candidate
                    for candidate in candidates.values()
                    if candidate.item.category in categories_below_number
                ],
                credit_left_pence,
                numbers_in_lunch,
            )
            added_for_number = bool(next_sides_and_drinks)
            if not added_for_number:
                next_sides_and_drinks = _find_next_sides_and_drinks(
                    candidates_with_room, credit_left_pence, numbers_in_lunch
                )
        else:
            lunch = picks + sides_and_drinks + suggested_sides_and_drinks
            next_lunch, added_for_number = _fill_by_goals(
                ranking,
                user,
                read_option_groups,
                lunch,
                candidates_with_room,
                credit_left_pence,
                numbers_in_lunch,
                numbers_to_reach,
                adds_unasked_items,
            )
            next_sides_and_drinks = next_lunch[len(lunch) :]
            # A paid extra changes the price of an item already in the lunch.
            # An extra alone can win this round and still leave room for more.
            updated = next_lunch[: len(lunch)]
            if updated != lunch:
                credit_left_pence -= sum(
                    after.price_pence - before.price_pence
                    for before, after in zip(lunch, updated, strict=True)
                )
                picks[:] = updated[: len(picks)]
                sides_and_drinks[:] = updated[len(picks) :]
                if not next_sides_and_drinks:
                    continue
        if not added_for_number:
            for category in categories_below_number:
                credit_left_when_number_was_not_reached.setdefault(
                    category, credit_left_pence
                )
        if not next_sides_and_drinks:
            return _end_fill(
                sides_and_drinks,
                suggested_sides_and_drinks,
                sides_and_drinks_not_added,
                items_added_for_numbers,
                numbers_asked_for,
                numbers_in_lunch,
                credit_left_when_number_was_not_reached,
            )
        without_option_choices = [
            order_item.item
            for order_item in next_sides_and_drinks
            if order_item.item.core_id in ids_of_candidates_without_option_choices
        ]
        if not without_option_choices:
            if added_for_number or adds_unasked_items:
                sides_and_drinks.extend(next_sides_and_drinks)
            else:
                suggested_sides_and_drinks.extend(next_sides_and_drinks)
            # A suggested side or drink counts as added, so that the
            # suggestion is a lunch that fits the credit, e.g. a side and a
            # drink that fit together.
            for order_item in next_sides_and_drinks:
                credit_left_pence -= order_item.price_pence
                numbers_in_lunch[order_item.item.category] += 1
                del candidates[order_item.item.core_id]
                if added_for_number:
                    items_added_for_numbers[order_item.item.category].append(order_item)
            continue
        # Make the option choices, and then find the next side and drink again.
        # An option choice can add to the price of a candidate, and a candidate
        # can have a required option with no choice that can be proposed to the
        # user, so another side and drink can now use more of the credit.
        for item in without_option_choices:
            ids_of_candidates_without_option_choices.remove(item.core_id)
            choices_or_reason = _choose_option_choices(item, user, read_option_groups)
            if isinstance(choices_or_reason, ReasonItemIsLeftOut):
                del candidates[item.core_id]
            else:
                option_choices, _ = choices_or_reason
                candidates[item.core_id] = feedr.OrderItem(item, option_choices)


def _fill_by_goals(
    ranking: Ranking,
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
    lunch: list[feedr.OrderItem],
    candidates: list[feedr.OrderItem],
    credit_left_pence: int,
    numbers_in_lunch: dict[feedr.ItemCategory, int],
    numbers_to_reach: dict[feedr.ItemCategory, int],
    adds_unasked_items: bool,
) -> tuple[list[feedr.OrderItem], bool]:
    """Compares the next additions and says whether they fill a number requested.

    Compare up to two additions at a time, as for a side and a drink. Two
    cheaper sides can together get closer to a protein target than either an
    expensive side or a side and a drink. Reconsider the options on each round
    because the lunch can now be closer to the target.
    """
    available = []
    for candidate in candidates:
        if candidate.price_pence > credit_left_pence:
            continue
        if candidate.item.needs_option_choice:
            choices = _choose_option_choices(
                candidate.item,
                user,
                read_option_groups,
                ranking=ranking,
                credit_pence=credit_left_pence,
                other_picks=lunch,
            )
            if isinstance(choices, ReasonItemIsLeftOut):
                continue
            candidate = replace(candidate, option_choices=choices[0])
        if candidate.price_pence <= credit_left_pence:
            available.append(candidate)

    remaining = {
        category: number - numbers_in_lunch[category]
        for category, number in numbers_to_reach.items()
    }
    requested = [pick for pick in available if remaining[pick.item.category] > 0]
    items = requested or available
    pairs = [
        [first, second]
        for index, first in enumerate(items)
        for second in items[index + 1 :]
        if first.price_pence + second.price_pence <= credit_left_pence
        and (
            not requested
            or first.item.category is not second.item.category
            or remaining[first.item.category] >= 2
        )
    ]
    # Reach the number the user asked for even when fewer items would get
    # closer to a goal, e.g. two drinks when the user minimizes calories.
    if requested and pairs and sum(max(count, 0) for count in remaining.values()) > 2:
        pairs = _keep_room_for_requested_items(
            pairs, requested, remaining, credit_left_pence
        )
    lunches = [lunch + pair for pair in pairs]
    paired_ids = {item.item.core_id for pair in pairs for item in pair}
    if not requested and adds_unasked_items and credit_left_pence > 0:
        for with_extra, left in _lunches_with_extra(
            lunch, user, read_option_groups, credit_left_pence
        ):
            partners = [item for item in available if item.price_pence <= left]
            paired_ids.update(item.item.core_id for item in partners)
            lunches.extend([*with_extra, item] for item in partners)
            # Two extras can beat a single side. Check the vendor's limit
            # again after adding the first, e.g. at most two extra toppings.
            second_extras = _lunches_with_extra(
                with_extra, user, read_option_groups, left
            )
            lunches.extend(pair for pair, _ in second_extras)
            if not partners and not second_extras:
                lunches.append(with_extra)
    # A single item can compete with a pair only when nothing fits beside it.
    # For example, a light side can leave just enough credit for a sugary
    # drink. Compare the two together with a side that uses the whole credit.
    if not requested or not pairs:
        lunches.extend(
            [*lunch, item] for item in items if item.item.core_id not in paired_ids
        )
    if not lunches:
        return lunch, False

    def tie_break(next_lunch: list[feedr.OrderItem]) -> tuple[bool, int]:
        sides = numbers_in_lunch[feedr.ItemCategory.SIDE]
        drinks = numbers_in_lunch[feedr.ItemCategory.DRINK]
        added = next_lunch[len(lunch) :]
        added_sides = sum(
            pick.item.category is feedr.ItemCategory.SIDE for pick in added
        )
        added_drinks = len(added) - added_sides
        if sides == drinks:
            balanced = added_sides == added_drinks == 1
        else:
            balanced = abs(sides + added_sides - drinks - added_drinks) < abs(
                sides - drinks
            )
        return not balanced, -sum(pick.price_pence for pick in next_lunch)

    # Keep filling the lunch even if every addition moves away from a goal.
    # For a tie, prefer a balanced lunch, then the price, then menu order.
    lunches.sort(key=tie_break)
    return ranking.best(lunches, lambda picks: picks), bool(requested)


def _keep_room_for_requested_items(
    pairs: list[list[feedr.OrderItem]],
    requested: list[feedr.OrderItem],
    remaining: dict[feedr.ItemCategory, int],
    credit_left_pence: int,
) -> list[list[feedr.OrderItem]]:
    """Keeps the pairs that leave room for the most other requested items.

    For example, three drinks at £1 each can fit a credit of £3.05, but a
    drink at £1.95 would leave too little credit for the other two drinks.
    """
    cheapest_first = sorted(requested, key=lambda pick: pick.price_pence)

    def number_that_fit(pair: list[feedr.OrderItem]) -> int:
        credit = credit_left_pence
        needed = remaining.copy()
        for pick in pair:
            credit -= pick.price_pence
            needed[pick.item.category] -= 1
        count = 0
        for pick in cheapest_first:
            if pick.price_pence > credit:
                break
            if needed[pick.item.category] > 0 and pick not in pair:
                count += 1
                credit -= pick.price_pence
                needed[pick.item.category] -= 1
        return count

    counts = [number_that_fit(pair) for pair in pairs]
    most = max(counts)
    return [pair for pair, count in zip(pairs, counts, strict=True) if count == most]


def _lunches_with_extra(
    lunch: list[feedr.OrderItem],
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
    credit_left_pence: int,
) -> list[tuple[list[feedr.OrderItem], int]]:
    """Gives each lunch with one more paid extra and the credit left for it."""
    if credit_left_pence <= 0:
        return []
    options = []
    for index, pick in enumerate(lunch):
        if not pick.item.has_option_groups:
            continue
        for group in read_option_groups(pick.item):
            if group.number_of_required_choices:
                continue
            count = sum(
                choice.group_id == group.group_id for choice in pick.option_choices
            )
            if (
                group.maximum_number_of_choices is not None
                and count >= group.maximum_number_of_choices
            ):
                continue
            for choice in group.choices:
                cost = choice.price_pence * pick.quantity
                if (
                    0 < cost <= credit_left_pence
                    and choice not in pick.option_choices
                    and _can_propose_option_choice(choice, user)
                ):
                    updated = lunch.copy()
                    updated[index] = replace(
                        pick, option_choices=[*pick.option_choices, choice]
                    )
                    options.append((updated, credit_left_pence - cost))
    return options


def _end_fill(
    sides_and_drinks: list[feedr.OrderItem],
    suggested_sides_and_drinks: list[feedr.OrderItem],
    sides_and_drinks_not_added: list[IncludedItemNotAdded],
    items_added_for_numbers: dict[feedr.ItemCategory, list[feedr.OrderItem]],
    numbers_asked_for: dict[feedr.ItemCategory, int | None],
    numbers_in_lunch: dict[feedr.ItemCategory, int],
    credit_left_when_number_was_not_reached: dict[feedr.ItemCategory, int],
) -> _FilledCredit:
    """Ends the fill: finds the item that fuelr proposes in place of each side
    and drink that fuelr picked and that the picker could not add, and finds
    each number that the user asked for and that the lunch does not have.

    The items that the fill added for the number of a category take the
    places of the sides or the drinks of the category, in the order of the
    lunch.
    """
    replacements = {
        category: list(items) for category, items in items_added_for_numbers.items()
    }
    items_not_added = []
    for item_not_added in sides_and_drinks_not_added:
        included_item = item_not_added.included_item
        if not included_item.picked_by_fuelr:
            items_not_added.append(item_not_added)
        elif replacements[included_item.category]:
            items_not_added.append(
                replace(
                    item_not_added,
                    replacement=replacements[included_item.category].pop(0),
                )
            )
        else:
            items_not_added.append(
                replace(
                    item_not_added,
                    credit_left_for_replacement_pence=(
                        credit_left_when_number_was_not_reached.get(
                            included_item.category
                        )
                    ),
                )
            )
    # A side or a drink that fuelr picked and that has no item in its place has
    # an explanation of its own, e.g. "Crunchy slaw is sold out, and no other
    # side that fuelr can propose to you fits the £1.55 left of your credit".
    # The explanation of a number that the lunch does not reach leaves out
    # such a side or drink, so that the user is not told twice.
    numbers_without_replacement = {
        category: sum(
            item_not_added.included_item.picked_by_fuelr
            and item_not_added.included_item.category is category
            and item_not_added.replacement is None
            for item_not_added in items_not_added
        )
        for category in numbers_in_lunch
    }
    numbers_not_reached = [
        NumberNotReached(
            category=category,
            number_asked_for=number - numbers_without_replacement[category],
            number_in_lunch=numbers_in_lunch[category],
            credit_left_pence=credit_left_when_number_was_not_reached[category],
        )
        for category, number in numbers_asked_for.items()
        if number is not None
        and numbers_in_lunch[category] < number - numbers_without_replacement[category]
    ]
    return _FilledCredit(
        sides_and_drinks=sides_and_drinks,
        suggested_sides_and_drinks=suggested_sides_and_drinks,
        numbers_not_reached=numbers_not_reached,
        sides_and_drinks_not_added=items_not_added,
    )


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
    items_by_core_id: dict[str, feedr.MenuItem],
    user: feedr.CanteenUser,
    credit_left_pence: int,
    read_option_groups: ReadOptionGroups,
    ranking: Ranking | None,
    other_picks: list[feedr.OrderItem] | None = None,
) -> tuple[
    list[feedr.OrderItem], list[IncludedItemNotAdded], list[OptionChoiceNotUsed]
]:
    """Prepares the items that the lunch keeps, in the order of the list.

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
        item = items_by_core_id.get(included_item.core_id)
        if item is not None and item.category is not included_item.category:
            item = None
        pick_or_reasons = _prepare_included_item(
            included_item,
            item,
            user,
            credit_left_pence,
            read_option_groups,
            ranking,
            (other_picks or []) + picks,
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
    ranking: Ranking | None,
    other_picks: list[feedr.OrderItem],
) -> tuple[feedr.OrderItem, list[OptionChoiceNotUsed]] | ReasonsItemsAreLeftOut | None:
    """Prepares one item that the lunch keeps.

    Returns the item with the option choices for the item, and the choices that
    the user asked for and that cannot be used. Returns None when the menu no
    longer lists the item, and the reasons when the item cannot be added.
    """
    if item is None:
        return None
    # The user asking for an item, or the user having seen the item in the
    # lunch, does not change the checks. `approve` orders an item only when the
    # item passes every check of `propose`, so an item that, e.g., contains one
    # of the user's allergens would never be ordered.
    fitting_items, reasons = _find_fitting_items([item], user, credit_left_pence)
    if not fitting_items:
        return reasons
    reserve_pence = (
        sum(pick.price_pence for pick in other_picks if not _is_main(pick.item))
        if _is_main(item)
        else 0
    )
    choices_or_reason = _choose_option_choices(
        item,
        user,
        read_option_groups,
        included_item.option_groups,
        ranking=ranking,
        credit_pence=credit_left_pence,
        quantity=included_item.quantity,
        other_picks=other_picks,
        reserve_pence=reserve_pence,
    )
    pick = None
    option_choices_not_used = []
    if isinstance(choices_or_reason, tuple):
        option_choices, option_choices_not_used = choices_or_reason
        pick = feedr.OrderItem(item, option_choices, included_item.quantity)
    elif choices_or_reason is not ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT:
        return replace(
            reasons, reasons_items_are_left_out=frozenset({choices_or_reason})
        )
    # A vendor can raise the price of a base or replace the first free
    # base with a paid one. Try another choice before losing the main or
    # a drink that fitted alongside it. Never undo an explicit choice.
    budget = credit_left_pence - reserve_pence
    if (
        included_item.picked_by_fuelr
        and (included_item.option_groups or item.needs_option_choice)
        and (pick is None or pick.price_pence > budget)
    ):
        alternative = _choose_option_choices(
            item,
            user,
            read_option_groups,
            ranking=ranking,
            credit_pence=budget,
            quantity=included_item.quantity,
            other_picks=other_picks,
            cheapest_first=ranking is None,
        )
        if isinstance(alternative, tuple):
            cheaper = feedr.OrderItem(item, alternative[0], included_item.quantity)
            if cheaper.price_pence <= budget:
                return cheaper, option_choices_not_used
    # The option choices and a quantity above 1 can take the price above the
    # credit that is left.
    if pick is None or pick.price_pence > credit_left_pence:
        return replace(
            reasons,
            reasons_items_are_left_out=frozenset(
                {ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT}
            ),
        )
    return pick, option_choices_not_used


def _read_option_groups_once(read_option_groups: ReadOptionGroups) -> ReadOptionGroups:
    """Reads the option groups of each item from Feedr once, and gives the option
    groups that were read for an item when the picker reads them again.

    The picker can prepare an item twice, e.g. a side of a lunch whose main the
    picker picks again, and each read is one request to Feedr.
    """
    option_groups_by_core_id: dict[str, list[feedr.OptionGroup]] = {}

    def read_option_groups_of_item(item: feedr.MenuItem) -> list[feedr.OptionGroup]:
        if item.core_id not in option_groups_by_core_id:
            option_groups_by_core_id[item.core_id] = read_option_groups(item)
        return option_groups_by_core_id[item.core_id]

    return read_option_groups_of_item


def _is_main(item: feedr.MenuItem | None) -> bool:
    return item is not None and item.category is feedr.ItemCategory.MAIN


def _choose_option_choices(
    item: feedr.MenuItem,
    user: feedr.CanteenUser,
    read_option_groups: ReadOptionGroups,
    chosen_option_groups: tuple[ChosenOptionGroup, ...] = (),
    *,
    ranking: Ranking | None = None,
    credit_pence: int | None = None,
    quantity: int = 1,
    other_picks: list[feedr.OrderItem] | None = None,
    reserve_pence: int = 0,
    cheapest_first: bool = False,
) -> tuple[list[feedr.OptionChoice], list[OptionChoiceNotUsed]] | ReasonItemIsLeftOut:
    """Makes the option choices that Feedr requires for an item, with the choices
    that the user asked for.

    From an option group that the user asked for choices from, takes the
    user's choices that Feedr still offers and that can be proposed to the
    user, at most as many as Feedr allows. From each option group, then takes
    as many more choices as Feedr requires. When there are goals, compare
    the affordable combinations. Otherwise take the first fitting choices.
    Takes no other choice from an option group that the user can leave empty.

    Returns the option choices, and the choices that the user asked for and
    that cannot be used. When an option group has fewer choices that can be
    proposed than Feedr requires, returns the reason the item is left out.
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
    groups = []
    option_choices_not_used = []
    option_groups = read_option_groups(item) if item.has_option_groups else []
    for option_group in option_groups:
        offered_choices = {choice.choice_id: choice for choice in option_group.choices}
        choices_of_group = []
        chosen_option_group = chosen_option_groups_by_group_id.pop(
            option_group.group_id, None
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
        needed = max(0, option_group.number_of_required_choices - len(choices_of_group))
        available = [
            choice
            for choice in option_group.choices
            if choice not in choices_of_group
            and _can_propose_option_choice(choice, user)
        ]
        if len(available) < needed:
            # A group can have enough choices for the user's Feedr profile
            # until fuelr leaves out a food the user avoids. Tell the user
            # which profile ruled out the item.
            number_that_fit_feedr_profile = sum(
                _fits_feedr_profile(choice, user) for choice in option_group.choices
            )
            if number_that_fit_feedr_profile >= option_group.number_of_required_choices:
                return ReasonItemIsLeftOut.HAS_REQUIRED_OPTION_EXCLUDED_BY_PROFILE
            return ReasonItemIsLeftOut.HAS_REQUIRED_OPTION_WITHOUT_FITTING_CHOICE
        if cheapest_first:
            available.sort(key=lambda choice: choice.price_pence)
        if ranking is None or not needed:
            groups.append([choices_of_group + available[:needed]])
        else:
            groups.append(
                [
                    choices_of_group + list(rest)
                    for rest in combinations(available, needed)
                ]
            )
    for missing_group in chosen_option_groups_by_group_id.values():
        option_choices_not_used.extend(
            OptionChoiceNotUsed(item.name, choice.name, None)
            for choice in missing_group.choices
        )
    if ranking is None:
        return [
            choice for group in groups for choice in group[0]
        ], option_choices_not_used
    # Compare complete sets of choices so that a paid base cannot take
    # the credit needed for a second required group.
    candidates = []
    for selection in product(*groups):
        pick = feedr.OrderItem(
            item, [choice for group in selection for choice in group], quantity
        )
        if credit_pence is None or pick.price_pence <= credit_pence:
            candidates.append(pick)
    if not candidates:
        return ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT
    if reserve_pence and credit_pence is not None:
        # An explicit main still takes precedence when even its cheapest
        # possible combination leaves too little credit for the sides.
        candidates = [
            pick
            for pick in candidates
            if pick.price_pence + reserve_pence <= credit_pence
        ] or candidates
    best = ranking.best(candidates, lambda pick: [*(other_picks or []), pick])
    option_choices = best.option_choices
    return option_choices, option_choices_not_used


def _find_reasons_option_choice_cannot_be_proposed(
    choice: feedr.OptionChoice, user: feedr.CanteenUser
) -> ReasonsItemsAreLeftOut:
    """Finds why an option choice cannot be proposed to the user.

    The reasons have the shape of the reasons for an item, so that `propose`
    and `ask` explain a choice in the words of an item, e.g. "contains sesame".
    """
    reason = (
        _find_reason_about_profile(choice, user)
        if user.required_dietary_labels <= choice.dietary_labels
        else None
    )
    return ReasonsItemsAreLeftOut(
        required_dietary_labels=user.required_dietary_labels,
        # No reason means that the choice lacks the label of a dietary
        # preference that the user has set, as for an item.
        reasons_items_are_left_out=frozenset(() if reason is None else (reason,)),
        allergens_of_user_in_each_item=frozenset(
            {_find_allergens_of_user(choice.allergens, user)}
            if reason is ReasonItemIsLeftOut.CONTAINS_ALLERGEN_OF_USER
            else ()
        ),
    )


def _can_propose_option_choice(
    choice: feedr.OptionChoice, user: feedr.CanteenUser
) -> bool:
    """Says whether a choice fits both the Feedr profile and the fuelr profile."""
    return _fits_feedr_profile(choice, user) and not choice.excluded_by_profile


def _fits_feedr_profile(choice: feedr.OptionChoice, user: feedr.CanteenUser) -> bool:
    """Checks the dietary labels and allergens that Feedr gives for a choice.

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
    reason = _find_reason_about_profile(item, user)
    if reason is not None:
        return reason
    # An order above the credit is charged to the user, so an item that costs
    # more than the credit is never proposed.
    if item.price_pence > credit_pence:
        return ReasonItemIsLeftOut.COSTS_MORE_THAN_CREDIT
    return None


def _find_reason_about_profile(
    item: feedr.MenuItem | feedr.OptionChoice, user: feedr.CanteenUser
) -> ReasonItemIsLeftOut | None:
    """Checks the user's allergens before the foods and drinks the user avoids."""
    reason = _find_reason_about_allergens(item.allergens, user)
    if reason is not None:
        return reason
    if item.excluded_by_profile:
        return ReasonItemIsLeftOut.EXCLUDED_BY_PROFILE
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
