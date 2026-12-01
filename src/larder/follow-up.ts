// Owned human follow-up changes responsibility/history, never operational facts.
import { attach } from './attachments'
import { caseSources } from './follow-up-criteria'
import { liveSubscription, webhookCaseKind, webhookOwner, type DeliveryAttempt } from './production-webhooks'
import { caseStatus } from './follow-up-state'
import { allow } from './roles'
import { fail, forbidden } from './problem'
import { bump, date, fresh, list, row, text, type Context, type Row, type State } from './model'

export const caseHumanRoles = ['owner', 'manager', 'sales', 'planner', 'buyer', 'engineer', 'production', 'operator', 'warehouse', 'quality', 'accounts'] as const
export const caseHumanRoleSql = caseHumanRoles.map(role => `'${role}'`).join(',')
const dueDate = (value: unknown) => {
  const on = date(value, 'due date')
  if (new Date(`${on}T00:00:00Z`).toISOString().slice(0, 10) !== on) fail('INPUT', 'Use a real UTC calendar date.', { field: 'dueOn' })
  return on
}

export function followUps(c: Context, type: string, p: any): Row | undefined {
  if (!['exception.assign', 'exception.followUp', 'exception.escalate'].includes(type)) return
  const key = text(p.key, 'case', 500), today = c.now.slice(0, 10)
  const existing = c.s.followUps.find(f => f.key === key)
  const source = existing?.source ?? caseSources(c.s, today).find(x => x.key === key) ?? fail('NOT_FOUND', 'That case is no longer open.')
  if (source.kind === webhookCaseKind) webhookOwner(c.actor)
  if (caseStatus(c.s, source, today) === 'closed') fail('CASE_CLOSED', 'This case is satisfied. Its history remains available.')
  if (existing) fresh(existing, p.version)
  else if (p.version !== 0) fail('STALE', 'Reload this case before assigning it.')
  const note = text(p.note, 'follow-up note', 1000)
  const event = { at: c.now, by: c.actor.id, commandId: c.commandId, note }
  if (type === 'exception.assign') {
    allow(c, ['manager'])
    const data = { key, source, ownerId: text(p.ownerId, 'follow-up owner', 100), escalationOwnerId: text(p.escalationOwnerId, 'escalation owner', 100),
      dueOn: dueDate(p.dueOn), nextAction: text(p.nextAction, 'next action', 1000), observedStatus: 'following up' }
    if (source.kind === webhookCaseKind && (data.ownerId !== c.actor.id || data.escalationOwnerId !== c.actor.id))
      fail('INPUT', 'Assign webhook follow-up and escalation to the owner.')
    const history = [...(existing?.history ?? []), { ...event, type: 'assigned', ownerId: data.ownerId, escalationOwnerId: data.escalationOwnerId, dueOn: data.dueOn, nextAction: data.nextAction, evidence: [] }]
    return existing ? bump(existing, { ...data, history }) : row(c, 'followUps', { ...data, history })
  }
  if (!existing) fail('NOT_ASSIGNED', 'An owner or manager must assign this case first.')
  if (type === 'exception.escalate') allow(c, ['manager'])
  else if (!['owner', 'manager'].includes(c.actor.role) && (existing!.ownerId !== c.actor.id || !caseHumanRoles.includes(c.actor.role as typeof caseHumanRoles[number]))) forbidden('Only the current assignee or an owner/manager records follow-up.')
  if (p.evidence !== undefined && !Array.isArray(p.evidence)) fail('INPUT', 'Evidence must be a list of files.')
  const evidence = p.evidence?.length ? list(p.evidence, 'evidence', 5).map(file => attach(c, file)) : []
  if (type === 'exception.escalate') return bump(existing!, { history: [...existing!.history, { ...event, type: 'escalated', ownerId: existing!.escalationOwnerId, evidence }] })
  const dueOn = dueDate(p.dueOn), nextAction = text(p.nextAction, 'next action', 1000)
  return bump(existing!, { dueOn, nextAction, history: [...existing!.history, { ...event, type: 'follow-up', dueOn, nextAction, evidence }] })
}

// Completed attempts leave machine evidence in the same transaction as the
// case. Attribution and ownership are independent: the Worker observed the
// outcome, while the subscribing owner is responsible for follow-up.
export function observeWebhookFollowUp(s: State, delivery: Row, now: string) {
  const subscription = s.webhookSubscriptions.find(r => r.id === delivery.subscriptionId)!
  const key = `${webhookCaseKind}:${delivery.id}`, existing = s.followUps.find(f => f.key === key)
  const attempt: DeliveryAttempt = delivery.attempts.at(-1)
  const acknowledged = attempt.outcome === 'acknowledged'
  if (!existing && acknowledged) return
  if (existing && s.retentionHolds.some(h => h.active && h.kind === 'followUps' && h.recordId === existing.id)) return
  const note = attempt.httpStatus !== undefined ? `Receiver returned HTTP ${attempt.httpStatus}.`
    : attempt.outcome === 'receiver-unavailable' ? 'The receiver configuration is unavailable.'
      : 'The attempt ended without confirmed acknowledgment.'
  const event = { type: acknowledged ? 'closed' : 'delivery-attempt', at: now, by: null, note, evidence: [],
    deliveryAttempt: { number: attempt.number, eventId: delivery.eventId, outcome: attempt.outcome, httpStatus: attempt.httpStatus ?? null } }
  if (existing) {
    const due = !acknowledged && existing.dueOn < now.slice(0, 10) && existing.escalatedDueOn !== existing.dueOn
    const history: Row['history'] = [...existing.history, event]
    if (due) history.push({ type: 'escalated', at: now, by: null, note: 'Due follow-up recorded in app', evidence: [], ownerId: existing.escalationOwnerId })
    return bump(existing, { history, observedStatus: acknowledged ? 'closed' : 'following up', ...(due ? { escalatedDueOn: existing.dueOn } : {}) })
  }
  const work = s.workOrders.find(w => w.id === delivery.workOrderId)
  const source = { key, kind: webhookCaseKind, title: `Webhook delivery failed · ${subscription.name}`,
    detail: note, id: delivery.id, view: 'settings/webhooks',
    criteria: 'This delivery closes when the receiver acknowledges the same event with a successful HTTP response.',
    related: work ? [{ kind: 'workOrders', id: work.id, reference: work.reference }] : [] }
  const saved = { id: crypto.randomUUID(), version: 1, key, source, createdAt: now, createdBy: null,
    ownerId: subscription.createdBy, escalationOwnerId: subscription.createdBy, dueOn: now.slice(0, 10),
    nextAction: liveSubscription(s, delivery) ? 'Inspect the receiver response and retry the event.' : 'Review the inactive receiver and its last delivery attempt.',
    observedStatus: 'following up', history: [event] }
  s.followUps.push(saved)
  return saved
}
