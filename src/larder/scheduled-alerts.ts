import { usTimeZones } from './business'
import { decimal, format, max } from './decimal'
import { outstandingPurchaseLines } from './follow-up-criteria'
import { acceptedPurchases } from './follow-up-material'
import { bump, fresh, get, list, newId, oneOf, row, text, type Actor, type Context, type Row, type State } from './model'
import { fail, forbidden } from './problem'
import { roles } from './roles'
import { localGrid } from './scheduling/calendars'
import { effectiveScope, scopeOf } from './scope'
import { availableAt } from './stock'
import type { CatalogLocation } from './catalog-fields'

const kinds = ['low-stock', 'overdue-po'] as const
type Kind = typeof kinds[number]
type Person = NonNullable<Context['people']>[number]
type Audience = { kind: 'person' | 'role'; value: string }
type Policy = Row & {
  kind: Kind; enabled: boolean; timeZone: string; weekdays: number[]; startsAt: string; endsAt: string
  recipient: Audience; escalation: Audience; escalateAfterMinutes: number
}
type Source =
  | { kind: 'low-stock'; key: string; itemId: string; locationId: string; title: string; available: string; threshold: string; unit: string }
  | { kind: 'overdue-po'; key: string; poId: string; title: string; dueOn: string }
type CurrentSource = Source & { outstanding?: ReturnType<typeof outstandingPurchaseLines> }
type Notice = { at: string; recipientIds: string[]; by: string; source?: Source }
type Occurrence = Row & {
  source: Source; policyId: string; initial: Notice; escalation: Notice | null
  snoozedUntil: string | null; closedAt: string | null; closure?: 'resolved' | 'restored'
  overdueLineIds?: string[]
}

export const canManageAlerts = (actor: Actor) => !actor.agentDoor && ['owner', 'manager'].includes(actor.role) && scopeOf(actor).locations === null
const canSeeSource = (locations: string[] | null, source: Source) =>
  locations === null || (source.kind === 'low-stock' && locations.includes(source.locationId))
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
const timestamp = (now: string, delay: number) => new Date(Date.parse(now) + delay * 60_000).toISOString()
const policies = (s: State) => s.alertPolicies as Policy[]
const openOccurrences = (s: State) => (s.alertOccurrences as Occurrence[]).filter(x => !x.closedAt)

function duration(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 15 || value > 10_080)
    return fail('INPUT', `${label} must be a whole number from 15 to 10,080 minutes.`)
  return value
}

function clock(value: unknown, label: string) {
  const time = text(value, label, 5)
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('INPUT', `${label} must be a time in HH:MM format.`)
  return time
}

function audience(value: any, people: Person[], pausedAudience?: Audience): Audience {
  const kind = oneOf(value?.kind, ['person', 'role'] as const, 'recipient type')
  if (kind === 'role') return { kind, value: oneOf(value?.value, roles.filter(role => role !== 'agent'), 'recipient role') }
  const id = text(value?.value, 'recipient', 100)
  if (pausedAudience?.kind === 'person' && pausedAudience.value === id) return { kind, value: id }
  if (!people.some(p => p.id === id && p.role !== 'agent')) fail('INPUT', 'Choose an active team member.')
  return { kind, value: id }
}

