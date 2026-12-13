import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useStore } from '../store'
import { API, getProject, projectPatch, retryProject, type StepEvent } from '../api'
import { Icon, Logo } from '../ui'
import './Analyzing.css'

type Status = 'waiting' | StepEvent['status']

// One block per pipeline step, in the order the backend runs them (pipeline.py step names).
const STEPS: { key: string; name: string; desc: string; icon: typeof Icon.Cpu }[] = [
  { key: 'orchestrator', name: 'Orchestrator', desc: 'Reads your video and plans the steps', icon: Icon.Cpu },
  { key: 'speech', name: 'Speech agent', desc: 'Writes the transcript and captions', icon: Icon.Mic },
  { key: 'tone', name: 'Tone agent', desc: 'Finds long pauses', icon: Icon.Activity },
  { key: 'sound', name: 'Sound agent', desc: 'Cleans and levels your voice', icon: Icon.Volume },
  { key: 'cut', name: 'Cut agent', desc: 'Finds pauses, filler words and mistakes', icon: Icon.Scissors },
  { key: 'animation', name: 'Animation agent', desc: 'Picks moments to explain visually', icon: Icon.Star },
  { key: 'music', name: 'Music agent', desc: 'Background music', icon: Icon.Music },
  { key: 'draft', name: 'Draft builder', desc: 'Builds version 1 from every result', icon: Icon.Layers },
]
const STATUS_TEXT: Record<Status, string> = { waiting: 'Waiting', working: 'Working', done: 'Done', skipped: 'Skipped', failed: 'Failed' }

// Demo mode (no project): the same feed from made-up events, [seconds, step, status, pct, message].
const DEMO: [number, string, StepEvent['status'], number, string][] = [
  [0, 'orchestrator', 'working', 10, 'Reading your video'],
  [0.8, 'orchestrator', 'done', 100, '1920×1080 · split the edit into 6 jobs'],
  [1, 'speech', 'working', 20, 'Writing the transcript'],
  [1, 'sound', 'working', 30, 'Measuring noise, hum and loudness'],
  [1.2, 'tone', 'working', 30, 'Listening for pauses'],
  [2.5, 'sound', 'working', 60, 'Found a 60 Hz hum · removing it'],
  [3, 'tone', 'done', 100, 'Energetic, then tired, then strong'],
  [3.5, 'sound', 'done', 100, 'Voice is clean'],
  [4.5, 'speech', 'done', 100, '2,140 words · Uzbek + English'],
  [4.5, 'cut', 'working', 50, 'Finding pauses, filler words and moving-around parts'],
  [5, 'animation', 'working', 40, 'Picking moments to explain visually'],
  [6, 'cut', 'working', 70, 'Heard "umm" 9 times in the first minute'],
  [6.5, 'animation', 'working', 70, '“uyqusizlik” at 01:23 · a tired stickman'],
  [7.5, 'cut', 'done', 100, '14 cuts · 38 s shorter'],
  [8, 'animation', 'done', 100, '2 moments'],
  [8, 'music', 'working', 50, 'Trying a calm tech loop'],
  [10.5, 'music', 'done', 100, 'Calm tech loop · quieter when you talk'],
  [10.5, 'draft', 'working', 0, 'Merging every result into version 1'],
  [12, 'draft', 'done', 100, 'Version 1 is ready · opening it'],
]
const TOTAL = 12
const NAV_AT = 13

// Live progress from the backend (SSE). EventSource reconnects and resumes via Last-Event-ID, so events only append.
// run: bump it to reopen the stream after Retry. The stream replays the failed run first; the next orchestrator
// event after a failure starts a new run, so the feed resets there.
function useLive(id: string | undefined, run: number) {
  const [events, setEvents] = useState<StepEvent[]>([])
  const [end, setEnd] = useState<string | null>(null)
  useEffect(() => {
    if (!id) return
    setEvents([]); setEnd(null)
    const es = new EventSource(`${API}/api/projects/${id}/events`)
    es.onmessage = (m) => {
      const e: StepEvent = JSON.parse(m.data)
      setEvents((all) => {
        const orch = all.filter((x) => x.step === 'orchestrator').pop()
        return e.step === 'orchestrator' && orch?.status === 'failed' ? [e] : [...all, e]
      })
    }
    es.addEventListener('end', (m) => { setEnd(JSON.parse((m as MessageEvent).data).status); es.close() })
    return () => es.close()
  }, [id, run])
  return { events, end }
}

// Latest event + "what I did" lines per step. A message that only differs in its numbers ("Rendering · 40%")
// replaces the line before it instead of adding one.
function feed(events: StepEvent[]) {
  const out: Record<string, { last: StepEvent; lines: string[] }> = {}
  for (const e of events) {
    const s = (out[e.step] ??= { last: e, lines: [] })
    s.last = e
    if (!e.message) continue
    const prev = s.lines[s.lines.length - 1]
    if (prev !== undefined && prev.replace(/\d/g, '') === e.message.replace(/\d/g, '')) s.lines[s.lines.length - 1] = e.message
    else s.lines.push(e.message)
  }
  return out
}

