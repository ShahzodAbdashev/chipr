// Inline editors shared by the Draft review list and the Pro editor: change an AI op (range, animation text) and fix
// the words of a caption line. Enter saves, Esc cancels, focus goes back to the Edit button.
import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Icon } from '../ui'
import type { ApiOp, OpChange } from '../api'
import { changeBody, fields, fmtT, nudge, resetBody, wordEdits } from '../edits'
import { isAnim, type Line } from '../timeline'
import './EditForms.css'

const WHOLE = new Set(['voice', 'captions'])
export const editable = (op?: ApiOp): op is ApiOp => !!op && !WHOLE.has(op.kind)

// Esc cancels without reaching the page (J/K/Y/U never fire inside inputs: Draft ignores them there)
const escTo = (cancel: () => void) => (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); cancel() } }

/** Edit + Reset to AI buttons, and the inline form when open. change: saves and throws a plain message on failure. */
export function OpEdit({ op, label, change, onPlay }: {
  op: ApiOp; label: string; change: (c: OpChange) => Promise<unknown>; onPlay?: (sourceT: number) => void
}) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const reset = resetBody(op)
  const close = () => { setOpen(false); setError(''); btn.current?.focus() }
  const run = async (c: OpChange) => {
    setBusy(true)
    setError('')
    try { await change(c); close() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <>
      <button ref={btn} aria-expanded={open} aria-label={`Edit: ${label}`} className={'btn btn--ghost btn--sm' + (open ? ' is-on' : '')}
        onClick={() => { setError(''); setOpen((o) => !o) }}><Icon.Pencil width={14} height={14} />Edit</button>
      {reset && !open && <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => run(reset)}>Reset to AI</button>}
      {open ? <OpForm op={op} busy={busy} error={error} onSave={(c) => (Object.keys(c).length ? run(c) : close())}
        onError={setError} onCancel={close} onPlay={onPlay} />
        : error && <p role="alert" className="error ef-error">{error}</p>}
    </>
  )
}

function OpForm({ op, busy, error, onSave, onError, onCancel, onPlay }: {
  op: ApiOp; busy: boolean; error: string; onSave: (c: OpChange) => void; onError: (m: string) => void
  onCancel: () => void; onPlay?: (t: number) => void
}) {
  const [start, setStart] = useState(fmtT(op.start))
  const [end, setEnd] = useState(fmtT(op.end))
  const [fs, setFs] = useState(() => (isAnim(op) ? fields(op.kind, op.params) : []))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    try { onSave(changeBody(op, start, end, fs)) } catch (x) { onError((x as Error).message) }
  }
  const time = (name: string, v: string, set: (v: string) => void) => (
    <div className="ef-time">
      <label className="ef-label" htmlFor={`${op.op_id}-${name}`}>{name}</label>
      <button type="button" className="btn btn--ghost btn--sm ef-nudge" aria-label={`${name} 0.1 s earlier`} onClick={() => set(nudge(v, -0.1))}>−</button>
      <input id={`${op.op_id}-${name}`} className="input ef-input mono" value={v} inputMode="decimal" onChange={(e) => set(e.target.value)} />
      <button type="button" className="btn btn--ghost btn--sm ef-nudge" aria-label={`${name} 0.1 s later`} onClick={() => set(nudge(v, 0.1))}>+</button>
    </div>
  )
  return (
    <form className="ef" aria-label="Edit this edit" onSubmit={submit} onKeyDown={escTo(onCancel)}>
      <div className="ef-row">
        {time('Start', start, setStart)}
        {time('End', end, setEnd)}
        {onPlay && <button type="button" className="btn btn--ghost btn--sm" onClick={() => onPlay(op.start)}><Icon.Play width={12} height={12} />Play from here</button>}
      </div>
      <p className="ef-hint">Source time, minutes:seconds. {op.kind === 'cut' ? 'Cuts snap to the nearest word edge.' : ''}</p>
      {fs.map((f, k) => (
        <label key={`${f.key}${f.i ?? ''}`} className="ef-slot">
          <span className="ef-label">{f.key.replace(/_/g, ' ')}{f.i != null ? ` ${f.i + 1}` : ''}{f.max ? <span className="ef-hint"> · up to {f.max}</span> : null}</span>
          <input className="input ef-input" value={f.value} maxLength={f.max}
            onChange={(e) => setFs((all) => all.map((x, j) => (j === k ? { ...x, value: e.target.value } : x)))} />
        </label>
      ))}
      {error && <p role="alert" className="error ef-error">{error}</p>}
      <div className="ef-row">
        <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

/** One caption line: time (seeks the draft), its words, and an editor with one input per word (empty hides it). */
export function CaptionLine({ line, onSeek, save }: {
  line: Line; onSeek?: (draftT: number) => void; save: (edits: { i: number; w: string }[]) => Promise<unknown>
}) {
  const [values, setValues] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const words = line.words
  const close = () => { setValues(null); setError(''); btn.current?.focus() }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const edits = wordEdits(words!, values!)
    if (!edits.length) return close()
    setBusy(true)
    setError('')
    try { await save(edits); close() } catch (x) { setError((x as Error).message) } finally { setBusy(false) }
  }
  const text = words ? words.map((w) => w.w).join(' ') : line.text
  return (
    <div className="ef-line">
      <div className="ef-row">
        {onSeek ? <button className="mono dr-at ef-at" aria-label={`Play captions from ${fmtT(line.start)}`} onClick={() => onSeek(line.start)}>{fmtT(line.start)}</button>
          : <span className="mono ef-at">{fmtT(line.start)}</span>}
        <span className="ef-line__text">{text}</span>
        {words && <button ref={btn} aria-expanded={!!values} aria-label={`Edit caption: ${text}`} className="btn btn--ghost btn--sm"
          onClick={() => (values ? close() : setValues(words.map((w) => w.w)))}><Icon.Pencil width={14} height={14} />Edit</button>}
      </div>
      {values && <form className="ef" aria-label="Edit caption words" onSubmit={submit} onKeyDown={escTo(close)}>
        <div className="ef-words">
          {values.map((v, k) => (
            <input key={words![k].i} aria-label={`Word ${k + 1}: ${words![k].w}`} className="input ef-input ef-word" value={v} size={Math.max(2, v.length)}
              onChange={(e) => setValues((all) => all!.map((x, j) => (j === k ? e.target.value : x)))} />
          ))}
        </div>
        <p className="ef-hint">One box per word, so the timing stays exact. Empty a box to hide that word.</p>
        {error && <p role="alert" className="error ef-error">{error}</p>}
        <div className="ef-row">
          <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={close}>Cancel</button>
        </div>
      </form>}
    </div>
  )
}
