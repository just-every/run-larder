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
      const shortages = needs.map(r => ({
        key: r.key, itemId: r.itemId, requiredBy: r.requiredBy, quantity: r.shortage,
        purchases: r.unavailablePurchases.filter(p => p.kind === 'purchase' && p.date)
          .map(p => ({ ...p, overdue: p.date < today })),
      }))
      const missing: string[] = []
      if (line?.ingredientStatus === 'No BOM') missing.push('No effective bill of materials is recorded.')
      if (needs.some(r => r.manufacturing && r.manufacturing.leadDays === null && r.manufacturing.bomId)) {
        missing.push('No routing duration is recorded for the material plan.')
      }
      if (shortages.some(r => !r.purchases.length)) missing.push('The material plan has shortages without dated purchase evidence.')
      if (!shortages.length) missing.push('Current material records do not establish why this delivery was missed.')
      return { ...d, restricted: false as const, productionStatus: line?.productionStatus ?? null, shortages, missing }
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
      missing: line.missing,
      movements: line.sources.map(source => {
        const movement = movements.get(source.movementId)!
        const shipment = s.shipments.find(r => r.id === source.shipmentId)
        const valuation = appliedValuation(s, movement)
        return {
          id: movement.id, date: movement.createdAt, kind: source.kind, quantity: source.quantity,
          shipmentId: source.shipmentId, shipmentReference: shipment?.reference ?? '',
          valuation: valuation ? { id: valuation.id, workOrderId: valuation.workOrderId, date: valuation.approvedAt } : null,
        }
      }),
      charges: line.charges.map(c => ({ id: c.id, kind: c.kind, date: c.createdAt, quoted: c.quoted, recognizedAmount: c.recognizedAmount })),
      jobs: line.jobs.map(j => ({ id: j.workOrderId, reference: j.reference, quantity: j.quantity, costKnown: j.cost !== null })),
    })),
  }
}

export function orderAnswer(s: State, actor: Actor, orderId: string, question: 'delay' | 'margin', asOf: string) {
  const scope = scopeOf(actor)
  const visible = visibleState(s, scope).state
  const order = visible.salesOrders.find(o => o.id === orderId)
  if (!order) throw new Problem('NOT_FOUND', 'That sales order was not found.', null, 404)
  if (question === 'margin') {
    if (scope.costs || !costingReaders.includes(actor.role)) forbidden('Your access does not include order costs and margins.')
    const filters = new URLSearchParams({ orderId })
    const report = marginReport(visible, filters)
    const evidence = marginEvidence(visible, report)
    if (visible !== s && (!sameEvidence(report, marginReport(s, filters)) ||
      !sameEvidence(evidence, marginEvidence(s, report)))) {
      return { kind: 'margin' as const, asOf, restricted: true as const }
    }
    return { kind: 'margin' as const, asOf, restricted: false as const, ...evidence }
  }

  const today = asOf.slice(0, 10)
  const evidence = delayEvidence(visible, order, today)
  const full = visible === s ? evidence : delayEvidence(s, order, today)
  return {
    kind: 'delay' as const, asOf, active: active(order), missingDates: evidence.missingDates,
    overdue: evidence.overdue.map((delivery, i) => sameEvidence(delivery, full.overdue[i])
      ? delivery : { lineId: delivery.lineId, itemId: delivery.itemId, date: delivery.date, quantity: delivery.quantity, restricted: true as const }),
  }
}

export type OrderAnswer = ReturnType<typeof orderAnswer>
