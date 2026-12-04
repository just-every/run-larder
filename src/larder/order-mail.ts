import type { Bindings } from '../auth.server'
import branding from 'virtual:larder-branding'
import { orderMailRecipient, sendOrderDocument } from './order-mail-transport.mjs'
import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index'
import { keepAttachment } from './attachments'
import { cents, decimal, format, times } from './decimal'
import { get, oneOf, row, type Actor, type Context, type State } from './model'
import { fail, forbidden } from './problem'
import { canAccessOrderMail } from './roles'
import { quoteDocumentTerms } from './sales-money'
import { commandTime } from './clock'
import { authority, recordOrderMailOutcome } from './storage'
import { purchaseDate } from './supplier-terms'

const kinds = ['quote', 'purchase-order'] as const
export type OrderMailKind = (typeof kinds)[number]
export type OrderMailReview = { email: string; subject: string; text: string; digest: string; alreadySubmitted: boolean }

export function authorizeOrderMail(actor: Actor, kind: unknown): OrderMailKind {
  const selected = oneOf(kind, kinds, 'document kind')
  if (!canAccessOrderMail(actor, selected))
    forbidden('Sending an order document requires the corresponding sales or purchasing role with unrestricted access.')
  return selected
}

const noResubmission = (status: string) => !['rejected', 'rate_limited'].includes(status)
const escape = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!))
const address = (a: { street: string; city: string; state: string; postalCode: string; country: string }) =>
  `${a.street}, ${a.city}, ${a.state} ${a.postalCode}, ${a.country}`

