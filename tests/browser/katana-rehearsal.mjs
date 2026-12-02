// Run on a fresh local Mōri Workshop installation. Read the private RER entry
// from its log and emit counts and timings only. The normal suite covers the
// same import protocol using the native agent role against a real Worker/D1.
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium, expect } from '@playwright/test'
import { redact } from './runtime.mjs'

const [runtimeLog, databasePath, checkpoint] = process.argv.slice(2)
if (!runtimeLog || !databasePath || !checkpoint) throw new Error('Pass private local paths for the rer dev log, D1 database and pre-import archive.')
const entry = (await readFile(runtimeLog, 'utf8')).match(/^RER_OPEN\s+(\S+)/m)?.[1]
if (!entry) throw new Error('The local run has no owner entry.')
const { origin, hostname } = new URL(entry)
if (!['127.0.0.1', 'localhost'].includes(hostname)) throw new Error('This fixture rehearsal requires a loopback installation.')
const db = new DatabaseSync(databasePath, { readOnly: true })
const outbound = () => ({
  messages: db.prepare('SELECT COUNT(*) AS n FROM rer_mail_development_outbox').get().n,
  issuedSignInLinks: db.prepare('SELECT COUNT(*) AS n FROM oa_tokens').get().n,
})
const fixture = new URL('../../fixtures/katana/', import.meta.url)
const files = (await readdir(fixture)).filter(f => f.endsWith('.json')).map(f => join(fixture.pathname, f))
const sample = async (file, index = 0) => (JSON.parse(await readFile(new URL(file, fixture), 'utf8'))).data[index]
const roles = { 301: 'keep', 302: 'sales' }
for (let id = 303; id <= 323; id++) roles[id] = 'operator'

