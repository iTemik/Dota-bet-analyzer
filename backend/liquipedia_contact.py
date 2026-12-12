"""Contact sent in the User-Agent of Liquipedia requests, as Liquipedia's API terms ask.

Sources, first found wins:
1. `env`: the LIQUIPEDIA_CONTACT environment variable
2. `email`: the email saved from the Data status details (instance/liquipedia_contact.txt, never in git)
3. `none`: no contact; Liquipedia may block the app's requests

The email form is for local installations, where each person runs the app and is the one Liquipedia should reach.
TODO(online launch): on a public site the contact is the site operator's, so set LIQUIPEDIA_CONTACT on the server
and drop or hide the per-install email form and its warning sign (visitors must not be asked for it).
"""

import os
import re
from typing import Any, Optional

from flask import current_app

from backend.auth import current_user, owner_steam_id
from backend.config import Config

CONTACT_FILE = "liquipedia_contact.txt"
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


def contact_status() -> dict[str, Any]:
    """Where the contact comes from and its value.

    Returns:
        source (env, email or none) and contact (None for none)
    """
    if Config.LIQUIPEDIA_CONTACT:
        return {"source": "env", "contact": Config.LIQUIPEDIA_CONTACT}
    email = saved_email()
    if email:
        return {"source": "email", "contact": email}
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
