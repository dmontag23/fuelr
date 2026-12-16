"""Fake versions of Cognito, Feedr, OpenAI, and the Keychain for the tests.

The tests use these fake versions in place of the real services to ensure no
test uses the network or the real Keychain.

The JSON files in fixtures/ have the shapes of real responses, with every
token, name, and id replaced by a made-up value. The shapes of the responses
from Cognito and Feedr were taken from a browser recording. The shape of the
response from OpenAI was taken from OpenAI's API reference.
"""

import contextlib
import copy
import io
import json
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import httpx
import keyring
import keyring.backend
import pytest

from fuelr import cli, feedr, llm, store

FIXTURES = Path(__file__).parent / "fixtures"

# The lunch day in the fixtures, as Feedr names the day.
MONDAY = "2026-12-14T00:00:00.000Z"


def fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


class FakeFeedr:
    """Returns a response to each request made by fuelr, and records each request.

    Each response is a (status, body) pair that a test can replace. A body that
    is a string is sent as text, anything else as JSON.
    """

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.sign_in = (200, fixture("cognito_initiate_auth"))
        self.renewal = (200, fixture("cognito_renewed_tokens"))
        # The responses to the GraphQL operations `Me` and `LunchDays`.
        self.me = (200, fixture("feedr_me"))
        self.lunch_days = (200, fixture("feedr_lunch_days"))
        # By default each profile change updates the flags that the next
        # request for `LunchDays` reads. A test can give a different response
        # for a change that Feedr did not save.
        self.update_user_allergens: tuple[int, dict | str] | None = None
        self.update_user_dietary_preferences: tuple[int, dict | str] | None = None
        # The responses to the GraphQL operation `Menu`, by the day that the
        # request names. The menu in the fixtures has three mains, no sides, and
        # no drinks.
        self.menus = {MONDAY: (200, fixture("feedr_menu"))}
        # A test can change any of the fields of an item in the response to
        # `ItemDetails`, by Feedr's id for the menu item.
        self.item_details: dict[str, dict] = {}
        # The responses to the GraphQL operation `OptionGroups`, by the id of
        # the item that the request names. The menu lists an optional group
        # for the beef. The group offers no choices until a test calls
        # `add_option_groups`.
        beef = self.menu_items()[1]["liveMenuItem"]["_id"]
        self.option_groups: dict[str, tuple[int, dict | str]] = {
            beef: (200, {"data": {"vendor": {"liveMenuItem": {"options": []}}}})
        }
        self._number_of_menu_items = 3
        # The responses to the GraphQL operations `PlaceOrder`, `OrderProgress`,
        # and `OrderConfirmation`. Feedr returns the status "in progress" for
        # `OrderProgress` until Feedr has placed the order, so `order_progress`
        # is a list. Each request gets the next response of the list, and the
        # last response is repeated.
        self.place_order = (200, fixture("feedr_place_order"))
        self.order_in_progress = (200, fixture("feedr_order_in_progress"))
        self.order_placed = (200, fixture("feedr_order_placed"))
        self.order_progress = [self.order_placed]
        # None gives Feedr's confirmation of the latest order that Feedr placed:
        # what the order cost, with the credit of the day paying the price of
        # the order up to the credit, and the ids of the items of the order.
        self.order_confirmation: tuple[int, dict | str] | None = None
        self._confirmation_of_latest_order = fixture("feedr_order_confirmation")
        # The items that the user has ordered, by the day that the items are
        # for, in Feedr's own shape. An order that Feedr places adds its items,
        # and `CancelOrderItem` removes an item. The responses to `LunchDays`
        # and `Menu` give the items of each day.
        self.ordered_items: dict[str, list[dict]] = {}
        # The credit that each ordered item used, by Feedr's id for the item,
        # which cancelling the item gives back.
        self._credit_used_by_ordered_items: dict[int, int] = {}
        self._number_of_ordered_items = 0
        # The latest order that fuelr sent, until Feedr places the order.
        self._order_to_place: dict | None = None
        # The response to `CancelOrderItem`. None gives Feedr's response for an
        # item that Feedr cancels.
        self.cancel_order_item: tuple[int, dict | str] | None = None
        # The GraphQL operations whose requests get no response, as when the
        # connection drops after fuelr has sent the request.
        self.operations_without_response: set[str] = set()
        self.offline = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.offline:
            raise httpx.ConnectError("no network", request=request)
        if str(request.url) == feedr.COGNITO_URL:
            operation = request.headers["X-Amz-Target"].rsplit(".", 1)[-1]
            status, body = {
                "InitiateAuth": self.sign_in,
                "GetTokensFromRefreshToken": self.renewal,
            }[operation]
        elif str(request.url) == feedr.GRAPHQL_URL:
            sent = json.loads(request.content)
            if sent["operationName"] in self.operations_without_response:
                raise httpx.ReadTimeout("no response", request=request)
            day = sent["variables"].get("date")
            if sent["operationName"] == "Me":
                status, body = self.me
            elif sent["operationName"] == "LunchDays":
                status, body = self.lunch_days
                # A test can give the user a shape that Feedr would not send, to
                # check how fuelr reads the response, so the ordered items are
                # given only to the days of a user in Feedr's own shape.
                try:
                    lunch_days = list(self.user["upcomingCcMenus"])
                except KeyError, TypeError:
                    lunch_days = []
                for lunch_day in lunch_days:
                    try:
                        lunch_day["lunch"]["orderedItems"]["orderPlaced"] = bool(
                            self.ordered_items.get(lunch_day["date"])
                        )
                    except KeyError, TypeError:
                        continue
            elif sent["operationName"] == "UpdateUserAllergens":
                if self.update_user_allergens is not None:
                    status, body = self.update_user_allergens
                else:
                    flags = sent["variables"]["input"]
                    self.user["allergens"] = flags
                    status, body = 200, {"data": {"updateUserAllergens": flags}}
            elif sent["operationName"] == "UpdateUserDietaryPreferences":
                if self.update_user_dietary_preferences is not None:
                    status, body = self.update_user_dietary_preferences
                else:
                    flags = sent["variables"]["input"]
                    self.user["dietaryPreferences"] = flags
                    status, body = (
                        200,
                        {"data": {"updateUserDietaryPreferences": flags}},
                    )
            elif sent["operationName"] == "Menu":
                status, body = self.menus[day]
                # A test can give the day an error or no menu, so the ordered
                # items are given only to a menu in Feedr's own shape.
                with contextlib.suppress(KeyError, TypeError):
                    self.meal_service(day)["orderedItems"] = {
                        "items": copy.deepcopy(self.ordered_items.get(day, []))
                    }
            elif sent["operationName"] == "ItemDetails":
                status, body = 200, self._item_details_response(sent["variables"])
            elif sent["operationName"] == "OptionGroups":
                status, body = self.option_groups[sent["variables"]["itemId"]]
            elif sent["operationName"] == "PlaceOrder":
                status, body = self.place_order
                self._order_to_place = sent["variables"]["input"]
            elif sent["operationName"] == "OrderProgress":
                status, body = self.order_progress[0]
                if len(self.order_progress) > 1:
                    del self.order_progress[0]
                if status == 200 and body["data"]["ccOrderProgress"]["status"] == (
                    "success"
                ):
                    self.place_latest_order()
            elif sent["operationName"] == "CancelOrderItem":
                if self.cancel_order_item is not None:
                    status, body = self.cancel_order_item
                else:
                    status, body = self._cancel(sent["variables"]["id"])
            else:
                assert sent["operationName"] == "OrderConfirmation"
                if self.order_confirmation is not None:
                    status, body = self.order_confirmation
                else:
                    status, body = 200, self._confirmation_of_latest_order
        else:
            raise AssertionError(f"unexpected request to {request.url}")
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)

    def _item_details_response(self, variables: dict[str, str]) -> dict:
        """Gives each requested item the figures and option choices of the item."""
        vendors: dict[str, dict] = {}
        for alias, core_id in variables.items():
            vendor, separator, _ = alias.partition("_item_")
            if not separator:
                vendors[vendor] = {}
                continue
            # Read the choice names from the same groups that `OptionGroups`
            # returns. A test of `OptionGroups` can give an unreadable response.
            options = []
            if core_id in self.option_groups:
                status, body = self.option_groups[core_id]
                if status == 200 and isinstance(body, dict):
                    with contextlib.suppress(KeyError, TypeError):
                        groups = body["data"]["vendor"]["liveMenuItem"]["options"]
                        options = [
                            {
                                "items": [
                                    {"item": {"name": choice["item"]["name"]}}
                                    for choice in group["items"]
                                ]
                            }
                            for group in groups
                        ]
            vendors[vendor][alias] = {
                "description": "",
                "ingredients": "",
                "macros_kcal": 400,
                "macros_protein": 20,
                "macros_carbs": 35,
                "macros_fat": 20,
                "options": options,
            } | self.item_details.get(core_id, {})
        return {"data": vendors}

    def sent(self, operation: str) -> list[httpx.Request]:
        """The recorded requests for one Cognito or GraphQL operation."""
        return [
            r
            for r in self.requests
            if r.headers.get("X-Amz-Target", "").endswith(f".{operation}")
            or (
                str(r.url) == feedr.GRAPHQL_URL
                and json.loads(r.content)["operationName"] == operation
            )
        ]

    def orders(self) -> list[dict]:
        """The orders that fuelr asked Feedr to place, in Feedr's own shape."""
        return [
            json.loads(request.content)["variables"]["input"]
            for request in self.sent("PlaceOrder")
        ]

    def place_latest_order(self) -> None:
        """Places the latest order that fuelr sent, as Feedr does.

        The items of the order become ordered items of the day of the order, and
        the price of the order comes off the credit of the day. A test calls the
        method itself for an order that Feedr places without telling fuelr.
        """
        order = self._order_to_place
        if order is None:
            return
        self._order_to_place = None
        # Feedr names the day of an order without the milliseconds that Feedr
        # puts in the day of a menu, so compare the days up to the seconds.
        (day,) = [day for day in self.menus if day.startswith(order["date"][:19])]
        price_pence = 0
        credit_used_pence = 0
        ids_of_ordered_items = []
        for order_item in order["items"]:
            price_of_order_item_pence = self._price_of_order_item(day, order_item)
            price_pence += price_of_order_item_pence
            ordered_item = self._add_ordered_item(
                day,
                order_item["coreId"],
                order_item["quantity"],
                price_of_order_item_pence,
                self._names_of_option_choices(order_item),
            )
            credit_used_pence += self._credit_used_by_ordered_items[ordered_item["id"]]
            ids_of_ordered_items.append(ordered_item["id"])
        # Feedr gives the amounts of an order in pounds.
        self._confirmation_of_latest_order["data"]["ccOrderByTransaction"] = {
            "subsidyCreditsUsed": credit_used_pence / 100,
            "subtotal": price_pence / 100,
            "itemsByVendor": [
                {
                    "items": [
                        {"id": order_item_id} for order_item_id in ids_of_ordered_items
                    ]
                }
            ],
        }

    def order_on_website(
        self, item: dict, day: str = MONDAY, option_choice_names: tuple[str, ...] = ()
    ) -> dict:
        """Orders one of a menu item on Feedr's website, as the user can.

        The option choices are named by their names, e.g. ("Mashed potato",).
        Returns the ordered item in Feedr's own shape, so that a test can change
        the ordered item.
        """
        return self._add_ordered_item(
            day,
            item["liveMenuItem"]["_id"],
            1,
            item["liveVariation"]["priceCustomerFacing"],
            list(option_choice_names),
        )

    def cancel_on_website(
        self, day: str = MONDAY, *, item_id: int | None = None
    ) -> None:
        """Cancels one item or the whole order for a day on Feedr's website."""
        for ordered_item in list(self.ordered_items.get(day, [])):
            if item_id is None or ordered_item["id"] == item_id:
                self._cancel(ordered_item["id"])

    def _add_ordered_item(
        self,
        day: str,
        core_id: str,
        quantity: int,
        price_pence: int,
        option_choice_names: list[str],
    ) -> dict:
        """Adds an ordered item, as Feedr does for an order that Feedr places.

        The credit of the day pays the price of the item up to the credit.
        """
        self._number_of_ordered_items += 1
        credit_pence = round(self.meal_service(day)["availableSubsidy"] * 100)
        credit_used_pence = min(price_pence, credit_pence)
        (menu_item,) = [
            item
            for item in self.menu_items(day)
            if item["liveMenuItem"]["_id"] == core_id
        ]
        ordered_item = {
            "id": 7000000 + self._number_of_ordered_items,
            "name": menu_item["liveMenuItem"]["name"],
            "qty": quantity,
            # Feedr gives the amounts of an ordered item in pounds.
            "amountSubsidised": credit_used_pence / 100,
            "canCancel": True,
            "options": {"items": [{"name": name} for name in option_choice_names]},
            "liveMenuItem": {"coreLiveItem": {"_id": core_id}},
        }
        self.ordered_items.setdefault(day, []).append(ordered_item)
        self._credit_used_by_ordered_items[ordered_item["id"]] = credit_used_pence
        self._change_credit(day, -credit_used_pence)
        return ordered_item

    def _cancel(self, order_item_id: int) -> tuple[int, dict]:
        """Cancels one ordered item, as Feedr does, and gives Feedr's response."""
        for day, ordered_items in self.ordered_items.items():
            for ordered_item in ordered_items:
                if ordered_item["id"] == order_item_id:
                    ordered_items.remove(ordered_item)
                    self._change_credit(
                        day, self._credit_used_by_ordered_items.pop(order_item_id)
                    )
                    return 200, {"data": {"deleteCCOrderItem": {"id": order_item_id}}}
        return 200, {"errors": [{"message": "Order item not found"}]}

    def _change_credit(self, day: str, pence: int) -> None:
        service = self.meal_service(day)
        service["availableSubsidy"] = (
            round(service["availableSubsidy"] * 100) + pence
        ) / 100

    def _names_of_option_choices(self, order_item: dict) -> list[str]:
        """The names of the option choices of an item of an order, which Feedr
        lists with the ordered item.
        """
        names = []
        for option in order_item["options"]:
            _, response = self.option_groups[order_item["coreId"]]
            assert isinstance(response, dict)
            (choice,) = [
                choice
                for group in response["data"]["vendor"]["liveMenuItem"]["options"]
                if group["_id"] == option["optionCategoryId"]
                for choice in group["items"]
                if choice["_id"] == option["optionItemId"]
            ]
            names.append(choice["item"]["name"])
        return names

    def _price_of_order_item(self, day: str, order_item: dict) -> int:
        """The price of an item of an order: the menu item with the option
        choices, times the quantity.
        """
        (menu_item,) = [
            item
            for item in self.menu_items(day)
            if item["liveMenuItem"]["_id"] == order_item["coreId"]
        ]
        price_pence = menu_item["liveVariation"]["priceCustomerFacing"]
        for option in order_item["options"]:
            _, response = self.option_groups[order_item["coreId"]]
            assert isinstance(response, dict)
            (choice,) = [
                choice
                for group in response["data"]["vendor"]["liveMenuItem"]["options"]
                if group["_id"] == option["optionCategoryId"]
                for choice in group["items"]
                if choice["_id"] == option["optionItemId"]
            ]
            price_pence += choice["price"] or 0
        return price_pence * order_item["quantity"]

    @property
    def user(self) -> dict:
        """The user in the response to `LunchDays`, in Feedr's own shape."""
        return self.lunch_days[1]["data"]["me"]

    def meal_service(self, day: str = MONDAY) -> dict:
        """The lunch service of one day in the response to `Menu`."""
        return self.menus[day][1]["data"]["me"]["ccMenu"]["mealServiceData"]

    def menu_items(self, day: str = MONDAY) -> list[dict]:
        """The mains, the sides, and the drinks that Feedr lists for one day, in
        one list. The items are in Feedr's own shape.
        """
        vendor_menu = self.meal_service(day)["timeslots"][0]["vendorMenus"][0]
        return vendor_menu["menuItems"]["items"]

    def add_menu_item(
        self,
        category: str,
        name: str,
        price_pence: int,
        day: str = MONDAY,
        description: str = "",
    ) -> dict:
        """Adds a main, a side, or a drink to the end of the menu of one day.

        `category` is "main", "side", or "drink". The vendor declares no
        allergens for the item and puts no dietary labels on the item. Returns
        the item in Feedr's own shape, so that a test can change the item.
        """
        self._number_of_menu_items += 1
        number = self._number_of_menu_items
        item = {
            "submenuId": "50001",
            "vendorLocationId": "4001",
            "quantityRemaining": 120,
            "liveVariation": {
                "_id": f"64c0ffee00000000000002{number:02}",
                "priceCustomerFacing": price_pence,
            },
            "liveMenuItem": {
                "_id": f"64c0ffee00000000000001{number:02}",
                "name": name,
                "shortDescription": description,
                "isActive": True,
                "dietaries": [],
                "allergens": ["none"],
                "options": [],
                "variations": [
                    {"type": category, "varType": "cc"},
                    {"type": None, "varType": "gm"},
                ],
            },
        }
        self.menu_items(day).append(item)
        return item

    def add_option_groups(self, item: dict) -> list[dict]:
        """Gives an item the two option groups in the fixtures.

        "Served with" needs one choice and has three choices. "Add a sauce"
        can be left empty. Returns the option groups in Feedr's own shape, so
        that a test can change the option groups.
        """
        response = fixture("feedr_option_groups")
        option_groups = response["data"]["vendor"]["liveMenuItem"]["options"]
        # Feedr's menu gives the minimum quantity of each option group of an
        # item, and gives the choices only in the response to `OptionGroups`.
        item["liveMenuItem"]["options"] = [
            {"minQty": option_group["minQty"]} for option_group in option_groups
        ]
        self.option_groups[item["liveMenuItem"]["_id"]] = (200, response)
        return option_groups

    def add_lunch_day(self, day: str, delivery_start: str) -> None:
        """Adds an open lunch day that has the same menu as the fixtures."""
        self.user["upcomingCcMenus"].append(
            {
                "date": day,
                "lunch": {
                    "menuIsPublished": True,
                    "orderedItems": {"orderPlaced": False},
                },
            }
        )
        self.menus[day] = (200, fixture("feedr_menu"))
        self.meal_service(day)["timeslots"][0]["startTime"] = delivery_start


