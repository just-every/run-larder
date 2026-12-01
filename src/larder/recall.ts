// TRACE-006 containment and shipment reconciliation.
import { attach } from './attachments'
import { decimal, format, max, sum } from './decimal'
import { bump, fresh, get, list, newId, nextReference, row, text, type Context, type Movement, type Row, type State } from './model'
import { fail } from './problem'
import { recallDestructions } from './recall-policy'
import { allow } from './roles'
import { shipmentSources } from './sales-terms'
import { scopeOf } from './scope'
import { refuseHidden, visibleState } from './scope-view'
import { balance, move, positions, reservedAt } from './stock'
import { lotTrace } from './trace'

type RecallSignature = { id: string; at: string; by: string; byName: string; note: string }
type Acknowledgment = RecallSignature & { customerId: string; evidence: ReturnType<typeof attach>[] }
type ReturnLink = RecallSignature & { returnMovementId: string; locationId: string }
type ReturnSource = { shipmentMovementId: string; returnMovementId?: string; quantity: string }

const netQuantity = (s: State, movement: Movement) =>
  movement.quantity + sum(s.movements.filter(m => m.reversesId === movement.id).map(m => m.quantity))

function contain(c: Context, r: Row) {
  const scope = scopeOf(c.actor)
  const hidden = scope.locations === null ? undefined : visibleState(c.s, scope).hidden
  if (hidden) refuseHidden(r.sourceLotId, hidden)
  const trace = lotTrace(c.s, r.sourceLotId, 'downstream')
  if (hidden) refuseHidden(trace, hidden)
  const lots = trace.nodes.flatMap(n => n.lotId ? [n.lotId] : [])
  if (lots.some(id => get(c.s, 'lots', id).ownerId)) fail('OWNERSHIP', 'Customer-property containment needs its custody workflow; nothing was held.')
  r.lotIds = [...new Set([...r.lotIds, ...lots])]
  // Conservative WIP gate: issued exposure is not an invented output allocation.
  r.workOrderIds = [...new Set([...r.workOrderIds, ...c.s.movements.filter(m => m.kind === 'issue' && r.lotIds.includes(m.lotId) && m.documentKind === 'workOrders' && m.quantity + c.s.movements.filter(x => x.reversesId === m.id).reduce((n, x) => n + x.quantity, 0n) < 0n).map(m => m.documentId)])]
  r.expansions.push({ by: c.actor.id, at: c.now, lotIds: [...r.lotIds], workOrderIds: [...r.workOrderIds], trace })
  for (const lotId of r.lotIds) {
    const lot = get(c.s, 'lots', lotId)
    for (const location of c.s.locations) {
      const quantity = balance(c.s, lot.itemId, location.id, 'available', lot.id)
      if (quantity <= 0n) continue
      let excess = reservedAt(c.s, lot.itemId, location.id) - (balance(c.s, lot.itemId, location.id) - quantity)
      for (const reservation of [...c.s.reservations].reverse()) {
        if (excess <= 0n) break
        if (reservation.itemId !== lot.itemId || reservation.locationId !== location.id) continue
        const take = reservation.quantity < excess ? reservation.quantity : excess
        reservation.quantity -= take; excess -= take
        if (reservation.quantity === 0n) c.s.reservations.splice(c.s.reservations.indexOf(reservation), 1)
        r.unreserved.push({ demandKind: reservation.demandKind, demandId: reservation.demandId, lineId: reservation.lineId, locationId: location.id, quantity: format(take) })
      }
      const out = move(c, { itemId: lot.itemId, locationId: location.id, lotId, status: 'available', quantity: -quantity, kind: 'recall-hold', documentKind: 'recalls', documentId: r.id, reason: r.reason })
      move(c, { ...out, status: 'quarantine', quantity })
      r.held.push({ lotId, locationId: location.id, quantity: format(quantity), unitCost: format(out.unitCost) })
    }
    if (lot.status !== 'recall hold') bump(lot, { status: 'recall hold' })
  }
}

const affectedShipments = (s: State, recall: Row) => s.shipments.flatMap(shipment => {
  const movements = s.movements.filter(m => m.documentKind === 'shipments' && m.documentId === shipment.id && m.kind === 'shipment' && recall.lotIds.includes(m.lotId))
  if (!movements.length) return []
  const order = get(s, 'salesOrders', shipment.orderId)
  return [{ shipment, movements, order, customer: get(s, 'parties', order.customerId) }]
})

