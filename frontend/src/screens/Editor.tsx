import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { Link } from 'react-router-dom'
import { Icon, Logo } from '../ui'
import { useStore } from '../store'
import './Editor.css'

const FPS = 25
const MENUS = ['File', 'Edit', 'Clip', 'Sequence', 'AI', 'Window', 'Help']
const LEFT_TABS = [['media', 'Media'], ['anim', 'Animations'], ['sfx', 'Sound FX'], ['apps', 'Apps']] as const
const RIGHT_TABS = [['chat', 'AI assistant'], ['props', 'Properties']] as const
const RATIOS = ['16:9', '9:16', '1:1'] as const
const MEDIA = [
  ['lesson-04-raw.mp4', 'Video · 04:36 · 1080p', 'linear-gradient(135deg,#0065E0,#6BA1FF)'],
  ['Transcript', 'Auto · 612 words', 'rgba(63,156,251,0.16)'],
  ['screen-recording.mov', 'Video · 02:10', 'linear-gradient(135deg,#102B6E,#3F9CFB)'],
  ['calm-tech-loop.wav', 'Music · from library', 'rgba(255,255,255,0.12)'],
  ['logo-intro.mp4', 'Brand kit · 00:03', 'linear-gradient(135deg,#91C3FF,#006BFC)'],
]
const ANIMS = [['Pop title', 'REST API', '00:04'], ['Kinetic type', 'router', '00:12'], ['Lower third', 'my name is', '00:02'], ['Code highlight', 'handler', '00:41'], ['Counter', 'ten minutes', '01:05']]
const SFX = [['Whoosh', '3 spots found'], ['Pop', 'on titles'], ['Keyboard click', 'code scenes'], ['Rise', 'before reveal'], ['Soft impact', ''], ['Notification', '']]
const APPS = [
  ['S', 'Stock footage', 'B-roll matched to what you say', 'Open'],
  ['M', 'Music library', 'Tracks that fit the mood', 'Open'],
  ['B', 'Brand kit', 'Your fonts, colors and intro', 'Connect'],
  ['T', 'Translate', 'Captions and dubbing', 'Connect'],
  ['P', 'Thumbnail maker', 'From your best frame', 'Open'],
  ['R', 'Social publisher', 'Post to your channels', 'Connect'],
]
const SUGGEST = ['Make a 9:16 version', 'Add an intro', 'Balance audio levels']
const TOOLS = [['Select', 'V'], ['Razor', 'C'], ['Ripple', 'B'], ['Text', 'T'], ['Snap', 'S']]
const EASES = ['linear', 'out-quad', 'out-cubic', 'out-quart', 'out-quint', 'out-expo']
const PROPS: [string, (pct: number) => string, number][] = [
  ['Position X', (p) => p + '%', 50],
  ['Scale', (p) => p * 2 + '%', 56],
  ['Opacity', (p) => p + '%', 100],
  ['Duration', (p) => tc(p * 2 / FPS).slice(3), 30],
  ['Ease', (p) => EASES[Math.min(5, Math.floor(p / 100 * 6))], 70],
]

type Msg = { ai: boolean; text: string }
type Kind = 'cap' | 'anim' | 'vid' | 'voice' | 'sfx' | 'music'
type Clip = { id: string; label: string; left: number; width: number }
type Track = { id: string; name: string; kind: Kind; clips: Clip[] }

const mk = (id: string, name: string, kind: Kind, list: [string, string, number, number][]): Track =>
  ({ id, name, kind, clips: list.map(([id, label, left, width]) => ({ id, label, left, width })) })
