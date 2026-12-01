import { fail } from '../problem'
import type { Context, State } from '../model'

// The first close locks its whole opening history; later closes extend that cutoff.
export function closedCostPeriod(s: State, at: string) {
  const day = at.slice(0, 10)
  return s.costPeriods.find(period => day <= period.through)
}

export function requireOpenCostDate(s: State, at: string) {
  const period = closedCostPeriod(s, at)
  if (period) fail('PERIOD_LOCKED', 'That costing date is closed. Record an approved correction in the current period.', { month: period.month })
}

export function guardCostPeriod(c: Context, before: State, payload: any) {
  if (!before.costPeriods.length) return
  for (const movement of c.s.movements.slice(before.movements.length)) requireOpenCostDate(before, movement.createdAt)
  for (const opening of c.s.openings.slice(before.openings.length)) requireOpenCostDate(before, opening.countedOn)
  if (c.type === 'import.undo') {
    for (const movement of before.movements.filter(m => m.importId === payload.importId)) requireOpenCostDate(before, movement.createdAt)
  }
  if (c.type === 'time.decide' && payload.decision === 'approve') {
    for (const s of [before, c.s]) {
      const entry = s.timeEntries.find(e => e.id === payload.entryId)
      if (entry) requireOpenCostDate(before, entry.startedAt)
    }
  }
}
