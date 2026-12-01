import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { installation } from './harness.mjs'

test('US-002 resale evidence follows confirmation and missing, expired or mismatched evidence leaves tax unresolved', async t => {
  const h = await installation({ now: '2026-10-01T12:00:00.000Z' })
  t.after(() => h.close())
  const sales = await h.person('resale-sales@example.test', 'sales')
  const warehouse = await h.person('resale-warehouse@example.test', 'warehouse')
  const customer = await h.command('party.save', { name: 'Tabletop Retail', kind: 'customer' })
  const otherCustomer = await h.command('party.save', { name: 'Other Retail', kind: 'customer' })
  const item = await h.command('item.save', { sku: 'RETAIL-TRAY', name: 'Retail tray', kind: 'buy', baseUnit: 'each', salePrice: '40' })
  const line = { itemId: item.id, quantity: '2' }
  const quote = (customerId = customer.id) => sales.run('so.quote', { customerId, promiseDate: '2026-10-02', lines: [line] })
  const args = order => ({ orderId: order.id, version: order.version })
  const readOrder = async order => {
    const state = await h.state(sales.cookie)
    return { ...state.salesOrders.find(o => o.id === order.id), salesTax: state.salesTax[order.id] }
  }
  const check = (order, evidenceStatus) => assert.deepEqual(order.salesTax, { status: 'unresolved', evidenceStatus })
  const bytes = 'Tabletop Retail — Ohio resale certificate'
  const evidence = { name: 'ohio-resale.txt', contentType: 'text/plain', base64: Buffer.from(bytes).toString('base64') }
  const certificate = { jurisdiction: 'oh', expiresOn: '2026-10-01', evidence }
  const outboundBefore = h.outboundCount()

  const matching = await quote()
  const payload = { ...args(matching), shipToJurisdiction: 'Oh', resaleCertificate: certificate }
  await warehouse.run('so.taxEvidence', payload, { error: 'FORBIDDEN' })
  await sales.run('so.taxEvidence', { ...payload, resaleCertificate: { ...certificate, expiresOn: '2027-02-30' } }, { error: 'INPUT' })
  await sales.run('so.taxEvidence', { ...payload, resaleCertificate: { ...certificate, evidence: { ...evidence, base64: 'A' } } }, { error: 'EVIDENCE' })
  assert.equal((await readOrder(matching)).version, matching.version)
  check(await readOrder(matching), 'missing-certificate')

  const commandId = randomUUID()
  const documented = await sales.run('so.taxEvidence', payload, { commandId })
  assert.deepEqual(await sales.run('so.taxEvidence', payload, { commandId }), documented)
  await sales.run('so.taxEvidence', payload, { error: 'STALE' })
  const onQuote = await readOrder(matching)
  check(onQuote, 'matching-certificate')
  assert.equal(onQuote.shipToJurisdiction, 'OH')
  assert.equal(onQuote.resaleCertificate.jurisdiction, 'OH')
  assert.equal(onQuote.resaleCertificate.expiresOn, certificate.expiresOn)
  assert.equal(onQuote.resaleCertificate.attachedBy, sales.id)
  const file = onQuote.resaleCertificate.evidence
  assert.equal(file.sha256, createHash('sha256').update(bytes).digest('hex'))

  const confirmed = await sales.run('so.confirm', { ...args(documented), reserve: false })
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.id, matching.id)
  assert.deepEqual(confirmed.resaleCertificate, onQuote.resaleCertificate)
  const detail = await h.request(`/api/larder/v1/resources/orders/${confirmed.id}`, { as: sales.cookie })
  assert.equal(detail.status, 200)
  const orderResource = await detail.json()
  assert.deepEqual(orderResource.data.resaleCertificate, onQuote.resaleCertificate)
  assert.deepEqual(orderResource.files, [{ ...file, href: `/api/larder/attachments/${file.id}` }])
  const downloaded = await h.request(orderResource.files[0].href, { as: sales.cookie })
  assert.equal(downloaded.status, 200)
  assert.equal(await downloaded.text(), bytes)
  assert.equal((await h.request(orderResource.files[0].href, { as: '' })).status, 401)
  const archive = await (await h.request('/api/larder/archive')).json()
  const archived = archive.records.salesOrders.find(order => order.id === confirmed.id)
  assert.deepEqual(archived.resaleCertificate, onQuote.resaleCertificate)
  const archivedFile = archive.attachments.find(a => a.id === file.id)
  assert.equal(Buffer.from(archivedFile.bytes, 'base64').toString(), bytes)
  const destination = await installation({ now: '2026-10-01T12:00:00.000Z' })
  t.after(() => destination.close())
  assert.equal((await destination.request(orderResource.files[0].href)).status, 404)
  assert.equal((await destination.request(`/api/larder/v1/resources/orders/${confirmed.id}`)).status, 404)
  assert.equal((await destination.request(orderResource.files[0].href, { as: sales.cookie })).status, 401)
  const restored = await destination.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restored.status, 200, await restored.text())
  const restoredState = await destination.state()
  assert.deepEqual(restoredState.salesOrders.find(o => o.id === confirmed.id), archived)
  check({ salesTax: restoredState.salesTax[confirmed.id] }, 'matching-certificate')
  const restoredFile = await destination.request(orderResource.files[0].href)
  assert.equal(restoredFile.status, 200)
  assert.equal(await restoredFile.text(), bytes)
  const restoredArchive = await (await destination.request('/api/larder/archive')).json()
  assert.deepEqual(restoredArchive.attachments.find(a => a.id === file.id), archivedFile)
  await sales.run('so.taxEvidence', { ...args(confirmed), shipToJurisdiction: 'PA' }, { error: 'STATE' })

  for (const [document, expected, customerId] of [
    [undefined, 'missing-certificate', otherCustomer.id],
    [{ ...certificate, expiresOn: '2026-09-30' }, 'expired-certificate', customer.id],
    [{ ...certificate, jurisdiction: 'PA' }, 'jurisdiction-mismatch', customer.id],
  ]) {
    const draft = await quote(customerId)
    const draftWithTaxEvidence = await sales.run('so.taxEvidence', { ...args(draft), shipToJurisdiction: 'OH', resaleCertificate: document })
    check(await readOrder(draft), expected)
    const order = await sales.run('so.confirm', { ...args(draftWithTaxEvidence), reserve: false })
    check(await readOrder(order), expected)
  }

  const moving = await quote()
  const withoutJurisdiction = await sales.run('so.taxEvidence', { ...args(moving), resaleCertificate: certificate })
  check(await readOrder(moving), 'missing-jurisdiction')
  const withJurisdiction = await sales.run('so.taxEvidence', { ...args(withoutJurisdiction), shipToJurisdiction: 'OH' })
  check(await readOrder(moving), 'matching-certificate')
  await sales.run('so.quote', { ...args(withJurisdiction), shippingAddress: 'Pittsburgh, PA', promiseDate: '2026-10-02', lines: [line] })
  const changedDestination = await readOrder(moving)
  check(changedDestination, 'missing-jurisdiction')
  assert.deepEqual(changedDestination.resaleCertificate, withoutJurisdiction.resaleCertificate)

  const reroutedQuote = await quote()
  const attached = await sales.run('so.taxEvidence', { ...args(reroutedQuote), shipToJurisdiction: 'OH', resaleCertificate: certificate })
  const reroutedOrder = await sales.run('so.confirm', { ...args(attached), reserve: false })
  const revision = (order, fields) => ({
    ...args(order),
    reason: 'Customer changed delivery destination.',
    customerApproval: { name: 'Tabletop Retail buyer', reference: 'Updated purchase order', approvedOn: '2026-10-01' },
    lines: [{ ...line, lineId: reroutedOrder.lines[0].id, unitPrice: '40', schedules: [{ quantity: '2', date: '2026-10-02' }] }],
    ...fields,
  })
  const preview = await sales.run('so.changePreview', revision(reroutedOrder, { shippingAddress: 'Pittsburgh, PA' }))
  assert.equal(preview.before.shipToJurisdiction, 'OH')
  assert.equal(preview.after.shipToJurisdiction, null)
  check(await readOrder(reroutedOrder), 'matching-certificate')
  await h.command('so.changeApprove', { previewId: preview.id, version: preview.version })
  const amended = await readOrder(reroutedOrder)
  check(amended, 'missing-jurisdiction')
  assert.deepEqual(amended.resaleCertificate, attached.resaleCertificate)

  await sales.run('so.changePreview', revision(amended, { shipToJurisdiction: 'XX' }), { error: 'INPUT' })
  const replacement = await sales.run('so.changePreview', revision(amended, { shipToJurisdiction: 'pa' }))
  assert.equal(replacement.after.shipToJurisdiction, 'PA')
  assert.equal(replacement.classification.facts.terms.after.shipToJurisdiction, 'PA')
  check(await readOrder(reroutedOrder), 'missing-jurisdiction')
  await sales.run('so.changeApprove', { previewId: replacement.id, version: replacement.version, shipToJurisdiction: 'OH' }, { error: 'INPUT' })
  await sales.run('so.changeApprove', { previewId: replacement.id, version: replacement.version })
  check(await readOrder(reroutedOrder), 'jurisdiction-mismatch')
  assert.deepEqual((await readOrder(reroutedOrder)).resaleCertificate, attached.resaleCertificate)

  await h.advanceClock('2026-10-02T00:00:00.000Z')
  const afterExpiry = await readOrder(confirmed)
  check(afterExpiry, 'expired-certificate')
  assert.equal(afterExpiry.version, confirmed.version)
  assert.deepEqual(afterExpiry.resaleCertificate, onQuote.resaleCertificate)
  assert.equal(h.outboundCount(), outboundBefore)
})
