import test from 'node:test'
import assert from 'node:assert/strict'
import { installation, evidence } from './harness.mjs'

test('DEMAND-007 invoices selected shipped quantities and replays an atomic bulk invoice', async t => {
  const h = await installation(); t.after(() => h.close())
  const accounts = await h.person('invoices@example.test', 'accounts')
  const sales = await h.person('orders@example.test', 'sales')
  const day = new Date().toISOString().slice(0, 10)
  const location = await h.command('location.save', { name: 'Shipping shelf' })
  const item = await h.command('item.save', { sku: 'WASHER', name: 'Brass washer', kind: 'buy', baseUnit: 'each' })
  const customer = await h.command('party.save', { name: 'Assembly Works', kind: 'customer' })
  await h.command('opening.record', { locationId: location.id, countedOn: day, countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: evidence(), lines: [{ itemId: item.id, quantity: '10', unitCost: '0.1' }] })
  async function order(...quantities) {
    const lines = quantities.map(quantity => ({ itemId: item.id, quantity, unitPrice: '0.333333' }))
    const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: day, lines })
    return h.command('so.confirm', { orderId: quote.id, version: quote.version })
  }
  async function pack(order, quantity) {
    const pick = await h.command('shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: location.id, quantity }] })
    return h.command('shipment.pack', { shipmentId: pick.id, version: pick.version, packages: 1 })
  }
  const dispatch = packed => h.command('shipment.ship', { shipmentId: packed.id, version: packed.version, carrier: 'Local freight' })
  const target = (state, order) => ({ orderId: order.id, version: state.salesOrders.find(o => o.id === order.id).version })
  const selection = (state, order, quantity) => ({ ...target(state, order), lines: [{ lineId: order.lines[0].id, quantity }] })
  const money = (invoice) => [invoice.amount, invoice.usdAmount]

  const partial = await order('4', '1'), first = await order('1'), second = await order('2'), unshipped = await order('1')
  const packed = await pack(partial, '2')
  let state = await h.state()
  assert.equal(state.salesInvoices[partial.id].status, 'Not invoiced')
  await accounts.run('so.invoice', selection(state, partial, '1'), { error: 'INVOICE_EXCEEDS' })
  await dispatch(packed)
  const before = await h.state()
  const untouchedLine = { lineId: partial.lines[1].id, invoiced: '0', available: '0' }
  assert.deepEqual(before.salesInvoices[partial.id].lines, [{ lineId: partial.lines[0].id, invoiced: '0', available: '2' }, untouchedLine])
  await accounts.run('so.invoice', selection(before, partial, '3'), { error: 'INVOICE_EXCEEDS' })
  await accounts.run('so.invoice', { ...target(before, partial), lines: [{ lineId: untouchedLine.lineId, quantity: '1' }] }, { error: 'INVOICE_EXCEEDS' })
  assert.equal((await h.state()).version, before.version)
  const selected = selection(before, partial, '1')
  const invoice = await accounts.run('so.invoice', selected, { commandId: 'invoice-some-001' })
  assert.deepEqual(await accounts.run('so.invoice', selected, { commandId: 'invoice-some-001' }), invoice)
  assert.deepEqual(money(invoice), ['0.34', '0.34'])
  assert.equal(invoice.lines[0].quantity, '1')
  assert.equal(before.movements.find(m => m.id === invoice.lines[0].movementId).documentId, packed.id)
  state = await h.state()
  assert.equal(state.salesInvoices[partial.id].status, 'Partially invoiced')
  assert.deepEqual(state.salesInvoices[partial.id].lines, [{ lineId: partial.lines[0].id, invoiced: '1', available: '1' }, untouchedLine])
  await accounts.run('so.invoice', selection(state, partial, '2'), { error: 'INVOICE_EXCEEDS' })
  const remainder = await accounts.run('so.invoice', target(state, partial))
  assert.deepEqual(money(remainder), ['0.33', '0.33'])
  assert.equal(remainder.lines[0].movementId, invoice.lines[0].movementId)
  state = await h.state()
  await accounts.run('so.invoice', selection(state, partial, '1'), { error: 'INVOICE_EXCEEDS' })
  assert.deepEqual(state.movements, before.movements)
  assert.deepEqual(state.reservations, before.reservations)

  await dispatch(await pack(first, '1'))
  await dispatch(await pack(second, '2'))
  state = await h.state()
  const bulk = { orders: [target(state, first), target(state, second)] }
  await sales.run('so.invoice', bulk, { error: 'FORBIDDEN' })
  await accounts.run('so.invoice', { orders: [bulk.orders[0], target(state, unshipped)] }, { error: 'NOTHING_TO_INVOICE' })
  await accounts.run('so.invoice', { orders: [bulk.orders[0], { ...bulk.orders[1], version: bulk.orders[1].version - 1 }] }, { error: 'STALE' })
  assert.equal((await h.state()).version, state.version)

  const commandId = 'invoice-bulk-001'
  const [result, replay] = await Promise.all([
    accounts.run('so.invoice', bulk, { commandId }),
    accounts.run('so.invoice', bulk, { commandId }),
  ])
  assert.deepEqual(replay, result)
  assert.deepEqual(await accounts.run('so.invoice', bulk, { commandId }), result)
  await accounts.run('so.invoice', { orders: bulk.orders.slice(0, 1) }, { commandId, error: 'IDEMPOTENCY' })
  state = await h.state()
  assert.deepEqual(result.invoices.map(x => x.orderId), [first.id, second.id])
  for (const order of [first, second]) {
    assert.deepEqual(state.salesOrders.find(o => o.id === order.id).invoices, result.invoices.filter(x => x.orderId === order.id))
    assert.equal(state.salesInvoices[order.id].status, 'Invoiced')
    assert.equal(state.salesInvoices[order.id].canInvoiceAll, false)
  }
  assert.equal(state.salesInvoices[unshipped.id].status, 'Not invoiced')
  await accounts.run('so.invoice', { orders: [target(state, first), target(state, second)] }, { error: 'NOTHING_TO_INVOICE' })
  await h.command('member.scope', { operatorId: accounts.id, locations: [location.id] })
  await accounts.run('so.invoice', bulk, { commandId, error: 'FORBIDDEN' })

  await h.command('movement.reverse', { documentKind: 'shipments', documentId: packed.id, reason: 'The parcel did not leave' })
  state = await h.state()
  assert.equal(state.salesInvoices[partial.id].status, 'Not invoiced')
  await h.command('so.invoice', selection(state, partial, '1'), { error: 'INVOICE_EXCEEDS' })
  const credit = await h.command('so.invoice', target(state, partial))
  assert.equal(credit.lines[0].sourceMovementId, invoice.lines[0].movementId)
  assert.deepEqual(money(credit), ['-0.67', '-0.67'])
})
