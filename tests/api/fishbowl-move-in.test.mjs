import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { journey } from './journey.mjs'
import { installation } from './harness.mjs'

const readParts = async () => {
  const content = await readFile('fixtures/fishbowl/Part.csv', 'utf8')
  // Exercise the same export with a BOM and CRLF, including inside a quoted value.
  return { name: 'Part.csv', content: '\uFEFF' + content.replaceAll('\n', '\r\n') }
}
const previewParts = (h, file, more = {}, opts) => h.command('import.preview', { kit: 'fishbowl', label: 'Fishbowl parts', files: [file], ...more }, opts)
const review = (batch, acceptRejected = batch.rejected.length) => ({ importId: batch.id, version: batch.version, acceptRejected })

const checkFishbowlPartCSVPreviewsCommitsCatalogueItems = ['MOVE-003 Fishbowl Part CSV previews and commits catalogue items in the signed-in installation', async t => {
  const a = await installation()
  t.after(() => a.close())
  const b = await installation()
  t.after(() => b.close())
  const file = await readParts()
  const manager = await a.person('manager@example.test', 'manager')
  const agent = await a.person('agent@example.test', 'agent')
  const viewer = await a.person('viewer@example.test', 'viewer')
  const input = { kit: 'fishbowl', label: 'Fishbowl parts', files: [file], sourceVersion: '2026.7' }
  const preview = await agent.run('import.preview', input, { commandId: 'fishbowl-preview' })
  assert.equal(preview.sourceVersion, input.sourceVersion)
  assert.ok(!Object.hasOwn(preview.files[0], 'content'))
  assert.ok(!Object.hasOwn((await a.state(viewer.cookie)).imports[0].files[0], 'content'))
  await viewer.run('import.preview', input, { error: 'FORBIDDEN' })
  assert.deepEqual(preview.counts, { parts: 8 })
  assert.equal(preview.files[0].rows, 16)
  assert.deepEqual(preview.skipped.map(r => r.sourceId), ['OLD-TRAY', 'SHOP-LAB'])
  assert.deepEqual(preview.rejected.map(r => [r.line, r.sourceId]), [[13, ''], [14, 'EMPTY-NAME'], [15, 'EMPTY-UOM'], [16, 'pad-010'], [17, 'DUAL-TRACK'], [18, 'SHORT']])
  for (const [i, reason] of [/PartNumber/, /PartDescription/, /UOM/, /repeats a SKU/, /both lot and serial/, /Expected 12 columns/].entries()) assert.match(preview.rejected[i].reason, reason)
  assert.deepEqual(preview.unsupported, [{ file: 'Part.csv', columns: ['PartDetails', 'POItemType', 'CF-Inspection Date'] }])
  assert.deepEqual(preview.plan.items.filter(p => ['00043', 'FIN-OIL', 'JIG-07'].includes(p.sku)), [
    { sku: '00043', name: 'Walnut blank, 12" wide', baseUnit: 'ea', kind: 'buy', barcode: '0012345678905', tracking: 'batch', sourceId: 'fishbowl:part:00043' },
    { sku: 'FIN-OIL', name: 'Huile de finition – café', baseUnit: 'l', kind: 'buy', barcode: '', tracking: 'none', sourceId: 'fishbowl:part:FIN-OIL' },
    { sku: 'JIG-07', name: 'Drill jig, façade', baseUnit: 'ea', kind: 'buy', barcode: '', tracking: 'serial', sourceId: 'fishbowl:part:JIG-07' },
  ])
  assert.deepEqual((await a.state()).items, [])
  assert.deepEqual((await (await b.request('/api/larder/state', { as: a.owner() })).json()).error.code, 'AUTH')
  assert.deepEqual((await b.state()).imports, [])
  await b.command('import.commit', review(preview), { error: 'NOT_FOUND' })
  await agent.run('import.commit', review(preview), { error: 'FORBIDDEN' })
  await manager.run('import.commit', review(preview, 0), { error: 'REVIEW_REJECTED' })

  const committed = await manager.run('import.commit', review(preview), { commandId: 'fishbowl-commit' })
  assert.deepEqual(await manager.run('import.commit', review(preview), { commandId: 'fishbowl-commit' }), committed)
  const state = await a.invariant()
  assert.deepEqual(state.items.map(p => [p.sku, p.name, p.baseUnit, p.kind, p.barcode, p.tracking, p.sourceId]).sort(),
    preview.plan.items.map(p => [p.sku, p.name, p.baseUnit, p.kind, p.barcode, p.tracking, p.sourceId]).sort())
  assert.ok(state.items.every(i => i.importId === committed.id))
  assert.deepEqual(state.movements, [])
  assert.deepEqual((await b.state()).items, [])
  const journal = await a.db.prepare('SELECT id, namespace, state FROM ik_jobs WHERE operation_key=?').bind('larder:' + committed.id).first()
  assert.deepEqual([journal.namespace, journal.state], ['fishbowl', 'completed'])
  const original = await a.db.prepare("SELECT name, sha256, size FROM ik_originals WHERE job_id=? AND kind='artifact'").bind(journal.id).first()
  assert.deepEqual(original, {
    name: file.name,
    sha256: createHash('sha256').update(file.content).digest('hex'),
    size: Buffer.byteLength(file.content),
  })
  const chunks = await a.db.prepare("SELECT bytes FROM ik_d1_original_chunks WHERE job_id=? AND kind='artifact' ORDER BY ordinal").bind(journal.id).all()
  assert.equal(Buffer.from(chunks.results.map(r => r.bytes).join(''), 'base64').toString('utf8'), file.content)
  const manifest = await (await a.request(`/api/larder/imports/${committed.id}.json`)).json()
  assert.equal(manifest.sourceVersion, input.sourceVersion)
  assert.deepEqual(manifest.files, preview.files)
  assert.equal((await (await b.request(`/api/larder/imports/${committed.id}.json`)).json()).error.code, 'NOT_FOUND')

  // A renamed item still owns its original Fishbowl identity.
  const item = state.items.find(i => i.sku === 'FIN-OIL')
  await a.command('item.save', { ...item, sku: 'FINISH-OIL' })
  const again = await previewParts(a, file)
  assert.deepEqual(again.counts, { parts: 0 })
  assert.deepEqual(again.skipped.filter(r => /already exists/.test(r.reason)).length, 8)
  await a.command('import.commit', review(again))
  assert.equal((await a.state()).items.length, 8)

  const other = await previewParts(b, file, { kind: 'make' })
  assert.equal(other.sourceVersion, null)
  assert.deepEqual(other.counts, { parts: 8 })
  assert.ok(other.plan.items.every(i => i.kind === 'make'))
  await b.command('import.commit', review(other))
  assert.ok((await b.state()).items.every(i => i.kind === 'make' && !state.items.some(r => r.id === i.id)))
  const archive = await (await a.request('/api/larder/archive')).json()
  const retained = archive.records.imports.find(i => i.id === committed.id)
  assert.equal(retained.files[0].content, file.content)
  assert.equal(retained.files[0].sha256, original.sha256)
  const restored = await installation()
  t.after(() => restored.close())
  const response = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(response.status, 200, await response.text())
  const restoredArchive = await (await restored.request('/api/larder/archive')).json()
  const restoredImport = restoredArchive.records.imports.find(i => i.id === retained.id)
  assert.deepEqual(restoredImport, { ...retained, status: 'restored' })
  assert.deepEqual((await previewParts(restored, file)).counts, { parts: 0 })
}]

