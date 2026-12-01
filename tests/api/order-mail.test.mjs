import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { journey } from './journey.mjs'
import { installation } from './harness.mjs'

const commandType = 'orderMail.send'
const reviewPath = (kind, orderId) => `/api/larder/order-mail/${kind}/${orderId}`
async function review(h, kind, orderId, as) {
  const response = await h.request(reviewPath(kind, orderId), { as })
  const document = await response.json()
  assert.equal(response.status, 200, JSON.stringify(document))
  return document
}
async function quote(h, email = 'customer@example.test') {
  const item = await h.command('item.save', { sku: 'WAL-1', name: 'Walnut <board>', kind: 'buy', baseUnit: 'each' })
  const party = await h.command('party.save', { name: 'Kitchen Co', kind: 'customer', email })
  const lines = [{ itemId: item.id, quantity: '2', unitPrice: '19.25' }]
  const order = await h.command('so.quote', { customerId: party.id, promiseDate: '2027-01-18', lines })
  return { item, party, order }
}
async function purchase(h, itemId) {
  const party = await h.command('party.save', { name: 'Supply Co', kind: 'supplier', email: 'supplier@example.test' })
  return h.command('po.draft', { supplierId: party.id, expectedDate: '2027-01-15', reason: 'Restock', lines: [{ itemId, quantity: '4', unitPrice: '8.5' }] })
}
async function outbox(h) {
  const result = await h.db.prepare('SELECT message FROM rer_mail_development_outbox ORDER BY sequence').all()
  return result.results.map(r => JSON.parse(r.message))
}

const checkReviewedQuoteApprovedPOEachReachLocal = ['BUY-007 reviewed quote and approved PO each reach the local outbox once across concurrent sends, replay and restart', async t => {
  const h = await installation({ mailLocal: true })
  t.after(() => h.close())
  const { item, order } = await quote(h)
  const draft = await purchase(h, item.id)
  const beforeApproval = await h.request(reviewPath('purchase-order', draft.id))
  assert.equal((await beforeApproval.json()).error.code, 'STATE')
  await h.command(commandType, { kind: 'purchase-order', orderId: draft.id, digest: 'unreviewed' }, { error: 'STATE' })
  const po = await h.command('po.approve', { poId: draft.id, version: draft.version })
  assert.equal((await h.request(reviewPath('quote', order.id), { as: '' })).status, 401)

  const expected = [
    { kind: 'quote', orderId: order.id, email: 'customer@example.test', text: /USD 38\.50/ },
    { kind: 'purchase-order', orderId: po.id, email: 'supplier@example.test', text: /2027-01-15/ },
  ]
  const payloads = []
  for (const { kind, orderId, email, text } of expected) {
    const document = await review(h, kind, orderId)
    assert.equal(document.email, email)
    assert.match(document.text, text)
    assert.equal(document.alreadySubmitted, false)
    payloads.push({ kind, orderId, digest: document.digest })
  }
  assert.deepEqual(await outbox(h), [], 'Review and approval do not send')
  const identities = []
  for (const [index, payload] of payloads.entries()) {
    const commandId = randomUUID()
    identities.push(commandId)
    const replies = await Promise.all([h.send(commandType, payload, { commandId }), h.send(commandType, payload, { commandId })])
    assert.ok(replies.every(r => r.res.ok), JSON.stringify(replies.map(r => r.body)))
    assert.ok(replies.every(r => r.body.result.id === replies[0].body.result.id))
    const result = await h.command(commandType, payload, { commandId })
    assert.equal(result.status, 'development')
    assert.equal(result.providerMessageId, null)
    assert.equal((await review(h, payload.kind, payload.orderId)).alreadySubmitted, true)
    await h.command(commandType, payload, { error: 'ALREADY_SUBMITTED' })
    await h.command(commandType, { ...payload, digest: 'changed' }, { commandId, error: 'IDEMPOTENCY' })
    const messages = await outbox(h)
    assert.equal(messages.length, index + 1)
    assert.deepEqual(messages[index].to, [expected[index].email])
    assert.equal(messages[index].deliveryId, result.id)
    const document = await h.request(`/api/larder/attachments/${result.document.id}`)
    assert.equal(document.status, 200)
    assert.match(document.headers.get('content-disposition'), /attachment/)
    const html = await document.text()
    assert.match(html, /Walnut &lt;board&gt;/)
    assert.equal(Buffer.from(messages[index].attachments[0].content, 'base64').toString(), html)
  }
  await h.restart()
  for (const [index, payload] of payloads.entries()) assert.equal((await h.command(commandType, payload, { commandId: identities[index] })).status, 'development')
  assert.equal(h.outboundCount(), 0)
  assert.equal((await outbox(h)).length, 2)
  assert.deepEqual((await h.state()).orderMail.map(m => m.orderId).sort(), [order.id, po.id].sort())
  const archive = await (await h.request('/api/larder/archive')).json()
  assert.equal(archive.records.orderMail.length, 2)
  assert.ok(archive.records.orderMail.every(m => archive.attachments.some(a => a.id === m.document.id)))
  const target = await installation({ mailLocal: true })
  t.after(() => target.close())
  const filePath = `/api/larder/attachments/${archive.records.orderMail[0].document.id}`
  assert.equal((await target.request(filePath)).status, 404)
  const missingOrder = await target.request(reviewPath('quote', order.id))
  assert.equal((await missingOrder.json()).error.code, 'NOT_FOUND')
  const restored = await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restored.status, 200, await restored.text())
  const reexport = await (await target.request('/api/larder/archive')).json()
  assert.deepEqual(reexport.records.orderMail, archive.records.orderMail)
  assert.deepEqual(reexport.attachments, archive.attachments)
  assert.deepEqual(reexport.commands, archive.commands)
  assert.equal((await target.request(filePath)).status, 200)
  assert.equal((await review(target, 'quote', order.id)).alreadySubmitted, true)
  assert.deepEqual(await outbox(target), [])
}]

