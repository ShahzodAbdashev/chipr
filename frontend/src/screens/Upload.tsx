import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { defaultProject, uploadedProject, useStore } from '../store'
import { uploadVideo } from '../api'
import { Logo, Icon } from '../ui'
import { FORMAT, STYLES, saveCaption, savedCaption } from '../styles'
import { lookName } from '../edits'
import './Upload.css'

// small CSS-only pictures of the real screens (no images), hidden from screen readers
const STEPS = [
  { n: '01', title: 'Drop it', text: 'One raw file, any length, straight from the camera or screen recorder.', mock: (
    <div className="up-mock up-mock--drop"><span className="up-mock-file" /><span className="up-mock-bar"><i /></span></div>
  ) },
  { n: '02', title: 'Direct it', text: 'Every edit says why. Keep it, undo it, or say what you want instead.', mock: (
    <div className="up-mock up-mock--list">{[0, 1, 2].map((i) => <span key={i} className="up-mock-row"><i /><b /><em /></span>)}</div>
  ) },
  { n: '03', title: 'Ship it', text: 'AI picks YouTube or Reels format from your content. One click to export.', mock: (
    <div className="up-mock up-mock--ship"><span className="up-mock-wide" /><span className="up-mock-tall" /></div>
  ) },
]

// tilted CSS-only sketches of chipr's own screens around the composer (desktop only)
const FLOATS = [
  <div key="cap" className="up-float up-float--cap"><span className="up-f-frame" /><span className="up-f-caption">bugun biz <b>REST</b> API</span></div>,
  <div key="cut" className="up-float up-float--cut"><span className="up-f-track"><i /><i /><s /><i /></span><span className="up-f-label">Pause · 1.2 s cut</span></div>,
  <div key="tall" className="up-float up-float--tall"><span className="up-f-face" /><span className="up-f-line" /><span className="up-f-line up-f-line--short" /></div>,
  <div key="wave" className="up-float up-float--wave"><span className="up-f-wave" /><span className="up-f-label">Voice cleaned</span></div>,
  <div key="rev" className="up-float up-float--rev"><span className="up-f-label">Filler “eee”</span><span className="up-f-pills"><em>Keep</em><em>Undo</em></span></div>,
]

