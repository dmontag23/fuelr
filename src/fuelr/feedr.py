"""Feedr: sign-in through Feedr's Amazon Cognito user pool and its GraphQL API.

Feedr has no public API. These are the requests made by its own web app,
taken from a browser recording.
"""

import json
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx

from fuelr import __version__

COGNITO_URL = "https://cognito-idp.eu-west-1.amazonaws.com/"
# The ID of the Cognito app client used by Feedr's web app. This ID is not a
# secret, because the web app sends the ID from every user's browser.
COGNITO_CLIENT_ID = "5kva6s5oi7lma6342v6o9ql9il"
GRAPHQL_URL = "https://feedr.co/api/graphql"

# Cognito error types that mean a refresh token can no longer be used.
_SESSION_ENDED = {
    "NotAuthorizedException",
    "RefreshTokenReuseException",
    "UserNotFoundException",
}

# The fourteen allergens that a user can set in their Feedr profile. Vendors
# declare the allergens of a menu item with the same fourteen names.
ALLERGENS = (
    "celery",
    "cereals",
    "crustaceans",
    "eggs",
    "fish",
    "lupin",
    "milk",
    "molluscs",
    "mustard",
    "nuts",
    "peanuts",
    "sesame",
    "soybeans",
    "sulphur",
)

# The five dietary preferences that a user can set in their Feedr profile,
# each with the label that a vendor puts on a menu item that fits the
# preference.
DIETARY_PREFERENCE_LABELS = {
    "vegan": "vegan",
    "vegetarian": "vegetarian",
    "halal": "halal",
    "kosher": "kosher",
    "refinedSugar": "noRefinedSugar",
}

_ME_QUERY = "query Me { me { id firstName account { name } } }"

_LUNCH_DAYS_QUERY = (
    "query LunchDays { me { id "
    f"allergens {{ {' '.join(ALLERGENS)} }} "
    f"dietaryPreferences {{ {' '.join(DIETARY_PREFERENCE_LABELS)} }} "
    "accountLocation { timezone } "
    "upcomingCcMenus { date lunch { menuIsPublished orderedItems { orderPlaced } } } "
    "} }"
)

_DELIVERY_SLOTS_QUERY = """
query DeliverySlots($meal: Meal!, $date: DateTime!) {
  me {
    ccMenu(input: {meal: $meal, date: $date}) {
      mealServiceData {
        timeslots {
          startTime
        }
      }
    }
  }
}
"""

_MAINS_QUERY = """
query Mains(
  $meal: Meal!
  $date: DateTime!
  $timeslotStart: DateTime!
  $mainsFilters: CCMenuItemFilters!
  $vendorFilters: CCVendorMenusQueryInput
) {
  me {
    ccMenu(input: {meal: $meal, date: $date, timeslotStart: $timeslotStart}) {
      mealServiceData {
        availableSubsidy
        timeslots {
          ordersAreOpen
          vendorMenus(input: $vendorFilters) {
            vendor {
              companyName
            }
            menuItems(limit: 200, filters: $mainsFilters) {
              items {
                id
                quantityRemaining
                liveVariation {
                  priceCustomerFacing
                }
                liveMenuItem {
                  name
                  isActive
                  dietaries
                  allergens
                  options {
                    minQty
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
"""


class FeedrError(Exception):
    """Feedr, or its sign-in service, refused or failed a request.

    The message is written for the person running fuelr.
    """


class SignInRequired(FeedrError):
    """The Feedr session has ended and the user has to sign in again."""

    def __init__(self, reason: str) -> None:
        super().__init__("Your Feedr session has ended. Run `fuelr login`.")
        # Why the session ended, e.g. the error message returned by Feedr or
        # its sign-in service.
        self.reason = reason


class _CognitoError(Exception):
    def __init__(self, type: str, message: str) -> None:
        super().__init__(message)
        self.type = type
        self.message = message


