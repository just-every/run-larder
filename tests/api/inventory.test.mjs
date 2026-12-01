import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { installation, evidence } from './harness.mjs'
const today = () => new Date().toISOString().slice(0, 10)
const days = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)

const checkBacktestTwoPurchasedBatchesFixedLeadTimes = ['AGENT-007 backtest two purchased batches on fixed demand and lead times, approve a future revision and preserve past forecasts', async t => {
  const on = day => `2026-06-${String(day).padStart(2, '0')}`
  const h = await installation({ now: on(1) + 'T12:00:00.000Z' }); t.after(() => h.close())
  const planner = await h.person('batch-planner@example.test', 'planner')
  const manager = await h.person('batch-manager@example.test', 'manager')
  const agent = await h.person('batch-agent@example.test', 'agent')
  const settings = await h.command('location.save', { name: 'Batch policy settings' })
  const bin = await h.command('location.save', { name: 'Purchased inventory bin' })
  const feeder = await h.command('location.save', { name: 'Feeder stockroom' })
  const item = await h.command('item.save', { sku: 'CASTING', name: 'Purchased casting', kind: 'buy', baseUnit: 'each', standardCost: '10',
    catalogLocations: [{ locationId: settings.id, defaultBin: bin.id, reorderPoint: '0', maxStock: '2' }] })
  const supplier = await h.command('party.save', { name: 'Foundry supplier', kind: 'supplier' })
  const customer = await h.command('party.save', { name: 'Foundry customer', kind: 'customer' })
  await h.command('opening.record', { locationId: feeder.id, countedOn: on(1), countedBy: 'Olive', valuationBasis: 'owner-estimate', evidence: evidence(),
    lines: [{ itemId: item.id, quantity: '4', unitCost: '10' }] })
  await h.command('transfer.create', { itemId: item.id, fromLocationId: feeder.id, toLocationId: bin.id, quantity: '4', reason: 'Stock the replenishment bin' })
  const old = await planner.run('inventory.policy', { itemId: item.id, locationId: settings.id, mode: 'make-to-stock', effectiveOn: on(1), batchSize: '2', orderMultiple: '1', reason: 'Original stock batch' })
  await planner.run('forecast.import', { stateVersion: (await h.state()).version, reason: 'Historical planning forecast',
    file: { name: 'forecast.csv', content: 'sku,week,quantity,seasonality\nCASTING,2026-06-01,20,1\n' } })
  async function purchase(expectedDate) {
    const po = await h.command('po.draft', { supplierId: supplier.id, expectedDate, reason: 'Casting stock', lines: [{ itemId: item.id, quantity: '8', unitPrice: '10' }] })
    return h.command('po.approve', { poId: po.id, version: po.version })
  }
  async function receive(po) {
    return h.command('receipt.create', { poId: po.id, supplierReference: po.reference, lines: [{ lineId: po.lines[0].id, locationId: bin.id, quantity: '8' }] })
  }
  async function ship(quantity, date) {
    const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: date, lines: [{ itemId: item.id, quantity }] })
    const order = await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: true })
    const picked = await h.command('shipment.pick', { orderId: order.id, lines: [{ lineId: order.lines[0].id, locationId: bin.id, quantity }] })
    const packed = await h.command('shipment.pack', { shipmentId: picked.id, version: picked.version, packages: 1 })
    await h.command('shipment.ship', { shipmentId: packed.id, version: packed.version, carrier: 'Local dispatch' })
  }
  const first = await purchase(on(2))
  let second
  for (const [index, quantity] of ['4', '3', '2', '1', '3'].entries()) {
    const date = on(index + 2)
    await h.advanceClock(date + 'T12:00:00.000Z')
    if (index === 0) { await receive(first); second = await purchase(on(4)) }
    if (index === 1) {
      const wrongReceipt = await receive(await purchase(date))
      await h.command('movement.reverse', { documentKind: 'receipts', documentId: wrongReceipt.id, reason: 'Correct receipt entered in error' })
    }
    if (index === 2) await receive(second)
    await ship(quantity, date)
  }
  const before = await h.state()
  const input = { itemId: item.id, locationId: settings.id, from: on(2), through: on(6), batchA: '2', batchB: '5' }
  await agent.run('inventory.backtest.preview', input, { error: 'FORBIDDEN' })
  await planner.run('inventory.backtest.preview', { ...input, from: on(3), through: on(3) }, { error: 'HISTORY' })
  const scoped = await h.person('batch-scoped@example.test', 'planner')
  await h.command('member.scope', { operatorId: scoped.id, locations: [settings.id, bin.id], reason: 'Exclude the opening stock transfer source' })
  await scoped.run('inventory.backtest.preview', input, { error: 'FORBIDDEN' })
  await h.command('member.scope', { operatorId: scoped.id, costsRestricted: true, reason: 'Cost access removed' })
  await scoped.run('inventory.backtest.preview', input, { error: 'FORBIDDEN' })
  const previewCommandId = crypto.randomUUID()
  const stale = await planner.run('inventory.backtest.preview', input, { commandId: previewCommandId })
  const review = await planner.run('inventory.backtest.preview', input)
  assert.equal(review.openingOnHand, '4')
  assert.equal(review.demandUnits, '13')
  assert.deepEqual(review.leadSamples.map(sample => sample.days), [1, 2])
  assert.deepEqual(review.alternatives, [
    { batchSize: '2', filledOrders: 3, filledUnits: '10', ordersPlaced: 3, orderFillPercent: '60', averageOnHand: '0.6', averageInventoryValue: '6' },
    { batchSize: '5', filledOrders: 4, filledUnits: '12', ordersPlaced: 2, orderFillPercent: '80', averageOnHand: '0.8', averageInventoryValue: '8' },
  ])
  const choice = { backtestId: review.id, version: review.version, batchSize: '5.000', effectiveOn: '2026-07-01', reason: 'Accept higher inventory for improved service' }
  await manager.run('inventory.backtest.approve', { ...choice, backtestId: stale.id, version: stale.version }, { error: 'STALE' })
  await planner.run('inventory.backtest.approve', choice, { error: 'FORBIDDEN' })
  await manager.run('inventory.backtest.approve', { ...choice, effectiveOn: on(6) }, { error: 'INPUT' })
  await manager.run('inventory.backtest.approve', { ...choice, effectiveOn: '2026-06-31' }, { error: 'INPUT' })
  await manager.run('inventory.backtest.approve', { ...choice, batchSize: '7' }, { error: 'INPUT' })
  await scoped.run('inventory.backtest.approve', choice, { error: 'FORBIDDEN' })
  const commandId = crypto.randomUUID()
  const approved = await manager.run('inventory.backtest.approve', choice, { commandId })
  assert.deepEqual(await manager.run('inventory.backtest.approve', choice, { commandId }), approved)
  assert.equal(approved.approvedBy, manager.id)
  assert.equal(approved.selectedBatchSize, '5')
  const restricted = (await h.state(scoped.cookie)).inventoryBacktests.find(r => r.id === review.id)
  assert.equal(restricted.standardCost, 'restricted')
  assert.equal(restricted.alternatives[1].averageInventoryValue, 'restricted')
  const plan = (policyId, opts) => planner.run('inventory.preview', { policyId, orderIds: [], reason: 'Check effectivity' }, opts)
  assert.equal((await plan(old.id)).preview.settings.batchSize, '2')
  await planner.run('inventory.preview', { policyId: approved.policyId, orderIds: [], reason: 'Before effectivity' }, { error: 'POLICY_EFFECTIVE' })
  await h.advanceClock('2026-07-01T00:00:00.000Z')
  const planningCommandId = crypto.randomUUID()
  assert.equal((await plan(approved.policyId, { commandId: planningCommandId })).preview.settings.batchSize, '5')
  await planner.run('inventory.preview', { policyId: old.id, orderIds: [], reason: 'Superseded policy' }, { error: 'POLICY_EFFECTIVE' })
  for (const person of [planner, manager]) {
    await h.command('member.scope', { operatorId: person.id, locations: [settings.id, bin.id], reason: 'Remove the transfer source from scope' })
    const scopedState = await h.state(person.cookie)
    assert.deepEqual(scopedState.inventoryBacktests, [])
    assert.equal(scopedState.inventoryPolicies.some(p => p.id === approved.policyId), false)
  }
  await planner.run('inventory.backtest.preview', input, { commandId: previewCommandId, error: 'FORBIDDEN' })
  await manager.run('inventory.backtest.approve', choice, { commandId, error: 'FORBIDDEN' })
  await plan(approved.policyId, { error: 'FORBIDDEN' })
  await plan(approved.policyId, { commandId: planningCommandId, error: 'FORBIDDEN' })
  await planner.run('inventory.policy', { itemId: item.id, locationId: settings.id, previousId: approved.policyId,
    mode: 'make-to-stock', effectiveOn: '2026-08-01', batchSize: '4', orderMultiple: '1', reason: 'Revise a now-restricted policy' }, { error: 'FORBIDDEN' })
  const after = await h.invariant()
  assert.deepEqual(after.forecasts, before.forecasts)
  assert.deepEqual(after.movements, before.movements)
  assert.deepEqual(after.purchaseOrders, before.purchaseOrders)
  assert.deepEqual(after.reservations, before.reservations)
  const revision = after.inventoryPolicies.find(p => p.id === approved.policyId)
  assert.deepEqual([revision.previousId, revision.backtestId, revision.effectiveOn], [old.id, review.id, choice.effectiveOn])
  const archive = await (await h.request('/api/larder/archive')).json()
  const restored = await installation(); t.after(() => restored.close())
  assert.deepEqual((await restored.state()).inventoryBacktests, [])
  await restored.command('inventory.backtest.approve', choice, { error: 'NOT_FOUND' })
  const csv = await (await h.request('/api/larder/archive.csv')).text()
  const comparisons = [...csv.matchAll(/^"records\.inventoryBacktests","\d+","((?:[^"]|"")*)"\r?$/gm)]
    .map(match => JSON.parse(match[1].replaceAll('""', '"')))
  assert.deepEqual(comparisons, archive.records.inventoryBacktests)
  const restoredResponse = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restoredResponse.status, 200, await restoredResponse.text())
  const restoredState = await restored.state()
  assert.deepEqual(restoredState.inventoryBacktests, after.inventoryBacktests)
  assert.deepEqual(restoredState.inventoryPolicies, after.inventoryPolicies)
  assert.deepEqual(restoredState.forecasts, before.forecasts)
  const restoredArchive = await (await restored.request('/api/larder/archive')).json()
  assert.deepEqual(restoredArchive.commands.filter(c => c.type.startsWith('inventory.backtest.')), archive.commands.filter(c => c.type.startsWith('inventory.backtest.')))
}]

