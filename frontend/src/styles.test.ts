import { describe, expect, it } from 'vitest'
import { briefLine, STYLES } from './styles'

// the backend services' source, so the promises on Upload stay in sync with what the pipeline really does
const src = import.meta.glob('../../backend/app/services/*.py', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const file = (name: string) => src[`../../backend/app/services/${name}`] ?? ''

describe('edit styles', () => {
  it('"What you get" names only steps the pipeline runs', () => {
    expect(file('pipeline.py')).toContain('async def _run_pipeline')
    for (const s of STYLES) {
      expect(s.gets.length).toBeGreaterThan(0)
      for (const g of s.gets) {
        expect(file(g.proof[0]), `${s.label}: ${g.text}`).toContain(g.proof[1])
        expect(g.text).not.toMatch(/music|b-?roll|stock|sound fx/i) // not built
      }
    }
  })

  it('ids and formats match planner.STYLES', () => {
    const backend = [...file('planner.py').matchAll(/^ {4}"(\w+)": \("([^"]+)", (?:None|"(\w+)")/gm)]
      .map((m) => ({ id: m[1], label: m[2], format: m[3] ?? null }))
    expect(backend).toEqual(STYLES.map(({ id, label, format }) => ({ id, label, format })))
  })

  it('briefLine', () => {
    expect(briefLine(null)).toBe('')
    expect(briefLine({})).toBe('')
    expect(briefLine({ style: 'lesson', goal: 'for YouTube' })).toBe('Editing as: Lesson · ‘for YouTube’')
    expect(briefLine({ style: 'short' })).toBe('Editing as: Short clip')
    expect(briefLine({ goal: 'a Reel' })).toBe('Editing as: Any video · ‘a Reel’')
  })
})
