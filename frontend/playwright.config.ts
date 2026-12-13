import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

// Real browser against a real backend that this run starts: its own ports, an empty database and data dir,
// no AI and no speech service. Postgres must be up (see CLAUDE.md "Run"); the database is recreated here.
// Never the dev servers on 5173/8000 or the `chipr` database, so parallel worktrees can run e2e at once:
//   E2E_WEB_PORT / E2E_API_PORT (default 5180 / 8010) and CHIPR_TEST_DB (default chipr_e2e_<api port>).
// E2E_REUSE=1 reuses servers already listening on those ports (only ones you started for e2e).
const WEB = process.env.E2E_WEB_PORT ?? '5180'
const API = process.env.E2E_API_PORT ?? '8010'
const DB = process.env.CHIPR_TEST_DB ?? `chipr_e2e_${API}`
const DATA = resolve('e2e/.tmp', `data-${API}`)
const reuse = !!process.env.E2E_REUSE

const backend = [
  `.venv/bin/python scripts/fresh_db.py ${DB}`,
  `rm -rf ${DATA}`,
  `export DATABASE_URL=postgresql+asyncpg://chipr:chipr@127.0.0.1:54329/${DB} DATA_DIR=${DATA}`,
  `export LLM_BACKEND=${process.env.LLM_BACKEND ?? ''} ELEVENLABS_API_KEY= WHISPER_MODEL= CALIBRATION_ENABLED=false CORS_ORIGINS='["http://localhost:${WEB}"]'`,
  '.venv/bin/alembic upgrade head',
  `exec .venv/bin/uvicorn app.main:app --port ${API}`,
].join(' && ')

export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  expect: { timeout: 60_000 },
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'e2e/.report' }]],
  outputDir: 'e2e/.results',
  use: { baseURL: `http://localhost:${WEB}`, trace: 'retain-on-failure', video: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium', viewport: { width: 1440, height: 1000 } } }],
  webServer: [
    { command: `cd ../backend && ${backend}`, url: `http://localhost:${API}/api/health`, reuseExistingServer: reuse, timeout: 60_000 },
    { command: `VITE_API_URL=http://localhost:${API} npm run dev -- --port ${WEB} --strictPort`, url: `http://localhost:${WEB}`, reuseExistingServer: reuse, timeout: 60_000 },
  ],
})
