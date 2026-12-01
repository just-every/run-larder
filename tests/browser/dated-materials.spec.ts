import { test, expect, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const today = Date.now()
const date = (days: number) => new Date(today + days * 86400000).toISOString().slice(0, 10)
const displayDate = (days: number) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(date(days)))
const state = async (page: Page) => (await page.request.get(origin + '/api/larder/state')).json()

async function command(page: Page, type: string, payload: object) {
  const res = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await res.json(); expect(body.ok, JSON.stringify(body.error)).toBe(true); return body.result
}

test('MRP-006 planner drafts one of two dated purchases after an ETA change forces fresh review, then drafts dated work', async ({ page, browser }) => {
  if (!process.env.LARDER_OPEN) throw new Error('A private local entry is required.')
  try { await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname)) } catch { throw new Error('Local owner entry failed.') }
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app')
  }
  const suffix = crypto.randomUUID().slice(0, 6)
  const item = (code: string, name: string, kind: 'buy' | 'make', baseUnit: string) =>
    command(page, 'item.save', { sku: `${code}-${suffix}`, name: `${name} ${suffix}`, kind, baseUnit })
  const raw = await item('MRP-BUY', 'Aluminum stock', 'buy', 'kg')
  const component = await item('MRP-PART', 'Fastener', 'buy', 'each')
  const finished = await item('MRP-MAKE', 'Fixture', 'make', 'each')
  const supplier = await command(page, 'party.save', { name: `Aluminum supplier ${suffix}`, kind: 'supplier' })
  const customer = await command(page, 'party.save', { name: `Fixture customer ${suffix}`, kind: 'customer' })
  await command(page, 'partyItem.save', { partyId: supplier.id, itemId: raw.id, partyCode: 'AL-1', leadDays: 3, price: '2', preferred: true })
  const bom = await command(page, 'bom.revise', { itemId: finished.id, components: [{ itemId: component.id, quantity: '1' }], routing: [{ name: 'Machine', minutes: 1440 }] })
  const order = async (itemId: string, quantity: string, due: number) => {
    const quote = await command(page, 'so.quote', { customerId: customer.id, promiseDate: date(due), lines: [{ itemId, quantity }] })
    return command(page, 'so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  }
  const early = await order(raw.id, '3.25', 10), later = await order(raw.id, '7.5', 20), made = await order(finished.id, '2', 25)
  const incoming = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: date(15), reason: 'Existing material supply', lines: [{ itemId: raw.id, quantity: '2.25', unitPrice: '2' }] })
  const approved = await command(page, 'po.approve', { poId: incoming.id, version: incoming.version })

  const email = `dated-planner-${suffix}@example.test`
  const invite = await page.request.post(origin + '/auth/invite', { headers: { Origin: origin }, data: { email, displayName: 'Material Planner', role: 'member' } })
  expect(invite.status()).toBe(202)
  const context = await browser.newContext({ storageState: await page.context().storageState() })
  try {
    const planner = await context.newPage()
    await planner.goto(origin + '/auth/dev/enter?as=' + encodeURIComponent(email))
    await planner.waitForURL(u => u.pathname === '/app')
    const native = await (await planner.request.get(origin + '/auth/session')).json()
    await command(page, 'role.set', { operatorId: native.operator.id, role: 'planner' })
    expect((await state(planner)).actor.role).toBe('planner')
    await planner.goto(origin + '/app#make/plan'); await planner.reload()

    const shortages = planner.locator('section.card').filter({ has: planner.getByRole('heading', { name: 'Dated material shortages', exact: true }) })
    const forItem = (sku: string) => shortages.getByRole('row').filter({ hasText: sku })
    const row = (sku: string, reference: string) => forItem(sku).filter({ has: planner.getByRole('link', { name: reference, exact: true }) })
    const check = async (r: ReturnType<typeof row>, quantity: string, unit: string, release: number, receipt: number) => {
      await expect(r.locator('td').nth(3)).toHaveText(`${quantity} ${unit}`)
      await expect(r.getByText(`Release ${displayDate(release)}`, { exact: true })).toBeVisible()
      await expect(r.getByText(`Receipt ${displayDate(receipt)}`, { exact: true })).toBeVisible()
    }
    const laterRow = row(raw.sku, later.reference)
    for (const width of [1440, 390]) {
      await planner.setViewportSize({ width, height: 1000 })
      await expect(forItem(raw.sku)).toHaveCount(2)
      await check(row(raw.sku, early.reference), '3.25', 'kg', 7, 10)
      await check(laterRow, '5.25', 'kg', 17, 20)
    }
    const reviewPurchase = laterRow.getByText('Review purchase draft', { exact: true })
    const price = laterRow.getByLabel('Unit price (USD)', { exact: true }), reason = laterRow.getByLabel('Draft reason', { exact: true })
    const submit = laterRow.getByRole('button', { name: 'Draft purchase order', exact: true })
    await reviewPurchase.click(); await price.fill('2.75'); await reason.fill('Cover the later order')
    await command(page, 'po.revise', { poId: approved.id, version: approved.version, expectedDate: date(22), note: 'Supplier delayed shipment' })
    const staleResponse = planner.waitForResponse(res => res.url() === origin + '/api/larder/commands' && res.request().method() === 'POST')
    await submit.click()
    expect((await (await staleResponse).json()).error.code).toBe('STALE')
    await expect(shortages.getByRole('status')).toContainText('Refresh the dated shortages')
    expect((await state(planner)).purchaseOrders.filter((po: any) => po.lines.some((line: any) => line.itemId === raw.id)).map((po: any) => po.id)).toEqual([incoming.id])

    const refresh = shortages.getByRole('button', { name: 'Refresh dated shortages', exact: true })
    await expect(refresh).toBeEnabled()
    const renamed = await command(page, 'item.save', { ...raw, name: `Aluminum sheet ${suffix}` })
    await refresh.click()
    await check(row(raw.sku, early.reference), '3.25', 'kg', 7, 10)
    await check(laterRow, '7.5', 'kg', 17, 20)
    await expect(laterRow).toContainText(renamed.name)
    await expect(submit).toBeHidden()
    await reviewPurchase.click(); await expect(price).toHaveValue(''); await price.fill('2.75'); await reason.fill('Reviewed the late supplier ETA')
    await expect(laterRow.getByText('Price per kg', { exact: true })).toBeVisible()
    await submit.click()
    await planner.waitForURL(u => u.hash.startsWith('#make/po/'))
    const purchase = (await state(planner)).purchaseOrders.find((po: any) => po.datedPlan?.requirement.itemId === raw.id)
    expect(purchase).toMatchObject({ status: 'draft', supplierId: supplier.id, preparedBy: native.operator.id, expectedDate: date(20), requiredBy: date(20),
      lines: [{ itemId: raw.id, quantity: '7.5', unitPrice: '2.75', expectedDate: date(20) }],
      datedPlan: { requirement: { documentId: later.id, lineId: later.lines[0].id }, suggestion: { releaseOn: date(17), receiptOn: date(20) } } })
    const provenance = planner.getByRole('region', { name: 'Reviewed material requirement', exact: true })
    await expect(provenance.getByRole('link', { name: later.reference, exact: true })).toHaveAttribute('href', `#orders/${later.id}`)
    await expect(provenance).toContainText(`Release ${displayDate(17)}`)
    await expect(provenance).toContainText(`Receipt ${displayDate(20)}`)

    await planner.getByRole('link', { name: 'Shortages', exact: true }).click()
    await expect(laterRow.getByRole('link', { name: purchase.reference, exact: true })).toHaveAttribute('href', `#make/po/${purchase.id}`)
    await expect(laterRow.getByText('Review purchase draft', { exact: true })).toHaveCount(0)
    await expect(row(raw.sku, early.reference).getByText('Review purchase draft', { exact: true })).toBeVisible()
    const dependent = row(component.sku, made.reference)
    await expect(dependent).toContainText(`Via ${finished.name} rev ${bom.revision}`)
    const workRow = row(finished.sku, made.reference)
    await check(workRow, '2', 'each', 23, 25)
    await workRow.getByText('Review work draft', { exact: true }).click()
    await workRow.getByLabel('Draft reason', { exact: true }).fill('Prepare the fixture batch')
    await workRow.getByRole('button', { name: 'Draft work order', exact: true }).click()
    await planner.waitForURL(u => u.hash.startsWith('#make/wo/'))
    const work = (await state(planner)).workOrders.find((w: any) => w.itemId === finished.id)
    expect(work).toMatchObject({ status: 'draft', preparedBy: native.operator.id, quantity: '2', plannedStart: date(23), requiredBy: date(25), datedPlan: { requirement: { documentId: made.id } } })
    await expect(provenance.getByRole('link', { name: made.reference, exact: true })).toBeVisible()
    await expect(provenance).toContainText(`Release ${displayDate(23)}`)
    await expect(provenance).toContainText(`Receipt ${displayDate(25)}`)
  } finally { await context.close() }
})
