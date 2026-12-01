import { canPreviewDocument, type DocumentKind } from '../larder/document-kind'
import type { LarderState, Rec } from './api'

export function DocumentPreviewLink({ state, kind, record }: { state: LarderState; kind: DocumentKind; record: Rec }) {
  if (state.actor.scope?.costs || record.documentRestricted || !canPreviewDocument(kind, record.status)) return null
  return <div className="actions"><a className="button" href={`/api/larder/documents/${kind}/${encodeURIComponent(record.id)}`}>
    {kind === 'quote' ? 'Preview quote' : 'Preview purchase order'}
  </a></div>
}
