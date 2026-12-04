import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { collections, type Context, type State } from '../model'

// Stored record JSON omits absent object fields. Use that same shape when a
// command plans against records it has changed but has yet to commit.
function persistedRecord(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(persistedRecord)
  if (value !== null && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    if (prototype === Object.prototype || prototype === null) {
      return Object.fromEntries(Object.entries(value)
        .filter(([, field]) => field !== undefined)
        .map(([key, field]) => [key, persistedRecord(field)]))
    }
  }
  return value
}

export function planningDigest(s: State, people: Context['people']) {
  const records = Object.fromEntries(collections
    .filter(kind => !['schedulePlans', 'replenishmentPlans', 'approvalPolicies', 'approvalDelegations', 'approvalSignatures'].includes(kind))
    .map(kind => [kind, s[kind].map(persistedRecord)]))
  return sha256(canonicalJson({ records,
    movements: s.movements.map(m=>({...m,quantity:String(m.quantity),unitCost:String(m.unitCost)})),
    reservations:s.reservations.map(r=>({...r,quantity:String(r.quantity)})), people }))
}
