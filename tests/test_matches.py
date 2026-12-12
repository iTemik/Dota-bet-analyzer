"""Tests for the Liquipedia matches list (backend.matches) and GET /api/matches."""

import json
import os
import sqlite3
from unittest.mock import MagicMock, patch

import pytest
import requests

from backend.matches import (
    BLOCK_PAUSE,
    BLOCKED_KEY,
    CACHE_KEY,
    CACHE_TTL,
    ERROR_CACHE_TTL,
    ICONS_DIR,
    MAX_ICON_DOWNLOADS,
    PROJECT_URL,
    UNBLOCK_URL,
    LiquipediaBlocked,
    TeamMatcher,
    download_icons,
    icon_name,
    normalize_team_name,
    parse_matches,
    refresh_matches,
    user_agent,
    warn_if_no_contact,
)

NOW = 1_800_000_000


def team(name: str, short: str, page: bool = True, dark_icon: bool = False) -> str:
    """Liquipedia team block: the name link title is the full name; a team without a wiki page has a redlink."""
    title = name if page else f"{name} (page does not exist)"
    icons = (
        f'<span class="team-template-image-icon"><a title="{title}"><img alt="" src="/img/{short}.png" /></a></span>'
    )
    if dark_icon:
        icons = (
            f'<span class="team-template-lightmode"><img src="/img/{short}-light.png" /></span>'
            f'<span class="team-template-darkmode"><img src="/img/{short}-dark.png" /></span>'
        )
    return (
        f'<div class="block-team">{icons}<span class="name"><a href="/dota2/x" title="{title}">{short}</a></span></div>'
    )


TBD = (
    '<div class="block-team"><span class="team-template-image-icon"><i class="far fa-users"></i></span>'
    '<span class="name">TBD</span></div>'
)


LEAGUE = "Some League 2:3 Bo5 Cup"
LEAGUE_URL = "https://liquipedia.net/dota2/Some_League/Cup"


def tournament_block(name: str) -> str:
    """Tournament line under a series: light and dark icons, then the name link (trimmed real markup)."""
    icons = "".join(
        f'<span class="league-icon-small-image {mode}"><a href="/dota2/Some_League/Cup#Day" title="Some League/Cup">'
        f'<img alt="" src="/img/league-{mode}.png" /></a></span>'
        for mode in ("lightmode", "darkmode")
    )
    return (
        f'<div class="match-ticker-card-tournament"><span>{icons}</span>'
        '<span class="match-ticker-card-tournament-wrapper"><span class="match-ticker-card-tournament-name">'
        f'<a href="/dota2/Some_League/Cup#Day" title="Some League/Cup">{name}</a></span></span></div>'
    )


def opponent(team_html: str, score: str, winner: bool = False) -> str:
    """Opponent block of a match card: the team, then its map score ("" before the series, "FF"/"W" forfeit)."""
    css = "match-ticker-card&#95;&#95;opponent" + (" winner" if winner else "")
    return f'<div class="{css}">{team_html}<div>{score}</div></div>'


def match_info(
    team1: str,
    team2: str,
    start: int,
    score: str,
    best_of: str = "Bo3",
    finished: bool = False,
    tournament: str = f"{LEAGUE} - October 26",
) -> str:
    """One series card of the Liquipedia match ticker (trimmed real markup); an empty tournament leaves it out."""
    done = ' data-finished="finished"' if finished else ""
    left, right = score.split(":") if ":" in score else ("", "")
    return (
        '<div class="match-ticker-card"><div class="match-ticker-card&#95;&#95;header">'
        f'<span class="match-info-countdown"><span class="timer-object" data-format="compact" data-timestamp="{start}"'
        f'{done}>Oct 26 - 12:00 <abbr title="Singapore Time (UTC+8)">SGT</abbr></span></span>'
        f"<div>Playoffs{' - ' + best_of if best_of else ''}</div></div>"
        f'<div class="match-ticker-card&#95;&#95;opponents">{opponent(team1, left)}{opponent(team2, right)}</div>'
        f"{tournament_block(tournament) if tournament else ''}</div>"
    )