export default function Upload() {
  const navigate = useNavigate()
  const { resetProject } = useStore()
  const fileRef = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [goal, setGoal] = useState('')
  const [style, setStyle] = useState<string>() // a STYLES id
  const [peek, setPeek] = useState<string>() // the chip hovered or focused: its details show under the row
  const shown = STYLES.find((s) => s.id === (peek ?? style))
  const [caption, setCaption] = useState(savedCaption) // picked on an earlier video, the new one starts in it (#102)

  const [pct, setPct] = useState<number | null>(null)
  // a reload or link to an unknown project lands here with a notice
  const [error, setError] = useState<string>((useLocation().state as { notice?: string } | null)?.notice ?? '')

  const send = async (file: File) => {
    if (pct !== null) return
    setError('')
    setPct(0)
    try {
      const p = await uploadVideo(file, setPct, { style, goal: goal.trim() || undefined, caption: caption ?? undefined })
      resetProject(uploadedProject(file.name, p.id, p.brief))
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

  const choose = () => fileRef.current?.click()

  return (
    <div className="up-page">
      <header className="up-header">
        <div className="up-brand"><Logo /><span>AI Studio</span></div>
        {/* demo mode: a sample lesson on mock data, nothing is uploaded (#61) */}
        <button className="btn up-demo" disabled={pct !== null}
          onClick={() => { resetProject(defaultProject); navigate('/analyzing') }}>Try the demo</button>
      </header>

      <main className="up-main">
        <section className="up-hero">
          <div className="up-glow" aria-hidden="true" />
          <div className="up-floats" aria-hidden="true">{FLOATS}</div>

          <span className="eyebrow">New project · step 1 of 4</span>
          <h1 className="up-h1">Drop your raw video. AI does the rest.</h1>
          <p className="up-lead">One file is all you need · you get back a finished draft to review</p>

          <div
            className={'up-composer' + (drag ? ' up-composer--over' : '')}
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
            <input className="up-goal" aria-label="Goal (optional)" value={goal} onChange={(e) => setGoal(e.target.value)}
              maxLength={200} placeholder="What is it for? e.g. a 60 s Reel (optional)" disabled={pct !== null} />
            <div className="up-drop" role="button" tabIndex={0} aria-label="Drag a video here or press Enter to choose a file"
              onKeyDown={onKey} onClick={choose}>
              <Icon.Upload width={18} height={18} />
              <span className="up-drop-title">Drag a video here</span>
              <span className="up-drop-sub">MP4 · MOV · WEBM · up to 2 GB</span>
            </div>
            {pct !== null && <div className="up-status" aria-live="polite">Uploading… {pct}%</div>}
            {error && <div className="up-status up-error" role="alert">{error}</div>}
            {caption && <div className="up-cap" role="group" aria-label="Your caption style">
              <span className="up-cap-label">Your caption style</span>
              <span className={`up-cap-sample up-cap-sample--${caption.size} up-cap-sample--${caption.highlight}`} aria-hidden="true">Aa <b>REST</b></span>
              <span>{lookName(caption) ?? `${caption.highlight} · ${caption.size.toUpperCase()} · ${caption.position}`}</span>
              <button type="button" className="up-cap-reset" disabled={pct !== null}
                onClick={() => { saveCaption(null); setCaption(null) }}>Reset</button>
            </div>}
            <div className="up-bar">
              <button className="up-plus" aria-label="Choose file" title="Choose file" disabled={pct !== null} onClick={choose}>
                <span aria-hidden="true">+</span>
              </button>
              <span className="up-mode">{STYLES.find((s) => s.id === style)?.label ?? 'Any video'}</span>
              <button className="up-send" aria-label="Upload video" title="Upload video" disabled={pct !== null} onClick={choose}>
                <Icon.Send width={16} height={16} />
              </button>
            </div>
          </div>

          <div className="up-chips" role="group" aria-label="Edit style" onMouseLeave={() => setPeek(undefined)}>
            {STYLES.map((s) => (
              <button key={s.id} type="button" className="up-chip" aria-pressed={style === s.id} disabled={pct !== null}
                aria-describedby={shown?.id === s.id ? 'up-style-card' : undefined}
                onMouseEnter={() => setPeek(s.id)} onFocus={() => setPeek(s.id)} onBlur={() => setPeek(undefined)}
                onClick={() => setStyle(style === s.id ? undefined : s.id)}>{s.label}</button>
            ))}
          </div>
          {shown ? (
            <div id="up-style-card" className="card up-style" aria-label={`${shown.label} style`} role="region">
              <p className="up-style-about"><b>{shown.label}</b> · {shown.about}</p>
              <div className="up-style-cols">
                <div><span className="up-style-h">You bring</span><p>{shown.bring}</p></div>
                <div><span className="up-style-h">What you get</span>
                  <ul>{shown.gets.map((g) => <li key={g.text}>{g.text}</li>)}</ul></div>
              </div>
              <p className="up-note">{shown.format ? `Suggests ${FORMAT[shown.format]}` : 'The AI picks the format from your video'}</p>
            </div>
          ) : <p className="up-note">Pick a style and say what it is for · the AI edits with both</p>}
          <div className="up-ruler" aria-hidden="true" />
        </section>

        <section className="up-how" aria-labelledby="up-how-title">
          <h2 id="up-how-title" className="up-how-title">Drop it · Direct it · Ship it</h2>
          <ol className="up-steps">
            {STEPS.map((s) => (
              <li key={s.n} className="card up-step">
                <div aria-hidden="true">{s.mock}</div>
                <span className="mono up-step-n">{s.n}</span>
                <span className="up-step-title">{s.title}</span>
                <span className="up-step-text">{s.text}</span>
              </li>
            ))}
          </ol>
        </section>
      </main>
    </div>
  )
}
