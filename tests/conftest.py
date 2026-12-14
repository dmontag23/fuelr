"""Fake versions of Cognito, Feedr, and the Keychain for the tests.

The tests use these fake versions in place of the real services to ensure no
test uses the network or the real Keychain.

The JSON files in fixtures/ have the shapes of real responses, taken from a
browser recording, with every token, name, and id replaced by a made-up value.
"""

import json
from collections.abc import Iterator
from pathlib import Path

import httpx
import keyring
import keyring.backend
import pytest

from fuelr import feedr, store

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
        # The responses to the GraphQL operations `DeliverySlots` and `Mains`,
        # by the day that the request names.
        self.delivery_slots = {MONDAY: (200, fixture("feedr_delivery_slots"))}
        self.mains = {MONDAY: (200, fixture("feedr_mains"))}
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
            elif sent["operationName"] == "Mains":
                status, body = self.mains[day]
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
        """The lunch service of one day in the response to `Mains`."""
        return self.mains[day][1]["data"]["me"]["ccMenu"]["mealServiceData"]

    def menu_items(self, day: str = MONDAY) -> list[dict]:
        """The mains that Feedr lists for one day, in Feedr's own shape."""
        vendor_menu = self.meal_service(day)["timeslots"][0]["vendorMenus"][0]
        return vendor_menu["menuItems"]["items"]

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
        self.mains[day] = (200, fixture("feedr_mains"))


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
def fake_feedr(monkeypatch: pytest.MonkeyPatch) -> FakeFeedr:
    """Routes every request made by fuelr to a FakeFeedr instead of the network."""
    fake = FakeFeedr()
    real_client = httpx.Client
    monkeypatch.setattr(
        feedr.httpx,
        "Client",
        lambda **kwargs: real_client(transport=httpx.MockTransport(fake), **kwargs),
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
