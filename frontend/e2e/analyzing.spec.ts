import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// The dev seed lesson (scripts/make_seed.py). e2e has no seed transcript, no AI and no speech service, so Speech,
// Animation and Music are skipped with a reason and the rest runs for real.
const SEED = '../backend/data/seeds/lesson.mp4'

test('analyzing: an activity feed of pipeline steps, then the draft link', async ({ page }) => {
  if (!existsSync(SEED)) execFileSync('.venv/bin/python', ['scripts/make_seed.py'], { cwd: '../backend' })

  // hold the project fetch that opens the draft, so the finished feed stays on screen to be read
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  await page.route('**/api/projects/*', async (r) => { if (r.request().method() === 'GET') await gate; await r.continue() })

  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles(SEED)
  await expect(page).toHaveURL(/\/analyzing/)
  const feed = page.getByRole('list', { name: 'What the AI is doing' })
  const step = (name: string) => feed.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) })
  await expect(step('Orchestrator')).toBeVisible()

  const open = page.getByRole('link', { name: 'Open the draft' })
  await expect(open).toBeVisible({ timeout: 150_000 })
  await expect(page.getByRole('heading', { name: 'Your draft is ready' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Draft builder · Done')

  // done steps: one "what I did" line, the rest behind it
  await expect(step('Orchestrator')).toContainText(/\d+×\d+ · \d+ s/)
  await expect(step('Tone agent')).toContainText(/Done\s*\d+ long pauses/)
  await expect(step('Cut agent')).toContainText(/\d+ rule cuts/)
  const draft = step('Draft builder')
  await expect(draft).toContainText(/Draft 1 ready · \d+ s/)
  await expect(draft.getByText(/rendering Draft 1/)).toBeHidden()
  await draft.getByText(/Draft 1 ready/).click()
  await expect(draft.getByText(/\d+ edits · rendering Draft 1/)).toBeVisible()
  // skipped steps say why
  await expect(step('Speech agent')).toContainText('Skipped · No ELEVENLABS_API_KEY or WHISPER_MODEL set')
  await expect(step('Animation agent')).toContainText('Skipped · Needs a transcript and LLM_BACKEND')
  await expect(step('Music agent')).toContainText('Skipped · Not built yet')
  await expect(feed.getByText('Failed')).toHaveCount(0)
  await page.screenshot({ path: 'e2e/.shots/analyzing.png', fullPage: true })

  await open.click()
  release()
  await expect(page).toHaveURL(/\/draft/)
  await expect(page.getByRole('heading', { name: /AI made \d+ edits/ })).toBeVisible()
})
