import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { Icon, Logo } from '../ui'
import { useStore } from '../store'
import { editWords, getProject, getTimeline, mmss, projectPatch, rejectWordFix, startRender, waitRender, type ApiOp, type ApiProject, type OpChange } from '../api'
import { buildTracks, ticks, toOut, type ApiTimeline, type Clip, type Kind } from '../timeline'
import { CaptionLine, OpEdit, editable } from './EditForms'
import { isEdited } from '../edits'
import './Editor.css'

const FPS = 25
const MENUS = ['File', 'Edit', 'Clip', 'Sequence', 'AI', 'Window', 'Help']
const LEFT_TABS = [['media', 'Media'], ['anim', 'Animations'], ['sfx', 'Sound FX'], ['apps', 'Apps']] as const
const RIGHT_TABS = [['chat', 'AI assistant'], ['props', 'Properties']] as const
const SFX = [['Whoosh', '3 spots found'], ['Pop', 'on titles'], ['Keyboard click', 'code scenes'], ['Rise', 'before reveal'], ['Soft impact', ''], ['Notification', '']]
const APPS = [
  ['S', 'Stock footage', 'B-roll matched to what you say', 'Open'],
  ['M', 'Music library', 'Tracks that fit the mood', 'Open'],
  ['B', 'Brand kit', 'Your fonts, colors and intro', 'Connect'],
  ['T', 'Translate', 'Captions and dubbing', 'Connect'],
  ['P', 'Thumbnail maker', 'From your best frame', 'Open'],
  ['R', 'Social publisher', 'Post to your channels', 'Connect'],
]
const EXAMPLE_CHAT = [
  { ai: false, text: 'Cut all the silences and add captions in my brand colors' },
  { ai: true, text: 'Done · removed long pauses and added captions on track T1 in your brand blue.' },
]

const pad = (n: number) => String(n).padStart(2, '0')
/** seconds → HH:MM:SS:FF */
function tc(sec: number) {
  const f = Math.round(sec * FPS)
  return `${pad(Math.floor(f / FPS / 3600))}:${pad(Math.floor(f / FPS / 60) % 60)}:${pad(Math.floor(f / FPS) % 60)}:${pad(f % FPS)}`
}
const stateOf = (o: ApiOp) => (o.decision === 'keep' ? 'Kept' : o.decision === 'undo' ? 'Undone' : o.mode === 'auto' ? 'Applied' : 'To review')

export default function Editor() {
  const { project } = useStore()
  if (!project.projectId) return (
    <div className="ed ed-empty">
      <Logo small />
      <p className="ed-muted">The timeline shows a real project. Upload a video first.</p>
      <Link to="/" className="btn btn--primary">Upload a video</Link>
    </div>
  )
  return <LiveEditor id={project.projectId} />
}

