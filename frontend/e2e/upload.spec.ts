import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// The dev seed lesson (scripts/make_seed.py); CI has no seeds, so there a 3 s test clip stands in.
const SEED = '../backend/data/seeds/lesson.mp4'
function video(): string {
  if (existsSync(SEED)) return SEED
  mkdirSync('e2e/.tmp/upload', { recursive: true }) // own folder: flow.spec writes e2e/.tmp/lesson.mp4 in parallel
  const out = 'e2e/.tmp/upload/lesson.mp4'
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=3',
    '-f', 'lavfi', '-i', 'sine=f=330:d=3', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
  return out
}

test('edit style: pick Lesson, type a goal, upload; "Editing as" on Analyzing and the report', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Drop it · Direct it · Ship it' })).toBeVisible()
  await expect(page.getByText('not used by the AI yet')).toHaveCount(0) // the AI uses them now (#100)

  const chips = page.getByRole('group', { name: 'Edit style' })
  // hovering a chip shows what the style brings and gives, before picking it
  await chips.getByRole('button', { name: 'Short clip' }).hover()
  const card = page.getByRole('region', { name: 'Short clip style' })
  await expect(card).toContainText('You bring')
  await expect(card).toContainText('What you get')
  await expect(card.getByRole('listitem').filter({ hasText: '9:16 version centred on your face' })).toBeVisible()
  await expect(card).toContainText('Suggests Reels / Shorts 9:16')
  await expect(card).not.toContainText(/music/i)

  for (const name of ['Lesson', 'Talk', 'Screen recording', 'Short clip', 'Podcast'])
    await expect(chips.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false')

  // one chip at a time; clicking it again clears it
  await chips.getByRole('button', { name: 'Talk' }).click()
  await chips.getByRole('button', { name: 'Lesson' }).click()
  await expect(chips.getByRole('button', { name: 'Lesson' })).toHaveAttribute('aria-pressed', 'true')
  await expect(chips.getByRole('button', { name: 'Talk' })).toHaveAttribute('aria-pressed', 'false')
  await chips.getByRole('button', { name: 'Lesson' }).click()
  await expect(chips.getByRole('button', { name: 'Lesson' })).toHaveAttribute('aria-pressed', 'false')
  await chips.getByRole('button', { name: 'Lesson' }).click()

  await page.getByRole('textbox', { name: /Goal/ }).fill('lesson for YouTube')
  await expect(page.getByRole('region', { name: 'Lesson style' })).toContainText('Suggests YouTube 16:9')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Choose file' }).click()
  await (await chooser).setFiles(video())

  await expect(page).toHaveURL(/\/analyzing/)
  await expect(page.getByText('lesson.mp4').first()).toBeVisible()
  await expect(page.getByText('Editing as: Lesson · ‘lesson for YouTube’')).toBeVisible()

  // the brief comes back from the server: it is on the report after the draft opens, and after a reload
  await expect(page).toHaveURL(/\/draft/, { timeout: 120_000 })
  await page.reload()
  await page.getByRole('tab', { name: 'Report' }).click()
  await expect(page.getByText('Editing as: Lesson · ‘lesson for YouTube’')).toBeVisible()
})

test('composer: keyboard only', async ({ page }) => {
  await page.goto('/')
  const drop = page.getByRole('button', { name: /Drag a video here or press Enter/ })

  // tab order: goal → drop zone → Choose file (+) → Upload video (arrow) → chips
  const goal = page.getByRole('textbox', { name: /Goal/ })
  await goal.focus()
  await page.keyboard.type('a 60 s Reel')
  await page.keyboard.press('Tab')
  await expect(drop).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Choose file' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Upload video' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Lesson' })).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const short = page.getByRole('button', { name: 'Short clip' })
  await expect(short).toBeFocused()
  await page.keyboard.press('Space')
  await expect(short).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Short clip', { exact: true })).toHaveCount(3) // the chip, the mode in the composer, the card
  await expect(page.getByRole('region', { name: 'Short clip style' })).toBeVisible() // focus shows the details

  // Enter on the drop zone opens the file picker
  await drop.focus()
  const chooser = page.waitForEvent('filechooser')
  await page.keyboard.press('Enter')
  await (await chooser).setFiles(video())
  await expect(page).toHaveURL(/\/analyzing/)
  await expect(page.getByText('lesson.mp4').first()).toBeVisible()
})

test('composer: dropping a file uploads it, a wrong type shows a plain error', async ({ page }) => {
  await page.goto('/')
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }))
    return d
  })
  const drop = page.getByRole('button', { name: /Drag a video here or press Enter/ })
  await drop.dispatchEvent('dragover', { dataTransfer: dt })
  await drop.dispatchEvent('drop', { dataTransfer: dt })
  await expect(page.getByRole('alert')).toContainText('Upload an MP4, MOV or WEBM video')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: 'Choose file' })).toBeEnabled() // ready for the next try
})
