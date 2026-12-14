"""What the `propose` command does.

The output of the command is in cli.py.
"""

from contextlib import closing

import httpx

from fuelr import feedr, picker, store


def propose_lunches() -> list[picker.LunchProposal]:
    """Proposes a main for each lunch day that is open and has no order yet.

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
            lunch_proposals.append(picker.propose_lunch(menu, user))
    with closing(store.connect()) as db:
        store.save_lunch_proposals(db, user.user_id, lunch_proposals)
    return lunch_proposals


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
