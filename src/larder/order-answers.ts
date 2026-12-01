import { costingReaders } from './costing/commands'
import { marginReport } from './costing/margins'
import { appliedValuation } from './costing/valuation'
import { cents, decimal } from './decimal'
import { materialDates } from './material-dates'
import type { Actor, Row, State } from './model'
import { orderStatuses } from './order-status'
import { forbidden, Problem } from './problem'
import { deliveries } from './sales-schedules'
import { scopeOf } from './scope'
import { visibleState } from './scope-view'

const active = (order: Row) => ['confirmed', 'part shipped'].includes(order.status)
const positive = (value: string) => decimal(value) > 0n
const sameEvidence = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type MaterialRequirement = ReturnType<typeof materialDates>['requirements'][number]
function shortageEvidence(requirement: MaterialRequirement, today: string) {
  return {
    key: requirement.key, itemId: requirement.itemId, requiredBy: requirement.requiredBy, quantity: requirement.shortage,
    purchases: requirement.unavailablePurchases.filter(p => p.kind === 'purchase' && p.date)
      .map(p => ({ ...p, overdue: p.date < today })),
  }
}

function delayEvidence(s: State, order: Row, today: string) {
  const schedule = active(order) ? order.lines.flatMap((line: Row) =>
    deliveries(order, line).filter(d => positive(d.quantity)).map(d => ({ ...d, lineId: line.id, itemId: line.itemId }))
  ) as { lineId: string; itemId: string; date: string; quantity: string }[] : []
  const overdue = schedule.filter(d => d.date && d.date < today)
  const missingDates = schedule.some(d => !d.date)
  if (!overdue.length) return { missingDates, overdue: [] }

  const status = orderStatuses(s, today).sales.find(o => o.id === order.id)!
  const plan = materialDates(s, today)
  const requirements = plan.requirements.filter(r => r.documentId === order.id)
  return {
    missingDates,
    overdue: overdue.map(d => {
      const line = status.lines.find(l => l.id === d.lineId)
      const needs = requirements.filter(r => r.lineId === d.lineId && positive(r.shortage) &&
        (r.path[0]?.timing?.receiptOn ?? r.requiredBy) === d.date)
      const shortages = needs.map(r => shortageEvidence(r, today))
      const plannedWork = new Set(line?.supplyingWork?.map(work => work.documentId))
      const blockedWork = new Set(plan.blockedExplosions.filter(r =>
        r.documentId === order.id && r.lineId === d.lineId && r.requiredBy === d.date
      ).flatMap(r => r.workOrderIds))
      const lateWork = new Set(needs.flatMap(r => r.unavailablePurchases.filter(p => p.kind === 'work').map(p => p.documentId)))
      const work = plan.workFeasibility.filter(w => lateWork.has(w.workOrderId) ||
        (plannedWork.has(w.workOrderId) && blockedWork.has(w.workOrderId))).map(w => ({
          id: w.workOrderId, reference: w.reference, completionOn: w.completionOn, inputsCovered: w.feasible,
          shortages: plan.requirements.filter(r => r.kind === 'work' && r.documentId === w.workOrderId && positive(r.shortage))
            .map(r => shortageEvidence(r, today)),
        }))
      const missing: string[] = []
      if (line?.ingredientStatus === 'No BOM') missing.push('No effective bill of materials is recorded.')
      if (needs.some(r => r.manufacturing && r.manufacturing.leadDays === null && r.manufacturing.bomId)) {
        missing.push('No routing duration is recorded for the material plan.')
      }
      if (needs.some((r, i) => r.supply === 'buy' && !shortages[i].purchases.length) ||
        work.some(w => w.shortages.some(r => !r.purchases.length))) {
        missing.push('The material plan has shortages without dated purchase evidence.')
      }
      if (work.some(w => !w.inputsCovered && !w.shortages.length)) missing.push('The current material plan cannot confirm the supplying work will cover the delivery.')
      if (!shortages.length) missing.push('Current material records do not establish why this delivery was missed.')
      return { ...d, restricted: false as const, productionStatus: line?.productionStatus ?? null, shortages, work, missing }
    }),
  }
}

