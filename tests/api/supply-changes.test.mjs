// MRP-007: expedite, defer and cancel recommendations on open purchase lines, their affected orders and the
// buyer's or manager's recorded decision, read through the public planning and command doors.
import test from 'node:test'
import assert from 'node:assert/strict'
import { installation } from './harness.mjs'
import { createD1DevelopmentOutbox } from '../../src/modules/mail/src/development/index.mjs'

const date = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)

// Related cases run as one test to keep Larder within its 200-test cap. Each case keeps its own installations,
// fixtures, cleanups and assertions, and a failure names its case.
async function cases(t, list) {
  const failures = []
  for (const [name, run] of list) {
    const cleanups = []
    try { await run({ after: cleanup => cleanups.push(cleanup) }) }
    catch (cause) { failures.push(new Error(name, { cause })) }
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup() } catch (cause) { failures.push(new Error('cleanup after ' + name, { cause })) }
    }
  }
  if (failures.length) throw new AggregateError(failures, failures.map(failure => failure.message).join('\n'))
}


const mrp005Expedite = async t => {
  const h = await installation(); t.after(() => h.close())
  const buyer = await h.person('send-buyer@example.test', 'buyer')
  const manager = await h.person('send-manager@example.test', 'manager')
  const agent = await h.person('send-agent@example.test', 'agent')
  await h.useLocalMail()
  const outbox = () => createD1DevelopmentOutbox({ db: h.db })
  const outbound = h.outboundCount()
  const supplier = await h.command('party.save', { name: 'Supply change supplier', kind: 'supplier', email: 'supplier@example.test' })
  const customer = await h.command('party.save', { name: 'Supply change customer', kind: 'customer' })
  const buy = async sku => {
    const item = await h.command('item.save', { sku, name: sku, kind: 'buy', baseUnit: 'each' })
    const draft = await h.command('po.draft', { supplierId: supplier.id, expectedDate: date(20), reason: 'Order parts', lines: [{ itemId: item.id, quantity: '5', unitPrice: '2' }] })
    const po = await h.command('po.approve', { poId: draft.id, version: draft.version })
    return { item, po }
  }
  const { item, po } = await buy('synthetic-mrp005-expedite')
  const confirmed = await buyer.run('po.confirm', { poId: po.id, version: po.version, confirmedDate: date(20), source: 'phone', supplierReference: 'original' })
  const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: date(8), lines: [{ itemId: item.id, quantity: '5', unitPrice: '10' }] })
  await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  const { po: excess } = await buy('synthetic-mrp005-cancel')
  const approve = async (who, poId, kind) => {
    const plan = await (await h.request('/api/larder/planning/supply-changes')).json()
    const change = plan.recommendations.find(r => r.poId === poId && r.kind === kind)
    assert.ok(change)
    return who.run('supply.change.approve', { key: change.key, version: plan.version, asOf: plan.asOf, inputsDigest: change.inputsDigest, reason: 'Internal planning reason' })
  }
  const expedite = await approve(buyer, po.id, 'expedite')
  const cancel = await approve(manager, excess.id, 'cancel')
  // An approval made before mail support carried its exact cancellation in effect.
  await h.db.prepare("UPDATE larder_records SET data=json_remove(data, '$.supplierTerms') WHERE kind='approvals' AND id=?").bind(cancel.id).run()
  assert.deepEqual(await outbox().list(), [])
  const readOrders = async () => (await h.state()).purchaseOrders
  const terms = async () => {
    const line = (await readOrders()).find(p => p.id === po.id).lines[0]
    return [line.requestedDate, line.confirmedDate, line.expectedDate]
  }
  assert.deepEqual(await terms(), [date(8), date(20), date(20)])
  const payload = { poId: po.id, approvalId: expedite.id }
  const cancelPayload = { poId: excess.id, approvalId: cancel.id }
  const acknowledgment = { ...cancelPayload, version: cancel.version, orderedQuantity: '0', source: 'email', supplierReference: 'Cancellation reply' }
  await agent.run('supply.change.send', payload, { error: 'FORBIDDEN' })
  await buyer.run('supply.change.send', { ...payload, poId: excess.id }, { error: 'STATE' })
  await buyer.run('supply.change.send', { ...payload, recipient: 'old@example.test' }, { error: 'STALE' })
  await buyer.run('supply.change.confirmCancellation', acknowledgment, { error: 'STATE' })
  const commandId = 'supply-send-expedite'
  const [first, concurrent] = await Promise.all([
    buyer.run('supply.change.send', payload, { commandId }),
    buyer.run('supply.change.send', payload),
  ])
  assert.deepEqual(first, concurrent)
  assert.deepEqual(await terms(), [date(8), date(20), date(20)])
  const cancelled = (await readOrders()).find(p => p.id === excess.id)
  assert.deepEqual([cancelled.status, cancelled.lines[0].quantity, cancelled.lines[0].cancelled], ['cancelled', '0', '5'])
  const cancelOptions = { commandId: 'supply-send-cancel' }
  const sentCancel = await buyer.run('supply.change.send', cancelPayload, cancelOptions)
  await h.restart()
  assert.deepEqual(await buyer.run('supply.change.send', payload, { commandId }), first)
  assert.deepEqual(await buyer.run('supply.change.send', cancelPayload, cancelOptions), sentCancel)
  assert.deepEqual(await buyer.run('supply.change.send', cancelPayload), sentCancel)
  const message = (approval, reference, action, sku, details) => {
    const paragraphs = [`Purchase order ${reference}, line 1 (${sku}).`, ...details, 'Please confirm this change.', 'Larder']
    return { deliveryId: `larder-supply-change-${approval.id}`, from: 'larder@example.test', to: ['supplier@example.test'], subject: `${reference}: ${action} purchase order line 1`, text: paragraphs.join('\n'), html: paragraphs.map(p => `<p>${p}</p>`).join(''), headers: {} }
  }
  const exact = [
    message(expedite, po.reference, 'expedite', item.sku, [`Expedite 5 each to ${date(8)}.`, `Previous delivery date: ${date(20)}.`]),
    message(cancel, excess.reference, 'cancel', 'synthetic-mrp005-cancel', ['Revise total ordered quantity to 0 each.', 'Quantity cancelled in this approval: 5 each.']),
  ]
  assert.equal((await outbox().list()).length, 2)
  const live = await h.state()
  for (const [i, approval] of [expedite, cancel].entries()) {
    assert.deepEqual((await outbox().get(exact[i].deliveryId)).message, exact[i])
    const { delivery } = live.approvals.find(a => a.id === approval.id)
    assert.equal(delivery.status, 'local')
    assert.deepEqual(delivery.message, exact[i])
  }
  assert.equal(h.outboundCount(), outbound)
  const current = live.purchaseOrders.find(p => p.id === po.id)
  assert.equal(current.version, confirmed.version + 1)
  await buyer.run('po.confirm', { poId: po.id, version: current.version, confirmedDate: date(9), source: 'email', supplierReference: 'supplier-reply' })
  assert.deepEqual(await terms(), [date(8), date(9), date(9)])
  await buyer.run('supply.change.confirmCancellation', acknowledgment, { error: 'STALE' })
  acknowledgment.version = sentCancel.version
  await agent.run('supply.change.confirmCancellation', acknowledgment, { error: 'FORBIDDEN' })
  await buyer.run('supply.change.confirmCancellation', { ...acknowledgment, orderedQuantity: '1' }, { error: 'INPUT' })
  await buyer.run('supply.change.confirmCancellation', { ...acknowledgment, supplierReference: '' }, { error: 'INPUT' })
  const confirmOptions = { commandId: 'supply-confirm-cancellation' }
  const recorded = await buyer.run('supply.change.confirmCancellation', acknowledgment, confirmOptions)
  assert.deepEqual(await buyer.run('supply.change.confirmCancellation', acknowledgment, confirmOptions), recorded)
  const acknowledged = (await h.state()).approvals.find(a => a.id === cancel.id).cancellationConfirmation
  assert.deepEqual(acknowledged, { orderedQuantity: '0', source: 'email', reference: 'Cancellation reply', by: buyer.id, at: acknowledged.at })
  assert.ok(Number.isFinite(Date.parse(acknowledged.at)))
  assert.deepEqual((await readOrders()).find(p => p.id === excess.id), cancelled)
  assert.equal((await outbox().list()).length, 2)
  const archive = await (await h.request('/api/larder/archive')).json()
  const restored = await installation(); t.after(() => restored.close())
  assert.equal((await restored.request('/api/larder/state', { as: buyer.cookie })).status, 401)
  await restored.command('supply.change.send', cancelPayload, { error: 'NOT_FOUND' })
  const reply = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(reply.status, 200)
  assert.equal(restored.outboundCount(), 0)
  assert.deepEqual((await restored.state()).approvals.filter(a => a.delivery).map(a => a.delivery.message).sort((a, b) => a.subject.localeCompare(b.subject)), exact)
  const reexported = await (await restored.request('/api/larder/archive')).json()
  assert.deepEqual(reexported.records.approvals, archive.records.approvals)
  assert.deepEqual(await createD1DevelopmentOutbox({ db: restored.db }).list(), [])
}

