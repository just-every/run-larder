import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('MOVE-001 owner reviews Katana row errors and stock value before committing', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN)
  await page.waitForURL(url => ['/setup', '/app'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(url => url.pathname === '/app')
  }
  await page.getByLabel('Account menu', { exact: true }).click()
  await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('link', { name: /^Move in / }).click()
  await page.getByLabel('Source system', { exact: true }).selectOption('katana')
  const form = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Preview a Katana export' }) })
  const upload = await Promise.all(['items.csv', 'recipes.csv', 'stock.csv', 'sales-orders.csv'].map(async name => {
    const buffer = await readFile(join('fixtures/katana', name))
    return { name, mimeType: 'text/csv', buffer }
  }))
  const missingVariant = '504,999,601,Katana dispatch,UNKNOWN-LOT,3,2.25\n'
  const preview = async (label: string, files: typeof upload) => {
    await form.getByLabel('Label', { exact: true }).fill(label)
    await form.getByLabel('Katana CSV files').setInputFiles(files)
    await form.getByLabel('Opening count date', { exact: true }).fill('2026-12-01')
    await form.getByLabel('Counted by', { exact: true }).fill('Olive')
    await form.getByLabel('Valuation basis', { exact: true }).selectOption('standard-cost')
    await form.getByRole('button', { name: 'Preview move-in', exact: true }).click()
    return page.getByRole('region', { name: 'Stock valuation' })
  }
  const messy = await preview('Katana discrepancy', upload.map(f => f.name === 'stock.csv' ? { ...f, buffer: Buffer.concat([f.buffer, Buffer.from(missingVariant)]) } : f))
  await expect(messy).toContainText('−$6.75')
  await expect(messy).toContainText('Variant 999 is missing')
  const state = async () => (await page.request.get('/api/larder/state')).json()
  expect((await state()).items.some((i: {sku: string}) => i.sku === 'KAT-TRAY')).toBe(false)

  const clean = await preview('Katana approved opening', upload)
  await expect(clean).toContainText('Matched to the cent')
  await expect(clean).toContainText('$77.48')
  await expect(page.getByRole('row', { name: /recipes\.csv.*402.*Variant 999/ })).toBeVisible()
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.getByRole('button', { name: 'Commit, leaving 1 rejected rows out' }).click()
  await expect(page.getByRole('heading', { name: 'Katana approved opening Committed' })).toBeVisible()
  const committed = await state()
  expect(committed.items.some((i: {sku: string}) => i.sku === 'KAT-TRAY')).toBe(true)
  expect(committed.salesOrders.some((o: {sourceReference: string}) => o.sourceReference === 'SO-KAT-104')).toBe(true)
  await page.getByLabel('Reason', { exact: true }).fill('End of rehearsal')
  await page.getByRole('button', { name: 'Undo move-in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Katana approved opening Undone' })).toBeVisible()
})
