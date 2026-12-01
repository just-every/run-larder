import { test, expect, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installation, parse } from '../api/harness.mjs'
import { february, februaryCosts, monthEndWork, wipCsvSection, wipStart } from '../api/wip-fixture.mjs'
import { freePort, freshCopy, setupLocal, startDev, stopDev } from './runtime.mjs'
const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
async function command(page: Page, type: string, payload: object, base = origin) {
  const r = await page.request.post(base + '/api/larder/commands', { headers: { Origin: base }, data: { commandId: crypto.randomUUID(), type, payload } })
  const b = await r.json(); expect(b.ok, JSON.stringify(b.error)).toBe(true); return b.result
}
async function settled(page: Page) { await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false'); await expect(page.getByRole('alert')).toHaveCount(0) }
async function shots(page: Page, stage: string, region?: ReturnType<Page['locator']>) {
  if (!process.env.LARDER_SCREENSHOTS) return
  await mkdir(process.env.LARDER_SCREENSHOTS, { recursive: true })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    const path = join(process.env.LARDER_SCREENSHOTS, `${width}-FLOOR-003-${stage}.png`)
    if (region) await region.screenshot({ path }); else await page.screenshot({ path, fullPage: true })
  }
}

test('FLOOR-003 six of ten complete, four handed on, two held and four backordered, inspected at 1440/390', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  const suffix = crypto.randomUUID().slice(0, 6), day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10), today = day(0)
  const raw = await command(page, 'item.save', { sku: `WIPB-${suffix}`, name: `WIP blank ${suffix}`, kind: 'buy', baseUnit: 'each' })
  const product = await command(page, 'item.save', { sku: `WIPP-${suffix}`, name: `WIP plate ${suffix}`, kind: 'make', baseUnit: 'each' })
  const location = await command(page, 'location.save', { name: `WIP shelf ${suffix}` })
  await command(page, 'bom.revise', { itemId: product.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [
    { name: 'Machine', workCentre: `Mill ${suffix}`, minutes: 2, setupMinutes: 10, queueMinutes: 5 },
    { name: 'Coat', workCentre: `Booth ${suffix}`, minutes: 3, transferBatch: '4', allowOverlap: true },
  ] })
  await command(page, 'opening.record', { locationId: location.id, countedOn: today, countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: { name: 'blank-count.txt', contentType: 'text/plain', base64: Buffer.from('Invoice and counted blanks').toString('base64') }, lines: [{ itemId: raw.id, quantity: '20', unitCost: '4' }] })
  let work = await command(page, 'wo.draft', { itemId: product.id, quantity: '10', requiredBy: day(10), reason: 'Ten plates, partly completed' })
  work = await command(page, 'wo.release', { workOrderId: work.id, version: work.version })
  await command(page, 'wo.reserve', { workOrderId: work.id })
  work = await command(page, 'wo.issue', { workOrderId: work.id, lines: [{ itemId: raw.id, locationId: location.id, quantity: '6' }] })
  const actor = (await (await page.request.get(origin + '/api/larder/state')).json()).actor
  work = await command(page, 'wo.operation.assign', { workOrderId: work.id, version: work.version, sequence: 1, operatorId: actor.id })
  await page.goto(origin + `/app#make/wo/${work.id}`); await page.reload(); await settled(page)
  await page.getByLabel('Step 1 station', { exact: true }).fill('Mill tablet')
  await page.getByLabel('Step 1 start reason', { exact: true }).fill('Fixture checked')
  await page.getByRole('button', { name: 'Start step 1', exact: true }).click(); await settled(page)
  const control = page.getByRole('region', { name: 'Step 1 quantity ledger', exact: true }), ledger = page.getByRole('region', { name: `${work.reference} operation ledger`, exact: true })
  await control.getByLabel('Step 1 good units completed', { exact: true }).fill('6')
  await control.getByLabel('Step 1 quantity reason', { exact: true }).fill('Six measured and accepted')
  await control.getByRole('button', { name: 'Record step 1 quantities', exact: true }).click(); await settled(page)
  const row = (n: number, bucket: string) => ledger.locator('tr').filter({ has: page.locator('td[data-label="Units and material cost"]', { hasText: new RegExp(`^${bucket}$`) }) }).locator(`td[data-label^="Step ${n}:"]`)
  await expect(row(1, 'Completed')).toHaveText(/^6 · /); await expect(row(1, 'Running')).toHaveText(/^4 · /)
  await shots(page, 'reported', ledger)
  await page.getByLabel('Step 1 transfer quantity', { exact: true }).fill('4')
  await page.getByLabel('Step 1 transfer reason', { exact: true }).fill('First four to coating')
  await page.getByRole('button', { name: 'Record step 1 transfer', exact: true }).click(); await settled(page)
  await control.getByLabel('Step 1 hold quantity', { exact: true }).fill('2')
  await control.getByLabel('Step 1 hold reason', { exact: true }).fill('Burr on two parts')
  await control.getByRole('button', { name: 'Hold step 1 units', exact: true }).click(); await settled(page)
  await control.getByLabel('Step 1 backorder quantity', { exact: true }).fill('4')
  await control.getByLabel('Step 1 backorder date', { exact: true }).fill(day(20))
  await control.getByLabel('Step 1 backorder reason', { exact: true }).fill('New tool arrives next week')
  await control.getByRole('button', { name: 'Backorder step 1 units', exact: true }).click(); await settled(page)
  for (const [bucket, quantity] of [['Completed', '0'], ['Handed on', '4'], ['Held', '2'], ['Backordered', '4'], ['Running', '0']]) await expect(row(1, bucket)).toHaveText(new RegExp(`^${quantity} · `))
  await expect(row(2, 'Waiting')).toHaveText(/^4 · /); await expect(row(2, 'Upstream')).toHaveText('6')
  const backorders = ledger.getByRole('region', { name: `${work.reference} manufacturing backorders`, exact: true })
  await expect(backorders).toContainText('4 each at step 1'); await expect(backorders).toContainText('after the required date')
  await expect(backorders).toContainText('4 needed, 4 reserved, 6 issued'); await expect(backorders).toContainText('step 1 Mill'); await expect(backorders).toContainText('23 min')
  await shots(page, 'backordered', ledger)
  await page.reload(); await settled(page); await expect(row(1, 'Held')).toHaveText(/^2 · /)
  const end = await (await page.request.get(origin + '/api/larder/state')).json(), final = end.workOrders.find((w: any) => w.id === work.id)
  expect(final.output).toBe('0'); expect(final.scrap).toBe('0'); expect(final.status).toBe('released'); expect(final.requiredBy).toBe(day(10))
  expect(end.movements.filter((m: any) => m.documentId === work.id).map((m: any) => m.kind)).toEqual(['issue'])
  await page.setViewportSize({ width: 390, height: 900 }); await expect(row(1, 'Backordered')).toBeVisible()
})

