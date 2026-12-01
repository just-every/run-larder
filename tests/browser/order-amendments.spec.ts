import { foreignCurrencyJourney } from '../api/foreign-currency-journey.mjs'
import { test, expect, type Browser, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freePort, freshCopy, setupLocal, startDev, stopDev } from './runtime.mjs'
const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const fixtureNow = Date.now()
const date = (days: number) => new Date(fixtureNow + days * 86400000).toISOString().slice(0, 10)
async function command(page: Page, type: string, payload: object, base = origin) {
  const response = await page.request.post(base + '/api/larder/commands', { headers: { Origin: base }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await response.json(); expect(body.ok, JSON.stringify(body.error)).toBe(true); return body.result
}
async function open(page: Page, path: string, base = origin) {
  await page.goto(base + '/app'); await page.reload()
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  await page.evaluate(path => { window.location.hash = path }, path)
  await page.waitForURL(url => url.hash === '#' + path)
}
async function shot(page: Page, stage: string) {
  if (!process.env.LARDER_SCREENSHOTS) return
  await mkdir(process.env.LARDER_SCREENSHOTS, { recursive: true })
  await page.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${page.viewportSize()!.width}-DEMAND-002-${stage}.png`), fullPage: true })
}
async function submit(page: Page, name: string, type: string) {
  const saved = page.waitForResponse(response => response.url().endsWith('/api/larder/commands') && response.request().postDataJSON()?.type === type)
  await page.getByRole('button', { name, exact: true }).click()
  const body = await (await saved).json(); expect(body.ok, JSON.stringify(body.error)).toBe(true)
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false'); return body.result
}

async function quoteOperator(page: Page, browser: Browser, suffix: string, base: string) {
  const email = `quote-operator-${suffix}@example.test`, name = `Quote operator ${suffix}`
  expect((await page.request.post(base + '/auth/invite', { headers: { Origin: base }, data: { email, displayName: name, role: 'member' } })).status()).toBe(202)
  const context = await browser.newContext({ storageState: await page.context().storageState() })
  try {
    const operator = await context.newPage()
    await operator.goto(base + '/auth/dev/enter?as=' + encodeURIComponent(email)); await operator.waitForURL(url => url.pathname === '/app')
    const id = (await (await operator.request.get(base + '/auth/session')).json()).operator.id
    await command(page, 'role.set', { operatorId: id, role: 'operator' }, base)
    return { id, name }
  } finally { await context.close() }
}

test('DEMAND-002 customer-approved split dates, prospective prices and cancellation retain shipments and incurred work at 1440/390', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('A private local owner entry is required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(url => ['/app', '/setup'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(url => url.pathname === '/app') }
  const suffix = crypto.randomUUID().slice(0, 6)
  const raw = await command(page, 'item.save', { sku: `BAR-${suffix}`, name: `Steel bar ${suffix}`, kind: 'buy', baseUnit: 'each', standardCost: '12' })
  const made = await command(page, 'item.save', { sku: `CLAMP-${suffix}`, name: `Mounting clamp ${suffix}`, kind: 'make', baseUnit: 'each', salePrice: '35' })
  const location = await command(page, 'location.save', { name: `Assembly rack ${suffix}` })
  const customer = await command(page, 'party.save', { name: `Ohio Machine Works ${suffix}`, kind: 'customer' }), vendor = await command(page, 'party.save', { name: `Steel supplier ${suffix}`, kind: 'supplier' })
  await command(page, 'bom.revise', { itemId: made.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Machine clamp', workCentre: 'Mill 1', minutes: 10 }] })
  await command(page, 'opening.record', { locationId: location.id, countedOn: date(0), countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Counted 20 steel bars').toString('base64') }, lines: [{ itemId: raw.id, quantity: '20', unitCost: '12' }] })
  let work = await command(page, 'wo.draft', { itemId: made.id, quantity: '6', requiredBy: date(5), reason: 'Ohio clamps' })
  work = await command(page, 'wo.release', { workOrderId: work.id, version: work.version })
  work = await command(page, 'wo.issue', { workOrderId: work.id, lines: [{ itemId: raw.id, locationId: location.id, quantity: '6' }] })
  work = await command(page, 'wo.output', { workOrderId: work.id, version: work.version, locationId: location.id, quantity: '2', allocations: [{ movementId: (await (await page.request.get(origin + '/api/larder/state')).json()).movements.find((m: any) => m.kind === 'issue' && m.documentId === work.id).id, quantity: '2' }] })
  const po = await command(page, 'po.draft', { supplierId: vendor.id, expectedDate: date(4), reason: 'Remaining material commitment', lines: [{ itemId: raw.id, quantity: '10', unitPrice: '12' }] })
  await command(page, 'po.approve', { poId: po.id, version: po.version })
  let order = await command(page, 'so.quote', { customerId: customer.id, promiseDate: date(5), shippingAddress: '10 Factory Lane, Dayton, OH 45402', billingAddress: 'Accounts, 10 Factory Lane, Dayton, OH 45402', lines: [{ itemId: made.id, quantity: '6', unitPrice: '35' }] })
  order = await command(page, 'so.confirm', { orderId: order.id, version: order.version })
  let shipment = await command(page, 'shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: location.id, quantity: '1' }] })
  await open(page, `orders/${order.id}`)
  await expect(page.getByRole('button', { name: 'Undo pick', exact: true })).toBeVisible()
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1000 }); await shot(page, 'undo-pick') }
  await page.getByLabel('Reason for undoing pick', { exact: true }).fill('Customer requests a revised collection')
  await submit(page, 'Undo pick', 'shipment.unpick')
  shipment = await command(page, 'shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: location.id, quantity: '1' }] })
  shipment = await command(page, 'shipment.pack', { shipmentId: shipment.id, version: shipment.version, packages: 1 })
  shipment = await command(page, 'shipment.ship', { shipmentId: shipment.id, version: shipment.version, carrier: 'Customer pickup', tracking: 'PICKUP-1' })
  await open(page, `orders/${order.id}`)
  async function fill(quantity: string, schedules: string, reason: string) {
    await page.getByLabel('Revised billing address', { exact: true }).fill('Accounts, 20 Industrial Way, Dayton, OH 45402')
    await page.getByLabel('Revised shipping address', { exact: true }).fill('20 Industrial Way, Dayton, OH 45402')
    await page.getByLabel('Line 1 agreed quantity', { exact: true }).fill(quantity)
    await page.getByLabel('Line 1 revised unit price', { exact: true }).fill('40')
    await page.getByLabel('Line 1 open delivery quantities and dates', { exact: true }).fill(schedules)
    await page.getByLabel('Customer approver', { exact: true }).fill('Alex Morgan')
    await page.getByLabel('Customer approval reference', { exact: true }).fill('Customer email OH-204')
    await page.getByLabel('Reason for revision', { exact: true }).fill(reason)
  }
  await fill('8', `3, ${date(2)}\n4, ${date(7)}`, 'Increase quantity and split delivery')
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1000 }); await shot(page, 'prepare-increase') }
  await submit(page, 'Preview order revision', 'so.changePreview')
  await expect(page.getByRole('region', { name: 'Order revision preview' })).toContainText('Changed customer promises: 1')
  await expect(page.getByRole('region', { name: 'Order revision preview' })).toContainText('Previous dates:')
  await expect(page.getByRole('region', { name: 'Order revision preview' })).toContainText('Proposed dates:')
  const impact = page.getByRole('region', { name: 'Order revision impact' })
  await expect(impact).toContainText(work.reference); await expect(impact).toContainText('$72.00'); await expect(impact).toContainText(po.reference)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    const review = page.getByRole('region', { name: 'Order revision preview' })
    const displayed = (value: string) => new Date(value + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    await expect(review).toContainText('Changed customer promises: 1')
    await expect(review).toContainText(`Previous dates: ${displayed(date(5))}`)
    await expect(review).toContainText(`Proposed dates: ${displayed(date(2))}, ${displayed(date(7))}`)
    const account = page.getByLabel('Account menu', { exact: true })
    await page.mouse.move(0, 0); await page.keyboard.press('Tab'); await account.focus()
    await expect(page.getByRole('tooltip', { name: 'Account menu' })).toBeVisible({ timeout: 100 })
    await account.blur(); await account.hover()
    await expect(account.locator('[role=tooltip]')).toHaveCSS('transition-delay', '0.3s, 0.3s')
    await expect(page.getByRole('tooltip', { name: 'Account menu' })).toBeVisible()
    await shot(page, 'impact-increase')
  }
  // Any intervening business write invalidates the review; the screen exposes it.
  await command(page, 'party.save', { name: `Unrelated customer ${suffix}`, kind: 'customer' })
  await page.reload(); await expect(page.getByText('Business records changed. Create a new preview before approval.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Apply customer-approved revision', exact: true })).toBeDisabled()
  await fill('8', `3, ${date(2)}\n4, ${date(7)}`, 'Increase quantity and split delivery')
  await submit(page, 'Preview order revision', 'so.changePreview')
  await submit(page, 'Apply customer-approved revision', 'so.changeApprove')
  await expect(page.getByRole('region', { name: 'Order revision preview' })).toHaveCount(0)
  let state = await (await page.request.get(origin + '/api/larder/state')).json()
  const changed = state.salesOrders.find((record: any) => record.id === order.id)
  expect(changed.lines[0].schedules).toEqual([{ quantity: '3', date: date(2) }, { quantity: '4', date: date(7) }])
  expect(state.shipments.find((record: any) => record.id === shipment.id).lines[0].unitPrice).toBe('35')
  await fill('1', '', 'Customer cancels remaining seven clamps')
  await submit(page, 'Preview order revision', 'so.changePreview')
  await expect(impact).toContainText('$72.00')
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1000 }); await shot(page, 'cancel-impact') }
  await submit(page, 'Apply customer-approved revision', 'so.changeApprove')
  state = await (await page.request.get(origin + '/api/larder/state')).json()
  const final = state.salesOrders.find((record: any) => record.id === order.id), retained = state.workOrders.find((record: any) => record.id === work.id)
  expect([final.lines[0].shipped, final.lines[0].cancelled]).toEqual(['1', '7'])
  expect(state.reservations.filter((record: any) => record.demandId === order.id)).toHaveLength(0)
  expect([retained.status, retained.quantity, retained.output]).toEqual(['released', '6', '2'])
  expect(state.movements.filter((record: any) => record.documentId === work.id && record.kind === 'issue')).toHaveLength(1)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 }); await open(page, `orders/${order.id}`)
    await expect(page.getByRole('region', { name: 'Order revision history' })).toContainText('Customer cancels remaining seven clamps')
    await expect(page.getByRole('region', { name: 'Order revision history' })).toContainText('Increase quantity and split delivery')
    await expect(page.getByRole('region', { name: 'Order revision preview' })).toHaveCount(0)
    await shot(page, 'retained-history')
    await open(page, 'orders')
    await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: order.reference, exact: true }) })).toContainText('$35.00')
    await shot(page, 'issued-order-value')
  }
})

test('DEMAND-005 owner reviews and approves an exact receipt reservation split at 1440/390', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    const tag = crypto.randomUUID().slice(0, 6)
    const item = await command(page, 'item.save', { sku: `synthetic-larder-${tag}`, name: `Split sheet ${tag}`, kind: 'buy', baseUnit: 'each', standardCost: '5' })
    const location = await command(page, 'location.save', { name: `Split rack ${tag}` })
    const supplier = await command(page, 'party.save', { name: `Split supplier ${tag}`, kind: 'supplier' })
    const customer = await command(page, 'party.save', { name: `Split customer ${tag}`, kind: 'customer' })
    let po = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: '2027-01-01', reason: 'Receipt split journey', lines: [{ itemId: item.id, quantity: '10', unitPrice: '5' }] })
    po = await command(page, 'po.approve', { poId: po.id, version: po.version })
    const receipt = await command(page, 'receipt.create', { poId: po.id, supplierReference: `synthetic-larder-${tag}`, lines: [{ lineId: po.lines[0].id, locationId: location.id, quantity: '10', lot: `synthetic-larder-${tag}` }] })
    const orders = []
    for (const promiseDate of ['2027-01-05', '2027-01-06']) {
      let order = await command(page, 'so.quote', { customerId: customer.id, promiseDate, lines: [{ itemId: item.id, quantity: '8', unitPrice: '12' }] })
      order = await command(page, 'so.confirm', { orderId: order.id, version: order.version, reserve: false }); orders.push(order)
    }
    for (const order of orders) await command(page, 'so.reserve', { orderId: order.id })
    await command(page, 'item.save', { ...item, standardCost: '99' })
    const state = async () => (await (await page.request.get(origin + '/api/larder/state')).json())
    const before = await state()
    await open(page, `make/po/${po.id}`)
    const panel = page.getByRole('region', { name: `Sales receipt split ${receipt.reference}`, exact: true })
    await expect(panel.getByLabel('Accepted receipt stock')).toContainText('accepted 10')
    async function prepare() {
      for (let n = 1; n <= 2; n++) {
        await panel.getByLabel(`Destination sales line ${n}`, { exact: true }).selectOption(`${orders[n - 1].id}|${orders[n - 1].lines[0].id}`)
        await panel.getByLabel(`Target reservation ${n}`, { exact: true }).fill('5')
      }
      await panel.getByLabel('Split reason', { exact: true }).fill('Share this accepted receipt equally')
      await submit(page, 'Preview reservation split', 'so.allocationPreview')
    }
    await prepare()
    const preview = panel.getByRole('region', { name: 'Reservation split preview', exact: true })
    await expect(preview).toContainText('Reservation total before: 10'); await expect(preview).toContainText('Reservation total after: 10')
    await expect(preview).toContainText('Changed customer promises: 0')
    const first = preview.locator('article').filter({ has: page.getByRole('link', { name: orders[0].reference, exact: true }) })
    const second = preview.locator('article').filter({ has: page.getByRole('link', { name: orders[1].reference, exact: true }) })
    await expect(first).toContainText('Jan 5, 2027'); await expect(first).toContainText('$56.00'); await expect(first).toContainText('$35.00')
    await expect(first).toContainText('Displaced: 3')
    await expect(second).toContainText('Jan 6, 2027'); await expect(second).toContainText('$14.00'); await expect(second).toContainText('$35.00')
    expect((await state()).reservations).toEqual(before.reservations)
    const account = page.getByLabel('Account menu', { exact: true }); await page.keyboard.press('Tab'); await account.focus()
    await expect(page.getByRole('tooltip', { name: 'Account menu' })).toBeVisible({ timeout: 100 }); await account.blur(); await account.hover()
    await expect(account.locator('[role=tooltip]')).toHaveCSS('transition-delay', '0.3s, 0.3s')
    await shot(page, 'receipt-split-review')
    await command(page, 'party.save', { name: `Unrelated split customer ${tag}`, kind: 'customer' })
    await page.reload(); await expect(panel).toContainText('Business records or the UTC day changed.')
    await expect(panel.getByRole('button', { name: 'Approve exact reservation split', exact: true })).toBeDisabled()
    await prepare()
    await panel.getByLabel('Split approval reason', { exact: true }).fill('Owner approves the reviewed equal split')
    await submit(page, 'Approve exact reservation split', 'so.allocationApprove')
    const after = await state()
    expect(after.reservations.filter((r: any) => orders.some(o => o.id === r.demandId)).map((r: any) => r.quantity)).toEqual(['5', '5'])
    expect(after.movements).toEqual(before.movements)
    expect(after.salesOrders.filter((o: any) => orders.some(order => order.id === o.id)).map((o: any) => o.promiseDate)).toEqual(['2027-01-05', '2027-01-06'])
    await page.reload(); await expect(panel.getByRole('region', { name: 'Approved reservation splits' })).toContainText('Owner approves the reviewed equal split')
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await shot(page, 'receipt-split-approved')
  }
})

// Quote alternatives evaluate the installation's entire protected capacity plan.
const isolatedQuote = test.extend<{ quoteRuntime: Awaited<ReturnType<typeof startDev>> }>({
  quoteRuntime: [async ({}, use) => {
    const parent = await mkdtemp(join(process.env.LARDER_WORK_DIR || tmpdir(), 'larder-quote-'))
    const root = join(parent, 'installation')
    let runtime: Awaited<ReturnType<typeof startDev>> | undefined
    try {
      await freshCopy(process.cwd(), root)
      const port = await freePort()
      await setupLocal(root, port)
      runtime = await startDev(root, port)
      await use(runtime)
    } finally {
      await stopDev(root, runtime)
      await rm(parent, { recursive: true, force: true, maxRetries: 5 })
    }
  }, { timeout: 600_000 }],
})

isolatedQuote('Costed quote review shows reconciled CAD terms and USD estimates at desktop and phone widths without accepting a commitment', async ({ page, browser, quoteRuntime: { origin, entry } }) => {
  const call = (type: string, payload: object) => command(page, type, payload, origin)
  const show = (path: string) => open(page, path, origin)
  await page.goto(entry); await page.waitForURL(url => ['/app', '/setup'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(url => url.pathname === '/app') }
  const suffix = crypto.randomUUID().slice(0, 6)
  const item = await call('item.save', { sku: `synthetic-larder-928-${suffix}`, name: `Wholesale part ${suffix}`, kind: 'buy', baseUnit: 'each', standardCost: '4' })
  const customer = await call('party.save', { name: `Canadian wholesale ${suffix}`, kind: 'customer' })
  const { scheduleBookings } = await (await page.request.get(origin + '/api/larder/state')).json()
  const order = await call('so.quote', { customerId: customer.id, promiseDate: '2099-12-31', lines: [{ itemId: item.id, quantity: '1.25', unitPrice: '7' }] })
  await show(`orders/${order.id}`)
  await page.getByLabel('Customer quote currency', { exact: true }).selectOption('CAD')
  await page.getByLabel('USD per customer currency unit', { exact: true }).fill('0.75')
  await page.getByLabel('Exchange rate date', { exact: true }).fill('2026-01-01')
  await page.getByLabel('Exchange rate reference', { exact: true }).fill('Recorded treasury rate 928')
  await page.getByLabel('Discount percent', { exact: true }).fill('10')
  await page.getByLabel('Customer currency freight', { exact: true }).fill('1.23')
  await page.getByLabel('Line 1 customer currency unit price', { exact: true }).fill('12.3456')
  await submit(page, 'Prepare costed options', 'so.review')
  const review = page.getByRole('region', { name: 'Costed quote review' })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await expect(review).toContainText('CAD $15.12'); await expect(review).toContainText('USD $11.34')
  await expect(review).toContainText('USD 0.75 per CAD'); await expect(review).toContainText('Recorded treasury rate 928')
  await expect(review).toContainText('Estimated cost: USD $5.00'); await expect(review).toContainText('CAD $8.45 · USD $6.34')
  await expect(page.getByLabel('Planning start UTC', { exact: true })).toHaveValue('')
  await expect(review).toContainText('Partial delivery and assumed overtime are comparisons')
  await expect(page.getByRole('button', { name: 'Confirm order and reserve stock', exact: true })).toBeDisabled()
  const account = page.getByLabel('Account menu', { exact: true })
  await page.mouse.move(0, 0); await page.keyboard.press('Tab'); await account.focus(); await expect(page.getByRole('tooltip', { name: 'Account menu' })).toBeVisible({ timeout: 100 })
  await account.blur(); await account.hover(); await expect(account.locator('[role=tooltip]')).toHaveCSS('transition-delay', '0.3s, 0.3s')
  await expect(page.getByRole('tooltip', { name: 'Account menu' })).toBeVisible()
  await page.mouse.move(0, 0)
  await shot(page, 'costed-quote-review')
  await page.setViewportSize({ width: 390, height: 1000 })
  await shot(page, 'costed-quote-review')
  await page.setViewportSize({ width: 1440, height: 1000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.reload(); await expect(review).toContainText('CAD $15.12')
  await expect(page.getByLabel('Customer quote currency', { exact: true })).toHaveValue('CAD')
  await page.getByRole('button', { name: 'Discard preparation', exact: true }).click()
  await expect(review).toContainText('CAD $15.12')
  await expect(page.getByLabel('Reason to discard preparation', { exact: true })).toBeFocused()
  await page.getByLabel('Reason to discard preparation', { exact: true }).fill('Proceed with original USD quote instead')
  await submit(page, 'Discard preparation', 'so.reviewClear')
  await expect(review).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Confirm order and reserve stock', exact: true })).toBeEnabled()
  const state = await (await page.request.get(origin + '/api/larder/state')).json(), retained = state.salesOrders.find((row: any) => row.id === order.id)
  expect(retained.status).toBe('quote'); expect(retained.lines[0].unitPrice).toBe('7')
  expect(retained.quoteReviewHistory[0].totalUsdAmount).toBe('11.34')
  expect(retained.quoteReviewHistory[0].disposition.reason).toBe('Proceed with original USD quote instead')
  expect(retained.quoteReviewHistory[0].disposition.actorId).toBe(retained.reviewClearedBy)
  expect(state.scheduleBookings).toEqual(scheduleBookings)
  expect(state.reservations.filter((row: any) => row.demandId === order.id)).toHaveLength(0)

  const raw = await call('item.save', { sku: `synthetic-larder-929-raw-${suffix}`, name: `Limited blanks ${suffix}`, kind: 'buy', baseUnit: 'each', standardCost: '10' })
  const made = await call('item.save', { sku: `synthetic-larder-929-made-${suffix}`, name: `Quoted assembly ${suffix}`, kind: 'make', baseUnit: 'each' })
  const supplier = await call('party.save', { name: `Blank supplier ${suffix}`, kind: 'supplier' }), location = await call('location.save', { name: `Comparison rack ${suffix}` })
  const centre = `Comparison mill ${suffix}`
  await call('bom.revise', { itemId: made.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Prepare assembly', workCentre: centre, setupMinutes: 60, runMinutes: 60, requiredSkills: ['comparison-milling'] }] })
  await call('opening.record', { locationId: location.id, countedOn: '2026-01-01', countedBy: 'Owner', valuationBasis: 'standard-cost', evidence: { name: 'synthetic-larder-929.txt', contentType: 'text/plain', base64: Buffer.from('Four counted blanks').toString('base64') }, lines: [{ itemId: raw.id, quantity: '4', unitCost: '10' }] })
  let purchase = await call('po.draft', { supplierId: supplier.id, expectedDate: '2099-11-24', reason: 'Only two replenishment blanks', lines: [{ itemId: raw.id, quantity: '2', unitPrice: '10' }] })
  purchase = await call('po.approve', { poId: purchase.id, version: purchase.version })
  const email = `comparison-machinist-${suffix}@example.test`, machinistName = `Comparison machinist ${suffix}`
  const invite = await page.request.post(origin + '/auth/invite', { headers: { Origin: origin }, data: { email, displayName: machinistName, role: 'member' } })
  expect(invite.status()).toBe(202)
  const context = await browser.newContext({ storageState: await page.context().storageState() })
  let machinistId: string
  try {
    const member = await context.newPage()
    await member.goto(origin + '/auth/dev/enter?as=' + encodeURIComponent(email))
    await member.waitForURL(u => u.pathname === '/app')
    const { operator } = await (await member.request.get(origin + '/auth/session')).json()
    machinistId = operator.id
  } finally { await context.close() }
  await call('role.set', { operatorId: machinistId, role: 'operator' })
  const definition = { name: centre, timeZone: 'UTC', effectiveFrom: '2099-11-23', effectiveTo: '2099-12-31', shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 480, end: 720 }], capacity: 1, efficiency: 100, reason: 'Four recorded hours per day' }
  const machine = await call('capacity.machine', definition)
  const labor = await call('capacity.labor', { ...definition, name: `Qualified milling person ${suffix}`, operatorIds: [machinistId], skills: ['comparison-milling'] })
  let busy = await call('wo.draft', { itemId: made.id, quantity: '2', requiredBy: '2099-11-23', plannedStart: '2099-11-23', reason: 'Existing customer commitment' })
  busy = await call('wo.release', { workOrderId: busy.id, version: busy.version })
  const madeQuote = await call('so.quote', { customerId: customer.id, promiseDate: '2099-12-01', lines: [{ itemId: made.id, quantity: '4', unitPrice: '100' }] })
  const baseline = await (await page.request.get(origin + '/api/larder/state')).json()
  await show(`orders/${madeQuote.id}`)
  await page.getByLabel('Customer quote currency', { exact: true }).selectOption('CAD')
  await page.getByLabel('USD per customer currency unit', { exact: true }).fill('0.75')
  await page.getByLabel('Exchange rate date', { exact: true }).fill('2026-01-01')
  await page.getByLabel('Exchange rate reference', { exact: true }).fill('Recorded comparison rate')
  await page.getByLabel('Estimated labor tariff USD per hour', { exact: true }).fill('30')
  await page.getByLabel('Estimated machine tariff USD per hour', { exact: true }).fill('10')
  await page.getByLabel('Estimated overhead tariff USD per hour', { exact: true }).fill('5')
  await page.getByLabel('Planning start UTC', { exact: true }).fill('2099-11-23T00:00')
  await page.getByLabel('Line 1 first delivery quantity', { exact: true }).fill('2')
  await page.getByLabel('Remainder starts no earlier than', { exact: true }).fill('2099-11-25')
  await page.getByLabel('Assumed overtime machine', { exact: true }).selectOption(machine.id)
  await page.getByLabel('Assumed overtime person calendar', { exact: true }).selectOption(labor.id)
  await page.getByLabel('Assumed overtime start UTC', { exact: true }).fill('2099-11-24T12:00')
  await page.getByLabel('Assumed overtime end UTC', { exact: true }).fill('2099-11-24T14:00')
  await page.getByLabel('Additional overtime tariff USD per hour', { exact: true }).fill('15')
  await page.getByLabel('Overtime assumption reason', { exact: true }).fill('Planning assumption only; separate approval required')
  await submit(page, 'Prepare costed options', 'so.review')
  await page.reload(); await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  const split = review.getByRole('row', { name: 'Dated partial delivery', exact: true }), overtime = review.getByRole('row', { name: 'Assumed overtime delivery', exact: true })
  const displayed = (value: string) => new Date(value + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  await expect(split).toContainText('Cost: USD $310.00'); await expect(split).toContainText('CAD −$13.33 · USD −$10.00')
  await expect(split).toContainText(displayed('2099-11-24')); await expect(split).toContainText(displayed('2099-11-25'))
  await expect(split).toContainText(`${made.name} · 2 · first`); await expect(split).toContainText(`${made.name} · 2 · remainder`)
  await expect(split).toContainText('stock · 2'); await expect(split).toContainText(`${purchase.reference} · purchase · 2`)
  await expect(split).toContainText(`${centre} · ${machinistName}`)
  await expect(split).toContainText('2099-11-23T11:00:00.000Z to 2099-11-23T12:00:00.000Z')
  await expect(overtime).toContainText('Cost: USD $280.00'); await expect(overtime).toContainText('USD $20.00')
  await expect(overtime).toContainText(displayed('2099-11-24')); await expect(overtime).toContainText('Assumption only; separate overtime authorization required.')
  await expect(review.getByRole('row', { name: 'Earliest full batch', exact: true })).toContainText('Cost: USD $265.00')
  await expect(review).toContainText('labor USD 30, machine USD 10, overhead USD 5')
  await expect(review.getByRole('row', { name: 'Immediate full delivery', exact: true })).toHaveCount(0)
  await review.getByText('Unavailable comparisons', { exact: true }).click()
  await expect(review).toContainText('The full quantity cannot finish on the planning start day')
  await expect(page.getByRole('button', { name: 'Confirm order and reserve stock', exact: true })).toBeDisabled()
  await shot(page, 'costed-delivery-comparison')
  await page.setViewportSize({ width: 390, height: 1000 })
  await shot(page, 'costed-delivery-comparison')
  await page.setViewportSize({ width: 1440, height: 1000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const after = await (await page.request.get(origin + '/api/larder/state')).json()
  for (const key of ['workOrders', 'purchaseOrders', 'reservations', 'movements', 'positions', 'scheduleBookings', 'machineCalendars', 'laborCalendars']) expect(after[key], key).toEqual(baseline[key])
  // Extend the existing commercial sanity journey through the real native HTTP
  // door, then read the accepted CAD order and its retained local invoices.
  const request = async (path: string) => {
    const response = await page.request.get(origin + path)
    return { status: response.status(), json: () => response.json(), text: () => response.text() }
  }
  const fx = await foreignCurrencyJourney({
    command: async (type: string, payload: object, opts: any = {}) => {
      const response = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: opts.commandId ?? crypto.randomUUID(), type, payload } })
      const body = await response.json()
      if (opts.error) { expect(body.ok).toBe(false); expect(body.error.code).toBe(opts.error); return body }
      expect(body.ok, JSON.stringify(body.error)).toBe(true); return body.result
    }, state: async () => (await request('/api/larder/state')).json(), request,
  }, `synthetic-larder-909-${suffix}`)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await show(`orders/${fx.orderId}`)
  const lines = page.locator('.lines-card')
  await expect(lines).toContainText('CAD 19,800.00 · USD 14,324.43')
  await expect(lines).toContainText('Recorded rate 0.723456 USD per CAD')
  await expect(lines).toContainText('Net shipped: CAD 19,800.00 · USD 14,324.43')
  await expect(lines).toContainText('Locally invoiced: CAD 19,800.00 · USD 14,324.43')
  await page.getByText('Local invoice history', { exact: true }).click()
  await expect(lines).toContainText('CAD 9,900.00 · USD 7,162.21')
  await expect(lines).toContainText('USD −$7,162.21'.replace('$', ''))
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await shot(page, 'foreign-currency-allocated-invoices')
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await show('orders')
  await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: (await (await request('/api/larder/state')).json()).salesOrders.find((o: any) => o.id === fx.orderId).reference, exact: true }) })).toContainText('CAD 19,800.00 · USD 14,324.43')
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1000 }); await shot(page, 'foreign-currency-order-list') }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await show('handoff/margins')
  await page.getByLabel('Sales order', { exact: true }).selectOption(fx.orderId)
  await page.getByRole('button', { name: 'Apply report filters', exact: true }).click()
  await expect(page.locator('main')).toContainText('$14,324.43 revenue')
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1000 }); await shot(page, 'foreign-currency-margin') }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await show(`handoff/${fx.handoffId}`)
  await shot(page, 'foreign-currency-handoff')
  await page.setViewportSize({ width: 390, height: 1000 }); await shot(page, 'foreign-currency-handoff')

})

isolatedQuote('DEMAND-001 accept a reviewed ship date and read its booked work and resources at desktop and phone widths', async ({ page, browser, quoteRuntime: { origin, entry } }) => {
  const call = (type: string, payload: object) => command(page, type, payload, origin)
  await page.goto(entry); await page.waitForURL(url => ['/app', '/setup'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(url => url.pathname === '/app') }
  const suffix = crypto.randomUUID().slice(0, 6)
  const raw = await call('item.save', { sku: `BOOK-RAW-${suffix}`, name: 'Stock for booked quote', kind: 'buy', baseUnit: 'each' })
  const made = await call('item.save', { sku: `BOOK-MADE-${suffix}`, name: 'Product for booked quote', kind: 'make', baseUnit: 'each' })
  const location = await call('location.save', { name: `Ship date rack ${suffix}` })
  const customer = await call('party.save', { name: `Ship date customer ${suffix}`, kind: 'customer' })
  const machine = `Ship date mill ${suffix}`
  await call('bom.revise', { itemId: made.id, components: [{ itemId: raw.id, quantity: '2' }], routing: [{ name: 'Finish quoted batch', workCentre: machine, minutes: 60, requiredSkills: ['quote-milling'] }] })
  await call('opening.record', { locationId: location.id, countedOn: date(0), countedBy: 'Olive', valuationBasis: 'standard-cost', evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Counted four units').toString('base64') }, lines: [{ itemId: raw.id, quantity: '4', unitCost: '4' }] })
  const state = async () => (await page.request.get(origin + '/api/larder/state')).json()
  const operator = await quoteOperator(page, browser, suffix, origin)
  const calendar = { timeZone: 'UTC', effectiveFrom: date(0), effectiveTo: date(60), shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 480, end: 720 }], capacity: 1, efficiency: 100, reason: 'Ordinary hours' }
  await call('capacity.machine', { ...calendar, name: machine })
  await call('capacity.labor', { ...calendar, name: `Ship date shift ${suffix}`, operatorIds: [operator.id], skills: ['quote-milling'] })
  const quote = await call('so.quote', { customerId: customer.id, promiseDate: date(30), lines: [{ itemId: made.id, quantity: '2', unitPrice: '100' }] })
  await open(page, `orders/${quote.id}`, origin)
  await page.getByLabel('Planning start UTC', { exact: true }).fill(date(25) + 'T00:00')
  const prepared = await submit(page, 'Prepare costed options', 'so.review')
  const option = prepared.quoteReview.options.find((option: any) => option.kind === 'full-batch')
  expect(option, JSON.stringify(prepared.quoteReview.rejected)).toBeDefined()
  expect(option.bookingBlock).toBeNull()
  await page.setViewportSize({ width: 390, height: 1000 })
  const accepted = await submit(page, 'Accept earliest full batch', 'so.confirm')
  expect(accepted.promiseDate).toBe(option.shipDate)
  await page.reload()
  const booked = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Booked quote ship date', exact: true }) })
  await expect(booked).toContainText('Earliest full batch')
  await expect(booked).toContainText(machine)
  await expect(booked).toContainText(operator.name)
  await expect(booked).toContainText('Stock for booked quote reserved at')
  const workId = accepted.quotePromise.work[0].workOrderId
  await expect(booked.getByRole('link')).toHaveAttribute('href', `#make/wo/${workId}`)
  const after = await state()
  expect(after.reservations.filter((r: any) => r.demandId === workId)).toMatchObject([{ quantity: '4', locationId: location.id }])
  expect(after.scheduleBookings.filter((b: any) => b.orderId === quote.id)).toHaveLength(1)
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect(booked).toBeVisible()
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
})
