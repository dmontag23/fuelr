"""Picks what fuelr proposes for one lunch day. The picker is plain code."""

import enum
from dataclasses import dataclass
from datetime import date

from fuelr import feedr


class ReasonMainIsLeftOut(enum.Enum):
    """Why a main that fits the user's dietary preferences cannot be proposed.

    The reasons are in the order in which the picker checks a main.
    """

    SOLD_OUT = enum.auto()
    CONTAINS_ALLERGEN_OF_USER = enum.auto()
    HAS_NO_ALLERGEN_DATA = enum.auto()
    HAS_ALLERGEN_NAME_UNKNOWN_TO_FUELR = enum.auto()
    COSTS_MORE_THAN_CREDIT = enum.auto()
    NEEDS_OPTION_CHOICE = enum.auto()


@dataclass(frozen=True)
class ReasonsForNoMain:
    """Why fuelr proposes no main for a lunch day."""

    # The dietary labels that a main needs in order to fit the user's dietary
    # preferences, e.g. "kosher".
    required_dietary_labels: frozenset[str]
    # Why the mains that have the required dietary labels cannot be proposed.
    # The set is empty when no main on the menu has the required dietary
    # labels.
    reasons_mains_are_left_out: frozenset[ReasonMainIsLeftOut]
    # For each main that is left out because of `CONTAINS_ALLERGEN_OF_USER`,
    # the allergens of the user that the vendor declares for the main, e.g.
    # {"milk", "sesame"}. Mains with the same allergens of the user share one
    # entry. There is no entry when no main is left out for that reason.
    allergens_of_user_in_each_main: frozenset[frozenset[str]]


@dataclass(frozen=True)
class LunchProposal:
    """What fuelr proposes for one lunch day."""

    # The lunch day as Feedr lists it. `approve` finds the lunch day in Feedr's
    # list again by the name that Feedr gives to the day.
    lunch_day: feedr.LunchDay
    day: date
    # The credit that Feedr reported for the day when fuelr made the proposal.
    credit_pence: int
    # The items that fuelr proposes. The list is empty when no main on the
    # menu of the day can be proposed to the user.
    picks: list[feedr.Main]
    # Why fuelr proposes no main for the day, which `propose` tells the user.
    # None when fuelr proposes a main.
    reasons_for_no_main: ReasonsForNoMain | None


def propose_lunch(menu: feedr.DayMenu, user: feedr.CanteenUser) -> LunchProposal:
    """Proposes the main that uses the most of the day's credit.

    Proposes nothing when no main on the menu can be proposed to the user.
    When two mains that can be proposed have the same price, the main that
    Feedr lists first is proposed.
    """
    fitting_mains, reasons_for_no_main = _find_fitting_mains(
        menu.mains, user, menu.credit_pence
    )
    # `max` returns the first of several mains with the same price.
    main = max(fitting_mains, key=lambda main: main.price_pence, default=None)
    return LunchProposal(
        lunch_day=menu.lunch_day,
        # Feedr gives the start of the delivery slot in UTC. The delivery day
        # is the day of that moment at the user's office, which is not always
        # the day in UTC. A lunch at an office in Auckland, for example, starts
        # on the evening before in UTC.
        day=menu.delivery_start.astimezone(user.timezone).date(),
        credit_pence=menu.credit_pence,
        picks=[main] if main else [],
        reasons_for_no_main=None if main else reasons_for_no_main,
    )


def find_reasons_main_cannot_be_proposed(
    main: feedr.Main, user: feedr.CanteenUser, credit_pence: int
) -> ReasonsForNoMain | None:
    """Finds why a main that fuelr proposed earlier can no longer be proposed.

    Returns None when the main can still be proposed. `approve` asks this
    before `approve` orders a main, because the main, the user's Feedr profile,
    and the credit can all change between the proposal and the order. A main
    that sold out after the proposal, for example, can no longer be proposed.
    """
    fitting_mains, reasons_for_no_main = _find_fitting_mains([main], user, credit_pence)
    return None if fitting_mains else reasons_for_no_main


def _find_fitting_mains(
    mains: list[feedr.Main], user: feedr.CanteenUser, credit_pence: int
) -> tuple[list[feedr.Main], ReasonsForNoMain]:
    """Finds the mains that can be proposed to the user.

    Returns the mains that can be proposed, and the reasons that the other
    mains cannot be proposed.
    """
    mains_with_required_dietary_labels = [
        main
        for main in mains
        # A main fits a dietary preference only when the vendor has put the
        # label of the preference on the main. A main without the label could
        # contain something that the user does not eat, so such a main is
        # never proposed to a user who has set the preference.
        if user.required_dietary_labels <= main.dietary_labels
    ]
    fitting_mains = []
    reasons_mains_are_left_out = set()
    allergens_of_user_in_each_main = set()
    for main in mains_with_required_dietary_labels:
        reason = _find_reason_to_leave_main_out(main, user, credit_pence)
        if reason is None:
            fitting_mains.append(main)
        else:
            reasons_mains_are_left_out.add(reason)
        if reason is ReasonMainIsLeftOut.CONTAINS_ALLERGEN_OF_USER:
            allergens_of_user_in_each_main.add(
                _find_allergens_of_user_in_main(main, user)
            )
    return fitting_mains, ReasonsForNoMain(
        required_dietary_labels=user.required_dietary_labels,
        reasons_mains_are_left_out=frozenset(reasons_mains_are_left_out),
        allergens_of_user_in_each_main=frozenset(allergens_of_user_in_each_main),
    )


def _find_reason_to_leave_main_out(
    main: feedr.Main, user: feedr.CanteenUser, credit_pence: int
) -> ReasonMainIsLeftOut | None:
    """Finds why a main cannot be proposed to the user.

    Returns None when the main can be proposed. A main can fail more than one
    check, but the reason the user sees is the first check that the main fails.
    """
    if main.is_sold_out:
        return ReasonMainIsLeftOut.SOLD_OUT
    if _find_allergens_of_user_in_main(main, user):
        return ReasonMainIsLeftOut.CONTAINS_ALLERGEN_OF_USER
    if user.allergens:
        # A main with no allergen data could contain one of the user's
        # allergens. Such a main is never proposed to a user who has
        # allergens.
        if main.allergens is None:
            return ReasonMainIsLeftOut.HAS_NO_ALLERGEN_DATA
        # An allergen name that fuelr does not know could be another name for
        # one of the user's allergens, e.g. "soya" for "soybeans". A main with
        # such an allergen name is never proposed to a user who has allergens.
        if not main.allergens <= set(feedr.ALLERGENS):
            return ReasonMainIsLeftOut.HAS_ALLERGEN_NAME_UNKNOWN_TO_FUELR
    # An order above the credit is charged to the user, so a main that costs
    # more than the credit is never proposed.
    if main.price_pence > credit_pence:
        return ReasonMainIsLeftOut.COSTS_MORE_THAN_CREDIT
    # A main that needs an option choice is left out, because Feedr asks for
    # the choice when the main is ordered, and `propose` makes no option
    # choices.
    if main.needs_option_choice:
        return ReasonMainIsLeftOut.NEEDS_OPTION_CHOICE
    return None


def _find_allergens_of_user_in_main(
    main: feedr.Main, user: feedr.CanteenUser
) -> frozenset[str]:
    """Finds the allergens of the user that the vendor declares for a main."""
    if main.allergens is None:
        return frozenset()
    return main.allergens & user.allergens
