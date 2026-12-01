import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { evidence, installation } from './harness.mjs'

const checkAUTOAppAlertsHonorWorkingHoursRecipients = ['AUTO-002 in-app alerts honor working hours and recipients, survive restart, and stop after resolution', async t => {
  const h = await installation({ now: '2026-07-10T23:30:00.000Z' }) // Friday, 16:30 Pacific
  t.after(() => h.close())
  const manager = await h.person('alerts-manager@example.test', 'manager')
  const warehouse = await h.person('alerts-warehouse@example.test', 'warehouse')
  const buyer = await h.person('alerts-buyer@example.test', 'buyer')
  const viewer = await h.person('alerts-viewer@example.test', 'viewer')
  const location = await h.command('location.save', { name: 'Main bin' })
  const other = await h.command('location.save', { name: 'Overflow bin' })
  const scoped = await h.person('alerts-overflow@example.test', 'warehouse')
  await h.command('member.scope', { operatorId: scoped.id, locations: [other.id], reason: 'Overflow only' })
  const outbound = h.outboundCount()
  const item = await h.command('item.save', { sku: 'SHEET', name: 'Sheet', kind: 'buy', baseUnit: 'each', catalogLocations: [{ locationId: location.id, reorderPoint: '3' }] })
  const incoming = await h.command('item.save', { sku: 'ROD', name: 'Rod', kind: 'buy', baseUnit: 'each' })
  const supplier = await h.command('party.save', { name: 'Rod supplier', kind: 'supplier' })
  const customer = await h.command('party.save', { name: 'Sheet customer', kind: 'customer' })
  await h.command('opening.record', { locationId: location.id, countedOn: '2026-07-10', countedBy: 'Olive', valuationBasis: 'owner-estimate',
    evidence: evidence('Counted three sheets'),
    lines: [{ itemId: item.id, quantity: '3', unitCost: '1' }] })
  let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-07-10', reason: 'Inbound rods',
    lines: [{ itemId: incoming.id, quantity: '1', unitPrice: '2' }] })
  po = await h.command('po.approve', { poId: po.id, version: po.version })

  const settings = { version: 0, enabled: true, timeZone: 'America/Los_Angeles', weekdays: [1, 2, 3, 4, 5],
    startsAt: '09:00', endsAt: '17:00', escalation: { kind: 'person', value: manager.id }, escalateAfterMinutes: 30 }
  const stockSettings = { ...settings, kind: 'low-stock', recipient: { kind: 'role', value: 'warehouse' } }
  await buyer.run('alert.save', stockSettings, { error: 'FORBIDDEN' })
  await manager.run('alert.save', { ...stockSettings, startsAt: '17:01' }, { error: 'INPUT' })
  await manager.run('alert.save', { ...stockSettings, recipient: { kind: 'person', value: 'different-company' } }, { error: 'INPUT' })
  const stockPolicy = await manager.run('alert.save', stockSettings)
  await manager.run('alert.save', { ...stockSettings, enabled: false }, { error: 'STALE' })
  await manager.run('alert.save', { ...settings, kind: 'overdue-po', recipient: { kind: 'person', value: buyer.id } })

  const tick = async (app = h) => assert.equal((await (await app.mf.getWorker()).scheduled()).outcome, 'ok')
  const occurrences = async () => (await h.state(manager.cookie)).alertOccurrences
  const noticeList = async person => (await h.state(person.cookie)).myAlerts
  await tick()
  assert.deepEqual(await occurrences(), [], 'Stock at its threshold and a PO due today are still on time')
  await h.advanceClock('2026-07-11T00:00:00.000Z') // Friday at closing time
  let sale = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-07-20', lines: [{ itemId: item.id, quantity: '1', unitPrice: '8' }] })
  sale = await h.command('so.confirm', { orderId: sale.id, version: sale.version })
  await tick()
  assert.deepEqual(await occurrences(), [], 'The end of working hours is exclusive')
  await h.advanceClock('2026-07-11T16:00:00.000Z')
  await tick()
  assert.deepEqual(await occurrences(), [], 'Saturday is outside the configured workweek')
  await h.advanceClock('2026-07-13T15:59:00.000Z')
  await tick()
  assert.deepEqual(await occurrences(), [], 'The summer UTC offset keeps this before 9 AM Pacific')

  await h.advanceClock('2026-07-13T16:00:00.000Z')
  await Promise.all([tick(), tick()])
  let entries = await occurrences()
  assert.equal(entries.length, 2)
  const stock = entries.find(entry => entry.source.kind === 'low-stock')
  const late = entries.find(entry => entry.source.kind === 'overdue-po')
  assert.equal(stock.source.available, '2')
  assert.equal(stock.source.threshold, '3')
  assert.equal(late.source.dueOn, '2026-07-10')
  assert.equal(late.source.poId, po.id)
  assert.deepEqual(stock.initial.recipientIds, [warehouse.id])
  assert.deepEqual(late.initial.recipientIds, [buyer.id])
  assert.deepEqual((await noticeList(warehouse)).map(x => x.id), [stock.id + ':alert'])
  assert.deepEqual((await noticeList(buyer)).map(x => x.id), [late.id + ':alert'])
  assert.deepEqual(await noticeList(viewer), [])
  assert.deepEqual(await noticeList(scoped), [])
  assert.deepEqual((await h.state(buyer.cookie)).alertPolicies, [])
  assert.deepEqual((await h.state(buyer.cookie)).alertOccurrences, [])
  await warehouse.run('alert.snooze', { occurrenceId: stock.id, version: stock.version, minutes: 60 }, { error: 'FORBIDDEN' })

  await h.advanceClock('2026-07-13T16:05:00.000Z')
  const snoozed = await manager.run('alert.snooze', { occurrenceId: stock.id, version: stock.version, minutes: 60 })
  assert.equal(snoozed.snoozedUntil, '2026-07-13T17:05:00.000Z')
  const receipt = await h.command('receipt.create', { poId: po.id, supplierReference: 'Hold for inspection', lines: [
    { lineId: po.lines[0].id, locationId: location.id, quantity: '1', lot: 'ROD-1', inspection: 'quarantine' },
  ] })
  assert.equal((await occurrences()).find(x => x.id === late.id).closedAt, null)
  await h.restart()
  await h.command('quarantine.decide', { itemId: incoming.id, locationId: location.id, lotId: receipt.lines[0].lotId,
    quantity: '1', decision: 'release', reason: 'Rods passed inspection' })
  assert.equal((await occurrences()).find(x => x.id === late.id).closedAt, '2026-07-13T16:05:00.000Z')
  await h.advanceClock('2026-07-13T16:30:00.000Z')
  await tick()
  assert.deepEqual(await noticeList(manager), [])
  await h.advanceClock('2026-07-13T17:05:00.000Z')
  await Promise.all([tick(), tick()])
  assert.deepEqual((await noticeList(manager)).map(x => [x.id, x.at]), [[stock.id + ':escalation', '2026-07-13T17:05:00.000Z']])
  assert.equal((await occurrences()).find(x => x.id === late.id).escalation, null)
  await h.advanceClock('2026-07-14T16:00:00.000Z')
  await tick()
  assert.equal((await occurrences()).length, 2)
  assert.equal((await noticeList(manager)).length, 1)

  const currentSale = (await h.state()).salesOrders.find(x => x.id === sale.id)
  await h.command('so.cancelLine', { orderId: sale.id, lineId: sale.lines[0].id, quantity: '1', version: currentSale.version, reason: 'Customer withdrew line',
    customerApproval: { name: 'Customer buyer', reference: 'PO update', approvedOn: '2026-07-14' } })
  assert.equal((await occurrences()).find(x => x.id === stock.id).closedAt, '2026-07-14T16:00:00.000Z')
  const nextSale = await h.command('so.quote', { customerId: customer.id, promiseDate: '2026-07-20', lines: [{ itemId: item.id, quantity: '1', unitPrice: '8' }] })
  await h.command('so.confirm', { orderId: nextSale.id, version: nextSale.version })
  await tick()
  entries = await occurrences()
  assert.equal(entries.length, 3, 'A real recovery followed by a new shortage is a new occurrence even between ticks')
  assert.equal(entries.filter(x => x.policyId === stockPolicy.id && !x.closedAt).length, 1)
  assert.equal((await noticeList(warehouse)).length, 2)
  assert.equal(h.outboundCount(), outbound)

  const archive = await (await h.request('/api/larder/archive')).json()
  const otherCompany = await installation({ now: '2026-07-14T17:00:00.000Z' })
  t.after(() => otherCompany.close())
  await tick(otherCompany)
  assert.deepEqual((await otherCompany.state()).alertOccurrences, [])
  const imported = await otherCompany.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(imported.status, 200)
  const { result } = await imported.json()
  assert.equal(result.pausedAlerts, 2)
  assert.equal(result.stoppedAlerts, 1)
  await tick(otherCompany)
  const restored = await otherCompany.state()
  assert.equal(restored.alertOccurrences.length, 3)
  assert.ok(restored.alertOccurrences.every(x => x.closedAt))
  assert.ok(restored.alertPolicies.every(x => !x.enabled))
  assert.deepEqual(restored.myAlerts, [])
  const reexported = await (await otherCompany.request('/api/larder/archive')).json()
  assert.deepEqual(reexported.records.alertPolicies.map(({ enabledBeforeRestore, restoredAt, ...policy }) => {
    assert.ok(restoredAt)
    return { ...policy, enabled: enabledBeforeRestore }
  }), archive.records.alertPolicies)
  assert.deepEqual(reexported.records.alertOccurrences.map(entry => {
    if (entry.closure !== 'restored') return entry
    assert.ok(entry.closedAt)
    const { closure, ...history } = entry
    return { ...history, closedAt: null }
  }), archive.records.alertOccurrences)
}]

