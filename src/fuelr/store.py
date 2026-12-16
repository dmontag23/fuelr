"""What fuelr saves on this Mac: a SQLite database, and secrets in the Keychain."""

import enum
import fcntl
import json
import sqlite3
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import date
from pathlib import Path
from typing import Self

import keyring

from fuelr import feedr, picker
from fuelr.goals import Goal as Goal
from fuelr.nutrition import Nutrition

DB_PATH = Path.home() / "Library" / "Application Support" / "fuelr" / "fuelr.db"

_SCHEMA = """
-- A user has a row only after the user has agreed to save a standing change.
-- A food that the user does not eat rules out a drink that contains the food
-- too. A drink that the user does not drink rules out only the drink, so the
-- foods and drinks are saved in separate lists.
CREATE TABLE IF NOT EXISTS users (
  user_id           TEXT PRIMARY KEY, -- Feedr user id
  foods_not_eaten   TEXT NOT NULL,    -- JSON list of foods
  drinks_not_drunk  TEXT NOT NULL,    -- JSON list of drinks
  goals             TEXT NOT NULL     -- JSON list of goals
);

-- A row of `lunch_proposals` saves the day of the lunch in two forms, `date`
-- and `feedr_date`.
--
-- `date` is the delivery day, which is the day that `propose` prints for the
-- lunch. `approve` reads `date` to find the lunch for a day number that the
-- user types, e.g. the 14 in `fuelr approve 14`, and to name the lunch in the
-- output of `approve`, e.g. "Mon 14 Dec". With the saved `date`, `approve` can
-- also name a lunch whose day Feedr no longer lists, for which `approve` reads
-- no menu.
--
-- `feedr_date` is the name that Feedr gives to the day, e.g.
-- "2026-12-14T00:00:00.000Z". `approve` finds the day in Feedr's list of lunch
-- days by `feedr_date`, because the requests to Feedr for the menu of the day
-- and for the order are built from the name that Feedr gives to the day.
-- `propose` keeps an ordered lunch for as long as `feedr_date` is the name of
-- a day that has an order on Feedr.
--
-- Neither form is worked out from the other, because that would assume how
-- Feedr builds the name of a day. In the browser recording, the name of every
-- day is midnight UTC on the delivery day. The browser recording is from
-- December and from an office in the timezone Europe/London, so the browser
-- recording does not show how Feedr names a day during British Summer Time or
-- for an office in another timezone.
--
-- `picks` is the lunch that the picker made, and `overrides` holds the changes
-- that the user asked for to the lunch of the day through `ask`, with the
-- items of the lunch that the last change kept, e.g. the main. The two are
-- saved apart, because `propose` makes the lunch of the day again on every
-- run, e.g. in the daily scheduled job. `propose` makes the new lunch from the
-- menu with the saved changes, so a change that the user asked for stays, and
-- the lunch stays as the user saw the lunch at the last change. `propose`
-- keeps the changes unless the user cancels an item on Feedr's website.
--
-- `order_item_ids` holds Feedr's ids for the items that fuelr has ordered for
-- the day. Feedr lists the items that the user has ordered for a day, with the
-- option choices of each item and the credit that each item used, but Feedr
-- does not say whether fuelr ordered an item, or the user did, e.g. on Feedr's
-- website. fuelr saves the ids of the items that fuelr ordered, which Feedr's
-- confirmation of an order gives, and reads everything else about an ordered
-- item from Feedr. `approve` compares the items that fuelr ordered with
-- `picks`, e.g. after the user asked `ask` for two still waters in place of a
-- lemonade, to find the items to cancel and the items to order.
--
-- `kept_order_item_ids` and `order_item_ids_to_cancel` hold the user's
-- answers about the items of the day's order that fuelr did not order, e.g. a
-- drink that the user added on Feedr's website to a lunch that fuelr ordered.
-- `ask` and `approve` ask the user whether to keep each such item, and fuelr
-- saves the answer by Feedr's id for the item, so that fuelr asks once for each
-- item. `approve` keeps the items of `kept_order_item_ids` and cancels the
-- items of `order_item_ids_to_cancel`. An item whose id is in neither list has
-- no answer yet. The answers are saved apart from `overrides`, because "go
-- back to the original lunch" forgets the changes of `overrides`, and an
-- answer is about an item of Feedr's order, not a change to the lunch that
-- fuelr proposes.
--
-- `ordered_by_user` is 1 for a day on which the user ordered on Feedr's
-- website, and fuelr did not place an order on that same day. The items that
-- the user ordered are then the lunch of the day. fuelr keeps without asking
-- each item of the day's order that fuelr did not order, e.g. a drink that the
-- user orders on Feedr's website later, unless the user asked fuelr to cancel
-- the item, so `kept_order_item_ids` stays empty. fuelr adds to such a lunch
-- only what the user asks for through `ask`. The column stays 1 after fuelr
-- has placed an order on the day too, e.g. after the user asked for another
-- side, because the items that the user ordered are still the lunch that fuelr
-- adds to.
--
-- `status` is 'ordered' when Feedr's order for the day is the lunch in
-- `picks`, with the items that the user keeps. `status` is 'unconfirmed' when
-- fuelr has sent an order for the lunch and has not read Feedr's confirmation
-- of the order, e.g. because the connection dropped, so fuelr does not know
-- the ids of the items that Feedr placed. The next command that reads the
-- order of the day then takes each item that Feedr lists and that is an item
-- of the lunch as an item that fuelr ordered. `status` is 'proposed'
-- otherwise.
CREATE TABLE IF NOT EXISTS lunch_proposals (
  user_id                   TEXT NOT NULL,    -- Feedr user id
  date                      TEXT NOT NULL,    -- delivery day, e.g. 2026-12-14
  feedr_date                TEXT NOT NULL,    -- the day as Feedr names it
  status                    TEXT NOT NULL
    CHECK (status IN ('proposed', 'unconfirmed', 'ordered')),
  credit_pence              INTEGER NOT NULL, -- the credit of the day without its order
  picks                     TEXT NOT NULL,    -- JSON list of the proposed items
  overrides                 TEXT,             -- JSON object; NULL means no change
  order_item_ids            TEXT,             -- JSON list; NULL means none
  kept_order_item_ids       TEXT,             -- JSON list; NULL means none
  order_item_ids_to_cancel  TEXT,             -- JSON list; NULL means none
  ordered_by_user           INTEGER NOT NULL DEFAULT 0
    CHECK (ordered_by_user IN (0, 1)),
  PRIMARY KEY (user_id, date)
);

-- The vendor's details, the estimates of missing figures, and whether a
-- side is eaten on its own are the same for everyone. A choice has no
-- figures of its own on Feedr, so its row holds estimates for one serving.
CREATE TABLE IF NOT EXISTS items (
  core_id              TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  description          TEXT NOT NULL,
  ingredients          TEXT NOT NULL,
  is_eaten_on_its_own  INTEGER CHECK (is_eaten_on_its_own IN (0, 1)),
  kcal                 REAL NOT NULL,
  protein_g            REAL NOT NULL,
  carbs_g              REAL NOT NULL,
  fat_g                REAL NOT NULL,
  estimated            TEXT NOT NULL  -- JSON list of the estimated nutrients
);

-- A judgement about a food or a drink belongs to one user and lasts only
-- until the user changes either list. A missing row means no judgement yet.
CREATE TABLE IF NOT EXISTS item_preferences (
  user_id   TEXT NOT NULL,
  core_id   TEXT NOT NULL,
  excluded  INTEGER NOT NULL CHECK (excluded IN (0, 1)),
  PRIMARY KEY (user_id, core_id)
);
"""