const INIT_TRACKS: Track[] = [
  mk('T1', 'Captions', 'cap', [['c1', 'Today we build…', 0.5, 9], ['c2', 'First, the router', 10, 8], ['c3', 'Handlers', 19, 10], ['c4', 'Run it', 31, 7], ['c5', 'JSON response', 40, 12], ['c6', 'Wrap up', 54, 9]]),
  mk('V2', 'Animations', 'anim', [['a1', 'Pop title · REST API', 1.5, 7], ['a2', 'Kinetic · router', 10.5, 6], ['a3', 'Code highlight', 19.5, 7], ['a4', 'Counter', 33, 5]]),
  mk('V1', 'Video', 'vid', [['v1', 'lesson-04-raw · 1', 0, 18], ['v2', 'screen-recording', 18.3, 21], ['v3', 'lesson-04-raw · 2', 39.6, 24]]),
  mk('A1', 'Voice', 'voice', [['vo1', 'Voice', 0, 18], ['vo2', 'Voice', 18.3, 21], ['vo3', 'Voice', 39.6, 24]]),
  mk('A2', 'Sound FX', 'sfx', [['s1', 'Whoosh', 9.5, 3], ['s2', 'Whoosh', 19, 3], ['s3', 'Pop', 1.5, 2.5], ['s4', 'Whoosh', 41, 3]]),
  mk('A3', 'Music', 'music', [['m1', 'calm-tech-loop.wav · ducked under voice', 0, 63.6]]),
]
const INIT_CHAT: Msg[] = [
  { ai: false, text: 'Cut all the silences and add captions in my brand colors' },
  { ai: true, text: 'Done · removed long pauses and added captions on track T1 in your brand blue.' },
  { ai: false, text: 'Add a whoosh every time code appears on screen' },
  { ai: true, text: 'Added whooshes at the 3 code reveals on track A2.' },
]

const pad = (n: number) => String(n).padStart(2, '0')
/** seconds → HH:MM:SS:FF */
function tc(sec: number) {
  const f = Math.round(sec * FPS)
  return `${pad(Math.floor(f / FPS / 3600))}:${pad(Math.floor(f / FPS / 60) % 60)}:${pad(Math.floor(f / FPS) % 60)}:${pad(f % FPS)}`
}
const parseMmSs = (s: string) => s.split(':').reduce((a, b) => a * 60 + +b, 0)