export function alertCommand(c: Context, type: string, p: any): Row | undefined {
  if (!['alert.save', 'alert.snooze', 'alert.check'].includes(type)) return
  if (!canManageAlerts(c.actor)) forbidden('Only an owner or manager with access to all locations can manage alerts.')
  if (type === 'alert.check') return { id: c.commandId, version: 1, recorded: recordDueAlerts(c.s, c.now, c.people ?? [], c.actor.id) }
  if (type === 'alert.snooze') {
    const entry = get(c.s, 'alertOccurrences', p.occurrenceId, 'alert occurrence') as Occurrence
    fresh(entry, p.version)
    const policy = get(c.s, 'alertPolicies', entry.policyId) as Policy
    if (!policy.enabled || entry.closedAt || entry.escalation || !sources(c.s, policy.kind, c.now).has(entry.source.key))
      fail('STATE', 'Only an open alert awaiting escalation can be snoozed.')
    return bump(entry, { snoozedUntil: timestamp(c.now, duration(p.minutes, 'Snooze duration')) })
  }
  const kind = oneOf(p.kind, kinds, 'alert type')
  const current = policies(c.s).find(policy => policy.kind === kind)
  fresh(current ?? { id: kind, version: 0 }, p.version)
  const weekdays = [...new Set(list<number>(p.weekdays, 'working days', 7))]
  if (!weekdays.every(d => Number.isInteger(d) && d >= 0 && d <= 6)) fail('INPUT', 'Choose valid working days.')
  const startsAt = clock(p.startsAt, 'Working hours start'), endsAt = clock(p.endsAt, 'Working hours end')
  if (startsAt >= endsAt) fail('INPUT', 'Working hours must start and end on the same day, with end after start.')
  if (typeof p.enabled !== 'boolean') fail('INPUT', 'Choose whether alerts are enabled.')
  const data = {
    kind, enabled: p.enabled, timeZone: oneOf(p.timeZone, usTimeZones, 'US time zone'),
    weekdays: weekdays.sort(), startsAt, endsAt,
    recipient: audience(p.recipient, c.people ?? [], p.enabled ? undefined : current?.recipient),
    escalation: audience(p.escalation, c.people ?? [], p.enabled ? undefined : current?.escalation),
    escalateAfterMinutes: duration(p.escalateAfterMinutes, 'Escalation delay'), updatedBy: c.actor.id, updatedAt: c.now,
  }
  return current ? bump(current, data) : row(c, 'alertPolicies', data)
}

function sources(s: State, kind: Kind, now: string): Map<string, CurrentSource> {
  const found = new Map<string, CurrentSource>()
  if (kind === 'overdue-po') {
    const accepted = acceptedPurchases(s)
    for (const po of s.purchaseOrders) {
      if (po.status === 'draft') continue
      const outstanding = outstandingPurchaseLines(po, accepted)
      if (outstanding.length) found.set(po.id, { kind, key: po.id, poId: po.id, dueOn: outstanding[0].dueOn,
        title: `${po.reference} is overdue`, outstanding })
    }
  } else {
    const locations = new Map(s.locations.map(l => [l.id, l]))
    for (const item of s.items) {
      if (item.archived) continue
      for (const setting of (item.catalogLocations ?? []) as CatalogLocation[]) {
        const location = locations.get(setting.locationId)
        const threshold = max(decimal(setting.reorderPoint ?? '0'), max(decimal(setting.minStock ?? '0'), decimal(setting.safetyStock ?? '0')))
        if (!location || threshold <= 0n) continue
        const available = availableAt(s, item.id, location.id, now.slice(0, 10))
        if (available >= threshold) continue
        const key = `${item.id}:${location.id}`
        found.set(key, { kind, key, itemId: item.id, locationId: location.id, title: `${item.name} is low at ${location.name}`, available: format(available), threshold: format(threshold), unit: item.baseUnit })
      }
    }
  }
  return found
}

function closeResolved(now: string, open: Occurrence[], current: (kind: Kind) => Map<string, CurrentSource>) {
  let closed = 0
  for (const entry of open) {
    const source = current(entry.source.kind).get(entry.source.key)
    // A revised date leaves a tracked obligation open. Future lines that
    // have never been overdue cannot hold an otherwise resolved alert open.
    if (source && (!entry.overdueLineIds || source.outstanding?.some(line => entry.overdueLineIds!.includes(line.id)))) continue
    bump(entry, { closedAt: now, closure: 'resolved' })
    closed++
  }
  return closed
}

function sourceLookup(s: State, now: string) {
  const cache = new Map<Kind, Map<string, CurrentSource>>()
  return (kind: Kind) => {
    if (!cache.has(kind)) cache.set(kind, sources(s, kind, now))
    return cache.get(kind)!
  }
}

