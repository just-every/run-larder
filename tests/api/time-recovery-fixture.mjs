import { installation } from './harness.mjs'

const at = (day, hour) => `2026-10-${day}T${String(hour).padStart(2, '0')}:00:00.000Z`
const span = (day, start, stop) => ({ startedAt: at(day, start), stoppedAt: at(day, stop) })

// Advance the real command clock while keeping session and browser clocks independent.
export async function overlongClock(cleanup) {
  const h = await installation({ now: at(10, 7) })
  cleanup(() => h.close())
  const operator = await h.person('recovery-operator@example.test', 'operator')
  const manager = await h.person('recovery-supervisor@example.test', 'manager')
  const accounts = await h.person('recovery-accounts@example.test', 'accounts')
  const blank = await h.command('item.save', { sku: 'RECOVERY-BLANK', name: 'Mounting blank', kind: 'buy', baseUnit: 'each' })
  const part = await h.command('item.save', { sku: 'RECOVERY-PART', name: 'Mounting plate', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', { itemId: part.id, components: [{ itemId: blank.id, quantity: '1' }], routing: [{ name: 'Drill', workCentre: 'Drill press', minutes: 20 }] })
  let work = await h.command('wo.draft', { itemId: part.id, quantity: '1', requiredBy: '2026-10-15', reason: 'Clock recovery job' })
  work = await h.command('wo.release', { workOrderId: work.id, version: work.version })
  work = await h.command('wo.operation.assign', { workOrderId: work.id, version: work.version, sequence: 1, operatorId: operator.id })
  const start = { workOrderId: work.id, sequence: 1, phase: 'run' }
  const prior = await operator.run('time.start', { ...start, phase: 'setup' })
  await h.advanceClock(at(10, 8))
  await operator.run('time.stop', { entryId: prior.id })

  await h.advanceClock(at(11, 7))
  const calendar = await h.command('capacity.labor', { name: 'Drill crew', timeZone: 'UTC', effectiveFrom: '2026-10-01', effectiveTo: '2026-12-31', shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 1440, breaks: [] }], closedDates: [], usHolidays: false, exceptions: [], capacity: 1, efficiency: 100, reason: 'Drill crew calendar', operatorIds: [operator.id], skills: [] })
  const rate = await h.command('capacity.rate', { laborId: calendar.id, hourlyRate: '40', burdenRate: '10', reason: 'First-clock rate' })
  await h.advanceClock(at(11, 8))
  work = await operator.run('wo.operation.start', { workOrderId: work.id, version: work.version, sequence: 1, workCentre: 'Drill press', station: 'Mill tablet', reason: 'Assigned drill operation' })
  const entry = await operator.run('time.start', { ...start, station: 'Mill tablet' })
  await h.advanceClock(at(11, 12))
  await operator.run('time.pause', { entryId: entry.id, reason: 'breakdown', note: 'Replace drill bit' })
  await h.command('capacity.rate', { id: rate.id, version: rate.version, laborId: calendar.id, hourlyRate: '60', burdenRate: '15', reason: 'Revised rate' })
  await h.advanceClock(at(11, 13))
  await operator.run('time.resume', { entryId: entry.id })
  await h.advanceClock(at(11, 23))
  await operator.run('time.pause', { entryId: entry.id, reason: 'break', note: 'Shift ended before stop' })
  const original = await operator.run('time.correct', { entryId: entry.id, stoppedAt: at(11, 23), reason: 'First attempt to record the missed stop' })
  const now = at(12, 9)
  await h.advanceClock(now)
  const segments = [span(10, 13, 17), span(11, 8, 12), span(11, 13, 23)]
  return { h, operator, manager, accounts, work, start, prior, original, now, segments, span }
}
