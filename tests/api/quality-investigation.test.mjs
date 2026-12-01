import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { installation } from './harness.mjs'
import { failedIngredient } from './quality-investigation-fixture.mjs'

const path = id => `/api/larder/quality/inspections/${id}/investigation`

test('AGENT-008 a failed ingredient investigation cites both affected shipments and leaves stock and shipments unchanged', async t => {
  const h = await installation(); t.after(() => h.close())
  const f = await failedIngredient(h.command, h.state)
  const quality = await h.person('quality@example.test', 'quality')
  const scoped = await h.person('ingredient-quality@example.test', 'quality')
  const viewer = await h.person('viewer@example.test', 'viewer')
  await h.command('member.scope', { operatorId: scoped.id, locations: [f.inputBin.id], reason: 'Incoming quality only' })
  const before = await h.invariant()
  const response = await h.request(path(f.failed.id), { as: quality.cookie })
  assert.equal(response.status, 200)
  const draft = await response.json()
  assert.equal(draft.status, 'draft')
  assert.equal(draft.asOfVersion, before.version)
  assert.equal(draft.inspection.id, f.failed.id)
  assert.deepEqual(draft.inspection.measurements[0], { name: 'Moisture', unit: '%', target: '4', lower: '3', upper: '5',
    samples: ['7', '4'], mean: '5.5', outside: 1, passed: false })
  assert.equal(draft.inspection.evidence[0].id, f.failed.evidence[0].id)
  assert.deepEqual(draft.recurringDefects.map(x => x.inspectionId), [f.prior.id])
  assert.equal(draft.recurringDefects[0].evidence[0].name, 'earlier-samples.txt')
  assert.deepEqual(draft.lots.map(x => x.id).sort(), [f.sourceId, f.affected.id].sort())
  assert.deepEqual(draft.shipments.map(s => [s.id, s.reference, s.customerName]).sort(),
    f.shipments.map((sh, i) => [sh.id, sh.reference, f.customers[i].name]).sort())
  assert.ok(draft.genealogy.some(x => x.kind === 'component consumed' && x.lotId === f.sourceId))
  assert.ok(draft.genealogy.some(x => x.kind === 'output' && x.lotId === f.affected.id))
  assert.ok(draft.shipments.every(sh => sh.lines.length === 1 && sh.lines[0].lotId === f.affected.id
    && sh.lines[0].quantity === '1' && sh.lines[0].certificatesAtShipment[0].id === f.shipmentCertificate.id
    && sh.lines[0].certificatesAtShipment[0].status === 'approved'))
  assert.deepEqual(draft.certificates.map(c => [c.id, c.status]).sort(), [[f.certificate.id, 'approved'], [f.shipmentCertificate.id, 'revoked']].sort())
  for (const value of [f.unrelatedId, f.unrelatedCode, f.unrelated.id, f.unrelatedShipment.id, f.unrelatedInspection.id, f.unrelatedCertificate.id, f.customers[2].name]) {
    assert.ok(!JSON.stringify(draft).includes(value), `Unrelated record leaked: ${value}`)
  }
  const refused = await h.request(path(f.failed.id), { as: scoped.cookie })
  assert.equal(refused.status, 403)
  assert.ok(!(await refused.text()).includes(f.customers[0].name))
  assert.equal((await h.request(path(f.failed.id), { as: viewer.cookie })).status, 403)
  assert.equal((await h.request(path(f.failed.id), { as: '' })).status, 401)
  assert.equal((await (await h.request(path(f.passing.id), { as: quality.cookie })).json()).error.code, 'INPUT')
  assert.deepEqual(await h.invariant(), before)

  const separate = await installation(); t.after(() => separate.close())
  assert.equal((await separate.request(path(f.failed.id), { as: quality.cookie })).status, 401)
  assert.equal((await (await separate.request(path(f.failed.id))).json()).error.code, 'NOT_FOUND')
  const archive = await (await h.request('/api/larder/archive')).json()
  const restored = await separate.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restored.status, 200, await restored.text())
  assert.deepEqual(await (await separate.request(path(f.failed.id))).json(), { ...draft, asOfVersion: (await separate.state()).version })
  const file = draft.inspection.evidence[0]
  assert.equal(await (await separate.request(`/api/larder/attachments/${file.id}`)).text(), 'failed-samples.txt')
})

test('AGENT-008 partially backfilled work keeps unrelated exact batches out of a legacy investigation', async t => {
  const source = await installation(); t.after(() => source.close())
  const f = await failedIngredient(source.command, source.state)
  const archive = await (await source.request('/api/larder/archive')).json()
  const work = archive.records.workOrders.find(w => w.id === f.affected.documentId)
  const historical = work.outputs.find(batch => batch.lotId === f.affected.id)
  delete historical.allocations
  delete work.traceAllocationVersion
  const { exportedAt, checksum, ledger, ...content } = archive
  const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v
  archive.checksum = createHash('sha256').update(JSON.stringify(canonical(content))).digest('hex')

  const restored = await installation(); t.after(() => restored.close())
  const restore = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restore.status, 200, await restore.text())
  const result = await restored.request(path(f.failed.id))
  assert.equal(result.status, 200)
  const draft = await result.json()
  assert.deepEqual(draft.lots.map(lot => lot.id).sort(), [f.sourceId, f.affected.id].sort())
  assert.deepEqual(draft.shipments.map(shipment => shipment.id).sort(), f.shipments.map(shipment => shipment.id).sort())
  assert.ok(draft.genealogy.some(link => link.kind === 'output' && link.allocationBasis === 'job'))
})