const checkStockOrderAssemblyPoliciesCatalogLocationSettings = ['DEMAND-004 stock/order/assembly policies, catalog location settings, reviewed common stock and exact customer-pegged batches', async t => {
  const h = await installation(); t.after(() => h.close())
  const planner = await h.person('planner@example.test', 'production'), manager = await h.person('manager@example.test', 'manager'), agent = await h.person('agent@example.test', 'agent'), sales = await h.person('sales@example.test', 'sales')
  const settings = await h.command('location.save', { name: 'Ohio workshop settings' }), bin = await h.command('location.save', { name: 'Assembly bin' }), other = await h.command('location.save', { name: 'Other site' })
  const material = await h.command('item.save', { sku: 'STEEL', name: 'Steel blank', kind: 'buy', baseUnit: 'each' })
  let item = await h.command('item.save', { sku: 'BRACKET', name: 'Ohio bracket', kind: 'make', baseUnit: 'each', catalogLocations: [{ locationId: settings.id, reorderPoint: '5', safetyStock: '2', minStock: '3', maxStock: '15', defaultBin: bin.id, leadDays: 4 }] })
  await h.command('bom.revise', { itemId: item.id, components: [{ itemId: material.id, quantity: '2' }] })
  await h.command('opening.record', { locationId: bin.id, countedOn: today(), countedBy: 'Olive', valuationBasis: 'owner-estimate', evidence: evidence(), lines: [{ itemId: item.id, quantity: '10', unitCost: '8' }, { itemId: material.id, quantity: '60', unitCost: '2' }] })
  await h.command('opening.record', { locationId: other.id, countedOn: today(), countedBy: 'Olive', valuationBasis: 'owner-estimate', evidence: evidence(), lines: [{ itemId: item.id, quantity: '100', unitCost: '8' }] })
  const customer = await h.command('party.save', { name: 'Ohio Equipment', kind: 'customer' })
  async function order(quantity, rank, reserve = false, product = item) {
    const quoted = await h.command('so.quote', { customerId: customer.id, promiseDate: days(10), lines: [{ itemId: product.id, quantity }] })
    let o = await h.command('so.confirm', { orderId: quoted.id, version: quoted.version, reserve })
    return h.command('order.rank', { kind: 'sales', orderId: o.id, version: o.version, rank })
  }
  const protectedOrder = await order('1', 99, true), first = await order('8', 1), second = await order('8', 2)
  const base = { itemId: item.id, locationId: settings.id, effectiveOn: today(), batchSize: '4', orderMultiple: '6', reason: 'Reviewed inventory policy' }
  await agent.run('inventory.policy', { ...base, mode: 'make-to-stock' }, { error: 'FORBIDDEN' })
  let policy = await planner.run('inventory.policy', { ...base, mode: 'make-to-stock' })
  const baseline = await h.state()
  const stock = await agent.run('inventory.preview', { policyId: policy.id, orderIds: [second.id, first.id], reason: 'Stock policy comparison' })
  assert.deepEqual(stock.preview.settings, { locationId: settings.id, reorderPoint: '5', safetyStock: '2', minStock: '3', maxStock: '15', defaultBin: bin.id, leadDays: 4, batchSize: '4', orderMultiple: '6' })
  assert.deepEqual([stock.preview.onHand, stock.preview.reserved, stock.preview.inventoryFloor, stock.preview.commonAvailable, stock.preview.unusedCommon], ['10', '1', '3', '6', '0'])
  assert.deepEqual(stock.preview.demand.map(d => [d.orderId, d.commonAllocated, d.shortage]), [[first.id, '6', '2'], [second.id, '0', '8']])
  assert.equal(stock.preview.suggestions.length, 1); assert.equal(stock.preview.suggestions[0].quantity, '24')
  assert.equal(stock.preview.suggestions[0].plannedStart, days(6)); assert.equal(stock.preview.suggestions[0].defaultBin, bin.id)
  assert.equal(stock.preview.suggestions[0].pegs.length, 2)
  policy = await planner.run('inventory.policy', { ...base, previousId: policy.id, mode: 'make-to-order' })
  await manager.run('inventory.approve', { planId: stock.id, version: stock.version }, { error: 'STALE' })
  const own = await planner.run('inventory.preview', { policyId: policy.id, orderIds: [first.id, second.id], reason: 'Independent approval required' })
  await planner.run('inventory.approve', { planId: own.id, version: own.version }, { error: 'FORBIDDEN' })
  const preview = await agent.run('inventory.preview', { policyId: policy.id, orderIds: [first.id, second.id], reason: 'Customer-specific work' })
  assert.deepEqual(preview.preview.suggestions.map(d => [d.quantity, d.orderId, d.pegs[0].quantity]), [['12', first.id, '2'], ['12', second.id, '8']])
  await agent.run('inventory.approve', { planId: preview.id, version: preview.version }, { error: 'FORBIDDEN' })
  await sales.run('inventory.approve', { planId: preview.id, version: preview.version }, { error: 'FORBIDDEN' })
  const commandId = crypto.randomUUID(), payload = { planId: preview.id, version: preview.version }
  const approved = await manager.run('inventory.approve', payload, { commandId })
  assert.deepEqual(await manager.run('inventory.approve', payload, { commandId }), approved)
  let s = await h.invariant()
  assert.equal(approved.documents.length, 2)
  assert.equal(s.reservations.find(r => r.demandId === protectedOrder.id).quantity, '1')
  assert.equal(s.reservations.find(r => r.demandId === first.id).quantity, '6')
  assert.deepEqual(s.movements, baseline.movements)
  for (const d of approved.documents) {
    const work = s.workOrders.find(w => w.id === d.id)
    assert.equal(work.status, 'draft'); assert.equal(work.inventoryPolicy.locationId, bin.id)
    assert.equal(work.inventoryPolicy.pegs[0].orderId, work.inventoryPolicy.orderId)
    assert.equal(work.inventoryPolicy.plannedStart, days(6))
  }
  const repeat = await agent.run('inventory.preview', { policyId: policy.id, orderIds: [], reason: 'Previously assigned demand cannot disappear' })
  assert.deepEqual(repeat.preview.demand.map(d => d.orderId), [first.id, second.id]); assert.equal(repeat.preview.suggestions.length, 0)
  assert.equal(repeat.preview.inventoryFloor, '3'); assert.equal(repeat.preview.unusedCommon, '0')
  // A fresh catalog edit is authoritative, and invalidates a saved preview.
  item = await h.command('item.save', { ...s.items.find(i => i.id === item.id), catalogLocations: [{ locationId: settings.id, safetyStock: '4', minStock: '4', maxStock: '20', reorderPoint: '8', defaultBin: bin.id, leadDays: 7 }] })
  await manager.run('inventory.approve', { planId: repeat.id, version: repeat.version }, { error: 'STALE' })
  const changed = await agent.run('inventory.preview', { policyId: policy.id, orderIds: [], reason: 'Current catalog policy' })
  assert.equal(changed.preview.inventoryFloor, '4'); assert.equal(changed.preview.settings.leadDays, 7)
  const future = await planner.run('inventory.policy', { ...base, previousId: policy.id, mode: 'make-to-stock', effectiveOn: days(20) })
  await agent.run('inventory.preview', { policyId: future.id, orderIds: [], reason: 'Too early' }, { error: 'POLICY_EFFECTIVE' })
  // Assemble-to-order exposes component requirements and retains a distinct demand peg.
  const assembly = await h.command('item.save', { sku: 'KIT', name: 'Assembly kit', kind: 'make', baseUnit: 'each', catalogLocations: [{ locationId: settings.id, defaultBin: bin.id, leadDays: 2 }] })
  await h.command('bom.revise', { itemId: assembly.id, components: [{ itemId: material.id, quantity: '2' }] })
  const assemblyOrder = await order('3', 3, false, assembly)
  const ato = await planner.run('inventory.policy', { ...base, itemId: assembly.id, mode: 'assemble-to-order', batchSize: '1', orderMultiple: '1' })
  const assemblyPreview = await agent.run('inventory.preview', { policyId: ato.id, orderIds: [assemblyOrder.id], reason: 'Final assembly to customer demand' })
  assert.equal(assemblyPreview.preview.suggestions[0].quantity, '3')
  assert.deepEqual(assemblyPreview.preview.suggestions[0].components.map(c => [c.itemId, c.quantity, c.shortage, c.ready]), [[material.id, '6', '0', true]])
  const assemblyApproved = await manager.run('inventory.approve', { planId: assemblyPreview.id, version: assemblyPreview.version })
  assert.equal(assemblyApproved.documents[0].pegs[0].orderId, assemblyOrder.id)
  s = await h.invariant(); assert.deepEqual(s.movements, baseline.movements)
  assert.equal(s.inventoryPolicies.length, 4)
  const archive = await (await h.request('/api/larder/archive')).json()
  assert.deepEqual(archive.records.inventoryPlans, s.inventoryPlans)
  const restored = await installation(); t.after(() => restored.close())
  const reply = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive }); assert.equal(reply.status, 200, await reply.text())
  const back = await restored.state(); assert.deepEqual(back.inventoryPlans, s.inventoryPlans); assert.deepEqual(back.inventoryPolicies, s.inventoryPolicies)
}]