const checkChecksRoleDocumentRecipientAgainBeforeAny = ['BUY-007 checks role, document and recipient again before any outbound call', async t => {
  let changeContact
  const h = await installation({ now: '2026-12-01T12:00:00.000Z', beforeCommit: ({ type }) => type === commandType ? changeContact?.() : undefined })
  t.after(() => h.close())
  const sales = await h.person('sales@example.test', 'sales')
  const buyer = await h.person('buyer@example.test', 'buyer')
  const agent = await h.person('agent@example.test', 'agent')
  const { item, party, order } = await quote(h)
  const draft = await purchase(h, item.id)
  const po = await h.command('po.approve', { poId: draft.id, version: draft.version })
  assert.equal((await h.request(reviewPath('purchase-order', po.id), { as: sales.cookie })).status, 403)
  assert.equal((await h.request(reviewPath('quote', order.id), { as: buyer.cookie })).status, 403)
  assert.equal((await h.request(reviewPath('quote', order.id), { as: agent.cookie })).status, 403)
  const poReview = await review(h, 'purchase-order', po.id, buyer.cookie)
  await buyer.run(commandType, { kind: 'quote', orderId: order.id, digest: poReview.digest }, { error: 'FORBIDDEN' })
  const first = await review(h, 'quote', order.id, sales.cookie)
  const baseline = h.outboundCount()
  const scoped = await h.person('scoped@example.test', 'sales')
  await h.command('member.scope', { operatorId: scoped.id, locations: null, costsRestricted: true })
  assert.equal((await h.request(reviewPath('quote', order.id), { as: scoped.cookie })).status, 403)
  changeContact = async () => {
    changeContact = null
    await buyer.run('party.email', { partyId: party.id, version: party.version, email: 'updated@example.test' }, { error: 'FORBIDDEN' })
    await sales.run('party.email', { partyId: party.id, version: party.version, email: 'bad-address' }, { error: 'RECIPIENT' })
    const updated = await sales.run('party.email', { partyId: party.id, version: party.version, email: 'updated@example.test' })
    assert.deepEqual(updated, { ...party, version: party.version + 1, email: 'updated@example.test' })
  }
  await sales.run(commandType, { kind: 'quote', orderId: order.id, digest: first.digest }, { error: 'STALE' })
  assert.equal(h.outboundCount(), baseline + 1, 'Only the new test invitation was mailed')
  assert.equal((await h.state()).orderMail.length, 0)
  const updated = await review(h, 'quote', order.id, sales.cookie)
  assert.equal(updated.email, 'updated@example.test')
  const edited = await h.command('so.quote', { orderId: order.id, version: order.version, promiseDate: '2027-01-19', lines: [{ itemId: item.id, quantity: '3', unitPrice: '19.25' }] })
  await sales.run(commandType, { kind: 'quote', orderId: order.id, digest: updated.digest }, { error: 'STALE' })
  const plain = await review(h, 'quote', order.id, sales.cookie)
  const priced = await sales.run('so.review', { orderId: order.id, version: edited.version, currency: 'CAD', usdRate: '0.75',
    rateDate: '2026-12-01', rateReference: 'Internal rate sheet', validUntil: '2027-01-12', paymentTerms: 'Net 30',
    discountPercent: '10', freight: '3.25', lines: [{ lineId: edited.lines[0].id, unitPrice: '24' }] })
  await sales.run(commandType, { kind: 'quote', orderId: order.id, digest: plain.digest }, { error: 'STALE' })
  const reviewed = await review(h, 'quote', order.id, sales.cookie)
  assert.match(reviewed.text, /CAD 24 \| CAD 7\.20 \| CAD 64\.80/)
  assert.match(reviewed.text, /Requested delivery: 2027-01-19\nValid through: 2027-01-12\nPayment terms: Net 30/)
  assert.match(reviewed.text, /Freight: CAD 3\.25\nTotal: CAD 68\.05/)
  assert.doesNotMatch(reviewed.text, /USD 57\.75|Internal rate sheet/)
  const printable = await h.request(`/api/larder/documents/quote/${order.id}`, { as: sales.cookie })
  assert.equal(printable.status, 200)
  const html = await printable.text()
  assert.match(html, /Total \(CAD\)<\/th><td class="num">68\.05/)
  assert.match(html, /Requested delivery/)
  assert.doesNotMatch(html, /57\.75|Internal rate sheet/)
  const sent = await sales.run(commandType, { kind: 'quote', orderId: order.id, digest: reviewed.digest })
  assert.equal(sent.status, 'accepted')
  assert.equal(sent.orderVersion, priced.version)
  assert.equal(sent.email, updated.email)
  const blockedDownload = await h.request(`/api/larder/attachments/${sent.document.id}`, { as: scoped.cookie })
  assert.equal(blockedDownload.status, 403)
  const purchaseSent = await buyer.run(commandType, { kind: 'purchase-order', orderId: po.id, digest: poReview.digest })
  assert.equal(purchaseSent.status, 'accepted')
  assert.equal(purchaseSent.email, 'supplier@example.test')
  assert.deepEqual((await h.state(sales.cookie)).orderMail.map(m => m.id), [sent.id])
  assert.deepEqual((await h.state(buyer.cookie)).orderMail.map(m => m.id), [purchaseSent.id])
  assert.deepEqual((await h.state(scoped.cookie)).orderMail, [])
  assert.equal((await h.request(`/api/larder/attachments/${purchaseSent.document.id}`, { as: sales.cookie })).status, 403)
  assert.equal((await h.state()).purchaseOrders.find(o => o.id === po.id).status, 'approved')
}]