const mrp005Deferral = async t => {
  const submitted = []
  const h = await installation({ supplyMailEdge(message, deliveryId) {
    submitted.push({ message, deliveryId })
    if (message.to[0] === 'uncertain@example.test') return new Response(null, { status: 503 })
    if (message.to[0] === 'rejected@example.test') return new Response(null, { status: 422 })
    return Response.json({ id: 'provider-deferral' })
  } }); t.after(() => h.close())
  const customer = await h.command('party.save', { name: 'Deferral customer', kind: 'customer' })
  for (const status of ['accepted', 'rejected', 'uncertain']) {
    const item = await h.command('item.save', { sku: `synthetic-deferral-${status}`, name: `Deferral ${status}`, kind: 'buy', baseUnit: 'each' })
    const supplier = await h.command('party.save', { name: `Supplier ${status}`, kind: 'supplier', email: `${status}@example.test` })
    const draft = await h.command('po.draft', { supplierId: supplier.id, expectedDate: date(2), reason: 'Order parts', lines: [{ itemId: item.id, quantity: '5', unitPrice: '2' }] })
    const po = await h.command('po.approve', { poId: draft.id, version: draft.version })
    const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: date(30), lines: [{ itemId: item.id, quantity: '5', unitPrice: '10' }] })
    await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
    const plan = await (await h.request('/api/larder/planning/supply-changes')).json()
    const defer = plan.recommendations.find(r => r.poId === po.id && r.kind === 'defer')
    const approval = await h.command('supply.change.approve', { key: defer.key, version: plan.version, asOf: plan.asOf, reason: 'Cash timing' })
    const payload = { poId: po.id, approvalId: approval.id }, options = { commandId: `supply-send-${status}` }
    const result = await h.command('supply.change.send', payload, options)
    assert.deepEqual(await h.command('supply.change.send', payload, options), result)
    const state = await h.state()
    const delivery = state.approvals.find(a => a.id === approval.id).delivery
    assert.deepEqual([delivery.status, delivery.provider, delivery.providerMessageId], [status, 'resend', status === 'accepted' ? 'provider-deferral' : null])
    const line = state.purchaseOrders.find(p => p.id === po.id).lines[0]
    assert.deepEqual([line.requestedDate, line.confirmedDate, line.expectedDate], [date(30), undefined, date(2)])
    assert.equal(submitted.at(-1).deliveryId, delivery.message.deliveryId)
    assert.ok(submitted.at(-1).message.text.includes(`Defer 5 each to ${date(30)}.`))
    await h.command('supply.change.send', payload)
  }
  assert.deepEqual(submitted.map(x => x.message.to[0]), ['accepted@example.test', 'rejected@example.test', 'uncertain@example.test'])
}

