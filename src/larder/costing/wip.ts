// Period WIP is derived from stock movements, batch allocations and approved time.
import { decimal, format, times } from '../decimal'
import { date, type Row, type State } from '../model'
import { fail } from '../problem'
import { timeEntryCost } from '../time-entries'
import { laborWithOvertime } from './jobs'

type Approval = { id: string; status: string; startedAt: string; stoppedAt: string; decidedAt: string; decidedBy: string }
type LaborEvidence = ReturnType<typeof approvedLabor>
type Event = {
  id: string; documentId: string; documentKind: string; reference: string; at: string
  kind: 'addition' | 'transfer' | 'write-off'; amount: bigint; movementIds: string[]; operation: string
  labor?: LaborEvidence
}
type AddEvent = (w: Row, documentKind: string, id: string, at: string, kind: Event['kind'], amount: bigint, movementIds?: string[], labor?: LaborEvidence) => void
const d = (v: string) => decimal(v, 'recorded value', { signed: true })
const total = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

function approvedLabor(s: State, w: Row, entry: Row, approval: Approval) {
  const time = timeEntryCost(s, { ...entry, startedAt: approval.startedAt, stoppedAt: approval.stoppedAt, corrected: true })
  return { ...laborWithOvertime(time, w.costingStandard?.policy), approvalId: approval.id, approvedAt: approval.decidedAt, approvedBy: approval.decidedBy }
}

function recordLabor(s: State, w: Row, to: string, add: AddEvent, missing: (reason: string) => void) {
  const timeline: { id: string; at: string; good?: string; scrap?: string; movementId?: string; labor?: LaborEvidence; close?: boolean }[] = []
  for (const entry of s.timeEntries.filter(e => e.workOrderId === w.id)) {
    for (const approval of (entry.corrections ?? []) as Approval[]) {
      if (approval.status === 'approved' && approval.decidedAt.slice(0, 10) <= to) {
        timeline.push({ id: approval.id, at: approval.decidedAt, labor: approvedLabor(s, w, entry, approval) })
      }
    }
  }
  if (!timeline.length) return
  for (const batch of w.outputs ?? []) timeline.push({ id: batch.id, at: batch.at, good: batch.good, scrap: batch.scrap, movementId: batch.movementId })
  if (w.closedAt) timeline.push({ id: w.id + ':close', at: w.closedAt, close: true })
  timeline.sort((a, b) => a.at.localeCompare(b.at) || Number(!!a.close) - Number(!!b.close) || Number(!!a.labor) - Number(!!b.labor))

  // A transfer changes today's job quantity. Recover the original planned quantity
  // for earlier periods, and leave labor affected by a transfer explicitly unresolved.
  const outgoing = s.workTransfers.flatMap(t => t.transfers.filter((x: any) => x.sourceId === w.id).map((x: any) => ({ at: t.createdAt, quantity: d(x.quantity) })))
  const transferAt = outgoing.map(x => x.at).sort()[0]
  const planned = d(w.quantity) + total(outgoing.map(x => x.quantity))
  const sourceCosts = new Map<string, bigint>()
  const unpriced = new Set<string>()
  let accrued = 0n, good = 0n, scrap = 0n, finished = 0n, writtenOff = 0n, closed = false
  for (const event of timeline) {
    if (event.at.slice(0, 10) > to) break
    if (event.labor) {
      const labor = event.labor, latest = d(labor.cost ?? '0')
      const change = latest - (sourceCosts.get(labor.entryId) ?? 0n)
      sourceCosts.set(labor.entryId, latest)
      if (labor.cost === null) unpriced.add(labor.entryId)
      else unpriced.delete(labor.entryId)
      accrued += change
      add(w, 'workOrders', event.id, event.at, 'addition', change, [], labor)
    }
    good += d(event.good ?? '0')
    scrap += d(event.scrap ?? '0')
    closed ||= !!event.close
    if (w.coProductPlan || (transferAt && event.at >= transferAt)) continue
    const completed = good + scrap
    const quantity = closed ? completed : planned
    if (!quantity || !completed) continue
    // Reconcile cumulative labor at equal cost per good/scrapped unit. A later
    // approval catches up the completed units on its own date.
    const allocated = accrued * completed / quantity
    const scrapValue = allocated * scrap / completed
    const goodValue = allocated - scrapValue
    if (goodValue !== finished) add(w, 'workOrders', event.id + ':labor-good', event.at, 'transfer', goodValue - finished, event.movementId ? [event.movementId] : [], event.labor)
    if (scrapValue !== writtenOff) add(w, 'workOrders', event.id + ':labor-scrap', event.at, 'write-off', scrapValue - writtenOff, [], event.labor)
    finished = goodValue
    writtenOff = scrapValue
  }
  if (unpriced.size) missing('Approved time has no retained labor rate.')
  if (accrued !== finished + writtenOff) {
    if (transferAt && transferAt.slice(0, 10) <= to) missing('Labor allocation across split or merged jobs is unresolved.')
    if (w.coProductPlan) missing('Labor allocation across co-products is unresolved.')
    if (closed && !good && !scrap) missing('Closed job has approved labor and no recorded good or scrap output.')
  }
}

