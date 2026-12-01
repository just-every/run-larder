import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const fixture = fileURLToPath(new URL('../../fixtures/fishbowl/Part.csv', import.meta.url))
const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'

test('MOVE-003 upload, review and commit a Fishbowl Part CSV in Settings', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN)
  await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }
  await page.goto(origin + '/app#settings')
  await page.getByRole('link', { name: /^Move in/ }).click()
  await expect(page.getByRole('heading', { name: 'Move in', exact: true })).toBeVisible()
  const upload = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Preview a Fishbowl Part export', exact: true }) })
  await upload.getByLabel('Label').fill('Fishbowl workshop parts')
  await upload.getByLabel('Fishbowl version').fill('2026.7')
  await upload.getByLabel('Fishbowl Part CSV').setInputFiles(fixture)
  await expect(upload.getByLabel('Procurement type')).toHaveValue('buy')
  await upload.getByRole('button', { name: 'Preview Fishbowl parts' }).click()

  const review = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Fishbowl workshop parts Previewed' }) })
  await expect(review.getByRole('row', { name: /00043 Walnut blank, 12" wide ea Buy batch/ })).toBeVisible()
  await expect(review.getByRole('row', { name: /EMPTY-UOM UOM/ })).toBeVisible()
  await expect(review.getByText('2 rows skipped on purpose')).toBeVisible()
  await expect(review.getByText('Fishbowl version 2026.7')).toBeVisible()
  await expect(review.getByText(/Columns kept in the original only: .*PartDetails/)).toBeVisible()
  await review.getByRole('button', { name: 'Commit, leaving 6 rejected rows out' }).click()
  await expect(page.getByRole('heading', { name: 'Fishbowl workshop parts Committed' })).toBeVisible()
  const response = await page.request.get(origin + '/api/larder/state')
  expect(response.ok()).toBe(true)
  const item = (await response.json()).items.find((row: { sku: string }) => row.sku === '00043')
  expect(item).toMatchObject({ name: 'Walnut blank, 12" wide', kind: 'buy', baseUnit: 'ea' })
  await page.getByLabel('Reason', { exact: true }).fill('End of move-in rehearsal')
  await page.getByRole('button', { name: 'Undo move-in' }).click()
  await expect(page.getByRole('heading', { name: 'Fishbowl workshop parts Undone' })).toBeVisible()
})