@dataclass(frozen=True)
class Session:
    """Feedr's tokens. The ID and access tokens are kept in memory and never saved."""

    id_token: str
    access_token: str
    # The refresh token to save. If Feedr has turned on refresh token rotation,
    # Cognito returns a new refresh token at each renewal, and the old refresh
    # token stops working.
    refresh_token: str


@dataclass(frozen=True)
class Me:
    user_id: str
    first_name: str
    account_name: str


@dataclass(frozen=True)
class LunchDay:
    """One upcoming day on which the user's office gets lunch."""

    # The day as Feedr names it, e.g. "2026-12-14T00:00:00.000Z". fuelr sends
    # this text back to Feedr unchanged when fuelr reads the menu of the day.
    date: str
    menu_is_published: bool
    has_order: bool


@dataclass(frozen=True)
class CanteenUser:
    """What Feedr knows about the user."""

    user_id: str
    # The allergens that the user has set in their Feedr profile.
    allergens: frozenset[str]
    # The labels that a menu item needs in order to fit the dietary preferences
    # that the user has set in their Feedr profile, e.g. "vegetarian".
    required_dietary_labels: frozenset[str]
    # The timezone of the office that the user's lunches are delivered to.
    timezone: ZoneInfo
    lunch_days: list[LunchDay]


@dataclass(frozen=True)
class Main:
    """One main on the menu of a lunch day."""

    item_id: str
    name: str
    vendor_name: str
    price_pence: int
    # The allergens that the vendor declares for the main. None means that the
    # vendor entered nothing, so the allergens of the main are not known.
    allergens: frozenset[str] | None
    # The dietary labels that the vendor has put on the main, e.g. "vegetarian".
    dietary_labels: frozenset[str]
    # Whether Feedr makes the user choose an option, such as a base or a
    # sauce, before the user can order the main.
    needs_option_choice: bool
    # Whether the vendor has none of the main left for the day.
    is_sold_out: bool


@dataclass(frozen=True)
class DayMenu:
    """What a user can order for one lunch day."""

    # When the delivery slot of the lunch starts.
    delivery_start: datetime
    orders_are_open: bool
    # The credit that the user has left for the day.
    credit_pence: int
    # The mains that Feedr lists as active. A main that is sold out is in the
    # list, because `propose` tells the user how many mains are sold out when
    # fuelr proposes nothing for a day.
    mains: list[Main]


def client() -> httpx.Client:
    """An HTTP client that identifies itself as fuelr."""
    return httpx.Client(timeout=30, headers={"User-Agent": f"fuelr/{__version__}"})


def sign_in(http: httpx.Client, email: str, password: str) -> str:
    """Signs in with an email and password and returns the refresh token."""
    try:
        result = _call_cognito(
            http,
            "InitiateAuth",
            {
                "AuthFlow": "USER_PASSWORD_AUTH",
                "ClientId": COGNITO_CLIENT_ID,
                "AuthParameters": {"USERNAME": email, "PASSWORD": password},
            },
        )
    except _CognitoError as error:
        raise FeedrError(f"Sign-in failed: {error.message}") from error
    tokens = result.get("AuthenticationResult") or {}
    if "RefreshToken" not in tokens:
        step = result.get("ChallengeName", "unknown")
        raise FeedrError(
            f"Feedr asked for an extra sign-in step ({step}) "
            "that fuelr does not support."
        )
    return tokens["RefreshToken"]


def renew_session(http: httpx.Client, refresh_token: str) -> Session:
    """Exchanges a refresh token for a session. No password is involved."""
    try:
        result = _call_cognito(
            http,
            "GetTokensFromRefreshToken",
            {"ClientId": COGNITO_CLIENT_ID, "RefreshToken": refresh_token},
        )
    except _CognitoError as error:
        if error.type in _SESSION_ENDED:
            raise SignInRequired(error.message) from error
        raise FeedrError(
            f"Feedr's sign-in service returned an error: {error.message}"
        ) from error
    tokens = result.get("AuthenticationResult") or {}
    if "IdToken" not in tokens or "AccessToken" not in tokens:
        raise FeedrError(
            "fuelr could not read the response sent by Feedr's sign-in service."
        )
    return Session(
        id_token=tokens["IdToken"],
        access_token=tokens["AccessToken"],
        refresh_token=tokens.get("RefreshToken", refresh_token),
    )


