import { evidence } from './harness.mjs'

export const wipStart = '2026-01-31T10:00:00.000Z'
export const january = 'from=2026-01-01&to=2026-01-31'
export const february = 'from=2026-02-01&to=2026-02-28'
export const februaryCosts = { openingCost: '45', additionsCost: '76', transfersCost: '28.2', writeOffCost: '14.1', closingCost: '78.7' }

export async function monthEndWork(h) {
  const accounts = await h.person('wip-accounts@example.test', 'accounts')
  const supervisor = await h.person('wip-supervisor@example.test', 'manager')
  const actor = (await h.state()).actor
  const calendar = await h.command('capacity.labor', {
    name: 'WIP shop crew', timeZone: 'UTC', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31',
    shifts: [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 1440 }],
    operatorIds: [actor.id], skills: [], capacity: 1, reason: 'Clocked shop labor',
  })
  const rate = await h.command('capacity.rate', { laborId: calendar.id, hourlyRate: '20', burdenRate: '5', reason: 'January rate' })
  const location = await h.command('location.save', { name: 'WIP material rack' })
  const input = await h.command('item.save', { sku: 'WIP-SHEET', name: 'Steel sheet', kind: 'buy', baseUnit: 'each' })
  const product = await h.command('item.save', { sku: 'WIP-BRACKET', name: 'Bracket', kind: 'make', baseUnit: 'each' })
  await h.command('bom.revise', {
    itemId: product.id, components: [{ itemId: input.id, quantity: '1' }],
    routing: [{ name: 'Shape', workCentre: 'Press', minutes: 60 }],
  })
  await h.command('opening.record', {
    locationId: location.id, countedOn: '2026-01-31', valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: evidence(),
    lines: [{ itemId: input.id, quantity: '10', unitCost: '2', lot: 'STEEL-JAN' }],
  })
  let work = await h.command('wo.draft', { itemId: product.id, quantity: '10', requiredBy: '2026-03-15', reason: 'Month-end WIP' })
  work = await h.command('wo.release', { workOrderId: work.id, version: work.version })
  work = await h.command('wo.issue', { workOrderId: work.id, lines: [{ itemId: input.id, locationId: location.id, quantity: '10' }] })
  const issue = (await h.state()).movements.find(m => m.kind === 'issue' && m.documentId === work.id)

  const approve = async (entry, stoppedAt) => {
    const corrected = await h.command('time.correct', { entryId: entry.id, stoppedAt, reason: 'Verify actual elapsed time' })
    return supervisor.run('time.decide', { entryId: entry.id, correctionId: corrected.corrections.at(-1).id, decision: 'approve', reason: 'Checked time against the shift record' })
  }
  const first = await h.command('time.start', { workOrderId: work.id, sequence: 1, phase: 'setup' })
  await h.advanceClock('2026-01-31T10:30:00.000Z')
  await h.command('time.pause', { entryId: first.id, reason: 'break' })
  await h.advanceClock('2026-01-31T10:45:00.000Z')
  await h.command('time.resume', { entryId: first.id })
  await h.advanceClock('2026-01-31T11:15:00.000Z')
  await h.command('time.stop', { entryId: first.id })
  const januaryApproval = await approve(first, '2026-01-31T11:15:00.000Z')

  const otherLocation = await h.command('location.save', { name: 'Separate location' })
  await h.command('member.scope', { operatorId: accounts.id, locations: [otherLocation.id] })
  const scopedReport = await (await h.request('/api/larder/costing/wip?' + january, { as: accounts.cookie })).json()
  const scopedCsv = await (await h.request('/api/larder/costing/wip.csv?' + january, { as: accounts.cookie })).text()
  await h.command('member.scope', { operatorId: accounts.id, locations: null })

  await h.advanceClock('2026-02-10T10:00:00.000Z')
  await h.command('capacity.rate', { laborId: calendar.id, version: rate.version, hourlyRate: '30', burdenRate: '8', reason: 'February rate' })
  const second = await h.command('time.start', { workOrderId: work.id, sequence: 1, phase: 'run' })
  await h.advanceClock('2026-02-10T12:00:00.000Z')
  await h.command('time.stop', { entryId: second.id })
  work = await h.command('wo.output', {
    workOrderId: work.id, version: work.version, quantity: '2', scrap: '1', scrapReason: 'Measured reject',
    locationId: location.id, lot: 'BRACKET-FEB', allocations: [{ movementId: issue.id, quantity: '6' }],
  })
  const pendingReport = await (await h.request('/api/larder/costing/wip?' + february, { as: accounts.cookie })).json()
  const februaryApproval = await approve(second, '2026-02-10T12:00:00.000Z')
  return { accounts, work, issue, rate, januaryApproval, februaryApproval, approve, pendingReport, scopedReport, scopedCsv }
}

export function wipCsvSection(csv, section) {
  const prefix = '"' + section + '",'
  return csv.split('\r\n').filter(row => row.startsWith(prefix)).map(row =>
    JSON.parse(row.slice(row.indexOf(',', prefix.length) + 2, -1).replaceAll('""', '"')))
}
