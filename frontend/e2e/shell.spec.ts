import { expect, test, type Route } from '@playwright/test'

// App rail on Draft / Editor / Export (#89): recent projects from GET /api/projects (mocked), open one, New video.
const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const rows = [
  { id: A, filename: 'dars-1.mp4', status: 'ready', created_at: '2026-12-10T10:00:00Z', last_activity_at: '2026-12-11T10:00:00Z' },
  { id: B, filename: 'intro.mov', status: 'ready', created_at: '2026-12-09T10:00:00Z', last_activity_at: '2026-12-10T10:00:00Z' },
]
const project = (id: string, filename: string) => ({ id, filename, status: 'ready', duration: 10, meta: { width: 640, height: 360 }, ops: [],
  report: null, renders: { draft: { state: 'ready', version: 1, duration: 10 } } })
const json = (r: Route, body: unknown) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\/projects$/, (r) => json(r, rows))
  await page.route(/\/api\/projects\/[0-9a-f]{32}$/, (r) => {
    const row = rows.find((x) => r.request().url().endsWith(x.id))!
    return json(r, project(row.id, row.filename))
  })
  await page.route(/\/media\//, (r) => r.fulfill({ status: 404 }))
})

test('rail lists projects, opens one, and New video goes to upload', async ({ page }) => {
  await page.goto(`/draft?p=${A}`)
  const rail = page.getByRole('navigation', { name: 'Projects' })
  await expect(rail.getByRole('link', { name: 'dars-1' })).toHaveAttribute('aria-current', 'page')
  await expect(rail.getByText('dars-1').first()).toBeVisible()

  // keyboard reachable: Tab from the top lands on the rail first
  await page.keyboard.press('Tab')
  await expect(rail.getByRole('link', { name: 'chipr home' })).toBeFocused()

  await rail.getByRole('link', { name: 'intro' }).click()
  await expect(page).toHaveURL(new RegExp(`/draft\\?p=${B}$`))
  await expect(rail.getByRole('link', { name: 'intro' })).toHaveAttribute('aria-current', 'page')
  await expect(rail.getByRole('link', { name: 'dars-1' })).not.toHaveAttribute('aria-current', 'page')

  // the same rail on the Pro editor and Export
  await page.goto(`/export?p=${B}`)
  await expect(rail.getByRole('link', { name: 'dars-1' })).toBeVisible()

  await rail.getByRole('link', { name: 'New video' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('navigation', { name: 'Projects' })).toHaveCount(0)
})

test('rail collapses to icons under 1100 px and is hidden on phones', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 })
  await page.goto(`/editor?p=${A}`)
  const rail = page.getByRole('navigation', { name: 'Projects' })
  await expect(rail.getByRole('link', { name: 'intro' })).toBeVisible() // icon, name still read out
  expect((await rail.boundingBox())!.width).toBeLessThan(80)

  await page.setViewportSize({ width: 375, height: 800 })
  await expect(rail).toBeHidden()
})
