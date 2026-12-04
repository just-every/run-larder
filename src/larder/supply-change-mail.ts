import type { Bindings } from '../auth.server'
import branding from 'virtual:larder-branding'
import { operatorMail } from '../mail.server.mjs'
import { sendDevelopment } from '../modules/mail/src/development/index.mjs'
import type { MailMessage, MailSender } from '../modules/operator-auth/index.mjs'
import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index'
import { auditEntries } from './audit'
import { commandTime } from './clock'
import { decimal, format } from './decimal'
import { bump, fresh, get, oneOf, text, type Actor, type Context } from './model'
import { fail, forbidden } from './problem'
import { confirmationSources } from './purchasing'
import { scopeOf } from './scope'
import { refuseHidden, visibleState } from './scope-view'
import { authority, commit, load } from './storage'
import { cancellationOrderedQuantity, currentSupplyChange } from './supply-changes'

export const supplyChangeSend = 'supply.change.send'
export const supplyChangeConfirmCancellation = 'supply.change.confirmCancellation'

export function allowSupplyChangeCommunication(actor: Actor) {
  if (actor.agentDoor || !['owner', 'manager', 'buyer'].includes(actor.role)) forbidden()
}

export function scopeSupplyChangeCommunication(s: Context['s'], actor: Actor, p: any) {
  if (scopeOf(actor).locations !== null) refuseHidden([p.poId, p.approvalId], visibleState(s, scopeOf(actor)).hidden)
}

const labels = { expedite: 'Expedite', defer: 'Defer', cancel: 'Cancel' }
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

type Dispatch = { sender: MailSender; message: MailMessage; approvalId: string; provider: string }

function approvedChange(c: Context, p: any) {
  scopeSupplyChangeCommunication(c.s, c.actor, p)
  const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order')
  const approval = get(c.s, 'approvals', p.approvalId, 'supply-change approval')
  if (approval.category !== 'supply-change' || approval.decision !== 'approved' || approval.subjectKind !== 'purchaseOrders' || approval.subjectId !== po.id)
    fail('STATE', 'Choose an approved supply change on this purchase order.')
  return { po, approval }
}

export function confirmSupplyChangeCancellation(c: Context, p: any) {
  const { po, approval } = approvedChange(c, p)
  fresh(approval, p.version)
  if (approval.recommendation.kind !== 'cancel' || !approval.delivery || approval.cancellationConfirmation)
    fail('STATE', 'Choose a sent cancellation awaiting supplier acknowledgment.')
  const orderedQuantity = format(decimal(p.orderedQuantity, 'supplier-confirmed ordered quantity'))
  if (orderedQuantity !== cancellationOrderedQuantity(approval))
    fail('INPUT', 'The supplier-confirmed ordered quantity must match the approved cancellation.')
  const source = oneOf(p.source, confirmationSources, 'source')
  const reference = text(p.supplierReference, 'supplier reference', 120)
  bump(approval, { cancellationConfirmation: { orderedQuantity, source, reference, by: c.actor.id, at: c.now } })
  return { id: approval.id, version: approval.version, poId: po.id }
}

