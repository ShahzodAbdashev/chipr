// chipr-verify check: five kinds of checks against the isolated instance, in a real Chromium.
//   feature      every features/*.md end state, through the UI like a user
//   regression   one check per known bug, replaying its exact repro (tagged with the issue number)
//   ui           console errors, failed requests, horizontal overflow at 1280/390 px, accessible names, screenshots
//   integration  API JSON vs frontend/src types, DB rows vs UI after keep/undo, render files vs `renders`, ffprobe
//   resilience   corrupt / non-video upload, path traversal, SSE resume with Last-Event-ID
// Run through `chipr-verify check [kind|all]`, which sets KIND, WEB, API, OUT, VIDEO, DATA, LLM, CRASH, BUILD, PSQL.
// Every check is PASS / FAIL / XFAIL / XPASS; a failed check does not stop the run. Exit 1 on any FAIL.
import { execFileSync, execSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { request } from 'node:http'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'

const { chromium, expect } = createRequire(process.cwd() + '/package.json')('@playwright/test') // frontend's copy
const { KIND = 'all', WEB, API, OUT, VIDEO, DATA, LLM, CRASH, BUILD, PSQL } = process.env

// Known open bugs, the one place to edit. A failing check tagged with an issue listed here is XFAIL (expected), a
// passing one XPASS (the fix landed: delete the number). Once deleted, the check is a hard FAIL if the bug comes back.
// Safety net: an issue GitHub reports as closed counts as fixed even while it is still listed (needs `gh`).
const KNOWN = {
  // 123: 'one line on the bug',  (empty: every known bug is fixed, every regression check must PASS)
}
let closed = new Set()
try {
  const out = execFileSync('gh', ['issue', 'list', '--state', 'closed', '--limit', '300', '--json', 'number'], { timeout: 20_000 })
  closed = new Set(JSON.parse(out).map((i) => i.number).filter((n) => KNOWN[n]))
} catch { /* offline or no gh: the static list decides */ }

const results = []
let shot = 0
let cur = null // page the last check used: its screenshot is the evidence
const S = { page: null, id: '', broken: '' } // the main project, opened through the UI once and shared by every kind

const blocked = (msg) => Object.assign(new Error(`blocked: ${msg}`), { blocked: true }) // precondition, never XFAIL
const first = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 300)

async function check(kind, name, issue, fn) {
  const t = Date.now()
  let ok = true, detail = '', isBlocked = false
  try { detail = (await fn()) ?? '' } catch (e) { ok = false; detail = first(e); isBlocked = !!e.blocked }
  const known = issue && KNOWN[issue] && !closed.has(issue) && !isBlocked
  const status = ok ? (known ? 'XPASS' : 'PASS') : (known ? 'XFAIL' : 'FAIL')
  results.push({ kind, name, issue: issue ?? null, status, detail, s: (Date.now() - t) / 1000 })
  console.log(`${status.padEnd(5)}  ${kind} · ${issue ? `#${issue} ` : ''}${name}${detail ? ' · ' + detail : ''}`)
  await snap(`${status}-${kind}-${name}`)
  return ok
}
async function snap(name) {
  if (!cur || cur.isClosed()) return
  await cur.screenshot({ path: `${OUT}/${String(++shot).padStart(2, '0')}-${name.replace(/\W+/g, '_').slice(0, 80)}.png` }).catch(() => {})
}

// ---------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const sql = (q) => execFileSync('sh', ['-c', `${PSQL} "$1"`, 'sh', q]).toString().trim()
const rows = (q) => sql(q).split('\n').filter(Boolean).map((l) => l.split('|'))
const probe = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
  'stream=codec_type,width,height:format=duration', '-of', 'json', f]).toString())
async function api(path, init) {
  const r = await fetch(API + path, init)
  if (!r.ok) throw new Error(`${init?.method ?? 'GET'} ${path} -> ${r.status}`)
  return r.json()
}
const project = (id) => api(`/api/projects/${id}`)
async function waitFor(get, test, ms, label) { // poll get() until test(value); the error says what it was stuck at
  const end = Date.now() + ms
  let v
  for (;;) {
    try { v = await get() } catch (e) { v = `error: ${first(e)}` }
    if (test(v)) return v
    if (Date.now() > end) throw new Error(`${label}: still ${JSON.stringify(v)} after ${ms / 1000} s`)
    await sleep(100)
  }
}
const rawGet = (path) => new Promise((resolve, reject) => { // node http: keeps %2e%2e as sent (fetch normalizes it away)
  const u = new URL(API)
  request({ host: u.hostname, port: u.port, path }, (r) => {
    let body = ''
    r.on('data', (c) => { body += c }).on('end', () => resolve({ status: r.statusCode, body }))
  }).on('error', reject).end()
})
async function sse(id, lastId) { // read the progress stream until `end` (or 20 s)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 20_000)
  const evs = []
  let buf = '', ended = false
  try {
    const r = await fetch(`${API}/api/projects/${id}/events`, { headers: lastId ? { 'Last-Event-ID': String(lastId) } : {}, signal: ctl.signal })
    for await (const chunk of r.body) {
      buf += Buffer.from(chunk).toString()
      for (let i; !ended && (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
        const f = Object.fromEntries(buf.slice(0, i).split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]))
        if (f.event === 'end') ended = true
        else evs.push({ id: Number(f.id), data: JSON.parse(f.data) })
      }
      if (ended) break
    }
  } catch (e) { if (!ctl.signal.aborted) throw e } finally { clearTimeout(timer); ctl.abort() }
  return { evs, ended }
}

