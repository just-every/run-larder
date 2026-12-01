import type { Movement, State } from '../model'

const internal = new Set(['transfer', 'transfer-reversal', 'release', 'release-reversal'])

// Receipt charges can be split only across owned stock, unprocessed WIP and
// direct shipments. Use the same evidence at approval and at period close.
export function receiptCostDestinations(s: State, receipt: Movement, through: string) {
  const lot = s.movements.filter(m => m.lotId === receipt.lotId && !internal.has(m.kind) && m.createdAt.slice(0, 10) <= through)
  let stock = 0n, wip = 0n, cogs = 0n
  for (const m of lot) {
    stock += m.quantity
    if (m.quantity > 0n) continue
    if (m.kind === 'shipment') cogs -= m.quantity
    else if (m.kind === 'issue') {
      const work = s.workOrders.find(w => w.id === m.documentId)
      if (!work || work.closedAt?.slice(0, 10) <= through ||
        work.outputs?.some((o: { at: string }) => o.at.slice(0, 10) <= through) ||
        s.workTransfers.some(t => t.createdAt.slice(0, 10) <= through &&
          t.sourceVersions?.some((source: { id: string }) => source.id === work.id))) return null
      wip -= m.quantity
    } else return null
  }
  return stock >= 0n && stock + wip + cogs === receipt.quantity ? { stock, wip } : null
}

export function allocateReceiptCost(amount: bigint, quantity: bigint, destination: { stock: bigint; wip: bigint }) {
  const stock = amount * destination.stock / quantity
  const wip = amount * (destination.stock + destination.wip) / quantity - stock
  return { stock, wip, cogs: amount - stock - wip }
}
