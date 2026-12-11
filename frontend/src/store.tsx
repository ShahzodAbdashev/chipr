// Project state shared across screens. A real project lives in the URL (?p=<id>) so reload and shared links work;
// the mock "Lesson 04" shows only when there is no project at all.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { changeOp, decideOp, getProject, projectPatch, toEdit, type ApiOp, type OpChange, type RenderState, type Report } from './api'

export type Decision = 'keep' | 'undo' | undefined
export type EditKind = 'Cut' | 'Animation' | 'Music' | 'Sound' | 'Captions'
// applied: AI applied it, no review needed. start/end: source seconds (none for whole-video edits)
export interface Edit { id: string; kind: EditKind; at: string; title: string; why: string; applied?: boolean; confidence?: number; start?: number; end?: number; op?: ApiOp }

export const EDITS: Edit[] = [
  { id: 'c1', kind: 'Cut', at: '00:00–00:06', title: 'Trimmed the slow intro', why: 'Nothing happens in the first 6 seconds · viewers leave early' },
  { id: 'c2', kind: 'Cut', at: '14 places', title: 'Removed filler words and long pauses', why: '"umm", "ehh" and silences · video is 38 s shorter' },
  { id: 'c3', kind: 'Animation', at: '00:04', title: 'Pop title · REST API', why: 'The main topic, and the first thing you said' },
  { id: 'c4', kind: 'Animation', at: '01:23', title: 'Tired stickman', why: 'You said "uyqusizlik" (no sleep)' },
  { id: 'c5', kind: 'Music', at: 'Whole video', title: 'Calm tech loop, quieter when you talk', why: 'Fits your tone · energetic, then tired, then strong' },
  { id: 'c6', kind: 'Sound', at: 'Whole video', title: 'Cleaned and leveled your voice', why: 'People forgive bad video, not bad sound' },
  { id: 'c7', kind: 'Captions', at: 'Whole video', title: 'Uzbek captions', why: 'Most people watch short videos with the sound off' },
]

export interface Project {
  fileName: string
  title: string
  rawDuration: string   // "04:36"
  draftDuration: string // "03:58"
  decisions: Record<string, Decision>
  version: string // 'orig' | 'd1' | 'd2' | AI-created ids
  edits: Edit[]
  projectId?: string   // set when the video went through the real backend
  previewUrl?: string  // rendered draft
  originalUrl?: string // light copy of the upload, for "Before"
  report?: Report
  draft?: RenderState
  size?: { width: number; height: number } // source video, from the backend
}

interface Store {
  project: Project
  setProject: (patch: Partial<Project>) => void
  /** Replace the whole project (a new upload). */
  resetProject: (p: Project) => void
  /** Keep/undo edits. Shown at once, rolled back (and throws) if the server did not save them. */
  decide: (ids: string[], d: Decision) => Promise<void>
  /** Change an op's range or text (real projects). Shown at once, then as the server saved it; rolled back (and throws) on failure. */
  change: (opId: string, c: OpChange) => Promise<ApiOp>
}

/** The mock "Lesson 04": demo mode, shown when there is no real project. */
export const defaultProject: Project = {
  fileName: 'lesson-04-raw.mp4',
  title: 'Lesson 04 · REST API in Go',
  rawDuration: '04:36',
  draftDuration: '03:58',
  decisions: { c3: 'keep', c6: 'keep' },
  version: 'd2',
  edits: EDITS,
  report: {
    topic: 'Building a small REST API in Go', title: 'REST API in Go in 4 minutes',
    length: { raw: 276, draft: 238, saved: 38 },
    format: { main: 'youtube', why: 'A lesson with code on screen reads best wide', clips: [] },
    suggestions: [{ at: 83, end: 95, text: 'You sound tired here: re-record it or keep it short' }],
  },
}

/** A just-uploaded video: nothing of the previous project (edits, report, draft) is kept, even if analysis fails (#59). */
export const uploadedProject = (fileName: string, projectId: string): Project => ({
  fileName, title: fileName.replace(/\.[^.]+$/, ''), projectId,
  rawDuration: '00:00', draftDuration: '00:00', decisions: {}, version: 'd1', edits: [],
})

const Ctx = createContext<Store | null>(null)

// Must sit inside the router.
export function StoreProvider({ children }: { children: ReactNode }) {
  const nav = useNavigate()
  const loc = useLocation()
  const urlId = new URLSearchParams(loc.search).get('p')
  const [project, set] = useState<Project>(defaultProject)
  const [loading, setLoading] = useState(!!urlId)
  const now = useRef(project)
  now.current = project
  const setProject = (patch: Partial<Project>) => set((p) => ({ ...p, ...patch }))

  // reload, Back or a shared link: load the project named in the URL
  useEffect(() => {
    if (!urlId || urlId === project.projectId) return
    setLoading(true)
    getProject(urlId)
      .then((p) => {
        set({ ...defaultProject, ...projectPatch(p) })
        if (p.status !== 'ready' && loc.pathname !== '/analyzing') nav(`/analyzing?p=${p.id}`, { replace: true })
      })
      .catch((e: Error) => { set(defaultProject); nav('/', { replace: true, state: { notice: e.message } }) })
      .finally(() => setLoading(false))
  }, [urlId]) // eslint-disable-line react-hooks/exhaustive-deps

  // in-app navigation drops the query: put the id back
  useEffect(() => {
    if (project.projectId && !urlId && loc.pathname !== '/') nav({ pathname: loc.pathname, search: `?p=${project.projectId}` }, { replace: true })
  }, [project.projectId, urlId, loc.pathname]) // eslint-disable-line react-hooks/exhaustive-deps

  const decide = async (ids: string[], d: Decision) => {
    const id = now.current.projectId
    const before = now.current.decisions
    set((p) => ({ ...p, decisions: { ...p.decisions, ...Object.fromEntries(ids.map((o) => [o, d])) } }))
    if (!id) return
    const res = await Promise.allSettled(ids.map((o) => decideOp(id, o, d ?? null)))
    const failed = ids.filter((_, i) => res[i].status === 'rejected')
    if (!failed.length) return
    set((p) => ({ ...p, decisions: { ...p.decisions, ...Object.fromEntries(failed.map((o) => [o, before[o]])) } }))
    throw new Error(`Not saved · ${failed.length === 1 ? 'that change' : `${failed.length} changes`}, try again`)
  }

  const change = async (opId: string, c: OpChange) => {
    const id = now.current.projectId
    const old = now.current.edits.find((e) => e.id === opId)
    if (!id || !old?.op) throw new Error('Only a real project can be edited')
    const before = now.current.decisions[opId]
    const put = (e: Edit, d: Decision) => set((p) => ({ ...p, edits: p.edits.map((x) => (x.id === opId ? e : x)), decisions: { ...p.decisions, [opId]: d } }))
    put(toEdit({ ...old.op, ...c, edited: true }), 'keep')
    try {
      const op = await changeOp(id, opId, c)
      put(toEdit(op), op.decision ?? undefined)
      return op
    } catch (e) {
      put(old, before)
      throw e
    }
  }

  if (loading) return <p className="store-loading">Loading your project…</p>
  return <Ctx.Provider value={{ project, setProject, resetProject: set, decide, change }}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore outside StoreProvider')
  return s
}