export function wipReport(s: State, q: URLSearchParams) {
  // Dates are explicit so a saved report has no wall-clock dependency.
  const from = date(q.get('from'), 'period start'), to = date(q.get('to'), 'period end')
  for (const day of [from, to]) if (new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) !== day) fail('INPUT', 'Use a real calendar date.')
  if (from > to) fail('INPUT', 'Period end must be on or after period start.')
  const allocated = new Map<string, bigint>()
  const events: Event[] = [], missing: { documentId: string; reference: string; reason: string }[] = []
  const add: AddEvent = (w, documentKind, id, at, kind, amount, movementIds = [], labor) => {
    if (at.slice(0, 10) > to) return
    const operation = labor ? `Operation ${labor.sequence} · ${labor.phase}` : id.includes(':labor-') ? 'Job labor allocation' : 'Job material pool; operation allocation not recorded'
    events.push({ id, documentId: w.id, documentKind, reference: w.reference, at, kind, amount, movementIds, operation, ...(labor ? { labor } : {}) })
  }
  for (const w of s.workOrders) {
    const input = s.movements.filter(m => m.documentKind === 'workOrders' && m.documentId === w.id && m.kind === 'issue')
    for (const m of input) add(w, 'workOrders', m.id, m.createdAt, 'addition', -times(m.quantity, m.unitCost), [m.id])
    for (const m of s.movements.filter(m => m.kind === 'issue-reversal' && input.some(i => i.id === m.reversesId))) add(w, 'workOrders', m.id, m.createdAt, 'addition', -times(m.quantity, m.unitCost), [m.id, m.reversesId!])
    for (const o of w.outputs ?? []) {
      if (o.at.slice(0, 10) > to) continue
      if (!o.allocations) { missing.push({ documentId: w.id, reference: w.reference, reason: 'Historical output has no exact component allocation; material WIP is unresolved.' }); continue }
      let cost = 0n
      for (const a of o.allocations) {
        const m = s.movements.find(m => m.id === a.movementId)
        if (!m) { missing.push({ documentId: w.id, reference: w.reference, reason: 'An allocated source movement is unavailable.' }); continue }
        // Cumulative differences retain the original movement's rounding residue.
        const before = allocated.get(m.id) ?? 0n, after = before + d(a.quantity)
        cost += times(after, m.unitCost) - times(before, m.unitCost)
        allocated.set(m.id, after)
      }
      const good = d(o.good), scrap = d(o.scrap), completed = good + scrap
      const scrapCost = completed ? cost * scrap / completed : 0n
      const sources = o.allocations.map((a: any) => a.movementId)
      add(w, 'workOrders', o.id + ':good', o.at, 'transfer', cost - scrapCost, [...sources, ...(o.movementId ? [o.movementId] : [])])
      add(w, 'workOrders', o.id + ':scrap', o.at, 'write-off', scrapCost, sources)
    }
    recordLabor(s, w, to, add, reason => missing.push({ documentId: w.id, reference: w.reference, reason }))
  }
  // Splits and merges move existing WIP responsibility, never add it twice.
  for (const t of s.workTransfers) for (const [i, a] of t.transfers.entries()) {
    const amount = total(a.components.map((x: any) => d(x.cost)))
    for (const [id, sign] of [[a.sourceId, -1n], [a.destinationId, 1n]] as const) {
      const w = s.workOrders.find(w => w.id === id)
      if (w) add(w, 'workOrders', `${t.id}:${i}:${id}`, t.createdAt, 'addition', amount * sign)
    }
  }
  // Repair is an atomic consumption, labor, output and evidenced scrap posting.
  for (const w of s.reworkOrders.filter(w => w.executedAt && w.cost)) {
    const movements = s.movements.filter(m => m.documentKind === 'reworkOrders' && m.documentId === w.id)
    add(w, 'reworkOrders', w.id + ':inputs', w.executedAt, 'addition', d(w.cost.total), movements.filter(m => m.quantity < 0n && m.kind !== 'repair-release').map(m => m.id))
    add(w, 'reworkOrders', w.id + ':outputs', w.executedAt, 'transfer', d(w.cost.outputs), (w.outputLots ?? []).map((x: any) => x.movementId))
    add(w, 'reworkOrders', w.id + ':scrap', w.executedAt, 'write-off', d(w.cost.scrap))
  }
  // Owned subcontract material enters WIP only when consumed. Unconsumed
  // vendor custody remains inventory and customer property has no owned value.
  for (const w of s.subcontractOrders.filter(w => !w.customerId)) for (const r of w.receipts) {
    add(w, 'subcontractOrders', r.id + ':inputs', r.at, 'addition', d(r.material) + d(r.service), r.inputs.map((x: any) => x.movementId).filter(Boolean))
    add(w, 'subcontractOrders', r.id + ':outputs', r.at, 'transfer', d(r.outputValue), s.movements.filter(m => m.documentId === w.id && m.lotId === r.lotId && m.kind === 'subcontract-output').map(m => m.id))
    add(w, 'subcontractOrders', r.id + ':scrap', r.at, 'write-off', d(r.scrapValue))
  }
  const workOrderId = q.get('workOrderId') ?? ''
  const selected = events.filter(e => !workOrderId || e.documentId === workOrderId)
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  const inPeriod = (e: Event) => e.at.slice(0, 10) >= from
  const signed = (e: Event) => e.kind === 'addition' ? e.amount : -e.amount
  const rows = [...new Set(selected.map(e => e.documentId))].map(documentId => {
    const all = selected.filter(e => e.documentId === documentId)
    const period = all.filter(inPeriod)
    const beforePeriod = all.filter(e => !inPeriod(e))
    const opening = total(beforePeriod.map(signed))
    const additions = total(period.filter(e => e.kind === 'addition').map(e => e.amount))
    const transfers = total(period.filter(e => e.kind === 'transfer').map(e => e.amount))
    const writeOffs = total(period.filter(e => e.kind === 'write-off').map(e => e.amount))
    const closing = opening + additions - transfers - writeOffs
    const first = all.find(e => e.kind === 'addition' && e.amount > 0n)?.at.slice(0, 10) ?? to
    const ageDays = Math.max(0, Math.round((Date.parse(to) - Date.parse(first)) / 86400000))
    // Retain the opening sources in the scope comparison even if hidden
    // movements sum to zero and the visible monetary figures agree.
    return { documentId, documentKind: all[0].documentKind, reference: all[0].reference, openingCost: format(opening), additionsCost: format(additions), transfersCost: format(transfers), writeOffCost: format(writeOffs), closingCost: format(closing), ageDays: closing ? ageDays : 0, ageBasis: 'Days since first recorded addition, not FIFO layers', agingBucket: !closing ? 'settled' : ageDays <= 30 ? '0–30 days' : ageDays <= 60 ? '31–60 days' : ageDays <= 90 ? '61–90 days' : 'over 90 days', openingTransactionIds: beforePeriod.map(e => e.id), transactionIds: period.map(e => e.id), missing: [...new Set(missing.filter(x => x.documentId === documentId).map(x => x.reason))] }
  })
  const costKeys = ['openingCost', 'additionsCost', 'transfersCost', 'writeOffCost', 'closingCost'] as const
  const totals = Object.fromEntries(costKeys.map(key => [key, format(total(rows.map(r => d(r[key]))))]))
  const openingJobs = new Set(rows.filter(r => r.openingCost !== '0' || r.missing.length).map(r => r.documentId))
  const movements = new Map(s.movements.map(m => [m.id, m]))
  const transaction = ({ amount, ...e }: Event) => ({
    ...e,
    amount: format(amount),
    movements: e.movementIds.flatMap(id => {
      const m = movements.get(id)
      return m ? [{ movementId: m.id, at: m.createdAt, kind: m.kind, itemId: m.itemId, locationId: m.locationId, lotId: m.lotId, quantity: format(m.quantity), unitCost: format(m.unitCost) }] : []
    }),
  })
  return {
    currency: 'USD', filters: { from, to, workOrderId },
    basis: 'Material uses original movement rates and recorded batch allocations. Approved time corrections enter WIP on the approval date at retained rates, with burden and any overtime under the pinned job policy. Labor is allocated equally per good and scrapped unit, with late approvals catching up completed units. The report excludes overhead, later valuations and operation-level cost balances.',
    totals, rows,
    transactions: selected.filter(inPeriod).map(transaction),
    openingTransactions: selected.filter(e => !inPeriod(e) && openingJobs.has(e.documentId)).map(transaction),
    missing: missing.filter(x => !workOrderId || x.documentId === workOrderId),
    externalReconciliation: 'not connected; not reconciled',
  }
}