export async function prepareSupplyChangeMail(env: Bindings, c: Context, p: any) {
  if (Object.keys(p).some(k => !['poId', 'approvalId', 'recipient'].includes(k))) fail('INPUT', 'Choose the purchase order and its approved change.')
  const { po, approval } = approvedChange(c, p)
  let dispatch: Dispatch | undefined
  if (!approval.delivery) {
    const rec = approval.recommendation
    if (!currentSupplyChange(po, approval, c.now.slice(0, 10))) fail('STALE', 'The approved change no longer matches the purchase order or its requested date has passed. Review the current terms.')
    const local = env.AUTH_LOCAL === 'true' && env.MAIL_PROVIDER === 'development'
    const provider = env.MAIL_PROVIDER
    if (!provider || provider === 'none' || env.RER_DEMO === '1' || (provider === 'development' && !local))
      return fail('MAIL_UNAVAILABLE', 'Supplier mail is off. Configure a mail provider before sending.')
    let sender: MailSender | undefined
    try { sender = operatorMail(env) } catch { fail('MAIL_UNAVAILABLE', 'Check the configured supplier mail provider before sending.') }
    if (!sender) return fail('MAIL_UNAVAILABLE', 'Configure a mail provider before sending.')

    const supplier = get(c.s, 'parties', po.supplierId, 'supplier')
    if (supplier.kind === 'customer') fail('STATE', 'Restore the purchase order contact as a supplier before sending.')
    if (p.recipient !== undefined && p.recipient !== supplier.email) fail('STALE', 'The supplier email changed. Review the current recipient.')
    const lineIndex = po.lines.findIndex((l: any) => l.id === rec.lineId)
    const line = po.lines[lineIndex], item = get(c.s, 'items', line.itemId, 'item')
    const sku = approval.supplierTerms?.sku ?? item.sku, unit = approval.supplierTerms?.unit ?? item.baseUnit
    const action = labels[rec.kind as keyof typeof labels]
    const details = rec.kind === 'cancel'
      ? [`Revise total ordered quantity to ${cancellationOrderedQuantity(approval)} ${unit}.`, `Quantity cancelled in this approval: ${rec.quantity} ${unit}.`]
      : [`${action} ${rec.quantity} ${unit} to ${rec.requestedDate}.`, `Previous delivery date: ${rec.currentDate}.`]
    const paragraphs = [`Purchase order ${po.reference}, line ${lineIndex + 1} (${sku}).`, ...details, 'Please confirm this change.', branding.name]
    const message: MailMessage = {
      deliveryId: `larder-supply-change-${approval.id}`,
      from: env.MAIL_FROM || (local ? 'larder@example.test' : ''),
      to: [supplier.email || ''],
      subject: `${po.reference}: ${action.toLowerCase()} purchase order line ${lineIndex + 1}`,
      text: paragraphs.join('\n'),
      html: paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join(''),
      headers: {},
    }
    try { await sendDevelopment({ provider: 'development', mode: 'development' }, message) }
    catch { fail('MAIL_ADDRESS', 'Check the supplier email address and the configured sender before sending.') }
    bump(approval, { delivery: { status: local ? 'local' : 'uncertain', message, provider, providerMessageId: null, requestedBy: c.actor.id, requestedAt: c.now } })
    if (local) c.localMail = message
    else dispatch = { sender, message, approvalId: approval.id, provider }
  }
  return { result: { id: approval.id, version: approval.version, poId: po.id }, dispatch }
}

// A provider call can follow only the winning commit. If the Worker stops at
// any point after that commit, the durable outcome remains uncertain.
export async function finishSupplyChangeMail(env: Bindings, actor: Actor, dispatch: Dispatch) {
  const fence = authority(actor)
  const live = await env.DB.prepare(`SELECT 1 AS ok WHERE (${fence.sql})`).bind(...fence.params).first()
  let outcome: Awaited<ReturnType<MailSender['send']>>
  if (!live) outcome = { status: 'rejected', provider: dispatch.provider, providerMessageId: null, code: 'authority_changed' }
  else try {
    outcome = await dispatch.sender.send(dispatch.message)
  } catch (error) {
    const invalid = error instanceof Error && error.name === 'MailValidationError'
    outcome = { status: invalid ? 'rejected' : 'uncertain', provider: dispatch.provider, providerMessageId: null, code: invalid ? 'invalid_mail' : 'transport_uncertain' }
  }
  const type = 'supply.change.delivery'
  for (let attempt = 0; attempt < 8; attempt++) {
    const before = await load(env.DB)
    const c: Context = { s: structuredClone(before), actor, commandId: `mail:${dispatch.approvalId}`, now: commandTime(), attachments: [] }
    const approval = get(c.s, 'approvals', dispatch.approvalId)
    const delivery = approval.delivery
    bump(approval, { delivery: { ...delivery, ...outcome, finishedAt: c.now } })
    try {
      await commit(env.DB, c, before, type, sha256(canonicalJson(outcome)), { id: approval.id }, auditEntries(c, before, type, {}))
      return
    } catch (error) {
      if ((await load(env.DB)).version === before.version || attempt === 7) throw error
    }
  }
}
