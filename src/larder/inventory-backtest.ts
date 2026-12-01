import type { CatalogLocation } from './catalog-fields'
import { decimal, divide, format, max, min, SCALE, sum } from './decimal'
import { inventoryMultiple, stockReplenishment } from './inventory-plan'
import { date, get, type Context, type Row } from './model'
import { fail } from './problem'
import { refuseHidden } from './scope-view'

const dayNumber = (on: string) => Date.parse(on + 'T00:00:00Z') / 86400000
const realDay = (on: string) => new Date(dayNumber(on) * 86400000).toISOString().slice(0, 10) === on

type Demand = { day: number; orderId: string; shipmentIds: Set<string>; quantity: bigint }
type LeadSample = { poId: string; receiptId: string; approvalId: string; approvedOn: string; receivedOn: string; days: number }
type Replay = {
  first: number; last: number; opening: bigint; demand: Demand[]; leads: LeadSample[];
  reorder: bigint; floor: bigint; target: bigint; orderMultiple: bigint; cost: bigint
}

function replay(input: Replay, batchSize: bigint) {
  const { first, last, opening, demand, leads, reorder, floor, target, orderMultiple, cost } = input
  const arrivals = new Map<number, bigint>()
  let onHand = opening, pending = 0n, stockDays = 0n, filledUnits = 0n, filledOrders = 0, nextDemand = 0, ordersPlaced = 0
  for (let day = first; day <= last; day++) {
    const arriving = arrivals.get(day) ?? 0n
    onHand += arriving; pending -= arriving
    let unmetToday = 0n
    while (demand[nextDemand]?.day === day) {
      const { quantity } = demand[nextDemand++]
      const filled = min(max(0n, onHand - floor), quantity)
      onHand -= filled; filledUnits += filled; unmetToday += quantity - filled
      if (filled === quantity) filledOrders++
    }
    const needed = stockReplenishment(onHand + pending - unmetToday, reorder, floor, target)
    if (needed) {
      const quantity = inventoryMultiple(needed, batchSize, orderMultiple)
      const lead = leads[ordersPlaced++ % leads.length].days
      if (lead === 0) onHand += quantity
      else {
        arrivals.set(day + lead, (arrivals.get(day + lead) ?? 0n) + quantity)
        pending += quantity
      }
    }
    stockDays += onHand
  }
  const days = BigInt(last - first + 1)
  return {
    batchSize: format(batchSize), filledOrders, filledUnits: format(filledUnits), ordersPlaced,
    orderFillPercent: format(divide(BigInt(filledOrders) * 100n, BigInt(demand.length))),
    averageOnHand: format(divide(stockDays, days * SCALE)),
    averageInventoryValue: cost ? format(divide(stockDays * cost, days * SCALE * SCALE)) : null,
  }
}

