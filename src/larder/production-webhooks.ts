import type { Bindings } from '../auth.server'
// @ts-expect-error The pinned Base module exports these Web Crypto helpers without declarations.
import { decryptJson, encode, encryptJson, utf8 } from '../modules/operator-auth/identity/oidc/aes-gcm.mjs'
import { bump, fresh, get, row, text, type Actor, type ChangeEvent, type Context, type Row, type State } from './model'
import { fail, forbidden, Problem } from './problem'

export const productionEvent = 'work.output-recorded'
export const webhookCron = '* * * * *'
export const webhookCaseKind = 'webhook-delivery'

type Receiver = { endpoint: string; signingSecret: string }
export type SealedReceiver = { signingSecret: string; sealed: string }

export const isWebhookOwner = (actor: Actor) => actor.role === 'owner' && !actor.agentDoor

export function webhookOwner(actor: Actor) {
  if (!isWebhookOwner(actor)) forbidden('Only the signed-in owner manages production webhooks.')
}

function receiverUrl(value: unknown, env: Bindings): URL {
  const raw = text(value, 'receiver URL', 1000)
  let url: URL
  try { url = new URL(raw) } catch { return fail('INPUT', 'Enter a valid receiver URL.') }
  const host = url.hostname
  const local = env.AUTH_LOCAL === 'true'
  const allowed = local
    ? url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(host) && url.port !== ''
    : url.protocol === 'https:' && !url.port && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host) && !/\.(?:localhost|local|internal|lan|home|arpa|test|invalid|onion)$/.test(host)
  if (!allowed || url.username || url.password || url.search || url.hash || url.origin === new URL(env.AUTH_ORIGIN).origin)
    fail('INPUT', local ? 'Use a separate loopback HTTP receiver with an explicit port.' : 'Use a public HTTPS receiver on its default port, with no credentials, query or fragment.')
  return url
}

