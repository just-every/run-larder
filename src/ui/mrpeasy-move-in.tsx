import { useState } from 'react'
import type { MrpeasyItem } from '../larder/mrpeasy/items'
import type { Larder } from './app'
import { Card, Choose, Field, Form, Table, text } from './controls'
import { words } from './format'

export function MrpeasyMoveIn({ larder, onPreview }: { larder: Larder; onPreview: (id: string) => void }) {
  const [error, setError] = useState('')
  return <Card title="Preview an MRPeasy Items export">
    <p className="muted">In MRPeasy, clear the filters in Stock → Items and click CSV. Include Part No. and Part description. Use the fallback unit and item type only for rows that omit those fields.</p>
    <Form submit="Preview MRPeasy items" busy={larder.busy} onSubmit={async data => {
      const file = data.get('csv') as File
      setError('')
      let content: string
      try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
      } catch {
        setError('Choose a readable UTF-8 CSV from MRPeasy Stock → Items.')
        return
      }
      const result = await larder.run('import.preview', {
        kit: 'mrpeasy', label: text(data, 'mrpeasyLabel'), files: [{ name: file.name, content }],
        defaults: { baseUnit: text(data, 'baseUnit'), kind: text(data, 'kind') },
      })
      if (result) onPreview(result.id)
      return result
    }}>
      <Field label="Batch label" name="mrpeasyLabel" placeholder="MRPeasy catalogue" />
      <label className="field wide"><span>MRPeasy Items CSV</span><input type="file" name="csv" accept=".csv,text/csv" required /></label>
      <Field label="Fallback base unit" name="baseUnit" defaultValue="each" maxLength={40} />
      <Choose label="Fallback item type" name="kind" defaultValue="buy" options={[{ value: 'buy', label: 'Buy' }, { value: 'make', label: 'Make' }]} />
    </Form>
    {error && <p role="alert" className="bad">{error}</p>}
  </Card>
}

export function MrpeasyItemsToAdd({ items }: { items: MrpeasyItem[] }) {
  return <details open={items.length <= 20}>
    <summary>Items to add</summary>
    <Table head={['Part number', 'Name', 'Base unit', 'Item type', 'Group']}>
      {items.map(item => <tr key={item.sku}><td>{item.sku}</td><td>{item.name}</td><td>{item.baseUnit}</td><td>{words(item.kind)}</td><td>{item.category || '—'}</td></tr>)}
    </Table>
  </details>
}
