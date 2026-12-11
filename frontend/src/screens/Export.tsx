import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useStore } from '../store'
import { deleteProject, exportSize, fileStem, getProject, media, mmss, startRender, waitRender, type RenderState } from '../api'
import { Icon } from '../ui'
import './Export.css'

type Which = 'export' | 'export_916'
type Card = { state: 'idle' | 'rendering' | 'ready' | 'failed'; pct?: number; version?: number; error?: string }
// what each file really is: whole video, captions burned in (+ .srt), never upscaled (#14)
const CARDS = [
  { which: 'export', main: 'youtube', name: 'YouTube · 16:9', frame: 'wide', meta: (size: string) => `Original framing · ${size} · captions burned in` },
  { which: 'export_916', main: 'reels', name: 'Reels / Shorts · 9:16', frame: 'tall', meta: (size: string) => `${size} · cropped around your face · captions burned in` },
] as const

// Delete my video, with an inline confirm step (no browser dialog).
function DeleteVideo({ id }: { id: string }) {
  const nav = useNavigate()
  const [step, setStep] = useState<'idle' | 'confirm' | 'busy'>('idle')
  const [error, setError] = useState('')
  const del = async () => {
    setStep('busy')
    try {
      await deleteProject(id)
      nav('/', { replace: true, state: { notice: 'Your video and every edited copy were deleted from our server.' } })
    } catch (e) {
      setError((e as Error).message)
      setStep('confirm')
    }
  }
  if (step === 'idle') return <button className="ex-delete" onClick={() => setStep('confirm')}>Delete video</button>
  return (
    <span className="ex-delete-confirm" role="group" aria-label="Confirm delete">
      <span>{error || 'Delete the upload and every render from our server? This cannot be undone.'}</span>
      <button className="ex-delete ex-delete--yes" disabled={step === 'busy'} onClick={del}>{step === 'busy' ? 'Deleting…' : 'Delete'}</button>
      <button className="ex-delete" disabled={step === 'busy'} onClick={() => { setStep('idle'); setError('') }}>Cancel</button>
    </span>
  )
}

