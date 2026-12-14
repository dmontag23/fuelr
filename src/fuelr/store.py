"""What fuelr saves on this Mac: a SQLite database, and secrets in the Keychain."""

import json
import sqlite3
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import keyring

from fuelr import feedr, picker

DB_PATH = Path.home() / "Library" / "Application Support" / "fuelr" / "fuelr.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  user_id  TEXT PRIMARY KEY    -- Feedr user id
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
CREATE TABLE IF NOT EXISTS lunch_proposals (
  user_id       TEXT NOT NULL,       -- Feedr user id
  date          TEXT NOT NULL,       -- delivery day, e.g. 2026-12-14
  feedr_date    TEXT NOT NULL,       -- the day as Feedr names it
  status        TEXT NOT NULL CHECK (status IN ('proposed', 'ordered')),
  credit_pence  INTEGER NOT NULL,    -- the credit that Feedr reported for the day
  picks         TEXT NOT NULL,       -- JSON list of the proposed items
  PRIMARY KEY (user_id, date)
);
"""

_KEYCHAIN_SERVICE_NAME = "fuelr"
_REFRESH_TOKEN_ACCOUNT_NAME = "feedr-refresh-token"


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

    item_id: str
    name: str
    vendor_name: str
    # The price of the item without the option choices.
    price_pence: int
    option_choices: list[SavedOptionChoice]


@dataclass(frozen=True)
class SavedLunchProposal:
    """A lunch proposal that `propose` saved and `approve` has not ordered yet."""

    day: date
    # The day as Feedr names it, e.g. "2026-12-14T00:00:00.000Z".
    feedr_date: str
    picks: list[SavedPick]


def connect() -> sqlite3.Connection:
    """Opens the database, creating it on first use."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.executescript(_SCHEMA)
    return db


def save_lunch_proposals(
    db: sqlite3.Connection,
    user_id: str,
    lunch_proposals: list[picker.LunchProposal],
    lunch_days_with_order: list[feedr.LunchDay],
) -> None:
    """Saves the lunch proposals of one run of `propose`.

    The lunch proposals replace every lunch proposal that an earlier run saved
    for the user and that `approve` has not ordered. An earlier lunch proposal
    can be out of date, for example because the user has since ordered the
    lunch of the day on Feedr's website. A lunch proposal with no picks is not
    saved, because the lunch proposal holds nothing to order.

    A lunch that `approve` ordered stays saved for as long as Feedr has an order
    for the day. `propose` makes no lunch proposal for a day that has an order,
    so without the saved lunch fuelr would no longer know which lunch fuelr
    ordered for the day. The ordered lunch of any other day is removed, because
    the day has passed or the user has cancelled the order on Feedr's website.
    """
    feedr_dates_with_order = [lunch_day.date for lunch_day in lunch_days_with_order]
    # The statement names each day that has an order with one "?". When no day
    # has an order, the list after IN is empty. SQLite accepts an empty list
    # after IN, and no row matches an empty list, so the statement then deletes
    # every row of the user.
    placeholders = ", ".join("?" for _ in feedr_dates_with_order)
    with db:
        db.execute(
            "DELETE FROM lunch_proposals WHERE user_id = ?"
            f" AND NOT (status = 'ordered' AND feedr_date IN ({placeholders}))",
            (user_id, *feedr_dates_with_order),
        )
        db.executemany(
            "INSERT INTO lunch_proposals"
            " (user_id, date, feedr_date, status, credit_pence, picks)"
            " VALUES (?, ?, ?, 'proposed', ?, ?)",
            [
                (
                    user_id,
                    lunch_proposal.day.isoformat(),
                    lunch_proposal.lunch_day.date,
                    lunch_proposal.credit_pence,
                    # `ensure_ascii=False` keeps a name such as "Jalapeño wrap"
                    # readable in the database.
                    json.dumps(
                        [_to_saved_pick(pick) for pick in lunch_proposal.picks],
                        ensure_ascii=False,
                    ),
                )
                for lunch_proposal in lunch_proposals
                if lunch_proposal.picks
            ],
        )


def load_lunch_proposals_to_approve(
    db: sqlite3.Connection, user_id: str
) -> list[SavedLunchProposal]:
    """Reads the user's lunch proposals that `approve` has not ordered yet.

    Returns the lunch proposals in the order of the days.
    """
    return [
        SavedLunchProposal(
            day=date.fromisoformat(day),
            feedr_date=feedr_date,
            picks=[_read_saved_pick(pick) for pick in json.loads(picks)],
        )
        for day, feedr_date, picks in db.execute(
            "SELECT date, feedr_date, picks FROM lunch_proposals"
            " WHERE user_id = ? AND status = 'proposed' ORDER BY date",
            (user_id,),
        )
    ]


def mark_lunch_proposal_as_ordered(
    db: sqlite3.Connection, user_id: str, day: date
) -> None:
    """Records that Feedr has placed the order for the lunch proposal of a day."""
    with db:
        db.execute(
            "UPDATE lunch_proposals SET status = 'ordered'"
            " WHERE user_id = ? AND date = ?",
            (user_id, day.isoformat()),
        )


def _to_saved_pick(pick: feedr.OrderItem) -> dict:
    return {
        "item_id": pick.item.item_id,
        "name": pick.item.name,
        "vendor_name": pick.item.vendor_name,
        "price_pence": pick.item.price_pence,
        "option_choices": [
            {
                "group_id": choice.group_id,
                "choice_id": choice.choice_id,
                "group_name": choice.group_name,
                "name": choice.name,
                "price_pence": choice.price_pence,
            }
            for choice in pick.option_choices
        ],
    }


def _read_saved_pick(pick: dict) -> SavedPick:
    return SavedPick(
        item_id=pick["item_id"],
        name=pick["name"],
        vendor_name=pick["vendor_name"],
        price_pence=pick["price_pence"],
        option_choices=[
            SavedOptionChoice(**option_choice)
            for option_choice in pick["option_choices"]
        ],
    )


def save_refresh_token(token: str) -> None:
    """Saves the Feedr refresh token in the Keychain, replacing any earlier one."""
    keyring.set_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME, token)


def load_refresh_token() -> str | None:
    """Reads the Feedr refresh token from the Keychain.

    Returns None when no refresh token is saved.
    """
    return keyring.get_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME)
