"""The `fuelr` command."""

import argparse
import getpass
import sys

import httpx
import keyring.errors

from fuelr import feedr, store


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="fuelr",
        description=(
            "Picks and orders your weekly Feedr lunches to fit your nutrition goals."
        ),
    )
    commands = parser.add_subparsers(dest="command", required=True, metavar="command")
    commands.add_parser("login", help="sign in to Feedr").set_defaults(run=login)
    args = parser.parse_args(argv)
    try:
        args.run()
    except feedr.FeedrError as error:
        print(error, file=sys.stderr)
        return 1
    except httpx.HTTPError:
        print(
            "Could not reach Feedr. Check your connection and try again.",
            file=sys.stderr,
        )
        return 1
    except keyring.errors.KeyringError:
        print(
            "Could not save your Feedr session in the macOS Keychain.", file=sys.stderr
        )
        return 1
    except KeyboardInterrupt:
        print(file=sys.stderr)
        return 130
    return 0


def login() -> None:
    """Signs in to Feedr and saves the session, so later commands need no password."""
    email = input("Feedr email: ").strip()
    password = getpass.getpass("Feedr password: ")
    with feedr.client() as http:
        refresh_token = feedr.sign_in(http, email, password)
        # Every later command starts by renewing the session. Renew the session
        # here as well to ensure this process works. This ensures any renewal
        # failure is reported now and not discovered by e.g. the daily scheduled job,
        # which runs without user interaction, making failures potentially
        # harder to notice.
        try:
            session = feedr.renew(http, refresh_token)
            me = feedr.me(http, session)
        except feedr.SignInRequired as error:
            raise feedr.FeedrError(
                "Feedr accepted your password but then refused the session "
                f"({error.reason}), so fuelr cannot stay signed in."
            ) from error
    store.save_refresh_token(session.refresh_token)
    db = store.connect()
    try:
        store.add_user(db, me.user_id)
    finally:
        db.close()
    print(f"Signed in as {me.first_name} at {me.account_name}.")
