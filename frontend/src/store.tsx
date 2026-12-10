// Project state shared across screens. Mock data only; swap for API calls later.
import { createContext, useContext, useState, type ReactNode } from 'react'
import type { RenderState, Report } from './api'

export type Decision = 'keep' | 'undo' | undefined
export type EditKind = 'Cut' | 'Animation' | 'Music' | 'Sound' | 'Captions'
export interface Edit { id: string; kind: EditKind; at: string; title: string; why: string; applied?: boolean } // applied: AI applied it, no review needed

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
}

interface Store {
  project: Project
  setProject: (patch: Partial<Project>) => void
}

const defaultProject: Project = {
  fileName: 'lesson-04-raw.mp4',
  title: 'Lesson 04 · REST API in Go',
  rawDuration: '04:36',
  draftDuration: '03:58',
  decisions: { c3: 'keep', c6: 'keep' },
  version: 'd2',
  edits: EDITS,
}

const Ctx = createContext<Store | null>(null)

export function StoreProvider({ children }: { children: ReactNode }) {
  const [project, set] = useState<Project>(defaultProject)
  const setProject = (patch: Partial<Project>) => set((p) => ({ ...p, ...patch }))
  return <Ctx.Provider value={{ project, setProject }}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore outside StoreProvider')
  return s
}