_KEYCHAIN_SERVICE_NAME = "fuelr"
_REFRESH_TOKEN_ACCOUNT_NAME = "feedr-refresh-token"
_OPENAI_API_KEY_ACCOUNT_NAME = "openai-api-key"


@dataclass(frozen=True)
class Profile:
    """The foods, drinks, and goals that the user has asked fuelr to remember."""

    foods_not_eaten: tuple[str, ...] = ()
    drinks_not_drunk: tuple[str, ...] = ()
    goals: tuple[Goal, ...] = ()

    @property
    def exclusions(self) -> tuple[tuple[str, ...], tuple[str, ...]]:
        """The two lists that decide which items the model must check."""
        return self.foods_not_eaten, self.drinks_not_drunk

    def __post_init__(self) -> None:
        for names in (self.foods_not_eaten, self.drinks_not_drunk):
            if not isinstance(names, tuple) or not all(
                isinstance(name, str) and name.strip() for name in names
            ):
                raise ValueError("Each food or drink needs a name")
        if not isinstance(self.goals, tuple) or not all(
            isinstance(goal, Goal) for goal in self.goals
        ):
            raise ValueError("Invalid goals")
        if len({goal.nutrient for goal in self.goals}) != len(self.goals):
            raise ValueError("There can be only one goal for each nutrient")


