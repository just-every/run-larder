import { SourceHistory } from './source-history'
import { useState } from 'react'
import { katanaCsv } from '../larder/katana/shape'
import type { ImportPlan } from '../larder/odoo/map'
import { can, personName, rows, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip, Choose, Empty, Field, Form, Table, text } from './controls'
import { day, qty, when, words } from './format'
import { MrpeasyItemsToAdd, MrpeasyMoveIn } from './mrpeasy-move-in'
import { FishbowlMoveIn, FishbowlPartReview } from './fishbowl-move-in'
import { Valuation } from './valuation'

export function MoveIn({ larder }: { larder: Larder }) {
  const s = larder.state!, batches = [...rows(s, 'imports')].reverse()
  const canPreviewKatana = can(s, ['manager', 'agent']) && !s.actor.scope?.costs && s.actor.scope?.locations == null
  const [selected, setSelected] = useState<string | undefined>(batches[0]?.id)
  const [kit, setKit] = useState<'katana' | 'odoo'>('odoo')
  const [fileError, setFileError] = useState('')
  const batch = batches.find(b => b.id === selected)
  const katana = kit === 'katana', source = katana ? 'Katana' : 'Odoo'
  return <>
    <SourceHistory larder={larder} />
    {can(s, ['manager', 'agent']) && <Card title={katana ? 'Preview a Katana export' : 'Preview an Odoo export'}>
      <label className="field"><span>Source system</span><select value={kit} disabled={larder.busy} onChange={e => { setKit(e.target.value === 'katana' ? 'katana' : 'odoo'); setFileError('') }}><option value="odoo">Odoo</option><option value="katana">Katana</option></select></label>
      {katana ? <>
        <p className="muted">Upload Katana item cards, recipes, dated batches and sales orders from the Open tab. Save spreadsheets as CSV. Preview leaves inventory and orders untouched.</p>
        <details><summary>Katana CSV filenames and columns</summary>
          <Table head={['File', 'Required columns', 'Optional columns']}>{Object.entries(katanaCsv).map(([name, columns]) => <tr key={name}><td>{name}.csv</td><td>{columns.required.join(', ')}</td><td>{columns.optional.join(', ')}</td></tr>)}</Table>
          <p className="muted">Enter dates as YYYY-MM-DD. Include one row per batch at each location and supply both unit cost and extended stock value from the same date. For partially delivered orders, include the delivered quantity on each order line.</p>
        </details>
      </> : <p className="muted">Export each model from Odoo with “I want to update data (import-compatible export)” ticked, as CSV, and name each file after its model (res.partner.csv, uom.uom.csv, product.product.csv, stock.location.csv, mrp.bom.csv, stock.quant.csv, sale.order.csv, purchase.order.csv). The preview changes nothing.</p>}
      {fileError && <p className="bad" role="alert">{fileError}</p>}
      <Form key={kit} submit="Preview move-in" busy={larder.busy} onSubmit={async d => {
        setFileError('')
        const decoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true })
        const files = []
        for (const f of d.getAll('files') as File[]) {
          try {
            files.push({ name: f.name, content: decoder.decode(await f.arrayBuffer()) })
          } catch {
            setFileError(`Could not read ${f.name}. Save it as a UTF-8 CSV and try again.`)
            return false
          }
        }
        const r = await larder.run('import.preview', { kit, label: text(d, 'label'), files, opening: text(d, 'countedOn') ? { countedOn: text(d, 'countedOn'), valuationBasis: text(d, 'valuationBasis'), countedBy: text(d, 'countedBy') } : undefined, currency: text(d, 'currency') && text(d, 'currency').toUpperCase() !== 'USD' ? { code: text(d, 'currency').toUpperCase(), rateToUsd: text(d, 'rate'), recordedOn: text(d, 'rateDate'), source: text(d, 'rateSource') } : undefined })
        if (r) setSelected(r.id)
        return r
      }}>
        <Field label="Label" name="label" placeholder="October cutover" />
        <label className="field wide"><span>{source} CSV files</span><input type="file" name="files" multiple accept=".csv,text/csv" required /></label>
        <Field label="Opening count date" name="countedOn" type="date" required={false} hint={`Needed when ${katana ? 'batches.csv' : 'stock.quant.csv'} is included`} />
        <Field label="Counted by" name="countedBy" required={false} />
        <Field label="Source currency" name="currency" required={false} placeholder="USD" hint="Three letters. Anything but USD needs the rate below." />
        <Field label="Rate to USD" name="rate" required={false} inputMode="decimal" /><Field label="Rate date" name="rateDate" type="date" required={false} /><Field label="Rate source" name="rateSource" required={false} />
        <Choose label="Valuation basis" name="valuationBasis" required={false} options={[{ value: 'standard-cost', label: katana ? 'Standard cost' : 'Odoo standard cost' }, { value: 'last-purchase', label: 'Last purchase price' }, { value: 'supplier-invoice', label: 'Supplier invoices' }, { value: 'owner-estimate', label: 'Owner estimate' }]} />
      </Form></Card>}
    {canPreviewKatana && <Card title="Preview a Katana export">
      <p className="muted">In Katana, go to Stock → Inventory → Export → Inventory list (CSV). This imports catalogue items only. Keep the source CSV for opening counts and stock valuation.</p>
      <Form submit="Preview Katana move-in" busy={larder.busy} onSubmit={async d => {
        const file = d.get('file') as File
        setFileError('')
        let content: string
        try {
          content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
        } catch {
          setFileError('Larder could not read this file as UTF-8 CSV.')
          return
        }
        const r = await larder.run('import.preview', {
          kit: 'katana', label: text(d, 'label'), files: [{ name: file.name, content }],
          katana: { defaultKind: text(d, 'defaultKind'), defaultUnit: text(d, 'defaultUnit'), asOf: text(d, 'asOf') },
        })
        if (r) setSelected(r.id)
        return r
      }}>
        <Field label="Label" name="label" />
        <label className="field"><span>Katana Inventory list CSV</span><input type="file" name="file" accept=".csv,text/csv" required /></label>
        {fileError && <p className="bad wide" role="alert">{fileError}</p>}
        <Choose label="Item kind" name="defaultKind" defaultValue="buy" options={[{ value: 'buy', label: 'Buy (materials or purchased goods)' }, { value: 'make', label: 'Make (manufactured products)' }]} />
        <Field label="Default unit" name="defaultUnit" required={false} hint="Used for rows with a blank or missing unit. Use only for items with the same unit." />
        <Field label="Inventory date" name="asOf" type="date" required={false} hint="Use the date selected when exporting a historical inventory list." />
      </Form>
    </Card>}
    {can(s, ['manager', 'agent']) && <MrpeasyMoveIn larder={larder} onPreview={setSelected} />}
    {can(s, ['manager', 'agent']) && <FishbowlMoveIn larder={larder} onPreview={setSelected} />}
    {batches.length > 0 && <Card title="Move-in batches"><Table head={['Batch', 'Prepared', 'Status', '']}>{batches.map(b => <tr key={b.id} className={b.id === selected ? 'selected' : undefined}><td>{b.label}</td><td>{when(b.createdAt)} by {personName(s, b.preparedBy)}</td><td><Chip tone={b.status === 'committed' ? 'good' : b.status === 'undone' ? 'neutral' : 'info'}>{words(b.status)}</Chip></td><td><button className="link" onClick={() => setSelected(b.id)}>Review</button></td></tr>)}</Table></Card>}
    {batch ? <Review larder={larder} b={batch} /> : <Empty>No move-in yet.</Empty>}
  </>
}

