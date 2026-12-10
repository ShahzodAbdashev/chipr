import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useStore } from '../store'
import { deleteProject, exportSize, fileStem, media, startRender, waitRender } from '../api'
import { Icon } from '../ui'
import './Export.css'

const GROUPS = {
  format: ['MP4 · H.264', 'MOV · ProRes', 'WEBM', 'GIF'],
  res: ['720p', '1080p', '4K'],
  ratio: ['16:9', '9:16', '1:1'],
  captions: ['Burn in', 'Separate file', 'None'],
} as const
const TITLES = { format: 'Format', res: 'Resolution', ratio: 'Aspect ratio', captions: 'Captions' }
const EXTRAS = { srt: 'Captions file · .srt', txt: 'Transcript · .txt', thumb: 'Thumbnail from best frame', proj: 'Project file for later edits' }
// what the file really is: whole video, captions burned in (+ .srt), never upscaled (#14)
const TARGETS = [
  ['yt', 'YouTube', (size: string) => `Original framing · ${size} · captions burned in + .srt`],
  ['reels', 'Reels / Shorts', (size: string) => `9:16 · ${size} · whole video, cropped around your face · captions burned in`],
] as const
const FRAME = { '16:9': 'wide', '9:16': 'tall', '1:1': 'square' }

type Key = keyof typeof GROUPS