export default function Export() {
  const { project } = useStore()
  const fmt = project.report?.format
  // planner.py: format.main is youtube | reels | both; anything else (or no AI step) marks no card
  const recommended = (main: string) => fmt?.main === main || fmt?.main === 'both'
  // Draft's "Make Reels version" opens this with ?target=reels: focus that card's button
  const target = useSearchParams()[0].get('target')
  const id = project.projectId
  const [fname, setFname] = useState(fileStem(project.title, project.fileName))
  const stem = fname.trim() || fileStem(project.title, project.fileName)
  const [cards, setCards] = useState<Record<Which, Card>>({ export: { state: 'idle' }, export_916: { state: 'idle' } })
  const set = (which: Which, c: Card) => setCards((x) => ({ ...x, [which]: c }))
  const [clip, setClip] = useState<{ start: number; end: number } | null>(null)
  const timers = useRef<number[]>([])
  useEffect(() => () => timers.current.forEach(clearInterval), [])

  const run = async (which: Which, start: boolean) => {
    if (!id) { // demo: a timer, no file
      set(which, { state: 'rendering', pct: 0 })
      let pct = 0
      const t = window.setInterval(() => {
        pct = Math.min(100, pct + 4)
        set(which, pct === 100 ? { state: 'ready' } : { state: 'rendering', pct })
        if (pct === 100) clearInterval(t)
      }, 60)
      timers.current.push(t)
      return
    }
    // real export: full quality from the original file, with every kept edit; 9:16 crops around the face
    set(which, { state: 'rendering', pct: 0 })
    try {
      if (start) await startRender(id, which)
      const r = (await waitRender(id, which, (pct) => set(which, { state: 'rendering', pct: Math.min(99, pct) }))).renders?.[which]
      if (r?.state === 'failed') throw new Error(r.error ?? 'The export failed.')
      set(which, { state: 'ready', version: r?.version ?? 1 })
    } catch (e) {
      set(which, { state: 'failed', error: (e as Error).message })
    }
  }

  // an export made earlier (or still running after a reload) shows as it is on the server
  useEffect(() => {
    if (!id) return
    getProject(id).then((p) => {
      for (const which of ['export', 'export_916'] as const) {
        const r: RenderState | undefined = p.renders?.[which]
        if (r?.state === 'ready') set(which, { state: 'ready', version: r.version })
        else if (r?.state === 'failed') set(which, { state: 'failed', error: r.error })
        else if (r) void run(which, false)
      }
    }, () => {})
  }, [id])

  const sizeOf = (tall: boolean) => (project.size ? exportSize(project.size, tall).join('×') : tall ? 'up to 1080×1920' : 'up to 1080p')
  const fileOf = (which: Which) => (which === 'export' ? stem : `${stem}-reels`)
  // the primary (blue) action is the recommended card's, else 16:9
  const primary: Which = !recommended('youtube') && recommended('reels') ? 'export_916' : 'export'
  const srtFrom = (['export', 'export_916'] as const).find((w) => cards[w].state === 'ready')
  const clips = fmt?.clips ?? []

  return (
    <div className="ex-root">
      <div className="ex-glow" aria-hidden="true" />
      <header className="ex-header">
        <Link to="/draft" className="ex-back"><Icon.Back />Back to draft</Link>
        <span className="ex-title">{project.title}</span>
        {id && <DeleteVideo id={id} />}
      </header>

      <main className="ex-main">
        <h1 className="ex-h1">Export</h1>
        <p className="ex-lead">{recommended('youtube') || recommended('reels') ? 'The AI marked the format that fits this video.' : id ? 'No format advice for this video. Pick a format.' : 'Demo · no file is made.'}</p>

        <div className="ex-cards">
          {CARDS.map(({ which, main, name, frame, meta }) => {
            const c = cards[which]
            const rec = recommended(main)
            return (
              <section key={which} className={'card ex-fcard' + (rec ? ' ex-fcard--rec' : '')} aria-label={name}>
                <div className="ex-fhead">
                  <h2 className="ex-fname">{name}</h2>
                  {rec && <span className="tag ex-rec">Recommended</span>}
                </div>
                <div className={'ex-frame ex-frame--' + frame}>
                  {/* a real frame of the draft (#61); #t=1 skips a black first frame. 9:16 shows a centre crop */}
                  {project.previewUrl
                    ? <video className="ex-still" src={`${project.previewUrl}#t=1`} muted playsInline preload="metadata" aria-label={`${name} preview`} />
                    : <div className="ex-aurora" aria-hidden="true" />}
                </div>
                <p className="ex-meta">{meta(sizeOf(which === 'export_916'))}</p>
                {rec && fmt?.why && <p className="ex-why">{fmt.why}</p>}
                <div className="ex-state" aria-live="polite">
                  {c.state === 'rendering' && (
                    <>
                      <div className="ex-bar" role="progressbar" aria-label={`${name} export`} aria-valuenow={c.pct ?? 0} aria-valuemin={0} aria-valuemax={100}>
                        <span style={{ width: `${c.pct ?? 0}%` }} />
                      </div>
                      <span className="ex-status">Exporting… {c.pct ?? 0}%</span>
                    </>
                  )}
                  {c.state === 'ready' && <span className="ex-done"><Icon.Check />{id ? 'Ready' : 'Demo · no file made'}</span>}
                  {c.state === 'failed' && <span className="ex-fail" role="alert">{c.error || 'The export failed.'}</span>}
                </div>
                <div className="ex-actions">
                  {c.state === 'ready' && id && (
                    <a href={media(id, `${which}.mp4`, c.version, fileOf(which))} download={`${fileOf(which)}.mp4`} className="btn btn--primary ex-btn">
                      <Icon.Download />Download
                    </a>
                  )}
                  {(c.state === 'idle' || c.state === 'rendering') && (
                    <button className={'btn ex-btn ' + (which === primary ? 'btn--primary btn--glow' : 'btn--ghost')} disabled={c.state === 'rendering'}
                      autoFocus={target === 'reels' && which === 'export_916'} onClick={() => run(which, true)}>
                      {c.state === 'rendering' ? 'Exporting…' : `Export ${which === 'export' ? '16:9' : '9:16'}`}
                    </button>
                  )}
                  {c.state === 'failed' && <button className="btn btn--ghost ex-btn" onClick={() => run(which, true)}>Try again</button>}
                  {c.state === 'ready' && <button className="ex-again" onClick={() => run(which, true)}>Export again</button>}
                </div>
              </section>
            )
          })}

          <section className="card ex-fcard" aria-label="Captions · .srt">
            <div className="ex-fhead"><h2 className="ex-fname">Captions · .srt</h2></div>
            <div className="ex-frame ex-frame--srt" aria-hidden="true"><span>00:00:01,200 → 00:00:03,800</span><span>Captions file for YouTube and other players</span></div>
            <p className="ex-meta">The words of the exported video, timed to it. Comes with each video export.</p>
            <div className="ex-actions">
              {srtFrom && id
                ? <a href={media(id, `${srtFrom}.srt`, cards[srtFrom].version, fileOf(srtFrom))} download={`${fileOf(srtFrom)}.srt`} className="btn btn--ghost ex-btn"><Icon.Download />Download .srt</a>
                : <span className="ex-status">Export a video first</span>}
            </div>
          </section>
        </div>

        <div className="ex-file">
          <label htmlFor="fname" className="ex-label">File name</label>
          <input id="fname" className="input ex-input" value={fname} onChange={(e) => setFname(e.target.value)} />
        </div>

        {clips.length > 0 && (
          <section className="ex-clips" aria-label="Suggested short clips">
            <h2 className="ex-fname">Suggested short clips</h2>
            <p className="ex-status">Clip export is not built yet. Play a clip to see what the AI picked.</p>
            <ul>
              {clips.map((c) => (
                <li key={c.start}>
                  <button className="ex-clip" aria-pressed={clip?.start === c.start} onClick={() => setClip(c)}>
                    <span className="ex-clip-at">{mmss(c.start)}–{mmss(c.end)}</span>{c.why}
                  </button>
                </li>
              ))}
            </ul>
            {/* times are in the original video: play the upload's light copy there */}
            {clip && project.originalUrl && (
              <video key={clip.start} className="ex-clip-player" src={`${project.originalUrl}#t=${clip.start},${clip.end}`} controls autoPlay playsInline aria-label="Clip preview" />
            )}
          </section>
        )}

        <Link to="/" className="ex-new">Make another video</Link>
      </main>
    </div>
  )
}
