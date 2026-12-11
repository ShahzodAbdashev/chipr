import { useEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type MouseEvent, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Logo, Icon } from '../ui'
import { cutWords, editWords, getTimeline, toEdit, mmss, projectPatch, rejectWordFix, span, startRender, waitRender, type OpChange, type Report } from '../api'
import { useStore, type Edit, type Decision, type Project } from '../store'
import { removes, rows, seekTo, suggestions, SURE, type Group } from '../review'
import type { ApiTimeline } from '../timeline'
import { CaptionLine, CaptionStyleRow, OpEdit, editable } from './EditForms'
import { isEdited, suggestedEdits } from '../edits'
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

const KEYS = new Set(['j', 'k', 'y', 'u'])
// clicks on the card itself (not its buttons or editor) jump the player there
// (stopPropagation: a card inside a group is the one picked, not the group)
const onCard = (jump?: () => void) => (ev: MouseEvent) => { ev.stopPropagation(); if (jump && !(ev.target as HTMLElement).closest('button, input, form')) jump() }

function EditCard({ edit, decision, cur, onDecide, onChange, onFocus, jump, editor }: {
  edit: Edit; decision: Decision; cur: boolean; onDecide: (v: 'keep' | 'undo') => void; onChange?: () => void; onFocus: () => void; jump?: () => void
  editor?: ReactNode
}) {
  const state = decision ?? (edit.applied ? 'applied' : 'review')
  return (
    <article tabIndex={-1} data-nav={edit.id} className={`dr-card dr-card--${state}${cur ? ' is-cur' : ''}${jump ? ' is-seekable' : ''}`}
      onFocus={(ev) => { ev.stopPropagation(); onFocus() }} onClick={onCard(jump)}>
      <div className="dr-card__head">
        <span className={`tag dr-tag dr-tag--${edit.kind}`}>{edit.kind}</span>
        {jump ? <button className="mono dr-card__at" aria-label={`Play from ${edit.at}`} onClick={jump}>{edit.at}</button>
          : <span className="mono dr-card__at">{edit.at}</span>}
        {edit.op?.kind === 'cut' && <span className="mono dr-card__secs">removes {(edit.op.end - edit.op.start).toFixed(1)} s</span>}
        {edit.op?.inside && <span className="tag">Smaller option</span>}
        {edit.op && isEdited(edit.op) && <span className="tag ef-badge">Edited</span>}
        <span className="dr-card__state">{decision === 'keep' ? 'Kept' : decision === 'undo' ? 'Undone' : edit.applied ? 'Applied' : 'To review'}</span>
      </div>
      <span className="dr-card__title">{edit.title}</span>
      <span className="dr-card__why"><span className="dr-card__whyLabel">Why · </span>{edit.why}</span>
      <div className="dr-card__actions">
        <button aria-pressed={decision === 'keep'} aria-label={`Keep: ${edit.title}`} className={'btn btn--ghost btn--sm dr-keep' + (decision === 'keep' ? ' is-on' : '')} onClick={() => onDecide('keep')}><Icon.Check width={14} height={14} strokeWidth={2.4} />Keep</button>
        <button aria-pressed={decision === 'undo'} aria-label={`Undo: ${edit.title}`} className={'btn btn--ghost btn--sm dr-undo' + (decision === 'undo' ? ' is-on' : '')} onClick={() => onDecide('undo')}><Icon.X width={14} height={14} strokeWidth={2.4} />Undo</button>
        {onChange && <button aria-label={`Change: ${edit.title}`} className="btn btn--ghost btn--sm" onClick={onChange}><Icon.Pencil width={14} height={14} />Change</button>}
        {editor}
      </div>
    </article>
  )
}

