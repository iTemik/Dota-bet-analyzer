"""Predictions belong to the browser that saved them (guest user), move to the Steam account on sign-in, and the
predictions saved before users existed go to OWNER_STEAM_ID (shared while it is not set)."""

import sqlite3
from pathlib import Path
from unittest.mock import patch

import pytest

from tests.test_auth import STEAM_ID, steam_answer, steam_reply
from tests.test_predictions import (  # noqa: F401
    post_prediction,
    prediction_body,
    snapshots,
)


def user_db(app) -> sqlite3.Connection:
    """Direct connection to the test predictions.sqlite."""
    return sqlite3.connect(Path(app.instance_path) / "predictions.sqlite")


def sign_in(client, nonce: str = "nonce-1"):
    """Sign this client in with the test Steam account (profile lookup mocked)."""
    with (
        patch("backend.steam.requests.post", return_value=steam_reply()),
        patch("backend.routes.auth.get_profile", return_value={"name": None, "avatar": None}),
    ):
        return client.get("/api/auth/steam/callback", query_string=steam_answer(**{"openid.response_nonce": nonce}))


def ids(client) -> list[int]:
    """Prediction ids this client sees in the list."""
    return [p["prediction_id"] for p in client.get("/api/predictions").get_json()]


def test_first_save_creates_a_guest_user(app, client, snapshots):  # noqa: F811
    """Saving without a sign-in creates a guest user (no SteamID) that owns the prediction."""
    prediction_id = post_prediction(client, prediction_body(snapshots)).get_json()["prediction_id"]
    with user_db(app) as db:
        users = db.execute("SELECT user_id, steam_id FROM users").fetchall()
        owner = db.execute("SELECT user_id FROM predictions WHERE prediction_id = ?", (prediction_id,)).fetchone()
    assert len(users) == 1 and users[0][1] is None
    assert owner[0] == users[0][0]
    # A guest is not signed in
    assert client.get("/api/auth/me").get_json()["signed_in"] is False


def test_second_save_reuses_the_guest(app, client, snapshots):  # noqa: F811
    """The same browser keeps one guest user."""
    post_prediction(client, prediction_body(snapshots))
    post_prediction(client, prediction_body(snapshots))
    with user_db(app) as db:
        assert db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 1
    assert len(ids(client)) == 2


def test_other_browser_sees_nothing_and_gets_404(app, client, snapshots):  # noqa: F811
    """Another browser cannot list, read, edit, review, delete or see head-to-head of the prediction."""
    prediction_id = post_prediction(client, prediction_body(snapshots)).get_json()["prediction_id"]
    other = app.test_client()

    assert ids(other) == []
    assert other.get(f"/api/predictions/{prediction_id}").status_code == 404
    assert other.get(f"/api/predictions/{prediction_id}/head-to-head").status_code == 404
    decision = {"team1_odds": 1.9, "team2_odds": 1.9, "best_of": 3, "bet_team": 1, "stake": 10, "comment": ""}
    assert other.put(f"/api/predictions/{prediction_id}", json=decision).status_code == 404
    review = {"team1_maps_won": 2, "team2_maps_won": 0}
    assert other.patch(f"/api/predictions/{prediction_id}", json=review).status_code == 404
    assert other.delete(f"/api/predictions/{prediction_id}").status_code == 404
    # Still there for its own browser
    assert ids(client) == [prediction_id]


def test_sign_in_moves_guest_predictions_to_the_steam_account(app, client, snapshots):  # noqa: F811
    """After a Steam sign-in, the guest's predictions belong to the Steam user and show on another device."""
    prediction_id = post_prediction(client, prediction_body(snapshots)).get_json()["prediction_id"]
    sign_in(client)
    with user_db(app) as db:
        users = db.execute("SELECT user_id, steam_id FROM users").fetchall()
    assert [steam_id for _, steam_id in users] == [STEAM_ID]  # the guest is gone

    other_device = app.test_client()
    sign_in(other_device, nonce="nonce-2")
    assert ids(other_device) == [prediction_id]
    assert ids(client) == [prediction_id]


def test_signed_in_user_saves_to_the_steam_account(app, client, snapshots):  # noqa: F811
    """A signed-in browser saves to its Steam user, without a guest."""
    sign_in(client)
    # No clock patch here: the session cookie is signed with the real time
    assert client.post("/api/predictions", json=prediction_body(snapshots)).status_code == 201
    with user_db(app) as db:
        assert db.execute("SELECT COUNT(*) FROM users WHERE steam_id IS NULL").fetchone()[0] == 0


def add_old_prediction(app, snapshots) -> int:  # noqa: F811
    """A prediction saved before users existed (user_id NULL)."""
    with user_db(app) as db:
        cursor = db.execute(
            "INSERT INTO predictions (created_at, team1_snapshot_id, team2_snapshot_id, team1_odds, team2_odds) "
            "VALUES (1, ?, ?, 1.5, 2.5)",
            snapshots,
        )
        return int(cursor.lastrowid or 0)


def test_old_predictions_stay_shared_without_owner(app, client, snapshots):  # noqa: F811
    """Without OWNER_STEAM_ID (a local install) old predictions stay visible and editable for every browser."""
    old_id = add_old_prediction(app, snapshots)
    own_id = post_prediction(client, prediction_body(snapshots)).get_json()["prediction_id"]

    assert sorted(ids(client)) == sorted([old_id, own_id])
    assert ids(app.test_client()) == [old_id]


def test_owner_takes_old_predictions_on_sign_in(app, client, snapshots):  # noqa: F811
    """With OWNER_STEAM_ID set, old predictions are hidden until that Steam account signs in, then they are its own."""
    app.config["OWNER_STEAM_ID"] = str(STEAM_ID)
    old_id = add_old_prediction(app, snapshots)

    assert ids(client) == []
    sign_in(client)
    assert ids(client) == [old_id]
    with user_db(app) as db:
        assert db.execute("SELECT user_id FROM predictions WHERE prediction_id = ?", (old_id,)).fetchone()[0]


def test_other_account_does_not_take_old_predictions(app, client, snapshots):  # noqa: F811
    """Another Steam account signing in does not get the old predictions."""
    app.config["OWNER_STEAM_ID"] = "76561197960000001"
    add_old_prediction(app, snapshots)
    sign_in(client)
    assert ids(client) == []


@pytest.mark.parametrize("status", ["pending", "settled"])
def test_status_filter_keeps_the_owner_filter(app, client, snapshots, status):  # noqa: F811
    """?status= lists only this browser's predictions too."""
    post_prediction(client, prediction_body(snapshots))
    other = app.test_client()
    assert other.get("/api/predictions", query_string={"status": status}).get_json() == []
