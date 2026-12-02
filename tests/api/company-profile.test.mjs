import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { installation } from './harness.mjs'

const firstRun = (async () => {
  const { outputFiles } = await build({
    stdin: { contents: `
      export { withFirstRun } from '@runeditrun/rer/modules/first-run'
      export { applyCompanyProfile } from './src/company-profile.server'
      export { companyHome } from './src/company-home'
    `, resolveDir: process.cwd() },
    bundle: true, write: false, format: 'esm', target: 'node22',
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
})()

test('branding alone leaves first-run confirmation and later quote setup available', async t => {
  const { withFirstRun, applyCompanyProfile } = await firstRun
  const app = await installation()
  t.after(() => app.close())
  const request = new Request(app.origin)
  const run = content => withFirstRun({ fetch: () => new Response('ready') }, { content, apply: applyCompanyProfile })
    .fetch(request, { DB: app.db })
  await run({ name: 'Juniper Jig Works', locale: 'en-US', currency: 'USD', timeZone: 'America/New_York' })
  assert.equal((await app.state()).companyProfile, null)
  assert.equal((await app.request('/setup')).status, 200)
  await run({ name: 'Juniper Jig Works', email: 'orders@example.test', offers: [{ name: 'Assembly jig' }] })
  assert.equal((await app.state()).companyProfile.email, 'orders@example.test')
  assert.equal((await app.request('/setup')).headers.get('location'), '/app')
})

test('company setup publishes only the quote profile, opens the workspace and preserves the first write', async t => {
  const { withFirstRun, applyCompanyProfile, companyHome } = await firstRun
  const app = await installation()
  t.after(() => app.close())

  const content = {
    name: 'Juniper Jig Works', about: 'Jigs for <oak> and maple.',
    email: 'orders@example.test', phone: '+1 (212) 555-0123 ext. 24', website: 'https://workshop.example.test',
    address: 'Private address', people: [{ name: 'Private employee' }],
    offers: [{ name: 'Assembly jig', description: 'Bench fixture', sku: 'PRIVATE-SKU', price: 85 }],
    hours: { mon: ['09:00-16:00'], sun: [] }, timeZone: 'America/New_York',
  }
  const worker = { fetch: () => new Response('ready') }
  const wrapped = data => withFirstRun(worker, { content: data, apply: applyCompanyProfile })
  const request = new Request(app.origin)
  const profileRow = () => app.db.prepare('SELECT * FROM larder_company_profile').first()
  const run = (data, flags) => wrapped(data).fetch(request, { DB: app.db, ...flags })

  assert.equal((await app.request('/setup')).status, 200)
  await run(content, { RER_DEMO: '1' })
  assert.equal(await profileRow(), null)

  await Promise.all([run(content), run(content)])
  const original = await profileRow()
  assert.equal(original.source, 'rer setup')
  assert.equal(new Date(original.applied_at).toISOString(), original.applied_at)
  await app.restart()
  await run({ ...content, name: 'New setup answer' })
  assert.deepEqual(await profileRow(), original)

  const setup = await app.request('/setup')
  assert.equal(setup.headers.get('location'), '/app')
  assert.equal((await app.request('/setup', { as: '' })).headers.get('location'), '/signin?returnTo=%2Fsetup')
  assert.equal(await app.db.prepare('SELECT * FROM oa_first_run').first(), null)
  assert.equal((await app.request('/api/larder/state', { as: '' })).status, 401)
  const state = await app.state()
  assert.equal(state.version, 0)
  assert.deepEqual(state.commands, [])
  assert.deepEqual(state.companyProfile.offers, [{ name: 'Assembly jig', description: 'Bench fixture' }])
  assert.equal(app.outboundCount(), 0)

  const page = await companyHome(request, state.companyProfile, false)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /Jigs for &lt;oak&gt; and maple/)
  assert.match(html, /mailto:orders@example\.test\?subject=Quote%20enquiry/)
  assert.match(html, /href="tel:\+12125550123;ext=24"/)
  assert.match(html, /<dt>Monday<\/dt><dd>09:00-16:00<\/dd>/)
  assert.match(html, /<dt>Sunday<\/dt><dd>Closed<\/dd>/)
  assert.doesNotMatch(html, /Private address|Private employee|PRIVATE-SKU/)
})
