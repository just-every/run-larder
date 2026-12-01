import { test, expect } from '@playwright/test'

test('MOVE-001 uploads and reviews the Katana Inventory list in Move in', async ({ page }) => {
  const entry = process.env.LARDER_OPEN, origin = process.env.LARDER_BASE_URL
  if (!entry || !origin) throw new Error('Private local entry required.')
  await page.goto(entry)
  await page.waitForURL(url => ['/setup', '/app'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(url => url.pathname === '/app')
  }
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto(origin + '/app#settings')
  await page.getByRole('link', { name: /^Move in/ }).click()
  const section = (heading: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: heading, exact: true }) })
  const form = section('Preview a Katana export')
  await form.getByLabel('Label', { exact: true }).fill('Katana workshop')
  await form.getByLabel('Katana Inventory list CSV').setInputFiles('fixtures/katana/Inventory list 2026-11-30.csv')
  await form.getByLabel('Inventory date').fill('2026-11-30')
  await form.getByRole('button', { name: 'Preview Katana move-in' }).click()
  const preview = section('Katana workshop Previewed')
  await expect(preview).toContainText('Katana inventory date Nov 30, 2026')
  await expect(preview).toContainText('Columns not read')
  await expect(preview.getByRole('cell', { name: /\bUNNAMED$/ })).toBeVisible()
  await preview.getByRole('button', { name: 'Commit, leaving 6 rejected rows out' }).click()
  const committed = section('Katana workshop Committed')
  await expect(committed).toBeVisible()
  await committed.getByLabel('Reason').fill('Rehearsal finished')
  await committed.getByRole('button', { name: 'Undo move-in' }).click()
  await expect(section('Katana workshop Undone')).toBeVisible()
})
