import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store'
import { API, getProject, projectPatch, retryProject, type StepEvent } from '../api'
import { Icon, Logo } from '../ui'
import { briefLine } from '../styles'
import './Analyzing.css'

type Status = 'waiting' | 'working' | 'done' | 'skipped' | 'failed'
type IconFn = typeof Icon.Cpu

interface Agent {
  name: string
  desc: string
  icon: IconFn
  start: number // seconds
  end: number
  done: string
  working: (p: number) => string
  liveDesc?: string // what the real pipeline step does, when the demo copy says more
}

// Timeline (seconds). Sound/Speech/Tone first; Cut+Animation after Tone; Music after Tone+Cut.
const AGENTS: Agent[] = [
  { name: 'Sound agent', desc: 'Removing noise, leveling volume', icon: Icon.Volume, start: 0, end: 3.5, done: 'Done · voice is clean', working: (p) => `Working · ${Math.round(p * 100)}% leveled` },
  { name: 'Speech agent', desc: 'Writing transcript and captions', icon: Icon.Mic, start: 0, end: 4.5, done: 'Done · 2,140 words · Uzbek + English', working: (p) => `Working · ${Math.round(p * 2140).toLocaleString('en-US')} words` },
  { name: 'Tone agent', desc: 'Reading energy of your talk', icon: Icon.Activity, liveDesc: 'Finding long pauses', start: 0, end: 3, done: 'Done · energetic, tired, strong', working: (p) => (p < 0.5 ? 'Working · energetic so far' : 'Working · getting tired at 01:20') },
  { name: 'Cut agent', desc: 'Finding filler words and pauses', icon: Icon.Scissors, start: 3, end: 7.5, done: 'Done · 14 cuts · 38 s shorter', working: (p) => `Working · ${Math.round(p * 14)} found so far` },
  { name: 'Animation agent', desc: 'Picking moments · max 2 per minute', icon: Icon.Star, start: 3, end: 8, done: 'Done · 2 moments', working: (p) => (p < 0.5 ? 'Working · pop title at 00:04' : 'Working · stickman at 01:23') },
  { name: 'Music agent', desc: 'Matching music to your mood', icon: Icon.Music, liveDesc: 'Background music · not built yet', start: 7.5, end: 10.5, done: 'Done · calm tech loop', working: () => 'Working · trying calm tech loop' },
]
const BUILD_START = 10.5
const TOTAL = 12
const NAV_AT = 13

const LOG: [number, string, string][] = [
  [0, 'Orchestrator', 'split the edit into 6 jobs · Sound, Speech and Tone start first'],
  [1.5, 'Sound agent', 'found a 60 Hz hum · removing it'],
  [3, 'Tone agent', 'energetic, then tired, then strong'],
  [4.5, 'Cut agent', 'heard "umm" 9 times in the first minute'],
  [6, 'Animation agent', 'heard “uyqusizlik” at 01:23 · adding a tired stickman'],
  [8, 'Music agent', 'calm tech loop · quieter when you talk'],
  [BUILD_START, 'Draft builder', 'merging every result into version 1'],
  [TOTAL, 'Draft builder', 'version 1 is ready · opening it'],
]

// Backend step key for each agent card, same order as AGENTS.
const KEYS = ['sound', 'speech', 'tone', 'cut', 'animation', 'music']
const NAMES: Record<string, string> = { orchestrator: 'Orchestrator', sound: 'Sound agent', speech: 'Speech agent', tone: 'Tone agent', cut: 'Cut agent', animation: 'Animation agent', music: 'Music agent', draft: 'Draft builder' }

// Live progress from the backend (SSE). EventSource reconnects and resumes via Last-Event-ID.
// run: bump it to reopen the stream after Retry. The stream replays the failed run first; the next orchestrator
// event after a failure starts a new run, so the cards reset there.
function useLive(id: string | undefined, run: number) {
  const [steps, setSteps] = useState<Record<string, StepEvent>>({})
  const [last, setLast] = useState<StepEvent | null>(null)
  const [end, setEnd] = useState<string | null>(null)
  useEffect(() => {
    if (!id) return
    setSteps({}); setLast(null); setEnd(null)
    const es = new EventSource(`${API}/api/projects/${id}/events`)
    es.onmessage = (m) => {
      const e: StepEvent = JSON.parse(m.data)
      setSteps((s) => (e.step === 'orchestrator' && s.orchestrator?.status === 'failed' ? { [e.step]: e } : { ...s, [e.step]: e }))
      setLast(e)
    }
    es.addEventListener('end', (m) => { setEnd(JSON.parse((m as MessageEvent).data).status); es.close() })
    return () => es.close()
  }, [id, run])
  return { steps, last, end }
}

