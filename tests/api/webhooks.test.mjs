import assert from 'node:assert/strict'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { evidence, installation, workshop } from './harness.mjs'

test('CONN-014 signs production output, retries across restart and closes only on receiver acknowledgment', async t => {
  let signingSecret, responseStatus = 503, releaseAcknowledgment, pauseAcknowledgment
  const received = [], processed = new Set()
  const receiver = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const expected = Buffer.from('sha256=' + createHmac('sha256', signingSecret).update(body).digest('hex'))
    const signature = Buffer.from(request.headers['x-larder-signature'] ?? '')
    const valid = expected.length === signature.length && timingSafeEqual(expected, signature)
    const event = JSON.parse(body)
    const id = request.headers['x-larder-event-id'], subscription = request.headers['x-larder-subscription-id']
    const verified = valid && id === event.id && request.method === 'POST' && request.url === '/output'
    received.push({ body: body.toString(), id, subscription, verified })
    if (!verified) { response.writeHead(401).end(); return }
    processed.add(subscription + ':' + id)
    if (pauseAcknowledgment) await pauseAcknowledgment
    response.writeHead(responseStatus, { location: '/must-not-follow' }).end()
  })
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  t.after(() => { releaseAcknowledgment?.(); receiver.closeAllConnections(); receiver.close() })

  const origin = `http://127.0.0.1:${receiver.address().port}`, endpoint = origin + '/output'
  const h = await installation({ now: '2026-11-01T12:00:00.000Z', webhookReceiver: origin })
  t.after(() => h.close())
  const tick = async (app = h) => assert.equal((await (await app.mf.getWorker()).scheduled({ cron: '* * * * *' })).outcome, 'ok')
  const manager = await h.person('manager@example.test', 'manager')
  const config = { name: 'Factory monitor', endpoint, consent: true }
  assert.equal((await h.send('webhook.subscribe', config, { as: '' })).res.status, 401)
  await manager.run('webhook.subscribe', config, { error: 'FORBIDDEN' })
  await h.command('webhook.subscribe', { ...config, consent: false }, { error: 'INPUT' })
  await h.command('webhook.subscribe', { ...config, endpoint: h.origin + '/auth/session' }, { error: 'INPUT' })
  const subscribeId = 'larder-webhook-subscribe'
  const subscription = await h.command('webhook.subscribe', config, { commandId: subscribeId })
  signingSecret = subscription.signingSecret
  assert.match(signingSecret, /^[a-zA-Z0-9_-]{43}$/, 'Returns a generated signing value once')
  const repeatedSubscription = await h.command('webhook.subscribe', config, { commandId: subscribeId })
  assert.equal(repeatedSubscription.id, subscription.id)
  assert.ok(!('signingSecret' in repeatedSubscription))
  assert.equal((await h.state()).webhookDeliveries.length, 0)
  const w = await workshop(h)
  let work = await h.command('wo.draft', { itemId: w.board.id, quantity: '5', requiredBy: '2026-11-01', reason: 'Market stock' })
  work = await h.command('wo.release', { workOrderId: work.id, version: work.version })
  work = await h.command('wo.issue', { workOrderId: work.id, lines: [{ itemId: w.timber.id, locationId: w.loc.id, quantity: '5' }, { itemId: w.oil.id, locationId: w.loc.id, quantity: '250', unit: 'ml' }] })
  const issues = (await h.state()).movements.filter(m => m.documentId === work.id && m.kind === 'issue')
  const allocations = (timber, oil) => issues.map(m => ({ movementId: m.id, quantity: m.itemId === w.timber.id ? timber : oil }))
  const output = { workOrderId: work.id, version: work.version, locationId: w.loc.id, quantity: '4', lot: 'BOARD-014', allocations: allocations('4', '0.2') }
  const outputId = 'larder-webhook-output'
  await h.command('wo.output', output, { commandId: outputId })

  await Promise.all([tick(), tick()])
  assert.equal(received.length, 1, 'Concurrent dispatchers share one claim')
  assert.equal(received[0].verified, true)
  assert.equal(received[0].subscription, subscription.id)
  const journal = await (await h.request('/api/larder/audit/events?type=work.output-recorded')).json()
  const event = journal.events[0], body = JSON.parse(received[0].body)
  assert.deepEqual(body, {
    apiVersion: '1', id: event.id, type: 'work.output-recorded', at: event.at,
    workOrder: { id: work.id, version: event.source.version },
    output: { batchId: event.details.batchId, itemId: w.board.id, lotId: event.details.lotId, movementId: event.details.movementId, good: '4', scrap: '0', unit: 'each' },
  })
  const delivery = async (app = h) => (await app.state()).webhookDeliveries[0]
  const caseFor = async (app = h) => (await app.state()).followUpCases.find(f => f.kind === 'webhook-delivery')
  let failed = await delivery(), followUp = await caseFor()
  const retry = () => ({ deliveryId: failed.id, version: failed.version })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.attempts[0].httpStatus, 503)
  assert.equal(failed.dueAt, '2026-11-01T12:01:00.000Z')
  assert.equal(followUp.status, 'following up')
  assert.equal(followUp.ownerId, (await h.state()).actor.id)
  assert.equal(followUp.ownerId, followUp.escalationOwnerId)
  assert.equal(followUp.dueOn, '2026-11-01')
  assert.ok(followUp.nextAction)
  assert.equal(followUp.history.at(-1).deliveryAttempt.eventId, event.id)
  const managerView = await h.state(manager.cookie)
  assert.equal(managerView.webhookSubscriptions.length + managerView.webhookDeliveries.length, 0)
  assert.ok(!managerView.followUpCases.some(f => f.key === followUp.key))
  await manager.run('webhook.retry', retry(), { error: 'FORBIDDEN' })
  await h.command('exception.resolve', { key: followUp.key, note: 'Checked the receiver' }, { error: 'NOT_RESOLVABLE' })
  await h.command('exception.escalate', { key: followUp.key, version: followUp.version, note: 'Owner checking the receiver', evidence: [evidence('Receiver maintenance notice')] })
  const escalation = (await caseFor()).history.find(e => e.type === 'escalated')
  const evidencePath = `/api/larder/attachments/${escalation.evidence[0].id}`
  assert.equal(await (await h.request(evidencePath)).text(), 'Receiver maintenance notice')
  assert.equal((await h.request(evidencePath, { as: manager.cookie })).status, 403)
  const auditText = await (await h.request('/api/larder/audit.json')).text()
  assert.ok(!auditText.includes(signingSecret) && !auditText.includes(endpoint), 'Audit omits receiver secrets and endpoint configuration')

  await h.restart()
  await h.command('wo.output', output, { commandId: outputId })
  await tick()
  assert.equal(received.length, 1, 'The stored backoff survives restart and production replay')
  assert.equal((await h.state()).webhookDeliveries.length, 1)
  await h.advanceClock('2026-11-01T12:01:00.000Z')
  responseStatus = 302
  await tick()
  failed = await delivery()
  assert.equal(received.length, 2, 'Redirect was recorded without being followed')
  assert.equal(failed.attempts[1].httpStatus, 302)
  assert.equal(failed.dueAt, '2026-11-01T12:06:00.000Z')

  const payload = retry(), retryId = 'larder-webhook-manual-retry'
  const queued = await h.command('webhook.retry', payload, { commandId: retryId })
  assert.equal(queued.status, 'queued')
  assert.equal((await caseFor()).status, 'following up', 'Queueing a retry cannot close the case')
  await h.restart()
  const bundleText = await (await h.request('/api/larder/archive')).text()
  assert.ok(!bundleText.includes(signingSecret) && !bundleText.includes(endpoint), 'Portable archive omits live receiver configuration')
  const bundle = JSON.parse(bundleText)
  const restored = await installation({ now: '2026-11-01T12:02:00.000Z', webhookReceiver: origin })
  t.after(() => restored.close())
  assert.equal((await restored.request('/api/larder/archive/restore', { method: 'POST', raw: bundleText })).status, 200)
  const restoredArchive = await (await restored.request('/api/larder/archive')).json()
  assert.deepEqual(restoredArchive.records.webhookSubscriptions, bundle.records.webhookSubscriptions.map(s => ({
    ...s, status: 'restored', statusBeforeRestore: s.status,
  })))
  for (const kind of ['webhookDeliveries', 'followUps'])
    assert.deepEqual(restoredArchive.records[kind], bundle.records[kind], `Re-export preserves archived ${kind}`)
  assert.deepEqual(restoredArchive.changeEvents, bundle.changeEvents)
  assert.equal((await caseFor(restored)).status, 'following up')
  await tick(restored)
  assert.equal(received.length, 2, 'Archive restore does not resume deliveries')

  responseStatus = 204
  pauseAcknowledgment = new Promise(resolve => { releaseAcknowledgment = resolve })
  const inFlight = tick()
  let inFlightArchive
  try {
    for (let i = 0; i < 200 && received.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(received.length, 3)
    assert.equal((await delivery()).status, 'sending')
    assert.equal((await caseFor()).status, 'following up')
    assert.deepEqual(await h.command('webhook.retry', payload, { commandId: retryId }), queued)
    inFlightArchive = await (await h.request('/api/larder/archive')).json()
  } finally { releaseAcknowledgment(); await inFlight }
  const inFlightRestore = await installation({ now: '2026-11-01T12:02:00.000Z', webhookReceiver: origin })
  t.after(() => inFlightRestore.close())
  assert.equal((await inFlightRestore.request('/api/larder/archive/restore', { method: 'POST', body: inFlightArchive })).status, 200)
  await tick(inFlightRestore)
  assert.deepEqual(await delivery(inFlightRestore), inFlightArchive.records.webhookDeliveries[0])
  assert.equal(received.length, 3, 'An expired restored claim is historical and cannot schedule another attempt')
  assert.equal((await delivery()).status, 'delivered')
  assert.deepEqual((await delivery()).attempts.map(a => a.httpStatus), [503, 302, 204])
  assert.equal((await caseFor()).status, 'closed')
  assert.equal((await caseFor()).history.at(-1).deliveryAttempt.httpStatus, 204)
  assert.deepEqual(received, Array.from({ length: 3 }, () => received[0]))
  assert.equal(processed.size, 1, 'A receiver can deduplicate effects using the same subscription and event ID')
  await tick()
  assert.equal(received.length, 3, 'Acknowledged deliveries have no automatic retry')
  await h.command('webhook.stop', { subscriptionId: subscription.id, version: subscription.version })
  work = (await h.state()).workOrders.find(row => row.id === work.id)
  await h.command('wo.output', { ...output, version: work.version, quantity: '1', lot: 'BOARD-015', allocations: allocations('1', '0.05') })
  assert.equal((await h.state()).webhookDeliveries.length, 1, 'Stopping a subscription prevents new deliveries')
})
