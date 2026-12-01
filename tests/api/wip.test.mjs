import test from 'node:test'
import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { installation, evidence, parse } from './harness.mjs'
import { february, februaryCosts, january, monthEndWork, wipCsvSection, wipStart } from './wip-fixture.mjs'

const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)

test('FLOOR-003 six of ten complete at operation one, four handed on, two held, four backordered with dated commitments, through public doors', async t => {
  const h = await installation(); t.after(() => h.close())
  const first = await h.person('wip-machinist@example.test', 'operator'), second = await h.person('wip-coater@example.test', 'operator')
  const manager = await h.person('wip-manager@example.test', 'manager'), agent = await h.person('wip-agent@example.test', 'agent'), viewer = await h.person('wip-viewer@example.test', 'viewer')
  const loc = await h.command('location.save', { name: 'WIP rack' })
  const raw = await h.command('item.save', { sku: 'WIP-BLANK', name: 'WIP blank', kind: 'buy', baseUnit: 'each' })
  const part = await h.command('item.save', { sku: 'WIP-PLATE', name: 'WIP plate', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: part.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [
    { name: 'Machine', workCentre: 'WIP mill', minutes: 2, setupMinutes: 10, queueMinutes: 5 },
    { name: 'Coat', workCentre: 'WIP booth', minutes: 3, transferBatch: '4', allowOverlap: true },
  ] })
  await h.command('opening.record', { locationId: loc.id, countedOn: day(0), valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence('20 blanks'), lines: [{ itemId: raw.id, quantity: '20', unitCost: '4' }] })
  let w = await h.command('wo.draft', { itemId: part.id, quantity: '10', requiredBy: day(10), reason: 'Ten plates, partly completed' })
  w = await h.command('wo.release', { workOrderId: w.id, version: w.version })
  await h.command('wo.reserve', { workOrderId: w.id })
  w = await h.command('wo.issue', { workOrderId: w.id, lines: [{ itemId: raw.id, locationId: loc.id, quantity: '6' }] })
  const payload = (sequence, extra = {}) => ({ workOrderId: w.id, version: w.version, sequence, ...extra })
  const run = async (who, type, sequence, extra = {}, opts = {}) => { const r = await who.run(type, payload(sequence, extra), opts); if (!opts.error) w = r; return r }
  w = await h.command('wo.operation.assign', payload(1, { operatorId: first.id }))
  w = await h.command('wo.operation.assign', payload(2, { operatorId: second.id }))
  await run(first, 'wo.operation.start', 1, { workCentre: 'WIP mill', station: 'Mill tablet', reason: 'Fixture checked' })
  const ledger = async (who = h.owner()) => (await h.state(who)).operationLedgers[w.id]
  const step = async (n, who) => (await ledger(who)).steps.find(x => x.sequence === n)
  const conserved = async () => {
    const l = await ledger()
    for (const s of l.steps) {
      assert.equal(Object.values(s.quantities).reduce((n, v) => n + parse(v), 0n), parse(l.quantity), `step ${s.sequence} quantities`)
      assert.equal(Object.values(s.costs).reduce((n, v) => n + parse(v), 0n), parse(l.materialsCost), `step ${s.sequence} costs`)
    }
    return l
  }
  const stock = await h.state()

  // Reports are the assigned starter's actual quantities; estimates and strangers cannot make them.
  await run(agent, 'wo.operation.report', 1, { good: '1', reason: 'Agent' }, { error: 'FORBIDDEN' })
  await run(second, 'wo.operation.report', 1, { good: '1', reason: 'Not my operation' }, { error: 'FORBIDDEN' })
  await run(viewer, 'wo.operation.report', 1, { good: '1', reason: 'Viewer' }, { error: 'FORBIDDEN' })
  await run(first, 'wo.operation.report', 1, { good: '11', reason: 'Too many' }, { error: 'QUANTITY' })
  await run(first, 'wo.operation.report', 1, { reason: 'Nothing' }, { error: 'INPUT' })
  await run(first, 'wo.operation.report', 1, { scrap: '1', reason: 'No scrap reason' }, { error: 'INPUT' })
  await run(first, 'wo.operation.progress', 1, { completedQuantity: '10', remainingMinutes: 0, note: 'Estimate only' })
  assert.equal((await step(1)).quantities.completed, '0')
  const identity = crypto.randomUUID(), six = payload(1, { good: '6', reason: 'Six measured and accepted' })
  w = await first.run('wo.operation.report', six, { commandId: identity })
  assert.deepEqual(await first.run('wo.operation.report', six, { commandId: identity }), w)
  await first.run('wo.operation.report', { ...six, good: '1' }, { commandId: identity, error: 'IDEMPOTENCY' })
  await first.run('wo.operation.report', { ...six, good: '1', version: 1 }, { error: 'STALE' })
  let s1 = await step(1)
  assert.deepEqual([s1.quantities.completed, s1.quantities.running], ['6', '4'])

  // Only permitted quantity moves downstream: four of the six, never the held or the unfinished.
  await run(first, 'wo.operation.transfer', 1, { toSequence: 2, quantity: '7', reason: 'More than finished' }, { error: 'QUANTITY' })
  await run(first, 'wo.operation.transfer', 1, { toSequence: 2, quantity: '4', reason: 'First four coated blanks' })
  await run(first, 'wo.operation.hold', 1, { quantity: '3', reason: 'Too many' }, { error: 'QUANTITY' })
  await run(second, 'wo.operation.hold', 1, { quantity: '2', reason: 'Not mine' }, { error: 'FORBIDDEN' })
  await run(first, 'wo.operation.hold', 1, { quantity: '2', reason: 'Burr on two parts, supervisor to decide' })
  await run(first, 'wo.operation.transfer', 1, { toSequence: 2, quantity: '1', reason: 'A held unit' }, { error: 'QUANTITY' })
  await run(first, 'wo.operation.backorder', 1, { quantity: '4', dueOn: day(20), reason: 'Tool wear' }, { error: 'FORBIDDEN' })
  await run(manager, 'wo.operation.backorder', 1, { quantity: '5', dueOn: day(20), reason: 'Too many' }, { error: 'QUANTITY' })
  await run(manager, 'wo.operation.backorder', 1, { quantity: '4', dueOn: day(-1), reason: 'Past' }, { error: 'INPUT' })
  await run(manager, 'wo.operation.backorder', 1, { quantity: '4', dueOn: day(20), reason: 'New tool arrives next week' })

  // Supervisor inspection: WIP by operation, costs, dated backorder commitments, reservations unchanged.
  let l = await conserved(); s1 = l.steps[0]
  assert.deepEqual(s1.quantities, { upstream: '0', waiting: '0', running: '0', backordered: '4', completed: '0', movedOn: '4', held: '2', scrapped: '0' })
  assert.deepEqual(s1.costs, { upstream: '0', waiting: '0', running: '0', backordered: '9.6', completed: '0', movedOn: '9.6', held: '4.8', scrapped: '0' })
  assert.equal(l.materialsCost, '24'); assert.match(l.costBasis, /labor and overhead are not recorded/)
  assert.deepEqual((await step(2)).quantities, { upstream: '6', waiting: '4', running: '0', backordered: '0', completed: '0', movedOn: '0', held: '0', scrapped: '0' })
  const order = l.backorders[0]
  assert.deepEqual([order.quantity, order.dueOn, order.requiredBy, order.late, order.cost], ['4', day(20), day(10), true, '9.6'])
  assert.deepEqual(order.capacity, [{ sequence: 1, workCentre: 'WIP mill', minutes: 23 }, { sequence: 2, workCentre: 'WIP booth', minutes: 12 }])
  assert.deepEqual(order.materials, [{ itemId: raw.id, needed: '4', reserved: '4', issued: '6' }])
  const after = await h.invariant(); assert.deepEqual([after.movements, after.reservations], [stock.movements, stock.reservations])
  assert.equal(w.output, '0'); assert.equal(w.scrap, '0')

  // The job cannot finish or be re-split around an open backorder; second operation still runs on the four handed over.
  await run(first, 'wo.operation.complete', 1, { reason: 'Premature' }, { error: 'BACKORDER' })
  await h.command('wo.close', { workOrderId: w.id, version: w.version }, { error: 'BACKORDER' })
  await h.command('wo.split', { workOrderId: w.id, version: w.version, parts: [{ quantity: '2' }], reason: 'Split around ledger' }, { error: 'WIP_LEDGER' })
  await run(second, 'wo.operation.start', 2, { workCentre: 'WIP booth', station: 'Booth tablet', reason: 'First four available' })
  await run(second, 'wo.operation.complete', 2, { reason: 'Early' }, { error: 'TRANSFER_BATCH' })

  // Holds are released only by a supervisor, never the person who placed them (owner excepted).
  const heldId = (await step(1)).holds[0].id
  await run(first, 'wo.operation.holdRelease', 1, { holdId: heldId, disposition: 'continue', reason: 'Self release' }, { error: 'FORBIDDEN' })
  await run(manager, 'wo.operation.holdRelease', 1, { holdId: heldId, disposition: 'dispose', reason: 'Bad disposition' }, { error: 'INPUT' })
  await run(manager, 'wo.operation.holdRelease', 1, { holdId: heldId, disposition: 'continue', reason: 'Burr removed by hand' })
  await run(manager, 'wo.operation.holdRelease', 1, { holdId: heldId, disposition: 'continue', reason: 'Again' }, { error: 'STATE' })
  assert.equal((await step(1)).quantities.completed, '2')
  await run(manager, 'wo.operation.hold', 1, { quantity: '1', reason: 'Supervisor spot check' })
  const mine = (await step(1)).holds.find(x => x.status === 'open').id
  await run(manager, 'wo.operation.holdRelease', 1, { holdId: mine, disposition: 'scrap', reason: 'Self release' }, { error: 'FORBIDDEN' })
  await h.command('wo.operation.holdRelease', payload(1, { holdId: mine, disposition: 'scrap', reason: 'Fails the check; scrap it' }))
  w = (await h.state()).workOrders.find(x => x.id === w.id)
  s1 = await step(1); assert.deepEqual([s1.quantities.completed, s1.quantities.held, s1.quantities.scrapped], ['1', '0', '1'])

  // The backorder resumes, the rest is reported, and completion closes every unit exactly once.
  await run(manager, 'wo.operation.backorderResume', 1, { backorderId: order.id, reason: 'Tool arrived' })
  await run(manager, 'wo.operation.backorderResume', 1, { backorderId: order.id, reason: 'Again' }, { error: 'STATE' })
  assert.equal((await step(1)).quantities.running, '4')
  await run(first, 'wo.operation.report', 1, { good: '3', scrap: '1', scrapReason: 'Chipped edge', reason: 'Last four done' })
  await run(first, 'wo.operation.complete', 1, { reason: 'All ten accounted for' })
  s1 = (await conserved()).steps[0]
  assert.deepEqual(s1.quantities, { upstream: '0', waiting: '0', running: '0', backordered: '0', completed: '4', movedOn: '4', held: '0', scrapped: '2' })
  await run(first, 'wo.operation.transfer', 1, { toSequence: 2, quantity: '5', reason: 'More than completed' }, { error: 'QUANTITY' })
  await run(first, 'wo.operation.transfer', 1, { toSequence: 2, quantity: '4', reason: 'The rest of the good units' })
  assert.deepEqual([(await step(1)).quantities.completed, (await step(1)).quantities.movedOn], ['0', '8'])
  await conserved()

  // The ledger survives a cold restart and archive restore unchanged.
  await h.restart()
  const before = await ledger(), archive = await (await h.request('/api/larder/archive')).json(), restored = await installation(); t.after(() => restored.close())
  assert.equal((await (await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })).json()).ok, true)
  assert.deepEqual((await restored.state()).operationLedgers[w.id], before)
  assert.deepEqual((await restored.state()).workOrders.find(x => x.id === w.id).operationStates, (await h.state()).workOrders.find(x => x.id === w.id).operationStates)
})

