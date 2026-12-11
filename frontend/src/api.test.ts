import { afterEach, describe, expect, it, vi } from 'vitest'
import { changeOp, decideOp, editWords, deleteProject, exportSize, fileStem, getProject, media, mmss, projectPatch, retryProject, span, toEdit, waitRender, type ApiOp, type ApiProject } from './api'

const op = (o: Partial<ApiOp>): ApiOp => ({
  op_id: 'op1', agent: 'cut', kind: 'cut', start: 0, end: 1, why: 'Long pause (1.0 s)', params: {},
  confidence: 0.9, mode: 'auto', decision: null, ...o,
})

describe('mmss', () => {
  it('formats seconds', () => {
    expect(mmss(0)).toBe('00:00')
    expect(mmss(61.9)).toBe('01:01')
    expect(mmss(600)).toBe('10:00')
  })
})

describe('toEdit', () => {
  it('cut: the reason is the title, mode and confidence are the why', () => {
    const e = toEdit(op({ start: 12, end: 14.5 }))
    expect(e).toMatchObject({ id: 'op1', kind: 'Cut', at: '00:12–00:14', title: 'Long pause (1.0 s)', start: 12, end: 14.5, confidence: 0.9 })
    expect(e.why).toBe('Applied automatically · 90% sure')
    expect(e.applied).toBe(true)
  })

  it("user cut (#101): titled with the words cut", () => {
    const e = toEdit(op({ op_id: 'u1', agent: 'user', why: 'You cut this', confidence: 1, decision: 'keep', params: { text: 'bugun biz Go' } }))
    expect(e).toMatchObject({ kind: 'Cut', title: "You cut: 'bugun biz Go'", why: 'Your edit · from the transcript', applied: true })
  })

  it('proposed template: asks the user to keep it', () => {
    const e = toEdit(op({ kind: 'steps', agent: 'animation', mode: 'proposed', confidence: 0.75, why: 'lists three steps',
      params: { heading: 'Uchta qadam', items: ['Router', 'Handler'] } }))
    expect(e.kind).toBe('Animation')
    expect(e.applied).toBe(false)
    expect(e.title).toBe('Steps · Uchta qadam: Router · Handler')
    expect(e.why).toBe('lists three steps · Suggested · 75% sure, keep it to apply')
  })

  it('whole-video edits', () => {
    const v = toEdit(op({ kind: 'voice', agent: 'sound', start: 0, end: 98 }))
    expect(v).toMatchObject({ kind: 'Sound', at: 'Whole video' })
    expect(v.start).toBeUndefined() // no place to jump to
    expect(toEdit(op({ kind: 'captions', agent: 'captions' }))).toMatchObject({ kind: 'Captions', at: 'Whole video' })
  })

  it('every template has a label', () => {
    for (const kind of ['title', 'term', 'steps', 'compare', 'number', 'flow', 'note', 'recap', 'emphasis', 'speed', 'reframe', 'stabilize'])
      expect(toEdit(op({ kind, why: 'WHY' })).title).not.toBe('WHY')
  })
})

describe('fileStem (#35)', () => {
  it('keeps Cyrillic, Uzbek and Latin letters', () => {
    expect(fileStem('Урок 4: REST API', 'x.mp4')).toBe('урок-4-rest-api')
    expect(fileStem('Oʻzbek tili · 1-dars', 'x.mp4')).toBe('oʻzbek-tili-1-dars')
  })
  it('falls back to the upload name, then to "video"', () => {
    expect(fileStem('!!! ···', 'Лекция_2.MOV')).toBe('лекция-2')
    expect(fileStem('', '...')).toBe('video')
  })
  it('media() adds the download name', () => {
    expect(media('abc', 'export.mp4', 2, 'урок')).toMatch(/export\.mp4\?v=2&dl=%D1%83%D1%80%D0%BE%D0%BA$/)
    expect(media('abc', 'export.srt', undefined, 'a b')).toMatch(/export\.srt\?dl=a%20b$/)
  })
})

describe('exportSize (#14): what the render really makes, never upscaled', () => {
  it('16:9 keeps the source frame, at most 1080 high', () => {
    expect(exportSize({ width: 1280, height: 720 }, false)).toEqual([1280, 720])
    expect(exportSize({ width: 3840, height: 2160 }, false)).toEqual([1920, 1080])
  })
  it('9:16 crops the full height of a wide source, at most 1920 high', () => {
    expect(exportSize({ width: 1280, height: 720 }, true)).toEqual([404, 720])
    expect(exportSize({ width: 3840, height: 2160 }, true)).toEqual([1080, 1920])
    expect(exportSize({ width: 1080, height: 1920 }, true)).toEqual([1080, 1920])
  })
})

describe('projectPatch', () => {
  const p: ApiProject = {
    id: 'abc', filename: 'lesson-04.mp4', status: 'ready', duration: 98.4, meta: { width: 848, height: 464 },
    ops: [op({}), op({ op_id: 'op2', decision: 'undo' })],
    report: { title: 'Birinchi videom' }, renders: { draft: { state: 'ready', version: 3, duration: 81.1 } },
  }

  it('uses the rendered draft and its length', () => {
    const s = projectPatch(p)
    expect(s.draftDuration).toBe('01:21')
    expect(s.rawDuration).toBe('01:38')
    expect(s.previewUrl).toBe(media('abc', 'draft.mp4', 3))
    expect(s.previewUrl).toMatch(/\/api\/projects\/abc\/media\/draft\.mp4\?v=3$/)
    expect(s.originalUrl).toMatch(/proxy\.mp4$/)
    expect(s.title).toBe('Birinchi videom')
    expect(s.decisions).toEqual({ op1: undefined, op2: 'undo' })
  })

  it('falls back to the upload before any render', () => {
    const s = projectPatch({ ...p, renders: null, report: null })
    expect(s.previewUrl).toMatch(/proxy\.mp4$/)
    expect(s.title).toBe('lesson-04')
    expect(s.draftDuration).toBe('01:38')
  })
})

