import test from 'node:test'
import assert from 'node:assert/strict'
import { installation } from './harness.mjs'

test('LARDER-001 LARDER-020 contact categories survive archive restore into an independent installation', async t => {
  const bakery = await installation({ customizationPath: 'examples/kettle-and-crumb/customization.json' })
  t.after(() => bakery.close())
  const destination = await installation()
  t.after(() => destination.close())

  const details = { name: 'Harbour Lane Café', kind: 'customer', email: 'orders@example.test', terms: 'Net 30' }
  const saved = await bakery.command('party.save', { ...details, contactCategory: 'north-shore' })
  const updated = await bakery.command('party.save', { ...details, id: saved.id, version: saved.version })
  assert.equal(updated.contactCategory, 'north-shore')
  await bakery.command('party.save', { ...details, id: saved.id, version: saved.version, contactCategory: 'central' }, { error: 'STALE' })
  const viewer = await bakery.person('view@example.test', 'viewer')
  await viewer.run('party.save', { ...details, id: updated.id, version: updated.version, contactCategory: 'central' }, { error: 'FORBIDDEN' })
  assert.equal((await bakery.request('/api/larder/archive', { as: viewer.cookie })).status, 403)
  assert.deepEqual((await destination.state()).parties, [])
  assert.equal((await destination.request('/api/larder/state', { as: bakery.owner() })).status, 401)

  const archive = await (await bakery.request('/api/larder/archive')).json()
  assert.deepEqual(archive.records.parties, [updated])
  const csv = await (await bakery.request('/api/larder/archive.csv')).text()
  const csvContact = `"records.parties","0","${JSON.stringify(updated).replaceAll('"', '""')}"`
  assert.ok(csv.split('\r\n').includes(csvContact))
  const restored = await destination.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restored.status, 200, await restored.text())
  assert.deepEqual((await destination.state()).parties, [updated])
  assert.deepEqual((await (await destination.request('/api/larder/archive')).json()).records.parties, [updated])

  const contact = { ...details, id: updated.id, version: updated.version }
  const kept = await destination.command('party.save', { ...contact, contactCategory: 'north-shore' })
  await destination.command('party.save', { ...contact, version: kept.version, contactCategory: 'unconfigured-run' }, { error: 'INPUT' })
  const cleared = await destination.command('party.save', { ...contact, version: kept.version, contactCategory: null })
  assert.equal(cleared.contactCategory, undefined)
  assert.equal((await bakery.state()).parties[0].contactCategory, 'north-shore')
})
