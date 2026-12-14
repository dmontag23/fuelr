"""What the `propose` and `approve` commands do.

The output of the commands is in cli.py.
"""

import enum
import sqlite3
from collections.abc import Collection, Iterator
from contextlib import closing
from dataclasses import dataclass
from datetime import date
from functools import partial

import httpx

from fuelr import feedr, picker, store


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
    with feedr.client() as http:
        session = _renew_saved_session(http)
        user = feedr.canteen_user(http, session)
        lunch_proposals = []
        for lunch_day in user.lunch_days:
            if not lunch_day.menu_is_published or lunch_day.has_order:
                continue
            menu = feedr.day_menu(http, session, lunch_day)
            if menu is None or not menu.orders_are_open:
                continue
            lunch_proposals.append(
                picker.propose_lunch(
                    menu, user, partial(feedr.option_groups, http, session)
                )
            )
    with closing(store.connect()) as db:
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
                store.load_lunch_proposals_to_approve(db, user.user_id), days_of_month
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
        order_items.append(feedr.OrderItem(item, option_choices))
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
