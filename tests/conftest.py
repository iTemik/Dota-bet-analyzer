import os
import shutil
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

import fakeredis
import pytest

# Add root directory to Python path so backend and scripts modules can be found
sys.path.insert(0, str(Path(__file__).parent.parent))
# Before any backend import: test runs log to logs/tests.log, never into the app's log
os.environ.setdefault("D2BA_LOG_FILE", "tests.log")

import backend
from backend import create_app
from scripts.init_d2ba_db import init_d2ba_db, init_predictions_db


@pytest.fixture(autouse=True)
def reset_app_singleton():
    """Reset the Flask app singleton before and after each test to prevent state pollution.

    This ensures that tests which call create_app() without parameters
    don't contaminate the global _app cache used by other tests.
    """
    backend._app = None
    yield
    backend._app = None


@pytest.fixture(autouse=True)
def fake_redis():
    """Every test gets an empty in-memory Redis as the app's one client, so tests never wait for or write to a real one.

    Tests that need a broken or mocked Redis still patch backend.cache.redis_client themselves.
    """
    from backend import cache

    client = fakeredis.FakeRedis()
    with patch.object(cache, "redis_client", client):
        yield client


@pytest.fixture(autouse=True)
def no_roster_requests(request):
    """Keep team statistics tests offline: roster resolution returns no recent lineup and no rating change by default.

    Tests of backend.rosters itself are not patched.
    """
    if request.module.__name__.endswith("test_rosters"):
        yield None
        return
    from backend.models import TeamRoster

    with (
        patch("backend.stats.resolve_roster", return_value=TeamRoster()) as mock_resolve,
        patch("backend.stats.window_rating_change", return_value=None),
    ):
        yield mock_resolve


@pytest.fixture(autouse=True)
def no_team_meta_requests():
    """Keep tests offline: no team meta games and no patch list are loaded (backend.team_meta is tested directly)."""
    with (
        patch("backend.stats.load_team_games", return_value=None) as mock_load,
        patch("backend.routes.catalog.latest_patch", return_value=None),
    ):
        yield mock_load


@pytest.fixture(autouse=True)
def no_startup_jobs(request):
    """Keep app startup offline: no cache job is queued (tested in test_jobs itself)."""
    if request.module.__name__.endswith("test_jobs"):
        yield None
        return
    with patch("backend.jobs.queue_due_jobs_on_startup") as mock_queue:
        yield mock_queue


@pytest.fixture(autouse=True)
def no_real_http():
    """Block real HTTP in every test: tests mock requests.get, so a request that reaches the network fails the test.

    The block raises inside the code under test and is reported again at teardown, because callers such as
    get_json turn any exception into an error result. Yields the list of blocked URLs; a test that
    checks the block itself clears it.
    """
    blocked: list[str] = []

    def block(_adapter, request, *args, **kwargs):
        blocked.append(request.url)
        raise RuntimeError(f"Real HTTP request in a test: {request.url}")

    with patch("requests.adapters.HTTPAdapter.send", block):
        yield blocked
    if blocked:
        pytest.fail(f"Test made real HTTP requests (mock requests.get instead): {blocked}")


@pytest.fixture(autouse=True)
def no_opendota_retry_wait():
    """Skip the real waits between repeated OpenDota requests (429, timeouts) in tests."""
    with patch("backend.opendota.time.sleep") as mock_sleep:
        yield mock_sleep


@pytest.fixture(autouse=True)
def no_rate_limit_wait(request):
    """Requests never wait for the shared OpenDota and Liquipedia limiters (tested in test_rate_limit itself)."""
    if request.module.__name__.endswith("test_rate_limit"):
        yield None
        return
    with (
        patch("backend.opendota.OPENDOTA_LIMITER.acquire") as mock_opendota,
        patch("backend.matches.LIQUIPEDIA_LIMITER.acquire"),
        patch("backend.matches.LIQUIPEDIA_REQUEST_LIMITER.acquire"),
    ):
        yield mock_opendota


@pytest.fixture
def app():
    """Create application for testing with isolated test database.

    This fixture:
    - Creates temporary directories for both main and d2ba databases
    - Initializes a clean database schema
    - Mocks external API calls
    - Cleans up all temporary files after test

    Returns:
        Flask app configured for testing
    """
    # Create temporary database directories with unique path for each test
    temp_dir = tempfile.mkdtemp()
    custom_instance = tempfile.mkdtemp()

    # Patch the API call to prevent real requests during app startup
    patcher = patch("backend.pro_players.fetch_pro_players_from_api")
    mock_fetch = patcher.start()
    mock_fetch.side_effect = ConnectionError("Mocked connection error to skip startup sync")

    app = create_app(
        {
            "TESTING": True,
            "DATABASE": os.path.join(temp_dir, "opendota.sqlite"),
        }
    )

    # Override instance path for d2ba database
    app.instance_path = custom_instance

    # Initialize d2ba database in custom instance path
    d2ba_path = os.path.join(custom_instance, "d2ba.sqlite")
    init_d2ba_db(d2ba_path)
    init_predictions_db(os.path.join(custom_instance, "predictions.sqlite"))

    patcher.stop()

    yield app

    # Cleanup: Remove temporary directories
    if os.path.exists(temp_dir):
        shutil.rmtree(temp_dir)
    if os.path.exists(custom_instance):
        shutil.rmtree(custom_instance)


@pytest.fixture
def client(app):
    """Create test client for making requests to the app.

    Returns:
        Flask test client
    """
    return app.test_client()
