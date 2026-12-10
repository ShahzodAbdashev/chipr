import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../store'
import { media, startRender, waitRender } from '../api'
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
const TARGETS = [
  ['yt', 'YouTube', '16:9 · 1080p · captions as a file'],
  ['reels', 'Reels / Shorts', '9:16 · 1080p · captions burned in · under 60 s highlights'],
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

export default function Export() {
  const { project } = useStore()
  const [s, setS] = useState({
    target: 'yt' as 'yt' | 'reels', custom: false,
    format: 'MP4 · H.264', res: '1080p', ratio: '16:9' as keyof typeof FRAME, captions: 'Burn in',
    extras: { srt: true, txt: false, thumb: true, proj: false } as Record<string, boolean>,
    fname: project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  })
  const patch = (p: Partial<typeof s>) => setS((x) => ({ ...x, ...p }))
  const pickTarget = (target: 'yt' | 'reels') =>
    patch(target === 'yt' ? { target, ratio: '16:9', captions: 'Separate file' } : { target, ratio: '9:16', captions: 'Burn in' })

  // fake render: -1 idle, 0..99 running, 100 done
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
      timer.current = window.setInterval(() => setPct((p) => Math.min(95, p + 1)), 400)
      try {
        await startRender(id, which)
        const r = (await waitRender(id, which)).renders?.[which]
        if (r?.state === 'failed') throw new Error(r.error ?? 'Export failed')
        setVersion(r?.version ?? 1)
        setPct(100)
      } catch (e) {
        setError((e as Error).message)
        setPct(-1)
      } finally {
        clearInterval(timer.current)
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
  const fmt = project.report?.format
  const ext = s.format.split(' ')[0].toLowerCase()

  return (
    <div className="ex-root">
      <div className="ex-glow" aria-hidden="true" />
      <header className="ex-header">
        <Link to="/draft" className="ex-back"><Icon.Back />Back to draft</Link>
        <span className="ex-title">{project.title}</span>
      </header>

      <main className="ex-main">
        <section className="ex-left">
          <h1 className="ex-h1">Export video</h1>
          <div className="ex-preview">
            <div className={'ex-frame ex-frame--' + FRAME[s.ratio]}>
              <div className="ex-aurora" aria-hidden="true" />
              <span className="ex-badge">REST API</span>
            </div>
          </div>
          <p className="ex-note">{s.ratio === '16:9' ? 'Original framing' : id && s.ratio === '1:1' ? '1:1 is not built yet' : id ? 'Each shot is cropped around your face; no face, the centre' : 'AI reframes each shot to keep the speaker and code in view'}</p>
        </section>

        <section className="card ex-card">
          <div className="ex-suggest">
            <span className="ex-eyebrow">AI suggests</span>
            <span className="ex-pick">{fmt?.main === 'reels' ? 'Reels / Shorts · 9:16' : fmt?.main === 'both' ? 'YouTube 16:9 + Reels clips' : 'YouTube · 16:9 · 1080p'}</span>
            <span className="ex-why">{fmt?.why || 'A talking lesson with screen recording reads best wide. Want both? Pick Reels too after this one.'}</span>
          </div>

          <div className="ex-targets">
            {TARGETS.map(([id, name, meta]) => (
              <button key={id} className={'ex-target' + (s.target === id ? ' ex-target--on' : '')} onClick={() => pickTarget(id)}>
                <span className="ex-target-name">{name}</span>
                <span className="ex-target-meta">{meta}</span>
              </button>
            ))}
          </div>

          <button className="ex-toggle" aria-expanded={s.custom} onClick={() => patch({ custom: !s.custom })}>
            {s.custom ? 'Hide custom settings' : 'Custom settings · format, size, extras'}
          </button>

          {s.custom && (
            <>
              <div className="ex-group ex-group--tight">
                <label htmlFor="fname" className="ex-label">File name</label>
                <input id="fname" className="ex-input" value={s.fname} onChange={(e) => patch({ fname: e.target.value })} />
              </div>
              {(Object.keys(GROUPS) as Key[]).map((k) => (
                <Pills key={k} k={k} value={s[k]} onPick={(v) => patch({ [k]: v } as Partial<typeof s>)} />
              ))}
              <div className="ex-extras">
                <span className="ex-label ex-extras-title">Also export</span>
                {Object.entries(EXTRAS).map(([k, label]) => (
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
                <span className="ex-done"><Icon.Check />Exported {s.fname}.{ext} · {s.res} · {s.ratio}</span>
                <div className="ex-actions">
                  <a href={id ? media(id, `${which}.mp4`, version) : '#'} download={`${s.fname}.mp4`} className="btn btn--ghost ex-btn"><Icon.Download />Download</a>
                  {id && s.extras.srt && <a href={media(id, `${which}.srt`, version)} download={`${s.fname}.srt`} className="btn btn--ghost ex-btn">Captions .srt</a>}
                  <button className="ex-again" onClick={() => setPct(-1)}>Export another</button>
                </div>
              </>
            ) : (
              <>
                <span className="ex-summary">{error ? `Export failed · ${error}` : `${s.format} · ${s.res} · ${s.ratio} · ${project.draftDuration}`}</span>
                <div className="ex-actions">
                  <button className="btn btn--ghost ex-btn ex-btn--send">Send to app</button>
                  <button className="btn btn--primary btn--glow ex-btn" disabled={exporting || (!!id && s.ratio === '1:1')} onClick={startExport}>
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
