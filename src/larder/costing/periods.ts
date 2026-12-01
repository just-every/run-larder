import { cents, decimal, format, times } from '../decimal'
import { handoffCloseEvidence } from '../handoff'
import { date, row, text, type Actor, type Context, type State } from '../model'
import { fail, forbidden } from '../problem'
import { allow } from '../roles'
import { isScoped } from '../scope'
import { valuedAmount } from './valuation'
import { wipReport } from './wip'

export const closeAccounts = ['inventory', 'wip', 'cogs'] as const
const basis = 'USD. Inventory includes owned stock in transit and uses recorded weighted-average movements and approved output valuations. WIP uses recorded material allocations. COGS uses shipment costs net of returns and reversals. Approved landed costs are included as posted in each account.'
const signed = (value: unknown) => decimal(value, 'USD amount', { signed: true })
const controlCents = (amount: bigint) => cents(amount).replace(/^-0\.00$/, '0.00')

function monthDates(value: unknown) {
  const from = date(typeof value === 'string' ? value + '-01' : '', 'costing month')
  const fromDate = new Date(from + 'T00:00:00Z')
  fromDate.setUTCMonth(fromDate.getUTCMonth() + 1)
  const next = fromDate.toISOString().slice(0, 10)
  fromDate.setUTCDate(0)
  return { month: from.slice(0, 7), from, through: fromDate.toISOString().slice(0, 10), next }
}

export function requirePeriodReviewer(actor: Actor) {
  if (isScoped(actor)) forbidden('Inventory period close requires unrestricted company-wide costing access.')
}

export function costPeriodReport(s: State, value: unknown, now: string) {
  const dates = monthDates(value)
  return s.costPeriods.find(p => p.month === dates.month) ?? reviewPeriod(s, dates, now)
}

function reviewPeriod(s: State, { month, from, through }: ReturnType<typeof monthDates>, now: string) {
  const last = s.costPeriods.at(-1)
  const blockers: string[] = []
  if (through >= now.slice(0, 10)) blockers.push('Wait until the month has ended (UTC).')
  if (last && month !== monthDates(last.month).next.slice(0, 7)) blockers.push('Review the month immediately after the last close.')
  const movements = s.movements.filter(m => m.createdAt.slice(0, 10) <= through)
  const asOf = { ...s, movements, costValuations: s.costValuations.filter(v => v.status === 'approved' && v.approvedAt.slice(0, 10) <= through) }

  const balances = new Map<string, { quantity: bigint; value: bigint }>()
  let cogs = 0n
  const movementSources = new Map(movements.map(m => [m.id, m]))
  const cogsMovementIds: string[] = []
  for (const m of movements) {
    const source = m.reversesId ? movementSources.get(m.reversesId) : m
    // An internal transfer changes custody, including while the stock is in transit.
    if (source?.documentKind === 'transfers' && source.kind === 'transfer') continue
    const balance = balances.get(m.itemId) ?? { quantity: 0n, value: 0n }
    balance.quantity += m.quantity
    balance.value += valuedAmount(asOf, m)
    balances.set(m.itemId, balance)
    if (m.createdAt.slice(0, 10) >= from && ['shipments', 'returns'].includes(source?.documentKind ?? '')) {
      cogs -= times(m.quantity, m.unitCost)
      cogsMovementIds.push(m.id)
    }
  }
  let inventory = 0n, finished = 0n
  for (const [id, balance] of balances) {
    if (balance.quantity === 0n) continue
    inventory += balance.value
    if (s.items.some(item => item.id === id && item.kind === 'make')) finished += balance.value
  }
  const wip = wipReport(asOf, new URLSearchParams({ from, to: through }))
  if (wip.missing.length) blockers.push('Resolve missing material WIP evidence.')
  const handoff = handoffCloseEvidence(s, last?.through ?? '', through)
  if (handoff.pending) blockers.push(`Prepare a handoff for ${handoff.pending} unbatched entries.`)
  if (handoff.unmatched) blockers.push(`Reconcile ${handoff.unmatched} handoff lines with the accountant.`)

  const landed = { inventory: 0n, wip: 0n, cogs: 0n }
  const corrections = s.purchaseOrders.flatMap(po => (po.landedCharges ?? []).flatMap((charge: any) => {
    const postedOn = charge.approval?.at.slice(0, 10)
    if (charge.status !== 'approved' || !postedOn || postedOn > through) return []
    for (const line of charge.lines) {
      landed.inventory += signed(line.stock)
      landed.wip += signed(line.wip)
      if (postedOn >= from) landed.cogs += signed(line.cogs)
    }
    return postedOn >= from ? [{ poId: po.id, chargeId: charge.id, reference: charge.reference, postedOn, amount: charge.amount, correctsChargeId: charge.correctsId }] : []
  }))
  const totals = { inventory: inventory + landed.inventory, wip: signed(wip.totals.closingCost) + landed.wip, cogs: cogs + landed.cogs }
  return {
    month, from, through, basis, status: 'review', stateVersion: s.version, blockers,
    accounts: closeAccounts.map(account => ({ account, amount: format(totals[account]), amountCents: controlCents(totals[account]), landedCost: format(landed[account]) })),
    finishedStockCost: format(finished), materialWipCost: wip.totals.closingCost,
    cogsMovementIds, corrections, handoff,
  }
}

export function approveCostPeriod(c: Context, p: any, reason: string) {
  allow(c, ['accounts'])
  requirePeriodReviewer(c.actor)
  if (p.stateVersion !== c.s.version) fail('STALE', 'Cost or handoff records changed. Review the month again.')
  const dates = monthDates(p.month)
  if (c.s.costPeriods.some(period => period.month === dates.month)) fail('PERIOD_LOCKED', 'This costing month is already closed.')
  const report = reviewPeriod(c.s, dates, c.now)
  if (report.blockers.length) fail('COST_CLOSE', 'Resolve the period review blockers before closing.')
  const accounts = report.accounts.map(({ account, amount, amountCents, landedCost }) => {
    const recorded = signed(p.ledger?.[account]?.amount)
    if (recorded % 10000n !== 0n || cents(recorded) !== amountCents)
      fail('COST_MISMATCH', 'The recorded ledger amounts must match all three costing totals to the cent.', { account })
    return { account, amount, amountCents, landedCost, ledgerAmount: cents(recorded), ledgerId: text(p.ledger?.[account]?.ledgerId, 'ledger account or journal reference', 120) }
  })
  return row(c, 'costPeriods', { ...report, accounts, currency: 'USD', status: 'closed', closedAt: c.now, closedBy: c.actor.id, reason })
}
