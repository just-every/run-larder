import { useState } from 'react'
import type { OrderMailKind, OrderMailReview } from '../larder/order-mail'
import { can, personName, rows, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip } from './controls'
import { when } from './format'

const outcomes: Record<string, { label: string; tone: 'good' | 'warn' | 'bad' | 'info' }> = {
  accepted: { label: 'Accepted by mail provider', tone: 'good' },
  development: { label: 'Captured in local outbox', tone: 'info' },
  rejected: { label: 'Send rejected', tone: 'bad' },
  rate_limited: { label: 'Mail provider rate limited the send', tone: 'warn' },
  uncertain: { label: 'Delivery unconfirmed', tone: 'warn' },
}

export function OrderMail({ larder, kind, order }: { larder: Larder; kind: OrderMailKind; order: Rec }) {
  const s = larder.state!, quote = kind === 'quote', name = quote ? 'quote' : 'purchase order'
  const [review, setReview] = useState<OrderMailReview | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [error, setError] = useState<{ message: string; code?: string } | null>(null)
  const history = rows(s, 'orderMail').filter(m => m.kind === kind && m.orderId === order.id).reverse()
  const scope = s.actor.scope
  const canSend = can(s, ['manager', quote ? 'sales' : 'buyer']) && !scope?.costs && scope?.locations == null &&
    (quote ? order.status === 'quote' : ['approved', 'confirmed', 'part received'].includes(order.status))
  if (!canSend && !history.length) return null

  async function openReview() {
    setReview(null)
    setError(null)
    setReviewing(true)
    try {
      const response = await fetch(`/api/larder/order-mail/${kind}/${encodeURIComponent(order.id)}`, { credentials: 'same-origin' })
      const body = await response.json() as OrderMailReview | { error: { message: string; code: string } }
      if ('error' in body) { setError(body.error); return }
      if (!response.ok) throw new Error('The document could not be loaded.')
      setReview(body)
    } catch (error) {
      setError({ message: error instanceof Error ? error.message : 'The document could not be loaded.' })
    } finally { setReviewing(false) }
  }

  return <Card title={quote ? 'Quote email' : 'Purchase order email'} className="order-mail">
    {history.length > 0 && <ul className="history">{history.map(attempt => {
      const outcome = outcomes[attempt.status] ?? outcomes.uncertain
      return <li key={attempt.id}>
        <strong>{attempt.subject}</strong> <Chip tone={outcome.tone}>{outcome.label}</Chip>
        <p>{attempt.email} · {when(attempt.createdAt)} · {personName(s, attempt.createdBy)}</p>
        {attempt.status === 'uncertain' && <p>Verify the outcome with the recipient or mail provider before sending the document another way.</p>}
        {attempt.status === 'accepted' && <p>Mailbox delivery has yet to be verified.</p>}
        {attempt.code === 'mail_off' || attempt.code === 'mail_unavailable' ? <p>Outbound mail is unavailable in this installation.</p> : null}
        {!scope?.costs && <a href={`/api/larder/attachments/${attempt.document.id}`}>Download reviewed {name}</a>}
      </li>
    })}</ul>}
    {canSend && <>
      {error && <p role="alert">{error.message}{error.code === 'RECIPIENT' && <> <a href="#settings/setup">Update contact email</a></>}</p>}
      {!review && <button type="button" className="button" disabled={larder.busy || reviewing} onClick={openReview}>{reviewing ? 'Loading review…' : `Review ${name} email`}</button>}
      {review && <div className="stack">
        <p><strong>To</strong> {review.email}</p>
        <p><strong>Subject</strong> {review.subject}</p>
        <pre>{review.text}</pre>
        {review.alreadySubmitted && <p>Check the email history for this document and recipient.</p>}
        <div className="actions">
          {!review.alreadySubmitted && <button type="button" className="button primary" disabled={larder.busy} onClick={async () => {
            const result = await larder.run('orderMail.send', { kind, orderId: order.id, digest: review.digest })
            if (result) setReview(null)
          }}>Send {name}</button>}
          <button type="button" className="button" disabled={larder.busy} onClick={() => setReview(null)}>Close review</button>
        </div>
      </div>}
    </>}
  </Card>
}
