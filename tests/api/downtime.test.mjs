import test from 'node:test'
import assert from 'node:assert/strict'
import { installation } from './harness.mjs'
import { overlongClock } from './time-recovery-fixture.mjs'

test('FLOOR-007 broken-tool pause, supervisor notice/ack, real intervals, progress history and unchanged physical completion', async t => {
  const h = await installation(); t.after(() => h.close())
  const operator = await h.person('operator@example.test', 'production'), other = await h.person('other@example.test', 'production'), manager = await h.person('supervisor@example.test', 'manager'), secondManager = await h.person('second-supervisor@example.test', 'manager'), agent = await h.person('agent@example.test', 'agent')
  const raw = await h.command('item.save', { sku: 'BLANK', name: 'Steel blank', kind: 'buy', baseUnit: 'each' })
  const product = await h.command('item.save', { sku: 'PLATE', name: 'Ohio mounting plate', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: product.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Drill', workCentre: 'Drill press', minutes: 2 }, { name: 'Deburr', workCentre: 'Bench', minutes: 1 }] })
  let work = await h.command('wo.draft', { itemId: product.id, quantity: '10', requiredBy: '2026-12-10', reason: 'Customer plates' })
  work = await h.command('wo.release', { workOrderId: work.id, version: work.version })
  work = await h.command('wo.operation.assign', { workOrderId: work.id, version: work.version, sequence: 1, operatorId: operator.id })
  const start = { workOrderId: work.id, version: work.version, sequence: 1, workCentre: 'Drill press', station: 'Fabrication tablet', reason: 'Assigned production work' }
  work = await operator.run('wo.operation.start', start)
  const before = await h.state(), resume = new Date(Date.now() + 2 * 86400000).toISOString()
  const pausePayload = { workOrderId: work.id, version: work.version, sequence: 1, reason: 'breakdown', note: 'Drill bit snapped; replacement tool required', escalationOwnerId: manager.id, anticipatedResumeAt: resume }
  await other.run('wo.operation.pause', pausePayload, { error: 'FORBIDDEN' })
  await agent.run('wo.operation.pause', pausePayload, { error: 'FORBIDDEN' })
  await operator.run('wo.operation.pause', { ...pausePayload, escalationOwnerId: operator.id }, { error: 'INPUT' })
  await operator.run('wo.operation.pause', { ...pausePayload, anticipatedResumeAt: '2020-01-01T00:00:00.000Z' }, { error: 'INPUT' })
  await operator.run('wo.operation.pause', { ...pausePayload, reason: 'unknown' }, { error: 'INPUT' })
  const identity = crypto.randomUUID()
  work = await operator.run('wo.operation.pause', pausePayload, { commandId: identity })
  assert.deepEqual(await operator.run('wo.operation.pause', pausePayload, { commandId: identity }), work)
  let task = work.operationStates[0], interval = task.downtime[0]
  assert.equal(task.status, 'paused'); assert.equal(task.downtime.length, 1)
  assert.equal(interval.notification, 'recorded in app'); assert.equal(interval.escalationOwnerId, manager.id)
  assert.equal(interval.anticipatedResumeAt, resume)
  await operator.run('wo.operation.pause', { ...pausePayload, version: work.version }, { error: 'STATE' })
  await operator.run('wo.operation.complete', { workOrderId: work.id, version: work.version, sequence: 1, reason: 'Inspected operation complete' }, { error: 'STATE' })
  await operator.run('wo.operation.start', { workOrderId: work.id, version: work.version, sequence: 2, workCentre: 'Bench' }, { error: 'DEPENDENCY' })
  let state = await h.state(manager.cookie), report = state.lostTimeReport.find(d => d.id === interval.id)
  assert.equal(report.status, 'open'); assert.equal(report.operationStatus, 'paused'); assert.equal(report.workOrderReference, work.reference)
  assert.equal(report.reason, 'breakdown'); assert.equal(report.note, pausePayload.note)
  assert.equal(report.startedAt, interval.startedAt); assert.equal(report.stoppedAt, null)
  assert.ok(Number(report.elapsedMinutes) >= 0)
  await secondManager.run('wo.operation.escalationAck', { workOrderId: work.id, version: work.version, sequence: 1, downtimeId: interval.id, note: 'Not my notice' }, { error: 'FORBIDDEN' })
  work = await manager.run('wo.operation.escalationAck', { workOrderId: work.id, version: work.version, sequence: 1, downtimeId: interval.id, note: 'Replacement tool ordered; I own recovery' })
  assert.equal(work.operationStates[0].downtime[0].acknowledgedBy, manager.id)
  await operator.run('wo.operation.progress', { workOrderId: work.id, version: work.version, sequence: 1, completedQuantity: '11', remainingMinutes: 20, note: 'Impossible' }, { error: 'QUANTITY' })
  await operator.run('wo.operation.progress', { workOrderId: work.id, version: work.version, sequence: 1, completedQuantity: '2', remainingMinutes: -1, note: 'Impossible' }, { error: 'INPUT' })
  work = await operator.run('wo.operation.progress', { workOrderId: work.id, version: work.version, sequence: 1, completedQuantity: '2.5', remainingMinutes: 960, note: 'Replacement setup and remaining drilling' })
  assert.deepEqual([work.output, work.scrap, work.status, work.operationStates[0].status], ['0', '0', 'released', 'paused'])
  assert.equal(work.operationStates[0].progress.remainingMinutes, 960)
  await operator.run('wo.operation.progress', { workOrderId: work.id, version: work.version, sequence: 1, completedQuantity: '2', remainingMinutes: 900, note: 'Backwards count' }, { error: 'QUANTITY' })
  // A supervisor can report with a reason; zero remaining is still a report,
  // never a production movement or completion.
  await manager.run('wo.operation.progress', { workOrderId: work.id, version: work.version, sequence: 1, completedQuantity: '3', remainingMinutes: 900, note: 'Updated estimate' }, { error: 'INPUT' })
  work = await manager.run('wo.operation.progress', { workOrderId: work.id, version: work.version, sequence: 1, completedQuantity: '3', remainingMinutes: 0, note: 'Tool ready; operator must confirm completion', reason: 'Supervisor site observation' })
  assert.equal(work.operationStates[0].status, 'paused')
  assert.equal(work.operationStates[0].progressReports.length, 2)
  assert.equal(work.operationStates[0].progressReports[0].remainingMinutes, 960)
  const pausedVersion = work.version
  work = await operator.run('wo.operation.resume', { workOrderId: work.id, version: work.version, sequence: 1, reason: 'Replacement tool installed and checked' })
  task = work.operationStates[0]; interval = task.downtime[0]
  assert.equal(task.status, 'running'); assert.ok(interval.stoppedAt >= interval.startedAt)
  assert.equal(interval.resumeReason, 'Replacement tool installed and checked')
  await operator.run('wo.operation.resume', { workOrderId: work.id, version: pausedVersion, sequence: 1, reason: 'Stale duplicate' }, { error: 'STALE' })
  state = await h.invariant(); report = state.lostTimeReport.find(d => d.id === interval.id)
  assert.equal(report.status, 'closed')
  const duration = Math.max(0, Date.parse(interval.stoppedAt) - Date.parse(interval.startedAt))
  const scaled = (BigInt(duration) * 1000000n + 30000n) / 60000n
  assert.equal(Math.round(Number(report.elapsedMinutes) * 1000000), Number(scaled))
  assert.deepEqual(state.movements, before.movements); assert.deepEqual(state.reservations, before.reservations)
  assert.equal(state.workOrders.find(w => w.id === work.id).requiredBy, before.workOrders.find(w => w.id === work.id).requiredBy)
  for (const reason of ['waiting-material', 'changeover', 'quality', 'other']) {
    work = await operator.run('wo.operation.pause', { ...pausePayload, version: work.version, reason, note: `Recorded ${reason}` })
    work = await operator.run('wo.operation.resume', { workOrderId: work.id, version: work.version, sequence: 1, reason: `${reason} resolved` })
  }
  assert.deepEqual(work.operationStates[0].downtime.map(d => d.reason), ['breakdown', 'waiting-material', 'changeover', 'quality', 'other'])
  // A removed supervisor is rejected on the next pause without a new notice.
  await h.command('role.set', { operatorId: manager.id, role: 'viewer' })
  await operator.run('wo.operation.pause', { ...pausePayload, version: work.version }, { error: 'INPUT' })
  assert.equal((await h.state()).workOrders.find(w => w.id === work.id).operationStates[0].downtime.length, 5)
  const recordedPause = await operator.run('wo.operation.pause', pausePayload, { commandId: identity })
  assert.equal(recordedPause.operationStates[0].downtime.length, 1)
  assert.equal(recordedPause.operationStates[0].downtime[0].id, interval.id)
  work = await operator.run('wo.operation.complete', { workOrderId: work.id, version: work.version, sequence: 1, reason: 'Inspected operation complete' })
  assert.equal(work.operationStates[0].status, 'done'); assert.equal(work.output, '0')
  const archive = await (await h.request('/api/larder/archive')).json()
  assert.deepEqual(archive.records.workOrders.find(w => w.id === work.id).operationStates, work.operationStates)
})

// FLOOR-002 actual labor and operation time.
test('FLOOR-002 clock setup and run, pause for breakdown, correct a missed stop with a supervisor, and neither a duplicate tap nor an overlapping shift double labor or cost', async t => {
  const h = await installation(); t.after(() => h.close())
  const operator = await h.person('clock-operator@example.test', 'operator'), crew = await h.person('clock-crew@example.test', 'production'), manager = await h.person('clock-manager@example.test', 'manager'), accounts = await h.person('clock-accounts@example.test', 'accounts'), restricted = await h.person('clock-restricted@example.test', 'manager')
  const raw = await h.command('item.save', { sku: 'BLANK', name: 'Steel blank', kind: 'buy', baseUnit: 'each' })
  const product = await h.command('item.save', { sku: 'PLATE', name: 'Ohio mounting plate', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: product.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Drill', workCentre: 'Drill press', minutes: 2 }, { name: 'Deburr', workCentre: 'Bench', minutes: 1 }] })
  let work = await h.command('wo.draft', { itemId: product.id, quantity: '10', requiredBy: '2026-12-10', reason: 'Customer plates' })
  work = await h.command('wo.release', { workOrderId: work.id, version: work.version })
  await h.command('wo.operation.assign', { workOrderId: work.id, version: work.version, sequence: 1, operatorId: operator.id })
  const labor = await h.command('capacity.labor', { name: 'Drill crew', timeZone: 'America/New_York', effectiveFrom: '2026-01-01', effectiveTo: '2027-12-31', shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 1440, breaks: [] }], closedDates: [], usHolidays: false, exceptions: [], capacity: 1, efficiency: 100, reason: 'Crew calendar', operatorIds: [operator.id, crew.id], skills: [] })
  await h.command('capacity.rate', { laborId: labor.id, hourlyRate: '40', burdenRate: '10', reason: 'Crew wage for costing' })
  const clock = (who, type, payload, opts) => who.run(type, payload, opts)
  const at = hours => new Date(Date.now() + hours * 3600000).toISOString()
  // The operator clocks setup; a second tap, a second phase and an unassigned operator add nothing.
  const setup = await clock(operator, 'time.start', { workOrderId: work.id, sequence: 1, phase: 'setup' })
  await clock(operator, 'time.start', { workOrderId: work.id, sequence: 1, phase: 'setup' }, { error: 'DUPLICATE' })
  await clock(operator, 'time.start', { workOrderId: work.id, sequence: 1, phase: 'run' }, { error: 'OVERLAP' })
  await clock(operator, 'time.start', { workOrderId: work.id, sequence: 2, phase: 'setup' }, { error: 'ASSIGNMENT' })
  // A crew member attends the same operation in parallel, which is not an overlap.
  const helper = await clock(crew, 'time.start', { workOrderId: work.id, sequence: 1, phase: 'setup' })
  // Pause for a breakdown, resume and stop; only the person clocked on acts on the entry.
  await clock(crew, 'time.pause', { entryId: setup.id, reason: 'breakdown' }, { error: 'ASSIGNMENT' })
  const paused = await clock(operator, 'time.pause', { entryId: setup.id, reason: 'breakdown', note: 'Drill bit snapped' })
  assert.deepEqual([paused.status, paused.pauses[0].reason], ['paused', 'breakdown'])
  await clock(operator, 'time.pause', { entryId: setup.id, reason: 'breakdown' }, { error: 'DUPLICATE' })
  await clock(operator, 'time.resume', { entryId: setup.id })
  assert.equal((await clock(operator, 'time.stop', { entryId: setup.id })).status, 'closed')
  await clock(operator, 'time.stop', { entryId: setup.id }, { error: 'DUPLICATE' })
  await clock(crew, 'time.stop', { entryId: helper.id })
  // The run is clocked and the stop is missed. A correction states the real span with a reason; impossible and overlapping spans are refused.
  const run = await clock(operator, 'time.start', { workOrderId: work.id, sequence: 1, phase: 'run' })
  const span = (from, to, reason = 'Forgot to stop at the end of the shift') => ({ entryId: run.id, startedAt: at(from), stoppedAt: at(to), reason })
  await clock(operator, 'time.correct', span(-30, -33), { error: 'IMPOSSIBLE' })
  await clock(operator, 'time.correct', span(-1, 2), { error: 'IMPOSSIBLE' })
  await clock(operator, 'time.correct', span(-20, 0), { error: 'IMPOSSIBLE' })
  await clock(operator, 'time.correct', { ...span(-30, -28), startedAt: new Date(Date.parse(setup.startedAt) - 1800000).toISOString(), stoppedAt: at(0) }, { error: 'OVERLAP' })
  await clock(crew, 'time.correct', span(-30, -28), { error: 'FORBIDDEN' })
  const asked = await clock(operator, 'time.correct', span(-30, -28))
  const request = asked.corrections[0]
  assert.equal(request.status, 'pending'); assert.equal((await h.state()).timeEntries.find(e => e.id === run.id).stoppedAt, null)
  // A supervisor decides with a reason, never the person who asked; until then the entry is still open and costs nothing.
  const decide = { entryId: run.id, correctionId: request.id, decision: 'approve', reason: 'Checked against the shift sheet' }
  await clock(operator, 'time.decide', decide, { error: 'FORBIDDEN' }); await clock(crew, 'time.decide', decide, { error: 'FORBIDDEN' })
  await clock(manager, 'time.decide', { ...decide, reason: '' }, { error: 'INPUT' })
  const approved = await clock(manager, 'time.decide', decide)
  assert.deepEqual([approved.status, approved.corrected, approved.corrections[0].decidedBy], ['closed', true, manager.id])
  await clock(manager, 'time.decide', decide, { error: 'STATE' })
  // Cost uses the retained rate and counts each worked hour once: two hours for the run, the setup minus its pause, the helper's own time.
  const costs = async who => (await h.request('/api/larder/scheduling/labor-costs', { as: who.cookie })).json()
  const rows = (await costs(manager)).entries, byId = Object.fromEntries(rows.map(r => [r.entryId, r]))
  assert.deepEqual([byId[run.id].hours, byId[run.id].laborCost, byId[run.id].burdenCost, byId[run.id].corrected], ['2', '80', '20', true])
  assert.ok(byId[setup.id].activeMilliseconds < 5000 && byId[helper.id].activeMilliseconds < 5000)
  assert.equal(rows.filter(r => r.operatorId === operator.id).reduce((n, r) => n + r.activeMilliseconds, 0), byId[run.id].activeMilliseconds + byId[setup.id].activeMilliseconds)
  assert.ok((await costs(manager)).rows.every(r => r.workOrderId !== work.id), 'operations with clocked entries are not costed a second time')
  // Wages are restricted like every other wage: a restricted manager and the operator read no rate or cost.
  await h.command('member.scope', { operatorId: restricted.id, locations: null, costsRestricted: true })
  assert.equal((await h.request('/api/larder/scheduling/labor-costs', { as: restricted.cookie })).status, 403)
  assert.equal((await h.request('/api/larder/scheduling/labor-costs', { as: operator.cookie })).status, 403)
  assert.ok(!JSON.stringify(await h.state(operator.cookie)).includes('"hourlyRate":"40"'))
  // A locked period changes only after accounts reopen it.
  const through = at(-24).slice(0, 10)
  await manager.run('time.lock', { through, reason: 'Month closed' }, { error: 'FORBIDDEN' })
  await accounts.run('time.lock', { through: at(1).slice(0, 10), reason: 'Not ended' }, { error: 'INPUT' })
  const lock = await accounts.run('time.lock', { through, reason: 'Payroll week closed' })
  const again = await clock(operator, 'time.correct', { entryId: run.id, stoppedAt: at(-27.5), reason: 'Left five minutes earlier' }, { error: 'PERIOD_LOCKED' })
  assert.equal(again.error.details.lockId, lock.id)
  await manager.run('time.reopen', { lockId: lock.id, version: lock.version, reason: 'Fix' }, { error: 'FORBIDDEN' })
  await accounts.run('time.reopen', { lockId: lock.id, version: lock.version, reason: 'Operator left earlier' })
  assert.equal((await clock(operator, 'time.correct', { entryId: run.id, stoppedAt: at(-27.5), reason: 'Left thirty minutes earlier' })).corrections.length, 2)
  // Every clock event, correction and decision is in the audit, with its actor and reason.
  const audit = await (await h.request('/api/larder/audit?domain=time&kind=timeEntries&limit=500')).json()
  assert.ok(audit.entries.some(e => e.commandType === 'time.decide' && e.actorId === manager.id && e.reason === 'Checked against the shift sheet'))
  assert.ok(['time.start', 'time.pause', 'time.resume', 'time.stop', 'time.correct'].every(type => audit.entries.some(e => e.commandType === type)))
  await h.invariant()
})

test('FLOOR-002 recover a refused stop with nonoverlapping approved segments and cost each segment once', async t => {
  const { h, operator, manager, accounts, work, start, prior, original, segments, span } = await overlongClock(fn => t.after(fn))
  const entryId = original.id
  const earlier = original.corrections[0]
  assert.deepEqual((await h.state(operator.cookie)).overlongClockIds, [entryId])
  const refused = await operator.run('time.stop', { entryId }, { error: 'IMPOSSIBLE' })
  assert.equal(refused.error.details.recoverEntryId, entryId)
  assert.deepEqual((await h.state()).timeEntries.find(e => e.id === entryId), original)
  await manager.run('time.decide', { entryId, correctionId: earlier.id, decision: 'approve', reason: 'Single-span request' }, { error: 'IMPOSSIBLE' })
  const request = { entryId, reason: 'Three intervals confirmed against station logs', segments }
  const submit = (times, error) => operator.run('time.correct', { ...request, segments: times }, { error })
  await submit([], 'INPUT')
  await submit([span(11, 8, 7)], 'IMPOSSIBLE')
  await submit([span(12, 10, 11)], 'IMPOSSIBLE')
  await submit([span(11, 1, 18)], 'IMPOSSIBLE')
  await submit([segments[0], span(10, 16, 18)], 'OVERLAP')
  await submit([span(10, 7, 9)], 'OVERLAP')
  await submit([span(11, 11, 14)], 'OVERLAP')
  await submit([span(12, 7, 8)], 'OVERLAP')
  const lockPeriod = () => accounts.run('time.lock', { through: '2026-10-10', reason: 'Close prior day' })
  const reopen = lock => accounts.run('time.reopen', { lockId: lock.id, version: lock.version, reason: 'Review shift evidence' })
  const firstLock = await lockPeriod()
  const blocked = await submit(segments, 'PERIOD_LOCKED')
  assert.equal(blocked.error.details.lockId, firstLock.id)
  assert.deepEqual((await h.state()).timeEntries.find(e => e.id === entryId), original, 'invalid segments leave the earlier request intact')
  await reopen(firstLock)

  const asked = await operator.run('time.correct', { ...request, segments: [...segments].reverse() })
  const [superseded, correction] = asked.corrections
  assert.deepEqual(superseded, { ...earlier, status: 'superseded', supersededBy: correction.id, supersededAt: asked.corrections[1].requestedAt })
  assert.deepEqual([correction.status, correction.requestedBy, correction.segments], ['pending', operator.id, segments])
  await operator.run('time.correct', request, { error: 'STATE' })
  await operator.run('time.resume', { entryId }, { error: 'STATE' })
  await operator.run('time.start', start, { error: 'DUPLICATE' })
  const costs = async () => (await h.request('/api/larder/scheduling/labor-costs', { as: manager.cookie })).json()
  assert.equal((await costs()).entries.filter(e => e.phase === 'run').length, 0)
  const decide = { entryId, correctionId: correction.id, decision: 'approve', reason: 'Verified all three actual intervals' }
  await operator.run('time.decide', decide, { error: 'FORBIDDEN' })
  const lock = await lockPeriod()
  await manager.run('time.decide', decide, { error: 'PERIOD_LOCKED' })
  assert.equal((await costs()).entries.filter(e => e.phase === 'run').length, 0)
  await reopen(lock)

  const changePrior = async stoppedAt => {
    const changed = await operator.run('time.correct', { entryId: prior.id, stoppedAt, reason: 'Review the earlier setup clock' })
    await manager.run('time.decide', { entryId: prior.id, correctionId: changed.corrections.at(-1).id, decision: 'approve', reason: 'Verified the earlier setup clock' })
  }
  await changePrior(span(10, 7, 14).stoppedAt)
  await manager.run('time.decide', decide, { error: 'OVERLAP' })
  assert.deepEqual((await h.state()).timeEntries.find(e => e.id === entryId), asked)
  assert.equal((await costs()).entries.filter(e => e.phase === 'run').length, 0)
  await changePrior(segments[0].startedAt)

  const options = { commandId: crypto.randomUUID() }
  const approved = await manager.run('time.decide', decide, options)
  assert.deepEqual((await h.state(operator.cookie)).overlongClockIds, [])
  assert.deepEqual([approved.status, approved.startedAt, approved.stoppedAt, approved.pauses], ['withdrawn', original.startedAt, original.stoppedAt, original.pauses])
  assert.equal(approved.recoveryId, correction.id)
  assert.deepEqual([approved.corrections[1].status, approved.corrections[1].decidedBy], ['approved', manager.id])
  assert.deepEqual(await manager.run('time.decide', decide, options), approved)
  await manager.run('time.decide', decide, { error: 'STATE' })
  const next = await operator.run('time.start', start)
  assert.notEqual(next.id, entryId)
  assert.equal(next.status, 'open')
  await operator.run('wo.operation.complete', { workOrderId: work.id, version: work.version, sequence: 1, reason: 'Completed drill operation' })
  const allCosts = await costs()
  assert.ok(allCosts.rows.every(e => e.workOrderId !== work.id), 'operation timestamps do not add a second cost')
  const recorded = allCosts.entries.filter(e => e.workOrderId === work.id && e.phase === 'run').sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  assert.deepEqual(recorded.map(e => [e.startedAt, e.stoppedAt, e.hours, e.laborCost, e.burdenCost, e.rateVersion]), [
    [segments[0].startedAt, segments[0].stoppedAt, '4', '160', '40', 1],
    [segments[1].startedAt, segments[1].stoppedAt, '4', '160', '40', 1],
    [segments[2].startedAt, segments[2].stoppedAt, '10', '600', '150', 2],
  ])
  assert.ok(recorded.every(e => e.recoveredFromEntryId === entryId && e.entryId !== entryId))
  await operator.run('time.correct', { entryId: recorded[1].entryId, ...span(11, 8, 13), reason: 'Crosses the original breakdown' }, { error: 'OVERLAP' })
  assert.match(recorded[0].basis, /Costing assumption/)
  assert.match(recorded[1].basis, /retained rate in force/)
  const audit = await (await h.request('/api/larder/audit?domain=time&kind=timeEntries&limit=100')).json()
  assert.equal(audit.entries.filter(e => e.commandId === options.commandId && e.commandType === 'time.decide' && e.actorId === manager.id).length, 4)
  await h.restart()
  assert.deepEqual((await costs()).entries.filter(e => e.phase === 'run').sort((a, b) => a.startedAt.localeCompare(b.startedAt)), recorded)
  const archive = await (await h.request('/api/larder/archive')).json()
  assert.deepEqual(archive.records.timeEntries.find(e => e.id === entryId), approved)
  assert.deepEqual(archive.records.timeEntries.filter(e => e.recoveredFromEntryId === entryId).map(e => e.id).sort(), recorded.map(e => e.entryId).sort())
  const restored = await installation(); t.after(() => restored.close())
  const result = await restored.request('/api/larder/archive/restore', { method: 'POST', body: archive })
  assert.equal(result.status, 200, await result.text())
  const roundTrip = await (await restored.request('/api/larder/archive')).json()
  assert.deepEqual(roundTrip.records.timeEntries, archive.records.timeEntries)
  assert.deepEqual(roundTrip.records.timeLocks, archive.records.timeLocks)
  const restoredCosts = await (await restored.request('/api/larder/scheduling/labor-costs')).json()
  assert.deepEqual(restoredCosts.entries.filter(e => e.phase === 'run').sort((a, b) => a.startedAt.localeCompare(b.startedAt)), recorded)
})

test('FLOOR-002 clock recovery and its replays follow current location scope and installation identity', async t => {
  const { h, operator, manager, work, original, segments } = await overlongClock(fn => t.after(fn))
  const entryId = original.id
  const visible = await h.command('location.save', { name: 'Visible bench' })
  const hidden = await h.command('location.save', { name: 'Restricted bench' })
  await h.command('wo.output', { workOrderId: work.id, version: work.version, locationId: hidden.id, quantity: '1', lot: 'RECOVERY-OUTPUT' })
  const request = { entryId, segments, reason: 'Verified station logs' }
  const options = { commandId: crypto.randomUUID() }
  const asked = await operator.run('time.correct', request, options)
  const decide = { entryId, correctionId: asked.corrections.at(-1).id, decision: 'approve', reason: 'Verified timestamps' }
  const narrow = operatorId => h.command('member.scope', { operatorId, locations: [visible.id], reason: 'Assigned to the visible bench' })
  await narrow(manager.id)
  await manager.run('time.decide', decide, { error: 'FORBIDDEN' })
  await narrow(operator.id)
  const scoped = await h.state(operator.cookie)
  assert.ok(scoped.timeEntries.every(e => e.id !== entryId))
  assert.deepEqual(scoped.overlongClockIds, [])
  await operator.run('time.correct', request, { ...options, error: 'FORBIDDEN' })
  await operator.run('time.resume', { entryId }, { error: 'FORBIDDEN' })
  await operator.run('time.stop', { entryId }, { error: 'FORBIDDEN' })
  await h.command('time.decide', decide, { error: 'FORBIDDEN' })

  const foreign = await installation(); t.after(() => foreign.close())
  const body = { type: 'time.decide', payload: decide, commandId: crypto.randomUUID() }
  const foreignRequest = await h.request('/api/larder/commands', { method: 'POST', body, as: foreign.owner() })
  assert.equal(foreignRequest.status, 401)
  assert.deepEqual((await h.state()).timeEntries.find(e => e.id === entryId), asked)
})
