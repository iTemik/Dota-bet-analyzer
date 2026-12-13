"""Upcoming and recently finished pro series from Liquipedia, for the main page.

OpenDota has no schedule, so both lists come from one Liquipedia MediaWiki API request (`action=parse` of the Dota 2
matches page). Liquipedia allows one parse request per 30 seconds and one request of any kind per 2 seconds, so the
parsed series are cached in Redis for CACHE_TTL; the `matches` cache job (backend.jobs) refreshes them every hour
(and on the "Refresh matches" button), then downloads the team and tournament icons the page shows
(instance/liquipedia_icons, kept), so browsers never load images from liquipedia.net. Teams are matched by name to
the d2ba.sqlite `teams` table for their OpenDota id and logo (no request).
"""

import hashlib
import os
import re
import time
from html.parser import HTMLParser
from typing import Any, ClassVar, Optional
from urllib.parse import urlparse

import requests
from flask import current_app, has_app_context

from backend import __version__
from backend.cache import cache_delete, cache_get, cache_set, cached_json
from backend.config import Config
from backend.db import get_cache_db
from backend.helpers import Errors
from backend.liquipedia_contact import contact_status
from backend.logging_config import setup_logging
from backend.rate_limit import RateLimiter

logger = setup_logging(__name__)

LIQUIPEDIA_API = "https://liquipedia.net/dota2/api.php"
MATCHES_PAGE = "Liquipedia:Matches"
# Liquipedia's terms ask for a User-Agent that names the project and gives a contact: the repository, plus the
# contact of whoever runs this copy of the app (LIQUIPEDIA_CONTACT, see warn_if_no_contact)
PROJECT_URL = "https://github.com/iTemik/Dota-bet-analyzer"
LIQUIPEDIA_LIMITER = RateLimiter("liquipedia", 1, Config.LIQUIPEDIA_RATE_WINDOW)  # their terms: 1 parse per 30 s
# Their terms: at most one request of any kind per 2 seconds (parse requests and icon downloads)
LIQUIPEDIA_REQUEST_LIMITER = RateLimiter("liquipedia_requests", 1, 2)
# One HTTP client for every Liquipedia request, as their terms ask (keeps the connection between icon downloads)
SESSION = requests.Session()
CACHE_KEY = "liquipedia:matches"
CACHE_TTL = 3 * 3600  # seconds; longer than the hourly `matches` cache job, which refreshes it before it expires
ERROR_CACHE_TTL = 60  # a failed request is not repeated sooner, to stay inside Liquipedia's limits

LIQUIPEDIA_HOST = "https://liquipedia.net"  # team icon paths on the page are relative to it
ICONS_DIR = "liquipedia_icons"  # under the instance folder; downloaded once, never expire
ICON_ROUTE = "/api/matches/icons/"
ICON_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}  # no SVG: it could run scripts when opened directly
ICON_NAME_RE = re.compile(r"^[0-9a-f]{20}\.(png|jpg|jpeg|gif|webp)$")
MAX_ICON_BYTES = 512 * 1024
MAX_ICON_DOWNLOADS = 30  # per job run (about a minute at one request per 2 s); the rest come in the next run
STOP_STATUSES = {403, 429}  # Liquipedia is limiting or blocking us: no more requests in this run
# Liquipedia's block page ("Rate Limited ... Your IP address has been temporarily blocked"): it is lifted only by
# completing their CAPTCHA in a browser on the same network, so no request is sent for BLOCK_PAUSE after one
BLOCK_PAGE_MARK = "Rate Limited"
BLOCKED_KEY = "liquipedia:blocked"
BLOCK_PAUSE = 15 * 60
UNBLOCK_URL = "https://liquipedia.net/dota2/Main_Page"
BLOCKED_MESSAGE = Errors.LIQUIPEDIA_BLOCKED.message


class LiquipediaBlocked(ConnectionError):
    """Liquipedia answered with its block page: requests pause until the user completes the CAPTCHA."""


