import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { evidence, installation } from './harness.mjs'

const checkChannelImportsAreAuthorizedAtomicIdempotentChannel = ['DEMAND-008 channel imports are authorized, atomic and idempotent by channel and source order ID', async t => {
  const h = await installation()
  t.after(() => h.close())
  const customer = await h.command('party.save', { name: 'Channel buyer', kind: 'customer' })
  const item = await h.command('item.save', { sku: 'HNDL-12', name: 'Cabinet handle', kind: 'buy', baseUnit: 'each', standardCost: '8' })
  const location = await h.command('location.save', { name: 'Dispatch rack' })
  const countedOn = new Date().toISOString().slice(0, 10)
  await h.command('opening.record', { locationId: location.id, countedOn, countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: evidence(), lines: [{ itemId: item.id, quantity: '5', unitCost: '8' }] })
  const order = { sourceId: '1001', reference: '#S1001', promiseDate: '2030-02-01', fulfillment: 'merchant', lines: [{ sku: item.sku, quantity: '3', unitPrice: '14' }] }
  const payload = (channel, ...orders) => ({ channel, customerId: customer.id, content: JSON.stringify({ currency: 'USD', orders }) })
  const shopify = payload('shopify', order)
  const amazon = payload('amazon', { ...order, reference: 'AMZ-1001' })
  assert.equal((await h.send('so.importChannel', shopify, { as: '' })).res.status, 401)
  const warehouse = await h.person('dispatch@example.test', 'warehouse')
  await warehouse.run('so.importChannel', shopify, { error: 'FORBIDDEN' })
  const sales = await h.person('orders@example.test', 'sales')
  const outbound = h.outboundCount()

  const raced = await Promise.all(Array.from({ length: 4 }, () => sales.run('so.importChannel', shopify)))
  const shopifyId = raced[0].orders[0].id
  assert.ok(raced.every(x => x.orders[0].id === shopifyId))
  assert.deepEqual(raced.map(x => x.orders[0].outcome).sort(), ['imported', 'replayed', 'replayed', 'replayed'])
  const [amazonOrder] = (await sales.run('so.importChannel', amazon)).orders
  assert.notEqual(amazonOrder.id, shopifyId)

  const extra = { ...order, sourceId: '1002', reference: '#S1002' }
  await sales.run('so.importChannel', payload('shopify', extra, { ...order, promiseDate: '2030-02-02' }), { error: 'IDEMPOTENCY' })
  const unsupported = await sales.run('so.importChannel', payload('shopify', extra, {
    ...extra, lines: [{ ...order.lines[0], tax: '1.00', discount: '2.00' }],
  }), { error: 'INPUT' })
  assert.match(unsupported.error.message, /Order 2, line 1.*"tax", "discount".*Nothing was imported/)
  await sales.run('so.importChannel', payload('amazon', { ...extra, fulfillment: 'fba' }), { error: 'INPUT' })
  await sales.run('so.importChannel', payload('shopify', { ...extra, promiseDate: '2030-02-30' }), { error: 'INPUT' })
  await sales.run('so.importChannel', payload('shopify', { ...extra, lines: [{ ...order.lines[0], sku: 'UNKNOWN' }] }), { error: 'INPUT' })
  const after = await h.invariant()
  assert.equal(after.salesOrders.length, 2)
  assert.deepEqual(after.salesOrders.map(o => [o.channel, o.channelImport.sourceId, o.channelImport.reference]).sort(), [
    ['amazon', '1001', 'AMZ-1001'], ['shopify', '1001', '#S1001'],
  ])
  assert.equal(after.salesOrders.find(o => o.id === amazonOrder.id).lines[0].quantity, '3')
  assert.deepEqual(after.salesOrders.find(o => o.id === shopifyId).channelImport.original, {
    currency: 'USD', fulfillment: order.fulfillment, promiseDate: order.promiseDate, lines: order.lines,
  })
  assert.equal(after.reservations.find(r => r.demandId === shopifyId).quantity, '3')
  assert.equal(after.reservations.find(r => r.demandId === amazonOrder.id).quantity, '2')
  assert.deepEqual(after.movements.map(m => m.quantity), ['5'])
  assert.equal(h.outboundCount(), outbound)

  const saved = await h.send('so.importChannel', shopify, { as: sales.cookie })
  assert.equal(saved.res.status, 200)
  await h.command('member.scope', { operatorId: sales.id, locations: null, costsRestricted: true })
  await sales.run('so.importChannel', shopify, { commandId: saved.commandId, error: 'FORBIDDEN' })
  const restricted = (await h.state(sales.cookie)).salesOrders.find(o => o.id === shopifyId).channelImport
  assert.equal(restricted.termsDigest, 'restricted')
  assert.equal(restricted.original.lines[0].unitPrice, 'restricted')
  assert.equal(restricted.original.lines[0].quantity, '3')
  await h.command('member.scope', { operatorId: sales.id, locations: [location.id], costsRestricted: false })
  await sales.run('so.importChannel', shopify, { error: 'FORBIDDEN' })
  await h.command('member.scope', { operatorId: sales.id, locations: null, costsRestricted: false })
  const custom = await h.command('role.custom', { name: 'Sales without confirmation', base: 'sales', removedDoors: ['so.confirm'] })
  await h.command('role.assign', { operatorId: sales.id, customRoleId: custom.id })
  await sales.run('so.importChannel', shopify, { commandId: saved.commandId, error: 'FORBIDDEN' })

  const destination = await installation()
  t.after(() => destination.close())
  await destination.command('so.importChannel', shopify, { error: 'NOT_FOUND' })
  assert.deepEqual((await destination.state()).salesOrders, [])
  const archive = await (await h.request('/api/larder/archive')).json()
  const restored = await destination.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restored.status, 200, await restored.text())
  const restoredOrder = (await destination.state()).salesOrders.find(o => o.id === shopifyId)
  assert.deepEqual(restoredOrder.channelImport, after.salesOrders.find(o => o.id === shopifyId).channelImport)
  assert.deepEqual((await destination.command('so.importChannel', shopify)).orders, [
    { id: shopifyId, reference: restoredOrder.reference, outcome: 'replayed' },
  ])
}]