class LunchProposalStatus(enum.Enum):
    """Where a saved lunch proposal stands on Feedr.

    The value of a status is the value that the database saves.
    """

    PROPOSED = "proposed"
    # fuelr has sent an order for the lunch, and does not know which items of
    # the order Feedr placed.
    UNCONFIRMED = "unconfirmed"
    # Feedr's order for the day is the lunch.
    ORDERED = "ordered"


@dataclass(frozen=True)
class SavedOptionChoice:
    """One option choice for an item of a saved lunch proposal."""

    # The id of the option group and the id of the choice. `approve` finds the
    # option choice among the option choices that Feedr offers by the two ids.
    group_id: str
    choice_id: str
    group_name: str
    name: str
    price_pence: int


@dataclass(frozen=True)
class SavedPick:
    """One item of a saved lunch proposal."""

    # The `core_id` of the menu item.
    core_id: str
    name: str
    vendor_name: str
    # The category of the item. A change through `ask` keeps the items of the
    # lunch with their categories, e.g. the main, and the picker needs the
    # category of an item that the menu of the day no longer lists.
    category: feedr.ItemCategory
    # The price of one of the item without the option choices.
    price_pence: int
    option_choices: list[SavedOptionChoice]
    # How many of the item the lunch has, e.g. 2 for two of the same drink.
    quantity: int

    @classmethod
    def from_order_item(cls, order_item: feedr.OrderItem) -> Self:
        """The pick for an item of a lunch, with the prices that Feedr gives now."""
        return cls(
            core_id=order_item.item.core_id,
            name=order_item.item.name,
            vendor_name=order_item.item.vendor_name,
            category=order_item.item.category,
            price_pence=order_item.item.price_pence,
            option_choices=[
                SavedOptionChoice(
                    group_id=choice.group_id,
                    choice_id=choice.choice_id,
                    group_name=choice.group_name,
                    name=choice.name,
                    price_pence=choice.price_pence,
                )
                for choice in order_item.option_choices
            ],
            quantity=order_item.quantity,
        )

    @property
    def total_price_pence(self) -> int:
        """The price of the item with the option choices, times the quantity."""
        unit_price_pence = self.price_pence + sum(
            choice.price_pence for choice in self.option_choices
        )
        return unit_price_pence * self.quantity


@dataclass(frozen=True)
class SavedLunchProposal:
    """A lunch proposal that `propose` or `ask` saved."""

    day: date
    # The day as Feedr names it, e.g. "2026-12-14T00:00:00.000Z".
    feedr_date: str
    status: LunchProposalStatus
    # The list is empty when the lunch has no main.
    picks: list[SavedPick]
    overrides: picker.LunchOverrides
    # Feedr's ids for the items that fuelr has ordered for the day. The list is
    # empty when fuelr has ordered nothing for the day.
    order_item_ids: list[int]
    # Feedr's ids for the items of the day's order that fuelr did not order and
    # that the user keeps, e.g. a drink that the user added on Feedr's website.
    # The list is empty when `ordered_by_user` is True, because fuelr then keeps
    # each such item without asking.
    kept_order_item_ids: list[int]
    # Feedr's ids for the items of the day's order that fuelr did not order and
    # that the user asked fuelr to cancel. The next `approve` cancels them.
    order_item_ids_to_cancel: list[int]
    # Whether the user ordered on the day on Feedr's website, and fuelr did not
    # place an order on that same day. The items that the user ordered are then
    # the lunch of the day, and fuelr adds to the lunch only what the user asks
    # for.
    ordered_by_user: bool


@dataclass(frozen=True)
class SavedItem:
    """An item or choice that fuelr has already seen, with figures per serving."""

    name: str
    description: str
    ingredients: str
    is_eaten_on_its_own: bool | None
    nutrition: Nutrition


