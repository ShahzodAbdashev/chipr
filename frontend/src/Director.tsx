// Director panel (#92), on Draft and Editor: the AI's report as the first message, then a composer.
// Chat re-edit is not built (#3): sending gets a fixed honest reply and never starts an op or a render.
import { useState, type FormEvent } from 'react'
import { Icon } from './ui'
import { mmss, span, type Report } from './api'
import './Director.css'

export const NO_SPEECH = 'No transcript, so only pauses were cut. Captions, chapters and animations need speech.'
const REPLY = 'Chat edits are coming. For now, change edits in the list or the transcript.'
const FORMAT: Record<string, string> = { youtube: 'YouTube 16:9', reels: 'Reels / Shorts 9:16', both: 'YouTube 16:9 and Reels / Shorts 9:16' }

export default function Director({ report, speech, waiting, applied, onSeek, onReview, onClose }: {
  report?: Report; speech: boolean; waiting: number; applied: number
  onSeek: (t: number) => void; onReview: () => void; onClose?: () => void // times are in the original's time
}) {
  const [text, setText] = useState('')
  const [chat, setChat] = useState<string[]>([])
  const r = report
  const send = (e: FormEvent) => {
    e.preventDefault()
    const t = text.trim()
    if (!t) return
    setChat((c) => [...c, t])
    setText('')
  }
  return (
    <aside id="director" aria-label="Director" className="card director">
      <div className="director__head">
        <span className="director__name">Director</span>
        {onClose && <button className="btn btn--ghost btn--sm btn--icon" aria-label="Close Director" onClick={onClose}><Icon.X width={14} height={14} /></button>}
      </div>
      <div className="director__log" role="log" aria-live="polite">
        <div className="director__msg">
          {!speech && <p>{NO_SPEECH}</p>}
          {!!r?.degraded?.length && <p className="error">Failed: {r.degraded.join(', ')}. This draft has only the basic cuts.</p>}
          {r?.topic && <p><b>{r.topic}</b>{r.title && <span className="director__sub">Title · {r.title}</span>}</p>}
          {r?.length && <p>Length {mmss(r.length.raw)} → {mmss(r.length.draft)} · {Math.round(r.length.saved)} s saved</p>}
          {r?.format?.main && <p>Best as {FORMAT[r.format.main] ?? r.format.main}{r.format.why && ` · ${r.format.why}`}</p>}
          {!!r?.suggestions?.length && <ul className="director__list" aria-label="Suggestions">
            {r.suggestions.map((x, i) => <li key={i}>{x.at != null && <><button className="mono director__at" title="Play the original here" onClick={() => onSeek(x.at!)}>{span(x.at, x.end)}</button> </>}{x.text}</li>)}
          </ul>}
          {waiting ? <button className="btn btn--sm btn--accent director__wait" onClick={onReview}>{waiting} {waiting === 1 ? 'edit waits' : 'edits wait'} for you</button>
            : <p className="director__sub">No edits need review. {applied} {applied === 1 ? 'cut was' : 'cuts were'} applied.</p>}
        </div>
        {chat.map((m, i) => <div key={i} className="director__pair">
          <p className="director__msg director__msg--you">{m}</p>
          <p className="director__msg">{REPLY}</p>
        </div>)}
      </div>
      <form className="director__ask" onSubmit={send}>
        <label htmlFor="director-ask" className="director__sr">Message the Director</label>
        <input id="director-ask" className="input director__input" placeholder="Ask for a change…" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn btn--icon" aria-label="Send" disabled={!text.trim()}><Icon.Send width={16} height={16} /></button>
      </form>
    </aside>
  )
}
