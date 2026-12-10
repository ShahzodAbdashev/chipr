import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { defaultProject, uploadedProject, useStore } from '../store'
import { uploadVideo } from '../api'
import { Logo, Icon } from '../ui'
import './Upload.css'

const STEPS = [
  { n: '01', title: 'Upload raw video', text: 'Any length, straight from the camera or screen recorder.' },
  { n: '02', title: 'Watch the AI work', text: 'Every step it takes shows up live, with the reason.' },
  { n: '03', title: 'Review the draft', text: 'Keep or undo each edit · every one says why.' },
  { n: '04', title: 'Export in one click', text: 'AI suggests YouTube or Reels format from your content.' },
]

const PERKS = [
  'No settings to pick · AI chooses size and format',
  'Sound is cleaned and leveled for you',
  'Your original file is never changed',
]

export default function Upload() {
  const navigate = useNavigate()
  const { resetProject } = useStore()
  const fileRef = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)

  const [pct, setPct] = useState<number | null>(null)
  // a reload or link to an unknown project lands here with a notice
  const [error, setError] = useState<string>((useLocation().state as { notice?: string } | null)?.notice ?? '')

  const send = async (file: File) => {
    if (pct !== null) return
    setError('')
    setPct(0)
    try {
      const p = await uploadVideo(file, setPct)
      resetProject(uploadedProject(file.name, p.id))
      navigate('/analyzing')
    } catch (e) {
      setError((e as Error).message)
      setPct(null)
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrag(false)
    const f = e.dataTransfer.files[0]
    if (f) void send(f)
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click() }
  }

  return (
    <div className="up-page">
      <div className="up-glow" aria-hidden="true" />

      <header className="up-header">
        <div className="up-brand"><Logo /><span>AI Studio</span></div>
      </header>

      <main className="up-main">
        <div className="up-hero">
          <span className="eyebrow">New project · step 1 of 4</span>
          <h1 className="up-h1">Drop your raw video. AI does the rest.</h1>
          <p className="up-lead">One file is all you need · you get back a finished draft to review</p>
        </div>

        <div className="up-stack">
          <div
            className={'up-drop' + (drag ? ' up-drop--over' : '')}
            role="button"
            tabIndex={0}
            aria-label="Drag a video here or press Enter to choose a file"
            onKeyDown={onKey}
            onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
            onDragLeave={() => setDrag(false)}
            onDrop={onDrop}
          >
            <input
              ref={fileRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              hidden
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f) }}
            />
            <div className="up-drop-icon"><Icon.Upload width={30} height={30} /></div>
            <div className="up-drop-title">Drag a video here</div>
            <div className="up-drop-sub">MP4 · MOV · WEBM · up to 2 GB</div>
            {pct !== null && <div className="up-drop-sub" aria-live="polite">Uploading… {pct}%</div>}
            {error && <div className="up-drop-sub up-error" role="alert">{error}</div>}
            <div className="up-drop-actions">
              <button className="btn btn--primary btn--lg btn--glow" onClick={() => fileRef.current?.click()}>Choose file</button>
              {/* demo mode: a sample lesson on mock data, nothing is uploaded (#61) */}
              <button className="btn btn--ghost btn--lg" disabled={pct !== null}
                onClick={() => { resetProject(defaultProject); navigate('/analyzing') }}>Try the demo</button>
            </div>
          </div>

          <div className="up-perks">
            {PERKS.map((p) => <span key={p}><Icon.Check />{p}</span>)}
          </div>
        </div>

        <ol className="up-steps">
          {STEPS.map((s) => (
            <li key={s.n} className="card up-step">
              <span className="mono up-step-n">{s.n}</span>
              <span className="up-step-title">{s.title}</span>
              <span className="up-step-text">{s.text}</span>
            </li>
          ))}
        </ol>
      </main>
    </div>
  )
}