class DailyCheckInProgress(Exception):
    """The daily job is still checking the proposals."""


@contextmanager
def lunch_session(*, daily: bool = False) -> Generator[None]:
    """Keeps the daily check apart from commands running in the Terminal.

    Wait for a command to finish before reading Feedr, so the daily job
    cannot save an old lunch over an edit or an order. A command that
    arrives during the check must not wait and then approve a replacement
    the user has never seen.
    """
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DB_PATH.with_suffix(".lock").open("a") as lock:
        if daily:
            fcntl.flock(lock, fcntl.LOCK_EX)
        else:
            try:
                fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise DailyCheckInProgress from error
        yield


def connect() -> sqlite3.Connection:
    """Opens the database, creating it on first use."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.executescript(_SCHEMA)
    return db


def load_profile(db: sqlite3.Connection, user_id: str) -> Profile:
    """Reads the user's profile, which is empty until the first standing change."""
    row = db.execute(
        "SELECT foods_not_eaten, drinks_not_drunk, goals FROM users WHERE user_id = ?",
        (user_id,),
    ).fetchone()
    if row is None:
        return Profile()
    foods, drinks, goals = row
    return Profile(
        foods_not_eaten=tuple(json.loads(foods)),
        drinks_not_drunk=tuple(json.loads(drinks)),
        goals=tuple(Goal(**goal) for goal in json.loads(goals)),
    )


def save_profile(
    db: sqlite3.Connection,
    user_id: str,
    before: Profile,
    after: Profile,
    *,
    refreshed: list[picker.LunchProposal] | None = None,
    exclusions: dict[str, bool] | None = None,
    previous_lunches: list[SavedLunchProposal] | None = None,
) -> bool:
    """Saves the profile the user agreed to unless the saved profile has changed."""
    with db:
        # Check and save in one transaction. Another terminal could have
        # saved a change since the user saw the question, e.g. a new goal
        # that the profile in the question would remove.
        db.execute("BEGIN IMMEDIATE")
        if load_profile(db, user_id) != before:
            return False
        # Do not overwrite a lunch that the user changed or ordered in
        # another terminal while fuelr read the menus again.
        if (
            previous_lunches is not None
            and load_lunch_proposals(db, user_id) != previous_lunches
        ):
            return False
        if before.exclusions != after.exclusions:
            db.execute("DELETE FROM item_preferences WHERE user_id = ?", (user_id,))
        _save_item_preferences(db, user_id, exclusions or {})
        db.executemany(
            _SAVE_LUNCH_PROPOSAL,
            [_to_saved_lunch_proposal(user_id, lunch) for lunch in refreshed or []],
        )
        db.execute(
            "INSERT INTO users (user_id, foods_not_eaten, drinks_not_drunk, goals)"
            " VALUES (?, ?, ?, ?)"
            " ON CONFLICT (user_id) DO UPDATE SET"
            " foods_not_eaten = excluded.foods_not_eaten,"
            " drinks_not_drunk = excluded.drinks_not_drunk, goals = excluded.goals",
            (
                user_id,
                json.dumps(after.foods_not_eaten, ensure_ascii=False),
                json.dumps(after.drinks_not_drunk, ensure_ascii=False),
                json.dumps([asdict(goal) for goal in after.goals]),
            ),
        )
    return True


def save_refreshed_lunches(
    db: sqlite3.Connection,
    user_id: str,
    profile: Profile,
    previous: list[SavedLunchProposal],
    refreshed: list[picker.LunchProposal],
) -> bool:
    """Updates only the pending lunches checked after a change on Feedr.

    A user can edit or approve a lunch while the menus are being checked.
    Never overwrite that change or save the user's Feedr settings here.
    """
    with db:
        db.execute("BEGIN IMMEDIATE")
        if (
            load_profile(db, user_id) != profile
            or load_lunch_proposals(db, user_id) != previous
        ):
            return False
        db.executemany(
            _SAVE_LUNCH_PROPOSAL,
            [_to_saved_lunch_proposal(user_id, lunch) for lunch in refreshed],
        )
    return True