function GroupRow({ g, dec, open, cur, onToggle, onDecide, onFocus, jump, children }: {
  g: Group; dec: Record<string, Decision>; open: boolean; cur: boolean; onToggle: () => void
  onDecide: (v: 'keep' | 'undo') => void; onFocus: () => void; jump?: () => void; children: ReactNode
}) {
  const n = g.edits.length
  const all = (d: Decision) => g.edits.every((e) => dec[e.id] === d)
  const state = all('keep') ? 'keep' : all('undo') ? 'undo' : all(undefined) ? (g.ideas ? 'review' : 'applied') : 'mixed'
  const list = `dr-group-${g.key.replace(/\W+/g, '-')}`
  return (
    <section role="group" aria-label={`${g.key}: ${n} ${g.ideas ? 'suggestions' : 'cuts'}`} tabIndex={-1} data-nav={'g:' + g.key}
      className={`dr-card dr-group dr-card--${state}${cur ? ' is-cur' : ''}${jump ? ' is-seekable' : ''}`} onFocus={onFocus} onClick={onCard(jump)}>
      <div className="dr-card__head">
        {g.ideas ? <span className="tag dr-tag">Ideas</span> : <span className="tag dr-tag dr-tag--Cut">Cut</span>}
        <span className="mono dr-card__at">{n} places</span>
        <span className="dr-card__state">{{ keep: 'Kept', undo: 'Undone', applied: 'Applied', review: 'Under 50% sure', mixed: 'Some changed' }[state]}</span>
      </div>
      <button className="dr-group__toggle" aria-expanded={open} aria-controls={list} onClick={onToggle}>
        <span aria-hidden="true" className="dr-group__chev">{open ? '▾' : '▸'}</span>{g.key} · {n} {g.ideas ? 'suggestions' : 'cuts'} · {Math.round(g.seconds)} s
      </button>
      {!g.ideas && <div className="dr-card__actions">
        <button aria-pressed={state === 'keep'} aria-label={`Keep all ${n}: ${g.key}`} className={'btn btn--ghost btn--sm dr-keep' + (state === 'keep' ? ' is-on' : '')} onClick={() => onDecide('keep')}><Icon.Check width={14} height={14} strokeWidth={2.4} />Keep all</button>
        <button aria-pressed={state === 'undo'} aria-label={`Undo all ${n}: ${g.key}`} className={'btn btn--ghost btn--sm dr-undo' + (state === 'undo' ? ' is-on' : '')} onClick={() => onDecide('undo')}><Icon.X width={14} height={14} strokeWidth={2.4} />Undo all</button>
      </div>}
      {open && <div id={list} className="dr-group__list">{children}</div>}
    </section>
  )
}

const NOTE: Record<string, string> = { forgot: 'Forgot to say', move: 'Better earlier', rerecord: 'Re-record' }

// A time in the report: click plays the original there (report times are in the original's time).
function At({ t, end, onSeek }: { t: number; end?: number | null; onSeek: (t: number) => void }) {
  return <button className="mono dr-at" title="Play the original here" onClick={() => onSeek(t)}>{span(t, end)}</button>
}