class FakeOpenAI:
    """Returns a response to each request that fuelr sends to OpenAI, and records
    each request.

    fuelr sends three kinds of request. The fake tells the kinds apart by the
    answer schema of the request:

    - To check a menu. By default the model judges every side to be eaten on its
      own. A test adds the name of a side to `sides_not_eaten_on_their_own` to
      have the model judge the side to be eaten only with other food.
    - To find what a message to `ask` is about. The model finds the
      days in `days_named`, which names each day as fuelr names the day to the
      model, e.g. "Monday 14 December 2026". A test sets `message_requests`
      for a message about the user's profile.
    - To answer a message to `ask` about one day. When the request offers
      items to open, the model first opens the items in `items_to_open`, which
      names each item by the item's name on the menu. The model then answers
      with `reply_about_day`, which names each item, option group, and choice
      by its name, e.g. {"included_items": [{"item": "Lemonade", "quantity":
      2}]} or {"included_items": [{"item": "Slow-cooked beef with mash",
      "quantity": 1, "option_groups": [{"group": "Served with", "choices":
      ["Roast vegetables"]}]}]}. A field that `reply_about_day` leaves out has
      the value for no change.

    A test puts (status, body) pairs in `responses` to send them in place of the
    model's answers, one for each request, in order. None in `responses` sends
    the model's answer. Once `responses` is used up, the model answers every
    request. A body that is a string is sent as text, anything else as JSON.
    """

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.sides_not_eaten_on_their_own: set[str] = set()
        self.excluded_names: set[str] = set()
        self.estimates: dict[str, dict] = {}
        self.days_named = ["Monday 14 December 2026"]
        self.message_requests: dict = {}
        self.items_to_open: list[str] = []
        self.reply_about_day: dict = {}
        self.responses: list[tuple[int, dict | str] | None] = []
        self.offline = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.offline:
            raise httpx.ConnectError("no network", request=request)
        response = self.responses.pop(0) if self.responses else None
        if response is not None:
            status, body = response
        else:
            status, body = 200, self.answer(self._write_answer(request))
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)

    def sent(self, kind: str | None = None) -> list[dict]:
        """The bodies of the requests that fuelr sent to OpenAI.

        `kind` is "check menu", "find day", or "reply about day". With no kind,
        the bodies of every request.
        """
        bodies = [json.loads(request.content) for request in self.requests]
        return [body for body in bodies if kind in (None, self._kind(body))]

    def inputs(self, kind: str) -> list:
        """The input that fuelr sent with each request of one kind, read from JSON."""
        return [json.loads(body["input"]) for body in self.sent(kind)]

    def sides_sent(self) -> list[list[dict]]:
        """The sides in each request that fuelr sent to judge sides."""
        return [
            [
                item
                for item in request["items"]
                if item["category"] == "side" and not item["is_choice"]
            ]
            for request in self.inputs("check menu")
        ]

    @staticmethod
    def answer(text: str) -> dict:
        """A response from OpenAI in which the model's answer is `text`."""
        response = fixture("openai_response")
        (message,) = [item for item in response["output"] if item["type"] == "message"]
        message["content"][0]["text"] = text
        return response

    @staticmethod
    def _kind(body: dict) -> str:
        properties = body["text"]["format"]["schema"]["properties"]
        if "days" in properties:
            return "find day"
        if "included_items" in properties:
            return "reply about day"
        return "check menu"

    @staticmethod
    def _name_by_keys(included_item: dict, keys_by_name: dict, given: dict) -> dict:
        """Names an included item, and its option groups and choices, by keys."""
        item_key = keys_by_name[included_item["item"]]
        named_by_keys = {"item": item_key, "quantity": included_item["quantity"]}
        if "option_groups" in included_item:
            (opened_item,) = [
                options for options in given["options"] if options["item"] == item_key
            ]
            option_groups = {
                option_group["name"]: option_group
                for option_group in opened_item["option_groups"]
            }
            named_by_keys["option_groups"] = [
                {
                    "group": option_groups[chosen["group"]]["key"],
                    "choices": [
                        choice["key"]
                        for name in chosen["choices"]
                        for choice in option_groups[chosen["group"]]["choices"]
                        if choice["name"] == name
                    ],
                }
                for chosen in included_item["option_groups"]
            ]
        return named_by_keys

    def _write_answer(self, request: httpx.Request) -> str:
        """Writes the model's answer to a request from fuelr."""
        body = json.loads(request.content)
        given = json.loads(body["input"])
        kind = self._kind(body)
        if kind == "find day":
            asks_about_day = self.message_requests.get("asks_about_day", True)
            return json.dumps(
                {
                    "asks_about_day": asks_about_day,
                    "days": [
                        day["key"]
                        for day in given["lunch_days"]
                        if asks_about_day and day["date"] in self.days_named
                    ],
                    "show_full_menu": False,
                    "show_profile": False,
                    "use_feedr_profile": False,
                    "foods_not_eaten": [],
                    "drinks_not_drunk": [],
                    "foods_eaten_again": [],
                    "drinks_drunk_again": [],
                    "goals": [],
                    "goals_to_remove": [],
                    **self.message_requests,
                }
            )
        if kind == "reply about day":
            keys_by_name = {item["name"]: item["key"] for item in given["menu"]}
            reply: dict = {
                "answer": "",
                "included_items": [],
                "left_out_items": [],
                "number_of_sides": None,
                "number_of_drinks": None,
                "forget_earlier_changes": False,
                "no_lunch": None,
                "goals": [],
                "goals_to_remove": [],
            }
            properties = body["text"]["format"]["schema"]["properties"]
            if "items_to_open" in properties:
                reply["items_to_open"] = [
                    keys_by_name[name] for name in self.items_to_open
                ]
                if reply["items_to_open"]:
                    return json.dumps(reply)
            reply |= self.reply_about_day
            reply["included_items"] = [
                self._name_by_keys(included_item, keys_by_name, given)
                for included_item in reply["included_items"]
            ]
            reply["left_out_items"] = [
                keys_by_name[name] for name in reply["left_out_items"]
            ]
            return json.dumps(reply)
        answers = {}
        properties = body["text"]["format"]["schema"]["properties"]
        for item in given["items"]:
            name = item["name"]
            fields = properties[item["key"]]["properties"]
            values = {
                "is_eaten_on_its_own": name not in self.sides_not_eaten_on_their_own,
                "contains_food_not_eaten": name in self.excluded_names,
                "is_drink_not_drunk": name in self.excluded_names,
                "kcal": 100,
                "protein_g": 5,
                "carbs_g": 11,
                "fat_g": 4,
                "protein_share": 20,
                "carbs_share": 44,
                "fat_share": 36,
                **self.estimates.get(name, {}),
            }
            answers[item["key"]] = {key: values[key] for key in fields}
        return json.dumps(answers)