// Dates belong to this journey, never to the machine's current month.
const checkWIPMaterialRollForwardCarriesJanuaryIssues = ['WIP material roll-forward carries January issues through February partial output and repair into March, with source drilldown and unchanged history', async t => {
  const h = await installation({ now: '2026-01-31T12:00:00.000Z' }); t.after(() => h.close())
  const loc = await h.command('location.save', { name: 'synthetic-larder-819 rack' })
  const raw = await h.command('item.save', { sku: 'synthetic-larder-819-raw', name: 'Blank', kind: 'buy', baseUnit: 'each' })
  const part = await h.command('item.save', { sku: 'synthetic-larder-819-made', name: 'Plate', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: part.id, components: [{ itemId: raw.id, quantity: '1' }] })
  await h.command('opening.record', { locationId: loc.id, countedOn: '2026-01-31', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: raw.id, quantity: '10', unitCost: '2', lot: 'synthetic-larder-819-input' }] })
  let w = await h.command('wo.draft', { itemId: part.id, quantity: '10', requiredBy: '2026-03-15', reason: 'Month-end WIP' })
  w = await h.command('wo.release', { workOrderId: w.id, version: w.version })
  w = await h.command('wo.issue', { workOrderId: w.id, lines: [{ itemId: raw.id, locationId: loc.id, quantity: '10' }] })
  const issue = (await h.state()).movements.find(m => m.kind === 'issue' && m.documentId === w.id)
  await h.advanceClock('2026-02-10T12:00:00.000Z')
  w = await h.command('wo.output', { workOrderId: w.id, version: w.version, quantity: '2', scrap: '1', scrapReason: 'Measured reject', locationId: loc.id, lot: 'synthetic-larder-819-output', allocations: [{ movementId: issue.id, quantity: '6' }] })
  let repair = await h.command('rework.draft', { sourceLotId: w.outputs[0].lotId, sourceJobId: w.id, locationId: loc.id, sourceStatus: 'available', quantity: '1', kind: 'rework', instructions: 'Reface one plate', disposition: 'Repair', outputs: [{ itemId: part.id, quantity: '1', value: '3', lot: 'synthetic-larder-819-repair' }], materials: [], labor: [{ person: 'Olive', hours: '1', rate: '1', note: 'Reface' }], scrapValue: '0', evidence: [evidence()] })
  repair = await h.command('rework.approve', { orderId: repair.id, version: repair.version, reason: 'Exact inputs reviewed' })
  await h.command('rework.execute', { orderId: repair.id, version: repair.version })
  const report = async (from, to, extra = '') => { const r = await h.request(`/api/larder/costing/wip?from=${from}&to=${to}${extra}`); assert.equal(r.status, 200, await r.clone().text()); return r.json() }
  const before = (await h.state()).movements
  const jan = await report('2026-01-01', '2026-01-31'), feb = await report('2026-02-01', '2026-02-28')
  assert.deepEqual(jan.totals, { openingCost: '0', additionsCost: '20', transfersCost: '0', writeOffCost: '0', closingCost: '20' })
  assert.deepEqual(feb.totals, { openingCost: '20', additionsCost: '3', transfersCost: '11', writeOffCost: '4', closingCost: '8' })
  assert.equal(jan.totals.closingCost, feb.totals.openingCost)
  const job = feb.rows.find(r => r.documentId === w.id)
  assert.deepEqual([job.ageDays, job.agingBucket, job.closingCost], [28, '0–30 days', '8'])
  assert.equal(feb.rows.find(r => r.documentId === repair.id).closingCost, '0')
  assert.deepEqual(feb.missing, [])
  assert.ok(feb.transactions.some(r => r.kind === 'transfer' && r.movementIds.includes(issue.id)))
  for (const r of feb.rows) assert.equal(parse(r.openingCost) + parse(r.additionsCost) - parse(r.transfersCost) - parse(r.writeOffCost), parse(r.closingCost))
  const one = await report('2026-02-01', '2026-02-28', '&workOrderId=' + w.id)
  assert.equal(one.rows.length, 1); assert.equal(one.totals.closingCost, '8')
  const csv = await (await h.request('/api/larder/costing/wip.csv?from=2026-02-01&to=2026-02-28')).text()
  assert.ok(csv.includes(issue.id)); assert.ok(csv.includes('closingCost')); assert.match(csv, /not reconciled/)
  assert.deepEqual((await h.state()).movements, before)
  await h.advanceClock('2026-03-01T12:00:00.000Z')
  w = await h.command('wo.output', { workOrderId: w.id, version: w.version, quantity: '7', locationId: loc.id, lot: 'synthetic-larder-819-final', allocations: [{ movementId: issue.id, quantity: '4' }] })
  const march = await report('2026-03-01', '2026-03-31')
  assert.equal(march.totals.openingCost, feb.totals.closingCost); assert.equal(march.totals.closingCost, '0')
  assert.deepEqual(await report('2026-02-01', '2026-02-28'), feb)
  await h.restart(); assert.deepEqual(await report('2026-02-01', '2026-02-28'), feb)
  const archive = await (await h.request('/api/larder/archive')).json(), target = await installation(); t.after(() => target.close())
  assert.equal((await target.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  assert.deepEqual(await (await target.request('/api/larder/costing/wip?from=2026-02-01&to=2026-02-28')).json(), feb)
  await h.invariant()
}]