def save_lunch_proposals(
    db: sqlite3.Connection,
    user_id: str,
    lunch_proposals: list[picker.LunchProposal],
    lunch_days_with_order: list[feedr.LunchDay],
) -> None:
    """Saves the lunch proposals of one run of `propose`.

    The lunch proposals replace every lunch proposal that an earlier run saved
    for the user, except the lunch proposal of a day that Feedr still has an
    order for, and for which fuelr has ordered items or the user ordered on
    Feedr's website. An earlier lunch proposal can be out of date, for example
    because the day has passed.

    A lunch proposal with no picks is saved too. `ask` finds the days that the
    user can ask about among the saved lunch proposals, and the changes that
    the user asks for to a day with no lunch, e.g. a main that the user picks
    from the menu, have to stay for the next run of `propose`.

    The lunch proposal of a day for which fuelr has ordered items stays saved
    for as long as Feedr has an order for the day. `propose` makes no lunch
    proposal for a day whose order is the lunch that fuelr proposed, so without
    the saved lunch proposal fuelr would no longer know which items fuelr
    ordered for the day. The same holds for a day with an unconfirmed order,
    whose items fuelr finds on the next read of the order, and for a day on
    which the user ordered on Feedr's website, and fuelr did not place an order
    on that same day, whose lunch `propose` saved with
    `save_lunch_ordered_by_user`. The lunch proposal of any other day is
    removed, because the day has passed or the user has cancelled the order on
    Feedr's website.
    """
    feedr_dates_with_order = [lunch_day.date for lunch_day in lunch_days_with_order]
    # The statement names each day that has an order with one "?". When no day
    # has an order, the list after IN is empty. SQLite accepts an empty list
    # after IN, and no row matches an empty list, so the statement then deletes
    # every row of the user.
    placeholders = ", ".join("?" for _ in feedr_dates_with_order)
    with db:
        db.execute(
            "DELETE FROM lunch_proposals WHERE user_id = ? AND NOT"
            " ((order_item_ids IS NOT NULL OR status = 'unconfirmed'"
            " OR ordered_by_user = 1)"
            f" AND feedr_date IN ({placeholders}))",
            (user_id, *feedr_dates_with_order),
        )
        db.executemany(
            _SAVE_LUNCH_PROPOSAL,
            [
                _to_saved_lunch_proposal(user_id, lunch_proposal)
                for lunch_proposal in lunch_proposals
            ],
        )


def save_lunch_proposal(
    db: sqlite3.Connection, user_id: str, lunch_proposal: picker.LunchProposal
) -> None:
    """Saves the lunch proposal that `ask` made for one day.

    The lunch proposal replaces the earlier lunch proposal of the day.
    """
    with db:
        db.execute(
            _SAVE_LUNCH_PROPOSAL, _to_saved_lunch_proposal(user_id, lunch_proposal)
        )


def load_lunch_proposals(
    db: sqlite3.Connection, user_id: str
) -> list[SavedLunchProposal]:
    """Reads the user's saved lunch proposals, in the order of the days."""
    return [
        SavedLunchProposal(
            day=date.fromisoformat(day),
            feedr_date=feedr_date,
            status=LunchProposalStatus(status),
            picks=[_read_saved_pick(pick) for pick in json.loads(picks)],
            overrides=_read_overrides(overrides),
            order_item_ids=json.loads(order_item_ids or "[]"),
            kept_order_item_ids=json.loads(kept_order_item_ids or "[]"),
            order_item_ids_to_cancel=json.loads(order_item_ids_to_cancel or "[]"),
            ordered_by_user=bool(ordered_by_user),
        )
        for (
            day,
            feedr_date,
            status,
            picks,
            overrides,
            order_item_ids,
            kept_order_item_ids,
            order_item_ids_to_cancel,
            ordered_by_user,
        ) in db.execute(
            "SELECT date, feedr_date, status, picks, overrides, order_item_ids,"
            " kept_order_item_ids, order_item_ids_to_cancel, ordered_by_user"
            " FROM lunch_proposals WHERE user_id = ? ORDER BY date",
            (user_id,),
        )
    ]


