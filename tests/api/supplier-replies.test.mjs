import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { installation, workshop } from './harness.mjs'

const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
const file = (name, content) => ({ name, contentType: 'text/plain', base64: Buffer.from(content).toString('base64') })

const checkReviewsLateSupplierReplyAgainstCurrentCustomer = ['AGENT-002 reviews a late supplier reply against current customer promises and applies the PO date once', async t => {
  const h = await installation(); t.after(() => h.close())
  const buyer = await h.person('reply-buyer@example.test', 'buyer')
  const agent = await h.person('reply-agent@example.test', 'agent')
  const limited = await h.person('reply-limited@example.test', 'buyer')
  const dock = await h.command('location.save', { name: 'Reply fixture dock' })
  const remote = await h.command('location.save', { name: 'Other customer planning bin' })
  await h.command('member.scope', { operatorId: limited.id, locations: [dock.id], reason: 'Restricted to the receiving dock' })
  const material = await h.command('item.save', { sku: 'synthetic-larder-reply-raw', name: 'Reply fixture steel', kind: 'buy', baseUnit: 'each' })
  const other = await h.command('item.save', { sku: 'synthetic-larder-reply-other', name: 'Reply fixture brackets', kind: 'buy', baseUnit: 'each' })
  const supplier = await h.command('party.save', { name: 'Reply fixture supplier', kind: 'supplier' })
  await h.command('partyItem.save', { partyId: supplier.id, itemId: material.id, partyCode: 'STEEL', price: '2' })
  const customer = await h.command('party.save', { name: 'Reply fixture customer', kind: 'customer' })
  const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: day(8), lines: [{ itemId: material.id, quantity: '3', unitPrice: '8' }] })
  const order = await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  const policy = await h.command('inventory.policy', { itemId: material.id, locationId: remote.id, mode: 'make-to-stock',
    batchSize: '1', orderMultiple: '1', effectiveOn: day(0), reason: 'Plan customer demand at the other site' })
  const pool = await h.command('inventory.preview', { policyId: policy.id, orderIds: [order.id], reason: 'Assign the customer to its planning bin' })
  await h.command('inventory.approve', { planId: pool.id, version: pool.version })
  assert.ok(!(await h.state(limited.cookie)).salesOrders.some(o => o.id === order.id))
  const draft = await h.command('po.draft', { supplierId: supplier.id, expectedDate: day(3), reason: 'Cover customer promise', lines: [
    { itemId: material.id, quantity: '3', unitPrice: '2' },
    { itemId: other.id, quantity: '2', unitPrice: '5', expectedDate: day(5) },
  ] })
  const approved = await h.command('po.approve', { poId: draft.id, version: draft.version })
  const po = await buyer.run('po.confirm', { poId: approved.id, version: approved.version, lineId: approved.lines[0].id,
    source: 'portal', supplierReference: 'Original supply reference', confirmedDate: day(3) })
  const shortage = async () => {
    const res = await h.request('/api/larder/planning/materials')
    assert.equal(res.status, 200)
    return (await res.json()).requirements.find(r => r.documentId === order.id).shortage
  }
  const livePo = async () => (await h.state()).purchaseOrders.find(r => r.id === po.id)
  assert.equal(await shortage(), '0')

  const message = `The steel will arrive on ${day(12)} after a carrier delay. The brackets stay on schedule.`
  const payload = { poId: po.id, lineId: po.lines[0].id, version: po.version, expectedDate: day(12),
    source: 'email', reference: 'Delivery thread #24', message, evidence: file('supplier-reply.txt', message) }
  await buyer.run('po.reply.preview', { ...payload, lineId: '' }, { error: 'INPUT' })
  await limited.run('po.reply.preview', payload, { error: 'FORBIDDEN' })
  const preview = await buyer.run('po.reply.preview', payload)
  assert.deepEqual([preview.previousDate, preview.expectedDate, preview.message], [day(3), day(12), message])
  assert.deepEqual(preview.impact.map(r => [r.orderId, r.promiseDate, r.beforeShort, r.afterShort]), [[order.id, day(8), '0', '3']])
  assert.deepEqual(await livePo(), po)
  assert.equal(await shortage(), '0')
  assert.deepEqual((await h.state(limited.cookie)).supplierReplies, [])
  assert.deepEqual((await h.state(agent.cookie)).supplierReplies, [])
  const href = '/api/larder/attachments/' + preview.evidence.id
  assert.equal((await h.request(href, { as: limited.cookie })).status, 403)
  assert.equal((await h.request(href, { as: agent.cookie })).status, 403)
  assert.equal(await (await h.request(href, { as: buyer.cookie })).text(), message)

  const approval = { reviewId: preview.id, version: preview.version }
  await agent.run('po.reply.approve', approval, { error: 'FORBIDDEN' })
  await h.command('opening.record', { locationId: dock.id, countedOn: day(0), valuationBasis: 'supplier-invoice',
    countedBy: 'Olive', evidence: file('count.txt', 'One steel unit counted'), lines: [{ itemId: material.id, quantity: '1', unitCost: '2' }] })
  await buyer.run('po.reply.approve', approval, { error: 'STALE' })
  assert.deepEqual(await livePo(), po)

  const refreshed = await buyer.run('po.reply.refresh', approval)
  assert.equal(refreshed.version, preview.version + 1)
  assert.deepEqual([refreshed.message, refreshed.evidence, refreshed.impact[0].afterShort], [message, preview.evidence, '2'])
  await buyer.run('po.reply.approve', approval, { error: 'STALE' })
  const archive = await (await h.request('/api/larder/archive')).json()
  const restored = await installation(); t.after(() => restored.close())
  assert.equal((await restored.request(href)).status, 404)
  await restored.command('po.reply.approve', { reviewId: refreshed.id, version: refreshed.version }, { error: 'NOT_FOUND' })
  const restore = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restore.status, 200, await restore.text())
  assert.deepEqual((await restored.state()).supplierReplies, [{ ...refreshed, refreshRequired: true }])
  await restored.command('po.reply.approve', { reviewId: refreshed.id, version: refreshed.version }, { error: 'STALE' })
  assert.equal(await (await restored.request(href)).text(), message)
  const restoredReview = await restored.command('po.reply.refresh', { reviewId: refreshed.id, version: refreshed.version })
  assert.equal(restoredReview.refreshRequired, undefined)
  assert.deepEqual(restoredReview.impact, refreshed.impact)

  const before = await h.state(), outbound = h.outboundCount()
  const current = { reviewId: refreshed.id, version: refreshed.version }
  const commandId = randomUUID()
  const applied = await buyer.run('po.reply.approve', current, { commandId })
  assert.deepEqual(await buyer.run('po.reply.approve', current, { commandId }), applied)
  await buyer.run('po.reply.approve', { ...current, version: applied.version }, { error: 'STATE' })

  const after = await h.invariant(), changed = after.purchaseOrders.find(r => r.id === po.id)
  assert.deepEqual([applied.status, applied.approvedBy, applied.approvedRole, applied.approvedCommandId, applied.appliedPoVersion],
    ['approved', buyer.id, 'buyer', commandId, po.version + 1])
  assert.deepEqual([changed.version, changed.expectedDate, changed.lines[0].confirmedDate, changed.lines[0].received, changed.history.length],
    [po.version + 1, day(5), day(12), '0', po.history.length + 1])
  assert.deepEqual(changed.lines[1], po.lines[1])
  assert.equal(changed.supplierReference, po.supplierReference)
  assert.equal(changed.lines[0].confirmation.reference, payload.reference)
  assert.deepEqual([changed.history.at(-1).replyId, changed.history.at(-1).from, changed.history.at(-1).to], [preview.id, day(3), day(12)])
  assert.deepEqual(after.supplierReplies.find(r => r.id === preview.id), applied)
  const scoped = await h.state(limited.cookie)
  assert.deepEqual(scoped.supplierReplies, [])
  assert.equal(scoped.purchaseOrders.find(p => p.id === po.id)?.version, changed.version)
  assert.deepEqual([after.salesOrders, after.receipts, after.movements, after.positions, after.reservations],
    [before.salesOrders, before.receipts, before.movements, before.positions, before.reservations])
  assert.equal(h.outboundCount(), outbound)
  assert.equal(await shortage(), '2')

  const { events } = await (await h.request(`/api/larder/audit/events?commandId=${commandId}`)).json()
  assert.equal(events.length, 1)
  assert.deepEqual([events[0].type, events[0].details.basis, events[0].movements, events[0].evidence[0].id], ['supplier.date-recorded', 'supplier-confirmed', [], preview.evidence.id])

  await h.command('member.scope', { operatorId: buyer.id, costsRestricted: true, reason: 'Supplier correspondence no longer in scope' })
  await buyer.run('po.reply.approve', current, { commandId, error: 'FORBIDDEN' })
  assert.equal((await h.request(href, { as: buyer.cookie })).status, 403)
}]