const shipmentReturns = (s: State, movementId: string) => s.returns.flatMap(r =>
  ((r.sources ?? []) as ReturnSource[]).filter(source => source.shipmentMovementId === movementId).map(source => ({
    record: r, quantity: source.quantity, movementId: source.returnMovementId,
    movement: s.movements.find(m => m.id === source.returnMovementId && m.documentKind === 'returns' && m.documentId === r.id && m.kind === 'return'),
  })),
)

function receiptCandidates(s: State, record: Row, receipt: Movement) {
  const order = get(s, 'salesOrders', record.orderId)
  const line = order.lines.find((l: Row) => l.id === record.lineId)
  if (!line) return []
  const candidates = shipmentSources(s, order, line, receipt.sequence)
  return record.serials ? candidates.filter(source => source.lotId === receipt.lotId) : candidates
}

function canLinkReturn(s: State, shipment: Movement, { record, movement: m, quantity }: ReturnType<typeof shipmentReturns>[number]) {
  if (!m || m.status !== 'quarantine' || m.lotId !== shipment.lotId || m.itemId !== shipment.itemId || netQuantity(s, m) !== decimal(quantity)) return false
  if (record.shipmentMovementId) {
    if (record.shipmentMovementId !== shipment.id) return false
  } else {
    const candidates = receiptCandidates(s, record, m)
    if (candidates.length !== 1 || candidates[0].id !== shipment.id) return false
  }
  // Older quarantine withdrawals without a source allocation can have consumed
  // this receipt. Current on-hand stock alone cannot prove these units remained.
  return !s.movements.some(x => x.sequence > m.sequence && x.status === 'quarantine' && x.quantity < 0n &&
    x.lotId === m.lotId && x.itemId === m.itemId && x.locationId === m.locationId &&
    x.kind !== 'recall-destruction')
}

function customerDestructionCapacity(s: State, movement: Movement, shipment: Row, returns: ReturnType<typeof shipmentReturns>, destroyedAtCustomer: bigint) {
  const issued = shipment.lines.find((line: any) => line.movementIds?.includes(movement.id))
  // A return predating exact movement links may already have recovered these units.
  if (s.returns.some(r => r.orderId === shipment.orderId && (!issued || r.lineId === issued.lineId) && !r.sources && r.status !== 'reversed')) return 0n
  // An implicitly allocated earlier return can affect a different movement
  // from the one it was posted against. Do not guess what remains at the customer.
  if (s.returns.some(r => {
    if (r.orderId !== shipment.orderId || (issued && r.lineId !== issued.lineId) || r.shipmentMovementId || r.serials || r.status === 'reversed') return false
    return (r.sources ?? []).some((source: ReturnSource) => {
      const receipt = s.movements.find(m => m.id === source.returnMovementId)
      return receipt && netQuantity(s, receipt) > 0n && receiptCandidates(s, r, receipt).length > 1
    })
  })) return 0n
  const received = sum(returns.map(r => r.movement ? netQuantity(s, r.movement) : decimal(r.quantity)))
  return -netQuantity(s, movement) - received - destroyedAtCustomer
}

const signature = (c: Context, note: unknown): RecallSignature => ({
  id: newId(), at: c.now, by: c.actor.id, byName: c.actor.name, note: text(note, 'recall note', 400),
})

const linkedReturns = (s: State) => s.recalls.flatMap(r =>
  ((r.returnLinks ?? []) as ReturnLink[]).map(link => ({ ...link, recallId: r.id })))