def save_lunch_ordered_by_user(
    db: sqlite3.Connection,
    user_id: str,
    day: date,
    feedr_date: str,
    credit_pence: int,
) -> None:
    """Saves the lunch of a day on which the user ordered on Feedr's website, and
    fuelr did not place an order on that same day.

    The lunch is the items that the user ordered, which fuelr keeps without
    asking, so the lunch proposal has no picks and no changes, and is `ordered`.
    The lunch proposal replaces an earlier lunch proposal of the day, e.g. the
    lunch that `propose` proposed before the user ordered on Feedr's website,
    with the changes that the user asked for to that lunch, and with Feedr's ids
    for items that fuelr ordered and that Feedr no longer lists.
    """
    with db:
        db.execute(
            "INSERT INTO lunch_proposals (user_id, date, feedr_date, status,"
            " credit_pence, picks, ordered_by_user)"
            " VALUES (?, ?, ?, 'ordered', ?, '[]', 1)"
            " ON CONFLICT (user_id, date) DO UPDATE SET"
            " feedr_date = excluded.feedr_date, status = 'ordered',"
            " credit_pence = excluded.credit_pence, picks = '[]', overrides = NULL,"
            " order_item_ids = NULL, kept_order_item_ids = NULL,"
            " order_item_ids_to_cancel = NULL, ordered_by_user = 1",
            (user_id, day.isoformat(), feedr_date, credit_pence),
        )


def save_order_item_ids(
    db: sqlite3.Connection,
    user_id: str,
    day: date,
    order_item_ids: list[int],
    status: LunchProposalStatus,
) -> None:
    """Records Feedr's ids for the items that fuelr has ordered for a day, and
    where the lunch proposal of the day now stands on Feedr.
    """
    with db:
        db.execute(
            "UPDATE lunch_proposals SET order_item_ids = ?, status = ?"
            " WHERE user_id = ? AND date = ?",
            (
                json.dumps(order_item_ids) if order_item_ids else None,
                status.value,
                user_id,
                day.isoformat(),
            ),
        )


def save_lunch_after_website_cancellation(
    db: sqlite3.Connection, user_id: str, lunch: SavedLunchProposal
) -> None:
    """Records the picks that are still ordered and the changes that keep them.

    Save both together with Feedr's ids. Otherwise a later change could put a
    cancelled item back in the lunch, e.g. a drink that the user asked for.
    """
    with db:
        db.execute(
            "UPDATE lunch_proposals SET picks = ?, overrides = ?, order_item_ids = ?"
            " WHERE user_id = ? AND date = ?",
            (
                _picks_to_json(lunch.picks),
                _overrides_to_json(lunch.overrides),
                json.dumps(lunch.order_item_ids) if lunch.order_item_ids else None,
                user_id,
                lunch.day.isoformat(),
            ),
        )


def save_cancelled_lunch(db: sqlite3.Connection, user_id: str, day: date) -> None:
    """Records that the whole lunch has been cancelled.

    Keep the changes of the day, e.g. no lunch, but forget the order and the
    answers about its items. A later order on Feedr's website is a new lunch.
    """
    with db:
        db.execute(
            "UPDATE lunch_proposals SET status = 'ordered', picks = '[]',"
            " order_item_ids = NULL,"
            " kept_order_item_ids = NULL, order_item_ids_to_cancel = NULL,"
            " ordered_by_user = 0 WHERE user_id = ? AND date = ?",
            (user_id, day.isoformat()),
        )


def save_answers_about_items_not_ordered_by_fuelr(
    db: sqlite3.Connection,
    user_id: str,
    day: date,
    kept_order_item_ids: list[int],
    order_item_ids_to_cancel: list[int],
) -> None:
    """Records the user's answers about the items of a day's order that fuelr did
    not order: Feedr's ids for the items that the user keeps, and for the items
    that the user asked fuelr to cancel.
    """
    with db:
        db.execute(
            "UPDATE lunch_proposals SET kept_order_item_ids = ?,"
            " order_item_ids_to_cancel = ? WHERE user_id = ? AND date = ?",
            (
                json.dumps(kept_order_item_ids) if kept_order_item_ids else None,
                json.dumps(order_item_ids_to_cancel)
                if order_item_ids_to_cancel
                else None,
                user_id,
                day.isoformat(),
            ),
        )


def save_overrides(
    db: sqlite3.Connection, user_id: str, day: date, overrides: picker.LunchOverrides
) -> None:
    """Records the changes of a day's lunch, and leaves the saved picks of the
    lunch as they are.
    """
    with db:
        db.execute(
            "UPDATE lunch_proposals SET overrides = ? WHERE user_id = ? AND date = ?",
            (_overrides_to_json(overrides), user_id, day.isoformat()),
        )


