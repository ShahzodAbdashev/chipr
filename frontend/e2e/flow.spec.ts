import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// 8 s test lesson: silence, tone ("speech"), a 1.5 s pause, tone, silence; the picture is dark from 4 s.
// No transcript: rule cuts + render only.
function makeLesson(): string {
  mkdirSync('e2e/.tmp', { recursive: true })
  const out = 'e2e/.tmp/lesson.mp4'
  const tone = 'if(between(t\\,1.5\\,3.5)+between(t\\,5\\,7)\\,0.4*sin(2*PI*330*t)\\,0)'
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
    '-f', 'lavfi', '-i', `aevalsrc=${tone}:s=48000:d=8`, '-vf', "eq=brightness=-0.6:enable='gte(t,4)'", '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
  return out
}

test('upload → analyze → review → update draft → report → export', async ({ page }) => {
  await page.goto('/')
  // demo mode has its own entry (#61); a real upload after it keeps nothing of the mock project (#59)
  await page.getByRole('button', { name: 'Try the demo' }).click()
  await expect(page).toHaveURL(/\/analyzing$/)
  await expect(page.getByText('lesson-04-raw.mp4').first()).toBeVisible()
  await page.goBack()
  await page.locator('input[type=file]').setInputFiles(makeLesson())

  // Analyzing: live progress from the backend, then the draft opens by itself
  await expect(page).toHaveURL(/\/analyzing/)
  await expect(page.getByText('lesson-04-raw.mp4')).toHaveCount(0)
  await expect(page).toHaveURL(/\/draft/, { timeout: 120_000 })

  // Draft: real edits from the backend, the rendered draft plays
  await expect(page.getByRole('heading', { name: /AI made \d+ edits/ })).toBeVisible()
  await expect(page.getByText('Silent intro', { exact: false }).first()).toBeVisible()
  await expect(page.getByText('Cleaned and leveled your voice')).toBeVisible()
  await expect(page.getByText(/0 to review/)).toBeVisible() // only suggestions need review; rule cuts are applied
  await expect(page.getByText(/Lesson 04|Tired stickman|Pop title · REST API|Calm tech loop/)).toHaveCount(0) // no mock data (#12–#14)
  const video = page.locator('video')
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=1$/)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(0)
  const draft1 = await video.evaluate((v: HTMLVideoElement) => v.duration)

  // clicking a card jumps the draft to just before that edit (#29): the pause is ~1 s into the draft
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 4 })
  await page.locator('article', { hasText: 'Long pause' }).first().locator('.dr-card__title').click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(1.5)
  await expect(page.getByRole('checkbox', { name: 'To review first' })).toBeChecked()

  await page.screenshot({ path: 'e2e/.shots/draft.png' })

  // chat re-edit is not built: the Director panel (#92) says so and never fakes a new draft (#12)
  await expect(page.getByRole('complementary', { name: 'Director' })).toContainText('No transcript, so only pauses were cut')
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveCount(0)

  // Before / After switch between the upload and the draft
  await page.getByRole('button', { name: 'Before' }).click()
  await expect(video).toHaveAttribute('src', /proxy\.mp4$/)
  await page.getByRole('button', { name: 'After' }).click()

  // Undo the long pause cut, then re-render: draft gets longer
  const update = page.getByRole('button', { name: 'Update draft' })
  await expect(update).toBeDisabled()
  const pause = page.locator('article', { hasText: 'Long pause' }).first()
  await pause.getByRole('button', { name: /^Undo/ }).click()
  await expect(pause).toContainText('Undone')
  await expect(page.getByText('Your changes are not in the video yet')).toBeVisible()
  await update.click()
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=2$/, { timeout: 120_000 })
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 30_000 }).toBeGreaterThan(draft1 + 1)

  // Reload keeps the real project (id in the URL), with the saved decision and the new draft (#18)
  await expect(page).toHaveURL(/\/draft\?p=\w+/)
  await page.reload()
  await expect(page.getByRole('heading', { name: /AI made \d+ edits/ })).toBeVisible()
  await expect(page.getByText('Lesson 04')).toHaveCount(0)
  await expect(pause).toContainText('Undone')
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=2$/)

  // keyboard review (#29): J goes to the first card, Y keeps it; then put it back as it was
  await page.keyboard.press('j')
  const current = page.locator('article:focus')
  const state = current.locator('.dr-card__state')
  const was = await state.innerText()
  await page.keyboard.press('y')
  await expect(state).toHaveText('Kept')
  await expect(page.getByRole('status').filter({ hasText: 'Saved · kept' })).toBeAttached()
  await page.keyboard.press(was === 'Undone' ? 'u' : 'y')
  await expect(state).toHaveText(was)

  // A Keep/Undo the server did not save is rolled back and says so (#20)
  await page.route('**/ops/*', (r) => r.fulfill({ status: 500, body: '{"detail":"down"}' }))
  const voice = page.locator('article', { hasText: 'Cleaned and leveled your voice' })
  await voice.getByRole('button', { name: /^Undo/ }).click()
  await expect(page.getByRole('alert')).toContainText('Not saved')
  await expect(voice).toContainText('Applied')
  await page.unroute('**/ops/*')

  // Report tab: quality and length from the backend
  await page.getByRole('tab', { name: 'Report' }).click()
  await expect(page.getByText(/Quality · \d+\/100/)).toBeVisible()
  await expect(page.getByText(/s shorter/)).toBeVisible()
  await expect(page.getByText(/Recommended \d\d:\d\d · Fits one video/)).toBeVisible()
  // a measured problem is a timed suggestion: its time plays the original there (#37)
  // (the Director panel shows the same suggestions, so look inside the Report tab)
  const report = page.getByRole('tabpanel')
  await expect(report.getByText(/is dark: brighten it/)).toBeVisible()
  await report.getByRole('button', { name: '00:04–00:08' }).click()
  await expect(video).toHaveAttribute('src', /proxy\.mp4$/)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 30_000 }).toBeGreaterThan(3.5)
  await page.getByRole('button', { name: 'After' }).click()
  await expect(page.getByText('AI cost · $0.00')).toBeVisible() // no Scribe/Claude in e2e (#44)
  await page.screenshot({ path: 'e2e/.shots/report.png' })

  // Pro mode: the same project on a timeline, in draft time
  await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
  const pro = page.locator('video')
  await expect(pro).toHaveAttribute('src', /draft\.mp4\?v=2$/)
  const timeline = page.getByRole('region', { name: 'Timeline' })
  await expect(timeline.getByRole('button', { name: /Silent intro/ }).first()).toBeVisible()
  await expect(timeline.getByRole('button', { name: /^\d\d:\d\d–\d\d:\d\d/ }).first()).toBeVisible() // a kept video segment
  await expect(timeline.getByRole('button', { name: 'Voice · cleaned and leveled' })).toBeVisible()
  await expect(page.getByText('Examples · sound effects are not built yet')).toHaveCount(0) // mock tabs are labeled, not shown by default

  // the undone pause is back in the video: clicking it selects it and seeks there
  const pauseClip = timeline.getByRole('button', { name: /Long pause/ }).first()
  await pauseClip.click()
  const selected = page.getByLabel('Selected edit')
  await expect(selected).toContainText('Undone')
  await expect.poll(() => pro.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5)
  await expect(page.getByTestId('timecode')).not.toHaveText('00:00:00:00')

  // keep it again from the editor -> re-render -> the pause is cut again, the draft gets shorter
  const proUpdate = timeline.getByRole('button', { name: 'Update draft' })
  await expect(proUpdate).toBeDisabled()
  await selected.getByRole('button', { name: 'Keep' }).click()
  await expect(selected).toContainText('Kept')
  await expect(timeline.getByText('Your changes are not in the video yet')).toBeVisible()
  await page.screenshot({ path: 'e2e/.shots/editor.png' })
  await proUpdate.click()
  await expect(pro).toHaveAttribute('src', /draft\.mp4\?v=3$/, { timeout: 120_000 })
  await expect.poll(() => pro.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 30_000 }).toBeLessThan(draft1 + 0.2)
  await expect(proUpdate).toBeDisabled()

  // Export: real full-quality render, downloadable
  await page.getByRole('link', { name: 'Export' }).click()
  await expect(page.getByRole('button', { name: /^YouTube/ })).toContainText('640×360') // the real output size (#14)
  await expect(page.getByLabel('Draft preview')).toHaveAttribute('src', /draft\.mp4\?v=3#t=1$/) // a real frame (#61)
  await page.getByRole('button', { name: /Export for YouTube/ }).click()
  const download = page.getByRole('link', { name: 'Download' })
  await expect(download).toHaveAttribute('href', /export\.mp4\?v=1&dl=lesson$/, { timeout: 120_000 })
  const res = await page.request.get((await download.getAttribute('href'))!)
  expect(res.status()).toBe(200)
  expect(res.headers()['content-disposition']).toBe('attachment; filename="lesson.mp4"')
  expect((await res.body()).length).toBeGreaterThan(10_000)
  await page.screenshot({ path: 'e2e/.shots/export.png' })

  // Draft's "Make Reels version" opens Export with 9:16 picked (#13)
  await page.getByRole('link', { name: 'Back to draft' }).click()
  await page.getByRole('link', { name: 'Make Reels version' }).click()
  await expect(page.getByRole('button', { name: /^Reels \/ Shorts/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /^Reels \/ Shorts/ })).toContainText('202×360')
  await expect(page.getByRole('button', { name: /Export for Reels/ })).toBeEnabled()

  // Delete my video (#43): inline confirm, then the files are gone and the link no longer opens the project
  const projectUrl = page.url().replace('/export', '/draft')
  await page.getByRole('button', { name: 'Delete video' }).click()
  const confirm = page.getByRole('group', { name: 'Confirm delete' })
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  await page.getByRole('button', { name: 'Delete video' }).click()
  await expect(confirm).toContainText('cannot be undone')
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('alert')).toContainText('deleted')
  expect((await page.request.get(res.url())).status()).toBe(404) // the export file is gone
  await page.goto(projectUrl)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('alert')).toContainText('does not exist')
})

test('a file that is not a video is refused at upload with a plain message (#41)', async ({ page }) => {
  mkdirSync('e2e/.tmp', { recursive: true })
  writeFileSync('e2e/.tmp/broken.mp4', 'not a video')
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles('e2e/.tmp/broken.mp4')
  await expect(page.getByRole('alert')).toContainText('This file could not be read as a video')
  await expect(page).toHaveURL(/\/$/)
})

test('a link to an unknown project goes back to Upload with a message', async ({ page }) => {
  await page.goto('/draft?p=doesnotexist')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('alert')).toContainText('does not exist')
})