// fetch stub: answers each call with the next [status, body], the last one repeats
function stubFetch(...answers: [number, unknown][]) {
  const calls: [string, RequestInit | undefined][] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push([url, init])
    const [status, body] = answers.length > 1 ? answers.shift()! : answers[0]
    return new Response(JSON.stringify(body), { status })
  })
  return calls
}
afterEach(() => vi.unstubAllGlobals())

describe('server calls', () => {
  it('retryProject posts and returns the project; 409 says why', async () => {
    const calls = stubFetch([202, { id: 'abc', status: 'processing' }])
    expect(await retryProject('abc')).toEqual({ id: 'abc', status: 'processing' })
    expect(calls[0][0]).toMatch(/\/api\/projects\/abc\/retry$/)
    expect(calls[0][1]?.method).toBe('POST')
    stubFetch([409, { detail: 'Only a failed project can be retried' }])
    await expect(retryProject('abc')).rejects.toThrow('Only a failed project can be retried')
  })

  it('decideOp throws when the server did not save it', async () => {
    stubFetch([200, {}])
    await expect(decideOp('abc', 'op1', 'keep')).resolves.toBeUndefined()
    stubFetch([500, { detail: 'boom' }])
    await expect(decideOp('abc', 'op1', 'keep')).rejects.toThrow()
  })

  it('changeOp PATCHes the change and returns the saved op; 422 detail is the message', async () => {
    const saved = { op_id: 'op1', start: 12.1, end: 14.6, edited: true }
    const calls = stubFetch([200, saved])
    expect(await changeOp('abc', 'op1', { start: 12, end: 14.5 })).toEqual(saved)
    expect(calls[0][0]).toMatch(/\/api\/projects\/abc\/ops\/op1$/)
    expect(calls[0][1]?.method).toBe('PATCH')
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual({ start: 12, end: 14.5 })
    stubFetch([422, { detail: 'text is longer than 32 letters' }])
    await expect(changeOp('abc', 'op1', { params: { text: 'x' } })).rejects.toThrow('longer than 32')
  })

  it('editWords PATCHes {edits} and returns the count; 409 says why', async () => {
    const calls = stubFetch([200, { changed: 2 }])
    expect(await editWords('abc', [{ i: 3, w: 'bugun' }, { i: 4, w: '' }])).toBe(2)
    expect(calls[0][0]).toMatch(/\/api\/projects\/abc\/words$/)
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual({ edits: [{ i: 3, w: 'bugun' }, { i: 4, w: '' }] })
    stubFetch([409, { detail: 'The project is not ready' }])
    await expect(editWords('abc', [{ i: 3, w: 'a' }])).rejects.toThrow('not ready')
  })

  it('deleteProject sends DELETE; gone already is fine; 409 says why', async () => {
    const calls = stubFetch([200, null])
    await expect(deleteProject('abc')).resolves.toBeUndefined()
    expect(calls[0][0]).toMatch(/\/api\/projects\/abc$/)
    expect(calls[0][1]?.method).toBe('DELETE')
    stubFetch([404, { detail: 'Project not found' }])
    await expect(deleteProject('abc')).resolves.toBeUndefined()
    stubFetch([409, { detail: 'The video is still being edited.' }])
    await expect(deleteProject('abc')).rejects.toThrow('still being edited')
  })

  it('getProject: unknown id has a plain message', async () => {
    stubFetch([404, { detail: 'Project not found' }])
    await expect(getProject('nope')).rejects.toThrow(/does not exist/)
  })

  it('waitRender stops on failed and gives up after the timeout', async () => {
    stubFetch([200, { renders: { draft: { state: 'rendering' } } }], [200, { renders: { draft: { state: 'failed', error: 'x' } } }])
    expect((await waitRender('abc', 'draft', undefined, 1)).renders?.draft?.state).toBe('failed')
    stubFetch([200, { renders: { draft: { state: 'rendering' } } }])
    await expect(waitRender('abc', 'draft', undefined, 1, 20)).rejects.toThrow(/too long/)
  })

  it('waitRender keeps polling while the server is down (crash, restart) and shows its message after', async () => {
    let n = 0
    vi.stubGlobal('fetch', async () => {
      if (++n < 3) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ renders: { draft: { state: 'failed', error: 'The server restarted during the render.' } } }))
    })
    expect((await waitRender('abc', 'draft', undefined, 1)).renders?.draft?.error).toMatch(/restarted/)
  })

  it('waitRender passes on the real progress and waits as long as it moves', async () => {
    let n = 0
    vi.stubGlobal('fetch', async () => {
      n++
      await new Promise((r) => setTimeout(r, 15))
      const draft = n < 5 ? { state: 'rendering', pct: n * 20 } : { state: 'ready', version: 2 }
      return new Response(JSON.stringify({ renders: { draft } }))
    })
    const seen: number[] = []
    // each poll takes longer than the 10 ms timeout, but the progress moved every time
    expect((await waitRender('abc', 'draft', (p) => seen.push(p), 1, 10)).renders?.draft?.state).toBe('ready')
    expect(seen).toEqual([20, 40, 60, 80])
  })

  it('span shows a time range, or one time', () => {
    expect(span(130, 160)).toBe('02:10–02:40')
    expect(span(5, null)).toBe('00:05')
    expect(span(5.2, 5.8)).toBe('00:05')
  })
})
