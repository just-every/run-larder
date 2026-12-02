import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installation } from './harness.mjs'

const date = '2026-12-02T12:00:00Z'
const file = (name, data) => ({ name: name + '.json', content: JSON.stringify({ data }) })
const master = () => ({
  customers: [{ id: 1, name: 'First customer' }],
  suppliers: [{ id: 1, name: 'First supplier' }],
  locations: [{ id: 1, name: 'Shop' }],
  products: [{ id: 10, name: 'Board', uom: 'pcs', is_producible: true, variants: [{ id: 101, product_id: 10, sku: 'BOARD' }] }],
  materials: [{ id: 20, name: 'Oil', uom: 'l', purchase_uom: 'case', purchase_uom_conversion_rate: 12, variants: [{ id: 201, material_id: 20, sku: 'OIL' }] }],
})
const sale = () => ({ id: 1, customer_id: 1, location_id: 1, currency: 'USD', order_no: 'SO-1', status: 'NOT_SHIPPED', delivery_date: date,
  sales_order_rows: [{ id: 11, sales_order_id: 1, variant_id: 101, quantity: 4, price_per_unit: 5 }] })
const purchase = () => ({ id: 1, supplier_id: 1, location_id: 1, currency: 'USD', order_no: 'PO-1', status: 'NOT_RECEIVED', entity_type: 'regular', expected_arrival_date: date,
  purchase_order_rows: [{ id: 11, purchase_order_id: 1, variant_id: 201, quantity: 2, price_per_unit: 24, purchase_uom: 'case', purchase_uom_conversion_rate: 12 }] })
const preview = (h, tables) => h.command('import.katana.preview', { label: 'Review', sourceCurrency: 'USD', files: Object.entries(tables).map(([name, data]) => file(name, data)) })
const commit = (h, p) => h.command('import.commit', { importId: p.id, version: p.version, acceptRejected: p.rejected.length, acceptNotes: p.notes.length })

test('MOVE-001 accepts only orders whose native financial terms reconcile with Katana', async t => {
  const h = await installation()
  t.after(() => h.close())
  const sales = [], purchases = []
  function sample(orders, template, change) {
    const o = template(), rows = orders === sales ? o.sales_order_rows : o.purchase_order_rows
    o.id = orders.length + 1
    o.order_no += '-' + o.id
    rows[0].id = o.id
    rows[0][orders === sales ? 'sales_order_id' : 'purchase_order_id'] = o.id
    change(o, rows[0])
    orders.push(o)
  }
  const cases = [
    [sales, sale, o => { o.invoicing_status = 'invoiced' }],
    [sales, sale, o => { o.shipping_fee = { amount: 10 } }],
    [sales, sale, (_, l) => { l.tax_rate_id = 55 }],
    [sales, sale, o => { o.total = '21.00' }],
    [sales, sale, (_, l) => { l.total = '21.00' }],
    [sales, sale, (_, l) => { l.price_per_unit_in_base_currency = '7' }],
    [purchases, purchase, o => { o.billing_status = 'PARTIALLY_BILLED' }],
    [purchases, purchase, (_, l) => { l.landed_cost = '4.50' }],
    [purchases, purchase, (_, l) => { l.currency = 'CAD' }],
    [purchases, purchase, (_, l) => { l.conversion_rate = '1.2' }],
    [purchases, purchase, (_, l) => { delete l.purchase_uom_conversion_rate }],
  ]
  for (const args of cases) sample(...args)
  sample(sales, sale, (o, l) => { o.total = l.total = 20; o.total_in_base_currency = 20; l.price_per_unit_in_base_currency = 5 })
  sample(purchases, purchase, (o, l) => { o.total = l.total = 48 })
  const b = await preview(h, { ...master(), sales_orders: sales, purchase_orders: purchases })
  await commit(h, b)
  const s = await h.state()
  for (const [records, source, entity, lines] of [[s.salesOrders, sales, 'sales_orders', 'sales_order_rows'], [s.purchaseOrders, purchases, 'purchase_orders', 'purchase_order_rows']]) {
    assert.deepEqual(records.map(r => r.reference), [source.at(-1).order_no], entity)
    assert.deepEqual(b.receipt[lines], { input: source.length, carried: 1, notCarried: source.length - 1 })
    for (const o of source.slice(0, -1)) assert.ok(b.rejected.some(r => r.entity === entity && r.sourceId === String(o.id) && r.reason))
  }
  assert.equal(s.purchaseOrders[0].exposure, '48')
})

