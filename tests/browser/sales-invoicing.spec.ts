import { test, expect, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const state = (page: Page) => page.evaluate(async () => (await fetch('/api/larder/state')).json())

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', {
    headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload },
  })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

async function act(page: Page, click: () => Promise<void>) {
  const response = page.waitForResponse(r => r.url() === origin + '/api/larder/commands' && r.request().method() === 'POST')
  await click()
  const body = await (await response).json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  return body.result
}

for (const width of [1440, 390]) {
  test(`DEMAND-007 Invoice some, bulk Invoice all and filter sales by invoice status at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    const entry = process.env.LARDER_OPEN
    if (!entry) throw new Error('A private local entry is required.')
    try { await page.goto(entry); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname)) } catch { throw new Error('Local owner entry failed.') }
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
      await page.waitForURL(u => u.pathname === '/app')
    }

    const tag = crypto.randomUUID().slice(0, 6), day = new Date().toISOString().slice(0, 10)
    const location = await command(page, 'location.save', { name: `Shelf ${tag}` })
    const item = await command(page, 'item.save', { sku: `RING-${tag}`, name: 'Spacer ring', kind: 'buy', baseUnit: 'each' })
    const customer = await command(page, 'party.save', { name: `Assembly shop ${tag}`, kind: 'customer' })
    await command(page, 'opening.record', {
      locationId: location.id, countedOn: day, countedBy: 'Olive', valuationBasis: 'supplier-invoice',
      evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Counted 10 spacer rings').toString('base64') },
      lines: [{ itemId: item.id, quantity: '10', unitCost: '3' }],
    })
    async function order(quantity: string, shipped?: string) {
      const quote = await command(page, 'so.quote', { customerId: customer.id, promiseDate: day, lines: [{ itemId: item.id, quantity, unitPrice: '12' }] })
      const confirmed = await command(page, 'so.confirm', { orderId: quote.id, version: quote.version })
      if (shipped) {
        const pick = await command(page, 'shipment.pick', { orderId: confirmed.id, lines: [{ lineId: confirmed.lines[0].id, locationId: location.id, quantity: shipped }] })
        const packed = await command(page, 'shipment.pack', { shipmentId: pick.id, version: pick.version, packages: 1 })
        await command(page, 'shipment.ship', { shipmentId: packed.id, version: packed.version, carrier: 'Local freight' })
      }
      return confirmed
    }
    const partial = await order('4', '2'), first = await order('1', '1'), second = await order('2', '2'), unshipped = await order('1')
    await page.goto(origin + `/app#orders/${partial.id}`)
    await page.reload()
    await expect(page.getByRole('heading', { name: partial.reference, exact: true })).toBeVisible({ timeout: 20_000 })
    await page.getByText('Invoice some…', { exact: true }).click()
    const quantity = page.getByRole('textbox', { name: 'Line 1: Spacer ring invoice quantity' })
    await expect(page.getByText('2 each available to invoice')).toBeVisible()
    await quantity.fill('1')
    const invoice = await act(page, () => page.getByRole('button', { name: 'Record selected quantities' }).click())
    await expect(page.getByText('Partially invoiced', { exact: true })).toBeVisible()
    await page.getByText('Local invoice history', { exact: true }).click()
    await expect(page.getByText(`${invoice.reference} · USD 12.00`, { exact: false })).toBeVisible()

    await page.getByRole('link', { name: 'Orders', exact: true }).last().click()
    const row = (order: { reference: string }) => page.getByRole('row').filter({ has: page.getByRole('link', { name: order.reference, exact: true }) })
    const selector = (order: { reference: string }) => row(order).getByRole('checkbox', { name: `Invoice ${order.reference}` })
    const bulk = page.getByRole('button', { name: 'Invoice all', exact: true })
    await expect(bulk).toBeDisabled()
    await expect(selector(unshipped)).toHaveCount(0)
    await selector(first).check()
    const production = page.getByLabel('Production', { exact: true })
    await production.selectOption('not started')
    await production.selectOption('all')
    await expect(selector(first)).not.toBeChecked()
    await expect(bulk).toBeDisabled()
    await selector(first).check()
    await selector(second).check()
    const recorded = await act(page, () => bulk.click())
    expect(recorded.invoices.map((i: { orderId: string }) => i.orderId).sort()).toEqual([first.id, second.id].sort())
    await expect(row(first).getByText('Invoiced', { exact: true })).toBeVisible()
    await expect(row(second).getByText('Invoiced', { exact: true })).toBeVisible()
    await expect(row(partial).getByText('Partially invoiced', { exact: true })).toBeVisible()
    await expect(row(unshipped).getByText('Not invoiced', { exact: true })).toBeVisible()

    // Invoice status sits behind the list's Filters button.
    await page.getByRole('button', { name: 'Filters', exact: true }).click()
    const filter = page.getByLabel('Invoice status', { exact: true })
    for (const [status, visible, hidden] of [
      ['Invoiced', [first, second], [partial, unshipped]],
      ['Partially invoiced', [partial], [first, second, unshipped]],
      ['Not invoiced', [unshipped], [partial, first, second]],
    ] as const) {
      await filter.selectOption(status)
      for (const order of visible) await expect(row(order)).toBeVisible()
      for (const order of hidden) await expect(row(order)).toHaveCount(0)
    }
    await filter.selectOption('all')
    await page.getByLabel('Sort by', { exact: true }).selectOption('invoice')
    const ownRows = page.getByRole('row').filter({ has: page.locator([unshipped, partial, first, second].map(o => `a[href="#orders/${o.id}"]`).join(',')) })
    const sorted = await ownRows.locator('td:first-child > a').allTextContents()
    expect(sorted.slice(0, 2)).toEqual([unshipped.reference, partial.reference])
    const saved = await state(page)
    for (const order of [first, second, partial]) expect(saved.salesOrders.find((o: { id: string }) => o.id === order.id).invoices).toHaveLength(1)
  })
}