const checkWIPReportCSVEnforceLiveLocationScopes = ['WIP report and CSV enforce live cost and location scopes and deny invalid periods and unauthenticated reads', async t => {
  const h = await installation({ now: '2026-01-31T12:00:00.000Z' }); t.after(() => h.close())
  const manager = await h.person('synthetic-larder-819-manager@example.test', 'manager'), viewer = await h.person('synthetic-larder-819-viewer@example.test', 'viewer')
  const loc = await h.command('location.save', { name: 'synthetic-larder-819-hidden' }), visible = await h.command('location.save', { name: 'synthetic-larder-819-visible' })
  const raw = await h.command('item.save', { sku: 'synthetic-larder-819-scope-raw', name: 'Blank', kind: 'buy', baseUnit: 'each' }), part = await h.command('item.save', { sku: 'synthetic-larder-819-scope-made', name: 'Plate', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: part.id, components: [{ itemId: raw.id, quantity: '1' }] })
  await h.command('opening.record', { locationId: loc.id, countedOn: '2026-01-31', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: raw.id, quantity: '1', unitCost: '123.456789' }] })
  let w = await h.command('wo.draft', { itemId: part.id, quantity: '1', requiredBy: '2026-02-01', reason: 'Scoped WIP' }); w = await h.command('wo.release', { workOrderId: w.id, version: w.version })
  await h.command('wo.issue', { workOrderId: w.id, lines: [{ itemId: raw.id, locationId: loc.id, quantity: '1' }] })
  const path = '/api/larder/costing/wip?from=2026-01-01&to=2026-01-31'
  for (const as of ['', viewer.cookie]) assert.ok([401, 403].includes((await h.request(path, { as })).status))
  for (const query of ['from=2026-02-01&to=2026-01-01', 'from=2026-02-30&to=2026-03-01', 'from=2026-13-01&to=2026-12-31', 'from=bad&to=2026-01-31', '']) assert.equal((await h.request('/api/larder/costing/wip?' + query)).status, 409)
  assert.equal((await h.request(path, { as: manager.cookie })).status, 200)
  await h.command('member.scope', { operatorId: manager.id, costsRestricted: true })
  for (const route of [path, path.replace('/wip?', '/wip.csv?')]) {
    const res = await h.request(route, { as: manager.cookie }), body = await res.text()
    assert.equal(res.status, 200); assert.ok(body.includes('restricted')); assert.ok(!body.includes('123.456789'))
  }
  await h.command('member.scope', { operatorId: manager.id, costsRestricted: false, locations: [visible.id] })
  const scoped = await (await h.request(path, { as: manager.cookie })).text()
  assert.ok(!scoped.includes(issueId(await h.state(), w.id))); assert.ok(!scoped.includes('123.456789'))
  await h.command('role.set', { operatorId: manager.id, role: 'viewer' })
  assert.equal((await h.request(path, { as: manager.cookie })).status, 403)
}]
function issueId(s, id) { return s.movements.find(m => m.kind === 'issue' && m.documentId === id).id }

