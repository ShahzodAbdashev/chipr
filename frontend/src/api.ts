// Backend client. Base URL from VITE_API_URL, default local FastAPI.
import type { Edit } from './store'
import type { ApiTimeline } from './timeline'

export const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'

type P = Record<string, string | number | string[] | undefined>
export interface ApiOp {
  op_id: string; agent: string; kind: string; start: number; end: number
  why: string; params: P; confidence: number; mode: 'auto' | 'proposed'; decision: 'keep' | 'undo' | null
  edited?: boolean; original?: { start: number; end: number; params: P } | null // user changed it; the AI's version
  inside?: string | null // a smaller option of this larger cut suggestion (#82)
  conflicts_with?: string | null // this animation is dropped if that cut suggestion is kept (#82)
}
/** A user change of an op: source seconds (the server snaps cuts to word edges) and/or template params */
export interface OpChange { start?: number; end?: number; params?: P }
export interface RenderState {
  state: 'queued' | 'rendering' | 'ready' | 'failed'; version?: number; duration?: number; error?: string; pct?: number
  animations_dropped?: { op_id: string; kind: string; why: string }[] // left out at render: cut away, overlapping, over the cap
}
export interface Report {
  summary?: string; degraded?: string[]; topic?: string; title?: string; description?: string
  chapters?: { at: number; title: string }[]
  format?: { main: string; why: string; clips: { start: number; end: number; why: string }[] }
  suggestions?: { at: number | null; end?: number | null; text: string }[]
  notes?: { t: number; type: string; text: string }[]
  quality?: { overall: number; audio?: { score: number; issues: string[] }; video: { score: number; issues: string[] } }
  length?: { raw: number; draft: number; saved: number; recommended?: number; why?: string; parts?: { start: number; end: number; title: string }[] }
  cost?: { usd: number; total_usd?: number; runs?: number; steps: Record<string, { usd: number; input_tokens?: number; output_tokens?: number; audio_s?: number }> }
}
export interface ApiProject {
  id: string; filename: string; status: string; duration: number | null
  meta: { width: number; height: number } | null; ops: ApiOp[]
  report: Report | null; renders: { draft?: RenderState; export?: RenderState; export_916?: RenderState } | null
}
export interface StepEvent { step: string; status: 'working' | 'done' | 'skipped' | 'failed'; pct: number; message: string }

// XHR instead of fetch: fetch has no upload progress.
export function uploadVideo(file: File, onPct: (pct: number) => void): Promise<ApiProject> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${API}/api/projects`)
    xhr.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100))
    xhr.onload = () => {
      if (xhr.status === 201) resolve(JSON.parse(xhr.responseText))
      else reject(new Error(safeDetail(xhr.responseText) ?? `Upload failed (${xhr.status})`))
    }
    xhr.onerror = () => reject(new Error('Cannot reach the server'))
    const body = new FormData()
    body.append('file', file)
    xhr.send(body)
  })
}

function safeDetail(text: string): string | undefined {
  try { return JSON.parse(text).detail } catch { return undefined }
}

export interface ProjectRow { id: string; filename: string; status: string; created_at: string; last_activity_at: string }

// Recent projects for the rail, last touched first (at most 50)
export async function listProjects(): Promise<ProjectRow[]> {
  const r = await fetch(`${API}/api/projects`)
  if (!r.ok) throw new Error(`Cannot load your projects (${r.status})`)
  return r.json()
}

export async function getProject(id: string): Promise<ApiProject> {
  const r = await fetch(`${API}/api/projects/${id}`)
  if (r.status === 404) throw new Error('This project does not exist any more. Upload the video again.')
  if (!r.ok) throw new Error(`Cannot load the project (${r.status})`)
  return r.json()
}

// Run a failed project again. 202 with the project; 409 if it has not failed.
export async function retryProject(id: string): Promise<ApiProject> {
  const r = await fetch(`${API}/api/projects/${id}/retry`, { method: 'POST' })
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Retry failed (${r.status})`)
  return r.json()
}

