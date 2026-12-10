import { describe, expect, it } from 'vitest'
import type { ApiOp } from './api'
import { buildTracks, ticks, toOut, type ApiTimeline } from './timeline'

const op = (o: Partial<ApiOp>): ApiOp => ({
  op_id: 'op1', agent: 'cut', kind: 'cut', start: 0, end: 1, why: 'Long pause (1.0 s)', params: {},
  confidence: 0.9, mode: 'auto', decision: null, ...o,
})

// 10 s source: 0-2 cut, 2-6 kept, 6-8 sped up 2x, 8-10 kept -> 4 + 1 + 2 = 7 s draft
const tl: ApiTimeline = {
  duration: 7,
  segs: [
    { start: 2, end: 6, rate: 1, zoom: 1, out_start: 0 },
    { start: 6, end: 8, rate: 2, zoom: 1, out_start: 4 },
    { start: 8, end: 10, rate: 1, zoom: 1, out_start: 5 },
  ],
  lines: [{ text: 'Salom bugun', start: 0.2, end: 1.4 }],
}

describe('toOut', () => {
  it('maps source to draft time, cuts collapse to a point, speed-ups shrink', () => {
    expect(toOut(tl.segs, 1, 7)).toBe(0)   // inside the cut
    expect(toOut(tl.segs, 3, 7)).toBe(1)
    expect(toOut(tl.segs, 7, 7)).toBe(4.5) // half of the 2x part
    expect(toOut(tl.segs, 9, 7)).toBe(6)
    expect(toOut(tl.segs, 10, 7)).toBe(7)  // the end
  })
})

describe('buildTracks', () => {
  const ops = [
    op({ op_id: 'v', kind: 'voice', agent: 'sound', start: 0, end: 10 }),
    op({ op_id: 'c', kind: 'cut', start: 0, end: 2 }),
    op({ op_id: 'u', kind: 'cut', start: 3, end: 4, decision: 'undo' }),
    op({ op_id: 's', kind: 'speed', start: 6, end: 8, params: { rate: 2 } }),
    op({ op_id: 't', kind: 'title', agent: 'animation', start: 8, end: 9, mode: 'proposed', params: { text: 'REST API' } }),
    op({ op_id: 'cap', kind: 'captions', agent: 'captions', start: 0, end: 10 }),
  ]
  const tracks = buildTracks(ops, tl)
  const track = (name: string) => tracks.find((t) => t.name === name)!

  it('video: kept segments in draft time, speed shown', () => {
    expect(track('Video').clips.map((c) => [c.start, c.end, c.label])).toEqual([
      [0, 4, '00:02–00:06'], [4, 5, '00:06–00:08 · 2x'], [5, 7, '00:08–00:10'],
    ])
  })

  it('cuts: applied cut is a point, an undone cut is still a range, and is off', () => {
    const [c, u, s] = track('Cuts · speed').clips
    expect([c.start, c.end, c.off]).toEqual([0, 0, false])
    expect([u.start, u.end, u.off]).toEqual([1, 2, true])
    expect([s.start, s.end, s.label]).toEqual([4, 5, 'Speed up 2x'])
  })

  it('animations: proposed title is off until kept', () => {
    const [t] = track('Animations').clips
    expect(t).toMatchObject({ opId: 't', start: 5, end: 6, label: 'Pop title · REST API', off: true })
    expect(buildTracks(ops.map((o) => (o.op_id === 't' ? { ...o, decision: 'keep' as const } : o)), tl)[1].clips[0].off).toBe(false)
  })

  it('captions lines point at the captions op; voice spans the draft', () => {
    expect(track('Captions').clips[0]).toMatchObject({ label: 'Salom bugun', start: 0.2, end: 1.4, opId: 'cap', off: false })
    expect(track('Voice').clips[0]).toMatchObject({ start: 0, end: 7, label: 'Voice · cleaned and leveled' })
  })

  it('stabilize sits on the cuts track, not with the animations (#84)', () => {
    const t = buildTracks([op({ op_id: 'st', kind: 'stabilize', start: 8, end: 10, mode: 'proposed' })], tl)
    expect(t.find((x) => x.name === 'Cuts · speed')!.clips[0]).toMatchObject({ label: 'Stabilize shaky camera', off: true })
    expect(t.find((x) => x.name === 'Animations')!.clips).toEqual([])
  })

  it('no voice op, no voice track', () => {
    expect(buildTracks([], tl).map((t) => t.name)).toEqual(['Captions', 'Animations', 'Video', 'Cuts · speed'])
  })
})

describe('ticks', () => {
  it('round steps, at most ~8 marks', () => {
    expect(ticks(7)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(ticks(150)).toEqual([0, 30, 60, 90, 120, 150])
    expect(ticks(1800).length).toBeLessThanOrEqual(9)
  })
})