export function recall(c: Context, type: string, p: any): Row | undefined {
  if (!type.startsWith('recall.')) return
  allow(c, ['manager', 'quality'])
  if (type === 'recall.open') {
    const source = get(c.s, 'lots', p.lotId, 'source lot')
    const r = row(c, 'recalls', { reference: nextReference(c.s.recalls, 'RC'), sourceLotId: source.id, ownerId: c.actor.id, ownerName: c.actor.name, reason: text(p.reason, 'recall reason'), evidence: list(p.evidence, 'evidence', 5).map(f => attach(c, f)), status: 'open', lotIds: [], workOrderIds: [], held: [], unreserved: [], expansions: [] })
    contain(c, r)
    checkRecallScope(c.s, c.actor, r.id)
    return r
  }

  const r = get(c.s, 'recalls', p.recallId, 'recall')
  checkRecallScope(c.s, c.actor, r.id)
  fresh(r, p.version)
  if (r.status !== 'open') fail('STATE', 'Choose an open recall.')
  if (type === 'recall.expand') {
    contain(c, r)
    checkRecallScope(c.s, c.actor, r.id)
    return bump(r, {})
  }
  const shipments = affectedShipments(c.s, r)
  if (type === 'recall.acknowledge') {
    if (!shipments.some(sh => sh.customer.id === p.customerId && sh.movements.some(m => netQuantity(c.s, m) < 0n))) {
      fail('RECALL_CUSTOMER', 'Choose a customer with an affected shipment.')
    }
    const entry: Acknowledgment = { ...signature(c, p.note), customerId: p.customerId, evidence: p.evidence === undefined || (Array.isArray(p.evidence) && !p.evidence.length) ? [] : list(p.evidence, 'evidence', 5).map(f => attach(c, f)) }
    return bump(r, { acknowledgments: [...(r.acknowledgments ?? []), entry] })
  }

  if (type === 'recall.linkReturn' || type === 'recall.destroy') {
    const affected = shipments.find(sh => sh.movements.some(m => m.id === p.shipmentMovementId))
    const movement = affected?.movements.find(m => m.id === p.shipmentMovementId)
    if (!affected || !movement || netQuantity(c.s, movement) >= 0n) return fail('RECALL_SHIPMENT', 'Choose an affected shipment movement with units shipped.')
    const returns = shipmentReturns(c.s, movement.id)
    const links: ReturnLink[] = r.returnLinks ?? []
    const linked = linkedReturns(c.s).some(link => link.returnMovementId === p.returnMovementId)
    const returned = returns.find(ret => ret.movementId === p.returnMovementId)
    if (type === 'recall.linkReturn') {
      if (linked) fail('RECALL_RETURN', 'That return is already linked to an affected recall.')
      if (!returned?.movement || !canLinkReturn(c.s, movement, returned)) return fail('RECALL_RETURN', 'Choose a receipt with a traceable quarantined return from this shipment.')
      const link: ReturnLink = { ...signature(c, p.note), returnMovementId: returned.movement.id, locationId: returned.movement.locationId }
      return bump(r, { returnLinks: [...links, link] })
    }

    const quantity = decimal(p.quantity, 'destruction quantity', { positive: true })
    const prior = recallDestructions(c.s).filter(d => d.shipmentMovementId === movement.id)
    const entry = { ...signature(c, p.note), shipmentMovementId: movement.id, quantity: format(quantity), evidence: list(p.evidence, 'evidence', 5).map(f => attach(c, f)) }
    if (p.returnMovementId !== undefined) {
      if (!linked || !returned?.movement) return fail('RECALL_RETURN', 'Link this quarantined return before recording its destruction.')
      const stock = returned.movement
      const destroyed = sum(prior.filter(d => d.returnMovementId === stock.id).map(d => decimal(d.quantity)))
      if (quantity > netQuantity(c.s, stock) - destroyed) fail('RECALL_QUANTITY', 'Destruction exceeds the remaining quantity on this return.')
      const disposal = move(c, { itemId: stock.itemId, lotId: stock.lotId, locationId: stock.locationId, status: 'quarantine', quantity: -quantity, unitCost: stock.unitCost, kind: 'recall-destruction', documentKind: 'recalls', documentId: r.id, reason: entry.note })
      return bump(r, { destructions: [...(r.destructions ?? []), { ...entry, returnMovementId: stock.id, movementId: disposal.id, locationId: stock.locationId }] })
    }

    const destroyed = sum(prior.filter(d => !d.returnMovementId).map(d => decimal(d.quantity)))
    if (quantity > customerDestructionCapacity(c.s, movement, affected.shipment, returns, destroyed)) {
      fail('RECALL_QUANTITY', 'Destruction exceeds the quantity that can still be reconciled at this customer.')
    }
    return bump(r, { destructions: [...(r.destructions ?? []), entry] })
  }
  fail('COMMAND', 'Unknown recall command.')
}

