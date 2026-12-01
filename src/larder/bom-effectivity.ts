import type { State } from './model'

export const activeBom = (s: Pick<State, 'boms'>, itemId: string, on = new Date().toISOString().slice(0, 10)) =>
  s.boms.filter(b => b.itemId === itemId && ['active', 'scheduled'].includes(b.status) && (!b.effectiveOn || b.effectiveOn <= on))
    .sort((a, b) => (b.effectiveOn ?? '').localeCompare(a.effectiveOn ?? '') || b.revision - a.revision)[0]