PAGE = (
    # Upcoming tab
    '<div data-filter-expansion-template="type=upcoming"><div class="">'
    + match_info(team("Team Alpha", "Alpha"), team("Beta Squad", "BETA", page=False), NOW + 7200, "vs")
    + match_info(team("Gamma", "GAM", dark_icon=True), team("Team Alpha", "Alpha"), NOW + 3600, "vs", "Bo5")
    + match_info(TBD, TBD, NOW + 9000, "vs", "", tournament="")
    + '</div></div><div class="toggle-area-content-inactive" data-toggle-area-content="2">'
    # Recent tab
    + match_info(team("Beta Squad", "BETA"), team("Delta", "DEL"), NOW - 9000, "2:1", finished=True)
    + match_info(team("Gamma", "GAM"), team("Team Alpha", "Alpha"), NOW - 20000, "0:2", finished=True)
    + match_info(team("Delta", "DEL"), team("Gamma", "GAM"), NOW - 30000, "FF:W", "", True, f"{LEAGUE} - Playoffs")
    + '<div class="match-ticker-card"><span class="timer-object" data-timestamp="1">x</span></div></div>'
)


def icon(short: str) -> str:
    return f"https://liquipedia.net/img/{short}.png"


def league(stage: str = "", api_icon: bool = False) -> dict:
    """Parsed tournament: the day suffix is dropped, a stage like "Playoffs" kept, the dark mode icon taken.

    With api_icon, as GET /api/matches gives it before the icon is downloaded: no icon.
    """
    url = None if api_icon else icon("league-darkmode")
    return {"name": f"{LEAGUE}{stage}", "url": f"{LEAGUE_URL}#Day", "icon": url}


def test_parse_matches():
    matches = parse_matches(PAGE)

    def series(start, team1, team2, icon1, icon2, best_of=3, finished=False, score1=None, score2=None, tour=...):
        tour = league() if tour is ... else tour
        return {"start_time": start, "best_of": best_of, "team1": team1, "team2": team2, "team1_icon": icon1,
                "team2_icon": icon2, "tournament": tour, "finished": finished, "score1": score1,
                "score2": score2}  # fmt: skip

    assert matches == [
        series(NOW + 7200, "Team Alpha", "Beta Squad", icon("Alpha"), icon("BETA")),
        series(NOW + 3600, "Gamma", "Team Alpha", icon("GAM-dark"), icon("Alpha"), best_of=5),
        # No tournament line
        series(NOW + 9000, "TBD", "TBD", None, None, best_of=None, tour=None),
        series(NOW - 9000, "Beta Squad", "Delta", icon("BETA"), icon("DEL"), finished=True, score1=2, score2=1),
        series(NOW - 20000, "Gamma", "Team Alpha", icon("GAM"), icon("Alpha"), finished=True, score1=0, score2=2),
        # Forfeit: no map score
        series(
            NOW - 30000,
            "Delta",
            "Gamma",
            icon("DEL"),
            icon("GAM"),
            best_of=None,
            finished=True,
            tour=league(" - Playoffs"),
        ),
    ]


@pytest.mark.parametrize(
    ("liquipedia", "opendota"),
    [
        ("Direborn Esports", "DIREBORN"),
        ("LEGION (stack)", "LEGION"),
        ("Pibbles Corp", "Pibbles Corp."),
        ("The Bot$", "The Bot^$"),
        ("Selva Esports", "Selva Esports "),
        ("Team Spirit", "Spirit"),
    ],
)
def test_normalize_team_name_matches_spellings(liquipedia, opendota):
    assert normalize_team_name(liquipedia) == normalize_team_name(opendota)


def test_normalize_team_name_keeps_short_names():
    assert normalize_team_name("Team") == "team"
    assert normalize_team_name("Esports") == "esports"


def test_team_matcher_prefers_exact_name_then_latest_team(app):
    db = sqlite3.connect(f"{app.instance_path}/d2ba.sqlite")
    db.executemany(
        "INSERT INTO teams (team_id, name, tag, logo_url, last_match_time) VALUES (?, ?, ?, ?, ?)",
        [
            (1, "LEGION", "LEGION", "https://logo/new.png", 200),
            (2, "Legion", "Legion", "https://logo/old.png", 100),
            (3, "Liquid", "TL", None, 300),
        ],
    )
    db.commit()
    db.close()

    with app.app_context():
        matcher = TeamMatcher()
        assert matcher.find("LEGION (stack)", None)["team_id"] == 1
        assert matcher.find("legion", None)["team_id"] == 1
        # No logo in the table and the Liquipedia icon not downloaded: no logo
        assert matcher.find("TL", icon("TL")) == {"name": "TL", "team_id": 3, "logo_url": None}
        assert matcher.find("Unknown", None) == {"name": "Unknown", "team_id": None, "logo_url": None}
        assert matcher.find("TBD", "https://lp/x.png")["team_id"] is None


