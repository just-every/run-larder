import { decimal, format } from '../decimal'
import type { Movement, State } from '../model'
import { fail } from '../problem'
import { workMaterialPool } from '../production-trace'
import { landedShare, type FinishedLandedValue } from './valuation'

type OutputTrace = {
  movement: Movement
  batchId: string
  issues: FinishedLandedValue['issues']
  inputQuantity: bigint
}

const internal = new Set(['transfer', 'release', 'batch-release', 'quality-hold', 'quality-release', 'recall-hold', 'nonconformance-hold'])
const unsupported = () => fail('LANDED_TRACE', 'The lot has movements or production allocations that cannot be attributed exactly to stock, open WIP or shipped COGS.')

function lotFlows(s: State, source: Movement, allowIssues: boolean) {
  const movements = s.movements.filter(m => m.lotId === source.lotId && m.itemId === source.itemId)
  const uses = movements.filter(m => m.id !== source.id && !internal.has(m.kind))
  if (uses.some(m => m.quantity >= 0n || !(m.kind === 'shipment' && m.documentKind === 'shipments' ||
    allowIssues && m.kind === 'issue' && m.documentKind === 'workOrders'))) unsupported()
  const stock = movements.reduce((n, m) => n + m.quantity, 0n)
  if (stock < 0n || stock - uses.reduce((n, m) => n + m.quantity, 0n) !== source.quantity) unsupported()
  return {
    stock,
    issues: uses.filter(m => m.kind === 'issue'),
    shipments: uses.filter(m => m.kind === 'shipment'),
    locationIds: movements.map(m => m.locationId),
  }
}

// The recorded component allocations split receipt issues over batches. The
// finished lot's own movements then split each batch's share over stock and COGS.
export function traceLandedCost(s: State, receipt: Movement, amount: bigint) {
  const raw = lotFlows(s, receipt, true)
  const outputs = new Map<string, OutputTrace>()
  let wipQuantity = 0n
  for (const issue of raw.issues) {
    const job = s.workOrders.find(w => w.id === issue.documentId) ?? unsupported()
    if (workMaterialPool(s, job).unrecorded.length) unsupported()
    let remaining = -issue.quantity
    for (const work of s.workOrders) for (const batch of work.outputs ?? []) {
      const allocations = (batch.allocations ?? []).filter((a: { movementId: string }) => a.movementId === issue.id)
      if (!allocations.length) continue
      if (allocations.length !== 1 || !batch.lotId || !batch.id || decimal(batch.scrap ?? '0') !== 0n) unsupported()
      const movement = s.movements.find(m => m.id === batch.movementId && m.kind === 'output' &&
        m.documentKind === 'workOrders' && m.documentId === work.id && m.lotId === batch.lotId &&
        m.itemId === (batch.itemId ?? work.itemId) && m.quantity === decimal(batch.good, 'batch quantity', { positive: true })) ?? unsupported()
      const quantity = decimal(allocations[0].quantity, 'batch input quantity', { positive: true })
      const output: OutputTrace = outputs.get(movement.id) ?? { movement, batchId: batch.id, issues: [], inputQuantity: 0n }
      output.issues.push({ movementId: issue.id, quantity: format(quantity) })
      output.inputQuantity += quantity
      outputs.set(movement.id, output)
      remaining -= quantity
    }
    if (remaining < 0n || (remaining > 0n && job.status !== 'released')) unsupported()
    wipQuantity += remaining
  }

  const directShipped = raw.shipments.reduce((n, m) => n - m.quantity, 0n)
  let cumulative = 0n, assigned = 0n
  const share = (quantity: bigint) => {
    cumulative += quantity
    const through = landedShare(amount, cumulative, receipt.quantity)
    const result = through - assigned
    assigned = through
    return result
  }
  let stock = share(raw.stock)
  const wip = share(wipQuantity)
  let cogs = share(directShipped)
  const locationIds = new Set(raw.locationIds)
  const finishedGoods = [...outputs.values()].sort((a, b) => a.movement.sequence - b.movement.sequence).map(output => {
    const m = output.movement, flows = lotFlows(s, m, false)
    for (const id of flows.locationIds) locationIds.add(id)
    const allocated = share(output.inputQuantity)
    const onHand = landedShare(allocated, flows.stock, m.quantity)
    const shipped = allocated - onHand
    stock += onHand
    cogs += shipped
    return {
      movementId: m.id, workOrderId: m.documentId, batchId: output.batchId, itemId: m.itemId, lotId: m.lotId,
      issues: output.issues, inputQuantity: format(output.inputQuantity), quantity: format(m.quantity),
      stockQuantity: format(flows.stock), shippedQuantity: format(m.quantity - flows.stock),
      shipmentIds: flows.shipments.map(m => m.documentId), shipmentMovementIds: flows.shipments.map(m => m.id),
      amount: format(allocated), stock: format(onHand), cogs: format(shipped),
    } satisfies FinishedLandedValue
  })
  if (cumulative !== receipt.quantity || assigned !== amount) unsupported()
  return { stock: format(stock), wip: format(wip), cogs: format(cogs), finishedGoods, locationIds: [...locationIds] }
}
