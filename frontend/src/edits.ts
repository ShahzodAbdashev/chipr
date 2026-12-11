// User edits of AI ops and captions: time fields, template slots, change/reset bodies, caption word edits. Pure, unit-tested.
import type { ApiOp, OpChange } from './api'
import type { Line, Word } from './timeline'

type Params = ApiOp['params']

/** 65.25 -> "01:05.3" (tenths) */
export function fmtT(s: number): string {
  const d = Math.round(Math.max(0, s) * 10)
  return `${String(Math.floor(d / 600)).padStart(2, '0')}:${String(Math.floor((d % 600) / 10)).padStart(2, '0')}.${d % 10}`
}

/** "1:05.3", "01:05", "65.3" -> seconds; undefined if it is not a time */
export function parseT(v: string): number | undefined {
  const m = v.trim().match(/^(?:(\d+):)?(\d+(?:[.,]\d*)?)$/)
  if (!m) return undefined
  const sec = Number(m[2].replace(',', '.'))
  if (m[1] != null && sec >= 60) return undefined
  return Number(m[1] ?? 0) * 60 + sec
}

export const nudge = (v: string, by: number) => { const t = parseT(v); return t == null ? v : fmtT(t + by) }

// Max text length per slot, as overlays.py TEMPLATES has it (the server checks again; this is the hint)
export const MAX: Record<string, number> = {
  'title.text': 32, 'term.term': 30, 'term.definition': 80, 'steps.heading': 32, 'steps.items': 42, 'compare.a': 22,
  'compare.b': 22, 'compare.a_items': 30, 'compare.b_items': 30, 'number.value': 12, 'number.label': 40,
  'flow.nodes': 18, 'note.text': 90, 'recap.heading': 32, 'recap.points': 50, 'emphasis.words': 20,
}

/** One input per text slot, one per list item. Numbers (emphasis zoom) are not text: left as they are. */
export interface Field { key: string; i?: number; value: string; max?: number }
export function fields(kind: string, params: Params): Field[] {
  return Object.entries(params).flatMap(([key, v]): Field[] => {
    const max = MAX[`${kind}.${key}`]
    if (typeof v === 'string') return [{ key, value: v, max }]
    if (Array.isArray(v)) return v.map((x, i) => ({ key, i, value: x, max }))
    return []
  })
}

/** The params with the field values written back */
export function toParams(params: Params, fs: Field[]): Params {
  const out: Params = { ...params }
  for (const f of fs) {
    if (f.i == null) out[f.key] = f.value
    else out[f.key] = (out[f.key] as string[]).map((x, i) => (i === f.i ? f.value : x))
  }
  return out
}

/** What to PATCH: only the parts that changed. Time strings unchanged from the op's own are not sent
 *  (they are rounded to tenths, sending them back would move the edge). Throws a plain message on bad input. */
export function changeBody(op: ApiOp, start: string, end: string, fs: Field[]): OpChange {
  const body: OpChange = {}
  const s = start === fmtT(op.start) ? op.start : parseT(start)
  const e = end === fmtT(op.end) ? op.end : parseT(end)
  if (s == null || e == null) throw new Error('Times look like 01:05.3 (minutes:seconds)')
  if (e <= s) throw new Error('The end must be after the start')
  if (s !== op.start || e !== op.end) Object.assign(body, { start: s, end: e })
  const p = toParams(op.params, fs)
  if (JSON.stringify(p) !== JSON.stringify(op.params)) body.params = p
  return body
}

/** Differs from the AI's original (times to 10 ms: the server rounds them to 1 ms; it also clears `edited` once the
 *  values are back to the original). */
export const isEdited = (op: ApiOp) => !!op.edited && !!op.original && (Math.abs(op.start - op.original.start) > 0.01 ||
  Math.abs(op.end - op.original.end) > 0.01 || JSON.stringify(op.params) !== JSON.stringify(op.original.params))

/** Body that puts the AI's original back; undefined if the op is as the AI made it. */
// params only when they changed: the server refuses params for an op without a template (a cut)
export function resetBody(op: ApiOp): OpChange | undefined {
  if (!isEdited(op)) return undefined
  const o = op.original!
  return { start: o.start, end: o.end, ...(JSON.stringify(op.params) !== JSON.stringify(o.params) ? { params: o.params } : {}) }
}

/** Caption line inputs -> only the words that changed ("" hides a word; a hidden word's box starts empty) */
export const wordEdits = (words: Word[], values: string[]) =>
  words.flatMap((x, k) => (values[k].trim() === (x.hidden ? '' : x.w) ? [] : [{ i: x.i, w: values[k].trim() }]))

/** What "Accept all" sends: every open AI caption fix */
export const suggestedEdits = (lines: Line[]) =>
  lines.flatMap((l) => (l.words ?? []).flatMap((x) => (x.suggest && !x.hidden ? [{ i: x.i, w: x.suggest.w }] : [])))

// Caption style (#81), as overlays.CAPTION_STYLE in the backend: the first value of each is the default look
export const CAPTION_STYLE = {
  highlight: ['blue', 'yellow', 'white', 'none'], size: ['m', 's', 'l'], position: ['bottom', 'lower', 'top'],
} as const
export type CaptionStyle = { [K in keyof typeof CAPTION_STYLE]: (typeof CAPTION_STYLE)[K][number] }
export function captionStyle(params: Params): CaptionStyle {
  const pick = <K extends keyof CaptionStyle>(k: K) =>
    ((CAPTION_STYLE[k] as readonly string[]).includes(params[k] as string) ? params[k] : CAPTION_STYLE[k][0]) as CaptionStyle[K]
  return { highlight: pick('highlight'), size: pick('size'), position: pick('position') }
}
/** One-click caption looks (#102) */
export const LOOKS: { name: string; style: CaptionStyle }[] = [
  { name: 'Clean', style: { highlight: 'none', size: 'm', position: 'bottom' } },
  { name: 'Bold highlight', style: { highlight: 'yellow', size: 'l', position: 'bottom' } },
  { name: 'Small low', style: { highlight: 'white', size: 's', position: 'bottom' } },
]
export const lookName = (st: CaptionStyle) =>
  LOOKS.find((l) => (Object.keys(st) as (keyof CaptionStyle)[]).every((k) => l.style[k] === st[k]))?.name