export default function Analyzing() {
  const nav = useNavigate()
  const { project, setProject } = useStore()
  const [t, setT] = useState(0)
  const isLive = !!project.projectId
  const [run, setRun] = useState(0)
  const [retryError, setRetryError] = useState('')
  const [retrying, setRetrying] = useState(false)
  const live = useLive(project.projectId, run)

  // replace: Back from the draft should not land on a finished progress screen
  const openDraft = (stillHere = () => true) => {
    if (!project.projectId) return nav('/draft', { replace: true })
    getProject(project.projectId).then((p) => { if (stillHere()) { setProject(projectPatch(p)); nav('/draft', { replace: true }) } })
  }
  useEffect(() => {
    if (live.end !== 'ready' || !project.projectId) return
    let gone = false
    openDraft(() => !gone)
    return () => { gone = true }
  }, [live.end]) // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async () => {
    if (!project.projectId) return
    setRetrying(true)
    setRetryError('')
    try {
      await retryProject(project.projectId)
      setRun((r) => r + 1)
    } catch (e) {
      setRetryError((e as Error).message)
    } finally {
      setRetrying(false)
    }
  }

  useEffect(() => {
    if (isLive) return
    const started = Date.now()
    const id = setInterval(() => {
      const s = (Date.now() - started) / 1000
      setT(s)
      if (s >= NAV_AT) { clearInterval(id); nav('/draft') }
    }, 100)
    return () => clearInterval(id)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const events = isLive ? live.events : DEMO.filter(([at]) => at <= t).map(([, step, status, pct, message]) => ({ step, status, pct, message }))
  const steps = feed(events)
  const status = (k: string): Status => steps[k]?.last.status ?? 'waiting'
  const failed = status('orchestrator') === 'failed'
  const ready = status('draft') === 'done'
  const last = events[events.length - 1]
  const current = last && STEPS.find((s) => s.key === last.step)

  return (
    <div className="an">
      <header className="an-header">
        <div className="an-header__left">
          <Logo />
          <span className="an-header__brand">AI Studio</span>
          <span className="an-header__muted" title={project.fileName}>· {project.fileName}</span>
        </div>
        <span className="an-header__muted">{failed ? 'Failed' : ready ? 'Ready' : isLive ? 'Working…' : `About ${Math.max(1, Math.ceil(((TOTAL - t) / TOTAL) * 2))} min left`}</span>
      </header>

      <main className="an-main">
        <div className="an-title">
          <span className="eyebrow">Step 2 of 4 · agents at work</span>
          <h1>{failed ? 'We could not finish this video' : ready ? 'Your draft is ready' : 'Working on your video'}</h1>
          <p>Each step does one job · here is what it did and what it found</p>
        </div>

        {failed && (
          <div className="an-failed card" role="alert">
            <p>{steps.orchestrator.last.message || 'Something went wrong.'}</p>
            {retryError && <p className="error">{retryError}</p>}
            <div className="an-failed__actions">
              <button type="button" className="btn btn--primary" disabled={retrying} onClick={retry}>{retrying ? 'Retrying…' : 'Retry'}</button>
              <button type="button" className="btn" onClick={() => nav('/')}>Upload another video</button>
            </div>
          </div>
        )}

        {/* announces step changes only: render percentages do not change this text */}
        <p className="an-sr" role="status" aria-live="polite">{current ? `${current.name} · ${STATUS_TEXT[last.status]}` : ''}</p>

        <ol className="an-feed" aria-label="What the AI is doing">
          {STEPS.map(({ key, name, desc, icon: StepIcon }) => {
            const s = status(key)
            const info = steps[key]
            const lines = info?.lines ?? []
            return (
              <li key={key} className={`an-step an-step--${s}`} aria-current={s === 'working' ? 'step' : undefined}>
                <span className="an-step__dot" aria-hidden="true"><StepIcon width={18} height={18} /></span>
                <div className="an-step__body">
                  <div className="an-step__head">
                    <h2>{name}</h2>
                    <span className="an-step__status">{s === 'done' && <Icon.Check width={12} height={12} />}{STATUS_TEXT[s]}{s === 'working' && info ? ` · ${info.last.pct}%` : ''}</span>
                  </div>
                  {s === 'waiting' && <p className="an-step__desc">{desc}</p>}
                  {s === 'working' && (
                    <>
                      <ul className="an-step__lines">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
                      <div className="an-bar" aria-hidden="true"><i style={{ width: `${info?.last.pct ?? 0}%` }} /></div>
                    </>
                  )}
                  {s === 'skipped' && <p className="an-step__desc">Skipped · {info?.last.message || 'not needed'}</p>}
                  {s === 'failed' && <p className="an-step__desc an-step__desc--failed">{info?.last.message || 'Something went wrong.'}</p>}
                  {s === 'done' && (lines.length > 1 ? (
                    <details className="an-step__done">
                      <summary>{lines[lines.length - 1]}</summary>
                      <ul className="an-step__lines">{lines.slice(0, -1).map((l, i) => <li key={i}>{l}</li>)}</ul>
                    </details>
                  ) : <p className="an-step__desc">{lines[0] ?? 'Done'}</p>)}
                </div>
              </li>
            )
          })}
        </ol>

        <div className="an-log">
          {ready
            ? <Link className="btn btn--primary an-cta" to="/draft" replace onClick={(e) => { e.preventDefault(); openDraft() }}>Open the draft</Link>
            : <span className="an-log__text">The draft opens here when it is ready</span>}
        </div>
      </main>
    </div>
  )
}
