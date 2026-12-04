"""Users' own OpenDota API keys: encryption, when requests use a key, masking, the key routes and the task."""

import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
import requests

from backend import key_vault, opendota
from backend.opendota import (
    OPENDOTA_LIMITER,
    OpenDotaError,
    get_json,
    opendota_get,
    use_api_key,
)
from tests.test_auth import steam_answer, steam_reply

KEY = "11111111-2222-3333-4444-555566667777"


def _response(payload=None, status: int = 200, text: str = "") -> MagicMock:
    resp = MagicMock()
    resp.status_code = status
    resp.text = text
    resp.json.return_value = payload if payload is not None else {}
    resp.headers = {}
    return resp


def use_up_free_budget(fake_redis) -> None:
    """Count today's free requests as the whole daily budget."""
    day = datetime.now(UTC).strftime("%Y-%m-%d")
    fake_redis.set(f"ratelimit:opendota:day:{day}", OPENDOTA_LIMITER.daily_limit)


def sent_key(mock_get: MagicMock, call: int = -1):
    """The api_key query parameter of a requests.get call, or None."""
    return (mock_get.call_args_list[call].kwargs.get("params") or {}).get("api_key")


# --- key_vault ---


def test_encrypt_decrypt_round_trip():
    """A stored key is not the key itself, and decrypts back."""
    token = key_vault.encrypt(KEY)
    assert KEY not in token
    assert key_vault.decrypt(token) == KEY


def test_decrypt_of_a_foreign_token_is_none():
    """A token from another SECRET_KEY (or garbage) gives None instead of failing."""
    assert key_vault.decrypt("not-a-token") is None


def test_hint_shows_the_last_four_characters():
    assert key_vault.hint(KEY) == "…7777"


# --- when requests use a key ---


def test_no_key_while_free_budget_is_left(fake_redis, no_rate_limit_wait):
    """With free budget left, requests go keyless through the shared limiter even when the user has a key."""
    with use_api_key(KEY), patch("backend.opendota.requests.get", return_value=_response()) as mock_get:
        opendota_get("/heroes")
    assert sent_key(mock_get) is None
    no_rate_limit_wait.assert_called_once()


def test_user_key_once_free_budget_is_used_up(fake_redis, no_rate_limit_wait):
    """With today's free budget used up, user requests carry the user's key and skip the free limiter."""
    use_up_free_budget(fake_redis)
    with use_api_key(KEY), patch("backend.opendota.requests.get", return_value=_response()) as mock_get:
        opendota_get("/heroes", params={"x": 1})
    assert sent_key(mock_get) == KEY
    assert mock_get.call_args.kwargs["params"]["x"] == 1
    no_rate_limit_wait.assert_not_called()


def test_switches_to_the_key_on_opendota_daily_limit(fake_redis):
    """OpenDota's own daily-limit 429 makes the request go again at once with the key."""
    answers = [_response(status=429, text='{"error":"daily api limit exceeded"}'), _response({"ok": 1})]
    with use_api_key(KEY), patch("backend.opendota.requests.get", side_effect=answers) as mock_get:
        assert get_json("/heroes") == {"ok": 1}
    assert sent_key(mock_get, 0) is None
    assert sent_key(mock_get, 1) == KEY


def test_daily_limit_without_a_key_still_fails(fake_redis):
    """Without any key the daily-limit 429 stays an error (not repeated)."""
    with patch("backend.opendota.requests.get", return_value=_response(status=429, text="daily api limit")) as m:
        with pytest.raises(OpenDotaError) as exc:
            get_json("/heroes")
    assert exc.value.code == "DAILY_LIMIT"
    assert m.call_count == 1


def test_background_requests_never_use_a_key(fake_redis, no_rate_limit_wait):
    """Cache jobs never spend a user's key: they stay on the free limiter (which stops them at the budget)."""
    use_up_free_budget(fake_redis)
    with use_api_key(KEY), patch("backend.opendota.requests.get", return_value=_response()) as mock_get:
        opendota_get("/heroes", background=True)
    assert sent_key(mock_get) is None
    no_rate_limit_wait.assert_called_once_with(background=True, on_wait=None)


def test_site_key_when_the_user_has_none(fake_redis):
    """OPENDOTA_API_KEY is used for users without an own key."""
    use_up_free_budget(fake_redis)
    with (
        patch.object(opendota.Config, "OPENDOTA_API_KEY", "site-key-1234"),
        patch("backend.opendota.requests.get", return_value=_response()) as mock_get,
    ):
        opendota_get("/heroes")
    assert sent_key(mock_get) == "site-key-1234"


def test_key_is_masked_in_errors(fake_redis):
    """A network error quoting the URL never shows the key."""
    use_up_free_budget(fake_redis)
    error = requests.ConnectionError(f"Max retries exceeded with url: /api/heroes?api_key={KEY}")
    with use_api_key(KEY), patch("backend.opendota.requests.get", side_effect=error):
        with pytest.raises(OpenDotaError) as exc:
            get_json("/heroes")
    assert KEY not in exc.value.message
    assert "api_key=***" in exc.value.message


# --- routes ---


