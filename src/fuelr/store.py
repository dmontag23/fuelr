"""What fuelr saves on this Mac: a SQLite database, and secrets in the Keychain."""

import json
import sqlite3
from pathlib import Path

import keyring

from fuelr import feedr, picker

DB_PATH = Path.home() / "Library" / "Application Support" / "fuelr" / "fuelr.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  user_id  TEXT PRIMARY KEY    -- Feedr user id
);

CREATE TABLE IF NOT EXISTS lunch_proposals (
  user_id       TEXT NOT NULL,       -- Feedr user id
  date          TEXT NOT NULL,       -- delivery day, e.g. 2026-12-14
  credit_pence  INTEGER NOT NULL,    -- the credit that Feedr reported for the day
  picks         TEXT NOT NULL,       -- JSON list of the proposed items
  PRIMARY KEY (user_id, date)
);
"""

_KEYCHAIN_SERVICE_NAME = "fuelr"
_REFRESH_TOKEN_ACCOUNT_NAME = "feedr-refresh-token"


def connect() -> sqlite3.Connection:
    """Opens the database, creating it on first use."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.executescript(_SCHEMA)
    return db


def save_lunch_proposals(
    db: sqlite3.Connection, user_id: str, lunch_proposals: list[picker.LunchProposal]
) -> None:
    """Saves the lunch proposals of one run of `propose`.

    The lunch proposals replace every lunch proposal that an earlier run saved
    for the user. An earlier lunch proposal can be out of date, for example
    because the day now has an order. A lunch proposal with no picks is not
    saved, because the lunch proposal holds nothing to order.
    """
    with db:
        db.execute("DELETE FROM lunch_proposals WHERE user_id = ?", (user_id,))
        db.executemany(
            "INSERT INTO lunch_proposals (user_id, date, credit_pence, picks)"
            " VALUES (?, ?, ?, ?)",
            [
                (
                    user_id,
                    lunch_proposal.day.isoformat(),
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


def _to_saved_pick(pick: feedr.Main) -> dict:
    return {
        "item_id": pick.item_id,
        "name": pick.name,
        "vendor_name": pick.vendor_name,
        "price_pence": pick.price_pence,
    }


def save_refresh_token(token: str) -> None:
    """Saves the Feedr refresh token in the Keychain, replacing any earlier one."""
    keyring.set_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME, token)


def load_refresh_token() -> str | None:
    """Reads the Feedr refresh token from the Keychain.

    Returns None when no refresh token is saved.
    """
    return keyring.get_password(_KEYCHAIN_SERVICE_NAME, _REFRESH_TOKEN_ACCOUNT_NAME)