# Match ticker markup (Nov 2026): one `match-ticker-card` per series; the header holds the timer and
# "Playoffs - Bo3", each of the two `opponent` blocks holds the team (`block-team`: name link and icon) and then
# a plain div with its map score ("2", "FF", "W"; empty before the series)
MATCH_CLASS = "match-ticker-card"
HEADER_CLASS = "match-ticker-card__header"
OPPONENT_CLASS = "match-ticker-card__opponent"
TEAM_CLASS = "block-team"
# Tournament line: `league-icon-small-image` icons (lightmode and darkmode) and the name link
TOURNAMENT_CLASS = "match-ticker-card-tournament"
TOURNAMENT_NAME_CLASS = "match-ticker-card-tournament-name"
TOURNAMENT_ICON_CLASS = "league-icon-small-image"
MISSING_PAGE_SUFFIX = " (page does not exist)"  # title of a link to a team without a wiki page
BEST_OF_RE = re.compile(r"\bBo\s?(\d)\b")
# Day suffix of a tournament name ("EPC Season 3 - October 26"); the time column shows the date already
DAY_SUFFIX_RE = re.compile(r"\s+-\s+[A-Z][a-z]+ \d{1,2}$")


class _Node:
    """Element of the parsed page: tag, attributes and children (nodes or text)."""

    def __init__(self, tag: str, attrs: dict[str, str]) -> None:
        self.tag = tag
        self.attrs = attrs
        self.children: list[Any] = []

    @property
    def classes(self) -> list[str]:
        """CSS classes of the element."""
        return self.attrs.get("class", "").split()

    def text(self, sep: str = "") -> str:
        """All text inside the element, the pieces of child elements joined with sep."""
        return sep.join(c if isinstance(c, str) else c.text(sep) for c in self.children)

    def find_all(self, predicate: Any) -> list["_Node"]:
        """Descendants matching the predicate, in document order (matches are not searched further)."""
        found = []
        for child in self.children:
            if isinstance(child, _Node):
                if predicate(child):
                    found.append(child)
                else:
                    found.extend(child.find_all(predicate))
        return found


class _TreeBuilder(HTMLParser):
    """Builds a _Node tree; void and unclosed elements are tolerated."""

    VOID: ClassVar[set[str]] = {
        "area",
        "base",
        "br",
        "col",
        "embed",
        "hr",
        "img",
        "input",
        "link",
        "meta",
        "source",
        "track",
        "wbr",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = _Node("root", {})
        self.stack = [self.root]

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        node = _Node(tag, {k: v or "" for k, v in attrs})
        self.stack[-1].children.append(node)
        if tag not in self.VOID:
            self.stack.append(node)

    def handle_endtag(self, tag: str) -> None:
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data: str) -> None:
        self.stack[-1].children.append(data)


def _has_class(*names: str) -> Any:
    return lambda node: any(c in node.classes for c in names)


def _url(src: str) -> Optional[str]:
    """Absolute URL of a link or image path on the page."""
    return f"{LIQUIPEDIA_HOST}{src}" if src.startswith("/") else (src or None)


def _team(node: _Node) -> dict[str, Optional[str]]:
    """Team of an opponent block: full name (the name link title, else the shown text) and Liquipedia icon URL."""
    names = node.find_all(_has_class("name"))
    links = names[0].find_all(lambda n: n.tag == "a") if names else []
    title = links[0].attrs.get("title", "").removesuffix(MISSING_PAGE_SUFFIX) if links else ""
    name = (title or (names[0].text() if names else node.text())).strip()
    # The app has a dark background, so take the dark mode icon when the team has light and dark ones
    dark = node.find_all(_has_class("team-template-darkmode"))
    images = (dark or [node])[0].find_all(lambda n: n.tag == "img")
    return {"name": name, "icon": _url(images[0].attrs.get("src", "")) if images else None}