// Delete my video: upload, renders and project rows. 409 while it is still being edited.
export async function deleteProject(id: string): Promise<void> {
  const r = await fetch(`${API}/api/projects/${id}`, { method: 'DELETE' })
  if (!r.ok && r.status !== 404) throw new Error(safeDetail(await r.text()) ?? `Not deleted (${r.status})`)
}

export async function getTimeline(id: string): Promise<ApiTimeline> {
  const r = await fetch(`${API}/api/projects/${id}/timeline`)
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Timeline failed (${r.status})`)
  return r.json()
}

export async function decideOp(id: string, opId: string, decision: 'keep' | 'undo' | null): Promise<void> {
  const r = await fetch(`${API}/api/projects/${id}/ops/${opId}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }),
  })
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Not saved (${r.status})`)
}

// Change an op's range or text. Returns the op as saved (snapped, decision keep); 422 detail as the error message.
export async function changeOp(id: string, opId: string, change: OpChange): Promise<ApiOp> {
  const r = await fetch(`${API}/api/projects/${id}/ops/${opId}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  })
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Not saved (${r.status})`)
  return r.json()
}

// Cut transcript words from..to (both included): a new op on word edges, already kept. 422/409 detail as the error.
export async function cutWords(id: string, from: number, to: number): Promise<ApiOp> {
  const r = await fetch(`${API}/api/projects/${id}/ops`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'cut', from_word: from, to_word: to }),
  })
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Not cut (${r.status})`)
  return r.json()
}

// Fix caption words: i = transcript word number, w = new text ("" hides the word)
export async function editWords(id: string, edits: { i: number; w: string }[]): Promise<number> {
  const r = await fetch(`${API}/api/projects/${id}/words`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ edits }),
  })
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Not saved (${r.status})`)
  return (await r.json()).changed
}

// Say no to an AI caption fix (accepting one = editWords with its word)
export async function rejectWordFix(id: string, i: number): Promise<void> {
  const r = await fetch(`${API}/api/projects/${id}/word-suggestions/reject`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i }),
  })
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Not saved (${r.status})`)
}

type Which = 'draft' | 'export' | 'export_916'

export async function startRender(id: string, which: Which): Promise<void> {
  const r = await fetch(`${API}/api/projects/${id}/render/${which}`, { method: 'POST' })
  if (!r.ok) throw new Error(safeDetail(await r.text()) ?? `Render failed (${r.status})`)
}

// Poll until the render is no longer queued/rendering. Returns the finished project (state ready or failed).
// onPct gets the server's progress (0-100); the timeout counts from the last time it moved, so long exports finish.
export async function waitRender(id: string, which: Which, onPct?: (pct: number) => void, ms = 1500, timeoutMs = 15 * 60_000): Promise<ApiProject> {
  let until = Date.now() + timeoutMs
  let last = -1
  for (;;) {
    if (Date.now() > until) throw new Error('The render is taking too long. Try again, or reload the page.')
    await new Promise((r) => setTimeout(r, ms))
    let p: ApiProject
    try {
      p = await getProject(id)
    } catch (e) {
      if (e instanceof TypeError) continue // server down (crash, restart): keep asking until it is back or the timeout
      throw e
    }
    const r = p.renders?.[which]
    if (r?.state === 'ready' || r?.state === 'failed') return p
    const pct = r?.pct ?? 0
    if (pct > last) {
      last = pct
      until = Date.now() + timeoutMs
      onPct?.(pct)
    }
  }
}

// dl: name for the downloaded file (export files only); the server sends it as Content-Disposition, since
// <a download> is ignored across origins
export function media(id: string, name: string, v?: number, dl?: string) {
  const q = [v ? `v=${v}` : '', dl ? `dl=${encodeURIComponent(dl)}` : ''].filter(Boolean).join('&')
  return `${API}/api/projects/${id}/media/${name}${q ? `?${q}` : ''}`
}

// File name for a download: letters of any script and digits (#35), else the upload name, else "video"
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
export const fileStem = (title: string, upload: string) => slug(title) || slug(upload.replace(/\.[^.]+$/, '')) || 'video'