function marginEvidence(s: State, report: ReturnType<typeof marginReport>) {
  const total = report.orders[0]
  const stages = total ? [
    { label: 'Quoted', revenue: total.quotedRevenue, cost: total.quotedCost, margin: total.quotedMargin },
    { label: 'Recognized', revenue: total.recognizedRevenue, cost: total.actualCost, margin: total.actualMargin },
    { label: 'Open commitment', revenue: total.committedRevenue, cost: total.committedCost, margin: total.committedMargin },
  ] : []
  const asMoney = (value: string) => decimal(value, 'money', { signed: true })
  const change = !total || total.actualMargin === null || total.committedMargin === null || total.quotedMargin === null
    ? null : cents(asMoney(total.actualMargin) + asMoney(total.committedMargin) - asMoney(total.quotedMargin))
  const movements = new Map(s.movements.map(m => [m.id, m]))
  return {
    stages, change,
    lines: report.rows.map(line => ({
      lineId: line.lineId, itemId: line.itemId, netShipped: line.netShipped, remainingQuantity: line.remainingQuantity,
      missing: line.missing, costVariance: line.costVariance,
      movements: line.sources.map(source => {
        const movement = movements.get(source.movementId)!
        const shipment = s.shipments.find(r => r.id === source.shipmentId)
        const valuation = appliedValuation(s, movement)
        return {
          id: movement.id, date: movement.createdAt, kind: source.kind, quantity: source.quantity,
          revenue: source.revenue, cost: source.cost,
          shipmentId: source.shipmentId, shipmentReference: shipment?.reference ?? '',
          valuation: valuation ? { id: valuation.id, workOrderId: valuation.workOrderId, date: valuation.approvedAt } : null,
        }
      }),
      charges: line.charges.map(c => ({
        id: c.id, kind: c.kind, date: c.createdAt, quoted: c.quoted, amount: c.amount,
        recognizedAmount: c.recognizedAmount,
      })),
      jobs: line.jobs.map(j => ({
        id: j.workOrderId, reference: j.reference, quantity: j.quantity, cost: j.cost, missing: j.sources.missing,
      })),
    })),
  }
}

export function orderAnswer(s: State, actor: Actor, orderId: string, question: 'delay' | 'margin', asOf: string) {
  const scope = scopeOf(actor)
  const { state: visible, hidden } = visibleState(s, scope)
  const order = visible.salesOrders.find(o => o.id === orderId)
  if (!order) throw new Problem('NOT_FOUND', 'That sales order was not found.', null, 404)
  // Parent line balances already include posted activity. Running the same
  // calculation over the filtered state cannot subtract those hidden inputs.
  const mixedDelivery = s.shipments.some(sh => sh.orderId === orderId && sh.status === 'shipped' && hidden.has(sh.id))
  if (question === 'margin') {
    if (scope.costs || !costingReaders.includes(actor.role)) forbidden('Your access does not include order costs and margins.')
    const restricted = { kind: 'margin' as const, asOf, restricted: true as const }
    if (mixedDelivery || s.returns.some(r => r.orderId === orderId && hidden.has(r.id))) return restricted
    const filters = new URLSearchParams({ orderId })
    const report = marginReport(visible, filters)
    const evidence = marginEvidence(visible, report)
    if (visible !== s && (!sameEvidence(report, marginReport(s, filters)) ||
      !sameEvidence(evidence, marginEvidence(s, report)))) {
      return restricted
    }
    return { kind: 'margin' as const, asOf, restricted: false as const, ...evidence }
  }

  if (mixedDelivery) return { kind: 'delay' as const, asOf, restricted: true as const }
  const today = asOf.slice(0, 10)
  const evidence = delayEvidence(visible, order, today)
  const full = visible === s ? evidence : delayEvidence(s, order, today)
  const mixedPurchases = new Set(s.receipts.filter(receipt => hidden.has(receipt.id)).map(receipt => receipt.poId))
  const mixedWork = new Set(s.movements.filter(m => m.documentKind === 'workOrders' && hidden.has(m.id)).map(m => m.documentId))
  return {
    kind: 'delay' as const, asOf, restricted: false as const, active: active(order), missingDates: evidence.missingDates,
    overdue: evidence.overdue.map((delivery, i) => {
      const shortages = [...delivery.shortages, ...delivery.work.flatMap(w => w.shortages)]
      const mixedSources = delivery.work.some(w => mixedWork.has(w.id)) ||
        shortages.some(r => r.purchases.some(p => mixedPurchases.has(p.documentId)))
      return !mixedSources && sameEvidence(delivery, full.overdue[i])
        ? delivery : { lineId: delivery.lineId, itemId: delivery.itemId, date: delivery.date, quantity: delivery.quantity, restricted: true as const }
    }),
  }
}

export type OrderAnswer = ReturnType<typeof orderAnswer>