def _tournament(node: _Node) -> Optional[dict[str, Optional[str]]]:
    """Tournament of a match block: shown name without a day suffix, Liquipedia page URL and dark mode icon."""
    blocks = node.find_all(_has_class(TOURNAMENT_CLASS))
    names = blocks[0].find_all(_has_class(TOURNAMENT_NAME_CLASS)) if blocks else []
    name = DAY_SUFFIX_RE.sub("", " ".join(names[0].text().split())) if names else ""
    if not name:
        return None
    links = names[0].find_all(lambda n: n.tag == "a")
    icons = blocks[0].find_all(_has_class(TOURNAMENT_ICON_CLASS))
    dark = [i for i in icons if "darkmode" in i.classes]
    images = (dark or icons or [_Node("span", {})])[0].find_all(lambda n: n.tag == "img")
    return {
        "name": name,
        "url": _url(links[0].attrs.get("href", "")) if links else None,
        "icon": _url(images[0].attrs.get("src", "")) if images else None,
    }


def _score(opponent: _Node) -> Optional[int]:
    """Map score of an opponent block (the text next to its team block), None when not a number."""
    text = "".join(c.text() for c in opponent.children if isinstance(c, _Node) and TEAM_CLASS not in c.classes)
    return int(text.strip()) if text.strip().isdigit() else None


def _parse_match(node: _Node) -> Optional[dict[str, Any]]:
    """One series from its match card, or None when it lacks a start time or two teams."""
    timers = node.find_all(lambda n: "data-timestamp" in n.attrs)
    opponents = node.find_all(_has_class(OPPONENT_CLASS))
    teams = [_team(t) for t in opponents]
    if not timers or len(teams) != 2 or not all(t["name"] for t in teams):
        return None
    try:
        start_time = int(timers[0].attrs["data-timestamp"])
    except ValueError:
        return None
    headers = node.find_all(_has_class(HEADER_CLASS))
    best_of = BEST_OF_RE.search(headers[0].text(" ") if headers else "")
    scores = [_score(o) for o in opponents]
    if None in scores:
        scores = [None, None]  # a forfeit ("FF" / "W") has no map score
    return {
        "start_time": start_time,
        "best_of": int(best_of.group(1)) if best_of else None,
        "team1": teams[0]["name"],
        "team2": teams[1]["name"],
        "team1_icon": teams[0]["icon"],
        "team2_icon": teams[1]["icon"],
        "tournament": _tournament(node),
        "finished": timers[0].attrs.get("data-finished") == "finished",
        "score1": scores[0],
        "score2": scores[1],
    }


def parse_matches(html: str) -> list[dict[str, Any]]:
    """All series on the Liquipedia matches page (upcoming and recent tabs).

    Args:
        html: Rendered page HTML from the parse API

    Returns:
        Series with start_time, best_of, team1/team2 names, team1_icon/team2_icon, tournament (name, url, icon;
        None when missing), finished and score1/score2 (None when not shown, e.g. "FF : W" for a forfeit)
    """
    builder = _TreeBuilder()
    builder.feed(html)
    matches = (_parse_match(node) for node in builder.root.find_all(_has_class(MATCH_CLASS)))
    return [m for m in matches if m is not None]


def user_agent() -> str:
    """User-Agent of every Liquipedia request: project, version, repository and the contact when there is one.

    The contact comes from backend.liquipedia_contact (env or saved email); outside an app context
    only the env var is read.
    """
    if has_app_context():
        contact = contact_status()["contact"]
    else:
        contact = Config.LIQUIPEDIA_CONTACT or None
    return (
        f"DotaBetAnalyzer/{__version__} ({PROJECT_URL}; {contact})"
        if contact
        else f"DotaBetAnalyzer/{__version__} ({PROJECT_URL})"
    )


def _headers() -> dict[str, str]:
    return {"User-Agent": user_agent(), "Accept-Encoding": "gzip"}


