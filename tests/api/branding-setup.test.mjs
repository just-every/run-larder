import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { command, freePort, freshCopy } from '../browser/runtime.mjs'

test('fresh setup keeps double quotes in the installed company name', async t => {
  const root = await mkdtemp(join(tmpdir(), 'larder-quoted-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const checkout = join(root, 'installation')
  await freshCopy(process.cwd(), checkout)
  const name = 'North "Bay" Workshop'
  await mkdir(join(checkout, '.rer'), { recursive: true })
  const answers = '.rer/branding-answers.json'
  await writeFile(join(checkout, answers), JSON.stringify({ APP_NAME: name, MAIL_PROVIDER: 'development' }), { mode: 0o600 })
  await command(join(checkout, 'node_modules/.bin/rer'), ['setup', '--owner-email', 'owner@example.test', '--answers', answers, '--non-interactive', '--port', String(await freePort())], checkout)
  const branding = JSON.parse(await readFile(join(checkout, 'src/branding.json'), 'utf8'))
  assert.equal(branding.name, name)
})
