import { useState } from 'react'
import type { Larder } from './app'
import { Card, Choose, Field, Form, Table, text } from './controls'

export function FishbowlMoveIn({ larder, onPreview }: { larder: Larder; onPreview: (id: string) => void }) {
  const [error, setError] = useState('')
  return <Card title="Preview a Fishbowl Part export">
    <p className="muted">In the Fishbowl client, choose File → Export → Part and save as CSV. Keep the exported part numbers as text so leading zeros survive.</p>
    <Form submit="Preview Fishbowl parts" busy={larder.busy} onSubmit={async d => {
      setError('')
      const file = d.get('file') as File
      let content: string
      try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
      } catch {
        setError('Choose a readable UTF-8 Fishbowl Part CSV.')
        return false
      }
      const preview = await larder.run('import.preview', { kit: 'fishbowl', label: text(d, 'label'), sourceVersion: text(d, 'sourceVersion'), files: [{ name: file.name, content }], kind: text(d, 'kind') })
      if (preview) onPreview(preview.id)
      return preview
    }}>
      <Field label="Label" name="label" placeholder="Fishbowl parts cutover" />
      <Field label="Fishbowl version" name="sourceVersion" required={false} maxLength={80} hint="Enter the source version if you know it." />
      <label className="field wide"><span>Fishbowl Part CSV</span><input type="file" name="file" accept=".csv,text/csv" required /></label>
      <Choose label="Procurement type" name="kind" defaultValue="buy" options={[{ value: 'buy', label: 'Buy' }, { value: 'make', label: 'Make' }]} />
      {error && <p role="alert" className="bad">{error}</p>}
    </Form>
  </Card>
}

type ProposedPart = { sku: string; name: string; baseUnit: string; kind: string; tracking: string; barcode: string }

export function FishbowlPartReview({ parts }: { parts: ProposedPart[] }) {
  if (!parts.length) return null
  return <>
    <h3>Proposed catalogue items</h3>
    <Table head={['SKU', 'Name', 'Base unit', 'Procurement', 'Tracking', 'Barcode']}>
      {parts.map(p => <tr key={p.sku}><td className="mono">{p.sku}</td><td>{p.name}</td><td>{p.baseUnit}</td><td>{p.kind === 'make' ? 'Make' : 'Buy'}</td><td>{p.tracking}</td><td>{p.barcode || '—'}</td></tr>)}
    </Table>
  </>
}