class FakeRedis:
    """In-memory stand-in for the Redis client (get/setex)."""

    def __init__(self) -> None:
        self.store: dict[str, bytes] = {}
        self.ttls: dict[str, int] = {}

    def get(self, key: str):
        return self.store.get(key)

    def setex(self, key: str, ttl: int, value: str) -> None:
        self.store[key] = value.encode()
        self.ttls[key] = ttl


@pytest.fixture
def fake_redis():
    redis = FakeRedis()
    with patch("backend.cache.redis_client", redis):
        yield redis


@pytest.fixture
def known_teams(app):
    """Teams table rows the Liquipedia names are matched against."""
    db = sqlite3.connect(f"{app.instance_path}/d2ba.sqlite")
    db.executemany(
        "INSERT INTO teams (team_id, name, tag, logo_url, last_match_time) VALUES (?, ?, ?, ?, ?)",
        [
            (11, "Team Alpha", "Alpha", "https://logo/alpha.png", 100),
            (22, "Beta Squad", "BETA", None, 100),
            (33, "Gamma", "GAM", "https://logo/gamma.png", 50),
            (34, "Gamma Old", "GAM", "https://logo/gamma-old.png", 10),
        ],
    )
    db.commit()
    db.close()


def liquipedia_response(html: str, status: int = 200, text: str = "") -> MagicMock:
    response = MagicMock(status_code=status, text=text)
    response.json.return_value = {"parse": {"title": "Liquipedia:Matches", "text": html}}
    return response


def get_matches(client, response):
    with (
        patch("backend.matches.SESSION.get", return_value=response) as get,
        patch("backend.matches.time.time", return_value=NOW),
    ):
        return client.get("/api/matches"), get


def test_lists_upcoming_and_finished(client, fake_redis, known_teams):
    response, get = get_matches(client, liquipedia_response(PAGE))

    assert response.status_code == 200
    alpha = {"name": "Team Alpha", "team_id": 11, "logo_url": "https://logo/alpha.png"}
    # No logo in the teams table, or not in it at all: our copy of the Liquipedia icon, none before it is downloaded
    beta = {"name": "Beta Squad", "team_id": 22, "logo_url": None}
    gamma = {"name": "Gamma", "team_id": 33, "logo_url": "https://logo/gamma.png"}
    delta = {"name": "Delta", "team_id": None, "logo_url": None}
    tbd = {"name": "TBD", "team_id": None, "logo_url": None}
    assert response.get_json() == {
        "upcoming": [
            {
                "start_time": NOW + 3600,
                "best_of": 5,
                "team1": gamma,
                "team2": alpha,
                "tournament": league(api_icon=True),
            },
            {
                "start_time": NOW + 7200,
                "best_of": 3,
                "team1": alpha,
                "team2": beta,
                "tournament": league(api_icon=True),
            },
            {"start_time": NOW + 9000, "best_of": None, "team1": tbd, "team2": tbd, "tournament": None},
        ],
        "finished": [
            {
                "start_time": NOW - 9000,
                "best_of": 3,
                "team1": beta,
                "team2": delta,
                "tournament": league(api_icon=True),
                "score1": 2,
                "score2": 1,
            },
            {
                "start_time": NOW - 20000,
                "best_of": 3,
                "team1": gamma,
                "team2": alpha,
                "tournament": league(api_icon=True),
                "score1": 0,
                "score2": 2,
            },
            {
                "start_time": NOW - 30000,
                "best_of": None,
                "team1": delta,
                "team2": gamma,
                "tournament": league(" - Playoffs", api_icon=True),
                "score1": None,
                "score2": None,
            },
        ],
    }
    assert get.call_count == 1
    assert get.call_args.kwargs["params"]["page"] == "Liquipedia:Matches"
    assert get.call_args.kwargs["headers"]["User-Agent"] == user_agent()
    assert get.call_args.kwargs["headers"]["Accept-Encoding"] == "gzip"


def test_second_call_uses_cache(client, fake_redis, known_teams):
    get_matches(client, liquipedia_response(PAGE))
    response, get = get_matches(client, liquipedia_response(""))

    assert len(response.get_json()["upcoming"]) == 3
    assert get.call_count == 0


def test_liquipedia_error_returns_503_and_is_cached(client, fake_redis):
    response, _ = get_matches(client, liquipedia_response("", status=429))

    assert response.status_code == 503
    assert response.get_json()["code"] == "FAILED_TO_FETCH_MATCHES"
    assert fake_redis.ttls[CACHE_KEY] == ERROR_CACHE_TTL

    response, get = get_matches(client, liquipedia_response(PAGE))
    assert response.status_code == 503
    assert get.call_count == 0


