import { defineConfig } from '@playwright/test'

// Real browser against the real backend. Postgres must be up and migrated (see CLAUDE.md "Run").
// Running servers are reused; otherwise both are started here.
// E2E_WEB_PORT / E2E_API_PORT: run a second copy (e.g. another worktree) without touching the default servers.
const WEB = process.env.E2E_WEB_PORT ?? '5173'
const API = process.env.E2E_API_PORT ?? '8000'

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
    { command: `cd ../backend && CORS_ORIGINS='["http://localhost:${WEB}"]' .venv/bin/uvicorn app.main:app --port ${API}`, url: `http://localhost:${API}/api/health`, reuseExistingServer: true, timeout: 60_000 },
    { command: `VITE_API_URL=http://localhost:${API} npm run dev -- --port ${WEB} --strictPort`, url: `http://localhost:${WEB}`, reuseExistingServer: true, timeout: 60_000 },
  ],
})