function ReportPanel({ r, onSeek }: { r?: Report; onSeek: (t: number) => void }) {
  if (!r) return <p className="dr-hint dr-report__empty">No report yet. It needs a transcript and the AI step.</p>
  const q = r.quality
  const len = r.length
  return (
    <div className="dr-report">
      {!!r.degraded?.length && <p role="alert" className="error">Failed: {r.degraded.join(', ')}. This draft has only the basic cuts. Upload again later for the full edit.</p>}
      {q && <section><span className="dr-label">Quality · {q.overall}/100</span>
        {q.audio && <p className="dr-hint">Sound {q.audio.score}/100 · {q.audio.issues.join(', ') || 'clean'}</p>}
        <p className="dr-hint">Picture {q.video.score}/100 · {q.video.issues.join(', ') || 'fine'}</p></section>}
      {len && <section><span className="dr-label">Length</span>
        <p className="dr-hint">{mmss(len.raw)} → {mmss(len.draft)} · {Math.round(len.saved)} s shorter</p>
        {len.recommended != null && <p className="dr-hint">Recommended {mmss(len.recommended)} · {len.why}</p>}
        {len.parts?.map((x, i) => <p key={x.start} className="dr-hint">Part {i + 1} <At t={x.start} end={x.end} onSeek={onSeek} /> {x.title}</p>)}</section>}
      {r.topic && <section><span className="dr-label">Topic</span><p>{r.topic}</p>
        {r.title && <p className="dr-hint">Title · {r.title}</p>}{r.description && <p className="dr-hint">{r.description}</p>}</section>}
      {!!r.chapters?.length && <section><span className="dr-label">Chapters</span>
        {r.chapters.map((c) => <p key={c.at} className="dr-hint"><At t={c.at} onSeek={onSeek} /> {c.title}</p>)}</section>}
      {r.format?.main && <section><span className="dr-label">Format · {r.format.main}</span><p className="dr-hint">{r.format.why}</p>
        {r.format.clips.map((c) => <p key={c.start} className="dr-hint"><At t={c.start} end={c.end} onSeek={onSeek} /> {c.why}</p>)}</section>}
      {!!r.notes?.length && <section><span className="dr-label">Things you may have missed</span>
        {r.notes.map((n, i) => <p key={i} className="dr-hint"><At t={n.t} onSeek={onSeek} /> {NOTE[n.type] ?? 'Note'} · {n.text}</p>)}</section>}
      {!!r.suggestions?.length && <section><span className="dr-label">Suggestions</span>
        {r.suggestions.map((x, i) => <p key={i} className="dr-hint">{x.at != null && <><At t={x.at} end={x.end} onSeek={onSeek} /> </>}{x.text}</p>)}</section>}
      {r.cost && <section><span className="dr-label">AI cost · ${r.cost.usd.toFixed(2)}{(r.cost.runs ?? 1) > 1 && ` · $${r.cost.total_usd?.toFixed(2)} over ${r.cost.runs} runs`}</span>
        <p className="dr-hint">{Object.entries(r.cost.steps).map(([k, v]) => `${k} ${v.audio_s != null ? `${Math.round(v.audio_s)} s audio` : `${(v.input_tokens ?? 0) + (v.output_tokens ?? 0)} tokens`} $${v.usd.toFixed(3)}`).join(' · ') || 'No paid AI calls'}</p></section>}
    </div>
  )
}