const mrp007Expedite = async t => {
  const h = await installation(); t.after(() => h.close())
  const person = (name, role) => h.person(`mrp2-${name}@example.test`, role)
  const buyer = await person('buyer', 'buyer'), manager = await person('manager', 'manager'), agent = await person('agent', 'agent')
  const raw = await h.command('item.save', { sku: 'synthetic-larder-201', name: 'Supply change raw', kind: 'buy', baseUnit: 'each' })
  const location = await h.command('location.save', { name: 'Supply change stores' })
  const customer = await h.command('party.save', { name: 'Supply change customer', kind: 'customer' }), supplier = await h.command('party.save', { name: 'Supply change supplier', kind: 'supplier' })
  await h.command('opening.record', { locationId: location.id, countedOn: date(0), valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('count').toString('base64') }, lines: [{ itemId: raw.id, quantity: '1', unitCost: '2' }] })
  const buy = async (quantity, days) => {
    const p = await h.command('po.draft', { supplierId: supplier.id, expectedDate: date(days), reason: 'synthetic-larder-202 supply', lines: [{ itemId: raw.id, quantity, unitPrice: '2' }] })
    return h.command('po.approve', { poId: p.id, version: p.version })
  }
  const order = async (quantity, days) => {
    const q = await h.command('so.quote', { customerId: customer.id, promiseDate: date(days), lines: [{ itemId: raw.id, quantity, unitPrice: '10' }] })
    return h.command('so.confirm', { orderId: q.id, version: q.version, reserve: false })
  }
  const first = await order('4', 10), second = await order('3', 12)
  await h.command('so.reserve', { orderId: second.id, locationId: location.id })
  const sooner = await buy('4', 4), later = await buy('3', 5)
  const read = async () => { const res = await h.request('/api/larder/planning/supply-changes'); assert.equal(res.status, 200); return res.json() }
  const find = (plan, kind, po) => plan.recommendations.find(r => r.kind === kind && r.poId === po.id)
  const decide = (who, type, plan, rec, extra = {}, opts = {}) => who.run(type, { key: rec.key, version: plan.version, asOf: plan.asOf, reason: 'synthetic-larder-203 planner review', ...extra }, opts)

  // Both POs land before the orders need them. One unit of the later PO is surplus; the manager keeps it as a buffer and the reason is recorded.
  let plan = await read()
  const buffer = find(plan, 'cancel', later)
  assert.deepEqual([plan.recommendations.length, buffer.quantity, buffer.affected.map(a => [a.documentId, a.quantity])], [1, '1', [[second.id, '2']]])
  const lines = async () => (await h.state()).purchaseOrders.find(p => p.id === later.id).lines, untouched = await lines()
  const kept = await decide(manager, 'supply.change.reject', plan, buffer, { reason: 'synthetic-larder-204 keep the buffer' })
  assert.deepEqual([kept.decision, kept.note], ['rejected', 'synthetic-larder-204 keep the buffer']); assert.deepEqual(await lines(), untouched)
  // The supplier slips the first PO past both orders: the orders it hurts are named and the PO is the expedite.
  const slipped = await h.command('po.revise', { poId: sooner.id, version: sooner.version, expectedDate: date(20), note: 'Supplier delay' })
  plan = await read()
  const expedite = find(plan, 'expedite', slipped)
  assert.deepEqual([expedite.requestedDate, expedite.quantity, expedite.affected.map(a => [a.documentId, a.shortage])], [date(10), '3', [[first.id, '1'], [second.id, '2']]])

  // Agents never decide; a stale view, an unknown key or a missing reason is refused.
  await decide(agent, 'supply.change.approve', plan, expedite, {}, { error: 'FORBIDDEN' })
  await decide(buyer, 'supply.change.approve', plan, expedite, { reason: '' }, { error: 'INPUT' })
  await decide(buyer, 'supply.change.approve', { ...plan, version: plan.version - 1 }, expedite, {}, { error: 'STALE' })
  await decide(buyer, 'supply.change.approve', plan, { key: 'unknown' }, {}, { error: 'NOT_FOUND' })
  await decide(buyer, 'supply.change.approve', plan, expedite, { inputsDigest: 'synthetic-larder-208' }, { error: 'STALE' })
  const before = await h.state(), outbound = h.outboundCount()
  const approved = await decide(buyer, 'supply.change.approve', plan, expedite)
  assert.deepEqual([approved.decision, approved.category, approved.recommendation.affected.map(a => a.documentId)], ['approved', 'supply-change', [first.id, second.id]])
  // The approval records the exact inputs it was given for; a view older than the change it caused is refused.
  assert.deepEqual([approved.inputs.stateVersion, approved.inputs.asOf, approved.inputs.digest], [plan.version, plan.asOf, expedite.inputsDigest])
  await decide(manager, 'supply.change.approve', plan, expedite, { inputsDigest: expedite.inputsDigest }, { error: 'STALE' })
  // An approved expedite is a recorded request: the supplier's date and every commitment stay as they were, and nothing is sent.
  const after = await h.state(), requested = after.purchaseOrders.find(p => p.id === sooner.id).lines[0]
  assert.deepEqual([requested.supplyRequest.kind, requested.supplyRequest.requestedDate, requested.expectedDate], ['expedite', date(10), date(20)])
  assert.deepEqual([after.reservations, after.movements], [before.reservations, before.movements]); assert.equal(h.outboundCount(), outbound)

  // The customer then cancels the second order: its reservation is released, the first is covered by stock and the later PO,
  // and the delayed PO is no longer needed by anyone. Only a manager can cancel it.
  const live = (await h.state()).salesOrders.find(o => o.id === second.id)
  await h.command('so.cancelLine', { orderId: live.id, version: live.version, lineId: live.lines[0].id, quantity: '3', customerApproval: { name: 'Buyer', reference: 'Cancellation email', approvedOn: date(0) }, reason: 'Customer cancelled' })
  const orphans = async () => {
    const s = await h.invariant()
    const open = new Set(s.salesOrders.filter(o => !['cancelled', 'shipped'].includes(o.status)).map(o => o.id))
    return s.reservations.filter(r => !open.has(r.demandId))
  }
  assert.deepEqual(await orphans(), [])
  plan = await read()
  assert.deepEqual(plan.recommendations.filter(r => r.kind === 'expedite'), [])
  const surplus = find(plan, 'cancel', slipped)
  assert.deepEqual([surplus.quantity, surplus.requestedDate, surplus.affected], ['4', null, []])
  await decide(buyer, 'supply.change.approve', plan, surplus, {}, { error: 'FORBIDDEN' })
  await decide(manager, 'supply.change.approve', plan, surplus)
  const trimmed = (await h.state()).purchaseOrders.find(p => p.id === sooner.id)
  assert.deepEqual([trimmed.status, trimmed.lines[0].quantity, trimmed.lines[0].cancelled, trimmed.exposure, trimmed.history.at(-1).change], ['cancelled', '0', '4', '0', 'supply change approved: cancel'])
  assert.deepEqual(await orphans(), [])
  plan = await read()
  assert.equal(find(plan, 'cancel', slipped), undefined)
  const covered = await (await h.request('/api/larder/planning/materials')).json()
  assert.deepEqual(covered.requirements.map(r => [r.documentId, r.shortage]), [[first.id, '0']])

  // The audit holds each decision.
  const trail = await (await h.request('/api/larder/audit?command=supply.change.approve')).json()
  assert.ok(trail.entries.some(e => e.subjectId === sooner.id))

  // Restart and the business archive reproduce the recommendations and the recorded decisions.
  const expected = await read()
  await h.restart(); assert.deepEqual(await read(), expected)
  const archive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  const restored = await target.request('/api/larder/archive/restore', { method: 'POST', body: archive }); assert.equal(restored.status, 200, await restored.text())
  assert.deepEqual((await (await target.request('/api/larder/planning/supply-changes')).json()).recommendations, expected.recommendations)
  assert.deepEqual((await target.state()).purchaseOrders.find(p => p.id === sooner.id).lines, (await h.state()).purchaseOrders.find(p => p.id === sooner.id).lines)
  await h.invariant()
}

