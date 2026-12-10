import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// 8 s test lesson: silence, tone ("speech"), a 1.5 s pause, tone, silence. No transcript: rule cuts + render only.
function makeLesson(): string {
  mkdirSync('e2e/.tmp', { recursive: true })
  const out = 'e2e/.tmp/lesson.mp4'
  const tone = 'if(between(t\\,1.5\\,3.5)+between(t\\,5\\,7)\\,0.4*sin(2*PI*330*t)\\,0)'
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
    '-f', 'lavfi', '-i', `aevalsrc=${tone}:s=48000:d=8`, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
  return out
}

test('upload → analyze → review → update draft → report → export', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles(makeLesson())

  // Analyzing: live progress from the backend, then the draft opens by itself
  await expect(page).toHaveURL(/\/analyzing/)
  await expect(page).toHaveURL(/\/draft/, { timeout: 120_000 })

  // Draft: real edits from the backend, the rendered draft plays
  await expect(page.getByRole('heading', { name: /AI made \d+ edits/ })).toBeVisible()
  await expect(page.getByText('Silent intro', { exact: false }).first()).toBeVisible()
  await expect(page.getByText('Cleaned and leveled your voice')).toBeVisible()
  await expect(page.getByText(/0 to review/)).toBeVisible() // only suggestions need review; rule cuts are applied
  const video = page.locator('video')
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=1$/)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(0)
  const draft1 = await video.evaluate((v: HTMLVideoElement) => v.duration)

  await page.screenshot({ path: 'e2e/.shots/draft.png' })

  // Before / After switch between the upload and the draft
  await page.getByRole('button', { name: 'Before' }).click()
  await expect(video).toHaveAttribute('src', /proxy\.mp4$/)
  await page.getByRole('button', { name: 'After' }).click()

  // Undo the long pause cut, then re-render: draft gets longer
  const update = page.getByRole('button', { name: 'Update draft' })
  await expect(update).toBeDisabled()
  const pause = page.locator('article', { hasText: 'Long pause' }).first()
  await pause.getByRole('button', { name: 'Undo' }).click()
  await expect(pause).toContainText('Undone')
  await expect(page.getByText('Your changes are not in the video yet')).toBeVisible()
  await update.click()
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=2$/, { timeout: 120_000 })
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 30_000 }).toBeGreaterThan(draft1 + 1)

  // Report tab: quality and length from the backend
  await page.getByRole('tab', { name: 'Report' }).click()
  await expect(page.getByText(/Quality · \d+\/100/)).toBeVisible()
  await expect(page.getByText(/s shorter/)).toBeVisible()
  await page.screenshot({ path: 'e2e/.shots/report.png' })

  // Export: real full-quality render, downloadable
  await page.getByRole('link', { name: 'Export' }).click()
  await page.getByRole('button', { name: /Export for YouTube/ }).click()
  const download = page.getByRole('link', { name: 'Download' })
  await expect(download).toHaveAttribute('href', /export\.mp4\?v=1$/, { timeout: 120_000 })
  const res = await page.request.get((await download.getAttribute('href'))!)
  expect(res.status()).toBe(200)
  expect(res.headers()['content-disposition']).toContain('attachment')
  expect((await res.body()).length).toBeGreaterThan(10_000)
  await page.screenshot({ path: 'e2e/.shots/export.png' })
})
