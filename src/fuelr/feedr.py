"""Feedr: sign-in through Feedr's Amazon Cognito user pool and its GraphQL API.

Feedr has no public API. fuelr uses the API of Feedr's web app, which browser
recordings of the web app show.
"""

import enum
import json
import math
import time
import urllib.parse
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date, datetime
from itertools import batched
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

# The names that Feedr's web app gives to the allergens. Feedr's web app names
# most allergens with the word that Feedr's API uses, e.g. "milk", and gives
# three allergens another name.
ALLERGEN_NAMES_IN_WEB_APP = {allergen: allergen for allergen in ALLERGENS} | {
    "cereals": "cereals containing gluten",
    "nuts": "tree nuts",
    "sulphur": "sulphites",
}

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
DIETARY_NAMES_IN_WEB_APP = {
    label: "No added refined sugar" if label == "noRefinedSugar" else label.capitalize()
    for label in DIETARY_PREFERENCE_LABELS.values()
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

# The query reads the menu of a day in one request. The query names the day and
# no delivery slot, and Feedr returns each delivery slot of the day with the
# start of the delivery slot and the menu of the delivery slot. Feedr's web app
# reads the delivery slots of the day in one request and the menu of one
# delivery slot in a second request, so fuelr sends one request for a menu in
# place of two.
#
# The query reads the mains, the sides, and the drinks of the menu in one list.
# Feedr's web app reads the mains, the sides, and the drinks in three lists, each
# with a filter for one category, and gives each item the category of its list.
# fuelr takes the category of an item from the item's own data, as
# `_read_item_category` describes. Feedr's web app asks for at most 200 items in
# each of the three lists. In one list the limit of 200 items is for the three
# categories together, and the largest menu of a day that Feedr has returned had
# 137 items.
#
# The query also asks for the items that the user has ordered for the day, so
# that `ask` and `approve` can compare the order of the day with the lunch, and
# `approve` can cancel an item that fuelr ordered. Feedr's web app reads
# `amountSubsidised` and `options` of an ordered item on Feedr's orders page,
# which shows that an ordered item has the two fields.
_MENU_QUERY = """
query Menu($meal: Meal!, $date: DateTime!, $filters: CCMenuItemFilters!) {
  me {
    ccMenu(input: {meal: $meal, date: $date}) {
      mealServiceData {
        availableSubsidy
        orderedItems(input: {acrossAllLocations: true}) {
          items {
            id
            name
            qty
            amountSubsidised
            canCancel
            options {
              items {
                name
              }
            }
            liveMenuItem {
              coreLiveItem {
                _id
              }
            }
          }
        }
        timeslots {
          startTime
          ordersAreOpen
          vendorMenus(input: {}) {
            vendor {
              id
              companyName
              currency
            }
            menuItems(limit: 200, filters: $filters) {
              items {
                submenuId
                vendorLocationId
                quantityRemaining
                liveVariation {
                  _id
                  priceCustomerFacing
                }
                liveMenuItem {
                  _id
                  name
                  shortDescription
                  isActive
                  dietaries
                  allergens
                  options {
                    minQty
                  }
                  variations {
                    type
                    varType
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

# A menu in the recordings had about 50 items. Read the details of that many
# items together, so that a whole week of menus does not make one large query.
_ITEMS_PER_DETAILS_REQUEST = 50
_ITEM_DETAILS_FIELDS = (
    "description ingredients macros_kcal macros_protein macros_carbs macros_fat "
    "options { items { item { name } } }"
)

_OPTION_GROUPS_QUERY = """
query OptionGroups($vendorId: ID!, $itemId: ID!) {
  vendor(id: $vendorId) {
    liveMenuItem(id: $itemId) {
      options {
        _id
        name
        minQty
        maxQty
        items {
          _id
          price
          item {
            name
            dietaries
            allergens
          }
        }
      }
    }
  }
}
"""

_PLACE_ORDER_MUTATION = """
mutation PlaceOrder($input: InitiateCCOrderInput!) {
  initiateCCOrder(input: $input) {
    progressId
  }
}
"""

_ORDER_PROGRESS_QUERY = """
query OrderProgress($progressId: String!) {
  ccOrderProgress(progressId: $progressId) {
    continuationUri
    detail
    status
  }
}
"""

_ORDER_CONFIRMATION_QUERY = """
query OrderConfirmation($transactionId: String!) {
  ccOrderByTransaction(transactionId: $transactionId) {
    subsidyCreditsUsed
    subtotal
    itemsByVendor {
      items {
        id
      }
    }
  }
}
"""

_CANCEL_ORDER_ITEM_MUTATION = """
mutation CancelOrderItem($id: Int!) {
  deleteCCOrderItem(id: $id) {
    id
  }
}
"""

# Feedr places an order in the background, so fuelr asks Feedr once a second
# whether Feedr has placed the order. In the browser recording Feedr placed
# each order within one second. fuelr stops asking after 30 seconds.
_SECONDS_BETWEEN_ORDER_PROGRESS_CHECKS = 1
_NUMBER_OF_ORDER_PROGRESS_CHECKS = 30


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


class RequestFailed(FeedrError):
    """Feedr's API, or a server in front of Feedr's API, answered a request with
    an error. The message gives the error.
    """


class RequestRefused(RequestFailed):
    """Feedr's API returned an error for a request. The message gives the error."""


class OrderNotPlaced(FeedrError):
    """Feedr did not place an order. The message gives the error that Feedr returned."""


class OrderNotConfirmed(FeedrError):
    """fuelr sent an order, and Feedr did not say whether Feedr placed the order.

    Feedr could still place the order, so the user has to look at their orders
    on Feedr's website before the user orders the same lunch again.
    """

    def __init__(self) -> None:
        super().__init__("Feedr has not confirmed the order.")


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


class ItemCategory(enum.Enum):
    """The three categories of the items of a menu.

    The value of a category is the name that Feedr gives to the category, in
    the filter of the menu request and in the `type` of an item's variation.
    """

    MAIN = "main"
    SIDE = "side"
    DRINK = "drink"


@dataclass(frozen=True)
class MenuItem:
    """One main, side, or drink on the menu of a lunch day."""

    # Feedr's id for the menu item, `liveMenuItem._id`. fuelr names a menu item
    # by this id, because Feedr's order request, Feedr's request for the option
    # groups of an item, and Feedr's list of ordered items all name the menu
    # item by this id.
    core_id: str
    category: ItemCategory
    name: str
    # The vendor's short description of the item, e.g. "Shredded cabbage and
    # carrot in a light mayonnaise." In the browser recordings, about half of
    # the short descriptions repeat the name of the item.
    short_description: str
    vendor_name: str
    # The price of the item without option choices.
    price_pence: int
    # The allergens that the vendor declares for the item. None means that the
    # vendor entered nothing, so the allergens of the item are not known.
    allergens: frozenset[str] | None
    # The dietary labels that the vendor has put on the item, e.g. "vegetarian".
    dietary_labels: frozenset[str]
    # Whether the item has option groups, e.g. a choice of base or an extra
    # sauce. Feedr's menu does not list the choices of an option group, so
    # fuelr reads the choices with a request for the item.
    has_option_groups: bool
    # Whether Feedr makes the user choose an option, such as a base or a
    # sauce, before the user can order the item.
    needs_option_choice: bool
    # Whether the vendor has none of the item left for the day.
    is_sold_out: bool
    # The other three ids with which Feedr's order request names the item, and
    # the currency of the vendor's prices, e.g. "GBP", which Feedr's order
    # request names as the currency of the payment.
    variation_id: str
    submenu_id: str
    vendor_location_id: str
    currency: str
    # The id of the vendor. Feedr's request for the option groups of an item
    # names the vendor and the item.
    vendor_id: str
    # Whether the item contains a food or is a drink that the user asked
    # fuelr to leave out.
    excluded_by_profile: bool = False


@dataclass(frozen=True)
class ItemDetails:
    """The vendor's description, ingredients, and figures for one menu item.

    A figure is None when the vendor has given no figure for that nutrient.
    """

    description: str
    ingredients: str
    kcal: float | None
    protein_g: float | None
    carbs_g: float | None
    fat_g: float | None
    # Feedr gives no figures for the choices. The model estimates each choice
    # by name, and the picker reads the option groups before it makes a choice.
    choice_names: tuple[str, ...] = ()


@dataclass(frozen=True)
class OptionChoice:
    """One choice in an option group of a menu item.

    "Steamed rice", for example, is a choice in the option group "Served with".
    """

    # The id of the option group and the id of the choice, with which Feedr's
    # order request names the choice.
    group_id: str
    choice_id: str
    group_name: str
    name: str
    # What the choice adds to the price of the menu item. 0 for a free choice.
    price_pence: int
    # The allergens that the vendor declares for the choice. None means that
    # the vendor entered nothing, so the allergens of the choice are not known.
    allergens: frozenset[str] | None
    # The dietary labels that the vendor has put on the choice.
    dietary_labels: frozenset[str]
    # Whether the choice contains a food or is a drink that the user asked
    # fuelr to leave out.
    excluded_by_profile: bool = False


@dataclass(frozen=True)
class OptionGroup:
    """One group of choices that Feedr offers with a menu item."""

    group_id: str
    name: str
    # How many choices Feedr makes the user take from the option group before
    # the user can order the menu item. 0 for an option group that the user can
    # leave empty.
    number_of_required_choices: int
    # The maximum number of choices that Feedr lets the user take from the
    # option group. None when Feedr gives no maximum.
    maximum_number_of_choices: int | None
    # The choices in the order in which Feedr lists the choices.
    choices: list[OptionChoice]


@dataclass(frozen=True)
class OrderItem:
    """One item of an order: a menu item with the option choices for the item.

    An order item can be for more than one of the menu item, e.g. two of the
    same drink. Each of them has the same option choices.
    """

    item: MenuItem
    option_choices: list[OptionChoice]
    quantity: int = 1

    @property
    def price_pence(self) -> int:
        """The price of the menu items with the option choices."""
        unit_price_pence = self.item.price_pence + sum(
            choice.price_pence for choice in self.option_choices
        )
        return unit_price_pence * self.quantity


@dataclass(frozen=True)
class OrderedItem:
    """One item that Feedr lists as ordered for the user on a lunch day.

    Feedr lists the item of an order once, also when the item is for more than
    one of a menu item, e.g. two of the same drink.
    """

    # Feedr's id for the item of the order. Feedr's confirmation of an order
    # gives the id of each item of the order, and Feedr's request to cancel an
    # item of an order names the item by this id.
    order_item_id: int
    # The `core_id` of the menu item that was ordered. None when Feedr gives
    # no menu item for the ordered item.
    core_id: str | None
    name: str
    quantity: int
    # The names of the option choices of the item, e.g. "Steamed rice". Feedr
    # names the option choices of an ordered item by name, and not by the ids
    # of the choices in the option groups of the menu item.
    option_choice_names: list[str]
    # The part of the price of the item that the credit of the day paid, which
    # cancelling the item gives back to the credit.
    paid_by_credit_pence: int
    # Whether Feedr lets the user cancel the item.
    can_cancel: bool


@dataclass(frozen=True)
class DayMenu:
    """What a user can order for one lunch day."""

    lunch_day: LunchDay
    # When the delivery slot of the lunch starts.
    delivery_start: datetime
    # The start of the delivery slot as Feedr names it, e.g.
    # "2026-12-14T12:00:00.000Z". fuelr sends this text back to Feedr unchanged
    # when fuelr places an order for the day.
    timeslot_start: str
    orders_are_open: bool
    # The credit that the user has left for the day.
    credit_pence: int
    # The mains, the sides, and the drinks that Feedr lists as active, in the
    # order of Feedr's list. An item that is sold out is in the list, because
    # `propose` tells the user that mains are sold out when fuelr proposes
    # nothing for a day.
    items: list[MenuItem]
    # The items that the user has ordered for the day, whether through fuelr or
    # on Feedr's website.
    ordered_items: list[OrderedItem]

    def delivery_day(self, timezone: ZoneInfo) -> date:
        """The day of the lunch at the office, e.g. 14 December 2026.

        Feedr gives the start of the delivery slot in UTC. The delivery day is the
        day of that moment at the office, which is not always the day in UTC. A
        lunch at an office in Auckland, for example, starts on the evening before
        in UTC.
        """
        return self.delivery_start.astimezone(timezone).date()


@dataclass(frozen=True)
class OrderCost:
    """What Feedr charged for an order."""

    # The part of the order that the credit of the day paid.
    paid_by_credit_pence: int
    # The part of the order that the credit of the day did not pay, which Feedr
    # charges to the user.
    paid_by_user_pence: int


@dataclass(frozen=True)
class OrderConfirmation:
    """Feedr's confirmation of an order that Feedr has placed."""

    cost: OrderCost
    # Feedr's ids for the items of the order, by which Feedr's list of the items
    # that the user has ordered names the items.
    order_item_ids: list[int]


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
    try:
        return Me(
            user_id=str(user["id"]),
            first_name=_read_name(user["firstName"]),
            account_name=_read_name(user["account"]["name"]),
        )
    except (KeyError, TypeError) as error:
        raise _unreadable_response() from error


def canteen_user(http: httpx.Client, session: Session) -> CanteenUser:
    """Reads the user's allergens, dietary preferences, office timezone, and
    upcoming lunch days.
    """
    data = _call_graphql(http, session, "LunchDays", _LUNCH_DAYS_QUERY)
    if not isinstance(data, dict):
        raise _unreadable_response()
    user = data.get("me")
    if user is None:
        raise SignInRequired("Feedr returned no user for this session")
    try:
        preferences = _read_profile_flags(
            user["dietaryPreferences"], DIETARY_PREFERENCE_LABELS
        )
        return CanteenUser(
            user_id=_read_user_id(user["id"]),
            allergens=_read_profile_flags(user["allergens"], ALLERGENS),
            required_dietary_labels=frozenset(
                DIETARY_PREFERENCE_LABELS[name] for name in preferences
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


def _read_user_id(value: object) -> str:
    if not isinstance(value, str) or not value or value.strip() != value:
        raise _unreadable_response()
    return value


def _read_profile_flags(values: object, names: Collection[str]) -> frozenset[str]:
    """Reads all the flags before fuelr uses or changes any of them.

    Feedr takes the whole set on each update. Reading a missing or null flag
    as false could clear a saved allergy on a change to a different allergy.
    """
    if (
        not isinstance(values, dict)
        or values.keys() - {"__typename"} != set(names)
        or any(not isinstance(values[name], bool) for name in names)
    ):
        raise _unreadable_response()
    return frozenset(name for name in names if values[name])


def update_user_allergens(
    http: httpx.Client, session: Session, user_id: str, allergens: frozenset[str]
) -> None:
    """Sets the complete list of allergens that the user confirmed."""
    if not allergens.issubset(ALLERGENS):
        raise FeedrError("Feedr does not recognise one of those allergens.")
    _update_profile_flags(
        http,
        session,
        user_id,
        "UpdateUserAllergens",
        "updateUserAllergens",
        {name: name in allergens for name in ALLERGENS},
    )


def update_user_dietary_preferences(
    http: httpx.Client,
    session: Session,
    user_id: str,
    required_dietary_labels: frozenset[str],
) -> None:
    """Sets the dietary preferences using Feedr's names for the profile flags."""
    if not required_dietary_labels.issubset(DIETARY_PREFERENCE_LABELS.values()):
        raise FeedrError("Feedr does not recognise one of those dietary preferences.")
    _update_profile_flags(
        http,
        session,
        user_id,
        "UpdateUserDietaryPreferences",
        "updateUserDietaryPreferences",
        {
            name: label in required_dietary_labels
            for name, label in DIETARY_PREFERENCE_LABELS.items()
        },
    )


def _update_profile_flags(
    http: httpx.Client,
    session: Session,
    user_id: str,
    operation: str,
    field: str,
    flags: dict[str, bool],
) -> None:
    """Sends just the requested group of settings and checks Feedr's answer."""
    mutation = (
        f"mutation {operation}($id: ID!, $input: {operation}Input!) {{ "
        f"{field}(id: $id, input: $input) {{ {' '.join(flags)} }} }}"
    )
    data = _call_graphql(
        http,
        session,
        operation,
        mutation,
        {"id": _read_user_id(user_id), "input": flags},
    )
    if not isinstance(data, dict):
        raise _unreadable_response()
    saved = _read_profile_flags(data.get(field), flags)
    if saved != {name for name, enabled in flags.items() if enabled}:
        raise FeedrError("Feedr returned different settings. Check your Feedr profile.")


def day_menu(
    http: httpx.Client, session: Session, lunch_day: LunchDay
) -> DayMenu | None:
    """Reads the credit, the mains, the sides, the drinks, and the items that the
    user has ordered for one lunch day.

    Returns None when Feedr has no delivery slot for the day.
    """
    try:
        menu = _call_graphql(
            http,
            session,
            "Menu",
            _MENU_QUERY,
            {
                "meal": "lunch",
                "date": lunch_day.date,
                # The filter names the three categories, so that every item
                # that Feedr returns has a category that fuelr knows. The
                # filter names no dietary label and no allergen, so Feedr
                # returns every main, side, and drink, and fuelr applies the
                # user's allergens and dietary preferences itself.
                "filters": {
                    "menuItemType": [category.value for category in ItemCategory],
                    "dietaries": [],
                    "allergens": [],
                },
            },
        )
        service = _find_meal_service(menu)
        if service is None or not service["timeslots"]:
            return None
        # A day can have more than one delivery slot. fuelr uses the first
        # delivery slot, because the account in the browser recording had one
        # delivery slot a day, so nothing is known about a day with more.
        slot = service["timeslots"][0]
        return DayMenu(
            lunch_day=lunch_day,
            delivery_start=datetime.fromisoformat(slot["startTime"]),
            timeslot_start=slot["startTime"],
            orders_are_open=slot["ordersAreOpen"],
            # Feedr gives the credit in pounds and the prices in pence.
            credit_pence=round(service["availableSubsidy"] * 100),
            items=[
                _to_menu_item(item, vendor_menu["vendor"])
                for vendor_menu in slot["vendorMenus"]
                for item in vendor_menu["menuItems"]["items"]
                if item["liveMenuItem"]["isActive"]
            ],
            ordered_items=[
                OrderedItem(
                    order_item_id=item["id"],
                    core_id=(
                        (item["liveMenuItem"] or {}).get("coreLiveItem") or {}
                    ).get("_id"),
                    name=_read_name(item["name"]),
                    quantity=item["qty"],
                    option_choice_names=[
                        _read_name(option["name"])
                        for option in item["options"]["items"]
                    ],
                    # Feedr gives the amounts of an ordered item in pounds.
                    paid_by_credit_pence=round(item["amountSubsidised"] * 100),
                    can_cancel=item["canCancel"],
                )
                for item in service["orderedItems"]["items"]
            ],
        )
    except (KeyError, TypeError, ValueError) as error:
        raise _unreadable_response() from error


def item_details(
    http: httpx.Client, session: Session, items: list[MenuItem]
) -> dict[str, ItemDetails]:
    """Reads the details of each distinct item, by Feedr's id for the menu item."""
    items_by_core_id = {item.core_id: item for item in items}
    details = {}
    for batch in batched(
        items_by_core_id.values(), _ITEMS_PER_DETAILS_REQUEST, strict=False
    ):
        core_ids_by_vendor: dict[str, list[str]] = {}
        for item in batch:
            core_ids_by_vendor.setdefault(item.vendor_id, []).append(item.core_id)

        # Feedr's query for one item is vendor(id) { liveMenuItem(id) { ... } }.
        # Give each vendor and each item a name in the query, so that one
        # request can ask for the items of several vendors together. Send the
        # ids as variables, as in the request for the option groups of one item.
        variables = {}
        aliases = {}
        fields = []
        for vendor_number, (vendor_id, core_ids) in enumerate(
            core_ids_by_vendor.items()
        ):
            vendor = f"vendor_{vendor_number}"
            variables[vendor] = vendor_id
            fields.append(f"{vendor}: vendor(id: ${vendor}) {{")
            for item_number, core_id in enumerate(core_ids):
                alias = f"{vendor}_item_{item_number}"
                variables[alias] = core_id
                aliases[core_id] = (vendor, alias)
                fields.append(
                    f"  {alias}: liveMenuItem(id: ${alias}) "
                    f"{{ {_ITEM_DETAILS_FIELDS} }}"
                )
            fields.append("}")
        arguments = ", ".join(f"${name}: ID!" for name in variables)
        query = f"query ItemDetails({arguments}) {{\n" + "\n".join(fields) + "\n}"
        data = _call_graphql(http, session, "ItemDetails", query, variables)
        try:
            for core_id, (vendor, alias) in aliases.items():
                raw = data[vendor][alias]
                details[core_id] = ItemDetails(
                    description=_read_name(raw["description"] or ""),
                    ingredients=_read_name(raw["ingredients"] or ""),
                    kcal=_read_nutrient_amount(raw["macros_kcal"]),
                    protein_g=_read_nutrient_amount(raw["macros_protein"]),
                    carbs_g=_read_nutrient_amount(raw["macros_carbs"]),
                    fat_g=_read_nutrient_amount(raw["macros_fat"]),
                    choice_names=tuple(
                        _read_name(choice["item"]["name"])
                        for group in raw["options"] or []
                        for choice in group["items"]
                    ),
                )
        except (KeyError, TypeError, ValueError, OverflowError) as error:
            raise _unreadable_response() from error
    return details


def _read_nutrient_amount(value: object) -> float | None:
    """Reads a number or the text of a number, keeping zero distinct from a
    missing figure, e.g. for a drink with no fat.
    """
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise TypeError(value)
    amount = float(value)
    if amount < 0 or not math.isfinite(amount):
        raise ValueError(value)
    return amount


def option_groups(
    http: httpx.Client, session: Session, item: MenuItem
) -> list[OptionGroup]:
    """Reads the option groups of a menu item, with the choices of each group."""
    data = _call_graphql(
        http,
        session,
        "OptionGroups",
        _OPTION_GROUPS_QUERY,
        {"vendorId": item.vendor_id, "itemId": item.core_id},
    )
    try:
        return [
            OptionGroup(
                group_id=group["_id"],
                name=_read_name(group["name"]),
                number_of_required_choices=group["minQty"] or 0,
                maximum_number_of_choices=group["maxQty"],
                choices=[
                    OptionChoice(
                        group_id=group["_id"],
                        choice_id=choice["_id"],
                        group_name=_read_name(group["name"]),
                        name=_read_name(choice["item"]["name"]),
                        price_pence=choice["price"] or 0,
                        allergens=_to_allergens(choice["item"]["allergens"]),
                        dietary_labels=frozenset(choice["item"]["dietaries"] or []),
                    )
                    for choice in group["items"]
                ],
            )
            for group in data["vendor"]["liveMenuItem"]["options"]
        ]
    except (KeyError, TypeError) as error:
        raise _unreadable_response() from error


def place_order(
    http: httpx.Client, session: Session, menu: DayMenu, order_items: list[OrderItem]
) -> OrderConfirmation | None:
    """Places one order for the items and waits until Feedr has placed the order.

    Returns Feedr's confirmation of the order. Returns None when Feedr placed the
    order and fuelr could not read Feedr's confirmation. Raises `OrderNotPlaced`
    when Feedr did not place the order, and `OrderNotConfirmed` when fuelr sent
    the order and Feedr did not say whether Feedr placed the order.
    """
    order = {
        # Feedr's web app names the day of an order without the milliseconds
        # that Feedr puts in the day of a menu: "2026-12-14T00:00:00Z" for the
        # day "2026-12-14T00:00:00.000Z".
        "date": menu.lunch_day.date.replace(".000Z", "Z"),
        "meal": "lunch",
        "timeslotStart": menu.timeslot_start,
        "paymentCurrency": order_items[0].item.currency,
        "items": [
            {
                "coreId": order_item.item.core_id,
                "variationId": order_item.item.variation_id,
                "quantity": order_item.quantity,
                "submenuId": order_item.item.submenu_id,
                "vendorLocationId": order_item.item.vendor_location_id,
                "options": [
                    {
                        "optionCategoryId": choice.group_id,
                        "optionItemId": choice.choice_id,
                        # Feedr's web app sends every option choice with a
                        # quantity of 1, also for an order item that is for
                        # more than one of the menu item.
                        "quantity": 1,
                    }
                    for choice in order_item.option_choices
                ],
            }
            for order_item in order_items
        ],
        # Feedr's web app sends "WEB", which is the only value in the browser
        # recording. The other values that Feedr accepts are not known.
        "orderSource": "WEB",
    }
    try:
        progress_id = _call_graphql(
            http, session, "PlaceOrder", _PLACE_ORDER_MUTATION, {"input": order}
        )["initiateCCOrder"]["progressId"]
    except SignInRequired:
        raise
    # Feedr's API returned an error for the order request and gave no progress
    # id for an order, which fuelr takes to mean that Feedr places no order.
    except RequestRefused as error:
        raise OrderNotPlaced(str(error)) from error
    # Any other failure leaves open whether Feedr received the order request and
    # places the order. The connection can drop after fuelr has sent the order
    # request, for example, and a server in front of Feedr's API can return
    # HTTP 504 while Feedr's API still handles the order request.
    except (FeedrError, httpx.HTTPError, KeyError, TypeError) as error:
        raise OrderNotConfirmed from error
    for _ in range(_NUMBER_OF_ORDER_PROGRESS_CHECKS):
        time.sleep(_SECONDS_BETWEEN_ORDER_PROGRESS_CHECKS)
        # Feedr has accepted the order request, so from here on Feedr could
        # place the order. A failure to read the progress of the order, e.g.
        # because the connection drops, therefore does not mean that Feedr did
        # not place the order.
        try:
            progress = _call_graphql(
                http,
                session,
                "OrderProgress",
                _ORDER_PROGRESS_QUERY,
                {"progressId": progress_id},
            )["ccOrderProgress"]
            status = progress["status"]
        except (FeedrError, httpx.HTTPError, KeyError, TypeError) as error:
            raise OrderNotConfirmed from error
        if status == "success":
            return _read_order_confirmation(
                http, session, progress.get("continuationUri")
            )
        # Feedr's web app takes only the status "error" to mean that Feedr did
        # not place the order, and asks again for every status other than
        # "success" and "error". fuelr takes each status to mean what Feedr's
        # web app takes the status to mean, because Feedr could potentially
        # still place an order that has another status, e.g. an order that is
        # "in progress".
        if status == "error":
            message = _find_error_message(progress.get("detail")) or "no details given"
            raise OrderNotPlaced(_describe_error_returned_by_feedr(message))
    raise OrderNotConfirmed


def cancel_order_item(
    http: httpx.Client, session: Session, ordered_item: OrderedItem
) -> None:
    """Cancels one item of an order.

    Raises `FeedrError` when Feedr does not confirm that the item is cancelled.
    """
    data = _call_graphql(
        http,
        session,
        "CancelOrderItem",
        _CANCEL_ORDER_ITEM_MUTATION,
        {"id": ordered_item.order_item_id},
    )
    try:
        cancelled_id = data["deleteCCOrderItem"]["id"]
    except (KeyError, TypeError) as error:
        raise _unreadable_response() from error
    # Feedr returns the id of the item that Feedr cancelled. In the browser
    # recording, the id was the id that the request named.
    if cancelled_id != ordered_item.order_item_id:
        raise _unreadable_response()


def _read_order_confirmation(
    http: httpx.Client, session: Session, continuation_uri: str | None
) -> OrderConfirmation | None:
    """Reads Feedr's confirmation of an order that Feedr has placed: what the
    order cost, and Feedr's ids for the items of the order.

    Returns None when fuelr cannot read the confirmation.
    """
    # Feedr has placed the order. A failure to read the confirmation must
    # therefore not look like a failure to place the order, so every failure
    # gives None, and `approve` still tells the user that the lunch is ordered.
    try:
        # Feedr gives no field for the id of the order. The id is in the
        # address of the confirmation page that Feedr sends with the status, e.g.
        # "/order/confirmation/cc?transactionId=12345a678b9".
        query = urllib.parse.urlsplit(continuation_uri or "").query
        (transaction_id,) = urllib.parse.parse_qs(query)["transactionId"]
        order = _call_graphql(
            http,
            session,
            "OrderConfirmation",
            _ORDER_CONFIRMATION_QUERY,
            {"transactionId": transaction_id},
        )["ccOrderByTransaction"]
        # Feedr gives the amounts of an order in pounds.
        paid_by_credit_pence = round(order["subsidyCreditsUsed"] * 100)
        order_item_ids = [
            item["id"] for vendor in order["itemsByVendor"] for item in vendor["items"]
        ]
        if not all(type(order_item_id) is int for order_item_id in order_item_ids):
            return None
        return OrderConfirmation(
            cost=OrderCost(
                paid_by_credit_pence=paid_by_credit_pence,
                paid_by_user_pence=round(order["subtotal"] * 100)
                - paid_by_credit_pence,
            ),
            order_item_ids=order_item_ids,
        )
    except FeedrError, httpx.HTTPError, KeyError, TypeError, ValueError:
        return None


def _find_error_message(detail: object) -> str | None:
    """Finds the error message in the `detail` of an order that Feedr did not place.

    `detail` is the `detail` that Feedr returns with the status of the order.
    Returns None when the `detail` holds no error message.
    """
    # Feedr's web app shows the `errorMessage` of the `detail` to the user. The
    # web app reads the `errorMessage` from a `detail` that is an object, and
    # from a `detail` that is the text of a JSON object.
    error = detail
    if isinstance(detail, str):
        try:
            error = json.loads(detail)
        except ValueError:
            error = None
    if isinstance(error, dict) and error.get("errorMessage"):
        return str(error["errorMessage"])
    # Without an `errorMessage`, the text of the `detail` is the only error
    # message that Feedr returns for the order.
    if isinstance(detail, str) and detail:
        return detail
    return None


def _find_meal_service(data: dict) -> dict | None:
    """Finds the lunch service of one day in a response from Feedr.

    Returns None when Feedr has no lunch service for the day.
    """
    return (data["me"]["ccMenu"] or {}).get("mealServiceData")


def _to_menu_item(item: dict, vendor: dict) -> MenuItem:
    quantity_remaining = item["quantityRemaining"]
    return MenuItem(
        core_id=item["liveMenuItem"]["_id"],
        category=_read_item_category(item),
        name=_read_name(item["liveMenuItem"]["name"]),
        short_description=item["liveMenuItem"]["shortDescription"],
        vendor_name=_read_name(vendor["companyName"]),
        price_pence=item["liveVariation"]["priceCustomerFacing"],
        allergens=_to_allergens(item["liveMenuItem"]["allergens"]),
        dietary_labels=frozenset(item["liveMenuItem"]["dietaries"] or []),
        has_option_groups=bool(item["liveMenuItem"]["options"]),
        # Feedr makes the user choose from an option group when the option
        # group has a minimum quantity of 1 or more.
        needs_option_choice=any(
            (option["minQty"] or 0) >= 1
            for option in item["liveMenuItem"]["options"] or []
        ),
        # An item for which Feedr gives no quantity is treated as in stock,
        # because the browser recording does not show what Feedr sends for a
        # vendor that sets no limit.
        is_sold_out=quantity_remaining is not None and quantity_remaining <= 0,
        variation_id=item["liveVariation"]["_id"],
        submenu_id=item["submenuId"],
        vendor_location_id=item["vendorLocationId"],
        currency=vendor["currency"],
        vendor_id=vendor["id"],
    )


def _read_item_category(item: dict) -> ItemCategory:
    """Reads the category of a menu item: the `type` of the item's variations with
    the `varType` "cc".
    """
    # The variations of an item with the `varType` "cc", as in `ccMenu`, give the
    # category of the item as their `type`. In the browser recordings, the `type`
    # of the variation with the `varType` "cc" was the category of the list that
    # Feedr gave the item in, for all 880 listings of an item. An item can have
    # more than one variation with the `varType` "cc": 6 of the 24 items on one
    # menu had two, and the two had the same `type` each time. An item can also
    # have a variation with the `varType` "gm", which has no `type`.
    #
    # An item whose variations with the `varType` "cc" give no `type`, two
    # different `type`s, or a `type` that is not a category raises ValueError,
    # and the caller reports a response that fuelr cannot read. fuelr cannot tell
    # whether such an item is a main, a side, or a drink, and the menu request
    # asks only for items of the three categories.
    (category,) = {
        variation["type"]
        for variation in item["liveMenuItem"]["variations"]
        if variation["varType"] == "cc"
    }
    return ItemCategory(category)


def _read_name(name: object) -> str:
    """Reads a name that Feedr gives, e.g. the name of a menu item, without the
    spaces before and after the name.

    Some names that Feedr gives end with a space, e.g. "Still Water ". fuelr
    prints the option choices of an item that fuelr cancelled in brackets after
    the name of the item, and a space at the end of the name would put two
    spaces before the brackets. fuelr also compares the names of the option
    choices of a lunch with the names that Feedr gives for the option choices
    of an ordered item, and a space at the end of only one of two names would
    make the two names differ.
    """
    # A name that is not text makes the response unreadable, and each caller
    # reports a TypeError as a response that fuelr cannot read.
    if not isinstance(name, str):
        raise TypeError(name)
    return name.strip()


def _to_allergens(declared_allergens: list[str] | None) -> frozenset[str] | None:
    """Reads the allergens that a vendor declares for an item or for a choice.

    Returns None when the vendor entered nothing.
    """
    # A vendor that declares no allergens enters ["none"]. An empty list means
    # that the vendor entered nothing.
    if not declared_allergens:
        return None
    return frozenset(declared_allergens) - {"none"}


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
        message = str(errors[0].get("message") or "no details given")
        if any(
            (error.get("extensions") or {}).get("code") == "UNAUTHENTICATED"
            for error in errors
        ):
            raise SignInRequired(message)
        raise RequestRefused(_describe_error_returned_by_feedr(message))
    if response.status_code != 200 or payload is None:
        raise RequestFailed(
            f"Feedr did not accept the request (HTTP {response.status_code})."
        )
    return payload.get("data") or {}


def _describe_error_returned_by_feedr(message: str) -> str:
    """Describes an error message that Feedr returned in a sentence, e.g. "Feedr
    returned an error: Ordering has closed."

    Ends the sentence with a full stop when Feedr's message ends without one,
    because fuelr can print another sentence after the sentence, e.g. "Try
    again in a minute."
    """
    if not message.endswith((".", "!", "?")):
        message += "."
    return f"Feedr returned an error: {message}"


def _json(response: httpx.Response) -> dict | None:
    try:
        payload = response.json()
    except ValueError:
        return None
    return payload if isinstance(payload, dict) else None