const checkApproveStockBatchesRetainUnusedCommonInventory = ['DEMAND-004 approve stock batches, retain unused common inventory and locate late/open supply without duplicating it', async t => {
  const h = await installation(); t.after(() => h.close())
  const location = await h.command('location.save', { name: 'Ohio stockroom' })
  const item = await h.command('item.save', { sku: 'SCREW', name: 'Mounting screw', kind: 'buy', baseUnit: 'each', catalogLocations: [{ locationId: location.id, safetyStock: '2', minStock: '3', maxStock: '10', reorderPoint: '5', leadDays: 3 }] })
  const customer = await h.command('party.save', { name: 'Machine Works', kind: 'customer' })
  const supplier = await h.command('party.save', { name: 'Ohio Fasteners', kind: 'supplier' })
  await h.command('partyItem.save', { partyId: supplier.id, itemId: item.id, partyCode: 'OH-SCREW', price: '0.5', preferred: true })
  await h.command('opening.record', { locationId: location.id, countedOn: today(), countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: evidence(), lines: [{ itemId: item.id, quantity: '7', unitCost: '0.5' }] })
  const quote = await h.command('so.quote', { customerId: customer.id, promiseDate: days(10), lines: [{ itemId: item.id, quantity: '2' }] })
  const order = await h.command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  const policy = await h.command('inventory.policy', { itemId: item.id, locationId: location.id, mode: 'make-to-stock', effectiveOn: today(), batchSize: '2', orderMultiple: '3', reason: 'Stockroom screw policy' })
  const preview = await h.command('inventory.preview', { policyId: policy.id, orderIds: [order.id], reason: 'Replenish toward max' })
  assert.equal(preview.preview.unusedCommon, '2'); assert.equal(preview.preview.suggestions[0].quantity, '6')
  const baseline = await h.state()
  const approved = await h.command('inventory.approve', { planId: preview.id, version: preview.version })
  let s = await h.state(), purchase = s.purchaseOrders.find(p => p.id === approved.documents[0].id)
  assert.equal(purchase.status, 'draft'); assert.equal(purchase.lines[0].quantity, '6'); assert.equal(purchase.inventoryPolicy.locationId, location.id)
  assert.deepEqual(s.movements, baseline.movements)
  const repeated = await h.command('inventory.preview', { policyId: policy.id, orderIds: [], reason: 'No repeated replenishment' })
  assert.equal(repeated.preview.suggestions.length, 0)
  const manual = await h.command('po.draft', { supplierId: supplier.id, expectedDate: days(30), reason: 'Existing purchase needs a location', lines: [{ itemId: item.id, quantity: '4', unitPrice: '0.5' }] })
  const blocked = await h.command('inventory.preview', { policyId: policy.id, orderIds: [], reason: 'Do not guess supply location' })
  assert.equal(blocked.preview.blockers[0].code, 'UNLOCATED_SUPPLY')
  await h.command('inventory.approve', { planId: blocked.id, version: blocked.version }, { error: 'DEPENDENCY' })
  const located = await h.command('inventory.supplyAssign', { policyId: policy.id, kind: 'purchaseOrders', documentId: manual.id, lineId: manual.lines[0].id, version: manual.version, reason: 'Supplier will deliver to Ohio stockroom' })
  assert.equal(located.lines[0].quantity, manual.lines[0].quantity); assert.equal(located.expectedDate, manual.expectedDate)
  const secondQuote = await h.command('so.quote', { customerId: customer.id, promiseDate: days(10), lines: [{ itemId: item.id, quantity: '20' }] })
  const second = await h.command('so.confirm', { orderId: secondQuote.id, version: secondQuote.version, reserve: false })
  const late = await h.command('inventory.preview', { policyId: policy.id, orderIds: [second.id], reason: 'Show late supplier commitment honestly' })
  assert.equal(late.preview.blockers.length, 0)
  assert.ok(late.preview.demand.some(d => d.allocations.some(a => a.documentId === manual.id && a.late)))
  assert.equal(late.preview.existingSupply.find(d => d.documentId === manual.id).locationId, location.id)
  s = await h.invariant(); assert.deepEqual(s.movements, baseline.movements)
}]

journey("AGENT-007 DEMAND-004 reviewed inventory policies and demand coverage", [
  checkBacktestTwoPurchasedBatchesFixedLeadTimes,
  checkStockOrderAssemblyPoliciesCatalogLocationSettings,
  checkApproveStockBatchesRetainUnusedCommonInventory,
])
