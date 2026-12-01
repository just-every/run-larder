import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { installation } from './harness.mjs'

const names = ['products.csv', 'materials.csv', 'recipes.csv', 'batches.csv', 'sales-orders.csv']
const opening = { countedOn: '2026-10-01', valuationBasis: 'owner-estimate', countedBy: 'Olive' }

test('MOVE-001 Katana CSV preview preserves inventory, publishes cent-matched lot stock and ships a migrated order without duplicate reimport', async t => {
  const h = await installation({ now: '2026-10-02T15:00:00.000Z' }); t.after(() => h.close())
  const files = await Promise.all(names.map(async name => ({ name, content: await readFile(`fixtures/katana/${name}`, 'utf8') })))
  const input = { kit: 'katana', label: 'Katana October move-in', files, opening }
  const preview = await h.command('import.preview', input)
  assert.equal(preview.kit, 'katana')
  assert.deepEqual(preview.counts, { contacts: 1, products: 3, locations: 2, boms: 1, openingLines: 4, salesOrders: 1, purchaseOrders: 0 })
  assert.deepEqual(preview.rejected.map(r => [r.file, r.line, r.sourceId]), [['sales-orders.csv', 4, 'KSO-109']])
  assert.match(preview.rejected[0].reason, /UNKNOWN/)
  const report = await (await h.request(`/api/larder/imports/${preview.id}.json`)).json()
  assert.equal(report.mappingVersion, 'katana-csv-1')
  assert.equal(report.files.length, files.length)
  assert.ok(report.files.every(f => f.sha256.length === 64 && !('content' in f)))
  assert.deepEqual([report.valuation.source.totalUsd, report.valuation.larder.totalUsd, report.valuation.differenceUsd, report.valuation.matched], ['74.08', '74.08', '0.00', true])
  assert.equal(report.valuation.lots.length, 4)
  const untouched = await h.state()
  for (const collection of ['items', 'parties', 'locations', 'boms', 'lots', 'movements', 'positions', 'salesOrders']) assert.equal(untouched[collection].length, 0, collection)

  // Compare independently supplied source value even if none of its stock rows can move.
  const discrepancy = await h.command('import.preview', { ...input, files: files.map(f => f.name !== 'batches.csv' ? f : {
    ...f, content: f.content.replace('37.11', '37.12'),
  }) })
  assert.deepEqual([discrepancy.valuation.source.totalUsd, discrepancy.valuation.larder.totalUsd, discrepancy.valuation.differenceUsd, discrepancy.valuation.matched], ['74.09', '74.08', '-0.01', false])
  assert.deepEqual(discrepancy.valuation.exceptions.map(e => [e.file, e.line, e.kind]), [['batches.csv', 2, 'rounding']])
  const noItem = await h.command('import.preview', { ...input, files: files.filter(f => f.name === 'batches.csv') })
  assert.deepEqual([noItem.counts.openingLines, noItem.valuation.source.totalUsd, noItem.valuation.larder.totalUsd, noItem.valuation.reviewCount], [0, '74.08', '0.00', 4])
  const cycle = await h.command('import.preview', { ...input, files: files.filter(f => ['products.csv', 'recipes.csv'].includes(f.name)).map(f => f.name === 'products.csv'
    ? { ...f, content: f.content.replace('pc,Buy', 'pc,Make') }
    : { ...f, content: f.content.split('\n')[0] + '\n\nK-CADDY,K-STRAP,1,"Line one\nLine two"\nK-STRAP,K-CADDY,1,\n' }) })
  assert.equal(cycle.counts.boms, 0)
  assert.deepEqual(cycle.rejected.map(r => [r.line, r.sourceId]), [[3, 'K-CADDY'], [5, 'K-STRAP']])
  assert.ok(cycle.rejected.every(r => /circular/.test(r.reason)))

  const cutover = await h.command('cutover.plan', { label: 'Katana rehearsal', importIds: [preview.id] })
  const first = await h.command('cutover.rehearse', { cutoverId: cutover.id, version: cutover.version })
  const second = await h.command('cutover.rehearse', { cutoverId: first.id, version: first.version })
  assert.equal(second.rehearsals.at(-1).identical, true)
  const commit = { importId: preview.id, version: preview.version }
  await h.command('import.commit', commit, { error: 'REVIEW_REJECTED' })
  const viewer = await h.person('katana-viewer@example.test', 'viewer')
  await viewer.run('import.commit', { ...commit, acceptRejected: 1 }, { error: 'FORBIDDEN' })
  assert.equal((await h.request(`/api/larder/imports/${preview.id}.json`, { as: viewer.cookie })).status, 403)
  assert.deepEqual((await h.state(viewer.cookie)).imports, [])
  const batch = await h.command('import.commit', { ...commit, acceptRejected: 1 })
  await h.command('import.commit', { importId: discrepancy.id, version: discrepancy.version, acceptRejected: 1 }, { error: 'STALE' })
  const compared = await h.command('cutover.compare', { cutoverId: second.id, version: second.version, day: '2026-10-02', source: { stockValueUsd: '74.075' } })
  assert.equal(compared.comparisons.at(-1).matched, true)
  assert.equal(compared.comparisons.at(-1).larder.stockValueUsd, '74.075')
  const state = await h.invariant()
  assert.equal(state.lots.length, 3)
  const caddyLot = state.lots.find(l => l.code === 'CADDY-14')
  assert.equal(caddyLot.dates.expiresOn, '2036-09-30')
  assert.equal(state.movements.filter(m => m.lotId === caddyLot.id).length, 2)
  assert.equal(state.boms.length, 1)
  assert.deepEqual(state.boms[0].components.map(c => [state.items.find(i => i.id === c.itemId).sku, c.quantity]), [['K-CANVAS', '0.75'], ['K-STRAP', '1']])
  const jobs = await h.db.prepare('SELECT state FROM ik_jobs WHERE operation_key=?').bind('larder:' + preview.id).all()
  assert.deepEqual(jobs.results.map(r => r.state), ['completed'])

  const order = state.salesOrders[0]
  assert.equal(order.sourceReference, 'KSO-108')
  assert.equal(order.status, 'confirmed')
  assert.deepEqual(order.lines.map(l => [l.quantity, l.katanaOrdered, l.katanaDelivered]), [['2', '3', '1'], ['1', '1', '0']])
  const studio = state.locations.find(l => l.name === 'Studio')
  const manager = await h.person('katana-manager@example.test', 'manager')
  await h.command('member.scope', { operatorId: manager.id, locations: [studio.id] })
  await manager.run('import.preview', input, { error: 'FORBIDDEN' })
  assert.deepEqual((await h.state(manager.cookie)).imports, [])
  await h.command('so.reserve', { orderId: order.id })
  const reservations = (await h.invariant()).reservations.filter(r => r.demandId === order.id)
  const picked = await h.command('shipment.pick', { orderId: order.id, lines: reservations.map(r => ({ lineId: r.lineId, locationId: r.locationId, quantity: r.quantity })) })
  const packed = await h.command('shipment.pack', { shipmentId: picked.id, version: picked.version, packages: 1, weightKg: '1' })
  await h.command('shipment.ship', { shipmentId: packed.id, version: packed.version, carrier: 'UPS Ground' })
  const shipped = await h.invariant()
  assert.equal(shipped.salesOrders[0].status, 'shipped')
  await h.command('import.undo', { importId: batch.id, version: batch.version, reason: 'After shipping' }, { error: 'DEPENDENCY' })

  const repeat = await h.command('import.preview', { ...input, label: 'Same Katana files again' })
  assert.ok(Object.values(repeat.counts).every(n => n === 0))
  assert.equal(repeat.valuation.matched, true)
  assert.equal(repeat.valuation.excluded.length, 4)
  await h.command('import.commit', { importId: repeat.id, version: repeat.version, acceptRejected: repeat.rejected.length })
  const reimported = await h.invariant()
  for (const collection of ['items', 'parties', 'locations', 'boms', 'lots', 'movements', 'salesOrders']) assert.deepEqual(reimported[collection], shipped[collection], collection)
})
