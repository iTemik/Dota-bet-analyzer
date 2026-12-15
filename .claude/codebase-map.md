# Codebase map (for Claude: rules the code doesn't show + where things live; grep for details)

Update this file in the same PR when a feature, module, cache key, table, job or rule below changes. One line per item.

## Run / check
- Backend tests `python -m pytest tests/ -q` (~85 s without Redis). Frontend `cd frontend && npx vitest run`. Lint `python -m pre_commit run --all-files` + `cd frontend && npm run lint` (CI fails on any error).
- `npm run dev` = check Redis, apply migrations, then flask :5000, celery worker (default), celery worker `-Q background`, celery beat, vite :5173 (proxies /api).
- Never edit `backend/VERSION`, `frontend/src/version.ts` or package versions: `.github/workflows/version.yml` bumps them on main.

## Rules
- HTTP only in `opendota.py` (`get_json`), `matches.py` (Liquipedia), `bookmakers.py` (Pari), `steam.py` (OpenID); `tests/test_network_guard.py` enforces it.
- One Redis limiter orders all OpenDota calls across processes; user calls go before `background=True`; background calls stop at the daily budget.
- Pick a request path: 1-3 calls the user waits for → in the route; many/per-player calls → Celery task + `ProgressReporter` via `task_store.start_task`, client follows `/stream-progress/<id>` then `/results/<id>`; data stale by clock → `@job` in `jobs.py` with `background=True`, routes read the cache and fetch only when cold.
- Caches: Redis TTL for volatile data, SQLite for finished matches/immutable data; TTL > job interval; errors cached 60 s as `{"error": ...}`; new Redis cache = `cache.cached_json`, never a new client.
- SQLite only through `db.get_cache_db()` / `db.get_user_db()`. New table/column: migration `YYYYMMDD_HHMMSS_name.sql` (split on `;`, none in comments, add-only, no down) + matching `*_schema.sql` (`test_migrations_match_schema.py`); only columns current code reads; every DB change needs Artem's approval.
- Routes: `jsonify` bypasses the response schema, so keep schemas in sync by hand; errors `api_error(status, Errors.X, e, **details)`; each error status needs `@bp.error_response` (`test_error_helpers.py`); validation errors are 422.
- Frontend: every JSON fetch through `api.ts` (`requestJson`/`postJson`/`putJson`/`patchJson`), only streams and the /version retry use raw `fetch`; colours only as `var(--token)` from `index.css` (`colourTokens.test.ts` fails on hex/rgb/hsl/named colours); every bar is `Bar`; all links share the global `a` style; dark only.

