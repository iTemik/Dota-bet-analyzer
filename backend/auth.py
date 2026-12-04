"""Users: the `users` table in predictions.sqlite and the user id in Flask's signed session cookie.

Signing in is optional: every route works without it. Saving a prediction without a sign-in creates a guest user
(steam_id NULL) for this browser, so its predictions stay private to the browser. A Steam sign-in finds or creates
the user by SteamID64, moves the browser's guest predictions to it and keeps its user id in the session cookie
(signed with SECRET_KEY, so it cannot be forged). The Steam account in OWNER_STEAM_ID also takes the predictions
saved before users existed (user_id NULL); while OWNER_STEAM_ID is not set, those stay visible to everyone, so a
local install works as before. Name and avatar come from the user's public OpenDota profile, cached in Redis; no
Steam API key is needed.
"""

import time
from typing import Any, Optional

from flask import Flask, current_app, g, has_request_context, session

from backend import key_vault
from backend.cache import cached_json
from backend.db import get_user_db
from backend.logging_config import setup_logging
from backend.opendota import OPENDOTA_API, get_json, reset_api_key, set_api_key
from backend.steam import account_id

logger = setup_logging(__name__)

SESSION_USER_KEY = "user_id"
PROFILE_CACHE_TTL = 24 * 3600  # seconds a user's OpenDota name and avatar are reused
PROFILE_TIMEOUT = 5  # seconds; the profile is only decoration, so it must not hold up the page


def sign_in(steam_id: int) -> int:
    """Find or create the user of a SteamID64 and keep them signed in on this browser.

    Args:
        steam_id: SteamID64 confirmed by Steam

    Returns:
        The user's user_id
    """
    guest = current_user()
    db = get_user_db()
    db.execute(
        "INSERT INTO users (steam_id, created_at) VALUES (?, ?) ON CONFLICT (steam_id) DO NOTHING",
        (steam_id, int(time.time())),
    )
    user_id = int(db.execute("SELECT user_id FROM users WHERE steam_id = ?", (steam_id,)).fetchone()["user_id"])
    if guest is not None and guest["steam_id"] is None:
        # The browser's guest predictions now belong to the Steam account; the guest is no longer needed
        db.execute("UPDATE predictions SET user_id = ? WHERE user_id = ?", (user_id, guest["user_id"]))
        db.execute("DELETE FROM users WHERE user_id = ?", (guest["user_id"],))
    if steam_id == owner_steam_id():
        db.execute("UPDATE predictions SET user_id = ? WHERE user_id IS NULL", (user_id,))
    db.commit()
    _remember(user_id)
    return user_id


def _remember(user_id: int) -> None:
    """Keep this user signed in on this browser (signed session cookie, PERMANENT_SESSION_LIFETIME)."""
    session.clear()
    session.permanent = True
    session[SESSION_USER_KEY] = user_id


def owner_steam_id() -> Optional[int]:
    """SteamID64 of the app's owner (OWNER_STEAM_ID), who takes the predictions saved before users existed."""
    value = current_app.config.get("OWNER_STEAM_ID")
    return int(value) if value else None


def current_user_id() -> Optional[int]:
    """User id of this browser (Steam user or guest), or None when it has none."""
    user = current_user()
    return int(user["user_id"]) if user is not None else None


def ensure_user_id() -> int:
    """User id of this browser, creating a guest user (and its session cookie) when it has none.

    Returns:
        The user_id that new predictions of this browser belong to
    """
    user_id = current_user_id()
    if user_id is not None:
        return user_id
    db = get_user_db()
    cursor = db.execute("INSERT INTO users (steam_id, created_at) VALUES (NULL, ?)", (int(time.time()),))
    db.commit()
    user_id = int(cursor.lastrowid or 0)
    _remember(user_id)
    return user_id