async function receiverKey(secret: string): Promise<CryptoKey> {
  const root = await crypto.subtle.importKey('raw', utf8.encode(secret), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: utf8.encode('larder-webhook-v1'), info: utf8.encode('receiver-custody') }, root, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export async function sealReceiver(env: Bindings, id: string, endpoint: unknown): Promise<SealedReceiver> {
  const url = receiverUrl(endpoint, env)
  if (!/^[a-f0-9]{64}$/.test(env.INSTALLATION_KEY)) throw new Problem('WEBHOOK_CUSTODY', 'The installation key is unavailable.', null, 503)
  const signingSecret = encode(crypto.getRandomValues(new Uint8Array(32)))
  const sealed = await encryptJson(await receiverKey(env.INSTALLATION_KEY), id, { endpoint: url.href, signingSecret })
  return { signingSecret, sealed: JSON.stringify(sealed) }
}

async function openReceiver(env: Bindings, id: string, sealed: string): Promise<Receiver> {
  for (const secret of [env.INSTALLATION_KEY, env.INSTALLATION_KEY_PREVIOUS]) {
    if (!secret || !/^[a-f0-9]{64}$/.test(secret)) continue
    try {
      return await decryptJson(await receiverKey(secret), id, JSON.parse(sealed)) as Receiver
    } catch { /* The key may have been rotated. Try the retained previous key. */ }
  }
  throw new Error('Webhook receiver custody is unavailable.')
}

export function webhookCommands(c: Context, type: string, p: any): Row | undefined {
  if (type === 'webhook.subscribe') {
    if (p.consent !== true) fail('INPUT', 'Confirm that production output events may be sent to this receiver.')
    if (c.s.webhookSubscriptions.filter(s => s.status === 'active').length >= 10) fail('LIMIT', 'Stop an existing subscription before adding another receiver.')
    return row(c, 'webhookSubscriptions', { name: text(p.name, 'subscription name', 80), eventType: productionEvent, status: 'active' })
  }
  if (type === 'webhook.stop') {
    const subscription = get(c.s, 'webhookSubscriptions', p.subscriptionId, 'webhook subscription')
    fresh(subscription, p.version)
    if (subscription.status !== 'active') fail('STATE', 'This subscription is already inactive.')
    return bump(subscription, { status: 'stopped', stoppedAt: c.now })
  }
  if (type === 'webhook.retry') {
    const delivery = get(c.s, 'webhookDeliveries', p.deliveryId, 'webhook delivery')
    fresh(delivery, p.version)
    if (delivery.status !== 'failed' || !liveSubscription(c.s, delivery)) fail('STATE', 'Choose a failed delivery with an active subscription.')
    return bump(delivery, { status: 'queued', dueAt: c.now, cycleAttempts: 0 })
  }
}

export function liveSubscription(s: State, delivery: Row) {
  return s.webhookSubscriptions.find(r => r.id === delivery.subscriptionId && r.status === 'active')
}

export function queueProductionWebhooks(c: Context, events: ChangeEvent[]) {
  for (const event of events) {
    if (event.type !== productionEvent) continue
    for (const s of c.s.webhookSubscriptions.filter(s => s.status === 'active')) {
      row(c, 'webhookDeliveries', {
        subscriptionId: s.id, eventId: event.id, workOrderId: event.source.id,
        status: 'queued', dueAt: c.now, cycleAttempts: 0, attempts: [],
      })
    }
  }
}

export type DeliveryAttempt = {
  number: number; startedAt: string; finishedAt?: string
  outcome: 'sending' | 'acknowledged' | 'http-error' | 'uncertain' | 'receiver-unavailable'
  httpStatus?: number
}

export const webhookLeaseMs = 60_000
const backoff = [60_000, 300_000]
export const webhookTime = (at: string, delay: number) => new Date(Date.parse(at) + delay).toISOString()

export function claimWebhook(delivery: Row, at: string) {
  const attempts: DeliveryAttempt[] = delivery.attempts
  if (delivery.status === 'sending') {
    // The previous worker may have sent the request before stopping.
    Object.assign(attempts.at(-1)!, { finishedAt: at, outcome: 'uncertain' })
    return completeWebhook(delivery, at)
  }
  attempts.push({ number: attempts.length + 1, startedAt: at, outcome: 'sending' })
  return bump(delivery, { status: 'sending', cycleAttempts: delivery.cycleAttempts + 1, dueAt: webhookTime(at, webhookLeaseMs) })
}

export function completeWebhook(delivery: Row, at: string, outcome?: Pick<DeliveryAttempt, 'outcome' | 'httpStatus'>) {
  const last: DeliveryAttempt = delivery.attempts.at(-1)
  if (outcome) Object.assign(last, outcome, { finishedAt: at })
  const acknowledged = last.outcome === 'acknowledged'
  const delay = backoff[delivery.cycleAttempts - 1]
  return bump(delivery, {
    status: acknowledged ? 'delivered' : 'failed',
    dueAt: !acknowledged && delay !== undefined ? webhookTime(at, delay) : null,
    acknowledgedAt: acknowledged ? at : null,
  })
}

export async function postProductionEvent(env: Bindings, subscriptionId: string, sealed: string, event: ChangeEvent<'work.output-recorded'>): Promise<Pick<DeliveryAttempt, 'outcome' | 'httpStatus'>> {
  let receiver: Receiver, endpoint: URL
  try {
    receiver = await openReceiver(env, subscriptionId, sealed)
    endpoint = receiverUrl(receiver.endpoint, env)
  } catch { return { outcome: 'receiver-unavailable' } }

  // The body contains stable facts from the journal, with no names, prices,
  // evidence documents or material allocation history.
  const { batchId, itemId, lotId, movementId, good, scrap, unit } = event.details
  const body = JSON.stringify({ apiVersion: '1', id: event.id, type: event.type, at: event.at,
    workOrder: { id: event.source.id, version: event.source.version },
    output: { batchId, itemId, lotId, movementId, good, scrap, unit } })
  const key = await crypto.subtle.importKey('raw', utf8.encode(receiver.signingSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(body))), n => n.toString(16).padStart(2, '0')).join('')
  try {
    const response = await fetch(endpoint, {
      method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', 'x-larder-event-id': event.id,
        'x-larder-subscription-id': subscriptionId, 'x-larder-signature': 'sha256=' + signature },
    })
    await response.body?.cancel().catch(() => {})
    return { outcome: response.ok ? 'acknowledged' : 'http-error', httpStatus: response.status }
  } catch { return { outcome: 'uncertain' } }
}
