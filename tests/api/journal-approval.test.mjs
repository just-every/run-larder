import test from 'node:test'
import assert from 'node:assert/strict'
import { installation, workshop } from './harness.mjs'

const start = '2026-12-01T12:00:00.000Z'
const ledgerPolicy = { category: 'ledger', thresholdUsd: '100', signatures: 2, expiryMinutes: 10, reason: 'Two people review significant journal adjustments' }
const journalLines = (amount = '125.00') => [
  { account: '5100 Materials expense', side: 'debit', amountUsd: amount },
  { account: '1200 Inventory', side: 'credit', amountUsd: amount },
]

test('GOV-010 exact journal revisions need fresh signatures before the accountant CSV is released', async t => {
  const h = await installation({ now: start }); t.after(() => h.close())
  const { loc } = await workshop(h)
  const accounts = await h.person('jane-accounts@example.test', 'accounts')
  const reviewer = await h.person('lee-reviewer@example.test', 'manager')
  const principal = await h.person('pat-principal@example.test', 'manager')
  const deputy = await h.person('sam-deputy@example.test', 'buyer')
  const agent = await h.person('journal-agent@example.test', 'agent')
  const scoped = await h.person('scoped-accounts@example.test', 'accounts')
  await h.command('member.scope', { operatorId: scoped.id, locations: [loc.id], reason: 'One stock location' })
  const batch = await accounts.run('handoff.prepare', { note: 'Opening stock' })
  const original = await h.state()
  const source = { handoffId: batch.id, lineId: batch.lines[0].id, date: start.slice(0, 10), reason: 'Reclassify material from inventory' }
  const sign = (person, j, opts = {}, extra = {}) => person('handoff.journal.approve', { journalId: j.id, version: j.version, ...extra }, opts)
  const download = (j, as = accounts.cookie) => h.request(`/api/larder/handoffs/journals/${j.id}.csv`, { as })
  const blocked = async j => {
    const res = await download(j)
    assert.equal(res.status, 409)
    assert.equal((await res.json()).error.code, 'APPROVAL_REQUIRED')
  }
  const signatures = async j => (await h.state()).approvalSignatures.filter(s => s.subjectId === j.id)
  await accounts.run('approval.policy', ledgerPolicy, { error: 'FORBIDDEN' })
  await h.command('approval.policy', ledgerPolicy)
  await principal.run('approval.deputize', { deputyId: deputy.id, categories: ['ledger'], validUntil: '2026-12-02T12:00:00.000Z', reason: 'Cover the ledger review' })
  await accounts.run('handoff.journal.prepare', { ...source, lineId: crypto.randomUUID(), lines: journalLines() }, { error: 'NOT_FOUND' })
  const debitOnly = journalLines().slice(0, 1)
  await accounts.run('handoff.journal.prepare', { ...source, lines: debitOnly }, { error: 'UNBALANCED' })
  await accounts.run('handoff.journal.prepare', { ...source, lines: journalLines('125.001') }, { error: 'INPUT' })
  const draft = await accounts.run('handoff.journal.prepare', { ...source, lines: journalLines() })
  assert.deepEqual([draft.source.handoffId, draft.source.lineId, draft.totalUsd, draft.currency], [batch.id, batch.lines[0].id, '125.00', 'USD'])
  assert.equal((await h.request(`/api/larder/handoffs/${batch.id}.csv`, { as: accounts.cookie })).status, 200)
  for (const actor of [agent, scoped]) {
    assert.equal((await h.state(actor.cookie)).journalAdjustments.length, 0)
    assert.equal((await download(draft, actor.cookie)).status, 403)
  }
  assert.equal((await download(draft, '')).status, 401)
  await sign(agent.run, draft, { error: 'FORBIDDEN' }, { signerId: reviewer.id })
  await sign(accounts.run, draft, { error: 'FORBIDDEN' })
  await blocked(draft)

  const first = await sign(reviewer.run, draft)
  assert.equal(first.remainingAtSigning, 1)
  await blocked(draft)
  const revisedLines = journalLines()
  revisedLines[0].account = '=5101 Materials variance'
  const revised = await accounts.run('handoff.journal.revise', { journalId: draft.id, version: draft.version, date: draft.date, reason: draft.reason, lines: revisedLines })
  assert.equal((await signatures(revised)).find(s => s.id === first.id).status, 'invalidated')
  await sign(deputy.run, draft, { error: 'STALE' })
  await blocked(revised)

  const freshDeputy = await sign(deputy.run, revised)
  assert.deepEqual([freshDeputy.signerId, freshDeputy.onBehalfOf, freshDeputy.remainingAtSigning], [deputy.id, principal.id, 1])
  assert.notEqual(freshDeputy.inputsDigest, first.inputsDigest)
  await sign(principal.run, revised, { error: 'DUPLICATE_SIGNATURE' })
  await blocked(revised)
  const commandId = crypto.randomUUID(), approved = await sign(reviewer.run, revised, { commandId })
  assert.equal(approved.decision.revision, revised.version)
  assert.deepEqual(approved.decision.signatureIds, [freshDeputy.id, (await signatures(revised)).find(s => s.signerId === reviewer.id && s.status === 'used').id])
  assert.deepEqual(await sign(reviewer.run, revised, { commandId }), approved)
  await accounts.run('handoff.journal.revise', { journalId: approved.id, version: approved.version }, { error: 'STATE' })
  const csv = await download(approved)
  assert.equal(csv.status, 200)
  assert.match(csv.headers.get('content-type'), /^text\/csv/)
  const file = await csv.text()
  assert.ok(file.includes(`${approved.reference},2,1,${draft.date},'=5101 Materials variance,125.00,,USD,${batch.reference},${draft.source.lineId},`))
  assert.ok(file.includes(`1200 Inventory,,125.00,USD,${batch.reference},${draft.source.lineId},`))
  assert.ok(!file.includes('5100 Materials expense'))
  const after = await h.invariant()
  for (const key of ['movements', 'positions', 'handoffs']) assert.deepEqual(after[key], original[key], key)

  const archive = await (await h.request('/api/larder/archive')).json()
  assert.deepEqual(archive.records.journalAdjustments, [approved])
  assert.ok((await (await h.request('/api/larder/archive.csv')).text()).includes('records.journalAdjustments'))
  const restored = await installation({ now: start }); t.after(() => restored.close())
  const restore = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(restore.status, 200, await restore.text())
  await restored.restart()
  assert.equal(await (await restored.request(`/api/larder/handoffs/journals/${approved.id}.csv`)).text(), file)
})