const checkReviewedDocumentsRetainPinnedQuoteChoicesSupplier = ['BUY-007 the reviewed documents retain pinned quote choices and supplier terms, and receiving does not enable a duplicate send', async t => {
  const h = await installation({ mailLocal: true, now: '2026-12-01T12:00:00.000Z' })
  t.after(() => h.close())
  const { item, party } = await quote(h)
  const product = await h.command('item.save', { sku: 'CONFIG-MAIL', name: 'Configured board', kind: 'make', baseUnit: 'each' })
  const model = await h.command('config.save', { itemId: product.id, attributes: [{ name: 'Finish', values: ['Oil', 'Wax'] }], dimensions: [], options: [],
    rules: [{ name: 'Internal machining rule', components: [{ itemId: item.id, quantity: '1' }] }] })
  const configured = await h.command('so.quote', { customerId: party.id, promiseDate: '2027-01-18', lines: [
    { itemId: product.id, quantity: '2', unitPrice: '19.25', configuration: { modelId: model.id, selection: { attributes: { Finish: 'Wax' } } } },
  ] })
  const configuredReview = await review(h, 'quote', configured.id)
  assert.match(configuredReview.text, /Configured board · Finish: Wax/)
  assert.doesNotMatch(configuredReview.text, /Internal machining rule/)

  const supplier = await h.command('party.save', { name: 'Canadian Supply', kind: 'supplier', email: 'canada@example.test' })
  const terms = await h.command('supplier.terms', { partyId: supplier.id, itemId: item.id, partyCode: 'WAL-CAD',
    packQuantity: '1', moq: '1', leadDays: 0, weekdays: [1, 2, 3, 4, 5], currency: 'CAD',
    usdRate: '0.75', rateOn: '2026-12-01', rateSource: 'Buyer record', price: '12',
    paymentTerms: 'Net 30', freightTerms: 'FOB Toronto' })
  const draft = await h.command('po.selectQuote', { partyItemId: terms.id, version: terms.version, quantity: '4',
    requiredBy: '2027-01-15', reason: 'Restock', deliveries: [{ quantity: '2', expectedDate: '2026-12-03' }, { quantity: '2', expectedDate: '2026-12-04' }] })
  const po = await h.command('po.approve', { poId: draft.id, version: draft.version })
  const first = await review(h, 'purchase-order', po.id)
  assert.match(first.text, /Supplier code WAL-CAD \| 2 each \| CAD 12 \| CAD 24 \| 2026-12-03 \| Net 30 \| FOB Toronto/)
  assert.match(first.text, /Total: CAD 48/)
  assert.doesNotMatch(first.text, /Total: USD|Buyer record/)
  const payload = { kind: 'purchase-order', orderId: po.id, digest: first.digest }
  await h.command(commandType, payload)
  const location = await h.command('location.save', { name: 'Receiving' })
  await h.command('receipt.create', { poId: po.id, supplierReference: 'First carton',
    lines: [{ lineId: po.lines[0].id, locationId: location.id, quantity: '2' }] })
  await h.command(commandType, payload, { error: 'STALE' })
  const latest = await review(h, 'purchase-order', po.id)
  assert.notEqual(latest.digest, first.digest)
  assert.equal(latest.text, first.text)
  assert.equal(latest.alreadySubmitted, true)
  await h.command(commandType, { ...payload, digest: latest.digest }, { error: 'ALREADY_SUBMITTED' })
  assert.equal((await outbox(h)).length, 1)
}]

