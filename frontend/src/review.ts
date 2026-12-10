// Review list on the Draft screen: order, grouping, where the player jumps. Pure, unit-tested.
import type { Decision, Edit } from './store'
import { toOut, type ApiTimeline } from './timeline'

/** 0: AI suggestion, 1: applied but unsure, 2: applied and sure. From the AI's verdict, not the user's,
 *  so the list does not jump while the user reviews it. */
export const rank = (e: Edit) => (!e.applied ? 0 : (e.confidence ?? 1) < 0.8 ? 1 : 2)

export interface Group { key: string; edits: Edit[]; seconds: number; ideas?: boolean } // ideas: the weak suggestions
export type Row = { edit: Edit; sub?: Edit[] } | Group // sub: smaller options inside this cut suggestion (#82)

export const LOW = 0.5 // suggestions below this go to "More ideas" (#83)
export const SURE = 0.7 // "Accept suggestions…" takes only these by default
const isCut = (e: Edit) => e.op?.kind === 'cut' && e.start != null && e.end != null

// "Long pause (1.5 s)" and "Filler sound 'umm'" -> "Long pause", "Filler sound". Only sure, applied cuts group.
const groupKey = (e: Edit) => (e.kind === 'Cut' && rank(e) === 2 ? e.title.replace(/\s*[('‘"].*$/, '') : '')

/** Cards in time order (or to-review first), with min+ sure cuts of one kind folded into one row at the first one.
 *  A smaller option goes under its parent suggestion, suggestions under LOW into a "More ideas" group at the end. */
export function rows(edits: Edit[], reviewFirst: boolean, min = 3): Row[] {
  const parents = new Set(edits.filter((e) => !e.applied).map((e) => e.id)) // never grouped, so always a card
  const sub = new Map<string, Edit[]>()
  for (const e of edits) if (e.op?.inside && parents.has(e.op.inside)) sub.set(e.op.inside, [...(sub.get(e.op.inside) ?? []), e])
  const low = (e: Edit) => !e.applied && (e.confidence ?? 1) < LOW
  const top = edits.filter((e) => !(e.op?.inside && parents.has(e.op.inside)))
  const ideas = top.filter(low).flatMap((e) => [e, ...(sub.get(e.id) ?? [])])
  const main = top.filter((e) => !low(e))
  const sorted = reviewFirst ? [...main].sort((a, b) => rank(a) - rank(b)) : main // stable: time order inside a rank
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
    if (!k || !g || g.length < min) out.push(sub.has(e.id) ? { edit: e, sub: sub.get(e.id) } : { edit: e })
    else if (!seen.has(k)) {
      seen.add(k)
      out.push({ key: k, edits: g, seconds: g.reduce((s, x) => s + (x.end ?? 0) - (x.start ?? 0), 0) })
    }
  }
  if (ideas.length) out.push({ key: 'More ideas', edits: ideas, seconds: removes(ideas, [], {}), ideas: true })
  return out
}

/** What "Accept suggestions…" keeps: the suggestions not decided yet, only the SURE ones unless all. */
export const suggestions = (edits: Edit[], dec: Record<string, Decision>, all: boolean) =>
  edits.filter((e) => !e.applied && !dec[e.id] && (all || (e.confidence ?? 1) >= SURE))

const length = (ranges: [number, number][]) => {
  let total = 0, t = -Infinity
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) { total += Math.max(0, b - Math.max(a, t)); t = Math.max(t, b) }
  return total
}
/** Seconds the draft loses if the picked edits are kept too: nested and already-cut parts count once. */
export function removes(picked: Edit[], edits: Edit[], dec: Record<string, Decision>): number {
  const on = edits.filter((e) => isCut(e) && (dec[e.id] === 'keep' || (e.applied && dec[e.id] !== 'undo')))
  const r = (es: Edit[]) => es.filter(isCut).map((e): [number, number] => [e.start!, e.end!])
  return length([...r(on), ...r(picked)]) - length(r(on))
}

/** Player time to jump to for an edit: 2 s before it, in draft time when the draft plays. */
export function seekTo(e: Edit, tl: ApiTimeline | undefined, draft: boolean): number | undefined {
  if (e.start == null || (draft && !tl)) return undefined
  return Math.max(0, (tl && draft ? toOut(tl.segs, e.start, tl.duration) : e.start) - 2)
}