def load_items(db: sqlite3.Connection) -> dict[str, SavedItem]:
    """Reads the details and estimates that a later menu can use again."""
    return {
        core_id: SavedItem(
            name,
            description,
            ingredients,
            None if alone is None else bool(alone),
            Nutrition(kcal, protein, carbs, fat, frozenset(json.loads(estimated))),
        )
        for (
            core_id,
            name,
            description,
            ingredients,
            alone,
            kcal,
            protein,
            carbs,
            fat,
            estimated,
        ) in db.execute(
            "SELECT core_id, name, description, ingredients, is_eaten_on_its_own,"
            " kcal, protein_g, carbs_g, fat_g, estimated FROM items"
        )
    }


def save_items(db: sqlite3.Connection, items: dict[str, SavedItem]) -> None:
    """Saves the new items on one menu after the whole answer has been read."""
    with db:
        db.executemany(
            "INSERT INTO items (core_id, name, description, ingredients,"
            " is_eaten_on_its_own, kcal, protein_g, carbs_g, fat_g, estimated)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            [
                (
                    core_id,
                    item.name,
                    item.description,
                    item.ingredients,
                    item.is_eaten_on_its_own,
                    item.nutrition.kcal,
                    item.nutrition.protein_g,
                    item.nutrition.carbs_g,
                    item.nutrition.fat_g,
                    json.dumps(sorted(item.nutrition.estimated)),
                )
                for core_id, item in items.items()
            ],
        )


def load_item_preferences(db: sqlite3.Connection, user_id: str) -> dict[str, bool]:
    """Reads which items and choices the user's foods and drinks rule out."""
    return {
        core_id: bool(excluded)
        for core_id, excluded in db.execute(
            "SELECT core_id, excluded FROM item_preferences WHERE user_id = ?",
            (user_id,),
        )
    }


def _save_item_preferences(
    db: sqlite3.Connection, user_id: str, exclusions: dict[str, bool]
) -> None:
    db.executemany(
        "INSERT INTO item_preferences (user_id, core_id, excluded) VALUES (?, ?, ?)"
        " ON CONFLICT DO NOTHING",
        [(user_id, key, excluded) for key, excluded in exclusions.items()],
    )


def save_item_preferences(
    db: sqlite3.Connection, user_id: str, profile: Profile, exclusions: dict[str, bool]
) -> bool:
    """Saves the marks only while the user still avoids the same foods and drinks."""
    with db:
        db.execute("BEGIN IMMEDIATE")
        if load_profile(db, user_id).exclusions != profile.exclusions:
            return False
        _save_item_preferences(db, user_id, exclusions)
    return True


# The statement that saves a lunch proposal. A lunch proposal replaces the
# earlier lunch proposal of the same day, so that `ask` can save a changed
# lunch with the same statement as `propose`. The statement keeps the
# `order_item_ids` of the earlier lunch proposal, because `propose` and `ask`
# do not change what fuelr has ordered on Feedr. The statement also keeps the
# user's answers about the items that fuelr did not order, which
# `save_answers_about_items_not_ordered_by_fuelr` records.
_SAVE_LUNCH_PROPOSAL = (
    "INSERT INTO lunch_proposals"
    " (user_id, date, feedr_date, status, credit_pence, picks, overrides)"
    " VALUES (?, ?, ?, 'proposed', ?, ?, ?)"
    " ON CONFLICT (user_id, date) DO UPDATE SET"
    " feedr_date = excluded.feedr_date, status = excluded.status,"
    " credit_pence = excluded.credit_pence, picks = excluded.picks,"
    " overrides = excluded.overrides"
)


def _to_saved_lunch_proposal(
    user_id: str, lunch_proposal: picker.LunchProposal
) -> tuple[str, str, str, int, str, str | None]:
    return (
        user_id,
        lunch_proposal.day.isoformat(),
        lunch_proposal.lunch_day.date,
        lunch_proposal.credit_pence,
        _picks_to_json(
            [SavedPick.from_order_item(pick) for pick in lunch_proposal.picks]
        ),
        _overrides_to_json(lunch_proposal.overrides),
    )


