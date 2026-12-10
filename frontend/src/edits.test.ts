import { describe, expect, it } from 'vitest'
import type { ApiOp } from './api'
import { captionStyle, changeBody, fields, fmtT, isEdited, nudge, parseT, resetBody, suggestedEdits, toParams, wordEdits } from './edits'

const op = (o: Partial<ApiOp>): ApiOp => ({
  op_id: 'op1', agent: 'cut', kind: 'cut', start: 12.34, end: 14, why: 'Long pause', params: {},
  confidence: 0.9, mode: 'auto', decision: null, ...o,
})

describe('time fields', () => {
  it('formats and parses mm:ss.s', () => {
    expect(fmtT(65.25)).toBe('01:05.3')
    expect(fmtT(59.96)).toBe('01:00.0')
    expect(fmtT(-1)).toBe('00:00.0')
    expect(parseT('01:05.3')).toBe(65.3)
    expect(parseT('1:05')).toBe(65)
    expect(parseT('65,5')).toBe(65.5)
    expect(parseT(' 2:00.0 ')).toBe(120)
    for (const bad of ['', 'abc', '1:75', '1:2:3', '-1']) expect(parseT(bad)).toBeUndefined()
  })
  it('nudges by 0.1 s and leaves a bad value alone', () => {
    expect(nudge('00:12.3', 0.1)).toBe('00:12.4')
    expect(nudge('00:00.0', -0.1)).toBe('00:00.0')
    expect(nudge('x', 0.1)).toBe('x')
  })
})

describe('changeBody', () => {
  it('sends nothing when nothing changed (rounded times are not sent back)', () => {
    expect(changeBody(op({}), '00:12.3', '00:14.0', [])).toEqual({})
  })
  it('sends the range in source seconds when a time changed', () => {
    expect(changeBody(op({}), '00:12.3', '00:14.5', [])).toEqual({ start: 12.34, end: 14.5 })
  })
  it('refuses a bad time or an end before the start', () => {
    expect(() => changeBody(op({}), 'abc', '00:14.0', [])).toThrow(/01:05.3/)
    expect(() => changeBody(op({}), '00:15.0', '00:14.0', [])).toThrow(/after the start/)
  })
  it('sends params when a slot changed, lists item by item', () => {
    const o = op({ kind: 'steps', params: { heading: 'Qadamlar', items: ['bir', 'ikki'] } })
    const fs = fields('steps', o.params)
    expect(fs).toEqual([{ key: 'heading', value: 'Qadamlar', max: 32 }, { key: 'items', i: 0, value: 'bir', max: 42 }, { key: 'items', i: 1, value: 'ikki', max: 42 }])
    fs[2] = { ...fs[2], value: 'uch' }
    expect(changeBody(o, fmtT(o.start), fmtT(o.end), fs)).toEqual({ params: { heading: 'Qadamlar', items: ['bir', 'uch'] } })
  })
  it('leaves number slots (emphasis zoom) out of the inputs and untouched', () => {
    const p = { zoom: 1.1, words: ['muhim'] }
    expect(fields('emphasis', p)).toEqual([{ key: 'words', i: 0, value: 'muhim', max: 20 }])
    expect(toParams(p, [{ key: 'words', i: 0, value: 'juda' }])).toEqual({ zoom: 1.1, words: ['juda'] })
  })
})

describe('resetBody / isEdited', () => {
  const original = { start: 10, end: 11, params: { text: 'REST API' } }
  it('puts the AI original back, only for an op that differs from it', () => {
    expect(resetBody(op({ edited: true, original, start: 10, end: 11.5, params: { text: 'REST API' } }))).toEqual({ start: 10, end: 11 }) // a cut: no params
    expect(resetBody(op({ edited: true, original, start: 10, end: 11, params: { text: 'Go' } }))).toEqual(original)
    expect(resetBody(op({ edited: false, original: null }))).toBeUndefined()
    expect(resetBody(op({}))).toBeUndefined()
  })
  it('after a reset (server keeps edited + original) it is not edited; 1 ms rounding is no change', () => {
    const back = op({ edited: true, original: { ...original, start: 10.0004 }, start: 10, end: 11, params: { text: 'REST API' } })
    expect(isEdited(back)).toBe(false)
    expect(resetBody(back)).toBeUndefined()
  })
})

describe('wordEdits', () => {
  it('sends only the changed words, by transcript number; empty hides', () => {
    const words = [{ i: 7, w: 'Salom' }, { i: 8, w: 'bugn' }, { i: 9, w: 'ehh' }]
    expect(wordEdits(words, ['Salom', 'bugun ', ''])).toEqual([{ i: 8, w: 'bugun' }, { i: 9, w: '' }])
    expect(wordEdits(words, ['Salom', 'bugn', 'ehh'])).toEqual([])
  })
})

describe('caption fixes and hidden words (#79, #80)', () => {
  it('a hidden word box starts empty: left empty it stays hidden, typed it comes back', () => {
    const words = [{ i: 1, w: 'Salom' }, { i: 2, w: 'API', hidden: true }]
    expect(wordEdits(words, ['Salom', ''])).toEqual([])
    expect(wordEdits(words, ['Salom', 'API'])).toEqual([{ i: 2, w: 'API' }])
  })
  it('Accept all sends every open AI fix, never one on a hidden word', () => {
    const fix = (w: string) => ({ w, why: 'misheard' })
    const lines = [
      { text: 'a b', start: 0, end: 1, words: [{ i: 1, w: "Westminster'di", suggest: fix("Westminster'da") }, { i: 2, w: 'b' }] },
      { text: 'c', start: 1, end: 2, words: [{ i: 3, w: 'c', hidden: true, suggest: fix('d') }, { i: 4, w: 'e', suggest: fix('f') }] },
      { text: 'old', start: 2, end: 3 },
    ]
    expect(suggestedEdits(lines)).toEqual([{ i: 1, w: "Westminster'da" }, { i: 4, w: 'f' }])
  })
})

describe('captionStyle (#81)', () => {
  it('fills defaults and ignores unknown values', () => {
    expect(captionStyle({})).toEqual({ highlight: 'blue', size: 'm', position: 'bottom' })
    expect(captionStyle({ highlight: 'yellow', size: 'xl', position: 'top' })).toEqual({ highlight: 'yellow', size: 'm', position: 'top' })
  })
})
