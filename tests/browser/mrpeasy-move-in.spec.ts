import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

test('MOVE-002 upload, review, and commit an MRPeasy Stock Items CSV from Settings', async ({ page }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('Private local entry required.')
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto(entry)
  await page.waitForURL(url => ['/setup', '/app'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(url => url.pathname === '/app')
  }
  await page.goto(`${new URL(page.url()).origin}/app#settings`)
  await page.getByRole('link', { name: /^Move in/ }).click()
  const upload = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Preview an MRPeasy Items export' }) })
  await upload.getByLabel('Batch label').fill('MRPeasy workshop catalogue')
  await upload.getByLabel('MRPeasy Items CSV').setInputFiles(resolve('fixtures/mrpeasy/items.csv'))
  await upload.getByRole('button', { name: 'Preview MRPeasy items' }).click()

  const review = page.locator('section.card').filter({ has: page.getByRole('heading', { name: /^MRPeasy workshop catalogue Previewed$/ }) })
  await expect(review.getByRole('cell', { name: '00017' })).toBeVisible()
  await expect(review.getByRole('cell', { name: 'Hinge, 1" brass' })).toBeVisible()
  await expect(review.getByRole('cell', { name: 'BLANK-NAME' })).toBeVisible()
  await expect(review.getByText(/Columns not read: .*Tooling reviewed on/)).toBeVisible()
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await review.getByRole('button', { name: 'Commit, leaving 6 rejected rows out' }).click()
  await expect(page.getByRole('heading', { name: /^MRPeasy workshop catalogue Committed$/ })).toBeVisible()
  const items = await page.evaluate(async () => (await (await fetch('/api/larder/state')).json()).items)
  expect(items.find((item: { sku: string }) => item.sku === '00017')).toMatchObject({ name: 'Hinge, 1" brass', baseUnit: 'pcs' })

  const committed = page.locator('section.card').filter({ has: page.getByRole('heading', { name: /^MRPeasy workshop catalogue Committed$/ }) })
  await committed.getByLabel('Reason', { exact: true }).fill('End of move-in rehearsal')
  await committed.getByRole('button', { name: 'Undo move-in' }).click()
  await expect(page.getByRole('heading', { name: /^MRPeasy workshop catalogue Undone$/ })).toBeVisible()
})