const checkChannelOrdersRequiringMarginApprovalRemainUnreserved = ['DEMAND-008 channel orders requiring margin approval remain unreserved quotes', async t => {
  const h = await installation()
  t.after(() => h.close())
  const customer = await h.command('party.save', { name: 'Commercial buyer', kind: 'customer' })
  const item = await h.command('item.save', { sku: 'HINGE-2', name: 'Hinge', kind: 'buy', baseUnit: 'each', standardCost: '8' })
  const location = await h.command('location.save', { name: 'Hinge rack' })
  await h.command('opening.record', { locationId: location.id, countedOn: new Date().toISOString().slice(0, 10), countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: evidence(), lines: [{ itemId: item.id, quantity: '4', unitCost: '8' }] })
  await h.command('approval.policy', { category: 'margin', thresholdPercent: '30', signatures: 1, expiryMinutes: 120, reason: 'Review orders below a 30% margin' })
  const sales = await h.person('commercial@example.test', 'sales')
  const imported = await sales.run('so.importChannel', { channel: 'shopify', customerId: customer.id, content: JSON.stringify({
    currency: 'USD', orders: [{ sourceId: 'H2', reference: '#H2', promiseDate: '2030-02-01', fulfillment: 'merchant', lines: [{ sku: item.sku, quantity: '3', unitPrice: '8' }] }],
  }) })
  const [result] = imported.orders
  assert.equal(result.outcome, 'needs approval')
  const quoted = await h.state()
  const order = quoted.salesOrders.find(o => o.id === result.id)
  assert.equal(order.status, 'quote')
  assert.deepEqual(quoted.reservations, [])
  await sales.run('so.confirm', { orderId: order.id, version: order.version }, { error: 'FORBIDDEN' })
  const manager = await h.person('approval@example.test', 'manager')
  const confirmed = await manager.run('so.confirm', { orderId: order.id, version: order.version })
  assert.equal(confirmed.status, 'confirmed')
  assert.equal((await h.invariant()).reservations[0].quantity, '3')
}]

journey("DEMAND-008 channel import, reservation and margin approval", [
  checkChannelImportsAreAuthorizedAtomicIdempotentChannel,
  checkChannelOrdersRequiringMarginApprovalRemainUnreserved,
])