const checkFishbowlPartCSVRefusesInvalidFilesStale = ['MOVE-003 Fishbowl Part CSV refuses invalid files and stale reviews and supports undo', async t => {
  const h = await installation()
  t.after(() => h.close())
  const file = await readParts()
  await previewParts(h, { ...file, content: 'PartNumber,PartDescription\n001,Part\n' }, {}, { error: 'KIT_SHAPE' })
  await previewParts(h, { ...file, content: file.content + '"unclosed' }, {}, { error: 'CSV' })
  const oversized = 'PartNumber,PartDescription,UOM,PartType,PartDetails\n' + Array.from({ length: 8000 }, (_, index) =>
    `S${index},Stock item ${index},ea,Inventory,${'shop notes '.repeat(8)}\n`).join('')
  assert.ok(Buffer.byteLength(oversized) < 1.5 * 1024 * 1024)
  const refusal = await previewParts(h, { ...file, content: oversized }, {}, { error: 'KIT_SIZE' })
  assert.match(refusal.error.message, /Split the CSV into smaller files/)
  assert.deepEqual((await h.state()).imports, [])
  assert.deepEqual((await h.state()).items, [])
  assert.equal((await h.db.prepare('SELECT count(*) AS count FROM ik_jobs').first()).count, 0)

  const preview = await previewParts(h, file)
  const existing = await h.command('item.save', { sku: '00043', name: 'Existing blank', baseUnit: 'each' })
  await h.command('import.commit', review(preview), { error: 'STALE' })
  assert.deepEqual((await h.state()).items.map(i => i.id), [existing.id])

  const fresh = await previewParts(h, file)
  assert.match(fresh.skipped.find(r => r.sourceId === '00043').reason, /already exists/)
  const manager = await h.person('fishbowl-undo-manager@example.test', 'manager')
  const committed = await manager.run('import.commit', review(fresh))
  const undone = await h.command('import.undo', { importId: committed.id, version: committed.version, reason: 'Re-export correct parts' })
  assert.equal(undone.status, 'undone')
  assert.deepEqual((await h.state()).items.map(i => i.id), [existing.id])
}]

