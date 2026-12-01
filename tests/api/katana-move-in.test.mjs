import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { installation } from './harness.mjs'

const files = await Promise.all(['items.csv', 'recipes.csv', 'stock.csv', 'sales-orders.csv'].map(async name => ({
  name, content: await readFile(`fixtures/katana/${name}`, 'utf8'),
})))
const opening = { countedOn: '2026-12-01', valuationBasis: 'standard-cost', countedBy: 'Olive' }
const request = { kit: 'katana', label: 'Katana December opening', files, opening }
const approval = b => ({ importId: b.id, version: b.version, acceptRejected: b.rejected.length })
const business = s => Object.fromEntries(['items', 'locations', 'parties', 'boms', 'lots', 'openings', 'movements', 'salesOrders', 'reservations'].map(k => [k, s[k]]))
const scaled = value => {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(6, '0'))
}

test('MOVE-001 Katana CSV preview reconciles a costed opening, ships an open order and reimports without duplicates', async t => {
  const h = await installation(); t.after(() => h.close())
  const agent = await h.person('katana-agent@example.test', 'agent')
  const before = business(await h.state())
  const preview = await agent.run('import.preview', request)
  assert.deepEqual(business(await h.state()), before)
  assert.equal(preview.kit, 'katana')
  assert.deepEqual(preview.counts, { contacts: 1, products: 2, locations: 2, boms: 1, openingLines: 3, salesOrders: 1, purchaseOrders: 0 })
  assert.deepEqual(preview.rejected.map(r => [r.file, r.line, r.sourceId]), [['recipes.csv', 3, '402']])
  assert.match(preview.rejected[0].reason, /Variant 999/)
  assert.deepEqual(preview.unsupported, [{ file: 'items.csv', columns: ['Category'] }])
  assert.deepEqual(preview.skipped.map(r => r.sourceId), ['103', '702'])
  const v = preview.valuation
  assert.deepEqual([v.source.totalUsd, v.larder.totalUsd, v.differenceUsd, v.matched, v.reviewCount], ['77.48', '77.48', '0.00', true, 0])

  await agent.run('import.commit', approval(preview), { error: 'FORBIDDEN' })
  await h.command('import.commit', { importId: preview.id, version: preview.version }, { error: 'REVIEW_REJECTED' })
  assert.deepEqual(business(await h.state()), before)
  const commandId = randomUUID()
  const committed = await h.command('import.commit', approval(preview), { commandId })
  assert.deepEqual(await h.command('import.commit', approval(preview), { commandId }), committed)

  let s = await h.invariant()
  const value = s.movements.reduce((n, m) => n + scaled(m.quantity) * scaled(m.unitCost), 0n)
  const cents = (value + 5_000_000_000n) / 10_000_000_000n
  assert.equal(`${cents / 100n}.${cents % 100n}`, v.larder.totalUsd)
  const tray = s.items.find(i => i.sku === 'KAT-TRAY'), maple = s.items.find(i => i.sku === 'KAT-MAPLE')
  assert.deepEqual([tray.sourceKit, tray.sourceId, maple.baseUnit], ['katana', '101', 'kg'])
  assert.deepEqual(s.boms.find(b => b.sourceId === '401').components.map(l => [l.itemId, l.quantity]), [[maple.id, '0.75']])
  assert.equal(s.lots.filter(l => l.itemId === maple.id && l.code === 'MAPLE-1126').length, 1)
  assert.deepEqual(s.openings.flatMap(o => o.lines.map(l => l.sourceId)).sort(), ['501', '502', '503'])
  const originals = (await h.db.prepare('SELECT name,sha256 FROM ik_originals ORDER BY name').all()).results
  assert.deepEqual(Object.fromEntries(originals.map(r => [r.name, r.sha256])), Object.fromEntries(files.map(f => [f.name, createHash('sha256').update(f.content).digest('hex')])))

  const order = s.salesOrders.find(o => o.sourceId === '701'), line = order.lines[0]
  assert.deepEqual([order.sourceReference, order.status, line.quantity, line.sourceOrdered, line.sourceDelivered, line.unitPrice], ['SO-KAT-104', 'confirmed', '2', '3', '1', '32.5'])
  const dispatch = s.locations.find(l => l.sourceId === '601')
  await h.command('so.reserve', { orderId: order.id })
  const pick = await h.command('shipment.pick', { orderId: order.id, lines: [{ lineId: line.id, locationId: dispatch.id, quantity: '2' }] })
  const pack = await h.command('shipment.pack', { shipmentId: pick.id, version: pick.version, packages: 1, weightKg: '2' })
  await h.command('shipment.ship', { shipmentId: pack.id, version: pack.version, carrier: 'UPS Ground' })
  s = await h.invariant()
  assert.equal(s.shipments.find(x => x.id === pick.id).status, 'shipped')
  assert.equal(s.salesOrders.find(x => x.id === order.id).lines[0].shipped, '2')
  assert.equal(s.positions.find(p => p.itemId === tray.id && p.locationId === dispatch.id).quantity, '3')
  await h.command('import.undo', { importId: committed.id, version: committed.version, reason: 'After fulfilment' }, { error: 'DEPENDENCY' })

  const repeat = await h.command('import.preview', request)
  assert.ok(Object.values(repeat.counts).every(n => n === 0))
  assert.equal(repeat.valuation.larder.totalUsd, '0.00')
  assert.ok(repeat.rejected.some(r => r.sourceId === '501' && /Already moved in/.test(r.reason)))
  await h.command('import.commit', approval(repeat))
  assert.deepEqual(business(await h.state()), business(s))
})

test('MOVE-001 Katana preview itemizes stock-value differences and refuses a stale approval', async t => {
  const h = await installation(); t.after(() => h.close())
  const upload = files.map(f => f.name === 'stock.csv' ? { ...f, content: f.content + '504,999,601,Katana dispatch,UNKNOWN-LOT,3,2.25\n' } : f)
  const preview = await h.command('import.preview', { ...request, files: upload })
  const v = preview.valuation
  assert.deepEqual([v.source.totalUsd, v.larder.totalUsd, v.differenceUsd, v.matched, v.reviewCount], ['84.23', '77.48', '-6.75', false, 1])
  const [exception] = v.exceptions
  assert.deepEqual([exception.file, exception.line, exception.sourceId, exception.kind, exception.sourceValueUsd], ['stock.csv', 5, '504', 'not-moved', '6.75'])
  assert.ok(preview.rejected.some(r => r.file === 'stock.csv' && r.line === 5 && /Variant 999/.test(r.reason)))
  assert.equal((await h.state()).movements.length, 0)

  const clean = await h.command('import.preview', request)
  await h.command('import.commit', approval(clean))
  await h.command('import.commit', approval(preview), { error: 'STALE' })
  assert.equal((await h.invariant()).movements.length, 3)
})