test('MOVE-001 sales fulfillments cannot attach to a purchase with the same Katana ID', async t => {
  const h = await installation()
  t.after(() => h.close())
  const s = sale()
  s.status = 'PARTIALLY_DELIVERED'
  const b = await preview(h, { ...master(), sales_orders: [s], purchase_orders: [purchase()], sales_order_fulfillments: [{
    id: 27, sales_order_id: 1, picked_date: date, status: 'DELIVERED', sales_order_fulfillment_rows: [{ id: 31, sales_order_row_id: 11, quantity: 1 }],
  }] })
  assert.deepEqual(b.receipt.sales_order_fulfillments, { input: 1, carried: 1, notCarried: 0 })
  assert.deepEqual(b.receipt.sales_order_fulfillment_rows, { input: 1, carried: 1, notCarried: 0 })
  await commit(h, b)
  const state = await h.state()
  assert.equal(state.purchaseOrders.length, 1)
  assert.deepEqual(state.sourceHistory.map(r => r.orderId), [state.salesOrders[0].id])
})

test('MOVE-001 conflicting customer IDs cannot assign a sale to an arbitrary customer', async t => {
  const h = await installation()
  t.after(() => h.close())
  const m = master()
  m.customers.push({ id: 1, name: 'Other customer' })
  const b = await preview(h, { ...m, sales_orders: [sale()] })
  assert.deepEqual(b.receipt.customers, { input: 2, carried: 0, notCarried: 2 })
  assert.equal(b.receipt.sales_orders.notCarried, 1)
  await commit(h, b)
  assert.equal((await h.state()).salesOrders.length, 0)
})

test('MOVE-001 an invalid ingredient or operation cannot produce an incomplete live recipe', async t => {
  const h = await installation()
  t.after(() => h.close())
  const m = master()
  m.products[0].operations_in_sequence = true
  const valid = { id: 1, product_variant_id: 101, ingredient_variant_id: 201, quantity: 2 }
  for (const extra of [
    { bom_rows: [valid, { ...valid, id: null }] },
    { bom_rows: [valid], product_operation_rows: [{ product_variant_id: 101, operation_name: 'Polish' }] },
  ]) {
    const b = await preview(h, { ...m, ...extra })
    assert.equal(b.receipt.bom_rows.carried, 0)
    assert.equal(b.receipt.bom_rows.input, b.receipt.bom_rows.notCarried)
  }
})

test('MOVE-001 recipe cycle detection uses the IDs that will be published', async t => {
  const h = await installation()
  t.after(() => h.close())
  const b = await preview(h, { ...master(), bom_rows: [{ id: 1, product_variant_id: 101, ingredient_variant_id: 101, quantity: 1 }] })
  assert.deepEqual(b.receipt.bom_rows, { input: 1, carried: 0, notCarried: 1 })
  await commit(h, b)
  assert.equal((await h.state()).boms.length, 0)
})

test('MOVE-001 a rejected separate order line keeps the entire affected order out', async t => {
  const h = await installation()
  t.after(() => h.close())
  const o = sale()
  const [line] = o.sales_order_rows
  delete o.sales_order_rows
  const b = await preview(h, { ...master(), sales_orders: [o], sales_order_rows: [line, { ...line, id: null, quantity: 7 }] })
  assert.deepEqual(b.receipt.sales_order_rows, { input: 2, carried: 0, notCarried: 2 })
  assert.equal(b.receipt.sales_orders.notCarried, 1)
})

test('MOVE-001 a business archive restore cannot claim missing sign-in identities on replay', async t => {
  const source = await installation()
  t.after(() => source.close())
  const payload = { label: 'Staff move-in', sourceCurrency: 'USD', roles: { 7: 'sales' },
    files: [file('users', [{ id: 7, firstName: 'Ada', lastName: 'Dale', email: 'ada@example.test' }])] }
  const p = await source.command('import.katana.preview', payload)
  await commit(source, p)
  const archive = await (await source.request('/api/larder/archive')).json()
  const dest = await installation()
  t.after(() => dest.close())
  const restore = await dest.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restore.status, 200)
  assert.ok(!(await dest.state()).operators.some(o => o.email === 'ada@example.test'))
  await dest.command('import.katana.preview', payload, { error: 'RESTORED_TEAM' })
})

test('MOVE-001 contact erasure changes only the fields named in the review', async t => {
  const h = await installation()
  t.after(() => h.close())
  const b = await preview(h, { customers: [{ id: 1, name: 'First customer', email: 'first@example.test', phone: '+1 555 0100', comment: 'Call before delivery' }] })
  await commit(h, b)
  const [party] = (await h.state()).parties
  const review = await (await h.request('/api/larder/retention/contact?partyId=' + party.id)).json()
  assert.deepEqual(review.eligibleFields, ['name', 'email'])
  await h.command('erasure.contact', { partyId: party.id, reviewedVersion: review.version, consent: true, reason: 'Contact request' })
  const [erased] = (await h.state()).parties
  assert.equal(erased.email, '')
  assert.deepEqual([erased.katanaPhone, erased.katanaComment], [party.katanaPhone, party.katanaComment])
})