const checkPreservesPrimaryTrackingFlagsConfigurationsCannotRepresent = ['MOVE-003 preserves primary tracking and flags configurations Larder cannot represent', async t => {
  const h = await installation()
  t.after(() => h.close())
  const file = { name: 'Parts.csv', content: [
    'PartNumber,PartDescription,UOM,PartType,PrimaryTracking,Tracks-Lot Number,Tracks-Serial Number,Tracks-Expiration Date,Next Value-Expiration Date',
    'LOT,Primary lot,ea,Inventory,Lot Number,,,,',
    'SER,Primary serial,ea,Inventory,Serial Number,,,,',
    'CLASH,Contradiction,ea,Inventory,Lot Number,false,,,',
    'DATE,Custom primary,ea,Inventory,Expiration Date,,,true,30',
    'LOT-DATE,Custom secondary,ea,Inventory,Lot Number,true,,true,30',
    ',,,,,,,,',
    '',
  ].join('\n') }
  const preview = await previewParts(h, file)
  assert.deepEqual(preview.plan.items.map(({ sku, tracking }) => [sku, tracking]), [['LOT', 'batch'], ['SER', 'serial']])
  assert.deepEqual(preview.rejected.map(({ line }) => line), [4, 5, 6, 7])
  for (const [index, reason] of [/conflicts/, /PrimaryTracking names/, /Tracks-Expiration Date is enabled/, /PartNumber/].entries()) {
    assert.match(preview.rejected[index].reason, reason)
  }
  assert.deepEqual(preview.unsupported[0].columns, ['Tracks-Expiration Date', 'Next Value-Expiration Date'])
  const plan = await h.command('cutover.plan', { label: 'Fishbowl rehearsal', importIds: [preview.id] })
  const first = await h.command('cutover.rehearse', { cutoverId: plan.id, version: plan.version })
  const second = await h.command('cutover.rehearse', { cutoverId: plan.id, version: first.version })
  assert.equal(second.rehearsals.at(-1).identical, true)
  assert.equal(second.rehearsals.at(-1).results[0].fingerprint, preview.fingerprint)
  assert.deepEqual((await h.state()).items, [])
  await h.command('import.commit', review(preview))
  assert.deepEqual((await h.state()).items.map(({ tracking }) => tracking).sort(), ['batch', 'serial'])
}]

journey("MOVE-003 Fishbowl catalogue mapping, custody and undo", [
  checkFishbowlPartCSVPreviewsCommitsCatalogueItems,
  checkFishbowlPartCSVRefusesInvalidFilesStale,
  checkPreservesPrimaryTrackingFlagsConfigurationsCannotRepresent,
])