def me(http: httpx.Client, session: Session) -> Me:
    """Reads the signed-in user's id, first name, and company."""
    user = _call_graphql(http, session, "Me", _ME_QUERY).get("me")
    if user is None:
        raise SignInRequired("Feedr returned no user for this session")
    if not user.get("account"):
        raise FeedrError("Your Feedr login is not attached to a company account.")
    return Me(
        user_id=str(user["id"]),
        first_name=user["firstName"],
        account_name=user["account"]["name"],
    )


def canteen_user(http: httpx.Client, session: Session) -> CanteenUser:
    """Reads the user's allergens, dietary preferences, office timezone, and
    upcoming lunch days.
    """
    user = _call_graphql(http, session, "LunchDays", _LUNCH_DAYS_QUERY).get("me")
    if user is None:
        raise SignInRequired("Feedr returned no user for this session")
    try:
        return CanteenUser(
            user_id=str(user["id"]),
            # A response without the allergens or without the dietary
            # preferences is treated as unreadable, and not as a user who has
            # set none. `propose` uses the allergens and the dietary preferences
            # to keep mains that the user cannot eat away from the user, so
            # `propose` must not continue without the allergens and the dietary
            # preferences.
            allergens=frozenset(name for name in ALLERGENS if user["allergens"][name]),
            required_dietary_labels=frozenset(
                label
                for preference, label in DIETARY_PREFERENCE_LABELS.items()
                if user["dietaryPreferences"][preference]
            ),
            timezone=ZoneInfo(user["accountLocation"]["timezone"]),
            lunch_days=[
                LunchDay(
                    date=day["date"],
                    menu_is_published=day["lunch"]["menuIsPublished"],
                    has_order=day["lunch"]["orderedItems"]["orderPlaced"],
                )
                for day in user["upcomingCcMenus"]
                # A day has no lunch when the office gets another meal that
                # day, such as breakfast.
                if day["lunch"] is not None
            ],
        )
    except (KeyError, TypeError, ValueError) as error:
        raise _unreadable_response() from error


def day_menu(
    http: httpx.Client, session: Session, lunch_day: LunchDay
) -> DayMenu | None:
    """Reads the credit and the mains for one lunch day.

    Returns None when Feedr has no delivery slot for the day.
    """
    day = {"meal": "lunch", "date": lunch_day.date}
    try:
        slots = _call_graphql(
            http, session, "DeliverySlots", _DELIVERY_SLOTS_QUERY, day
        )
        service = _find_meal_service(slots)
        if service is None or not service["timeslots"]:
            return None
        # A day can have more than one delivery slot. fuelr uses the first
        # delivery slot, because the account in the browser recording had one
        # delivery slot a day, so nothing is known about a day with more.
        delivery_start = service["timeslots"][0]["startTime"]
        menu = _call_graphql(
            http,
            session,
            "Mains",
            _MAINS_QUERY,
            # Apart from asking for mains only, these are the filters that
            # Feedr's web app sends. The filters are empty, so Feedr returns
            # every main, and fuelr applies the user's allergens and dietary
            # preferences itself.
            day
            | {
                "timeslotStart": delivery_start,
                "mainsFilters": {
                    "menuItemType": ["main"],
                    "dietaries": [],
                    "allergens": [],
                },
                "vendorFilters": {},
            },
        )
        service = _find_meal_service(menu)
        if service is None or not service["timeslots"]:
            return None
        slot = service["timeslots"][0]
        return DayMenu(
            delivery_start=datetime.fromisoformat(delivery_start),
            orders_are_open=slot["ordersAreOpen"],
            # Feedr gives the credit in pounds and the prices in pence.
            credit_pence=round(service["availableSubsidy"] * 100),
            mains=[
                _to_main(item, vendor_menu["vendor"]["companyName"])
                for vendor_menu in slot["vendorMenus"]
                for item in vendor_menu["menuItems"]["items"]
                if item["liveMenuItem"]["isActive"]
            ],
        )
    except (KeyError, TypeError, ValueError) as error:
        raise _unreadable_response() from error


