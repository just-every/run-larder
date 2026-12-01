import { journey } from './journey.mjs'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { installation } from './harness.mjs'

const name = 'Inventory list 2026-11-30.csv'
const content = await readFile(new URL(`../../fixtures/katana/${name}`, import.meta.url), 'utf8')
const upload = { kit: 'katana', label: 'Katana catalogue', files: [{ name, content }], katana: { asOf: '2026-11-30' } }

const checkKatanaInventoryListPreviewsCommitsUndoesCatalogue = ['MOVE-001 Katana Inventory list previews, commits and undoes catalogue items with original file custody', async t => {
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
}]

const checkKatanaImportsAreIsolatedCompanyInstallationRefuse = ['MOVE-001 Katana imports are isolated by company installation and refuse stale previews', async t => {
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
}]

const checkKatanaDocumentedHeadersMapUnitsKeepOriginal = ['MOVE-001 Katana documented headers map units and keep the original CSV within move-in authority', async t => {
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
}]

journey("MOVE-001 Katana Inventory list mapping and custody", [
  checkKatanaInventoryListPreviewsCommitsUndoesCatalogue,
  checkKatanaImportsAreIsolatedCompanyInstallationRefuse,
  checkKatanaDocumentedHeadersMapUnitsKeepOriginal,
])

const names = ['products.csv', 'materials.csv', 'recipes.csv', 'batches.csv', 'sales-orders.csv']
const opening = { countedOn: '2026-10-01', valuationBasis: 'owner-estimate', countedBy: 'Olive' }

const checkKatanaCSVPreviewPreservesInventoryPublishesCent = ['MOVE-001 Katana CSV preview preserves inventory, publishes cent-matched lot stock and ships a migrated order without duplicate reimport', async t => {
  const h = await installation({ now: '2026-10-02T15:00:00.000Z' }); t.after(() => h.close())
  const files = await Promise.all(names.map(async name => ({ name, content: await readFile(`fixtures/katana/${name}`, 'utf8') })))
  const input = { kit: 'katana', label: 'Katana October move-in', files, opening }
  const agent = await h.person('katana-agent@example.test', 'agent')
  const preview = await agent.run('import.preview', input)
  assert.equal(preview.kit, 'katana')
  assert.deepEqual(preview.counts, { contacts: 1, products: 3, locations: 2, boms: 1, openingLines: 4, salesOrders: 1, purchaseOrders: 0 })
  assert.deepEqual(preview.rejected.map(r => [r.file, r.line, r.sourceId]), [['sales-orders.csv', 4, 'KSO-109']])
  assert.match(preview.rejected[0].reason, /UNKNOWN/)
  assert.deepEqual(preview.skipped.map(r => [r.file, r.line, r.reason]), [['sales-orders.csv', 5, 'The sales order contains rejected lines.']])
  const report = await (await h.request(`/api/larder/imports/${preview.id}.json`)).json()
  assert.equal(report.mappingVersion, 'katana-csv-1')
  assert.equal(report.files.length, files.length)
  assert.deepEqual(Object.fromEntries(report.files.map(f => [f.name, f.sha256])), Object.fromEntries(files.map(f => [f.name, createHash('sha256').update(f.content).digest('hex')])))
  assert.ok(report.files.every(f => !('content' in f)))
  const agentBatch = (await h.state(agent.cookie)).imports.find(b => b.id === preview.id)
  assert.deepEqual(agentBatch.files, report.files)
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
  const viewerState = await h.state(viewer.cookie)
  assert.deepEqual(viewerState.imports, [])
  assert.ok(!viewerState.followUpCases.some(c => c.kind === 'import'))
  await agent.run('import.commit', { ...commit, acceptRejected: 1 }, { error: 'FORBIDDEN' })
  const commandId = randomUUID()
  const batch = await h.command('import.commit', { ...commit, acceptRejected: 1 }, { commandId })
  assert.deepEqual(await h.command('import.commit', { ...commit, acceptRejected: 1 }, { commandId }), batch)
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
  assert.equal(order.sourceStatus, 'Partially delivered')
  assert.equal(order.status, 'confirmed')
  assert.deepEqual(order.lines.map(l => [l.quantity, l.katanaOrdered, l.katanaDelivered]), [['2', '3', '1'], ['1', '1', '0']])
  const studio = state.locations.find(l => l.name === 'Studio')
  const manager = await h.person('katana-manager@example.test', 'manager')
  const replayId = randomUUID()
  const replayInput = { ...input, files: files.filter(f => f.name === 'sales-orders.csv') }
  await manager.run('import.preview', replayInput, { commandId: replayId })
  await h.command('member.scope', { operatorId: manager.id, locations: [studio.id] })
  await manager.run('import.preview', input, { error: 'FORBIDDEN' })
  await manager.run('import.preview', replayInput, { commandId: replayId, error: 'FORBIDDEN' })
  await manager.run('cutover.compare', { cutoverId: compared.id, version: compared.version, day: '2026-10-02', source: { stockUnits: '0' } }, { error: 'FORBIDDEN' })
  const scoped = await h.state(manager.cookie)
  assert.deepEqual(scoped.imports, [])
  assert.deepEqual(scoped.cutovers, [])
  assert.ok(!scoped.followUpCases.some(c => c.kind === 'import'))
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
}]

