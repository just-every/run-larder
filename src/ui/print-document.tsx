import type { ReactNode } from 'react'
import type { PrintKind } from '../larder/print-codes'
import { rows, type Rec } from './api'
import type { Larder } from './app'
import { Field, Form, text } from './controls'

export function PrintDocument({ larder, kind, record, children }: { larder: Larder; kind: PrintKind; record?: Rec; children?: ReactNode }) {
  const s = larder.state!
  const reprint = rows(s, 'printRuns').some(run => run.kind === kind && run.id === record?.id)
  const name = kind === 'lot' ? 'Zebra label' : 'PDF traveler'
  return <Form title={kind === 'traveler' ? 'Job traveler' : undefined} busy={larder.busy}
    submit={reprint ? `Reprint ${name}` : `Download ${name}`} onSubmit={async (data, form) => {
      if (!record) return false
      const issued = await larder.run('print.document', { kind, documentId: record.id, version: record.version, reason: text(data, 'reason') })
      if (!issued) return false
      const link = document.createElement('a')
      link.href = `/api/larder/attachments/${issued.attachmentId}`
      link.download = ''
      document.body.appendChild(link)
      link.click()
      link.remove()
      const reason = form.elements.namedItem('reason') as HTMLInputElement
      reason.value = ''
    }}>
    {children}
    <Field label="Reprint reason" name="reason" maxLength={240} required={reprint}
      hint={reprint ? undefined : 'Required after the first download.'} />
  </Form>
}
