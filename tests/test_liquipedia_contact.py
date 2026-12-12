"""Tests for the Liquipedia contact (backend.liquipedia_contact) and /api/settings/liquipedia-contact."""

import sqlite3
from unittest.mock import patch

import pytest

from backend.auth import SESSION_USER_KEY
from backend.liquipedia_contact import (
    CONTACT_FILE,
    contact_status,
    save_email,
    saved_email,
)

URL = "/api/settings/liquipedia-contact"
OWNER = 76561198000000001
OTHER = 76561198000000002


@pytest.fixture(autouse=True)
def no_env_contact():
    """The env var is unset unless a test sets it."""
    with patch("backend.liquipedia_contact.Config.LIQUIPEDIA_CONTACT", ""):
        yield


def add_steam_user(app, steam_id: int, created_at: int) -> int:
    db = sqlite3.connect(f"{app.instance_path}/predictions.sqlite")
    cursor = db.execute("INSERT INTO users (steam_id, created_at) VALUES (?, ?)", (steam_id, created_at))
    db.commit()
    db.close()
    return int(cursor.lastrowid or 0)


def sign_in_as(client, user_id: int) -> None:
    with client.session_transaction() as session:
        session[SESSION_USER_KEY] = user_id


def test_sources_in_order(app):
    with app.app_context():
        assert contact_status() == {"source": "none", "contact": None}

        add_steam_user(app, OTHER, 200)
        add_steam_user(app, OWNER, 300)
        # The first Steam account that signed in, while no owner is set
        steam = {"source": "steam", "contact": f"https://steamcommunity.com/profiles/{OTHER}"}
        assert contact_status() == steam
        app.config["OWNER_STEAM_ID"] = str(OWNER)
        assert contact_status()["contact"] == f"https://steamcommunity.com/profiles/{OWNER}"

        save_email("me@example.com")
        assert contact_status() == {"source": "email", "contact": "me@example.com"}

        with patch("backend.liquipedia_contact.Config.LIQUIPEDIA_CONTACT", "env@example.com"):
            assert contact_status() == {"source": "env", "contact": "env@example.com"}

        save_email(None)
        save_email(None)  # removing twice is fine
        assert saved_email() is None


def test_get_without_contact(client):
    response = client.get(URL)
    assert response.status_code == 200
    assert response.get_json() == {"source": "none", "contact": None, "editable": True}


def test_put_saves_email_and_delete_removes_it(client, app):
    response = client.put(URL, json={"email": "me@example.com"})
    assert response.status_code == 200
    assert response.get_json() == {"source": "email", "contact": "me@example.com", "editable": True}
    with open(f"{app.instance_path}/{CONTACT_FILE}", encoding="utf-8") as f:
        assert f.read() == "me@example.com"

    response = client.delete(URL)
    assert response.status_code == 200
    assert response.get_json()["source"] == "none"


@pytest.mark.parametrize("email", ["not-an-email", "a@b", "me@example.com; x", ""])
def test_put_rejects_invalid_email(client, email):
    response = client.put(URL, json={"email": email})
    assert response.status_code == 422


def test_env_contact_is_not_editable(client):
    with patch("backend.liquipedia_contact.Config.LIQUIPEDIA_CONTACT", "env@example.com"):
        assert client.get(URL).get_json() == {"source": "env", "contact": "env@example.com", "editable": False}
        response = client.put(URL, json={"email": "me@example.com"})
    assert response.status_code == 403
    assert response.get_json()["code"] == "CONTACT_NOT_EDITABLE"


def test_only_the_owner_sees_and_edits_it(client, app):
    app.config["OWNER_STEAM_ID"] = str(OWNER)
    owner_id = add_steam_user(app, OWNER, 100)
    other_id = add_steam_user(app, OTHER, 200)

    # Signed out or another account: the contact is hidden and cannot be changed
    assert client.get(URL).get_json() == {"source": "steam", "contact": None, "editable": False}
    sign_in_as(client, other_id)
    assert client.delete(URL).status_code == 403
    assert client.put(URL, json={"email": "me@example.com"}).status_code == 403

    sign_in_as(client, owner_id)
    response = client.put(URL, json={"email": "me@example.com"})
    assert response.status_code == 200
    assert response.get_json() == {"source": "email", "contact": "me@example.com", "editable": True}


def test_save_error_returns_500(client):
    with patch("backend.routes.jobs.save_email", side_effect=OSError("read-only")):
        response = client.put(URL, json={"email": "me@example.com"})
    assert response.status_code == 500
    assert response.get_json()["code"] == "FAILED_TO_SAVE_CONTACT"


def test_database_error_returns_500(client):
    with patch("backend.routes.jobs.contact_for_browser", side_effect=sqlite3.OperationalError("locked")):
        response = client.get(URL)
    assert response.status_code == 500