class Terminal(io.StringIO):
    """What the user types into a terminal, as `sys.stdin`.

    `on_answer` runs when fuelr reads the answer, e.g. to change the menu while
    the user thinks about the question.
    """

    def __init__(self, text: str, on_answer: Callable[[], object] = lambda: None):
        super().__init__(text)
        self.on_answer = on_answer

    def isatty(self) -> bool:
        return True

    def readline(self, size: int = -1, /) -> str:
        self.on_answer()
        return super().readline(size)


class MemoryKeyring(keyring.backend.KeyringBackend):
    priority = 1

    def __init__(self) -> None:
        super().__init__()
        self.items: dict[tuple[str, str], str] = {}

    def get_password(self, service: str, username: str) -> str | None:
        return self.items.get((service, username))

    def set_password(self, service: str, username: str, password: str) -> None:
        self.items[(service, username)] = password

    def delete_password(self, service: str, username: str) -> None:
        del self.items[(service, username)]


@pytest.fixture
def fake_openai() -> FakeOpenAI:
    return FakeOpenAI()


@pytest.fixture
def fake_feedr(monkeypatch: pytest.MonkeyPatch, fake_openai: FakeOpenAI) -> FakeFeedr:
    """Routes every request made by fuelr to the fakes instead of the network.

    A request to OpenAI goes to the FakeOpenAI. Every other request goes to the
    FakeFeedr.
    """
    fake = FakeFeedr()

    def send_to_fake(request: httpx.Request) -> httpx.Response:
        if str(request.url) == llm.RESPONSES_URL:
            return fake_openai(request)
        return fake(request)

    real_client = httpx.Client
    monkeypatch.setattr(
        feedr.httpx,
        "Client",
        lambda **kwargs: real_client(
            transport=httpx.MockTransport(send_to_fake), **kwargs
        ),
    )
    # fuelr waits a second before each time fuelr asks Feedr whether an order
    # is placed. FakeFeedr returns each response at once, so the tests do not
    # wait.
    monkeypatch.setattr(feedr.time, "sleep", lambda seconds: None)
    return fake