const checkRetainsFirstSupplierConfirmationAnExistingEstimate = ['AGENT-002 retains a first supplier confirmation of an existing estimate', async t => {
  const h = await installation(); t.after(() => h.close())
  const item = await h.command('item.save', { sku: 'reply-confirm-estimate', name: 'Gasket', kind: 'buy', baseUnit: 'each' })
  const supplier = await h.command('party.save', { name: 'Gasket supplier', kind: 'supplier' })
  const expectedDate = day(3)
  const draft = await h.command('po.draft', { supplierId: supplier.id, expectedDate, reason: 'Buy gaskets',
    lines: [{ itemId: item.id, quantity: '2', unitPrice: '1' }] })
  const po = await h.command('po.approve', { poId: draft.id, version: draft.version })
  const { id, version, impact } = await h.command('po.reply.preview', { poId: po.id, version: po.version, lineId: po.lines[0].id,
    expectedDate, source: 'phone', reference: 'Gasket order acknowledgment', message: `We confirm delivery on ${expectedDate}.` })
  assert.deepEqual(impact, [])
  const commandId = randomUUID()
  await h.command('po.reply.approve', { reviewId: id, version }, { commandId })
  const { events } = await (await h.request(`/api/larder/audit/events?commandId=${commandId}`)).json()
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].details.lines.map(l => [l.before, l.after, l.confirmedDate]), [[expectedDate, expectedDate, expectedDate]])
}]

