import { useState } from 'react'
import { byId, rows, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip, Empty, Field, Form, text } from './controls'
import { when, words } from './format'

export function WebhookDelivery({ larder, delivery, retry = false }: { larder: Larder; delivery: Rec; retry?: boolean }) {
  const s = larder.state!, subscription = byId(s, 'webhookSubscriptions', delivery.subscriptionId)
  const active = subscription?.status === 'active'
  return <div>
    <p><strong>Event ID</strong> <code style={{ overflowWrap: 'anywhere' }}>{delivery.eventId}</code></p>
    <p><Chip tone={delivery.status === 'delivered' ? 'good' : delivery.status === 'failed' ? 'bad' : 'warn'}>{words(delivery.status)}</Chip>
      {delivery.acknowledgedAt && <> · acknowledged {when(delivery.acknowledgedAt)}</>}
      {active && delivery.status === 'failed' && delivery.dueAt && <> · next automatic attempt from {when(delivery.dueAt)}</>}
      {!active && <> · subscription inactive</>}
    </p>
    {delivery.attempts.length > 0 && <ol className="history" aria-label="Delivery attempts">{delivery.attempts.map((attempt: any) =>
      <li key={attempt.number}>{when(attempt.finishedAt ?? attempt.startedAt)} · {words(attempt.outcome)}{attempt.httpStatus !== undefined && <> (HTTP {attempt.httpStatus})</>}</li>)}</ol>}
    {retry && active && <button type="button" className="button" disabled={larder.busy} onClick={() => larder.refresh().catch(error => larder.setNotice(error.message))}>Refresh delivery</button>}
    {retry && active && delivery.status === 'failed' && <button type="button" className="button" disabled={larder.busy} onClick={async () => {
      if (await larder.run('webhook.retry', { deliveryId: delivery.id, version: delivery.version }))
        larder.setNotice('Retry queued. Refresh delivery to check for acknowledgment.')
    }}>Retry delivery</button>}
  </div>
}

export function Webhooks({ larder }: { larder: Larder }) {
  const [signingSecret, setSigningSecret] = useState('')
  const s = larder.state!
  const subscriptions = rows(s, 'webhookSubscriptions')
  const deliveries = rows(s, 'webhookDeliveries').slice().reverse()
  return <>
    <Card title="Subscribe to production output">
      <Form submit="Create subscription" busy={larder.busy} onSubmit={async data => {
        setSigningSecret('')
        const result = await larder.run('webhook.subscribe', { name: text(data, 'name'), endpoint: text(data, 'endpoint'), consent: data.has('consent') })
        if (result) setSigningSecret(result.signingSecret ?? '')
        return result
      }}>
        <Field label="Subscription name" name="name" maxLength={80} />
        <Field label="Receiver URL" name="endpoint" type="url" maxLength={1000} hint="Use public HTTPS. Local installations use a separate loopback HTTP receiver with a port." />
        <label className="field wide"><span><input type="checkbox" name="consent" required /> Send signed production output events to this receiver.</span></label>
      </Form>
      {signingSecret && <div className="notice"><Field label="Webhook signing secret" name="signingSecret" value={signingSecret} readOnly />
        <p>Copy this value into your receiver. Larder shows it once.</p></div>}
    </Card>
    <Card title="Delivery history" aside={<button type="button" className="button" onClick={() => larder.refresh().catch(error => larder.setNotice(error.message))}>Refresh deliveries</button>}>
      {subscriptions.length === 0 && <Empty>No production webhook subscriptions.</Empty>}
      {subscriptions.map(subscription => <section key={subscription.id} className="proposal">
        <h3>{subscription.name}</h3>
        <p><Chip>{words(subscription.status)}</Chip></p>
        {subscription.status === 'active' && <button type="button" className="button" disabled={larder.busy}
          onClick={() => larder.run('webhook.stop', { subscriptionId: subscription.id, version: subscription.version })}>Stop subscription</button>}
        <ul className="queue">{deliveries.filter(d => d.subscriptionId === subscription.id).map(d => <li key={d.id}>
          <details>
            <summary>{words(d.status)} · {when(d.createdAt)}</summary>
            <WebhookDelivery larder={larder} delivery={d} />
            {d.status === 'failed' && <a href="#today">Open the follow-up queue</a>}
          </details>
        </li>)}</ul>
      </section>)}
    </Card>
  </>
}