function LiveEditor({ id }: { id: string }) {
  const { project, setProject, decide: save, change: storeChange } = useStore()
  const [saveError, setSaveError] = useState('')
  const [left, setLeft] = useState<string>('anim')
  const [right, setRight] = useState<string>('props')
  const [proj, setProj] = useState<ApiProject>()
  const [tl, setTl] = useState<ApiTimeline>()
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [sel, setSel] = useState('')
  const [dirty, setDirty] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [renderPct, setRenderPct] = useState(0)
  const [renderError, setRenderError] = useState('')
  const vid = useRef<HTMLVideoElement>(null)

  const load = () => Promise.all([getProject(id), getTimeline(id)]).then(([p, t]) => { setProj(p); setTl(t) })
  useEffect(() => { load().catch((e) => setError(e.message)) }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  // playhead follows the video, smoothly while playing
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = () => { setTime(vid.current?.currentTime ?? 0); raf = requestAnimationFrame(tick) }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [playing])

  if (error) return <div className="ed ed-empty"><p className="ed-muted">Cannot load the timeline · {error}</p><Link to="/draft" className="btn">Back to the draft</Link></div>
  if (!proj || !tl) return <div className="ed ed-empty"><p className="ed-muted">Loading the timeline…</p></div>

  const dec = project.decisions
  const ops = proj.ops.map((o) => ({ ...o, decision: dec[o.op_id] ?? null }))
  const tracks = buildTracks(ops, tl)
  const length = tl.duration || 1
  // the timeline is built from the decisions now; if they differ from the rendered draft, say so
  const stale = dirty || (project.draft?.duration != null && Math.abs(project.draft.duration - tl.duration) > 0.1)

  const seek = (t: number) => {
    const x = Math.min(length, Math.max(0, t))
    if (vid.current) vid.current.currentTime = x
    setTime(x)
  }
  const seekAt = (e: MouseEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return
    const r = e.currentTarget.getBoundingClientRect()
    seek(((e.clientX - r.left) / r.width) * length)
  }
  const pick = (c: Clip) => { setSel(c.id); setRight('props'); seek(c.start) }
  const toggle = () => { const v = vid.current; if (v) v.paused ? void v.play() : v.pause() }
  const decide = (opId: string, v: 'keep' | 'undo') => {
    setSaveError('')
    save([opId], dec[opId] === v ? undefined : v).then(() => setDirty(true), (e: Error) => setSaveError(e.message))
  }
  // user change of an op or caption words: saved, the timeline reloads, the draft is stale until Update draft
  const change = async (opId: string, c: OpChange) => {
    setSaveError('')
    await storeChange(opId, c)
    await load()
    setDirty(true)
  }
  const saveWords = async (edits: { i: number; w: string }[]) => {
    await editWords(id, edits)
    await load()
    setDirty(true)
  }
  const rerender = async () => {
    setRendering(true)
    setRenderPct(0)
    setRenderError('')
    try {
      await startRender(id, 'draft')
      const p = await waitRender(id, 'draft', setRenderPct)
      setProject(projectPatch(p))
      if (p.renders?.draft?.state === 'failed') throw new Error(p.renders.draft.error ?? 'Render failed')
      await load()
      setDirty(false)
    } catch (e) {
      setRenderError((e as Error).message)
    } finally {
      setRendering(false)
    }
  }

  const selTrack = tracks.find((t) => t.clips.some((c) => c.id === sel))
  const selClip = selTrack?.clips.find((c) => c.id === sel)
  const selOp = ops.find((o) => o.op_id === selClip?.opId)
  const selLine = selTrack?.kind === 'cap' ? tl.lines[Number(sel.slice(4))] : undefined // caption clip ids are line<i>
  const anims = tracks.find((t) => t.kind === 'anim')!.clips

  return (
    <div className="ed">
      <header className="ed-header">
        <div className="ed-header__left">
          <Logo small />
          <nav aria-label="Menu" className="ed-menu">{MENUS.map((m) => <button key={m} className="ed-menu__btn">{m}</button>)}</nav>
        </div>
        <div className="ed-header__title">{project.title} <span className="ed-subtle">· saved</span></div>
        <div className="ed-header__right">
          <Link to="/draft" className="ed-promode"><span aria-hidden="true" className="ed-switch"><span /></span>Pro mode · back to simple</Link>
          <Link to="/export" className="btn btn--sm btn--primary"><Icon.Download width={14} height={14} strokeWidth={2.4} />Export</Link>
        </div>
      </header>

      <div className="ed-panels">
        <section aria-label="Library" className="ed-panel ed-panel--left">
          <div role="tablist" className="ed-tabs">
            {LEFT_TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={left === id} className={'ed-tab' + (left === id ? ' is-on' : '')} onClick={() => setLeft(id)}>{label}</button>)}
          </div>
          <div className="ed-panel__body">
            {left === 'media' && [
              [proj.filename, `Original · ${project.rawDuration}${proj.meta ? ` · ${proj.meta.width}×${proj.meta.height}` : ''} · never changed`, 'linear-gradient(135deg,#0065E0,#6BA1FF)'],
              [`Draft ${project.draft?.version ?? 1}`, `Edited · ${mmss(tl.duration)}`, 'linear-gradient(135deg,#102B6E,#3F9CFB)'],
              ['Transcript', tl.lines.length ? `${tl.lines.length} caption lines` : 'No transcript · speech step skipped', 'rgba(63,156,251,0.16)'],
            ].map(([name, meta, bg]) => (
              <div key={name} className="ed-media">
                <div aria-hidden="true" className="ed-media__thumb" style={{ background: bg }} />
                <div className="ed-media__text"><span className="ed-media__name">{name}</span><span className="ed-subtle ed-12">{meta}</span></div>
              </div>
            ))}
            {left === 'anim' && <>
              <p className="ed-hint">{anims.length ? 'AI fitted these to the words spoken there · click one to review it' : 'No animations in this video yet'}</p>
              {anims.map((c) => (
                <button key={c.id} className={'ed-anim' + (c.off ? ' is-off' : '')} onClick={() => pick(c)}>
                  <div className="ed-anim__row"><span className="ed-600">{c.label}</span><span className="mono ed-subtle ed-11">{mmss(c.start)}</span></div>
                  <span className="ed-word">{stateOf(ops.find((o) => o.op_id === c.opId)!)}</span>
                </button>
              ))}
            </>}
            {left === 'sfx' && <>
              <p className="ed-hint">Examples · sound effects are not built yet</p>
              {SFX.map(([name, hint]) => (
                <div key={name} className="ed-sfx">
                  <button aria-label="Preview sound" className="ed-sfx__play"><Icon.Play width={12} height={12} /></button>
                  <span className="ed-sfx__name">{name}</span>
                  <span className="ed-sfx__hint">{hint}</span>
                </div>
              ))}
            </>}
            {left === 'apps' && <>
              <p className="ed-hint">Examples · apps are not built yet</p>
              <div className="ed-apps">
                {APPS.map(([letter, name, text, cta]) => (
                  <div key={name} className="ed-app">
                    <div aria-hidden="true" className="ed-app__letter">{letter}</div>
                    <span className="ed-app__name">{name}</span>
                    <span className="ed-app__text">{text}</span>
                    <button className="ed-app__cta">{cta}</button>
                  </div>
                ))}
              </div>
            </>}
          </div>
        </section>

        <section aria-label="Program monitor" className="ed-panel ed-monitor">
          <div className="ed-monitor__top">
            <span className="ed-600 ed-muted">Program · Draft {project.draft?.version ?? 1}</span>
          </div>
          <div className="ed-stage">
            <div className="ed-frame ed-frame--16x9">
              <video ref={vid} className="ed-frame__video" src={project.previewUrl} preload="metadata" onClick={toggle}
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={(e) => setTime(e.currentTarget.currentTime)} />
            </div>
          </div>
          <div className="ed-transport">
            <span className="mono ed-tc" data-testid="timecode">{tc(time)}</span>
            <div className="ed-transport__btns">
              <button aria-label="Back 5 seconds" className="ed-skip" onClick={() => seek(time - 5)}><Icon.SkipBack /></button>
              <button aria-label={playing ? 'Pause' : 'Play'} className="ed-play" onClick={toggle}>{playing ? <Icon.Pause /> : <Icon.Play />}</button>
              <button aria-label="Forward 5 seconds" className="ed-skip" onClick={() => seek(time + 5)}><Icon.SkipFwd /></button>
            </div>
            <span className="mono ed-subtle">{tc(length).slice(3)}</span>
          </div>
        </section>

        <section aria-label="Assistant" className="ed-panel ed-panel--right">
          <div role="tablist" className="ed-tabs">
            {RIGHT_TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={right === id} className={'ed-tab' + (right === id ? ' is-on' : '')} onClick={() => setRight(id)}>{label}</button>)}
          </div>
          {right === 'chat' ? <>
            <div className="ed-chat">
              <p className="ed-hint">Example · chat editing is not built yet. Use Keep / Undo on each edit.</p>
              {EXAMPLE_CHAT.map((c, i) => <div key={i} className={'ed-msg' + (c.ai ? ' ed-msg--ai' : '')}><span className="ed-msg__text">{c.text}</span></div>)}
            </div>
            <div className="ed-ask">
              <div className="ed-ask__row">
                <label htmlFor="ask" className="ed-sr">Ask AI to edit</label>
                <input id="ask" className="ed-ask__input" placeholder="chat editing comes later…" disabled />
              </div>
            </div>
          </> : (
            <div className="ed-props">
              <div className="ed-props__sel">
                <span className="ed-subtle ed-12">Selected clip</span>
                <span className="ed-props__name">{selClip?.label ?? 'Click a clip on the timeline'}</span>
                <span className="ed-accent-light ed-12">{selTrack && selClip ? `${selTrack.id} · ${selTrack.name} · ${mmss(selClip.start)}–${mmss(selClip.end)}` : ''}</span>
              </div>
              {selOp && <div className="ed-prop" aria-label="Selected edit">
                <div className="ed-prop__row"><span className="ed-muted">Why</span><span className="ed-12">{isEdited(selOp) ? 'Edited · ' : ''}{stateOf(selOp)}</span></div>
                <span>{selOp.why}</span>
                <span className="ed-subtle ed-12">
                  {selOp.mode === 'auto' ? 'Applied automatically' : 'Suggested, keep it to apply'} · {Math.round(selOp.confidence * 100)}% sure · source {mmss(selOp.start)}–{mmss(selOp.end)}
                </span>
                <div className="ed-chips">
                  <button aria-pressed={selOp.decision === 'keep'} className={'btn btn--sm' + (selOp.decision === 'keep' ? ' btn--primary' : '')} onClick={() => decide(selOp.op_id, 'keep')}><Icon.Check width={14} height={14} strokeWidth={2.4} />Keep</button>
                  <button aria-pressed={selOp.decision === 'undo'} className={'btn btn--sm' + (selOp.decision === 'undo' ? ' btn--primary' : '')} onClick={() => decide(selOp.op_id, 'undo')}><Icon.X width={14} height={14} strokeWidth={2.4} />Undo</button>
                  {editable(selOp) && <OpEdit key={selOp.op_id} op={selOp} label={selClip?.label ?? selOp.why} change={(c) => change(selOp.op_id, c)}
                    onPlay={(t) => seek(toOut(tl.segs, t, tl.duration))} />}
                </div>
              </div>}
              {selLine && <div className="ed-prop" aria-label="Selected caption line">
                <span className="ed-muted">Caption line</span>
                <CaptionLine key={sel} line={selLine} onSeek={seek} save={saveWords} reject={async (i) => { await rejectWordFix(id, i); await load() }} />
              </div>}
            </div>
          )}
        </section>
      </div>

      <section aria-label="Timeline" className="ed-timeline">
        <div className="ed-timeline__bar">
          <span className="ed-subtle ed-12">Click a clip to select it and jump there · faded clips are not in the video</span>
          <div className="ed-tools">
            <span className="ed-subtle ed-12">{saveError ? <span className="error" role="alert">{saveError}</span> : rendering ? `Rendering the new draft… ${renderPct}%` : renderError ? `Render failed · ${renderError}` : stale ? 'Your changes are not in the video yet' : `Draft ${project.draft?.version ?? 1} · ${mmss(tl.duration)}`}</span>
            <button className="btn btn--sm btn--primary" disabled={!stale || rendering} onClick={rerender}>{rendering ? `Rendering… ${renderPct}%` : 'Update draft'}</button>
          </div>
        </div>
        <div className="ed-timeline__scroll">
          <div className="ed-timeline__inner">
            <div className="ed-ruler">
              <div className="ed-gutter" />
              <div className="ed-ruler__marks mono" onClick={seekAt}>{ticks(length).map((t) => <span key={t} style={{ left: (t / length) * 100 + '%' }}>{mmss(t)}</span>)}</div>
            </div>
            {tracks.map((t) => (
              <div key={t.id} className="ed-track">
                <div className="ed-gutter ed-track__name"><span className="mono ed-track__id">{t.id}</span><span className="ed-600 ed-12">{t.name}</span></div>
                <div className="ed-lane" onClick={seekAt}>
                  {t.clips.map((c) => <ClipBtn key={c.id} clip={c} kind={t.kind} length={length} on={sel === c.id} onPick={() => pick(c)} />)}
                </div>
              </div>
            ))}
            <div aria-hidden="true" className="ed-playhead" style={{ '--frac': Math.min(1, time / length) } as React.CSSProperties} />
          </div>
        </div>
      </section>
    </div>
  )
}

function ClipBtn({ clip, kind, length, on, onPick }: { clip: Clip; kind: Kind; length: number; on: boolean; onPick: () => void }) {
  return (
    <button aria-label={clip.label} aria-pressed={on} className={`ed-clip ed-clip--${kind}${on ? ' is-on' : ''}${clip.off ? ' is-off' : ''}`}
      style={{ left: `min(${(clip.start / length) * 100}%, 100% - 6px)`, width: ((clip.end - clip.start) / length) * 100 + '%' }} onClick={onPick}>
      <span>{clip.label}</span>
    </button>
  )
}
