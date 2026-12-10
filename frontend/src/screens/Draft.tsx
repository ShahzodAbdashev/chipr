import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Logo, Icon } from '../ui'
import { mmss, projectPatch, startRender, waitRender, type Report } from '../api'
import { useStore, type Edit, type Decision, type Project } from '../store'
import './Draft.css'

const EXAMPLES = ['make the intro faster', 'remove that animation', 'add subtitles in English', 'use calmer music']
const INITIAL_VERSIONS = [
  { id: 'orig', name: 'Original', meta: 'Your file · never changed' },
  { id: 'd1', name: 'Draft 1', meta: 'First AI pass · 7 edits' },
  { id: 'd2', name: 'Draft 2', meta: 'After "faster intro"' },
]
const STORE_VERSIONS: Project['version'][] = ['orig', 'd1', 'd2']

const toSec = (mmss: string) => mmss.split(':').reduce((a, b) => a * 60 + Number(b), 0)
const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`

function EditCard({ edit, decision, onDecide, onChange }: { edit: Edit; decision: Decision; onDecide: (v: 'keep' | 'undo') => void; onChange: () => void }) {
  const state = decision ?? (edit.applied ? 'applied' : 'review')
  return (
    <article className={`dr-card dr-card--${state}`}>
      <div className="dr-card__head">
        <span className={`tag dr-tag dr-tag--${edit.kind}`}>{edit.kind}</span>
        <span className="mono dr-card__at">{edit.at}</span>
        <span className="dr-card__state">{decision === 'keep' ? 'Kept' : decision === 'undo' ? 'Undone' : edit.applied ? 'Applied' : 'To review'}</span>
      </div>
      <span className="dr-card__title">{edit.title}</span>
      <span className="dr-card__why"><span className="dr-card__whyLabel">Why · </span>{edit.why}</span>
      <div className="dr-card__actions">
        <button className={'btn btn--ghost btn--sm dr-keep' + (decision === 'keep' ? ' is-on' : '')} onClick={() => onDecide('keep')}><Icon.Check width={14} height={14} strokeWidth={2.4} />Keep</button>
        <button className={'btn btn--ghost btn--sm dr-undo' + (decision === 'undo' ? ' is-on' : '')} onClick={() => onDecide('undo')}><Icon.X width={14} height={14} strokeWidth={2.4} />Undo</button>
        <button className="btn btn--ghost btn--sm" onClick={onChange}><Icon.Pencil width={14} height={14} />Change</button>
      </div>
    </article>
  )
}

const NOTE: Record<string, string> = { forgot: 'Forgot to say', move: 'Better earlier', rerecord: 'Re-record' }

function ReportPanel({ r }: { r?: Report }) {
  if (!r) return <p className="dr-hint dr-report__empty">No report yet. It needs a transcript and the AI step.</p>
  const q = r.quality
  return (
    <div className="dr-report">
      {!!r.degraded?.length && <p role="alert" className="error">Failed: {r.degraded.join(', ')}. This draft has only the basic cuts. Upload again later for the full edit.</p>}
      {q && <section><span className="dr-label">Quality · {q.overall}/100</span>
        {q.audio && <p className="dr-hint">Sound {q.audio.score}/100 · {q.audio.issues.join(', ') || 'clean'}</p>}
        <p className="dr-hint">Picture {q.video.score}/100 · {q.video.issues.join(', ') || 'fine'}</p></section>}
      {r.length && <section><span className="dr-label">Length</span>
        <p className="dr-hint">{mmss(r.length.raw)} → {mmss(r.length.draft)} · {Math.round(r.length.saved)} s shorter</p></section>}
      {r.topic && <section><span className="dr-label">Topic</span><p>{r.topic}</p>
        {r.title && <p className="dr-hint">Title · {r.title}</p>}{r.description && <p className="dr-hint">{r.description}</p>}</section>}
      {!!r.chapters?.length && <section><span className="dr-label">Chapters</span>
        {r.chapters.map((c) => <p key={c.at} className="dr-hint"><span className="mono">{mmss(c.at)}</span> {c.title}</p>)}</section>}
      {r.format?.main && <section><span className="dr-label">Format · {r.format.main}</span><p className="dr-hint">{r.format.why}</p>
        {r.format.clips.map((c) => <p key={c.start} className="dr-hint"><span className="mono">{mmss(c.start)}–{mmss(c.end)}</span> {c.why}</p>)}</section>}
      {!!r.notes?.length && <section><span className="dr-label">Things you may have missed</span>
        {r.notes.map((n, i) => <p key={i} className="dr-hint"><span className="mono">{mmss(n.t)}</span> {NOTE[n.type] ?? 'Note'} · {n.text}</p>)}</section>}
      {!!r.suggestions?.length && <section><span className="dr-label">Suggestions</span>
        {r.suggestions.map((x, i) => <p key={i} className="dr-hint">{x.at != null && <span className="mono">{mmss(x.at)} </span>}{x.text}</p>)}</section>}
    </div>
  )
}

export default function Draft() {
  const { project, setProject, decide: save } = useStore()
  const [saveError, setSaveError] = useState('')
  const [view, setView] = useState<'before' | 'after'>('after')
  const [versions, setVersions] = useState(INITIAL_VERSIONS)
  const [selected, setSelected] = useState<string>(project.version)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(4)
  const inputRef = useRef<HTMLInputElement>(null)
  const [tab, setTab] = useState<'edits' | 'report'>('edits')
  const [dirty, setDirty] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [renderError, setRenderError] = useState('')
  const live = !!project.projectId

  const rerender = async () => {
    if (!project.projectId || rendering) return
    setRendering(true)
    setRenderError('')
    try {
      await startRender(project.projectId, 'draft')
      const p = await waitRender(project.projectId, 'draft')
      setProject(projectPatch(p))
      if (p.renders?.draft?.state === 'failed') setRenderError(p.renders.draft.error ?? 'Render failed')
      else setDirty(false)
    } catch (e) {
      setRenderError((e as Error).message)
    } finally {
      setRendering(false)
    }
  }

  const after = view === 'after'
  const total = toSec(after ? project.draftDuration : project.rawDuration)
  const cap = toSec(project.draftDuration)

  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => setTime((t) => (t + 1 >= cap ? (setPlaying(false), cap) : t + 1)), 1000)
    return () => clearInterval(id)
  }, [playing, cap])

  useEffect(() => {
    if (!sending) return
    const id = setTimeout(() => setSending(false), 1200)
    return () => clearTimeout(id)
  }, [sending])

  const EDITS = project.edits
  const dec = project.decisions
  const kept = EDITS.filter((e) => dec[e.id] === 'keep').length
  const undone = EDITS.filter((e) => dec[e.id] === 'undo').length
  const left = EDITS.filter((e) => !dec[e.id] && !e.applied).length

  const saveAll = (ids: string[], d: Decision) => {
    setSaveError('')
    if (live) setDirty(true)
    save(ids, d).catch((e: Error) => setSaveError(e.message))
  }
  const decide = (id: string, v: 'keep' | 'undo') => saveAll([id], dec[id] === v ? undefined : v)
  const keepAll = () => saveAll(EDITS.map((e) => e.id), 'keep')
  const pickVersion = (id: string) => {
    setSelected(id)
    if (live) setView(id === 'orig' ? 'before' : 'after')
    if ((STORE_VERSIONS as string[]).includes(id)) setProject({ version: id as Project['version'] })
  }
  const send = () => {
    const t = text.trim()
    if (!t || sending) return
    const id = `d${versions.length}`
    setVersions((v) => [...v, { id, name: `Draft ${v.length}`, meta: `After "${t}"` }])
    setSelected(id)
    setText('')
    setSending(true)
  }
  const change = (title: string) => {
    setText(`change: ${title} · `)
    inputRef.current?.focus()
  }

  return (
    <div className="dr">
      <header className="dr-header">
        <div className="dr-header__left">
          <Logo />
          <span className="dr-header__title">{project.title}</span>
          <span className="dr-header__step">· step 3 of 4</span>
        </div>
        <div className="dr-header__right">
          <Link to="/editor" className="dr-pro"><span className="dr-pro__track" aria-hidden="true"><span className="dr-pro__knob" /></span>Pro mode · timeline</Link>
          <button className="btn btn--accent"><Icon.Phone width={14} height={16} />Make Reels version</button>
          <Link to="/export" className="btn btn--primary">Export</Link>
        </div>
      </header>

      <main className="dr-main">
        <section className="dr-left">
          <div className={`dr-frame dr-frame--${view}`}>
            {project.previewUrl ? (
              <video key={after ? project.previewUrl : project.originalUrl} className="dr-frame__video"
                src={after ? project.previewUrl : project.originalUrl} controls preload="metadata" />
            ) : after ? (
              <>
                <div className="dr-frame__pop"><span>REST API</span></div>
                <div className="dr-frame__caption"><span>Bugun Go'da <em>REST API</em> yozamiz</span></div>
              </>
            ) : (
              <div className="dr-frame__orig"><span>Original · no edits · {project.rawDuration}</span></div>
            )}
            <div role="group" aria-label="Compare" className="dr-seg">
              <button className={view === 'before' ? 'is-on' : ''} onClick={() => setView('before')}>Before</button>
              <button className={after ? 'is-on' : ''} onClick={() => setView('after')}>After</button>
            </div>
            {!project.previewUrl && <div className="dr-frame__controls">
              <button aria-label={playing ? 'Pause' : 'Play'} className="dr-play" onClick={() => setPlaying((p) => !p)}>{playing ? <Icon.Pause /> : <Icon.Play />}</button>
              <span className="mono dr-time">{fmt(time)} / {fmt(total)}</span>
            </div>}
          </div>

          <div className="card dr-talk">
            <label htmlFor="talk" className="dr-label">Tell the AI what to change</label>
            <div className="dr-talk__row">
              <input ref={inputRef} id="talk" className="input dr-talk__input" placeholder="make the intro faster…" value={text}
                onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
              <button aria-label="Voice input" className="btn btn--lg btn--icon dr-mic"><Icon.Mic width={18} height={18} /></button>
              <button className="btn btn--primary btn--lg dr-send" onClick={send} disabled={sending}>{sending ? 'AI is applying…' : 'Send'}</button>
            </div>
            <div className="dr-chips">
              {EXAMPLES.map((e) => <button key={e} className="dr-chip" onClick={() => { setText(e); inputRef.current?.focus() }}>{e}</button>)}
            </div>
          </div>

          <div className="dr-versions">
            <div className="dr-versions__head">
              <span className="dr-label">Versions</span>
              <span className="dr-hint">Saved after every AI pass · go back any time</span>
            </div>
            <div className="dr-versions__row">
              {(live ? [INITIAL_VERSIONS[0], { id: 'd1', name: `Draft ${project.draft?.version ?? 1}`, meta: `${project.draftDuration} · with your decisions` }] : versions).map((v) => (
                <button key={v.id} className={'dr-version' + (selected === v.id ? ' is-on' : '')} onClick={() => pickVersion(v.id)}>
                  <span className="dr-version__name">{v.name}</span>
                  <span className="dr-version__meta">{v.meta}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        <aside aria-label="AI edits" className="card dr-aside">
          <div className="dr-aside__head">
            <div className="dr-aside__row">
              <h1 className="dr-aside__h1">AI made {EDITS.length} edits</h1>
              <button className="btn btn--sm dr-keepall" onClick={keepAll}>Keep all</button>
            </div>
            <span className="dr-hint">{kept} kept · {undone} undone · {left} to review</span>
            {saveError && <span className="dr-hint error" role="alert">{saveError}</span>}
            {live && <div className="dr-aside__row">
              <span className="dr-hint">{rendering ? 'Rendering the new draft…' : renderError ? `Render failed · ${renderError}` : dirty ? 'Your changes are not in the video yet' : `Draft ${project.draft?.version ?? 1} · ${project.draftDuration}`}</span>
              <button className="btn btn--sm btn--primary" disabled={!dirty || rendering} onClick={rerender}>{rendering ? 'Rendering…' : 'Update draft'}</button>
            </div>}
            {live && <div role="tablist" className="dr-seg dr-tabs">
              <button role="tab" aria-selected={tab === 'edits'} className={tab === 'edits' ? 'is-on' : ''} onClick={() => setTab('edits')}>Edits</button>
              <button role="tab" aria-selected={tab === 'report'} className={tab === 'report' ? 'is-on' : ''} onClick={() => setTab('report')}>Report</button>
            </div>}
          </div>
          {tab === 'report' ? <ReportPanel r={project.report} /> : <>
          <div className="dr-banner">
            <Icon.Info width={18} height={18} className="dr-banner__icon" />
            <div className="dr-banner__body">
              <span>Kept to 2 animations per minute · too many makes a video look amateur</span>
              <button className="dr-banner__link">Allow more</button>
            </div>
          </div>
          <div className="dr-aside__list">
            {EDITS.map((e) => <EditCard key={e.id} edit={e} decision={dec[e.id]} onDecide={(v) => decide(e.id, v)} onChange={() => change(e.title)} />)}
          </div>
          </>}
        </aside>
      </main>
    </div>
  )
}