const checkWIPPartialBatchesConserveSourceMovementMicro = ['WIP partial batches conserve the source movement micro-dollar rounding residue', async t => {
  const h = await installation({ now: '2026-02-01T12:00:00.000Z' }); t.after(() => h.close())
  const loc = await h.command('location.save', { name: 'synthetic-larder-819 precision rack' }), raw = await h.command('item.save', { sku: 'synthetic-larder-819-micro', name: 'Fine material', kind: 'buy', baseUnit: 'kg' }), part = await h.command('item.save', { sku: 'synthetic-larder-819-precision', name: 'Precision part', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: part.id, components: [{ itemId: raw.id, quantity: '0.000001' }] })
  await h.command('opening.record', { locationId: loc.id, countedOn: '2026-02-01', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: raw.id, quantity: '0.000003', unitCost: '0.5' }] })
  let w = await h.command('wo.draft', { itemId: part.id, quantity: '3', requiredBy: '2026-02-28', reason: 'Micro-dollar WIP' }); w = await h.command('wo.release', { workOrderId: w.id, version: w.version })
  w = await h.command('wo.issue', { workOrderId: w.id, lines: [{ itemId: raw.id, locationId: loc.id, quantity: '0.000003' }] })
  const issue = (await h.state()).movements.find(m => m.kind === 'issue' && m.documentId === w.id)
  for (let i = 0; i < 3; i++) w = await h.command('wo.output', { workOrderId: w.id, version: w.version, quantity: '1', locationId: loc.id, lot: `synthetic-larder-819-precision-${i}`, allocations: [{ movementId: issue.id, quantity: '0.000001' }] })
  const r = await h.request('/api/larder/costing/wip?from=2026-02-01&to=2026-02-28'), report = await r.json()
  assert.equal(r.status, 200); assert.equal(report.totals.additionsCost, '0.000002'); assert.equal(report.totals.transfersCost, '0.000002'); assert.equal(report.totals.closingCost, '0')
}]