def visible_predictions(alias: str = "p") -> tuple[str, tuple[int, ...]]:
    """SQL condition (and its parameters) for the predictions this browser may see and change.

    Its own predictions, plus those saved before users existed while no OWNER_STEAM_ID is set.

    Args:
        alias: Alias of the predictions table in the query

    Returns:
        (condition, parameters) to add to a WHERE clause
    """
    user_id = current_user_id()
    unowned = f"{alias}.user_id IS NULL" if owner_steam_id() is None else "0"
    if user_id is None:
        return unowned, ()
    return f"({alias}.user_id = ? OR {unowned})", (user_id,)


def sign_out() -> None:
    """Forget the signed-in user on this browser."""
    session.clear()


def current_user() -> Optional[dict[str, Any]]:
    """The user of this browser (signed in with Steam, or a guest), or None.

    Returns:
        {user_id, steam_id, created_at, opendota_key} (steam_id None for a guest, opendota_key encrypted),
        or None when the browser has no user or the user no longer exists
    """
    user_id = session.get(SESSION_USER_KEY)
    if not isinstance(user_id, int):
        return None
    query = "SELECT user_id, steam_id, created_at, opendota_key FROM users WHERE user_id = ?"
    row = get_user_db().execute(query, (user_id,)).fetchone()
    return dict(row) if row is not None else None


def get_profile(steam_id: int) -> dict[str, Optional[str]]:
    """Public OpenDota name and avatar of a Steam account (one request, cached a day).

    Args:
        steam_id: SteamID64

    Returns:
        {name, avatar}; both None when OpenDota has no profile or cannot be reached
    """
    player_id = account_id(steam_id)
    try:
        data = cached_json(
            f"opendota:profile:{player_id}",
            PROFILE_CACHE_TTL,
            lambda: _fetch_profile(player_id),
            use=lambda value: isinstance(value, dict) and "name" in value,
        )
        return {"name": data["name"], "avatar": data["avatar"]}
    except Exception as e:
        logger.warning(f"No OpenDota profile for account {player_id}: {e}")
        return {"name": None, "avatar": None}


def _fetch_profile(player_id: int) -> dict[str, Optional[str]]:
    """Name and avatar from OpenDota /players/{account_id}."""
    data = get_json(f"{OPENDOTA_API}/players/{player_id}", timeout=PROFILE_TIMEOUT)
    profile = data.get("profile") if isinstance(data, dict) else None
    profile = profile if isinstance(profile, dict) else {}
    return {"name": profile.get("personaname"), "avatar": profile.get("avatarmedium")}


def save_opendota_key(user_id: int, key: Optional[str]) -> None:
    """Store a user's own OpenDota API key encrypted, or remove it.

    Args:
        user_id: The Steam user
        key: Plain API key, or None to remove it
    """
    db = get_user_db()
    db.execute(
        "UPDATE users SET opendota_key = ? WHERE user_id = ?",
        (key_vault.encrypt(key) if key else None, user_id),
    )
    db.commit()


def opendota_key_token() -> Optional[str]:
    """The signed-in Steam user's stored (encrypted) OpenDota key, for a Celery task of this request; None without one.

    Returns:
        Encrypted key (decrypt in the task with key_vault.decrypt), or None outside a request or without a key
    """
    if not has_request_context():
        return None
    try:
        user = current_user()
    except Exception as e:
        logger.warning(f"Could not read the user's OpenDota key: {e}")
        return None
    if user is None or user["steam_id"] is None:
        return None
    token = user["opendota_key"]
    return str(token) if token else None


def init_app(app: Flask) -> None:
    """Make every request of a signed-in user with an own OpenDota key use that key once the free budget is spent.

    Args:
        app: The Flask app
    """

    @app.before_request
    def _use_user_api_key() -> None:
        token = opendota_key_token()
        key = key_vault.decrypt(token) if token else None
        g.opendota_key_reset = set_api_key(key)

    @app.teardown_request
    def _forget_user_api_key(exc: Optional[BaseException] = None) -> None:
        reset = g.pop("opendota_key_reset", None)
        if reset is not None:
            reset_api_key(reset)