const mrp007Deferral = async t => {
  const h = await installation(); t.after(() => h.close())
  const buyer = await h.person('mrp2-defer-buyer@example.test', 'buyer'), agent = await h.person('mrp2-defer-agent@example.test', 'agent')
  const raw = await h.command('item.save', { sku: 'synthetic-larder-205', name: 'Deferral raw', kind: 'buy', baseUnit: 'each' })
  const customer = await h.command('party.save', { name: 'Deferral customer', kind: 'customer' }), supplier = await h.command('party.save', { name: 'Deferral supplier', kind: 'supplier' })
  const draft = await h.command('po.draft', { supplierId: supplier.id, expectedDate: date(2), reason: 'synthetic-larder-206 early supply', lines: [{ itemId: raw.id, quantity: '5', unitPrice: '2' }] })
  const po = await h.command('po.approve', { poId: draft.id, version: draft.version })
  const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: date(30), lines: [{ itemId: raw.id, quantity: '5', unitPrice: '10' }] })
  const sale = await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  const plan = await (await h.request('/api/larder/planning/supply-changes')).json()
  const [defer] = plan.recommendations
  assert.deepEqual([plan.recommendations.length, defer.kind, defer.requestedDate, defer.quantity, defer.affected.map(a => a.documentId)], [1, 'defer', date(30), '5', [sale.id]])
  const done = await h.command('supply.change.approve', { key: defer.key, version: plan.version, asOf: plan.asOf, reason: 'synthetic-larder-207 cash timing' })
  assert.equal(done.recommendation.kind, 'defer')
  const line = (await h.state()).purchaseOrders.find(p => p.id === po.id).lines[0]
  assert.deepEqual([line.supplyRequest.kind, line.supplyRequest.requestedDate, line.expectedDate], ['defer', date(30), date(2)])
  // BUY-009: the line keeps the date we asked for (requestedDate) apart from the supplier's own, which only a recorded confirmation sets.
  assert.deepEqual([line.requestedDate, line.confirmedDate ?? null, line.confirmation ?? null], [date(30), null, null])
  const current = async () => (await h.state()).purchaseOrders.find(p => p.id === po.id)
  const send = async (who, extra = {}, opts) => who.run('po.confirm', { poId: po.id, version: (await current()).version, lineId: line.id, supplierReference: 'synthetic-larder-241', source: 'phone', confirmedDate: date(28), ...extra }, opts)
  await send(agent, {}, { error: 'FORBIDDEN' })
  await send(buyer, { source: undefined }, { error: 'INPUT' }); await send(buyer, { source: 'smoke signal' }, { error: 'INPUT' }); await send(buyer, { supplierReference: '' }, { error: 'INPUT' })
  assert.deepEqual((await current()).lines[0].confirmation ?? null, null)
  await send(buyer)
  const kept = (await current()).lines[0]
  assert.deepEqual([kept.requestedDate, kept.confirmedDate, kept.expectedDate, kept.confirmation.source, kept.confirmation.reference, kept.confirmation.by === buyer.id, kept.supplyRequest.requestedDate], [date(30), date(28), date(28), 'phone', 'synthetic-larder-241', true, date(30)])
  const audit = (await (await h.request('/api/larder/audit?type=po.confirm&limit=20')).json()).entries
  assert.deepEqual(audit.map(e => [e.actorId, e.subjectId, e.after.lines[0].confirmation.source, e.after.lines[0].confirmation.reference, e.after.lines[0].requestedDate]), [[buyer.id, po.id, 'phone', 'synthetic-larder-241', date(30)]])
  await h.invariant()
}

