"""Feedr: sign-in through Feedr's Amazon Cognito user pool and its GraphQL API.

Feedr has no public API. These are the requests made by its own web app,
taken from a browser recording.
"""

import json
from dataclasses import dataclass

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

_ME_QUERY = "query Me { me { id firstName account { name } } }"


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


def renew(http: httpx.Client, refresh_token: str) -> Session:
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
    http: httpx.Client, session: Session, operation: str, query: str
) -> dict:
    # Feedr's web app authenticates with these two cookies.
    response = http.post(
        GRAPHQL_URL,
        json={"operationName": operation, "query": query, "variables": {}},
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
