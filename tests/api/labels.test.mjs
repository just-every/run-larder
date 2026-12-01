import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readTraveler, readZebra } from '../print-proof.mjs'
import { installation } from './harness.mjs'

test('FLOOR-009 issued Zebra labels and pinned PDF travelers reprint with attribution and scan within scope without posting stock', async t => {
  const h = await installation()
  t.after(() => h.close())
  const warehouse = await h.person('label-warehouse@example.test', 'warehouse')
  const station = await h.person('label-station@example.test', 'warehouse')
  const operator = await h.person('traveler-operator@example.test', 'operator')
  const agent = await h.person('label-agent@example.test', 'agent')
  const rack = await h.command('location.save', { name: 'Raw stock rack' })
  const other = await h.command('location.save', { name: 'Other station rack' })
  await h.command('member.scope', { operatorId: station.id, locations: [other.id], reason: 'Station assignment' })
  const raw = await h.command('item.save', { sku: 'LABEL-RAW', name: 'Alloy blank', kind: 'buy', baseUnit: 'each', tracking: 'batch' })
  const sameCode = await h.command('item.save', { sku: 'OTHER-RAW', name: 'Other blank', kind: 'buy', baseUnit: 'each', tracking: 'batch' })
  const made = await h.command('item.save', { sku: 'LABEL-MADE', name: 'Bracket', kind: 'make', baseUnit: 'each' })
  const date = new Date().toISOString().slice(0, 10)
  const lotCode = 'Heat #1 ^XZ'
  const opening = await h.command('opening.record', {
    locationId: rack.id, countedOn: date, valuationBasis: 'supplier-invoice', countedBy: 'Fixture counter',
    evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Opening stock counted').toString('base64') },
    lines: [raw, sameCode].map(item => ({ itemId: item.id, quantity: '5', unitCost: '1', lot: lotCode })),
  })
  const lot = (await h.state()).lots.find(l => l.id === opening.lines[0].lotId)
  const revise = name => h.command('bom.revise', {
    itemId: made.id, components: [{ itemId: raw.id, quantity: '1' }],
    routing: [{ name, workCentre: 'Mill 1', minutes: 3 }],
  })
  await revise('Mill the bracket')
  const draft = await h.command('wo.draft', { itemId: made.id, quantity: '1', requiredBy: date, reason: 'Traveler fixture' })
  const lotArgs = { kind: 'lot', documentId: lot.id, version: lot.version }
  const travelerArgs = { kind: 'traveler', documentId: draft.id, version: draft.version }
  await operator.run('print.document', travelerArgs, { error: 'INPUT' })
  const work = await h.command('wo.release', { workOrderId: draft.id, version: draft.version })
  travelerArgs.version = work.version
  await revise('Different future routing')
  const before = await h.state()

  await agent.run('print.document', lotArgs, { error: 'FORBIDDEN' })
  await warehouse.run('print.document', travelerArgs, { error: 'FORBIDDEN' })
  await station.run('print.document', lotArgs, { error: 'FORBIDDEN' })
  const lotRun = await warehouse.run('print.document', lotArgs)
  const travelerRun = await operator.run('print.document', travelerArgs)
  assert.equal(lotRun.reprint, false)
  assert.equal(travelerRun.reprint, false)

  const path = run => '/api/larder/attachments/' + run.attachmentId
  const label = await h.request(path(lotRun), { as: warehouse.cookie })
  assert.equal(label.status, 200)
  assert.equal(label.headers.get('content-type'), 'application/vnd.zebra-zpl')
  assert.match(label.headers.get('content-disposition'), /\.zpl"$/)
  const zpl = await label.text()
  assert.equal(zpl.match(/\^XZ/g).length, 1, 'ZPL control characters in lot data remain text')
  const code = readZebra(zpl)
  assert.equal((await h.request(path(lotRun), { as: station.cookie })).status, 403)
  const pdf = await h.request(path(travelerRun), { as: operator.cookie })
  assert.equal(pdf.status, 200)
  assert.equal(pdf.headers.get('content-type'), 'application/pdf')
  assert.match(pdf.headers.get('content-disposition'), /\.pdf"$/)
  const traveler = await readTraveler(new Uint8Array(await pdf.arrayBuffer()))
  assert.ok(traveler.includes(work.reference))
  assert.ok(traveler.includes('Pinned BOM revision 1'))
  assert.ok(traveler.includes('Mill the bracket'))
  assert.ok(!traveler.includes('Different future routing'))

  const scan = (who, options = {}) => h.request('/api/larder/scan?' + new URLSearchParams({ code, ...options }), { as: who })
  assert.equal((await scan('')).status, 401)
  assert.equal((await scan(station.cookie)).status, 403)
  await h.command('member.scope', { operatorId: station.id, locations: [rack.id], reason: 'Station moved to raw stock' })
  const scanned = await scan(station.cookie, { code: `]Q3${code}\r\n`, use: 'issue', id: work.id })
  assert.equal(scanned.status, 200)
  const found = await scanned.json()
  assert.deepEqual([found.kind, found.item.id, found.lot.id, found.lineId], ['lot', raw.id, lot.id, work.components[0].id])
  const jobCode = `LARDER-JOB:${work.id}`
  const scannedJob = await scan(operator.cookie, { code: jobCode })
  assert.equal(scannedJob.status, 200)
  assert.deepEqual((await scannedJob.json()).document, { id: work.id, reference: work.reference, status: 'released' })
  assert.equal((await scan(operator.cookie, { code: jobCode, use: 'output', id: lot.id })).status, 409)

  await warehouse.run('print.document', lotArgs, { error: 'INPUT' })
  await operator.run('print.document', travelerArgs, { error: 'INPUT' })
  const lotCopyArgs = { ...lotArgs, reason: 'Original label tore' }
  const retry = { commandId: 'floor-009-label-copy' }
  const [lotCopy, concurrentRetry] = await Promise.all([
    warehouse.run('print.document', lotCopyArgs, retry),
    warehouse.run('print.document', lotCopyArgs, retry),
  ])
  assert.deepEqual(concurrentRetry, lotCopy)
  assert.deepEqual(await warehouse.run('print.document', lotCopyArgs, retry), lotCopy)
  const jobCopy = await operator.run('print.document', { ...travelerArgs, reason: 'Extra copy for the mill station' })
  assert.equal(jobCopy.reprint, true)
  assert.equal(lotCopy.reprint, true)
  assert.equal(await (await h.request(path(lotCopy), { as: warehouse.cookie })).text(), zpl)
  await h.restart()
  for (const [run, actor, reason] of [[lotCopy, warehouse, 'Original label tore'], [jobCopy, operator, 'Extra copy for the mill station']]) {
    const audit = await (await h.request('/api/larder/audit?type=print.document&ref=' + run.documentId)).json()
    assert.equal(audit.total, 2)
    const entry = audit.entries.find(e => e.subjectId === run.id)
    assert.deepEqual([entry.actorId, entry.actorRole, entry.reason, entry.after.reprint], [actor.id, actor === warehouse ? 'warehouse' : 'operator', reason, true])
  }
  const after = await h.state()
  for (const key of ['movements', 'reservations', 'positions', 'shipments']) assert.deepEqual(after[key], before[key], key)

  const destination = await installation()
  t.after(() => destination.close())
  assert.equal((await destination.request(path(lotCopy))).status, 404)
  const foreignScan = await destination.request('/api/larder/scan?' + new URLSearchParams({ code }))
  assert.equal(foreignScan.status, 409)
  assert.equal((await foreignScan.json()).error.code, 'SCAN_UNKNOWN')
  const archive = async instance => {
    const response = await instance.request('/api/larder/archive')
    assert.equal(response.status, 200)
    const { exportedAt, ...content } = await response.json()
    return content
  }
  const exported = await archive(h)
  const restored = await destination.request('/api/larder/archive/restore', { method: 'POST', body: exported })
  assert.equal(restored.status, 200, await restored.text())
  const readback = await archive(destination)
  for (const key of ['attachments', 'printAudit', 'printAuditErasures', 'movements', 'reservations', 'reconciliation'])
    assert.deepEqual(readback[key], exported[key], key)
  assert.deepEqual(readback.records.printRuns, exported.records.printRuns)
  const retained = await (await destination.request('/api/larder/audit?type=print.document&ref=' + lot.id)).json()
  assert.equal(retained.entries.find(e => e.subjectId === lotCopy.id).reason, 'Original label tore')
  assert.equal((await destination.request(path(lotCopy))).status, 403, 'Restored identity is historical evidence, not live download authority')
  assert.equal((await destination.request('/api/larder/scan?' + new URLSearchParams({ code }))).status, 200)

  // Local stock can still be visible after a transfer. A portable print or
  // encoded identity cannot expose the lot to someone with only partial reach.
  await h.command('transfer.create', { itemId: raw.id, lotId: lot.id, fromLocationId: rack.id, toLocationId: other.id, quantity: '1', reason: 'Move stock to another station' })
  const restricted = await h.state(station.cookie)
  assert.ok(restricted.lots.some(l => l.id === lot.id))
  assert.equal(Object.hasOwn(restricted.printDocuments.lot, lot.id), false)
  await station.run('print.document', lotArgs, { error: 'FORBIDDEN' })
  assert.equal((await scan(station.cookie)).status, 403)
  await h.command('member.scope', { operatorId: warehouse.id, locations: [rack.id], reason: 'Raw stock station only' })
  assert.equal((await h.request(path(lotCopy), { as: warehouse.cookie })).status, 403)
  await warehouse.run('print.document', lotCopyArgs, { ...retry, error: 'FORBIDDEN' })
  await h.command('member.scope', { operatorId: warehouse.id, locations: [other.id], reason: 'Moved off the raw stock station' })
  assert.equal((await h.request(path(lotCopy), { as: warehouse.cookie })).status, 403)
  await warehouse.run('print.document', lotCopyArgs, { ...retry, error: 'FORBIDDEN' })

  const beforeIssue = (await h.state()).movements
  await station.run('wo.issue', { workOrderId: work.id, lines: [{ itemId: found.item.id, lotId: found.lot.id, locationId: rack.id, quantity: '1' }] })
  const posted = (await h.state()).movements.slice(beforeIssue.length)
  assert.deepEqual(posted.map(m => [m.kind, m.lotId, m.quantity]), [['issue', lot.id, '-1']])
})
