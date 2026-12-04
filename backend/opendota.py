"""OpenDota HTTP access shared by every OpenDota request in the app.

OpenDota limits requests in several ways: HTTP 429 when the per-minute limit is used up (the free tier allows
about 60 requests per minute), HTTP 403 when requests are blocked for a while, and requests that time out or get
the connection dropped when requests come too often in a short time window. In all these cases the request is
postponed and repeated a few times instead of failing right away.

To stay under those limits, every request first takes a slot from one rate limiter shared by all processes
(backend.rate_limit): by default at most 50 requests in any 60 s (bursts allowed) and a daily budget, set in
Config. Background requests (cache syncs) pass `background=True`: they go after user requests and stop when the
daily budget is used up.

API keys: OpenDota's paid key lifts the free daily limit (billed per call). A user request uses a key only once
today's free budget (OPENDOTA_DAILY_LIMIT) is used up, or when OpenDota itself answers with its daily-limit 429:
the signed-in user's own key (set with use_api_key / set_api_key), else the site's OPENDOTA_API_KEY. Keyed requests
skip the shared free-tier limiter. Background requests never use a key. A key never appears in logs or errors.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar, Token
from typing import Any, Optional

import requests

from backend.config import Config
from backend.logging_config import setup_logging
from backend.rate_limit import DailyLimitReached, RateLimiter, wait_reporter

logger = setup_logging(__name__)

OPENDOTA_API = "https://api.opendota.com/api"
RATE_LIMIT_STATUSES = (403, 429)  # Answers that mean the limit was reached
RATE_LIMIT_RETRIES = 3  # Repeats after the first rate-limited answer or timeout
RATE_LIMIT_WAITS = (10, 20, 40)  # Seconds to wait before each repeat when the API gives no Retry-After
RATE_LIMIT_MAX_WAIT = 60  # Never wait longer than this for one repeat
RETRY_ERRORS = (requests.Timeout, requests.ConnectionError)  # Short-window protection: no answer instead of 429
NO_ANSWER_RETRIES = 1  # Repeats after a timeout or dropped connection: when OpenDota is down, more only adds minutes
PLAYER_TIMEOUT = 20  # Seconds for per-player requests (matches, heroes); healthy answers take a few seconds
DAILY_LIMIT_TEXT = "daily api limit"  # 429 body when OpenDota's daily budget is used up: repeating only adds to it

RADIANT_SLOT_LIMIT = 128  # player_slot < 128 is Radiant

WaitCallback = Callable[[int], None]

OPENDOTA_LIMITER = RateLimiter(
    "opendota", Config.OPENDOTA_RATE_LIMIT, Config.OPENDOTA_RATE_WINDOW, Config.OPENDOTA_DAILY_LIMIT
)


# The signed-in user's own OpenDota API key for the current request or task (None: the site key, if any)
_user_api_key: ContextVar[Optional[str]] = ContextVar("opendota_user_api_key", default=None)
MASK = "***"


def set_api_key(key: Optional[str]) -> Token:
    """Use this OpenDota API key for the current request's user requests; undo with reset_api_key.

    Args:
        key: The user's plain API key, or None for the site key

    Returns:
        Token for reset_api_key
    """
    return _user_api_key.set(key)


def reset_api_key(token: Token) -> None:
    """Undo set_api_key."""
    _user_api_key.reset(token)


@contextmanager
def use_api_key(key: Optional[str]) -> Iterator[None]:
    """Use this OpenDota API key for user requests made inside the block (e.g. a Celery task of that user).

    Args:
        key: The user's plain API key, or None for the site key
    """
    token = set_api_key(key)
    try:
        yield
    finally:
        reset_api_key(token)


def _api_key() -> Optional[str]:
    """The key user requests may fall back to: the user's own, else the site's OPENDOTA_API_KEY."""
    return _user_api_key.get() or Config.OPENDOTA_API_KEY or None


def _free_budget_used_up() -> bool:
    """Whether today's free request budget (OPENDOTA_DAILY_LIMIT) is used up; False when unknown or unlimited."""
    if not OPENDOTA_LIMITER.daily_limit:
        return False
    used = OPENDOTA_LIMITER.used_today()
    return used is not None and used >= OPENDOTA_LIMITER.daily_limit


def _masked(exc: requests.RequestException, key: Optional[str]) -> requests.RequestException:
    """The exception with the API key replaced by *** in its message (requests errors quote the URL)."""
    if not key or key not in str(exc):
        return exc
    return type(exc)(str(exc).replace(key, MASK))


def _send(url: str, params: Optional[dict[str, Any]], timeout: float, key: Optional[str]) -> requests.Response:
    """One GET request, with `api_key` added when a key is given; errors never show the key.

    Raises:
        requests.RequestException: As requests raises it, with the key masked
    """
    kwargs: dict[str, Any] = {"timeout": timeout}
    if params is not None or key:
        kwargs["params"] = {**(params or {}), **({"api_key": key} if key else {})}
    try:
        return requests.get(url, **kwargs)
    except requests.RequestException as exc:
        raise _masked(exc, key) from None


def is_radiant(player_slot: int) -> bool:
    """Whether an OpenDota player_slot is on the Radiant side."""
    return player_slot < RADIANT_SLOT_LIMIT