export default function Draft() {
  const store = useStore()
  const { project, setProject, decide: save } = store
  const [saveError, setSaveError] = useState('')
  const [view, setView] = useState<'before' | 'after'>('after')
  const [versions, setVersions] = useState(INITIAL_VERSIONS)
  const [selected, setSelected] = useState<string>(project.version)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(4)
  const inputRef = useRef<HTMLInputElement>(null)
  const [tab, setTab] = useState<'edits' | 'report' | 'transcript'>('edits')
  const [dirty, setDirty] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [renderPct, setRenderPct] = useState(0)
  const [pending, setPending] = useState<{ t: number } | null>(null)
  const [renderError, setRenderError] = useState('')
  const [reviewFirst, setReviewFirst] = useState(true)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [cur, setCur] = useState('')
  const [said, setSaid] = useState('') // aria-live: last saved decision
  const [tl, setTl] = useState<ApiTimeline>()
  const vid = useRef<HTMLVideoElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const live = !!project.projectId

  // source -> draft time for jumping to an edit; once per rendered draft
  // ponytail: built from the decisions at fetch time, so jumps drift a little after unrendered keep/undo
  useEffect(() => {
    if (!project.projectId) return
    getTimeline(project.projectId).then(setTl, () => setTl(undefined))
  }, [project.projectId, project.draft?.version])

  const rerender = async () => {
    if (!project.projectId || rendering) return
    setRendering(true)
    setRenderPct(0)
    setRenderError('')
    try {
      await startRender(project.projectId, 'draft')
      const p = await waitRender(project.projectId, 'draft', setRenderPct)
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
  // report and op times are in the original's time: show the original and jump there (once it has loaded);
  // caption times are in draft time: show the draft
  const seek = (t: number, v: typeof view = 'before') => { setView(v); setPending({ t }) }
  const applySeek = () => {
    const v = vid.current
    if (!v || !pending || v.readyState < 1) return
    v.currentTime = pending.t
    v.scrollIntoView?.({ block: 'nearest' })
    setPending(null)
  }
  useEffect(applySeek, [pending])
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
  // the 2-per-minute limit (planner.cap_for): only worth a banner when the AI reached it
  const anims = EDITS.filter((e) => e.kind === 'Animation').length
  const animCap = Math.max(2, Math.ceil(toSec(project.rawDuration) / 30))
  const dropped = project.draft?.animations_dropped ?? []

  // the draft was rendered with other decisions (e.g. saved, then reloaded before Update draft)
  const stale = dirty || (!!tl && project.draft?.duration != null && Math.abs(project.draft.duration - tl.duration) > 0.1)

  const saveAll = (ids: string[], d: Decision, what = `${ids.length} edits`) => {
    setSaveError('')
    setSaid('')
    save(ids, d).then(() => {
      if (live) setDirty(true)
      setSaid(`Saved · ${d === 'keep' ? 'kept' : d === 'undo' ? 'undone' : 'back to the AI choice'} · ${what}`)
    }, (e: Error) => setSaveError(e.message))
  }
  const decide = (id: string, v: 'keep' | 'undo') => saveAll([id], dec[id] === v ? undefined : v, EDITS.find((e) => e.id === id)?.title)
  const decideGroup = (g: Group, v: 'keep' | 'undo') => saveAll(g.edits.map((e) => e.id), g.edits.every((e) => dec[e.id] === v) ? undefined : v, `${g.edits.length} × ${g.key}`)
  // user change of an op's range or text: saved at once, in the video after Update draft
  const change = (id: string, c: OpChange) => store.change(id, c).then((op) => {
    setDirty(true)
    setSaid(`Saved · edited · ${EDITS.find((e) => e.id === id)?.title ?? ''} · ${mmss(op.start)}–${mmss(op.end)}`)
  })
  const saveWords = (edits: { i: number; w: string }[]) => editWords(project.projectId!, edits).then(async (n) => {
    setTl(await getTimeline(project.projectId!))
    setDirty(true)
    setSaid(`Saved · ${n} caption ${n === 1 ? 'word' : 'words'} fixed`)
  })
  // #83: bulk actions never take a suggestion the user did not see the count and seconds of
  const applied = EDITS.filter((e) => e.applied && !dec[e.id])
  const keepApplied = () => saveAll(applied.map((e) => e.id), 'keep', `${applied.length} applied edits`)
  const [accepting, setAccepting] = useState(false)
  const [acceptAll, setAcceptAll] = useState(false)
  const picked = suggestions(EDITS, dec, acceptAll)
  const weak = suggestions(EDITS, dec, true).length - suggestions(EDITS, dec, false).length
  const accept = () => { saveAll(picked.map((e) => e.id), 'keep', `${picked.length} suggestions`); setAccepting(false) }
  // AI caption fixes (#80): reject leaves the video as it is; caption style (#81) lives on the captions op
  const rejectFix = (i: number) => rejectWordFix(project.projectId!, i).then(async () => {
    setTl(await getTimeline(project.projectId!))
    setSaid('Saved · AI caption fix rejected')
  })
  const fixes = tl ? suggestedEdits(tl.lines) : []
  const capOp = EDITS.find((e) => e.op?.kind === 'captions')?.op

  // Transcript tab (#101): select a run of words (drag, Shift+click, Shift+arrows, tap first then last) -> Cut / Fix text
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null) // a: anchor, b: moving end (word numbers)
  const [fix, setFix] = useState<{ i: number; n: number }>()
  const [cutting, setCutting] = useState(false)
  const drag = useRef(false)
  const order = tl ? tl.lines.flatMap((l) => (l.words ?? []).map((w) => w.i)) : []
  const [lo, hi] = sel ? [Math.min(sel.a, sel.b), Math.max(sel.a, sel.b)] : [0, -1]
  const chosen = tl ? tl.lines.flatMap((l) => l.words ?? []).filter((w) => w.i >= lo && w.i <= hi && !w.hidden) : []
  const wordAt = (t: EventTarget) => { const el = (t as Element).closest?.('[data-i]'); return el ? Number(el.getAttribute('data-i')) : null }
  const pickDown = (e: RPointerEvent) => {
    const i = wordAt(e.target)
    if (i == null) return
    // touch has no drag-select without blocking scroll: a second tap extends a one-word selection
    if (sel && (e.shiftKey || (e.pointerType !== 'mouse' && sel.a === sel.b && sel.a !== i))) setSel({ a: sel.a, b: i })
    else { setSel({ a: i, b: i }); drag.current = e.pointerType === 'mouse' }
  }
  const pickOver = (e: RPointerEvent) => {
    const i = drag.current && e.buttons === 1 ? wordAt(e.target) : null
    if (i != null) setSel((s) => s && { a: s.a, b: i })
  }
  const pickKey = (e: RKeyboardEvent) => {
    if ((e.target as Element).closest('form, input')) return
    if (e.key === 'Escape') return setSel(null)
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!d || !order.length) return
    e.preventDefault()
    const k = sel ? order.indexOf(sel.b) : -1
    const i = order[k < 0 ? 0 : Math.min(order.length - 1, Math.max(0, k + d))]
    setSel(e.shiftKey && sel ? { a: sel.a, b: i } : { a: i, b: i })
  }
  const cut = async () => {
    if (!sel || cutting) return
    setCutting(true)
    setSaveError('')
    try {
      const op = await cutWords(project.projectId!, lo, hi)
      const e = toEdit(op)
      setProject({ edits: [...EDITS, e], decisions: { ...dec, [op.op_id]: 'keep' } })
      setSel(null)
      setDirty(true)
      setSaid(`Saved · ${e.title} · Update draft to see it`)
      setTl(await getTimeline(project.projectId!))
    } catch (x) {
      setSaveError((x as Error).message)
    } finally {
      setCutting(false)
    }
  }

  // review list: rows, and the flat order J/K walk through (open groups: the group, then its cards)
  const list = rows(EDITS, reviewFirst)
  const nav = list.flatMap((r) => ('key' in r ? ['g:' + r.key, ...(open.has(r.key) ? r.edits.map((e) => e.id) : [])] : [r.edit.id, ...(r.sub ?? []).map((e) => e.id)]))
  const jumpTo = (e: Edit) => {
    const t = seekTo(e, tl, after)
    return t == null || !project.previewUrl ? undefined : () => { if (vid.current) vid.current.currentTime = t }
  }
  const toggleGroup = (k: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n })

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement
      if (tab !== 'edits' || ev.ctrlKey || ev.metaKey || ev.altKey || !KEYS.has(ev.key.toLowerCase())) return
      if (t.closest('input, textarea, select, [contenteditable=true]')) return
      ev.preventDefault()
      const key = ev.key.toLowerCase()
      if (key === 'j' || key === 'k') {
        const i = nav.indexOf(cur)
        const next = nav[i < 0 ? 0 : Math.min(nav.length - 1, Math.max(0, i + (key === 'j' ? 1 : -1)))]
        const el = next && listRef.current?.querySelector<HTMLElement>(`[data-nav="${CSS.escape(next)}"]`)
        if (!el) return
        el.focus() // onFocus sets cur
        el.scrollIntoView({ block: 'nearest' })
        const e = next.startsWith('g:') ? (list.find((r) => 'key' in r && 'g:' + r.key === next) as Group).edits[0] : EDITS.find((x) => x.id === next)!
        jumpTo(e)?.()
        return
      }
      const v = key === 'y' ? 'keep' : 'undo'
      const g = cur.startsWith('g:') ? list.find((r): r is Group => 'key' in r && 'g:' + r.key === cur) : undefined
      if (g) { if (!g.ideas) decideGroup(g, v) } // ideas: one by one only (#83)
      else if (EDITS.some((e) => e.id === cur)) decide(cur, v)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const pickVersion = (id: string) => {
    setSelected(id)
    if (live) setView(id === 'orig' ? 'before' : 'after')
    if ((STORE_VERSIONS as string[]).includes(id)) setProject({ version: id as Project['version'] })
  }
  // demo only: chat re-edit is not built (#3), so a real project never fakes a new draft (#12)
  const send = () => {
    const t = text.trim()
    if (live || !t || sending) return
    const id = `d${versions.length}`
    setVersions((v) => [...v, { id, name: `Draft ${v.length}`, meta: `After "${t}"` }])
    setSelected(id)
    setText('')
    setSending(true)
  }
  const ask = (title: string) => {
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
          <Link to={`/export?${project.projectId ? `p=${project.projectId}&` : ''}target=reels`} className="btn btn--accent"><Icon.Phone width={14} height={16} />Make Reels version</Link>
          <Link to="/export" className="btn btn--primary">Export</Link>
        </div>
      </header>

      <main className="dr-main">
        <section className="dr-left">
          <div className={`dr-frame dr-frame--${view}`}>
            {project.previewUrl ? (
              <video ref={vid} key={after ? project.previewUrl : project.originalUrl} className="dr-frame__video"
                src={after ? project.previewUrl : project.originalUrl} controls preload="metadata" onLoadedMetadata={applySeek} />
            ) : after ? (
              <>
                <div className="dr-frame__pop"><span>REST API</span></div>
                <div className="dr-frame__caption"><span>Bugun Go'da <em>REST API</em> yozamiz</span></div>
              </>
            ) : (
              <div className="dr-frame__orig"><span>Original · no edits · {project.rawDuration}</span></div>
            )}
            <div role="group" aria-label="Compare" className="dr-seg">
              <button aria-pressed={!after} className={view === 'before' ? 'is-on' : ''} onClick={() => setView('before')}>Before</button>
              <button aria-pressed={after} className={after ? 'is-on' : ''} onClick={() => setView('after')}>After</button>
            </div>
            {!project.previewUrl && <div className="dr-frame__controls">
              <button aria-label={playing ? 'Pause' : 'Play'} className="dr-play" onClick={() => setPlaying((p) => !p)}>{playing ? <Icon.Pause /> : <Icon.Play />}</button>
              <span className="mono dr-time">{fmt(time)} / {fmt(total)}</span>
            </div>}
          </div>

          <div className="card dr-talk">
            <label htmlFor="talk" className="dr-label">Tell the AI what to change</label>
            {live && <span className="dr-hint">Chat editing is not built yet. Use Keep / Undo on each edit, then Update draft.</span>}
            <div className="dr-talk__row">
              <input ref={inputRef} id="talk" className="input dr-talk__input" placeholder="make the intro faster…" value={text} disabled={live}
                onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
              <button className="btn btn--primary btn--lg dr-send" onClick={send} disabled={live || sending}>{sending ? 'AI is applying…' : 'Send'}</button>
            </div>
            {!live && <div className="dr-chips">
              {EXAMPLES.map((e) => <button key={e} className="dr-chip" onClick={() => { setText(e); inputRef.current?.focus() }}>{e}</button>)}
            </div>}
          </div>

          <div className="dr-versions">
            <div className="dr-versions__head">
              <span className="dr-label">Versions</span>
              <span className="dr-hint">{live ? 'Your upload, never changed, and the latest draft' : 'Saved after every AI pass · go back any time'}</span>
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
            </div>
            <div className="dr-aside__row dr-bulk">
              <button className="btn btn--sm dr-keepall" disabled={!applied.length} onClick={keepApplied}>Keep applied edits</button>
              <button className="btn btn--sm dr-keepall" aria-expanded={accepting} aria-controls="dr-accept" onClick={() => setAccepting((a) => !a)}>Accept suggestions…</button>
            </div>
            {accepting && <div id="dr-accept" role="group" aria-label="Accept suggestions" className="dr-confirm">
              <span>Keep {picked.length} {picked.length === 1 ? 'suggestion' : 'suggestions'} · the draft loses {removes(picked, EDITS, dec).toFixed(1)} s</span>
              {!!weak && <label className="dr-check"><input type="checkbox" checked={acceptAll} onChange={(e) => setAcceptAll(e.target.checked)} />Include {weak} less sure (under {SURE * 100}%)</label>}
              <div className="dr-aside__row">
                <button className="btn btn--sm btn--primary" disabled={!picked.length} onClick={accept}>Keep {picked.length}</button>
                <button className="btn btn--sm btn--ghost" onClick={() => setAccepting(false)}>Cancel</button>
              </div>
            </div>}
            <span className="dr-hint">{kept} kept · {undone} undone · {left} to review</span>
            {saveError && <span className="dr-hint error" role="alert">{saveError}</span>}
            <span className="dr-sr" role="status">{said}</span>
            {live && <div className="dr-aside__row">
              <span className="dr-hint" role={renderError ? 'alert' : 'status'}>{rendering ? `Rendering the new draft… ${renderPct}%` : renderError ? `Render failed · ${renderError}` : stale ? 'Your changes are not in the video yet' : `Draft ${project.draft?.version ?? 1} · ${project.draftDuration}`}</span>
              <button className="btn btn--sm btn--primary" disabled={!stale || rendering} onClick={rerender}>{rendering ? `Rendering… ${renderPct}%` : 'Update draft'}</button>
            </div>}
            {live && <div role="tablist" aria-label="Edits, transcript or report" className="dr-seg dr-tabs">
              <button role="tab" id="dr-tab-edits" aria-controls="dr-panel" aria-selected={tab === 'edits'} className={tab === 'edits' ? 'is-on' : ''} onClick={() => setTab('edits')}>Edits</button>
              <button role="tab" id="dr-tab-transcript" aria-controls="dr-panel" aria-selected={tab === 'transcript'} className={tab === 'transcript' ? 'is-on' : ''} onClick={() => setTab('transcript')}>Transcript</button>
              <button role="tab" id="dr-tab-report" aria-controls="dr-panel" aria-selected={tab === 'report'} className={tab === 'report' ? 'is-on' : ''} onClick={() => setTab('report')}>Report</button>
            </div>}
          </div>
          <div id="dr-panel" className="dr-panel" role={live ? 'tabpanel' : undefined} aria-labelledby={live ? `dr-tab-${tab}` : undefined}>
          {tab === 'report' ? <ReportPanel r={project.report} onSeek={seek} /> : tab === 'transcript' ? <div className="dr-captions">
            {!tl ? <p className="dr-hint">Loading the transcript…</p> : !tl.lines.length ? <p className="dr-hint">No words · the video has no transcript</p> : <>
              {capOp && <CaptionStyleRow op={capOp} change={(c) => change(capOp.op_id, c)} />}
              <p className="dr-hint">Select words (drag, Shift+click or Shift+arrows) to cut them or fix their text. Then Update draft. Times are in the draft.</p>
              {sel && <div className="dr-selbar" role="toolbar" aria-label="Selected words">
                <span className="dr-selbar__text">{chosen.length} {chosen.length === 1 ? 'word' : 'words'} · ‘{chosen.map((w) => w.w).join(' ')}’</span>
                <button className="btn btn--sm btn--primary" disabled={cutting} onClick={cut}><Icon.Scissors width={14} height={14} />Cut</button>
                <button className="btn btn--sm" onClick={() => setFix((f) => ({ i: lo, n: (f?.n ?? 0) + 1 }))}><Icon.Pencil width={14} height={14} />Fix text</button>
                <button className="btn btn--sm btn--ghost" aria-label="Clear selection" onClick={() => setSel(null)}><Icon.X width={14} height={14} /></button>
              </div>}
              {!!fixes.length && <div className="dr-aside__row">
                <span className="dr-hint">AI found {fixes.length} possible {fixes.length === 1 ? 'mistake' : 'mistakes'} · highlighted, click one to check</span>
                <button className="btn btn--sm" onClick={() => saveWords(fixes).catch((e: Error) => setSaveError(e.message))}>Accept all ({fixes.length})</button>
              </div>}
              <div role="group" tabIndex={0} aria-label="Transcript · arrows pick a word, Shift+arrows select more, Esc clears" className="dr-words"
                onPointerDown={pickDown} onPointerOver={pickOver} onPointerUp={() => { drag.current = false }} onKeyDown={pickKey}>
                {tl.lines.map((l) => <CaptionLine key={`${l.start}-${l.words?.[0]?.i ?? l.text}`} line={l} onSeek={(t) => seek(t, 'after')} save={saveWords} reject={rejectFix}
                  selected={(i) => i >= lo && i <= hi} fix={fix && l.words?.some((w) => w.i === fix.i) ? fix : undefined} />)}
              </div>
            </>}
          </div> : <>
          {(anims >= animCap || !!dropped.length) && <div className="dr-banner">
            <Icon.Info width={18} height={18} className="dr-banner__icon" />
            <div className="dr-banner__body">
              {anims >= animCap && <span>Kept to {animCap} animations · 2 per minute, too many makes a video look amateur</span>}
              {!!dropped.length && <span>{dropped.length} {dropped.length === 1 ? 'animation' : 'animations'} left out · {[...new Set(dropped.map((d) => d.why))].join(' · ')}</span>}
            </div>
          </div>}
          <div className="dr-aside__tools">
            <label className="dr-check"><input type="checkbox" checked={reviewFirst} onChange={(e) => setReviewFirst(e.target.checked)} />To review first</label>
            <span className="dr-keys" aria-hidden="true"><kbd>J</kbd>/<kbd>K</kbd> next/prev · <kbd>Y</kbd> keep · <kbd>U</kbd> undo</span>
          </div>
          <div ref={listRef} className="dr-aside__list" aria-label="Edits · keys: J next, K previous, Y keep, U undo" role="region">
            {list.map((r) => {
              const card = (e: Edit) => <EditCard key={e.id} edit={e} decision={dec[e.id]} cur={cur === e.id} onDecide={(v) => decide(e.id, v)}
                onChange={live ? undefined : () => ask(e.title)} onFocus={() => setCur(e.id)} jump={jumpTo(e)}
                editor={live && editable(e.op) ? <OpEdit op={e.op} label={e.title} change={(c) => change(e.id, c)} onPlay={seek} /> : undefined} />
              if (!('key' in r)) return r.sub ? <div key={r.edit.id} className="dr-family">{card(r.edit)}<div className="dr-sub">{r.sub.map(card)}</div></div> : card(r.edit)
              const k = 'g:' + r.key
              return <GroupRow key={k} g={r} dec={dec} open={open.has(r.key)} cur={cur === k} onToggle={() => toggleGroup(r.key)}
                onDecide={(v) => decideGroup(r, v)} onFocus={() => setCur(k)} jump={jumpTo(r.edits[0])}>{r.edits.map(card)}</GroupRow>
            })}
          </div>
          </>}
          </div>
        </aside>
      </main>
    </div>
  )
}