const checkAUTOSeparatesStaggeredOverduePOOccurrencesChecks = ['AUTO-002 separates staggered overdue PO occurrences and checks recipients at commit', async t => {
  let interleave = async () => {}
  const h = await installation({ now: '2026-07-13T16:00:00.000Z', beforeCommit: event => interleave(event) })
  t.after(() => h.close())
  const manager = await h.person('staggered-manager@example.test', 'manager')
  const buyer = await h.person('staggered-buyer@example.test', 'buyer')
  const location = await h.command('location.save', { name: 'Receiving' })
  const item = await h.command('item.save', { sku: 'TUBING', name: 'Tubing', kind: 'buy', baseUnit: 'each' })
  const supplier = await h.command('party.save', { name: 'Tubing supplier', kind: 'supplier' })
  let po = await h.command('po.draft', { supplierId: supplier.id, expectedDate: '2026-07-10', reason: 'Staggered delivery',
    lines: [
      { itemId: item.id, quantity: '1', unitPrice: '2' },
      { itemId: item.id, quantity: '1', unitPrice: '2', expectedDate: '2026-07-14' },
    ] })
  po = await h.command('po.approve', { poId: po.id, version: po.version })
  const settings = { kind: 'overdue-po', version: 0, enabled: true, timeZone: 'America/Los_Angeles', weekdays: [1, 2, 3, 4, 5],
    startsAt: '09:00', endsAt: '17:00', recipient: { kind: 'person', value: buyer.id },
    escalation: { kind: 'person', value: manager.id }, escalateAfterMinutes: 15 }
  const policy = await manager.run('alert.save', settings)
  const attempts = []
  interleave = async ({ type, stateVersion }) => {
    if (type !== 'alert.check') return
    attempts.push(stateVersion)
    if (attempts.length === 1) {
      const revoked = await h.request('/auth/operator/status', { method: 'POST', body: { operatorId: buyer.id, status: 'inactive' } })
      assert.equal(revoked.status, 200)
    }
  }
  assert.equal((await manager.run('alert.check', {})).recorded.initial, 0)
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0], attempts[1], 'Native deactivation leaves the Larder version unchanged')
  interleave = async () => {}

  const paused = await manager.run('alert.save', { ...settings, version: policy.version, enabled: false })
  await manager.run('alert.save', { ...settings, version: paused.version }, { error: 'INPUT' })
  await manager.run('alert.save', { ...settings, version: paused.version, recipient: { kind: 'role', value: 'manager' } })
  const tick = async () => assert.equal((await (await h.mf.getWorker()).scheduled()).outcome, 'ok')
  const entries = async () => (await h.state(manager.cookie)).alertOccurrences
  await tick()
  const [first] = await entries()
  assert.deepEqual(first.overdueLineIds, [po.lines[0].id])
  assert.deepEqual(first.initial.recipientIds, [manager.id])

  po = await h.command('po.revise', { poId: po.id, lineId: po.lines[0].id, expectedDate: '2026-07-14', version: po.version, note: 'Supplier updated shipping date' })
  await h.advanceClock('2026-07-13T16:30:00.000Z')
  await tick()
  assert.equal((await entries())[0].closedAt, null)
  assert.equal((await entries())[0].escalation, null)
  await h.command('receipt.create', { poId: po.id, supplierReference: 'Accepted first delivery', lines: [
    { lineId: po.lines[0].id, locationId: location.id, quantity: '1', inspection: 'accept' },
  ] })
  assert.equal((await entries())[0].closedAt, '2026-07-13T16:30:00.000Z')
  await h.advanceClock('2026-07-15T16:00:00.000Z')
  await tick()
  const [resolved, second] = await entries()
  assert.equal(resolved.id, first.id)
  assert.equal(resolved.escalation, null)
  assert.equal(second.source.poId, po.id)
  assert.deepEqual(second.overdueLineIds, [po.lines[1].id])
  assert.equal(second.closedAt, null)
}]

journey("AUTO-002 scheduled alert lifecycle and authority", [
  checkAUTOAppAlertsHonorWorkingHoursRecipients,
  checkAUTOSeparatesStaggeredOverduePOOccurrencesChecks,
])
