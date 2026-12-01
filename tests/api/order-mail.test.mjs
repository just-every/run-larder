import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import test from 'node:test'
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

test('BUY-007 reviewed quote and approved PO each reach the local outbox once across concurrent sends, replay and restart', async t => {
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
})

test('BUY-007 checks role, document and recipient again before any outbound call', async t => {
  let changeContact
  const h = await installation({ beforeCommit: ({ type }) => type === commandType ? changeContact?.() : undefined })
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
    await h.command('party.save', { id: party.id, version: party.version, name: party.name, kind: party.kind, email: 'updated@example.test' })
  }
  await sales.run(commandType, { kind: 'quote', orderId: order.id, digest: first.digest }, { error: 'STALE' })
  assert.equal(h.outboundCount(), baseline + 1, 'Only the new test invitation was mailed')
  assert.equal((await h.state()).orderMail.length, 0)
  const updated = await review(h, 'quote', order.id, sales.cookie)
  assert.equal(updated.email, 'updated@example.test')
  const edited = await h.command('so.quote', { orderId: order.id, version: order.version, promiseDate: '2027-01-19', lines: [{ itemId: item.id, quantity: '3', unitPrice: '19.25' }] })
  await sales.run(commandType, { kind: 'quote', orderId: order.id, digest: updated.digest }, { error: 'STALE' })
  const reviewed = await review(h, 'quote', order.id, sales.cookie)
  const sent = await sales.run(commandType, { kind: 'quote', orderId: order.id, digest: reviewed.digest })
  assert.equal(sent.status, 'accepted')
  assert.equal(sent.orderVersion, edited.version)
  assert.equal(sent.email, updated.email)
  const blockedDownload = await h.request(`/api/larder/attachments/${sent.document.id}`, { as: scoped.cookie })
  assert.equal(blockedDownload.status, 403)
  const purchaseSent = await buyer.run(commandType, { kind: 'purchase-order', orderId: po.id, digest: poReview.digest })
  assert.equal(purchaseSent.status, 'accepted')
  assert.equal(purchaseSent.email, 'supplier@example.test')
  assert.equal((await h.state()).purchaseOrders.find(o => o.id === po.id).status, 'approved')
})

test('BUY-007 a provider timeout stays unconfirmed and replay never submits again', async t => {
  let attempts = 0
  const lateReply = Promise.withResolvers()
  const h = await installation({ mailEdge: async request => {
    const message = await request.json()
    assert.deepEqual(message.to, ['customer@example.test'])
    assert.match(message.html, /Walnut &lt;board&gt;/)
    assert.equal(message.attachments.length, 1)
    attempts++
    await setTimeout(16_000)
    lateReply.resolve()
    return Response.json({ id: 'late-acceptance' })
  } })
  t.after(() => h.close())
  const { order } = await quote(h)
  const reviewed = await review(h, 'quote', order.id)
  const payload = { kind: 'quote', orderId: order.id, digest: reviewed.digest }
  const commandId = randomUUID()
  const sent = await h.command(commandType, payload, { commandId })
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
})
