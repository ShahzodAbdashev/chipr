// Edit styles picked on Upload (#100). ids and formats match backend planner.STYLES; every "What you get" item names
// a step the pipeline really runs: `proof` is a [file in backend/app/services, text in it] pair, styles.test.ts checks it.
import { captionStyle, type CaptionStyle } from './edits'

export interface Brief { style?: string; goal?: string; caption?: CaptionStyle }

// The caption style picked last, on any video: the next upload's captions start in it (#102, chipr's small brand kit)
const CAPTION_KEY = 'chipr.captionStyle'
export function savedCaption(): CaptionStyle | null {
  try {
    const v = JSON.parse(localStorage.getItem(CAPTION_KEY) ?? 'null')
    return v && typeof v === 'object' ? captionStyle(v) : null
  } catch { return null }
}
export const saveCaption = (st: CaptionStyle | null) =>
  st ? localStorage.setItem(CAPTION_KEY, JSON.stringify(st)) : localStorage.removeItem(CAPTION_KEY)
type Get = { text: string; proof: [string, string] }

const PAUSES: Get = { text: 'Long pauses and filler words cut', proof: ['rules.py', 'def plan_rule_cuts'] }
const RESTARTS: Get = { text: 'Restarts and repeated takes cut', proof: ['planner.py', 'restarts and repeated takes'] }
const SOUND: Get = { text: 'Noise and hum removed, voice leveled', proof: ['pipeline.py', 'emit("sound"'] }
const CAPTIONS: Get = { text: 'Word-highlighted captions', proof: ['pipeline.py', 'Op("captions"'] }
const REPORT: Get = { text: 'Title, description and chapters', proof: ['planner.py', '"chapters": [{{"at"'] }
const CARDS: Get = { text: 'Animated cards at key moments, for you to keep', proof: ['overlays.py', 'TEMPLATES'] }
const VERTICAL: Get = { text: '9:16 version centred on your face', proof: ['pipeline.py', 'export_916'] }

export const STYLES: { id: string; label: string; about: string; bring: string; format: string | null; gets: Get[] }[] = [
  { id: 'lesson', label: 'Lesson', about: 'A teacher explaining a topic step by step.', format: 'youtube',
    bring: 'One video of you teaching, on camera, a screen, or both.', gets: [PAUSES, RESTARTS, SOUND, CAPTIONS, REPORT, CARDS] },
  { id: 'talk', label: 'Talk', about: 'One speaker sharing ideas or a story.', format: null,
    bring: 'One video of you talking to the camera.', gets: [PAUSES, RESTARTS, SOUND, CAPTIONS, CARDS, VERTICAL] },
  { id: 'screen', label: 'Screen recording', about: 'A walkthrough of an app, code or slides.', format: 'youtube',
    bring: 'One screen recording with your voice.', gets: [PAUSES, RESTARTS, SOUND, CAPTIONS, REPORT] },
  { id: 'short', label: 'Short clip', about: 'A short vertical video for Reels or Shorts.', format: 'reels',
    bring: 'One short video, the speaker on camera.', gets: [PAUSES, RESTARTS, CAPTIONS, CARDS, VERTICAL] },
  { id: 'podcast', label: 'Podcast', about: 'A conversation or a long talk.', format: null,
    bring: 'One video or recording of the conversation.', gets: [PAUSES, SOUND, CAPTIONS, REPORT] },
]

export const FORMAT: Record<string, string> = { youtube: 'YouTube 16:9', reels: 'Reels / Shorts 9:16' }

/** "Editing as: Lesson · 'lesson for YouTube'", or '' when nothing was picked. */
export function briefLine(b?: Brief | null): string {
  if (!b?.style && !b?.goal) return ''
  const label = STYLES.find((s) => s.id === b.style)?.label ?? 'Any video'
  return `Editing as: ${label}${b.goal ? ` · ‘${b.goal}’` : ''}`
}
