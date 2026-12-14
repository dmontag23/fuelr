"""What the `propose` and `approve` commands do.

The output of the commands is in cli.py.
"""

import enum
import json
import sqlite3
from collections.abc import Collection, Iterator
from contextlib import closing
from dataclasses import dataclass
from datetime import date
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
            lunch_proposals = [
                picker.propose_lunch(
                    menu,
                    user,
                    partial(feedr.option_groups, http, session),
                    core_ids_of_sides_not_eaten_on_their_own,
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
        raise llm.LLMError("fuelr could not read the response sent by OpenAI.")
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