function currentOrderDocument(s: State, kind: OrderMailKind, id: unknown, today: string) {
  const quote = kind === 'quote'
  const order = get(s, quote ? 'salesOrders' : 'purchaseOrders', id, quote ? 'quote' : 'purchase order')
  if (quote ? order.status !== 'quote' : !['approved', 'confirmed', 'part received'].includes(order.status))
    fail('STATE', quote ? 'Only an open quote can be sent.' : 'Approve the purchase order before sending it. The order must still be open.')
  const quoteTerms = quote ? quoteDocumentTerms(order) : undefined
  if (quoteTerms?.validUntil && quoteTerms.validUntil < today) fail('QUOTE_EXPIRED', 'Review the customer terms again before sending this expired quote.')
  const party = get(s, 'parties', quote ? order.customerId : order.supplierId, 'recipient')
  const email = orderMailRecipient(party.email) ?? fail('RECIPIENT', 'Add a valid email address to this contact before sending.')
  const company = s.businessProfiles[0]
  const companyName = company?.legalName ?? branding.name
  const title = quote ? 'Quote' : 'Purchase order'
  const subject = `${title} ${order.reference}`.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ').slice(0, 200)
  const header = [
    companyName,
    ...(company ? [`Billing address: ${address(company.billingAddress)}`, ...(!quote ? [`Ship to: ${address(company.shippingAddress)}`] : [])] : []),
    subject,
    `${quote ? 'Customer' : 'Supplier'}: ${party.name}`,
    ...(quote && order.customerReference ? [`Customer reference: ${order.customerReference}`] : []),
    ...(quote && order.billingAddress ? [`Bill to: ${order.billingAddress}`] : []),
    ...(quote && order.shippingAddress ? [`Ship to: ${order.shippingAddress}`] : []),
    ...(!quote && order.supplierSnapshot?.terms ? [`Supplier terms: ${order.supplierSnapshot.terms}`] : []),
    ...(quote ? [`${quoteTerms?.reviewed ? 'Requested delivery' : 'Promised date'}: ${order.promiseDate}`] : []),
    ...(quoteTerms?.validUntil ? [`Valid through: ${quoteTerms.validUntil}`, `Payment terms: ${quoteTerms.paymentTerms}`] : []),
  ]
  const lines: string[][] = []
  const totals = new Map<string, bigint>()
  const money = quote ? cents : format
  for (const [index, line] of order.lines.entries()) {
    const item = get(s, 'items', line.itemId, 'item')
    const quantity = decimal(line.quantity)
    const supplierQuote = quote ? undefined : line.supplierQuote
    const quoteLine = quoteTerms?.lines[index]
    const currency = quoteTerms?.currency ?? supplierQuote?.currency ?? order.currency ?? 'USD'
    const unitPrice = quoteLine?.unitPrice ?? supplierQuote?.price ?? line.unitPrice
    const extension = quoteLine?.amount ?? times(quantity, decimal(unitPrice))
    totals.set(currency, (totals.get(currency) ?? 0n) + extension)
    const itemLabel = [
      item.sku, item.name,
      ...Object.entries(item.attributes ?? {}).map(([name, value]) => `${name}: ${value}`),
      line.configuration?.explanation,
      supplierQuote?.partyCode && `Supplier code ${supplierQuote.partyCode}`,
    ].filter(Boolean).join(' · ')
    const delivery = purchaseDate(order, line)
    const requested = line.requestedDate && line.requestedDate !== delivery ? `${delivery} (requested ${line.requestedDate})` : delivery
    lines.push([
      itemLabel,
      `${line.quantity} ${item.baseUnit}`,
      `${currency} ${unitPrice}`,
      ...(quoteTerms?.reviewed ? [`${currency} ${quoteLine?.discount}`] : []),
      `${currency} ${money(extension)}`,
      ...(!quote ? [requested, supplierQuote?.terms?.paymentTerms ?? '', supplierQuote?.terms?.freightTerms ?? ''] : []),
    ])
  }
  const columns = ['Item', 'Quantity', 'Unit price', ...(quoteTerms?.reviewed ? ['Discount'] : []), 'Line total', ...(!quote ? ['Expected delivery', 'Payment terms', 'Freight terms'] : [])]
  const totalLines = quoteTerms?.reviewed
    ? [`Freight: ${quoteTerms.currency} ${quoteTerms.freight}`, `Total: ${quoteTerms.currency} ${quoteTerms.total}`]
    : Array.from(totals, ([currency, total]) => `Total: ${currency} ${money(total)}`)
  const text = [...header, '', columns.join(' | '), ...lines.map(line => line.join(' | ')), '', ...totalLines].join('\n')
  const heading = `<h1 style="color:${branding.primaryColor}">${escape(companyName)}</h1>`
  const details = header.slice(1).map(detail => `<p>${escape(detail)}</p>`).join('')
  const tableHead = columns.map(label => `<th scope="col">${label}</th>`).join('')
  const tableRows = lines.map(line => {
    const cells = line.map(cell => `<td>${escape(cell)}</td>`).join('')
    return `<tr>${cells}</tr>`
  }).join('')
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escape(subject)}</title></head>
<body><main style="font-family:sans-serif">
${heading}${details}
<table border="1" cellpadding="5"><thead><tr>${tableHead}</tr></thead><tbody>${tableRows}</tbody></table>
${totalLines.map(total => `<p><strong>${escape(total)}</strong></p>`).join('')}
</main></body>
</html>`
  const digest = sha256(canonicalJson({ kind, orderId: order.id, version: order.version, partyId: party.id, email, subject, text, html }))
  const filename = `${order.reference.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)}-${kind}.html`
  const contentDigest = sha256(new TextEncoder().encode(html))
  // Internal changes such as receipt or billing activity may bump the order
  // version without changing the document that the recipient would receive.
  const alreadySubmitted = s.orderMail.some(m => m.kind === kind && m.orderId === order.id &&
    m.email === email && m.document.sha256 === contentDigest && noResubmission(m.status))
  return { email, subject, text, html, digest, alreadySubmitted, order, party, filename }
}

export function reviewOrderMail(s: State, actor: Actor, kind: unknown, id: string): OrderMailReview {
  const { email, subject, text, digest, alreadySubmitted } = currentOrderDocument(s, authorizeOrderMail(actor, kind), id, commandTime().slice(0, 10))
  return { email, subject, text, digest, alreadySubmitted }
}

export function prepareOrderMail(c: Context, payload: { kind?: unknown; orderId?: unknown; digest?: unknown }) {
  const kind = authorizeOrderMail(c.actor, payload.kind)
  if (Object.keys(payload).some(key => !['kind', 'orderId', 'digest'].includes(key)))
    fail('INPUT', 'Send only the reviewed document identity and digest.')
  const document = currentOrderDocument(c.s, kind, payload.orderId, c.now.slice(0, 10))
  if (payload.digest !== document.digest) fail('STALE', 'The document or recipient changed. Review the current document before sending.')
  if (document.alreadySubmitted) fail('ALREADY_SUBMITTED', 'This document was already submitted to this recipient or its delivery is unconfirmed. Check the order’s email history.')
  const content = new TextEncoder().encode(document.html)
  const attachment = keepAttachment(c, document.filename, 'text/html', content)
  const result = row(c, 'orderMail', {
    kind, orderId: document.order.id, orderVersion: document.order.version, partyId: document.party.id,
    email: document.email, subject: document.subject, document: attachment, reviewDigest: document.digest,
    status: 'uncertain', provider: null, providerMessageId: null, outcomeAt: null,
  })
  return { result, message: { deliveryId: result.id, to: [document.email], subject: document.subject, text: document.text, html: document.html,
    attachments: [{ filename: document.filename, contentType: 'text/html', content }] } }
}

export async function finishOrderMail(env: Bindings, actor: Actor, commandId: string, prepared: ReturnType<typeof prepareOrderMail>) {
  // Only the request that committed the send gets here. Replays read the
  // recorded outcome even when termination or a timeout left it uncertain.
  const guard = authority(actor)
  const allowed = await env.DB.prepare(`SELECT CASE WHEN (${guard.sql}) THEN 1 ELSE 0 END AS ok`).bind(...guard.params).first<{ ok: number }>()
  const delivery = allowed?.ok === 1
    ? await sendOrderDocument(env, prepared.message)
    : { status: 'rejected', provider: null, providerMessageId: null, code: 'authority_changed' }
  const outcome = { status: delivery.status, provider: delivery.provider, providerMessageId: delivery.providerMessageId,
    code: delivery.code ?? null, outcomeAt: new Date().toISOString() }
  return recordOrderMailOutcome(env.DB, commandId, prepared.result, outcome)
}
