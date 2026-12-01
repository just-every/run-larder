import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const names = ['products.csv', 'materials.csv', 'recipes.csv', 'batches.csv', 'sales-orders.csv']

test('MOVE-001 Katana file upload shows rejected lines and the valuation before approval', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN)
  await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }
  await page.goto(origin + '/app#more/move-in')
  const settled = async () => {
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  await settled()
  await page.getByLabel('Source system').selectOption('katana')
  const form = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Preview a Katana export', exact: true }) })
  await form.getByText('Katana CSV filenames and columns').click()
  await expect(form.getByRole('row').filter({ hasText: 'batches.csv' })).toContainText('Stock value')
  const files = await Promise.all(names.map(async name => ({ name, mimeType: 'text/csv', buffer: await readFile(join('fixtures/katana', name)) })))
  await form.getByLabel('Label', { exact: true }).fill('Invalid encoding')
  await form.getByLabel('Katana CSV files').setInputFiles({ name: 'products.csv', mimeType: 'text/csv', buffer: Buffer.from([0xff]) })
  await form.getByRole('button', { name: 'Preview move-in' }).click()
  await expect(form.getByRole('alert')).toContainText('Save it as a UTF-8 CSV')
  const mismatch = files.map(file => file.name !== 'batches.csv' ? file : { ...file, buffer: Buffer.from(file.buffer.toString('utf8').replace('37.11', '37.12')) })
  const preview = async (label: string, upload: typeof files) => {
    await form.getByLabel('Label', { exact: true }).fill(label)
    await form.getByLabel('Katana CSV files').setInputFiles(upload)
    await form.getByLabel('Opening count date').fill('2026-10-01')
    await form.getByLabel('Counted by').fill('Olive')
    await form.getByLabel('Valuation basis').selectOption('owner-estimate')
    await form.getByRole('button', { name: 'Preview move-in' }).click()
    await settled()
  }
  await preview('Katana with a difference', mismatch)
  const valuation = page.getByRole('region', { name: 'Stock valuation' })
  await expect(valuation).toContainText('−$0.01')
  await expect(valuation).toContainText('Difference blocks cutover')
  await expect(page.getByRole('row').filter({ hasText: 'KSO-109' })).toContainText('UNKNOWN')

  await page.setViewportSize({ width: 390, height: 1000 })
  await preview('Katana October move-in', files)
  await expect(valuation).toContainText('Matched to the cent')
  await expect(valuation).toContainText('$74.08')
  await valuation.getByText('4 opening values as of 2026-10-01, 4 lot positions').click()
  await expect(valuation.getByText(/lot CADDY-14 at Studio/)).toBeVisible()
  await page.getByText('Open sales orders to import', { exact: true }).click()
  await expect(page.getByText(/KSO-108 · due .*2 × K-CADDY/)).toBeVisible()
  const confirm = page.getByRole('button', { name: 'Commit, leaving 1 rejected row out' })
  await confirm.click()
  await settled()
  const review = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Katana October move-in Committed' }) })
  await expect(review.getByRole('heading', { name: 'Katana files' })).toBeVisible()
  await page.goto(origin + '/app#orders')
  const imported = page.getByRole('row').filter({ hasText: 'Katana KSO-108' })
  await expect(imported).toBeVisible()
  await imported.getByRole('link', { name: /^SO-/ }).click()
  await expect(page.locator('.page-head')).toContainText('Katana KSO-108')
  await page.goto(origin + '/app#more/move-in')
  await expect(review).toBeVisible()
  await review.getByLabel('Reason').fill('Browser rehearsal')
  await review.getByRole('button', { name: 'Undo move-in' }).click()
  await settled()
  await expect(page.getByRole('heading', { name: 'Katana October move-in Undone' })).toBeVisible()
})
