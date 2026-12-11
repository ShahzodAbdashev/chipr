import { expect, test, type Page, type Route } from '@playwright/test'

// User edits of AI ops and captions, against a mocked project (the edit endpoints are new). The mock follows the API
// contract: PATCH ops/{id} with start/end/params snaps the range (to 0.5 s here), checks the title length (422),
// keeps the AI original and sets decision keep; PATCH words changes caption words; GET timeline returns them.
type Op = Record<string, unknown> & { op_id: string; start: number; end: number; params: Record<string, unknown> }

function mock(page: Page, extra: Partial<Op>[] = []) {
  const op = (o: Partial<Op> & { op_id: string; kind: string }) => ({ agent: 'cut', start: 0, end: 40, why: '', params: {}, confidence: 0.95,
    mode: 'auto', decision: null, edited: false, original: null, ...o })
  const ops: Op[] = [
    op({ op_id: 'a1', kind: 'title', agent: 'animation', mode: 'proposed', confidence: 0.8, start: 2, end: 5, why: 'the main topic', params: { text: 'REST API' } }),
    op({ op_id: 'c1', kind: 'cut', start: 10, end: 11.5, why: 'Long pause (1.5 s)' }),
    op({ op_id: 'c2', kind: 'cut', start: 20, end: 21, why: 'Filler sound "ehh"' }),
    op({ op_id: 'c3', kind: 'cut', start: 30, end: 31, why: 'Restart, kept the last take' }),
    op({ op_id: 'v1', kind: 'voice', agent: 'sound', why: 'cleaned' }),
    op({ op_id: 'k1', kind: 'captions', agent: 'captions', why: 'captions' }),
    ...extra.map((o) => op({ kind: 'cut', mode: 'proposed', ...o } as Op & { kind: string })),
  ]
  const words = ['Salom', 'bugn', 'REST', 'API', 'haqida']
  const calls: { url: string; body: unknown }[] = []
  const json = (r: Route, body: unknown, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const lines = () => [[0, 2, 0.5, 2], [2, 5, 3, 5]].map(([a, b, start, end]) => {
    const ws = words.slice(a, b).map((w, k) => ({ i: a + k, w })).filter((x) => x.w)
    return { text: ws.map((x) => x.w).join(' '), start, end, words: ws }
  })
  const project = () => ({ id: 'p1', filename: 'lesson.mp4', status: 'ready', duration: 40, meta: { width: 640, height: 360 }, ops, report: null,
    renders: { draft: { state: 'ready', version: 1, duration: 36.5 } } })
  const timeline = () => ({ duration: 36.5, lines: lines(), segs: [[0, 10, 0], [11.5, 20, 10], [21, 30, 18.5], [31, 40, 27.5]]
    .map(([start, end, out_start]) => ({ start, end, rate: 1, zoom: 1, out_start })) })

  void page.route(/\/api\/projects\/p1(\/.*)?$/, async (r) => {
    const req = r.request()
    const path = new URL(req.url()).pathname.replace('/api/projects/p1', '')
    if (req.method() === 'GET' && path === '') return json(r, project())
    if (req.method() === 'GET' && path === '/timeline') return json(r, timeline())
    if (req.method() !== 'PATCH') return r.fulfill({ status: 404 })
    const body = req.postDataJSON()
    calls.push({ url: path, body })
    if (path === '/words') {
      for (const e of body.edits) words[e.i] = e.w
      return json(r, { changed: body.edits.length })
    }
    const o = ops.find((x) => path === `/ops/${x.op_id}`)!
    if (!('start' in body) && !('params' in body)) { o.decision = body.decision; return json(r, {}) }
    if (typeof body.params?.text === 'string' && body.params.text.length > 32) return json(r, { detail: 'The title is longer than 32 letters' }, 422)
    const original = o.original ?? { start: o.start, end: o.end, params: o.params }
    const snap = (t: number) => Math.round(t * 2) / 2
    Object.assign(o, { start: snap(body.start ?? o.start), end: snap(body.end ?? o.end), params: body.params ?? o.params, decision: 'keep' })
    Object.assign(o, { edited: true, original }) // as the real API: kept after a reset too
    return json(r, o)
  })
  void page.route(/\/media\//, (r) => r.fulfill({ status: 404 }))
  return { calls, ops, words }
}

test('edit a cut range, an animation text and caption words; reset to AI; #52 middle cut mark takes a click', async ({ page }) => {
  const m = mock(page)
  await page.goto('/draft?p=p1')
  await expect(page.getByRole('heading', { name: 'AI made 6 edits' })).toBeVisible()

  // cut: end +0.1 s three times, Save -> PATCH with source seconds, the snapped range is shown, card says Edited
  const card = page.locator('article', { hasText: 'Long pause' })
  const edit = card.getByRole('button', { name: /^Edit: Long pause/ })
  await edit.click()
  const end = card.getByLabel('End', { exact: true })
  await expect(end).toHaveValue('00:11.5')
  await expect(card.getByText('Cuts snap to the nearest word edge')).toBeVisible()
  for (let k = 0; k < 3; k++) await card.getByRole('button', { name: 'End 0.1 s later' }).click()
  await expect(end).toHaveValue('00:11.8')
  await end.press('Enter') // Enter saves
  await expect(card.getByRole('form')).toHaveCount(0)
  expect(m.calls.at(-1)).toEqual({ url: '/ops/c1', body: { start: 10, end: 11.8 } })
  await expect(card.locator('.dr-card__at')).toHaveText('00:10–00:12') // server snapped 11.8 -> 12.0
  await expect(card).toContainText('Edited')
  await expect(card).toContainText('Kept')
  await expect(edit).toBeFocused()
  await expect(page.getByRole('status').filter({ hasText: 'Saved · edited' })).toBeAttached()
  await expect(page.getByText('Your changes are not in the video yet')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Update draft' })).toBeEnabled()

  // Reset to AI sends the original back; Edited goes away (the op equals its original again)
  await card.getByRole('button', { name: 'Reset to AI' }).click()
  await expect(card).not.toContainText('Edited')
  expect(m.calls.at(-1)).toEqual({ url: '/ops/c1', body: { start: 10, end: 11.5 } }) // no params: a cut has none
  await expect(card.getByRole('button', { name: 'Reset to AI' })).toHaveCount(0)
  await expect(card.locator('.dr-card__at')).toHaveText('00:10–00:11')

  // title: too long -> the server's 422 inline; typing J/Y in the box does not drive the review keys; Esc cancels
  const title = page.locator('article', { hasText: 'Pop title' })
  await title.getByRole('button', { name: /^Edit: Pop title/ }).click()
  const text = title.getByLabel(/^text/)
  await expect(text).toHaveAttribute('maxlength', '32')
  await text.fill('y'.repeat(32))
  await text.evaluate((el: HTMLInputElement) => { el.maxLength = 99 }) // past the hint, so the server answers
  await text.pressSequentially('jy')
  await title.getByRole('button', { name: 'Save' }).click()
  await expect(title.getByRole('alert')).toHaveText('The title is longer than 32 letters')
  await expect(title).toContainText('To review') // not kept by Y, not saved
  await text.press('Escape')
  await expect(title.getByRole('form')).toHaveCount(0)
  await expect(title.getByRole('button', { name: /^Edit: Pop title/ })).toBeFocused()

  await title.getByRole('button', { name: /^Edit: Pop title/ }).click()
  await title.getByLabel(/^text/).fill('Go’da REST API')
  await title.getByRole('button', { name: 'Save' }).click()
  await expect(title.locator('.dr-card__title')).toHaveText('Pop title · Go’da REST API')
  expect(m.calls.at(-1)).toEqual({ url: '/ops/a1', body: { params: { text: 'Go’da REST API' } } })
  await expect(title).toContainText('Kept')
  await page.screenshot({ path: 'e2e/.shots/edit-op.png' })

  // Transcript tab (was Captions, renamed in #101): fix "bugn", hide nothing else; only the changed word is sent; the list shows the fix
  await page.getByRole('tab', { name: 'Transcript' }).click()
  const line = page.locator('.ef-line', { hasText: 'Salom bugn' })
  await line.getByRole('button', { name: /^Edit caption/ }).click()
  await line.getByLabel('Word 2: bugn').fill('bugun')
  await line.getByLabel('Word 2: bugn').press('Enter')
  await expect(page.getByText('Salom bugun')).toBeVisible()
  expect(m.calls.at(-1)).toEqual({ url: '/words', body: { edits: [{ i: 1, w: 'bugun' }] } })
  await expect(page.getByRole('button', { name: /^Edit caption: Salom bugun/ })).toBeFocused()
  await page.screenshot({ path: 'e2e/.shots/captions.png' })

  // Pro editor (#52): the middle cut is a 6 px mark; a click 2 px beside it still selects it
  await page.getByRole('link', { name: /Pro mode · timeline/ }).click()
  const mid = page.locator('.ed-clip--cut').nth(1)
  await expect(mid).toHaveAttribute('aria-label', /Filler sound/)
  await mid.scrollIntoViewIfNeeded()
  const box = (await mid.boundingBox())!
  expect(box.width).toBeLessThan(8)
  await page.mouse.click(box.x - 2, box.y + box.height / 2) // 12 px hit area: 3 px each side of the 6 px mark
  const sel = page.getByLabel('Selected edit')
  await expect(sel).toContainText('Filler sound')
  await expect(sel.getByRole('button', { name: /^Edit:/ })).toBeVisible()

  // a caption clip opens the same line editor in Properties
  await page.locator('.ed-clip--cap').nth(1).click()
  const props = page.getByLabel('Selected caption line')
  await props.getByRole('button', { name: /^Edit caption/ }).click()
  await props.getByLabel('Word 3: haqida').fill('')
  await props.getByRole('button', { name: 'Save' }).click()
  expect(m.calls.at(-1)).toEqual({ url: '/words', body: { edits: [{ i: 4, w: '' }] } })
  await expect(props).toContainText('REST API')
  await expect(props).not.toContainText('haqida')
  await expect(page.getByRole('region', { name: 'Timeline' }).getByText('Your changes are not in the video yet')).toBeVisible()
  await page.screenshot({ path: 'e2e/.shots/editor-caption.png' })
})

test('#83 bulk actions: keep applied edits, accept only sure suggestions; #82 smaller option, more ideas', async ({ page }) => {
  const m = mock(page, [
    { op_id: 's1', start: 12, end: 14, confidence: 0.9, why: 'Said twice' },
    { op_id: 's2', start: 15, end: 16, confidence: 0.4, why: "Opening exclamation 'Ayyo'" },
    { op_id: 's3', start: 22, end: 29, confidence: 0.6, why: 'Hesitant list of topics' },
    { op_id: 's4', start: 25, end: 26, confidence: 0.6, why: "Possible filler word 'Mana'", inside: 's3' },
  ])
  await page.goto('/draft?p=p1')
  await expect(page.getByRole('heading', { name: 'AI made 10 edits' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Keep all', exact: true })).toHaveCount(0)
  await expect(page.locator('article', { hasText: 'Said twice' })).toContainText('removes 2.0 s')
  await expect(page.locator('.dr-sub article', { hasText: 'Mana' })).toContainText('Smaller option') // under its parent
  const ideas = page.getByRole('button', { name: /More ideas · 1 suggestions/ })
  await expect(ideas).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByText('Ayyo')).toHaveCount(0)

  // accept: only >= 70 % by default (the 80 % title and the 90 % cut), with the count and the seconds
  await page.getByRole('button', { name: 'Accept suggestions…' }).click()
  const confirm = page.getByRole('group', { name: 'Accept suggestions' })
  await expect(confirm).toContainText('Keep 2 suggestions · the draft loses 2.0 s')
  await confirm.getByRole('checkbox', { name: 'Include 3 less sure (under 70%)' }).check()
  await expect(confirm).toContainText('Keep 5 suggestions · the draft loses 10.0 s') // 2 + 1 + 7: s4 inside s3 counts once
  await page.screenshot({ path: 'e2e/.shots/draft-accept.png' })
  await confirm.getByRole('checkbox').uncheck()
  await confirm.getByRole('button', { name: 'Keep 2' }).click()
  await expect(confirm).toHaveCount(0)
  await expect.poll(() => m.calls.map((c) => c.url).sort()).toEqual(['/ops/a1', '/ops/s1'])
  expect(m.ops.filter((o) => o.decision === 'keep').map((o) => o.op_id).sort()).toEqual(['a1', 's1'])

  // keep applied: the AI's applied ones, never a suggestion
  m.calls.length = 0
  await page.getByRole('button', { name: 'Keep applied edits' }).click()
  await expect.poll(() => m.calls.map((c) => c.url).sort()).toEqual(['/ops/c1', '/ops/c2', '/ops/c3', '/ops/k1', '/ops/v1'])
  await expect(page.getByRole('button', { name: 'Keep applied edits' })).toBeDisabled()
  expect(m.ops.filter((o) => o.decision == null).map((o) => o.op_id).sort()).toEqual(['s2', 's3', 's4'])
  await ideas.click()
  await expect(page.locator('article', { hasText: 'Ayyo' })).toContainText('To review')
})
