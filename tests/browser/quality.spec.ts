import { test, expect, type Page } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const today = new Date().toISOString().slice(0, 10)
async function command(page: Page, type: string, payload: object) {
  const res = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await res.json(); expect(body.ok, JSON.stringify(body.error)).toBe(true); return body.result
}
async function settled(page: Page) { await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 }); await expect(page.getByRole('alert')).toHaveCount(0) }
async function shot(page: Page, name: string) {
  if (!process.env.LARDER_SCREENSHOTS) return
  await mkdir(process.env.LARDER_SCREENSHOTS, { recursive: true })
  await page.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${page.viewportSize()!.width}-TRACE-004-${name}.png`), fullPage: true })
}
const form = (page: Page, title: string) => page.locator('form').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const card = (page: Page, title: string) => page.locator('section.card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const open = async (page: Page, hash: string) => { await page.goto(origin + `/app#${hash}`); await page.reload(); await settled(page) }

test('TRACE-004 define and approve a fill-weight plan, record passing and failing batches, see the dispatch hold, retest and release at 1440/390', async ({ page }) => {
  const runId = crypto.randomUUID().slice(0, 6), entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('A private local entry is required.')
  await page.goto(entry); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  await settled(page)
  const me = (await (await page.request.get(origin + '/api/larder/state')).json()).actor.id
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    const tag = `${width}-${runId}`, line = await command(page, 'location.save', { name: `Fill line ${tag}` })
    const base = await command(page, 'item.save', { sku: `BASE-${tag}`, name: `Balm base ${tag}`, kind: 'buy', baseUnit: 'each' })
    const tin = await command(page, 'item.save', { sku: `TIN-${tag}`, name: `Balm tin ${tag}`, kind: 'make', baseUnit: 'each' })
    await command(page, 'bom.revise', { itemId: tin.id, components: [{ itemId: base.id, quantity: '1' }], routing: [{ name: 'Fill', workCentre: 'Filler', minutes: 1 }, { name: 'Lid', workCentre: 'Capper', minutes: 1 }] })
    await command(page, 'opening.record', { locationId: line.id, countedOn: today, valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Count').toString('base64') }, lines: [{ itemId: base.id, quantity: '40', unitCost: '1' }] })

    // Define and approve the sampling rule on screen.
    await open(page, 'make/quality')
    const plan = card(page, 'New inspection plan')
    await plan.getByLabel('Item', { exact: true }).selectOption(tin.id); await plan.getByLabel('Stage', { exact: true }).selectOption('in-process')
    await plan.getByLabel('After operation', { exact: true }).fill('1'); await plan.getByLabel('Plan name', { exact: true }).fill(`Fill weight ${tag}`); await plan.getByLabel('Sample size', { exact: true }).fill('20')
    for (const [label, value] of [['Measurement', 'Fill weight'], ['Unit', 'oz'], ['Target', '4.0'], ['Lower limit', '3.95'], ['Upper limit', '4.15']]) await plan.getByLabel(label, { exact: true }).fill(value)
    await plan.locator('input[type=file]').setInputFiles({ name: `fill-spec-${tag}.txt`, mimeType: 'text/plain', buffer: Buffer.from('Fill 4.0 oz, limits 3.95-4.15 oz') })
    await plan.getByRole('button', { name: 'Save plan', exact: true }).click(); await settled(page)
    await page.getByRole('button', { name: `Approve plan Fill weight ${tag}`, exact: true }).click(); await settled(page)
    const planRow = card(page, 'Inspection plans').locator('tr').filter({ hasText: `Fill weight ${tag}` })
    await expect(planRow).toContainText('Approved'); await expect(planRow).toContainText('20 sampled · Fill weight target 4 oz · limits 3.95–4.15'); await expect(planRow).toContainText(`fill-spec-${tag}.txt`)
    await shot(page, 'plan-approved')

    const batch = async (lot: string) => {
      const draft = await command(page, 'wo.draft', { itemId: tin.id, quantity: '20', requiredBy: today, reason: `Batch ${lot}` })
      let w = await command(page, 'wo.release', { workOrderId: draft.id, version: draft.version })
      for (const sequence of [1, 2]) w = await command(page, 'wo.operation.assign', { workOrderId: w.id, version: w.version, sequence, operatorId: me })
      w = await command(page, 'wo.operation.start', { workOrderId: w.id, version: w.version, sequence: 1, workCentre: 'Filler', station: 'Filler 1', reason: 'Fill tins' })
      w = await command(page, 'wo.output', { workOrderId: w.id, version: w.version, locationId: line.id, quantity: '20', lot })
      await open(page, `make/wo/${w.id}`)
      return w
    }
    const record = async (weights: string[]) => {
      const f = form(page, `Record Fill weight ${tag}`)
      await f.getByLabel('Fill weight samples (oz)', { exact: true }).fill(weights.join(' '))
      await f.locator('input[type=file]').setInputFiles({ name: `scale-${tag}.csv`, mimeType: 'text/csv', buffer: Buffer.from(weights.join('\n')) })
      await f.getByRole('button', { name: 'Record inspection', exact: true }).click(); await settled(page)
    }

    // A passing set: count, mean and pass against the approved limits on the batch.
    const good = await batch(`BB-${tag}`)
    await record([...Array(10).fill('4.02'), ...Array(10).fill('4.04')])
    const goodResults = page.getByRole('region', { name: `Inspection results for ${good.reference}` })
    for (const t of ['20 sampled', 'avg 4.03 oz', 'limits 3.95–4.15', 'Passed', `scale-${tag}.csv`]) await expect(goodResults).toContainText(t)
    await expect(card(page, 'Quality checks')).toContainText(`lot BB-${tag} (Released)`)
    await shot(page, 'batch-passed')

    // A failing set holds the lot and the job's next operation.
    const bad = await batch(`BX-${tag}`)
    await record([...Array(18).fill('4.01'), '3.9', '3.92'])
    const badResults = page.getByRole('region', { name: `Inspection results for ${bad.reference}` })
    for (const t of ['20 sampled', 'avg 4 oz', 'Failed · 2 outside']) await expect(badResults).toContainText(t)
    await expect(card(page, 'Quality checks')).toContainText(`lot BX-${tag} (Quality hold)`)
    await expect(page.getByRole('status').filter({ hasText: 'Quality hold: Fill weight' })).toContainText(`Held 20 of lot BX-${tag} in quarantine.`)
    await shot(page, 'batch-held')
    await open(page, 'make/dispatch')
    const lid = card(page, `${bad.reference} · Lid`)
    await expect(lid).toContainText('Blocked'); await expect(lid).toContainText(`Quality hold: Fill weight ${tag} failed on ${today} (Fill weight 2 of 20 outside 3.95–4.15 oz, mean 4)`)
    await expect(lid.getByRole('button', { name: 'Start step 2', exact: true })).toBeDisabled()
    await shot(page, 'dispatch-hold')

    // Retest, then the authorized release keeps both results and unblocks the operation.
    await open(page, `make/wo/${bad.id}`)
    await record([...Array(20).fill('4.03')])
    await expect(badResults.getByText('Retest', { exact: true })).toBeVisible()
    const release = form(page, `Release hold Fill weight ${tag}`)
    await release.getByLabel('Release reason', { exact: true }).fill('Refilled and retested')
    await release.locator('input[type=file]').setInputFiles({ name: `retest-${tag}.txt`, mimeType: 'text/plain', buffer: Buffer.from('Retest passed') })
    await release.getByRole('button', { name: 'Release after passing retest', exact: true }).click(); await settled(page)
    await expect(card(page, 'Quality checks')).toContainText(`after a passing retest: Refilled and retested · evidence retest-${tag}.txt`)
    await expect(card(page, 'Quality checks')).toContainText(`lot BX-${tag} (Released)`)
    await expect(badResults.locator('tr')).toHaveCount(3)
    await shot(page, 'released')
    const current = (await (await page.request.get(origin + '/api/larder/state')).json()).workOrders.find((w: any) => w.id === bad.id)
    await command(page, 'wo.operation.complete', { workOrderId: bad.id, version: current.version, sequence: 1, reason: 'Filled' })
    await open(page, 'make/dispatch')
    await expect(card(page, `${bad.reference} · Lid`)).toContainText('Ready'); await expect(card(page, `${bad.reference} · Lid`)).not.toContainText('Quality hold')
  }
})

test('TRACE-005 contain part of a lot, record CAPA and supplier action, release only inspected units and close with effectiveness at 1440/390', async ({ page }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('A private local entry is required.')
  await page.goto(entry); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  await settled(page)
  const runId = crypto.randomUUID().slice(0, 6)
  const upload = (f: ReturnType<typeof form>) => f.locator('input[type=file]').setInputFiles({ name: 'nc-evidence.txt', mimeType: 'text/plain', buffer: Buffer.from('Complaint, inspection and disposition record') })
  const screen = async (name: string, target: ReturnType<typeof card>) => {
    if (process.env.LARDER_SCREENSHOTS) await target.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${page.viewportSize()!.width}-TRACE-005-${name}.png`) })
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    const tag = `${width}-${runId}`, location = await command(page, 'location.save', { name: `Case shelf ${tag}` })
    const item = await command(page, 'item.save', { sku: `NC-${tag}`, name: `Case item ${tag}`, kind: 'buy', baseUnit: 'each' })
    const supplier = await command(page, 'party.save', { name: `Case supplier ${tag}`, kind: 'supplier' })
    let po = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: today, reason: 'Case receipt', lines: [{ itemId: item.id, quantity: '10', unitPrice: '2' }] })
    po = await command(page, 'po.approve', { poId: po.id, version: po.version })
    const receipt = await command(page, 'receipt.create', { poId: po.id, supplierReference: tag, lines: [{ lineId: po.lines[0].id, quantity: '10', locationId: location.id, lot: `CASE-${tag}` }] })
    let plan = await command(page, 'quality.plan.save', { itemId: item.id, stage: 'receipt', name: `Case measurement ${tag}`, sampleSize: 1, measurements: [{ name: 'Thickness', unit: 'mm', target: '2', lower: '1.9', upper: '2.1' }] })
    plan = await command(page, 'quality.plan.approve', { planId: plan.id, version: plan.version })
    await open(page, 'make/quality')
    const create = card(page, 'Open nonconformance')
    await create.getByLabel('Affected lot', { exact: true }).selectOption(receipt.lines[0].lotId)
    await create.getByLabel('Containment location', { exact: true }).selectOption(location.id)
    await create.getByLabel('Affected quantity', { exact: true }).fill('4')
    await create.getByLabel('Supplier or customer complaint', { exact: true }).fill(`Rough edges ${tag}`)
    await create.getByLabel('Case due date', { exact: true }).fill(today)
    await create.locator('input[type=file]').setInputFiles({ name: 'nc-evidence.txt', mimeType: 'text/plain', buffer: Buffer.from('Complaint photographs') })
    await screen('opening-form', create)
    await create.getByRole('button', { name: 'Contain affected units', exact: true }).click(); await expect(card(page, 'Nonconformances')).toContainText(`Rough edges ${tag}`); await settled(page)
    const state = await (await page.request.get(origin + '/api/larder/state')).json(), n = state.nonconformances.find((x: any) => x.lotId === receipt.lines[0].lotId)
    expect(n).toBeTruthy()
    const region = page.getByRole('region', { name: `Nonconformance ${n.reference}`, exact: true })
    await expect(region).toContainText('affected 4 · still held 4'); await expect(region).toContainText(`Rough edges ${tag}`)
    expect(state.positions.filter((p: any) => p.lotId === n.lotId).map((p: any) => [p.status, p.quantity]).sort()).toEqual([['available', '6'], ['quarantine', '4']])
    await screen('held', region)
    const follow = form(page, `Follow up ${n.reference}`)
    for (const [label, value] of [['Root cause', 'Worn tooling'], ['Corrective action', 'Replace tooling; inspect next batch'], ['Next action', 'Supplier investigates finish']]) await follow.getByLabel(label, { exact: true }).fill(value)
    await follow.getByLabel('Supplier action', { exact: true }).selectOption(supplier.id)
    await upload(follow); await follow.getByRole('button', { name: 'Record corrective action', exact: true }).click(); await settled(page)
    await expect(region).toContainText('recorded in app'); await expect(region).toContainText(`Case supplier ${tag}`)
    const inspection = region.locator('form').filter({ has: page.getByRole('heading', { name: `Record Case measurement ${tag}`, exact: true }) })
    await inspection.getByLabel('Inspected case quantity', { exact: true }).fill('2')
    await inspection.getByLabel('Thickness samples (mm)', { exact: true }).fill('2')
    await upload(inspection); await inspection.getByRole('button', { name: 'Record inspection', exact: true }).click(); await expect(region.getByText('Passed', { exact: true })).toBeVisible(); await settled(page)
    const disposition = form(page, `Disposition ${n.reference}`)
    await disposition.getByLabel('Decision', { exact: true }).selectOption('release')
    await disposition.getByLabel('Disposition quantity', { exact: true }).fill('2')
    await disposition.getByLabel('Passing case inspection', { exact: true }).selectOption((await disposition.getByLabel('Passing case inspection', { exact: true }).locator('option').last().getAttribute('value'))!)
    await disposition.getByLabel('Disposition reason', { exact: true }).fill('Two inspected units passed')
    await upload(disposition); await disposition.getByRole('button', { name: 'Approve disposition', exact: true }).click(); await settled(page)
    await expect(region).toContainText('still held 2'); await expect(region).toContainText('release 2'); await screen('passing-only-release', region)
    await disposition.getByLabel('Decision', { exact: true }).selectOption('reject')
    await disposition.getByLabel('Disposition quantity', { exact: true }).fill('2')
    await disposition.getByLabel('Disposition reason', { exact: true }).fill('Remaining units rejected')
    await upload(disposition); await disposition.getByRole('button', { name: 'Approve disposition', exact: true }).click(); await settled(page)
    const close = form(page, `Close ${n.reference}`)
    await close.getByLabel('Effectiveness check', { exact: true }).fill('Next batch inspected: no repeat defects')
    await upload(close); await close.getByRole('button', { name: 'Verify effectiveness and close', exact: true }).click(); await expect(region).toContainText(`${n.reference} · Case item ${tag} · closed`); await settled(page)
    await open(page, 'make/quality')
    await expect(region).toContainText(`${n.reference} · Case item ${tag} · closed`)
    await expect(region).toContainText('Effectiveness verified: Next batch inspected: no repeat defects'); await expect(region).toContainText('nc-evidence.txt')
    await screen('closed', region)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})

test('TRACE-006 recall WIP gate has the same live reason in dispatch, job detail and the command door at 1440/390', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('A private local entry is required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  await settled(page)
  const tag = crypto.randomUUID().slice(0, 7), me = (await (await page.request.get(origin + '/api/larder/state')).json()).actor.id
  const location = await command(page, 'location.save', { name: `Recall line ${tag}` })
  const raw = await command(page, 'item.save', { sku: `RC-RAW-${tag}`, name: `Recall ingredient ${tag}`, kind: 'buy', baseUnit: 'kg' })
  const product = await command(page, 'item.save', { sku: `RC-TIN-${tag}`, name: `Recall tin ${tag}`, kind: 'make', baseUnit: 'each' })
  const evidence = { name: 'warning.txt', contentType: 'text/plain', base64: Buffer.from('Supplier contaminated batch warning').toString('base64') }
  await command(page, 'opening.record', { locationId: location.id, countedOn: today, countedBy: 'Owner', valuationBasis: 'supplier-invoice', evidence, lines: [{ itemId: raw.id, quantity: '4', unitCost: '2', lot: `RC-ING-${tag}` }] })
  await command(page, 'bom.revise', { itemId: product.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Fill recall batch', workCentre: 'Filler', minutes: 1 }] })
  const source = (await (await page.request.get(origin + '/api/larder/state')).json()).lots.find((l: any) => l.code === `RC-ING-${tag}`)
  let w = await command(page, 'wo.draft', { itemId: product.id, quantity: '2', requiredBy: today, reason: 'Recall WIP' })
  w = await command(page, 'wo.release', { workOrderId: w.id, version: w.version })
  w = await command(page, 'wo.issue', { workOrderId: w.id, lines: [{ itemId: raw.id, locationId: location.id, lotId: source.id, quantity: '2' }] })
  w = await command(page, 'wo.operation.assign', { workOrderId: w.id, version: w.version, sequence: 1, operatorId: me })
  await open(page, 'make/dispatch')
  const task = page.locator('section.card').filter({ has: page.getByRole('heading', { name: `${w.reference} · Fill recall batch`, exact: true }) })
  await expect(task.getByRole('button', { name: 'Start step 1', exact: true })).toBeEnabled()
  const recall = await command(page, 'recall.open', { lotId: source.id, reason: 'Contamination reported by supplier', evidence: [evidence] })
  const state = await (await page.request.get(origin + '/api/larder/state')).json()
  const reason = state.dispatch.find((d: any) => d.workOrderId === w.id).gates.find((g: any) => g.code === 'RECALL_HOLD').message
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await open(page, 'make/dispatch')
    await expect(task).toContainText(reason)
    await expect(task.getByRole('button', { name: 'Start step 1', exact: true })).toBeDisabled()
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (process.env.LARDER_SCREENSHOTS) await page.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${width}-TRACE-006-dispatch.png`), fullPage: true })
    await open(page, `make/wo/${w.id}`)
    await expect(page.getByRole('region', { name: 'Pinned operation tasks' })).toContainText(reason)
    await expect(page.getByRole('button', { name: 'Start step 1', exact: true })).toBeDisabled()
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (process.env.LARDER_SCREENSHOTS) await page.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${width}-TRACE-006-work.png`), fullPage: true })
  }
  const denied = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type: 'wo.operation.start', payload: { workOrderId: w.id, version: w.version, sequence: 1, workCentre: 'Filler', station: 'Tablet', reason: 'Try bypass' } } })
  expect((await denied.json()).error).toMatchObject({ code: 'RECALL_HOLD', message: reason })
  const pack = await page.request.get(origin + `/api/larder/recalls/${recall.id}.json`)
  expect(pack.status()).toBe(200); expect((await pack.json()).complete).toBe(false)
})


test('TRACE-006 quality workspace balances two shipments and downloads destruction after return once at 1440/390', async ({ page }) => {
  test.setTimeout(360_000)
  const timeout = 45_000
  const recallSettled = async () => {
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false', { timeout })
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  const save = async (button: ReturnType<Page['getByRole']>, type: string) => {
    const saved = page.waitForResponse(response => response.url() === origin + '/api/larder/commands' &&
      response.request().method() === 'POST' && response.request().postDataJSON().type === type, { timeout })
    await button.click()
    const reply = await (await saved).json()
    expect(reply.ok, JSON.stringify(reply.error)).toBe(true)
    await recallSettled()
    return reply.result
  }
  if (!process.env.LARDER_OPEN) throw new Error('A private local entry is required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  await recallSettled()
  const tag = crypto.randomUUID().slice(0, 7)
  const location = await command(page, 'location.save', { name: `Reconciliation bay ${tag}` })
  const ingredient = await command(page, 'item.save', { sku: `RI-${tag}`, name: `Recall ingredient ${tag}`, kind: 'buy', baseUnit: 'kg' })
  const product = await command(page, 'item.save', { sku: `RP-${tag}`, name: `Recall product ${tag}`, kind: 'make', baseUnit: 'each' })
  const state = async () => (await page.request.get(origin + '/api/larder/state')).json()
  const upload = (target: ReturnType<typeof form>, name: string, record: string) =>
    target.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(record) })
  const supplier = await command(page, 'party.save', { name: `Ingredient supplier ${tag}`, kind: 'supplier' })
  let purchase = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: today, reason: 'Receive two ingredient lots', lines: [{ itemId: ingredient.id, quantity: '14', unitPrice: '2' }] })
  purchase = await command(page, 'po.approve', { poId: purchase.id, version: purchase.version })
  const receiveIngredient = async (lot: string, quantity: string) => {
    const receipt = await command(page, 'receipt.create', { poId: purchase.id, supplierReference: lot, lines: [{ lineId: purchase.lines[0].id, locationId: location.id, quantity, lot }] })
    return receipt.lines[0].lotId
  }
  const sourceLotId = await receiveIngredient(`ING-${tag}`, '10')
  const cleanLotId = await receiveIngredient(`CLEAN-${tag}`, '4')
  await command(page, 'bom.revise', { itemId: product.id, components: [{ itemId: ingredient.id, quantity: '1' }] })
  const make = async (name: string, sourceLotId: string) => {
    const lot = `${name}-${tag}`
    let w = await command(page, 'wo.draft', { itemId: product.id, quantity: '4', requiredBy: today, reason: lot })
    w = await command(page, 'wo.release', { workOrderId: w.id, version: w.version })
    w = await command(page, 'wo.issue', { workOrderId: w.id, lines: [{ itemId: ingredient.id, locationId: location.id, lotId: sourceLotId, quantity: '4' }] })
    await command(page, 'wo.output', { workOrderId: w.id, version: w.version, locationId: location.id, quantity: '4', lot })
    return (await state()).lots.find((l: any) => l.code === lot).id
  }
  const safeLotId = await make('Unaffected', cleanLotId)
  const dispatch = async (name: string, quantity: number) => {
    const lotId = await make(name, sourceLotId)
    const customer = await command(page, 'party.save', { name: `Buyer ${name} ${tag}`, kind: 'customer' })
    let order = await command(page, 'so.quote', { customerId: customer.id, promiseDate: today, lines: [{ itemId: product.id, quantity: String(quantity + 1), unitPrice: '10' }] })
    order = await command(page, 'so.confirm', { orderId: order.id, version: order.version })
    const line = { lineId: order.lines[0].id, locationId: location.id }
    let shipment = await command(page, 'shipment.pick', { orderId: order.id, lines: [{ ...line, lotId: safeLotId, quantity: '1' }, { ...line, lotId, quantity: String(quantity) }] })
    shipment = await command(page, 'shipment.pack', { shipmentId: shipment.id, version: shipment.version, packages: 1 })
    shipment = await command(page, 'shipment.ship', { shipmentId: shipment.id, version: shipment.version, carrier: 'Collection' })
    return { shipment, customer, order, lotId }
  }
  const first = await dispatch('A', 3), second = await dispatch('B', 2)
  await command(page, 'return.receive', { orderId: second.order.id, lineId: second.order.lines[0].id, quantity: '0.25', locationId: location.id, disposition: 'quarantine', reason: 'Receipt before the recall, with no shipment source selected' })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.reload(); await recallSettled()
  await page.getByRole('link', { name: 'Make & buy', exact: true }).click()
  await page.getByRole('link', { name: 'Quality', exact: true }).click()
  const workspace = card(page, 'Recall workspace')
  await workspace.getByText('Open a source-lot recall', { exact: true }).click()
  await workspace.getByLabel('Source lot', { exact: true }).selectOption(sourceLotId)
  await workspace.getByLabel('Recall reason', { exact: true }).fill(`Supplier contamination report ${tag}`)
  await upload(workspace, 'supplier-warning.txt', 'Supplier identified the affected ingredient lot')
  await save(workspace.getByRole('button', { name: 'Open recall and hold stock', exact: true }), 'recall.open')
  await expect(workspace).toContainText(first.customer.name, { timeout })
  await expect(workspace).toContainText(second.customer.name, { timeout })
  const recall = (await state()).recalls.find((r: any) => r.sourceLotId === sourceLotId)
  const region = page.getByRole('region', { name: `Recall ${recall.reference}`, exact: true })
  const acknowledgment = form(page, `Acknowledge ${first.customer.name}`)
  await acknowledgment.getByLabel('Customer response').fill('Buyer confirmed quarantine and arranged a return')
  await save(acknowledgment.getByRole('button', { name: 'Record acknowledgment', exact: true }), 'recall.acknowledge')
  await expect(region).toContainText('Buyer confirmed quarantine and arranged a return', { timeout })
  const lineId = first.order.lines[0].id
  const ambiguous = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: {
    commandId: crypto.randomUUID(), type: 'return.receive', payload: { orderId: first.order.id, lineId, quantity: '2', locationId: location.id, disposition: 'quarantine', reason: 'No shipment source selected' },
  } })
  expect((await ambiguous.json()).error.code).toBe('RETURN_SOURCE')
  const shipmentMovementId = first.shipment.lines.find((line: any) => line.lotId === first.lotId).movementIds[0]
  await region.getByRole('link', { name: first.order.reference, exact: true }).click()
  const receive = form(page, 'Receive a return')
  await receive.getByLabel('Line', { exact: true }).selectOption(lineId)
  await receive.getByLabel('Shipment and lot', { exact: false }).selectOption(shipmentMovementId)
  await receive.getByLabel('Quantity', { exact: true }).fill('2')
  await receive.getByLabel('Into', { exact: true }).selectOption(location.id)
  await receive.getByLabel('Condition', { exact: true }).selectOption('quarantine')
  await receive.getByLabel('Reason', { exact: true }).fill('Physical receipt from Buyer A')
  const ret = await save(receive.getByRole('button', { name: 'Receive return', exact: true }), 'return.receive')
  expect(ret.sources.map((source: any) => source.shipmentMovementId)).toEqual([shipmentMovementId])

  await page.setViewportSize({ width: 390, height: 1000 })
  await page.goto(origin + '/app#make/quality'); await recallSettled()
  await workspace.getByLabel('Recall', { exact: true }).selectOption(recall.id)
  const shipment = region.getByRole('region', { name: `Shipment ${first.shipment.reference}`, exact: true })
  await expect(shipment.locator('tbody tr')).toHaveCount(1)
  await shipment.getByText(`Returns and destruction · ${product.name} · A-${tag}`, { exact: true }).click()
  const link = form(page, `Link ${ret.reference}`)
  await link.getByLabel('Return link note').fill('Two returned units verified in quarantine')
  await save(link.getByRole('button', { name: 'Link quarantined return', exact: true }), 'recall.linkReturn')
  await expect(shipment).toContainText('Two returned units verified in quarantine', { timeout })
  const destroy = form(page, `Destroy from ${ret.reference}`)
  await destroy.getByLabel('Destroyed quantity (each)', { exact: true }).fill('1')
  await destroy.getByLabel('Destruction record', { exact: true }).fill('Witnessed destruction of one returned unit')
  await upload(destroy, 'destruction.txt', 'Signed destruction record')
  await save(destroy.getByRole('button', { name: 'Record returned stock destruction', exact: true }), 'recall.destroy')
  await expect(shipment).toContainText('Witnessed destruction of one returned unit', { timeout })
  await expect(shipment.getByRole('link', { name: 'destruction.txt', exact: true })).toBeVisible()
  const quantities = (line: any) => [line.netShipped, line.returnedInQuarantine, line.destroyedAfterReturn, line.destroyedAtCustomer, line.unrecovered]
  const download = page.waitForEvent('download')
  await region.getByRole('link', { name: 'Download recall reconciliation', exact: true }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe(`${recall.reference}-reconciliation.json`)
  const exported = JSON.parse(await readFile(await file.path(), 'utf8'))
  expect(exported.shipments).toHaveLength(2)
  expect(exported.recall.lotIds).not.toContain(safeLotId)
  expect(quantities(exported.shipments.find((sh: any) => sh.shipmentId === first.shipment.id).lines[0])).toEqual(['3', '1', '1', '0', '1'])
  const buyerB = exported.shipments.find((sh: any) => sh.shipmentId === second.shipment.id).lines[0]
  expect(quantities(buyerB)).toEqual(['2', '0', '0', '0', '2'])
  expect(buyerB.customerDestructionAvailable).toBe('0')
  await page.reload(); await recallSettled()
  await expect(region).toContainText('Buyer confirmed quarantine and arranged a return', { timeout })
  await expect(shipment.getByRole('cell').last()).toHaveText('1 each')
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('TRACE-008 owner proposes a deviation; an independent quality-role holder approves and releases only held units under deviation, with trace and reload at 1440/390', async ({ page, browser }) => {
  if (!process.env.LARDER_OPEN) throw new Error('A private local entry is required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  await settled(page)
  const runId = crypto.randomUUID().slice(0, 6)
  const snapshot = async () => {
    const s = await (await page.request.get(origin + '/api/larder/state')).json()
    return { movements: s.movements, positions: s.positions, reservations: s.reservations }
  }
  // An invited quality-role holder signs in through the native local door.
  const email = `deviation-quality-${runId}@example.test`
  expect((await page.request.post(origin + '/auth/invite', { headers: { Origin: origin }, data: { email, displayName: `Quinn Quality ${runId}`, role: 'member' } })).status()).toBe(202)
  const context = await browser.newContext({ storageState: await page.context().storageState() }), qa = await context.newPage()
  try {
  await qa.goto(origin + '/auth/dev/enter?as=' + encodeURIComponent(email)); await qa.waitForURL(u => u.pathname === '/app')
  await command(page, 'role.set', { operatorId: (await (await qa.request.get(origin + '/auth/session')).json()).operator.id, role: 'quality' })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 }); await qa.setViewportSize({ width, height: 1000 })
    const tag = `${width}-${runId}`, location = await command(page, 'location.save', { name: `Deviation shelf ${tag}` })
    const item = await command(page, 'item.save', { sku: `DEV-${tag}`, name: `Deviation item ${tag}`, kind: 'buy', baseUnit: 'each' })
    const supplier = await command(page, 'party.save', { name: `Deviation supplier ${tag}`, kind: 'supplier' })
    let po = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: today, reason: 'Proposal proof', lines: [{ itemId: item.id, quantity: '10', unitPrice: '2' }] })
    po = await command(page, 'po.approve', { poId: po.id, version: po.version })
    const receipt = await command(page, 'receipt.create', { poId: po.id, supplierReference: tag, lines: [{ lineId: po.lines[0].id, quantity: '10', locationId: location.id, lot: `DEV-LOT-${tag}` }] })
    const evidence = { name: 'complaint.txt', contentType: 'text/plain', base64: Buffer.from('Finish defect').toString('base64') }
    let n = await command(page, 'nonconformance.open', { lotId: receipt.lines[0].lotId, locationId: location.id, quantity: '4', complaint: 'Finish outside tolerance', dueOn: today, evidence: [evidence] })
    let plan = await command(page, 'quality.plan.save', { itemId: item.id, stage: 'receipt', name: `Deviation finish ${tag}`, sampleSize: 1, measurements: [{ name: 'Roughness', unit: 'um', target: '1', lower: '0', upper: '2' }] })
    plan = await command(page, 'quality.plan.approve', { planId: plan.id, version: plan.version })
    const failure = await command(page, 'quality.inspect', { planId: plan.id, planVersion: plan.version, nonconformanceId: n.id, quantity: '4', samples: { Roughness: ['3'] } })
    const before = await snapshot()
    await open(page, 'make/quality')
    const f = form(page, `Propose deviation ${n.reference}`)
    await f.getByLabel('Deviation quantity', { exact: true }).fill('1.25')
    await f.getByLabel('Deviation reason', { exact: true }).fill('Review fit for intended use')
    await f.locator('input[type=file]').setInputFiles({ name: 'deviation-review.txt', mimeType: 'text/plain', buffer: Buffer.from('Engineering assessment; still needs independent approval') })
    if (process.env.LARDER_SCREENSHOTS) await f.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${width}-TRACE-008-deviation-form.png`) })
    await f.getByRole('button', { name: 'Save deviation proposal', exact: true }).click()
    await expect(page.getByRole('region', { name: `Deviation proposal ${n.reference}-DEV-1`, exact: true })).toBeVisible()
    await settled(page)
    n = (await (await page.request.get(origin + '/api/larder/state')).json()).nonconformances.find((x: any) => x.id === n.id)
    const d = n.deviationProposals[0], region = page.getByRole('region', { name: `Deviation proposal ${d.reference}`, exact: true })
    for (const text of ['Proposed deviation', '1.25 units', `DEV-LOT-${tag}`, `Deviation shelf ${tag}`, 'Review fit for intended use', 'Not approved or released', failure.id, 'deviation-review.txt', d.evidence[0].sha256]) await expect(region).toContainText(text)
    await expect(region.getByRole('button')).toHaveCount(0)
    await expect(region).toContainText('A different quality-role holder or the owner must approve this deviation.')
    const caseRegion = page.getByRole('region', { name: `Nonconformance ${n.reference}`, exact: true })
    await expect(caseRegion).toContainText('affected 4 · still held 4')
    expect(await snapshot()).toEqual(before)
    await open(page, 'make/quality')
    await expect(region).toContainText(d.evidence[0].sha256)
    await expect(caseRegion.getByText('Failed · 1 outside', { exact: true })).toBeVisible()
    const file = await page.request.get(origin + `/api/larder/attachments/${d.evidence[0].id}`)
    expect(await file.text()).toBe('Engineering assessment; still needs independent approval')
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (process.env.LARDER_SCREENSHOTS) await region.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${width}-TRACE-008-deviation-saved.png`) })
    const attempt = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type: 'nonconformance.deviation.execute', payload: { caseId: n.id, version: n.version, deviationId: d.id } } })
    expect((await attempt.json()).error.code).toBe('STATE')
    expect(await snapshot()).toEqual(before)
    // The independent quality-role holder approves, then executes, through the case screen.
    await open(qa, 'make/quality')
    const qaRegion = qa.getByRole('region', { name: `Deviation proposal ${d.reference}`, exact: true }), qaCase = qa.getByRole('region', { name: `Nonconformance ${n.reference}`, exact: true })
    const approval = form(qa, `Approve deviation ${d.reference}`)
    await approval.getByLabel('Approval note', { exact: true }).fill('Use as is; fit confirmed')
    await approval.getByRole('button', { name: 'Approve deviation', exact: true }).click()
    await expect(qaRegion).toContainText('Approved; not yet released'); await settled(qa)
    await expect(qaRegion).toContainText('(quality)')
    expect(await snapshot()).toEqual(before)
    await form(qa, `Release under deviation ${d.reference}`).getByRole('button', { name: 'Release under deviation', exact: true }).click()
    await expect(qaRegion.getByRole('heading', { name: `${d.reference} · Released under deviation`, exact: true })).toBeVisible(); await settled(qa)
    const label = 'released under deviation; failed results retained, not passed'
    for (const text of [`1.25 units ${label}.`, 'Approved by', 'Executed by']) await expect(qaRegion).toContainText(text)
    await expect(qaCase).toContainText('affected 4 · still held 2.75')
    await expect(qaCase).toContainText(`deviation 1.25 · ${d.reference} · ${label}`)
    await expect(qaCase.getByText('Failed · 1 outside', { exact: true })).toBeVisible()
    const released = await snapshot(), lotId = receipt.lines[0].lotId
    expect(released.reservations).toEqual(before.reservations)
    expect(released.positions.filter((x: any) => x.lotId === lotId).map((x: any) => [x.status, x.quantity]).sort()).toEqual([['available', '7.25'], ['quarantine', '2.75']])
    expect(await qa.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (process.env.LARDER_SCREENSHOTS) await qaRegion.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${width}-TRACE-008-deviation-released.png`) })
    // The lot trace screen shows the deviation release and its reference; reload keeps the record.
    await open(qa, 'stock')
    const genealogy = qa.locator('section.card').filter({ has: qa.getByRole('heading', { name: 'Lot genealogy', exact: true }) })
    await genealogy.getByLabel('Trace lot', { exact: true }).selectOption(lotId)
    for (const text of ['deviation release', d.reference]) await expect(genealogy.getByLabel('Lot trace results')).toContainText(text)
    if (process.env.LARDER_SCREENSHOTS) await genealogy.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${width}-TRACE-008-deviation-trace.png`) })
    await open(qa, 'make/quality')
    await expect(qaRegion).toContainText(`1.25 units ${label}.`)
  }
  } finally { await context.close() }
})

test('CAP-008 controlled nesting offcuts require their own certificate, inspection and evidenced stock release before reuse', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private entry required')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  await settled(page); await page.setViewportSize({ width: 1440, height: 1000 })
  const state = async () => (await (await page.request.get(origin + '/api/larder/state')).json())
  const capture = async (name: string, region: ReturnType<typeof card>) => {
    if (!process.env.LARDER_SCREENSHOTS) return
    await mkdir(process.env.LARDER_SCREENSHOTS, { recursive: true })
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      await region.screenshot({ path: join(process.env.LARDER_SCREENSHOTS, `${width}-CAP-008-controlled-${name}.png`) })
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  const tag = `synthetic-larder-2100-${crypto.randomUUID().slice(0, 6)}`, file = (content: string) => ({ name: 'inspection.txt', contentType: ['text', 'plain'].join('/'), base64: Buffer.from(content).toString('base64') })
  const location = await command(page, 'location.save', { name: `${tag} sheet rack` })
  const material = await command(page, 'item.save', { sku: tag, name: `${tag} controlled sheet`, kind: 'buy', baseUnit: 'm2' })
  const supplier = await command(page, 'party.save', { name: `${tag} supplier`, kind: 'supplier' })
  await command(page, 'certificate.requirements', { itemId: material.id, types: ['coa'], note: 'Each sheet lot requires its own evidence' })
  let plan = await command(page, 'quality.plan.save', { itemId: material.id, stage: 'receipt', name: `${tag} surface`, sampleSize: 1, measurements: [{ name: 'Surface', unit: 'score', target: '1', lower: '1', upper: '1' }] })
  plan = await command(page, 'quality.plan.approve', { planId: plan.id, version: plan.version })
  let po = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: today, reason: 'Controlled sheet receipt', lines: [{ itemId: material.id, quantity: '10', unitPrice: '10' }] })
  po = await command(page, 'po.approve', { poId: po.id, version: po.version })
  const receipt = await command(page, 'receipt.create', { poId: po.id, supplierReference: tag, lines: [{ lineId: po.lines[0].id, locationId: location.id, quantity: '10', lot: `${tag}-source`, dates: { manufacturedOn: today, expiresOn: '2099-12-31', storage: 'Dry rack' } }] })
  let sourceCertificate = await command(page, 'certificate.prepare', { itemId: material.id, lotId: receipt.lines[0].lotId, type: 'coa', declaredLot: `${tag}-source`, issuer: 'Workshop quality', documentVersion: '1', expiresOn: '2099-12-31', evidence: file('Source lot certificate') })
  await command(page, 'certificate.approve', { certificateId: sourceCertificate.id, version: sourceCertificate.version, note: 'Source evidence checked' })
  await command(page, 'quality.inspect', { planId: plan.id, planVersion: plan.version, lotId: receipt.lines[0].lotId, samples: { Surface: ['1'] }, evidence: [file('Source inspection')] })
  await command(page, 'quarantine.decide', { itemId: material.id, locationId: location.id, lotId: receipt.lines[0].lotId, quantity: '10', decision: 'release', reason: 'Source evidence passed' })
  const jobs: any[] = []
  for (let i = 0; i < 3; i++) {
    const item = await command(page, 'item.save', { sku: `${tag}-${i}`, name: `${tag} bracket ${i + 1}`, kind: 'make', baseUnit: 'each' })
    await command(page, 'bom.revise', { itemId: item.id, components: [{ itemId: material.id, quantity: '2' }], routing: [{ name: 'Cut', workCentre: 'Laser', setupMinutes: 20, runMinutes: 1 }] })
    const draft = await command(page, 'wo.draft', { itemId: item.id, quantity: '1', requiredBy: today, reason: `Controlled bracket ${i + 1}` })
    jobs.push(await command(page, 'wo.release', { workOrderId: draft.id, version: draft.version }))
  }
  const group = await command(page, 'nest.prepare', { materialItemId: material.id, reason: 'Controlled sheet nesting', members: jobs.map(w => ({ workOrderId: w.id, version: w.version, sequence: 1 })) })
  await open(page, `make/wo/${jobs[0].id}`)
  const nesting = card(page, 'Grouped nesting'), section = page.getByRole('region', { name: `Nesting ${group.reference}`, exact: true })
  const report = { format: 'larder-nesting-v1', source: { itemId: material.id, locationId: location.id, lotId: receipt.lines[0].lotId, quantity: '10' }, sharedSetupMinutes: '30', offcut: { code: `${tag}-offcut`, locationId: location.id, quantity: '2' }, jobs: jobs.map((w, i) => ({ workOrderId: w.id, quantity: '1', materialQuantity: i ? '3' : '2', goodMaterialQuantity: i ? '2.5' : '1.5', setupMinutes: '10' })) }
  await section.getByLabel('Nesting result file', { exact: true }).setInputFiles({ name: 'nesting.json', mimeType: ['application', 'json'].join('/'), buffer: Buffer.from(JSON.stringify(report)) })
  await section.getByRole('button', { name: 'Import nesting result', exact: true }).click(); await settled(page)
  await expect(section).toContainText('1 approved documents and 1 passing inspections')
  await capture('review', nesting)
  await section.getByLabel('Nesting approval reason', { exact: true }).fill('Approve exact source consumption; offcut remains held')
  await section.getByRole('button', { name: 'Approve exact nesting', exact: true }).click(); await settled(page)
  await expect(section).toContainText(`${tag}-offcut · Quarantined`)
  const afterNest = await state(), recovered = afterNest.lots.find((l: any) => l.code === `${tag}-offcut`)
  expect(afterNest.positions.find((p: any) => p.lotId === recovered.id)).toMatchObject({ status: 'quarantine', quantity: '2' })
  await capture('quarantine', nesting)
  await open(page, 'stock')
  const decisions = card(page, 'Quality decisions'), decision = decisions.locator('form').filter({ has: page.getByRole('heading', { name: new RegExp(`${tag}-offcut`) }) })
  await decision.getByLabel('Decision', { exact: true }).selectOption('release')
  await decision.getByLabel('Reason', { exact: true }).fill('Source approval alone is insufficient')
  await decision.getByRole('button', { name: 'Record decision', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('approved coa document is required')
  expect((await state()).movements).toEqual(afterNest.movements)
  await page.reload(); await settled(page)
  const documents = card(page, 'Controlled lot documents')
  await documents.getByText('Upload a lot document', { exact: true }).click()
  await documents.getByLabel('Certificate stock lot', { exact: true }).selectOption(recovered.id)
  await documents.getByLabel('Certificate document type', { exact: true }).selectOption('coa')
  for (const [label, value] of [['Lot printed on document', recovered.code], ['Document issuer', 'Recovery quality'], ['Document version', '1'], ['Document expiry (UTC date)', '2099-12-31']]) await documents.getByLabel(label, { exact: true }).fill(value)
  await documents.getByLabel('Original certificate file', { exact: true }).setInputFiles({ name: 'offcut-certificate.txt', mimeType: ['text', 'plain'].join('/'), buffer: Buffer.from('Independent offcut condition evidence') })
  const prepared = page.waitForResponse(r => r.url() === origin + '/api/larder/commands' && r.request().postDataJSON().type === 'certificate.prepare')
  await documents.getByRole('button', { name: 'Prepare certificate', exact: true }).click()
  const preparedBody = await (await prepared).json(); expect(preparedBody.ok, JSON.stringify(preparedBody.error)).toBe(true)
  const doc = preparedBody.result
  await expect(documents.getByLabel(`${doc.reference} approval reason`, { exact: true })).toBeVisible(); await settled(page)
  await documents.getByLabel(`${doc.reference} approval reason`, { exact: true }).fill('Exact recovered lot checked')
  await documents.getByRole('button', { name: `Approve ${doc.reference}`, exact: true }).click(); await settled(page)
  await open(page, 'make/quality')
  const inspections = card(page, 'Receipt inspections'), inspection = inspections.locator('form').filter({ has: page.getByRole('heading', { name: `Record ${plan.name}`, exact: true }) })
  await inspection.getByLabel('Received lot', { exact: true }).selectOption(recovered.id)
  await inspection.getByLabel('Surface samples (score)', { exact: true }).fill('0')
  await inspection.getByRole('button', { name: 'Record inspection', exact: true }).click(); await settled(page)
  await expect(inspections.getByRole('region', { name: `Inspection results for Lot ${recovered.code}`, exact: true })).toContainText('Failed')
  await inspection.getByLabel('Received lot', { exact: true }).selectOption(recovered.id)
  await inspection.getByLabel('Surface samples (score)', { exact: true }).fill('1')
  await inspection.getByRole('button', { name: 'Record inspection', exact: true }).click(); await settled(page)
  const hold = (await state()).qualityHolds.find((h: any) => h.subjectId === recovered.id)
  const releaseHold = form(page, `Release hold ${plan.name}`)
  await releaseHold.getByLabel('Release reason', { exact: true }).fill('Passing retest clears only the hold')
  await releaseHold.locator('input[type=file]').setInputFiles({ name: 'retest.txt', mimeType: ['text', 'plain'].join('/'), buffer: Buffer.from('Measured offcut after repair') })
  const holdReleased = page.waitForResponse(r => r.url() === origin + '/api/larder/commands' && r.request().postDataJSON().type === 'quality.release')
  await releaseHold.getByRole('button', { name: 'Release after passing retest', exact: true }).click()
  expect((await (await holdReleased).json()).ok).toBe(true); await settled(page)
  expect((await state()).qualityHolds.find((h: any) => h.id === hold.id).status).toBe('released')
  expect((await state()).positions.find((p: any) => p.lotId === recovered.id).status).toBe('quarantine')
  await capture('own-inspection', inspections)
  await open(page, 'stock')
  await decision.getByLabel('Decision', { exact: true }).selectOption('release')
  await decision.getByLabel('Reason', { exact: true }).fill('Own certificate, inspection and exact release record reviewed')
  await decision.getByLabel('Recovery release record', { exact: true }).setInputFiles({ name: 'recovery-release.txt', mimeType: ['text', 'plain'].join('/'), buffer: Buffer.from('Authorized physical offcut release') })
  await capture('release-review', decisions)
  const stockReleased = page.waitForResponse(r => r.url() === origin + '/api/larder/commands' && r.request().postDataJSON().type === 'quarantine.decide')
  await decision.getByRole('button', { name: 'Record decision', exact: true }).click()
  expect((await (await stockReleased).json()).ok).toBe(true); await settled(page)
  const released = await state()
  expect(released.positions.find((p: any) => p.lotId === recovered.id)).toMatchObject({ status: 'available', quantity: '2' })
  await expect(card(page, 'By location').getByRole('row').filter({ hasText: recovered.code })).toContainText('Available')
  await capture('released', card(page, 'By location'))
  const draft = await command(page, 'wo.draft', { itemId: jobs[0].itemId, quantity: '1', requiredBy: today, reason: 'Reuse cleared offcut' })
  let reuse = await command(page, 'wo.release', { workOrderId: draft.id, version: draft.version })
  reuse = await command(page, 'wo.issue', { workOrderId: reuse.id, lines: [{ itemId: material.id, locationId: location.id, lotId: recovered.id, quantity: '2' }] })
  expect(reuse.components[0].issued).toBe('2')
  await open(page, `make/wo/${reuse.id}`)
  await expect(card(page, 'Split and merge work')).toContainText('Material cost attributed to this job: $20.00')
  await capture('reused', card(page, 'Split and merge work'))
})
