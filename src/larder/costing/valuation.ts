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
export function valuedAmount(s: State, m: Movement, { landed = true } = {}): bigint {
  const value = line(s, m)
  const additions = landed ? landedValues(s, m) : []
  if (!value && !additions.length) return times(m.quantity, m.unitCost)
  let before = 0n, landedBefore = 0n
  for (const prior of s.movements) {
    if (prior.sequence >= m.sequence) break
    if (prior.itemId !== m.itemId || prior.lotId !== m.lotId) continue
    before += prior.quantity
    if (additions.length && !isLandedInternal(prior.kind)) landedBefore += prior.quantity
  }
  let amount = times(m.quantity, m.unitCost)
  if (value) {
    const residual = decimal(value.roundingResidual ?? '0', 'rounding residual', { signed: true })
    const quantity = decimal(value.quantity)
    amount = times(m.quantity, decimal(value.unitCost)) + residualAt(residual, before + m.quantity, quantity) - residualAt(residual, before, quantity)
  }
  // Internal legs offset at the same rate even when another location ships
  // while stock is in transit. Only net consumption affects the COGS split.
  const internal = isLandedInternal(m.kind)
  for (const v of additions) {
    const charge = decimal(v.amount, 'landed amount', { signed: true }), quantity = decimal(v.quantity)
    amount += internal ? landedShare(charge, m.quantity, quantity)
      : landedShare(charge, landedBefore + m.quantity, quantity) - landedShare(charge, landedBefore, quantity)
  }
  return amount
}
