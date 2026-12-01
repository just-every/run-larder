// Monetary corrections are a separate append-only valuation ledger. Physical
// movements, quantities, custody and original rates are never rewritten.
import type { Movement, State } from '../model'
import { decimal, divide, times } from '../decimal'

export type FinishedLandedValue = {
  movementId: string
  workOrderId: string
  batchId: string
  itemId: string
  lotId: string
  issues: { movementId: string; quantity: string }[]
  inputQuantity: string
  quantity: string
  stockQuantity: string
  shippedQuantity: string
  shipmentIds: string[]
  shipmentMovementIds: string[]
  amount: string
  stock: string
  cogs: string
}

// Truncate the cumulative share at six places and leave the remainder in the
// other share. This is also the basis recorded in the owner's review.
export const landedShare = (amount: bigint, quantity: bigint, total: bigint) => amount * quantity / total

const internalKinds = new Set(['transfer', 'release', 'batch-release', 'quality-hold', 'quality-release', 'recall-hold', 'nonconformance-hold'])
export const isLandedInternal = (kind: string) => internalKinds.has(kind.replace(/-reversal$/, ''))

function landedValues(s: State, m: Movement): FinishedLandedValue[] {
  if (!m.lotId) return []
  return s.purchaseOrders.flatMap(po => (po.landedCharges ?? [])
    .filter((charge: any) => charge.status === 'approved')
    .flatMap((charge: any) => charge.lines.flatMap((l: any) => (l.finishedGoods ?? [])
      .filter((v: FinishedLandedValue) => v.lotId === m.lotId && v.itemId === m.itemId))))
}

function line(s: State, m: Movement) {
  if (!m.lotId) return undefined
  const valuation = s.costValuations
    .filter((v) => v.status === 'approved' && v.lines.some((l: any) => l.lotId === m.lotId && l.itemId === m.itemId))
    .at(-1)
  return valuation?.lines.find((l: any) => l.lotId === m.lotId && l.itemId === m.itemId)
}
export function valuedRate(s: State, m: Movement, { landed = true } = {}): bigint {
  const value = line(s, m)
  const base = value ? decimal(value.unitCost) : m.unitCost
  const additions = landed ? landedValues(s, m) : []
  if (!additions.length) return base
  return base + divide(additions.reduce((n, v) => n + decimal(v.amount, 'landed amount', { signed: true }), 0n), decimal(additions[0].quantity))
}
// Allocate the at-most-micro-dollar rate residual by cumulative lot balance.
// Differences telescope, so partial issues, transfers, returns and reversals
// conserve the exact approved lot value rather than rounding each leg afresh.
export function residualAt(residual: bigint, balance: bigint, quantity: bigint) {
  const value = residual * balance,
    sign = value < 0n ? -1n : 1n,
    abs = value < 0n ? -value : value
  return quantity ? sign * ((abs + quantity / 2n) / quantity) : 0n
}

type ShipmentFreight = { quantity: bigint; amount: bigint; returnedQuantity: bigint; returnedAmount: bigint }

// Internal legs offset even while other units ship. Returns instead restore
// their exact shipment's freight, and reversals negate the original posting.
// After a stock addition, use the resulting on-hand value for later outflows.
function landedMovementAmount(s: State, movement: Movement, value: FinishedLandedValue) {
  const charge = decimal(value.amount, 'landed amount', { signed: true })
  const quantity = decimal(value.quantity)
  if (isLandedInternal(movement.kind)) return landedShare(charge, movement.quantity, quantity)

  let stock = 0n, freight = 0n, basisQuantity = 0n, basisFreight = 0n
  const posted = new Map<string, bigint>()
  const shipments = new Map<string, ShipmentFreight>()
  const returns = new Map<string, ShipmentFreight>()
  for (const m of s.movements) {
    if (m.sequence > movement.sequence) break
    if (m.itemId !== movement.itemId || m.lotId !== movement.lotId || isLandedInternal(m.kind)) continue
    const remaining = stock + m.quantity
    let amount = 0n
    if (m.id === value.movementId) {
      amount = charge
    } else if (m.reversesId && posted.has(m.reversesId)) {
      amount = -posted.get(m.reversesId)!
      const source = returns.get(m.reversesId)
      if (source) {
        source.returnedQuantity += m.quantity
        source.returnedAmount += amount
      }
    } else if (m.documentKind === 'returns') {
      const sourceId = s.returns.find(r => r.id === m.documentId)?.sources?.find((r: any) => r.returnMovementId === m.id)?.shipmentMovementId
      const source = shipments.get(sourceId)
      if (source) {
        source.returnedQuantity += m.quantity
        amount = landedShare(source.amount, source.returnedQuantity, source.quantity) - source.returnedAmount
        source.returnedAmount += amount
        returns.set(m.id, source)
      }
    } else if (m.quantity < 0n && basisQuantity > 0n) {
      amount = landedShare(basisFreight, remaining, basisQuantity) - freight
    }
    if (m.kind === 'shipment') shipments.set(m.id, { quantity: -m.quantity, amount: -amount, returnedQuantity: 0n, returnedAmount: 0n })
    posted.set(m.id, amount)
    stock = remaining
    freight += amount
    if (m.quantity > 0n || m.reversesId) {
      basisQuantity = stock
      basisFreight = freight
    }
    if (m.id === movement.id) return amount
  }
  return 0n
}

export function valuedAmount(s: State, m: Movement, { landed = true } = {}): bigint {
  const value = line(s, m)
  const additions = landed ? landedValues(s, m) : []
  let amount = times(m.quantity, m.unitCost)
  if (value) {
    let before = 0n
    for (const prior of s.movements) {
      if (prior.sequence >= m.sequence) break
      if (prior.itemId === m.itemId && prior.lotId === m.lotId) before += prior.quantity
    }
    const residual = decimal(value.roundingResidual ?? '0', 'rounding residual', { signed: true })
    const quantity = decimal(value.quantity)
    amount = times(m.quantity, decimal(value.unitCost)) + residualAt(residual, before + m.quantity, quantity) - residualAt(residual, before, quantity)
  }
  for (const addition of additions) amount += landedMovementAmount(s, m, addition)
  return amount
}