const checkShowsLaterTimeComponentCoverageRealCustomer = ['AGENT-002 shows later on-time component coverage for a real customer promise and excludes forecast demand', async t => {
  const h = await installation({ now: '2026-10-01T12:00:00.000Z' }); t.after(() => h.close())
  const w = await workshop(h)
  const order = async (item, quantity, promiseDate) => {
    const quote = await h.command('so.quote', { customerId: w.customer.id, promiseDate, lines: [{ itemId: item.id, quantity, unitPrice: '20' }] })
    return h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  }
  await order(w.timber, '6', '2026-10-08')
  const boards = await order(w.board, '5', '2026-10-13')
  const buy = async (quantity, expectedDate) => {
    const draft = await h.command('po.draft', { supplierId: w.supplier.id, expectedDate, reason: 'Cover timber requirements',
      lines: [{ itemId: w.timber.id, quantity, unitPrice: '9.5' }] })
    return h.command('po.approve', { poId: draft.id, version: draft.version })
  }
  const po = await buy('8', '2026-10-05'), alternate = await buy('1', '2026-10-09')
  await h.command('forecast.import', { stateVersion: (await h.state()).version, reason: 'Plan workshop demand',
    file: { name: 'boards.csv', content: `sku,week,quantity,seasonality\n${w.board.sku},2026-10-19,3,1\n` } })
  const [forecast] = (await h.state()).forecasts
  const materials = async () => (await (await h.request('/api/larder/planning/materials')).json()).requirements
  const timberSource = (requirements, documentId) => requirements.find(r => r.documentId === documentId && r.itemId === w.timber.id && r.kind === 'dependent').sources[0]
  const before = await materials()
  assert.equal(timberSource(before, forecast.id).documentId, po.id)
  const review = await h.command('po.reply.preview', { poId: po.id, version: po.version, lineId: po.lines[0].id, expectedDate: '2026-10-20',
    source: 'portal', reference: 'Timber dispatch update', message: 'Our timber will arrive October 20.' })
  assert.deepEqual(review.impact.map(r => [r.orderId, r.itemId, r.promiseDate, r.requiredBy, r.beforeShort, r.afterShort, r.beforeLastSupplyOn, r.afterLastSupplyOn]),
    [[boards.id, w.timber.id, '2026-10-13', '2026-10-12', '0', '0', '2026-10-05', '2026-10-09']])
  assert.equal(timberSource(await materials(), boards.id).documentId, po.id)
  await h.command('po.reply.approve', { reviewId: review.id, version: review.version })
  const after = await materials()
  assert.equal(timberSource(after, boards.id).documentId, alternate.id)
  assert.equal(timberSource(after, forecast.id).date, '2026-10-20')
}]

journey("AGENT-002 supplier reply review and promise coverage", [
  checkReviewsLateSupplierReplyAgainstCurrentCustomer,
  checkRetainsFirstSupplierConfirmationAnExistingEstimate,
  checkShowsLaterTimeComponentCoverageRealCustomer,
])