const browser = await chromium.launch()
async function newPage() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  page.problems = [] // console errors and failed requests, read by the ui checks
  page.on('console', (m) => m.type() === 'error' && page.problems.push(`console: ${m.text().slice(0, 160)}`))
  page.on('pageerror', (e) => page.problems.push(`pageerror: ${first(e)}`))
  page.on('response', (r) => r.status() >= 400 && page.problems.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().replace(API, '')}`))
  page.on('requestfailed', (r) => r.failure()?.errorText !== 'net::ERR_ABORTED' &&
    page.problems.push(`request failed ${r.failure()?.errorText} ${r.url().replace(API, '')}`))
  return (cur = page)
}
async function uploadUI(page, file = VIDEO) { // the real user path: pick a file on the Upload screen
  if (!page.url().startsWith(WEB)) await page.goto(WEB)
  const resp = page.waitForResponse((r) => r.url() === `${API}/api/projects` && r.request().method() === 'POST', { timeout: 120_000 })
  await page.locator('input[type=file]').setInputFiles(file)
  const r = await resp
  return { status: r.status(), body: await r.json().catch(() => ({})) }
}
// The main project on the Draft screen. The app keeps it only in page memory (#18), so reach it through the UI.
async function draftPage() {
  if (S.broken) throw blocked(S.broken)
  if (!S.page) {
    try {
      S.page = await newPage()
      const up = await uploadUI(S.page)
      if (up.status !== 201) throw new Error(`upload -> ${up.status}`)
      S.id = up.body.id
      await expect(S.page).toHaveURL(/\/draft/, { timeout: 600_000 })
    } catch (e) { S.broken = `main project did not reach the Draft: ${first(e)}`; throw blocked(S.broken) }
  }
  const p = (cur = S.page)
  if (p.url().includes('/export')) await p.getByRole('link', { name: 'Back to draft' }).click()
  if (p.url().includes('/editor')) await p.getByRole('link', { name: /back to simple/ }).click()
  await expect(p).toHaveURL(/\/draft/)
  await p.getByRole('tab', { name: 'Edits' }).click()
  return p
}
async function readyProject() {
  if (!S.id) await draftPage()
  return project(S.id)
}
async function rendered(which) { // renders[which] ready, rendering it through the API if the journey did not
  let p = await project(S.id)
  if (p.renders?.[which]?.state !== 'ready') {
    await api(`/api/projects/${S.id}/render/${which}`, { method: 'POST' })
    p = await waitFor(() => project(S.id), (x) => ['ready', 'failed'].includes(x?.renders?.[which]?.state), 600_000, `render ${which}`)
  }
  const r = p.renders[which]
  if (r.state !== 'ready') throw new Error(`render ${which} ${r.state}: ${r.error}`)
  return r
}

// ---------- feature: every features/*.md end state, as a user
async function feature() {
  const K = 'feature'
  const page = S.page ?? await newPage()
  S.page = page
  const video = page.locator('video')
  let undone = ''
  const analyzed = await check(K, 'upload-analyze: upload opens Analyzing, analysis ends in the Draft', null, async () => {
    const up = await uploadUI(page)
    if (up.status !== 201) throw new Error(`upload -> ${up.status} ${JSON.stringify(up.body)}`)
    S.id = up.body.id
    await expect(page).toHaveURL(/\/analyzing/)
    await page.waitForTimeout(1500)
    await snap('analyzing')
    await expect(page).toHaveURL(/\/draft/, { timeout: 600_000 })
    const p = await project(S.id)
    if (p.status !== 'ready') throw new Error(`Draft opened but status is ${p.status}`)
    return `project ${S.id}, ${p.ops.length} ops`
  })
  if (!analyzed) { S.broken = 'feature journey: analysis did not finish'; return }

  await check(K, 'draft-review: edits listed, Draft 1 plays', null, async () => {
    const h = await page.getByRole('heading', { name: /AI made \d+ edits/ }).textContent()
    await expect(video).toHaveAttribute('src', /draft\.mp4\?v=1$/)
    await expect.poll(() => video.evaluate((v) => v.readyState), { timeout: 30_000 }).toBeGreaterThan(0)
    return `${h}; ${await page.getByText(/\d+ kept · \d+ undone · \d+ to review/).textContent()}`
  })
  await check(K, 'draft-review: AI suggestions are proposed, not applied', null, async () => {
    const n = await page.locator('article', { hasText: 'To review' }).count()
    if (n === 0) throw (LLM ? new Error('no "To review" card: the AI enhance step produced nothing') : blocked('needs AI (launched --no-ai)'))
    return `${n} suggestions to review`
  })
  await check(K, 'draft-review: Before / After switch the video', null, async () => {
    await page.getByRole('button', { name: 'Before', exact: true }).click()
    await expect(video).toHaveAttribute('src', /proxy\.mp4$/)
    await page.getByRole('button', { name: 'After', exact: true }).click()
    await expect(video).toHaveAttribute('src', /draft\.mp4/)
  })
  await check(K, 'draft-review: undo a cut + keep a suggestion -> decision_log', null, async () => {
    const before = Number(sql('select count(*) from decision_log'))
    // pin cards by position: a text filter like hasText 'Applied' moves to the next card once this one says 'Undone'
    const texts = await page.locator('article').allInnerTexts()
    const cut = texts.findIndex((t) => t.startsWith('Cut') && t.includes('Applied'))
    const sug = texts.findIndex((t) => t.includes('To review'))
    if (cut < 0) throw new Error('no applied cut to undo')
    const card = page.locator('article').nth(cut)
    await card.getByRole('button', { name: /^Undo/ }).click()
    await expect(card).toContainText('Undone')
    undone = texts[cut].split('\n').slice(0, 3).join(' ')
    if (sug >= 0) {
      await page.locator('article').nth(sug).getByRole('button', { name: /^Keep/ }).click()
      await expect(page.locator('article').nth(sug)).toContainText('Kept')
    }
    await expect(page.getByText('Your changes are not in the video yet')).toBeVisible()
    await expect.poll(() => Number(sql('select count(*) from decision_log'))).toBe(before + (sug >= 0 ? 2 : 1))
    return `decision_log rows ${before} -> ${sql('select count(*) from decision_log')}`
  })
  await check(K, 'draft-review: Update draft renders Draft 2, longer by the undone cut', null, async () => {
    const d1 = await video.evaluate((v) => v.duration)
    await page.getByRole('button', { name: 'Update draft' }).click()
    await expect(video).toHaveAttribute('src', /draft\.mp4\?v=2$/, { timeout: 300_000 })
    await expect.poll(() => video.evaluate((v) => v.duration), { timeout: 30_000 }).not.toBe(d1)
    const d2 = await video.evaluate((v) => v.duration)
    if (d2 <= d1) throw new Error(`undid "${undone}" but the draft did not get longer: ${d1} -> ${d2}`)
    return `undid "${undone}": ${d1.toFixed(1)} s -> ${d2.toFixed(1)} s`
  })
  await check(K, 'report: quality, length, AI title/topic/chapters', null, async () => {
    await page.getByRole('tab', { name: 'Report' }).click()
    const q = await page.getByText(/Quality · \d+\/100/).textContent()
    await expect(page.getByText(/s shorter/)).toBeVisible()
    const r = (await project(S.id)).report
    if (!r?.title) throw (LLM ? new Error(`${q}; no AI title in the report`) : blocked(`${q}; AI title/topic needs AI (launched --no-ai)`))
    await expect(page.getByText(`Title · ${r.title}`)).toBeVisible()
    return `${q}; title "${r.title}", ${r.chapters?.length ?? 0} chapters, ${r.suggestions?.length ?? 0} suggestions`
  })
  await check(K, 'pro-editor: tracks from the real project', null, async () => {
    await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
    await expect(page.locator('video')).toHaveAttribute('src', /draft\.mp4\?v=2$/)
    const tl = page.getByRole('region', { name: 'Timeline' })
    await expect(tl.getByRole('button', { name: /^\d\d:\d\d–\d\d:\d\d/ }).first()).toBeVisible()
    await expect(tl.getByRole('button', { name: /^Voice/ })).toBeVisible()
    const caps = await page.locator('.ed-clip--cap').count()
    if (caps === 0) throw new Error('no caption clips (no transcript?)')
    return `${await tl.getByRole('button').count()} clips, ${caps} caption lines, ${await page.locator('.ed-clip--anim').count()} animations`
  })
  await check(K, 'pro-editor: click a clip selects it and seeks', null, async () => {
    await page.locator('.ed-clip--anim, .ed-clip--cut').last().click()
    await expect(page.getByLabel('Selected edit')).toBeVisible()
    await expect(page.getByTestId('timecode')).not.toHaveText('00:00:00:00')
    return `@ ${await page.getByTestId('timecode').textContent()}`
  })
  await check(K, 'pro-editor: Undo in Selected edit + Update draft renders Draft 3', null, async () => {
    const all = page.locator('.ed-clip--cut') // pin by index: a :not(.is-off) filter would jump to the next clip
    // #52: a thin cut mark in the middle takes a click (12 px hit area). The middle applied cut whose centre no later
    // mark covers (cuts next to each other collapse to one point in draft time; the later one is on top there)
    const i = await all.evaluateAll((els) => {
      const box = els.map((e) => e.getBoundingClientRect())
      const ok = els.map((e, k) => !e.classList.contains('is-off') && !box.slice(k + 1).some((b) => {
        const x = box[k].left + box[k].width / 2
        return b.left - 3 <= x && x <= b.right + 3 // the later mark's hit area is at least 12 px around a 6 px mark
      }) ? k : -1).filter((k) => k >= 0)
      return ok[Math.floor(ok.length / 2)] ?? -1
    })
    if (i < 0) throw blocked('no applied cut mark on the timeline')
    const clip = all.nth(i)
    const label = await clip.getAttribute('aria-label')
    await clip.click()
    await page.getByLabel('Selected edit').getByRole('button', { name: 'Undo' }).click()
    await expect(clip).toHaveClass(/is-off/)
    const op = (await project(S.id)).ops.find((o) => o.decision === 'undo' && label.startsWith(o.why))
    if (!op) throw new Error(`no op saved as undo for "${label}"`)
    await page.getByRole('region', { name: 'Timeline' }).getByRole('button', { name: 'Update draft' }).click()
    await expect(page.locator('video')).toHaveAttribute('src', /draft\.mp4\?v=3$/, { timeout: 300_000 })
    return `undid cut ${i + 1}/${await all.count()} ${op.op_id} "${label}", draft v3`
  })
  await userEdits(page)
  async function exportAs(target, button, file) {
    await page.getByRole('button', { name: target }).click()
    await page.getByRole('button', { name: button }).click()
    await expect(page.getByText(/^Exported /)).toBeVisible({ timeout: 600_000 })
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download' }).click()])
    await dl.saveAs(`${OUT}/${file}`)
    const info = probe(`${OUT}/${file}`)
    const v = info.streams.find((s) => s.width)
    return { w: v.width, h: v.height, d: Number(info.format.duration) }
  }
  await check(K, 'export: YouTube 16:9 downloads a wide mp4 + .srt', null, async () => {
    await page.getByRole('link', { name: 'Export' }).click()
    await expect(page).toHaveURL(/\/export/)
    const r = await exportAs(/^YouTube/, 'Export for YouTube', 'export-16x9.mp4')
    if (r.w <= r.h) throw new Error(`not wide: ${r.w}x${r.h}`)
    const text = await (await fetch(await page.getByRole('link', { name: 'Captions .srt' }).getAttribute('href'))).text()
    writeFileSync(`${OUT}/export-16x9.srt`, text)
    if (!text.includes('-->')) throw new Error('srt has no cues')
    return `${r.w}x${r.h}, ${r.d.toFixed(1)} s, srt ${text.split('-->').length - 1} cues`
  })
  await check(K, 'export: Reels 9:16 downloads a tall mp4', null, async () => {
    await page.getByRole('button', { name: 'Export another' }).click()
    const r = await exportAs(/^Reels/, 'Export for Reels', 'export-9x16.mp4')
    if (Math.abs(r.w / r.h - 9 / 16) > 0.03) throw new Error(`not 9:16: ${r.w}x${r.h}`)
    return `${r.w}x${r.h}, ${r.d.toFixed(1)} s`
  })
}

// User edits (features/draft-review.md "Edit an AI edit", features/captions.md): change what the AI made, through the
// Draft screen; each proven by Update draft and the files or ops it changes. Leaves the page on the Draft.
async function userEdits(page) {
  const K = 'feature'
  const video = page.locator('video')
  const cardOf = (opId) => page.locator(`article[data-nav="${opId}"]`)
  const update = async () => { // Update draft, wait for the next version; returns the new duration
    const v = Number((await video.getAttribute('src')).match(/v=(\d+)/)[1])
    await page.getByRole('button', { name: 'Update draft' }).click()
    await expect(video).toHaveAttribute('src', new RegExp(`draft\\.mp4\\?v=${v + 1}$`), { timeout: 300_000 })
    await expect.poll(() => video.evaluate((x) => x.readyState), { timeout: 30_000 }).toBeGreaterThan(0)
    return video.evaluate((x) => x.duration)
  }
  const srt = async () => (await fetch(`${API}/api/projects/${S.id}/media/draft.srt?t=${Date.now()}`)).text()
  const openGroups = async () => { for (const t of await page.locator('.dr-group__toggle[aria-expanded="false"]').all()) await t.click() }
  const fmtT = (s) => `${mmss(s)}.${Math.floor((s % 1) * 10)}`
  let cutId = ''
  await check(K, 'user-edits: edit a cut end -> saved as edited, Update draft changes the draft duration', null, async () => {
    await draftPage()
    await openGroups()
    const p = await project(S.id)
    const cut = p.ops.find((o) => o.kind === 'cut' && o.decision !== 'undo' && (o.mode === 'auto' || o.decision === 'keep') && o.end - o.start > 0.3)
    if (!cut) throw blocked('no applied cut to edit')
    cutId = cut.op_id
    const d1 = await video.evaluate((x) => x.duration)
    const card = cardOf(cut.op_id)
    await card.getByRole('button', { name: /^Edit:/ }).click()
    await card.getByLabel('End', { exact: true }).fill(fmtT(cut.end + 1.5)) // cut 1.5 s more
    await card.getByLabel('End', { exact: true }).press('Enter')
    await expect(card).toContainText('Edited')
    const op = await waitFor(async () => (await project(S.id)).ops.find((o) => o.op_id === cut.op_id), (o) => o.edited, 10_000, 'op edited')
    if (op.end <= cut.end) throw new Error(`end not moved: ${cut.end} -> ${op.end}`)
    const d2 = await update()
    if (Math.abs(d2 - d1) < 0.2) throw new Error(`draft duration did not change: ${d1} -> ${d2}`)
    return `${cut.op_id} end ${cut.end} -> ${op.end} (snapped), draft ${d1.toFixed(1)} s -> ${d2.toFixed(1)} s`
  })
  await check(K, 'user-edits: Reset to AI restores the cut', null, async () => {
    if (!cutId) throw blocked('the cut edit did not run')
    const card = cardOf(cutId)
    await card.getByRole('button', { name: 'Reset to AI' }).click()
    await expect(card).not.toContainText('Edited')
    await expect(card.getByRole('button', { name: 'Reset to AI' })).toHaveCount(0)
    const op = (await project(S.id)).ops.find((o) => o.op_id === cutId) // back to the AI's values: no longer edited (#79)
    if (op.edited || op.original) throw new Error(`still edited after Reset to AI: ${JSON.stringify(op)}`)
    return `${cutId} back to ${op.start}–${op.end}, edited=false`
  })
  await check(K, 'user-edits: edit an animation text -> op params and the rendered draft have it', null, async () => {
    await openGroups()
    const p = await project(S.id)
    const anim = p.ops.find((o) => !['cut', 'speed', 'reframe', 'voice', 'captions', 'emphasis'].includes(o.kind))
    if (!anim) throw (LLM ? new Error('no animation op') : blocked('needs AI (launched --no-ai)'))
    const card = cardOf(anim.op_id)
    await card.getByRole('button', { name: /^Edit:/ }).click()
    const text = `Chipr ${randomBytes(2).toString('hex')}`
    await card.getByRole('form').locator('input:not([inputmode])').first().fill(text)
    await card.getByRole('button', { name: 'Save' }).click()
    await expect(card).toContainText('Edited')
    await expect(card).toContainText('Kept')
    const op = (await project(S.id)).ops.find((o) => o.op_id === anim.op_id)
    if (!JSON.stringify(op.params).includes(text)) throw new Error(`params do not have "${text}": ${JSON.stringify(op.params)}`)
    await update()
    const ass = execSync(`grep -rl --include='*.ass' -e ${JSON.stringify(text)} ${JSON.stringify(DATA)} || true`).toString().trim()
    const dropped = (await project(S.id)).renders.draft.animations_dropped?.find((d) => d.op_id === anim.op_id)
    return `${anim.kind} ${anim.op_id} params have "${text}"; ${ass ? 'in the draft ASS' : dropped ? `left out of the render: ${dropped.why}` : 'not found in an ASS file'}`
  })
  await check(K, 'captions: fix a caption word -> draft.srt has the fixed word after Update draft', null, async () => {
    await page.getByRole('tab', { name: 'Transcript' }).click()
    const line = page.locator('.ef-line').filter({ has: page.getByRole('button', { name: /^Edit caption/ }) }).first()
    if (!(await line.count())) throw blocked('no caption lines with words (no transcript?)')
    await line.getByRole('button', { name: /^Edit caption/ }).click()
    const word = line.getByRole('textbox').first()
    const was = await word.inputValue()
    const fixed = `Tuzatildi${randomBytes(2).toString('hex')}`
    await word.fill(fixed)
    await word.press('Enter')
    await expect(line).toContainText(fixed)
    await update()
    const text = await srt()
    if (!text.includes(fixed)) throw new Error(`draft.srt has no "${fixed}"`)
    await page.getByRole('tab', { name: 'Edits' }).click()
    return `"${was}" -> "${fixed}" in draft.srt`
  })
  await check(K, 'captions: accept an AI caption fix -> draft.srt has it after Update draft; decision_log word_fix', null, async () => {
    await page.getByRole('tab', { name: 'Transcript' }).click()
    const sug = page.getByRole('button', { name: /^AI suggests / }).first()
    if (!(await sug.count())) throw (LLM ? blocked('the AI found no caption mistakes in this video (try the user seed video)') : blocked('needs AI (launched --no-ai)'))
    const [, want, was] = (await sug.getAttribute('aria-label')).match(/^AI suggests (.+) for (.+)$/)
    await sug.click()
    const before = Number(sql("select count(*) from decision_log where kind = 'word_fix'"))
    await page.getByRole('group', { name: `AI fix for ${was}` }).getByRole('button', { name: 'Accept' }).click()
    await expect(page.getByRole('button', { name: `AI suggests ${want} for ${was}` })).toHaveCount(0)
    await expect.poll(() => Number(sql("select count(*) from decision_log where kind = 'word_fix' and decision = 'accept'"))).toBeGreaterThan(0)
    await update()
    const text = await srt()
    if (!text.includes(want)) throw new Error(`draft.srt has no "${want}"`)
    await page.getByRole('tab', { name: 'Edits' }).click()
    return `"${was}" -> "${want}" in draft.srt; word_fix rows ${before} -> ${sql("select count(*) from decision_log where kind = 'word_fix'")}`
  })
  await check(K, 'captions: highlight Yellow -> draft.ass has the yellow colour after Update draft', null, async () => {
    await page.getByRole('tab', { name: 'Transcript' }).click()
    const yellow = page.getByRole('group', { name: 'Caption highlight' }).getByRole('button', { name: 'Yellow' })
    if (!(await yellow.count())) throw blocked('no caption style row (no captions op?)')
    await yellow.click()
    await expect(yellow).toHaveAttribute('aria-pressed', 'true')
    const cap = await waitFor(async () => (await project(S.id)).ops.find((o) => o.kind === 'captions'), (o) => o?.params?.highlight === 'yellow', 10_000, 'captions op')
    await update()
    const ass = await (await fetch(`${API}/api/projects/${S.id}/media/draft.ass?t=${Date.now()}`)).text()
    writeFileSync(`${OUT}/draft.ass`, ass)
    const words = ass.split('\n').filter((l) => l.includes(',Cap,'))
    if (!words.some((l) => l.includes('\\1c&H0045D6FF&'))) throw new Error('no yellow (&H0045D6FF&) caption word in draft.ass')
    await page.getByRole('group', { name: 'Caption highlight' }).getByRole('button', { name: 'Blue' }).click() // back to the default
    await expect.poll(async () => (await project(S.id)).ops.find((o) => o.kind === 'captions').edited).toBe(false)
    await page.getByRole('tab', { name: 'Edits' }).click()
    return `${cap.op_id} params ${JSON.stringify(cap.params)}; ${words.length} caption events, yellow highlight in draft.ass; back to Blue = not edited`
  })
}

// ---------- integration: the contract between the layers
function tsFields(file, name) { // `interface Name { a: T; b?: U }` -> [{f, opt, type}], nested {...} flattened to T
  const src = readFileSync(file, 'utf8')
  let i = src.indexOf(`interface ${name} {`)
  if (i < 0) throw new Error(`interface ${name} not found in ${file}`)
  i = src.indexOf('{', i)
  let depth = 0, j = i
  for (; j < src.length; j++) { if (src[j] === '{') depth++; if (src[j] === '}' && --depth === 0) break }
  let body = src.slice(i + 1, j).replace(/\/\/[^\n]*/g, '') // comments are not part of the type
  while (/\{[^{}]*\}/.test(body)) body = body.replace(/\{[^{}]*\}/g, 'T')
  return [...body.matchAll(/(\w+)(\??):\s*([^;\n]+)/g)].map(([, f, opt, type]) => ({ f, opt: !!opt, type: type.trim() }))
}
function typeOk(v, type) {
  return type.split('|').map((t) => t.trim()).some((t) =>
    (t === 'null' && v === null) || (t === 'number' && typeof v === 'number') || (t === 'string' && typeof v === 'string') || (t === 'boolean' && typeof v === 'boolean') ||
    (/^'.*'$/.test(t) && v === t.slice(1, -1)) || (t.endsWith('[]') && Array.isArray(v)) ||
    (/^[A-Z]/.test(t) && !t.endsWith('[]') && v !== null && typeof v === 'object' && !Array.isArray(v)))
}
function contract(obj, file, name, where) { // every field the frontend reads is there, with a type it can handle
  const bad = []
  for (const { f, opt, type } of tsFields(file, name)) {
    if (!(f in obj)) { if (!opt) bad.push(`${where}.${f} missing`); continue }
    if (!typeOk(obj[f], type)) bad.push(`${where}.${f}=${JSON.stringify(obj[f])?.slice(0, 40)} is not ${type}`)
  }
  return bad
}
async function integration() {
  const K = 'integration'
  await check(K, 'API project/ops/renders/report match the types in frontend/src/api.ts', null, async () => {
    const p = await readyProject()
    const bad = [...contract(p, 'src/api.ts', 'ApiProject', 'project'),
      ...p.ops.flatMap((o) => contract(o, 'src/api.ts', 'ApiOp', o.op_id)),
      ...Object.entries(p.renders ?? {}).flatMap(([k, r]) => contract(r, 'src/api.ts', 'RenderState', `renders.${k}`)),
      ...(p.report ? contract(p.report, 'src/api.ts', 'Report', 'report') : [])]
    if (bad.length) throw new Error(bad.slice(0, 6).join('; '))
    return `${p.ops.length} ops, renders ${Object.keys(p.renders ?? {}).join('/')}`
  })
  await check(K, 'API timeline matches ApiTimeline/Seg in frontend/src/timeline.ts', null, async () => {
    await readyProject()
    const tl = await api(`/api/projects/${S.id}/timeline`)
    const bad = [...contract(tl, 'src/timeline.ts', 'ApiTimeline', 'timeline'),
      ...tl.segs.flatMap((s, i) => contract(s, 'src/timeline.ts', 'Seg', `segs[${i}]`)),
      ...tl.lines.flatMap((l, i) => contract(l, 'src/timeline.ts', 'Line', `lines[${i}]`))]
    if (bad.length) throw new Error(bad.slice(0, 6).join('; '))
    return `${tl.segs.length} segs, ${tl.lines.length} lines, ${tl.duration} s`
  })
  await check(K, 'SSE progress events match StepEvent in frontend/src/api.ts', null, async () => {
    await readyProject()
    const { evs, ended } = await sse(S.id)
    const bad = evs.flatMap((e) => contract(e.data, 'src/api.ts', 'StepEvent', `event ${e.id}`))
    if (!ended) bad.push('no `end` event for a ready project')
    if (bad.length) throw new Error(bad.slice(0, 6).join('; '))
    return `${evs.length} events, ended`
  })
  await check(K, 'DB edit_op.decision + decision_log match the cards after keep/undo', null, async () => {
    const page = await draftPage()
    const q = (s) => s.replace(/'/g, "''")
    const logN = () => Number(sql(`select count(*) from decision_log where project_id='${S.id}'`))
    const before = logN()
    // groups of small cuts (#8) hide their cards: open them all so every op has a card
    const closed = page.locator('.dr-group__toggle[aria-expanded=false]')
    while (await closed.count()) await closed.first().click()
    const texts = await page.locator('article').allInnerTexts()
    const a = texts.findIndex((t) => t.includes('Applied'))
    const b = texts.findIndex((t, i) => i !== a && t.startsWith('Cut'))
    if (a < 0 || b < 0) throw blocked('need an applied card and a second cut card')
    await page.locator('article').nth(a).getByRole('button', { name: /^Undo/ }).click()      // -> undo
    await page.locator('article').nth(b).getByRole('button', { name: /^Undo/ }).click()      // -> undo (or none if it was undone)
    await page.locator('article').nth(b).getByRole('button', { name: /^Keep/ }).click()      // -> keep
    await expect.poll(logN, { timeout: 10_000 }).toBe(before + 3)
    const ops = (await project(S.id)).ops
    const db = Object.fromEntries(rows(`select op_id, coalesce(decision,'-') from edit_op where project_id='${q(S.id)}'`))
    const last = Object.fromEntries(rows(`select distinct on (op_id) op_id, coalesce(decision,'-') from decision_log
      where project_id='${q(S.id)}' order by op_id, id desc`))
    const drift = sql(`select count(*) from decision_log d join edit_op e using (project_id, op_id)
      where d.project_id='${q(S.id)}' and (d.kind<>e.kind or d.mode<>e.mode or d.confidence<>e.confidence)`)
    const bad = drift === '0' ? [] : [`${drift} decision_log rows disagree with edit_op kind/mode/confidence`]
    const used = new Set()
    for (const t of await page.locator('article').allInnerTexts()) {
      const op = ops.find((o) => !used.has(o.op_id) && t.includes(o.why) && (['voice', 'captions'].includes(o.kind) || t.includes(`${mmss(o.start)}–${mmss(o.end)}`)))
      if (!op) { bad.push(`card "${t.split('\n').slice(0, 3).join(' ')}" matches no op`); continue }
      used.add(op.op_id)
      const ui = t.match(/Kept|Undone|Applied|To review/)?.[0]
      const want = { keep: 'Kept', undo: 'Undone' }[db[op.op_id]] ?? (op.mode === 'auto' ? 'Applied' : 'To review')
      if (ui !== want) bad.push(`${op.op_id}: card says ${ui}, edit_op.decision=${db[op.op_id]}`)
      const logged = last[op.op_id] === 'change' ? 'keep' : last[op.op_id] // an edited op is kept
      if (logged && logged !== db[op.op_id]) bad.push(`${op.op_id}: last decision_log ${logged} != edit_op ${db[op.op_id]}`)
    }
    if (used.size !== ops.length) bad.push(`${ops.length} ops but ${used.size} cards`)
    if (bad.length) throw new Error(bad.slice(0, 5).join('; '))
    return `${used.size} cards = edit_op rows; decision_log ${before} -> ${logN()} (3 clicks)`
  })
  await check(K, 'render files on disk match `renders` (file, version, video src)', null, async () => {
    const out = []
    for (const which of ['draft', 'export', 'export_916']) {
      const r = await rendered(which)
      const f = `${DATA}/projects/${S.id}/${r.file}`
      if (!r.version || !existsSync(f)) throw new Error(`${which}: version ${r.version}, file ${r.file} exists=${existsSync(f)}`)
      out.push(`${which} v${r.version}`)
    }
    const src = await (await draftPage()).locator('video').getAttribute('src')
    const v = (await project(S.id)).renders.draft.version
    if (!src.endsWith(`draft.mp4?v=${v}`)) throw new Error(`Draft plays ${src}, renders.draft.version is ${v}`)
    return out.join(', ')
  })
  await check(K, 'ffprobe draft/export/export_916: duration = renders, audio, aspect', null, async () => {
    const out = [], bad = []
    for (const which of ['draft', 'export', 'export_916']) {
      const r = await rendered(which)
      const info = probe(`${DATA}/projects/${S.id}/${r.file}`)
      const v = info.streams.find((s) => s.codec_type === 'video'), d = Number(info.format.duration)
      if (Math.abs(d - r.duration) > 0.5) bad.push(`${which} is ${d.toFixed(2)} s, renders says ${r.duration}`)
      if (!info.streams.some((s) => s.codec_type === 'audio')) bad.push(`${which} has no audio`)
      if (which === 'export_916' && Math.abs(v.width / v.height - 9 / 16) > 0.03) bad.push(`${which} is ${v.width}x${v.height}, not 9:16`)
      if (which !== 'export_916' && v.width <= v.height) bad.push(`${which} is ${v.width}x${v.height}, not wide`)
      out.push(`${which} ${v.width}x${v.height} ${d.toFixed(1)} s`)
    }
    if (bad.length) throw new Error(bad.join('; '))
    return out.join(', ')
  })
}

// ---------- ui: every screen at 1280 and 390 px
async function ui() {
  const K = 'ui'
  const page = await newPage()
  async function screen(name, open) {
    await check(K, `${name}: no console errors, failed requests, overflow, unnamed controls`, null, async () => {
      page.problems.length = 0
      await open()
      await page.waitForTimeout(800)
      const bad = [...page.problems]
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: width > 800 ? 900 : 844 })
        await page.waitForTimeout(300)
        const o = await page.evaluate(() => {
          const over = document.documentElement.scrollWidth - document.documentElement.clientWidth
          if (over <= 1) return null
          const el = [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
            .sort((x, y) => y.getBoundingClientRect().right - x.getBoundingClientRect().right)[0]
          return `${over}px (${el?.tagName.toLowerCase()}.${String(el?.className).split(' ')[0]})`
        })
        if (o) bad.push(`overflow at ${width}: ${o}`)
        await page.screenshot({ path: `${OUT}/ui-${name}-${width}.png`, fullPage: true })
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      const unnamed = (await page.locator('body').ariaSnapshot()).split('\n')
        .filter((l) => /^\s*- (button|link)( \[[^\]]*\])?:?$/.test(l)).map((l) => l.trim())
      if (unnamed.length) bad.push(`${unnamed.length} controls without a name: ${[...new Set(unnamed)].join(', ')}`)
      bad.push(...page.problems.filter((p) => !bad.includes(p)))
      if (bad.length) throw new Error([...new Set(bad)].slice(0, 6).join('; '))
      return 'clean at 1280 + 390 px'
    })
  }
  await screen('upload', () => page.goto(WEB))
  await screen('analyzing', async () => { await uploadUI(page); await expect(page).toHaveURL(/\/analyzing/) })
  await screen('draft', () => expect(page).toHaveURL(/\/draft/, { timeout: 600_000 }))
  await screen('report', () => page.getByRole('tab', { name: 'Report' }).click())
  await screen('editor', async () => {
    await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
    await expect(page.getByRole('region', { name: 'Timeline' }).getByRole('button').first()).toBeVisible()
  })
  await screen('export', async () => { await page.getByRole('link', { name: 'Export' }).click(); await expect(page).toHaveURL(/\/export/) })
  await page.close()
}

// ---------- resilience: bad input, bad ids, reconnects
const LEAK = /\/home\/|\/tmp\/|\/var\/|projects\/[0-9a-f]{32}|Traceback|ffprobe|ffmpeg|Errno|\.py\b/
async function traversal() {
  writeFileSync(`${DATA}/proxy.mp4`, 'canary: outside every project folder') // what %2e%2e would serve
  try {
    const bad = []
    for (const path of ['/api/projects/%2e%2e/media/proxy.mp4', '/api/projects/%2E%2E/media/proxy.mp4',
      '/api/projects/..%2f..%2fetc/media/proxy.mp4', '/api/projects/not-a-hex-id', '/api/projects/ZZZZ/media/proxy.mp4',
      `/api/projects/${'0'.repeat(32)}`, '/api/projects/%2e%2e/timeline', '/api/projects/%2e%2e/events']) {
      const r = await rawGet(path)
      if (r.status !== 404) bad.push(`${path} -> ${r.status}${r.body.includes('canary') ? ' (served the canary)' : ''}`)
    }
    if (bad.length) throw new Error(bad.join('; '))
    return '8 paths -> 404'
  } finally { rmSync(`${DATA}/proxy.mp4`, { force: true }) }
}
async function resilience() {
  const K = 'resilience'
  await check(K, 'corrupt upload (random bytes .mp4) -> plain error, no server paths, a way out', 19, async () => {
    const page = await newPage()
    const up = await uploadUI(page, { name: 'corrupt.mp4', mimeType: 'video/mp4', buffer: randomBytes(200_000) })
    if (up.status !== 201) { // refused at upload (#41): plain message, still on Upload, another file can be picked
      if (up.status !== 415) throw new Error(`upload -> ${up.status}, want 415 or 201`)
      await expect(page.getByRole('alert')).toBeVisible()
      await expect(page).not.toHaveURL(/analyzing/)
    } else {
      await waitFor(() => project(up.body.id).then((p) => p.status), (s) => s === 'failed', 60_000, 'corrupt project status')
      await page.waitForTimeout(2000)
      const leaks = (await sse(up.body.id)).evs.map((e) => e.data.message).filter((m) => LEAK.test(m))
      if (leaks.length) throw new Error(`progress events leak internals: ${leaks[0].slice(0, 120)}`)
    }
    const text = await page.locator('body').innerText()
    if (LEAK.test(text)) throw new Error(`screen leaks internals: "${text.match(new RegExp(`.{0,40}(${LEAK.source}).{0,60}`))?.[0]}"`)
    const wayOut = up.status === 201
      ? page.getByRole('button', { name: /retry|try again|upload another/i }).or(page.getByRole('link', { name: /upload another/i }))
      : page.getByRole('button', { name: /choose file/i })
    await expect(wayOut.first()).toBeVisible({ timeout: 5000 })
      .catch(() => { throw new Error('error shown, but no Retry / Upload another / Choose file') })
    return up.status === 201 ? 'failed with a plain message and a way out'
      : `refused at upload (415): "${(await page.getByRole('alert').innerText()).slice(0, 80)}"`
  })
  await check(K, 'non-video upload (.txt) -> 415, plain message on the Upload screen', null, async () => {
    const page = await newPage()
    const up = await uploadUI(page, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a video') })
    if (up.status !== 415) throw new Error(`upload -> ${up.status}, want 415`)
    const alert = await page.getByRole('alert').innerText()
    if (LEAK.test(alert) || !/mp4|video/i.test(alert)) throw new Error(`alert says "${alert}"`)
    await expect(page).not.toHaveURL(/analyzing/)
    return `415, "${alert}"`
  })
  await check(K, 'path traversal and bad ids -> 404 (same as #22)', 22, traversal)
  await check(K, 'DELETE a project -> 204, files gone, then 404 everywhere (#43)', null, async () => {
    const f = `${OUT}/delete-me.mp4` // 2 s, no speech: the pipeline is quick
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f])
    const id = await apiUpload(f)
    const del = (await fetch(`${API}/api/projects/${id}`, { method: 'DELETE' })).status
    if (del !== 204) throw new Error(`DELETE -> ${del}, want 204`)
    const after = [(await fetch(`${API}/api/projects/${id}`)).status, (await fetch(`${API}/api/projects/${id}/media/proxy.mp4`)).status,
      (await fetch(`${API}/api/projects/${id}`, { method: 'DELETE' })).status]
    if (after.some((s) => s !== 404)) throw new Error(`after delete: GET/media/DELETE -> ${after}, want 404s`)
    if (existsSync(`${DATA}/projects/${id}`)) throw new Error('project folder still on disk')
    return `204, then ${after.join('/')}, folder gone`
  })
  await check(K, 'SSE reconnect with Last-Event-ID resumes without duplicates', null, async () => {
    await readyProject()
    const all = await sse(S.id)
    if (!all.ended || all.evs.length < 3) throw new Error(`full stream: ${all.evs.length} events, ended=${all.ended}`)
    const k = Math.floor(all.evs.length / 2)
    const rest = await sse(S.id, all.evs[k].id)
    const want = all.evs.slice(k + 1).map((e) => e.id), got = rest.evs.map((e) => e.id)
    if (JSON.stringify(want) !== JSON.stringify(got) || !rest.ended) throw new Error(`after id ${all.evs[k].id}: want ${want}, got ${got}, ended=${rest.ended}`)
    const tail = await sse(S.id, all.evs.at(-1).id)
    if (tail.evs.length || !tail.ended) throw new Error(`after the last id: ${tail.evs.length} events, ended=${tail.ended}`)
    return `${all.evs.length} events; resumed after #${all.evs[k].id}: ${got.length} new, 0 repeated, end sent`
  })
}

