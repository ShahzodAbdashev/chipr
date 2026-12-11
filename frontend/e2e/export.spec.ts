import { expect, test } from '@playwright/test'
import { makeLesson } from './lesson'

// Export cards (#94): the AI's format advice and short clips (no AI in e2e, so the report's format is patched into
// GET /projects/{id}), a failed export with Try again, then a real 16:9 export and its .srt.
test('export cards: recommended format, clips, failed + try again, download video and .srt', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles(makeLesson('export-lesson'))
  await expect(page).toHaveURL(/\/draft\?p=\w+/, { timeout: 120_000 })
  const id = new URL(page.url()).searchParams.get('p')!

  let failExport = true
  await page.route(new RegExp(`/api/projects/${id}$`), async (route) => {
    const res = await route.fetch()
    const p = await res.json()
    p.report = { ...p.report, format: { main: 'youtube', why: 'A talking lesson reads best wide.', clips: [{ start: 1, end: 3, why: 'Strong opening line' }] } }
    if (failExport) p.renders = { ...p.renders, export: { state: 'failed', error: 'The export failed. Try again.' } }
    await route.fulfill({ response: res, json: p })
  })

  await page.goto(`/export?p=${id}`)
  const wide = page.getByRole('region', { name: 'YouTube · 16:9' })
  const tall = page.getByRole('region', { name: 'Reels / Shorts · 9:16' })
  const srt = page.getByRole('region', { name: 'Captions · .srt' })
  await expect(wide.getByText('Recommended')).toBeVisible()
  await expect(wide).toContainText('A talking lesson reads best wide.')
  await expect(tall.getByText('Recommended')).toHaveCount(0)
  await expect(srt).toContainText('Export a video first')

  // suggested clips: listed and playable, but no clip export
  const clips = page.getByRole('region', { name: 'Suggested short clips' })
  await expect(clips).toContainText('Clip export is not built yet')
  await expect(clips.getByRole('button', { name: /^Export/ })).toHaveCount(0)
  await clips.getByRole('button', { name: /00:01–00:03\s*Strong opening line/ }).click()
  await expect(page.getByLabel('Clip preview')).toHaveAttribute('src', /proxy\.mp4#t=1,3$/)

  // a failed export shows the plain message and Try again (state 18)
  await expect(wide.getByRole('alert')).toHaveText('The export failed. Try again.')
  await expect(wide.getByRole('link', { name: 'Download' })).toHaveCount(0)
  failExport = false
  await wide.getByRole('button', { name: 'Try again' }).click()
  await expect(wide.getByText(/Exporting… \d+%/)).toBeVisible()
  const download = wide.getByRole('link', { name: 'Download' })
  await expect(download).toBeVisible({ timeout: 120_000 })
  await expect(wide.getByRole('alert')).toHaveCount(0)
  await expect(wide.getByText('Ready')).toBeVisible()
  const video = await page.request.get((await download.getAttribute('href'))!)
  expect(video.status()).toBe(200)
  expect(video.headers()['content-disposition']).toBe('attachment; filename="export-lesson.mp4"')

  // the captions file of that export
  const srtLink = srt.getByRole('link', { name: 'Download .srt' })
  await expect(srtLink).toHaveAttribute('href', /export\.srt\?v=\d+&dl=export-lesson$/)
  const captions = await page.request.get((await srtLink.getAttribute('href'))!)
  expect(captions.status()).toBe(200)
  expect(captions.headers()['content-disposition']).toBe('attachment; filename="export-lesson.srt"')
  await page.screenshot({ path: 'e2e/.shots/export-cards.png', fullPage: true })

  await page.getByRole('link', { name: 'Make another video' }).click()
  await expect(page).toHaveURL(/\/$/)
})