const checkWIPHidesMixedLocationJobSourcesEven = ['WIP hides mixed-location job sources even when a hidden opening issue has zero cost', async t => {
  const h = await installation({ now: wipStart }); t.after(() => h.close())
  const accounts = await h.person('mixed-wip@example.test', 'accounts')
  const bench = await h.command('location.save', { name: 'WIP bench' })
  const annex = await h.command('location.save', { name: 'WIP annex' })
  const input = await h.command('item.save', { sku: 'MIXED-RAW', name: 'Blank', kind: 'buy', baseUnit: 'each' })
  const product = await h.command('item.save', { sku: 'MIXED-MADE', name: 'Part', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: product.id, components: [{ itemId: input.id, quantity: '1' }] })
  for (const [loc, unitCost] of [[bench, '5'], [annex, '0']]) {
    await h.command('opening.record', { locationId: loc.id, countedOn: '2026-01-31', valuationBasis: 'owner-estimate', countedBy: 'Olive', evidence: evidence(), lines: [{ itemId: input.id, quantity: '1', unitCost }] })
  }
  const draft = await h.command('wo.draft', { itemId: product.id, quantity: '2', requiredBy: '2026-03-15', reason: 'Mixed WIP' })
  await h.command('wo.release', { workOrderId: draft.id, version: draft.version })
  await h.command('wo.issue', { workOrderId: draft.id, lines: [bench, annex].map(loc => ({ itemId: input.id, locationId: loc.id, quantity: '1' })) })
  const reportPath = '/api/larder/costing/wip?' + february
  const full = await (await h.request(reportPath, { as: accounts.cookie })).json()
  assert.equal(full.totals.openingCost, '5')
  assert.equal(full.openingTransactions.length, 2)
  await h.command('member.scope', { operatorId: accounts.id, locations: [bench.id] })
  const scoped = await (await h.request(reportPath, { as: accounts.cookie })).json()
  assert.deepEqual(Object.values(scoped.totals), Array(5).fill('restricted (includes other locations)'))
  assert.deepEqual(scoped.rows, [{ restricted: 'restricted (includes other locations)' }])
  assert.deepEqual(scoped.openingTransactions, [])
  const csv = await (await h.request(reportPath.replace('/wip?', '/wip.csv?'), { as: accounts.cookie })).text()
  assert.deepEqual(wipCsvSection(csv, 'totals'), [scoped.totals])
  assert.deepEqual(wipCsvSection(csv, 'openingTransactions'), [])
}]