test('COST-002 accounts drills through month-end WIP and reconciles the screen and CSV at 1440/390', async ({ page: owner, browser }) => {
  const parent = await mkdtemp(join(process.env.LARDER_WORK_DIR || tmpdir(), 'larder-wip-'))
  const root = join(parent, 'installation')
  let runtime: Awaited<ReturnType<typeof startDev>> | undefined
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined
  try {
    const h = await installation({ now: wipStart })
    const { work, issue, archive } = await (async () => {
      try {
        const fixture = await monthEndWork(h)
        return { ...fixture, archive: await (await h.request('/api/larder/archive')).json() }
      } finally {
        await h.close()
      }
    })()
    // Restore the dated source records through the normal HTTP door so the
    // browser and its download use the same fresh, live installation.
    await freshCopy(process.cwd(), root)
    const port = await freePort()
    await setupLocal(root, port)
    runtime = await startDev(root, port)
    const base = runtime.origin
    await owner.goto(runtime.entry)
    await owner.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
    if (new URL(owner.url()).pathname === '/setup') {
      await owner.getByRole('checkbox').check()
      await owner.getByRole('button', { name: 'Finish setup', exact: true }).click()
      await owner.waitForURL(u => u.pathname === '/app')
    }
    const restored = await owner.request.post(base + '/api/larder/archive/restore', { headers: { Origin: base }, data: archive })
    expect(restored.status()).toBe(200)
    const email = 'browser-wip-accounts@example.test'
    const invited = await owner.request.post(base + '/auth/invite', { headers: { Origin: base }, data: { email, displayName: 'WIP accounts', role: 'member' } })
    expect(invited.status()).toBe(202)
    context = await browser.newContext({ storageState: await owner.context().storageState() })
    const page = await context.newPage()
    await page.goto(base + '/auth/dev/enter?as=' + encodeURIComponent(email))
    await page.waitForURL(u => u.pathname === '/app')
    const { operator } = await (await page.request.get(base + '/auth/session')).json()
    await command(owner, 'role.set', { operatorId: operator.id, role: 'accounts' }, base)
    await page.goto(base + '/app#handoff')
    await page.reload()
    await page.getByRole('navigation', { name: 'Cost reports' }).getByRole('link', { name: 'Work in progress', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Work in progress', exact: true })).toBeVisible()
    const apply = async (from: string, to: string) => {
      await page.getByLabel('From date').fill(from)
      await page.getByLabel('To date').fill(to)
      await page.getByLabel('Job', { exact: true }).selectOption(work.id)
      await page.getByRole('button', { name: 'Apply report filters' }).click()
    }
    const totals = page.locator('section').filter({ has: page.getByRole('heading', { name: 'WIP roll-forward', exact: true }) }).locator('tbody td')
    await apply('2026-01-01', '2026-01-31')
    await expect(totals).toHaveText(['$0.00', '$45.00', '$0.00', '$0.00', '$45.00'])
    await apply('2026-02-01', '2026-02-28')
    await expect(totals).toHaveText(['$45.00', '$76.00', '$28.20', '$14.10', '$78.70'])
    const [opening, additions, transfers, scrap, closing] = (await totals.allTextContents()).map(v => parse(v.replace('$', '')))
    expect(opening + additions - transfers - scrap).toBe(closing)
    const job = page.getByRole('row').filter({ has: page.getByRole('link', { name: work.reference, exact: true }) })
    await expect(job.locator('td[data-label="Aging"]')).toContainText('28 days')
    await job.getByText('Sources ' + work.reference, { exact: true }).click()
    await expect(job.getByText('$30.00 hourly rate · $8.00 hourly burden · rate version 2').first()).toBeVisible()
    await job.getByText('Opening balance transactions', { exact: true }).click()
    await expect(job.getByText('$20.00 hourly rate · $5.00 hourly burden · rate version 1')).toBeVisible()
    await expect(job.getByText('Movement ' + issue.id).first()).toBeVisible()
    await expect(job.getByText('Lot STEEL-JAN').first()).toBeVisible()
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await expect(job.getByText('Lot STEEL-JAN').first()).toBeVisible()
    }

    const exportLink = page.getByRole('link', { name: 'Download this report CSV' })
    await expect(exportLink).toHaveAttribute('download', '')
    const csvPath = '/api/larder/costing/wip.csv?' + february + '&workOrderId=' + work.id
    await expect(exportLink).toHaveAttribute('href', csvPath)
    const [download] = await Promise.all([page.waitForEvent('download'), exportLink.click()])
    expect(download.suggestedFilename()).toBe('larder-costs.csv')
    const csv = await readFile(await download.path(), 'utf8')
    const [exported] = wipCsvSection(csv, 'totals')
    expect(exported).toEqual(februaryCosts)
    expect(parse(exported.openingCost) + parse(exported.additionsCost) - parse(exported.transfersCost) - parse(exported.writeOffCost)).toBe(closing)
    expect(wipCsvSection(csv, 'openingTransactions')).toEqual(expect.arrayContaining([
      expect.objectContaining({ movementIds: [issue.id] }),
      expect.objectContaining({ labor: expect.objectContaining({ hourlyRate: '20', rateVersion: 1 }) }),
    ]))
    await command(owner, 'member.scope', { operatorId: operator.id, costsRestricted: true }, base)
    await page.reload()
    await expect(page.getByRole('status').filter({ hasText: 'Work in progress requires access to costs and wages.' })).toBeVisible()
    await expect(exportLink).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'WIP roll-forward', exact: true })).toHaveCount(0)

    const clocked = await command(owner, 'time.start', { workOrderId: work.id, sequence: 1, phase: 'cleanup' }, base)
    const stopped = await command(owner, 'time.stop', { entryId: clocked.id }, base)
    await owner.goto(base + '/app#make/wo/' + work.id)
    await owner.reload()
    const submitTime = owner.getByRole('button', { name: 'Submit recorded cleanup time for approval', exact: true })
    await submitTime.click()
    await expect(submitTime).toHaveCount(0)
    const state = await (await owner.request.get(base + '/api/larder/state')).json()
    const entry = state.timeEntries.find((e: any) => e.id === stopped.id)
    expect(entry.corrections).toEqual([expect.objectContaining({ status: 'pending', startedAt: stopped.startedAt, stoppedAt: stopped.stoppedAt })])
  } finally {
    await context?.close()
    await stopDev(root, runtime)
    await rm(parent, { recursive: true, force: true, maxRetries: 5 })
  }
})
