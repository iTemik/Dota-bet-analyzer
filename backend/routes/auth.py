"""Optional Steam sign-in: redirect to Steam, Steam's callback, the signed-in user, sign-out and the user's own
OpenDota API key.

Nothing else in the app needs a sign-in. The callback ends with a redirect to the app (PUBLIC_URL), with
`?signin=failed` when Steam's answer could not be confirmed.
"""

from flask import Response, current_app, jsonify, redirect, request

from backend import key_vault
from backend.auth import current_user, get_profile, save_opendota_key, sign_in, sign_out
from backend.helpers import Errors, api_error
from backend.logging_config import setup_logging
from backend.opendota import OPENDOTA_API, OpenDotaError, get_json, use_api_key
from backend.routes import ApiBlueprint
from backend.schemas import AuthStateSchema, OpenDotaKeySchema
from backend.steam import SteamSignInError, account_id, login_url, verify

logger = setup_logging(__name__)

CALLBACK_PATH = "/api/auth/steam/callback"
OPENDOTA_PLAYERS_URL = "https://www.opendota.com/players"
KEY_CHECK_PATH = "/constants/patch"  # small answer: one keyed call checks a new key
KEY_REJECTED_STATUSES = (401, 403)  # OpenDota's answers to an unknown key

bp = ApiBlueprint("Auth", __name__, description="Optional sign-in with Steam")


def _public_url() -> str:
    """Address the browser opens the app at, without a trailing slash."""
    return str(current_app.config["PUBLIC_URL"])


@bp.route("/auth/steam/login", methods=["GET"])
@bp.response(302, description="Redirect to Steam's sign-in page")
def steam_login() -> Response:
    """Start a Steam sign-in: redirects the browser to Steam, which sends it back to /auth/steam/callback.

    No OpenDota or Steam request is made here.
    """
    public_url = _public_url()
    return redirect(login_url(f"{public_url}{CALLBACK_PATH}", f"{public_url}/"))


@bp.route("/auth/steam/callback", methods=["GET"])
@bp.response(302, description="Redirect to the app: signed in, or `?signin=failed`")
def steam_callback() -> Response:
    """Finish a Steam sign-in: confirms Steam's answer with Steam (one request), then signs the user in.

    Creates the user on the first sign-in. Redirects to the app either way; on failure the app URL gets
    `?signin=failed`.
    """
    public_url = _public_url()
    try:
        steam_id = verify(request.args, f"{public_url}{CALLBACK_PATH}")
        sign_in(steam_id)
        return redirect(f"{public_url}/")
    except SteamSignInError as e:
        logger.warning(f"Steam sign-in refused: {e}")
    except Exception as e:
        logger.error(f"Steam sign-in failed: {e}")
    return redirect(f"{public_url}/?signin=failed")


@bp.route("/auth/me", methods=["GET"])
@bp.response(200, AuthStateSchema)
@bp.error_response(500, Errors.FAILED_TO_READ_USER, "Database error")
def get_me() -> tuple[Response, int]:
    """The signed-in user of this browser, or `signed_in: false` (also for a guest browser that only saved predictions).

    Name and avatar come from the user's public OpenDota profile (one request on the first call, then cached for a
    day); they are null when OpenDota has none.
    """
    return _auth_state()


def _auth_state() -> tuple[Response, int]:
    """Body of GET /auth/me: the browser's Steam user, or signed_in false (500 on a database error)."""
    try:
        user = current_user()
    except Exception as e:
        logger.error(f"Error reading the signed-in user: {e}")
        return api_error(500, Errors.FAILED_TO_READ_USER, e)
    if user is None or user["steam_id"] is None:
        return jsonify({"signed_in": False, "user": None}), 200
    steam_id = int(user["steam_id"])
    key = key_vault.decrypt(user["opendota_key"]) if user["opendota_key"] else None
    body = {
        "signed_in": True,
        "user": {
            "user_id": user["user_id"],
            "steam_id": str(steam_id),
            "profile_url": f"{OPENDOTA_PLAYERS_URL}/{account_id(steam_id)}",
            **get_profile(steam_id),
            "opendota_key_hint": key_vault.hint(key) if key else None,
        },
    }
    return jsonify(body), 200


