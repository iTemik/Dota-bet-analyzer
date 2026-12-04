# Claude Rules - Dota Bet Analyzer

**Type hints required, docstrings for public functions, PEP 8 snake_case, PascalCase classes.**
**Run `python -m pre_commit run --all-files` after ANY Python change. Windows PC: PowerShell only (no bash); cloud sessions (Linux): bash.**
**Minimize changes in CLAUDE.md. Keep it efficient for claude code only**

Module map, request/queue rules, caches, recipes: @codebase-map.md

## CRITICAL: Pre-Commit After Every Python Change
1. Verify venv: `.venv\Scripts\Activate.ps1` (check for `(.venv)` in prompt)
2. Run: `python -m pre_commit run --all-files`
3. Fix: `python -m black backend/` + `python -m isort backend/` + `python -m ruff check backend/ --fix`
4. Re-run until all pass

## Stack
- Backend: Python 3.14+ Flask + flask-smorest + Celery (port 5000)
- Frontend: React 19.2.0 + TS 5.9.3 + Vite (port 5173)
- DB: SQLite + Redis (localhost:6379)
- API Docs: Swagger UI at http://localhost:5000/api/swagger-ui
- Line length: 120 (Black/ESLint)

## Code Rules
- Type hints: All functions
- Docstrings: All public functions (Args, Returns)
- Schemas: Use marshmallow for validation (flask-smorest integration)
- Error JSON: `{status: int, code: str, message: str, details: dict}`
- REST prefix: `/api/`
- Python naming: snake_case functions, PascalCase classes
- TS naming: PascalCase components, camelCase functions

## Testing
- Run: `npm test`
- Test all public functions
- Test status codes: 200/201/400/404/500
- Reports: `test-results/*/junit.xml`
- Prod and tests db are separated

## Change Rules
- UI change → add/update vitest tests in same PR; if tests would be large, ask user before skipping
- New feature → add to docs/features.md Core Features
- DB: minimize new tables/columns; add only fields read by current code, extend later via migration
- OpenDota: minimize requests; cache frequent/immutable responses (SQLite for finished matches, Redis TTL for volatile data)
- HTTP: only `backend/opendota.py`, `backend/matches.py`, `backend/bookmakers.py` and `backend/steam.py` import `requests`; tests mock every request (enforced by `tests/test_network_guard.py`)
- PR description: follow [.github/pull_request_template.md](.github/pull_request_template.md): short Before/After, then API (by endpoint and JSON path), Backend, Frontend, DB and Other as separate bullet lists, one item per bullet (list every DB change, it needs owner approval); no player names

## PowerShell Only (Windows PC)
NO bash commands. Use: `Get-Content` (cat), `Select-String` (grep), `Get-ChildItem` (ls), `Set-Location` (cd)

## Commands
```powershell
.venv\Scripts\Activate.ps1              # Activate venv
python -m pre_commit run --all-files    # Pre-commit checks
python -m black backend/                # Format Python
python -m isort backend/                # Sort imports
python -m ruff check backend/ --fix     # Lint + fix
python -m pytest tests/ -q              # Run tests
npm run dev                             # Start Backend+Celery+Frontend (auto-checks Redis, applies DB migrations)
npm test                                # All tests
Get-Content backend/stats.py -Head 50   # View (PowerShell)
Select-String "pattern" backend/*.py    # Search
```

## Redis Setup (REQUIRED for `npm run dev`)
Redis must be running. **`npm run dev` will check automatically.**

## Pre-Commit Checks
Black (format 120), isort (imports), Ruff (lint E,F,W,I,B,C,RUF), type hints, trailing whitespace, YAML/JSON validation

## Error Handling
Always catch exceptions, return `api_error(status, Errors.X, e)` → JSON `{status, code, message, details}`