const browser = await chromium.launch({ args: ['--no-sandbox'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  const errors = []
  page.on('pageerror', error => errors.push(error))
  try { await page.goto(entry); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname)) }
  catch { throw new Error('The private local owner entry did not open.') }
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }
  const state = async () => (await page.request.get(origin + '/api/larder/state')).json()
  const command = async (type, payload) => {
    const response = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { type, payload, commandId: crypto.randomUUID() } })
    const body = await response.json()
    assert.ok(body.ok, `Command ${type} failed with ${body.error?.code}`)
    return body.result
  }
  const card = title => page.locator('section.card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const go = async path => {
    await page.goto(origin + '/app#' + path)
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  }
  const baseline = await state()
  const prior = baseline.imports.find(b => b.kit === 'katana' && b.label === 'Mōri Workshop cutover' && b.status === 'committed')
  assert.ok(baseline.items.length === 0 || prior, 'Use a fresh rehearsal or the already committed fixture')
  if (prior) await readFile(checkpoint)
  const addr = { street: '10 Sample Workshop Way', city: 'Portland', state: 'OR', postalCode: '97201', country: 'US' }
  if (!(await state()).businessProfiles.length) await command('business.save', { version: 0, legalName: 'Mōri Workshop LLC', timeZone: 'America/Los_Angeles', workingWeek: [1,2,3,4,5], fiscalYearStart: '01-01', billingAddress: addr, shippingAddress: addr })
  if (!prior) {
    const archive = await page.request.get(origin + '/api/larder/archive')
    assert.equal(archive.status(), 200)
    await writeFile(checkpoint, await archive.body(), { mode: 0o600, flag: 'wx' })
  }
  const mailBefore = outbound()
  const start = performance.now()
  await go('more/move-in')
  const capture = card('Preview a Katana API capture')
  const upload = async () => {
    await capture.getByLabel('Label', { exact: true }).fill('Mōri Workshop cutover')
    await capture.getByLabel('Katana API JSON files').setInputFiles(files)
    await capture.getByLabel('Opening count date').fill('2026-12-02')
    await capture.getByLabel('Counted by').fill('Elena Ruiz')
    await capture.getByLabel('Katana factory base currency').fill('USD')
    await capture.getByLabel('User roles').fill(JSON.stringify(roles))
  }
  const click = async (control, type) => {
    const response = page.waitForResponse(r => r.url() === origin + '/api/larder/commands' && r.request().method() === 'POST' && r.request().postDataJSON().type === type)
    const at = performance.now()
    await control.click()
    const body = await (await response).json()
    assert.ok(body.ok, `Command ${type} failed with ${body.error?.code}`)
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    return { result: body.result, ms: Math.round(performance.now() - at) }
  }
  await upload()
  const preview = await click(capture.getByRole('button', { name: 'Preview Katana' }), 'import.katana.preview')
  assert.equal(preview.result.status, prior ? 'committed' : 'previewed')
  if (prior) assert.deepEqual(await state(), baseline)
  else assert.equal((await state()).items.length, 0)
  await expect(page.getByRole('heading', { name: 'Active identities for owner review' })).toBeVisible()
  const committed = prior ? { result: preview.result, ms: null } :
    await click(page.getByRole('button', { name: 'Accept receipt and commit Katana move-in' }), 'import.commit')
  assert.equal(committed.result.status, 'committed')
  const installed = await state()
  const read = await (await page.request.get(origin + '/api/larder/imports/' + committed.result.id + '.json')).json()
  assert.deepEqual(read.receipt, committed.result.receipt)
  for (const tally of Object.values(read.receipt)) assert.equal(tally.input, tally.carried + tally.notCarried)
  const nativeIds = new Set([
    ...installed.parties, ...installed.items, ...installed.locations, ...installed.boms, ...installed.openings, ...installed.lots, ...installed.operators, ...installed.sourceHistory,
    ...installed.salesOrders.flatMap(o => [o, ...o.lines]), ...installed.purchaseOrders.flatMap(o => [o, ...o.lines]),
  ].map(r => r.id))
  for (const mapped of read.carried) assert.ok(nativeIds.has(mapped.targetId), `Missing target for ${mapped.entity}/${mapped.sourceId}`)
  await upload()
  const repeated = await click(capture.getByRole('button', { name: 'Preview Katana' }), 'import.katana.preview')
  assert.deepEqual(repeated.result, committed.result)
  assert.deepEqual(await state(), installed)

  const [customer, product, order, purchase, person] = await Promise.all([
    sample('customers.json'), sample('products.json'), sample('sales_orders.json'), sample('purchase_orders.json'), sample('users.json', 1),
  ])
  const user = installed.operators.find(u => u.email === person.email)
  assert.equal(user.status, 'active')
  const firstVariant = product.variants[0]
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 920 })
    await go('more/setup')
    const customerRow = card('Customers and suppliers').getByRole('row').filter({ hasText: customer.name })
    for (const value of [customer.name, 'Customer', customer.email, customer.phone]) await expect(customerRow).toContainText(value)
    await customerRow.locator('summary').click()
    assert.equal(await customerRow.locator('details p').textContent(), customer.comment)
    const itemRow = card('Items').getByRole('row').filter({ hasText: firstVariant.sku })
    for (const value of [firstVariant.sku, product.name, product.uom, firstVariant.config_attributes[0].config_value, '$50.50', 'Made'])
      await expect(itemRow).toContainText(value)
    await itemRow.locator('summary').click()
    assert.equal(await itemRow.locator('details p').textContent(), product.additional_info)

    const nativeOrder = installed.salesOrders.find(o => o.reference === order.order_no)
    await go('orders/' + nativeOrder.id)
    await expect(page.getByRole('heading', { name: order.order_no, exact: true })).toBeVisible()
    for (const value of [customer.name, order.customer_ref, order.delivery_date, 'Part shipped']) await expect(page.locator('main')).toContainText(value)
    await page.locator('summary').filter({ hasText: 'Katana order notes' }).click()
    assert.equal(await page.locator('details').filter({ hasText: 'Katana order notes' }).locator('p').textContent(), order.additional_info)
    const shippedSku = installed.items.find(i => i.id === nativeOrder.lines.find(l => l.sourceId === 'katana:sales_order_rows:' + order.sales_order_rows[0].id).itemId).sku
    const shippedLine = card('Order lines').getByRole('row').filter({ hasText: shippedSku })
    const shippedCell = shippedLine.locator('td').nth(3)
    await expect(shippedCell).toHaveText('1.25')
    await expect(shippedCell).toBeVisible()

    const nativePurchase = installed.purchaseOrders.find(o => o.reference === purchase.order_no)
    await go('make/po/' + nativePurchase.id)
    await expect(page.getByRole('heading', { name: /PO-1101 Part received/ })).toBeVisible()
    await expect(page.locator('main')).toContainText(purchase.additional_info)
    await expect(page.locator('main').getByRole('row').filter({ hasText: 'Workshop material' }).first()).toContainText('$2.00')
    await go('more/people')
    const member = card('Team').getByRole('row').filter({ hasText: person.email })
    for (const value of [person.firstName + ' ' + person.lastName, person.email, 'Active', 'Sales']) await expect(member).toContainText(value)
  }

  const customerView = await browser.newContext()
  try {
    const lobby = await customerView.newPage()
    assert.equal((await lobby.goto(origin))?.status(), 200)
    await expect(lobby.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible()
    for (const path of ['/api/larder/state', '/api/larder/archive', '/api/larder/imports/' + committed.result.id + '.json'])
      assert.equal((await customerView.request.get(origin + path)).status(), 401)
    assert.equal((await customerView.request.get(origin + '/app', { maxRedirects: 0 })).status(), 303)
  } finally { await customerView.close() }
  assert.equal(errors.length, 0, 'Owner screens hydrated without page errors')
  assert.deepEqual(outbound(), mailBefore)
  const newUserEmails = committed.result.team.filter(p => p.role !== 'Keep existing role').map(p => p.email)
  const addressed = db.prepare('SELECT COUNT(*) AS n FROM rer_mail_development_outbox m WHERE EXISTS(SELECT 1 FROM json_each(?) e WHERE instr(lower(m.message), e.value) > 0)').get(JSON.stringify(newUserEmails)).n
  assert.equal(addressed, 0)
  console.log(JSON.stringify({ previewMs: preview.ms, commitMs: committed.ms, repeatMs: repeated.ms, totalMs: Math.round(performance.now() - start),
    originalPreviewToCommitMs: Date.parse(committed.result.committedAt) - Date.parse(committed.result.createdAt), readback: Boolean(prior),
    viewports: [1440, 390], ownerRecords: 5, customer: 'public lobby and private-record denial', mailDelta: 0, signInLinkDelta: 0, receipt: read.receipt }))
} catch (error) {
  console.error(redact(error.message))
  process.exitCode = 1
} finally {
  await browser.close()
  db.close()
}