def warn_if_no_contact() -> None:
    """Log a warning when there is no email contact (Liquipedia's terms ask for a contact in the User-Agent).

    Needs an app context (reads the saved email and the users table).
    """
    source = contact_status()["source"]
    if source == "none":
        logger.warning(
            "No Liquipedia contact email: Liquipedia asks for a contact in the User-Agent of API requests and may "
            "block requests without one. Set it in Data status > Details or with the LIQUIPEDIA_CONTACT env var."
        )


def clear_block() -> None:
    """End the pause after a block (and the cached error), when the user says they unblocked Liquipedia.

    Called by a manual run of the `matches` job (Refresh matches, Retry); a run while still blocked costs one request
    and starts a new pause.
    """
    if is_blocked():
        cache_delete(BLOCKED_KEY, CACHE_KEY)


def is_blocked() -> bool:
    """Whether Liquipedia blocked this IP address recently (no requests are sent until BLOCK_PAUSE ends)."""
    return cache_get(BLOCKED_KEY) is not None


def _check_blocked(resp: requests.Response) -> None:
    """Raise LiquipediaBlocked when the answer is Liquipedia's "Rate Limited" page, and pause every request."""
    if resp.status_code in STOP_STATUSES and BLOCK_PAGE_MARK in (resp.text or ""):
        cache_set(BLOCKED_KEY, BLOCK_PAUSE, {"status": resp.status_code, "at": int(time.time())})
        raise LiquipediaBlocked(BLOCKED_MESSAGE)


def _ensure_not_blocked() -> None:
    if is_blocked():
        raise LiquipediaBlocked(BLOCKED_MESSAGE)


def fetch_matches_from_liquipedia(background: bool = False) -> list[dict[str, Any]]:
    """Fetch and parse the Liquipedia matches page (one request, after the shared Liquipedia limiter allows it).

    Args:
        background: True for the cache job: page loads waiting for the limiter go first

    Returns:
        Series as returned by parse_matches

    Raises:
        LiquipediaBlocked: If Liquipedia blocked this IP address (now or in the last BLOCK_PAUSE seconds)
        ConnectionError: If Liquipedia could not be reached or answered with an error
        ValueError: If the answer has no page HTML
    """
    params = {"action": "parse", "page": MATCHES_PAGE, "prop": "text", "format": "json", "formatversion": "2"}
    _ensure_not_blocked()
    LIQUIPEDIA_LIMITER.acquire(background=background)
    LIQUIPEDIA_REQUEST_LIMITER.acquire(background=background)
    try:
        resp = SESSION.get(LIQUIPEDIA_API, params=params, headers=_headers(), timeout=30)
    except requests.RequestException as e:
        raise ConnectionError(f"Failed to reach Liquipedia: {e}") from e
    _check_blocked(resp)
    if resp.status_code != 200:
        raise ConnectionError(f"HTTP {resp.status_code} from Liquipedia")
    try:
        html = resp.json()["parse"]["text"]
    except (ValueError, KeyError, TypeError) as e:
        raise ValueError(f"Unexpected Liquipedia response: {e}") from e
    if isinstance(html, dict):  # formatversion 1 shape
        html = html.get("*", "")
    return parse_matches(str(html))


def refresh_matches(background: bool = False) -> list[dict[str, Any]]:
    """Fetch the Liquipedia matches page and cache the parsed series for CACHE_TTL.

    Args:
        background: True for the cache job (see fetch_matches_from_liquipedia)

    Returns:
        Series as returned by parse_matches

    Raises:
        ConnectionError, ValueError: As fetch_matches_from_liquipedia
    """
    matches = fetch_matches_from_liquipedia(background)
    cache_set(CACHE_KEY, CACHE_TTL, {"matches": matches})
    return matches


def icon_name(url: Optional[str]) -> Optional[str]:
    """File name of a downloaded Liquipedia icon (hash of its URL + extension), None for other hosts or types."""
    if not url or not url.startswith(f"{LIQUIPEDIA_HOST}/"):
        return None
    extension = os.path.splitext(urlparse(url).path)[1].lower()
    if extension not in ICON_EXTENSIONS:
        return None
    return f"{hashlib.sha256(url.encode()).hexdigest()[:20]}{extension}"