export function recallPack(s: State, id: string) {
  const recall = get(s, 'recalls', id, 'recall')
  const destructions = recallDestructions(s)
  const links = linkedReturns(s)
  const acknowledgments: Acknowledgment[] = recall.acknowledgments ?? []
  const shipments = affectedShipments(s, recall).map(({ shipment, movements, order, customer }) => ({
    shipmentId: shipment.id, reference: shipment.reference, orderId: order.id, orderReference: order.reference,
    customerId: customer.id, customerName: customer.name, shippedAt: shipment.shippedAt,
    acknowledgments: acknowledgments.filter(a => a.customerId === customer.id),
    lines: movements.map(m => {
      const shipped = -netQuantity(s, m)
      const customerDestructions = destructions.filter(d => d.shipmentMovementId === m.id && !d.returnMovementId)
      const destroyedAtCustomer = sum(customerDestructions.map(d => decimal(d.quantity)))
      const receipts = shipmentReturns(s, m.id)
      const returns = receipts.map(receipt => {
        const { movement, record, movementId, quantity } = receipt
        const link = links.find(l => l.returnMovementId === movementId)
        const dispositions = movementId ? destructions.filter(d => d.returnMovementId === movementId && d.shipmentMovementId === m.id) : []
        const destroyed = sum(dispositions.map(d => decimal(d.quantity)))
        const recovered = (link || dispositions.length) && movement ? netQuantity(s, movement) : 0n
        return { returnId: record.id, reference: record.reference, status: record.status, disposition: record.disposition, quantity, movementId,
          link, linkable: shipped > 0n && !link && canLinkReturn(s, m, receipt),
          locationId: movement?.locationId, inQuarantine: format(recovered - destroyed), destroyed: format(destroyed), destructions: dispositions }
      })
      const returnedInQuarantine = sum(returns.map(r => decimal(r.inQuarantine)))
      const destroyedAfterReturn = sum(returns.map(r => decimal(r.destroyed)))
      return { movementId: m.id, lotId: m.lotId, itemId: m.itemId, locationId: m.locationId, unit: get(s, 'items', m.itemId).baseUnit,
        quantity: format(-m.quantity), netShipped: format(shipped), returns, customerDestructions,
        returnedInQuarantine: format(returnedInQuarantine), destroyedAfterReturn: format(destroyedAfterReturn),
        destroyedAtCustomer: format(destroyedAtCustomer), unrecovered: format(shipped - returnedInQuarantine - destroyedAfterReturn - destroyedAtCustomer),
        customerDestructionAvailable: format(max(0n, customerDestructionCapacity(s, m, shipment, receipts, destroyedAtCustomer))) }
    }),
  }))
  return { format: 'larder-recall-containment-v1', complete: false, asOfVersion: s.version, recall,
    positions: positions(s).filter(p => recall.lotIds.includes(p.lotId)).map(p => ({ ...p, unit: get(s, 'items', p.itemId).baseUnit })), shipments,
    gaps: ['Approved notices and real delivery are not implemented.', 'Clearance reconciliation and the final compliance export are not implemented.', 'Ambiguous legacy receipts, unlotted genealogy and customer-property/vendor custody need separate reconciliation.'] }
}

export function checkRecallScope(s: State, actor: Context['actor'], id: string, pack?: ReturnType<typeof recallPack>) {
  const scope = scopeOf(actor)
  if (scope.locations === null) return
  const { hidden } = visibleState(s, scope)
  const report = pack ?? recallPack(s, id)
  refuseHidden(report, hidden)
  // Older returns and allocation history can change whether quantities are
  // attributable even when they do not appear as receipts in the export.
  for (const shipment of report.shipments) {
    const order = get(s, 'salesOrders', shipment.orderId)
    const issues = get(s, 'shipments', shipment.shipmentId).lines
    for (const line of shipment.lines) {
      const issued = issues.find((issue: Row) => issue.movementIds?.includes(line.movementId))
      for (const ordered of order.lines.filter((l: Row) => !issued || l.id === issued.lineId)) {
        const returns = s.returns.filter(r => r.orderId === order.id && r.lineId === ordered.id)
        for (const receipt of returns.filter(r => !r.shipmentMovementId && r.status !== 'reversed')) {
          refuseHidden(receipt, hidden)
          for (const source of (receipt.sources ?? []) as ReturnSource[]) {
            const movement = s.movements.find(m => m.id === source.returnMovementId)
            if (movement) refuseHidden(receiptCandidates(s, receipt, movement).map(m => m.id), hidden)
          }
        }
      }
    }
  }
}
