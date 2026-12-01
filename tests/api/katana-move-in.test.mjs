import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { installation } from './harness.mjs'

const name = 'Inventory list 2026-11-30.csv'
const content = await readFile(new URL(`../../fixtures/katana/${name}`, import.meta.url), 'utf8')
const upload = { kit: 'katana', label: 'Katana catalogue', files: [{ name, content }], katana: { asOf: '2026-11-30' } }

test('MOVE-001 Katana Inventory list previews, commits and undoes catalogue items with original file custody', async t => {
  const h = await installation()
  t.after(() => h.close())
  const native = await h.command('item.save', { sku: 'bolt-m6', name: 'Existing bolt', baseUnit: 'each' })
  const agent = await h.person('katana-agent@example.test', 'agent')
  const manager = await h.person('katana-manager@example.test', 'manager')
  const preview = await agent.run('import.preview', upload)
  assert.deepEqual(preview.counts, { products: 12 })
  assert.equal(preview.katana.asOf, '2026-11-30')
  assert.deepEqual(preview.skipped.map(r => [r.line, r.sourceId]), [[16, 'BOARD-WAL-S']])
  assert.deepEqual(preview.rejected.map(r => [r.line, r.sourceId]), [[17, ''], [18, 'UNNAMED'], [19, 'SCR-MIX'], [20, 'SCR-MIX'], [21, 'BOLT-M6'], [22, 'SHORT-ROW'], [23, 'OIL-BULK']])
  assert.match(preview.rejected[0].reason, /Variant code/)
  assert.match(preview.rejected[2].reason, /disagree/)
  assert.match(preview.rejected[4].reason, /already belongs/)
  assert.match(preview.rejected[5].reason, /Expected 6 values, found 3/)
  assert.match(preview.rejected[6].reason, /unit is blank/)
  assert.deepEqual(preview.unsupported, [{ file: name, columns: ['In stock', 'Value in stock'] }])
  assert.deepEqual((await h.state()).items.map(i => i.id), [native.id])

  const decision = { importId: preview.id, version: preview.version, acceptRejected: preview.rejected.length }
  await agent.run('import.commit', decision, { error: 'FORBIDDEN' })
  await manager.run('import.commit', { ...decision, acceptRejected: 0 }, { error: 'REVIEW_REJECTED' })
  const commandId = randomUUID()
  const committed = await manager.run('import.commit', decision, { commandId })
  assert.deepEqual(await manager.run('import.commit', decision, { commandId }), committed)
  const s = await h.invariant()
  assert.equal(s.items.length, 13)
  assert.equal(s.items.find(i => i.id === native.id).name, 'Existing bolt')
  const board = s.items.find(i => i.sku === 'BOARD-WAL-S')
  assert.deepEqual([board.name, board.baseUnit, board.category, board.kind, board.sourceId, board.importId], ['Walnut board, 9"', 'pcs', 'Serving boards', 'buy', 'katana:sku:board-wal-s', committed.id])
  assert.equal(s.items.find(i => i.sku === '00017').name, 'Brass hook')
  assert.equal(s.items.find(i => i.sku === 'OIL-CIT-1').name, 'Huile d’orange')
  assert.equal(s.items.find(i => i.sku === 'JIG-45').name, 'Assembly jig\n45°')
  assert.equal(s.items.find(i => i.sku === 'PAPER-320').category, '')
  assert.equal(s.movements.length, 0)
  const job = await h.db.prepare('SELECT id, namespace, state FROM ik_jobs WHERE operation_key=?').bind('larder:' + committed.id).first()
  assert.deepEqual([job.namespace, job.state], ['katana', 'completed'])
  const original = await h.db.prepare('SELECT name,sha256,size FROM ik_originals WHERE job_id=?').bind(job.id).first()
  assert.deepEqual(original, { name, sha256: createHash('sha256').update(content).digest('hex'), size: Buffer.byteLength(content) })
  const review = await (await h.request(`/api/larder/imports/${committed.id}.json`)).json()
  assert.equal(review.katana.asOf, upload.katana.asOf)

  const repeat = await h.command('import.preview', upload)
  assert.equal(repeat.counts.products, 0)
  assert.ok(repeat.skipped.some(r => r.sourceId === 'BOARD-WAL-S' && /already moved in/.test(r.reason)))
  await h.command('import.commit', { importId: repeat.id, version: repeat.version, acceptRejected: repeat.rejected.length }, { error: 'NO_CHANGES' })
  assert.equal((await h.state()).items.length, 13)

  await h.command('import.undo', { importId: committed.id, version: committed.version, reason: 'Rehearsal finished' })
  assert.deepEqual((await h.state()).items.map(i => i.id), [native.id])
})