// Odoo external ids (__export__.uom_uom_32_bb02) may break only after a dot or an underscore.
const breakable = (id: string) => id.split(/(?<=[._])/).flatMap((part, i) => i ? [<wbr key={i} />, part] : [part])

function Review({ larder, b }: { larder: Larder; b: Rec }) {
  const s = larder.state!, busy = larder.busy, manager = can(s, ['manager'])
  const katana = b.kit === 'katana' && Array.isArray(b.items), mrpeasy = b.kit === 'mrpeasy', empty = (katana || mrpeasy) && b.counts.products === 0
  const labels: Record<string, string> = { contacts: 'Contacts', products: katana ? 'Catalogue items' : 'Products', parts: 'Parts', locations: 'Locations', boms: 'Bills of materials', openingLines: 'Opening count lines', salesOrders: 'Open sales orders', purchaseOrders: 'Open purchase orders' }
  return <Card title={<>{b.label} <Chip tone="info">{words(b.status)}</Chip></>}>
    <dl className="facts counts">{Object.entries(b.counts).map(([k, v]) => <div key={k}><dt>{labels[k] ?? k}</dt><dd>{qty(String(v))}</dd></div>)}<div><dt>Rejected rows</dt><dd className={b.rejected.length ? 'bad' : undefined}>{b.rejected.length}</dd></div></dl>
    {katana && b.katana?.asOf && <p>Katana inventory date {day(b.katana.asOf)}</p>}
    {b.kit === 'fishbowl' && b.status === 'previewed' && <FishbowlPartReview parts={b.plan.items} />}
    <Valuation v={b.valuation} />
    {b.kit === 'katana' && !katana && b.status === 'previewed' && <KatanaRecords plan={b.plan} />}
    {b.kit === 'fishbowl' && <p>Fishbowl version {b.sourceVersion || 'unknown'}</p>}
    <h3>Files</h3><ul>{b.files.map((f: any) => <li key={f.name}>{katana && manager ? <a href={`/api/larder/imports/${b.id}.csv`} download>Download {f.name}</a> : f.name} · {qty(String(f.rows))} rows</li>)}</ul>
    {katana && b.items.length > 0 && <details>
      <summary>{qty(String(b.items.length))} mapped catalogue items</summary>
      <Table head={['SKU', 'Name', 'Unit', 'Category', 'Kind']}>{b.items.map((item: any) => <tr key={item.sku}><td className="mono">{breakable(item.sku)}</td><td>{item.name}</td><td>{item.baseUnit}</td><td>{item.category || '—'}</td><td>{words(item.kind)}</td></tr>)}</Table>
    </details>}
    {mrpeasy && b.status === 'previewed' && (empty ? <p>No new MRPeasy items to commit.</p> : <MrpeasyItemsToAdd items={b.plan.items} />)}
    {b.rejected.length > 0 && <><h3>Rejected rows (stay out of Larder)</h3><Table head={['File', 'Line', katana ? 'SKU' : mrpeasy || b.kit === 'fishbowl' ? 'Part number' : 'External ID', 'Why']}>{b.rejected.map((r: any, i: number) => <tr key={i}><td>{r.file}</td><td>{r.line}</td><td className="mono">{r.sourceId ? breakable(r.sourceId) : '—'}</td><td>{r.reason}</td></tr>)}</Table></>}
    {b.skipped.length > 0 && <details className="skipped"><summary>{b.skipped.length} rows skipped on purpose</summary><ul>{b.skipped.map((r: any, i: number) => <li key={i}>{r.file} line {r.line}: {r.reason}</li>)}</ul></details>}
    {b.unsupported.length > 0 && <p className="muted">{b.kit === 'fishbowl' ? 'Columns kept in the original only' : 'Columns not read'}: {b.unsupported.map((u: any) => `${u.file} (${u.columns.join(', ')})`).join('; ')}</p>}
    {b.status === 'previewed' && katana && empty && <p>No new items to commit.</p>}
    {manager && b.status === 'previewed' && !empty && <Form submit={b.rejected.length ? `Commit, leaving ${b.rejected.length} rejected ${b.rejected.length === 1 ? 'row' : 'rows'} out` : 'Commit move-in'} busy={busy} onSubmit={() => larder.run('import.commit', { importId: b.id, version: b.version, acceptRejected: b.rejected.length })}><span /></Form>}
    {manager && b.status === 'committed' && <Form submit="Undo move-in" quiet busy={busy} note="Removes everything this batch created. Refused once orders, stock or documents depend on it; then correct with reversals and counts." onSubmit={d => larder.run('import.undo', { importId: b.id, version: b.version, reason: text(d, 'reason') })}><Field label="Reason" name="reason" /></Form>}
  </Card>
}

function KatanaRecords({ plan }: { plan: ImportPlan }) {
  return <>
    {plan.items.length > 0 && <details><summary>Items to import</summary><ul>{plan.items.map(i => <li key={i.sourceId}>{i.sku} · {i.name} ({i.baseUnit})</li>)}</ul></details>}
    {plan.boms.length > 0 && <details><summary>Bills of materials to import</summary><ul>{plan.boms.map(b => <li key={b.sourceId}>{b.itemSource}: {b.components.map(c => `${qty(c.quantity)} × ${c.itemSource}`).join(', ')}</li>)}</ul></details>}
    {plan.salesOrders.length > 0 && <details><summary>Open sales orders to import</summary><ul>{plan.salesOrders.map(o => <li key={o.sourceId}>{o.reference} · due {o.date}: {o.lines.map(l => `${qty(l.quantity)} × ${l.itemSource}`).join(', ')}</li>)}</ul></details>}
  </>
}
