"""Contact sent in the User-Agent of Liquipedia requests, as Liquipedia's API terms ask.

Sources, first found wins:
1. `env`: the LIQUIPEDIA_CONTACT environment variable
2. `email`: the email saved from the Data status details (instance/liquipedia_contact.txt, never in git)
3. `steam`: the Steam profile URL of OWNER_STEAM_ID, else of the first Steam account that signed in (a placeholder:
   Liquipedia cannot write to it)
4. `none`: no contact; Liquipedia may block the app's requests
"""

import os
import re
from typing import Any, Optional

from flask import current_app

from backend.auth import current_user, owner_steam_id
from backend.config import Config
from backend.db import get_user_db

CONTACT_FILE = "liquipedia_contact.txt"
STEAM_PROFILE_URL = "https://steamcommunity.com/profiles/{}"
EMAIL_RE = re.compile(r"^[^@\s;()]+@[^@\s;()]+\.[^@\s;()]+$")  # no ; ( ) so it cannot break the User-Agent


def _contact_path() -> str:
    return os.path.join(current_app.instance_path, CONTACT_FILE)


def saved_email() -> Optional[str]:
    """The email saved from the UI, or None."""
    try:
        with open(_contact_path(), encoding="utf-8") as f:
            return f.read().strip() or None
    except OSError:
        return None


def save_email(email: Optional[str]) -> None:
    """Save the contact email, or remove it with None.

    Args:
        email: A valid email (checked by the route), or None to remove the saved one
    """
    path = _contact_path()
    if email is None:
        if os.path.exists(path):
            os.remove(path)
        return
    with open(path, "w", encoding="utf-8") as f:
        f.write(email)


def _steam_id() -> Optional[int]:
    """OWNER_STEAM_ID, else the first Steam account that signed in, else None."""
    owner = owner_steam_id()
    if owner is not None:
        return owner
    row = (
        get_user_db()
        .execute("SELECT steam_id FROM users WHERE steam_id IS NOT NULL ORDER BY created_at, user_id LIMIT 1")
        .fetchone()
    )
    return int(row[0]) if row is not None else None


def contact_status() -> dict[str, Any]:
    """Where the contact comes from and its value.

    Returns:
        source (env, email, steam or none) and contact (None for none)
    """
    if Config.LIQUIPEDIA_CONTACT:
        return {"source": "env", "contact": Config.LIQUIPEDIA_CONTACT}
    email = saved_email()
    if email:
        return {"source": "email", "contact": email}
    steam_id = _steam_id()
    if steam_id is not None:
        return {"source": "steam", "contact": STEAM_PROFILE_URL.format(steam_id)}
    return {"source": "none", "contact": None}


def is_admin() -> bool:
    """Whether this browser runs the app: anyone while OWNER_STEAM_ID is not set (a local app), else only the
    owner signed in with Steam."""
    owner = owner_steam_id()
    if owner is None:
        return True
    user = current_user()
    return user is not None and user["steam_id"] == owner


def contact_for_browser() -> dict[str, Any]:
    """The contact status as GET /api/settings/liquipedia-contact gives it to this browser.

    Returns:
        source, contact (None for anyone but the admin, so a public site never shows it) and editable (admin, and
        no LIQUIPEDIA_CONTACT env var, which always wins)
    """
    status = contact_status()
    admin = is_admin()
    return {
        "source": status["source"],
        "contact": status["contact"] if admin else None,
        "editable": admin and not Config.LIQUIPEDIA_CONTACT,
    }
