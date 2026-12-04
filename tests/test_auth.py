"""Optional Steam sign-in: backend.steam (OpenID check), backend.auth (users, session) and the /api/auth routes."""

from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlparse

import pytest
import requests

from backend import steam
from backend.auth import get_profile
from backend.opendota import OpenDotaError

PUBLIC_URL = "http://localhost:5173"
RETURN_TO = f"{PUBLIC_URL}/api/auth/steam/callback"
STEAM_ID = 76561197960287930
ACCOUNT_ID = STEAM_ID - steam.STEAM_ID64_BASE


def steam_answer(**overrides: str) -> dict[str, str]:
    """Query parameters of a valid Steam callback, with overrides."""
    claimed = f"https://steamcommunity.com/openid/id/{STEAM_ID}"
    args = {
        "openid.ns": steam.OPENID_NS,
        "openid.mode": "id_res",
        "openid.op_endpoint": steam.STEAM_OPENID_URL,
        "openid.claimed_id": claimed,
        "openid.identity": claimed,
        "openid.return_to": RETURN_TO,
        "openid.response_nonce": "2026-12-04T12:00:00ZabcDEF",
        "openid.assoc_handle": "1234567890",
        "openid.signed": "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
        "openid.sig": "c2lnbmF0dXJl",
    }
    args.update(overrides)
    return args


def steam_reply(valid: bool = True) -> MagicMock:
    """A check_authentication answer from Steam."""
    response = MagicMock()
    response.text = f"ns:{steam.OPENID_NS}\nis_valid:{'true' if valid else 'false'}\n"
    response.raise_for_status.return_value = None
    return response


# --- backend.steam ---


def test_account_id_from_steam_id():
    """SteamID64 minus the base is the Dota account id."""
    assert steam.account_id(STEAM_ID) == 22202


def test_login_url_points_to_steam_with_return_to():
    """The login URL asks Steam to pick the identity and return to the callback."""
    url = steam.login_url(RETURN_TO, f"{PUBLIC_URL}/")
    parsed = urlparse(url)
    query = parse_qs(parsed.query)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == steam.STEAM_OPENID_URL
    assert query["openid.mode"] == ["checkid_setup"]
    assert query["openid.return_to"] == [RETURN_TO]
    assert query["openid.realm"] == [f"{PUBLIC_URL}/"]
    assert query["openid.claimed_id"] == [steam.IDENTIFIER_SELECT]


def test_verify_returns_steam_id_when_steam_confirms():
    """A confirmed answer gives the SteamID64; the check is sent back to Steam with mode check_authentication."""
    with patch("backend.steam.requests.post", return_value=steam_reply()) as mock_post:
        assert steam.verify(steam_answer(), RETURN_TO) == STEAM_ID
    sent = mock_post.call_args.kwargs["data"]
    assert mock_post.call_args.args[0] == steam.STEAM_OPENID_URL
    assert sent["openid.mode"] == "check_authentication"
    assert sent["openid.sig"] == "c2lnbmF0dXJl"


def test_verify_refuses_a_reused_answer():
    """The same nonce signs in only once."""
    with patch("backend.steam.requests.post", return_value=steam_reply()):
        steam.verify(steam_answer(), RETURN_TO)
        with pytest.raises(steam.SteamSignInError, match="already used"):
            steam.verify(steam_answer(), RETURN_TO)


def test_verify_refuses_when_steam_says_invalid():
    """Steam's is_valid:false is a failed sign-in."""
    with patch("backend.steam.requests.post", return_value=steam_reply(valid=False)):
        with pytest.raises(steam.SteamSignInError, match="did not confirm"):
            steam.verify(steam_answer(), RETURN_TO)


def test_verify_refuses_when_steam_is_unreachable():
    """A network error is a failed sign-in, not a crash."""
    with patch("backend.steam.requests.post", side_effect=requests.ConnectionError("down")):
        with pytest.raises(steam.SteamSignInError, match="could not be reached"):
            steam.verify(steam_answer(), RETURN_TO)


@pytest.mark.parametrize(
    "overrides, message",
    [
        ({"openid.mode": "cancel"}, "cancelled"),
        ({"openid.op_endpoint": "https://evil.example/openid/login"}, "does not come from Steam"),
        ({"openid.return_to": "https://evil.example/api/auth/steam/callback"}, "another site"),
        ({"openid.claimed_id": "https://evil.example/openid/id/76561197960287930"}, "no Steam account"),
        ({"openid.identity": "https://steamcommunity.com/openid/id/76561197960287931"}, "no Steam account"),
        ({"openid.response_nonce": ""}, "no nonce"),
    ],
)
def test_verify_refuses_bad_answers_without_asking_steam(overrides, message):
    """Answers that are not for this site or name no Steam account never reach Steam."""
    with patch("backend.steam.requests.post") as mock_post:
        with pytest.raises(steam.SteamSignInError, match=message):
            steam.verify(steam_answer(**overrides), RETURN_TO)
    mock_post.assert_not_called()


# --- backend.auth profile ---


def test_get_profile_reads_opendota_once_and_caches(app):
    """Name and avatar come from /players/{account_id} and are cached."""
    payload = {"profile": {"personaname": "Someone", "avatarmedium": "https://avatars.example/a.jpg"}}
    with app.app_context(), patch("backend.auth.get_json", return_value=payload) as mock_get:
        assert get_profile(STEAM_ID) == {"name": "Someone", "avatar": "https://avatars.example/a.jpg"}
        assert get_profile(STEAM_ID) == {"name": "Someone", "avatar": "https://avatars.example/a.jpg"}
    mock_get.assert_called_once()
    assert mock_get.call_args.args[0].endswith(f"/players/{ACCOUNT_ID}")