journey("COST-002 WIP read authorization and location scope", [
  checkWIPReportCSVEnforceLiveLocationScopes,
  checkWIPHidesMixedLocationJobSourcesEven,
])

const checkAccountsReconcilesPartialJobAcrossMonthEnd = ['COST-002 accounts reconciles a partial job across month-end with approved retained-rate labor and matching CSV', async t => {
  const h = await installation({ now: wipStart }); t.after(() => h.close())
  const { accounts, work, issue, rate, januaryApproval, februaryApproval, approve, pendingReport, scopedReport, scopedCsv } = await monthEndWork(h)
  const report = async query => {
    const res = await h.request('/api/larder/costing/wip?' + query + '&workOrderId=' + work.id, { as: accounts.cookie })
    assert.equal(res.status, 200)
    return res.json()
  }
  const jan = await report(january), feb = await report(february)
  assert.equal(scopedReport.totals.additionsCost, 'restricted (includes other locations)')
  assert.deepEqual(scopedReport.transactions, [])
  assert.deepEqual(wipCsvSection(scopedCsv, 'transactions'), [])
  assert.equal(jan.totals.closingCost, '45')
  assert.equal(feb.totals.openingCost, jan.totals.closingCost)
  assert.equal(pendingReport.totals.additionsCost, '0')
  assert.equal(pendingReport.totals.closingCost, '25.5')
  assert.deepEqual(feb.totals, februaryCosts)
  assert.equal(feb.rows.length, 1)
  assert.equal(feb.rows[0].ageDays, 28)
  assert.deepEqual(feb.missing, [])
  const janLabor = feb.openingTransactions.find(e => e.labor)
  assert.equal(janLabor.labor.approvalId, januaryApproval.corrections[0].id)
  assert.equal(janLabor.labor.approvedBy, januaryApproval.corrections[0].decidedBy)
  assert.deepEqual([janLabor.labor.hours, janLabor.labor.rateId, janLabor.labor.rateVersion, janLabor.labor.hourlyRate, janLabor.labor.burdenRate], ['1', rate.id, 1, '20', '5'])
  const febLabor = feb.transactions.find(e => e.kind === 'addition' && e.labor)
  assert.deepEqual([febLabor.labor.entryId, febLabor.labor.rateVersion, febLabor.labor.hours, febLabor.amount], [februaryApproval.id, 2, '2', '76'])
  const material = feb.openingTransactions.find(e => e.movementIds.includes(issue.id))
  assert.deepEqual([material.movements[0].movementId, material.movements[0].quantity, material.movements[0].unitCost], [issue.id, '-10', '2'])

  const csvPath = '/api/larder/costing/wip.csv?' + february + '&workOrderId=' + work.id
  const csv = await (await h.request(csvPath, { as: accounts.cookie })).text()
  assert.deepEqual(wipCsvSection(csv, 'totals'), [feb.totals])
  assert.deepEqual(wipCsvSection(csv, 'rows'), feb.rows)
  assert.deepEqual(wipCsvSection(csv, 'openingTransactions'), feb.openingTransactions)
  assert.deepEqual(wipCsvSection(csv, 'transactions'), feb.transactions)
  for (const { openingCost, additionsCost, transfersCost, writeOffCost, closingCost } of [feb.rows[0], ...wipCsvSection(csv, 'totals')]) {
    assert.equal(parse(openingCost) + parse(additionsCost) - parse(transfersCost) - parse(writeOffCost), parse(closingCost))
  }

  await h.advanceClock('2026-03-01T12:00:00.000Z')
  await approve(februaryApproval, '2026-02-10T11:00:00.000Z')
  const march = await report('from=2026-03-01&to=2026-03-31')
  assert.deepEqual(march.totals, { openingCost: '78.7', additionsCost: '-38', transfersCost: '-7.6', writeOffCost: '-3.8', closingCost: '52.1' })
  assert.deepEqual(await report(february), feb)
  const archive = await (await h.request('/api/larder/archive')).json()
  const archiveCsv = await (await h.request('/api/larder/archive.csv')).text()
  for (const kind of ['timeEntries', 'laborCalendars', 'laborRates', 'workOrders']) {
    assert.deepEqual(wipCsvSection(archiveCsv, 'records.' + kind).slice(1), archive.records[kind])
  }
  const restored = await installation(); t.after(() => restored.close())
  const reportPath = csvPath.replace('/wip.csv?', '/wip?')
  assert.equal((await restored.request(reportPath, { as: accounts.cookie })).status, 401)
  assert.equal((await restored.request(csvPath, { as: accounts.cookie })).status, 401)
  assert.deepEqual((await (await restored.request(reportPath)).json()).rows, [])
  assert.equal((await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  assert.deepEqual(await (await restored.request(reportPath)).json(), feb)

  await h.command('member.scope', { operatorId: accounts.id, costsRestricted: true })
  const restricted = await report(february)
  assert.deepEqual(restricted.totals, Object.fromEntries(Object.keys(februaryCosts).map(key => [key, 'restricted'])))
  const restrictedDownload = await h.request(csvPath, { as: accounts.cookie })
  assert.equal(restrictedDownload.status, 200)
  const restrictedCsv = await restrictedDownload.text()
  assert.deepEqual(wipCsvSection(restrictedCsv, 'totals'), [restricted.totals])
  for (const section of ['rows', 'openingTransactions', 'transactions', 'missing']) {
    assert.deepEqual(restricted[section], [])
    assert.deepEqual(wipCsvSection(restrictedCsv, section), [])
  }
}]

journey("COST-002 WIP roll-forward, exact valuation and reconciliation", [
  checkWIPMaterialRollForwardCarriesJanuaryIssues,
  checkWIPPartialBatchesConserveSourceMovementMicro,
  checkAccountsReconcilesPartialJobAcrossMonthEnd,
])