const checkProviderTimeoutStaysUnconfirmedReplayNeverSubmits = ['BUY-007 a provider timeout stays unconfirmed and replay never submits again', async t => {
  let attempts = 0
  const submitted = Promise.withResolvers()
  const lateReply = Promise.withResolvers()
  const h = await installation({ mailEdge: async request => {
    const message = await request.json()
    assert.deepEqual(message.to, ['customer@example.test'])
    assert.match(message.html, /Walnut &lt;board&gt;/)
    assert.equal(message.attachments.length, 1)
    attempts++
    submitted.resolve()
    await setTimeout(16_000)
    lateReply.resolve()
    return Response.json({ id: 'late-acceptance' })
  } })
  t.after(() => h.close())
  const { order } = await quote(h)
  const reviewed = await review(h, 'quote', order.id)
  const payload = { kind: 'quote', orderId: order.id, digest: reviewed.digest }
  const commandId = randomUUID()
  const sending = h.command(commandType, payload, { commandId })
  await submitted.promise
  const snapshot = await (await h.request('/api/larder/archive')).json()
  const [pending] = snapshot.records.orderMail
  assert.equal(pending.status, 'uncertain')
  assert.equal(pending.outcomeAt, null)
  assert.deepEqual(JSON.parse(snapshot.commands.find(c => c.id === commandId).result).result, pending)
  assert.ok(snapshot.attachments.some(a => a.id === pending.document.id))
  await h.command(commandType, payload, { error: 'ALREADY_SUBMITTED' })
  const sent = await sending
  assert.equal(sent.status, 'uncertain')
  assert.equal(sent.code, 'transport_error')
  assert.equal(sent.providerMessageId, null)
  assert.deepEqual(await h.command(commandType, payload, { commandId }), sent)
  await h.command(commandType, payload, { error: 'ALREADY_SUBMITTED' })
  assert.equal(attempts, 1)
  await lateReply.promise
  await h.restart()
  assert.deepEqual((await h.state()).orderMail, [sent])
  assert.deepEqual(await outbox(h), [], 'Provider timeout never falls back to local capture')
}]

journey("BUY-007 reviewed order mail evidence, authorization and retry", [
  checkReviewedQuoteApprovedPOEachReachLocal,
  checkChecksRoleDocumentRecipientAgainBeforeAny,
  checkReviewedDocumentsRetainPinnedQuoteChoicesSupplier,
  checkProviderTimeoutStaysUnconfirmedReplayNeverSubmits,
])
