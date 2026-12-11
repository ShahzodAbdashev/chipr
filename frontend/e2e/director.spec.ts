import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

// Director panel (#92) on Draft and Editor against the real backend: the AI's report as the first message, then a
// composer that only says chat edits are coming. No speech service and no AI in e2e, so the real report has no topic.
const API = `http://localhost:${process.env.E2E_API_PORT ?? '8010'}`
const NO_SPEECH = 'No transcript, so only pauses were cut. Captions, chapters and animations need speech.'
const REPLY = 'Chat edits are coming. For now, change edits in the list or the transcript.'
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`

// 8 s: silence, tone, a 1.5 s pause, tone, silence; the picture is dark from 4 s (a timed suggestion in the report)
function makeLesson(): string {
  mkdirSync('e2e/.tmp', { recursive: true })
  const out = 'e2e/.tmp/director-lesson.mp4'
  const tone = 'if(between(t\\,1.5\\,3.5)+between(t\\,5\\,7)\\,0.4*sin(2*PI*330*t)\\,0)'
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
    '-f', 'lavfi', '-i', `aevalsrc=${tone}:s=48000:d=8`, '-vf', "eq=brightness=-0.6:enable='gte(t,4)'", '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
  return out
}

const apiProject = async (page: Page, id: string) => (await page.request.get(`${API}/api/projects/${id}`)).json()

test('Director: real report, suggestion seeks, honest composer, opens/closes, on Draft and Editor, stacks on phones', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles(makeLesson())
  await expect(page).toHaveURL(/\/draft\?p=\w+/, { timeout: 120_000 })
  const id = new URL(page.url()).searchParams.get('p')!
  const before = await apiProject(page, id)
  const r = before.report

  // first message = the API's report: no transcript note, length raw → draft and saved, every suggestion
  const director = page.getByRole('complementary', { name: 'Director' })
  await expect(director).toContainText(NO_SPEECH)
  await expect(director).toContainText(`Length ${mmss(r.length.raw)} → ${mmss(r.length.draft)} · ${Math.round(r.length.saved)} s saved`)
  const tips = director.getByRole('list', { name: 'Suggestions' }).getByRole('listitem')
  await expect(tips).toHaveCount(r.suggestions.length)
  for (const s of r.suggestions) await expect(director).toContainText(s.text)
  const waiting = before.ops.filter((o: { mode: string; decision: string | null }) => o.mode === 'proposed' && !o.decision).length
  expect(waiting).toBe(0)
  await expect(director).toContainText(/No edits need review\. \d+ cuts? (was|were) applied\./)
  await page.screenshot({ path: 'e2e/.shots/director-draft.png' })

  // a suggestion's time plays the original there
  const timed = r.suggestions.find((s: { at: number | null }) => s.at != null)
  const video = page.locator('video')
  await tips.filter({ hasText: timed.text }).getByRole('button').click()
  await expect(video).toHaveAttribute('src', /proxy\.mp4$/)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 30_000 }).toBeGreaterThan(timed.at - 0.5)
  await page.getByRole('button', { name: 'After' }).click()

  // the composer answers with the fixed text and changes nothing: same ops, same draft, nothing to update
  const ask = director.getByRole('textbox', { name: 'Message the Director' })
  await ask.fill('make the intro faster')
  await ask.press('Enter')
  await expect(director).toContainText('make the intro faster')
  await expect(director).toContainText(REPLY)
  await expect(ask).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Update draft' })).toBeDisabled()
  const after = await apiProject(page, id)
  expect(after.ops).toEqual(before.ops)
  expect(after.renders.draft.version).toBe(before.renders.draft.version)

  // closes and opens again
  await director.getByRole('button', { name: 'Close Director' }).click()
  await expect(director).toHaveCount(0)
  const toggle = page.getByRole('button', { name: 'Director', exact: true })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(director).toContainText(NO_SPEECH)

  // 375 px: the panel sits right under the player, above the edit list
  await page.setViewportSize({ width: 375, height: 800 })
  const v = (await video.boundingBox())!
  const d = (await director.boundingBox())!
  const edits = (await page.getByRole('complementary', { name: 'AI edits' }).boundingBox())!
  expect(d.y).toBeGreaterThan(v.y + v.height)
  expect(d.y).toBeLessThan(edits.y)
  expect(d.width).toBeLessThanOrEqual(375)
  await page.screenshot({ path: 'e2e/.shots/director-375.png', fullPage: true })
  // 1920 px: a right-side column next to the edit list
  await page.setViewportSize({ width: 1920, height: 1080 })
  const wide = (await director.boundingBox())!
  const list = (await page.getByRole('complementary', { name: 'AI edits' }).boundingBox())!
  expect(wide.x).toBeGreaterThan(list.x + list.width)
  await page.screenshot({ path: 'e2e/.shots/director-1920.png' })
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Pro mode: the same panel replaces the example chat
  await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
  await expect(page.getByRole('tab', { name: 'Director' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tab', { name: 'AI assistant' })).toHaveCount(0)
  await expect(director).toContainText(NO_SPEECH)
  await expect(director).toContainText(`${Math.round(r.length.saved)} s saved`)
  await director.getByRole('textbox', { name: 'Message the Director' }).fill('add music')
  await director.getByRole('button', { name: 'Send' }).click()
  await expect(director).toContainText(REPLY)
  expect((await apiProject(page, id)).ops).toEqual(before.ops)
  // a suggestion time moves the playhead (draft time of that moment)
  await director.getByRole('list', { name: 'Suggestions' }).getByRole('button').first().click()
  await expect(page.getByTestId('timecode')).not.toHaveText('00:00:00:00')
  await page.screenshot({ path: 'e2e/.shots/director-editor.png' })
  // the Properties tab still works next to it
  await page.getByRole('tab', { name: 'Properties' }).click()
  await expect(director).toHaveCount(0)
  await page.getByRole('tab', { name: 'Director' }).click()
  await expect(director).toBeVisible()

  // An AI report with a topic and format and one suggestion to review (the e2e has no AI, so the API answer is
  // extended here): the first message shows them, and "1 edit waits for you" opens that card
  const topic = { topic: 'Go tilida REST API', title: 'REST API in Go', format: { main: 'reels', why: 'Short and on camera', clips: [] } }
  const opId = before.ops.find((o: { kind: string }) => o.kind === 'cut').op_id
  await page.route(`${API}/api/projects/${id}`, async (route) => {
    const p = await (await route.fetch()).json()
    p.report = { ...p.report, ...topic }
    p.ops = p.ops.map((o: { op_id: string }) => (o.op_id === opId ? { ...o, mode: 'proposed', decision: null } : o))
    await route.fulfill({ json: p })
  })
  await page.goto(`/draft?p=${id}`)
  await expect(director).toContainText('Go tilida REST API')
  await expect(director).toContainText('Title · REST API in Go')
  await expect(director).toContainText('Best as Reels / Shorts 9:16 · Short and on camera')
  await page.getByRole('tab', { name: 'Report' }).click()
  await director.getByRole('button', { name: '1 edit waits for you' }).click()
  await expect(page.getByRole('tab', { name: 'Edits' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('article:focus')).toContainText('To review')

  await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
  await expect(director).toContainText('Go tilida REST API')
  await director.getByRole('button', { name: '1 edit waits for you' }).click()
  await expect(page.getByLabel('Selected edit')).toContainText('Suggested, keep it to apply')
})