def test_network_error_returns_503(client, fake_redis):
    with patch("backend.matches.SESSION.get", side_effect=requests.ConnectionError("down")):
        response = client.get("/api/matches")

    assert response.status_code == 503


def test_unexpected_answer_returns_503(client, fake_redis):
    response = MagicMock(status_code=200)
    response.json.return_value = {"error": {"code": "missingtitle"}}

    response, _ = get_matches(client, response)

    assert response.status_code == 503
    assert json.loads(fake_redis.store[CACHE_KEY])["error"]


def test_works_without_redis(client, known_teams):
    broken = MagicMock()
    broken.get.side_effect = ConnectionError("no redis")
    broken.setex.side_effect = ConnectionError("no redis")
    with patch("backend.cache.redis_client", broken):
        response, get = get_matches(client, liquipedia_response(PAGE))

    assert response.status_code == 200
    assert get.call_count == 1


def test_series_cached_without_tournament(client, fake_redis):
    """Series cached by a version before tournaments were parsed are served with a null tournament."""
    cached = {"start_time": NOW + 60, "best_of": 3, "team1": "A", "team2": "B", "team1_icon": None,
              "team2_icon": None, "finished": False, "score1": None, "score2": None}  # fmt: skip
    fake_redis.setex(CACHE_KEY, 600, json.dumps({"matches": [cached]}))

    response, _ = get_matches(client, liquipedia_response(""))

    assert response.get_json()["upcoming"][0]["tournament"] is None


def test_refresh_matches_caches_a_background_fetch(fake_redis):
    with (
        patch("backend.matches.SESSION.get", return_value=liquipedia_response(PAGE)),
        patch("backend.matches.LIQUIPEDIA_LIMITER.acquire") as acquire,
    ):
        matches = refresh_matches(background=True)
    assert matches == parse_matches(PAGE)
    acquire.assert_called_once_with(background=True)
    assert fake_redis.ttls[CACHE_KEY] == CACHE_TTL


def test_user_agent_names_project_and_contact(app):
    with patch("backend.matches.Config.LIQUIPEDIA_CONTACT", "me@example.com"):
        assert user_agent().endswith(f" ({PROJECT_URL}; me@example.com)")  # no app context: the env var only
    with patch("backend.matches.Config.LIQUIPEDIA_CONTACT", ""):
        assert user_agent().startswith("DotaBetAnalyzer/")
        assert user_agent().endswith(f" ({PROJECT_URL})")
        with app.app_context():
            assert user_agent().endswith(f" ({PROJECT_URL})")
            with patch("backend.matches.contact_status", return_value={"source": "email", "contact": "a@b.cc"}):
                assert user_agent().endswith(f" ({PROJECT_URL}; a@b.cc)")


@pytest.mark.parametrize(("source", "warns"), [("none", True), ("steam", True), ("email", False), ("env", False)])
def test_warns_without_contact_email(source, warns):
    with (
        patch("backend.matches.contact_status", return_value={"source": source, "contact": None}),
        patch("backend.matches.logger") as logger,
    ):
        warn_if_no_contact()
    assert logger.warning.called == warns


def test_icon_name_only_for_liquipedia_images():
    assert icon_name(icon("BETA")) == icon_name(icon("BETA"))
    assert icon_name(icon("BETA")).endswith(".png")
    assert icon_name(icon("BETA")) != icon_name(icon("DEL"))
    assert icon_name("https://example.com/img/x.png") is None
    assert icon_name("https://liquipedia.net/img/x.svg") is None
    assert icon_name(None) is None


def image_response(status: int = 200, content_type: str = "image/png", content: bytes = b"png") -> MagicMock:
    return MagicMock(status_code=status, headers={"Content-Type": content_type}, content=content, text="")


def test_download_icons_saves_missing_ones_once(app, known_teams):
    """Teams with an OpenDota logo and TBD need no icon; the league's dark icon is one file for every series."""
    with (
        app.app_context(),
        patch("backend.matches.SESSION.get", return_value=image_response()) as get,
        patch("backend.matches.LIQUIPEDIA_REQUEST_LIMITER.acquire") as acquire,
    ):
        assert download_icons(parse_matches(PAGE)) == 3
        assert download_icons(parse_matches(PAGE)) == 0

    assert [c.args[0] for c in get.call_args_list] == [icon("BETA"), icon("league-darkmode"), icon("DEL")]
    assert get.call_args.kwargs["headers"]["User-Agent"] == user_agent()
    assert acquire.call_count == 3
    acquire.assert_called_with(background=True)
    saved = sorted(os.listdir(os.path.join(app.instance_path, ICONS_DIR)))
    assert saved == sorted(icon_name(icon(s)) for s in ("BETA", "league-darkmode", "DEL"))