class OpenDotaError(Exception):
    """An OpenDota request failed after all repeats.

    Attributes:
        status: HTTP status code (503 for network errors, 502 for invalid JSON)
        code: NETWORK_ERROR, HTTP_ERROR or JSON_DECODE_ERROR
        message: Human-readable error message
    """

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def opendota_url(path: str) -> str:
    """Full OpenDota URL for an API path such as "/teams/123" (full URLs are returned as is)."""
    return path if path.startswith("http") else f"{OPENDOTA_API}{path}"


def _retry_delay(resp: Optional[requests.Response], attempt: int) -> int:
    """Seconds to wait before repeating a request (Retry-After header when present)."""
    retry_after = resp.headers.get("Retry-After") if resp is not None and resp.headers else None
    try:
        if retry_after is not None:
            return max(1, min(int(retry_after), RATE_LIMIT_MAX_WAIT))
    except (TypeError, ValueError):
        pass
    return RATE_LIMIT_WAITS[min(attempt, len(RATE_LIMIT_WAITS) - 1)]


def _is_daily_limit(resp: requests.Response) -> bool:
    """Whether a 429 answer says OpenDota's daily budget is used up (repeats would still be counted)."""
    try:
        return resp.status_code == 429 and DAILY_LIMIT_TEXT in (resp.text or "").lower()
    except (AttributeError, TypeError):
        return False


def opendota_get(
    url: str,
    params: Optional[dict[str, Any]] = None,
    timeout: float = 30,
    on_wait: Optional[WaitCallback] = None,
    background: bool = False,
    use_key: bool = False,
) -> requests.Response:
    """GET an OpenDota URL, postponing and repeating the request on HTTP 403/429, timeouts and dropped connections.

    Each attempt first waits for a slot of the shared OpenDota rate limiter. HTTP 403/429 are repeated up to
    RATE_LIMIT_RETRIES times, timeouts and dropped connections only NO_ANSWER_RETRIES times, and a 429 saying the
    daily limit is used up is never repeated (OpenDota counts rejected requests too).

    Args:
        url: URL or API path (e.g. "/teams/123")
        params: Optional query parameters
        timeout: Request timeout in seconds
        on_wait: Called with the delay in seconds before each repeat or long limiter wait (e.g. to report progress);
            defaults to the backend.rate_limit.report_waits callback
        background: True for cache syncs: they let user requests go first and stop at the daily budget
        use_key: Send the API key even while free budget is left (checking a newly entered key)

    Returns:
        The last response (still HTTP 403/429 when every repeat was rate-limited)

    Raises:
        requests.RequestException: On network errors, or a timeout after the last repeat
        DailyLimitReached: For a background request when the daily budget is used up
    """
    url = opendota_url(url)
    on_wait = on_wait or wait_reporter()
    key = None if background else _api_key()
    keyed = key is not None and (use_key or _free_budget_used_up())
    attempt = 0
    while True:
        resp: Optional[requests.Response] = None
        if not keyed:
            OPENDOTA_LIMITER.acquire(background=background, on_wait=on_wait)
        try:
            resp = _send(url, params, timeout, key if keyed else None)
        except RETRY_ERRORS as exc:
            if attempt >= NO_ANSWER_RETRIES:
                raise
            reason = f"no answer ({type(exc).__name__})"
        else:
            if key is not None and not keyed and _is_daily_limit(resp):
                logger.info("OpenDota free daily limit reached, using an API key")
                keyed = True
                continue
            if resp.status_code not in RATE_LIMIT_STATUSES or attempt >= RATE_LIMIT_RETRIES or _is_daily_limit(resp):
                return resp
            reason = f"limit reached (HTTP {resp.status_code})"
        delay = _retry_delay(resp, attempt)
        attempt += 1
        logger.warning(f"OpenDota {reason} for {url}, retry {attempt}/{RATE_LIMIT_RETRIES} in {delay}s")
        if on_wait is not None:
            on_wait(delay)
        time.sleep(delay)


def get_json(
    url: str,
    params: Optional[dict[str, Any]] = None,
    timeout: float = 30,
    on_wait: Optional[WaitCallback] = None,
    background: bool = False,
    use_key: bool = False,
) -> Any:
    """GET an OpenDota URL with the shared repeat rules and return the parsed JSON.

    Args:
        url: URL or API path (e.g. "/teams/123")
        params: Optional query parameters
        timeout: Request timeout in seconds
        on_wait: Called with the delay in seconds before each repeat or long limiter wait
        background: True for cache syncs: they let user requests go first and stop at the daily budget
        use_key: Send the API key even while free budget is left (checking a newly entered key)

    Returns:
        Parsed JSON payload

    Raises:
        OpenDotaError: On network errors, non-200 answers, invalid JSON or a used-up daily budget (DAILY_LIMIT, 429)
    """
    try:
        resp = opendota_get(
            url, params=params, timeout=timeout, on_wait=on_wait, background=background, use_key=use_key
        )
    except DailyLimitReached as exc:
        raise OpenDotaError(429, "DAILY_LIMIT", str(exc)) from exc
    except Exception as exc:
        raise OpenDotaError(503, "NETWORK_ERROR", f"Network error fetching data: {exc}") from exc

    if _is_daily_limit(resp):
        raise OpenDotaError(429, "DAILY_LIMIT", "OpenDota daily request limit is used up")
    if resp.status_code != 200:
        raise OpenDotaError(resp.status_code, "HTTP_ERROR", f"HTTP {resp.status_code} from API")

    try:
        return resp.json()
    except Exception as exc:
        raise OpenDotaError(502, "JSON_DECODE_ERROR", f"Invalid JSON response: {exc}") from exc
