import { describe, expect, it } from 'vitest'
import type { Edit } from './store'
import { rank, rows, seekTo } from './review'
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
