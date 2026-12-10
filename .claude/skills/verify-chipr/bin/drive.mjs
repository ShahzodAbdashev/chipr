// Drives chipr like a user in Chromium: upload -> analyze -> draft review -> report -> pro editor -> export.
// Run through `chipr-verify drive`, which sets WEB, API, OUT, VIDEO, PSQL. Every step records pass/fail;
// a failed step does not stop the journey unless later steps cannot start (no project = nothing to review).
import { execFileSync, execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { chromium, expect } = createRequire(process.cwd() + '/package.json')('@playwright/test') // frontend's copy
const { WEB, API, OUT, VIDEO, PSQL } = process.env
const results = []
let shot = 0

async function step(feature, name, fn) {
  const t = Date.now()
  try {
    const detail = (await fn()) ?? ''
    results.push({ feature, name, ok: true, detail, s: (Date.now() - t) / 1000 })
    console.log(`PASS  ${feature} · ${name}${detail ? ' · ' + detail : ''}`)
    return true
  } catch (e) {
    results.push({ feature, name, ok: false, detail: String(e.message).split('\n')[0], s: (Date.now() - t) / 1000 })
    console.log(`FAIL  ${feature} · ${name} · ${String(e.message).split('\n')[0]}`)
    await snap(`FAIL-${feature}-${name}`)
    return false
  }
}
const snap = (name) => page.screenshot({ path: `${OUT}/${String(++shot).padStart(2, '0')}-${name.replace(/\W+/g, '_')}.png` })
const sql = (q) => execSync(`${PSQL} "${q}"`).toString().trim()
const probe = (f) => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', f]).toString()

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
let id = ''
let undoneCut = ''

// ---- upload-analyze
await page.goto(WEB)
const uploaded = await step('upload-analyze', 'upload opens Analyzing with live progress', async () => {
  await page.locator('input[type=file]').setInputFiles(VIDEO)
  await expect(page).toHaveURL(/\/analyzing/)
  await page.waitForTimeout(1500)
  await snap('analyzing')
})
const analyzed = uploaded && await step('upload-analyze', 'analysis finishes and Draft opens', async () => {
  await expect(page).toHaveURL(/\/draft/, { timeout: 600_000 })
  const src = await page.locator('video').getAttribute('src')
  id = src.match(/projects\/([0-9a-f]+)\//)[1]
  const p = await (await fetch(`${API}/api/projects/${id}`)).json()
  return `project ${id}, ${p.ops.length} ops, status ${p.status}`
})
if (!analyzed) { finish(); process.exit(1) }

// ---- draft-review
const video = page.locator('video')
await step('draft-review', 'AI edits listed and Draft 1 plays', async () => {
  const h = await page.getByRole('heading', { name: /AI made \d+ edits/ }).textContent()
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=1$/)
  await expect.poll(() => video.evaluate((v) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(0)
  await snap('draft')
  return `${h}; ${await page.getByText(/\d+ kept · \d+ undone · \d+ to review/).textContent()}`
})
await step('draft-review', 'AI suggestions (animations) are proposed, not applied', async () => {
  const n = await page.locator('article', { hasText: 'To review' }).count()
  if (n === 0) throw new Error('no "To review" suggestion: AI enhance step produced nothing (LLM off or failed?)')
  return `${n} suggestions to review`
})
await step('draft-review', 'Before / After switch the video', async () => {
  await page.getByRole('button', { name: 'Before' }).click()
  await expect(video).toHaveAttribute('src', /proxy\.mp4$/)
  await page.getByRole('button', { name: 'After' }).click()
  await expect(video).toHaveAttribute('src', /draft\.mp4/)
})
await step('draft-review', 'undo an applied cut + keep a suggestion -> logged in decision_log', async () => {
  const before = Number(sql(`select count(*) from decision_log`))
  // pin cards by position: a text filter like hasText 'Applied' moves to the next card once this one says 'Undone'
  const texts = await page.locator('article').allInnerTexts()
  const cut = texts.findIndex((t) => t.startsWith('Cut') && t.includes('Applied'))
  const sugI = texts.findIndex((t) => t.includes('To review'))
  if (cut < 0) throw new Error('no applied cut to undo')
  const applied = page.locator('article').nth(cut)
  await applied.getByRole('button', { name: 'Undo' }).click()
  await expect(applied).toContainText('Undone')
  undoneCut = texts[cut].split('\n').slice(0, 3).join(' ')
  if (sugI >= 0) {
    const sug = page.locator('article').nth(sugI)
    await sug.getByRole('button', { name: 'Keep' }).click()
    await expect(sug).toContainText('Kept')
  }
  await expect(page.getByText('Your changes are not in the video yet')).toBeVisible()
  await expect.poll(() => Number(sql(`select count(*) from decision_log`))).toBeGreaterThan(before)
  return `decision_log rows: ${before} -> ${sql(`select count(*) from decision_log`)}`
})
await step('draft-review', 'Update draft renders Draft 2', async () => {
  const d1 = await video.evaluate((v) => v.duration)
  await page.getByRole('button', { name: 'Update draft' }).click()
  await expect(video).toHaveAttribute('src', /draft\.mp4\?v=2$/, { timeout: 300_000 })
  await expect.poll(() => video.evaluate((v) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(0)
  await expect.poll(() => video.evaluate((v) => v.duration), { timeout: 30_000 }).not.toBe(d1)
  const d2 = await video.evaluate((v) => v.duration)
  await snap('draft2')
  if (d2 <= d1) throw new Error(`undid "${undoneCut}" but the draft did not get longer: ${d1} -> ${d2}`)
  return `undid "${undoneCut}": duration ${d1.toFixed(1)} s -> ${d2.toFixed(1)} s`
})

// ---- report
await step('report', 'Report tab: quality, length, topic', async () => {
  await page.getByRole('tab', { name: 'Report' }).click()
  const q = await page.getByText(/Quality · \d+\/100/).textContent()
  await expect(page.getByText(/s shorter/)).toBeVisible()
  const p = await (await fetch(`${API}/api/projects/${id}`)).json()
  await snap('report')
  if (!p.report?.title) throw new Error(`${q}; but no AI title/topic in the report (LLM off or failed?)`)
  return `${q}; title "${p.report.title}"`
})

// ---- pro-editor
await step('pro-editor', 'timeline tracks from the real project', async () => {
  await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
  await expect(page.locator('video')).toHaveAttribute('src', /draft\.mp4\?v=2$/)
  const tl = page.getByRole('region', { name: 'Timeline' })
  await expect(tl.getByRole('button', { name: /^\d\d:\d\d–\d\d:\d\d/ }).first()).toBeVisible()
  await expect(tl.getByRole('button', { name: /^Voice/ })).toBeVisible()
  const clips = await tl.getByRole('button').count()
  const caps = await page.locator('.ed-clip--cap').count()
  const anims = await page.locator('.ed-clip--anim').count()
  await snap('editor')
  if (caps === 0) throw new Error(`${clips} clips but no caption clips (no transcript?)`)
  return `${clips} clips, ${caps} caption lines, ${anims} animations`
})
await step('pro-editor', 'click a clip: selects it and seeks the video', async () => {
  const clip = page.locator('.ed-clip--anim, .ed-clip--cut').last()
  await clip.click()
  await expect(page.getByLabel('Selected edit')).toBeVisible()
  await expect(page.getByTestId('timecode')).not.toHaveText('00:00:00:00')
  await snap('editor-selected')
  return `${(await page.getByLabel('Selected edit').innerText()).split('\n').slice(0, 2).join(' ')} @ ${await page.getByTestId('timecode').textContent()}`
})

// ---- export
async function exportAs(target, button, file) {
  await page.getByRole('button', { name: target }).click()
  await page.getByRole('button', { name: button }).click()
  await expect(page.getByText(/^Exported /)).toBeVisible({ timeout: 600_000 })
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download' }).click()])
  const path = `${OUT}/${file}`
  await dl.saveAs(path)
  const info = JSON.parse(probe(path))
  const v = info.streams.find((s) => s.width)
  await snap(`export-${file}`)
  return { w: v.width, h: v.height, d: Number(info.format.duration) }
}
await step('export', 'YouTube 16:9 export downloads a wide mp4 + .srt', async () => {
  await page.getByRole('link', { name: 'Export' }).click()
  await expect(page).toHaveURL(/\/export/)
  const r = await exportAs(/^YouTube/, 'Export for YouTube', 'export-16x9.mp4')
  if (r.w <= r.h) throw new Error(`not wide: ${r.w}x${r.h}`)
  const srt = await page.getByRole('link', { name: 'Captions .srt' }).getAttribute('href')
  const text = await (await fetch(srt)).text()
  writeFileSync(`${OUT}/export-16x9.srt`, text)
  if (!text.includes('-->')) throw new Error('srt has no cues')
  return `${r.w}x${r.h}, ${r.d.toFixed(1)} s, srt ${text.split('-->').length - 1} cues`
})
await step('export', 'Reels 9:16 export downloads a tall mp4', async () => {
  await page.getByRole('button', { name: 'Export another' }).click()
  const r = await exportAs(/^Reels/, 'Export for Reels', 'export-9x16.mp4')
  if (Math.abs(r.w / r.h - 9 / 16) > 0.03) throw new Error(`not 9:16: ${r.w}x${r.h}`)
  return `${r.w}x${r.h}, ${r.d.toFixed(1)} s`
})

finish()
await browser.close()

function finish() {
  writeFileSync(`${OUT}/results.json`, JSON.stringify({ video: VIDEO, project: id, results }, null, 1))
  const fails = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - fails}/${results.length} steps passed · evidence: ${OUT}`)
  process.exitCode = fails ? 1 : 0
}
