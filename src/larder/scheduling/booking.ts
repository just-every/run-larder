import { bump, get, row, type Context, type Row, type State } from '../model'
import type { ScheduledOperation } from './finite'
import { planningDigest } from './fingerprint'
import { calendarMask, localGrid } from './calendars'

export function adoptionProblem(c: Context, plan: Row): { code: string; message: string } | null {
  if (plan.inputDigest !== planningDigest(c.s, c.people) || plan.day !== c.now.slice(0, 10) || Date.parse(plan.after.startsAt) < Date.parse(c.now)) return { code: 'STALE', message: 'Planning inputs, live people or planning window changed. Prepare a fresh scenario.' }
  if (plan.after.unscheduled.some((u: any) => !plan.before.unscheduled.some((b: any) => b.workOrderId === u.workOrderId && b.sequence === u.sequence && b.reason === u.reason) || plan.changes.some((ch: any) => ch.workOrderId === u.workOrderId)) || plan.after.protectionConflicts?.length || plan.protectionConflicts.length) return { code: 'CAPACITY', message: 'An infeasible or protected operation prevents adoption; nothing was booked.' }
  if (plan.inventoryUnavailable?.length || plan.alternateSuppliers?.length) return { code: 'POLICY', message: 'Speculative inventory and supplier assumptions cannot authorize stock or spending. Realize them through their existing approved doors, then compare again.' }
  return null
}

// Shared by manual and delegated adoption; grant paths never apply scenario
// changes, overtime, work drafts, stock or any other business mutation.
export function bookIntervals(c: Context, plan: Row, reason: string, approvedBy: string, automatic?: { grantId: string; grantVersion: number }) {
  const committed = new Set<string>()
  for (const old of c.s.scheduleBookings.filter(b => b.status === 'active')) {
    if (old.kind === 'quote-promise') for (const op of old.operations) committed.add(op.key)
    else bump(old, { status: 'superseded', supersededBy: plan.id })
  }
  const booking = row(c, 'scheduleBookings', { status: 'active', planId: plan.id, asOf: plan.asOf, days: plan.days, operations: plan.after.operations.filter((op: ScheduledOperation) => !committed.has(op.key)), approvedBy, approvedAt: c.now, reason, ...(plan.decisionClassification ? { classification: plan.decisionClassification } : {}), ...(automatic ? { automatic: true, ...automatic, commandId: c.commandId } : {}) })
  return bump(plan, { status: 'adopted', bookingId: booking.id, bookingVersion: booking.version, decidedBy: approvedBy, decidedAt: c.now, note: reason,
    ...(automatic ? { semantics: 'Automatic internal intervals under a recorded human grant; no stock, customer date, spend, calendar, assignment or outbound authority.', autoApplication: { ...automatic, approverId: approvedBy, commandId: c.commandId, at: c.now, before: plan.before.operations, after: plan.after.operations, displacement: plan.effects } } : {}) })
}

export function bookQuoteIntervals(c: Context, order: Row, review: Row, option: Row, operations: ScheduledOperation[]) {
  const source = { kind: 'quote-promise', orderId: order.id, optionId: option.id, shipDate: option.shipDate }
  const decision = { decidedBy: c.actor.id, decidedAt: c.now }
  const plan = row(c, 'schedulePlans', { ...source, ...decision, status: 'adopted', name: `Ship date for ${order.reference}`, asOf: review.asOf, days: review.days, after: { operations } })
  const booking = row(c, 'scheduleBookings', { ...source, status: 'active', planId: plan.id, asOf: review.asOf, days: review.days, operations, approvedBy: c.actor.id, approvedAt: c.now, reason: `Accepted ${option.name} for ${order.reference}.` })
  Object.assign(plan, { bookingId: booking.id, bookingVersion: booking.version })
  return booking
}

export function withinRegularShifts(s: State, operations: ScheduledOperation[], asOf: string, days: number) {
  const from = Math.ceil(Date.parse(asOf) / 60000) * 60000
  const masks = new Map<string, Uint8Array>()
  const mask = (calendar: Row) => {
    if (!masks.has(calendar.id)) masks.set(calendar.id, calendarMask({ ...calendar, overtimeWindows: [] }, localGrid(calendar.timeZone, from, days * 1440), from))
    return masks.get(calendar.id)!
  }
  return operations.every(op => {
    const machine = mask(get(s, 'machineCalendars', op.machineId)), labor = mask(get(s, 'laborCalendars', op.laborId))
    return op.intervals.every(span => {
      for (let at = Date.parse(span.startsAt); at < Date.parse(span.endsAt); at += 60000) {
        const i = (at - from) / 60000
        if (!machine[i] || !labor[i]) return false
      }
      return true
    })
  })
}