// Size of the exported file, as render.py makes it: 16:9 = source frame, at most 1080 high; 9:16 = face crop of the
// source, at most 1920 high. Never upscaled.
export function exportSize(src: { width: number; height: number }, tall: boolean): [number, number] {
  const even = (x: number) => Math.max(2, Math.floor(x / 2) * 2)
  let [w, h] = [src.width, src.height]
  if (tall) [w, h] = w / h > 9 / 16 ? [h * 9 / 16, h] : [w, w * 16 / 9]
  const max = tall ? 1920 : 1080
  return h <= max ? [even(w), even(h)] : [even(w * max / h), even(max)]
}

export const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
// "02:10–02:40", or "02:10" when there is no (longer) end
export const span = (a: number, b?: number | null) => mmss(a) + (b != null && Math.floor(b) > Math.floor(a) ? `–${mmss(b)}` : '')

const list = (v: P[string]) => (Array.isArray(v) ? v.join(' · ') : '')
const LABEL: Record<string, (o: ApiOp) => string> = {
  cut: (o) => (o.agent === 'user' ? `You cut: '${o.params.text ?? ''}'` : o.why),
  voice: () => 'Cleaned and leveled your voice',
  captions: () => 'Captions, spoken word highlighted',
  speed: (o) => `Speed up ${o.params.rate ?? 1.25}x`,
  reframe: (o) => `Fix framing · zoom ${o.params.zoom ?? 1}x`,
  stabilize: () => 'Stabilize shaky camera',
  title: (o) => `Pop title · ${o.params.text ?? ''}`,
  term: (o) => `Term card · ${o.params.term ?? ''}`,
  steps: (o) => `Steps · ${o.params.heading ?? ''}: ${list(o.params.items)}`,
  compare: (o) => `Compare · ${o.params.a ?? ''} vs ${o.params.b ?? ''}`,
  number: (o) => `Big number · ${o.params.value ?? ''} ${o.params.label ?? ''}`,
  flow: (o) => `Flow · ${Array.isArray(o.params.nodes) ? o.params.nodes.join(' → ') : ''}`,
  note: (o) => `Note card · ${o.params.text ?? ''}`,
  recap: (o) => `Recap · ${list(o.params.points)}`,
  emphasis: (o) => `Emphasis zoom · ${list(o.params.words)}`,
}
const KIND: Record<string, Edit['kind']> = { voice: 'Sound', captions: 'Captions', cut: 'Cut', speed: 'Cut', reframe: 'Cut', stabilize: 'Cut' }
const WHOLE = new Set(['voice', 'captions'])

// API op -> card shown on the review screen
export function toEdit(op: ApiOp): Edit {
  const sure = `${Math.round(op.confidence * 100)}% sure`
  return {
    id: op.op_id,
    kind: KIND[op.kind] ?? 'Animation',
    at: WHOLE.has(op.kind) ? 'Whole video' : `${mmss(op.start)}–${mmss(op.end)}`,
    title: LABEL[op.kind]?.(op) ?? op.why,
    applied: op.mode === 'auto',
    confidence: op.confidence,
    ...(WHOLE.has(op.kind) ? {} : { start: op.start, end: op.end }),
    op,
    why: op.agent === 'user' ? 'Your edit · from the transcript'
      : `${op.kind === 'cut' ? '' : op.why + ' · '}${op.mode === 'auto' ? `Applied automatically · ${sure}` : `Suggested · ${sure}, keep it to apply`}`,
  }
}

// Load a finished project into the store shape the screens use.
export function projectPatch(p: ApiProject) {
  const dur = p.duration ?? 0
  const draft = p.renders?.draft
  return {
    projectId: p.id,
    fileName: p.filename,
    title: p.report?.title || p.filename.replace(/\.[^.]+$/, ''),
    rawDuration: mmss(dur),
    draftDuration: mmss(draft?.duration ?? dur),
    edits: p.ops.map(toEdit),
    decisions: Object.fromEntries(p.ops.map((o) => [o.op_id, o.decision ?? undefined])),
    originalUrl: media(p.id, 'proxy.mp4'),
    previewUrl: draft?.version ? media(p.id, 'draft.mp4', draft.version) : media(p.id, 'proxy.mp4'),
    report: p.report ?? undefined,
    draft,
    size: p.meta ?? undefined,
    version: 'd1',
  }
}
