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


def fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


class FakeFeedr:
    """Answers the requests made by fuelr, and records them.

    Each response is a (status, body) pair that a test can replace. A body that
    is a string is sent as text, anything else as JSON.
    """

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.sign_in = (200, fixture("cognito_initiate_auth"))
        self.renewal = (200, fixture("cognito_renewed_tokens"))
        self.graphql = (200, fixture("feedr_me"))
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
            status, body = self.graphql
        else:
            raise AssertionError(f"unexpected request to {request.url}")
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)

    def sent(self, target: str) -> list[httpx.Request]:
        """The recorded requests for one Cognito operation, or "graphql"."""
        if target == "graphql":
            return [r for r in self.requests if str(r.url) == feedr.GRAPHQL_URL]
        return [
            r
            for r in self.requests
            if r.headers.get("X-Amz-Target", "").endswith(f".{target}")
        ]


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
