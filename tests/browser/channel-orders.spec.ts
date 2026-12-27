import { test, expect, type Page } from '@playwright/test'
import { join } from 'node:path'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const date = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
const displayDate = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const state = (page: Page) => page.evaluate(async () => (await fetch('/api/larder/state')).json())

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

async function act(page: Page, click: () => Promise<unknown>) {
  const response = page.waitForResponse(r => r.url() === origin + '/api/larder/commands' && r.request().method() === 'POST')
  await click()
  const body = await (await response).json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  return body.result
}

test('DEMAND-008 import and replay channel orders and partially ship all three channels at 1440/390', async ({ page }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('A private local entry is required.')
  try { await page.goto(entry); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname)) } catch { throw new Error('Local owner entry failed.') }
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }
  const suffix = crypto.randomUUID().slice(0, 6)
  const location = await command(page, 'location.save', { name: 'Shipping shelf ' + suffix })
  const item = await command(page, 'item.save', { sku: 'FOOT-' + suffix, name: 'Cabinet foot ' + suffix, kind: 'buy', baseUnit: 'each', standardCost: '5' })
  const customer = await command(page, 'party.save', { name: 'Fixture buyer ' + suffix, kind: 'customer' })
  const evidence = { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Verified opening count for the shipping shelf').toString('base64') }
  await command(page, 'opening.record', { locationId: location.id, countedOn: date(0), countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence, lines: [{ itemId: item.id, quantity: '11', unitCost: '5' }] })
  const wholesaleReference = 'PO-' + suffix
  let wholesale = await command(page, 'so.quote', { customerId: customer.id, customerReference: wholesaleReference, promiseDate: date(5), lines: [{ itemId: item.id, quantity: '3', unitPrice: '12' }] })
  wholesale = await command(page, 'so.confirm', { orderId: wholesale.id, version: wholesale.version })

  const fixtures = [
    { channel: 'shopify', label: 'Shopify', sourceId: 'shop-' + suffix, reference: '#SHOP-' + suffix, promiseDate: date(6), quantity: '4' },
    { channel: 'amazon', label: 'Amazon (merchant-fulfilled)', sourceId: 'mfn-' + suffix, reference: 'AMZ-' + suffix, promiseDate: date(7), quantity: '5' },
  ]
  await page.goto(origin + '/app#orders')
  await page.reload()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 })
  const channelFilter = page.getByLabel('Sales channel', { exact: true })
  await expect(channelFilter).toHaveValue('all')
  // Import opens from the header's Import button, the channel filter from the list's Filters button,
  // which folds again whenever the list is opened anew.
  const importButton = page.getByRole('button', { name: 'Import', exact: true })
  await importButton.click()
  const filters = page.getByRole('button', { name: 'Filters', exact: true })
  async function filterChannel(value: string) {
    if (await filters.getAttribute('aria-expanded') !== 'true') await filters.click()
    await channelFilter.selectOption(value)
  }
  await page.getByLabel('Import channel', { exact: true }).selectOption('shopify')
  await page.getByLabel('Import customer', { exact: true }).selectOption(customer.id)
  const { sourceId, reference, promiseDate, quantity } = fixtures[0]
  const rejected = { currency: 'USD', orders: [{ sourceId, reference, promiseDate, fulfillment: 'merchant', shippingAddress: 'Example address', lines: [{ sku: item.sku, quantity, unitPrice: '12' }] }] }
  await page.getByLabel('Order JSON file').setInputFiles({ name: 'unsupported.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rejected)) })
  await page.getByRole('button', { name: 'Import orders', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Order 1 has unsupported fields ("shippingAddress"). Nothing was imported.')
  async function importFixture(fixture: typeof fixtures[number], outcome: 'imported' | 'replayed') {
    const { channel, sourceId, reference, promiseDate, quantity } = fixture
    const content = { currency: 'USD', orders: [{ sourceId, reference, promiseDate, fulfillment: 'merchant', lines: [{ sku: item.sku, quantity, unitPrice: '12' }] }] }
    if (await importButton.getAttribute('aria-expanded') !== 'true') await importButton.click()
    await page.getByLabel('Import channel', { exact: true }).selectOption(channel)
    await page.getByLabel('Import customer', { exact: true }).selectOption(customer.id)
    await page.getByLabel('Order JSON file').setInputFiles({ name: channel + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(content)) })
    const result = await act(page, () => page.getByRole('button', { name: 'Import orders', exact: true }).click())
    expect(result.orders).toHaveLength(1)
    expect(result.orders[0].outcome).toBe(outcome)
    await expect(page.getByRole('status').filter({ hasText: outcome === 'imported' ? '1 imported, 0 already imported' : '0 imported, 1 already imported' })).toBeVisible()
    return result.orders[0]
  }
  const shopify = await importFixture(fixtures[0], 'imported')
  const amazon = await importFixture(fixtures[1], 'imported')
  for (const [index, order] of [shopify, amazon].entries()) {
    expect((await importFixture(fixtures[index], 'replayed')).id).toBe(order.id)
  }

  const orders = [
    { order: wholesale, channel: 'wholesale', label: 'Wholesale', externalReference: wholesaleReference, promiseDate: date(5), initial: '3', pick: '1', reserved: '2' },
    { ...fixtures[0], externalReference: fixtures[0].reference, order: shopify, initial: '4', pick: '2', reserved: '2' },
    { ...fixtures[1], externalReference: fixtures[1].reference, order: amazon, initial: '5', pick: '3', reserved: '1' },
  ]
  const orderLink = (order: { id: string; reference: string }) => page.locator('a[href="#orders/' + order.id + '"]', { hasText: order.reference })
  const orderRow = (order: { id: string; reference: string }) => page.getByRole('row').filter({ has: orderLink(order) })
  async function checkList(shipped: boolean) {
    await filterChannel('all')
    for (const record of orders) {
      const row = orderRow(record.order)
      await expect(row).toHaveCount(1)
      await expect(row.getByText(record.label, { exact: true })).toBeVisible()
      await expect(row.getByText(displayDate(record.promiseDate), { exact: true })).toBeVisible()
      await expect(row.getByText(record.externalReference, { exact: true })).toBeVisible()
      const shortage = record.channel === 'amazon'
      await expect(row.getByText(shortage ? 'Not available' : 'In stock', { exact: true }).first()).toBeVisible()
      await expect(row.getByText(shortage ? 'Blocked' : 'Ready to ship', { exact: true }).first()).toBeVisible()
      await expect(row.locator('[data-label="Remaining to ship"]')).toHaveText((shipped ? '2' : record.initial) + ' each · ' + item.sku)
      if (shipped) await expect(row.getByText('Part shipped', { exact: true })).toBeVisible()
    }
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 950 })
    await checkList(false)
    for (const record of orders) {
      await filterChannel(record.channel)
      for (const other of orders) await expect(orderRow(other.order)).toHaveCount(other === record ? 1 : 0)
    }
    await filterChannel('all')
    if (process.env.LARDER_SCREENSHOTS) await page.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, width + '-DEMAND-008-channels.png'), fullPage: true })
  }
  for (const record of orders) {
    await page.setViewportSize({ width: record.channel === 'amazon' ? 390 : 1440, height: 950 })
    await filterChannel(record.channel)
    await orderLink(record.order).click()
    await expect(page.getByRole('heading', { name: record.order.reference, exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Continue to pick & pack →', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Pick, pack and ship', exact: true })).toBeInViewport()
    expect(new URL(page.url()).hash).toBe('#orders/' + record.order.id)
    const picking = page.getByRole('heading', { name: 'Pick reserved stock', exact: true }).locator('..')
    const quantity = picking.getByLabel(/Cabinet foot .* at Shipping shelf /)
    await quantity.fill(record.pick)
    const picked = await act(page, () => picking.getByRole('button', { name: 'Pick', exact: true }).click())
    await expect(quantity).toHaveValue(record.reserved)
    const packed = await act(page, () => page.getByRole('button', { name: 'Mark packed' }).click())
    expect(packed.status).toBe('packed')
    await expect(quantity).toHaveValue(record.reserved)
    await expect(page.locator('.availability')).toContainText(`${record.reserved} to pick · 0 picked · ${record.pick} packed`)
    await page.getByLabel('Carrier', { exact: true }).fill('Fixture carrier')
    await page.getByLabel('Tracking', { exact: true }).fill('TRACK-' + record.channel)
    const shipRequest = page.waitForRequest(r => r.url() === origin + '/api/larder/commands' && r.method() === 'POST')
    const shipped = await act(page, () => page.getByRole('button', { name: 'Ship', exact: true }).click())
    expect(shipped.status).toBe('shipped')
    const retry = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: (await shipRequest).postDataJSON() })
    expect(retry.ok()).toBe(true)
    expect((await retry.json()).result).toEqual(shipped)
    const current = await state(page)
    const movements = current.movements.filter((m: any) => m.kind === 'shipment' && m.documentId === picked.id)
    expect(movements.map((m: any) => m.quantity)).toEqual(['-' + record.pick])
    const nextOrder = current.salesOrders.find((o: any) => o.id === record.order.id)
    expect(nextOrder.status).toBe('part shipped')
    expect(nextOrder.lines[0].shipped).toBe(record.pick)
    expect(nextOrder.reservation[0].reserved).toBe(record.reserved)
    expect(current.reservations.find((r: any) => r.demandId === record.order.id).quantity).toBe(record.reserved)
    await page.getByRole('link', { name: 'Orders', exact: true }).last().click()
  }
  await checkList(true)
  for (const [index, order] of [shopify, amazon].entries()) {
    expect((await importFixture(fixtures[index], 'replayed')).id).toBe(order.id)
  }
  const final = await state(page)
  for (const fixture of fixtures) {
    expect(final.salesOrders.filter((o: any) => o.channel === fixture.channel && o.channelImport?.sourceId === fixture.sourceId)).toHaveLength(1)
  }
  expect(final.movements.filter((m: any) => m.itemId === item.id && m.kind === 'shipment').map((m: any) => m.quantity)).toEqual(['-1', '-2', '-3'])
  expect(final.positions.find((p: any) => p.itemId === item.id && p.locationId === location.id).quantity).toBe('5')
  await checkList(true)
})
