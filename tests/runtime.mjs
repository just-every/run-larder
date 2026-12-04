import {queuedEntrypoint} from '@runeditrun/rer/queued-entry';
const queued=await queuedEntrypoint(import.meta.url,'verify:runtime');if(queued!==null)process.exit(queued);
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'

const socket = createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))
// The installed homepage reads the claim state from D1: run the emitted Worker
// on its own migrated store, never the checkout's local data.
const persist = await mkdtemp(join(tmpdir(), 'foundation-runtime-'))
const origin = `http://127.0.0.1:${port}`
const wrangler = ['node_modules/wrangler/bin/wrangler.js']
const config = 'dist/server/wrangler.json'
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
let worker, branded

async function start(cwd, vars = {}) {
  worker = spawn(process.execPath, [...wrangler, 'dev', '--inspector-port', '0', '--local', '--persist-to', persist,
    '--ip', '127.0.0.1', '--config', config, '--port', String(port),
    ...Object.entries(vars).flatMap(([key, value]) => ['--var', `${key}:${value}`])], {
    cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  worker.stdout.on('data', chunk => { output += chunk })
  worker.stderr.on('data', chunk => { output += chunk })
  let ready = false
  for (let attempt = 0; attempt < 120; attempt++) {
    if (worker.exitCode !== null) throw new Error(output)
    try { ready = (await fetch(`${origin}/health`)).ok } catch {}
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(ready, output)
}

async function stop() {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    worker.kill('SIGTERM')
    await new Promise(resolve => worker.exitCode !== null ? resolve() : worker.once('exit', resolve))
  }
}

const privateAddress = 'Synthetic Ashgrove contact address'
const excluded = /Synthetic Ashgrove contact address|ASHGROVE-INTERNAL-001|ASHGROVE-PRIVATE-PERSON|812345\.67/
const seededOffer = { name: 'Custom milling', description: 'Made to drawing' }
const businessMailbox = 'workshop-quotes@example.test'
const publicHours = ['08:12-11:43']
const publicTimeZone = 'Europe/Andorra'
const replacementContact = {
  email: 'replacement@example.test', hours: { fri: ['16:17-18:19'] }, timeZone: 'Pacific/Chatham',
}
const replacementValues = [replacementContact.email, ...replacementContact.hours.fri, replacementContact.timeZone]

function build(cwd) {
  execFileSync(process.execPath, [join(cwd, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd, env })
}

async function writeFirstRun(cwd, content) {
  const path = join(cwd, 'src/first-run.json')
  const declaration = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ ...declaration, content }))
}

async function assertBundleProjection(cwd) {
  for (const target of ['client', 'server']) {
    const output = join(cwd, 'dist', target)
    for (const asset of (await readdir(output, { recursive: true })).filter(path => path.endsWith('.js'))) {
      const bytes = await readFile(join(output, asset), 'utf8')
      assert.doesNotMatch(bytes, excluded, asset)
      for (const value of replacementValues) {
        assert.ok(!bytes.includes(value), `${target}/${asset} embeds opted-out contact value ${value}`)
      }
      if (target === 'client') {
        for (const value of [businessMailbox, seededOffer.description, ...publicHours, publicTimeZone]) {
          assert.ok(!bytes.includes(value), `${target}/${asset} embeds profile value ${value}`)
        }
      }
    }
  }
}

async function brandedCheckout(name, content) {
  const root = process.cwd(), checkout = await mkdtemp(join(tmpdir(), 'larder-branding-'))
  try {
    await cp(root, checkout, { recursive: true, filter: source => {
      const top = relative(root, source).split(sep)[0]
      return !top.startsWith('.') && !['dist', 'node_modules', 'exports', 'delivery-artifact', 'rer-package'].includes(top)
    } })
    await symlink(join(root, 'node_modules'), join(checkout, 'node_modules'), 'dir')
    const path = join(checkout, 'src/branding.json')
    const current = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...current, name, contact: { address: privateAddress } }))
    await writeFirstRun(checkout, content)
    build(checkout)
    await assertBundleProjection(checkout)
    return checkout
  } catch (error) {
    await rm(checkout, { recursive: true, force: true })
    throw error
  }
}