// ---------- regression: one check per known bug, the exact repro
function crash() {
  try { return execSync(CRASH, { stdio: 'pipe' }).toString().trim() } catch (e) { throw blocked(`crash-api: ${first(e.stderr || e)}`) }
}
async function apiUpload(file) {
  const body = new FormData()
  body.append('file', new Blob([readFileSync(file)], { type: 'video/mp4' }), basename(file))
  const { id } = await api('/api/projects', { method: 'POST', body })
  await waitFor(() => project(id).then((p) => p.status), (s) => s === 'ready' || s === 'failed', 900_000, `analysis of ${basename(file)}`)
  return id
}
function pauseCutProblems(id) { // #15: applied pause cuts vs the transcript words
  const words = JSON.parse(readFileSync(`${DATA}/projects/${id}/transcript.json`, 'utf8')).words
  const sounds = new Set(['eee', 'ee', 'eh', 'ehh', 'ehm', 'em', 'mmm', 'mm', 'umm', 'um', 'uh', 'uhm', 'aaa', 'aa', 'ээ', 'эээ', 'ммм', 'мм'])
  const spoken = words.filter((w) => !sounds.has(w.w.toLowerCase().replace(/[^\p{L}']/gu, '')))
  const cuts = rows(`select op_id, start, "end" from edit_op where project_id='${id}' and signals->>'rule'='pause'
    and mode='auto' and coalesce(decision,'')<>'undo'`).map(([op, a, b]) => ({ op, a: Number(a), b: Number(b) }))
  const bad = []
  for (const c of cuts) {
    const inside = spoken.filter((w) => w.start < c.b && w.end > c.a)
    if (inside.length) bad.push(`${c.op} ${c.a}–${c.b} removes '${inside.map((w) => w.w).join(' ')}'`)
    const prev = spoken.filter((w) => w.end <= c.a + 1e-6).at(-1), next = spoken.find((w) => w.start >= c.b - 1e-6)
    if (prev && c.a - prev.end < 0.1) bad.push(`${c.op} starts ${Math.round((c.a - prev.end) * 1000)} ms after '${prev.w}'`)
    if (next && next.start - c.b < 0.1) bad.push(`${c.op} ends ${Math.round((next.start - c.b) * 1000)} ms before '${next.w}'`)
  }
  return { cuts: cuts.length, bad }
}
async function regression() {
  const K = 'regression'
  // #15 needs real speech: the other seed videos (real recordings with a checked transcript) go through the API now,
  // in parallel with the next checks, and are awaited before the crashes
  const others = readdirSync(`${DATA}/seeds`).filter((f) => f.endsWith('.mp4') && f !== basename(VIDEO))
  const extra = Promise.allSettled(others.map((f) => apiUpload(`${DATA}/seeds/${f}`)))
  await check(K, 'report shows no internal "word N" numbers', 21, async () => {
    const p = await readyProject()
    const r = p.report ?? {}
    if (!r.notes?.length && !r.suggestions?.length && !r.chapters?.length) throw blocked('report has no notes/suggestions/chapters to inspect (needs AI)')
    const page = await draftPage()
    await page.getByRole('tab', { name: 'Report' }).click()
    const text = await page.getByRole('complementary', { name: 'AI edits' }).innerText()
    const hit = text.match(/.{0,30}(\bwords?\s*#?\d+|#\d+|\b(forgot|move|rerecord) ·).{0,30}/i)
    if (hit) throw new Error(`report says "${hit[0].replace(/\n/g, ' ')}"`)
    return `${r.notes?.length ?? 0} notes, ${r.suggestions?.length ?? 0} suggestions, no word numbers`
  })
  await check(K, 'applied pause cuts contain no word and keep >= 100 ms padding', 15, async () => {
    await readyProject()
    const ids = [S.id]
    for (const [i, r] of (await extra).entries()) {
      if (r.status === 'rejected') throw blocked(`seed ${others[i]}: ${first(r.reason)}`)
      ids.push(r.value)
    }
    let n = 0
    const bad = ids.flatMap((id) => { const r = pauseCutProblems(id); n += r.cuts; return r.bad })
    if (!n) throw blocked('no applied pause cut in these videos')
    if (bad.length) throw new Error(`${bad.length} problems: ${bad.slice(0, 4).join('; ')}`)
    return `${n} pause cuts in ${ids.length} videos, all clear of words with >= 100 ms padding`
  })
  await check(K, 'GET /api/projects/%2e%2e/media/proxy.mp4 and non-hex ids -> 404', 22, traversal)
  await check(K, 'Draft chat cannot fake a new draft on a real project', 12, async () => {
    const page = await draftPage()
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    if (await page.getByRole('button', { name: /^Change/ }).count()) throw new Error('a Change button is still shown')
    return 'Send disabled, no Change buttons'
  })
  await check(K, 'no suggestion inside an applied cut; nested ones linked; animations on a suggested cut say so', 82, async () => {
    const ops = (await readyProject()).ops.filter((o) => !o.edited) // a user change may nest ranges on purpose
    const inside = (o, c) => { // as planner.tidy: at most min(0.25 s, 10 %) of o outside c
      const n = o.end - o.start
      return c !== o && n - Math.max(0, Math.min(o.end, c.end) - Math.max(o.start, c.start)) <= Math.min(0.25, 0.1 * n) + 1e-6 && c.end - c.start > n
    }
    const auto = ops.filter((o) => o.kind === 'cut' && o.mode === 'auto')
    const sug = ops.filter((o) => o.mode === 'proposed')
    const cuts = sug.filter((o) => o.kind === 'cut')
    const bad = [
      ...sug.filter((o) => auto.some((c) => inside(o, c))).map((o) => `${o.op_id} inside an applied cut`),
      ...auto.filter((o) => auto.some((c) => c.start <= o.start && o.end <= c.end && c.end - c.start > o.end - o.start)).map((o) => `applied ${o.op_id} inside another`),
      ...cuts.filter((o) => !o.inside && cuts.some((c) => inside(o, c))).map((o) => `${o.op_id} nested but not linked`),
      ...ops.filter((o) => o.conflicts_with && !o.why.includes('dropped if you keep the cut at')).map((o) => `${o.op_id} conflicts but does not say so`),
    ]
    if (bad.length) throw new Error(bad.slice(0, 6).join('; '))
    return `${sug.length} suggestions, ${cuts.filter((o) => o.inside).length} linked, ${ops.filter((o) => o.conflicts_with).length} animations on a suggested cut`
  })
  await check(K, '"Accept suggestions…" keeps only >= 70 % sure suggestions by default, says count and seconds', 83, async () => {
    const open = (await readyProject()).ops.filter((o) => o.mode === 'proposed' && !o.decision)
    if (!open.length) throw blocked('no undecided suggestion (needs AI)')
    const page = await draftPage()
    if (await page.getByRole('button', { name: 'Keep all', exact: true }).count()) throw new Error('"Keep all" is still shown')
    await page.getByRole('button', { name: 'Accept suggestions…' }).click()
    const box = page.getByRole('group', { name: 'Accept suggestions' })
    const sure = open.filter((o) => o.confidence >= 0.7).length
    await expect(box).toContainText(new RegExp(`Keep ${sure} suggestions? · the draft loses [\\d.]+ s`))
    const text = (await box.innerText()).split('\n')[0]
    if (open.length > sure) {
      await box.getByRole('checkbox').check()
      await expect(box).toContainText(new RegExp(`Keep ${open.length} suggestions?`))
    }
    await box.getByRole('button', { name: 'Cancel' }).click() // nothing saved: the other checks keep their state
    return `"${text}"; ${open.length - sure} under 70 % only with the checkbox`
  })
  await check(K, '"Make Reels version" opens Export with Reels / Shorts picked', 13, async () => {
    const page = await draftPage()
    await page.getByRole('link', { name: 'Make Reels version' }).click()
    await expect(page.getByRole('button', { name: /^Reels/ })).toHaveAttribute('aria-pressed', 'true')
    return (await page.getByRole('button', { name: /^Reels/ }).innerText()).replace(/\n/g, ' · ')
  })

  // crash during analysis: a fresh project, kill -9 while it is processing, start the API again
  const page = await newPage()
  let crashedId = ''
  await check(K, 'kill -9 during analysis -> project failed within 10 s of the restart', 19, async () => {
    const up = await uploadUI(page)
    if (up.status !== 201) throw blocked(`upload -> ${up.status}`)
    crashedId = up.body.id
    await waitFor(() => project(crashedId).then((p) => p.status), (s) => s === 'processing', 30_000, 'status')
    await page.waitForTimeout(1500) // mid-step
    const st = (await project(crashedId)).status
    if (st !== 'processing') throw blocked(`analysis ended (${st}) before the crash: use a longer video`)
    crash()
    await waitFor(() => project(crashedId).then((p) => p.status), (s) => s === 'failed', 10_000, 'after restart, status')
    return `project ${crashedId} failed after the restart`
  })
  await check(K, 'after the crash the Analyzing screen offers Retry', 19, async () => {
    if (!crashedId) throw blocked('no crashed project')
    await expect(page).toHaveURL(/\/analyzing/)
    await expect(page.getByRole('button', { name: /retry/i })).toBeVisible({ timeout: 10_000 })
      .catch(async () => { throw new Error(`no Retry button; screen says "${(await page.locator('.an-log').innerText().catch(() => '')).replace(/\n/g, ' ')}"`) })
    return 'Retry visible'
  })
  await check(K, 'Retry -> POST /retry 202 -> project ready', 19, async () => {
    if (!crashedId) throw blocked('no crashed project')
    let status
    const btn = page.getByRole('button', { name: /retry/i })
    if (await btn.isVisible()) {
      const resp = page.waitForResponse((r) => r.url().endsWith(`/${crashedId}/retry`))
      await btn.click()
      status = (await resp).status()
    } else status = (await fetch(`${API}/api/projects/${crashedId}/retry`, { method: 'POST' })).status
    if (status !== 202) throw new Error(`POST /retry -> ${status}, want 202`)
    await waitFor(() => project(crashedId).then((p) => p.status), (s) => s === 'ready' || s === 'failed', 600_000, 'retried status')
    const st = (await project(crashedId)).status
    if (st !== 'ready') throw new Error(`retried project ended ${st}`)
    return 'ready after retry'
  })
  await page.close()

  // crash during render: Update draft on the main project, kill -9 while it renders (last: it may leave it stuck)
  let rendering = false
  await check(K, 'kill -9 during a draft render -> render failed within 10 s of the restart', 19, async () => {
    const dp = await draftPage()
    const texts = await dp.locator('article').allInnerTexts()
    const i = texts.findIndex((t) => t.startsWith('Cut'))
    if (i < 0) throw blocked('no cut card to toggle')
    await dp.locator('article').nth(i).getByRole('button', { name: /^Undo/ }).click()
    await dp.getByRole('button', { name: 'Update draft' }).click()
    await waitFor(() => project(S.id).then((p) => p.renders?.draft?.state), (s) => s === 'rendering', 60_000, 'draft render state')
    rendering = true
    crash()
    await waitFor(() => project(S.id).then((p) => p.renders?.draft?.state), (s) => s === 'failed', 10_000, 'after restart, draft render state')
    return 'renders.draft.state = failed'
  })
  await check(K, 'after the render crash the Draft shows the error, not "Rendering…"', 19, async () => {
    if (!rendering) throw blocked('the render crash did not happen')
    const dp = S.page
    await expect(dp.getByText(/Render failed/)).toBeVisible({ timeout: 15_000 })
      .catch(async () => { throw new Error(`Draft says "${await dp.getByRole('complementary', { name: 'AI edits' }).locator('.dr-hint').nth(1).innerText().catch(() => '?')}"`) })
    // a poll that hit the downtime shows the browser's own error: that is a dead end too, not a plain message
    const msg = await dp.getByText(/Render failed/).innerText()
    if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) throw new Error(`Draft shows the raw network error: "${msg}"`)
    const st = (await project(S.id)).renders?.draft?.state
    if (st !== 'failed') throw new Error(`the screen shows an error, but renders.draft.state is still ${st}`)
    return `"${msg}", state failed`
  })
  // last: on a build with #18 the reload drops the project from the page
  await check(K, 'reload on the Draft keeps the real project, not the mock "Lesson 04"', 18, async () => {
    const page = await draftPage()
    const p = await project(S.id)
    await page.reload()
    await page.waitForTimeout(2000)
    const header = await page.locator('header').first().innerText()
    if (/Lesson 04/.test(header) || await page.getByText('Lesson 04').count()) throw new Error(`after reload: "${header.replace(/\n/g, ' ')}"`)
    const name = p.report?.title || p.filename.replace(/\.[^.]+$/, '')
    if (!header.includes(name)) throw new Error(`header "${header.replace(/\n/g, ' ')}" does not name "${name}"`)
    return `header still "${name}"`
  })
}

// ---------- run
const KINDS = { feature, integration, ui, resilience, regression } // `all` runs them in this order (crashes last)
const run = KIND === 'all' ? Object.keys(KINDS) : [KIND]
if (!run.every((k) => KINDS[k])) { console.error(`unknown kind ${KIND}; one of ${Object.keys(KINDS).join(', ')}, all`); process.exit(2) }
const t0 = Date.now()
try {
  for (const k of run) {
    console.log(`\n== ${k}`)
    try { await KINDS[k]() } catch (e) { await check(k, 'aborted', null, () => { throw e }) }
  }
} finally {
  await browser.close()
  const count = (st) => results.filter((r) => r.status === st).length
  const totals = Object.fromEntries(['PASS', 'FAIL', 'XFAIL', 'XPASS'].map((s) => [s, count(s)]))
  writeFileSync(`${OUT}/summary.json`, JSON.stringify({ build: BUILD, llm: LLM || null, video: VIDEO, kind: KIND, project: S.id,
    known: KNOWN, known_but_closed: [...closed], totals, minutes: +((Date.now() - t0) / 60000).toFixed(1), results }, null, 1))
  console.log(`\nbuild ${BUILD} · LLM_BACKEND='${LLM ?? ''}' · ${((Date.now() - t0) / 60000).toFixed(1)} min`)
  for (const k of run) {
    console.log(`\n${k}`)
    for (const r of results.filter((x) => x.kind === k)) console.log(`  ${r.status.padEnd(5)}  ${(r.issue ? '#' + r.issue : '').padEnd(4)}  ${r.name}`)
  }
  console.log(`\n${Object.entries(totals).map(([s, n]) => `${n} ${s}`).join(' · ')} · evidence: ${OUT}`)
  if (count('XPASS')) console.log('XPASS: the bug looks fixed. Remove its number from KNOWN in check.mjs so a regression fails hard.')
  for (const n of closed) console.log(`#${n} is closed on GitHub: remove it from KNOWN in check.mjs (already treated as fixed).`)
  process.exitCode = count('FAIL') ? 1 : 0
}
