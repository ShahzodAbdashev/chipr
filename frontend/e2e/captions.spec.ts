import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

// #102: one-click caption looks, and the caption style picked on one video starts the next upload.
// e2e has no speech service: the clip brings its own transcript as a dev seed (pipeline.seed_transcript), placed in
// the data dir of the backend this run started (playwright.config.ts), so the pipeline makes a captions op.
function clipWithTranscript(): string {
  mkdirSync('e2e/.tmp/captions', { recursive: true })
  const out = 'e2e/.tmp/captions/talk.mp4'
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=4',
    '-f', 'lavfi', '-i', 'sine=f=330:d=4', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
  const words = ['Salom', 'bugun', 'REST', 'API', 'yozamiz'].map((w, i) => ({ w, start: 0.3 + i * 0.6, end: 0.8 + i * 0.6 }))
  const seeds = resolve('e2e/.tmp', `data-${process.env.E2E_API_PORT ?? '8010'}`, 'seeds')
  mkdirSync(seeds, { recursive: true })
  const sha = createHash('sha256').update(readFileSync(out)).digest('hex')
  writeFileSync(`${seeds}/${sha}.transcript.json`, JSON.stringify({ language: 'uzb', text: '', words, events: [] }))
  return out
}

async function upload(page: Page, file: string) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Choose file' }).click()
  await (await chooser).setFiles(file)
  await expect(page).toHaveURL(/\/draft\?p=\w+/, { timeout: 120_000 })
  return new URL(page.url()).searchParams.get('p')
}

// the draft's picture at 1.6 s (the words "REST API" are on screen), with nothing drawn over the player
async function frame(page: Page): Promise<Buffer> {
  await page.getByRole('tab', { name: 'Edits' }).click()
  const video = page.locator('video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(1)
  await video.evaluate((v: HTMLVideoElement) => new Promise((r) => { v.pause(); v.onseeked = r; v.currentTime = 1.6 }))
  await page.mouse.move(0, 0)
  return video.screenshot()
}

test('caption looks: pick one, update the draft; the next upload starts in that style; reset', async ({ page }) => {
  const clip = clipWithTranscript()
  await page.goto('/')
  await expect(page.getByRole('group', { name: 'Your caption style' })).toHaveCount(0) // nothing picked yet

  const a = await upload(page, clip)
  const video = page.locator('video')
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=1$/)
  const before = await frame(page)

  // Captions tab: three looks, none picked (the AI's default style), a preview line on the player
  await page.getByRole('tab', { name: 'Captions' }).click()
  const looks = page.getByRole('group', { name: 'Caption look' })
  for (const name of ['Clean', 'Bold highlight', 'Small low'])
    await expect(looks.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false')
  const preview = page.getByRole('img', { name: 'Caption preview' })
  await expect(preview).toBeVisible()
  await expect(preview.getByText('REST API')).toHaveCSS('color', 'rgb(63, 156, 251)') // blue highlight

  await looks.getByRole('button', { name: 'Bold highlight' }).click()
  await expect(looks.getByRole('button', { name: 'Bold highlight' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('group', { name: 'Caption highlight' }).getByRole('button', { name: 'Yellow' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('group', { name: 'Caption size' }).getByRole('button', { name: 'L' })).toHaveAttribute('aria-pressed', 'true')
  await expect(preview.getByText('REST API')).toHaveCSS('color', 'rgb(255, 214, 69)') // yellow, live
  await page.screenshot({ path: 'e2e/.shots/caption-looks.png' })

  // Update draft burns the new look into the video
  await expect(page.getByText('Your changes are not in the video yet')).toBeVisible()
  await page.getByRole('button', { name: 'Update draft' }).click()
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=2$/, { timeout: 120_000 })
  expect((await frame(page)).equals(before)).toBe(false)

  // Upload: the composer says which caption style the next video starts in
  await page.goto('/')
  const mine = page.getByRole('group', { name: 'Your caption style' })
  await expect(mine).toContainText('Bold highlight')
  await page.screenshot({ path: 'e2e/.shots/upload-caption-style.png' })

  // project B starts with A's caption style
  const b = await upload(page, clip)
  expect(b).not.toBe(a)
  await page.getByRole('tab', { name: 'Captions' }).click()
  await expect(page.getByRole('group', { name: 'Caption look' }).getByRole('button', { name: 'Bold highlight' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Your changes are not in the video yet')).toHaveCount(0) // Draft 1 already has it

  // Reset: the next upload starts in the default style again
  await page.goto('/')
  await mine.getByRole('button', { name: 'Reset' }).click()
  await expect(mine).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Drop it · Direct it · Ship it' })).toBeVisible()
  await expect(mine).toHaveCount(0)
})