const statusAt = (t: number, start: number, end: number): Status => (t < start ? 'waiting' : t < end ? 'working' : 'done')
const progress = (t: number, start: number, end: number) => Math.min(1, Math.max(0, (t - start) / (end - start)))
const clock = (s: number) => `0:${String(Math.floor(s)).padStart(2, '0')}`

interface ArrowProps { x: number; y: number; len: number; state: Status | 'accent'; vertical?: boolean; head?: boolean; label?: string }
function Arrow({ x, y, len, state, vertical, head, label }: ArrowProps) {
  const w = vertical ? 8 : len
  const h = vertical ? len : 8
  const d = vertical ? `M 4 0 L 4 ${len}` : `M 0 4 L ${head ? len - 4 : len} 4`
  return (
    <svg className={`an-arrow an-arrow--${state}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ left: x, top: y, width: w, height: h }}>
      <path d={d} markerEnd={head ? `url(#an-head-${state})` : undefined} />
    </svg>
  )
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

  useEffect(() => {
    if (live.end !== 'ready' || !project.projectId) return
    let gone = false
    // replace: Back from the draft should not land on a finished progress screen
    getProject(project.projectId).then((p) => { if (!gone) { setProject(projectPatch(p)); nav('/draft', { replace: true }) } })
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

  // exactly what the backend said: skipped stays grey, failed stays red (#24)
  const liveState = (k: string): Status => live.steps[k]?.status ?? 'waiting'
  const states = isLive ? KEYS.map(liveState) : AGENTS.map((a) => statusAt(t, a.start, a.end))
  const count = (s: Status) => states.filter((x) => x === s).length
  const builder = isLive ? liveState('draft') : statusAt(t, BUILD_START, TOTAL)
  const allDone = builder === 'done'
  const orch = live.steps.orchestrator
  const finished = count('done') + count('skipped') + count('failed')
  const failed = live.steps.orchestrator?.status === 'failed'
  if (isLive && failed) return (
    <div className="an">
      <header className="an-header">
        <div className="an-header__left"><Logo /><span className="an-header__brand">AI Studio</span><span className="an-header__muted" title={project.fileName}>· {project.fileName}</span></div>
        <span className="an-header__muted">Failed</span>
      </header>
      <main className="an-main an-failed" role="alert">
        <span className="eyebrow">Step 2 of 4</span>
        <h1>We could not finish this video</h1>
        <p>{live.steps.orchestrator.message || 'Something went wrong.'}</p>
        {retryError && <p className="error">{retryError}</p>}
        <div className="an-failed__actions">
          <button type="button" className="btn btn--primary" disabled={retrying} onClick={retry}>{retrying ? 'Retrying…' : 'Retry'}</button>
          <button type="button" className="btn" onClick={() => nav('/')}>Upload another video</button>
        </div>
      </main>
    </div>
  )
  const log: [number, string, string] = isLive
    ? (live.last ? [t, NAMES[live.last.step] ?? live.last.step, live.last.message] : [0, 'Orchestrator', 'starting…'])
    : LOG.filter(([at]) => at <= t).pop() ?? LOG[0]

  return (
    <div className="an">
      <header className="an-header">
        <div className="an-header__left">
          <Logo />
          <span className="an-header__brand">AI Studio</span>
          <span className="an-header__muted" title={project.fileName}>· {project.fileName}</span>
        </div>
        <span className="an-header__muted">{allDone ? 'Ready' : isLive ? 'Working…' : `About ${Math.max(1, Math.ceil(((TOTAL - t) / TOTAL) * 2))} min left`}</span>
      </header>

      <main className="an-main">
        <div className="an-top">
          <div className="an-title">
            <span className="eyebrow">Step 2 of 4 · agents at work</span>
            <h1>{isLive ? '6 steps are working on your video' : '6 AI agents are working on your video'}</h1>
            <p>Each one does one job · watch who is doing what, and what they found</p>
            {briefLine(project.brief) && <p className="an-brief">{briefLine(project.brief)}</p>}
          </div>
          <div className="an-legend">
            <span><i aria-hidden="true" />Done</span>
            <span><i aria-hidden="true" className="an-legend--working" />Working</span>
            <span><i aria-hidden="true" className="an-legend--waiting" />Waiting</span>
            {isLive && <span><i aria-hidden="true" className="an-legend--skipped" />Skipped</span>}
            {isLive && <span><i aria-hidden="true" className="an-legend--failed" />Failed</span>}
          </div>
        </div>

        <div className="an-scroll">
          <div className="an-canvas">
            <svg className="an-defs" aria-hidden="true">
              <defs>
                {(['accent', 'working', 'done', 'waiting', 'skipped', 'failed'] as const).map((s) => (
                  <marker key={s} id={`an-head-${s}`} orient="auto" markerWidth="5" markerHeight="5" refX="2" refY="2" overflow="visible">
                    <path d="M0 0 L4 2 L0 4 Z" fill={s === 'done' ? '#22C55E' : s === 'failed' ? '#EF4444' : s === 'waiting' || s === 'skipped' ? '#5c5c5c' : '#3F9CFB'} />
                  </marker>
                ))}
              </defs>
            </svg>

            <Arrow x={200} y={376} len={95} state="accent" head label="From your video to the Orchestrator" />
            <Arrow x={528} y={376} len={48} state="accent" />
            <Arrow x={572} y={50} len={660} state="accent" vertical />
            {AGENTS.map((a, i) => (
              <Arrow key={a.name} x={576} y={8 + i * 132 + 38} len={47} state={states[i]} head label={`From the Orchestrator to the ${a.name}`} />
            ))}
            {AGENTS.map((a, i) => <Arrow key={a.name} x={984} y={8 + i * 132 + 38} len={48} state={states[i]} />)}
            <Arrow x={1028} y={50} len={660} state={builder} vertical />
            <Arrow x={1032} y={376} len={47} state={builder} head label="From all agents into the Draft builder, when every agent is done" />

            <div className="an-node an-node--video" style={{ left: 0, top: 300, width: 200, height: 160 }}>
              <span><b>Your video</b><br />{project.fileName}<br /><span className="an-node__desc">{!isLive ? `${project.rawDuration} · 1080p` : orch?.status === 'done' ? orch.message : 'Reading…'}</span></span>
            </div>
            <div className="an-node an-node--big an-node--orch" style={{ left: 296, top: 300, width: 232, height: 160 }}>
              <Icon.Cpu className="an-node__icon" width={22} height={22} />
              <span><b className="an-node__name">Orchestrator</b><br />{isLive ? 'Reads your video, then runs 6 steps' : 'Claude plans the edit and splits it into 6 jobs'}<br />
                <span className="an-node__status">{count('done')} done · {count('working')} working · {count('waiting')} waiting
                  {count('skipped') > 0 && ` · ${count('skipped')} skipped`}{count('failed') > 0 && ` · ${count('failed')} failed`}</span></span>
            </div>

            {AGENTS.map((a, i) => {
              const s = states[i]
              const top = 8 + i * 132
              const ev = isLive ? live.steps[KEYS[i]] : undefined
              const p = isLive ? (ev?.pct ?? 0) / 100 : progress(t, a.start, a.end)
              return (
                <div key={a.name}>
                  <div className={`an-node an-node--${s}`} style={{ left: 624, top, width: 360, height: 84 }}>
                    <a.icon className="an-node__icon" width={22} height={22} />
                    <span><b className="an-node__name">{a.name}</b><br /><span className="an-node__desc">{isLive ? a.liveDesc ?? a.desc : a.desc}</span><br />
                      <span className="an-node__status">{isLive ? (ev?.message || 'Waiting') : s === 'done' ? a.done : s === 'working' ? a.working(p) : 'Waiting for tone' + (a.name === 'Music agent' ? ' + cuts' : '')}</span></span>
                  </div>
                  {s === 'working' && (
                    <>
                      <div className="an-bar" aria-hidden="true" style={{ top: top + 74 }}><i style={{ width: `${p * 100}%` }} /></div>
                      <div className="an-pct" style={{ top: top + 10 }}>{Math.round(p * 100)}%</div>
                    </>
                  )}
                </div>
              )
            })}

            <div className={`an-node an-node--big an-node--builder an-node--${builder}`} style={{ left: 1080, top: 300, width: 232, height: 160 }}>
              <Icon.Layers className="an-node__icon" width={22} height={22} />
              <span><b className="an-node__name">Draft builder</b><br /><span className="an-node__desc">Merges every result into version 1</span><br />
                <span className="an-node__status">{builder === 'done' ? 'Done · version 1 ready' : builder === 'working' ? 'Building…' : `Waiting for ${6 - finished} ${isLive ? 'steps' : 'agents'}`}</span></span>
            </div>

            <div className="an-label" style={{ left: 208, top: 352, width: 80 }}>uploaded</div>
            <div className="an-label" style={{ left: 1040, top: 392, width: 32 }}>all</div>
          </div>
        </div>

        <div className="an-log">
          <span className="an-log__line" aria-live="polite"><span className="an-log__time">{isLive ? '' : clock(log[0]) + ' '}</span><b>{log[1]}</b> <span className="an-log__text">{log[2]}</span></span>
          <button type="button" className="btn an-cta" disabled={!allDone} onClick={() => nav('/draft', { replace: true })}>The draft opens here when ready</button>
        </div>
      </main>
    </div>
  )
}