export function compareInventoryBatches(c: Context, p: any, policy: Row | undefined, hidden: Set<string>) {
  const item = get(c.s, 'items', p.itemId, 'item'), location = get(c.s, 'locations', p.locationId, 'location')
  if (item.kind !== 'buy' || item.archived || location.archived) fail('INPUT', 'Choose an active purchased SKU and settings location.')
  const from = date(p.from, 'history start'), through = date(p.through, 'history end')
  const asOf = c.now.slice(0, 10), first = dayNumber(from), last = dayNumber(through)
  if (!realDay(from) || !realDay(through) || last < first || last - first >= 366 || through > asOf)
    fail('INPUT', 'Choose up to 366 UTC calendar days of history ending on or before today.')
  const batchA = decimal(p.batchA, 'first batch size', { positive: true }), batchB = decimal(p.batchB, 'second batch size', { positive: true })
  if (batchA === batchB) fail('INPUT', 'Enter two different batch sizes.')

  const catalog: CatalogLocation | undefined = item.catalogLocations?.find((entry: CatalogLocation) => entry.locationId === location.id)
  const poolLocationId = catalog?.defaultBin ?? location.id
  const bin = get(c.s, 'locations', poolLocationId, 'default bin')
  refuseHidden([location.id, poolLocationId, policy?.id], hidden)
  if (bin.archived) fail('ARCHIVED', 'Choose a settings location with an active default bin.')
  const floor = max(decimal(catalog?.safetyStock ?? '0'), decimal(catalog?.minStock ?? '0'))
  const target = max(floor, decimal(catalog?.maxStock ?? '0')), reorder = decimal(catalog?.reorderPoint ?? '0')
  const orderMultiple = decimal(policy?.orderMultiple ?? '1')
  const cost = decimal(item.standardCost ?? '0')

  const shipments = new Map(c.s.shipments.map(shipment => [shipment.id, shipment]))
  const receipts = new Map(c.s.receipts.map(receipt => [receipt.id, receipt]))
  const purchases = new Map(c.s.purchaseOrders.map(po => [po.id, po]))
  const approvals = new Map(c.s.approvals.map(approval => [approval.id, approval]))
  const reversals = new Map(c.s.movements.filter(m => m.reversesId && m.createdAt <= c.now).map(m => [m.reversesId, m.id]))
  const demand = new Map<string, Demand>(), leads = new Map<string, LeadSample>()
  const sourceMovementIds: string[] = []
  let opening = 0n
  for (const m of c.s.movements) {
    if (m.itemId !== item.id || m.locationId !== poolLocationId || m.status !== 'available' || m.createdAt > c.now) continue
    const on = m.createdAt.slice(0, 10)
    if (on < from) {
      sourceMovementIds.push(m.id)
      opening += m.quantity
      continue
    }
    if (on > through || (m.kind !== 'shipment' && m.kind !== 'receipt')) continue
    sourceMovementIds.push(m.id)
    const reversalId = reversals.get(m.id)
    if (reversalId) {
      sourceMovementIds.push(reversalId)
      continue
    }
    if (m.kind === 'shipment') {
      const shipment = shipments.get(m.documentId)
      if (!shipment) continue
      refuseHidden([m.id, shipment.id, shipment.orderId], hidden)
      const key = `${on}:${shipment.orderId}`
      const event = demand.get(key) ?? { day: dayNumber(on), orderId: shipment.orderId, shipmentIds: new Set<string>(), quantity: 0n }
      event.shipmentIds.add(shipment.id)
      event.quantity -= m.quantity
      demand.set(key, event)
    }
    if (m.kind === 'receipt' && !leads.has(m.documentId)) {
      const receipt = receipts.get(m.documentId), purchase = purchases.get(receipt?.poId)
      const approval = approvals.get(purchase?.approvalId)
      refuseHidden([m.id, receipt?.id, purchase?.id, approval?.id], hidden)
      // An imported approval records adoption of an open PO, without its supplier lead-time start.
      if (!receipt || !purchase || !approval || approval.importId) continue
      const approvedOn = approval.createdAt.slice(0, 10), days = dayNumber(on) - dayNumber(approvedOn)
      if (days >= 0) leads.set(receipt.id, { poId: purchase.id, receiptId: receipt.id, approvalId: approval.id, approvedOn, receivedOn: on, days })
    }
  }
  const events = [...demand.values()].sort((a, b) => a.day - b.day)
  const samples = [...leads.values()].sort((a, b) => a.receivedOn.localeCompare(b.receivedOn))
  refuseHidden(sourceMovementIds, hidden)
  if (!events.length) fail('HISTORY', 'This period has no dispatched sales demand for the SKU in this bin.')
  if (!samples.length) fail('HISTORY', 'This period has no accepted receipt with a recorded purchase approval for the SKU in this bin.')

  const input = { first, last, opening, demand: events, leads: samples, orderMultiple, reorder, floor, target, cost }
  return {
    itemId: item.id, locationId: location.id, poolLocationId, from, through, asOf, sourceMovementIds,
    baselinePolicyId: policy?.id ?? null,
    orderMultiple: format(orderMultiple), reorderPoint: format(reorder), floor: format(floor), target: format(target),
    openingOnHand: format(opening), standardCost: cost ? format(cost) : null,
    demandOrders: events.length, demandUnits: format(sum(events.map(event => event.quantity))),
    demand: events.map(event => ({ on: new Date(event.day * 86400000).toISOString().slice(0, 10), orderId: event.orderId, shipmentIds: [...event.shipmentIds], quantity: format(event.quantity) })),
    leadSamples: samples, alternatives: [replay(input, batchA), replay(input, batchB)],
  }
}
