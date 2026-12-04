"""Signed-in users: the `users` table in predictions.sqlite and the user id in Flask's signed session cookie.

Signing in is optional: every route works without it. A Steam sign-in finds or creates the user by SteamID64 and
keeps the user id in the session cookie (signed with SECRET_KEY, so it cannot be forged). Name and avatar come
from the user's public OpenDota profile, cached in Redis; no Steam API key is needed.
"""

import time
from typing import Any, Optional

from flask import session

from backend.cache import cached_json
from backend.db import get_user_db
from backend.logging_config import setup_logging
from backend.opendota import OPENDOTA_API, get_json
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
    db = get_user_db()
    db.execute(
        "INSERT INTO users (steam_id, created_at) VALUES (?, ?) ON CONFLICT (steam_id) DO NOTHING",
        (steam_id, int(time.time())),
    )
    db.commit()
    user_id = int(db.execute("SELECT user_id FROM users WHERE steam_id = ?", (steam_id,)).fetchone()["user_id"])
    session.clear()
    session.permanent = True
    session[SESSION_USER_KEY] = user_id
    return user_id


def sign_out() -> None:
    """Forget the signed-in user on this browser."""
    session.clear()


def current_user() -> Optional[dict[str, Any]]:
    """The signed-in user of this request, or None.

    Returns:
        {user_id, steam_id, created_at}, or None when nobody is signed in or the user no longer exists
    """
    user_id = session.get(SESSION_USER_KEY)
    if not isinstance(user_id, int):
        return None
    query = "SELECT user_id, steam_id, created_at FROM users WHERE user_id = ?"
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