@bp.route("/auth/logout", methods=["POST"])
@bp.response(200, AuthStateSchema)
def logout() -> tuple[Response, int]:
    """Sign out on this browser. Always succeeds, also when nobody was signed in."""
    sign_out()
    return jsonify({"signed_in": False, "user": None}), 200


def _signed_in_user_id() -> int | None:
    """User id of the browser's Steam user (not a guest), or None."""
    user = current_user()
    return int(user["user_id"]) if user is not None and user["steam_id"] is not None else None


def _check_key(key: str) -> None:
    """Make one keyed OpenDota call (bypassing the free budget) to see that OpenDota accepts the key.

    Raises:
        OpenDotaError: The call failed (HTTP_ERROR 401/403 = the key is not accepted)
    """
    with use_api_key(key):
        get_json(f"{OPENDOTA_API}{KEY_CHECK_PATH}", timeout=10, use_key=True)


@bp.route("/account/opendota-key", methods=["PUT"])
@bp.arguments(OpenDotaKeySchema)
@bp.response(200, AuthStateSchema, description="Key saved; the signed-in user with the key hint")
@bp.error_response(401, Errors.NOT_SIGNED_IN, "Nobody is signed in with Steam")
@bp.error_response(
    422, Errors.INVALID_OPENDOTA_KEY, "OpenDota rejects the key, or the body is invalid", opendota_status=401
)
@bp.error_response(500, Errors.FAILED_TO_STORE_OPENDOTA_KEY, "Database error")
@bp.error_response(503, Errors.FAILED_TO_CHECK_OPENDOTA_KEY, "OpenDota could not be reached")
def put_opendota_key(args: dict) -> tuple[Response, int]:
    """Save the signed-in user's own OpenDota API key (opendota.com/api-keys, billed per call by OpenDota).

    The key is checked with one OpenDota call, then stored encrypted. It is used for this user's requests only once
    the site's free daily budget is spent, and it is never sent back (only `opendota_key_hint`).
    """
    key = args["key"].strip()
    try:
        user_id = _signed_in_user_id()
    except Exception as e:
        logger.error(f"Error reading the signed-in user: {e}")
        return api_error(500, Errors.FAILED_TO_STORE_OPENDOTA_KEY, e)
    if user_id is None:
        return api_error(401, Errors.NOT_SIGNED_IN)
    try:
        _check_key(key)
    except OpenDotaError as e:
        if e.status in KEY_REJECTED_STATUSES:
            return api_error(422, Errors.INVALID_OPENDOTA_KEY, opendota_status=e.status)
        logger.warning(f"Could not check an OpenDota key: {e.code} {e.status}")
        return api_error(503, Errors.FAILED_TO_CHECK_OPENDOTA_KEY, opendota_status=e.status)
    try:
        save_opendota_key(user_id, key)
    except Exception as e:
        logger.error(f"Error storing an OpenDota key: {type(e).__name__}")
        return api_error(500, Errors.FAILED_TO_STORE_OPENDOTA_KEY)
    return _auth_state()


@bp.route("/account/opendota-key", methods=["DELETE"])
@bp.response(200, AuthStateSchema, description="Key removed; the signed-in user")
@bp.error_response(401, Errors.NOT_SIGNED_IN, "Nobody is signed in with Steam")
@bp.error_response(500, Errors.FAILED_TO_STORE_OPENDOTA_KEY, "Database error")
def delete_opendota_key() -> tuple[Response, int]:
    """Remove the signed-in user's own OpenDota API key."""
    try:
        user_id = _signed_in_user_id()
        if user_id is None:
            return api_error(401, Errors.NOT_SIGNED_IN)
        save_opendota_key(user_id, None)
    except Exception as e:
        logger.error(f"Error removing an OpenDota key: {e}")
        return api_error(500, Errors.FAILED_TO_STORE_OPENDOTA_KEY, e)
    return _auth_state()