try {
  execFileSync(process.execPath, [...wrangler, 'd1', 'migrations', 'apply', 'foundation', '--local', '--persist-to', persist, '--config', config], { stdio: 'pipe', env: { ...env, CI: '1' } })
  await start(process.cwd())
  const health = await (await fetch(`${origin}/health`)).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.ok, true)
  assert.deepEqual(Object.keys(health.deployment ?? {}).sort(), ['fingerprint', 'sourceSha', 'versionId'])
  const document = await fetch(origin)
  assert.equal(document.status, 200)
  const branding = JSON.parse(await readFile(new URL('../src/branding.json', import.meta.url)))
  const lobby = await document.text()
  assert.ok(lobby.includes(branding.name))
  assert.ok(lobby.includes('href="/installation-theme.css"'))
  const theme = await fetch(`${origin}/installation-theme.css`)
  assert.equal(theme.status, 200)
  assert.match(theme.headers.get('content-type'), /^text\/css/)
  assert.ok((await theme.text()).includes(`--rer-accent:${branding.primaryColor}`))
  const themeHead = await fetch(`${origin}/installation-theme.css`, { method: 'HEAD' })
  assert.equal(themeHead.status, 200)
  assert.equal(await themeHead.text(), '')
  for (const path of ['/missing', '/health/extra', '/api', '/api/missing']) {
    assert.equal((await fetch(`${origin}${path}`)).status, 404, path)
  }
  console.log('HTTP-001 passed against emitted local Worker: health, the installed homepage, HTTP and document 404s')

  // The branded build proves the signed-in shell uses the setup company name, not the seed name.
  await stop()
  const name = 'Ashgrove Precision Fabrication'
  const token = 'synthetic-branding-bootstrap-token-0123456789'
  const publicContent = {
    name, address: privateAddress, publishQuotePage: true, email: businessMailbox,
    hours: { mon: publicHours }, timeZone: publicTimeZone,
    people: [{ name: 'ASHGROVE-PRIVATE-PERSON' }],
    offers: [{ ...seededOffer, sku: 'ASHGROVE-INTERNAL-001', price: 812345.67 }],
  }
  branded = await brandedCheckout(name, publicContent)
  const bindings = {
    AUTH_ORIGIN: origin, AUTH_LOCAL: 'true', OWNER_EMAIL: 'owner@example.test',
    SESSION_SECRET: 'synthetic-branding-session-secret-0123456789',
    INSTALLATION_KEY: 'synthetic-branding-installation-key-0123456789',
    SETUP_TOKEN: token, MAIL_PROVIDER: 'none',
  }
  await start(branded, bindings)
  const quotePage = await fetch(origin)
  assert.equal(quotePage.status, 200)
  assert.equal(quotePage.headers.get('x-rer-document'), 'company-home')
  const quoteHtml = await quotePage.text()
  assert.match(quoteHtml, /Custom milling/)
  assert.match(quoteHtml, /href="mailto:workshop-quotes@example\.test\?subject=Quote%20enquiry"/)
  assert.ok(quoteHtml.includes(`<dt>Monday</dt><dd>${publicHours[0]}</dd>`))
  assert.ok(quoteHtml.includes(`<p>${publicTimeZone}</p>`))
  assert.match(quoteHtml, /href="\/signin\?returnTo=%2Fapp"/)
  assert.doesNotMatch(quoteHtml, excluded)
  assert.equal((await fetch(origin, { method: 'POST' })).status, 405)
  const quoteHead = await fetch(origin, { method: 'HEAD' })
  assert.equal(quoteHead.headers.get('x-rer-document'), 'company-home')
  assert.equal(await quoteHead.text(), '')
  assert.equal((await fetch(`${origin}/api/larder/state`)).status, 401)
  const signInHtml = await (await fetch(`${origin}/signin`)).text()
  assert.ok(signInHtml.includes(`<span data-rer-name>${name}</span>`))
  const bootstrap = await fetch(`${origin}/auth/bootstrap`, {
    method: 'POST', redirect: 'manual',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token, displayName: 'Ashgrove Owner' }),
  })
  assert.equal(bootstrap.status, 303)
  const cookie = (bootstrap.headers.get('set-cookie') ?? '').split(';')[0]
  assert.ok(cookie)
  const workspace = await fetch(`${origin}/setup`, { headers: { cookie }, redirect: 'manual' })
  assert.equal(workspace.status, 200)
  assert.match(await workspace.text(), /Finish setup/)
  const staffHome = await fetch(origin, { headers: { cookie } })
  assert.match(await staffHome.text(), /href="\/app"/)
  for (const path of ['/state', '/archive', '/v1/catalog']) {
    const pending = await fetch(origin + '/api/larder' + path, { headers: { cookie } })
    assert.equal(pending.status, 403)
    assert.equal(pending.headers.get('cache-control'), 'no-store')
    assert.equal((await pending.json()).error.code, 'SETUP_REQUIRED')
  }
  const beforeConfirmation = await fetch(origin + '/app', { headers: { cookie }, redirect: 'manual' })
  assert.equal(beforeConfirmation.headers.get('location'), '/setup')
  const readState = async () => {
    const response = await fetch(origin + '/api/larder/state', { headers: { cookie } })
    assert.equal(response.status, 200)
    return response.json()
  }
  const setup = await fetch(`${origin}/setup`, {
    method: 'POST', redirect: 'manual',
    headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ confirm: 'yes' }),
  })
  assert.equal(setup.status, 303)
  const state = await readState()
  assert.deepEqual(state.companyProfile, { name, about: '', offers: [seededOffer], publicPage: true })
  assert.deepEqual(state.commands, [])
  const app = await fetch(`${origin}/app`, { headers: { cookie }, redirect: 'manual' })
  assert.equal(app.status, 200)
  const appHtml = await app.text()
  const title = appHtml.match(/<title>([^<]+)<\/title>/)?.[1]
  const wordmark = appHtml.match(/class="wordmark"[^>]*>.*?<span data-rer-name(?:="[^"]*")?>([^<]+)<\/span>/)?.[1]
  const railLabel = appHtml.match(/<nav class="rail" aria-label="([^"]+)"/)?.[1]
  assert.deepEqual([title, wordmark, railLabel], [name, name, name])
  assert.equal(appHtml.includes('>Larder<'), false)
  const agents = await fetch(`${origin}/agents`, { headers: { cookie }, redirect: 'manual' })
  assert.equal(agents.status, 200)
  const agentsHtml = await agents.text()
  assert.ok(agentsHtml.includes(`<a href="/app">${name}</a>`))
  assert.equal(agentsHtml.includes('>Larder<'), false)

  const reload = async content => {
    await stop()
    await writeFirstRun(branded, content)
    build(branded)
    await assertBundleProjection(branded)
    await start(branded, bindings)
  }
  await reload({ name, about: 'Do not overwrite the existing profile' })
  assert.equal((await fetch(origin)).headers.get('x-rer-document'), 'company-home')
  assert.deepEqual((await readState()).companyProfile, state.companyProfile)

  await reload({ name, about: 'Do not overwrite the existing profile', publishQuotePage: false, ...replacementContact })
  const withdrawn = await fetch(origin)
  assert.equal(withdrawn.status, 200)
  assert.notEqual(withdrawn.headers.get('x-rer-document'), 'company-home')
  const lobbyHtml = await withdrawn.text()
  for (const value of [businessMailbox, seededOffer.name, ...publicHours, publicTimeZone, ...replacementValues]) {
    assert.ok(!lobbyHtml.includes(value), `Lobby exposes withdrawn profile value ${value}`)
  }
  const retained = { ...state.companyProfile, publicPage: false }
  assert.deepEqual((await readState()).companyProfile, retained)
  await reload(publicContent)
  assert.notEqual((await fetch(origin)).headers.get('x-rer-document'), 'company-home')
  assert.deepEqual((await readState()).companyProfile, retained)
  await stop()
  const [{ results: [{ profile }] }] = JSON.parse(execFileSync(process.execPath, [
    ...wrangler, 'd1', 'execute', 'foundation', '--local', '--persist-to', persist, '--config', config,
    '--command', 'SELECT profile FROM larder_company_profile WHERE singleton = 1', '--json',
  ], { encoding: 'utf8', env }))
  assert.deepEqual(JSON.parse(profile), {
    ...retained, email: businessMailbox, phone: '', website: '',
    hours: [{ day: 'mon', ranges: publicHours }], timeZone: publicTimeZone,
  })
  console.log('Company setup passed against emitted Workers: confirmation gate, bundle projection, publication consent for contact and hours, withdrawal and retained schedule on replay.')
} finally {
  await stop()
  if (branded) await rm(branded, { recursive: true, force: true })
  await rm(persist, { recursive: true, force: true })
  // wrangler dev keeps its scratch (.wrangler/tmp) beside the config it runs,
  // which here is the emitted Worker; the artifact producer refuses that folder
  // in dist/server, so leave the build output as rer build wrote it.
  await rm('dist/server/.wrangler', { recursive: true, force: true })
}
