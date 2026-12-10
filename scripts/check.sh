#!/usr/bin/env bash
# Everything CI checks, in one command: scripts/check.sh [--e2e]
#   backend: ruff, mypy, alembic check (on a throwaway DB), pytest · frontend: vitest, build · --e2e: Playwright
# Needs Postgres (backend/docker-compose.yml), backend/.venv and frontend/node_modules. Exit code = first failure.
# Parallel worktrees: the test databases are named after this checkout; E2E_WEB_PORT/E2E_API_PORT for e2e.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DB=chipr_check_$(printf %s "$ROOT" | sha1sum | cut -c1-8)
step() { printf '\n== %s\n' "$*"; }

cd "$ROOT/backend"
step ruff;   .venv/bin/ruff check app tests scripts
step mypy;   .venv/bin/mypy
step "alembic check ($DB)"
.venv/bin/python scripts/fresh_db.py "$DB"
trap '"$ROOT/backend/.venv/bin/python" "$ROOT/backend/scripts/fresh_db.py" "$DB" --drop' EXIT
DATABASE_URL=postgresql+asyncpg://chipr:chipr@127.0.0.1:54329/$DB .venv/bin/alembic upgrade head
DATABASE_URL=postgresql+asyncpg://chipr:chipr@127.0.0.1:54329/$DB .venv/bin/alembic check
step pytest; .venv/bin/pytest -q

cd "$ROOT/frontend"
step vitest; npm test --silent
step build;  npm run build --silent
if [ "${1:-}" = "--e2e" ]; then step playwright; npx playwright test; fi
printf '\nall checks passed\n'
