"""Sign in with Steam (OpenID 2.0): the redirect to Steam and the check of Steam's answer.

Steam OpenID needs no API key. The browser goes to Steam's login page with `login_url`; Steam sends it back to
`return_to` with signed `openid.*` query parameters. `verify` sends those parameters back to Steam
(check_authentication, one POST) and returns the SteamID64 only when Steam confirms them. A nonce is accepted
once, so a copied callback URL cannot sign in again. Only this module talks to Steam.
"""

import re
from collections.abc import Mapping
from urllib.parse import urlencode

import requests

from backend import cache
from backend.logging_config import setup_logging

logger = setup_logging(__name__)

STEAM_OPENID_URL = "https://steamcommunity.com/openid/login"
OPENID_NS = "http://specs.openid.net/auth/2.0"
IDENTIFIER_SELECT = "http://specs.openid.net/auth/2.0/identifier_select"
CLAIMED_ID_PATTERN = re.compile(r"^https://steamcommunity\.com/openid/id/(7656119\d{10})$")
TIMEOUT = 15  # seconds for the check_authentication POST
NONCE_TTL = 10 * 60  # seconds a used nonce is remembered (Steam's answers are only valid for minutes)
STEAM_ID64_BASE = 76561197960265728  # SteamID64 minus this = Dota account_id (OpenDota player id)


class SteamSignInError(Exception):
    """Steam's answer is missing, forged, reused or not confirmed by Steam."""


def account_id(steam_id: int) -> int:
    """Dota account id (the OpenDota player id) of a SteamID64.

    Args:
        steam_id: 17-digit SteamID64

    Returns:
        32-bit account id
    """
    return steam_id - STEAM_ID64_BASE


def login_url(return_to: str, realm: str) -> str:
    """Steam's login page URL that sends the browser back to return_to.

    Args:
        return_to: Absolute callback URL (must start with realm)
        realm: Site origin Steam shows to the user, e.g. "https://example.com/"

    Returns:
        URL to redirect the browser to
    """
    params = {
        "openid.ns": OPENID_NS,
        "openid.mode": "checkid_setup",
        "openid.return_to": return_to,
        "openid.realm": realm,
        "openid.identity": IDENTIFIER_SELECT,
        "openid.claimed_id": IDENTIFIER_SELECT,
    }
    return f"{STEAM_OPENID_URL}?{urlencode(params)}"


def verify(args: Mapping[str, str], return_to: str) -> int:
    """Check Steam's answer on the callback and return the signed-in SteamID64.

    Args:
        args: Query parameters of the callback request
        return_to: The callback URL given to login_url (Steam's answer must name the same one)

    Returns:
        SteamID64 of the user

    Raises:
        SteamSignInError: When the answer is not a valid, confirmed, first-time Steam sign-in
    """
    if args.get("openid.mode") != "id_res":
        raise SteamSignInError("Sign-in was cancelled or Steam returned no answer")
    if args.get("openid.op_endpoint") != STEAM_OPENID_URL:
        raise SteamSignInError("The answer does not come from Steam")
    if args.get("openid.return_to") != return_to:
        raise SteamSignInError("The answer is for another site")
    match = CLAIMED_ID_PATTERN.match(args.get("openid.claimed_id", ""))
    if match is None or args.get("openid.identity") != args.get("openid.claimed_id"):
        raise SteamSignInError("The answer names no Steam account")
    nonce = args.get("openid.response_nonce", "")
    if not nonce:
        raise SteamSignInError("The answer has no nonce")

    _check_with_steam(args)
    # Only a confirmed answer uses up its nonce; a second use of the same answer is refused
    if not cache.redis_client.set(f"steam:nonce:{nonce}", 1, ex=NONCE_TTL, nx=True):
        raise SteamSignInError("This sign-in answer was already used")
    return int(match.group(1))


def _check_with_steam(args: Mapping[str, str]) -> None:
    """Ask Steam whether it signed these parameters (OpenID check_authentication).

    Raises:
        SteamSignInError: When Steam cannot be reached or does not confirm the answer
    """
    data = {key: value for key, value in args.items() if key.startswith("openid.")}
    data["openid.mode"] = "check_authentication"
    try:
        response = requests.post(STEAM_OPENID_URL, data=data, timeout=TIMEOUT)
        response.raise_for_status()
    except requests.RequestException as e:
        logger.warning(f"Steam check_authentication failed: {e}")
        raise SteamSignInError("Steam could not be reached, try again") from e
    if "is_valid:true" not in response.text.split():
        raise SteamSignInError("Steam did not confirm the sign-in")
