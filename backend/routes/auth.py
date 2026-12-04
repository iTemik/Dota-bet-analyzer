"""Optional Steam sign-in: redirect to Steam, Steam's callback, the signed-in user and sign-out.

Nothing else in the app needs a sign-in. The callback ends with a redirect to the app (PUBLIC_URL), with
`?signin=failed` when Steam's answer could not be confirmed.
"""

from flask import Response, current_app, jsonify, redirect, request

from backend.auth import current_user, get_profile, sign_in, sign_out
from backend.helpers import Errors, api_error
from backend.logging_config import setup_logging
from backend.routes import ApiBlueprint
from backend.schemas import AuthStateSchema
from backend.steam import SteamSignInError, account_id, login_url, verify

logger = setup_logging(__name__)

CALLBACK_PATH = "/api/auth/steam/callback"
OPENDOTA_PLAYERS_URL = "https://www.opendota.com/players"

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
    try:
        user = current_user()
    except Exception as e:
        logger.error(f"Error reading the signed-in user: {e}")
        return api_error(500, Errors.FAILED_TO_READ_USER, e)
    if user is None or user["steam_id"] is None:
        return jsonify({"signed_in": False, "user": None}), 200
    steam_id = int(user["steam_id"])
    body = {
        "signed_in": True,
        "user": {
            "user_id": user["user_id"],
            "steam_id": str(steam_id),
            "profile_url": f"{OPENDOTA_PLAYERS_URL}/{account_id(steam_id)}",
            **get_profile(steam_id),
        },
    }
    return jsonify(body), 200


@bp.route("/auth/logout", methods=["POST"])
@bp.response(200, AuthStateSchema)
def logout() -> tuple[Response, int]:
    """Sign out on this browser. Always succeeds, also when nobody was signed in."""
    sign_out()
    return jsonify({"signed_in": False, "user": None}), 200
