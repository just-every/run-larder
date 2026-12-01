import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { installation } from './harness.mjs'

const content = await readFile('fixtures/mrpeasy/items.csv', 'utf8')
const files = [{ name: 'Items.csv', content }]
const input = { kit: 'mrpeasy', label: 'Workshop items', files, defaults: { baseUnit: 'piece', kind: 'make' } }
const commit = p => ({ importId: p.id, version: p.version, acceptRejected: p.rejected.length })

const checkMRPeasyStockItemsCSVMapsCatalogueRows = ['MOVE-002 MRPeasy Stock Items CSV maps catalogue rows, retains evidence and skips repeat imports per installation', async t => {
  const workshop = await installation(); t.after(() => workshop.close())
  const other = await installation(); t.after(() => other.close())
  const manager = await workshop.person('catalog-manager@example.test', 'manager')
  const agent = await workshop.person('catalog-agent@example.test', 'agent')
  const viewer = await workshop.person('catalog-viewer@example.test', 'viewer')
  await viewer.run('import.preview', input, { error: 'FORBIDDEN' })

  const preview = await agent.run('import.preview', input)
  assert.equal(preview.kit, 'mrpeasy')
  assert.equal(preview.files[0].content, undefined)
  assert.deepEqual(preview.counts, { products: 9 })
  assert.equal(preview.files[0].rows, 16)
  assert.deepEqual(preview.rejected.map(r => [r.line, r.sourceId]), [[12, 'BLANK-NAME'], [13, ''], [14, 'DUP-009'], [15, 'dup-009'], [17, 'FLAG-ERROR'], [18, 'SHORT-ROW']])
  assert.match(preview.rejected[0].reason, /Part description is required/)
  assert.match(preview.rejected[1].reason, /Part No\. is required/)
  assert.match(preview.rejected[2].reason, /more than once/)
  assert.match(preview.rejected[4].reason, /Yes, No, 1 or 0/)
  assert.match(preview.rejected[5].reason, /3 values for 12 columns/)
  assert.deepEqual(preview.skipped.map(r => r.sourceId), ['SETUP-FEE'])
  assert.deepEqual(preview.unsupported[0].columns, ['In stock', 'Booked', 'Available', 'Expected, total', 'Expected, available', 'Tooling reviewed on'])
  assert.equal((await workshop.state()).items.length, 0)
  await workshop.command('member.scope', { operatorId: viewer.id, locations: null, costsRestricted: true })
  assert.equal((await workshop.state(viewer.cookie)).imports.some(batch => batch.id === preview.id), false)

  await agent.run('import.commit', commit(preview), { error: 'FORBIDDEN' })
  await manager.run('import.commit', { importId: preview.id, version: preview.version }, { error: 'REVIEW_REJECTED' })
  const location = await workshop.command('location.save', { name: 'Main warehouse' })
  await workshop.command('location.save', { name: 'Remote warehouse' })
  await workshop.command('member.scope', { operatorId: manager.id, locations: [location.id] })
  await manager.run('import.commit', commit(preview), { error: 'FORBIDDEN' })
  assert.equal((await workshop.request('/api/larder/archive', { as: manager.cookie })).status, 403)
  await workshop.command('member.scope', { operatorId: manager.id, locations: null })
  const commandId = randomUUID()
  const committed = await manager.run('import.commit', commit(preview), { commandId })
  assert.equal(committed.files[0].content, undefined)
  assert.deepEqual(await manager.run('import.commit', commit(preview), { commandId }), committed)
  const s = await workshop.invariant()
  assert.equal(s.items.length, 9)
  assert.equal(s.movements.length, 0)
  assert.equal(s.positions.length, 0)
  const getItem = sku => s.items.find(item => item.sku === sku)
  const hinge = getItem('00017')
  assert.deepEqual([hinge.name, hinge.kind, hinge.baseUnit, hinge.category, hinge.sourceId, hinge.importId],
    ['Hinge, 1" brass', 'buy', 'pcs', 'Hardware', 'mrpeasy:00017', preview.id])
  assert.deepEqual([getItem('WRK-COA-04').name, getItem('WRK-COA-04').kind], ['Café coaster set, 4-pack', 'make'])
  assert.equal(getItem('CLTH-01').baseUnit, 'piece')
  assert.equal(getItem('DRW-OAK-1').name, 'Oak tray\ndrilled for handles')
  assert.equal(getItem('BRD-茶-02').sourceId, 'mrpeasy:BRD-茶-02')
  assert.equal(getItem('WSH-004').kind, 'make')
  assert.equal(getItem('PACK-BOX-S').kind, 'buy')

  const original = await workshop.db.prepare('SELECT o.job_id, o.kind, o.original_key, o.name, o.sha256 FROM ik_originals o JOIN ik_jobs j ON j.id=o.job_id WHERE j.operation_key=?').bind(`larder:${preview.id}`).first()
  const chunks = await workshop.db.prepare('SELECT bytes FROM ik_d1_original_chunks WHERE job_id=? AND kind=? AND original_key=? ORDER BY ordinal').bind(original.job_id, original.kind, original.original_key).all()
  assert.deepEqual([original.name, original.sha256, Buffer.from(chunks.results.map(part => part.bytes).join(''), 'base64').toString('utf8')],
    ['Items.csv', createHash('sha256').update(content).digest('hex'), content])
  const archive = await (await workshop.request('/api/larder/archive')).json()
  assert.equal(archive.records.imports.find(batch => batch.id === preview.id).files[0].content, content)
  const repeat = await manager.run('import.preview', input)
  assert.equal(repeat.counts.products, 0)
  assert.equal(repeat.skipped.filter(r => /already exists/.test(r.reason)).length, 9)
  await manager.run('import.commit', commit(repeat), { error: 'INPUT' })
  assert.equal((await workshop.state()).items.length, 9)

  assert.equal((await other.request('/api/larder/state', { as: manager.cookie })).status, 401)
  await other.command('import.commit', commit(preview), { error: 'NOT_FOUND' })
  assert.equal((await other.state()).items.length, 0)
  assert.equal((await other.db.prepare('SELECT count(*) AS count FROM ik_originals').first()).count, 0)
  const otherPreview = await other.command('import.preview', input)
  const otherBatch = await other.command('import.commit', commit(otherPreview))
  assert.equal((await other.state()).items.length, 9)
  const undone = await manager.run('import.undo', { importId: committed.id, version: committed.version, reason: 'Check rollback before cutover' })
  assert.equal(undone.files[0].content, undefined)
  assert.equal((await workshop.state()).items.length, 0)
  assert.equal((await other.state()).items.filter(item => item.importId === otherBatch.id).length, 9)
}]