test('GOV-010 ledger threshold includes equality, expired signatures and accountable owner override', async t => {
  const h = await installation({ now: start }); t.after(() => h.close())
  await workshop(h)
  const accounts = await h.person('casey-accounts@example.test', 'accounts')
  const manager = await h.person('morgan-manager@example.test', 'manager')
  const batch = await h.command('handoff.prepare', {})
  const prepare = amount => accounts.run('handoff.journal.prepare', { handoffId: batch.id, lineId: batch.lines[0].id, date: start.slice(0, 10), reason: 'Correct posted account', lines: journalLines(amount) })
  const review = (j, extra = {}) => ({ journalId: j.id, version: j.version, ...extra })
  await h.command('approval.policy', ledgerPolicy)
  const small = await prepare('99.99')
  assert.deepEqual((await manager.run('handoff.journal.approve', review(small))).decision.signatureIds, [])
  const boundary = await prepare('100')
  const first = await manager.run('handoff.journal.approve', review(boundary))
  assert.equal(first.remainingAtSigning, 1)
  await h.advanceClock('2026-12-01T12:11:00.000Z')
  assert.equal((await h.state()).approvalSignatures.find(s => s.id === first.id).status, 'expired')
  const override = { accountableId: manager.id, reason: 'Correct month-end account before close' }
  await manager.run('handoff.journal.approve', review(boundary, { override }), { error: 'FORBIDDEN' })
  await h.command('handoff.journal.approve', review(boundary, { override: { ...override, accountableId: accounts.id } }), { error: 'INPUT' })
  const ownerSignature = await h.command('handoff.journal.approve', review(boundary))
  assert.equal(ownerSignature.remainingAtSigning, 1)
  assert.equal((await h.request(`/api/larder/handoffs/journals/${boundary.id}.csv`)).status, 409)

  const emergency = await prepare('100')
  const approved = await h.command('handoff.journal.approve', review(emergency, { override }))
  assert.equal(approved.decision.override.accountableId, manager.id)
  assert.equal(approved.decision.override.reason, override.reason)
  assert.equal(approved.decision.signatureIds.length, 1)
  assert.equal((await h.request(`/api/larder/handoffs/journals/${emergency.id}.csv`)).status, 200)
  const audit = await (await h.request(`/api/larder/audit?kind=journalAdjustments&ref=${batch.id}`)).json()
  const release = audit.entries.find(e => e.subjectId === emergency.id && e.commandType === 'handoff.journal.approve')
  assert.equal(release.actorRole, 'owner')
  assert.deepEqual(release.after.decision.override, approved.decision.override)
})
