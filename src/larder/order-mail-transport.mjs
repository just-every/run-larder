import { operatorMail } from '../mail.server.mjs'
import { MailValidationError } from '../modules/mail/src/core/errors.mjs'
import { parseAddress } from '../modules/mail/src/core/validation.mjs'
import { createD1DevelopmentOutbox } from '../modules/mail/src/development/index.mjs'

export function orderMailRecipient(value) {
 try {
  const { email } = parseAddress(value)
  return email === value ? email : undefined
 } catch { return undefined }
}

export async function sendOrderDocument(env, document) {
 const local = env.AUTH_LOCAL === 'true' && env.MAIL_PROVIDER === 'development'
 const provider = env.MAIL_PROVIDER || 'none'
 const rejected = code => ({ status: 'rejected', provider, providerMessageId: null, code })
 if (env.RER_DEMO === '1' || provider === 'none') return rejected('mail_off')
 // Only the local outbox uses a synthetic sender. Hosted mail requires its
 // configured address and never falls back to local capture.
 const from = env.MAIL_FROM || (local ? 'orders@example.test' : '')
 if (!from) return rejected('mail_unavailable')
 try {
  const sender = operatorMail(env)
  if (!sender) return rejected('mail_unavailable')
  const { attachments, ...body } = document
  // The managed relay takes HTML and plain text. Other transports also
  // receive the same downloadable document as a MIME attachment.
  const message = { ...body, from, headers: {}, ...(provider === 'rer' ? {} : { attachments }) }
  const outcome = await sender.send(message)
  if (outcome.status === 'development') await createD1DevelopmentOutbox({ db: env.DB }).put(message)
  return outcome
 } catch (error) {
  if (error instanceof MailValidationError) return rejected(error.code)
  return { status: 'uncertain', provider, providerMessageId: null, code: 'transport_uncertain' }
 }
}
