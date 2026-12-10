import { describe, expect, it } from 'vitest'
import type { Edit } from './store'
import type { Group } from './review'
import type { ApiOp } from './api'
import { rank, removes, rows, seekTo, suggestions } from './review'
import type { ApiTimeline } from './timeline'

const ed = (id: string, title: string, start: number, o: Partial<Edit> = {}): Edit =>
  ({ id, kind: 'Cut', at: '', title, why: '', applied: true, confidence: 0.9, start, end: start + 1, ...o })

const edits = [
  ed('a', 'Silent intro (2.0 s)', 0, { confidence: 0.95 }),
  ed('b', 'Long pause (1.2 s)', 5),
  ed('c', "Filler sound 'umm'", 8),
  ed('d', 'Pop title · REST', 9, { kind: 'Animation', applied: false, confidence: 0.7 }),
  ed('e', 'Long pause (1.5 s)', 12, { end: 14 }),
  ed('f', 'Restart, cut the first take', 15, { confidence: 0.6 }),
  ed('g', 'Long pause (0.9 s)', 20),
]
const ids = (reviewFirst: boolean) => rows(edits, reviewFirst).map((x) => ('key' in x ? `${x.key}:${x.edits.length}:${x.seconds}` : x.edit.id))

describe('review list', () => {
  it('ranks suggestions, then unsure applied edits, then sure ones', () => {
    expect(edits.map(rank)).toEqual([2, 2, 2, 0, 2, 1, 2])
  })

  it('folds 3+ sure cuts of one kind into a group at the first one, in time order', () => {
    expect(ids(false)).toEqual(['a', 'Long pause:3:4', 'c', 'd', 'f'])
  })

  it('to review first: suggestions, then unsure, then the rest in time order', () => {
    expect(ids(true)).toEqual(['d', 'f', 'a', 'Long pause:3:4', 'c'])
  })

  it('never groups suggestions, unsure cuts or fewer than 3', () => {
    const few = [ed('x', 'Long pause (1 s)', 1), ed('y', 'Long pause (2 s)', 3), ed('z', 'Long pause (3 s)', 5, { applied: false })]
    expect(rows(few, false).every((x) => 'edit' in x)).toBe(true)
  })
})

// the user's video (#82, #83): suggestions with their confidences and links
const sug = (id: string, start: number, end: number, confidence: number, o: Partial<ApiOp> = {}, kind: Edit['kind'] = 'Cut'): Edit =>
  ed(id, id, start, { kind, applied: false, confidence, end, op: { kind: kind === 'Cut' ? 'cut' : 'emphasis', params: {}, ...o } as ApiOp })
const video = [
  ed('op2', 'Silent intro', 0, { end: 3.92, op: { kind: 'cut', params: {} } as ApiOp }),
  sug('op4', 4.04, 4.6, 0.4),
  sug('op5', 11.46, 13, 0.6),
  sug('op14', 11.5, 12.92, 0.7, { conflicts_with: 'op5' }, 'Animation'),
  sug('op6', 13.5, 25.17, 0.5),
  sug('op7', 16.46, 16.76, 0.6, { inside: 'op6' }),
  ed('op8', 'Long pause', 19.28, { end: 21.36, op: { kind: 'cut', params: {} } as ApiOp }),
  sug('op9', 53.22, 54.04, 0.35),
  sug('op10', 60, 70, 0.9),
]

describe('suggestions', () => {
  it('smaller options sit under their parent card, under 50 % sure go to a closed More ideas group', () => {
    const r = rows(video, false)
    expect(r.map((x) => ('key' in x ? `${x.key}:${x.edits.map((e) => e.id).join(',')}` : x.edit.id + (x.sub ? `>${x.sub.map((e) => e.id).join(',')}` : ''))))
      .toEqual(['op2', 'op5', 'op14', 'op6>op7', 'op8', 'op10', 'More ideas:op4,op9'])
    expect((r[r.length - 1] as Group).ideas).toBe(true)
  })

  it('accept: undecided suggestions, only >= 70 % by default, seconds the draft loses', () => {
    expect(suggestions(video, {}, false).map((e) => e.id)).toEqual(['op14', 'op10'])
    expect(suggestions(video, { op10: 'undo' }, false).map((e) => e.id)).toEqual(['op14'])
    expect(suggestions(video, {}, true).map((e) => e.id)).toEqual(['op4', 'op5', 'op14', 'op6', 'op7', 'op9', 'op10'])
    // op7 sits in op6 and op8 is already cut: 11.67 - 2.08 s, not the sum
    expect(removes(suggestions(video, {}, true), video, {})).toBeCloseTo(0.56 + 1.54 + 11.67 - 2.08 + 0.82 + 10, 2)
    expect(removes([video[4]], video, { op8: 'undo' })).toBeCloseTo(11.67, 2)
    expect(removes([video[3]], video, {})).toBe(0) // an animation removes nothing
  })
})

describe('seekTo', () => {
  // source 0-2 cut, 2-6 kept, 6-8 cut, 8-13 kept
  const tl: ApiTimeline = { duration: 9, segs: [{ start: 2, end: 6, rate: 1, zoom: 1, out_start: 0 }, { start: 8, end: 13, rate: 1, zoom: 1, out_start: 4 }], lines: [] }
  it('jumps 2 s before the edit, in draft time on the draft', () => {
    expect(seekTo(ed('a', 'x', 10), tl, true)).toBe(4) // source 10 -> draft 6
    expect(seekTo(ed('a', 'x', 6.5), tl, true)).toBe(2) // inside a cut: the cut point
    expect(seekTo(ed('a', 'x', 1), tl, true)).toBe(0)
    expect(seekTo(ed('a', 'x', 10), tl, false)).toBe(8) // original video: source time
  })
  it('does not jump for whole-video edits or before the timeline loads', () => {
    expect(seekTo(ed('a', 'x', 0, { start: undefined }), tl, true)).toBeUndefined()
    expect(seekTo(ed('a', 'x', 10), undefined, true)).toBeUndefined()
  })
})
