// Review list on the Draft screen: order, grouping, where the player jumps. Pure, unit-tested.
import type { Edit } from './store'
import { toOut, type ApiTimeline } from './timeline'

/** 0: AI suggestion, 1: applied but unsure, 2: applied and sure. From the AI's verdict, not the user's,
 *  so the list does not jump while the user reviews it. */
export const rank = (e: Edit) => (!e.applied ? 0 : (e.confidence ?? 1) < 0.8 ? 1 : 2)

export interface Group { key: string; edits: Edit[]; seconds: number }
export type Row = { edit: Edit } | Group

// "Long pause (1.5 s)" and "Filler sound 'umm'" -> "Long pause", "Filler sound". Only sure, applied cuts group.
const groupKey = (e: Edit) => (e.kind === 'Cut' && rank(e) === 2 ? e.title.replace(/\s*[('‘"].*$/, '') : '')

/** Cards in time order (or to-review first), with min+ sure cuts of one kind folded into one row at the first one. */
export function rows(edits: Edit[], reviewFirst: boolean, min = 3): Row[] {
  const sorted = reviewFirst ? [...edits].sort((a, b) => rank(a) - rank(b)) : edits // stable: time order inside a rank
  const by = new Map<string, Edit[]>()
  for (const e of sorted) {
    const k = groupKey(e)
    if (k) by.set(k, [...(by.get(k) ?? []), e])
  }
  const out: Row[] = []
  const seen = new Set<string>()
  for (const e of sorted) {
    const k = groupKey(e)
    const g = by.get(k)
    if (!k || !g || g.length < min) out.push({ edit: e })
    else if (!seen.has(k)) {
      seen.add(k)
      out.push({ key: k, edits: g, seconds: g.reduce((s, x) => s + (x.end ?? 0) - (x.start ?? 0), 0) })
    }
  }
  return out
}

/** Player time to jump to for an edit: 2 s before it, in draft time when the draft plays. */
export function seekTo(e: Edit, tl: ApiTimeline | undefined, draft: boolean): number | undefined {
  if (e.start == null || (draft && !tl)) return undefined
  return Math.max(0, (tl && draft ? toOut(tl.segs, e.start, tl.duration) : e.start) - 2)
}
