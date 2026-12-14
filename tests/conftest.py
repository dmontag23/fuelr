"""Fake versions of Cognito, Feedr, OpenAI, and the Keychain for the tests.

The tests use these fake versions in place of the real services to ensure no
test uses the network or the real Keychain.

The JSON files in fixtures/ have the shapes of real responses, with every
token, name, and id replaced by a made-up value. The shapes of the responses
from Cognito and Feedr were taken from a browser recording. The shape of the
response from OpenAI was taken from OpenAI's API reference.
"""

import json
from collections.abc import Iterator
from pathlib import Path

import httpx
import keyring
import keyring.backend
import pytest

from fuelr import feedr, llm, store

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
        # The responses to the GraphQL operations `DeliverySlots` and `Menu`,
        # by the day that the request names. The menu in the fixtures has three
        # mains, no sides, and no drinks.
        self.delivery_slots = {MONDAY: (200, fixture("feedr_delivery_slots"))}
        self.menus = {MONDAY: (200, fixture("feedr_menu"))}
        # The responses to the GraphQL operation `OptionGroups`, by the id of
        # the item that the request names. No item in the fixtures has option
        # groups until a test calls `add_option_groups`.
        self.option_groups: dict[str, tuple[int, dict | str]] = {}
        self._number_of_menu_items = 3
        # The responses to the GraphQL operations `PlaceOrder`, `OrderProgress`,
        # and `OrderCost`. Feedr returns the status "in progress" for
        # `OrderProgress` until Feedr has placed the order, so `order_progress`
        # is a list. Each request gets the next response of the list, and the
        # last response is repeated.
        self.place_order = (200, fixture("feedr_place_order"))
        self.order_in_progress = (200, fixture("feedr_order_in_progress"))
        self.order_placed = (200, fixture("feedr_order_placed"))
        self.order_progress = [self.order_placed]
        self.order_cost = (200, fixture("feedr_order_cost"))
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
            elif sent["operationName"] == "DeliverySlots":
                status, body = self.delivery_slots[day]
            elif sent["operationName"] == "Menu":
                status, body = self.menus[day]
            elif sent["operationName"] == "OptionGroups":
                status, body = self.option_groups[sent["variables"]["itemId"]]
            elif sent["operationName"] == "PlaceOrder":
                status, body = self.place_order
            elif sent["operationName"] == "OrderProgress":
                status, body = self.order_progress[0]
                if len(self.order_progress) > 1:
                    del self.order_progress[0]
                if status == 200 and body["data"]["ccOrderProgress"]["status"] == (
                    "success"
                ):
                    self._record_order()
            else:
                assert sent["operationName"] == "OrderCost"
                status, body = self.order_cost
        else:
            raise AssertionError(f"unexpected request to {request.url}")
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)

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

    def _record_order(self) -> None:
        """Gives the day of the latest order an order, as Feedr does."""
        # Feedr names the day of an order without the milliseconds that Feedr
        # puts in the day of a menu, so compare the days up to the seconds.
        ordered_day = self.orders()[-1]["date"].removesuffix("Z")
        for lunch_day in self.user["upcomingCcMenus"]:
            if lunch_day["date"].startswith(ordered_day):
                lunch_day["lunch"]["orderedItems"]["orderPlaced"] = True

    @property
    def user(self) -> dict:
        """The user in the response to `LunchDays`, in Feedr's own shape."""
        return self.lunch_days[1]["data"]["me"]

    def meal_service(self, day: str = MONDAY) -> dict:
        """The lunch service of one day in the response to `Menu`."""
        return self.menus[day][1]["data"]["me"]["ccMenu"]["mealServiceData"]

    def menu_items(self, day: str = MONDAY, category: str = "mains") -> list[dict]:
        """The mains, the sides, or the drinks that Feedr lists for one day.

        `category` is "mains", "sides", or "drinks". The items are in Feedr's
        own shape.
        """
        vendor_menu = self.meal_service(day)["timeslots"][0]["vendorMenus"][0]
        return vendor_menu[category]["items"]

    def add_menu_item(
        self,
        category: str,
        name: str,
        price_pence: int,
        day: str = MONDAY,
        description: str = "",
    ) -> dict:
        """Adds an item to the mains, the sides, or the drinks of one day.

        The vendor declares no allergens for the item and puts no dietary
        labels on the item. Returns the item in Feedr's own shape, so that a
        test can change the item.
        """
        self._number_of_menu_items += 1
        number = self._number_of_menu_items
        item = {
            "id": f"menu-item-{number}",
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
            },
        }
        self.menu_items(day, category).append(item)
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
        slots = fixture("feedr_delivery_slots")
        service = slots["data"]["me"]["ccMenu"]["mealServiceData"]
        service["timeslots"][0]["startTime"] = delivery_start
        self.delivery_slots[day] = (200, slots)
        self.menus[day] = (200, fixture("feedr_menu"))


class FakeOpenAI:
    """Returns a response to each request that fuelr sends to OpenAI, and records
    each request.

    By default the model judges every side to be eaten on its own. A test adds
    the name of a side to `sides_not_eaten_on_their_own` to have the model judge
    the side to be eaten only with other food.

    A test puts (status, body) pairs in `responses` to send them in place of the
    model's answers, one for each request, in order. None in `responses` sends
    the model's answer. Once `responses` is used up, the model answers every
    request. A body that is a string is sent as text, anything else as JSON.
    """

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.sides_not_eaten_on_their_own: set[str] = set()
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
            status, body = 200, self.answer(self._judge_sides(request))
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)

    def sent(self) -> list[dict]:
        """The bodies of the requests that fuelr sent to OpenAI."""
        return [json.loads(request.content) for request in self.requests]

    def sides_sent(self) -> list[list[dict]]:
        """The sides in each request that fuelr sent to OpenAI."""
        return [json.loads(body["input"]) for body in self.sent()]

    @staticmethod
    def answer(text: str) -> dict:
        """A response from OpenAI in which the model's answer is `text`."""
        response = fixture("openai_response")
        (message,) = [item for item in response["output"] if item["type"] == "message"]
        message["content"][0]["text"] = text
        return response

    def _judge_sides(self, request: httpx.Request) -> str:
        """Writes the model's answer to a request from fuelr to judge sides."""
        sides = json.loads(json.loads(request.content)["input"])
        return json.dumps(
            {
                side["key"]: side["name"] not in self.sides_not_eaten_on_their_own
                for side in sides
            }
        )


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