def test_download_icons_stops_on_429_and_skips_bad_answers(app, known_teams):
    answers = [image_response(content_type="text/html"), image_response(status=429)]
    with (
        app.app_context(),
        patch("backend.matches.SESSION.get", side_effect=answers) as get,
        patch("backend.matches.LIQUIPEDIA_REQUEST_LIMITER.acquire"),
    ):
        assert download_icons(parse_matches(PAGE)) == 0

    assert get.call_count == 2  # the third icon is not asked for after the 429
    assert os.listdir(os.path.join(app.instance_path, ICONS_DIR)) == []


def test_download_icons_caps_one_run(app):
    many = [{"team1": f"T{i}", "team2": "TBD", "team1_icon": icon(f"T{i}"), "team2_icon": None} for i in range(40)]
    with (
        app.app_context(),
        patch("backend.matches.SESSION.get", return_value=image_response()) as get,
        patch("backend.matches.LIQUIPEDIA_REQUEST_LIMITER.acquire"),
    ):
        assert download_icons(many) == MAX_ICON_DOWNLOADS
    assert get.call_count == MAX_ICON_DOWNLOADS


def test_downloaded_icons_are_served_by_us(client, app, fake_redis, known_teams):
    folder = os.path.join(app.instance_path, ICONS_DIR)
    os.makedirs(folder)
    for short in ("BETA", "league-darkmode"):
        with open(os.path.join(folder, icon_name(icon(short))), "wb") as f:
            f.write(b"png")

    response, _ = get_matches(client, liquipedia_response(PAGE))

    upcoming = response.get_json()["upcoming"]
    beta_url = f"/api/matches/icons/{icon_name(icon('BETA'))}"
    assert upcoming[1]["team2"]["logo_url"] == beta_url
    assert upcoming[1]["tournament"]["icon"] == f"/api/matches/icons/{icon_name(icon('league-darkmode'))}"
    assert response.get_json()["finished"][0]["team2"]["logo_url"] is None  # Delta's icon not downloaded
    image = client.get(beta_url)
    assert image.status_code == 200
    assert image.data == b"png"
    assert image.mimetype == "image/png"


@pytest.mark.parametrize("name", ["0123456789abcdef0123.png", "0123456789abcdef0123.svg", "d2ba.sqlite"])
def test_unknown_icon_returns_404(client, name):
    response = client.get(f"/api/matches/icons/{name}")

    assert response.status_code == 404
    assert response.get_json()["code"] == "ICON_NOT_FOUND"


BLOCK_PAGE = "<h1>Rate Limited</h1><p>Your IP address has been temporarily blocked from accessing Liquipedia</p>"


def test_block_page_pauses_requests_and_says_how_to_unblock(client, fake_redis):
    response, _ = get_matches(client, liquipedia_response("", status=429, text=BLOCK_PAGE))

    assert response.status_code == 429
    data = response.get_json()
    assert data["code"] == "LIQUIPEDIA_BLOCKED"
    assert data["message"].startswith("Liquipedia has temporarily blocked this IP address")
    assert "CAPTCHA" in data["message"]
    assert data["details"]["unblock_url"] == UNBLOCK_URL
    assert fake_redis.ttls[BLOCKED_KEY] == BLOCK_PAUSE

    # The job does not ask again while the pause lasts
    with patch("backend.matches.SESSION.get") as get:
        with pytest.raises(LiquipediaBlocked):
            refresh_matches(background=True)
    get.assert_not_called()


def test_download_icons_stops_at_block_page(app, fake_redis, known_teams):
    with (
        app.app_context(),
        patch("backend.matches.SESSION.get", return_value=image_response(status=403)) as get,
    ):
        get.return_value.text = BLOCK_PAGE
        assert download_icons(parse_matches(PAGE)) == 0
        assert get.call_count == 1
        assert download_icons(parse_matches(PAGE)) == 0  # paused: no request at all
    assert get.call_count == 1
    assert BLOCKED_KEY in fake_redis.store
