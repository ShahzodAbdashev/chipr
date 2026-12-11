import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

// Transcript tab (#101) against the real backend: an 8 s video whose transcript is a dev seed (found by file hash,
// as backend/data/seeds works), so the captions have words to select. No speech service, no AI.
const WORDS: [string, number, number][] = [['Salom', 1.0, 1.4], ["do'stlar", 1.5, 2.0], ['bugun', 2.1, 2.5], ['biz', 2.6, 2.9],
  ['Go', 3.0, 3.4], ['tilida', 4.6, 5.1], ['REST', 5.2, 5.6], ['API', 5.7, 6.1], ['yozamiz', 6.2, 6.9]]

function seededLesson(): string {
  mkdirSync('e2e/.tmp', { recursive: true })
  const out = 'e2e/.tmp/transcript-lesson.mp4'
  const tone = 'if(between(t\\,1\\,3.4)+between(t\\,4.6\\,6.9)\\,0.4*sin(2*PI*220*t)\\,0)'
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
    '-f', 'lavfi', '-i', `aevalsrc=${tone}:s=48000:d=8`, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
  const seeds = resolve('e2e/.tmp', `data-${process.env.E2E_API_PORT ?? '8010'}`, 'seeds') // the backend's DATA_DIR
  mkdirSync(seeds, { recursive: true })
  const sha = createHash('sha256').update(readFileSync(out)).digest('hex')
  const words = WORDS.map(([w, start, end]) => ({ w, start, end }))
  writeFileSync(`${seeds}/${sha}.transcript.json`, JSON.stringify({ language: 'uzb', text: WORDS.map((w) => w[0]).join(' '), words, events: [] }))
  return out
}

test('select 3 words in the Transcript, cut, update the draft, see it in Pro mode, undo', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles(seededLesson())
  await expect(page).toHaveURL(/\/draft/, { timeout: 120_000 })
  const video = page.locator('video')
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=1$/)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(0)
  const draft1 = await video.evaluate((v: HTMLVideoElement) => v.duration)

  // the Captions tab is now the Transcript
  await expect(page.getByRole('tab', { name: 'Captions' })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Transcript' }).click()
  const words = page.getByRole('group', { name: /^Transcript/ })
  await expect(words.getByText('bugun', { exact: true })).toBeVisible()

  // Fix text opens the line's word boxes at the selected word; Esc closes them
  await words.getByText('REST', { exact: true }).click()
  const bar = page.getByRole('toolbar', { name: 'Selected words' })
  await expect(bar).toContainText('1 word · ‘REST’')
  await bar.getByRole('button', { name: 'Fix text' }).click()
  await expect(page.getByLabel(/^Word \d+: REST$/)).toBeFocused()
  await page.getByLabel(/^Word \d+: REST$/).press('Escape')

  // mouse drag from word 1 to word 3 selects all three; the bar showing up does not move the words under the pointer
  await bar.getByRole('button', { name: 'Clear selection' }).click()
  await expect(bar).toHaveCount(0)
  const first = words.getByText('Salom', { exact: true })
  const a = (await first.boundingBox())!
  const b = (await words.getByText('bugun', { exact: true }).boundingBox())!
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await expect(bar).toContainText('1 word · ‘Salom’')
  expect((await first.boundingBox())!.y).toBe(a.y)
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect(bar).toContainText("3 words · ‘Salom do'stlar bugun’")
  expect((await first.boundingBox())!.y).toBe(a.y)

  // click a word, Shift+→ twice: three words; Cut
  await words.getByText('bugun', { exact: true }).click()
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await expect(bar).toContainText('3 words · ‘bugun biz Go’')
  await page.screenshot({ path: 'e2e/.shots/transcript-select.png' })
  await bar.getByRole('button', { name: 'Cut' }).click()
  await expect(bar).toHaveCount(0)
  await expect(words.getByText('bugun', { exact: true })).toHaveCount(0) // out of the transcript at once
  await expect(words.getByText('Salom', { exact: true })).toBeVisible()
  await expect(page.getByText('Your changes are not in the video yet')).toBeVisible()

  // the cut is an edit in the list, kept
  await page.getByRole('tab', { name: 'Edits' }).click()
  const card = page.locator('article', { hasText: "You cut: 'bugun biz Go'" })
  await expect(card).toContainText('Kept')

  // Update draft: those 1.3 s are gone from the video
  const update = page.getByRole('button', { name: 'Update draft' })
  await update.click()
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=2$/, { timeout: 120_000 })
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 30_000 }).toBeLessThan(draft1 - 1)

  // Pro mode: on the Cuts track
  await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
  const timeline = page.getByRole('region', { name: 'Timeline' })
  await expect(timeline.getByRole('button', { name: /You cut: 'bugun biz Go'/ })).toBeVisible()
  await page.goBack()

  // Undo it, update: the words are back in the video
  await card.getByRole('button', { name: /^Undo/ }).click()
  await expect(card).toContainText('Undone')
  await update.click()
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=3$/, { timeout: 120_000 })
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 30_000 }).toBeGreaterThan(draft1 - 0.2)
  await page.getByRole('tab', { name: 'Transcript' }).click()
  await expect(words.getByText('bugun', { exact: true })).toBeVisible()
})