def _picks_to_json(picks: list[SavedPick]) -> str:
    """The JSON in which the database saves the picks of a lunch."""
    # JSON has no type for an enum, so save the value of the category, e.g.
    # "main". `ensure_ascii=False` keeps a name such as "Jalapeño wrap" readable.
    return json.dumps(
        [asdict(pick) | {"category": pick.category.value} for pick in picks],
        ensure_ascii=False,
    )


def _overrides_to_json(overrides: picker.LunchOverrides) -> str | None:
    """The JSON in which the database saves the changes of a day's lunch.

    None when the user has asked for no change.
    """
    if overrides == picker.LunchOverrides():
        return None
    goals = [asdict(goal) for goal in overrides.goals]
    return json.dumps(
        {
            "included_items": [
                {
                    "core_id": included_item.core_id,
                    "name": included_item.name,
                    "category": included_item.category.value,
                    "quantity": included_item.quantity,
                    "option_groups": [
                        {
                            "group_id": option_group.group_id,
                            "group_name": option_group.group_name,
                            "choices": [
                                {"choice_id": choice.choice_id, "name": choice.name}
                                for choice in option_group.choices
                            ],
                        }
                        for option_group in included_item.option_groups
                    ],
                    "picked_by_fuelr": included_item.picked_by_fuelr,
                }
                for included_item in overrides.included_items
            ],
            "left_out_items": [
                {"core_id": left_out_item.core_id, "name": left_out_item.name}
                for left_out_item in overrides.left_out_items
            ],
            "number_of_sides": overrides.number_of_sides,
            "number_of_drinks": overrides.number_of_drinks,
            "no_lunch": overrides.no_lunch,
            **({"goals": goals} if goals else {}),
        },
        ensure_ascii=False,
    )


def _read_saved_pick(pick: dict) -> SavedPick:
    return SavedPick(
        core_id=pick["core_id"],
        name=pick["name"],
        vendor_name=pick["vendor_name"],
        category=feedr.ItemCategory(pick["category"]),
        price_pence=pick["price_pence"],
        option_choices=[
            SavedOptionChoice(**option_choice)
            for option_choice in pick["option_choices"]
        ],
        quantity=pick["quantity"],
    )


def _read_overrides(overrides: str | None) -> picker.LunchOverrides:
    if overrides is None:
        return picker.LunchOverrides()
    saved = json.loads(overrides)
    return picker.LunchOverrides(
        included_items=tuple(
            picker.IncludedItem(
                core_id=included_item["core_id"],
                name=included_item["name"],
                category=feedr.ItemCategory(included_item["category"]),
                quantity=included_item["quantity"],
                option_groups=tuple(
                    picker.ChosenOptionGroup(
                        group_id=option_group["group_id"],
                        group_name=option_group["group_name"],
                        choices=tuple(
                            picker.ChosenChoice(**choice)
                            for choice in option_group["choices"]
                        ),
                    )
                    for option_group in included_item["option_groups"]
                ),
                picked_by_fuelr=included_item["picked_by_fuelr"],
            )
            for included_item in saved["included_items"]
        ),
        left_out_items=tuple(
            picker.LeftOutItem(**left_out_item)
            for left_out_item in saved["left_out_items"]
        ),
        number_of_sides=saved["number_of_sides"],
        number_of_drinks=saved["number_of_drinks"],
        no_lunch=saved["no_lunch"],
        goals=tuple(Goal(**goal) for goal in saved.get("goals", [])),
    )


def save_refresh_token(token: str) -> None:
    """Saves the Feedr refresh token in the Keychain, replacing any earlier one."""
    keyring.set_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME, token)


def load_refresh_token() -> str | None:
    """Reads the Feedr refresh token from the Keychain.

    Returns None when no refresh token is saved.
    """
    return keyring.get_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME)


def load_openai_api_key() -> str | None:
    """Reads the OpenAI API key from the Keychain.

    Returns None when no OpenAI API key is saved. fuelr never writes the OpenAI
    API key. The operator saves the key with the command in the README's
    install steps.
    """
    return keyring.get_password(_KEYCHAIN_SERVICE_NAME, _OPENAI_API_KEY_ACCOUNT_NAME)
