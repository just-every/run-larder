import type { MailSender } from '../modules/operator-auth/index.mjs'
import type { Bindings } from '../auth.server'

export function orderMailRecipient(value: unknown): string | undefined
export function sendOrderDocument(env: Bindings, message: { deliveryId: string; to: string[]; subject: string; text: string; html: string; attachments: { filename: string; contentType: string; content: Uint8Array }[] }): ReturnType<MailSender['send']>
