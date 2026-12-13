"""`fuelr login`, run end to end against fake Cognito, Feedr, and Keychain
dependencies.
"""

import json
import sqlite3

import pytest

from fuelr import cli

EMAIL = "alex@example.com"
PASSWORD = "correct horse battery staple"
SAVED_TOKEN = ("fuelr", "feedr-refresh-token")


@pytest.fixture
def login(monkeypatch, capsys, fake_feedr, keychain, db_path):
    """Runs `fuelr login` with typed-in credentials.

    Returns (exit code, stdout, stderr).
    """

    def run() -> tuple[int, str, str]:
        monkeypatch.setattr("builtins.input", lambda prompt="": EMAIL)
        monkeypatch.setattr("getpass.getpass", lambda prompt="": PASSWORD)
        code = cli.main(["login"])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return run


def users(db_path) -> list[tuple]:
    db = sqlite3.connect(db_path)
    try:
        return db.execute("SELECT * FROM users").fetchall()
    finally:
        db.close()


def test_login_signs_in_and_saves_the_session(login, fake_feedr, keychain, db_path):
    code, out, err = login()

    assert (code, out, err) == (0, "Signed in as Alex at Example Ltd.\n", "")
    assert keychain == {SAVED_TOKEN: "refresh-token-1"}
    assert users(db_path) == [("10001", "[]", None, None, None, None)]


def test_login_sends_the_requests_feedr_expects(login, fake_feedr):
    login()

    (sign_in,) = fake_feedr.sent("InitiateAuth")
    assert sign_in.headers["Content-Type"] == "application/x-amz-json-1.1"
    assert json.loads(sign_in.content) == {
        "AuthFlow": "USER_PASSWORD_AUTH",
        "ClientId": "5kva6s5oi7lma6342v6o9ql9il",
        "AuthParameters": {"USERNAME": EMAIL, "PASSWORD": PASSWORD},
    }

    (renewal,) = fake_feedr.sent("GetTokensFromRefreshToken")
    assert json.loads(renewal.content) == {
        "ClientId": "5kva6s5oi7lma6342v6o9ql9il",
        "RefreshToken": "refresh-token-1",
    }

    (read,) = fake_feedr.sent("graphql")
    # Feedr is called with the renewed tokens, as it will be called by every
    # later command.
    assert read.headers["Cookie"] == (
        "cognitoIdTokenProd=id-token-renewed; "
        "cognitoAccessTokenProd=access-token-renewed"
    )
    body = json.loads(read.content)
    assert body["operationName"] == "Me"
    assert "me { id firstName account { name } }" in body["query"]

    assert all(
        r.headers["User-Agent"].startswith("fuelr/") for r in fake_feedr.requests
    )


def test_login_saves_the_new_refresh_token_returned_by_a_renewal(
    login, fake_feedr, keychain
):
    fake_feedr.renewal[1]["AuthenticationResult"]["RefreshToken"] = "refresh-token-2"

    code, _, _ = login()

    assert code == 0
    assert keychain == {SAVED_TOKEN: "refresh-token-2"}


def test_login_never_saves_or_prints_the_password(login, keychain, db_path):
    _, out, err = login()

    assert PASSWORD not in out + err
    assert PASSWORD not in "".join(keychain.values())
    assert PASSWORD.encode() not in db_path.read_bytes()


def test_login_again_keeps_one_row_and_the_users_settings(login, keychain, db_path):
    login()
    db = sqlite3.connect(db_path)
    with db:
        db.execute(
            "UPDATE users SET foods_not_eaten = '[\"seafood\"]', kcal_target = 650"
        )
    db.close()

    code, _, _ = login()

    assert code == 0
    assert users(db_path) == [("10001", '["seafood"]', 650.0, None, None, None)]


def test_wrong_password_saves_nothing(login, fake_feedr, keychain, db_path):
    fake_feedr.sign_in = (
        400,
        {
            "__type": "NotAuthorizedException",
            "message": "Incorrect username or password.",
        },
    )

    code, out, err = login()

    assert (code, out) == (1, "")
    assert err == "Sign-in failed: Incorrect username or password.\n"
    assert keychain == {}
    assert not db_path.exists()


def test_extra_sign_in_step_is_reported(login, fake_feedr, keychain):
    fake_feedr.sign_in = (
        200,
        {
            "ChallengeName": "SOFTWARE_TOKEN_MFA",
            "ChallengeParameters": {},
            "Session": "s",
        },
    )

    code, _, err = login()

    assert code == 1
    assert err == (
        "Feedr asked for an extra sign-in step (SOFTWARE_TOKEN_MFA) "
        "that fuelr does not support.\n"
    )
    assert keychain == {}


def test_session_that_cannot_be_renewed_is_not_saved(
    login, fake_feedr, keychain, db_path
):
    fake_feedr.renewal = (
        400,
        {"__type": "NotAuthorizedException", "message": "Invalid Refresh Token"},
    )

    code, _, err = login()

    assert code == 1
    assert err == (
        "Feedr accepted your password but then refused the session "
        "(Invalid Refresh Token), so fuelr cannot stay signed in.\n"
    )
    assert keychain == {}
    assert not db_path.exists()


def test_session_that_feedr_does_not_recognise_is_not_saved(
    login, fake_feedr, keychain, db_path
):
    fake_feedr.graphql = (200, {"data": {"me": None}})

    code, _, err = login()

    assert code == 1
    assert err == (
        "Feedr accepted your password but then refused the session "
        "(Feedr returned no user for this session), so fuelr cannot stay signed in.\n"
    )
    assert keychain == {}
    assert not db_path.exists()


def test_unreadable_renewal_response_is_reported(login, fake_feedr, keychain):
    fake_feedr.renewal = (200, {})

    code, _, err = login()

    assert code == 1
    assert err == "fuelr could not read the response sent by Feedr's sign-in service.\n"
    assert keychain == {}


def test_feedr_blocking_the_request_is_reported_with_its_status(
    login, fake_feedr, keychain
):
    fake_feedr.graphql = (403, "<html><title>Just a moment...</title></html>")

    code, _, err = login()

    assert code == 1
    assert err == "Feedr did not accept the request (HTTP 403).\n"
    assert keychain == {}


def test_feedr_error_message_is_passed_on(login, fake_feedr, keychain):
    fake_feedr.graphql = (
        400,
        {"errors": [{"message": 'Cannot query field "firstName".'}]},
    )

    code, _, err = login()

    assert code == 1
    assert err == 'Feedr returned an error: Cannot query field "firstName".\n'
    assert keychain == {}


def test_no_network_is_reported(login, fake_feedr, keychain):
    fake_feedr.offline = True

    code, _, err = login()

    assert code == 1
    assert err == "Could not reach Feedr. Check your connection and try again.\n"
    assert keychain == {}