const checkKatanaRecipeQuantitiesBindReviewedItemCard = ['MOVE-001 Katana recipe quantities bind the reviewed item-card units', async t => {
  const h = await installation(); t.after(() => h.close())
  const products = { name: 'products.csv', content: 'Variant code / SKU,Name,Unit of measure,Type\nK-A,First item,pc,Make\nK-B,Second item,m,Buy\n' }
  const recipes = { name: 'recipes.csv', content: 'Product variant code / SKU,Ingredient variant code / SKU,Quantity,Ingredient variant name,Recipe version\nK-A,K-B,1,Second item,R2\n' }
  const preview = (files) => h.command('import.preview', { kit: 'katana', label: 'Katana recipes', files })
  const commit = (b, opts) => h.command('import.commit', { importId: b.id, version: b.version, acceptRejected: b.rejected.length }, opts)

  await commit(await preview([products]))
  const reviewed = await preview([recipes])
  assert.equal(reviewed.counts.boms, 1)
  assert.deepEqual(reviewed.unsupported, [{ file: 'recipes.csv', columns: ['Ingredient variant name', 'Recipe version'] }])
  const ingredient = (await h.state()).items.find(i => i.sku === 'K-B')
  await h.command('item.save', { ...ingredient, baseUnit: 'cm' })
  await commit(reviewed, { error: 'STALE' })
  const recipesOnly = await preview([recipes])
  assert.equal(recipesOnly.counts.boms, 0)
  assert.match(recipesOnly.rejected[0].reason, /original Katana item card.*base unit/)
  const refreshed = await preview([products, recipes])
  assert.equal(refreshed.counts.boms, 0)
  assert.deepEqual(refreshed.rejected.map(r => [r.file, r.line]), [['products.csv', 3], ['recipes.csv', 2]])
  assert.match(refreshed.rejected[0].reason, /base unit in Larder/)
  assert.equal((await h.state()).boms.length, 0)
}]

const checkStagedKatanaFilesTheirOriginalsBelongSource = ['MOVE-001 staged Katana files and their originals belong to the source installation', async t => {
  const first = await installation(); t.after(() => first.close())
  const second = await installation(); t.after(() => second.close())
  const products = { name: 'products.csv', content: '\uFEFFVariant code / SKU,Name,Unit of measure\r\nK-A,Café blend,kg\r\nK-B,Tea blend,kg\r\n' }
  const batches = { name: 'batches.csv', content: 'Variant code / SKU,Location,Batch number,Quantity,Unit cost,Stock value\nK-A,Studio,BLEND-42,3,2.4,7.2\n' }
  const input = { kit: 'katana', label: 'Katana EUR opening', files: [products, batches], opening,
    currency: { code: 'EUR', rateToUsd: '1.25', recordedOn: '2026-10-01', source: 'Owner rate sheet' } }
  await first.command('import.preview', { ...input, opening: { ...opening, countedOn: '2026-02-30' } }, { error: 'INPUT' })
  const preview = await first.command('import.preview', input)
  assert.deepEqual([preview.valuation.source.total, preview.valuation.larder.totalUsd, preview.valuation.differenceUsd], ['7.2', '9.00', '0.00'])
  await first.command('import.commit', { importId: preview.id, version: preview.version })
  const state = await first.invariant()
  assert.equal(state.imports[0].files[0].content, products.content)
  const line = state.openings[0].lines[0]
  assert.deepEqual([line.unitCost, line.sourceCurrency, line.conversionRate, line.sourceUnitCost, line.sourceStockValue], ['3', 'EUR', '1.25', '2.4', '7.2'])
  const foreignReport = await second.request(`/api/larder/imports/${preview.id}.json`)
  assert.equal(foreignReport.ok, false)
  assert.equal((await foreignReport.json()).error.code, 'NOT_FOUND')
  await second.command('import.commit', { importId: preview.id, version: preview.version }, { error: 'NOT_FOUND' })
  const other = await second.invariant()
  for (const key of ['imports', 'items', 'openings', 'movements']) assert.deepEqual(other[key], [])

  const site = await first.command('site.save', { name: 'Workshop' })
  const bin = await first.command('location.save', { ...state.locations[0], siteId: site.id, binCode: 'A1', binSequence: 1 })
  const reserve = await first.command('location.save', { name: 'Reserve' })
  await first.command('bin.rule', { locationId: bin.id, sourceLocationId: reserve.id, itemId: state.items.find(i => i.sku === 'K-B').id,
    minimum: '0', target: '3', capacity: '5', reason: 'Review combined lot quantities' })
  const followOn = await first.command('import.preview', { ...input, files: [{ ...batches, content: batches.content.split('\n')[0] +
    '\nK-B,Studio,TEA-1,3,2.4,7.2\nK-B,Studio,TEA-2,3,2.4,7.2\n' }] })
  assert.equal(followOn.counts.openingLines, 1)
  assert.deepEqual(followOn.rejected.map(r => r.line), [3])
  assert.match(followOn.rejected[0].reason, /capacity/)
  await first.command('import.commit', { importId: followOn.id, version: followOn.version, acceptRejected: 1 })
}]

journey("MOVE-001 Katana production data, valuation and installation isolation", [
  checkKatanaCSVPreviewPreservesInventoryPublishesCent,
  checkKatanaRecipeQuantitiesBindReviewedItemCard,
  checkStagedKatanaFilesTheirOriginalsBelongSource,
])
