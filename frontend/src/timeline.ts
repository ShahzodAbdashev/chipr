// Pro editor: API project + timeline -> tracks of clips in output (draft) time. Pure, unit-tested.
import { mmss, toEdit, type ApiOp } from './api'

export interface Seg { start: number; end: number; rate: number; zoom: number; out_start: number }
export interface ApiTimeline { duration: number; segs: Seg[]; lines: Line[] }
/** Caption word: transcript word number + (edited) text. hidden: the user hid it (w = its original text, not in
 *  `text` nor the video); suggest: an AI caption fix waiting for Accept / Reject (#80) */
export interface Word { i: number; w: string; hidden?: boolean; suggest?: { w: string; why: string } }
/** Caption line in draft time */
export interface Line { text: string; start: number; end: number; words?: Word[] }

export type Kind = 'cap' | 'anim' | 'vid' | 'cut' | 'voice'
export interface Clip { id: string; label: string; start: number; end: number; opId?: string; off?: boolean } // off: not in the video
export interface Track { id: string; name: string; kind: Kind; clips: Clip[] }

export const active = (o: ApiOp) => o.decision === 'keep' || (o.mode === 'auto' && o.decision !== 'undo')

const NOT_ANIM = new Set(['cut', 'speed', 'reframe', 'stabilize', 'voice', 'captions'])
export const isAnim = (o: ApiOp) => !NOT_ANIM.has(o.kind)

/** Source second -> output second. A cut is zero-length in the output, so anything inside it lands on the cut point. */
export function toOut(segs: Seg[], t: number, duration: number): number {
  const s = segs.find((s) => t < s.end)
  return s ? s.out_start + Math.max(0, t - s.start) / s.rate : duration
}

// Geometry comes from the segments (= the rendered draft); `off` comes from the current decisions.
export function buildTracks(ops: ApiOp[], tl: ApiTimeline): Track[] {
  const at = (o: ApiOp): Clip => ({
    id: o.op_id, label: toEdit(o).title, opId: o.op_id, off: !active(o),
    start: toOut(tl.segs, o.start, tl.duration), end: toOut(tl.segs, o.end, tl.duration),
  })
  const cap = ops.find((o) => o.kind === 'captions')
  const voice = ops.find((o) => o.kind === 'voice')
  const tracks: Track[] = [
    { id: 'T1', name: 'Captions', kind: 'cap', clips: tl.lines.map((l, i) => ({ id: 'line' + i, label: l.text, start: l.start, end: l.end, opId: cap?.op_id, off: !cap || !active(cap) })) },
    { id: 'V2', name: 'Animations', kind: 'anim', clips: ops.filter(isAnim).map(at) },
    { id: 'V1', name: 'Video', kind: 'vid', clips: tl.segs.map((s, i) => ({
      id: 'seg' + i, start: s.out_start, end: s.out_start + (s.end - s.start) / s.rate,
      label: `${mmss(s.start)}–${mmss(s.end)}${s.rate > 1 ? ` · ${s.rate}x` : ''}${s.zoom > 1 ? ` · zoom ${s.zoom}x` : ''}`,
    })) },
    { id: 'E1', name: 'Cuts · speed', kind: 'cut', clips: ops.filter((o) => ['cut', 'speed', 'reframe', 'stabilize'].includes(o.kind)).map(at) },
  ]
  if (voice) tracks.push({ id: 'A1', name: 'Voice', kind: 'voice', clips: [{ id: voice.op_id, opId: voice.op_id, off: !active(voice), start: 0, end: tl.duration, label: active(voice) ? 'Voice · cleaned and leveled' : 'Voice · original' }] })
  return tracks
}

/** Ruler marks: at most ~8, on round steps. */
export function ticks(duration: number): number[] {
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800].find((s) => duration / s <= 8) ?? 3600
  const out = []
  for (let t = 0; t <= duration; t += step) out.push(t)
  return out
}
