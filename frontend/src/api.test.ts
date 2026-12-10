import { describe, expect, it } from 'vitest'
import { media, mmss, projectPatch, toEdit, type ApiOp, type ApiProject } from './api'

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
    expect(e).toMatchObject({ id: 'op1', kind: 'Cut', at: '00:12–00:14', title: 'Long pause (1.0 s)' })
    expect(e.why).toBe('Applied automatically · 90% sure')
    expect(e.applied).toBe(true)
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
    expect(toEdit(op({ kind: 'voice', agent: 'sound', start: 0, end: 98 }))).toMatchObject({ kind: 'Sound', at: 'Whole video' })
    expect(toEdit(op({ kind: 'captions', agent: 'captions' }))).toMatchObject({ kind: 'Captions', at: 'Whole video' })
  })

  it('every template has a label', () => {
    for (const kind of ['title', 'term', 'steps', 'compare', 'number', 'flow', 'note', 'recap', 'emphasis', 'speed', 'reframe'])
      expect(toEdit(op({ kind, why: 'WHY' })).title).not.toBe('WHY')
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
