import { defineConfig } from '@playwright/test'

// Real browser against the real backend. Postgres must be up and migrated (see CLAUDE.md "Run").
// Running servers are reused; otherwise both are started here.
export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  expect: { timeout: 60_000 },
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'e2e/.report' }]],
  outputDir: 'e2e/.results',
  use: { baseURL: 'http://localhost:5173', trace: 'retain-on-failure', video: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium', viewport: { width: 1440, height: 1000 } } }],
  webServer: [
    { command: 'cd ../backend && .venv/bin/uvicorn app.main:app --port 8000', url: 'http://localhost:8000/api/health', reuseExistingServer: true, timeout: 60_000 },
    { command: 'npm run dev -- --port 5173 --strictPort', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
  ],
})