def test_get_profile_is_empty_when_opendota_fails(app):
    """No profile is not an error: name and avatar are None."""
    with app.app_context(), patch("backend.auth.get_json", side_effect=OpenDotaError(500, "HTTP_ERROR", "down")):
        assert get_profile(STEAM_ID) == {"name": None, "avatar": None}


# --- /api/auth routes ---


@pytest.fixture
def no_profile():
    """Users have no OpenDota profile (no request)."""
    with patch("backend.routes.auth.get_profile", return_value={"name": None, "avatar": None}) as mock_profile:
        yield mock_profile


def sign_in_with_steam(client) -> object:
    """Run the callback with a confirmed Steam answer."""
    with patch("backend.steam.requests.post", return_value=steam_reply()):
        return client.get("/api/auth/steam/callback", query_string=steam_answer())


def test_login_redirects_to_steam(client):
    """GET /api/auth/steam/login sends the browser to Steam with the app's callback."""
    response = client.get("/api/auth/steam/login")
    assert response.status_code == 302
    location = response.headers["Location"]
    assert location.startswith(steam.STEAM_OPENID_URL)
    assert parse_qs(urlparse(location).query)["openid.return_to"] == [RETURN_TO]


def test_me_signed_out(client):
    """Without a sign-in /api/auth/me says so (no error: sign-in is optional)."""
    response = client.get("/api/auth/me")
    assert response.status_code == 200
    assert response.get_json() == {"signed_in": False, "user": None}


def test_callback_signs_in_and_me_returns_the_user(client, no_profile):
    """A confirmed answer creates the user, redirects to the app and keeps the user signed in."""
    response = sign_in_with_steam(client)
    assert response.status_code == 302
    assert response.headers["Location"] == f"{PUBLIC_URL}/"

    me = client.get("/api/auth/me").get_json()
    assert me["signed_in"] is True
    assert me["user"]["steam_id"] == str(STEAM_ID)
    assert me["user"]["profile_url"] == f"https://www.opendota.com/players/{ACCOUNT_ID}"
    assert me["user"]["name"] is None
    no_profile.assert_called_with(STEAM_ID)


def test_second_sign_in_reuses_the_user(app, no_profile):
    """Signing in again with the same Steam account finds the same user."""
    first = app.test_client()
    sign_in_with_steam(first)
    first_id = first.get("/api/auth/me").get_json()["user"]["user_id"]

    second = app.test_client()
    with patch("backend.steam.requests.post", return_value=steam_reply()):
        second.get("/api/auth/steam/callback", query_string=steam_answer(**{"openid.response_nonce": "other-nonce"}))
    assert second.get("/api/auth/me").get_json()["user"]["user_id"] == first_id


def test_callback_failure_redirects_with_signin_failed(client):
    """A refused answer redirects to the app with ?signin=failed and signs nobody in."""
    with patch("backend.steam.requests.post", return_value=steam_reply(valid=False)):
        response = client.get("/api/auth/steam/callback", query_string=steam_answer())
    assert response.status_code == 302
    assert response.headers["Location"] == f"{PUBLIC_URL}/?signin=failed"
    assert client.get("/api/auth/me").get_json()["signed_in"] is False


def test_callback_database_error_redirects_with_signin_failed(client):
    """An unexpected error also ends on the app with ?signin=failed."""
    with (
        patch("backend.steam.requests.post", return_value=steam_reply()),
        patch("backend.routes.auth.sign_in", side_effect=RuntimeError("db down")),
    ):
        response = client.get("/api/auth/steam/callback", query_string=steam_answer())
    assert response.headers["Location"] == f"{PUBLIC_URL}/?signin=failed"


def test_logout_signs_out(client, no_profile):
    """POST /api/auth/logout forgets the user on this browser."""
    sign_in_with_steam(client)
    response = client.post("/api/auth/logout")
    assert response.status_code == 200
    assert response.get_json() == {"signed_in": False, "user": None}
    assert client.get("/api/auth/me").get_json()["signed_in"] is False


def test_session_cookie_is_http_only_and_lax(client, no_profile):
    """The session cookie cannot be read by scripts and is not sent on cross-site posts."""
    cookie = sign_in_with_steam(client).headers["Set-Cookie"]
    assert "HttpOnly" in cookie
    assert "SameSite=Lax" in cookie


def test_me_database_error_is_500(client):
    """A database error reading the user is FAILED_TO_READ_USER."""
    with patch("backend.routes.auth.current_user", side_effect=RuntimeError("db down")):
        response = client.get("/api/auth/me")
    assert response.status_code == 500
    assert response.get_json()["code"] == "FAILED_TO_READ_USER"


def test_https_site_refuses_the_dev_secret_key():
    """A site served over https must not start with the local "dev" SECRET_KEY."""
    from backend import create_app

    with pytest.raises(RuntimeError, match="SECRET_KEY"):
        create_app({"TESTING": True, "PUBLIC_URL": "https://example.com", "SECRET_KEY": "dev"})
    assert create_app({"TESTING": True, "PUBLIC_URL": "https://example.com", "SECRET_KEY": "x" * 32})