function Pills({ k, value, onPick }: { k: Key; value: string; onPick: (v: string) => void }) {
  return (
    <div className="ex-group">
      <span className="ex-label">{TITLES[k]}</span>
      <div className="ex-pills">
        {GROUPS[k].map((o) => (
          <button key={o} className={'ex-pill' + (o === value ? ' ex-pill--on' : '')} onClick={() => onPick(o)}>{o}</button>
        ))}
      </div>
    </div>
  )
}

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
  // Draft's "Make Reels version" opens this with ?target=reels; otherwise the AI's suggestion
  const tall = (useSearchParams()[0].get('target') ?? fmt?.main) === 'reels'
  const [s, setS] = useState({
    target: (tall ? 'reels' : 'yt') as 'yt' | 'reels', custom: false,
    format: 'MP4 · H.264', res: '1080p', ratio: (tall ? '9:16' : '16:9') as keyof typeof FRAME, captions: 'Burn in',
    extras: { srt: true, txt: false, thumb: true, proj: false } as Record<string, boolean>,
    fname: fileStem(project.title, project.fileName),
  })
  const patch = (p: Partial<typeof s>) => setS((x) => ({ ...x, ...p }))
  const pickTarget = (target: 'yt' | 'reels') =>
    patch(target === 'yt' ? { target, ratio: '16:9', captions: 'Separate file' } : { target, ratio: '9:16', captions: 'Burn in' })

  // render progress: -1 idle, 0..99 running, 100 done (real from the server; a demo timer on mock data)
  const [pct, setPct] = useState(-1)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const timer = useRef(0)
  useEffect(() => () => clearInterval(timer.current), [])
  const id = project.projectId
  const which = s.ratio === '9:16' ? 'export_916' : 'export'
  const startExport = async () => {
    setError('')
    if (id) {
      // real export: full quality from the original file, with every kept edit; 9:16 crops around the face
      setPct(0)
      try {
        await startRender(id, which)
        const r = (await waitRender(id, which, (p) => setPct(Math.min(99, p)))).renders?.[which]
        if (r?.state === 'failed') throw new Error(r.error ?? 'Export failed')
        setVersion(r?.version ?? 1)
        setPct(100)
      } catch (e) {
        setError((e as Error).message)
        setPct(-1)
      }
      return
    }
    setPct(0)
    timer.current = window.setInterval(() => setPct((p) => {
      if (p + 2 >= 100) clearInterval(timer.current)
      return Math.min(100, p + 2)
    }), 60)
  }
  const exporting = pct >= 0 && pct < 100
  const ext = id ? 'mp4' : s.format.split(' ')[0].toLowerCase()
  const sizeOf = (t: boolean) => (project.size ? exportSize(project.size, t).join('×') : t ? 'up to 1080×1920' : 'up to 1080p')
  // a real project makes one kind of file: these are the only true numbers to show
  const spec = id ? `MP4 · ${sizeOf(s.ratio === '9:16')} · captions burned in` : `${s.format} · ${s.res} · ${s.ratio}`
  const fname = s.fname.trim() || fileStem(project.title, project.fileName)

  return (
    <div className="ex-root">
      <div className="ex-glow" aria-hidden="true" />
      <header className="ex-header">
        <Link to="/draft" className="ex-back"><Icon.Back />Back to draft</Link>
        <span className="ex-title">{project.title}</span>
        {id && <DeleteVideo id={id} />}
      </header>

      <main className="ex-main">
        <section className="ex-left">
          <h1 className="ex-h1">Export video</h1>
          <div className="ex-preview">
            <div className={'ex-frame ex-frame--' + FRAME[s.ratio]}>
              {/* a real frame of the draft (#61); #t=1 skips a black first frame. 9:16 shows a centre crop */}
              {project.previewUrl
                ? <video className="ex-still" src={`${project.previewUrl}#t=1`} muted playsInline preload="metadata" aria-label="Draft preview" />
                : <div className="ex-aurora" aria-hidden="true" />}
              {!id && <span className="ex-badge">REST API</span>}
            </div>
          </div>
          <p className="ex-note">{s.ratio === '16:9' ? 'Original framing' : id ? 'Each shot is cropped around your face; no face, the centre' : 'AI reframes each shot to keep the speaker and code in view'}</p>
        </section>

        <section className="card ex-card">
          <div className="ex-suggest">
            <span className="ex-eyebrow">AI suggests</span>
            <span className="ex-pick">{fmt?.main === 'reels' ? 'Reels / Shorts · 9:16' : fmt?.main === 'both' ? 'YouTube 16:9 + Reels clips' : fmt?.main || !id ? 'YouTube · 16:9' : 'No suggestion'}</span>
            <span className="ex-why">{fmt?.why || (id ? 'The AI step did not run on this video, so there is no format advice. Pick a target below.' : 'A talking lesson with screen recording reads best wide. Want both? Pick Reels too after this one.')}</span>
          </div>

          <div className="ex-targets">
            {TARGETS.map(([t, name, meta]) => (
              <button key={t} aria-pressed={s.target === t} className={'ex-target' + (s.target === t ? ' ex-target--on' : '')} onClick={() => pickTarget(t)}>
                <span className="ex-target-name">{name}</span>
                <span className="ex-target-meta">{meta(sizeOf(t === 'reels'))}</span>
              </button>
            ))}
          </div>

          <button className="ex-toggle" aria-expanded={s.custom} onClick={() => patch({ custom: !s.custom })}>
            {s.custom ? 'Hide custom settings' : id ? 'Custom settings · file name, captions file' : 'Custom settings · format, size, extras'}
          </button>

          {s.custom && (
            <>
              <div className="ex-group ex-group--tight">
                <label htmlFor="fname" className="ex-label">File name</label>
                <input id="fname" className="ex-input" value={s.fname} onChange={(e) => patch({ fname: e.target.value })} />
              </div>
              {/* demo only: a real project always gets MP4, its own size, burned-in captions (#25) */}
              {!id && (Object.keys(GROUPS) as Key[]).map((k) => (
                <Pills key={k} k={k} value={s[k]} onPick={(v) => patch({ [k]: v } as Partial<typeof s>)} />
              ))}
              <div className="ex-extras">
                <span className="ex-label ex-extras-title">Also export</span>
                {Object.entries(EXTRAS).filter(([k]) => !id || k === 'srt').map(([k, label]) => (
                  <label key={k} className="ex-check">
                    <input type="checkbox" checked={!!s.extras[k]} onChange={() => patch({ extras: { ...s.extras, [k]: !s.extras[k] } })} />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </>
          )}

          <div className="ex-footer">
            {pct === 100 ? (
              <>
                <span className="ex-done"><Icon.Check />{id ? 'Exported' : 'Demo · no file made for'} {fname}.{ext} · {spec}</span>
                <div className="ex-actions">
                  {id && <a href={media(id, `${which}.mp4`, version, fname)} download={`${fname}.mp4`} className="btn btn--ghost ex-btn"><Icon.Download />Download</a>}
                  {id && s.extras.srt && <a href={media(id, `${which}.srt`, version, fname)} download={`${fname}.srt`} className="btn btn--ghost ex-btn">Captions .srt</a>}
                  <button className="ex-again" onClick={() => setPct(-1)}>Export another</button>
                </div>
              </>
            ) : (
              <>
                <span className="ex-summary">{error ? `Export failed · ${error}` : `${spec} · ${project.draftDuration}`}</span>
                <div className="ex-actions">
                  {!id && <button className="btn btn--ghost ex-btn ex-btn--send" disabled title="Not built yet">Send to app</button>}
                  <button className="btn btn--primary btn--glow ex-btn" disabled={exporting} onClick={startExport}>
                    {exporting ? `Exporting… ${pct}%` : s.target === 'yt' ? 'Export for YouTube' : 'Export for Reels'}
                  </button>
                </div>
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  )
}