test('MRP-007 a cancel worth at least the PO spend threshold needs the policy signatures on the exact cancellation, a smaller one keeps the manager alone, and the owner decides too', async t => {
  const h = await installation(); t.after(() => h.close())
  const person = (name, role) => h.person(`mrp2s-${name}@example.test`, role)
  const buyer = await person('buyer', 'buyer'), first = await person('first', 'manager'), second = await person('second', 'manager'), agent = await person('agent', 'agent')
  const raw = await h.command('item.save', { sku: 'synthetic-larder-209', name: 'Threshold raw', kind: 'buy', baseUnit: 'each' })
  const supplier = await h.command('party.save', { name: 'Threshold supplier', kind: 'supplier' })
  const surplus = async (quantity, days) => { const p = await h.command('po.draft', { supplierId: supplier.id, expectedDate: date(days), reason: 'synthetic-larder-210 surplus', lines: [{ itemId: raw.id, quantity, unitPrice: '2' }] }); return h.command('po.approve', { poId: p.id, version: p.version }) }
  const read = async () => (await h.request('/api/larder/planning/supply-changes')).json()
  const cancel = async po => { const plan = await read(); return { plan, rec: plan.recommendations.find(r => r.kind === 'cancel' && r.poId === po.id) } }
  const decide = (who, { plan, rec }, extra = {}, opts = {}) => who.run('supply.change.approve', { key: rec.key, version: plan.version, asOf: plan.asOf, inputsDigest: rec.inputsDigest, reason: 'synthetic-larder-211 surplus', ...extra }, opts)
  const line = async po => (await h.state()).purchaseOrders.find(p => p.id === po.id).lines[0]

  // A cancel worth $8 is above the threshold: one signature trims nothing, the buyer and an agent cannot sign, and one person cannot sign twice.
  const big = await surplus('4', 4)
  await h.command('approval.policy', { category: 'spend', thresholdUsd: '5', signatures: 2, expiryMinutes: 60, reason: 'Two people above five dollars' })
  let view = await cancel(big)
  await decide(agent, view, {}, { error: 'FORBIDDEN' }); await decide(buyer, view, {}, { error: 'FORBIDDEN' })
  const one = await decide(first, view)
  assert.deepEqual([one.category, one.valueUsd, one.remainingAtSigning, (await line(big)).quantity], ['spend', '8', 1, '4'])
  view = await cancel(big)
  await decide(first, view, {}, { error: 'DUPLICATE_SIGNATURE' })
  // A changed order voids the signature; the cancellation is then signed again from the new inputs.
  await h.command('po.revise', { poId: big.id, version: (await h.state()).purchaseOrders.find(p => p.id === big.id).version, expectedDate: date(5), note: 'synthetic-larder-212 supplier moved the date' })
  assert.equal((await h.state()).approvalSignatures.find(x => x.id === one.id).status, 'invalidated')
  view = await cancel(big)
  assert.equal((await decide(first, view)).remainingAtSigning, 1)
  view = await cancel(big)
  const done = await decide(second, view)
  assert.deepEqual([done.decision, done.signatureIds.length, done.inputs.digest === view.rec.inputsDigest, (await line(big)).quantity, (await line(big)).cancelled], ['approved', 2, true, '0', '4'])

  // Below the threshold the manager decides alone, and the owner may decide a cancel as well.
  await h.command('approval.policy', { category: 'spend', thresholdUsd: '100', signatures: 2, expiryMinutes: 60, reason: 'Raise the limit' })
  const small = await surplus('2', 4)
  assert.equal((await decide(first, await cancel(small))).decision, 'approved')
  const owned = await surplus('3', 4)
  assert.equal((await h.command('supply.change.approve', { ...(({ plan, rec }) => ({ key: rec.key, version: plan.version, asOf: plan.asOf }))(await cancel(owned)), reason: 'synthetic-larder-213 owner trims' })).decision, 'approved')
  assert.deepEqual([(await line(small)).quantity, (await line(owned)).quantity], ['0', '0'])
  await h.invariant()
})

test('MRP-005 approved supply changes go out once through the configured provider and only the supplier moves the confirmed date', async t => {
  await cases(t, [
    ['MRP-005 sends the exact approved expedite and cancellation once each, and only supplier confirmation changes the confirmed date', mrp005Expedite],
    ['MRP-005 sends approved deferrals through the configured provider and retains accepted, rejected and uncertain outcomes', mrp005Deferral],
  ])
})

test('MRP-007 expedite, cancellation and deferral recommendations name the orders they affect and stay recorded requests until approved', async t => {
  await cases(t, [
    ['MRP-007 a delayed component PO recommends an expedite naming the orders it hurts, cancelling a demand turns surplus into a cancel only a manager approves, and no reservation is orphaned', mrp007Expedite],
    ["MRP-007 supply that lands weeks before its demand recommends a deferral to the day it is first needed and an approved deferral is only a recorded request, and the supplier\\'s confirmation lands beside it as its own date, audited", mrp007Deferral],
  ])
})
