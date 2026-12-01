import { test, expect, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', {
    headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload },
  })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

test('COST-005 reviews and locks the chosen month, then shows receipt charges and reversals in the posting month', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN)
  await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }

  await page.goto(origin + '/app#handoff')
  await page.getByRole('link', { name: 'Inventory period close' }).click()
  await page.getByLabel('Month (UTC)').fill('2001-01')
  await page.getByRole('button', { name: 'Review month' }).click()
  await expect(page.getByRole('heading', { name: '2001-01 costing totals' })).toBeVisible()
  for (const account of ['Inventory', 'Work in progress', 'Cost of goods sold']) {
    await page.getByLabel(`${account} ledger USD`).fill('0.00')
    await page.getByLabel(`${account} ledger reference`).fill(`Control ${account}`)
  }
  await page.getByLabel('Close reason').fill('Initial month with no postings')
  await page.getByRole('button', { name: 'Close costing month' }).click()
  await expect(page.getByRole('button', { name: '2001-01 closed' })).toBeVisible()
  await expect(page.getByText('Control Work in progress')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Close costing month' })).toHaveCount(0)

  const suffix = crypto.randomUUID().slice(0, 6)
  const today = new Date().toISOString().slice(0, 10)
  const item = await command(page, 'item.save', { sku: `CLOSE-${suffix}`, name: 'Receipt cost stock', kind: 'buy', baseUnit: 'each' })
  const location = await command(page, 'location.save', { name: `Costing shelf ${suffix}` })
  const supplier = await command(page, 'party.save', { name: `Freight supplier ${suffix}`, kind: 'supplier' })
  let po = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: today, reason: 'New material', lines: [{ itemId: item.id, quantity: '2', unitPrice: '5' }] })
  po = await command(page, 'po.approve', { poId: po.id, version: po.version })
  await command(page, 'receipt.create', { poId: po.id, supplierReference: 'Freight delivery', lines: [{ lineId: po.lines[0].id, locationId: location.id, quantity: '2', lot: `Lot-${suffix}`, inspection: 'accept' }] })

  await page.goto(origin + `/app#make/po/${po.id}`)
  await page.reload()
  const evidence = { name: 'freight.txt', mimeType: 'text/plain', buffer: Buffer.from('Supplier freight evidence') }
  const prepare = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^Prepare allocation$/ }) })
  await prepare.locator('summary').click()
  await prepare.getByLabel('Charge kind').selectOption('freight')
  await prepare.getByLabel('Allocation basis').selectOption('quantity')
  await prepare.getByLabel('Signed charge amount').fill('2')
  await prepare.getByLabel('Charge reference').fill('Freight allocation')
  await prepare.getByRole('checkbox', { name: /Receipt cost stock/ }).check()
  await prepare.getByLabel('Decision reason', { exact: true }).fill('Record supplier freight')
  await prepare.getByLabel('Evidence file', { exact: true }).setInputFiles(evidence)
  await prepare.getByRole('button', { name: 'Prepare allocation' }).click()
  const charge = page.getByRole('region', { name: 'Allocation Freight allocation', exact: true })
  await charge.getByLabel('Approval reason').fill('Reviewed freight')
  await charge.getByRole('button', { name: 'Approve exact allocation' }).click()
  await charge.getByText('Reverse approved charge', { exact: true }).click()
  await charge.getByLabel('Reversal reference').fill('Freight reversal')
  await charge.getByLabel('Decision reason').fill('Supplier credited freight')
  await charge.getByLabel('Evidence file').setInputFiles(evidence)
  await charge.getByRole('button', { name: 'Post full reversal' }).click()
  await expect(page.getByRole('region', { name: 'Allocation Freight reversal' })).toBeVisible()

  await page.getByRole('link', { name: 'inventory period close' }).click()
  await page.getByLabel('Month (UTC)').fill(today.slice(0, 7))
  await page.getByRole('button', { name: 'Review month' }).click()
  await expect(page.getByRole('link', { name: 'Freight allocation', exact: true })).toBeVisible()
  await expect(page.getByRole('row', { name: /Freight reversal/ })).toContainText('−$2.00')
  await page.getByRole('link', { name: 'Handoff batches', exact: true }).click()
  await page.getByRole('button', { name: 'Prepare handoff batch', exact: true }).click()
  await expect(page.getByRole('columnheader', { name: 'Posting date (UTC)' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Freight reversal/ }).getByRole('link', { name: /^HO-/ })).toBeVisible()
  await page.getByRole('link', { name: 'Inventory period close', exact: true }).click()
  await page.getByRole('button', { name: '2001-01 closed' }).click()
  await expect(page.getByText('Control Work in progress')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Freight allocation', exact: true })).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 900 })
  await expect(page.getByRole('heading', { name: '2001-01 costing totals' })).toBeVisible()
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})