def _find_meal_service(data: dict) -> dict | None:
    """Finds the lunch service of one day in a response from Feedr.

    Returns None when Feedr has no lunch service for the day.
    """
    return (data["me"]["ccMenu"] or {}).get("mealServiceData")


def _to_main(item: dict, vendor_name: str) -> Main:
    declared_allergens = item["liveMenuItem"]["allergens"]
    quantity_remaining = item["quantityRemaining"]
    return Main(
        item_id=item["id"],
        name=item["liveMenuItem"]["name"],
        vendor_name=vendor_name,
        price_pence=item["liveVariation"]["priceCustomerFacing"],
        # A vendor that declares no allergens enters ["none"]. An empty list
        # means that the vendor entered nothing.
        allergens=(
            frozenset(declared_allergens) - {"none"} if declared_allergens else None
        ),
        dietary_labels=frozenset(item["liveMenuItem"]["dietaries"] or []),
        # Feedr makes the user choose from an option group when the option
        # group has a minimum quantity of 1 or more.
        needs_option_choice=any(
            (option["minQty"] or 0) >= 1
            for option in item["liveMenuItem"]["options"] or []
        ),
        # A main for which Feedr gives no quantity is treated as in stock,
        # because the browser recording does not show what Feedr sends for a
        # vendor that sets no limit.
        is_sold_out=quantity_remaining is not None and quantity_remaining <= 0,
    )


def _unreadable_response() -> FeedrError:
    return FeedrError("fuelr could not read the response sent by Feedr.")


def _call_cognito(http: httpx.Client, operation: str, body: dict) -> dict:
    response = http.post(
        COGNITO_URL,
        content=json.dumps(body),
        headers={
            "Content-Type": "application/x-amz-json-1.1",
            "X-Amz-Target": f"AWSCognitoIdentityProviderService.{operation}",
        },
    )
    payload = _json(response)
    if response.status_code == 200 and payload is not None:
        return payload
    payload = payload or {}
    raise _CognitoError(
        type=str(payload.get("__type", "")).rsplit("#", 1)[-1],
        message=payload.get("message")
        or payload.get("Message")
        or f"HTTP {response.status_code}",
    )


def _call_graphql(
    http: httpx.Client,
    session: Session,
    operation: str,
    query: str,
    variables: dict | None = None,
) -> dict:
    # Feedr's web app authenticates with these two cookies.
    response = http.post(
        GRAPHQL_URL,
        json={"operationName": operation, "query": query, "variables": variables or {}},
        headers={
            "Cookie": (
                f"cognitoIdTokenProd={session.id_token}; "
                f"cognitoAccessTokenProd={session.access_token}"
            )
        },
    )
    payload = _json(response)
    errors = (payload or {}).get("errors")
    if errors:
        message = errors[0].get("message", "no details given")
        if any(
            (error.get("extensions") or {}).get("code") == "UNAUTHENTICATED"
            for error in errors
        ):
            raise SignInRequired(message)
        raise FeedrError(f"Feedr returned an error: {message}")
    if response.status_code != 200 or payload is None:
        raise FeedrError(
            f"Feedr did not accept the request (HTTP {response.status_code})."
        )
    return payload.get("data") or {}


def _json(response: httpx.Response) -> dict | None:
    try:
        payload = response.json()
    except ValueError:
        return None
    return payload if isinstance(payload, dict) else None