def icons_dir() -> str:
    """Folder of the downloaded icons (instance/liquipedia_icons)."""
    return os.path.join(current_app.instance_path, ICONS_DIR)


def local_icon(url: Optional[str]) -> Optional[str]:
    """Our URL of a Liquipedia icon once it is downloaded, else None (browsers never load liquipedia.net images)."""
    name = icon_name(url)
    return f"{ICON_ROUTE}{name}" if name and os.path.isfile(os.path.join(icons_dir(), name)) else None


def _icons_to_download(matches: list[dict[str, Any]]) -> list[str]:
    """Icon URLs the matches lists show: tournaments and teams without an OpenDota logo, not downloaded yet."""
    matcher = TeamMatcher()
    urls: list[str] = []
    for match in matches:
        for key in ("team1", "team2"):
            if not matcher.find(match[key], None)["logo_url"]:
                urls.append(match.get(f"{key}_icon") or "")
        urls.append((match.get("tournament") or {}).get("icon") or "")
    folder = icons_dir()
    wanted = dict.fromkeys(u for u in urls if icon_name(u))  # unique, in page order
    return [u for u in wanted if not os.path.isfile(os.path.join(folder, icon_name(u) or ""))]


def download_icons(matches: list[dict[str, Any]], background: bool = True) -> int:
    """Download the icons the matches lists need and do not have yet, one request per 2 seconds at most.

    At most MAX_ICON_DOWNLOADS per call; stops at the first 403/429 (Liquipedia is limiting us). A failed icon is
    asked again in the next run.

    Args:
        matches: Series as returned by parse_matches
        background: True for the cache job: page loads waiting for the limiter go first

    Returns:
        Number of icons saved
    """
    folder = icons_dir()
    os.makedirs(folder, exist_ok=True)
    saved = 0
    for url in _icons_to_download(matches)[:MAX_ICON_DOWNLOADS]:
        if is_blocked():
            break
        LIQUIPEDIA_REQUEST_LIMITER.acquire(background=background)
        try:
            resp = SESSION.get(url, headers=_headers(), timeout=30)
        except requests.RequestException as e:
            logger.warning(f"Liquipedia icon not downloaded: {e}")
            continue
        if resp.status_code in STOP_STATUSES:
            try:
                _check_blocked(resp)
            except LiquipediaBlocked:
                logger.warning(BLOCKED_MESSAGE)
                break
            logger.warning(f"HTTP {resp.status_code} from Liquipedia: icon downloads stopped until the next run")
            break
        content = resp.content
        image = resp.headers.get("Content-Type", "").startswith("image/")
        if resp.status_code != 200 or not image or len(content) > MAX_ICON_BYTES:
            logger.warning(f"Liquipedia icon not saved: HTTP {resp.status_code}, {len(content)} bytes")
            continue
        path = os.path.join(folder, icon_name(url) or "")
        with open(f"{path}.tmp", "wb") as f:
            f.write(content)
        os.replace(f"{path}.tmp", path)  # a page load never sees half a file
        saved += 1
    return saved


def _cached_matches() -> list[dict[str, Any]]:
    """Parsed series from Redis, fetched from Liquipedia when the cache is empty.

    A failure is cached for ERROR_CACHE_TTL and raised again from the cache, so a broken page or network
    does not turn every page load into a new Liquipedia request.
    """
    data = cached_json(CACHE_KEY, CACHE_TTL, lambda: {"matches": fetch_matches_from_liquipedia()}, ERROR_CACHE_TTL)
    matches: list[dict[str, Any]] = data["matches"]
    return matches