const checkMRPeasyStockGridAcceptsOnlyExpectedCSV = ['MRPeasy stock grid accepts only the expected CSV shape and a commit must match its preview', async t => {
  const h = await installation(); t.after(() => h.close())
  const preview = content => h.command('import.preview', { kit: 'mrpeasy', label: 'MRPeasy default grid', files: [{ name: 'export.csv', content }] })
  await h.command('import.preview', { ...input, files: [{ name: 'orders.csv', content: 'Order,Delivery date\n1,11/30/26' }] }, { error: 'KIT_SHAPE' })
  const malformed = await h.command('import.preview', { ...input, files: [{ name: 'items.csv', content: 'Part No.,Part description\n1,"First\ndescription"\n\n2,"Missing closing quote' }] }, { error: 'CSV' })
  assert.match(malformed.error.message, /line 5/)
  const emptyRow = await preview('Part No.,Part description\r\n\r\n,\r\n')
  assert.deepEqual(emptyRow.rejected.map(row => row.line), [3])
  const regional = await preview('"Part No.";"Part description";UoM;Cost\r\n004;"Handle; ivory, small";pcs;1,50\r\n')
  assert.deepEqual(regional.plan.items.map(i => [i.sku, i.name, i.baseUnit]), [['004', 'Handle; ivory, small', 'pcs']])
  assert.deepEqual(regional.unsupported[0].columns, ['Cost'])
  const source = 'Part description,Part No.,In stock,"Expected, total"\r\n"Seal, red",SEAL-R,50,12\r\n'
  const p = await preview(source)
  assert.deepEqual(p.plan.items.map(i => [i.sku, i.name, i.baseUnit, i.kind]), [['SEAL-R', 'Seal, red', 'each', 'buy']])
  const cutover = await h.command('cutover.plan', { label: 'Catalogue rehearsal', importIds: [p.id] })
  const rehearsed = await h.command('cutover.rehearse', { cutoverId: cutover.id, version: cutover.version })
  assert.equal(rehearsed.rehearsals[0].results[0].fingerprint, p.fingerprint)
  assert.equal(rehearsed.rehearsals[0].results[0].differenceUsd, null)

  const native = await h.command('item.save', { sku: 'seal-r', name: 'Existing seal', baseUnit: 'box', kind: 'buy' })
  await h.command('import.commit', commit(p), { error: 'STALE' })
  const refreshed = await preview(source)
  assert.equal(refreshed.counts.products, 0)
  assert.deepEqual((await h.state()).items.map(i => [i.id, i.name, i.baseUnit]), [[native.id, 'Existing seal', 'box']])
}]

const checkMRPeasyRefusesAnOversizedStagedBatchBefore = ['MRPeasy refuses an oversized staged batch before recording a preview or publishing items', async t => {
  const h = await installation(); t.after(() => h.close())
  const rows = Array.from({ length: 10_000 }, (_, i) => `BULK-${i},${'A'.repeat(110)},pcs`)
  const header = 'Part No.,Part description,Unit of measurement'
  const file = [header, ...rows].join('\n')
  assert.ok(Buffer.byteLength(file) < 1536 * 1024)
  const rejected = await h.command('import.preview', { ...input, files: [{ name: 'Items.csv', content: file }] }, { error: 'KIT_SIZE' })
  assert.match(rejected.error.message, /smaller groups/)
  const state = await h.state()
  assert.equal(state.items.length, 0)
  assert.equal(state.imports.length, 0)
  const smaller = await h.command('import.preview', { ...input, files: [{ name: 'Items.csv', content: [header, ...rows.slice(0, 1000)].join('\n') }] })
  await h.command('import.commit', commit(smaller))
  assert.equal((await h.state()).items.length, 1000)
}]

journey("MOVE-002 MRPeasy catalogue mapping, size limits and custody", [
  checkMRPeasyStockItemsCSVMapsCatalogueRows,
  checkMRPeasyStockGridAcceptsOnlyExpectedCSV,
  checkMRPeasyRefusesAnOversizedStagedBatchBefore,
])
