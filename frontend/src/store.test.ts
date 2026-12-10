import { describe, expect, it } from 'vitest'
import { uploadedProject } from './store'

describe('uploadedProject', () => {
  it('keeps nothing of the previous project (#59)', () => {
    const p = uploadedProject('Dars 1.final.mp4', 'abc')
    expect(p).toMatchObject({ fileName: 'Dars 1.final.mp4', title: 'Dars 1.final', projectId: 'abc', edits: [], decisions: {} })
    for (const k of ['report', 'draft', 'previewUrl', 'originalUrl', 'size'] as const) expect(p[k]).toBeUndefined()
  })
})