def sign_in(client, nonce: str = "key-nonce"):
    """Sign in with the test Steam account (no OpenDota profile)."""
    with (
        patch("backend.steam.requests.post", return_value=steam_reply()),
        patch("backend.auth.get_json", side_effect=OpenDotaError(404, "HTTP_ERROR", "none")),
    ):
        client.get("/api/auth/steam/callback", query_string=steam_answer(**{"openid.response_nonce": nonce}))


def stored_key(app):
    with sqlite3.connect(Path(app.instance_path) / "predictions.sqlite") as db:
        return db.execute("SELECT opendota_key FROM users WHERE steam_id IS NOT NULL").fetchone()[0]


def put_key(client, key: str = KEY, check_error: Exception | None = None):
    with (
        patch("backend.routes.auth.get_json", side_effect=check_error, return_value={"patch": []}) as mock_check,
        patch("backend.auth.get_json", side_effect=OpenDotaError(404, "HTTP_ERROR", "none")),
    ):
        return client.put("/api/account/opendota-key", json={"key": key}), mock_check


def test_put_key_requires_a_steam_sign_in(client):
    response, mock_check = put_key(client)
    assert response.status_code == 401
    assert response.get_json()["code"] == "NOT_SIGNED_IN"
    mock_check.assert_not_called()


def test_put_key_checks_stores_encrypted_and_shows_only_a_hint(app, client):
    sign_in(client)
    response, mock_check = put_key(client)
    assert response.status_code == 200
    assert response.get_json()["user"]["opendota_key_hint"] == "…7777"
    assert KEY not in response.get_data(as_text=True)
    assert mock_check.call_args.kwargs["use_key"] is True
    token = stored_key(app)
    assert token and KEY not in token and key_vault.decrypt(token) == KEY


def test_put_key_rejected_by_opendota_is_422(app, client):
    sign_in(client)
    response, _ = put_key(client, check_error=OpenDotaError(401, "HTTP_ERROR", "HTTP 401 from API"))
    assert response.status_code == 422
    assert response.get_json()["code"] == "INVALID_OPENDOTA_KEY"
    assert stored_key(app) is None


def test_put_key_when_opendota_is_down_is_503(client):
    sign_in(client)
    response, _ = put_key(client, check_error=OpenDotaError(503, "NETWORK_ERROR", "down"))
    assert response.status_code == 503
    assert response.get_json()["code"] == "FAILED_TO_CHECK_OPENDOTA_KEY"


def test_put_key_too_short_is_422(client):
    sign_in(client)
    response, _ = put_key(client, key="short")
    assert response.status_code == 422


def test_put_key_database_error_is_500(client):
    sign_in(client)
    with patch("backend.routes.auth.save_opendota_key", side_effect=sqlite3.OperationalError("locked")):
        response, _ = put_key(client)
    assert response.status_code == 500
    assert response.get_json()["code"] == "FAILED_TO_STORE_OPENDOTA_KEY"


def test_delete_key(app, client):
    sign_in(client)
    put_key(client)
    with patch("backend.auth.get_json", side_effect=OpenDotaError(404, "HTTP_ERROR", "none")):
        response = client.delete("/api/account/opendota-key")
    assert response.status_code == 200
    assert response.get_json()["user"]["opendota_key_hint"] is None
    assert stored_key(app) is None


def test_delete_key_requires_a_steam_sign_in(client):
    assert client.delete("/api/account/opendota-key").status_code == 401


def test_delete_key_database_error_is_500(client):
    sign_in(client)
    with patch("backend.routes.auth.save_opendota_key", side_effect=sqlite3.OperationalError("locked")):
        response = client.delete("/api/account/opendota-key")
    assert response.status_code == 500


def test_requests_of_the_signed_in_user_carry_their_key(client):
    """Every request of a user with a key has it in place (here: the profile lookup of /api/auth/me)."""
    sign_in(client)
    put_key(client)
    seen = []

    def fake_get_json(*_args, **_kwargs):
        seen.append(opendota._api_key())
        return {"profile": {}}

    with patch("backend.auth.get_json", side_effect=fake_get_json):
        client.get("/api/auth/me")
    assert seen == [KEY]
    assert opendota._api_key() is None  # reset after the request


def test_player_statistics_task_gets_the_encrypted_key(client):
    """The task message carries the stored, encrypted key, never the plain one."""
    sign_in(client)
    put_key(client)
    with patch("backend.routes.statistics.start_task", return_value=("task_1", "c1")) as mock_start:
        client.get("/api/statistics/players", query_string={"account_id": [1, 2]})
    token = mock_start.call_args.kwargs["opendota_key"]
    assert token != KEY and key_vault.decrypt(token) == KEY


def test_player_statistics_task_without_sign_in_has_no_key(client):
    with patch("backend.routes.statistics.start_task", return_value=("task_1", "c1")) as mock_start:
        client.get("/api/statistics/players", query_string={"account_id": [1]})
    assert mock_start.call_args.kwargs["opendota_key"] is None


def test_task_runs_with_the_decrypted_key():
    """players_statistics_task decrypts the key and uses it while it runs."""
    from backend.tasks import players_statistics_task

    seen = []
    with patch("backend.tasks._players_statistics", side_effect=lambda *a: seen.append(opendota._api_key())):
        players_statistics_task.run("t1", [1], 20, opendota_key=key_vault.encrypt(KEY))
    assert seen == [KEY]
    assert opendota._api_key() is None