test('MOVE-001 Katana imports are isolated by company installation and refuse stale previews', async t => {
  const first = await installation()
  t.after(() => first.close())
  const second = await installation()
  t.after(() => second.close())
  const single = { ...upload, files: [{ name, content: 'Variant code,Name,In stock\r\nTOTE,Atelier tote,12\r\n' }], katana: { defaultUnit: 'pcs', defaultKind: 'make' } }
  const preview = await first.command('import.preview', single)
  const stale = await first.command('import.preview', single)
  const committed = await first.command('import.commit', { importId: preview.id, version: preview.version })
  await first.command('import.commit', { importId: stale.id, version: stale.version }, { error: 'STALE' })
  assert.equal((await first.state()).items[0].kind, 'make')
  assert.equal((await second.state()).items.length, 0)
  await second.command('import.commit', { importId: committed.id, version: committed.version }, { error: 'NOT_FOUND' })
  assert.equal((await first.request(`/api/larder/imports/${committed.id}.json`, { as: second.owner() })).status, 401)
  const otherCompanyFile = await second.request(`/api/larder/imports/${committed.id}.csv`)
  assert.equal((await otherCompanyFile.json()).error.code, 'NOT_FOUND')

  const theirPreview = await second.command('import.preview', { ...single, files: [{ name, content: single.files[0].content.replace('Atelier tote', 'Other workshop tote') }] })
  await second.command('import.commit', { importId: theirPreview.id, version: theirPreview.version })
  assert.deepEqual((await second.state()).items.map(i => [i.name, i.baseUnit]), [['Other workshop tote', 'pcs']])
  assert.deepEqual((await first.state()).items.map(i => i.name), ['Atelier tote'])

  await first.command('import.preview', { ...single, files: [{ name, content: 'id,name\nx,y' }] }, { error: 'KIT_SHAPE' })
  await first.command('import.preview', { ...single, files: [{ name, content: 'Variant code,Name,In stock\nTOTE,"Unclosed' }] }, { error: 'CSV' })
  await first.command('import.preview', { ...single, katana: { asOf: '2026-02-30' } }, { error: 'INPUT' })
})

test('MOVE-001 Katana documented headers map units and keep the original CSV within move-in authority', async t => {
  const h = await installation()
  t.after(() => h.close())
  const agent = await h.person('katana-export-agent@example.test', 'agent')
  const manager = await h.person('katana-export-manager@example.test', 'manager')
  const viewer = await h.person('katana-export-viewer@example.test', 'viewer')
  const exportName = 'inventory-list-export.csv'
  // The public export example supplies the headers. The fixture rows are synthetic.
  const source = await readFile(new URL(`../../fixtures/katana/${exportName}`, import.meta.url), 'utf8')
  const csv = '\uFEFF' + source.replaceAll('\n', '\r\n')
  const payload = { kit: 'katana', label: 'Katana inventory', files: [{ name: exportName, content: csv }] }
  const preview = await agent.run('import.preview', payload)
  assert.equal(preview.currency, null)
  assert.deepEqual(preview.rejected, [])
  assert.deepEqual(preview.items.map(i => [i.sku, i.baseUnit]), [['BOARD-S', 'pcs'], ['00017', 'kg']])
  assert.deepEqual(preview.unsupported, [{ file: exportName, columns: ['Default supplier', 'Average cost', 'Value in stock', 'In stock'] }])
  assert.equal(preview.files[0].content, undefined)
  assert.deepEqual((await h.state()).items, [])

  const download = `/api/larder/imports/${preview.id}.csv`
  const review = `/api/larder/imports/${preview.id}.json`
  for (const member of [agent, viewer]) assert.equal((await h.request(download, { as: member.cookie })).status, 403)
  assert.equal((await h.request(review, { as: viewer.cookie })).status, 403)
  assert.equal((await h.state(viewer.cookie)).imports.length, 0)
  const original = await h.request(download, { as: manager.cookie })
  assert.equal(original.status, 200)
  assert.equal(original.headers.get('content-disposition'), 'attachment; filename="inventory-list-export.csv"')
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), Buffer.from(csv))

  let cutover = await h.command('cutover.plan', { label: 'Rehearsal', importIds: [preview.id] })
  cutover = await h.command('cutover.rehearse', { cutoverId: cutover.id, version: cutover.version })
  assert.equal(cutover.rehearsals[0].results[0].differenceUsd, null)
  const committed = await manager.run('import.commit', { importId: preview.id, version: preview.version })
  assert.deepEqual((await h.state()).items.map(i => [i.sku, i.baseUnit, i.standardCost]).sort(), [['00017', 'kg', '0'], ['BOARD-S', 'pcs', '0']])
  assert.deepEqual((await h.state()).movements, [])

  const location = await h.command('location.save', { name: 'Workshop' })
  await h.command('member.scope', { operatorId: manager.id, locations: [location.id], reason: 'Workshop access only' })
  assert.equal((await h.request(download, { as: manager.cookie })).status, 403)
  assert.equal((await h.state(manager.cookie)).imports.length, 0)
  await manager.run('cutover.rehearse', { cutoverId: cutover.id, version: cutover.version }, { error: 'FORBIDDEN' })
  await manager.run('import.undo', { importId: committed.id, version: committed.version, reason: 'Rehearsal finished' }, { error: 'FORBIDDEN' })

  const archive = await (await h.request('/api/larder/archive')).json()
  const restored = await installation()
  t.after(() => restored.close())
  assert.equal((await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })).status, 200)
  const restoredReview = (await restored.state()).imports.find(batch => batch.id === committed.id)
  assert.equal(restoredReview.status, 'restored')
  assert.deepEqual(restoredReview.items, preview.items)
  assert.deepEqual(Buffer.from(await (await restored.request(download)).arrayBuffer()), Buffer.from(csv))
  await restored.command('import.undo', { importId: committed.id, version: committed.version, reason: 'Restored history' }, { error: 'STATE' })
})