## Features (details: docs/features.md)
| Feature | Backend | Frontend | Entry |
|---|---|---|---|
| Compare | `stats.py`, `rosters.py`, `ratings.py`, `tasks.py`, `routes/statistics.py` | `App.tsx` (`handleCheck`), `urlState.ts` (hash history), `progress.ts`, `ComparisonTable`, `InsightsTable`, `roster.tsx` | GET /statistics → /stream-progress → /results, `#compare` |
| Player stats | `tasks.py` (`OutageGuard`), `task_store.py` | `ComparisonTable` | GET /statistics/players |
| Team meta, hero pool | `team_meta.py` (`load_team_games` in request, `compute_team_meta` in task) | `ComparisonTable` (Hero Pool), `InsightsTable` | /statistics meta params |
| Team score | none | `score.ts`, `scoreRules.ts` (rule lives in each row object), `ScorePanel`, `ScoreWeightsEditor`, `FavourTag` | `#weights` (localStorage `scoreSettings`) |
| Snapshots, predictions | `snapshots.py`, `predictions.py`, `routes/predictions.py` | `PredictionPanel/List/Detail`, `predictions.ts`, `recommended.ts`, `BetOutcome` | /snapshots, /predictions, `#predictions/<id>` |
| Head-to-head | `head_to_head.py` (cached team matches, 0-1 calls) | `HeadToHeadTable` | GET /predictions/<id>/head-to-head |
| Bookmaker odds | `bookmakers.py` (`find_odds`) | `PredictionPanel` button, `ScorePanel` value rows | GET /odds/pari |
| Heroes, Meta tab | `heroes.py`, `meta.py`, `routes/catalog.py` | `MetaTab`, `meta.ts` | /heroes, /heroes/meta, `#meta` |
| Matches | `matches.py` (Liquipedia parse, icons served from instance/, block page → 15 min pause, ended by a manual matches run, `TeamMatcher`), `liquipedia_contact.py` (User-Agent contact) | `MatchesTables` (Refresh matches button), `seriesTable`, `series.ts` | GET /matches, /matches/icons/<name> |
| Team search | `pro_players.py`, `teams_sync.py` | `TeamAutocomplete`, `useTeamInput.ts` | GET /teams/search |
| Data status, jobs | `jobs.py`, `celery_app.py` (beat 60 s), `routes/jobs.py` | `DataStatus` (+ Liquipedia contact form), `dataStatus.ts` | /jobs, /jobs/stream, POST /jobs/<name>/run, /settings/liquipedia-contact |
| Steam sign-in, own key | `auth.py`, `steam.py`, `key_vault.py`, `routes/auth.py` | `auth.ts`, `AccountMenu`, `GuestNote` | /auth/*, /account/opendota-key |

## Shared modules
| Module | Purpose |
|---|---|
| `__init__.py` | `create_app` (singleton unless test_config), registers routes, queues due jobs at startup |
| `config.py` | all env settings (Redis, rate limits, LIQUIPEDIA_CONTACT, SECRET_KEY, OWNER_STEAM_ID, OPENDOTA_API_KEY, PUBLIC_URL) |
| `routes/__init__.py` | `ApiBlueprint` (/api prefix, `bp.error_response`), `register_routes` |
| `opendota.py` | the only OpenDota HTTP: `get_json`, retries, limiter, user/site API keys (`use_api_key`) |
| `rate_limit.py` | `RateLimiter` (Redis, shared by all processes), `DailyLimitReached`, `report_waits` |
| `cache.py` | the one Redis db1 client `redis_client`, `cached_json` |
| `task_store.py` | `start_task`, `ProgressReporter`, progress pub/sub, results, matches/rank caches |
| `db.py` | the only SQLite connections |
| `models.py` | shared pydantic models (new ones go here) |
| `helpers.py` | `Errors` registry, `api_error`, explorer SQL builder |
| `schemas.py` | marshmallow schemas, some derived from pydantic |
| frontend `api.ts`, `types.ts`, `format.ts` | fetch helpers (throw `ApiError` with `code`/`details`), hand-written API shapes, `cell-pos`/`cell-neg` classes |

## Redis (db 0 = Celery; db 1 = everything else)
`progress:<task>` 1h, `progress-updates:<task>` pubsub, `results:<task>` 1h, `opendota:matches:<acc>:<days>` 1h, `opendota:rank:<acc>` 1d, `opendota:profile:<acc>` 1d, `opendota:player_heroes:<acc>:<days>` 1d, `opendota:short_lineup:<match>` 1d, `opendota:hero_stats:v2` 2h, `opendota:patches` 7d, `liquipedia:matches` 3h, `liquipedia:blocked` 15min, `bookmaker:pari:dota2` 5min, `steam:nonce:<n>` 10min, `job:<name>` status, `job:<name>:lock` 30min, `ratelimit:<name>:next|lock|day:YYYY-MM-DD`.

Jobs: pro_players 24h, heroes 7d, teams 24h (`?full=true`), hero_meta 1h, matches 1h (+ icon downloads).

## SQLite (`instance/`)
- `d2ba.sqlite` cache, deletable with its -wal/-shm (`backend/migrations/`): pro_players, teams, team_matches (+team_matches_sync), match_players, heroes, sync_state.
- `predictions.sqlite` user data, back up (`backend/migrations/predictions/`): team_snapshots, predictions (`user_id` NULL = before users), users (`steam_id` NULL = guest).

## Recipes
- New endpoint: route in the matching `routes/` module with `@bp.arguments`, `@bp.response`, one `@bp.error_response` per error status; add the code to `Errors`, the shape to `types.ts`, a docs/features.md line, tests for 200 + each error status.
- New cache job: fetch fn with `background` param; `@job(name, title, stale_after)` on `_run_x() -> str` in `jobs.py` (raise on empty data); DataStatus lists it with no frontend change.
- New OpenDota stat: check existing payloads (team matches, lineups, player matches) first; explorer SQL stays short (`match_id IN (...)` works, joins on matches fail).

## Tests
- pytest `conftest.py` autouse: resets the app singleton, patches roster/rating/team-meta loaders, startup jobs, retry sleep and limiter (each except its own test file); `no_real_http` fails any real request. Fixtures `app` (both DBs migrated), `client`.
- Mock HTTP at `backend.<module>.get_json`, `backend.opendota.requests.get` or `backend.matches.SESSION.get` (Liquipedia); Celery at `backend.routes.statistics.players_statistics_task`; Redis via `patch("backend.cache.redis_client")`; patch a dependency in the module that imports it.
- vitest next to each file, fixtures in `src/test/`; App tests leak polling intervals, so use unique task ids when counting fetches; assert a changed label's full text.
