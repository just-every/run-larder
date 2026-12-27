import { resourceFixture, resourceRead, assertResourceJourney } from './resource-fixture.mjs'
import { journal, followEvent } from './change-event-proof.mjs'
import { foreignCurrencyJourney } from './foreign-currency-journey.mjs'
import { varianceFixture } from './variance-fixture.mjs'
// One test per first-release clause (ACCEPTANCE.md LARDER-001 to LARDER-013), through the public
// HTTP door of a real Worker with D1.
import test from 'node:test'
import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { installation, workshop, evidence, parse } from './harness.mjs'

const line = (order, itemId) => order.lines.find(l => l.itemId === itemId)
const avail = (s, itemId) => s.availability.find(a => a.itemId === itemId)

const checkItemsVariantsUnitsPartiesAmbiguousConversionsAre = ['LARDER-001 items, variants, units and parties; ambiguous conversions are refused', async t => {
  const h = await installation(); t.after(() => h.close())
  const timber = await h.command('item.save', { sku: 'WAL-BLANK', name: 'Walnut blank', kind: 'buy', baseUnit: 'each', conversions: [{ unit: 'Bundle', factor: '10' }] })
  assert.deepEqual(timber.conversions, [{ unit: 'bundle', factor: '10' }])
  await h.command('item.save', { sku: 'X', name: 'X', baseUnit: 'each', conversions: [{ unit: 'box', factor: '12' }, { unit: 'Box', factor: '10' }] }, { error: 'AMBIGUOUS_UNIT' })
  await h.command('item.save', { sku: 'Y', name: 'Y', baseUnit: 'each', conversions: [{ unit: 'each', factor: '2' }] }, { error: 'AMBIGUOUS_UNIT' })
  await h.command('item.save', { sku: 'wal-blank', name: 'Dup', baseUnit: 'each' }, { error: 'DUPLICATE_SKU' })
  const large = await h.command('item.save', { sku: 'BRD-L', name: 'Board', kind: 'make', baseUnit: 'each', template: 'Board', attributes: { Size: 'Large' } })
  await h.command('item.save', { sku: 'BRD-S', name: 'Board', kind: 'make', baseUnit: 'each', template: 'Board', attributes: { Size: 'Small' } })
  await h.command('item.save', { sku: 'BRD-L2', name: 'Board', kind: 'make', baseUnit: 'each', template: 'Board', attributes: { Size: 'Large' } }, { error: 'DUPLICATE_VARIANT' })
  const supplier = await h.command('party.save', { name: 'Tasmanian Timber Co', kind: 'supplier', abn: '51 824 753 556', ein: 'synthetic-larder-1' })
  assert.equal(supplier.ein, 'synthetic-larder-1'); assert.equal(supplier.abn, '51 824 753 556')
  await h.command('party.save', { name: 'tasmanian timber co', kind: 'customer' }, { error: 'DUPLICATE_PARTY' })
  await h.command('partyItem.save', { partyId: supplier.id, itemId: timber.id, partyCode: 'TT-40', price: '9.5', unit: 'bundle' })
  await h.command('partyItem.save', { partyId: supplier.id, itemId: large.id, partyCode: 'TT-40' }, { error: 'AMBIGUOUS_REFERENCE' })
  // Quantities in an undefined unit, or that would round, are refused.
  const customer = await h.command('party.save', { name: 'Harbour Kitchen Co', kind: 'customer' })
  await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-11-01', lines: [{ itemId: timber.id, quantity: '1', unit: 'crate', unitPrice: '1' }] }, { error: 'UNKNOWN_UNIT' })
  const oil = await h.command('item.save', { sku: 'OIL', name: 'Oil', baseUnit: 'l', conversions: [{ unit: 'ml', factor: '0.001' }] })
  await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-11-01', lines: [{ itemId: oil.id, quantity: '0.0005', unit: 'ml', unitPrice: '1' }] }, { error: 'INEXACT_CONVERSION' })
  // Once used, an item's units are fixed.
  await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-11-01', lines: [{ itemId: timber.id, quantity: '2', unit: 'bundle', unitPrice: '1' }] })
  const s = await h.state()
  assert.equal(s.salesOrders[0].lines[0].quantity, '20')
  const current = s.items.find(i => i.id === timber.id)
  await h.command('item.save', { id: timber.id, version: current.version, sku: 'WAL-BLANK', name: 'Walnut blank', baseUnit: 'piece' }, { error: 'UNIT_FIXED' })
}]

const checkOpeningStockLocationDateValuationBasisEvidence = ['LARDER-002 opening stock by location with date, valuation basis and evidence', async t => {
  const h = await installation(); t.after(() => h.close())
  const loc = await h.command('location.save', { name: 'Workshop' })
  const item = await h.command('item.save', { sku: 'OAK', name: 'Oak blank', baseUnit: 'each' })
  await h.command('opening.record', { locationId: loc.id, countedOn: '2026-10-01', valuationBasis: 'supplier-invoice', countedBy: 'Olive', lines: [{ itemId: item.id, quantity: '5', unitCost: '7' }] }, { error: 'EVIDENCE' })
  const opening = await h.command('opening.record', { locationId: loc.id, countedOn: '2026-10-01', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: item.id, quantity: '5', unitCost: '7.25', lot: 'OAK-0926' }] })
  assert.equal(opening.valuationBasis, 'supplier-invoice'); assert.equal(opening.countedOn, '2026-10-01'); assert.equal(opening.evidence.size, Buffer.byteLength('Bay A count sheet, 1 Oct 2026'))
  const file = await h.request(`/api/larder/attachments/${opening.evidence.id}`)
  assert.equal(await file.text(), 'Bay A count sheet, 1 Oct 2026')
  const s = await h.invariant()
  assert.deepEqual(s.positions.map(p => [p.quantity, p.status]), [['5', 'available']])
  assert.equal(s.movements[0].unitCost, '7.25'); assert.equal(s.lots[0].code, 'OAK-0926')
  await h.command('opening.record', { locationId: loc.id, countedOn: '2026-10-02', valuationBasis: 'standard-cost', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: item.id, quantity: '1', unitCost: '7' }] }, { error: 'OPENING_EXISTS' })
}]

journey("LARDER-001 LARDER-002 catalogue master data and opening inventory", [
  checkItemsVariantsUnitsPartiesAmbiguousConversionsAre,
  checkOpeningStockLocationDateValuationBasisEvidence,
])

test('LARDER-003 versioned BOM and routing; released work keeps its revision', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h)
  const wo = await h.command('wo.draft', { itemId: w.board.id, quantity: '2', requiredBy: '2026-11-01', reason: 'Stock for markets' })
  const released = await h.command('wo.release', { workOrderId: wo.id, version: wo.version })
  assert.equal(released.bomRevision, 1)
  assert.deepEqual(released.routing.map(r => r.name), ['Plane and cut', 'Oil'])
  const rev2 = await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }, { itemId: w.oil.id, quantity: '80', unit: 'ml' }], note: 'Heavier oil coat' })
  assert.equal(rev2.revision, 2)
  const s = await h.state()
  const pinned = s.workOrders.find(x => x.id === wo.id)
  assert.equal(pinned.bomRevision, 1)
  assert.equal(pinned.components.find(c => c.itemId === w.oil.id).required, '0.1')
  assert.deepEqual(s.boms.filter(b => b.itemId === w.board.id).map(b => [b.revision, b.status]), [[1, 'superseded'], [2, 'active']])
  const next = await h.command('wo.draft', { itemId: w.board.id, quantity: '1', requiredBy: '2026-11-02', reason: 'Next' })
  const r2 = await h.command('wo.release', { workOrderId: next.id, version: next.version })
  assert.equal(r2.bomRevision, 2); assert.equal(r2.components.find(c => c.itemId === w.oil.id).required, '0.08')
})

const checkQuoteConfirmAnOrderPhysicalReservedExpected = ['LARDER-004 quote and confirm an order; physical, reserved and expected stock stay separate', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h)
  const quote = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', customerReference: 'HK-221', lines: [{ itemId: w.board.id, quantity: '10', unitPrice: '89' }] })
  assert.equal(quote.status, 'quote')
  let a = avail(await h.state(), w.board.id)
  assert.deepEqual([a.onHand, a.reserved, a.available], ['4', '0', '4'])
  const wo = await h.command('wo.draft', { itemId: w.board.id, quantity: '3', requiredBy: '2026-10-25', reason: 'Harbour order' })
  await h.command('wo.release', { workOrderId: wo.id, version: wo.version })
  const confirmed = await h.command('so.confirm', { orderId: quote.id, version: quote.version })
  assert.equal(confirmed.status, 'confirmed')
  assert.deepEqual(confirmed.reservation.map(r => [r.reserved, r.short]), [['4', '6']])
  a = avail(await h.state(), w.board.id)
  assert.deepEqual([a.onHand, a.reserved, a.available, a.expectedProduction, a.unreservedDemand, a.availableToPromise], ['4', '4', '0', '3', '6', '-3'])

  // Finish the three expected boards in two batches on the same dispatch shelf.
  let job = await h.command('wo.issue', { workOrderId: wo.id, lines: [
    { itemId: w.timber.id, locationId: w.loc.id, quantity: '3' }, { itemId: w.oil.id, locationId: w.loc.id, quantity: '150', unit: 'ml' },
  ] })
  const issues = (await h.state()).movements.filter(m => m.documentId === wo.id && m.kind === 'issue')
  for (const [lot, quantity, oil] of [['First', '1', '0.05'], ['Second', '2', '0.1']]) {
    job = await h.command('wo.output', { workOrderId: wo.id, version: job.version, locationId: w.store.id, quantity, lot,
      allocations: issues.map(m => ({ movementId: m.id, quantity: m.itemId === w.oil.id ? oil : quantity })) })
  }
  await h.command('wo.close', { workOrderId: wo.id, version: job.version })
  const made = await h.invariant()
  assert.deepEqual([avail(made, w.timber.id).onHand, avail(made, w.oil.id).onHand, avail(made, w.board.id).onHand, avail(made, w.board.id).expectedProduction], ['3', '1.85', '7', '0'])

  // A second order packs the first batch. The other boards can still be promised and shipped.
  const otherQuote = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-27', lines: [{ itemId: w.board.id, quantity: '1' }] })
  const other = await h.command('so.confirm', { orderId: otherQuote.id, version: otherQuote.version })
  const lotId = job.outputs[0].lotId
  const pick = (order, quantity, lotId) => ({ orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: w.store.id, quantity, lotId }] })
  const pack = parcel => h.command('shipment.pack', { shipmentId: parcel.id, version: parcel.version, packages: 1 })
  const held = await pack(await h.command('shipment.pick', pick(other, '1', lotId)))
  await h.command('transfer.create', { itemId: w.board.id, fromLocationId: w.store.id, toLocationId: w.loc.id, lotId, quantity: '1', reason: 'Move a free board' }, { error: 'RESERVED_STOCK' })
  await h.command('so.reserve', { orderId: confirmed.id })
  await h.command('shipment.pick', pick(confirmed, '1', lotId), { error: 'INSUFFICIENT_STOCK' })
  const parcel = await pack(await h.command('shipment.pick', pick(confirmed, '2')))
  assert.deepEqual(parcel.lines.map(l => l.lotId), [job.outputs[1].lotId])
  const dispatch = { shipmentId: parcel.id, version: parcel.version, carrier: 'synthetic-larder-carrier' }
  const attempt = await h.send('shipment.ship', dispatch)
  assert.equal(attempt.body.ok, true)
  await h.restart()
  assert.deepEqual((await h.send('shipment.ship', dispatch, { commandId: attempt.commandId })).body, attempt.body)
  const reopened = await h.invariant()
  const balance = (state, order) => state.salesOrders.find(o => o.id === order.id).reservation.map(l => [l.reserved, l.short])
  assert.deepEqual(balance(reopened, confirmed), [['4', '4']])
  assert.deepEqual(balance(reopened, other), [['1', '0']])
  assert.deepEqual(reopened.movements.filter(m => m.kind === 'shipment').map(m => [m.lotId, m.quantity]), [[job.outputs[1].lotId, '-2']])

  const cancel = { orderId: other.id, version: other.version, lineId: other.lines[0].id, quantity: '1',
    customerApproval: { name: 'synthetic-larder-814 customer', reference: 'synthetic-larder-814 confirmed quantity', approvedOn: other.createdAt.slice(0, 10) } }
  await h.command('so.cancelLine', cancel, { error: 'PICKED_COMMITMENT' })
  await h.command('shipment.unpick', { shipmentId: held.id, version: held.version, reason: 'Board put back before dispatch' })
  assert.equal(avail(await h.state(), w.board.id).available, '0')
  const cancelled = await h.command('so.cancelLine', cancel)
  assert.deepEqual(cancelled.reservation, [{ lineId: other.lines[0].id, reserved: '0', short: '0' }])
  assert.equal(avail(await h.state(), w.board.id).available, '1')
  await h.command('so.reserve', { orderId: confirmed.id })
  const final = await h.invariant()
  assert.deepEqual(balance(final, confirmed), [['5', '3']])
  assert.deepEqual([avail(final, w.board.id).onHand, avail(final, w.board.id).available], ['5', '0'])
}]

const checkReservationsAreAtomicCompetingOrdersNeverConsume = ['LARDER-005 reservations are atomic: competing orders never consume the same stock', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h)
  const orders = []
  for (let i = 0; i < 6; i++) {
    const q = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', lines: [{ itemId: w.board.id, quantity: '3', unitPrice: '89' }] })
    orders.push(await h.command('so.confirm', { orderId: q.id, version: q.version, reserve: false }))
  }
  const results = await Promise.all(orders.map(o => h.send('so.reserve', { orderId: o.id })))
  for (const r of results) assert.equal(r.res.status, 200, JSON.stringify(r.body))
  const s = await h.invariant()
  const reserved = s.reservations.filter(r => r.itemId === w.board.id).reduce((n, r) => n + parse(r.quantity), 0n)
  assert.equal(reserved, parse('4'))
  // A retry with the same identity returns the recorded outcome, not a second reservation.
  const again = await h.send('so.reserve', { orderId: orders[0].id }, { commandId: results[0].commandId })
  assert.deepEqual(again.body, results[0].body)
  await h.command('so.reserve', { orderId: orders[1].id, extra: true }, { commandId: results[0].commandId, error: 'IDEMPOTENCY' })
}]

journey("LARDER-004 LARDER-005 sales order and reservation atomicity", [
  checkQuoteConfirmAnOrderPhysicalReservedExpected,
  checkReservationsAreAtomicCompetingOrdersNeverConsume,
])

const checkShortagesAreReviewedDraftedIntoPurchaseWork = ['LARDER-006 shortages are reviewed and drafted into purchase and work orders with dates and reasons', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h)
  const q = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', lines: [{ itemId: w.board.id, quantity: '14', unitPrice: '89' }] })
  await h.command('so.confirm', { orderId: q.id, version: q.version })
  let s = await h.state()
  const boards = s.shortages.find(x => x.itemId === w.board.id)
  assert.deepEqual([boards.shortage, boards.requiredBy, boards.kind], ['10', '2026-10-28', 'make'])
  assert.match(boards.reasons[0].reference, /^SO-/)
  const wo = await h.command('plan.draft', { itemId: w.board.id })
  assert.equal(wo.quantity, '10'); assert.equal(wo.requiredBy, '2026-10-28'); assert.match(wo.reason, /SO-0001 needs 10 by Oct 28, 2026/)
  await h.command('wo.release', { workOrderId: wo.id, version: wo.version })
  s = await h.state()
  const timber = s.shortages.find(x => x.itemId === w.timber.id)
  assert.equal(timber.shortage, '4'); assert.equal(timber.supplierId, w.supplier.id)
  assert.equal(timber.requiredBy, '2026-10-28')
  assert.deepEqual(timber.reasons, [{ document: 'workOrders', reference: wo.reference, quantity: '4', date: '2026-10-28' }])
  const po = await h.command('plan.draft', { itemId: w.timber.id }, { commandId: 'synthetic-larder-6006' })
  assert.equal(po.status, 'draft'); assert.equal(po.lines[0].unitPrice, '9.5'); assert.match(po.reason, /WO-0001 needs 4/)
  s = await h.state()
  const purchase = s.purchaseOrders.find(x => x.id === po.id)
  assert.ok(purchase, 'The shortage purchase draft is persisted')
  assert.equal(purchase.expectedDate, '2026-10-28')
  assert.equal(purchase.requiredBy, '2026-10-28')
  assert.equal(purchase.lines[0].expectedDate, '2026-10-28')
  assert.equal(purchase.supplierId, w.supplier.id)
  assert.deepEqual(purchase.lines.map(({ itemId, quantity, unitPrice }) => ({ itemId, quantity, unitPrice })), [{ itemId: w.timber.id, quantity: '4', unitPrice: '9.5' }])
  assert.equal(purchase.reason, `Covers shortage: ${wo.reference} needs 4 by Oct 28, 2026`)
  assert.equal(s.shortages.find(x => x.itemId === w.timber.id), undefined)
  const replay = await h.command('plan.draft', { itemId: w.timber.id }, { commandId: 'synthetic-larder-6006' })
  assert.deepEqual(replay, po)
  await h.command('plan.draft', { itemId: w.timber.id }, { error: 'NO_SHORTAGE' })
  const covered = await h.state()
  assert.deepEqual(covered.purchaseOrders, s.purchaseOrders)
  assert.deepEqual(covered.movements, s.movements)
}]

const checkPurchaseApprovalSupplierConfirmationRevisedDeliveryAre = ['LARDER-007 purchase approval, supplier confirmation and revised delivery are recorded', async t => {
  const h = await installation({ now: '2026-10-20T12:00:00.000Z' }); t.after(() => h.close())
  const w = await workshop(h)
  const warehouse = await h.person(['synthetic-larder-event-buyer', 'example.test'].join('@'), 'warehouse')
  const draftPayload = { supplierId: w.supplier.id, expectedDate: '2026-10-20', reason: 'Restock', lines: [{ itemId: w.timber.id, quantity: '2', unit: 'bundle', unitPrice: '9.5' }, { itemId: w.oil.id, quantity: '2', unitPrice: '3' }] }
  const preparationBaseline = await h.invariant()
  await h.command('po.draft', { ...draftPayload, classes: ['money'] }, { error: 'INPUT' })
  const preparationAfter = await h.invariant()
  for (const key of ['version', 'purchaseOrders', 'approvals', 'movements', 'positions', 'commands']) assert.deepEqual(preparationAfter[key], preparationBaseline[key])
  const po = await h.command('po.draft', draftPayload)
  assert.equal(po.exposure, '196')
  assert.deepEqual(po.classification.classes, ['standard'])
  assert.equal(po.classification.effect, 'prepared')
  assert.deepEqual([po.classification.facts.terms.amount, po.classification.facts.terms.currency, po.classification.facts.terms.supplierId], ['196', 'USD', w.supplier.id])
  assert.deepEqual(po.classification.facts.terms.lines, po.lines)
  assert.equal(po.classification.facts.purchaseCommitment, false)
  await h.command('po.confirm', { poId: po.id, version: po.version, supplierReference: 'TT-889', source: 'phone', confirmedDate: '2026-10-22' }, { error: 'STATE' })
  const baseline = await h.invariant(), outbound = h.outboundCount()
  const approvePayload = { poId: po.id, version: po.version }, commandId = 'synthetic-larder-commercial-approve'
  const approved = await h.command('po.approve', approvePayload, { commandId })
  assert.equal(approved.status, 'approved')
  assert.deepEqual(approved.classification.classes, ['money', 'commitment'])
  assert.deepEqual(approved.classification.facts.terms, po.classification.facts.terms)
  assert.equal(approved.classification.effect, 'applied')
  assert.equal(approved.classification.actor.id, baseline.actor.id)
  assert.equal(approved.classification.actor.source, 'person')
  assert.equal(approved.classification.facts.purchaseCommitment, true)
  for (const flag of ['customerCommitment', 'paymentPosted', 'providerCharge', 'providerAcceptance', 'externalDelivery', 'audienceChanged']) assert.equal(approved.classification.facts[flag], false)
  const applied = await h.invariant()
  assert.deepEqual(await h.command('po.approve', approvePayload, { commandId }), approved)
  assert.deepEqual((await h.state()).purchaseOrders.find(p => p.id === po.id).classification, approved.classification)
  for (const key of ['movements', 'positions', 'reservations', 'salesOrders', 'shipments', 'handoffs']) assert.deepEqual(applied[key], baseline[key])
  assert.equal((await h.state()).approvals.length, applied.approvals.length)
  assert.equal(h.outboundCount(), outbound)
  const audit = await (await h.request('/api/larder/audit?commandId=' + commandId)).json()
  assert.deepEqual(audit.entries.find(e => e.subjectKind === 'purchaseOrders').after.classification, approved.classification)
  assert.deepEqual((await journal(h)).events, [], 'Drafts, approvals and refused confirmations cannot establish supplier dates or arrival')
  const confirmedPayload = { poId: po.id, version: approved.version, supplierReference: 'TT-889', source: 'email', confirmedDate: '2026-10-22', evidence: evidence('Order acknowledgement TT-889') }
  const confirmed = await h.command('po.confirm', confirmedPayload, { commandId: 'synthetic-larder-event-confirm' })
  assert.equal(confirmed.expectedDate, '2026-10-22')
  const confirmedJournal = await journal(h)
  assert.equal(confirmedJournal.events.length, 1)
  const confirmedEvent = confirmedJournal.events[0]
  assert.equal(confirmedEvent.type, 'supplier.date-recorded')
  assert.deepEqual(confirmedEvent.source, { kind: 'purchaseOrders', id: po.id, version: confirmed.version })
  assert.equal(confirmedEvent.details.basis, 'supplier-confirmed')
  assert.equal(confirmedEvent.details.supplierId, w.supplier.id)
  assert.deepEqual(confirmedEvent.details.lines, [
    { lineId: po.lines[0].id, itemId: w.timber.id, quantity: '20', unit: 'each', before: '2026-10-20', after: '2026-10-22', confirmedDate: '2026-10-22' },
    { lineId: po.lines[1].id, itemId: w.oil.id, quantity: '2', unit: 'l', before: '2026-10-20', after: '2026-10-22', confirmedDate: '2026-10-22' },
  ])
  assert.deepEqual(confirmedEvent.movements, [], 'Supplier dates are expected supply, never physical arrival')
  assert.deepEqual(confirmedEvent.evidence.map(f => f.id), [confirmed.history[0].evidence.id])
  const beforeRevision = await followEvent(h, confirmedEvent)
  assert.deepEqual(await h.command('po.confirm', confirmedPayload, { commandId: confirmedEvent.commandId }), confirmed)
  assert.deepEqual(await journal(h), confirmedJournal)
  const revisePayload = { poId: po.id, version: confirmed.version, lineId: po.lines[0].id, expectedDate: '2026-10-29', note: 'Kiln delay' }
  await warehouse.run('po.revise', revisePayload, { error: 'FORBIDDEN' })
  await h.command('po.revise', { ...revisePayload, version: approved.version }, { error: 'STALE' })
  assert.deepEqual(await journal(h), confirmedJournal)
  const revised = await h.command('po.revise', revisePayload, { commandId: 'synthetic-larder-event-revise' })
  assert.deepEqual(revised.history.map(x => [x.change, x.from, x.to]), [['supplier confirmed', '2026-10-20', '2026-10-22'], ['delivery revised', '2026-10-22', '2026-10-29']])
  const revisedJournal = await journal(h)
  assert.equal(revisedJournal.events.length, 2)
  assert.deepEqual(revisedJournal.events[0], confirmedEvent, 'Later revisions preserve the original supplier-confirmed fact')
  const revisedEvent = revisedJournal.events[1]
  assert.deepEqual(revisedEvent.source, { kind: 'purchaseOrders', id: po.id, version: revised.version })
  assert.deepEqual(revisedEvent.details, { supplierId: w.supplier.id, basis: 'buyer-revised', lines: [{ lineId: po.lines[0].id, itemId: w.timber.id, quantity: '20', unit: 'each', before: '2026-10-22', after: '2026-10-29', confirmedDate: '2026-10-22' }] })
  assert.deepEqual(revisedEvent.evidence, [], 'An internal revision does not borrow the earlier supplier acknowledgment')
  assert.equal(revised.lines[1].expectedDate, '2026-10-22')
  const s = await followEvent(h, revisedEvent)
  for (const key of ['movements', 'positions', 'reservations', 'receipts', 'workOrders', 'shipments']) assert.deepEqual(s[key], beforeRevision[key], key)
  const approval = s.approvals.find(a => a.subjectId === po.id)
  assert.equal(approval.decision, 'approved'); assert.equal(approval.terms.exposure, '196')
  assert.equal(avail(s, w.timber.id).expectedPurchase, '20')
  assert.deepEqual(await h.command('po.revise', revisePayload, { commandId: revisedEvent.commandId }), revised)
  await h.restart()
  assert.deepEqual(await journal(h), revisedJournal)
  // A successful same-date edit has no newly changed date to announce.
  await h.command('po.revise', { ...revisePayload, version: revised.version })
  assert.deepEqual(await journal(h), revisedJournal)
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-date-remainder', lines: [{ lineId: po.lines[0].id, quantity: '5', locationId: w.loc.id, lot: 'synthetic-larder-date-remainder' }] })
  const partReceived = (await h.state()).purchaseOrders.find(p => p.id === po.id)
  await h.command('po.revise', { ...revisePayload, version: partReceived.version, expectedDate: '2026-10-30' }, { commandId: 'synthetic-larder-date-remainder' })
  const remainderEvent = (await journal(h, '?commandId=synthetic-larder-date-remainder')).events[0]
  assert.deepEqual(remainderEvent.details.lines, [{ lineId: po.lines[0].id, itemId: w.timber.id, quantity: '15', unit: 'each', before: '2026-10-29', after: '2026-10-30', confirmedDate: '2026-10-22' }])
  await followEvent(h, remainderEvent)
}]

const checkPartialReceiptsRecordSupplierLotsQuarantineDecisions = ['LARDER-008 partial receipts record supplier lots and quarantine decisions', async t => {
  const h = await installation({ now: '2026-10-20T12:00:00.000Z' }); t.after(() => h.close())
  const w = await workshop(h)
  const warehouse = await h.person(['synthetic-larder-808', 'example.test'].join('@'), 'warehouse')
  const heldItem = await h.command('item.save', { sku: 'synthetic-larder-808', name: 'Inspection-only blank', kind: 'buy', baseUnit: 'each' })
  const heldBin = await h.command('location.save', { name: 'Inspection-only bin' })
  const po = await h.command('po.draft', { supplierId: w.supplier.id, expectedDate: '2026-10-20', reason: 'Restock', lines: [{ itemId: w.timber.id, quantity: '20', unitPrice: '9.5' }, { itemId: heldItem.id, quantity: '20', unitPrice: '9.5' }] })
  await h.command('po.approve', { poId: po.id, version: po.version })
  const lineId = po.lines[0].id
  await warehouse.run('receipt.create', { poId: po.id, supplierReference: 'DN-1', lines: [{ lineId, quantity: '21', locationId: w.loc.id }] }, { error: 'OVER_RECEIPT' })
  assert.deepEqual((await journal(h)).events, [], 'A refused receipt produces no event')
  const receiptPayload = { poId: po.id, supplierReference: 'DN-1', documents: [evidence('Actual delivery record')], lines: [{ lineId, quantity: '8', locationId: w.loc.id, lot: 'TT-L77', inspection: 'quarantine' }, { lineId: po.lines[1].id, quantity: '8', locationId: heldBin.id, lot: 'synthetic-larder-808', inspection: 'quarantine' }] }
  // A failed journal insert must roll back the receipt, stock, evidence and
  // command outcome together; recovery can then apply the same command once.
  const rollbackId = 'synthetic-larder-event-rollback'
  const beforeRollback = await h.invariant(), journalBeforeRollback = await journal(h)
  const attachmentsBeforeRollback = await h.db.prepare('SELECT COUNT(*) AS n FROM larder_attachments').first()
  await h.db.prepare("CREATE TRIGGER synthetic_event_failure BEFORE INSERT ON larder_change_events WHEN NEW.command_id='synthetic-larder-event-rollback' BEGIN SELECT RAISE(ABORT,'synthetic_event_failure'); END").run()
  try {
    const refused = await h.send('receipt.create', receiptPayload, { as: warehouse.cookie, commandId: rollbackId })
    assert.equal(refused.res.status, 409)
    assert.equal(refused.body.error.code, 'UNCONFIRMED')
    const afterRollback = await h.invariant()
    for (const key of ['version', 'receipts', 'purchaseOrders', 'lots', 'movements', 'positions', 'reservations', 'commands']) assert.deepEqual(afterRollback[key], beforeRollback[key], key)
    assert.deepEqual(await journal(h), journalBeforeRollback)
    assert.deepEqual(await h.db.prepare('SELECT COUNT(*) AS n FROM larder_attachments').first(), attachmentsBeforeRollback)
  } finally { await h.db.prepare('DROP TRIGGER synthetic_event_failure').run() }
  const receiptId = rollbackId
  const [receipt, receiptRetry] = await Promise.all([1, 2].map(() => warehouse.run('receipt.create', receiptPayload, { commandId: receiptId })))
  assert.deepEqual(receiptRetry, receipt)
  const receivedJournal = await journal(h)
  assert.equal(receivedJournal.events.length, 1, 'One business receipt, despite multiple lines and competing retries')
  const receivedEvent = receivedJournal.events[0]
  assert.equal(receivedEvent.id, receiptId + ':receipt.recorded:0')
  assert.equal(receivedEvent.commandId, receiptId)
  assert.equal(receivedEvent.type, 'receipt.recorded')
  assert.deepEqual(receivedEvent.source, { kind: 'receipts', id: receipt.id, version: receipt.version })
  assert.equal(receivedEvent.details.partial, true)
  assert.deepEqual(receivedEvent.details.lines.map(l => [l.lineId, l.itemId, l.lotId, l.locationId, l.quantity, l.inspection, l.movementId]), receipt.lines.map(l => [l.lineId, l.itemId, l.lotId, l.locationId, l.quantity, l.inspection, l.movementId]))
  assert.equal(receivedEvent.evidence[0].id, receipt.documents[0].id)
  await followEvent(h, receivedEvent)
  await h.restart()
  assert.deepEqual(await journal(h), receivedJournal, 'Event identity and order survive restart')
  assert.deepEqual(await warehouse.run('receipt.create', receiptPayload, { commandId: receiptId }), receipt)
  await warehouse.run('receipt.create', { ...receiptPayload, supplierReference: 'synthetic-larder-conflicting-retry' }, { commandId: receiptId, error: 'IDEMPOTENCY' })
  assert.deepEqual(await journal(h), receivedJournal)
  let s = await h.state()
  assert.equal(s.purchaseOrders[0].status, 'part received')
  assert.deepEqual([avail(s, w.timber.id).quarantine, avail(s, w.timber.id).expectedPurchase], ['8', '12'])
  const lot = s.lots.find(l => l.code === 'TT-L77')
  assert.equal(lot.status, 'quarantined')
  // This item has no opening or accepted stock anywhere: only this held receipt.
  const heldLot = s.lots.find(l => l.code === 'synthetic-larder-808')
  assert.equal(heldLot.status, 'quarantined')
  assert.equal(s.receipts.find(r => r.id === receipt.id).lines.find(l => l.lotId === heldLot.id).quantity, '8')
  assert.deepEqual(s.positions.filter(p => p.itemId === heldItem.id).map(p => [p.locationId, p.lotId, p.status, p.quantity]), [[heldBin.id, heldLot.id, 'quarantine', '8']])
  const quote = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-11-01', lines: [{ itemId: heldItem.id, quantity: '3', unitPrice: '15' }] })
  const order = await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  const before = await h.state()
  const reserved = await warehouse.run('so.reserve', { orderId: order.id, locationId: heldBin.id })
  assert.deepEqual(reserved.reservation.map(r => [r.reserved, r.short]), [['0', '3']])
  s = await h.state()
  assert.deepEqual(s.salesOrders.find(o => o.id === order.id).reservation.map(r => [r.reserved, r.short]), [['0', '3']])
  assert.deepEqual([avail(s, heldItem.id).quarantine, avail(s, heldItem.id).reserved, avail(s, heldItem.id).available], ['8', '0', '0'])
  assert.deepEqual(s.reservations, before.reservations)
  assert.deepEqual(s.movements, before.movements)
  assert.deepEqual(s.positions, before.positions)
  await warehouse.run('shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: heldBin.id, lotId: heldLot.id, quantity: '1' }] }, { error: 'NOT_RESERVED' })
  s = await h.invariant()
  assert.deepEqual(s.movements, before.movements)
  assert.deepEqual(s.positions, before.positions)
  assert.deepEqual(s.reservations, before.reservations)
  assert.deepEqual(s.shipments, [])
  assert.equal(s.lots.find(l => l.id === heldLot.id).status, 'quarantined')
  assert.equal(s.salesOrders.find(o => o.id === order.id).lines[0].shipped, '0')
  // An isolated item has only received, quarantined supply, with no free stock elsewhere.
  const extraHeldItem = await h.command('item.save', { sku: 'HELD-ONLY', name: 'Held receipt blank', kind: 'buy', baseUnit: 'each' })
  const extraHeldBin = await h.command('location.save', { name: 'Held receipts' })
  const heldPo = await h.command('po.draft', { supplierId: w.supplier.id, expectedDate: '2026-10-20', reason: 'Inspect before shipping', lines: [{ itemId: extraHeldItem.id, quantity: '3', unitPrice: '9.5' }] })
  await h.command('po.approve', { poId: heldPo.id, version: heldPo.version })
  await h.command('receipt.create', { poId: heldPo.id, supplierReference: 'HELD-DN', lines: [{ lineId: heldPo.lines[0].id, quantity: '3', locationId: extraHeldBin.id, lot: 'HELD-LOT', inspection: 'quarantine' }] })
  const extraQuote = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', lines: [{ itemId: extraHeldItem.id, quantity: '2', unitPrice: '20' }] })
  const extraOrder = await h.command('so.confirm', { orderId: extraQuote.id, version: extraQuote.version, reserve: false })
  const beforeHeld = await h.invariant()
  assert.equal(beforeHeld.positions.find(p => p.itemId === extraHeldItem.id && p.locationId === extraHeldBin.id && p.status === 'quarantine').quantity, '3')
  const extraReserved = await h.command('so.reserve', { orderId: extraOrder.id, locationId: extraHeldBin.id })
  assert.deepEqual(extraReserved.reservation.map(({ reserved, short }) => ({ reserved, short })), [{ reserved: '0', short: '2' }])
  await h.command('shipment.pick', { orderId: extraOrder.id, lines: [{ lineId: extraOrder.lines[0].id, locationId: extraHeldBin.id, quantity: '1' }] }, { error: 'NOT_RESERVED' })
  const held = await h.invariant()
  assert.equal(held.reservations.filter(r => r.itemId === extraHeldItem.id).length, 0)
  assert.deepEqual(held.movements, beforeHeld.movements)
  assert.deepEqual(held.positions, beforeHeld.positions)
  assert.deepEqual(held.shipments, beforeHeld.shipments)
  const beforeReleaseEvents = await journal(h)
  const releasedApproval = await warehouse.run('quarantine.decide', { itemId: w.timber.id, locationId: w.loc.id, lotId: lot.id, quantity: '6', decision: 'release', reason: 'Moisture 9%' })
  const releasedEvents = (await journal(h)).events
  assert.equal(releasedEvents.length, beforeReleaseEvents.events.length + 2)
  const releaseEvent = releasedEvents.at(-2)
  assert.equal(releaseEvent.type, 'quality.released')
  assert.deepEqual(releaseEvent.source, { kind: 'approvals', id: releasedApproval.id, version: releasedApproval.version })
  assert.deepEqual(releaseEvent.details.quantities.map(x => x.quantity), ['6'])
  assert.deepEqual(releaseEvent.movements.map(x => x.quantity), ['-6', '6'], 'Paired physical movements make one release event')
  await followEvent(h, releaseEvent)
  const usable = releasedEvents.at(-1)
  assert.equal(usable.type, 'material.usable')
  assert.equal(usable.details.transitionId, releaseEvent.id)
  assert.deepEqual(usable.details.quantities.map(q => [q.lotId, q.quantity, q.movementId]), [[lot.id, '6', releaseEvent.movements[1].id]])
  await followEvent(h, usable)
  await warehouse.run('quarantine.decide', { itemId: w.timber.id, locationId: w.loc.id, lotId: lot.id, quantity: '2', decision: 'reject', reason: 'Split ends' })
  s = await h.invariant()
  assert.equal(s.lots.find(l => l.id === lot.id).status, 'rejected')
  assert.equal(avail(s, w.timber.id).onHand, '12')
  assert.deepEqual(s.approvals.filter(a => a.subjectKind === 'lots').sort((a, b) => Number(b.quantity) - Number(a.quantity)).map(a => a.decision), ['released', 'rejected'])
  assert.deepEqual(s.approvals.filter(a => a.subjectKind === 'lots').sort((a, b) => Number(b.quantity) - Number(a.quantity)).map(a => [a.quantity, a.note, a.createdBy]), [['6', 'Moisture 9%', warehouse.id], ['2', 'Split ends', warehouse.id]])
  assert.equal(s.positions.find(p => p.itemId === w.timber.id && p.lotId === lot.id && p.status === 'available').quantity, '6')
  // A mixed physical receipt retains every disposition but announces only
  // material usable on this fixed day, never held or expired quantities.
  const mixed = await warehouse.run('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-mixed', documents: [evidence('Mixed delivery record')], lines: [
    { lineId, quantity: '2', locationId: w.loc.id, lot: 'synthetic-larder-usable' },
    { lineId, quantity: '1', locationId: w.loc.id, lot: 'synthetic-larder-expired', dates: { expiresOn: '2026-10-19' } },
    { lineId, quantity: '1', locationId: w.loc.id, lot: 'synthetic-larder-held-expired', inspection: 'quarantine', dates: { expiresOn: '2026-10-19' } },
  ] }, { commandId: 'synthetic-larder-mixed-receipt' })
  const mixedEvents = (await journal(h, '?commandId=synthetic-larder-mixed-receipt')).events
  assert.deepEqual(mixedEvents.map(e => e.type), ['receipt.recorded', 'material.usable'])
  assert.equal(mixedEvents[0].details.lines.length, 3)
  assert.deepEqual(mixedEvents[1].details, { transitionId: mixedEvents[0].id, on: '2026-10-20', quantities: [{ itemId: w.timber.id, lotId: mixed.lines[0].lotId, locationId: w.loc.id, quantity: '2', unit: 'each', movementId: mixed.lines[0].movementId }] })
  assert.deepEqual(mixedEvents[1].evidence, mixedEvents[0].evidence)
  await followEvent(h, mixedEvents[0]); await followEvent(h, mixedEvents[1])
  const beforeExpiredRelease = await journal(h, '?type=material.usable')
  await warehouse.run('quarantine.decide', { itemId: w.timber.id, locationId: w.loc.id, lotId: mixed.lines[2].lotId, quantity: '1', decision: 'release', reason: 'Inspection release does not extend expiry' }, { commandId: 'synthetic-larder-expired-release' })
  assert.deepEqual((await journal(h, '?commandId=synthetic-larder-expired-release')).events.map(e => e.type), ['quality.released'])
  assert.deepEqual((await journal(h, '?type=material.usable')).events, beforeExpiredRelease.events, 'A physical status release cannot establish that expired material is usable')
  const certificatePolicy = await h.command('certificate.requirements', { itemId: heldItem.id, types: ['coa'], note: 'The received material needs its own current document' })
  const controlledRelease = { itemId: heldItem.id, lotId: heldLot.id, locationId: heldBin.id, quantity: '2', decision: 'release', reason: 'Received evidence reviewed' }
  const beforeMissingCertificate = await journal(h)
  await warehouse.run('quarantine.decide', controlledRelease, { error: 'CERTIFICATE_REQUIRED' })
  assert.deepEqual(await journal(h), beforeMissingCertificate)
  let certificate = await warehouse.run('certificate.prepare', { itemId: heldItem.id, lotId: heldLot.id, type: 'coa', documentVersion: '1', declaredLot: heldLot.code, issuer: 'synthetic-larder-source', expiresOn: '2026-12-31', evidence: evidence('Exact supplier lot analysis') })
  certificate = await h.command('certificate.approve', { certificateId: certificate.id, version: certificate.version, note: 'Exact lot checked independently' })
  assert.deepEqual((await journal(h)).events, beforeMissingCertificate.events, 'Document approval alone moves no material')
  await warehouse.run('quarantine.decide', controlledRelease, { commandId: 'synthetic-larder-controlled-usable' })
  const controlledEvents = (await journal(h, '?commandId=synthetic-larder-controlled-usable')).events
  assert.deepEqual(controlledEvents.map(e => e.type), ['quality.released', 'material.usable'])
  const controlledUsable = controlledEvents[1]
  assert.deepEqual(controlledUsable.details.quantities.map(q => [q.lotId, q.quantity]), [[heldLot.id, '2']])
  assert.ok(controlledUsable.records.some(r => r.kind === 'certificatePolicies' && r.id === certificatePolicy.id && r.version === certificatePolicy.version))
  assert.ok(controlledUsable.records.some(r => r.kind === 'certificates' && r.id === certificate.id && r.version === certificate.version))
  assert.deepEqual(controlledUsable.evidence.map(f => f.id), [certificate.file.id])
  await followEvent(h, controlledUsable)
  const beforeRevocation = await journal(h)
  await h.command('certificate.revoke', { certificateId: certificate.id, version: certificate.version, note: 'Supplier withdrew this evidence' })
  await warehouse.run('quarantine.decide', controlledRelease, { error: 'CERTIFICATE_REQUIRED' })
  assert.deepEqual(await journal(h), beforeRevocation, 'Revocation never rewrites the earlier usability fact or establishes another one')
}]

journey("LARDER-006 LARDER-007 LARDER-008 shortages, purchasing and receipt", [
  checkShortagesAreReviewedDraftedIntoPurchaseWork,
  checkPurchaseApprovalSupplierConfirmationRevisedDeliveryAre,
  checkPartialReceiptsRecordSupplierLotsQuarantineDecisions,
])

test('LARDER-009 released work issues materials and records output and scrap', async t => {
  const h = await installation({ now: '2026-11-01T12:00:00.000Z' }); t.after(() => h.close())
  const w = await workshop(h)
  const wo = await h.command('wo.draft', { itemId: w.board.id, quantity: '5', requiredBy: '2026-11-01', reason: 'Market stock' })
  const released = await h.command('wo.release', { workOrderId: wo.id, version: wo.version })
  assert.deepEqual(released.shortages, [])
  await h.command('wo.issue', { workOrderId: wo.id, lines: [{ itemId: w.board.id, locationId: w.loc.id, quantity: '1' }] }, { error: 'NOT_IN_BOM' })
  await h.command('wo.issue', { workOrderId: wo.id, lines: [{ itemId: w.timber.id, locationId: w.loc.id, quantity: '6' }, { itemId: w.oil.id, locationId: w.loc.id, quantity: '300', unit: 'ml' }] })
  let s = await h.state()
  const current = s.workOrders.find(x => x.id === wo.id)
  const outputPayload = { workOrderId: wo.id, version: current.version, locationId: w.loc.id, quantity: '4', scrap: '1', scrapReason: 'Checked during planing', lot: 'B-1014' }
  const outputId = 'synthetic-larder-event-output'
  const out = await h.command('wo.output', outputPayload, { commandId: outputId })
  const outputJournal = await journal(h)
  assert.equal(outputJournal.events.length, 2)
  const outputEvent = outputJournal.events[0]
  assert.equal(outputEvent.type, 'work.output-recorded')
  assert.deepEqual(outputEvent.source, { kind: 'workOrders', id: out.id, version: out.version })
  assert.deepEqual([outputEvent.details.batchId, outputEvent.details.good, outputEvent.details.scrap, outputEvent.details.lotId, outputEvent.details.movementId, outputEvent.details.allocations], [out.outputs[0].id, '4', '1', out.outputs[0].lotId, out.outputs[0].movementId, out.outputs[0].allocations])
  await followEvent(h, outputEvent)
  const outputUsable = outputJournal.events[1]
  assert.equal(outputUsable.type, 'material.usable')
  assert.equal(outputUsable.details.transitionId, outputEvent.id)
  assert.deepEqual(outputUsable.details.quantities, [{ itemId: w.board.id, lotId: out.outputs[0].lotId, locationId: w.loc.id, quantity: '4', unit: 'each', movementId: out.outputs[0].movementId }])
  await followEvent(h, outputUsable)
  assert.deepEqual(await h.command('wo.output', outputPayload, { commandId: outputId }), out)
  assert.deepEqual(await journal(h), outputJournal)
  assert.deepEqual([out.output, out.scrap], ['4', '1'])
  await h.command('wo.output', { workOrderId: wo.id, version: out.version, locationId: w.loc.id, quantity: '1' }, { error: 'OVER_OUTPUT' })
  assert.deepEqual(await journal(h), outputJournal, 'Refused over-output changes no journal facts')
  const closed = await h.command('wo.close', { workOrderId: wo.id, version: out.version })
  assert.equal(closed.status, 'closed'); assert.equal(closed.cost.materials, '62.4')
  s = await h.invariant()
  assert.equal(avail(s, w.board.id).onHand, '8'); assert.equal(avail(s, w.timber.id).onHand, '0'); assert.equal(s.reservations.length, 0)
  const resources = await resourceFixture(h)
  await assertResourceJourney(h, resources)
})

const checkPickPackPartiallyShipAgainstReservationsRest = ['LARDER-010 pick, pack and partially ship against reservations; the rest stays committed', async t => {
  const h = await installation({ now: '2026-10-28T10:00:00.000Z' }); t.after(() => h.close())
  const w = await workshop(h)
  const q = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', lines: [{ itemId: w.board.id, quantity: '6', unitPrice: '89' }] })
  const order = await h.command('so.confirm', { orderId: q.id, version: q.version })
  const lineId = order.lines[0].id
  await h.command('shipment.pick', { orderId: order.id, lines: [{ lineId, locationId: w.loc.id, quantity: '5' }] }, { error: 'NOT_RESERVED' })
  const picked = await h.command('shipment.pick', { orderId: order.id, lines: [{ lineId, locationId: w.loc.id, quantity: '3' }] })
  const pickProjection = await resourceRead(h, 'shipments', picked.id)
  assert.equal(pickProjection.data.status, 'picked')
  assert.deepEqual(pickProjection.physical.movements, [])
  assert.deepEqual(pickProjection.physical.lots, [], 'A picked allocation is not yet a physical shipment')
  await h.command('shipment.ship', { shipmentId: picked.id, version: picked.version, carrier: 'StarTrack' }, { error: 'STATE' })
  const packed = await h.command('shipment.pack', { shipmentId: picked.id, version: picked.version, packages: 1, weightKg: '4.2' })
  await h.advanceClock('2026-10-28T10:05:00.000Z')
  assert.deepEqual((await journal(h)).events, [], 'Pick, pack and refused dispatch are not dispatched events')
  const shipPayload = { shipmentId: picked.id, version: packed.version, carrier: 'StarTrack', tracking: 'ST123' }
  const shipId = 'synthetic-larder-event-ship'
  const shipped = await h.command('shipment.ship', shipPayload, { commandId: shipId })
  const shippedJournal = await journal(h)
  assert.equal(shippedJournal.events.length, 1)
  const shipEvent = shippedJournal.events[0]
  assert.equal(shipEvent.type, 'shipment.dispatched')
  assert.deepEqual(shipEvent.source, { kind: 'shipments', id: shipped.id, version: shipped.version })
  assert.equal(shipEvent.details.partial, true)
  assert.deepEqual(shipEvent.details.lines.map(l => [l.lineId, l.itemId, l.locationId, l.quantity, l.movementIds]), shipped.lines.map(l => [l.lineId, l.itemId, l.locationId, l.quantity, l.movementIds]))
  assert.deepEqual(shipEvent.details.remaining, [{ lineId, itemId: w.board.id, quantity: '3' }])
  await followEvent(h, shipEvent)
  assert.deepEqual(await h.command('shipment.ship', shipPayload, { commandId: shipId }), shipped)
  assert.deepEqual(await journal(h), shippedJournal)
  assert.equal(shipped.status, 'shipped')
  const s = await h.invariant()
  const so = s.salesOrders[0]
  const dispatch = s.shipments.find(x => x.id === shipped.id && x.orderId === so.id)
  assert.ok(dispatch, 'The dispatched shipment remains linked to its sales order')
  assert.equal(dispatch.status, 'shipped')
  assert.equal(dispatch.packages, 1)
  assert.equal(dispatch.shippedAt, '2026-10-28T10:05:00.000Z')
  assert.equal(dispatch.carrier, 'StarTrack')
  assert.equal(dispatch.tracking, 'ST123')
  const dispatchedProjection = await resourceRead(h, 'shipments', shipped.id)
  assert.equal(dispatchedProjection.resource.version, shipped.version)
  assert.deepEqual(dispatchedProjection.physical.movements.map(l => l.id), s.movements.filter(m => m.documentKind === 'shipments' && m.documentId === shipped.id).map(m => m.id))
  assert.equal((await resourceRead(h, 'movements', dispatchedProjection.physical.movements[0].id)).data.quantity, '-3')
  assert.equal(so.status, 'part shipped'); assert.equal(line(so, w.board.id).shipped, '3')
  assert.equal(s.reservations.reduce((n, r) => n + parse(r.quantity), 0n), parse('1'))
  assert.equal(s.shortages.find(x => x.itemId === w.board.id).shortage, '2')
}]

const checkReturnsTransfersApprovedCountsCorrectionsReverseNever = ['LARDER-011 LARDER-017 LARDER-018 LARDER-019 returns, transfers and approved counts; corrections reverse, never edit', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h)
  const worker = await h.person('sam@example.test', 'warehouse')
  const t1 = await worker.run('transfer.create', { itemId: w.board.id, fromLocationId: w.loc.id, toLocationId: w.store.id, quantity: '2', reason: 'To dispatch shelf' })
  await worker.run('transfer.create', { itemId: w.board.id, fromLocationId: w.loc.id, toLocationId: w.store.id, quantity: '3', reason: 'Too many' }, { error: 'INSUFFICIENT_STOCK' })
  const q = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', lines: [{ itemId: w.board.id, quantity: '2', unitPrice: '89' }] })
  const order = await h.command('so.confirm', { orderId: q.id, version: q.version, reserve: false })
  await h.command('so.reserve', { orderId: order.id, locationId: w.store.id })
  const sh = await worker.run('shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: w.store.id, quantity: '2' }] })
  const packed = await worker.run('shipment.pack', { shipmentId: sh.id, version: sh.version, packages: 1 })
  await worker.run('shipment.ship', { shipmentId: sh.id, version: packed.version, carrier: 'Courier' })
  await worker.run('return.receive', { orderId: order.id, lineId: order.lines[0].id, quantity: '3', locationId: w.store.id, disposition: 'quarantine', reason: 'Too many' }, { error: 'RETURN_EXCEEDS' })
  const back = await worker.run('return.receive', { orderId: order.id, lineId: order.lines[0].id, quantity: '1', locationId: w.store.id, disposition: 'quarantine', reason: 'Cracked in transit' })
  // The transfer cannot be reversed: its stock left on the shipment.
  await worker.run('movement.reverse', { documentKind: 'transfers', documentId: t1.id, reason: 'Wrong shelf' }, { error: 'DEPENDENCY' })
  // Stock moving after observation invalidates approval, even by another person.
  const stale = await worker.run('count.record', { itemId: w.oil.id, locationId: w.loc.id, counted: '1.75', note: 'Before moving the tin' })
  await worker.run('transfer.create', { itemId: w.oil.id, fromLocationId: w.loc.id, toLocationId: w.store.id, quantity: '0.25', reason: 'Move a measured tin to dispatch' })
  const moved = await h.invariant()
  await h.command('count.approve', { countId: stale.id, version: stale.version }, { error: 'STALE_COUNT' })
  const refused = await h.invariant()
  assert.deepEqual(refused.movements, moved.movements)
  assert.deepEqual(refused.positions, moved.positions)
  assert.deepEqual(refused.counts, moved.counts)
  assert.deepEqual(refused.approvals, moved.approvals)
  // A fresh count by one person still needs another's approval to adjust.
  const count = await worker.run('count.record', { itemId: w.oil.id, locationId: w.loc.id, counted: '1.5', note: 'Fresh observation after the transfer' })
  assert.equal(count.variance, '-0.25')
  await worker.run('count.approve', { countId: count.id, version: count.version }, { error: 'FORBIDDEN' })
  await h.command('count.approve', { countId: count.id, version: count.version })
  let s = await h.invariant()
  assert.equal(s.positions.find(p => p.itemId === w.oil.id && p.locationId === w.loc.id).quantity, '1.5')
  assert.equal(avail(s, w.oil.id).onHand, '1.75')
  const before = s.movements.length
  // A shipment whose goods partly came back cannot be reversed past its return: that would book them twice.
  const blocked = await h.command('movement.reverse', { documentKind: 'shipments', documentId: sh.id, reason: 'Recorded against the wrong order' }, { error: 'DEPENDENCY' })
  assert.equal(blocked.error.details.blockedBy, back.reference)
  assert.equal((await h.invariant()).movements.length, before)
  await h.command('movement.reverse', { documentKind: 'returns', documentId: back.id, reason: 'Belongs to the wrong order' })
  // Reverse the shipment (recorded in error): stock and the reservation come back; the original stays.
  await h.command('movement.reverse', { documentKind: 'shipments', documentId: sh.id, reason: 'Recorded against the wrong order' })
  s = await h.invariant()
  assert.equal(s.movements.length, before + 2)
  assert.equal(avail(s, w.board.id).onHand, '4')
  assert.ok(s.movements.some(m => m.kind === 'shipment')); assert.ok(s.movements.some(m => m.kind === 'shipment-reversal'))
  assert.equal(s.salesOrders[0].lines[0].shipped, '0')
  assert.equal(s.reservations.reduce((n, r) => n + parse(r.quantity), 0n), parse('2'))
  assert.equal(s.shipments[0].status, 'reversed')
}]

journey("LARDER-010 LARDER-011 LARDER-017 LARDER-018 LARDER-019 dispatch and inventory corrections", [
  checkPickPackPartiallyShipAgainstReservationsRest,
  checkReturnsTransfersApprovedCountsCorrectionsReverseNever,
])

test('LARDER-012 handoff exports costs and invoice preparation; acknowledgements and corrections reconcile', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h)
  const q = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', customerReference: 'HK-221', lines: [{ itemId: w.board.id, quantity: '2', unitPrice: '89' }] })
  const order = await h.command('so.confirm', { orderId: q.id, version: q.version })
  const sh = await h.command('shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: w.loc.id, quantity: '2' }] })
  const packed = await h.command('shipment.pack', { shipmentId: sh.id, version: sh.version, packages: 1 })
  await h.command('shipment.ship', { shipmentId: sh.id, version: packed.version, carrier: 'Courier' })
  const accounts = await h.person('ana@example.test', 'accounts')
  const beforeHandoffEvents = await journal(h)
  const beforeHandoffOutbound = h.outboundCount()
  const batch = await accounts.run('handoff.prepare', { note: 'October' })
  const invoice = batch.lines.find(l => l.type.startsWith('Customer shipment'))
  assert.equal(invoice.amountCents, '178.00'); assert.equal(invoice.partyReference, 'HK-221')
  const csv = await (await h.request(`/api/larder/handoffs/${batch.id}.csv`, { as: accounts.cookie })).text()
  assert.match(csv, /^line,date,type,document,party/); assert.match(csv, /Harbour Kitchen Co,HK-221,BRD-WAL-L/)
  await accounts.run('handoff.prepare', {}, { error: 'NOTHING_TO_HAND_OFF' })
  const acked = await accounts.run('handoff.acknowledge', { handoffId: batch.id, version: batch.version, entries: batch.lines.map(l => ({ lineId: l.id, ledgerId: `XERO-${l.id.slice(0, 4)}`, amount: l.id === invoice.id ? '178.01' : l.amountCents })) })
  assert.equal(acked.status, 'mismatch')
  assert.ok((await h.state()).exceptions.some(x => x.kind === 'mismatch'))
  const fixed = await accounts.run('handoff.acknowledge', { handoffId: batch.id, version: acked.version, entries: [{ lineId: invoice.id, ledgerId: 'XERO-INV-1043', amount: '178.00', note: 'Typo corrected' }] })
  assert.equal(fixed.status, 'acknowledged')
  assert.deepEqual(await journal(h), beforeHandoffEvents, 'Local ledger IDs and corrected acknowledgments cannot manufacture provider-reconciled events')
  assert.equal(h.outboundCount(), beforeHandoffOutbound, 'Local acknowledgments perform no provider readback')
  // A later reversal of a handed-off shipment arrives as a correction line pointing back.
  await h.command('movement.reverse', { documentKind: 'shipments', documentId: sh.id, reason: 'Parcel never left' })
  const next = await accounts.run('handoff.prepare', {})
  assert.equal(next.lines.length, 1)
  assert.deepEqual([next.lines[0].corrects.reference, next.lines[0].type], [batch.reference, 'Correction (reversal)'])
  // It offsets the invoice line it corrects exactly, at the order price.
  assert.equal(next.lines[0].amountCents, '-178.00')
  const fx = await foreignCurrencyJourney({ ...h, command: (type, payload, opts) => type === 'so.invoice' ? accounts.run(type, payload, opts) : h.command(type, payload, opts) })
  const afterFx = await h.state()
  const denied = await h.person(['synthetic-larder-910', 'example.test'].join(String.fromCharCode(64)), 'warehouse')
  const invoicePayload = { orderId: fx.orderId, version: afterFx.salesOrders.find(o => o.id === fx.orderId).version }
  const refusalBaseline = await h.state()
  await denied.run('so.invoice', invoicePayload, { error: 'FORBIDDEN' })
  assert.deepEqual(await h.state(), refusalBaseline)
  // The foreign-currency fixture shares its SKU with its other-location
  // label. That label stays hidden without breaking a scoped state read.
  await h.command('member.scope', { operatorId: accounts.id, costsRestricted: true, locations: [w.store.id] })
  const located = await h.state(accounts.cookie)
  assert.equal(located.salesOrders.some(o => o.id === fx.orderId), false)
  assert.equal(Object.hasOwn(located.salesMoney, fx.orderId), false)
  await h.command('member.scope', { operatorId: accounts.id, costsRestricted: true, locations: null })
  const scopedBaseline = await h.state()
  await accounts.run('so.invoice', fx.lastInvoiceCommand.payload, { commandId: fx.lastInvoiceCommand.commandId, error: 'FORBIDDEN' })
  assert.deepEqual(await h.state(), scopedBaseline)
  const restricted = await h.state(accounts.cookie)
  assert.equal(restricted.salesMoney[fx.orderId].invoicedUsdAmount, 'restricted')
  assert.equal(restricted.salesOrders.find(o => o.id === fx.orderId).invoices[0].usdAmount, 'restricted')
  await h.command('member.scope', { operatorId: accounts.id, costsRestricted: false, locations: null })
  await h.command('role.set', { operatorId: accounts.id, role: 'warehouse' })
  const revokedBaseline = await h.state()
  await accounts.run('so.invoice', fx.lastInvoiceCommand.payload, { commandId: fx.lastInvoiceCommand.commandId, error: 'FORBIDDEN' })
  assert.deepEqual(await h.state(), revokedBaseline, 'Revoked financial authority cannot replay an invoice outcome')
  await h.restart()
  const restarted = await h.state()
  assert.deepEqual(restarted.salesMoney, revokedBaseline.salesMoney)
  assert.deepEqual(restarted.salesOrders.find(o => o.id === fx.orderId).invoices, revokedBaseline.salesOrders.find(o => o.id === fx.orderId).invoices)
  const exported = await h.request('/api/larder/archive')
  assert.equal(exported.status, 200)
  const archive = await exported.json()
  const restored = await installation(); t.after(() => restored.close())
  const response = await restored.request('/api/larder/archive/restore', { method: 'POST', raw: JSON.stringify(archive) })
  assert.equal(response.status, 200, await response.text())
  const restoredState = await restored.state()
  assert.deepEqual(restoredState.salesMoney, restarted.salesMoney)
  assert.deepEqual(restoredState.salesOrders.find(o => o.id === fx.orderId).invoices, restarted.salesOrders.find(o => o.id === fx.orderId).invoices)
  assert.equal(restored.outboundCount(), 0, 'Restored local invoices send nothing')
})

test('LARDER-013 LARDER-020 and AUTO-001 notes retain ongoing exceptions and the complete archive restores into an empty installation', async t => {
  const now = '2026-10-27T12:00:00.000Z'
  const h = await installation({ now }); t.after(() => h.close())
  const w = await workshop(h)
  const q = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-10-28', lines: [{ itemId: w.board.id, quantity: '6', unitPrice: '89' }] })
  await h.command('so.confirm', { orderId: q.id, version: q.version })
  const po = await h.command('po.draft', { supplierId: w.supplier.id, expectedDate: '2026-01-05', reason: 'Late on purpose', lines: [{ itemId: w.timber.id, quantity: '5', unitPrice: '9.5' }] })
  await h.command('po.approve', { poId: po.id, version: po.version })
  let s = await h.state()
  assert.deepEqual([...new Set(s.exceptions.map(x => x.kind))].sort(), ['late', 'shortage'])
  const late = s.exceptions.find(x => x.kind === 'late')
  await h.command('exception.resolve', { key: late.key, note: 'Supplier rang: shipping Friday' })
  s = await h.state()
  assert.ok(s.exceptions.some(x => x.kind === 'late' && x.status === 'following up'))
  assert.equal(s.resolutions[0].note, 'Supplier rang: shipping Friday')
  const archive = await (await h.request('/api/larder/archive')).json()
  assert.equal(archive.format, 'larder-archive-v1')
  const fresh = await installation({ now }); t.after(() => fresh.close())
  const tampered = { ...archive, movements: archive.movements.map((m, i) => i === 0 ? { ...m, quantity: '99000000' } : m) }
  const refused = await fresh.request('/api/larder/archive/restore', { method: 'POST', raw: JSON.stringify(tampered) })
  assert.equal((await refused.json()).error.code, 'CHECKSUM')
  const restored = await (await fresh.request('/api/larder/archive/restore', { method: 'POST', raw: JSON.stringify(archive) })).json()
  assert.equal(restored.ok, true, JSON.stringify(restored))
  const after = await fresh.invariant()
  assert.ok(after.exceptions.some(x => x.key === late.key && x.status === 'following up'))
  assert.equal(after.resolutions[0].note, 'Supplier rang: shipping Friday')
  assert.deepEqual(after.positions, s.positions); assert.equal(after.salesOrders[0].reference, 'SO-0001')
  assert.deepEqual(after.reservations.map(r => r.quantity), s.reservations.map(r => r.quantity))
  const opening = after.openings[0]
  assert.equal(await (await fresh.request(`/api/larder/attachments/${opening.evidence.id}`)).text(), 'Bay A count sheet, 1 Oct 2026')
  const again = await (await fresh.request('/api/larder/archive/restore', { method: 'POST', raw: JSON.stringify(archive) })).json()
  assert.equal(again.error.code, 'NOT_EMPTY')
  // The restored installation keeps working.
  const more = await fresh.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-11-28', lines: [{ itemId: w.board.id, quantity: '1', unitPrice: '89' }] })
  assert.equal(more.reference, 'SO-0002')
})

const checkSupplierConstraintsFeasibleQuoteScheduledApprovalSurvive = ['BUY-001 supplier constraints, feasible quote and scheduled approval survive supplier revisions and restore', async t => {
  const h = await installation(); t.after(() => h.close())
  const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const item = await h.command('item.save', { sku: 'synthetic-larder-301', name: 'Supplier-term alloy', kind: 'buy', baseUnit: 'each' })
  const loc = await h.command('location.save', { name: 'Supplier-term rack' })
  const vendors = []
  for (let n = 1; n <= 2; n++) vendors.push(await h.command('party.save', { name: `synthetic-larder-30${n}`, kind: 'supplier', terms: 'Original supplier agreement' }))
  const base = { itemId: item.id, packQuantity: '6', moq: '12', leadDays: 1, weekdays: [0,1,2,3,4,5,6].filter(d => d !== new Date(day(3) + 'T00:00:00Z').getUTCDay()), closedDates: [day(1)], price: '2', breaks: [{ quantity: '12', price: '1.6' }], currency: 'CAD', usdRate: '0.75', rateOn: day(0), rateSource: 'Buyer recorded CAD quotation', paymentTerms: 'Net 30', freightTerms: 'Delivered duty paid', partyCode: 'synthetic-larder-304', preferred: false }
  const fast = await h.command('supplier.terms', { ...base, partyId: vendors[0].id })
  const slow = await h.command('supplier.terms', { ...base, partyId: vendors[1].id, partyCode: 'synthetic-larder-305', packQuantity: '10', moq: '20', leadDays: 10, preferred: true, currency: 'USD', usdRate: '1', price: '0.5', breaks: [] })
  const quotes = async () => (await (await h.request(`/api/larder/purchasing/quotes?itemId=${item.id}&quantity=7&requiredBy=${day(5)}`)).json()).quotes
  const [a,b] = await quotes()
  assert.deepEqual([a.supplierId, a.quantity, a.earliestDate, a.feasible, a.currency, a.price, a.sourceExposure, a.exposure], [vendors[0].id, '12', day(2), true, 'CAD', '1.6', '19.2', '14.4'])
  assert.deepEqual([b.quantity, b.feasible, b.preferred, b.exposure], ['20', false, true, '10'])
  for (const key of ['packQuantity','moq','leadDays','weekdays','closedDates','price','breaks','currency','usdRate','rateOn','rateSource','paymentTerms','freightTerms']) assert.deepEqual(a.terms[key], base[key], key)
  assert.equal(a.partyCode, base.partyCode); assert.equal(a.preferred, false)
  const selected = { partyItemId: fast.id, version: fast.version, quantity: '7', requiredBy: day(5), reason: 'Native supply contract', deliveries: [{ quantity: '6', expectedDate: day(2) }, { quantity: '6', expectedDate: day(4) }] }
  await h.command('po.selectQuote', { ...selected, partyItemId: slow.id, version: slow.version }, { error: 'INFEASIBLE_QUOTE' })
  await h.command('po.selectQuote', { ...selected, deliveries: [{ quantity: '5', expectedDate: day(2) }] }, { error: 'SCHEDULE' })
  await h.command('po.selectQuote', { ...selected, deliveries: [{ quantity: '12', expectedDate: day(1) }] }, { error: 'SCHEDULE' })
  await h.command('po.selectQuote', { ...selected, deliveries: [{ quantity: '12', expectedDate: day(3) }] }, { error: 'SCHEDULE' })
  await h.command('po.draft', { supplierId: vendors[0].id, expectedDate: day(2), reason: 'Bypass attempt', lines: [{ itemId: item.id, quantity: '7', unitPrice: '1.2' }] }, { error: 'SUPPLIER_CONSTRAINT' })
  await h.command('po.draft', { supplierId: vendors[0].id, expectedDate: day(2), reason: 'Wrong break', lines: [{ itemId: item.id, quantity: '12', unitPrice: '2' }] }, { error: 'SUPPLIER_CONSTRAINT' })
  const agent = await h.person('supplier-agent@example.test', 'agent'), buyer = await h.person('supplier-buyer@example.test', 'buyer')
  await agent.run('supplier.terms', { ...base, partyId: vendors[0].id }, { error: 'FORBIDDEN' })
  const sent = await h.send('po.selectQuote', selected, { as: agent.cookie }); assert.equal(sent.body.ok, true)
  const po = sent.body.result
  assert.equal(po.status, 'draft'); assert.equal(po.exposure, '14.4')
  assert.deepEqual(po.classification.classes, ['standard'])
  assert.equal(po.classification.actor.source, 'agent')
  assert.deepEqual([po.classification.facts.terms.amount, po.classification.facts.terms.currency], ['14.4', 'USD'])
  assert.deepEqual([po.classification.facts.terms.lines[0].supplierQuote.currency, po.classification.facts.terms.lines[0].supplierQuote.sourceExposure], ['CAD', '19.2'])
  assert.deepEqual(po.lines.map(l => [l.quantity, l.unitPrice, l.expectedDate]), [['6','1.2',day(2)], ['6','1.2',day(4)]])
  assert.deepEqual((await h.send('po.selectQuote', selected, { as: agent.cookie, commandId: sent.commandId })).body, sent.body)
  await agent.run('po.approve', { poId: po.id, version: po.version }, { error: 'FORBIDDEN' })
  let approved = await buyer.run('po.approve', { poId: po.id, version: po.version })
  const frozen = structuredClone((await h.state()).approvals.find(x => x.id === approved.approvalId).terms)
  // Supplier acknowledgments revise one delivery, without collapsing the other.
  approved = await buyer.run('po.confirm', { poId: po.id, version: approved.version, lineId: po.lines[0].id, supplierReference: 'synthetic-larder-306', source: 'phone', confirmedDate: day(3), evidence: evidence('Supplier acknowledgment revision') })
  const revision = { poId: po.id, version: approved.version, lineId: po.lines[1].id, expectedDate: day(8), note: 'Supplier mill delay' }
  const revised = await h.send('po.revise', revision, { as: buyer.cookie }); assert.equal(revised.body.ok, true)
  assert.deepEqual((await h.send('po.revise', revision, { as: buyer.cookie, commandId: revised.commandId })).body, revised.body)
  await buyer.run('po.revise', { ...revision, expectedDate: day(9) }, { commandId: revised.commandId, error: 'IDEMPOTENCY' })
  await buyer.run('po.revise', revision, { error: 'STALE' })
  const stale = await h.command('po.selectQuote', selected)
  const updated = await h.command('supplier.terms', { ...base, id: fast.id, version: fast.version, partyId: vendors[0].id, price: '3', breaks: [], paymentTerms: 'Prepaid' })
  await h.command('po.approve', { poId: stale.id, version: stale.version }, { error: 'STALE' })
  await h.command('po.selectQuote', selected, { error: 'STALE' })
  assert.equal(updated.termHistory.length, 2)
  assert.equal(updated.termHistory[0].partyCode, base.partyCode); assert.equal(updated.termHistory[0].freightTerms, base.freightTerms)
  assert.equal(frozen.supplier.name, vendors[0].name); assert.equal(frozen.supplier.terms, 'Original supplier agreement')
  const p = (await h.state()).purchaseOrders.find(x => x.id === po.id)
  assert.deepEqual(p.lines.map(l => l.expectedDate), [day(3), day(8)])
  assert.equal(p.history[0].schedulesBefore[0].expectedDate, day(2)); assert.equal(p.history[1].schedulesAfter[1].expectedDate, day(8))
  assert.deepEqual((await h.state()).approvals.find(x => x.id === approved.approvalId).terms, frozen)
  assert.equal(frozen.lines[0].supplierQuote.terms.paymentTerms, 'Net 30')
  assert.equal(frozen.lines[0].supplierQuote.terms.currency, 'CAD')
  // Public material projection must preserve both delivery dates/quantities.
  const customer = await h.command('party.save', { name: 'Supplier-term customer', kind: 'customer' })
  const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: day(10), lines: [{ itemId: item.id, quantity: '12', unitPrice: '4' }] })
  await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  const materials = await (await h.request('/api/larder/planning/materials')).json()
  assert.deepEqual(materials.requirements.find(d => d.documentId === quote.id).sources.filter(s => s.kind === 'purchase').map(s => [s.date,s.quantity]), [[day(3),'6'],[day(8),'6']])
  const receipt = await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-307', lines: [{ lineId: po.lines[0].id, quantity: '6', locationId: loc.id, inspection: 'quarantine', lot: 'synthetic-larder-308' }] })
  let s = await h.invariant(), perf = s.supplierPerformance.find(p => p.supplierId === vendors[0].id)
  assert.equal(perf.measuredDeliveries, 1); assert.equal(perf.lateDeliveries, 0)
  assert.deepEqual([perf.receipts[0].quantity, perf.receipts[0].expectedDate, perf.receipts[0].approvedDate, perf.receipts[0].inspection], ['6',day(3),day(2),'quarantine'])
  assert.equal(s.purchaseOrders.find(p => p.id === po.id).expectedDate, day(8))
  await h.command('movement.reverse', { documentKind: 'receipts', documentId: receipt.id, reason: 'Wrong delivery recorded' })
  s = await h.invariant(); perf = s.supplierPerformance.find(p => p.supplierId === vendors[0].id)
  assert.equal(perf.measuredDeliveries, 0); assert.equal(perf.receipts[0].quantity, '0')
  const current = (await h.state()).purchaseOrders.find(p => p.id === po.id)
  await buyer.run('po.revise', { poId: po.id, version: current.version, lineId: po.lines[1].id, expectedDate: day(-1), note: 'Supplier overdue receipt' })
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-309', lines: [{ lineId: po.lines[1].id, quantity: '2', locationId: loc.id, inspection: 'accept' }] })
  s = await h.invariant(); perf = s.supplierPerformance.find(p => p.supplierId === vendors[0].id)
  assert.equal(perf.measuredDeliveries, 1); assert.equal(perf.lateDeliveries, 1)
  assert.deepEqual([perf.receipts[1].quantity, perf.receipts[1].expectedDate, perf.receipts[1].approvedDate], ['2',day(-1),day(4)])
  assert.equal(s.movements.find(m => m.kind === 'receipt' && m.status === 'available').unitCost, '1.2')
  let live = (await h.state()).purchaseOrders.find(p => p.id === po.id)
  live = await buyer.run('po.revise', { poId: po.id, version: live.version, lineId: po.lines[1].id, expectedDate: day(8), note: 'Remaining second delivery' })
  live = await buyer.run('po.revise', { poId: po.id, version: live.version, lineId: po.lines[0].id, expectedDate: day(-1), note: 'First delivery overdue' })
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-310', lines: [{ lineId: po.lines[0].id, quantity: '6', locationId: loc.id, inspection: 'quarantine', lot: 'synthetic-larder-311' }] })
  s = await h.invariant()
  assert.equal(s.purchaseOrders.find(p => p.id === po.id).expectedDate, day(8))
  assert.ok(s.exceptions.some(e => e.key === `po-late:${po.id}`), 'A later scheduled delivery must not hide an overdue quarantined line.')
  await h.command('role.set', { operatorId: buyer.id, role: 'sales' })
  await buyer.run('supplier.terms', { ...base, partyId: vendors[0].id, id: updated.id, version: updated.version }, { error: 'FORBIDDEN' })
  await buyer.run('po.revise', { poId: po.id, version: s.purchaseOrders.find(p => p.id === po.id).version, expectedDate: day(9), note: 'No authority' }, { error: 'FORBIDDEN' })
  await h.restart()
  const archive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  const restored = await (await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })).json()
  assert.equal(restored.ok, true, JSON.stringify(restored))
  const after = await target.state()
  for (const key of ['partyItems','purchaseOrders','approvals','receipts']) assert.deepEqual(after[key], (await h.state())[key], key)
  assert.deepEqual(after.supplierPerformance, (await h.state()).supplierPerformance)
}]

const capacityCalendar = (name, changes = {}) => ({ name, timeZone: 'America/New_York', effectiveFrom: '2026-01-01', effectiveTo: '2027-12-31', shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 1440, breaks: [] }], closedDates: [], usHolidays: false, exceptions: [], capacity: 1, efficiency: 100, reason: 'synthetic-larder-1 calendar approval', ...changes })
// Commands must stay before these scenarios' fixed November planning windows.
const scheduleNow = '2026-10-25T12:00:00.000Z'
const finite = async (h, asOf = '2026-11-25T00:00:00Z', days = 7, as) => {
  const response = await h.request(`/api/larder/scheduling/finite?asOf=${encodeURIComponent(asOf)}&days=${days}`, { as })
  assert.equal(response.status, 200); return response.json()
}
const minuteOccupancy = operations => {
  const occupied = new Map()
  for (const op of operations) for (const span of op.intervals) for (let at = Date.parse(span.startsAt); at < Date.parse(span.endsAt); at += 60000) {
    const key = `${op.operatorId}:${at}`; occupied.set(key, (occupied.get(key) ?? 0) + 1)
  }
  return occupied
}

const checkPersistedOvernightHolidayCalendarsBreaksOutagesEfficiency = ['CAP-001 persisted overnight holiday calendars, breaks, outages, efficiency and parallel named machine intervals survive archive restore', async t => {
  const h = await installation({ now: scheduleNow }); t.after(() => h.close())
  const w = await workshop(h), owner = (await h.state()).actor, other = await h.person('capacity-one@example.test', 'operator')
  const planner = await h.person('capacity-planner@example.test', 'planner')
  await h.command('capacity.labor', capacityCalendar('Night team', { operatorIds: [owner.id, other.id], skills: ['cutting'] }))
  const definition = capacityCalendar('Bench', { capacity: 2, efficiency: 50, usHolidays: true, shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 1320, end: 1800, breaks: [{ start: 1380, end: 1410 }] }], exceptions: [{ startsAt: '2026-11-28T04:30:00Z', endsAt: '2026-11-28T06:00:00Z', reason: 'synthetic-larder-2 spindle outage' }] })
  let machine = await planner.run('capacity.machine', definition)
  await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'Night cutting', workCentre: 'Bench', minutes: 120, requiredSkills: ['cutting'] }] })
  const jobs = []
  for (let i = 0; i < 3; i++) jobs.push(await h.command('wo.draft', { itemId: w.board.id, quantity: '1', requiredBy: '2026-12-01', reason: 'synthetic-larder-3 parallel overnight work' }))
  const plan = await finite(h, '2026-11-26T00:00:00Z')
  assert.equal(plan.counts.unscheduled, 0, JSON.stringify({unscheduled:plan.unscheduled, loads:plan.loads})); assert.equal(plan.operations.length, 3)
  assert.equal(plan.operations[0].startsAt, plan.operations[1].startsAt, 'two real machine slots and two people run concurrently')
  assert.notEqual(plan.operations[0].machineSlot, plan.operations[1].machineSlot)
  assert.ok(plan.operations.every(o => o.occupiedMinutes === 240 && o.machine === 'Bench' && [owner.id, other.id].includes(o.operatorId)))
  const dt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const slots = new Map()
  for (const op of plan.operations) for (const span of op.intervals) for (let at = Date.parse(span.startsAt); at < Date.parse(span.endsAt); at += 60000) {
    const p = Object.fromEntries(dt.formatToParts(at).map(p => [p.type, p.value])), day = `${p.year}-${p.month}-${p.day}`, minute = Number(p.hour) * 60 + Number(p.minute)
    assert.notEqual(day, '2026-11-26', 'no Thanksgiving occupancy, including overnight continuation')
    assert.ok(minute >= 1320 || minute < 360, 'inside a named overnight shift')
    assert.ok(minute < 1380 || minute >= 1410, 'outside break')
    assert.ok(at < Date.parse(definition.exceptions[0].startsAt) || at >= Date.parse(definition.exceptions[0].endsAt), 'outside outage')
    const key = `${op.machineId}:${op.machineSlot}:${at}`; assert.ok(!slots.has(key)); slots.set(key, true)
  }
  const july = await finite(h, '2026-07-03T00:00:00Z')
  assert.equal(july.counts.unscheduled, 0)
  for (const o of july.operations) for (const span of o.intervals) for (let at = Date.parse(span.startsAt); at < Date.parse(span.endsAt); at += 60000) {
    const parts = Object.fromEntries(dt.formatToParts(at).map(p => [p.type, p.value]))
    assert.ok(!['2026-07-03', '2026-07-04'].includes(`${parts.year}-${parts.month}-${parts.day}`), 'both observed Friday and actual Independence Day close capacity')
  }
  machine = await h.command('capacity.machine', { ...definition, id: machine.id, version: machine.version, reason: 'synthetic-larder-4 maintenance revision', closedDates: ['2026-11-27'] })
  assert.equal(machine.history.length, 1)
  await h.command('capacity.machine', { ...definition, id: machine.id, version: 1 }, { error: 'STALE' })
  await h.command('capacity.machine', { ...definition, name: 'Invalid zone', timeZone: 'Moon/Crater' }, { error: 'INPUT' })
  let changed = await finite(h, '2026-11-26T00:00:00Z'); assert.ok(changed.operations.every(o => o.startsAt !== plan.operations.find(p => p.key === o.key).startsAt || o.endsAt !== plan.operations.find(p => p.key === o.key).endsAt))
  const hold = await h.command('maintenance.create', { workCentre: 'Bench', kind: 'breakdown', expectedReturnAt: '2026-11-26T01:00:00Z', repairOwner: 'synthetic-larder-19 repair owner', note: 'synthetic-larder-20 unavailable machine until explicit release' })
  assert.equal((await finite(h, '2026-11-26T00:00:00Z')).counts.unscheduled, 3, 'unreleased equipment remains unavailable beyond its ETA')
  await h.command('maintenance.release', { maintenanceId: hold.id, version: hold.version, note: 'synthetic-larder-21 inspected repair', evidence: evidence('synthetic-larder-22 repair evidence') })
  let datedMachine = await h.command('capacity.machine', { ...machine, effectiveTo: '2026-11-24', reason: 'synthetic-larder-33 calendar no longer effective' })
  assert.equal((await finite(h, '2026-11-26T00:00:00Z')).counts.unscheduled, 3)
  await h.command('capacity.machine', { ...machine, version: datedMachine.version, reason: 'synthetic-larder-34 extend effective calendar' })
  changed = await finite(h, '2026-11-26T00:00:00Z')
  await h.restart(); assert.deepEqual(await finite(h, '2026-11-26T00:00:00Z'), changed)
  const archive = await (await h.request('/api/larder/archive')).json(), csv = await (await h.request('/api/larder/archive.csv')).text()
  assert.match(csv, /machineCalendars/); assert.match(csv, /laborCalendars/)
  const target = await installation(); t.after(() => target.close())
  const restored = await target.request('/api/larder/archive/restore', { method: 'POST', body: archive }); assert.equal(restored.status, 200)
  const again = await (await target.request('/api/larder/archive')).json()
  for (const name of ['machineCalendars', 'laborCalendars', 'laborRates']) assert.deepEqual(again.records[name], archive.records[name])
  const inert = await finite(target, '2026-11-26T00:00:00Z'); assert.equal(inert.counts.unscheduled, 3, 'restored unknown people are inert until explicitly mapped')
  assert.equal((await h.request('/api/larder/scheduling/finite', { as: '' })).status, 401)
}]

const checkOneQualifiedPersonConstrainsTwoMachinesIndependently = ['CAP-002 one qualified person constrains two machines independently, vacation and task limits hold, rates are restricted and revocation blocks replay', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h), owner = (await h.state()).actor, operator = await h.person('labor-operator@example.test', 'operator'), manager = await h.person('labor-manager@example.test', 'manager')
  const labor = await h.command('capacity.labor', capacityCalendar('Qualified operator', { operatorIds: [owner.id], skills: ['cutting'], shifts: [{ weekdays: [1, 2, 3, 4, 5], start: 420, end: 900, breaks: [{ start: 720, end: 750 }] }], exceptions: [{ startsAt: '2026-11-25T00:00:00Z', endsAt: '2026-11-26T00:00:00Z', reason: 'synthetic-larder-5 vacation' }] }))
  await h.command('capacity.labor', capacityCalendar('Unqualified team', { operatorIds: [operator.id], skills: [] }))
  for (const center of ['Bench', 'Finishing']) await h.command('capacity.machine', capacityCalendar(center))
  for (const center of ['Bench', 'Finishing']) {
    await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'Qualified cutting', workCentre: center, setupMinutes: 20, runMinutes: 60, requiredSkills: ['cutting'] }] })
    const draft = await h.command('wo.draft', { itemId: w.board.id, quantity: '2', requiredBy: '2026-12-01', reason: 'synthetic-larder-6 competing machines' })
    await h.command('wo.release', { workOrderId: draft.id, version: draft.version })
  }
  const plan = await finite(h)
  assert.equal(plan.operations.length, 2, JSON.stringify({unscheduled:plan.unscheduled, loads:plan.loads})); assert.equal(plan.counts.unscheduled, 0)
  assert.ok(plan.operations.every(o => o.operatorId === owner.id && o.occupiedMinutes === 140))
  assert.ok(plan.operations.every(o => Date.parse(o.startsAt) >= Date.parse('2026-11-26T12:00:00Z')))
  assert.ok([...minuteOccupancy(plan.operations).values()].every(n => n === 1))
  for (const o of plan.operations) for (const span of o.intervals) assert.ok(Date.parse(span.startsAt) >= Date.parse('2026-11-26T12:00:00Z') && Date.parse(span.endsAt) <= Date.parse('2026-11-26T20:00:00Z'))
  const id = 'synthetic-larder-rate-command', rate = await manager.run('capacity.rate', { laborId: labor.id, hourlyRate: '37.123456', burdenRate: '8.25', reason: 'synthetic-larder-7 rates for costing only' }, { commandId: id })
  assert.equal((await h.state()).laborRates[0].hourlyRate, '37.123456')
  const restricted = await h.state(operator.cookie); assert.deepEqual(restricted.laborRates, []); assert.ok(!JSON.stringify(restricted).includes('37.123456'))
  assert.ok(!JSON.stringify(await finite(h, undefined, undefined, operator.cookie)).includes('37.123456'))
  await operator.run('capacity.rate', { laborId: labor.id, hourlyRate: '1', burdenRate: '1', reason: 'denied' }, { error: 'FORBIDDEN' })
  await operator.run('capacity.labor', { ...labor, name: 'forged skills' }, { error: 'FORBIDDEN' })
  assert.equal((await h.request('/api/larder/archive', { as: operator.cookie })).status, 403)
  assert.equal((await h.request('/api/larder/archive.csv', { as: operator.cookie })).status, 403)
  await h.command('role.set', { operatorId: manager.id, role: 'operator' })
  await manager.run('capacity.rate', { laborId: labor.id, hourlyRate: '37.123456', burdenRate: '8.25', reason: 'synthetic-larder-7 rates for costing only' }, { commandId: id, error: 'FORBIDDEN' })
  assert.deepEqual((await h.state(manager.cookie)).laborRates, [])
  const accounts = await h.person('labor-accounts@example.test', 'accounts'); assert.equal((await h.state(accounts.cookie)).laborRates[0].id, rate.id)
  // Existing public start/pause/resume/complete timestamps feed a restricted
  // costing projection with exact rate history, never a payroll write.
  let taskWork = (await h.state()).workOrders.find(w => w.routing[0].workCentre === 'Bench')
  taskWork = await h.command('wo.operation.assign', { workOrderId: taskWork.id, version: taskWork.version, sequence: 1, operatorId: owner.id })
  taskWork = await h.command('wo.operation.start', { workOrderId: taskWork.id, version: taskWork.version, sequence: 1, workCentre: 'Bench', station: 'synthetic-larder-23 station', reason: 'synthetic-larder-24 start' })
  taskWork = await h.command('wo.operation.pause', { workOrderId: taskWork.id, version: taskWork.version, sequence: 1, reason: 'other', note: 'synthetic-larder-25 pause', escalationOwnerId: owner.id, anticipatedResumeAt: new Date(Date.now() + 60000).toISOString() })
  taskWork = await h.command('wo.operation.resume', { workOrderId: taskWork.id, version: taskWork.version, sequence: 1, reason: 'synthetic-larder-26 resume' })
  taskWork = await h.command('wo.operation.complete', { workOrderId: taskWork.id, version: taskWork.version, sequence: 1, reason: 'synthetic-larder-27 completed' })
  const costs = await (await h.request('/api/larder/scheduling/labor-costs', { as: accounts.cookie })).json()
  const cost = costs.rows.find(r => r.workOrderId === taskWork.id), recorded = taskWork.operationStates[0]
  assert.equal(cost.activeMilliseconds, Date.parse(recorded.completedAt) - Date.parse(recorded.startedAt) - (Date.parse(recorded.downtime[0].stoppedAt) - Date.parse(recorded.downtime[0].startedAt)))
  assert.equal(cost.hourlyRate, '37.123456'); assert.equal(cost.rateVersion, 1)
  const expected = (BigInt(cost.activeMilliseconds) * parse('37.123456') + 1800000n) / 3600000n
  assert.equal(parse(cost.laborCost), expected); assert.match(cost.basis, /no payroll or ledger posting/)
  await h.command('capacity.rate', { laborId: labor.id, version: rate.version, hourlyRate: '42', burdenRate: '9', reason: 'synthetic-larder-28 new rate applies to later starts only' })
  assert.equal((await (await h.request('/api/larder/scheduling/labor-costs')).json()).rows[0].hourlyRate, '37.123456')
  assert.equal((await h.request('/api/larder/scheduling/labor-costs', { as: operator.cookie })).status, 403)
  assert.equal((await h.request('/api/larder/scheduling/labor-costs', { as: manager.cookie })).status, 403)
  const savedArchive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  assert.equal((await target.request('/api/larder/archive/restore', { method: 'POST', body: savedArchive })).status, 200)
  const restoredCosts = await (await target.request('/api/larder/scheduling/labor-costs')).json()
  assert.deepEqual(restoredCosts, await (await h.request('/api/larder/scheduling/labor-costs')).json())
  assert.deepEqual((await (await target.request('/api/larder/archive')).json()).records.laborRates, savedArchive.records.laborRates)

  await h.command('capacity.labor', { ...labor, capacity: 2, exceptions: [], reason: 'synthetic-larder-8 simultaneous monitoring approved' })
  await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'Qualified cutting', workCentre: 'Bench', setupMinutes: 20, runMinutes: 60, requiredSkills: ['cutting'] }] })
  const more = await h.command('wo.draft', { itemId: w.board.id, quantity: '2', requiredBy: '2026-12-01', reason: 'synthetic-larder-29 additional concurrent monitoring' })
  await h.command('wo.release', { workOrderId: more.id, version: more.version })
  const concurrent = await finite(h); assert.ok([...minuteOccupancy(concurrent.operations).values()].some(n => n === 2)); assert.ok([...minuteOccupancy(concurrent.operations).values()].every(n => n <= 2))
  await h.command('capacity.labor', { ...labor, id: undefined, name: 'Duplicate person' }, { error: 'DUPLICATE' })
}]

journey("BUY-001 CAP-001 CAP-002 feasible supply, machines and labor", [
  checkSupplierConstraintsFeasibleQuoteScheduledApprovalSurvive,
  checkPersistedOvernightHolidayCalendarsBreaksOutagesEfficiency,
  checkOneQualifiedPersonConstrainsTwoMachinesIndependently,
])

const checkFiniteMultistepPlanExposesCriticalPathLoad = ['CAP-004 finite multistep plan exposes critical path, load and truthful late/unscheduled drilldowns without overbooking or changing promises', async t => {
  const h = await installation(); t.after(() => h.close())
  const w = await workshop(h), owner = (await h.state()).actor
  await h.command('capacity.labor', capacityCalendar('Shared cutter', { operatorIds: [owner.id], skills: ['cutting'] }))
  for (const center of ['Bench', 'Finishing']) await h.command('capacity.machine', capacityCalendar(center))
  await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'Cut', workCentre: 'Bench', setupMinutes: 10, runMinutes: 20, requiredSkills: ['cutting'] }, { name: 'Prepare', workCentre: 'Finishing', runMinutes: 10, dependsOn: [], requiredSkills: ['cutting'] }, { name: 'Finish', workCentre: 'Finishing', runMinutes: 20, queueMinutes: 5, dependsOn: [1, 2], requiredSkills: ['cutting'] }] })
  // Real confirmed sales demand goes through the MRP shortage draft door, keeping
  // the promise-to-work provenance that the finite projection drills into.
  const routing = (await h.state()).boms.find(b => b.itemId === w.board.id && b.status === 'active').routing
  const jobs = [], orders = []
  for (const requiredBy of ['2026-11-24', '2026-11-26']) {
    const product = await h.command('item.save', { sku: `synthetic-larder-30-${requiredBy}`, name: `Capacity assembly ${requiredBy}`, kind: 'make', baseUnit: 'each' })
    await h.command('bom.revise', { itemId: product.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing })
    const quote = await h.command('so.quote', { customerId: w.customer.id, promiseDate: requiredBy, lines: [{ itemId: product.id, quantity: '1', unitPrice: '90' }] })
    const order = await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false }); orders.push(order)
    let work = await h.command('plan.draft', { itemId: product.id, reason: 'synthetic-larder-9 constrained multistep order' })
    work = await h.command('wo.release', { workOrderId: work.id, version: work.version }); jobs.push(work)
  }
  await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'No machine', workCentre: 'Unconfigured', minutes: 10 }] })
  const blocked = await h.command('wo.draft', { itemId: w.board.id, quantity: '1', requiredBy: '2026-12-01', reason: 'synthetic-larder-10 no configured machine' })
  const before = await h.state(), plan = await finite(h, '2026-11-25T00:00:00Z', 2)
  assert.deepEqual(plan.counts, { late: 1, unscheduled: 1 }); assert.deepEqual(plan.lateJobs, [jobs[0].id]); assert.deepEqual(plan.unscheduledJobs, [blocked.id]); assert.equal(plan.jobs.find(j => j.workOrderId === blocked.id).endsAt, null)
  for (const [i, order] of orders.entries()) {
    const promise = plan.promises.find(p => p.orderId === order.id)
    assert.equal(promise.promiseDate, order.promiseDate); assert.deepEqual(promise.workOrderIds, [jobs[i].id]); assert.equal(promise.operationKeys.length, 3)
  }
  assert.equal(plan.operations.length, 6); assert.equal(plan.unscheduled[0].reason, 'No configured eligible machine.')
  for (const job of jobs) {
    const ops = plan.operations.filter(o => o.workOrderId === job.id), row = plan.jobs.find(j => j.workOrderId === job.id)
    assert.deepEqual(ops.filter(o => o.critical).map(o => o.sequence), [1, 3]); assert.equal(ops[1].slackMinutes, 20); assert.equal(row.pathMinutes, 55)
    assert.ok(ops[2].startsAt >= ops[0].endsAt && ops[2].startsAt >= ops[1].endsAt)
    assert.ok(Date.parse(ops[2].startsAt) >= Date.parse(ops[1].endsAt) + 5 * 60000)
  }
  assert.ok([...minuteOccupancy(plan.operations).values()].every(n => n === 1))
  assert.ok(plan.loads.every(l => l.bookedMinutes <= l.capacityMinutes)); assert.equal(plan.bottleneck.kind, 'labor')
  assert.equal(plan.bottleneck.bookedMinutes, plan.operations.reduce((n, o) => n + o.occupiedMinutes, 0))
  assert.equal(plan.bottleneck.percent, Math.round(plan.bottleneck.bookedMinutes / plan.bottleneck.capacityMinutes * 1000) / 10)
  assert.deepEqual((await h.state()).workOrders, before.workOrders); assert.deepEqual((await h.state()).reservations, before.reservations)
  const machine = before.machineCalendars.find(m => m.name === 'Unconfigured')
  assert.equal(machine, undefined)
  await h.command('capacity.machine', capacityCalendar('Unconfigured'))
  await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'Now feasible', workCentre: 'Unconfigured', minutes: 10 }] })
  const feasible = await finite(h, '2026-11-23T00:00:00Z', 7); assert.deepEqual(feasible.counts, { late: 0, unscheduled: 0 }); assert.ok(feasible.jobs.every(j => !j.late && !j.unscheduled))
  // A zero count must also account for open jobs whose operations finished:
  // completed steps have no future bar, but their real late date still counts.
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  let completed = await h.command('wo.draft', { itemId: w.board.id, quantity: '1', requiredBy: yesterday, reason: 'synthetic-larder-55 actual late completion' })
  completed = await h.command('wo.release', { workOrderId: completed.id, version: completed.version })
  completed = await h.command('wo.operation.assign', { workOrderId: completed.id, version: completed.version, sequence: 1, operatorId: owner.id })
  completed = await h.command('wo.operation.start', { workOrderId: completed.id, version: completed.version, sequence: 1, workCentre: 'Unconfigured', station: 'synthetic-larder-56 station', reason: 'synthetic-larder-57 actual start' })
  completed = await h.command('wo.operation.complete', { workOrderId: completed.id, version: completed.version, sequence: 1, reason: 'synthetic-larder-58 actual completion' })
  const actual = await finite(h, '2026-11-23T00:00:00Z', 7), actualJob = actual.jobs.find(j => j.workOrderId === completed.id)
  assert.equal(actualJob.endsAt, completed.operationStates[0].completedAt); assert.equal(actualJob.completionKind, 'recorded'); assert.equal(actualJob.late, true)
  assert.deepEqual(actual.counts, { late: 1, unscheduled: 0 }); assert.deepEqual(actual.lateJobs, [completed.id])
  assert.ok(!actual.operations.some(o => o.workOrderId === completed.id), 'completed work occupies no invented future interval')
  assert.equal((await h.request('/api/larder/scheduling/finite?days=61')).status, 409)
}]

const checkFiniteReschedulePreviewsDisplacementUnchangedPromisesRequires = ['CAP-005 finite reschedule previews displacement and unchanged promises, requires independent approval and rejects shop-floor stale inputs or capacity conflicts', async t => {
  const h = await installation({ now: scheduleNow }); t.after(() => h.close())
  const w = await workshop(h), owner = (await h.state()).actor, planner = await h.person('synthetic-larder-35@example.test', 'planner'), other = await h.person('synthetic-larder-36@example.test', 'planner'), agent = await h.person('synthetic-larder-37@example.test', 'agent')
  const scheduledPerson = await h.person('synthetic-larder-54@example.test', 'operator')
  await h.command('capacity.machine', capacityCalendar('Bench'))
  await h.command('capacity.labor', capacityCalendar('Capacity operator', { operatorIds: [scheduledPerson.id], skills: [] }))
  await h.command('bom.revise', { itemId: w.board.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'Constrained assembly', workCentre: 'Bench', minutes: 120 }] })
  const jobs = [], orders = []
  for (let i = 0; i < 2; i++) {
    const product = await h.command('item.save', { sku: `synthetic-larder-59-${i}`, name: `Reschedule assembly ${i}`, kind: 'make', baseUnit: 'each' })
    await h.command('bom.revise', { itemId: product.id, components: [{ itemId: w.timber.id, quantity: '1' }], routing: [{ name: 'Constrained assembly', workCentre: 'Bench', minutes: 120 }] })
    const quote = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-11-26', lines: [{ itemId: product.id, quantity: '1', unitPrice: '90' }] })
    orders.push(await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false }))
    let work = await h.command('plan.draft', { itemId: product.id, reason: 'synthetic-larder-38 competing customer work' })
    work = await h.command('wo.release', { workOrderId: work.id, version: work.version }); jobs.push(work)
  }
  const asOf = '2026-11-25T00:00:00Z', baseline = await finite(h, asOf, 2), firstId = baseline.operations[0].workOrderId, urgent = jobs.find(w => w.id !== firstId)
  const payload = { kind: 'reschedule', summary: 'synthetic-larder-39 urgent job first', evidence: ['synthetic-larder-40 capacity review'], plan: { changes: [{ workOrderId: urgent.id, plannedStart: '2026-11-25', priority: 20 }], capacity: { asOf, days: 2, reason: 'synthetic-larder-41 unchanged customer promises' } } }
  const before = await h.state(), preview = await planner.run('proposal.prepare', payload)
  assert.equal(preview.context.capacity.after.operations[0].workOrderId, urgent.id)
  assert.equal(preview.context.capacity.effects.length, 2); assert.equal(preview.context.capacity.changedPromiseCount, 0)
  assert.equal(preview.context.capacity.promiseEffects.length, 2)
  for (const [i, order] of orders.entries()) {
    const consequence = preview.context.capacity.promiseEffects.find(p => p.orderId === order.id)
    assert.equal(consequence.promiseDate, order.promiseDate)
    assert.deepEqual(consequence.workOrderIds, [jobs[i].id])
    assert.notEqual(consequence.before[0].endsAt, consequence.after[0].endsAt, 'each displaced customer order exposes its before/after production date')
  }

  assert.deepEqual((await h.state()).workOrders, before.workOrders, 'preview never changes sequence')
  await planner.run('proposal.approve', { proposalId: preview.id, version: preview.version }, { error: 'FORBIDDEN' })
  await agent.run('proposal.approve', { proposalId: preview.id, version: preview.version }, { error: 'FORBIDDEN' })
  // Actual production activity invalidates the whole reviewed finite schedule.
  let active = jobs.find(w => w.id === firstId)
  active = await h.command('wo.operation.assign', { workOrderId: active.id, version: active.version, sequence: 1, operatorId: owner.id })
  active = await h.command('wo.operation.start', { workOrderId: active.id, version: active.version, sequence: 1, workCentre: 'Bench', station: 'synthetic-larder-42 station', reason: 'synthetic-larder-43 start' })
  active = await h.command('wo.operation.progress', { workOrderId: active.id, version: active.version, sequence: 1, completedQuantity: '0', remainingMinutes: 60, note: 'synthetic-larder-44 progress', reason: 'synthetic-larder-45 supervisor report' })
  await other.run('proposal.approve', { proposalId: preview.id, version: preview.version }, { error: 'STALE' })
  assert.equal((await h.state()).workOrders.find(w => w.id === urgent.id).priority, 0)
  active = await h.command('wo.operation.complete', { workOrderId: active.id, version: active.version, sequence: 1, reason: 'synthetic-larder-46 inspected operation' })
  const fresh = await planner.run('proposal.prepare', payload), snapshot = await h.state()
  const adopted = await other.run('proposal.approve', { proposalId: fresh.id, version: fresh.version }, { commandId: 'synthetic-larder-47-adopt' })
  assert.equal(adopted.status, 'approved')
  assert.deepEqual(await other.run('proposal.approve', { proposalId: fresh.id, version: fresh.version }, { commandId: 'synthetic-larder-47-adopt' }), adopted)
  const current = await h.state(); assert.equal(current.workOrders.find(w => w.id === urgent.id).priority, 20)
  assert.deepEqual(current.salesOrders, snapshot.salesOrders); assert.deepEqual(current.movements, snapshot.movements); assert.deepEqual(current.reservations, snapshot.reservations)
  const plan = await finite(h, asOf, 2)
  assert.deepEqual(plan.operations, fresh.context.capacity.after.operations)
  assert.ok([...minuteOccupancy(plan.operations).values()].every(n => n <= 1))
  const conflict = await planner.run('proposal.prepare', { ...payload, plan: { ...payload.plan, changes: [{ workOrderId: urgent.id, plannedStart: '2026-12-01', priority: 30 }] } })
  assert.ok(conflict.context.capacity.conflicts.length > 0)
  await other.run('proposal.approve', { proposalId: conflict.id, version: conflict.version }, { error: 'CAPACITY' })
  assert.equal((await h.state()).workOrders.find(w => w.id === urgent.id).priority, 20)
  const nativePreview = await planner.run('proposal.prepare', payload)
  assert.equal((await h.request('/auth/operator/status', { method: 'POST', body: { operatorId: scheduledPerson.id, status: 'inactive' } })).status, 200)
  await other.run('proposal.approve', { proposalId: nativePreview.id, version: nativePreview.version }, { error: 'STALE' })
  assert.equal((await h.state()).workOrders.find(w => w.id === urgent.id).priority, 20)
  const archive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  assert.equal((await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  const saved = (await (await target.request('/api/larder/archive')).json()).records.proposals.find(p => p.id === fresh.id)
  assert.deepEqual(saved.context.capacity, fresh.context.capacity); assert.equal(saved.status, 'approved')
}]

const checkQualifiedAlternateComparisonKeepsPinnedInstructionsSetup = ['Qualified alternate comparison keeps pinned instructions, setup transitions, tools, labor, delivery and USD estimates through approval and restore', async t => {
  const h = await installation({ now: scheduleNow }); t.after(() => h.close()); const w = await workshop(h), owner = (await h.state()).actor
  const planner = await h.person('synthetic-larder-601@example.test', 'planner'), agent = await h.person('synthetic-larder-602@example.test', 'agent')
  await h.command('capacity.labor', capacityCalendar('Alternate operator', { operatorIds: [owner.id], skills: ['cutting'] }))
  const machines = []
  for (const [name, minutes, cleanupMinutes] of [['Primary', 0, 0], ['Alternate A', 10, 5], ['Alternate B', 40, 10]]) {
    let m = await h.command('capacity.machine', capacityCalendar(name))
    m = await planner.run('capacity.sequence', { id: m.id, version: m.version, tools: ['Fixture'], initialFamily: 'steel', changeovers: [{ from:'steel',to:'wood',minutes,cleanupMinutes }], planningHourlyCost: '60', overtimeHourlyCost: '90', outsourceCost:'150',outsourceDays:3, reason:'synthetic-larder-603 qualified tooling and public service tariffs' }); machines.push(m)
  }
  await h.command('bom.revise', { itemId:w.board.id,components:[{itemId:w.timber.id,quantity:'1'}],routing:[{name:'Qualified cutting',workCentre:'Primary',eligibleCentres:['Primary','Alternate A','Alternate B'],requiredTools:['Fixture'],setupFamily:'wood',setupMinutes:5,runMinutes:20,requiredSkills:['cutting'],instructions:'Retain fixture torque and inspection.',drawings:[evidence('synthetic-larder-604 pinned drawing')]}] })
  let order = await h.command('so.quote', { customerId: w.customer.id, promiseDate: '2026-11-26', lines: [{ itemId: w.board.id, quantity: '5', unitPrice: '89' }] })
  order = await h.command('so.confirm', { orderId: order.id, version: order.version, reserve: false })
  let job = await h.command('plan.draft',{itemId:w.board.id,reason:'synthetic-larder-605 alternate need'})
  job = await h.command('wo.release',{workOrderId:job.id,version:job.version})
  const original = await h.command('proposal.prepare',{kind:'reschedule',summary:'synthetic-larder-1415 original primary assignment',evidence:['synthetic-larder-1416'],plan:{changes:[{workOrderId:job.id,plannedStart:'2026-11-25',priority:1,scheduleChoices:{1:'Primary'}}],capacity:{asOf:'2026-11-25T00:00:00Z',days:7}}})
  await h.command('proposal.approve',{proposalId:original.id,version:original.version})
  await h.command('maintenance.create',{workCentre:'Primary',kind:'preventive',startsAt:'2026-11-24T00:00:00Z',expectedReturnAt:'2026-11-28T00:00:00Z',repairOwner:'Olive',note:'synthetic-larder-606 primary unavailable'})
  const baseline = await finite(h), selected = name => ({kind:'reschedule',summary:'synthetic-larder-607 compare alternate '+name,evidence:['synthetic-larder-608 technical review'],plan:{changes:[{workOrderId:job.id,plannedStart:'2026-11-25',priority:1,scheduleChoices:{1:name}}],capacity:{asOf:'2026-11-25T00:00:00Z',days:7}}})
  const a = await planner.run('proposal.prepare',selected('Alternate A')), b = await planner.run('proposal.prepare',selected('Alternate B'))
  const oa = a.context.capacity.after.operations.find(o=>o.workOrderId===job.id), ob = b.context.capacity.after.operations.find(o=>o.workOrderId===job.id)
  assert.deepEqual([oa.machine,oa.setupMinutes,oa.changeoverMinutes,oa.cleanupMinutes,oa.occupiedMinutes,oa.planningCost],['Alternate A',5,10,5,40,'40'])
  assert.deepEqual([ob.machine,ob.changeoverMinutes,ob.cleanupMinutes,ob.occupiedMinutes,ob.planningCost],['Alternate B',40,10,75,'75'])
  assert.equal(oa.operatorId,owner.id);assert.ok(oa.endsAt<ob.endsAt);assert.deepEqual(oa.requiredTools,['Fixture'])
  assert.equal(baseline.jobs.find(j => j.workOrderId === job.id).unscheduled, true)
  assert.equal(b.context.capacity.changedPromiseCount, 0)
  assert.equal(b.context.capacity.after.jobs.find(j => j.workOrderId === job.id).late, false)
  assert.deepEqual(b.context.capacity.promiseEffects.find(p => p.orderId === order.id).workOrderIds, [job.id])
  assert.ok(ob.endsAt < order.promiseDate + 'T23:59:59.999Z')
  assert.deepEqual(oa.comparisons.map(c=>c.cost),['40','60','150']);assert.equal(oa.comparisons[2].leadDays,3)
  assert.deepEqual((await h.state()).workOrders.find(x=>x.id===job.id).routing,job.routing)
  await h.command('proposal.approve',{proposalId:a.id,version:a.version},{error:'STALE'})
  await agent.run('proposal.approve',{proposalId:b.id,version:b.version},{error:'FORBIDDEN'})
  await planner.run('proposal.approve',{proposalId:b.id,version:b.version},{error:'FORBIDDEN'})
  const before = await h.state(), approved = await h.command('proposal.approve',{proposalId:b.id,version:b.version},{commandId:'synthetic-larder-609-approval'})
  assert.equal(approved.status,'approved');assert.deepEqual(await h.command('proposal.approve',{proposalId:b.id,version:b.version},{commandId:'synthetic-larder-609-approval'}),approved)
  const after = await h.state();assert.equal(after.workOrders.find(x=>x.id===job.id).scheduleChoices[1],'Alternate B')
  assert.equal(after.salesOrders.find(o => o.id === order.id).promiseDate, order.promiseDate)
  for(const k of ['movements','reservations','salesOrders']) assert.deepEqual(after[k],before[k])
  assert.deepEqual((await finite(h)).operations,b.context.capacity.after.operations)
  await planner.run('proposal.prepare',selected('Unqualified'),{error:'WORK_CENTER'})
  let bad = machines[2];bad=await h.command('capacity.sequence',{id:bad.id,version:bad.version,tools:[],initialFamily:'steel',changeovers:[],planningHourlyCost:'60',reason:'synthetic-larder-610 remove qualified fixture'})
  const impossible=await planner.run('proposal.prepare',selected('Alternate B'));assert.equal(impossible.context.capacity.conflicts.length,1)
  await h.command('proposal.approve',{proposalId:impossible.id,version:impossible.version},{error:'CAPACITY'})
  let executing=(await h.state()).workOrders.find(x=>x.id===job.id)
  executing=await h.command('wo.operation.assign',{workOrderId:job.id,version:executing.version,sequence:1,operatorId:owner.id})
  await h.command('wo.operation.start',{workOrderId:job.id,version:executing.version,sequence:1,workCentre:'Alternate B',station:'synthetic-larder-619 tablet',reason:'synthetic-larder-620 exact approved alternate'},{error:'ACKNOWLEDGMENT'})
  executing=await h.command('wo.operation.acknowledge',{workOrderId:job.id,version:executing.version,sequence:1,bomId:executing.bomId})
  const start={workOrderId:job.id,version:executing.version,sequence:1,station:'synthetic-larder-619 tablet',reason:'synthetic-larder-620 exact approved alternate'}
  await h.command('wo.operation.start',{...start,workCentre:'Alternate A'},{error:'WORK_CENTER'})
  await h.command('wo.operation.start',{...start,workCentre:'Alternate B'},{error:'TOOLING'})
  await h.command('capacity.sequence',{id:bad.id,version:bad.version,tools:['Fixture'],initialFamily:'steel',changeovers:[{from:'steel',to:'wood',minutes:40,cleanupMinutes:10}],planningHourlyCost:'60',reason:'synthetic-larder-621 restore qualified fixture'})
  executing=await h.command('wo.operation.start',{...start,workCentre:'Alternate B'});assert.equal(executing.operationStates[0].workCentre,'Alternate B')
  const archive=await(await h.request('/api/larder/archive')).json(), target=await installation();t.after(()=>target.close())
  assert.equal((await target.request('/api/larder/archive/restore',{method:'POST',body:archive})).status,200)
  const saved=await(await target.request('/api/larder/archive')).json()
  assert.deepEqual(saved.records.workOrders.find(x=>x.id===job.id).routing,job.routing)
  assert.deepEqual(saved.records.proposals.find(x=>x.id===b.id).context.capacity,b.context.capacity)
  assert.deepEqual(saved.records.machineCalendars,archive.records.machineCalendars)
  assert.match(await(await h.request('/api/larder/archive.csv')).text(),/sequenceHistory/)
}]

journey("CAP-004 CAP-005 finite scheduling and qualified alternatives", [
  checkFiniteMultistepPlanExposesCriticalPathLoad,
  checkFiniteReschedulePreviewsDisplacementUnchangedPromisesRequires,
  checkQualifiedAlternateComparisonKeepsPinnedInstructionsSetup,
])

const checkEventRecoveryPersistsOnceAfterRestartPreserves = ['Event recovery persists once after restart, preserves frozen and manual work, exposes displacement and refuses automatic or external authority', async t=>{
  const h=await installation({now:scheduleNow});t.after(()=>h.close());const w=await workshop(h), owner=(await h.state()).actor
  const future='2026-11-25T00:00:00Z'
  await h.command('capacity.machine',capacityCalendar('Bench'))
  await h.command('capacity.labor',capacityCalendar('Recovery operator',{operatorIds:[owner.id],skills:[]}))
  await h.command('bom.revise',{itemId:w.board.id,components:[{itemId:w.timber.id,quantity:'1'}],routing:[{name:'Recovery cut',workCentre:'Bench',minutes:120},{name:'Dependent finish',workCentre:'Bench',minutes:30,queueMinutes:15}]})
  const jobs=[]
  for(let i=0;i<3;i++){let j=await h.command('wo.draft',{itemId:w.board.id,quantity:'1',requiredBy:'2026-11-26',reason:'synthetic-larder-701 recovery job'});j=await h.command('wo.release',{workOrderId:j.id,version:j.version});jobs.push(j)}
  const baseline=await finite(h,future,14), first=baseline.operations[0], locked=baseline.operations.find(o=>o.workOrderId===jobs[1].id&&o.sequence===1)
  const policy=await h.command('schedule.protect',{asOf:future,days:14,freezeUntil:first.endsAt,manualLocks:[{workOrderId:locked.workOrderId,sequence:locked.sequence}],automatic:false,reason:'synthetic-larder-702 freeze and manual lock'})
  assert.equal(policy.protectedOperations.length,2)
  await h.command('schedule.protect',{version:policy.version,asOf:future,days:14,freezeUntil:first.endsAt,manualLocks:[],automatic:true,reason:'synthetic-larder-703 forbidden auto'},{error:'POLICY'})
  let active=jobs[2]
  active=await h.command('wo.operation.assign',{workOrderId:active.id,version:active.version,sequence:1,operatorId:owner.id})
  active=await h.command('wo.operation.start',{workOrderId:active.id,version:active.version,sequence:1,workCentre:'Bench',station:'synthetic-larder-704 tablet',reason:'synthetic-larder-705 start'})
  const paused=await h.send('wo.operation.pause',{workOrderId:active.id,version:active.version,sequence:1,reason:'breakdown',note:'synthetic-larder-706 stopped spindle',escalationOwnerId:owner.id,anticipatedResumeAt:'2026-11-26T12:00:00Z'})
  assert.equal(paused.body.ok,true)
  const once=(await h.state()).schedulePlans.filter(p=>p.event?.commandId===paused.commandId);assert.equal(once.length,1)
  const reflow=once[0];assert.equal(reflow.kind,'reflow');assert.equal(reflow.changedPromiseCount,0);assert.equal(reflow.protectionConflicts.length,0)
  for(const pin of policy.protectedOperations)assert.deepEqual(reflow.after.operations.find(o=>o.key===pin.key).intervals,pin.intervals)
  assert.ok(reflow.effects.some(e=>e.workOrderId===active.id&&e.before!==e.after),'paused job and dependent finish are displaced')
  assert.ok(reflow.after.operations.find(o=>o.workOrderId===active.id&&o.sequence===2).startsAt>=reflow.after.operations.find(o=>o.workOrderId===active.id&&o.sequence===1).endsAt)
  await h.restart();assert.deepEqual((await h.state()).schedulePlans.filter(p=>p.event?.commandId===paused.commandId),once)
  await h.command('wo.operation.pause',{workOrderId:active.id,version:active.version,sequence:1,reason:'breakdown',note:'synthetic-larder-706 stopped spindle',escalationOwnerId:owner.id,anticipatedResumeAt:'2026-11-26T12:00:00Z'},{commandId:paused.commandId})
  assert.equal((await h.state()).schedulePlans.filter(p=>p.event?.commandId===paused.commandId).length,1)
  const before=await h.state()
  await h.command('schedule.adopt',{planId:reflow.id,version:reflow.version,promises:[{date:'2026-12-01'}],reason:'synthetic-larder-707 unapproved customer change'},{error:'AUTHORITY'})
  const agent=await h.person('synthetic-larder-708@example.test','agent'),planner=await h.person('synthetic-larder-709@example.test','planner')
  await agent.run('schedule.adopt',{planId:reflow.id,version:reflow.version,reason:'denied'},{error:'FORBIDDEN'})
  await agent.run('schedule.reject',{planId:reflow.id,version:reflow.version,reason:'denied'},{error:'FORBIDDEN'})
  const after=await h.state();for(const k of ['salesOrders','movements','reservations','scheduleBookings'])assert.deepEqual(after[k],before[k])
  const second=await h.person('synthetic-larder-715@example.test','planner')
  let protect=(await h.state()).schedulePolicies[0]
  protect=await planner.run('schedule.protect',{version:protect.version,asOf:future,days:14,freezeUntil:first.endsAt,manualLocks:[{workOrderId:locked.workOrderId,sequence:locked.sequence}],reason:'synthetic-larder-716 planner retains protections'})
  const rank=await h.send('order.rank',{kind:'work',orderId:jobs[0].id,version:jobs[0].version,rank:1,reason:'synthetic-larder-717 priority event'},{as:planner.cookie})
  assert.equal(rank.body.ok,true)
  const ranked=(await h.state()).schedulePlans.find(p=>p.event?.commandId===rank.commandId)
  assert.equal(ranked.preparedBy,planner.id)
  const pending=(await h.state()).scheduleBookings
  for(const type of ['schedule.adopt','schedule.reject'])await planner.run(type,{planId:ranked.id,version:ranked.version,reason:'synthetic-larder-718 self review refused'},{error:'FORBIDDEN'})
  assert.deepEqual((await h.state()).scheduleBookings,pending)
  assert.equal((await second.run('schedule.adopt',{planId:ranked.id,version:ranked.version,reason:'synthetic-larder-719 independent planner'})).status,'adopted')
  const running=(await h.state()).workOrders.find(w=>w.id===active.id),progress=await h.send('wo.operation.progress',{workOrderId:running.id,version:running.version,sequence:1,completedQuantity:'0.5',remainingMinutes:60,note:'synthetic-larder-720 measured remaining work',reason:'synthetic-larder-721 supervisor report'})
  assert.equal(progress.body.ok,true)
  const progressed=(await h.state()).schedulePlans.filter(p=>p.event?.commandId===progress.commandId);assert.equal(progressed.length,1);assert.equal(progressed[0].event.type,'wo.operation.progress');assert.ok(progressed[0].effects.length)
  const raw=await h.command('item.save',{sku:'synthetic-larder-710',name:'ETA-critical input',kind:'buy',baseUnit:'each'})
  const made=await h.command('item.save',{sku:'synthetic-larder-711',name:'ETA-critical work',kind:'make',baseUnit:'each'})
  await h.command('bom.revise',{itemId:made.id,components:[{itemId:raw.id,quantity:'1'}],routing:[{name:'ETA cut',workCentre:'Bench',minutes:30},{name:'Buffered successor',workCentre:'Bench',minutes:15,queueMinutes:30}]})
  let delayed=await h.command('wo.draft',{itemId:made.id,quantity:'1',requiredBy:'2026-11-26',plannedStart:'2026-11-26',reason:'synthetic-larder-712 ETA critical work'});delayed=await h.command('wo.release',{workOrderId:delayed.id,version:delayed.version})
  let po=await h.command('po.draft',{supplierId:w.supplier.id,expectedDate:'2026-11-25',reason:'synthetic-larder-713 sole input source',lines:[{itemId:raw.id,quantity:'1',unitPrice:'1'}]});po=await h.command('po.approve',{poId:po.id,version:po.version})
  const slip=await h.send('po.revise',{poId:po.id,version:po.version,expectedDate:'2026-11-28',note:'synthetic-larder-714 actual ETA slip'});assert.equal(slip.body.ok,true)
  const material=(await h.state()).schedulePlans.find(p=>p.event?.commandId===slip.commandId)
  const cut=material.after.operations.find(o=>o.workOrderId===delayed.id&&o.sequence===1),next=material.after.operations.find(o=>o.workOrderId===delayed.id&&o.sequence===2)
  assert.ok(Date.parse(cut.startsAt)>=Date.parse('2026-11-28T00:00:00Z'));assert.ok(Date.parse(next.startsAt)>=Date.parse(cut.endsAt)+30*60000)
  assert.equal(material.materialEffects.find(e=>e.workOrderId===delayed.id).supplies[0].documentId,po.id)
  assert.ok(material.effects.some(e=>e.workOrderId===delayed.id&&e.before!==e.after))
  const archive=await(await h.request('/api/larder/archive')).json(),target=await installation();t.after(()=>target.close())
  assert.equal((await target.request('/api/larder/archive/restore',{method:'POST',body:archive})).status,200)
  const saved=await(await target.request('/api/larder/archive')).json();assert.deepEqual(saved.records.schedulePlans,archive.records.schedulePlans);assert.deepEqual(saved.records.schedulePolicies,archive.records.schedulePolicies)
}]

const checkIsolatedOutageScenariosProtectThisWeekManual = ['Isolated outage scenarios protect this week and manual locks, atomically book next week and reject an ETA-stale adoption without a partial schedule', async t=>{
  const uncoveredCase=await installation({now:'2026-10-25T12:00:00.000Z'});t.after(()=>uncoveredCase.close())
  const uncoveredShop=await workshop(uncoveredCase),uncoveredOwner=(await uncoveredCase.state()).actor
  const missingInput=await uncoveredCase.command('item.save',{sku:'synthetic-larder-814-missing',name:'Uncovered input',kind:'buy',baseUnit:'each'})
  await uncoveredCase.command('bom.revise',{itemId:uncoveredShop.board.id,components:[{itemId:missingInput.id,quantity:'1'}],routing:[{name:'Awaiting input',workCentre:'Bench',minutes:60}]})
  await uncoveredCase.command('capacity.machine',capacityCalendar('Bench'))
  await uncoveredCase.command('capacity.labor',capacityCalendar('Material-aware protection',{operatorIds:[uncoveredOwner.id],skills:[]}))
  let unsupported=await uncoveredCase.command('wo.draft',{itemId:uncoveredShop.board.id,quantity:'1',requiredBy:'2026-11-26',reason:'Uncovered material is not a feasible frozen interval'})
  unsupported=await uncoveredCase.command('wo.release',{workOrderId:unsupported.id,version:unsupported.version})
  assert.ok((await finite(uncoveredCase,'2026-11-25T00:00:00Z',14)).operations.some(o=>o.workOrderId===unsupported.id),'raw machine capacity alone is insufficient evidence')
  const materialFence=await uncoveredCase.command('schedule.protect',{asOf:'2026-11-25T00:00:00Z',days:14,freezeUntil:'2026-12-01T00:00:00Z',manualLocks:[],reason:'Protect only material-feasible work'})
  assert.equal(materialFence.protectedOperations.length,0)
  const materialReview=await uncoveredCase.command('schedule.scenario',{asOf:'2026-11-25T00:00:00Z',days:14,name:'Material-aware fence',reason:'Retain the explicit material conflict without a phantom frozen interval'})
  assert.equal(materialReview.protectionConflicts.length,0)
  assert.ok(materialReview.after.unscheduled.some(o=>o.workOrderId===unsupported.id&&o.reason.includes('material allocation')))
  const h=await installation({now:scheduleNow});t.after(()=>h.close());const w=await workshop(h),owner=(await h.state()).actor
  await h.command('capacity.machine',capacityCalendar('Bench'))
  await h.command('capacity.machine',capacityCalendar('Finish'))
  await h.command('capacity.labor',capacityCalendar('Scenario operator',{operatorIds:[owner.id],skills:[]}))
  const machine=(await h.state()).machineCalendars.find(m=>m.name==='Bench')
  const jobs=[]
  for(const [i,center,start] of [[0,'Bench','2026-11-25'],[1,'Finish','2026-12-02'],[2,'Bench','2026-12-02']]) {
    const item=await h.command('item.save',{sku:`synthetic-larder-801-${i}`,name:'Scenario part '+i,kind:'make',baseUnit:'each'})
    await h.command('bom.revise',{itemId:item.id,components:[{itemId:w.timber.id,quantity:'1'}],routing:[{name:'Scenario cut',workCentre:center,minutes:60}]})
    let j=await h.command('wo.draft',{itemId:item.id,quantity:'1',requiredBy:'2026-12-06',plannedStart:start,reason:'synthetic-larder-802 next week'});j=await h.command('wo.release',{workOrderId:j.id,version:j.version});jobs.push(j)
  }
  await h.command('schedule.protect',{asOf:'2026-11-25T00:00:00Z',days:14,freezeUntil:'2026-12-01T00:00:00Z',manualLocks:[{workOrderId:jobs[1].id,sequence:1}],reason:'synthetic-larder-803 protect this week and override'})
  const manager=await h.person('synthetic-larder-840@example.test','manager'),planner=await h.person('synthetic-larder-841@example.test','planner'),production=await h.person('synthetic-larder-842@example.test','production')
  const before=await h.state(), args=(name,end)=>({asOf:'2026-11-25T00:00:00Z',days:14,name,reason:'synthetic-larder-804 isolated outage',outages:[{machineId:machine.id,startsAt:'2026-12-02T00:00:00Z',endsAt:end}]})
  const a=await manager.run('schedule.scenario',args('One day outage','2026-12-03T00:00:00Z')), b=await h.command('schedule.scenario',args('Two day outage','2026-12-04T00:00:00Z'))
  const finish=(p,id)=>p.after.jobs.find(j=>j.workOrderId===id).endsAt
  assert.ok(finish(a,jobs[2].id)<finish(b,jobs[2].id));assert.equal(a.protectionConflicts.length,0)
  const compared=await h.state();for(const k of ['workOrders','machineCalendars','salesOrders','movements','reservations','scheduleBookings'])assert.deepEqual(compared[k],before[k],k)
  for(const p of [a,b])for(const pin of before.schedulePolicies[0].protectedOperations)assert.deepEqual(p.after.operations.find(o=>o.key===pin.key),pin)
  for(const type of ['schedule.adopt','schedule.reject'])await manager.run(type,{planId:a.id,version:a.version,reason:'synthetic-larder-843 preparer refused'},{error:'FORBIDDEN'})
  assert.deepEqual((await h.state()).scheduleBookings,before.scheduleBookings)
  const adopted=await production.run('schedule.adopt',{planId:a.id,version:a.version,reason:'synthetic-larder-805 reviewed one day outage'},{commandId:'synthetic-larder-806-adopt'})
  assert.equal(adopted.status,'adopted');assert.deepEqual(await production.run('schedule.adopt',{planId:a.id,version:a.version,reason:'synthetic-larder-805 reviewed one day outage'},{commandId:'synthetic-larder-806-adopt'}),adopted)
  let s=await h.state();assert.equal(s.scheduleBookings.filter(b=>b.status==='active').length,1);assert.deepEqual((await finite(h,'2026-11-25T00:00:00Z',14)).operations,a.after.operations)
  assert.ok([...minuteOccupancy(a.after.operations).values()].every(n=>n<=1))
  const stale=await h.command('schedule.scenario',args('ETA stale','2026-12-04T00:00:00Z'))
  let po=await h.command('po.draft',{supplierId:w.supplier.id,expectedDate:'2026-11-26',reason:'synthetic-larder-807 ETA input',lines:[{itemId:w.timber.id,quantity:'1',unitPrice:'9.5'}]})
  po=await h.command('po.approve',{poId:po.id,version:po.version});await h.command('po.revise',{poId:po.id,version:po.version,expectedDate:'2026-11-27',note:'synthetic-larder-808 supplier ETA slip'})
  const unchanged=await h.state();await h.command('schedule.adopt',{planId:stale.id,version:stale.version,reason:'synthetic-larder-809 stale refusal'},{error:'STALE'})
  assert.deepEqual((await h.state()).scheduleBookings,unchanged.scheduleBookings);assert.deepEqual((await h.state()).workOrders,unchanged.workOrders)
  const conflict=await h.command('schedule.scenario',{...args('Frozen conflict','2026-12-04T00:00:00Z'),outages:[{machineId:machine.id,startsAt:'2026-11-25T00:00:00Z',endsAt:'2026-11-26T00:00:00Z'}]})
  assert.ok(conflict.protectionConflicts.length);await h.command('schedule.adopt',{planId:conflict.id,version:conflict.version,reason:'synthetic-larder-810 cannot displace frozen work'},{error:'CAPACITY'})
  const assumptionsBefore=await h.state(), extra=await h.command('schedule.scenario',{asOf:'2026-11-25T00:00:00Z',days:14,name:'Additional draft demand',reason:'synthetic-larder-823 new demand',extraWork:[{itemId:jobs[2].itemId,quantity:'1',requiredBy:'2026-12-06',plannedStart:'2026-12-04',reason:'synthetic-larder-824 extra work'}]})
  assert.equal(extra.extraWork.length,1);assert.equal((await h.state()).workOrders.length,assumptionsBefore.workOrders.length)
  const extraAdopted=await h.command('schedule.adopt',{planId:extra.id,version:extra.version,reason:'synthetic-larder-825 explicit draft demand adoption'})
  assert.equal(extraAdopted.status,'adopted');assert.equal((await h.state()).workOrders.find(w=>w.id===extra.extraWork[0].id).status,'draft')
  const inventoryBefore=await h.state(),inventory=await h.command('schedule.scenario',{asOf:'2026-11-25T00:00:00Z',days:14,name:'Unavailable free inventory',reason:'synthetic-larder-826 stock risk',inventoryUnavailable:[{itemId:w.timber.id,locationId:w.loc.id,quantity:'1',reason:'synthetic-larder-827 physical assumption'}]})
  assert.equal(inventory.inventoryUnavailable.length,1);assert.deepEqual((await h.state()).movements,inventoryBefore.movements)
  await h.command('schedule.adopt',{planId:inventory.id,version:inventory.version,reason:'synthetic-larder-828 no stock authority'},{error:'POLICY'})
  const terms=await h.command('supplier.terms',{partyId:w.supplier.id,itemId:w.timber.id,partyCode:'synthetic-larder-829',packQuantity:'2',moq:'2',leadDays:1,leadDaysMax:2,weekdays:[0,1,2,3,4,5,6],currency:'USD',price:'9.5',breaks:[],rateOn:scheduleNow.slice(0,10),rateSource:'synthetic-larder-830 local quote',paymentTerms:'Net 30',freightTerms:'Delivered'})
  const supplierBefore=await h.state(),supplier=await h.command('schedule.scenario',{asOf:'2026-11-25T00:00:00Z',days:14,name:'Alternate supplier',reason:'synthetic-larder-831 supply comparison',alternateSuppliers:[{partyItemId:terms.id,quantity:'1',requiredBy:'2026-12-05'}]})
  assert.deepEqual([supplier.alternateSuppliers[0].quantity,supplier.alternateSuppliers[0].exposure],['2','19']);assert.deepEqual((await h.state()).purchaseOrders,supplierBefore.purchaseOrders)
  await h.command('schedule.adopt',{planId:supplier.id,version:supplier.version,reason:'synthetic-larder-832 no implicit spend'},{error:'POLICY'})
  const currentMachine=(await h.state()).machineCalendars.find(m=>m.id===machine.id)
  await h.command('capacity.machine',{...currentMachine,timeZone:'UTC',shifts:[{weekdays:[1,2,3,4,5],start:0,end:1440,breaks:[]}],reason:'synthetic-larder-836 normal weekday calendar'})
  const weekendDemand=[{itemId:jobs[2].itemId,quantity:'1',requiredBy:'2026-12-06',plannedStart:'2026-12-05',reason:'synthetic-larder-837 weekend demand'}]
  const withoutOvertime=await h.command('schedule.scenario',{asOf:'2026-11-25T00:00:00Z',days:14,name:'Weekend without overtime',reason:'synthetic-larder-838 baseline',extraWork:weekendDemand})
  assert.ok(Date.parse(withoutOvertime.after.operations.find(o=>o.workOrderId===withoutOvertime.extraWork[0].id).startsAt)>=Date.parse('2026-12-07T00:00:00Z'))
  const overtimeBefore=await h.state(),overtime=await h.command('schedule.scenario',{asOf:'2026-11-25T00:00:00Z',days:14,name:'Bounded overtime',reason:'synthetic-larder-833 explicit calendar window',extraWork:weekendDemand,overtime:[{kind:'machine',id:machine.id,startsAt:'2026-12-05T01:00:00Z',endsAt:'2026-12-05T02:00:00Z',reason:'synthetic-larder-834 no payroll action'}]})
  assert.deepEqual((await h.state()).machineCalendars,overtimeBefore.machineCalendars)
  assert.equal(overtime.after.operations.find(o=>o.workOrderId===overtime.extraWork[0].id).startsAt,'2026-12-05T01:00:00.000Z')
  await planner.run('schedule.adopt',{planId:overtime.id,version:overtime.version,reason:'synthetic-larder-835 authorize one bounded internal window'})
  const calendar=(await h.state()).machineCalendars.find(m=>m.id===machine.id);assert.equal(calendar.overtimeWindows.length,1);assert.equal(calendar.overtimeWindows[0].planId,overtime.id)
  const labor=(await h.state()).laborCalendars[0]
  const laborPlan=await manager.run('schedule.scenario',{asOf:'2026-11-25T00:00:00Z',days:14,name:'Labor overtime authority',reason:'synthetic-larder-844 labor window',overtime:[{kind:'labor',id:labor.id,startsAt:'2026-12-05T03:00:00Z',endsAt:'2026-12-05T04:00:00Z',reason:'synthetic-larder-845 supervisor approval'}]})
  const laborBefore=await h.state()
  for(const reviewer of [planner,production])await reviewer.run('schedule.adopt',{planId:laborPlan.id,version:laborPlan.version,reason:'synthetic-larder-846 no labor authority'},{error:'FORBIDDEN'})
  const laborAfter=await h.state();for(const k of ['laborCalendars','scheduleBookings','workOrders'])assert.deepEqual(laborAfter[k],laborBefore[k])
  await h.command('schedule.adopt',{planId:laborPlan.id,version:laborPlan.version,reason:'synthetic-larder-847 owner labor approval'})
  assert.equal((await h.state()).laborCalendars[0].overtimeWindows[0].planId,laborPlan.id)
  const decline=await manager.run('schedule.scenario',args('Independent decline','2026-12-04T00:00:00Z'))
  assert.equal((await planner.run('schedule.reject',{planId:decline.id,version:decline.version,reason:'synthetic-larder-848 retain baseline'})).status,'rejected')
  const live=await manager.run('schedule.scenario',args('Live people changed','2026-12-04T00:00:00Z')),liveBefore=(await h.state()).scheduleBookings
  assert.equal((await h.request('/auth/operator/status',{method:'POST',body:{operatorId:production.id,status:'inactive'}})).status,200)
  await h.command('schedule.adopt',{planId:live.id,version:live.version,reason:'synthetic-larder-849 people changed'},{error:'STALE'})
  assert.deepEqual((await h.state()).scheduleBookings,liveBefore)
  const archive=await(await h.request('/api/larder/archive')).json(),target=await installation();t.after(()=>target.close())
  assert.equal((await target.request('/api/larder/archive/restore',{method:'POST',body:archive})).status,200)
  const saved=await(await target.request('/api/larder/archive')).json();for(const k of ['schedulePlans','schedulePolicies','scheduleBookings'])assert.deepEqual(saved.records[k],archive.records[k]);assert.match(await(await h.request('/api/larder/archive.csv')).text(),/scheduleBookings/)
}]

test('Replenishment revises MOQ and uncertain lead bounds, explains dated coverage and USD cash, approves selected suggestions and retains rejected reasons',async t=>{
  const h=await installation();t.after(()=>h.close());const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10)
  const planner=await h.person('synthetic-larder-901@example.test','planner'),buyer=await h.person('synthetic-larder-902@example.test','buyer'),agent=await h.person('synthetic-larder-903@example.test','agent')
  const loc=await h.command('location.save',{name:'synthetic-larder-904 supply bin'})
  const items=[]
  for(let i=0;i<2;i++)items.push(await h.command('item.save',{sku:`synthetic-larder-905-${i}`,name:'Replenishment alloy '+i,kind:'buy',baseUnit:'each',catalogLocations:i?[{locationId:loc.id,safetyStock:'2',minStock:'2',reorderPoint:'2'}]:[]}))
  const vendors=[];for(let i=0;i<2;i++)vendors.push(await h.command('party.save',{name:`synthetic-larder-906-${i}`,kind:'supplier'}))
  const customer=await h.command('party.save',{name:'synthetic-larder-907 customer',kind:'customer'})
  await h.command('opening.record',{locationId:loc.id,countedOn:day(0),valuationBasis:'supplier-invoice',countedBy:'Owner',evidence:evidence('synthetic-larder-919 one historical unit'),lines:[{itemId:items[0].id,quantity:'1',unitCost:'2'}]})
  let historical=await h.command('so.quote',{customerId:customer.id,promiseDate:day(0),lines:[{itemId:items[0].id,quantity:'1',unitPrice:'9'}]});historical=await h.command('so.confirm',{orderId:historical.id,version:historical.version})
  let shipped=await h.command('shipment.pick',{orderId:historical.id,lines:[{lineId:historical.lines[0].id,locationId:loc.id,quantity:'1'}]});shipped=await h.command('shipment.pack',{shipmentId:shipped.id,version:shipped.version,packages:1});shipped=await h.command('shipment.ship',{shipmentId:shipped.id,version:shipped.version,carrier:'Recorded collection'})
  let order=await h.command('so.quote',{customerId:customer.id,promiseDate:day(10),lines:items.map(i=>({itemId:i.id,quantity:'7',unitPrice:'9'}))});order=await h.command('so.confirm',{orderId:order.id,version:order.version,reserve:false})
  const base={partyCode:'synthetic-larder-908',packQuantity:'6',moq:'6',leadDays:1,leadDaysMax:2,weekdays:[0,1,2,3,4,5,6],closedDates:[day(1)],currency:'CAD',usdRate:'0.75',rateOn:day(0),rateSource:'synthetic-larder-909 recorded quote',price:'2',breaks:[{quantity:'12',price:'1.6'}],paymentTerms:'Net 30',freightTerms:'Delivered'}
  let terms=await h.command('supplier.terms',{...base,partyId:vendors[0].id,itemId:items[0].id})
  await h.command('supplier.terms',{...base,partyId:vendors[1].id,itemId:items[0].id,partyCode:'synthetic-larder-910',leadDaysMax:15})
  await h.command('supplier.terms',{...base,partyId:vendors[0].id,itemId:items[1].id,partyCode:'synthetic-larder-911'})
  await h.command('supplier.terms',{...base,partyId:vendors[0].id,itemId:items[0].id,id:terms.id,version:terms.version,leadDaysMax:0},{error:'INPUT'})
  const monday=new Date(day(14)+'T00:00Z');monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7)
  await h.command('forecast.import',{stateVersion:(await h.state()).version,file:{name:'synthetic-larder-912.csv',content:`sku,week,quantity,seasonality\n${items[0].sku},${monday.toISOString().slice(0,10)},3,1`},reason:'synthetic-larder-913 forecast confidence review'})
  const preview=()=>planner.run('replenishment.preview',{itemIds:items.map(i=>i.id),horizonDays:60,historyDays:90,confidence:75,confidenceBasis:'synthetic-larder-914 planner assessment; sparse history disclosed',reason:'synthetic-larder-915 restock selected items'})
  const first=await preview();terms=await h.command('supplier.terms',{...base,partyId:vendors[0].id,itemId:items[0].id,id:terms.id,version:terms.version,moq:'18',leadDaysMax:4})
  const decisions=p=>p.rows.map(r=>({itemId:r.itemId,partyItemId:r.itemId===items[0].id?terms.id:null,reason:r.itemId===items[0].id?'synthetic-larder-916 selected conservative supplier':'synthetic-larder-917 defer discretionary reserve'}))
  await buyer.run('replenishment.approve',{planId:first.id,version:first.version,decisions:decisions(first)},{error:'STALE'})
  const plan=await preview(), a=plan.rows.find(r=>r.itemId===items[0].id),b=plan.rows.find(r=>r.itemId===items[1].id),fast=a.quotes.find(q=>q.partyItemId===terms.id),slow=a.quotes.find(q=>q.supplierId===vendors[1].id)
  assert.deepEqual([plan.confidence,fast.quantity,fast.latestDate,fast.price,fast.exposure],[75,'18',day(5),'1.6','21.6'])
  assert.equal(fast.covered,a.shortage);assert.equal(fast.atRisk,'0');assert.equal(fast.robustFeasible,true);assert.equal(slow.robustFeasible,false);assert.ok(Number(slow.atRisk)>0)
  assert.equal(a.forecasts.length,1);assert.equal(a.history.length,1);assert.deepEqual([a.history[0].shipmentId,a.history[0].quantity,a.history[0].netShippedQuantity],[shipped.id,'1','1']);assert.equal(b.history.length,0,'missing demand history stays explicit');assert.equal(b.safetyRequirements.length,1);assert.equal(b.safetyRequirements[0].shortage,'2')
  assert.equal((await h.state()).purchaseOrders.length,0,'review creates no purchase')
  await agent.run('replenishment.approve',{planId:plan.id,version:plan.version,decisions:decisions(plan)},{error:'FORBIDDEN'})
  await planner.run('replenishment.approve',{planId:plan.id,version:plan.version,decisions:decisions(plan)},{error:'FORBIDDEN'})
  await buyer.run('replenishment.approve',{planId:plan.id,version:plan.version,decisions:decisions(plan).slice(0,1)},{error:'INPUT'})
  await buyer.run('replenishment.approve',{planId:plan.id,version:plan.version,decisions:decisions(plan).map(d=>d.itemId===items[0].id?{...d,partyItemId:slow.partyItemId}:d)},{error:'INFEASIBLE_QUOTE'})
  const before=await h.state(),result=await buyer.run('replenishment.approve',{planId:plan.id,version:plan.version,decisions:decisions(plan)},{commandId:'synthetic-larder-918-approval'})
  assert.equal(result.documents.length,1);assert.equal(result.approvedCashExposure,'21.6');assert.equal(result.decisions.find(d=>d.itemId===items[1].id).reason,'synthetic-larder-917 defer discretionary reserve')
  const s=await h.state(),po=s.purchaseOrders.find(p=>p.id===result.documents[0].poId);assert.equal(po.status,'approved');assert.equal(po.expectedDate,day(5));assert.equal(po.lines[0].quantity,'18');assert.deepEqual(po.replenishment.quote,fast)
  assert.deepEqual(s.movements,before.movements);assert.deepEqual(s.reservations,before.reservations);assert.deepEqual(s.salesOrders,before.salesOrders)
  assert.deepEqual(await buyer.run('replenishment.approve',{planId:plan.id,version:plan.version,decisions:decisions(plan)},{commandId:'synthetic-larder-918-approval'}),result)
  await h.restart();assert.deepEqual((await h.state()).replenishmentPlans.find(p=>p.id===result.id),result)
  const a1=await(await h.request('/api/larder/archive')).json(),target=await installation();t.after(()=>target.close());assert.equal((await target.request('/api/larder/archive/restore',{method:'POST',body:a1})).status,200)
  const a2=await(await target.request('/api/larder/archive')).json();assert.deepEqual(a2.records.replenishmentPlans,a1.records.replenishmentPlans);assert.deepEqual(a2.records.purchaseOrders,a1.records.purchaseOrders);assert.match(await(await h.request('/api/larder/archive.csv')).text(),/replenishmentPlans/)
})

const checkBoundedGrantsIndependentlyAuthorizeOneInternalReflow = ['Bounded grants independently authorize one internal reflow, stop at limits or lost authority, and restore inactive without replay',async t=>{
  const h=await installation({now:scheduleNow});t.after(()=>h.close());const w=await workshop(h),owner=(await h.state()).actor
  const planner=await h.person('synthetic-larder-951@example.test','planner'),reviewer=await h.person('synthetic-larder-952@example.test','manager'),agent=await h.person('synthetic-larder-953@example.test','agent')
  const start='2026-11-25T00:00:00Z'
  const machine=await h.command('capacity.machine',capacityCalendar('Grant bench'))
  await h.command('capacity.labor',capacityCalendar('Grant operator',{operatorIds:[owner.id],skills:[]}))
  await h.command('bom.revise',{itemId:w.board.id,components:[{itemId:w.timber.id,quantity:'1'}],routing:[{name:'Grant cut',workCentre:'Grant bench',minutes:120},{name:'Buffered finish',workCentre:'Grant bench',minutes:30,queueMinutes:15}]})
  const jobs=[]
  for(let i=0;i<3;i++){let job=await h.command('wo.draft',{itemId:w.board.id,quantity:'1',requiredBy:'2026-12-05',reason:'synthetic-larder-954 internal work'});job=await h.command('wo.release',{workOrderId:job.id,version:job.version});jobs.push(job)}
  let job=await h.command('wo.operation.assign',{workOrderId:jobs[0].id,version:jobs[0].version,sequence:1,operatorId:owner.id})
  job=await h.command('wo.operation.start',{workOrderId:job.id,version:job.version,sequence:1,workCentre:'Grant bench',station:'synthetic-larder-955 tablet',reason:'synthetic-larder-956 started work'})
  await h.command('order.rank',{kind:'work',orderId:jobs[2].id,version:jobs[2].version,rank:1})
  let protection=await planner.run('schedule.protect',{asOf:start,days:14,freezeUntil:start,manualLocks:[],reason:'synthetic-larder-957 explicit unfrozen window'})
  const args={eventTypes:['progress','breakdown','priority','ETA'],machineIds:[machine.id],workOrderIds:[],maxDelayMinutes:1440,maxDisplacementMinutes:1440,expiresAt:'2026-10-26T12:00:00.000Z',reason:'synthetic-larder-958 bounded grant'}
  for(const missing of ['eventTypes','machineIds','maxDelayMinutes','maxDisplacementMinutes','expiresAt']){const bad={...args};delete bad[missing];await planner.run('schedule.grant.prepare',bad,{error:'INPUT'})}
  let agentGrant=await agent.run('schedule.grant.prepare',args)
  await agent.run('schedule.grant.approve',{grantId:agentGrant.id,version:agentGrant.version,reason:'synthetic-larder-968 agent cannot authorize'},{error:'FORBIDDEN'})
  agentGrant=await h.command('schedule.grant.approve',{grantId:agentGrant.id,version:agentGrant.version,reason:'synthetic-larder-969 human approves agent preparation'})
  await agent.run('schedule.grant.revoke',{grantId:agentGrant.id,version:agentGrant.version,reason:'synthetic-larder-970 preparer withdraws own delegation'})
  let own=await h.command('schedule.grant.prepare',args)
  own=await h.command('schedule.grant.approve',{grantId:own.id,version:own.version,reason:'synthetic-larder-971 explicit owner exception'})
  await h.command('schedule.grant.revoke',{grantId:own.id,version:own.version,reason:'synthetic-larder-972 replace owner delegation'})
  let grant=await planner.run('schedule.grant.prepare',args)
  for(const actor of [planner,agent])await actor.run('schedule.grant.approve',{grantId:grant.id,version:grant.version,reason:'synthetic-larder-959 no self or agent approval'},{error:'FORBIDDEN'})
  grant=await reviewer.run('schedule.grant.approve',{grantId:grant.id,version:grant.version,reason:'synthetic-larder-960 independently bounded'})
  const before=await h.state(),pause={workOrderId:job.id,version:job.version,sequence:1,reason:'breakdown',note:'synthetic-larder-961 stop mid-job',escalationOwnerId:reviewer.id,anticipatedResumeAt:'2026-11-25T04:00:00Z'}
  const stopped=await h.send('wo.operation.pause',pause);assert.equal(stopped.body.ok,true)
  let s=await h.state(),plan=s.schedulePlans.find(p=>p.event?.commandId===stopped.commandId)
  assert.equal(plan.status,'adopted',plan.automation?.reason);assert.equal(plan.autoApplication.grantVersion,grant.version);assert.equal(plan.autoApplication.approverId,reviewer.id)
  assert.ok(plan.effects.some(e=>e.before!==e.after));assert.deepEqual(plan.autoApplication.before,plan.before.operations)
  assert.equal(plan.autoApplication.commandId,stopped.commandId);assert.deepEqual(plan.autoApplication.after,plan.after.operations)
  const old=plan.before.operations.find(o=>o.workOrderId===job.id&&o.sequence===1),active=plan.after.operations.find(o=>o.key===old.key)
  assert.equal(active.machineId,old.machineId);assert.equal(active.operatorId,old.operatorId)
  const successor=plan.after.operations.find(o=>o.workOrderId===job.id&&o.sequence===2);assert.ok(Date.parse(successor.startsAt)>=Date.parse(active.endsAt)+15*60000)
  for(const key of ['salesOrders','purchaseOrders','movements','reservations','machineCalendars','laborCalendars'])assert.deepEqual(s[key],before[key],key)
  assert.ok([...minuteOccupancy(plan.after.operations).values()].every(n=>n<=1))
  const bookings=s.scheduleBookings;await h.restart();await h.command('wo.operation.pause',pause,{commandId:stopped.commandId})
  s=await h.state();assert.deepEqual(s.scheduleBookings,bookings);assert.equal(s.schedulePlans.filter(p=>p.event?.commandId===stopped.commandId).length,1)
  const rank=async(force)=>{const current=(await h.state()).workOrders.find(w=>w.id===jobs[1].id);const sent=await h.send('order.rank',{kind:'work',orderId:current.id,version:current.version,rank:force??((current.rank??2)===1?2:1)});assert.equal(sent.body.ok,true);return (await h.state()).schedulePlans.find(p=>p.event?.commandId===sent.commandId)}
  const replace=async(overrides={})=>{grant=(await h.state()).scheduleGrants.find(g=>g.id===grant.id);grant=await planner.run('schedule.grant.prepare',{...args,id:grant.id,version:grant.version,...overrides});return grant}
  const approve=async()=>grant=await reviewer.run('schedule.grant.approve',{grantId:grant.id,version:grant.version,reason:'synthetic-larder-962 review exact revision'})
  await replace({maxDelayMinutes:0,maxDisplacementMinutes:0});const revisedBookings=(await h.state()).scheduleBookings
  plan=await rank();assert.equal(plan.status,'review');assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  await approve();plan=await rank(1);assert.equal(plan.status,'review');assert.match(plan.automation.reason,/limit/);assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  await replace({machineIds:[],workOrderIds:[job.id]});await approve();plan=await rank(1);assert.equal(plan.status,'review');assert.match(plan.automation.reason,/scope/);assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  await replace();await approve();grant=await planner.run('schedule.grant.revoke',{grantId:grant.id,version:grant.version,reason:'synthetic-larder-963 preparer withdraws delegation'})
  plan=await rank();assert.equal(plan.status,'review');assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  await replace();await approve()
  protection=await planner.run('schedule.protect',{version:protection.version,asOf:start,days:14,freezeUntil:start,manualLocks:[],reason:'synthetic-larder-964 protection revision suspends grant'})
  plan=await rank();assert.equal(plan.status,'review');assert.match(plan.automation.reason,/Protection/);assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  await replace();await approve()
  await h.command('role.set',{operatorId:reviewer.id,role:'production'})
  plan=await rank();assert.equal(plan.status,'review');assert.match(plan.automation.reason,/approver/)
  assert.equal((await h.state()).scheduleGrants.find(g=>g.id===grant.id).status,'suspended')
  await h.command('role.set',{operatorId:reviewer.id,role:'manager'})
  plan=await rank();assert.equal(plan.status,'review');assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  await replace();await approve()
  assert.equal((await h.request('/auth/operator/status',{method:'POST',body:{operatorId:reviewer.id,status:'inactive'}})).status,200)
  plan=await rank();assert.equal(plan.status,'review');assert.match(plan.automation.reason,/approver/);assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  // A fresh live approval after expiry uses the owner exception; a recorded
  // expiry stops the next event, without an invented background clock.
  await replace({expiresAt:'2026-10-25T12:00:04.000Z'})
  grant=await h.command('schedule.grant.approve',{grantId:grant.id,version:grant.version,reason:'synthetic-larder-965 owner approval'})
  await h.advanceClock('2026-10-25T12:00:04.050Z')
  plan=await rank();assert.equal(plan.status,'review');assert.match(plan.automation.reason,/expired/);assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  await replace();grant=await h.command('schedule.grant.approve',{grantId:grant.id,version:grant.version,reason:'synthetic-larder-966 current owner approval'})
  const scenario=await h.command('schedule.scenario',{asOf:start,days:14,name:'Never automatic',reason:'synthetic-larder-967 isolated scenario'})
  assert.equal(scenario.status,'review');assert.deepEqual((await h.state()).scheduleBookings,revisedBookings)
  const lateBefore=(await h.state()).scheduleBookings,current=(await h.state()).workOrders.find(w=>w.id===job.id)
  const lateEvent=await h.send('wo.operation.progress',{workOrderId:current.id,version:current.version,sequence:1,completedQuantity:'0.5',remainingMinutes:16000,note:'synthetic-larder-985 actual remaining effort',reason:'synthetic-larder-986 supervisor estimate'})
  assert.equal(lateEvent.body.ok,true)
  const latePlan=(await h.state()).schedulePlans.find(p=>p.event?.commandId===lateEvent.commandId)
  assert.ok(latePlan.after.lateJobs.includes(job.id));assert.equal(latePlan.status,'review');assert.match(latePlan.automation.reason,/newly late/);assert.deepEqual((await h.state()).scheduleBookings,lateBefore)
  const archive=await(await h.request('/api/larder/archive')).json(),target=await installation();t.after(()=>target.close())
  assert.equal((await target.request('/api/larder/archive/restore',{method:'POST',body:archive})).status,200)
  const saved=await(await target.request('/api/larder/archive')).json(),restored=saved.records.scheduleGrants.find(g=>g.id===grant.id)
  assert.equal(restored.status,'draft');assert.equal(restored.approvedBy,null);assert.ok(restored.history.some(g=>g.status==='active'))
  assert.deepEqual(saved.records.schedulePlans,archive.records.schedulePlans);assert.deepEqual(saved.records.scheduleBookings,archive.records.scheduleBookings)
  assert.match(await(await h.request('/api/larder/archive.csv')).text(),/scheduleGrants/)
}]

journey("Capacity recovery, outage review and bounded delegation", [
  checkEventRecoveryPersistsOnceAfterRestartPreserves,
  checkIsolatedOutageScenariosProtectThisWeekManual,
  checkBoundedGrantsIndependentlyAuthorizeOneInternalReflow,
])

const costReport = async (h, name, query='', as) => {
  const res=await h.request(`/api/larder/costing/${name}${query}`,{as});assert.equal(res.status,200,await res.clone().text());return res.json()
}

const checkOrderExplanationsCiteOverdueMaterialReconcileMargin = ['AGENT-006 order explanations cite overdue material and reconcile the margin report under live scope', async t => {
  const now = '2026-11-12T15:30:00.000Z'
  const h = await installation({ now }); t.after(() => h.close())
  const item = await h.command('item.save', { sku: 'EXPLAIN-BLANK', name: 'Board blank', kind: 'buy', baseUnit: 'each', standardCost: '10' })
  const loc = await h.command('location.save', { name: 'Dispatch' })
  const other = await h.command('location.save', { name: 'Other site bin' })
  const customer = await h.command('party.save', { name: 'Board customer', kind: 'customer' })
  const supplier = await h.command('party.save', { name: 'Blank supplier', kind: 'supplier' })
  await h.command('opening.record', { locationId: loc.id, countedOn: '2026-10-01', countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: evidence(), lines: [{ itemId: item.id, quantity: '2', unitCost: '17.45' }] })
  const order = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-11-10', lines: [{ itemId: item.id, quantity: '5', unitPrice: '40' }] })
  const lineId = order.lines[0].id
  const answerPath = `/api/larder/orders/${order.id}/explanations/`
  const read = async (question, as) => {
    const response = await h.request(answerPath + question, { as })
    assert.equal(response.status, 200, await response.clone().text())
    assert.match(response.headers.get('cache-control'), /no-store/)
    return response.json()
  }
  assert.equal((await h.request(answerPath + 'delay', { as: '' })).status, 401)
  assert.equal((await read('delay')).active, false)
  await h.command('so.confirm', { orderId: order.id, version: order.version })
  assert.match((await read('delay')).overdue[0].missing.join(' '), /without dated purchase evidence/)
  const po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-11-09', reason: 'Supply the board blanks', lines: [{ itemId: item.id, quantity: '3', unitPrice: '123.45' }] })
  await h.command('po.approve', { poId: po.id, version: po.version })
  const fee = await h.command('costing.orderCharge', { orderId: order.id, lineId, kind: 'fee', amount: '5', refundable: false, reason: 'Dispatch fee added after quote', evidence: evidence() })
  let shipment = await h.command('shipment.pick', { orderId: order.id, lines: [{ lineId, locationId: loc.id, quantity: '2' }] })
  shipment = await h.command('shipment.pack', { shipmentId: shipment.id, version: shipment.version, packages: 1 })
  await h.command('shipment.ship', { shipmentId: shipment.id, version: shipment.version, carrier: 'Dispatch carrier' })
  await h.command('return.receive', { orderId: order.id, lineId, locationId: loc.id, quantity: '1', disposition: 'quarantine', reason: 'Customer returned one' })
  const baseVersion = (await h.state()).version

  const delay = await read('delay')
  assert.equal(delay.asOf, now)
  const [delivery] = delay.overdue
  assert.deepEqual([delivery.date, delivery.quantity, delivery.shortages[0].quantity], ['2026-11-10', '3', '3'])
  assert.deepEqual(delivery.shortages[0].purchases.map(p => [p.documentId, p.lineId, p.reference, p.date, p.quantity, p.overdue]),
    [[po.id, po.lines[0].id, po.reference, '2026-11-09', '3', true]])
  assert.doesNotMatch(JSON.stringify(delay), /123\.45|unitPrice|unitCost/)

  const accounts = await h.person('explanation-accounts@example.test', 'accounts')
  const answer = await read('margin', accounts.cookie)
  const row = (await costReport(h, 'margins', `?orderId=${order.id}`, accounts.cookie)).orders[0]
  assert.deepEqual(answer.stages.map(({ revenue, cost, margin }) => [revenue, cost, margin]), [
    [row.quotedRevenue, row.quotedCost, row.quotedMargin],
    [row.recognizedRevenue, row.actualCost, row.actualMargin],
    [row.committedRevenue, row.committedCost, row.committedMargin],
  ])
  assert.equal(answer.change, '-42.45')
  assert.equal(answer.lines[0].costVariance, '9.45')
  assert.deepEqual(answer.lines[0].charges.map(c => [c.id, c.amount, c.recognizedAmount, c.quoted]), [[fee.id, '5', '2.00', false]])
  assert.deepEqual(answer.lines[0].movements.map(m => m.kind), ['shipment', 'return'])
  for (const movement of answer.lines[0].movements) {
    assert.equal(movement.date, now)
    assert.equal((await h.request(`/api/larder/v1/resources/movements/${movement.id}`, { as: accounts.cookie })).status, 200)
  }

  const operator = await h.person('explanation-operator@example.test', 'operator')
  await h.command('member.scope', { operatorId: operator.id, costsRestricted: true, locations: null })
  assert.deepEqual(await read('delay', operator.cookie), delay)
  const denied = await h.request(answerPath + 'margin', { as: operator.cookie })
  assert.equal(denied.status, 403)
  assert.doesNotMatch(await denied.text(), /42\.45|17\.45|123\.45/)
  await h.command('member.scope', { operatorId: accounts.id, locations: [other.id] })
  assert.deepEqual(await read('margin', accounts.cookie), { kind: 'margin', asOf: now, restricted: true })
  assert.deepEqual(await read('delay', accounts.cookie), { kind: 'delay', asOf: now, restricted: true })
  await h.command('member.scope', { operatorId: accounts.id, locations: null, costsRestricted: true })
  assert.equal((await h.request(answerPath + 'margin', { as: accounts.cookie })).status, 403)
  assert.deepEqual(await read('delay', accounts.cookie), delay)
  assert.ok((await h.state()).version > baseVersion)
  const version = (await h.state()).version
  await read('delay'); await read('margin')
  assert.equal((await h.state()).version, version)

  await h.command('member.scope', { operatorId: operator.id, costsRestricted: true, locations: [loc.id] })
  assert.deepEqual(await read('delay', operator.cookie), delay)
  await h.command('receipt.create', { poId: po.id, supplierReference: 'Partial receipt at the other site', lines: [
    { lineId: po.lines[0].id, quantity: '1', locationId: other.id, inspection: 'quarantine' },
  ] })
  assert.equal((await read('delay')).overdue[0].shortages[0].purchases[0].quantity, '2')
  assert.deepEqual((await read('delay', operator.cookie)).overdue, [{
    lineId, itemId: item.id, date: '2026-11-10', quantity: '3', restricted: true,
  }])
}]

const checkLateCustomerDeliveryFollowsReleasedWorkIts = ['AGENT-006 a late customer delivery follows released work to its missing component or late completion', async t => {
  const h = await installation({ now: '2026-11-12T15:30:00.000Z' }); t.after(() => h.close())
  const part = await h.command('item.save', { sku: 'DELAY-PART', name: 'Component', kind: 'buy', baseUnit: 'each' })
  const product = await h.command('item.save', { sku: 'DELAY-MADE', name: 'Assembly', kind: 'make', baseUnit: 'each' })
  const customer = await h.command('party.save', { name: 'Assembly customer', kind: 'customer' })
  const supplier = await h.command('party.save', { name: 'Component supplier', kind: 'supplier' })
  await h.command('bom.revise', { itemId: product.id, components: [{ itemId: part.id, quantity: '2' }],
    routing: [{ name: 'Build', workCentre: 'Bench', minutes: 20 }] })
  const po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-11-06', reason: 'Assembly components', lines: [{ itemId: part.id, quantity: '6', unitPrice: '5' }] })
  await h.command('po.approve', { poId: po.id, version: po.version })
  const work = await h.command('wo.draft', { itemId: product.id, quantity: '3', requiredBy: '2026-11-09', reason: 'Customer assembly' })
  await h.command('wo.release', { workOrderId: work.id, version: work.version })
  const order = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-11-10', lines: [{ itemId: product.id, quantity: '3', unitPrice: '80' }] })
  await h.command('so.confirm', { orderId: order.id, version: order.version })
  const path = `/api/larder/orders/${order.id}/explanations/`
  const delay = await (await h.request(path + 'delay')).json()
  const [job] = delay.overdue[0].work
  assert.equal(job.id, work.id)
  assert.deepEqual(job.shortages.map(r => [r.itemId, r.quantity, r.requiredBy, r.purchases[0].documentId]),
    [[part.id, '6', '2026-11-08', po.id]])
  const margin = await (await h.request(path + 'margin')).json()
  assert.equal(margin.change, null)
  assert.deepEqual(margin.lines[0].missing, ['No pinned quote standard cost'])

  const location = await h.command('location.save', { name: 'Assembly stores' })
  await h.command('opening.record', { locationId: location.id, countedOn: '2026-11-12', countedBy: 'Olive',
    valuationBasis: 'supplier-invoice', evidence: evidence(), lines: [{ itemId: part.id, quantity: '12', unitCost: '5' }] })
  const nextWork = await h.command('wo.draft', { itemId: product.id, quantity: '3', requiredBy: '2026-11-16', reason: 'Next assembly' })
  await h.command('wo.release', { workOrderId: nextWork.id, version: nextWork.version })
  const nextOrder = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-11-11', lines: [{ itemId: product.id, quantity: '3', unitPrice: '80' }] })
  await h.command('so.confirm', { orderId: nextOrder.id, version: nextOrder.version })
  const nextDelay = await (await h.request(`/api/larder/orders/${nextOrder.id}/explanations/delay`)).json()
  assert.deepEqual(nextDelay.overdue[0].work.find(job => job.id === nextWork.id), {
    id: nextWork.id, reference: nextWork.reference, completionOn: '2026-11-16', inputsCovered: true, shortages: [],
  })
}]

journey("AGENT-006 order margin and delay explanations", [
  checkOrderExplanationsCiteOverdueMaterialReconcileMargin,
  checkLateCustomerDeliveryFollowsReleasedWorkIts,
])

async function zeroCostPolicy(h,overrides={}) {
  const p=await h.command('costing.policy.prepare',{standardLaborRate:'0',machineRate:'0',overheadRate:'0',overtimeAfterHours:'8',overtimeMultiplier:'1.5',reason:'synthetic-larder-401 explicit allocation rule',...overrides})
  return h.command('costing.policy.approve',{policyId:p.id,version:p.version,reason:'synthetic-larder-402 reviewed costing rule'})
}
async function costJob(h,item,location,quantity,issued,output,scrap='0',lot='synthetic-larder-403',clock=null) {
  let w=await h.command('wo.draft',{itemId:item.id,quantity,requiredBy:'2026-10-01',reason:'synthetic-larder-404 actual job'})
  w=await h.command('wo.release',{workOrderId:w.id,version:w.version})
  if(clock?.beforeIssue)await clock.beforeIssue()
  if(clock){let e=await h.command('time.start',{workOrderId:w.id,sequence:1,phase:'run'});const startedAt=new Date(Date.now()-clock.offset*3600000).toISOString(),stoppedAt=new Date(Date.parse(startedAt)+clock.hours*3600000).toISOString();e=await h.command('time.correct',{entryId:e.id,startedAt,stoppedAt,reason:'synthetic-larder-498 checked actual shift'});await h.command('time.decide',{entryId:e.id,correctionId:e.corrections[0].id,decision:'approve',reason:'synthetic-larder-499 approved actual time'})}
  if(issued.length)w=await h.command('wo.issue',{workOrderId:w.id,lines:issued})
  w=await h.command('wo.output',{workOrderId:w.id,version:w.version,locationId:location.id,quantity:output,scrap,scrapReason:'synthetic-larder-405 reject',lot})
  return h.command('wo.close',{workOrderId:w.id,version:w.version})
}

test('COST-004 shipment and return margins keep open commitments, channel/customer totals and costs scope',async t=>{
  const h=await installation();t.after(()=>h.close());const w=await workshop(h)
  let o=await h.command('so.quote',{customerId:w.customer.id,channel:'wholesale',promiseDate:'2026-11-01',lines:[{itemId:w.board.id,quantity:'4',unitPrice:'89'}]})
  assert.equal(o.lines[0].quotedUnitCost,'30');const lineId=o.lines[0].id
  const commercial=[]
  for(const [kind,amount,refundable]of [['discount','4',true],['freight-revenue','8',true],['fee','4',false],['freight-cost','12',false]])commercial.push(await h.command('costing.orderCharge',{orderId:o.id,lineId,kind,amount,refundable,reason:'synthetic-larder-406 source commercial charge',evidence:evidence('synthetic-larder-407 invoice')}))
  await h.command('so.confirm',{orderId:o.id,version:o.version})
  let sh=await h.command('shipment.pick',{orderId:o.id,lines:[{lineId,quantity:'2',locationId:w.loc.id}]});sh=await h.command('shipment.pack',{shipmentId:sh.id,version:sh.version,packages:1});await h.command('shipment.ship',{shipmentId:sh.id,version:sh.version,carrier:'synthetic-larder-408'})
  let r=await costReport(h,'margins',`?orderId=${o.id}`),l=r.rows[0]
  assert.deepEqual([l.netShipped,l.remainingQuantity,l.recognizedRevenue,l.actualCost,l.actualMargin,l.committedRevenue,l.committedCost],['2','2','180.00','68.00','112.00','180.00','68.00'])
  await h.command('return.receive',{orderId:o.id,lineId,quantity:'1',locationId:w.loc.id,disposition:'quarantine',reason:'synthetic-larder-409 return'})
  r=await costReport(h,'margins',`?channel=wholesale&customerId=${w.customer.id}`);l=r.rows[0]
  assert.deepEqual([l.netShipped,l.remainingQuantity,l.recognizedRevenue,l.actualCost,l.actualMargin,l.committedRevenue],['1','2','90.00','38.00','52.00','180.00'])
  for(const group of ['orders','products','customers','channels']){assert.equal(r[group][0].actualMargin,'52.00');assert.equal(r[group][0].quotedRevenue,'360.00');assert.equal(r[group][0].quotedCost,'136.00');assert.equal(r[group][0].quotedMargin,'224.00');assert.equal(r[group][0].committedRevenue,'180.00');assert.equal(r[group][0].committedCost,'68.00');assert.equal(r[group][0].committedMargin,'112.00')}
  assert.equal(l.sources.find(x=>x.kind==='return').quantity,'-1');assert.equal(l.sources.find(x=>x.kind==='shipment').unitPrice,'89')
  await h.command('item.save',{id:w.board.id,version:w.board.version,sku:w.board.sku,name:w.board.name,kind:'make',baseUnit:'each',salePrice:'999',standardCost:'999'})
  assert.equal((await costReport(h,'margins',`?orderId=${o.id}`)).rows[0].quotedCost,'136.00')
  const csv=await(await h.request(`/api/larder/costing/margins.csv?orderId=${o.id}`)).text();assert.match(csv,/52.00/);assert.match(csv,/return/)
  const operator=await h.person('synthetic-larder-410@example.test','operator'),manager=await h.person('synthetic-larder-411@example.test','manager')
  for(const name of ['margins','margins.csv','variances','variances.csv','performance','performance.csv'])assert.equal((await h.request('/api/larder/costing/'+name,{as:operator.cookie})).status,403)
  await h.command('member.scope',{operatorId:manager.id,costsRestricted:true,locations:null})
  for(const as of [manager.cookie,operator.cookie])assert.equal((await h.request('/api/larder/attachments/'+commercial[0].evidence.id,{as})).status,403)
  assert.equal(await(await h.request('/api/larder/attachments/'+commercial[0].evidence.id)).text(),'synthetic-larder-407 invoice')
  const restricted=await costReport(h,'margins',`?orderId=${o.id}`,manager.cookie);assert.equal(restricted.rows[0].recognizedRevenue,'restricted');assert.equal(restricted.rows[0].actualMargin,'restricted');assert.equal(restricted.rows[0].sources[0].unitCost,'restricted')
  const hiddenCsv=await(await h.request(`/api/larder/costing/margins.csv?orderId=${o.id}`,{as:manager.cookie})).text();assert.match(hiddenCsv,/restricted/);assert.doesNotMatch(hiddenCsv,/52\.00|90\.00|38\.00/)
  const elsewhere=await h.command('location.save',{name:'synthetic-larder-521 hidden stock'})
  await h.command('opening.record',{locationId:elsewhere.id,countedOn:'2026-10-01',countedBy:'synthetic-larder-522',valuationBasis:'supplier-invoice',evidence:evidence(),lines:[{itemId:w.board.id,quantity:'1',unitCost:'77'}]})
  const hiddenOrder=await h.command('so.quote',{customerId:w.customer.id,promiseDate:'2026-11-01',lines:[{itemId:w.board.id,quantity:'1',unitPrice:'101'}]});await h.command('so.confirm',{orderId:hiddenOrder.id,version:hiddenOrder.version})
  let hiddenShip=await h.command('shipment.pick',{orderId:hiddenOrder.id,lines:[{lineId:hiddenOrder.lines[0].id,quantity:'1',locationId:elsewhere.id}]});hiddenShip=await h.command('shipment.pack',{shipmentId:hiddenShip.id,version:hiddenShip.version,packages:1});await h.command('shipment.ship',{shipmentId:hiddenShip.id,version:hiddenShip.version,carrier:'synthetic-larder-523'})
  await h.command('member.scope',{operatorId:manager.id,costsRestricted:false,locations:[w.loc.id]})
  const located=await costReport(h,'margins',`?orderId=${hiddenOrder.id}`,manager.cookie);assert.equal(located.rows[0].restricted,'restricted (includes other locations)');assert.equal(JSON.stringify(located).includes(elsewhere.id),false)
  assert.equal((await h.state(operator.cookie)).marginCharges.length,0)
  await h.restart();assert.equal((await costReport(h,'margins',`?orderId=${o.id}`)).rows[0].actualMargin,'52.00')
  const pinned=(await costReport(h,'margins',`?orderId=${o.id}`)).rows[0].quotedMarginPercent
  await h.command('costing.orderCharge',{orderId:o.id,lineId,kind:'discount',amount:'4',refundable:true,evidence:evidence(),reason:'synthetic-larder-529 post-shipment concession'})
  const later=(await costReport(h,'margins',`?orderId=${o.id}`)).rows[0];assert.equal(later.quotedMarginPercent,pinned);assert.equal(later.actualMargin,'51.00')
})

const checkComponentUsagePriceVariancesReconcileTwoJobs = ['COST-003 component usage and price variances reconcile two jobs to one order and export their sources',async t=>{
  const h=await installation();t.after(()=>h.close());await zeroCostPolicy(h,{standardLaborRate:'10',overheadRate:'2'})
  const me=(await h.state()).actor,calendar=await h.command('capacity.labor',{name:'synthetic-larder-500',timeZone:'UTC',effectiveFrom:'2026-01-01',effectiveTo:'2027-12-31',shifts:[{weekdays:[0,1,2,3,4,5,6],start:0,end:1440}],operatorIds:[me.id],skills:[],capacity:1,reason:'synthetic-larder-501 costed time'})
  await h.command('capacity.rate',{laborId:calendar.id,hourlyRate:'10',burdenRate:'0',reason:'synthetic-larder-502 actual retained rate'})
  const loc=await h.command('location.save',{name:'synthetic-larder-412'}),raw=await h.command('item.save',{sku:'synthetic-larder-413',name:'Blank',baseUnit:'each',kind:'buy',standardCost:'10'}),item=await h.command('item.save',{sku:'synthetic-larder-414',name:'Product',baseUnit:'each',kind:'make',standardCost:'10'})
  await h.command('opening.record',{locationId:loc.id,countedOn:'2026-10-01',countedBy:'synthetic-larder-415',valuationBasis:'supplier-invoice',evidence:evidence(),lines:[{itemId:raw.id,quantity:'20',unitCost:'10'}]})
  await h.command('bom.revise',{itemId:item.id,components:[{itemId:raw.id,quantity:'1'}],routing:[{name:'Run',workCentre:'synthetic-larder-503',minutes:60}]})
  const customer=await h.command('party.save',{name:'synthetic-larder-416',kind:'customer'})
  let o=await h.command('so.quote',{customerId:customer.id,promiseDate:'2026-11-01',channel:'direct',lines:[{itemId:item.id,quantity:'3',unitPrice:'50'}]})
  const jobs=[]
  jobs.push(await costJob(h,item,loc,'2',[{itemId:raw.id,quantity:'3',locationId:loc.id}],'1','1','synthetic-larder-417',{hours:1,offset:30}))
  jobs.push(await costJob(h,item,loc,'2',[{itemId:raw.id,quantity:'2',locationId:loc.id}],'2','0','synthetic-larder-418',{hours:2,offset:26,beforeIssue:async()=>{const supplier=await h.command('party.save',{name:'synthetic-larder-504',kind:'supplier'});let po=await h.command('po.draft',{supplierId:supplier.id,expectedDate:new Date().toISOString().slice(0,10),reason:'synthetic-larder-505 changed price',lines:[{itemId:raw.id,quantity:'17',unitPrice:'14'}]});po=await h.command('po.approve',{poId:po.id,version:po.version});await h.command('receipt.create',{poId:po.id,supplierReference:'synthetic-larder-506',lines:[{lineId:po.lines[0].id,quantity:'17',locationId:loc.id,inspection:'accept'}]})}}))
  for(const [i,w]of jobs.entries()){
    await h.command('costing.link',{workOrderId:w.id,orderId:o.id,lineId:o.lines[0].id,quantity:i===0?'1':'2',reason:'synthetic-larder-419 exact jobs for order'})
    const v=await h.command('costing.valuation.prepare',{workOrderId:w.id,reason:'synthetic-larder-420 review output value'});await h.command('costing.valuation.approve',{valuationId:v.id,version:v.version,reason:'synthetic-larder-421 approve operational valuation'})
  }
  await h.command('so.confirm',{orderId:o.id,version:o.version});let sh=await h.command('shipment.pick',{orderId:o.id,lines:[{lineId:o.lines[0].id,locationId:loc.id,quantity:'3'}]});sh=await h.command('shipment.pack',{shipmentId:sh.id,version:sh.version,packages:1});await h.command('shipment.ship',{shipmentId:sh.id,version:sh.version,carrier:'synthetic-larder-422'})
  const report=await costReport(h,'variances',`?orderId=${o.id}`),first=report.jobs.find(j=>j.workOrderId===jobs[0].id)
  assert.equal(first.components[0].usageVariance,'10');assert.equal(first.components[0].priceVariance,'0');assert.equal(first.components[0].actualCost,'30');assert.ok(first.components[0].sources[0].movementId)
  assert.equal(first.costVariance,'-2');assert.equal(first.scrapCost,'21');assert.equal(first.laborPriceVariance,'0');assert.equal(first.laborEfficiencyVariance,'-10');assert.equal(first.overheadVariance,'-2');const second=report.jobs.find(j=>j.workOrderId===jobs[1].id);assert.equal(second.components[0].priceVariance,'4');assert.equal(second.laborCost,'20');assert.equal(second.overheadCost,'4');assert.equal(second.laborSources[0].hours,'2')
  const margin=report.lines[0];assert.equal(margin.jobs.length,2);assert.equal(margin.quotedMarginPercent,'80');assert.equal(margin.actualCost,'69.00');assert.equal(margin.costVariance,'39.00');assert.equal(margin.recognizedRevenue,'150.00');assert.equal(margin.actualMarginPercent,'54');assert.equal(report.orders[0].quotedMarginPercent,'80');assert.equal(report.orders[0].actualMarginPercent,'54')
  assert.match(await(await h.request(`/api/larder/costing/variances.csv?orderId=${o.id}`)).text(),/usageVariance/)
  const source=await(await h.request('/api/larder/archive')).json(),target=await installation();t.after(()=>target.close());assert.equal((await target.request('/api/larder/archive/restore',{method:'POST',body:source})).status,200)
  assert.equal((await costReport(target,'margins',`?orderId=${o.id}`)).rows[0].actualCost,'69.00');assert.match(await(await h.request('/api/larder/archive.csv')).text(),/costValuations/)
}]

const checkApprovedTimeOvertimeServiceCostsRollScrap = ['COST-001 approved time overtime and service costs roll through scrap and downstream work as correcting valuations',async t=>{
  const h=await installation();t.after(()=>h.close());const me=(await h.state()).actor
  const manager=await h.person('synthetic-larder-423@example.test','manager'),accounts=await h.person('synthetic-larder-424@example.test','accounts'),agent=await h.person('synthetic-larder-425@example.test','agent')
  const policy=await manager.run('costing.policy.prepare',{standardLaborRate:'25',machineRate:'2',overheadRate:'3',overtimeAfterHours:'8',overtimeMultiplier:'1.5',reason:'synthetic-larder-426 costing policy'})
  await manager.run('costing.policy.approve',{policyId:policy.id,version:policy.version,reason:'synthetic-larder-427 self refusal'},{error:'FORBIDDEN'})
  await agent.run('costing.policy.approve',{policyId:policy.id,version:policy.version,reason:'synthetic-larder-428 agent refusal'},{error:'FORBIDDEN'})
  await accounts.run('costing.policy.approve',{policyId:policy.id,version:policy.version,reason:'synthetic-larder-429 owner approval required'},{error:'FORBIDDEN'})
  await h.command('costing.policy.approve',{policyId:policy.id,version:policy.version,reason:'synthetic-larder-429 owner approves exact rule'})
  const calendar=await h.command('capacity.labor',{name:'synthetic-larder-430',timeZone:'UTC',effectiveFrom:'2026-01-01',effectiveTo:'2027-12-31',shifts:[{weekdays:[0,1,2,3,4,5,6],start:0,end:1440}],operatorIds:[me.id],skills:[],capacity:1,reason:'synthetic-larder-431 employment calendar'})
  const rate=await h.command('capacity.rate',{laborId:calendar.id,hourlyRate:'20',burdenRate:'5',reason:'synthetic-larder-432 retained employment rate'})
  const loc=await h.command('location.save',{name:'synthetic-larder-433'}),raw=await h.command('item.save',{sku:'synthetic-larder-434',name:'Raw',kind:'buy',baseUnit:'each',standardCost:'10'}),part=await h.command('item.save',{sku:'synthetic-larder-435',name:'Part',kind:'make',baseUnit:'each'}),final=await h.command('item.save',{sku:'synthetic-larder-436',name:'Assembly',kind:'make',baseUnit:'each'})
  await h.command('opening.record',{locationId:loc.id,countedOn:'2026-10-01',countedBy:'synthetic-larder-437',valuationBasis:'supplier-invoice',evidence:evidence(),lines:[{itemId:raw.id,quantity:'10',unitCost:'10'}]})
  await h.command('bom.revise',{itemId:part.id,components:[{itemId:raw.id,quantity:'1'}],routing:[{name:'Machine',workCentre:'synthetic-larder-438',minutes:60}]})
  await h.command('bom.revise',{itemId:final.id,components:[{itemId:part.id,quantity:'1'}]})
  let w=await h.command('wo.draft',{itemId:part.id,quantity:'2',requiredBy:'2026-10-01',reason:'synthetic-larder-439 costing job'});w=await h.command('wo.release',{workOrderId:w.id,version:w.version})
  let entry=await h.command('time.start',{workOrderId:w.id,sequence:1,phase:'run'});const startedAt=new Date(Date.now()-20*3600000).toISOString(),stoppedAt=new Date(Date.parse(startedAt)+10*3600000).toISOString()
  entry=await h.command('time.correct',{entryId:entry.id,startedAt,stoppedAt,reason:'synthetic-larder-440 missed clock stop'})
  await h.command('time.decide',{entryId:entry.id,correctionId:entry.corrections[0].id,decision:'approve',reason:'synthetic-larder-441 shift record checked'})
  await h.command('capacity.rate',{laborId:calendar.id,version:rate.version,hourlyRate:'99',burdenRate:'9',reason:'synthetic-larder-442 future rate never reprices old clock'})
  let charge=await manager.run('costing.charge.prepare',{workOrderId:w.id,amount:'4',reference:'synthetic-larder-443 subcontract service invoice',evidence:evidence(),reason:'synthetic-larder-444 external finishing'})
  await accounts.run('costing.charge.approve',{chargeId:charge.id,version:charge.version,reason:'synthetic-larder-445 owner approval required'},{error:'FORBIDDEN'})
  charge=await h.command('costing.charge.approve',{chargeId:charge.id,version:charge.version,reason:'synthetic-larder-445 independently checked invoice'})
  w=await h.command('wo.issue',{workOrderId:w.id,lines:[{itemId:raw.id,quantity:'3',locationId:loc.id}]})
  w=await h.command('wo.output',{workOrderId:w.id,version:w.version,locationId:loc.id,quantity:'1',scrap:'0',lot:'synthetic-larder-446',allocations:[{movementId:(await h.state()).movements.find(m=>m.documentId===w.id&&m.kind==='issue').id,quantity:'2'}]})
  let report=(await costReport(h,'variances',`?workOrderId=${w.id}`)).jobs[0];assert.equal(report.wipCost,'177');assert.equal(report.goodCost,'177')
  w=await h.command('wo.output',{workOrderId:w.id,version:w.version,locationId:loc.id,quantity:'0',scrap:'1',scrapReason:'synthetic-larder-447 reject',allocations:[{movementId:(await h.state()).movements.find(m=>m.documentId===w.id&&m.kind==='issue').id,quantity:'1'}]})
  w=await h.command('wo.close',{workOrderId:w.id,version:w.version})
  const next=await costJob(h,final,loc,'1',[{itemId:part.id,quantity:'1',locationId:loc.id}],'1','0','synthetic-larder-448')
  const physical=(await h.state()).movements
  let stale=await manager.run('costing.valuation.prepare',{workOrderId:w.id,reason:'synthetic-larder-449 inspect changes'})
  await h.command('party.save',{name:'synthetic-larder-450',kind:'customer'})
  await h.command('costing.valuation.approve',{valuationId:stale.id,version:stale.version,reason:'synthetic-larder-451 stale refuses'},{error:'STALE'})
  let review=await manager.run('costing.valuation.prepare',{workOrderId:w.id,reason:'synthetic-larder-452 fresh review'})
  assert.equal(review.report.actualCost,'354');assert.equal(review.report.laborCost,'270');assert.equal(review.report.materialCost,'30');assert.equal(review.report.machineCost,'20');assert.equal(review.report.overheadCost,'30');assert.equal(review.report.serviceCost,'4');assert.equal(review.report.scrapCost,'177');assert.equal(review.report.actualUnitCost,'177');assert.equal(review.report.laborSources[0].hourlyRate,'20');assert.equal(review.report.laborSources[0].overtimeCost,'20')
  assert.equal(review.lines[0].stockValueChange,'0');assert.equal(review.lines[0].consumedValueChange,'167')
  await manager.run('costing.valuation.approve',{valuationId:review.id,version:review.version,reason:'synthetic-larder-453 no self approval'},{error:'FORBIDDEN'})
  await accounts.run('costing.valuation.approve',{valuationId:review.id,version:review.version,reason:'synthetic-larder-454 owner approval required'},{error:'FORBIDDEN'})
  review=await h.command('costing.valuation.approve',{valuationId:review.id,version:review.version,reason:'synthetic-larder-454 approved transparent correction'})
  report=(await costReport(h,'variances',`?workOrderId=${next.id}`)).jobs[0];assert.equal(report.materialCost,'177');assert.equal(report.components[0].priceVariance,'167')
  assert.deepEqual((await h.state()).movements,physical)
  const handoff=await h.command('handoff.prepare',{note:'synthetic-larder-455 cost correction'});assert.ok(handoff.lines.some(l=>l.valuationIds?.includes(review.id)&&l.amount==='167'))
  await h.restart();assert.equal((await costReport(h,'variances',`?workOrderId=${w.id}`)).jobs[0].actualCost,'354')
  await zeroCostPolicy(h)
  const fraction=await h.command('item.save',{sku:'synthetic-larder-492',name:'Fractional valuation product',kind:'make',baseUnit:'each'})
  await h.command('bom.revise',{itemId:fraction.id,components:[{itemId:raw.id,quantity:'1'}]})
  const fractional=await costJob(h,fraction,loc,'3',[{itemId:raw.id,quantity:'1',locationId:loc.id}],'3','0','synthetic-larder-493')
  const fractionReview=await h.command('costing.valuation.prepare',{workOrderId:fractional.id,reason:'synthetic-larder-494 reconcile micro-dollar residual'})
  assert.equal(fractionReview.lines[0].targetValue,'10');assert.equal(fractionReview.lines[0].unitCost,'3.333333');assert.equal(fractionReview.lines[0].roundingResidual,'0.000001')
  const customer=await h.command('party.save',{name:'synthetic-larder-496',kind:'customer'})
  const order=await h.command('so.quote',{customerId:customer.id,promiseDate:new Date().toISOString().slice(0,10),lines:[{itemId:fraction.id,quantity:'3',unitPrice:'10'}]})
  await h.command('so.confirm',{orderId:order.id,version:order.version})
  for(let i=0;i<3;i++){
    let sh=await h.command('shipment.pick',{orderId:order.id,lines:[{lineId:order.lines[0].id,quantity:'1',locationId:loc.id}]});sh=await h.command('shipment.pack',{shipmentId:sh.id,version:sh.version,packages:1});await h.command('shipment.ship',{shipmentId:sh.id,version:sh.version,carrier:'synthetic-larder-497'})
    if(i===0){const pending=(await costReport(h,'margins',`?orderId=${order.id}`)).rows[0];assert.equal(pending.actualCost,null);assert.equal(pending.recognizedRevenue,'10.00');assert.match(pending.missing.join(' '),/valuation/);const fresh=await h.command('costing.valuation.prepare',{workOrderId:fractional.id,reason:'synthetic-larder-528 current stock and cost'});await h.command('costing.valuation.approve',{valuationId:fresh.id,version:fresh.version,reason:'synthetic-larder-495 retain exact lot value'})}
  }
  const exact=(await costReport(h,'margins',`?orderId=${order.id}`)).rows[0]
  assert.equal(exact.sources.reduce((n,x)=>n+parse(x.cost),0n),parse('10'));assert.equal(exact.actualCost,'10.00')
  let atomic=await h.command('wo.draft',{itemId:fraction.id,quantity:'1',requiredBy:new Date().toISOString().slice(0,10),reason:'synthetic-larder-532 atomic close'})
  atomic=await h.command('wo.release',{workOrderId:atomic.id,version:atomic.version});atomic=await h.command('wo.issue',{workOrderId:atomic.id,lines:[{itemId:raw.id,quantity:'2',locationId:loc.id}]});atomic=await h.command('wo.output',{workOrderId:atomic.id,version:atomic.version,locationId:loc.id,quantity:'1',scrap:'0',lot:'synthetic-larder-533'})
  const beforeClose=(await h.state()).movements
  await accounts.run('costing.close',{workOrderId:atomic.id,version:atomic.version,reason:'synthetic-larder-534 owner only'},{error:'FORBIDDEN'})
  const closedValue=await h.command('costing.close',{workOrderId:atomic.id,version:atomic.version,reason:'synthetic-larder-535 approve exact actual cost at close'})
  assert.equal(closedValue.status,'approved');assert.equal(closedValue.closedWithValuation,true);assert.equal(closedValue.report.actualCost,'20');assert.equal(closedValue.lines[0].valueChange,'10');assert.equal((await h.state()).workOrders.find(w=>w.id===atomic.id).status,'closed');assert.deepEqual((await h.state()).movements,beforeClose)
  const restricted=await h.person('synthetic-larder-456@example.test','manager');await h.command('member.scope',{operatorId:restricted.id,locations:null,costsRestricted:true})
  for(const as of [restricted.cookie,agent.cookie])assert.equal((await h.request('/api/larder/attachments/'+charge.evidence.id,{as})).status,403)
  const hidden=(await costReport(h,'variances',`?workOrderId=${w.id}`,restricted.cookie)).jobs[0];assert.equal(hidden.actualCost,'restricted');assert.equal(hidden.laborSources[0].hourlyRate,'restricted')
}]

test('COST-006 COST-008 filtered performance retains denominators and missing clocks, receipt rejects and in-app scheduled snapshots',async t=>{
  const h=await installation({now:'2026-10-27T10:00:00.000Z'});t.after(()=>h.close());const w=await workshop(h),today='2026-10-27',me=(await h.state()).actor
  let job=await h.command('wo.draft',{itemId:w.board.id,quantity:'2',requiredBy:'2026-01-01',reason:'synthetic-larder-457 late job'});job=await h.command('wo.release',{workOrderId:job.id,version:job.version})
  job=await h.command('wo.operation.assign',{workOrderId:job.id,version:job.version,sequence:1,operatorId:me.id})
  job=await h.command('wo.operation.start',{workOrderId:job.id,version:job.version,sequence:1,workCentre:'Bench',station:'synthetic-larder-458',reason:'synthetic-larder-459 start'})
  job=await h.command('wo.operation.pause',{workOrderId:job.id,version:job.version,sequence:1,reason:'breakdown',note:'synthetic-larder-460 broken tool',escalationOwnerId:me.id,anticipatedResumeAt:'2026-10-27T11:00:00.000Z'})
  await h.advanceClock('2026-10-27T10:02:00.000Z')
  job=await h.command('wo.operation.resume',{workOrderId:job.id,version:job.version,sequence:1,reason:'synthetic-larder-461 tool repaired'})
  job=await h.command('wo.operation.report',{workOrderId:job.id,version:job.version,sequence:1,good:'1',scrap:'1',scrapReason:'synthetic-larder-530 actual reject',reason:'synthetic-larder-531 actual operation quantities'})
  await h.advanceClock('2026-10-27T10:20:00.000Z')
  job=await h.command('wo.operation.complete',{workOrderId:job.id,version:job.version,sequence:1,reason:'synthetic-larder-469 operation completed'})
  job=await h.command('wo.issue',{workOrderId:job.id,lines:[{itemId:w.timber.id,locationId:w.loc.id,quantity:'2'},{itemId:w.oil.id,locationId:w.loc.id,quantity:'0.1'}]})
  job=await h.command('wo.output',{workOrderId:job.id,version:job.version,locationId:w.loc.id,quantity:'1',scrap:'1',scrapReason:'synthetic-larder-462 failed finish',lot:'synthetic-larder-463'})
  await h.command('wo.close',{workOrderId:job.id,version:job.version})
  let po=await h.command('po.draft',{supplierId:w.supplier.id,expectedDate:'2026-01-01',reason:'synthetic-larder-464 late delivery',lines:[{itemId:w.timber.id,quantity:'4',unitPrice:'9.5'}]});po=await h.command('po.approve',{poId:po.id,version:po.version})
  await h.command('receipt.create',{poId:po.id,supplierReference:'synthetic-larder-470 delivery note',lines:[{lineId:po.lines[0].id,quantity:'4',locationId:w.loc.id,inspection:'quarantine',lot:'synthetic-larder-465'}]})
  const lot=(await h.state()).lots.find(l=>l.code==='synthetic-larder-465');await h.command('quarantine.decide',{itemId:w.timber.id,locationId:w.loc.id,lotId:lot.id,quantity:'1',decision:'reject',reason:'synthetic-larder-466 damaged'})
  const query=`?from=2026-01-01&to=2026-01-02`;const old=await costReport(h,'performance',query);assert.equal(old.metrics.supplierOtif.percent,'0');assert.equal(old.metrics.supplierOtif.denominator,'1');assert.equal(old.metrics.supplierOtif.sources[0].sources[0].rejected,true)
  let acceptedPo=await h.command('po.draft',{supplierId:w.supplier.id,expectedDate:today,reason:'synthetic-larder-524 on-time receipt',lines:[{itemId:w.timber.id,quantity:'2',unitPrice:'9.5'}]});acceptedPo=await h.command('po.approve',{poId:acceptedPo.id,version:acceptedPo.version})
  await h.command('receipt.create',{poId:acceptedPo.id,supplierReference:'synthetic-larder-525',lines:[{lineId:acceptedPo.lines[0].id,quantity:'2',locationId:w.loc.id,inspection:'quarantine',lot:'synthetic-larder-526'}]})
  const acceptedLot=(await h.state()).lots.find(l=>l.code==='synthetic-larder-526')
  assert.equal((await costReport(h,'performance',`?from=${today}&to=${today}&itemId=${w.timber.id}`)).metrics.supplierOtif.percent,'0')
  const released=await h.command('quarantine.decide',{itemId:w.timber.id,locationId:w.loc.id,lotId:acceptedLot.id,quantity:'2',decision:'release',reason:'synthetic-larder-527 accepted by due date'})
  const otif=await costReport(h,'performance',`?from=${today}&to=${today}&itemId=${w.timber.id}`);assert.equal(otif.metrics.supplierOtif.percent,'100');assert.equal(otif.metrics.supplierOtif.sources[0].onTimeAccepted,'2');assert.ok(otif.metrics.supplierOtif.sources[0].sources[0].qualityDecisionIds.includes(released.id))
  const filtered=await costReport(h,'performance',`?from=${today}&to=${today}&center=Bench&itemId=${w.board.id}&site=${w.loc.id}&ownerId=${me.id}`)
  assert.equal(filtered.metrics.onTimeDelivery.percent,'0');assert.equal(filtered.metrics.yield.percent,'50');assert.equal(filtered.metrics.quality.percent,'50');assert.equal(filtered.metrics.quality.denominator,'2');assert.equal(filtered.metrics.utilization.percent,null);assert.match(filtered.metrics.utilization.missing.join(' '),/calendar/)
  assert.equal(filtered.metrics.scheduleAdherence.percent,null);assert.match(filtered.metrics.scheduleAdherence.missing.join(' '),/booked end/)
  assert.equal(filtered.metrics.downtime.sources[0].workOrderId,job.id);assert.ok(BigInt(filtered.metrics.downtime.milliseconds)>0n)
  assert.equal(filtered.metrics.downtime.milliseconds,'120000');assert.equal(filtered.metrics.availability.percent,'90');assert.equal(filtered.metrics.performance.percent,'222.222222');assert.equal(filtered.metrics.oee.percent,'100')
  assert.deepEqual(filtered.metrics.onTimeDelivery.sources.map(r=>r.workOrderId),[job.id])
  for(const metric of Object.values(filtered.metrics)){assert.ok(Object.hasOwn(metric,'denominator'));assert.ok(Array.isArray(metric.missing));assert.ok(Array.isArray(metric.sources))}
  assert.equal((await h.request('/api/larder/costing/performance',{as:''})).status,401)
  const filterManager=await h.person('synthetic-larder-1111@example.test','manager')
  for(const [filter,yes,no] of [['site',w.loc.id,w.store.id],['ownerId',me.id,filterManager.id],['itemId',w.board.id,w.oil.id],['center','Bench','Finishing']]){
    const base=`?from=${today}&to=${today}`+(filter==='itemId'?'':`&itemId=${w.board.id}`)
    const included=await costReport(h,'performance',base+`&${filter}=${yes}`),excluded=await costReport(h,'performance',base+`&${filter}=${no}`)
    if(filter!=='center')assert.deepEqual(included.metrics.onTimeDelivery.sources.map(r=>r.workOrderId),[job.id],filter+' keeps matching job')
    assert.deepEqual(excluded.metrics[filter==='center'?'availability':'onTimeDelivery'].sources,[],filter+' excludes unrelated records')
    if(filter==='ownerId'){assert.equal(included.metrics.utilization.percent,null);assert.match(included.metrics.utilization.missing.join(' '),/not allocated/)}
  }
  const outside=await costReport(h,'performance',`?from=2026-10-28&to=2026-10-28`);assert.deepEqual(outside.metrics.onTimeDelivery.sources,[]);assert.equal(outside.metrics.oee.percent,null)
  const absent=await costReport(h,'performance',`?from=${today}&to=${today}&center=Finishing&itemId=${w.board.id}`);assert.equal(absent.metrics.oee.percent,null);assert.match(absent.metrics.oee.missing.join(' '),/clock/)
  const csv=await(await h.request(`/api/larder/costing/performance.csv?from=${today}&to=${today}&center=Bench&itemId=${w.board.id}&site=${w.loc.id}&ownerId=${me.id}`)).text();assert.match(csv,/denominator/);assert.match(csv,/Bench/);assert.match(csv,new RegExp(job.id));const csvRows=csv.trim().split('\r\n').slice(1).map(line=>[...line.matchAll(/"((?:[^"]|"")*)"/g)].map(m=>m[1].replaceAll('""','"')));assert.deepEqual(JSON.parse(csvRows.find(r=>r[0]==='filters')[2]),filtered.filters);assert.deepEqual(JSON.parse(csvRows.find(r=>r[0]==='metrics')[2]),filtered.metrics)
  await h.command('reports.schedule',{filters:filtered.filters,consent:false,reason:'synthetic-larder-467 no consent'},{error:'CONSENT'})
  const schedule=await h.command('reports.schedule',{filters:filtered.filters,consent:true,reason:'synthetic-larder-468 daily in-app report'})
  const snapshot=await h.command('reports.run',{scheduleId:schedule.id,version:schedule.version});assert.deepEqual(snapshot.snapshots[0].report,filtered)
  await h.command('reports.run',{scheduleId:snapshot.id,version:snapshot.version},{error:'STATE'})
  const cal={timeZone:'UTC',effectiveFrom:today,effectiveTo:'2027-12-31',shifts:[{weekdays:[0,1,2,3,4,5,6],start:0,end:1440}],reason:'synthetic-larder-507 measured available capacity'}
  await h.command('capacity.machine',{...cal,name:'Bench',capacity:1,efficiency:100})
  await h.command('capacity.labor',{...cal,name:'synthetic-larder-508',operatorIds:[me.id],skills:[],capacity:1})
  const measured=await h.command('item.save',{sku:'synthetic-larder-509',name:'Measured product',kind:'make',baseUnit:'each'})
  await h.command('bom.revise',{itemId:measured.id,components:[{itemId:w.timber.id,quantity:'1'}],routing:[{name:'Measured operation',workCentre:'Bench',minutes:20}]})
  let positive=await h.command('wo.draft',{itemId:measured.id,quantity:'1',requiredBy:today,reason:'synthetic-larder-510 positive metrics'});positive=await h.command('wo.release',{workOrderId:positive.id,version:positive.version})
  const start='2026-10-27T11:00:00.000Z'
  await h.command('schedule.protect',{asOf:start,days:1,freezeUntil:start,manualLocks:[],reason:'synthetic-larder-511 retained baseline'})
  const plan=await h.command('schedule.scenario',{asOf:start,days:1,name:'synthetic-larder-512',reason:'synthetic-larder-513 record feasible baseline'})
  await h.command('schedule.adopt',{planId:plan.id,version:plan.version,reason:'synthetic-larder-514 explicit owner approval'})
  positive=await h.command('wo.operation.assign',{workOrderId:positive.id,version:positive.version,sequence:1,operatorId:me.id})
  await h.advanceClock(start)
  positive=await h.command('wo.operation.start',{workOrderId:positive.id,version:positive.version,sequence:1,workCentre:'Bench',station:'synthetic-larder-515',reason:'synthetic-larder-516 actual start'})
  await h.advanceClock('2026-10-27T11:20:00.000Z')
  positive=await h.command('wo.operation.complete',{workOrderId:positive.id,version:positive.version,sequence:1,reason:'synthetic-larder-517 actual finish'})
  positive=await h.command('wo.issue',{workOrderId:positive.id,lines:[{itemId:w.timber.id,quantity:'1',locationId:w.loc.id}]})
  positive=await h.command('wo.output',{workOrderId:positive.id,version:positive.version,locationId:w.loc.id,quantity:'1',scrap:'0',lot:'synthetic-larder-518'})
  await h.command('wo.close',{workOrderId:positive.id,version:positive.version})
  const measuredReport=await costReport(h,'performance',`?from=${today}&to=${today}&center=Bench&itemId=${measured.id}`)
  assert.equal(measuredReport.metrics.availability.percent,'100');assert.equal(measuredReport.metrics.quality.percent,'100');assert.equal(measuredReport.metrics.scheduleAdherence.percent,'100');assert.equal(measuredReport.metrics.onTimeDelivery.percent,'100');assert.equal(measuredReport.metrics.utilization.denominator,'86400000')
  const elapsed=Date.parse(positive.operationStates[0].completedAt)-Date.parse(positive.operationStates[0].startedAt)
  assert.equal(measuredReport.metrics.utilization.numerator,String(elapsed));assert.equal(measuredReport.metrics.performance.numerator,'1200000');assert.equal(measuredReport.metrics.performance.denominator,String(elapsed));assert.equal(measuredReport.metrics.oee.percent,'100');assert.equal(measuredReport.metrics.performance.percent,'100');assert.equal(measuredReport.metrics.utilization.percent,'1.388889')
  const monday=new Date(Date.parse(today+'T00:00Z')-((new Date(today+'T00:00Z').getUTCDay()+6)%7)*86400000).toISOString().slice(0,10)
  const quote=await h.command('so.quote',{customerId:w.customer.id,promiseDate:monday,lines:[{itemId:measured.id,quantity:'4',unitPrice:'50'}]});await h.command('so.confirm',{orderId:quote.id,version:quote.version,reserve:false})
  await h.command('forecast.import',{stateVersion:(await h.state()).version,file:{name:'synthetic-larder-519.csv',content:`sku,week,quantity,seasonality\n${measured.sku},${monday},6,1\n`},reason:'synthetic-larder-520 exact forecast'})
  const forecast=await costReport(h,'performance',`?from=${monday}&to=${today}&itemId=${measured.id}`);assert.equal(forecast.metrics.forecastError.numerator,'2');assert.equal(forecast.metrics.forecastError.denominator,'4');assert.equal(forecast.metrics.forecastError.percent,'50');assert.equal(forecast.metrics.forecastError.sources[0].forecast,'6')
  // An ETA revision cannot rewrite the first receipt's promised-date baseline.
  let pinned=await h.command('po.draft',{supplierId:w.supplier.id,expectedDate:'2026-10-26',reason:'synthetic-larder-1114 original promise',lines:[{itemId:w.oil.id,quantity:'2',unitPrice:'18'}]});pinned=await h.command('po.approve',{poId:pinned.id,version:pinned.version})
  await h.command('receipt.create',{poId:pinned.id,supplierReference:'synthetic-larder-1115 first delivery',lines:[{lineId:pinned.lines[0].id,quantity:'1',locationId:w.loc.id,inspection:'accept',lot:'synthetic-larder-1116'}]})
  pinned=(await h.state()).purchaseOrders.find(r=>r.id===pinned.id);await h.command('po.revise',{poId:pinned.id,version:pinned.version,expectedDate:'2026-10-28',note:'synthetic-larder-1117 later promise'})
  const pinnedReport=await costReport(h,'performance',`?from=2026-10-26&to=2026-10-28&itemId=${w.oil.id}`)
  assert.equal(pinnedReport.metrics.supplierOtif.sources[0].promised,'2026-10-26');assert.equal(pinnedReport.metrics.supplierOtif.percent,'0')
  let crossing=await h.command('wo.draft',{itemId:measured.id,quantity:'1',requiredBy:'2026-10-28',reason:'synthetic-larder-1118 crossing UTC midnight'});crossing=await h.command('wo.release',{workOrderId:crossing.id,version:crossing.version});crossing=await h.command('wo.operation.assign',{workOrderId:crossing.id,version:crossing.version,sequence:1,operatorId:me.id})
  await h.advanceClock('2026-10-27T23:50:00.000Z');crossing=await h.command('wo.operation.start',{workOrderId:crossing.id,version:crossing.version,sequence:1,workCentre:'Bench',station:'synthetic-larder-1119',reason:'synthetic-larder-1120 actual clock'})
  await h.advanceClock('2026-10-28T00:10:00.000Z');await h.command('wo.operation.complete',{workOrderId:crossing.id,version:crossing.version,sequence:1,reason:'synthetic-larder-1121 complete clock'})
  const clipped=await costReport(h,'performance',`?from=2026-10-28&to=2026-10-28&itemId=${measured.id}`)
  assert.deepEqual(clipped.metrics.availability.sources.map(r=>r.workOrderId),[crossing.id]);assert.equal(clipped.metrics.availability.denominator,'600000');assert.equal(clipped.metrics.oee.percent,null);assert.match(clipped.metrics.oee.missing.join(' '),/interval output quantities/)
  const archive=await(await h.request('/api/larder/archive')).json(),target=await installation();t.after(()=>target.close());assert.equal((await target.request('/api/larder/archive/restore',{method:'POST',body:archive})).status,200)
  assert.deepEqual((await target.state()).reportSchedules[0].filters,filtered.filters);assert.equal((await target.state()).reportSchedules[0].status,'paused')

  // The real cron door runs without an HTTP request or a browser being open.
  const runner=await installation({now:'2027-01-10T12:00:00.000Z'});t.after(()=>runner.close())
  assert.equal((await runner.request('/api/larder/archive/restore',{method:'POST',body:archive})).status,200)
  const tick=async installation=>assert.equal((await (await installation.mf.getWorker()).scheduled()).outcome,'ok')
  const paused=(await runner.state()).reportSchedules
  await tick(runner);assert.deepEqual((await runner.state()).reportSchedules,paused,'Restore grants no background authority')
  const expected=await costReport(runner,'performance',`?from=${today}&to=${today}&center=Bench&itemId=${w.board.id}&site=${w.loc.id}&ownerId=${me.id}`)
  const owner=(await runner.state()).actor, scheduleArgs={filters:filtered.filters,consent:true,reason:'synthetic-larder-1100 native session scheduling'}
  const manager=await runner.person('synthetic-larder-1101@example.test','manager')
  await manager.run('reports.schedule',scheduleArgs,{error:'FORBIDDEN'})
  await runner.command('reports.schedule',{...scheduleArgs,consent:false},{error:'CONSENT'})
  const unattended=await runner.command('reports.schedule',scheduleArgs)
  await runner.command('reports.run',{},{error:'INPUT'})
  for(const verb of ['reports.run','reports.cancel'])await manager.run(verb,{scheduleId:unattended.id,version:unattended.version,reason:'synthetic-larder-1105 non-owner refused'},{error:'FORBIDDEN'})
  assert.deepEqual((await runner.state()).reportSchedules.find(r=>r.id===unattended.id),unattended)
  for(const as of [manager.cookie,runner.owner()]){const refused=await runner.send('location.save',{name:'synthetic-larder-1112 reserved namespace'},{as,commandId:`cron:report:${unattended.id}:2027-01-10`});assert.equal(refused.res.status,400);assert.equal(refused.body.error.code,'COMMAND')}
  await manager.run('location.save',{name:'synthetic-larder-1110 client command identity'},{commandId:`report-${unattended.id}-2027-01-10`})
  const outbound=runner.outboundCount()
  await Promise.all([tick(runner),tick(runner)])
  let retained=(await runner.state()).reportSchedules.find(r=>r.id===unattended.id)
  assert.equal(retained.snapshots.length,1,'Concurrent ticks generate exactly one due snapshot')
  assert.deepEqual(retained.filters,filtered.filters);assert.deepEqual(retained.snapshots[0].report,expected)
  assert.equal(retained.snapshots[0].generation,'scheduled');assert.equal(retained.snapshots[0].by,owner.id);assert.equal(retained.snapshots[0].ownerName,owner.name)
  assert.equal(retained.nextDate,'2027-01-11');assert.equal(retained.snapshots[0].at,'2027-01-10T12:00:00.000Z')
  await runner.restart();await tick(runner);assert.deepEqual((await runner.state()).reportSchedules.find(r=>r.id===unattended.id),retained)
  await runner.advanceClock('2027-01-11T12:00:00.000Z');await tick(runner)
  retained=(await runner.state()).reportSchedules.find(r=>r.id===unattended.id)
  assert.equal(retained.snapshots.length,2);assert.equal(retained.snapshots[1].by,owner.id);assert.deepEqual(retained.snapshots[0].report,expected)
  assert.equal(runner.outboundCount(),outbound,'Cron performs no outbound send')
  const audit=await(await runner.request('/api/larder/audit?type=reports.run')).json()
  assert.equal(audit.entries.filter(e=>e.subjectId===unattended.id).length,2)
  const portable=await(await runner.request('/api/larder/archive')).json()
  const privateBinding=await runner.db.prepare('SELECT actor FROM larder_report_sessions WHERE schedule_id=?').bind(unattended.id).first()
  const sessionId=JSON.parse(privateBinding.actor).sessionId
  assert.equal(JSON.stringify(portable).includes(sessionId),false);assert.equal(JSON.stringify(audit).includes(sessionId),false)
  await runner.command('member.scope',{operatorId:manager.id,costsRestricted:true,locations:null})
  const privateState=await runner.state(manager.cookie)
  assert.equal(privateState.movements.find(m=>m.itemId===w.timber.id).unitCost,'restricted')
  assert.deepEqual(privateState.reportSchedules.find(r=>r.id===unattended.id).snapshots[0].report,expected)
  const restrictedQuery=`?from=${today}&to=${today}&center=Bench&itemId=${w.board.id}&site=${w.loc.id}&ownerId=${me.id}`
  assert.deepEqual(await costReport(runner,'performance',restrictedQuery,manager.cookie),expected)
  const restrictedCsv=await(await runner.request('/api/larder/costing/performance.csv'+restrictedQuery,{as:manager.cookie})).text()
  assert.deepEqual(JSON.parse([...restrictedCsv.trim().split('\r\n').find(line=>line.startsWith('"metrics"')).matchAll(/"((?:[^"]|"")*)"/g)][2][1].replaceAll('""','"')),expected.metrics)
  await manager.run('reports.run',{scheduleId:unattended.id,version:retained.version},{error:'FORBIDDEN'})
  await runner.command('reports.run',{scheduleId:unattended.id,version:retained.version-1},{error:'STALE'})
  await runner.command('reports.cancel',{scheduleId:unattended.id,version:retained.version,reason:'synthetic-larder-1102 revoke consent'})
  const cancellations=await(await runner.request('/api/larder/audit?type=reports.cancel')).json();const cancellation=cancellations.entries.filter(e=>e.subjectId===unattended.id);assert.equal(cancellation.length,1);assert.equal(cancellation[0].after.status,'cancelled')
  const issuances=await(await runner.request('/api/larder/audit?type=reports.schedule')).json();assert.equal(issuances.entries.filter(e=>e.subjectId===unattended.id).length,1)
  await runner.advanceClock('2027-01-12T12:00:00.000Z');await tick(runner)
  assert.equal((await runner.state()).reportSchedules.find(r=>r.id===unattended.id).snapshots.length,2)
  for(const termination of ['signout','expiry','revocation','owner change','deactivation','review','dev']){
    const stopped=await installation({now:'2027-01-10T12:00:00.000Z'})
    try{
      const due=await stopped.command('reports.schedule',{filters:{},consent:true,reason:'synthetic-larder-1103 stop conditions'})
      const binding=JSON.parse((await stopped.db.prepare('SELECT actor FROM larder_report_sessions WHERE schedule_id=?').bind(due.id).first()).actor)
      if(termination==='signout')assert.equal((await stopped.request('/auth/signout',{method:'POST',body:{}})).status<400,true)
      else if(termination==='expiry')await stopped.db.prepare('UPDATE oa_sessions SET expires_at=0 WHERE id=?').bind(binding.sessionId).run()
      else if(termination==='revocation')await stopped.db.prepare('UPDATE oa_sessions SET revoked_at=? WHERE id=?').bind(Date.now(),binding.sessionId).run()
      else if(['review','dev'].includes(termination))await stopped.db.prepare('UPDATE oa_sessions SET kind=? WHERE id=?').bind(termination,binding.sessionId).run()
      else{
        // Native owner lifecycle fixtures preserve the final-owner invariant.
        await stopped.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,'owner','active',?)").bind('synthetic-larder-1104','synthetic-larder-1104@example.test','Synthetic Larder Owner',Date.now()).run()
        await stopped.db.prepare(termination==='owner change'?"UPDATE oa_operators SET role='member' WHERE id=?":"UPDATE oa_operators SET status='inactive' WHERE id=?").bind(binding.id).run()
      }
      const before=(await stopped.db.prepare("SELECT data FROM larder_records WHERE kind='reportSchedules' AND id=?").bind(due.id).first()).data
      const noSend=stopped.outboundCount();await tick(stopped);await stopped.restart();await tick(stopped)
      assert.equal((await stopped.db.prepare("SELECT data FROM larder_records WHERE kind='reportSchedules' AND id=?").bind(due.id).first()).data,before,termination+' must stop generation across restart')
      assert.equal(stopped.outboundCount(),noSend)
    }finally{await stopped.close()}
  }
})

const checkUnvaluedProductionLotsKeepWeightedAverageUntil = ['COST-001 unvalued production lots keep weighted average until an actual valuation is approved',async t=>{
  const h=await installation();t.after(()=>h.close());await zeroCostPolicy(h)
  const location=await h.command('location.save',{name:'synthetic-larder-540'}),raw=await h.command('item.save',{sku:'synthetic-larder-541',name:'Raw',kind:'buy',baseUnit:'each'}),product=await h.command('item.save',{sku:'synthetic-larder-542',name:'Product',kind:'make',baseUnit:'each',standardCost:'10'})
  await h.command('opening.record',{locationId:location.id,countedOn:'2026-10-01',countedBy:'synthetic-larder-543',valuationBasis:'supplier-invoice',evidence:evidence(),lines:[{itemId:raw.id,quantity:'4',unitCost:'10'},{itemId:product.id,quantity:'2',unitCost:'30'}]})
  await h.command('bom.revise',{itemId:product.id,components:[{itemId:raw.id,quantity:'1'}]})
  const job=await costJob(h,product,location,'2',[{itemId:raw.id,locationId:location.id,quantity:'2'}],'2','0','synthetic-larder-544')
  const customer=await h.command('party.save',{name:'synthetic-larder-545',kind:'customer'}),order=await h.command('so.quote',{customerId:customer.id,promiseDate:new Date().toISOString().slice(0,10),lines:[{itemId:product.id,quantity:'2',unitPrice:'50'}]})
  await h.command('so.confirm',{orderId:order.id,version:order.version})
  const ship=async()=>{let r=await h.command('shipment.pick',{orderId:order.id,lines:[{lineId:order.lines[0].id,locationId:location.id,lotId:job.outputs[0].lotId,quantity:'1'}]});r=await h.command('shipment.pack',{shipmentId:r.id,version:r.version,packages:1});return h.command('shipment.ship',{shipmentId:r.id,version:r.version,carrier:'synthetic-larder-546'})}
  const first=await ship(),before=(await h.state()).movements
  assert.equal(before.find(m=>m.documentId===first.id&&m.kind==='shipment').unitCost,'20') // (2×30 + 2×10) / 4
  assert.equal((await costReport(h,'margins',`?orderId=${order.id}`)).rows[0].actualCost,null)
  const review=await h.command('costing.valuation.prepare',{workOrderId:job.id,reason:'synthetic-larder-547 exact lot actual cost'})
  assert.equal(review.lines[0].stockValueChange,'10');assert.equal(review.lines[0].consumedValueChange,'-10')
  await h.command('costing.valuation.approve',{valuationId:review.id,version:review.version,reason:'synthetic-larder-548 approved actual basis'})
  assert.deepEqual((await h.state()).movements,before)
  const second=await ship();assert.equal((await h.state()).movements.find(m=>m.documentId===second.id&&m.kind==='shipment').unitCost,'10')
  const report=(await costReport(h,'margins',`?orderId=${order.id}`)).rows[0];assert.equal(report.actualCost,'20.00');assert.equal(report.sources.reduce((n,x)=>n+parse(x.cost),0n),parse('20'))
}]

journey("COST-001 COST-003 manufacturing variances and valuation", [
  checkComponentUsagePriceVariancesReconcileTwoJobs,
  checkApprovedTimeOvertimeServiceCostsRollScrap,
  checkUnvaluedProductionLotsKeepWeightedAverageUntil,
])

async function nestingWorkshop(h, dates = { manufacturedOn: '2026-10-01', expiresOn: '2027-10-01', retestOn: '2027-09-01', storage: 'Dry covered rack' }, received = false) {
  const loc = await h.command('location.save', { name: 'Sheet store' })
  const sheet = await h.command('item.save', { sku: 'synthetic-larder-1', name: 'Steel sheet', kind: 'buy', baseUnit: 'm2' })
  if (received) {
    const supplier = await h.command('party.save', { name: 'synthetic-larder-2000', kind: 'supplier' })
    let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-10-01', reason: 'Controlled sheet source', lines: [{ itemId: sheet.id, quantity: '10', unitPrice: '10' }] })
    po = await h.command('po.approve', { poId: po.id, version: po.version })
    await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-2001', lines: [{ lineId: po.lines[0].id, locationId: loc.id, quantity: '10', lot: 'synthetic-larder-2', dates }] })
  } else {
  await h.command('opening.record', { locationId: loc.id, countedOn: '2026-10-01', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: sheet.id, quantity: '10', unitCost: '10', lot: 'synthetic-larder-2', dates }] })
  }
  const customer = await h.command('party.save', { name: 'Sheet customer', kind: 'customer' }), jobs = []
  for (let i = 0; i < 3; i++) {
    const item = await h.command('item.save', { sku: `synthetic-larder-${i + 3}`, name: `Bracket ${i + 1}`, kind: 'make', baseUnit: 'each' })
    await h.command('bom.revise', { itemId: item.id, components: [{ itemId: sheet.id, quantity: '2' }], routing: [{ name: 'Cut', workCentre: 'Laser', setupMinutes: 20, runMinutes: 1 }] })
    const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: `2026-11-0${i + 1}`, lines: [{ itemId: item.id, quantity: '1', unitPrice: '50' }] })
    await h.command('so.confirm', { orderId: quote.id, version: quote.version })
    const draft = await h.command('plan.draft', { itemId: item.id })
    jobs.push(await h.command('wo.release', { workOrderId: draft.id, version: draft.version }))
  }
  const s = await h.state(), lot = s.lots.find(l => l.itemId === sheet.id)
  const prepare = { materialItemId: sheet.id, reason: 'Cut three customer jobs on one sheet', members: jobs.map(w => ({ workOrderId: w.id, version: w.version, sequence: 1 })) }
  const report = { format: 'larder-nesting-v1', source: { itemId: sheet.id, locationId: loc.id, lotId: lot.id, quantity: '10' }, sharedSetupMinutes: '30', offcut: { quantity: '2', code: 'synthetic-larder-6', locationId: loc.id }, jobs: jobs.map((w, i) => ({ workOrderId: w.id, quantity: '1', materialQuantity: i ? '3' : '2', goodMaterialQuantity: i ? '2.5' : '1.5', setupMinutes: '10' })) }
  const file = report => ({ name: 'nesting.json', content: JSON.stringify(report) })
  return { loc, sheet, lot, jobs, prepare, report, file }
}

const checkThreeOriginalJobsRetainRevisionsAnInert = ['CAP-008 three original jobs retain demand and revisions in an inert nesting review with reconciled yield, offcuts and cost shares', async t => {
  const h = await installation({ now: '2026-10-25T12:00:00.000Z' }); t.after(() => h.close())
  const f = await nestingWorkshop(h)
  const window = { asOf: '2026-11-01T00:00:00Z', days: 7 }
  const unconfigured = await h.command('nest.prepare', f.prepare)
  const noCapacity = await h.command('nest.import', { groupId: unconfigured.id, version: unconfigured.version, file: f.file(f.report), capacity: window })
  assert.equal(noCapacity.review.capacity.feasible, false)
  assert.equal(noCapacity.review.capacity.combinedOperation, null)
  assert.ok(noCapacity.review.capacity.conflicts.some(c => /machine/.test(c.reason)))
  const owner = (await h.state()).actor
  await h.command('capacity.machine', capacityCalendar('Laser'))
  await h.command('capacity.labor', capacityCalendar('Nesting operator', { operatorIds: [owner.id], skills: [] }))
  const before = await h.invariant()
  const group = await h.command('nest.prepare', f.prepare)
  assert.deepEqual(group.members.map(m => [m.workOrderId, m.bomId, m.bomRevision, m.requiredBy, m.reason]), f.jobs.map(w => [w.id, w.bomId, w.bomRevision, w.requiredBy, w.reason]))
  const payload = { groupId: group.id, version: group.version, file: f.file(f.report), capacity: window }
  const imported = await h.send('nest.import', payload)
  assert.equal(imported.res.status, 200, JSON.stringify(imported.body))
  const reviewed = imported.body.result, r = reviewed.review
  assert.equal(reviewed.status, 'review'); assert.equal(r.approvalEnabled, true)
  assert.deepEqual([r.materialYield, r.scrapQuantity, r.materialCost, r.offcut.materialCost, r.source.materialCost], ['0.65', '1.5', '80', '20', '100'])
  assert.deepEqual(r.jobs.map(j => [j.materialCost, j.setupMinutes]), [['20', '10'], ['30', '10'], ['30', '10']])
  assert.deepEqual([r.baselineSetupMinutes, r.sharedSetupMinutes], ['60', '30'])
  assert.equal(r.capacity.feasible, true)
  assert.equal(r.capacity.bookingEnabled, false)
  assert.equal(r.capacity.changedPromiseCount, 0)
  assert.equal(r.capacity.before.operations.reduce((n, o) => n + o.occupiedMinutes, 0), 63)
  assert.equal(r.capacity.combinedOperation.occupiedMinutes, 33)
  assert.equal(r.capacity.combinedOperation.setupMinutes, 30)
  assert.equal(r.capacity.combinedOperation.operatorId, owner.id)
  assert.equal(r.capacity.combinedOperation.machine, 'Laser')
  assert.deepEqual(r.capacity.allocations.map(a => [a.workOrderId, a.bomRevision, a.requiredBy]), f.jobs.map(w => [w.id, w.bomRevision, w.requiredBy]))
  assert.ok(r.capacity.allocations.every(a => a.after === r.capacity.combinedOperation.endsAt))
  assert.equal(await (await h.request(`/api/larder/attachments/${reviewed.original.id}`)).text(), payload.file.content)
  assert.deepEqual((await h.send('nest.import', payload, { commandId: imported.commandId })).body, imported.body)
  await h.command('nest.import', { ...payload, file: f.file({ ...f.report, sharedSetupMinutes: '31' }) }, { commandId: imported.commandId, error: 'IDEMPOTENCY' })
  const after = await h.invariant()
  for (const k of ['movements', 'reservations', 'workOrders', 'salesOrders', 'scheduleBookings', 'schedulePolicies']) assert.deepEqual(after[k], before[k], k)
  const archive = await (await h.request('/api/larder/archive')).json(), csv = await (await h.request('/api/larder/archive.csv')).text()
  assert.deepEqual(archive.records.workGroups, after.workGroups); assert.ok(csv.includes('records.workGroups'))
  const target = await installation(); t.after(() => target.close())
  const restored = await (await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })).json()
  assert.equal(restored.ok, true, JSON.stringify(restored)); assert.deepEqual((await target.state()).workGroups, after.workGroups)
  assert.deepEqual((await target.state()).movements, after.movements)
  assert.equal(await (await target.request(`/api/larder/attachments/${reviewed.original.id}`)).text(), payload.file.content)
  await h.restart(); assert.deepEqual((await h.state()).workGroups, after.workGroups)
  const protectedGroup = await h.command('nest.prepare', f.prepare)
  await h.command('schedule.protect', { asOf: window.asOf, days: window.days, freezeUntil: window.asOf, manualLocks: [{ workOrderId: f.jobs[0].id, sequence: 1 }], reason: 'synthetic-larder-7 retain existing lock' })
  const protectedBefore = await h.state()
  await h.command('nest.import', { groupId: protectedGroup.id, version: protectedGroup.version, file: f.file(f.report), capacity: window }, { error: 'PROTECTED' })
  const protectedAfter = await h.state()
  for (const key of ['workGroups', 'scheduleBookings', 'schedulePolicies', 'movements', 'version']) assert.deepEqual(protectedAfter[key], protectedBefore[key], key)
}]

const checkInvalidStaleNestingLeavesWorkStockAttachments = ['CAP-008 invalid or stale nesting leaves work, stock and attachments intact', async t => {
  const h = await installation(); t.after(() => h.close())
  const f = await nestingWorkshop(h)
  await h.command('nest.prepare', { ...f.prepare, members: [f.prepare.members[0], f.prepare.members[0]] }, { error: 'DUPLICATE_WORK' })
  await h.command('nest.prepare', { ...f.prepare, members: f.prepare.members.map((m, i) => i ? m : { ...m, sequence: 99 }) }, { error: 'OPERATION' })
  const importGroup = await h.command('nest.prepare', f.prepare)
  const invalid = [
    [{ ...f.report, jobs: f.report.jobs.slice(1) }, 'ALLOCATION'],
    [{ ...f.report, jobs: [f.report.jobs[0], f.report.jobs[0], f.report.jobs[2]] }, 'ALLOCATION'],
    [{ ...f.report, jobs: f.report.jobs.map((j, i) => i ? j : { ...j, quantity: '2' }) }, 'OVER_OUTPUT'],
    [{ ...f.report, jobs: f.report.jobs.map((j, i) => i ? j : { ...j, goodMaterialQuantity: '3' }) }, 'ALLOCATION'],
    [{ ...f.report, offcut: { ...f.report.offcut, quantity: '3' } }, 'ALLOCATION'],
    [{ ...f.report, sharedSetupMinutes: '31' }, 'ALLOCATION'],
    [{ ...f.report, source: { ...f.report.source, quantity: '11' } }, 'INSUFFICIENT_STOCK'],
  ]
  const before = await h.state(), archive = await (await h.request('/api/larder/archive')).json()
  for (const capacity of [null, false, [], { asOf: 'not-a-time', days: 7 }, { asOf: '2026-11-01T00:00:00Z', days: 61 }]) await h.command('nest.import', { groupId: importGroup.id, version: importGroup.version, file: f.file(f.report), capacity }, { error: 'INPUT' })
  for (const [report, error] of invalid) await h.command('nest.import', { groupId: importGroup.id, version: importGroup.version, file: f.file(report) }, { error })
  const after = await h.state()
  for (const key of Object.keys(archive.records)) assert.deepEqual(after[key], before[key], key)
  for (const key of ['version', 'movements', 'reservations', 'commands']) assert.deepEqual(after[key], before[key], key)
  assert.deepEqual((await (await h.request('/api/larder/archive')).json()).attachments, archive.attachments)

  // Approval also refuses to post an invalid nest or one whose inputs changed.
  const duplicateGroup = await h.command('nest.prepare', f.prepare)
  const duplicateReport = { ...f.report, offcut: { ...f.report.offcut, code: f.lot.code } }
  const duplicateReview = await h.command('nest.import', { groupId: duplicateGroup.id, version: duplicateGroup.version, file: f.file(duplicateReport) })
  const original = await h.state()
  await h.command('nest.approve', { groupId: duplicateReview.id, version: duplicateReview.version, reason: 'Duplicate recovery code' }, { error: 'DUPLICATE_LOT' })
  const unchanged = await h.state()
  for (const key of ['workOrders', 'movements', 'reservations', 'lots', 'workGroups']) assert.deepEqual(unchanged[key], original[key], key)
  const group = await h.command('nest.prepare', f.prepare)
  // The review can describe observed usage, but it cannot take another job's reservation.
  const impossible = { ...f.report, jobs: f.report.jobs.map((j, i) => ({ ...j, materialQuantity: i ? '1' : '6', goodMaterialQuantity: '1' })) }
  const review = await h.command('nest.import', { groupId: group.id, version: group.version, file: f.file(impossible) })
  const beforeApproval = await h.state()
  await h.command('nest.approve', { groupId: review.id, version: review.version, reason: 'Cannot take reserved material' }, { error: 'RESERVED_STOCK' })
  const afterApproval = await h.invariant()
  for (const k of ['workGroups', 'movements', 'reservations', 'workOrders', 'lots']) assert.deepEqual(afterApproval[k], beforeApproval[k], k)
  await h.command('item.save', { sku: 'synthetic-larder-10', name: 'Concurrent record', kind: 'buy', baseUnit: 'each' })
  await h.command('nest.approve', { groupId: review.id, version: review.version, reason: 'Stale review' }, { error: 'STALE' })

  // Issuing a component also invalidates a group that is still awaiting import.
  const pending = await h.command('nest.prepare', f.prepare)
  await h.command('wo.issue', { workOrderId: f.jobs[0].id, lines: [{ itemId: f.sheet.id, locationId: f.loc.id, lotId: f.lot.id, quantity: '1' }] })
  await h.command('nest.import', { groupId: pending.id, version: pending.version, file: f.file(f.report) }, { error: 'STALE' })
  const current = (await h.state()).workOrders.find(w => w.id === f.jobs[0].id)
  await h.command('nest.prepare', { ...f.prepare, members: f.prepare.members.map((m, i) => i ? m : { ...m, version: current.version }) }, { error: 'STATE' })
}]

const checkNestingPreparationObeysLiveRolesLocationScope = ['CAP-008 nesting preparation obeys live roles, location scope and cost restrictions including replay', async t => {
  const h = await installation(); t.after(() => h.close())
  const f = await nestingWorkshop(h), planner = await h.person('nest-planner@example.test', 'planner'), warehouse = await h.person('nest-warehouse@example.test', 'warehouse')
  await warehouse.run('nest.prepare', f.prepare, { error: 'FORBIDDEN' })
  assert.equal((await h.send('nest.prepare', f.prepare, { as: '' })).res.status, 401)
  const outsider = await h.person('nest-outsider@example.test', 'planner')
  const prepared = await h.send('nest.prepare', f.prepare, { as: planner.cookie })
  assert.equal(prepared.res.status, 200, JSON.stringify(prepared.body))
  await outsider.run('nest.cancel', { groupId: prepared.body.result.id, version: 1, reason: 'Not my review' }, { error: 'FORBIDDEN' })
  const other = await h.command('location.save', { name: 'Other site' })
  await h.command('member.scope', { operatorId: planner.id, locations: [f.loc.id] })
  const scopedBefore = await h.state()
  await planner.run('nest.import', { groupId: prepared.body.result.id, version: 1, file: f.file(f.report), capacity: { asOf: '2026-11-01T00:00:00Z', days: 7 } }, { error: 'FORBIDDEN' })
  assert.deepEqual((await h.state()).workGroups, scopedBefore.workGroups)
  await h.command('member.scope', { operatorId: planner.id, locations: [other.id] })
  await planner.run('nest.prepare', f.prepare, { error: 'FORBIDDEN' })
  await planner.run('nest.prepare', f.prepare, { commandId: prepared.commandId, error: 'FORBIDDEN' })
  assert.equal((await h.state(planner.cookie)).workGroups.length, 0)
  await h.command('member.scope', { operatorId: planner.id, locations: null, costsRestricted: true })
  await planner.run('nest.prepare', f.prepare, { error: 'FORBIDDEN' })
  await h.command('member.scope', { operatorId: planner.id, locations: null, costsRestricted: false })
  await h.command('role.set', { operatorId: planner.id, role: 'warehouse' })
  await planner.run('nest.prepare', f.prepare, { error: 'FORBIDDEN' })
}]

const checkOwnerApprovedNestingConsumesOnceRecoversTraced = ['CAP-008 owner-approved nesting consumes once, recovers a traced offcut and attributes each original output cost', async t => {
  const h = await installation(); t.after(() => h.close())
  const f = await nestingWorkshop(h), agent = await h.person('nest-agent@example.test', 'agent'), manager = await h.person('nest-manager@example.test', 'manager')
  const group = await h.command('nest.prepare', f.prepare)
  const review = await h.command('nest.import', { groupId: group.id, version: group.version, file: f.file(f.report) })
  const before = await h.state(), payload = { groupId: review.id, version: review.version, reason: 'Approve exact observed sheet consumption and recover reusable steel' }
  await agent.run('nest.approve', payload, { error: 'FORBIDDEN' })
  await manager.run('nest.approve', payload, { error: 'FORBIDDEN' })
  const posted = await h.send('nest.approve', payload)
  assert.equal(posted.res.status, 200, JSON.stringify(posted.body)); assert.equal(posted.body.result.status, 'posted')
  const after = await h.invariant()
  assert.equal(after.movements.length - before.movements.length, 5)
  assert.deepEqual(after.workOrders.map(w => w.components[0].issued), ['2', '3', '3'])
  assert.equal(after.positions.find(p => p.lotId === posted.body.result.offcutLotId).quantity, '2')
  const recovered = after.lots.find(l => l.id === posted.body.result.offcutLotId)
  assert.equal(f.lot.dates.expiresOn, '2027-10-01')
  assert.deepEqual(recovered.dates, f.lot.dates)
  assert.equal(after.positions.some(p => p.lotId === f.lot.id), false)
  for (const k of ['scheduleBookings', 'schedulePolicies', 'salesOrders']) assert.deepEqual(after[k], before[k], k)
  assert.deepEqual((await h.send('nest.approve', payload, { commandId: posted.commandId })).body, posted.body)
  await h.command('nest.approve', { ...payload, version: posted.body.result.version }, { error: 'STATE' })
  assert.deepEqual((await h.state()).movements, after.movements)
  const recoveredTrace = await (await h.request(`/api/larder/lots/${posted.body.result.offcutLotId}/trace?direction=upstream`)).json()
  assert.ok(recoveredTrace.rows.some(r => r.basis === 'approved nesting offcut recovery' && r.quantity === '2' && r.value === '20'))
  for (let i = 0; i < f.jobs.length; i++) {
    let work = (await h.state()).workOrders.find(w => w.id === f.jobs[i].id)
    work = await h.command('wo.output', { workOrderId: work.id, version: work.version, quantity: '1', locationId: f.loc.id, lot: `synthetic-larder-${i + 7}` })
    work = await h.command('wo.close', { workOrderId: work.id, version: work.version })
    assert.equal(work.cost.materials, i ? '30' : '20')
    assert.equal(work.nestingGroups[0].materialCost, work.cost.materials)
    const trace = await (await h.request(`/api/larder/lots/${work.outputs[0].lotId}/trace?direction=upstream`)).json()
    assert.ok(trace.nodes.some(n => n.id === `workOrders:${work.id}`))
    assert.ok(trace.rows.some(r => r.basis === 'approved nesting allocation to original job' && r.value === work.cost.materials))
    assert.deepEqual(work.demandSources, f.jobs[i].demandSources)
  }
  const archive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  assert.equal((await (await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })).json()).ok, true)
  assert.deepEqual((await target.state()).workGroups, (await h.state()).workGroups)
  assert.deepEqual((await target.state()).movements, (await h.state()).movements)
  assert.deepEqual((await target.state()).lots.find(l => l.id === recovered.id).dates, f.lot.dates)
}]


const checkControlledSourceRecoveryRequiresCurrentEvidenceQuarantines = ['CAP-008 controlled source recovery requires current evidence, quarantines independent offcuts and preserves exact genealogy through reuse, restart and inert restore', async t => {
  const makePlan = async (h, itemId) => {
    const plan = await h.command('quality.plan.save', { itemId, stage: 'receipt', name: 'Sheet inspection', required: true, sampleSize: 1, measurements: [{ name: 'Surface', unit: 'score', target: '1', lower: '1', upper: '1' }], attachments: [evidence('Incoming sheet surface check')] })
    return h.command('quality.plan.approve', { planId: plan.id, version: plan.version })
  }
  const unchanged = async (h, before, label) => {
    const after = await h.state()
    for (const key of ['version', 'workGroups', 'lots', 'movements', 'positions', 'reservations', 'workOrders', 'approvals', 'commands']) assert.deepEqual(after[key], before[key], label + ':' + key)
  }
  // Expired sources, missing required documents and missing or failed source
  // inspections cannot even create a review or an original-file attachment.
  for (const mode of ['expired', 'certificate', 'inspection']) {
    const h = await installation({ now: '2026-10-25T12:00:00.000Z' }); t.after(() => h.close())
    const f = await nestingWorkshop(h, mode === 'expired' ? { manufacturedOn: '2019-01-01', expiresOn: '2020-01-01' } : undefined, mode !== 'inspection')
    if (mode === 'certificate') await h.command('certificate.requirements', { itemId: f.sheet.id, types: ['coa'], note: 'Incoming evidence required' })
    const plan = mode === 'inspection' ? await makePlan(h, f.sheet.id) : null
    const group = await h.command('nest.prepare', f.prepare), before = await h.state(), archive = await (await h.request('/api/larder/archive')).json()
    const payload = { groupId: group.id, version: group.version, file: f.file(f.report) }
    await h.command('nest.import', payload, { error: { expired: 'QUALITY_HOLD', certificate: 'CERTIFICATE_REQUIRED', inspection: 'RETEST' }[mode] })
    await unchanged(h, before, mode)
    assert.deepEqual((await (await h.request('/api/larder/archive')).json()).attachments, archive.attachments)
    if (plan) {
      await h.command('quality.inspect', { planId: plan.id, planVersion: plan.version, lotId: f.lot.id, samples: { Surface: ['0'] }, evidence: [evidence('Damaged surface')] })
      const heldGroup = await h.command('nest.prepare', f.prepare), held = await h.state()
      await h.command('nest.import', { ...payload, groupId: heldGroup.id, version: heldGroup.version }, { error: 'QUALITY_HOLD' })
      await unchanged(h, held, 'failed source inspection')
      const hold = held.qualityHolds.find(x => x.subjectId === f.lot.id)
      await h.command('quality.inspect', { planId: plan.id, planVersion: plan.version, lotId: f.lot.id, samples: { Surface: ['1'] }, evidence: [evidence('Opening source retested')] })
      await h.command('quality.release', { holdId: hold.id, version: hold.version, reason: 'Opening source passed its current plan', evidence: [evidence('Source release record')] })
      const freshGroup = await h.command('nest.prepare', f.prepare)
      assert.equal((await h.command('nest.import', { ...payload, groupId: freshGroup.id, version: freshGroup.version })).status, 'review')
    }
  }
  const h = await installation({ now: '2026-10-25T12:00:00.000Z' }); t.after(() => h.close())
  const start = '2026-10-25T12:00:00Z'
  await h.command('schedule.protect', { asOf: start, days: 14, freezeUntil: start, manualLocks: [], reason: 'Review stock changes against the current plan' })
  const f = await nestingWorkshop(h, undefined, true)
  assert.ok((await h.state()).schedulePlans.some(plan => plan.event?.type === 'receipt.create'))
  const warehouse = await h.person(['synthetic-larder-2002', 'example.test'].join('@'), 'warehouse')
  const agent = await h.person(['synthetic-larder-2003', 'example.test'].join('@'), 'agent')
  await h.command('certificate.requirements', { itemId: f.sheet.id, types: ['coa'], note: 'Exact lot certificate required' })
  const plan = await makePlan(h, f.sheet.id)
  const certify = async lot => {
    const doc = await warehouse.run('certificate.prepare', { itemId: f.sheet.id, lotId: lot.id, type: 'coa', documentVersion: 'Reviewed recovery record', declaredLot: lot.code, issuer: 'Workshop quality', expiresOn: '2027-10-01', evidence: evidence(`Evidence for ${lot.code}`) })
    return h.command('certificate.approve', { certificateId: doc.id, version: doc.version, note: 'Exact lot and current evidence checked' })
  }
  let sourceDoc = await certify(f.lot)
  const sourceInspection = await h.command('quality.inspect', { planId: plan.id, planVersion: plan.version, lotId: f.lot.id, samples: { Surface: ['1'] }, evidence: [evidence('Source sheet measured')] })
  const review = async () => {
    const group = await h.command('nest.prepare', f.prepare)
    return h.command('nest.import', { groupId: group.id, version: group.version, file: f.file(f.report) })
  }
  const stale = await review()
  await h.command('certificate.revoke', { certificateId: sourceDoc.id, version: sourceDoc.version, note: 'Supplier withdrew source evidence' })
  const revoked = await h.state()
  await h.command('nest.approve', { groupId: stale.id, version: stale.version, reason: 'Old source review' }, { error: 'STALE' })
  await unchanged(h, revoked, 'stale source review')
  const blocked = await h.command('nest.prepare', f.prepare), noEvidence = await h.state()
  await h.command('nest.import', { groupId: blocked.id, version: blocked.version, file: f.file(f.report) }, { error: 'CERTIFICATE_REQUIRED' })
  await unchanged(h, noEvidence, 'revoked source evidence')
  sourceDoc = await certify(f.lot)
  const current = await review(), before = await h.state()
  assert.deepEqual(current.review.source.evidence.certificates.map(d => d.id), [sourceDoc.id])
  assert.deepEqual(current.review.source.evidence.inspections.map(i => i.id), [sourceInspection.id])
  const payload = { groupId: current.id, version: current.version, reason: 'Exact controlled sheet cut and recovery' }
  await agent.run('nest.approve', payload, { error: 'FORBIDDEN' })
  await unchanged(h, before, 'unauthorized physical approval')
  const posted = await h.send('nest.approve', payload), s = await h.invariant()
  assert.equal(posted.res.status, 200, JSON.stringify(posted.body))
  const recovered = s.lots.find(l => l.id === posted.body.result.offcutLotId)
  assert.equal(recovered.parentLotId, f.lot.id); assert.equal(recovered.status, 'quarantined')
  assert.deepEqual(recovered.dates, f.lot.dates)
  assert.deepEqual(s.positions.filter(p => p.lotId === recovered.id).map(p => [p.status, p.quantity]), [['quarantine', '2']])
  assert.deepEqual(f.jobs.map(job => s.workOrders.find(w => w.id === job.id).components[0].issued), ['2', '3', '3'])
  assert.deepEqual(current.review.jobs.map(j => j.materialCost), ['20', '30', '30'])
  assert.deepEqual([current.review.source.materialCost, current.review.materialCost, current.review.offcut.materialCost], ['100', '80', '20'])
  assert.equal(s.certificates.some(d => d.lotId === recovered.id), false)
  assert.equal(s.inspections.some(i => i.subjectId === recovered.id), false)
  for (const key of ['scheduleBookings', 'schedulePolicies', 'salesOrders']) assert.deepEqual(s[key], before[key], key)
  assert.ok(s.schedulePlans.some(plan => plan.event?.commandId === posted.commandId && plan.automation?.status === 'review'))
  assert.deepEqual((await h.send('nest.approve', payload, { commandId: posted.commandId })).body, posted.body)
  assert.deepEqual((await h.state()).movements, s.movements)
  const release = { itemId: f.sheet.id, locationId: f.loc.id, lotId: recovered.id, quantity: '2', decision: 'release', reason: 'Own recovery evidence reviewed' }
  await agent.run('quarantine.decide', release, { error: 'FORBIDDEN' })
  await warehouse.run('quarantine.decide', release, { error: 'CERTIFICATE_REQUIRED' })
  await unchanged(h, s, 'source approval does not release recovered lot')
  const draft = await h.command('wo.draft', { itemId: f.jobs[0].itemId, quantity: '1', requiredBy: '2026-11-04', reason: 'Reuse controlled offcut' })
  const reuse = await h.command('wo.release', { workOrderId: draft.id, version: draft.version })
  const heldBefore = await h.state()
  await h.command('wo.issue', { workOrderId: reuse.id, lines: [{ itemId: f.sheet.id, locationId: f.loc.id, lotId: recovered.id, quantity: '2' }] }, { error: 'INSUFFICIENT_STOCK' })
  await unchanged(h, heldBefore, 'unreleased recovered stock')
  const recoveredDoc = await certify(recovered), ownDocBefore = await h.state()
  await warehouse.run('quarantine.decide', { ...release, evidence: evidence('Recovery release') }, { error: 'RETEST' })
  await unchanged(h, ownDocBefore, 'source inspection does not qualify recovered lot')
  const failed = await h.command('quality.inspect', { planId: plan.id, planVersion: plan.version, lotId: recovered.id, samples: { Surface: ['0'] }, evidence: [evidence('Offcut edge damaged')] })
  const failedBefore = await h.state(), hold = failedBefore.qualityHolds.find(x => x.id === failed.holdId)
  await warehouse.run('quarantine.decide', { ...release, evidence: evidence('Recovery release') }, { error: 'QUALITY_HOLD' })
  await unchanged(h, failedBefore, 'failed offcut inspection')
  await h.command('quality.inspect', { planId: plan.id, planVersion: plan.version, lotId: recovered.id, samples: { Surface: ['1'] }, evidence: [evidence('Offcut edge retested')] })
  await warehouse.run('quality.release', { holdId: hold.id, version: hold.version, reason: 'Retest', evidence: [evidence()] }, { error: 'FORBIDDEN' })
  await h.command('quality.release', { holdId: hold.id, version: hold.version, reason: 'Retest clears hold only', evidence: [evidence()] })
  assert.deepEqual((await h.state()).positions.filter(p => p.lotId === recovered.id).map(p => [p.status, p.quantity]), [['quarantine', '2']])
  await h.command('certificate.revoke', { certificateId: recoveredDoc.id, version: recoveredDoc.version, note: 'Offcut document withdrawn' })
  const revokedOffcut = await h.state()
  await warehouse.run('quarantine.decide', { ...release, evidence: evidence() }, { error: 'CERTIFICATE_REQUIRED' })
  await unchanged(h, revokedOffcut, 'revoked offcut evidence')
  await certify(recovered)
  const newPlan = await makePlan(h, f.sheet.id), superseded = await h.state()
  await warehouse.run('quarantine.decide', { ...release, evidence: evidence() }, { error: 'RETEST' })
  await unchanged(h, superseded, 'superseded plan requires new result')
  await h.command('quality.inspect', { planId: newPlan.id, planVersion: newPlan.version, lotId: recovered.id, samples: { Surface: ['1'] }, evidence: [evidence('Current recovery plan measured')] })
  const measured = await h.state()
  await warehouse.run('quarantine.decide', release, { error: 'EVIDENCE' })
  await unchanged(h, measured, 'missing recovery release record')
  // Restoring quarantine is inert: no inherited approval, issue or release is
  // performed, even though the archive retains every source decision.
  const archive = await (await h.request('/api/larder/archive')).json(), dest = await installation({ now: '2026-10-25T12:00:00.000Z' }); t.after(() => dest.close())
  assert.equal((await dest.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  for (const key of ['movements', 'positions', 'workGroups', 'lots', 'inspections', 'certificates']) assert.deepEqual((await dest.state())[key], measured[key], key)
  await dest.restart()
  assert.deepEqual((await dest.state()).positions, measured.positions)
  await dest.advanceClock('2027-10-02T12:00:00.000Z')
  const expiredRecovery = await dest.state()
  await dest.command('quarantine.decide', { ...release, evidence: evidence() }, { error: 'EXPIRED' })
  await unchanged(dest, expiredRecovery, 'expired restored recovery evidence')
  assert.equal(dest.outboundCount(), 0)
  const released = await h.send('quarantine.decide', { ...release, evidence: evidence('Signed exact offcut release') }, { as: warehouse.cookie })
  assert.equal(released.res.status, 200, JSON.stringify(released.body))
  assert.equal(released.body.result.inspections[0].planId, newPlan.id)
  assert.equal(released.body.result.certificates[0].lotId, recovered.id)
  assert.ok(released.body.result.evidence.sha256)
  const releasedState = await h.state()
  assert.deepEqual(releasedState.positions.filter(p => p.lotId === recovered.id).map(p => [p.status, p.quantity]), [['available', '2']])
  assert.deepEqual((await h.send('quarantine.decide', { ...release, evidence: evidence('Signed exact offcut release') }, { as: warehouse.cookie, commandId: released.commandId })).body, released.body)
  await h.command('role.set', { operatorId: warehouse.id, role: 'viewer' })
  const revokedRole = await h.state()
  await warehouse.run('quarantine.decide', { ...release, evidence: evidence('Signed exact offcut release') }, { commandId: released.commandId, error: 'FORBIDDEN' })
  await unchanged(h, revokedRole, 'revoked release authority replay')
  assert.equal((await h.request('/auth/operator/status', { method: 'POST', body: { operatorId: warehouse.id, status: 'inactive' } })).status, 200)
  const erasure = await (await h.request('/api/larder/retention/operator?operatorId=' + warehouse.id)).json()
  await h.command('erasure.operator', { operatorId: warehouse.id, operatorVersion: erasure.operatorVersion, reviewedVersion: erasure.version, consent: true, reason: 'Anonymize former recovery receiver' })
  const erased = await h.state(), erasedArchive = await (await h.request('/api/larder/archive')).json()
  assert.equal(erasedArchive.people.find(p => p.id === warehouse.id).name, '[erased]')
  assert.equal(JSON.stringify(erasedArchive.commands).includes(['synthetic-larder-2002', 'example.test'].join('@')), false)
  assert.equal((await h.send('quarantine.decide', { ...release, evidence: evidence('Signed exact offcut release') }, { as: warehouse.cookie, commandId: released.commandId })).res.status, 401)
  await unchanged(h, erased, 'erased operator cannot replay release')
  await h.restart()
  assert.deepEqual((await h.state()).movements, releasedState.movements)
  let reused = await h.command('wo.issue', { workOrderId: reuse.id, lines: [{ itemId: f.sheet.id, locationId: f.loc.id, lotId: recovered.id, quantity: '2' }] })
  reused = await h.command('wo.output', { workOrderId: reused.id, version: reused.version, locationId: f.loc.id, quantity: '1', lot: 'synthetic-larder-2004' })
  reused = await h.command('wo.close', { workOrderId: reused.id, version: reused.version })
  assert.equal(reused.cost.materials, '20')
  const trace = await (await h.request(`/api/larder/lots/${reused.outputs[0].lotId}/trace?direction=upstream`)).json()
  assert.ok(trace.rows.some(r => r.basis === 'approved nesting offcut recovery' && r.quantity === '2' && r.value === '20'))
  assert.ok(trace.nodes.some(n => n.lotId === f.lot.id))
  await h.invariant()
}]

journey("CAP-008 nesting, clearance and traced offcut recovery", [
  checkThreeOriginalJobsRetainRevisionsAnInert,
  checkInvalidStaleNestingLeavesWorkStockAttachments,
  checkNestingPreparationObeysLiveRolesLocationScope,
  checkOwnerApprovedNestingConsumesOnceRecoversTraced,
  checkControlledSourceRecoveryRequiresCurrentEvidenceQuarantines,
])

async function allocationWorkshop(h, received = '10') {
  const loc = await h.command('location.save', { name: 'synthetic-larder-1400 receipt rack' })
  const item = await h.command('item.save', { sku: 'synthetic-larder-1401', name: 'Sheet stock', kind: 'buy', baseUnit: 'each', standardCost: '5' })
  const supplier = await h.command('party.save', { name: 'synthetic-larder-1402', kind: 'supplier' })
  const customer = await h.command('party.save', { name: 'synthetic-larder-1403', kind: 'customer' })
  let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-11-01', reason: 'synthetic-larder-1404', lines: [{ itemId: item.id, quantity: received, unitPrice: '5' }] })
  po = await h.command('po.approve', { poId: po.id, version: po.version })
  const receipt = await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-1405', lines: [{ lineId: po.lines[0].id, locationId: loc.id, quantity: received, lot: 'synthetic-larder-1406' }] })
  const orders = []
  for (let i = 0; i < 2; i++) {
    let order = await h.command('so.quote', { customerId: customer.id, promiseDate: `2026-11-0${5 + i}`, lines: [{ itemId: item.id, quantity: '8', unitPrice: '12' }] })
    order = await h.command('so.confirm', { orderId: order.id, version: order.version, reserve: false })
    orders.push(order)
  }
  await h.command('so.reserve', { orderId: orders[0].id })
  await h.command('so.reserve', { orderId: orders[1].id })
  return { loc, item, receipt, orders, payload: { receiptId: receipt.id, itemId: item.id, locationId: loc.id, reason: 'synthetic-larder-1407 reviewed equal split', allocations: orders.map(order => ({ orderId: order.id, lineId: order.lines[0].id, quantity: '5' })) } }
}

test('DEMAND-005 reviewed receipt split shows displacement, both promises and estimated margins, then atomically reserves exact totals without stock or promise changes', async t => {
  const h = await installation(); t.after(() => h.close())
  const f = await allocationWorkshop(h, '12')
  const initial = await h.command('so.allocationPreview', { ...f.payload, allocations: f.payload.allocations.map((a, i) => ({ ...a, quantity: i ? '2' : '8' })) })
  await h.command('so.allocationApprove', { previewId: initial.id, version: initial.version, reason: 'synthetic-larder-1420 retain two for an unnamed order' })
  let unnamed = await h.command('so.quote', { customerId: f.orders[0].customerId, promiseDate: '2026-11-07', lines: [{ itemId: f.item.id, quantity: '2', unitPrice: '12' }] })
  unnamed = await h.command('so.confirm', { orderId: unnamed.id, version: unnamed.version })
  await h.command('so.reserve', { orderId: unnamed.id })
  await h.command('item.save', { ...f.item, standardCost: '99' })
  const before = await h.invariant(), protectedReservations = before.reservations.filter(r => r.demandId === unnamed.id)
  assert.deepEqual(protectedReservations.map(r => r.quantity), ['2'])
  assert.equal(before.items.find(i => i.id === f.item.id).standardCost, '99')
  const preview = await h.command('so.allocationPreview', f.payload)
  assert.equal(preview.changedPromiseCount, 0)
  assert.deepEqual(preview.effects.map(e => [e.before, e.after, e.displaced, e.promiseDate, e.estimatedMarginBefore, e.estimatedMarginAfter]), [['8', '5', '3', '2026-11-05', '56', '35'], ['2', '5', '0', '2026-11-06', '14', '35']])
  assert.deepEqual([preview.totalBefore, preview.totalAfter, preview.acceptedQuantity], ['10', '10', '12'])
  assert.deepEqual((await h.state()).reservations, before.reservations)
  const payload = { previewId: preview.id, version: preview.version, reason: 'synthetic-larder-1408 owner approves exact split' }
  const approved = await h.command('so.allocationApprove', payload, { commandId: 'synthetic-larder-1409-approve' })
  const after = await h.invariant()
  assert.equal(approved.status, 'approved')
  assert.deepEqual(after.reservations.filter(r => r.demandId !== unnamed.id).map(r => r.quantity).sort(), ['5', '5'])
  assert.deepEqual(after.reservations.filter(r => r.demandId === unnamed.id), protectedReservations)
  assert.equal(approved.approvedBy, after.actor.id)
  assert.equal(approved.approvalReason, payload.reason)
  const audit = await (await h.request('/api/larder/audit?commandId=synthetic-larder-1409-approve')).json()
  const decision = audit.entries.find(e => e.subjectId === approved.id && e.commandType === 'so.allocationApprove')
  assert.deepEqual([decision.actorId, decision.actorRole, decision.reason, decision.after.approvedBy, decision.after.approvalReason], [after.actor.id, 'owner', payload.reason, after.actor.id, payload.reason])
  assert.deepEqual(after.salesOrders.map(o => o.promiseDate), before.salesOrders.map(o => o.promiseDate))
  assert.deepEqual(after.movements, before.movements)
  assert.deepEqual(await h.command('so.allocationApprove', payload, { commandId: 'synthetic-larder-1409-approve' }), approved)
  const archived = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  const csv = await (await h.request('/api/larder/archive.csv')).text(), decoded = { records: {} }
  for (const match of csv.matchAll(/^"((?:[^"]|"")*)","((?:[^"]|"")*)","((?:[^"]|"")*)"\r?$/gm)) {
    const [section, index, value] = match.slice(1).map(v => v.replaceAll('""', '"'))
    if (section === 'section') continue
    const root = section.startsWith('records.') ? decoded.records : decoded, key = section.startsWith('records.') ? section.slice(8) : section
    if (index === '') root[key] = JSON.parse(value); else root[key][Number(index)] = JSON.parse(value)
  }
  decoded.exportedAt = archived.exportedAt
  assert.deepEqual(decoded, archived)
  assert.deepEqual(decoded.records.approvals.find(a => a.id === approved.id), approved)
  const outbound = target.outboundCount()
  assert.equal((await target.request('/api/larder/archive/restore', { method: 'POST', body: decoded })).status, 200)
  assert.equal(target.outboundCount(), outbound)
  assert.deepEqual((await target.state()).approvals, after.approvals)
  assert.deepEqual((await target.invariant()).reservations, after.reservations)
  await h.restart(); assert.deepEqual((await h.state()).reservations, after.reservations)
})

test('DEMAND-005 stale, overallocated, duplicated and picked receipt splits refuse without changing hard reservations', async t => {
  const h = await installation(); t.after(() => h.close())
  const f = await allocationWorkshop(h), before = await h.invariant()
  await h.command('so.allocationPreview', { ...f.payload, allocations: f.payload.allocations.map(a => ({ ...a, quantity: '8' })) }, { error: 'INSUFFICIENT_STOCK' })
  await h.command('so.allocationPreview', { ...f.payload, allocations: [f.payload.allocations[0], f.payload.allocations[0]] }, { error: 'INPUT' })
  const preview = await h.command('so.allocationPreview', f.payload)
  await h.command('shipment.pick', { orderId: f.orders[0].id, lines: [{ lineId: f.orders[0].lines[0].id, locationId: f.loc.id, quantity: '6' }] })
  await h.command('so.allocationApprove', { previewId: preview.id, version: preview.version, reason: 'synthetic-larder-1410' }, { error: 'STALE' })
  await h.command('so.allocationPreview', f.payload, { error: 'PICKED_COMMITMENT' })
  assert.deepEqual((await h.invariant()).reservations, before.reservations)
})

test('DEMAND-005 sales, planners, managers and agents cannot take reservation approval authority through the command API', async t => {
  const h = await installation(); t.after(() => h.close())
  const f = await allocationWorkshop(h)
  const people = []
  for (const role of ['sales', 'planner', 'manager', 'agent']) {
    const person = await h.person(`synthetic-larder-1411-${role}@example.test`, role)
    people.push(person)
    await person.run('so.allocationPreview', f.payload, { error: 'FORBIDDEN' })
  }
  const preview = await h.command('so.allocationPreview', f.payload)
  for (const person of people) await person.run('so.allocationApprove', { previewId: preview.id, version: preview.version, reason: 'synthetic-larder-1413' }, { error: 'FORBIDDEN' })
  assert.deepEqual((await h.invariant()).reservations.map(r => r.quantity).sort(), ['2', '8'])
})


test('Cited variance explanations require exact owner consent and capped single sends, retain repeat causes and compare approved future work without rewriting history', async t => {
  const requests = []
  let invalid = false
  const h = await installation({ now: '2026-10-25T12:00:00.000Z', modelEdge: async request => {
    const payload = await request.json(); requests.push(payload)
    const evidence = JSON.parse(payload.messages.find(m => m.role === 'user').content)
    const observations = [{ factIds: invalid ? ['UNKNOWN'] : evidence.facts.filter(f => f.label.includes('Job actual') || f.label.includes('Comparable')).map(f => f.id), hypothesis: 'Repeated scrap and overtime are associated with higher allocated costs; the cause needs investigation.', experiment: 'Engineer reviews a future routing trial and measures its next completed job.' }]
    return payload.provider ? Response.json({ id: 'synthetic-larder-814-router', usage: { prompt_tokens: 2400, completion_tokens: 300, cost: 0.00039 }, choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ function: { name: 'explain_variance', arguments: JSON.stringify({ observations }) } }] } }] }) : Response.json({ id: 'synthetic-larder-814-model', stop_reason: 'tool_use', usage: { input_tokens: 2400, output_tokens: 300 }, content: [{ type: 'tool_use', name: 'explain_variance', input: { observations } }] })
  } }); t.after(() => h.close())
  const fixture = await varianceFixture(h), reason = 'synthetic-larder-814 exact source analysis'
  const prepare = () => h.command('variance.prepare', { orderId: fixture.order.id, tokenCap: 44000, usdCap: '0.02', reason })
  let a = await prepare()
  const agent = await h.person('synthetic-larder-814-agent@example.test', 'agent'), accounts = await h.person('synthetic-larder-814-accounts@example.test', 'accounts')
  for (const who of [agent, accounts]) {
    await who.run('variance.prepare', { orderId: fixture.order.id, tokenCap: 44000, usdCap: '0.02', reason }, { error: 'FORBIDDEN' })
    assert.deepEqual((await h.state(who.cookie)).varianceAnalyses, [])
    assert.equal((await h.request(`/api/larder/costing/explanations/${a.id}/sources/${encodeURIComponent(a.evidence.sources[0].key)}`, { as: who.cookie })).status, 403)
  }
  await h.command('variance.run', { analysisId: a.id, version: a.version, reason }, { error: 'CONSENT' })
  await h.command('variance.prepare', { orderId: fixture.order.id, tokenCap: 20, usdCap: '0.02', reason }, { error: 'CAP' })
  await h.command('variance.prepare', { orderId: fixture.order.id, tokenCap: 44000, usdCap: '0.000001', reason }, { error: 'CAP' })
  await h.command('variance.consent', { analysisId: a.id, version: a.version, digest: a.evidence.digest, destination: 'synthetic-larder-814 unauthorized destination', acceptProviderRetention: true, reason }, { error: 'CONSENT' })
  assert.equal(requests.length, 0)
  const consent = a => h.command('variance.consent', { analysisId: a.id, version: a.version, digest: a.evidence.digest, destination: a.destination, acceptProviderRetention: true, reason })
  const heldAnalysis = await consent(await prepare())
  const hold = await h.command('retention.hold', { kind: 'varianceAnalyses', recordId: heldAnalysis.id, reason: 'Preserve source and approval evidence' })
  await h.command('variance.run', { analysisId: heldAnalysis.id, version: heldAnalysis.version, reason }, { error: 'LEGAL_HOLD' })
  await accounts.run('variance.revoke', { analysisId: heldAnalysis.id, version: heldAnalysis.version, reason }, { error: 'FORBIDDEN' })
  await h.command('variance.revoke', { analysisId: heldAnalysis.id, version: heldAnalysis.version + 1, reason }, { error: 'STALE' })
  const revokePayload = { analysisId: heldAnalysis.id, version: heldAnalysis.version, reason }
  const revoked = await h.command('variance.revoke', revokePayload, { commandId: 'synthetic-larder-held-revoke' })
  assert.equal(revoked.status, 'revoked', 'A legal hold must never prevent withdrawal of model-disclosure consent')
  const { status, version, revokedAt, revokeReason, ...retainedEvidence } = revoked
  const { status: priorStatus, version: priorVersion, ...originalEvidence } = heldAnalysis
  assert.deepEqual(retainedEvidence, originalEvidence, 'Revocation preserves all held source, destination and prior consent evidence')
  assert.equal(version, priorVersion + 1)
  assert.deepEqual(await h.command('variance.revoke', revokePayload, { commandId: 'synthetic-larder-held-revoke' }), revoked)
  await h.restart()
  await h.command('variance.run', { analysisId: revoked.id, version: revoked.version, reason }, { error: 'CONSENT' })
  assert.equal((await h.state()).retentionHolds.find(r => r.id === hold.id).active, true)
  const preserved = await (await h.request('/api/larder/archive')).json()
  assert.deepEqual(preserved.records.varianceAnalyses.find(r => r.id === revoked.id), revoked)
  assert.equal(requests.length, 0)
  a = await consent(a)
  const changed = await h.command('costing.orderCharge', { orderId: fixture.order.id, lineId: fixture.order.lines[0].id, kind: 'fee', amount: '1', refundable: false, evidence: evidence('synthetic-larder-814 actual charge'), reason })
  await h.command('variance.run', { analysisId: a.id, version: a.version, reason }, { error: 'STALE' })
  assert.equal(requests.length, 0)
  a = await consent(await prepare())
  const payload = { analysisId: a.id, version: a.version, reason }, commandId = 'synthetic-larder-814-single-send'
  a = await h.command('variance.run', payload, { commandId })
  assert.equal(a.status, 'complete', a.error); assert.equal(requests.length, 1)
  await h.command('variance.run', payload, { commandId }); assert.equal(requests.length, 1)
  assert.equal(a.evidence.sourceCount, new Set(a.evidence.facts.flatMap(f => f.sourceKeys)).size)
  assert.equal(a.evidence.facts.find(f => f.label === 'Comparable production observations').values.jobsWithScrap, 2)
  const job = a.evidence.baselines[0]
  assert.equal(job.materialCost, '30'); assert.equal(job.laborCost, '110'); assert.equal(job.overheadCost, '30'); assert.equal(job.actualCost, '190'); assert.equal(job.costVariance, '140')
  assert.equal(a.evidence.facts.find(f => f.label === 'Order line quoted to actual').values.actualCost, '191.00')
  const sent = JSON.stringify(requests[0])
  assert.doesNotMatch(sent, /synthetic-larder-814 buyer|owner@example|Olive|operatorId|customerId|base64|Synthetic serving/)
  assert.ok(Number(a.usage.usd) <= Number(a.usdCap))
  for (const source of a.evidence.sources) {
    const res = await h.request(`/api/larder/costing/explanations/${a.id}/sources/${encodeURIComponent(source.key)}`)
    assert.equal(res.status, 200); assert.deepEqual(await res.json(), source)
  }
  const before = await (await h.request(`/api/larder/costing/variances?orderId=${fixture.order.id}`)).json()
  const { change, next } = await fixture.improve()
  a = await h.command('variance.followup', { analysisId: a.id, version: a.version, proposalIndex: 0, changeId: change.id, workOrderId: next.id, reason })
  assert.equal(a.followups[0].historicalUnchanged, true); assert.equal(a.followups[0].comparison.after.actualCost, '50')
  assert.deepEqual((await (await h.request(`/api/larder/costing/variances?orderId=${fixture.order.id}`)).json()).jobs, before.jobs)
  const missingOrder = await h.command('so.quote', { customerId: (await h.state()).parties.find(p => p.kind === 'customer').id, promiseDate: '2026-12-01', lines: [{ itemId: fixture.item.id, quantity: '1', unitPrice: '100' }] })
  let incomplete = await h.command('wo.draft', { itemId: fixture.item.id, quantity: '1', requiredBy: '2026-12-01', reason }); incomplete = await h.command('wo.release', { workOrderId: incomplete.id, version: incomplete.version })
  await h.command('costing.link', { orderId: missingOrder.id, lineId: missingOrder.lines[0].id, workOrderId: incomplete.id, quantity: '1', reason })
  const absent = await h.command('variance.prepare', { orderId: missingOrder.id, tokenCap: 44000, usdCap: '0.02', reason })
  assert.ok(absent.evidence.missing.includes('No completed labor or operation time'))
  invalid = true
  let bad = await consent(await prepare()); bad = await h.command('variance.run', { analysisId: bad.id, version: bad.version, reason })
  assert.equal(bad.status, 'failed'); assert.match(bad.error, /unknown citation/)
  invalid = false
  let routed = await h.command('variance.prepare', { provider: 'openrouter', orderId: fixture.order.id, tokenCap: 44000, usdCap: '0.02', reason })
  routed = await consent(routed); routed = await h.command('variance.run', { analysisId: routed.id, version: routed.version, reason })
  assert.equal(routed.status, 'complete', routed.error); assert.equal(routed.providerRequestId, 'synthetic-larder-814-router')
  assert.deepEqual(requests.at(-1).provider.only, ['anthropic']); assert.equal(requests.at(-1).provider.allow_fallbacks, false)
  const pending = await consent(await prepare())
  const archive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  assert.equal((await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  const restored = await target.state()
  assert.equal(restored.varianceAnalyses.find(r => r.id === a.id).followups[0].historicalUnchanged, true)
  assert.equal(restored.varianceAnalyses.find(r => r.id === pending.id).status, 'revoked')
  assert.match(await (await h.request('/api/larder/archive.csv')).text(), /varianceAnalyses/)
})


test('STOCK-004 exact bin-sequenced wave sorts three orders and carries current site scope', async t => {
  const h = await installation({ now: '2026-10-26T12:00:00.000Z' }); t.after(() => h.close())
  const site = await h.command('site.save', { name: 'synthetic-larder-site' }), other = await h.command('site.save', { name: 'synthetic-larder-other' })
  const warehouse = await h.person('synthetic-larder-warehouse@example.test', 'warehouse'), agent = await h.person('synthetic-larder-agent@example.test', 'agent')
  await h.command('member.scope', { operatorId: warehouse.id, sites: [site.id] })
  const bins = []
  for (let i = 0; i < 3; i++) bins.push(await h.command('location.save', { name: `synthetic-larder-bin-${i}`, siteId: site.id, binCode: `B${i}`, binSequence: 3 - i }))
  const excluded = await h.command('location.save', { name: 'synthetic-larder-excluded', siteId: other.id, binCode: 'X', binSequence: 1 })
  const item = await h.command('item.save', { sku: 'synthetic-larder-wave', name: 'Wave item', kind: 'buy', baseUnit: 'each' })
  const customer = await h.command('party.save', { name: 'synthetic-larder-customer', kind: 'customer' })
  const orders = []
  for (const location of [...bins, excluded]) {
    await h.command('opening.record', { locationId: location.id, countedOn: '2026-10-26', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: item.id, quantity: '4', unitCost: '1' }] })
    let order = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-10-26', lines: [{ itemId: item.id, quantity: '4', unitPrice: '5' }] })
    order = await h.command('so.confirm', { orderId: order.id, version: order.version, locationId: location.id })
    orders.push(order)
  }
  const input = { reason: 'Collect and sort three orders', orders: orders.slice(0, 3).map((o, i) => ({ orderId: o.id, lines: [{ lineId: o.lines[0].id, locationId: bins[i].id, quantity: '2' }] })) }
  const excludedInput = { ...input, orders: [input.orders[0], { orderId: orders[3].id, lines: [{ lineId: orders[3].lines[0].id, locationId: excluded.id, quantity: '2' }] }] }
  assert.equal((await h.state(warehouse.cookie)).locations.length, 3)
  await warehouse.run('wave.prepare', excludedInput, { error: 'FORBIDDEN' })
  await agent.run('wave.prepare', input, { error: 'FORBIDDEN' })
  const before = await h.state()
  let wave = await warehouse.run('wave.prepare', input)
  assert.deepEqual(wave.lines.map(l => l.locationId), [...bins].reverse().map(l => l.id))
  assert.deepEqual((await h.state()).movements, before.movements)
  assert.equal((await h.state()).shipments.length, 0)
  await h.command('location.save', { name: 'synthetic-larder-change' })
  await warehouse.run('wave.pick', { waveId: wave.id, version: wave.version, reason: 'Changed review' }, { error: 'STALE' })
  wave = await warehouse.run('wave.prepare', input)
  const commandId = crypto.randomUUID(), payload = { waveId: wave.id, version: wave.version, reason: 'Exact quantities sorted to their orders' }
  const picked = await warehouse.run('wave.pick', payload, { commandId })
  assert.deepEqual(await warehouse.run('wave.pick', payload, { commandId }), picked)
  const state = await h.invariant()
  assert.equal(picked.shipmentIds.length, 3)
  for (const [i, id] of picked.shipmentIds.entries()) {
    const shipment = state.shipments.find(s => s.id === id)
    assert.equal(shipment.orderId, orders[i].id); assert.equal(shipment.lines[0].quantity, '2')
    assert.equal(state.reservations.find(r => r.demandId === orders[i].id).quantity, '4')
    assert.equal(parse(state.reservations.find(r => r.demandId === orders[i].id).quantity) - parse(shipment.lines[0].quantity), parse('2'))
  }
  assert.deepEqual(state.movements, before.movements)
  await warehouse.run('wave.pick', { ...payload, version: picked.version }, { error: 'STATE' })
  await warehouse.run('wave.prepare', { ...input, orders: input.orders.map(o => ({ ...o, lines: o.lines.map(l => ({ ...l, quantity: '3' })) })) }, { error: 'NOT_RESERVED' })
  // Narrowing applies to existing outcomes and their idempotent replay.
  await h.command('member.scope', { operatorId: warehouse.id, sites: [other.id] })
  await warehouse.run('wave.pick', payload, { commandId, error: 'FORBIDDEN' })
  assert.equal((await h.state(warehouse.cookie)).pickWaves.length, 0)
  const archive = await (await h.request('/api/larder/archive')).json(), restored = await installation(); t.after(() => restored.close())
  assert.equal((await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  assert.deepEqual((await restored.state()).pickWaves, state.pickWaves)
})


async function purchasingFixture(h, quarantine = false) {
  const item = await h.command('item.save', { sku: 'synthetic-larder-430', name: 'Return stock', kind: 'buy', baseUnit: 'each' })
  const location = await h.command('location.save', { name: 'synthetic-larder-431' }), supplier = await h.command('party.save', { name: 'synthetic-larder-432', kind: 'supplier' })
  let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-12-01', reason: 'synthetic-larder-433', lines: [{ itemId: item.id, quantity: '10', unitPrice: '2' }] })
  po = await h.command('po.approve', { poId: po.id, version: po.version })
  const receipt = await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-434', lines: [{ lineId: po.lines[0].id, locationId: location.id, quantity: '10', lot: 'synthetic-larder-435', inspection: quarantine ? 'quarantine' : 'accept' }] })
  const current = async () => (await h.state()).purchaseOrders.find(x => x.id === po.id)
  const run = async (type, payload, opts) => h.command(type, { poId: po.id, version: (await current()).version, reason: 'synthetic-larder-436 reviewed', ...payload }, opts)
  return { item, location, supplier, po, receipt, current, run }
}

test('Supplier RMA settles a partial rejected lot with quarantined replacement and reconciled original-bill credit without rewriting stock', async t => {
  const h = await installation(); t.after(() => h.close())
  const p = await purchasingFixture(h, true), agent = await h.person('synthetic-larder-437@example.test', 'agent'), warehouse = await h.person('synthetic-larder-438@example.test', 'warehouse')
  const sent = async () => (await h.state()).movements
  const original = await sent()
  const capture = await p.run('po.bill.capture', { reference: 'synthetic-larder-439', currency: 'USD', lines: [{ lineId: p.po.lines[0].id, quantity: '1', unitPrice: '2' }], evidence: evidence() })
  let billId = capture.bills[0].id
  await p.run('po.bill.resolve', { billId, evidence: evidence('Invoice reviewed against rejected receipt') })
  await p.run('po.bill.approve', { billId })
  const payload = { poId: p.po.id, version: (await p.current()).version, receiptId: p.receipt.id, movementId: p.receipt.lines[0].movementId, quantity: '4', purpose: 'rejected', supplierRma: 'synthetic-larder-440', dueDate: '2099-12-01', reason: 'Rejected surface finish', evidence: evidence() }
  await agent.run('po.claim.open', payload, { error: 'FORBIDDEN' })
  let po = await warehouse.run('po.claim.open', payload), claimId = po.supplierClaims[0].id
  assert.equal(po.supplierClaims[0].ownerId, warehouse.id)
  const ship = { claimId, quantity: '4', stockStatus: 'quarantine', reference: 'synthetic-larder-441', evidence: evidence() }
  await warehouse.run('po.claim.ship', { poId: po.id, version: po.version, reason: 'Return', ...ship }, { error: 'FORBIDDEN' })
  await p.run('po.claim.ship', { ...ship, quantity: '5' }, { error: 'CLAIM_QUANTITY' })
  const id = crypto.randomUUID(), version = (await p.current()).version
  const shipped = await p.run('po.claim.ship', ship, { commandId: id })
  assert.deepEqual(await h.command('po.claim.ship', { poId: po.id, version, reason: 'synthetic-larder-436 reviewed', ...ship }, { commandId: id }), shipped)
  await p.run('po.claim.close', { claimId }, { error: 'CLAIM_OPEN' })
  await p.run('po.claim.replace', { claimId, quantity: '2', lot: 'synthetic-larder-442', reference: 'synthetic-larder-443', evidence: evidence() })
  await p.run('po.claim.credit', { claimId, quantity: '3', amount: '6', billId, reference: 'synthetic-larder-444', evidence: evidence() }, { error: 'CLAIM_QUANTITY' })
  await p.run('po.claim.credit', { claimId, quantity: '2', amount: '4', billId, reference: 'synthetic-larder-444', evidence: evidence() }, { error: 'CREDIT_QUANTITY' })
  const rest = await p.run('po.bill.capture', { reference: 'synthetic-larder-456', currency: 'USD', lines: [{ lineId: p.po.lines[0].id, quantity: '9', unitPrice: '2' }], evidence: evidence() })
  billId = rest.bills.at(-1).id
  await p.run('po.bill.resolve', { billId, evidence: evidence() }); await p.run('po.bill.approve', { billId })
  await p.run('po.claim.credit', { claimId, quantity: '2', amount: '5', billId, reference: 'synthetic-larder-444', evidence: evidence() }, { error: 'CREDIT_VARIANCE' })
  await p.run('po.claim.credit', { claimId, quantity: '2', amount: '4', billId, reference: 'synthetic-larder-444', evidence: evidence() })
  await p.run('po.claim.close', { claimId }, { error: 'CLAIM_OPEN' })
  const batch = await h.command('handoff.prepare', {})
  const credit = batch.lines.find(l => l.claimId === claimId)
  assert.deepEqual([credit.amount, credit.quantity, credit.billId, credit.sourceMovementIds], ['-4', '0', billId, [p.receipt.lines[0].movementId]])
  const ack = await h.command('handoff.acknowledge', { handoffId: batch.id, version: batch.version, entries: [{ lineId: credit.id, ledgerId: 'synthetic-larder-445', amount: '-3' }] })
  await p.run('po.claim.close', { claimId }, { error: 'CLAIM_OPEN' })
  await h.command('handoff.acknowledge', { handoffId: batch.id, version: ack.version, entries: [{ lineId: credit.id, ledgerId: 'synthetic-larder-445', amount: '-4' }] })
  po = await p.run('po.claim.close', { claimId }); assert.equal(po.supplierClaims[0].status, 'closed')
  const state = await h.invariant()
  assert.deepEqual(state.movements.slice(0, original.length), original)
  assert.deepEqual(state.positions.filter(x => x.itemId === p.item.id).map(x => [x.quantity, x.status]).sort(), [['2', 'quarantine'], ['6', 'quarantine']])
  const trace = await (await h.request('/api/larder/lots/' + p.receipt.lines[0].lotId + '/trace?direction=downstream')).json()
  assert.ok(trace.rows.some(x => x.kind === 'supplier-return' && x.quantity === '-4'))
  const replacement = po.supplierClaims[0].replacements[0]
  const relation = trace.rows.filter(x => x.kind === 'supplier replacement')
  assert.deepEqual(relation.map(x => [x.from, x.to, x.quantity, x.movementId, x.originalMovementId, x.claimId, x.reference]),
    [['lot:' + p.receipt.lines[0].lotId, 'lot:' + replacement.lotId, '2', replacement.movementId, p.receipt.lines[0].movementId, claimId, 'synthetic-larder-440']])
  const upstream = await (await h.request('/api/larder/lots/' + replacement.lotId + '/trace?direction=upstream')).json()
  assert.ok(upstream.nodes.some(x => x.lotId === p.receipt.lines[0].lotId))
  const csv = await (await h.request('/api/larder/lots/' + replacement.lotId + '/trace.csv?direction=upstream')).text()
  assert.ok(csv.includes('recorded supplier replacement; quarantined on receipt'))
  assert.ok(csv.includes('synthetic-larder-440'))

  assert.equal(state.pendingHandoff, 0)
  await h.restart(); assert.deepEqual((await p.current()).supplierClaims, po.supplierClaims)
  const archive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  const restore = await target.request('/api/larder/archive/restore', { method: 'POST', body: archive }); assert.equal(restore.status, 200, await restore.text())
  assert.deepEqual((await target.state()).purchaseOrders[0].supplierClaims, po.supplierClaims)
})

test('Supplier invoices retain three-way variances, refuse self-resolution and duplicate bills, and expose incremental billing without invented payment state', async t => {
  const h = await installation(); t.after(() => h.close())
  const p = await purchasingFixture(h), accounts = await h.person('synthetic-larder-446@example.test', 'accounts'), manager = await h.person('synthetic-larder-447@example.test', 'manager')
  const capture = { reference: 'synthetic-larder-448', currency: 'USD', freight: '1', tax: '2', evidence: evidence(), lines: [{ lineId: p.po.lines[0].id, quantity: '4', unitPrice: '3' }] }
  let po = await p.current()
  await manager.run('po.bill.capture', { poId: po.id, version: po.version, reason: 'Capture', ...capture }, { error: 'FORBIDDEN' })
  po = await accounts.run('po.bill.capture', { poId: po.id, version: po.version, reason: 'Capture', ...capture })
  const billId = po.bills[0].id
  assert.deepEqual([po.bills[0].lines[0].priceVariance, po.bills[0].lines[0].acceptedQuantity, po.bills[0].amount], ['1', '10', '15'])
  await accounts.run('po.bill.resolve', { poId: po.id, version: po.version, billId, reason: 'Self', evidence: evidence() }, { error: 'FORBIDDEN' })
  await p.run('po.bill.approve', { billId }, { error: 'STATE' })
  await p.run('po.bill.resolve', { billId, evidence: evidence() })
  po = await p.run('po.bill.approve', { billId })
  assert.equal(po.billingStatus, 'Partially billed'); assert.equal(po.paymentState, 'not connected')
  await p.run('po.bill.capture', capture, { error: 'DUPLICATE_BILL' })
  po = await p.run('po.bill.capture', { ...capture, reference: 'synthetic-larder-449', lines: [{ lineId: p.po.lines[0].id, quantity: '6', unitPrice: '2' }] })
  const second = po.bills[1].id
  await p.run('po.bill.resolve', { billId: second, evidence: evidence() }); po = await p.run('po.bill.approve', { billId: second })
  assert.equal(po.billingStatus, 'Billed'); assert.ok(po.bills.every(b => b.paymentState === 'not connected'))
  await h.invariant()
})

test('Late landed charges allocate exact stock and open WIP corrections by explicit policy, reject stale approval and hand off each correction once', async t => {
  const h = await installation(); t.after(() => h.close())
  const p = await purchasingFixture(h), agent = await h.person('synthetic-larder-450@example.test', 'agent')
  const made = await h.command('item.save', { sku: 'synthetic-larder-451', name: 'Work in progress', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: made.id, components: [{ itemId: p.item.id, quantity: '1' }] })
  let job = await h.command('wo.draft', { itemId: made.id, quantity: '4', requiredBy: '2026-12-02', reason: 'synthetic-larder-452' })
  job = await h.command('wo.release', { workOrderId: job.id, version: job.version })
  await h.command('wo.issue', { workOrderId: job.id, lines: [{ itemId: p.item.id, locationId: p.location.id, quantity: '4', lotId: p.receipt.lines[0].lotId }] })
  const payload = { kind: 'freight', policy: 'quantity', amount: '10.000001', reference: 'synthetic-larder-453', evidence: evidence(), sources: [{ movementId: p.receipt.lines[0].movementId }] }
  let po = await p.run('po.landed.prepare', payload), charge = po.landedCharges[0]
  assert.deepEqual([charge.lines[0].stock, charge.lines[0].wip, charge.lines[0].cogs], ['6', '4.000001', '0'])
  await agent.run('po.landed.approve', { poId: po.id, version: po.version, chargeId: charge.id, reason: 'No authority' }, { error: 'FORBIDDEN' })
  await h.command('party.save', { name: 'synthetic-larder-454', kind: 'customer' })
  await p.run('po.landed.approve', { chargeId: charge.id }, { error: 'STALE' })
  po = await p.run('po.landed.prepare', payload); charge = po.landedCharges.at(-1)
  const original = (await h.state()).movements
  await p.run('po.landed.approve', { chargeId: charge.id })
  const batch = await h.command('handoff.prepare', {})
  const lines = batch.lines.filter(l => l.purchasingCorrectionIds?.some(x => x.startsWith(charge.id)))
  assert.deepEqual(lines.map(l => l.amount), ['6', '4.000001'])
  assert.equal(lines.reduce((n, l) => n + parse(l.amount), 0n), parse('10.000001'))
  assert.deepEqual((await h.state()).movements, original)
  po = await p.run('po.landed.prepare', payload)
  await p.run('po.landed.approve', { chargeId: po.landedCharges.at(-1).id }, { error: 'DUPLICATE_CHARGE' })
  await h.command('handoff.prepare', {}, { error: 'NOTHING_TO_HAND_OFF' })
  po = await p.run('po.landed.prepare', { ...payload, policy: 'weight', amount: '-2', reference: 'synthetic-larder-457', correctsId: charge.id, sources: [{ movementId: p.receipt.lines[0].movementId, weight: '3' }] })
  await p.run('po.landed.approve', { chargeId: po.landedCharges.at(-1).id })
  const correction = await h.command('handoff.prepare', {})
  assert.equal(correction.lines.reduce((n, l) => n + parse(l.amount), 0n), parse('-2'))
  po = await p.run('po.landed.prepare', { ...payload, policy: 'value', amount: '0.01', reference: 'synthetic-larder-455' })
  await p.run('po.landed.approve', { chargeId: po.landedCharges.at(-1).id })
  const penny = await h.command('handoff.prepare', {})
  assert.equal(penny.lines.reduce((n, l) => n + parse(l.amountCents), 0n), parse('0.01'))
  assert.equal(penny.lines.reduce((n, l) => n + parse(l.amount), 0n), parse('0.01'))
  await h.invariant()
})

test('Late landed charges conserve quantity, value and weight allocations across receipts and direct COGS', async t => {
  for (const [policy, amount, weights, expected] of [
    ['quantity', '10', [], [['4', '0'], ['3', '3']]],
    ['value', '26', [], [['8', '0'], ['9', '9']]],
    ['weight', '8', ['1', '3'], [['2', '0'], ['3', '3']]],
  ]) {
    const h = await installation({ now: '2026-10-26T12:00:00.000Z' }); t.after(() => h.close())
    const loc = await h.command('location.save', { name: 'synthetic-larder-819 landed dock' })
    const supplier = await h.command('party.save', { name: 'synthetic-larder-819 supplier', kind: 'supplier' }), customer = await h.command('party.save', { name: 'synthetic-larder-819 customer', kind: 'customer' })
    const items = []
    for (let i = 0; i < 2; i++) items.push(await h.command('item.save', { sku: `synthetic-larder-819-${i}`, name: `Material ${i}`, kind: 'buy', baseUnit: 'each' }))
    let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-11-01', reason: 'Two receipts', lines: items.map((x, i) => ({ itemId: x.id, quantity: String(4 + 2 * i), unitPrice: String(2 + i) })) })
    po = await h.command('po.approve', { poId: po.id, version: po.version })
    const movements = []
    for (const [i, l] of po.lines.entries()) {
      const receipt = await h.command('receipt.create', { poId: po.id, supplierReference: `synthetic-larder-819-delivery-${i}`, lines: [{ lineId: l.id, quantity: l.quantity, locationId: loc.id, lot: `synthetic-larder-819-lot-${i}` }] })
      movements.push(receipt.lines[0].movementId)
    }
    let so = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-11-01', lines: [{ itemId: items[1].id, quantity: '3', unitPrice: '5' }] }); so = await h.command('so.confirm', { orderId: so.id, version: so.version })
    let sh = await h.command('shipment.pick', { orderId: so.id, lines: [{ lineId: so.lines[0].id, locationId: loc.id, quantity: '3' }] }); sh = await h.command('shipment.pack', { shipmentId: sh.id, version: sh.version, packages: 1 }); await h.command('shipment.ship', { shipmentId: sh.id, version: sh.version, carrier: 'synthetic-larder-819 collection' })
    po = (await h.state()).purchaseOrders.find(x => x.id === po.id)
    const before = (await h.state()).movements
    po = await h.command('po.landed.prepare', { poId: po.id, version: po.version, reason: 'Exact late charge', kind: 'freight', policy, amount, reference: `synthetic-larder-819-${policy}`, evidence: evidence(), sources: movements.map((movementId, i) => ({ movementId, ...(weights[i] ? { weight: weights[i] } : {}) })) })
    const charge = po.landedCharges[0]
    assert.deepEqual(charge.lines.map(x => [x.stock, x.cogs]), expected)
    assert.equal(charge.lines.reduce((n,x) => n + parse(x.amount), 0n), parse(amount))
    await h.command('po.landed.approve', { poId: po.id, version: po.version, chargeId: charge.id, reason: 'Owner reviewed allocations' })
    const batch = await h.command('handoff.prepare', {})
    const corrections = batch.lines.filter(x => x.purchasingCorrectionIds?.some(id => id.startsWith(charge.id)))
    assert.equal(corrections.reduce((n,x) => n + parse(x.amount), 0n), parse(amount))
    assert.ok(corrections.some(x => x.type.includes('COGS')))
    assert.deepEqual((await h.invariant()).movements, before)
  }
})

test('Supplier financial state and original evidence obey live cost restrictions', async t => {
  const h = await installation(); t.after(() => h.close())
  const p = await purchasingFixture(h), manager = await h.person('synthetic-larder-819-cost-scope@example.test', 'manager')
  const po = await p.run('po.bill.capture', { reference: 'synthetic-larder-819-private-bill', currency: 'USD', freight: '987.123456', tax: '321.654321', evidence: evidence('Original private financial document'), lines: [{ lineId: p.po.lines[0].id, quantity: '1', unitPrice: '2' }] })
  const file = '/api/larder/attachments/' + po.bills[0].evidence.id
  assert.equal((await h.request(file, { as: manager.cookie })).status, 200)
  await h.command('member.scope', { operatorId: manager.id, costsRestricted: true })
  const state = await h.state(manager.cookie), bill = state.purchaseOrders.find(x => x.id === p.po.id).bills[0]
  assert.deepEqual([bill.freight, bill.tax, bill.amount, bill.lines[0].unitPrice], ['restricted', 'restricted', 'restricted', 'restricted'])
  assert.equal((await h.request(file, { as: manager.cookie })).status, 403)
  await manager.run('po.bill.resolve', { poId: po.id, version: po.version, billId: po.bills[0].id, reason: 'Restricted', evidence: evidence() }, { error: 'FORBIDDEN' })
})

test('Supplier serial replacement keeps one-unit identity, refuses reused and fractional serials, and remains quarantined', async t => {
  const h = await installation({ now: '2026-10-26T12:00:00.000Z' }); t.after(() => h.close())
  const item = await h.command('item.save', { sku: 'synthetic-larder-819-serial', name: 'Sensor', kind: 'buy', baseUnit: 'each', tracking: 'serial' })
  const loc = await h.command('location.save', { name: 'synthetic-larder-819 serial dock' }), supplier = await h.command('party.save', { name: 'synthetic-larder-819 serial supplier', kind: 'supplier' })
  let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-11-01', reason: 'Serialized receipt', lines: [{ itemId: item.id, quantity: '1', unitPrice: '2' }] }); po = await h.command('po.approve', { poId: po.id, version: po.version })
  const receipt = await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-819 receipt', lines: [{ lineId: po.lines[0].id, quantity: '1', locationId: loc.id, serials: ['synthetic-larder-819-original'], inspection: 'quarantine' }] })
  const run = async (type, payload, opts) => h.command(type, { poId: po.id, version: (await h.state()).purchaseOrders.find(x => x.id === po.id).version, reason: 'Exact serial reviewed', ...payload }, opts)
  po = await run('po.claim.open', { receiptId: receipt.id, movementId: receipt.lines[0].movementId, quantity: '1', purpose: 'rejected', supplierRma: 'synthetic-larder-819-rma', dueDate: '2026-11-15', evidence: evidence() })
  const claimId = po.supplierClaims[0].id
  await run('po.claim.ship', { claimId, quantity: '1', stockStatus: 'quarantine', reference: 'synthetic-larder-819-dispatch', evidence: evidence() })
  const payload = { claimId, quantity: '1', lot: 'synthetic-larder-819-new', reference: 'synthetic-larder-819-replacement', evidence: evidence() }
  const before = (await h.state()).movements
  await run('po.claim.replace', { ...payload, lot: 'synthetic-larder-819-original' }, { error: 'DUPLICATE_SERIAL' })
  await run('po.claim.replace', { ...payload, quantity: '0.5' }, { error: 'SERIAL_QUANTITY' })
  assert.deepEqual((await h.state()).movements, before)
  po = await run('po.claim.replace', payload)
  const replacement = po.supplierClaims[0].replacements[0], state = await h.invariant()
  assert.equal(state.lots.find(x => x.id === replacement.lotId).serial, true)
  assert.deepEqual(state.positions.filter(x => x.itemId === item.id).map(x => [x.lotId, x.quantity, x.status]), [[replacement.lotId, '1', 'quarantine']])
})

test('Costed quote preparation reconciles fractional CAD prices, discounts, breaks, USD margin and inert history', async t => {
  const h = await installation({ now: '2026-11-23T00:00:00.000Z' }); t.after(() => h.close())
  const customer = await h.command('party.save', { name: 'Canadian wholesale customer', kind: 'customer' })
  const first = await h.command('item.save', { sku: 'synthetic-larder-928-1', name: 'First part', kind: 'buy', baseUnit: 'each', standardCost: '4' })
  const second = await h.command('item.save', { sku: 'synthetic-larder-928-2', name: 'Second part', kind: 'buy', baseUnit: 'each', standardCost: '2' })
  const order = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-12-01', lines: [{ itemId: first.id, quantity: '1.25', unitPrice: '7' }, { itemId: second.id, quantity: '2.5', unitPrice: '8' }] })
  const payload = { orderId: order.id, version: order.version, currency: 'CAD', usdRate: '0.75', rateDate: '2026-11-23', rateReference: 'Treasury recorded quote 928', validUntil: '2026-12-01', paymentTerms: 'Net 30', discountPercent: '10', freight: '1.23', lines: [{ lineId: order.lines[0].id, unitPrice: '12.3456' }, { lineId: order.lines[1].id, unitPrice: '6', breaks: [{ minimum: '2', unitPrice: '5.555555' }, { minimum: '3', unitPrice: '4' }] }] }
  const prepared = await h.command('so.review', payload), review = prepared.quoteReview
  assert.deepEqual(review.lines.map(line => [line.grossAmount, line.discountAmount, line.amount, line.usdAmount]), [['15.43', '1.54', '13.89', '10.42'], ['13.89', '1.39', '12.50', '9.38']])
  assert.deepEqual([review.currency, review.usdRate, review.rateDate, review.rateReference, review.totalAmount, review.totalUsdAmount, review.estimate.totalCost, review.marginUsdAmount, review.marginAmount, review.marginPercent], ['CAD', '0.75', '2026-11-23', 'Treasury recorded quote 928', '27.62', '20.72', '10.00', '10.72', '14.29', '51.737452'])
  assert.equal(review.lines[1].appliedMinimum, '2'); assert.equal(review.options.length, 0)
  assert.deepEqual(prepared.lines.map(line => line.unitPrice), ['7', '8'])
  await h.command('so.confirm', { orderId: order.id, version: prepared.version }, { error: 'QUOTE_PREPARATION' })
  await h.command('so.review', { ...payload, version: prepared.version, usdRate: '0' }, { error: 'DECIMAL' })
  await h.command('so.review', { ...payload, version: prepared.version, rateReference: '' }, { error: 'INPUT' })
  await h.command('so.review', { ...payload, version: prepared.version, validUntil: '2026-02-30' }, { error: 'INPUT' })
  await h.command('so.review', { ...payload, version: prepared.version, lines: [payload.lines[0], payload.lines[0]] }, { error: 'INPUT' })
  const agent = await h.person('synthetic-larder-928-agent@example.test', 'agent')
  await agent.run('so.review', { ...payload, version: prepared.version }, { error: 'FORBIDDEN' })
  const sales = await h.person('synthetic-larder-928-sales@example.test', 'sales')
  const sent = await h.send('so.review', { ...payload, version: prepared.version }, { as: sales.cookie }); assert.equal(sent.res.status, 200)
  const scopedLocation = await h.command('location.save', { name: 'Sales allowed site' })
  await h.command('member.scope', { operatorId: sales.id, locations: [scopedLocation.id], costsRestricted: true })
  await h.command('so.review', { ...payload, version: prepared.version }, { as: sales.cookie, commandId: sent.commandId, error: 'FORBIDDEN' })
  const restricted = await h.state(sales.cookie)
  assert.equal(restricted.salesOrders.find(row => row.id === order.id).quoteReview, undefined)
  for (const path of ['/api/larder/archive', '/api/larder/archive.csv', '/api/larder/audit.json', '/api/larder/audit.csv']) {
    const denied = await h.request(path, { as: sales.cookie })
    assert.equal(denied.status, 403, path)
    assert.ok(!(await denied.text()).includes(order.id), 'A refused download exposes no reviewed commercial record')
  }
  const current = (await h.state()).salesOrders.find(row => row.id === order.id)
  const edit = { orderId: order.id, version: current.version, promiseDate: '2026-12-01', lines: [{ itemId: first.id, quantity: '1.25', unitPrice: '99' }] }
  // Editing is a separate action after disposition, even if it supplies a reason.
  for (const reason of ['', 'Try to skip explicit discard']) {
    await h.command('so.quote', { ...edit, reason }, { error: 'QUOTE_PREPARATION' })
    assert.deepEqual((await h.state()).salesOrders.find(row => row.id === order.id), current)
  }
  for (const reason of ['', '   ']) {
    await h.command('so.reviewClear', { orderId: order.id, version: current.version, reason }, { error: 'INPUT' })
    assert.deepEqual((await h.state()).salesOrders.find(row => row.id === order.id), current)
  }
  await h.command('so.reviewClear', { orderId: order.id, version: prepared.version, reason: 'Stale review' }, { error: 'STALE' })
  await agent.run('so.reviewClear', { orderId: order.id, version: current.version, reason: 'Agent discard' }, { error: 'FORBIDDEN' })
  await sales.run('so.reviewClear', { orderId: order.id, version: current.version, reason: 'Restricted discard' }, { error: 'FORBIDDEN' })
  const cleared = await h.command('so.reviewClear', { orderId: order.id, version: current.version, reason: 'Return to original USD terms' })
  assert.equal(cleared.quoteReview, null); assert.equal(cleared.quoteReviewHistory.length, 2)
  const disposition = { actorId: current.preparedBy, at: '2026-11-23T00:00:00.000Z', reason: 'Return to original USD terms', orderVersion: current.version, reviewInputVersion: current.quoteReview.inputVersion }
  assert.deepEqual(cleared.quoteReviewHistory.at(-1), { ...current.quoteReview, disposition })
  assert.deepEqual(cleared.lines, order.lines)
  assert.equal(cleared.reviewClearedAt, '2026-11-23T00:00:00.000Z')
  await h.command('so.reviewClear', { orderId: order.id, version: cleared.version, reason: 'Already discarded' }, { error: 'STATE' })
  const audit = await (await h.request('/api/larder/audit?commandType=so.reviewClear')).json()
  assert.ok(audit.entries.some(entry => entry.subjectId === order.id && entry.actorId === disposition.actorId && entry.at === disposition.at && entry.reason === disposition.reason && entry.after.quoteReview === null))
  await h.restart()
  const archive = await (await h.request('/api/larder/archive')).json()
  const target = await installation(); t.after(() => target.close())
  const restored = await target.request('/api/larder/archive/restore', { method: 'POST', body: archive }); assert.equal(restored.status, 200, await restored.text())
  const state = await target.state(), retained = state.salesOrders.find(row => row.id === order.id)
  assert.equal(retained.quoteReviewHistory[0].totalUsdAmount, '20.72')
  assert.deepEqual(retained.quoteReviewHistory, cleared.quoteReviewHistory)
  assert.deepEqual(retained.lines, order.lines)
  assert.deepEqual([state.scheduleBookings.length, state.workOrders.length, state.reservations.length, state.movements.length], [0, 0, 0, 0])
  const edited = await h.command('so.quote', { ...edit, version: cleared.version, lines: order.lines })
  assert.deepEqual(edited.quoteReviewHistory, cleared.quoteReviewHistory)
  await h.command('so.confirm', { orderId: order.id, version: cleared.version, reserve: false }, { error: 'STALE' })
  assert.equal((await h.command('so.confirm', { orderId: order.id, version: edited.version, reserve: false })).status, 'confirmed')
  const fractional = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-12-01', lines: [{ itemId: first.id, quantity: '0.000001', unitPrice: '1' }] })
  const edge = await h.command('so.review', { ...payload, orderId: fractional.id, version: fractional.version, currency: 'USD', discountPercent: '0', freight: '0', lines: [{ lineId: fractional.lines[0].id, unitPrice: '4999.999999' }] })
  assert.equal(edge.quoteReview.lines[0].grossAmount, '0.00', 'Round the exact product directly; six-place intermediate rounding would incorrectly charge one cent')
  const conversion = await h.command('so.review', { ...payload, orderId: fractional.id, version: edge.version, usdRate: '0.499999', discountPercent: '0', freight: '0', lines: [{ lineId: fractional.lines[0].id, unitPrice: '10000' }] })
  assert.deepEqual([conversion.quoteReview.totalAmount, conversion.quoteReview.totalUsdAmount], ['0.01', '0.00'])
})

test('Costed quote dates require shared scarce supply and live qualified joint calendars without booking or displacement', async t => {
  const h = await installation({ now: '2026-11-23T00:00:00.000Z' }); t.after(() => h.close())
  const raw = await h.command('item.save', { sku: 'synthetic-larder-928-raw', name: 'Scarce material', kind: 'buy', baseUnit: 'each', standardCost: '10' })
  const made = await h.command('item.save', { sku: 'synthetic-larder-928-made', name: 'Machined part', kind: 'make', baseUnit: 'each' })
  const customer = await h.command('party.save', { name: 'Canadian machine shop', kind: 'customer' }), supplier = await h.command('party.save', { name: 'Raw supplier', kind: 'supplier' })
  const location = await h.command('location.save', { name: 'Quote material rack' })
  await h.command('bom.revise', { itemId: made.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Machine', workCentre: 'Busy mill', minutes: 60, requiredSkills: ['cutting'] }] })
  await h.command('opening.record', { locationId: location.id, countedOn: '2026-11-23', countedBy: 'Olive', valuationBasis: 'standard-cost', evidence: evidence(), lines: [{ itemId: raw.id, quantity: '3', unitCost: '10', lot: 'synthetic-larder-928-dated', dates: { manufacturedOn: '2026-11-01', expiresOn: '2026-11-29' } }] })
  let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-11-25', reason: 'Scarce material replenishment', lines: [{ itemId: raw.id, quantity: '10', unitPrice: '10' }] })
  po = await h.command('po.approve', { poId: po.id, version: po.version })
  const owner = (await h.state()).people.find(person => person.role === 'owner')
  const definition = { name: 'Busy mill', timeZone: 'UTC', effectiveFrom: '2026-11-23', effectiveTo: '2026-12-31', shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 480, end: 600 }], capacity: 1, efficiency: 100, reason: 'Recorded calendar' }
  await h.command('capacity.machine', definition)
  const labor = await h.command('capacity.labor', { ...definition, name: 'Qualified person', operatorIds: [owner.id], skills: ['cutting'] })
  let busy = await h.command('wo.draft', { itemId: made.id, quantity: '2', requiredBy: '2026-11-25', plannedStart: '2026-11-25', reason: 'Existing customer commitment' })
  busy = await h.command('wo.release', { workOrderId: busy.id, version: busy.version })
  const order = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-12-01', lines: [{ itemId: made.id, quantity: '2', unitPrice: '100' }] })
  const payload = { orderId: order.id, version: order.version, currency: 'CAD', usdRate: '0.75', rateDate: '2026-11-23', rateReference: 'Recorded treasury rate', validUntil: '2026-12-01', paymentTerms: 'Net 30', laborCostRate: '30', machineCostRate: '10', overheadCostRate: '5', asOf: '2026-11-25T00:00:00.000Z', days: 10, lines: [{ lineId: order.lines[0].id, unitPrice: '100' }] }
  const before = await h.state(), prepared = await h.command('so.review', payload), review = prepared.quoteReview
  assert.deepEqual(review.options.filter(option => option.kind === 'full-batch').map(option => option.shipDate), ['2026-11-26', '2026-11-27', '2026-11-28'])
  assert.deepEqual([review.estimate.lines[0].materialCost, review.estimate.lines[0].laborCost, review.estimate.lines[0].machineCost, review.estimate.lines[0].overheadCost, review.estimate.totalCost, review.totalAmount, review.totalUsdAmount, review.marginUsdAmount], ['20', '60', '20', '10', '110.00', '200.00', '150.00', '40.00'])
  for (const option of review.options.filter(option => option.kind === 'full-batch')) {
    assert.equal(option.feasible, true); assert.equal(option.operations.length, 1)
    const operation = option.operations[0]
    assert.deepEqual([operation.machine, operation.operatorId, operation.occupiedMinutes], ['Busy mill', owner.id, 120])
    assert.ok(operation.startsAt >= '2026-11-26T08:00:00.000Z')
    assert.deepEqual(option.material[0].supplies.map(supply => [supply.kind, supply.quantity, supply.date]), [['stock', '1', ''], ['purchase', '1', '2026-11-25']])
  }
  const after = await h.state()
  for (const key of ['workOrders', 'purchaseOrders', 'reservations', 'movements', 'scheduleBookings', 'machineCalendars', 'laborCalendars']) assert.deepEqual(after[key], before[key], key)
  await h.command('capacity.labor', { ...definition, id: labor.id, version: labor.version, name: 'Qualified person', operatorIds: [owner.id], skills: [] })
  const refused = await h.command('so.review', { ...payload, version: prepared.version })
  assert.deepEqual(refused.quoteReview.options, [])
  assert.ok(refused.quoteReview.rejected.length > 0)
  assert.ok(refused.quoteReview.rejected.some(item => item.conflicts.some(conflict => /qualified person/.test(conflict.reason))))
  await h.command('capacity.labor', { ...definition, id: labor.id, version: labor.version + 1, name: 'Qualified person', operatorIds: [owner.id], skills: ['cutting'] })
  await h.command('po.revise', { poId: po.id, version: po.version, expectedDate: '2027-01-01', note: 'Supplier delay outside the quote horizon' })
  const uncovered = await h.command('so.review', { ...payload, version: refused.version })
  assert.deepEqual(uncovered.quoteReview.options, [], 'Material arriving after the horizon cannot support a date')
  await h.command('po.revise', { poId: po.id, version: po.version + 1, expectedDate: '2026-11-25', note: 'Supplier reconfirms original date' })
  const expiry = await h.command('so.review', { ...payload, version: uncovered.version, asOf: '2026-11-30T00:00:00.000Z', days: 5 })
  assert.deepEqual(expiry.quoteReview.options, [], 'Stock expiring before the proposed ship date cannot support an option')
  assert.ok(expiry.quoteReview.rejected.some(item => /Dated stock/.test(item.reason)))

  // One commercial comparison, through the same HTTP door, carries a scarce
  // physical pool and its dated replenishment across both partial legs.
  const j = await installation({ now: '2026-11-23T00:00:00.000Z' }); t.after(() => j.close())
  const material = await j.command('item.save', { sku: 'synthetic-larder-929-raw', name: 'Limited blanks', kind: 'buy', baseUnit: 'each', standardCost: '10' })
  const product = await j.command('item.save', { sku: 'synthetic-larder-929-made', name: 'Quoted assembly', kind: 'make', baseUnit: 'each' })
  const client = await j.command('party.save', { name: 'Canadian wholesale comparison', kind: 'customer' }), vendor = await j.command('party.save', { name: 'Blank supplier', kind: 'supplier' })
  const rack = await j.command('location.save', { name: 'Scarce blank rack' })
  await j.command('bom.revise', { itemId: product.id, components: [{ itemId: material.id, quantity: '1' }], routing: [{ name: 'Prepare assembly', workCentre: 'Comparison mill', setupMinutes: 60, runMinutes: 60, requiredSkills: ['milling'] }] })
  await j.command('opening.record', { locationId: rack.id, countedOn: '2026-11-23', countedBy: 'Olive', valuationBasis: 'standard-cost', evidence: evidence(), lines: [{ itemId: material.id, quantity: '4', unitCost: '10' }] })
  let supply = await j.command('po.draft', { supplierId: vendor.id, expectedDate: '2026-11-24', reason: 'Only the remaining two blanks', lines: [{ itemId: material.id, quantity: '2', unitPrice: '10' }] })
  supply = await j.command('po.approve', { poId: supply.id, version: supply.version })
  const operator = (await j.state()).people.find(person => person.role === 'owner')
  const calendar = { name: 'Comparison mill', timeZone: 'UTC', effectiveFrom: '2026-11-23', effectiveTo: '2026-12-31', shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 480, end: 720 }], capacity: 1, efficiency: 100, reason: 'Four recorded hours daily' }
  const machine = await j.command('capacity.machine', calendar)
  const person = await j.command('capacity.labor', { ...calendar, name: 'Qualified milling person', operatorIds: [operator.id], skills: ['milling'] })
  let occupied = await j.command('wo.draft', { itemId: product.id, quantity: '2', requiredBy: '2026-11-23', reason: 'Prior customer commitment' })
  occupied = await j.command('wo.release', { workOrderId: occupied.id, version: occupied.version })
  const quote = await j.command('so.quote', { customerId: client.id, promiseDate: '2026-12-01', lines: [{ itemId: product.id, quantity: '4', unitPrice: '100' }] })
  const inputs = { orderId: quote.id, version: quote.version, currency: 'CAD', usdRate: '0.75', rateDate: '2026-11-23', rateReference: 'Recorded quote rate', validUntil: '2026-12-01', paymentTerms: 'Net 30', asOf: '2026-11-23T00:00:00.000Z', days: 10,
    laborCostRate: '30', machineCostRate: '10', overheadCostRate: '5', lines: [{ lineId: quote.lines[0].id, unitPrice: '100' }],
    partialLines: [{ lineId: quote.lines[0].id, quantity: '2' }], remainderStart: '2026-11-25', overtimePremiumRate: '15',
    overtime: [{ kind: 'machine', id: machine.id, startsAt: '2026-11-24T12:00:00.000Z', endsAt: '2026-11-24T14:00:00.000Z', reason: 'Assumed extra joint hours only' }, { kind: 'labor', id: person.id, startsAt: '2026-11-24T12:00:00.000Z', endsAt: '2026-11-24T14:00:00.000Z', reason: 'Assumed person consent, not authorization' }] }
  const baseline = await j.state(), result = await j.command('so.review', inputs)
  const compared = (await j.state()).salesOrders.find(row => row.id === quote.id).quoteReview
  assert.deepEqual(compared, result.quoteReview, 'Read back the persisted comparison, not only its command result')
  const preparationAudit = await (await j.request('/api/larder/audit.json?type=so.review')).json()
  const preparationEntry = preparationAudit.entries.find(entry => entry.subjectId === quote.id)
  assert.equal(preparationAudit.complete, true)
  assert.deepEqual([preparationEntry.actorId, preparationEntry.subjectKind, preparationEntry.subjectVersion, preparationEntry.commandType, preparationEntry.at], [operator.id, 'salesOrders', result.version, 'so.review', '2026-11-23T00:00:00.000Z'])
  assert.equal(preparationEntry.after.quoteReview.options.sha256, createHash('sha256').update(JSON.stringify(compared.options)).digest('hex'), 'The bounded audit digest identifies these exact complete options')
  assert.ok(preparationEntry.refs.includes(quote.id))
  const exported = await (await j.request('/api/larder/archive')).json()
  assert.deepEqual(exported.records.salesOrders.find(row => row.id === quote.id).quoteReview, compared)
  const restoredInstallation = await installation({ now: '2026-11-23T00:00:00.000Z' }); t.after(() => restoredInstallation.close())
  const restoreResponse = await restoredInstallation.request('/api/larder/archive/restore', { method: 'POST', body: exported })
  assert.equal(restoreResponse.status, 200, await restoreResponse.text())
  const restoredState = await restoredInstallation.state()
  assert.deepEqual(restoredState.salesOrders.find(row => row.id === quote.id).quoteReview, compared)
  for (const key of ['workOrders', 'purchaseOrders', 'reservations', 'movements', 'positions', 'scheduleBookings', 'machineCalendars', 'laborCalendars']) assert.deepEqual(restoredState[key], baseline[key], 'Inert restored comparison: ' + key)
  const restoredQuote = restoredState.salesOrders.find(row => row.id === quote.id)
  await restoredInstallation.command('so.confirm', { orderId: quote.id, version: restoredQuote.version }, { error: 'QUOTE_PREPARATION' })
  const normal = compared.options.find(option => option.kind === 'full-batch'), split = compared.options.find(option => option.kind === 'partial'), extra = compared.options.find(option => option.kind === 'overtime')
  assert.ok(normal && split && extra)
  assert.deepEqual([normal.shipDate, split.deliveries.map(leg => [leg.quantity, leg.shipDate]), extra.shipDate], ['2026-11-25', [['2', '2026-11-24'], ['2', '2026-11-25']], '2026-11-24'])
  assert.deepEqual([normal.estimate.totalCost, split.estimate.totalCost, extra.estimate.totalCost], ['265.00', '310.00', '280.00'])
  assert.deepEqual([normal.marginUsdAmount, split.marginUsdAmount, extra.marginUsdAmount], ['35.00', '-10.00', '20.00'])
  assert.equal(split.marginAmount, '-13.33')
  assert.deepEqual(split.estimate.lines.map(line => [line.quantity, line.occupiedMinutes, line.materialCost, line.laborCost, line.machineCost, line.overheadCost]), [['2', 180, '20.00', '90.00', '30.00', '15.00'], ['2', 180, '20.00', '90.00', '30.00', '15.00']])
  assert.deepEqual([extra.estimate.lines[0].overtimeMinutes, extra.estimate.lines[0].overtimePremium], [60, '15.00'])
  assert.deepEqual(split.material.map(leg => leg.supplies.map(source => [source.kind, source.quantity, source.date])), [[['stock', '2', '']], [['purchase', '2', '2026-11-24']]])
  for (const option of [normal, split, extra]) {
    assert.equal(option.feasible, true)
    assert.ok(option.operations.every(op => op.machineId === machine.id && op.operatorId === operator.id && op.laborId === person.id))
    assert.equal(option.deliveries.reduce((n, leg) => n + Number(leg.quantity), 0), 4)
    assert.equal(option.material.flatMap(leg => leg.items).reduce((n, part) => n + Number(part.required), 0), 4)
  }
  assert.ok(!compared.options.some(option => option.kind === 'immediate'))
  assert.ok(compared.rejected.some(option => option.kind === 'immediate' && /full quantity cannot finish/.test(option.reason)))
  const inert = async previous => {
    const current = await j.state()
    for (const key of ['workOrders', 'purchaseOrders', 'reservations', 'movements', 'positions', 'scheduleBookings', 'machineCalendars', 'laborCalendars']) assert.deepEqual(current[key], previous[key], key)
  }
  await inert(baseline)
  await j.command('so.confirm', { orderId: quote.id, version: result.version }, { error: 'QUOTE_PREPARATION' })
  await j.command('so.review', { ...inputs, version: result.version, partialLines: [{ lineId: quote.lines[0].id, quantity: '5' }] }, { error: 'INPUT' })
  await inert(baseline)
  const noJoint = await j.command('so.review', { ...inputs, version: result.version, overtime: inputs.overtime.slice(0, 1) })
  assert.ok(!noJoint.quoteReview.options.some(option => option.kind === 'overtime'), 'Machine-only hours cannot invent person availability')
  await inert(baseline)
  // With fresh physical supply and an idle start day, immediate full delivery
  // really is offered, rather than attaching that label to a future date.
  await j.command('receipt.create', { poId: supply.id, supplierReference: 'Received blanks', lines: [{ lineId: supply.lines[0].id, quantity: '2', locationId: rack.id }] })
  const immediate = await j.command('so.review', { ...inputs, version: noJoint.version, asOf: '2026-11-26T00:00:00.000Z', remainderStart: '2026-11-28', partialLines: [{ lineId: quote.lines[0].id, quantity: '1' }], overtime: [], lines: [{ lineId: quote.lines[0].id, unitPrice: '100' }], days: 5 })
  assert.ok(!immediate.quoteReview.options.some(option => option.kind === 'immediate'), 'Five occupied hours cannot fit the recorded four-hour day')
  occupied = await j.command('wo.issue', { workOrderId: occupied.id, lines: [{ itemId: material.id, locationId: rack.id, quantity: '2' }] })
  occupied = await j.command('wo.operation.assign', { workOrderId: occupied.id, version: occupied.version, sequence: 1, operatorId: operator.id })
  occupied = await j.command('wo.operation.start', { workOrderId: occupied.id, version: occupied.version, sequence: 1, workCentre: machine.name, station: 'synthetic-larder-929', reason: 'Recorded prior work' })
  occupied = await j.command('wo.operation.complete', { workOrderId: occupied.id, version: occupied.version, sequence: 1, reason: 'Prior work finished' })
  occupied = await j.command('wo.output', { workOrderId: occupied.id, version: occupied.version, locationId: rack.id, quantity: '2', lot: 'synthetic-larder-929-completed' })
  await j.command('wo.close', { workOrderId: occupied.id, version: occupied.version })
  const extended = { ...calendar, id: machine.id, version: machine.version, shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 480, end: 840 }] }
  await j.command('capacity.machine', extended)
  await j.command('capacity.labor', { ...extended, id: person.id, version: person.version, name: 'Qualified milling person', operatorIds: [operator.id], skills: ['milling'] })
  const immediateBaseline = await j.state()
  const ready = await j.command('so.review', { ...inputs, version: immediate.version, asOf: '2026-11-26T00:00:00.000Z', remainderStart: '2026-11-28', overtime: [], days: 5 })
  assert.equal(ready.quoteReview.options.find(option => option.kind === 'immediate')?.shipDate, '2026-11-26')
  await inert(immediateBaseline)
})

test('STOCK-001 transit receipt and ruled putaway conserve lots, refuse unsafe bins and replenish exactly within current site scope', async t => {
  const h = await installation({ now: '2026-10-26T12:00:00.000Z' }); t.after(() => h.close())
  const a = await h.command('site.save', { name: 'synthetic-larder-914-a' }), b = await h.command('site.save', { name: 'synthetic-larder-914-b' })
  const wh = await h.person('synthetic-larder-914@example.test', 'warehouse'), agent = await h.person('synthetic-larder-915@example.test', 'agent')
  await h.command('member.scope', { operatorId: wh.id, sites: [b.id] })
  const bin = async (site, name) => h.command('location.save', { siteId: site.id, name, binCode: name, binSequence: 1 })
  const source = await bin(a, 'synthetic-larder-914-source'), receiving = await bin(b, 'synthetic-larder-914-receiving'), dest = await bin(b, 'synthetic-larder-914-dest')
  const item = await h.command('item.save', { sku: 'synthetic-larder-914-item', name: 'Transit material', kind: 'buy', baseUnit: 'each' })
  await h.command('opening.record', { locationId: source.id, countedOn: '2026-10-26', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: item.id, quantity: '20', unitCost: '3', lot: 'synthetic-larder-914-lot' }] })
  const expiredSource = await bin(a, 'synthetic-larder-914-expired-source')
  await h.command('opening.record', { locationId: expiredSource.id, countedOn: '2026-10-26', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: item.id, quantity: '2', unitCost: '3', lot: 'synthetic-larder-914-expired', dates: { expiresOn: '2000-01-01' } }] })
  const lots = (await h.state()).lots, lot = lots.find(l => l.code === 'synthetic-larder-914-lot'), expired = lots.find(l => l.code === 'synthetic-larder-914-expired')
  const input = { itemId: item.id, fromLocationId: source.id, toLocationId: receiving.id, quantity: '10', lotId: lot.id, reason: 'Transfer between sites' }
  await wh.run('transit.dispatch', input, { error: 'FORBIDDEN' }); await agent.run('transit.dispatch', input, { error: 'FORBIDDEN' })
  const before = await h.state(), transit = await h.command('transit.dispatch', input)
  assert.equal(transit.status, 'in transit'); assert.equal(avail(await h.state(), item.id).available, '10')
  assert.deepEqual((await h.state()).ownershipBalances.find(r => r.itemId === item.id), { itemId: item.id, ownedOnSite: '12', inTransit: '10', ownedTotal: '22', customerOwned: '0', consigned: '0' })
  await h.command('transfer.create', { ...input, fromLocationId: receiving.id, toLocationId: dest.id, quantity: '1' }, { error: 'INSUFFICIENT_STOCK' })
  const receive = { transferId: transit.id, version: transit.version, reason: 'Counted lot received' }, id = crypto.randomUUID()
  await wh.run('transit.receive', receive, { error: 'FORBIDDEN' })
  await h.command('movement.reverse', { documentKind: 'transfers', documentId: transit.id, reason: 'Cannot reverse outstanding transit' }, { error: 'STATE' })
  await h.command('member.scope', { operatorId: wh.id, sites: [a.id, b.id], costsRestricted: true })
  const receivingRule = { locationId: receiving.id, sourceLocationId: source.id, itemId: item.id, minimum: '1', target: '3', capacity: '5', reason: 'Receiving capacity reviewed while shipment is in transit' }
  const limited = await h.command('bin.rule', receivingRule)
  const dispatched = (await h.state()).movements
  await wh.run('transit.receive', receive, { error: 'BIN_CAPACITY' })
  assert.deepEqual((await h.state()).movements, dispatched); assert.equal((await h.state()).transfers.find(r => r.id === transit.id).status, 'in transit')
  await h.command('bin.rule', { ...receivingRule, version: limited.version, capacity: '12' })
  const done = await wh.run('transit.receive', receive, { commandId: id }); assert.equal(done.status, 'done'); assert.equal(done.sources[0].unitCost, 'restricted')
  assert.deepEqual(await wh.run('transit.receive', receive, { commandId: id }), done)
  await wh.run('transit.receive', { ...receive, reason: 'Changed receipt under the same identity' }, { commandId: id, error: 'IDEMPOTENCY' })
  await wh.run('transit.receive', { ...receive, version: done.version }, { error: 'STATE' })
  assert.equal(avail(await h.state(), item.id).available, '20')
  const receivedMovements = (await h.state()).movements
  await h.command('movement.reverse', { documentKind: 'transfers', documentId: transit.id, movementIds: [receivedMovements.find(m => m.documentId === transit.id).id], reason: 'Cannot reverse only one transit leg' }, { error: 'STATE' })
  assert.deepEqual((await h.state()).movements, receivedMovements)
  const rule = { locationId: dest.id, sourceLocationId: receiving.id, itemId: item.id, lotId: lot.id, minimum: '3', target: '5', capacity: '6', reason: 'Exact bin limits' }
  await wh.run('bin.rule', rule, { error: 'FORBIDDEN' }); await h.command('bin.rule', rule)
  const put = { ...input, fromLocationId: receiving.id, toLocationId: dest.id, quantity: '2' }
  await wh.run('putaway.move', put)
  await wh.run('putaway.move', { ...put, quantity: '5' }, { error: 'BIN_CAPACITY' })
  await h.command('putaway.move', { ...put, fromLocationId: expiredSource.id, lotId: expired.id, quantity: '1' }, { error: 'LOT_BLOCKED' })
  const wrongSource = await bin(b, 'synthetic-larder-914-wrong-source')
  const otherLot = await h.command('opening.record', { locationId: wrongSource.id, countedOn: '2026-10-26', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: item.id, quantity: '1', unitCost: '3', lot: 'synthetic-larder-914-wrong' }] })
  await wh.run('putaway.move', { ...put, fromLocationId: wrongSource.id, lotId: otherLot.lines[0].lotId, quantity: '1' }, { error: 'BIN_LOT' })
  await wh.run('bin.replenish', { ...put, quantity: '2' }, { error: 'BIN_RULE' })
  await wh.run('bin.replenish', { ...put, quantity: '3' })
  await wh.run('bin.replenish', { ...put, quantity: '1' }, { error: 'BIN_RULE' })
  const supplier = await h.command('party.save', { name: 'synthetic-larder-914-supplier', kind: 'supplier' })
  let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-10-26', reason: 'Quality-held stock', lines: [{ itemId: item.id, quantity: '2', unitPrice: '3' }] })
  po = await h.command('po.approve', { poId: po.id, version: po.version })
  const receipt = await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-larder-914-held', lines: [{ lineId: po.lines[0].id, locationId: receiving.id, quantity: '2', lot: 'synthetic-larder-914-held', inspection: 'quarantine' }] })
  await wh.run('putaway.move', { ...put, lotId: receipt.lines[0].lotId, quantity: '1' }, { error: 'LOT_BLOCKED' })
  const destinationRule = (await h.state()).binRules.find(r => r.locationId === dest.id)
  const outsideRule = await h.command('bin.rule', { ...rule, version: destinationRule.version, sourceLocationId: source.id })
  await h.command('member.scope', { operatorId: wh.id, sites: [b.id] })
  const unchanged = (await h.state()).movements
  await wh.run('putaway.move', { ...put, quantity: '1' }, { error: 'FORBIDDEN' })
  await wh.run('transfer.create', { ...put, quantity: '1' }, { error: 'FORBIDDEN' })
  assert.deepEqual((await h.state()).movements, unchanged)
  await h.command('bin.rule', { ...rule, version: outsideRule.version })
  await h.command('member.scope', { operatorId: wh.id, sites: [a.id] })
  await wh.run('transit.receive', receive, { commandId: id, error: 'FORBIDDEN' })
  await wh.run('putaway.move', put, { error: 'FORBIDDEN' })
  const scoped = await h.state(wh.cookie); assert.match(scoped.ownershipBalances.find(r => r.itemId === item.id).restricted, /restricted/); assert.equal(scoped.transfers.length, 0); assert.equal(scoped.binRules.length, 0)
  assert.equal(scoped.locations.some(l => l.id === dest.id), false)
  const outstanding = await h.command('transit.dispatch', { ...input, quantity: '2', reason: 'Counted shipment still travelling at backup' })
  await h.restart()
  const final = await h.invariant(); assert.deepEqual(final.movements.slice(0, before.movements.length), before.movements)
  assert.equal(final.transfers.find(r => r.id === outstanding.id).status, 'in transit')
  assert.equal(avail(final, item.id).available, '19')
  const archive = await (await h.request('/api/larder/archive')).json(), restored = await installation(); t.after(() => restored.close())
  assert.equal((await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  const csv = await (await h.request('/api/larder/archive.csv')).text(); assert.match(csv, /records.binRules/); assert.match(csv, /records.transfers/); assert.match(csv, new RegExp(transit.id))
  assert.deepEqual((await (await restored.request('/api/larder/archive')).json()).attachments, archive.attachments)
  const copy = await restored.state(); assert.deepEqual(copy.binRules, final.binRules); assert.deepEqual(copy.transfers, final.transfers); assert.deepEqual(copy.positions, final.positions)
  assert.deepEqual(copy.ownershipBalances, final.ownershipBalances)
  assert.equal(avail(copy, item.id).available, avail(final, item.id).available)
  const pending = copy.transfers.find(r => r.id === outstanding.id), restoredReceipt = { transferId: pending.id, version: pending.version, reason: 'Counted after restoring outstanding transit' }
  const restoredId = crypto.randomUUID()
  await restored.command('transit.receive', restoredReceipt, { commandId: restoredId })
  const received = await restored.state()
  assert.equal(avail(received, item.id).available, '21')
  assert.equal(received.ownershipBalances.find(r => r.itemId === item.id).inTransit, '0')
  await restored.command('transit.receive', restoredReceipt, { commandId: restoredId })
  assert.deepEqual((await restored.state()).movements, received.movements)
})

test('STOCK-001 customer-owned and consigned custody stays separate from owned availability, honors capacity and live site scope and survives restore', async t => {
  const h = await installation({ now: '2026-10-26T12:00:00.000Z' }); t.after(() => h.close())
  const site = await h.command('site.save', { name: 'synthetic-larder-916-site' }), other = await h.command('site.save', { name: 'synthetic-larder-916-other' })
  const wh = await h.person('synthetic-larder-916@example.test', 'warehouse'), agent = await h.person('synthetic-larder-917@example.test', 'agent')
  await h.command('member.scope', { operatorId: wh.id, sites: [site.id] })
  const bin = async (s, name) => h.command('location.save', { siteId: s.id, name, binCode: name, binSequence: 1 })
  const source = await bin(site, 'synthetic-larder-916-source'), dest = await bin(site, 'synthetic-larder-916-dest'), excluded = await bin(other, 'synthetic-larder-916-excluded')
  const item = await h.command('item.save', { sku: 'synthetic-larder-916-item', name: 'Separated material', kind: 'buy', baseUnit: 'each' })
  const customer = await h.command('party.save', { name: 'synthetic-larder-916-customer', kind: 'customer' }), supplier = await h.command('party.save', { name: 'synthetic-larder-916-supplier', kind: 'supplier' })
  await h.command('opening.record', { locationId: source.id, countedOn: '2026-10-26', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: item.id, quantity: '4', unitCost: '3' }] })
  await h.command('bin.rule', { locationId: dest.id, sourceLocationId: source.id, itemId: item.id, minimum: '1', target: '3', capacity: '5', reason: 'All property uses physical capacity' })
  const input = { itemId: item.id, locationId: source.id, ownerId: customer.id, ownership: 'customer-owned', quantity: '3', lot: 'synthetic-larder-916-customer-lot', reason: 'Recorded customer property', evidence: evidence() }
  await wh.run('site.save', { name: 'Forbidden site configuration' }, { error: 'FORBIDDEN' })
  await wh.run('custody.receive', { ...input, locationId: excluded.id }, { error: 'FORBIDDEN' }); await agent.run('custody.receive', input, { error: 'FORBIDDEN' })
  const owned = (await h.state()).movements, first = await wh.run('custody.receive', input)
  const consigned = await wh.run('custody.receive', { ...input, ownerId: supplier.id, ownership: 'consigned', lot: 'synthetic-larder-916-consigned-lot', quantity: '5' })
  const payload = { lotId: first.lotId, fromLocationId: source.id, toLocationId: dest.id, quantity: '2', reason: 'Put away customer property' }, commandId = crypto.randomUUID()
  const moved = await wh.run('custody.move', payload, { commandId }); assert.deepEqual(await wh.run('custody.move', payload, { commandId }), moved)
  await wh.run('custody.move', { ...payload, quantity: '2' }, { error: 'INSUFFICIENT_STOCK' })
  await wh.run('custody.move', { ...payload, lotId: consigned.lotId, quantity: '4' }, { error: 'BIN_CAPACITY' })
  await wh.run('custody.move', { ...payload, lotId: consigned.lotId, quantity: '3' })
  await wh.run('custody.move', { ...payload, toLocationId: excluded.id, quantity: '1' }, { error: 'FORBIDDEN' })
  await h.command('transfer.create', { itemId: item.id, fromLocationId: source.id, toLocationId: dest.id, lotId: first.lotId, quantity: '1', reason: 'Cannot convert property to owned' }, { error: 'OWNERSHIP' })
  const s = await h.invariant(); assert.deepEqual(s.ownershipBalances.find(r => r.itemId === item.id), { itemId: item.id, ownedOnSite: '4', inTransit: '0', ownedTotal: '4', customerOwned: '3', consigned: '5' }); assert.equal(s.custodyBalances.find(r => r.lotId === first.lotId && r.locationId === dest.id).quantity, '2'); assert.deepEqual(s.movements, owned); assert.equal(avail(s, item.id).available, '4'); assert.equal(s.custodyLedger.filter(r => r.ownerId === customer.id).reduce((n, r) => n + parse(r.quantity), 0n), parse('3')); assert.equal(s.custodyLedger.filter(r => r.ownerId === supplier.id).reduce((n, r) => n + parse(r.quantity), 0n), parse('5'))
  await h.command('custody.move', { ...payload, toLocationId: excluded.id, quantity: '1' })
  const narrowed = await h.state(wh.cookie)
  assert.match(narrowed.ownershipBalances.find(r => r.itemId === item.id).restricted, /restricted/)
  assert.equal(narrowed.custodyBalances.some(r => r.lotId === first.lotId && r.locationId === source.id && r.quantity === '1'), false)
  await h.command('member.scope', { operatorId: wh.id, sites: [other.id] })
  await wh.run('custody.move', payload, { commandId, error: 'FORBIDDEN' }); assert.equal((await h.state(wh.cookie)).custodyLedger.length, 0); assert.equal((await h.state(wh.cookie)).lots.some(l => l.id === first.lotId), false)
  const archive = await (await h.request('/api/larder/archive')).json(), restored = await installation(); t.after(() => restored.close())
  assert.equal((await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  const csv = await (await h.request('/api/larder/archive.csv')).text(); assert.match(csv, /records.custodyLedger/); assert.match(csv, new RegExp(first.lotId))
  assert.deepEqual((await (await restored.request('/api/larder/archive')).json()).attachments, archive.attachments)
  assert.deepEqual((await restored.state()).custodyLedger, (await h.state()).custodyLedger); assert.deepEqual((await restored.state()).positions, s.positions)
})

test('DEMAND-001 sales books the reviewed full-batch ship date once and stale stock or capacity leaves no writes', async t => {
  const now = '2026-11-23T00:00:00.000Z'
  const h = await installation({ now }); t.after(() => h.close())
  const sales = await h.person('booking-sales@example.test', 'sales')
  const limitedSales = await h.person('booking-limited-sales@example.test', 'sales')
  const limited = await h.command('role.custom', { name: 'Sales without work release', base: 'sales', removedDoors: ['wo.release'] })
  await h.command('role.assign', { operatorId: limitedSales.id, customRoleId: limited.id })
  const operator = await h.person('booking-operator@example.test', 'operator')
  const raw = await h.command('item.save', { sku: 'QUOTE-RAW', name: 'Unfinished blank', kind: 'buy', baseUnit: 'each' })
  const made = await h.command('item.save', { sku: 'QUOTE-MADE', name: 'Milled blank', kind: 'make', baseUnit: 'each' })
  const customer = await h.command('party.save', { name: 'Booking customer', kind: 'customer' })
  const bin = await h.command('location.save', { name: 'Booking stock rack' })
  await h.command('bom.revise', { itemId: made.id, components: [{ itemId: raw.id, quantity: '2' }], routing: [{ name: 'Mill part', workCentre: 'Quote mill', minutes: 60, requiredSkills: ['milling'] }] })
  await h.command('opening.record', { locationId: bin.id, countedOn: '2026-11-23', countedBy: 'Olive', valuationBasis: 'standard-cost', evidence: evidence(),
    lines: [{ itemId: raw.id, quantity: '10', unitCost: '4', lot: 'BOOKING-BLANKS' }] })
  const hours = { timeZone: 'UTC', effectiveFrom: '2026-11-23', effectiveTo: '2026-12-31', shifts: [{ weekdays: [1, 2, 3, 4, 5], start: 480, end: 720 }], capacity: 1, efficiency: 100, reason: 'Regular shift' }
  const machine = await h.command('capacity.machine', { ...hours, name: 'Quote mill' })
  const labor = await h.command('capacity.labor', { ...hours, name: 'Qualified milling operator', operatorIds: [operator.id], skills: ['milling'] })
  const otherQuote = await sales.run('so.quote', { customerId: customer.id, promiseDate: '2026-11-23', lines: [{ itemId: made.id, quantity: '2', unitPrice: '80' }] })
  const quote = await sales.run('so.quote', { customerId: customer.id, promiseDate: '2026-12-01', lines: [{ itemId: made.id, quantity: '2', unitPrice: '90' }] })
  const review = version => sales.run('so.review', { orderId: quote.id, version, validUntil: '2026-12-01', paymentTerms: 'Net 30',
    asOf: now, laborCostRate: '20', machineCostRate: '10', overheadCostRate: '5', lines: [{ lineId: quote.lines[0].id, unitPrice: '100' }] })
  const later = order => order.quoteReview.options.filter(option => option.kind === 'full-batch')[1]
  const confirm = (order, option) => ({ orderId: order.id, version: order.version, optionId: option.id })
  const snapshot = async () => {
    const s = await h.state()
    return Object.fromEntries(['version', 'salesOrders', 'workOrders', 'reservations', 'movements', 'schedulePlans', 'scheduleBookings'].map(key => [key, s[key]]))
  }

  const prepared = await review(quote.version)
  const selected = later(prepared)
  assert.equal(selected.bookingBlock, null)
  await operator.run('so.confirm', confirm(prepared, selected), { error: 'FORBIDDEN' })
  const beforeRestricted = await snapshot()
  await limitedSales.run('so.confirm', confirm(prepared, selected), { error: 'FORBIDDEN' })
  assert.deepEqual(await snapshot(), beforeRestricted)
  await sales.run('so.confirm', { ...confirm(prepared, selected), shipDate: '2026-11-23' }, { error: 'INPUT' })
  await sales.run('so.confirm', confirm(prepared, { id: 'immediate' }), { error: 'QUOTE_BOOKING' })

  await h.command('capacity.labor', { ...hours, id: labor.id, version: labor.version, name: labor.name, operatorIds: [operator.id], skills: ['milling'],
    shifts: [{ weekdays: [1, 2, 3, 4, 5], start: 540, end: 780 }] })
  const afterCalendar = await snapshot()
  await sales.run('so.confirm', confirm(prepared, selected), { error: 'STALE' })
  assert.deepEqual(await snapshot(), afterCalendar)

  const refreshed = await review(prepared.version)
  const option = later(refreshed)
  const lot = (await h.state()).lots.find(lot => lot.code === 'BOOKING-BLANKS')
  await h.command('nonconformance.open', { lotId: lot.id, locationId: bin.id, quantity: '7', dueOn: '2026-11-30', complaint: 'Split blanks found during inspection', evidence: [evidence()] })
  const afterHold = await snapshot()
  await sales.run('so.confirm', confirm(refreshed, option), { error: 'STALE' })
  assert.deepEqual(await snapshot(), afterHold)

  const uncovered = await review(refreshed.version)
  assert.equal(uncovered.quoteReview.options.length, 0)
  const extra = await h.command('location.save', { name: 'Second inspected stock rack' })
  await h.command('opening.record', { locationId: extra.id, countedOn: '2026-11-23', countedBy: 'Olive', valuationBasis: 'standard-cost', evidence: evidence(),
    lines: [{ itemId: raw.id, quantity: '1', unitCost: '4' }] })
  const ready = await review(uncovered.version)
  const acceptedOption = later(ready)
  const payload = confirm(ready, acceptedOption), opts = { commandId: 'quote-confirm-once' }
  const before = await snapshot()
  const [accepted, replay] = await Promise.all([sales.run('so.confirm', payload, opts), sales.run('so.confirm', payload, opts)])
  assert.deepEqual(replay, accepted)
  await sales.run('so.confirm', payload, { error: 'STALE' })
  assert.deepEqual([accepted.status, accepted.promiseDate, accepted.confirmedBy, accepted.lines[0].unitPrice], ['confirmed', acceptedOption.shipDate, sales.id, '100'])
  assert.equal(accepted.quoteReviewHistory.at(-1).disposition.optionId, acceptedOption.id)
  const after = await h.invariant(), work = after.workOrders.find(w => w.id === accepted.quotePromise.work[0].workOrderId)
  assert.equal(after.workOrders.length, before.workOrders.length + 1)
  assert.equal(after.scheduleBookings.length, before.scheduleBookings.length + 1)
  assert.deepEqual(after.movements, before.movements)
  assert.deepEqual([work.status, work.requiredBy, work.quotePromise.lineId, work.shortages], ['released', acceptedOption.shipDate, quote.lines[0].id, []])
  const reservations = after.reservations.filter(r => r.demandId === work.id)
  assert.deepEqual(new Map(reservations.map(r => [r.locationId, [r.itemId, r.quantity]])), new Map([[bin.id, [raw.id, '3']], [extra.id, [raw.id, '1']]]))
  assert.deepEqual(accepted.quotePromise.work[0].materials, reservations.map(r => ({ reservationId: r.id, itemId: r.itemId, locationId: r.locationId, quantity: r.quantity })))
  const booking = after.scheduleBookings.find(b => b.id === accepted.quotePromise.bookingId)
  assert.equal(booking.approvedBy, sales.id)
  assert.deepEqual(booking.operations.map(op => [op.workOrderId, op.machineId, op.laborId, op.operatorId]), [[work.id, machine.id, labor.id, operator.id]])
  assert.deepEqual(booking.operations[0].intervals, acceptedOption.operations[0].intervals)
  const plan = await finite(h, now, 14)
  assert.deepEqual(plan.promises.find(p => p.orderId === quote.id).workOrderIds, [work.id])
  assert.equal(plan.provenance.operations.find(op => op.key === booking.operations[0].key).booking.id, booking.id)

  const [acceptedLine] = after.orderStatuses.sales.find(o => o.id === quote.id).lines
  const [otherLine] = after.orderStatuses.sales.find(o => o.id === otherQuote.id).lines
  assert.deepEqual(acceptedLine.supplies.map(s => [s.kind, s.documentId, s.quantity]), [['work', work.id, '2']])
  assert.equal(otherLine.supplies.some(s => s.documentId === work.id), false)

  const midOperation = new Date(Date.parse(booking.operations[0].startsAt) + 30 * 60000).toISOString()
  const inProgressWindow = await finite(h, midOperation, 1)
  assert.deepEqual(inProgressWindow.protectionConflicts, [])
  assert.equal(inProgressWindow.loads.find(load => load.calendarId === machine.id).bookedMinutes, 90)
  assert.equal(inProgressWindow.loads.find(load => load.calendarId === labor.id).bookedMinutes, 90)
  assert.equal(inProgressWindow.jobs.find(job => job.workOrderId === work.id).endsAt, null)

  await h.command('member.scope', { operatorId: sales.id, locations: [bin.id] })
  await sales.run('so.confirm', payload, { ...opts, error: 'FORBIDDEN' })
  const scoped = await h.state(sales.cookie)
  assert.equal(scoped.scheduleBookings.some(b => b.id === booking.id), false)
  assert.equal(scoped.workOrders.some(w => w.id === work.id), false)

  const archive = await (await h.request('/api/larder/archive')).json()
  const target = await installation({ now }); t.after(() => target.close())
  assert.deepEqual((await target.state()).scheduleBookings, [])
  assert.equal((await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  const restored = await (await target.request('/api/larder/archive')).json()
  for (const kind of ['salesOrders', 'workOrders', 'schedulePlans', 'scheduleBookings']) assert.deepEqual(restored.records[kind], archive.records[kind])
  for (const key of ['reservations', 'movements', 'commands']) assert.deepEqual(restored[key], archive[key])
})
