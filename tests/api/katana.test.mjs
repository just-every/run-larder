import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { installation } from './harness.mjs'

const folder = new URL('../../fixtures/katana/', import.meta.url)
const files = await Promise.all((await readdir(folder)).filter(name => name.endsWith('.json')).map(async name => ({
  name, content: await readFile(new URL(name, folder), 'utf8'),
})))
const roles = { 301: 'keep', 302: 'sales' }
for (let id = 303; id <= 323; id++) roles[id] = 'operator'
const payload = { label: 'Mōri Workshop move-in', sourceCurrency: 'USD', files, roles, opening: { countedOn: '2026-12-02', countedBy: 'Elena Ruiz' } }
const approve = p => ({ importId: p.id, version: p.version, acceptRejected: p.rejected.length, acceptNotes: p.notes.length })

test('MOVE-001 Katana files reconcile against native records and repeat without sending anything', async t => {
  const h = await installation({ ownerEmail: 'owner@example.com' })
  t.after(() => h.close())
  const agent = await h.person('automation@example.com', 'agent')
  const manager = await h.person('manager@example.com', 'manager')
  const before = await h.state(), outbound = h.outboundCount()
  const number = async (table) => (await h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n
  const tokenCount = await number('oa_tokens')
  const unauthenticated = await h.request('/api/larder/commands', { method: 'POST', as: '', body: { commandId: 'katana-anon-preview', type: 'import.katana.preview', payload } })
  assert.equal(unauthenticated.status, 401)
  await agent.run('import.katana.preview', { ...payload, files: [{ name: 'products.json', content: '{"items":[]}' }] }, { error: 'KIT_SHAPE' })

  const started = performance.now()
  const commandId = 'katana-agent-stage'
  const preview = await agent.run('import.katana.preview', payload, { commandId })
  const previewMs = Math.round(performance.now() - started)
  assert.equal(preview.status, 'previewed')
  assert.deepEqual(preview.team, [])
  assert.ok(preview.files.every(f => !('content' in f) && /^[0-9a-f]{64}$/.test(f.sha256)))
  for (const kind of ['items', 'parties', 'locations', 'salesOrders', 'purchaseOrders', 'workOrders', 'boms', 'movements', 'roles', 'operators'])
    assert.deepEqual((await h.state())[kind], before[kind], `preview must not alter ${kind}`)
  const ownerPreview = await h.command('import.katana.preview', { ...payload, files: [...files].reverse(), label: 'Same capture' })
  assert.equal(ownerPreview.id, preview.id)
  assert.equal(ownerPreview.team.length, 23)
  await agent.run('import.commit', approve(preview), { error: 'FORBIDDEN' })
  await manager.run('import.commit', approve(preview), { error: 'FORBIDDEN' })
  await h.command('import.commit', { ...approve(preview), acceptRejected: 0 }, { error: 'REVIEW_REJECTED' })
  await h.command('import.commit', { ...approve(preview), acceptNotes: 0 }, { error: 'REVIEW_NOTES' })

  const applyStarted = performance.now()
  const committed = await h.command('import.commit', approve(preview))
  const applyMs = Math.round(performance.now() - applyStarted)
  assert.equal(committed.status, 'committed')
  const s = await h.invariant()
  const expected = {
    batch_stocks: [2,2,0], bom_rows: [64,62,2], customers: [69,67,2],
    inventory: [43,42,1], locations: [2,2,0], manufacturing_orders: [2,0,2],
    materials: [27,27,0], operators: [2,0,2], products: [17,17,0], product_operation_rows: [1,1,0],
    purchase_order_rows: [24,24,0], purchase_orders: [12,12,0], sales_order_fulfillment_rows: [2,2,0],
    sales_order_fulfillments: [2,2,0], sales_order_rows: [54,52,2],
    sales_orders: [27,26,1], suppliers: [12,12,0], users: [24,23,1], variants: [61,60,1],
  }
  assert.deepEqual(Object.fromEntries(Object.entries(committed.receipt).map(([k,v]) => [k,[v.input,v.carried,v.notCarried]])), expected)
  const native = [
    ...s.parties, ...s.items, ...s.locations, ...s.boms, ...s.openings, ...s.lots, ...s.operators, ...s.sourceHistory,
    ...s.salesOrders.flatMap(o => [o, ...o.lines]), ...s.purchaseOrders.flatMap(o => [o, ...o.lines]),
  ]
  const nativeIds = new Set(native.map(r => r.id))
  for (const [kind, counts] of Object.entries(committed.receipt)) {
    const mapped = committed.carried.filter(r => r.entity === kind)
    assert.equal(mapped.length, counts.carried, kind)
    assert.equal(committed.rejected.filter(r => r.entity === kind).length, counts.notCarried, kind)
    for (const r of mapped) assert.ok(nativeIds.has(r.targetId), `${kind}/${r.sourceId} target missing`)
  }
  for (const loss of committed.rejected) assert.ok(loss.reason && loss.file && loss.line)
  assert.ok(committed.notes.some(n => n.sourceId === '1001' && n.reason.includes('tracking_url')))

  // Check source meanings through the native read API, including each original
  // offset and physical state without faking a new shipment or receipt.
  const item = s.items.find(i => i.sourceId === 'katana:variants:6011')
  assert.deepEqual([item.sku, item.name, item.attributes, item.baseUnit, item.salePrice, item.archived], ['BOARD-601-1','Planche Érable',{ Finish:'Hêtre' },'pcs','50.5',false])
  const product = JSON.parse(files.find(f => f.name === 'products.json').content).data[0]
  assert.equal(item.katanaNotes, product.additional_info)
  const customer = JSON.parse(files.find(f => f.name === 'customers.json').content).data[0]
  const contact = s.parties.find(p => p.sourceId === 'katana:customers:101')
  assert.deepEqual([contact.name, contact.email, contact.katanaPhone, contact.katanaComment], [customer.name, customer.email, customer.phone, customer.comment])
  assert.equal(s.items.filter(i => i.archived).length, 2)
  const lot = s.lots.find(l => l.code === 'LÔT-東京-08'), stock = s.positions.find(p => p.lotId === lot.id)
  assert.deepEqual([lot.sourceId, lot.dates.expiresOn, stock.quantity, stock.status], ['katana:lot:801','2027-02-02','73.25','available'])
  assert.equal(s.movements.find(m => m.lotId === lot.id).unitCost, '1.25')
  const order = s.salesOrders.find(o => o.reference === 'SO-901')
  assert.deepEqual([order.status, order.promiseDate, order.katanaDueAt, order.customerReference, order.lines[0].quantity, order.lines[0].shipped], ['part shipped','2026-12-05','2026-12-05T23:45:00-08:00','FÊTES-2026','4','1.25'])
  assert.equal(s.sourceHistory.find(r => r.originalId === '1001').occurredAt, '2026-11-30T23:45:00-08:00')
  const po = s.purchaseOrders.find(o => o.reference === 'PO-1101')
  assert.deepEqual([po.status, po.lines[0].quantity, po.lines[0].unitPrice, po.lines[0].received], ['part received','36','2','36'])
  const person = s.operators.find(o => o.email === 'zoe@example.com')
  assert.deepEqual([person.name, person.status, person.role], ['Zoë Nguyễn','active','sales'])
  const recipe = s.boms.find(b => b.itemId === item.id)
  assert.deepEqual(recipe.components.map(c => c.quantity), ['0.125', '1.5'])
  assert.deepEqual(recipe.routing.map(r => [r.name, r.workCentre, r.runMinutes]), [['Wax', 'Finishing', 60]])
  assert.equal(s.shipments.length, 0)
  assert.equal(s.receipts.length, 0)
  assert.equal(s.reservations.length, 0)
  assert.equal(h.outboundCount(), outbound)
  assert.equal(await number('oa_tokens'), tokenCount)

  const retryStarted = performance.now()
  const again = await agent.run('import.katana.preview', payload)
  assert.equal(again.id, committed.id)
  assert.equal(again.status, 'committed')
  assert.deepEqual(await h.command('import.commit', approve(preview)), committed)
  await h.restart()
  assert.deepEqual(await h.state(), s, 'new command IDs and a Worker restart leave all native records unchanged')
  await h.command('import.undo', { importId: committed.id, version: committed.version, reason: 'test checkpoint' }, { error: 'DEPENDENCY' })
  assert.equal(h.outboundCount(), outbound)
  assert.equal(await number('oa_tokens'), tokenCount)
  assert.equal((await h.request('/api/larder/imports/' + committed.id + '.json', { as: '' })).status, 401)
  const receipt = await (await h.request('/api/larder/imports/' + committed.id + '.json')).json()
  assert.deepEqual(receipt.receipt, committed.receipt)
  const archive = await (await h.request('/api/larder/archive')).json()
  assert.deepEqual(archive.records.imports.find(b => b.id === committed.id).files.map(f => [f.name, f.content]), files.map(f => [f.name, f.content]).sort((a,b) => a[0].localeCompare(b[0], 'en', { numeric: true })))
  await h.command('role.set', { operatorId: agent.id, role: 'buyer' })
  await agent.run('import.katana.preview', payload, { commandId, error: 'FORBIDDEN' })
  const hidden = await h.state(agent.cookie)
  assert.equal(hidden.imports.some(b => b.id === committed.id), false)
  assert.equal((await h.request('/api/larder/imports/' + committed.id + '.json', { as: agent.cookie })).status, 403)
  t.diagnostic(JSON.stringify({ previewMs, applyMs, retryAndRestartMs: Math.round(performance.now() - retryStarted), records: committed.receipt }))
})