test('MOVE-001 a repeated upload reserves its command ID without changing business state', async t => {
  const h = await installation()
  t.after(() => h.close())
  const p = { label: 'Review', sourceCurrency: 'USD', files: [file('customers', [{ id: 99, name: 'Shipping Co.' }])] }
  const first = await h.command('import.katana.preview', p)
  const version = (await h.state()).version
  const commandId = 'katana-repeat-review'
  const retry = await h.command('import.katana.preview', p, { commandId })
  assert.deepEqual(first, retry)
  assert.equal((await h.state()).version, version)
  await h.command('import.katana.preview', { ...p, label: 'Different request' }, { commandId, error: 'IDEMPOTENCY' })
})

test('MOVE-001 a later capture cannot resolve another factory’s bare customer ID', async t => {
  const h = await installation()
  t.after(() => h.close())
  await commit(h, await preview(h, master()))
  const m = master()
  for (const customers of [[], [{ id: 1, name: 'A different business' }]]) {
    const b = await preview(h, { ...m, customers, sales_orders: [sale()] })
    assert.equal(b.receipt.sales_orders.notCarried, 1)
  }
  const b = await preview(h, { ...master(), sales_orders: [sale()] })
  await commit(h, b)
  const state = await h.state()
  assert.equal(state.salesOrders.length, 1)
  assert.equal(state.salesOrders[0].customerId, state.parties.find(p => p.name === 'First customer').id)
})

test('MOVE-001 a line embedded under another customer’s order cannot become a live sale', async t => {
  const h = await installation()
  t.after(() => h.close())
  const other = { ...sale(), id: 2, order_no: 'SO-2', customer_id: 2 }
  delete other.sales_order_rows
  const first = sale()
  first.sales_order_rows[0].sales_order_id = other.id
  const m = master()
  m.customers.push({ id: 2, name: 'Second customer' })
  const b = await preview(h, { ...m, sales_orders: [first, other] })
  assert.deepEqual(b.receipt.sales_orders, { input: 2, carried: 0, notCarried: 2 })
  assert.equal(b.receipt.sales_order_rows.notCarried, 1)
})

test('MOVE-001 original numeric price precision survives parsing until decimal validation', async t => {
  const h = await installation()
  t.after(() => h.close())
  const original = file('sales_orders', [sale()])
  original.content = original.content.replace('"price_per_unit":5', '"price_per_unit":5.0000000000000001')
  const b = await h.command('import.katana.preview', { label: 'Price precision', sourceCurrency: 'USD',
    files: [...Object.entries(master()).map(([name, data]) => file(name, data)), original] })
  assert.deepEqual(b.receipt.sales_orders, { input: 1, carried: 0, notCarried: 1 })
})

test('MOVE-001 live sales and purchasing respect the installation approval thresholds at commit', async t => {
  const h = await installation()
  t.after(() => h.close())
  const tables = { ...master(), sales_orders: [sale()], purchase_orders: [purchase()] }
  const staged = await preview(h, tables)
  await h.command('approval.policy', { category: 'spend', thresholdUsd: '48', signatures: 2, expiryMinutes: 60, reason: 'Two signatures for spend' })
  await h.command('approval.policy', { category: 'margin', thresholdPercent: '20', signatures: 2, expiryMinutes: 60, reason: 'Review unknown margins' })
  await h.command('import.commit', { importId: staged.id, version: staged.version, acceptRejected: 0, acceptNotes: staged.notes.length }, { error: 'STALE' })
  const checked = await preview(h, tables)
  assert.equal(checked.receipt.purchase_orders.notCarried, 1)
  assert.equal(checked.receipt.sales_orders.notCarried, 1)
  await commit(h, checked)
  const state = await h.state()
  assert.deepEqual([state.purchaseOrders.length, state.salesOrders.length], [0, 0])
})

test('MOVE-001 a manager whose purchasing approval was removed cannot sign an imported PO', async t => {
  const h = await installation()
  t.after(() => h.close())
  const manager = await h.person('supervisor@example.test', 'manager')
  const custom = await h.command('role.custom', { base: 'manager', name: 'No purchase approval', removedDoors: ['po.approve'], reason: 'Separation of duties' })
  await h.command('role.assign', { operatorId: manager.id, customRoleId: custom.id })
  const b = await preview(h, { ...master(), purchase_orders: [purchase()] })
  const approval = { importId: b.id, version: b.version, acceptRejected: b.rejected.length, acceptNotes: b.notes.length }
  await manager.run('import.commit', approval, { error: 'FORBIDDEN' })
  assert.equal((await h.state()).purchaseOrders.length, 0)
  await h.command('import.commit', approval)
  assert.equal((await h.state()).purchaseOrders.length, 1)
})