@pytest.fixture
def type_into_terminal(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """Makes fuelr read from a terminal into which the user types `text`, e.g.
    "y\\n" for a yes to a question that fuelr asks.

    `on_answer` runs when fuelr reads each answer.
    """

    def type_text(text: str, on_answer: Callable[[], object] = lambda: None) -> None:
        monkeypatch.setattr(sys, "stdin", Terminal(text, on_answer))

    return type_text


@pytest.fixture
def keychain() -> Iterator[dict[tuple[str, str], str]]:
    """An empty in-memory Keychain. The test receives its contents."""
    previous = keyring.get_keyring()
    memory = MemoryKeyring()
    keyring.set_keyring(memory)
    yield memory.items
    keyring.set_keyring(previous)


@pytest.fixture
def db_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Points fuelr's database at a temporary file that does not exist yet."""
    path = tmp_path / "data" / "fuelr.db"
    monkeypatch.setattr(store, "DB_PATH", path)
    return path


@pytest.fixture
def fuelr(capsys, fake_feedr, keychain, db_path) -> Callable[..., tuple[int, str, str]]:
    """Runs a command for a signed-in user and captures the exit code and output."""
    keychain[("fuelr", "feedr-refresh-token")] = "refresh-token-1"
    keychain[("fuelr", "openai-api-key")] = "sk-made-up-key"

    def run(*arguments: str) -> tuple[int, str, str]:
        code = cli.main(list(arguments))
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return run