// A receipt or a stock recovery can clear an occurrence between two ticks.
// Retain that transition in the same batch as the business command.
export function observeAlertResolutions(c: Context) {
  closeResolved(c.now, openOccurrences(c.s), sourceLookup(c.s, c.now))
}

export function recordDueAlerts(s: State, now: string, people: Person[], by: string) {
  const open = openOccurrences(s), current = sourceLookup(s, now)
  const closed = closeResolved(now, open, current)
  const memberships = new Map(s.roles.map(r => [r.id, r])), customRoles = new Map(s.customRoles.map(r => [r.id, r]))
  const eligible = people.filter(p => p.role !== 'agent').map(p => {
    const member = memberships.get(p.id)
    return { ...p, locations: effectiveScope(member, customRoles.get(member?.customRoleId), s.locations).locations }
  })
  const recipients = (target: Audience, source: Source) => eligible.filter(p => canSeeSource(p.locations, source) &&
    (target.kind === 'person' ? p.id === target.value : p.role === target.value)).map(p => p.id).sort()
  let initial = 0, escalated = 0, updated = 0
  for (const policy of policies(s)) {
    if (!policy.enabled) continue
    const [local] = localGrid(policy.timeZone, Date.parse(now), 1)
    if (!policy.weekdays.includes(local.weekday) || local.minute < minutes(policy.startsAt) || local.minute >= minutes(policy.endsAt)) continue
    const pending = new Map(open.filter(x => x.policyId === policy.id && !x.closedAt).map(x => [x.source.key, x]))
    for (const { outstanding, ...source } of current(policy.kind).values()) {
      if (source.kind === 'overdue-po' && source.dueOn >= local.day) continue
      const overdueLineIds = outstanding?.filter(line => line.dueOn < local.day).map(line => line.id)
      const entry = pending.get(source.key)
      if (!entry) {
        const recipientIds = recipients(policy.recipient, source)
        if (!recipientIds.length) continue
        s.alertOccurrences.push({ id: newId(), version: 1, createdAt: now, createdBy: by, policyId: policy.id, source,
          initial: { at: now, recipientIds, by }, escalation: null, snoozedUntil: null, closedAt: null,
          ...(overdueLineIds ? { overdueLineIds } : {}) })
        initial++
        continue
      }
      if (overdueLineIds?.some(id => !entry.overdueLineIds?.includes(id))) {
        bump(entry, { overdueLineIds: [...new Set([...(entry.overdueLineIds ?? []), ...overdueLineIds])] })
        updated++
      }
      if (!entry.escalation && (!entry.snoozedUntil || entry.snoozedUntil <= now) && timestamp(entry.initial.at, policy.escalateAfterMinutes) <= now) {
        const recipientIds = recipients(policy.escalation, source)
        if (!recipientIds.length) continue
        bump(entry, { escalation: { at: now, recipientIds, by, source } })
        escalated++
      }
    }
  }
  return { initial, escalated, closed, updated }
}

export function alertView(s: State, actor: Actor) {
  const manage = canManageAlerts(actor), { locations } = scopeOf(actor)
  const profile = s.businessProfiles[0]
  const visible = actor.agentDoor || actor.role === 'agent' ? [] : (s.alertOccurrences as Occurrence[]).filter(x => canSeeSource(locations, x.source))
  return {
    canManageAlerts: manage,
    alertDefaults: manage && profile ? { timeZone: profile.timeZone, weekdays: profile.workingWeek } : null,
    alertPolicies: manage ? policies(s) : [],
    alertOccurrences: manage ? visible : [],
    myAlerts: visible.flatMap(entry => ([['alert', entry.initial], ['escalation', entry.escalation]] as const)
      .flatMap(([stage, notice]) => notice?.recipientIds.includes(actor.id) ? [{
        id: `${entry.id}:${stage}`, stage, at: notice.at, source: notice.source ?? entry.source, closedAt: entry.closedAt, closure: entry.closure,
      }] : [])),
  }
}
