export type DocumentKind = 'quote' | 'purchase-order'

export function canPreviewDocument(kind: DocumentKind, status: string) {
  return kind === 'quote' ? status === 'quote' : ['approved', 'confirmed', 'part received', 'received'].includes(status)
}