export default function Editor() {
  const { project } = useStore()
  const length = parseMmSs(project.draftDuration)
  const [left, setLeft] = useState<string>('anim')
  const [right, setRight] = useState<string>('chat')
  const [ratio, setRatio] = useState<string>('16:9')
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(12 + 8 / FPS)
  const [sel, setSel] = useState('a1')
  const [tool, setTool] = useState('V')
  const [snap, setSnap] = useState(true)
  const [tracks, setTracks] = useState(INIT_TRACKS)
  const [chat, setChat] = useState(INIT_CHAT)
  const [ask, setAsk] = useState('')
  const [props, setProps] = useState(PROPS.map((p) => p[2]))
  const timer = useRef<number>()

  useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => setTime((t) => (t >= length ? (setPlaying(false), length) : t + 1 / FPS)), 1000 / FPS)
    return () => clearInterval(id)
  }, [playing, length])
  useEffect(() => () => clearTimeout(timer.current), [])

  const seek = (d: number) => setTime((t) => Math.min(length, Math.max(0, t + d)))
  const pick = (id: string) => { setSel(id); setRight('props') }
  const moveClip = (id: string, left: number) =>
    setTracks((ts) => ts.map((t) => ({ ...t, clips: t.clips.map((c) => (c.id === id ? { ...c, left } : c)) })))
  const send = () => {
    const text = ask.trim()
    if (!text) return
    setChat((c) => [...c, { ai: false, text }])
    setAsk('')
    timer.current = window.setTimeout(() => setChat((c) => [...c, { ai: true, text: 'Done · applied: ' + text }]), 1000)
  }
  const selTrack = tracks.find((t) => t.clips.some((c) => c.id === sel))
  const selClip = selTrack?.clips.find((c) => c.id === sel)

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
          <button aria-label="Undo" className="btn btn--sm btn--icon"><Icon.Undo /></button>
          <button aria-label="Redo" className="btn btn--sm btn--icon"><Icon.Redo /></button>
          <button className="btn btn--sm">Share</button>
          <Link to="/export" className="btn btn--sm btn--primary"><Icon.Download width={14} height={14} strokeWidth={2.4} />Export</Link>
        </div>
      </header>

      <div className="ed-panels">
        <section aria-label="Library" className="ed-panel ed-panel--left">
          <div role="tablist" className="ed-tabs">
            {LEFT_TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={left === id} className={'ed-tab' + (left === id ? ' is-on' : '')} onClick={() => setLeft(id)}>{label}</button>)}
          </div>
          <div className="ed-panel__body">
            {left === 'media' && <>
              <button className="ed-import">Import media</button>
              {MEDIA.map(([name, meta, bg]) => (
                <div key={name} className="ed-media">
                  <div aria-hidden="true" className="ed-media__thumb" style={{ background: bg }} />
                  <div className="ed-media__text"><span className="ed-media__name">{name}</span><span className="ed-subtle ed-12">{meta}</span></div>
                </div>
              ))}
            </>}
            {left === 'anim' && <>
              <p className="ed-hint">Drop one on the timeline · AI fits it to the words spoken there</p>
              {ANIMS.map(([name, word, at]) => (
                <div key={name} className="ed-anim">
                  <div className="ed-anim__row"><span className="ed-600">{name}</span><span className="mono ed-subtle ed-11">{at}</span></div>
                  <span className="ed-word">“{word}”</span>
                </div>
              ))}
            </>}
            {left === 'sfx' && SFX.map(([name, hint]) => (
              <div key={name} className="ed-sfx">
                <button aria-label="Preview sound" className="ed-sfx__play"><Icon.Play width={12} height={12} /></button>
                <span className="ed-sfx__name">{name}</span>
                <span className="ed-sfx__hint">{hint}</span>
              </div>
            ))}
            {left === 'apps' && <>
              <p className="ed-hint">Apps read your video content · pick what to add</p>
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
            <span className="ed-600 ed-muted">Program · Sequence 01</span>
            <div className="ed-ratios">
              {RATIOS.map((r) => <button key={r} className={'ed-pill' + (ratio === r ? ' is-on' : '')} onClick={() => setRatio(r)}>{r}</button>)}
            </div>
          </div>
          <div className="ed-stage">
            <div className={'ed-frame ed-frame--' + ratio.replace(':', 'x')}>
              <div aria-hidden="true" className="ed-frame__bg" />
              <div className="ed-frame__title"><span>REST API</span></div>
              <div className="ed-frame__lower"><span className="ed-frame__name">Speaker name</span><span className="ed-frame__role">Backend developer</span></div>
              <div className="ed-frame__cap"><span>Today we build a <span className="ed-accent-light">REST API</span> in Go</span></div>
            </div>
          </div>
          <div className="ed-transport">
            <span className="mono ed-tc">{tc(time)}</span>
            <div className="ed-transport__btns">
              <button aria-label="Back 5 seconds" className="ed-skip" onClick={() => seek(-5)}><Icon.SkipBack /></button>
              <button aria-label={playing ? 'Pause' : 'Play'} className="ed-play" onClick={() => setPlaying((p) => !p)}>{playing ? <Icon.Pause /> : <Icon.Play />}</button>
              <button aria-label="Forward 5 seconds" className="ed-skip" onClick={() => seek(5)}><Icon.SkipFwd /></button>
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
              {chat.map((c, i) => (
                <div key={i} className={'ed-msg' + (c.ai ? ' ed-msg--ai' : '')}>
                  <span className="ed-msg__text">{c.text}</span>
                  {c.ai && <div className="ed-chips"><button className="ed-chip">Show on timeline</button><button className="ed-chip">Undo</button></div>}
                </div>
              ))}
            </div>
            <div className="ed-ask">
              <div className="ed-chips">{SUGGEST.map((s) => <button key={s} className="ed-chip ed-chip--accent" onClick={() => setAsk(s)}>{s}</button>)}</div>
              <div className="ed-ask__row">
                <label htmlFor="ask" className="ed-sr">Ask AI to edit</label>
                <input id="ask" className="ed-ask__input" placeholder="ask AI to edit this video…" value={ask} onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
                <button aria-label="Send" className="ed-ask__send" onClick={send}><Icon.Send strokeWidth={2.4} /></button>
              </div>
            </div>
          </> : (
            <div className="ed-props">
              <div className="ed-props__sel">
                <span className="ed-subtle ed-12">Selected clip</span>
                <span className="ed-props__name">{selClip?.label ?? 'Nothing selected'}</span>
                <span className="ed-accent-light ed-12">{selTrack ? `${selTrack.id} · ${selTrack.name}` : ''}</span>
              </div>
              {PROPS.map(([label, fmt], i) => (
                <label key={label} className="ed-prop">
                  <div className="ed-prop__row"><span className="ed-muted">{label}</span><span className="mono ed-12">{fmt(props[i])}</span></div>
                  <input type="range" min={0} max={100} value={props[i]} className="ed-range" style={{ '--pct': props[i] + '%' } as React.CSSProperties}
                    onChange={(e) => setProps((p) => p.map((v, j) => (j === i ? +e.target.value : v)))} />
                </label>
              ))}
              <div className="ed-prop">
                <span className="ed-muted">Animation in</span>
                <div className="ed-chips">{['Pop', 'Slide up', 'Type on', 'Fade'].map((a, i) => <span key={a} className={'ed-anim-tag' + (i === 0 ? ' is-on' : '')}>{a}</span>)}</div>
              </div>
            </div>
          )}
        </section>
      </div>

      <section aria-label="Timeline" className="ed-timeline">
        <div className="ed-timeline__bar">
          <div className="ed-tools">
            {TOOLS.map(([label, short]) => {
              const on = short === 'S' ? snap : tool === short
              return <button key={short} aria-label={label} aria-pressed={on} className={'ed-tool' + (on ? ' is-on' : '')} onClick={() => (short === 'S' ? setSnap((s) => !s) : setTool(short))}>{short}</button>
            })}
          </div>
          <span className="ed-subtle ed-12">Click a clip to select · drag to move · AI edits are marked blue</span>
        </div>
        <div className="ed-timeline__scroll">
          <div className="ed-timeline__inner">
            <div className="ed-ruler">
              <div className="ed-gutter" />
              <div className="ed-ruler__marks mono">{['00:00', '00:30', '01:00', '01:30', '02:00', '02:30', '03:00', '03:30'].map((m) => <span key={m}>{m}</span>)}</div>
            </div>
            {tracks.map((t) => (
              <div key={t.id} className="ed-track">
                <div className="ed-gutter ed-track__name"><span className="mono ed-track__id">{t.id}</span><span className="ed-600 ed-12">{t.name}</span></div>
                <div className="ed-lane">
                  {t.clips.map((c) => <ClipBtn key={c.id} clip={c} kind={t.kind} on={sel === c.id} onPick={() => pick(c.id)} onMove={(l) => moveClip(c.id, l)} />)}
                </div>
              </div>
            ))}
            <div aria-hidden="true" className="ed-playhead" style={{ '--frac': time / length } as React.CSSProperties} />
          </div>
        </div>
      </section>
    </div>
  )
}

function ClipBtn({ clip, kind, on, onPick, onMove }: { clip: Clip; kind: Kind; on: boolean; onPick: () => void; onMove: (left: number) => void }) {
  const down = (e: RPointerEvent<HTMLButtonElement>) => {
    onPick()
    const el = e.currentTarget
    const laneW = el.parentElement!.getBoundingClientRect().width
    const startX = e.clientX, startLeft = clip.left
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const next = startLeft + ((ev.clientX - startX) / laneW) * 100
      onMove(Math.min(100 - clip.width, Math.max(0, next)))
    }
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }
  return (
    <button aria-label={clip.label} className={`ed-clip ed-clip--${kind}${on ? ' is-on' : ''}`} style={{ left: clip.left + '%', width: clip.width + '%' }} onPointerDown={down}>
      <span>{clip.label}</span>
    </button>
  )
}