def normalize_team_name(name: str) -> str:
    """Name key that ignores case, punctuation, a "(stack)"-like note, a "Team" prefix and an "Esports" suffix.

    Liquipedia and OpenDota spell names differently: "Direborn Esports" / "DIREBORN", "LEGION (stack)" / "LEGION".
    """
    key = re.sub(r"\(.*?\)", "", name.lower())
    key = re.sub(r"[^a-z0-9]", "", key)
    key = key.removeprefix("team") if len(key) > len("team") else key
    return key.removesuffix("esports") or key


class TeamMatcher:
    """Finds a Liquipedia team in the teams table: exact name, then normalized name, then tag.

    Among equal keys the team with the latest match wins. The table is read once per instance.
    """

    def __init__(self) -> None:
        self.by_name: dict[str, tuple[int, Optional[str]]] = {}
        self.by_key: dict[str, tuple[int, Optional[str]]] = {}
        self.by_tag: dict[str, tuple[int, Optional[str]]] = {}
        rows = get_cache_db().execute(
            "SELECT team_id, name, tag, logo_url FROM teams ORDER BY COALESCE(last_match_time, 0), team_id"
        )
        for team_id, name, tag, logo_url in rows:
            team = (team_id, logo_url)
            if name:
                self.by_name[name.strip().lower()] = team
                if normalize_team_name(name):
                    self.by_key[normalize_team_name(name)] = team
            if tag:
                self.by_tag[tag.strip().lower()] = team

    def find(self, name: str, icon: Optional[str]) -> dict[str, Any]:
        """Team entry for the API: the name plus OpenDota team_id and logo_url when the name matches.

        Args:
            name: Team name on Liquipedia
            icon: Liquipedia icon URL: when the teams table has no logo, our copy of it (None until downloaded)

        Returns:
            name, team_id (None when not found) and logo_url
        """
        if name.upper() == "TBD":
            return {"name": name, "team_id": None, "logo_url": None}
        lower = name.strip().lower()
        team = self.by_name.get(lower) or self.by_key.get(normalize_team_name(name)) or self.by_tag.get(lower)
        team_id, logo_url = team if team else (None, None)
        return {"name": name, "team_id": team_id, "logo_url": logo_url or local_icon(icon)}


def _tournament_entry(tournament: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """Tournament for the API, with our copy of its icon (None until downloaded)."""
    return {**tournament, "icon": local_icon(tournament.get("icon"))} if tournament else None


def get_matches(now: Optional[int] = None) -> dict[str, list[dict[str, Any]]]:
    """Upcoming series soonest first and finished series newest first.

    Ongoing series (started, not finished) are in neither list.

    Args:
        now: Current unix time (for tests)

    Returns:
        `upcoming` and `finished` lists of series with start_time, best_of, team1, team2 (name, team_id, logo_url),
        tournament (name, url, icon or None); finished series also carry score1 and score2

    Raises:
        ConnectionError: If the series could not be loaded from Liquipedia
    """
    now = now if now is not None else int(time.time())
    matches = _cached_matches()
    matcher = TeamMatcher()
    teams: dict[str, dict[str, Any]] = {}

    def entry(match: dict[str, Any], with_score: bool) -> dict[str, Any]:
        for key in ("team1", "team2"):
            if match[key] not in teams:
                teams[match[key]] = matcher.find(match[key], match.get(f"{key}_icon"))
        result = {
            "start_time": match["start_time"],
            "best_of": match["best_of"],
            "team1": teams[match["team1"]],
            "team2": teams[match["team2"]],
            # .get: series cached by an older version have no tournament
            "tournament": _tournament_entry(match.get("tournament")),
        }
        if with_score:
            result["score1"] = match["score1"]
            result["score2"] = match["score2"]
        return result

    upcoming = sorted(
        (m for m in matches if not m["finished"] and m["start_time"] > now), key=lambda m: m["start_time"]
    )
    finished = sorted((m for m in matches if m["finished"]), key=lambda m: m["start_time"], reverse=True)
    return {
        "upcoming": [entry(m, with_score=False) for m in upcoming],
        "finished": [entry(m, with_score=True) for m in finished],
    }
