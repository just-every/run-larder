import { OrderMail } from './order-mail'
import { useState } from 'react'
import { customization } from '../larder/customization'
import { PurchaseAccounting } from './purchase-accounting'
import { CoProducts } from './co-products'
import { Replenishment } from './replenishment'
import { ScanOutputLabel, ScanPanel } from './scan'
import { serialHint, serialTracked } from './serials'
import { SupplierTerms, purchaseTermFacts } from './supplier-terms'
import { WorkBatchHistory } from './work-batch-history'
import { Subcontract } from './subcontract'
import { WorkTransfers } from './work-transfers'
import { ReworkOrders } from './rework'
import { InventoryPolicies } from './inventory-policies'
import { Dispatch } from './dispatch'
import { signOut } from './shell'
import { DowntimeReport } from './downtime-report'
import { byId, can, itemName, locationName, partyName, personName, rows, sku, unitOf, type LarderState, type Rec } from './api'
import type { Larder } from './app'
import { Area, Card, Chip, Choose, Details, Empty, Field, Form, Lines, Table, fileBase64, options, readLines, text } from './controls'
import { LotDateFields, readLotDates } from './lot-expiry'
import { day, dayName, minus, money, positive, qty, when, words } from './format'
import { covers, firstStart, stories, timing } from './supply'
import { schedule } from './schedule/plan'
import { Forecasts } from './forecasts'
import { Boms } from './bom-editor'
import { Kits } from './kits'
import { ConfigurationNote } from './configure'
import { WorkOperations } from './work-operations'
import { WorkLedger } from './work-ledger'
import { QualityPlans, WorkQuality } from './quality'
import { ApprovedSupplyChanges, SupplyChanges, ReceiptAllocation } from './supply-changes'
import { SalesAllocation } from './sales-allocation'
import { ReceiptJobAllocation } from './receipt-job-allocation'
import { DocumentPreviewLink } from './document-preview'
import { OrderRank, OrderStatusActions, OrderStatusDisplay, useOrderStatusList } from './order-status'

const tabs = [{ id: 'subcontract', title: 'Subcontract' }, { id: 'plan', title: 'Shortages' }, { id: 'po', title: 'Purchase orders' }, { id: 'wo', title: 'Work orders' }, { id: 'boms', title: 'Bills of materials' }, { id: 'kits', title: 'Kits' }, { id: 'forecast', title: 'Forecast & MPS' }, { id: 'dispatch', title: 'Shop-floor dispatch' }, { id: 'quality', title: 'Quality plans' }, { id: 'policies', title: 'Inventory policies' }]

export function MakeBuy({ larder, section = 'plan', id }: { larder: Larder; section?: string; id?: string }) {
  const s = larder.state!
  return <div className="page">
    <header className="page-head"><p className="eyebrow">Make &amp; buy</p><h1>{tabs.find(t => t.id === section)?.title ?? 'Shortages'}</h1>
      <nav className="tabs" aria-label="Make and buy">{tabs.map(t => <a key={t.id} href={`#make/${t.id}`} aria-current={section === t.id ? 'page' : undefined}>{t.title}</a>)}</nav></header>
    {section === 'subcontract' && <Subcontract larder={larder} />}
    {section === 'policies' && <InventoryPolicies larder={larder} />}
    {section === 'quality' && <QualityPlans larder={larder} />}
    {section === 'dispatch' && <Dispatch larder={larder} onSignOut={() => void signOut()} />}
    {section === 'plan' && <><Shortages larder={larder} /><Replenishment larder={larder} /></>}
    {section === 'po' && (id && byId(s, 'purchaseOrders', id) ? <Purchase larder={larder} po={byId(s, 'purchaseOrders', id)!} /> : <Purchases larder={larder} />)}
    {section === 'wo' && (id && byId(s, 'workOrders', id) ? <Work larder={larder} w={byId(s, 'workOrders', id)!} /> : <Works larder={larder} />)}
    {section === 'forecast' && <Forecasts larder={larder} />}
    {section === 'boms' && <Boms larder={larder} />}
    {section === 'kits' && <Kits larder={larder} />}
  </div>
}

function Shortages({ larder }: { larder: Larder }) {
  const s = larder.state!, plan = schedule(s, new Date())
  // Released work still missing materials that open supply covers: what each waits on, against when it starts.
  const waiting = rows(s, 'workOrders').filter(w => w.status === 'released').flatMap(w => covers(s, w, plan).map(c => ({ w, c, start: firstStart(plan, w.id) })))
  return <><Card title="What is short, and why">{s.shortages.length === 0 ? <Empty>{waiting.length ? 'Open supply covers every confirmed order and released job. Some of it arrives after the work starts; see below.' : 'Confirmed orders and released work are covered by stock and open supply.'}</Empty> :
    <Table head={['Item', 'Short', 'Needed by', 'Because', '']} numeric={[1]}>{s.shortages.map((x: any) => <tr key={x.itemId}><td><strong>{itemName(s, x.itemId)}</strong><small>{words(x.kind === 'make' ? 'made' : 'bought')} · {qty(x.available)} free, {qty(x.expected)} expected</small></td><td className="num"><span className="short bad">{qty(x.shortage)}</span></td><td>{day(x.requiredBy)}</td><td><div>{x.pegs.map((r: any, i: number) => <div key={i}>{r.reference} needs {qty(r.quantity)} by {day(r.date)}{r.path.length > 0 && <small>Via {r.path.map((b: any) => `${itemName(s, b.itemId)} rev ${b.revision}`).join(' → ')}</small>}</div>)}</div></td>
      <td>{can(s, ['manager', 'buyer', 'production', 'planner', 'agent']) && ['make', 'buy'].filter(mode => positive(x.supplyChoices[mode])).map(mode => <button key={mode} className="button" disabled={larder.busy} onClick={async () => { const r = await larder.run('plan.draft', { itemId: x.itemId, supply: mode }); if (r) window.location.hash = `make/${mode === 'make' ? 'wo' : 'po'}/${r.id}` }}>{mode === 'make' ? 'Draft work order' : x.supplierId ? `Draft PO to ${partyName(s, x.supplierId)}` : 'Draft purchase order'} ({qty(x.supplyChoices[mode])})</button>)}</td></tr>)}</Table>}
  </Card>
  {waiting.length > 0 && <Card title="Released work waiting on supply">
    <Table head={['Work order', 'Material', 'Short', 'Waits on', 'Job starts']} numeric={[2]}>{waiting.map(({ w, c, start }) => <tr key={`${w.id}:${c.itemId}`}>
      <td><a href={`#make/wo/${w.id}`}>{w.reference}</a></td><td>{itemName(s, c.itemId)}</td><td className="num"><span className="short bad">{qty(c.short)}</span></td>
      <td className={c.arrives && start && c.arrives > start ? 'warn-text' : undefined}>{timing(c, start)}</td><td>{start ? dayName(start) : 'Not scheduled'}</td></tr>)}</Table>
  </Card>}</>
}

const poTone = (status: string) => status === 'draft' ? 'warn' : status === 'received' ? 'good' : 'info'
function Purchases({ larder }: { larder: Larder }) {
  const s = larder.state!, [billing, setBilling] = useState('all'), [sort, setSort] = useState('newest')
  const list = [...rows(s, 'purchaseOrders')].filter(p => billing === 'all' || (p.billingStatus ?? 'Not billed') === billing).sort((a, b) => sort === 'billing' ? (a.billingStatus ?? 'Not billed').localeCompare(b.billingStatus ?? 'Not billed') || a.reference.localeCompare(b.reference) : sort === 'supplier' ? partyName(s, a.supplierId).localeCompare(partyName(s, b.supplierId)) || a.reference.localeCompare(b.reference) : b.reference.localeCompare(a.reference))
  return <><SupplierTerms larder={larder} /><Card title="Purchase orders"><div className="form-grid"><Choose label="Filter billing status" name="billingFilter" value={billing} onChange={(e: any) => setBilling(e.target.value)} options={['all', 'Not billed', 'Partially billed', 'Billed'].map(value => ({ value, label: value === 'all' ? 'All billing states' : value }))} /><Choose label="Sort purchase orders" name="poSort" value={sort} onChange={(e: any) => setSort(e.target.value)} options={[{ value: 'newest', label: 'Newest order first' }, { value: 'billing', label: 'Billing status' }, { value: 'supplier', label: 'Supplier' }]} /></div>{list.length === 0 ? <Empty>No purchase orders yet.</Empty> :
    <Table head={['Order', 'Supplier', 'Expected', 'Status', 'Billing', 'Payment', 'Value']} numeric={[6]}>{list.map(p => <tr key={p.id}><td><a href={`#make/po/${p.id}`}>{p.reference}</a>{p.sourceReference && <small>Odoo {p.sourceReference}</small>}</td><td>{partyName(s, p.supplierId)}</td><td>{day(p.expectedDate)}</td><td><Chip tone={poTone(p.status)}>{words(p.status)}</Chip></td><td>{p.billingStatus ?? 'Not billed'}</td><td>{p.paymentState ?? 'not connected'}</td><td className="num">{money(p.exposure)}</td></tr>)}</Table>}</Card>
    {can(s, ['manager', 'buyer', 'agent']) && <Card title="New purchase order"><Form submit="Save draft" busy={larder.busy} onSubmit={d => larder.run('po.draft', { supplierId: text(d, 'supplierId'), expectedDate: text(d, 'expectedDate'), reason: text(d, 'reason'), lines: readLines(d) })}>
      <Choose label="Supplier" name="supplierId" options={options(rows(s, 'parties').filter(p => p.kind !== 'customer'), r => r.name)} /><Field label="Expected delivery" name="expectedDate" type="date" /><Field label="Reason" name="reason" /><Lines items={rows(s, 'items').filter(i => !i.archived)} /></Form></Card>}</>
}

function Purchase({ larder, po }: { larder: Larder; po: Rec }) {
  const s = larder.state!, run = larder.run, busy = larder.busy, buyer = can(s, ['manager', 'buyer'])
  const open = ['approved', 'confirmed', 'part received'].includes(po.status)
  const approval = rows(s, 'approvals').find(a => a.id === po.approvalId)
  return <div className="split">
    <Card title={<>{po.reference} <Chip tone={poTone(po.status)}>{words(po.status)}</Chip></>}>
      <DocumentPreviewLink state={s} kind="purchase-order" record={po} />
      <p className="meta">{partyName(s, po.supplierId)} · expected {day(po.expectedDate)}{po.supplierReference && ` · their ref ${po.supplierReference}`}</p><p>{po.reason}</p>
      <Table head={['Item', 'Ordered', 'Received', 'Price']} numeric={[1, 2, 3]}>{po.lines.map((l: any) => <tr key={l.id}><td>{itemName(s, l.itemId)}<small>{sku(s, l.itemId)} · delivery {day(l.expectedDate ?? po.expectedDate)}{l.requestedDate && ` · we asked for ${day(l.requestedDate)}`}{l.confirmation && ` · supplier confirmed ${day(l.confirmation.date)} by ${l.confirmation.source}, ref ${l.confirmation.reference}`}</small></td><td className="num">{qty(l.quantity)} {unitOf(s, l.itemId)}</td><td className="num">{qty(l.received)}</td><td className="num">{money(l.unitPrice)}</td></tr>)}</Table>
      {approval?.terms && <Details label="Original approved terms and delivery schedule" value={purchaseTermFacts(s, approval.terms)} s={s} />}
      {po.lines.some((l: any) => l.supplierQuote) && <Details label="Selected supplier quote terms" value={purchaseTermFacts(s, { ...po, supplier: po.supplierSnapshot })} s={s} />}
      <p>Cash exposure{po.currency === "USD" ? " in USD" : ""} <strong>{money(po.exposure)}</strong>{approval && <> · {approval.importId ? 'move-in accepted by' : 'approved by'} {personName(s, approval.createdBy)} {when(approval.createdAt)}</>}</p>
      {approval?.importId && <p>{approval.note}</p>}
      {po.history.length > 0 && <ul className="history">{po.history.map((h: any, i: number) => <li key={i}>{when(h.at)}: {h.change} {day(h.from)} → {day(h.to)} ({h.note}){h.schedulesBefore && <Details label="Delivery revision details" value={[...purchaseTermFacts(s, { ...po, lines: h.schedulesBefore }).map(x => ({ revision: "Before", ...x })), ...purchaseTermFacts(s, { ...po, lines: h.schedulesAfter }).map(x => ({ revision: "After", ...x }))]} s={s} />}</li>)}</ul>}
      {po.status === 'draft' && buyer && <div className="actions"><button className="button primary" disabled={busy} onClick={() => run('po.approve', { poId: po.id, version: po.version })}>Approve purchase order</button></div>}
    </Card>
    <Card title="Supplier and delivery">
      {buyer && open && <Form title="Record supplier confirmation" submit="Save confirmation" busy={busy} onSubmit={d => run('po.confirm', { poId: po.id, version: po.version, supplierReference: text(d, 'ref'), source: text(d, 'source'), confirmedDate: text(d, 'date'), lineId: text(d, 'lineId') || undefined })}><Choose label="Delivery to confirm" name="lineId" required={false} options={po.lines.filter((l: any) => positive(minus(l.quantity, l.received))).map((l: any) => ({ value: l.id, label: `${itemName(s, l.itemId)} · ${qty(l.quantity)} · ${day(l.expectedDate ?? po.expectedDate)}` }))} /><Choose label="Received by" name="source" options={['phone', 'email', 'portal', 'in person', 'other'].map(v => ({ value: v, label: words(v) }))} /><Field label="Supplier reference" name="ref" /><Field label="Confirmed delivery" name="date" type="date" /></Form>}
      {buyer && open && <Form title="Revise expected delivery" submit="Revise date" quiet busy={busy} onSubmit={d => run('po.revise', { poId: po.id, version: po.version, expectedDate: text(d, 'date'), note: text(d, 'note'), lineId: text(d, 'lineId') === 'all' ? undefined : text(d, 'lineId') || undefined })}><Choose label="Delivery to revise" name="lineId" required={false} options={[{ value: "all", label: "All outstanding deliveries" }, ...po.lines.filter((l: any) => positive(minus(l.quantity, l.received))).map((l: any) => ({ value: l.id, label: `${itemName(s, l.itemId)} · ${qty(l.quantity)} · ${day(l.expectedDate ?? po.expectedDate)}` }))]} /><Field label="New expected date" name="date" type="date" /><Field label="Why" name="note" /></Form>}
      <SupplierReplies larder={larder} po={po} open={open} />
      {open && can(s, ['manager', 'warehouse']) && <ScanPanel larder={larder} use="receipt" doc={po} />}
      {open && can(s, ['manager', 'warehouse']) && <Form title="Receive delivery" submit="Receive" busy={busy} onSubmit={async d => { const note = d.get('note') as File, documents = note && note.size > 0 ? [{ name: note.name, contentType: note.type || 'application/octet-stream', base64: await fileBase64(note) }] : undefined; return run('receipt.create', { poId: po.id, supplierReference: text(d, 'ref'), ...(documents ? { documents } : {}), lines: po.lines.map((l: any) => ({ lineId: l.id, quantity: text(d, `q.${l.id}`), locationId: text(d, 'locationId'), lot: text(d, `lot.${l.id}`), dates: readLotDates(d, `dates.${l.id}.`), inspection: text(d, 'inspection'), ...(text(d, `serials.${l.id}`) ? { serials: text(d, `serials.${l.id}`) } : {}), ...(text(d, `dmg.${l.id}`) ? { damage: { quantity: text(d, `dmg.${l.id}`), reason: text(d, `why.${l.id}`) } } : {}) })).filter((l: any) => l.quantity && positive(l.quantity)) }) }}>
        <Field label="Packing slip" name="ref" /><Field label="Delivery note file (optional)" name="note" type="file" required={false} /><Choose label="Into location" name="locationId" defaultValue={po.inventoryPolicy?.locationId ?? ''} options={options(rows(s, 'locations'), r => r.name)} />
        <Choose label="Inspection" name="inspection" defaultValue={customization.receiptInspectionDefault} options={[{ value: 'accept', label: 'Accept into stock' }, { value: 'quarantine', label: 'Hold in quarantine' }]} />
        {po.lines.filter((l: any) => positive(minus(l.quantity, l.received))).map((l: any) => <div className="line" key={l.id}><Field label={`${itemName(s, l.itemId)} (outstanding ${qty(minus(l.quantity, l.received))})${po.lines.filter((x: any) => x.itemId === l.itemId).length > 1 ? ` · delivery ${day(l.expectedDate ?? po.expectedDate)}` : ""}`} name={`q.${l.id}`} inputMode="decimal" required={false} /><Field label="Supplier lot" name={`lot.${l.id}`} required={false} />{serialTracked(s, l.itemId) && <Field label="Serials" name={`serials.${l.id}`} hint={serialHint} required={false} />}<Field label="Damaged units (quarantined)" name={`dmg.${l.id}`} inputMode="decimal" required={false} /><Field label="Damage reason" name={`why.${l.id}`} required={false} /><LotDateFields prefix={`dates.${l.id}.`} /></div>)}
      </Form>}
      {rows(s, 'receipts').filter(r => r.poId === po.id).map(r => <div key={r.id}><p className="muted">{r.reference} · {r.supplierReference} · {when(r.createdAt)} · {words(r.status)}{(r.documents ?? []).length > 0 && ` · ${r.documents.map((x: any) => x.name).join(', ')}`}{r.lines.filter((l: any) => l.damageReason).map((l: any) => <small key={l.movementId}> {qty(l.quantity)} damaged: {l.damageReason}.</small>)} <ReceiptAllocation larder={larder} receipt={r} /></p><ReceiptJobAllocation larder={larder} receipt={r} /><SalesAllocation larder={larder} receipt={r} /></div>)}
      {open && <SupplyChanges larder={larder} po={po} />}
      <ApprovedSupplyChanges larder={larder} po={po} />
      {!open && po.status !== 'draft' && <Empty>{po.status === 'cancelled' ? 'Cancelled: nothing is still expected.' : 'Fully received.'}</Empty>}
    </Card>
    <OrderMail key={po.id} larder={larder} kind="purchase-order" order={po} />
    <PurchaseAccounting larder={larder} po={po} />
  </div>
}

function SupplierReplies({ larder, po, open }: { larder: Larder; po: Rec; open: boolean }) {
  const s = larder.state!, scope = s.actor.scope
  if (scope && (scope.locations !== null || scope.costs)) return null
  const { run, busy } = larder
  const buyer = can(s, ['manager', 'buyer'])
  const approve = buyer && !scope?.removed.some(door => ['po.confirm', 'po.reply.approve'].includes(door))
  const outstanding = po.lines.filter((l: Rec) => positive(minus(l.quantity, l.received)))
  const replies = rows(s, 'supplierReplies').filter(r => r.poId === po.id && r.status !== 'superseded').reverse()
  return <>
    {buyer && open && <Form title="Attach supplier reply" submit="Preview delivery change" busy={busy} onSubmit={async d => {
      const file = d.get('replyFile') as File | null
      return run('po.reply.preview', {
        poId: po.id, version: po.version, lineId: text(d, 'lineId'), expectedDate: text(d, 'expectedDate'),
        source: text(d, 'source'), reference: text(d, 'reference'), message: text(d, 'message'),
        ...(file && file.size > 0 ? { evidence: { name: file.name, contentType: file.type || 'application/octet-stream', base64: await fileBase64(file) } } : {}),
      })
    }}>
      <Choose label="Purchase order line" name="lineId" defaultValue={outstanding.length === 1 ? outstanding[0].id : ''} options={options(outstanding, l => `${itemName(s, l.itemId)} · ${qty(minus(l.quantity, l.received))} outstanding · ${day(l.expectedDate ?? po.expectedDate)}`)} />
      <Field label="Delivery date in the reply" name="expectedDate" type="date" />
      <Choose label="Reply source" name="source" options={['email', 'portal', 'phone', 'in person', 'other'].map(value => ({ value, label: words(value) }))} />
      <Field label="Reply reference" name="reference" maxLength={120} />
      <Area label="Quoted supplier reply" name="message" maxLength={4000} />
      <Field label="Original reply file (optional)" name="replyFile" type="file" required={false} />
    </Form>}
    {replies.map(reply => {
      const stale = reply.refreshRequired || reply.poVersion !== po.version || reply.stateVersion !== s.version || reply.asOf !== new Date().toISOString().slice(0, 10)
      const pending = reply.status === 'preview'
      const actionable = open && outstanding.some((line: Rec) => line.id === reply.lineId)
      const action = { reviewId: reply.id, version: reply.version }
      return <section key={reply.id} aria-label="Supplier reply review" className="form">
        <h3>{pending ? 'Supplier reply review' : 'Approved supplier reply'} · {itemName(s, reply.itemId)}</h3>
        <p>Expected delivery {day(reply.previousDate)} → {day(reply.expectedDate)}</p>
        <blockquote style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{reply.message}</blockquote>
        <p>{words(reply.source)} · {reply.reference}{reply.evidence && <> · <a href={`/api/larder/attachments/${reply.evidence.id}`}>{reply.evidence.name}</a></>}</p>
        <h4>Customer promise impact</h4>
        <p className="muted">Projected material coverage as of {day(reply.asOf)}. Machine and labor capacity need a separate review.</p>
        {reply.impact.length === 0 ? <p>No projected material changes for open customer promises.</p> :
          <Table head={['Customer order', 'Promised date', 'Material needed', 'Shortage before', 'Shortage after']} numeric={[3, 4]}>
            {reply.impact.map((r: any, i: number) => <tr key={i}>
              <td><a href={`#orders/${r.orderId}`}>{r.reference}</a></td><td>{day(r.promiseDate)}</td>
              <td>{itemName(s, r.itemId)}<small>By {day(r.requiredBy)}</small></td>
              <td className="num"><span>{qty(r.beforeShort)} {unitOf(s, r.itemId)}</span>{r.beforeLastSupplyOn && <small>Last allocated supply {day(r.beforeLastSupplyOn)}</small>}</td>
              <td className="num"><span>{qty(r.afterShort)} {unitOf(s, r.itemId)}</span>{r.afterLastSupplyOn && <small>Last allocated supply {day(r.afterLastSupplyOn)}</small>}</td>
            </tr>)}
          </Table>}
        {pending && !actionable && <p>This delivery line has closed.</p>}
        {pending && actionable && stale && <p className="warn-text">Planning inputs changed. Refresh the preview before approval.</p>}
        {pending && actionable && buyer && <button type="button" className="button" disabled={busy} onClick={() => run('po.reply.refresh', action)}>Refresh reply preview</button>}
        {pending && actionable && !stale && approve && <button type="button" className="button primary" disabled={busy} onClick={() => run('po.reply.approve', action)}>Approve delivery date</button>}
        {!pending && <p>Approved by {personName(s, reply.approvedBy)} · {when(reply.approvedAt)}</p>}
      </section>
    })}
  </>
}

const woTone = (status: string) => status === 'released' ? 'info' : status === 'closed' ? 'good' : 'warn'
function Works({ larder }: { larder: Larder }) {
  const s = larder.state!, statuses = useOrderStatusList(s, 'work'), list = statuses.list(rows(s, 'workOrders'))
  return <><DowntimeReport larder={larder} /><Card title="Work orders">{statuses.controls}{list.length === 0 ? <Empty>{rows(s, 'workOrders').length ? 'No work orders match these filters.' : 'No work orders yet. Draft one from a shortage or below.'}</Empty> :
    <Table head={['Work order', 'Makes', 'Dates', 'BOM', 'Status', 'Materials / production', 'Done']} numeric={[6]}>{list.map(w => <tr key={w.id}><td><a href={`#make/wo/${w.id}`}>{w.reference}</a><OrderRank status={statuses.status(w.id)} /><OrderStatusActions larder={larder} kind="work" order={w} status={statuses.status(w.id)} /></td><td>{qty(w.quantity)} {itemName(s, w.itemId)}</td><td>Needed {day(w.requiredBy)}<small>Expected completion {day(w.expectedOn ?? w.requiredBy)}</small></td><td>{w.bomRevision ? `Rev ${w.bomRevision}` : w.configuration ? `Configured rev ${w.configuration.revision}` : '—'}</td><td><Chip tone={woTone(w.status)}>{words(w.status)}</Chip></td><td><OrderStatusDisplay s={s} status={statuses.status(w.id)} /></td><td className="num">{qty(w.output)}</td></tr>)}</Table>}</Card>
    {can(s, ['manager', 'production', 'planner', 'agent']) && <Card title="New work order"><Form submit="Save draft" busy={larder.busy} onSubmit={d => larder.run('wo.draft', { itemId: text(d, 'itemId'), quantity: text(d, 'quantity'), requiredBy: text(d, 'requiredBy'), reason: text(d, 'reason') })}>
      <Choose label="Item to make" name="itemId" options={options(rows(s, 'items').filter(i => i.kind === 'make' && !i.archived), r => `${r.name} · ${r.sku}`)} /><Field label="Quantity" name="quantity" inputMode="decimal" /><Field label="Needed by" name="requiredBy" type="date" /><Field label="Reason" name="reason" /></Form></Card>}</>
}

function Work({ larder, w }: { larder: Larder; w: Rec }) {
  const s = larder.state!, run = larder.run, busy = larder.busy, prod = can(s, ['manager', 'production'])
  const reserved = (lineId: string) => rows(s, 'reservations').filter(r => r.demandId === w.id && r.lineId === lineId)
  return <div className="split">
    <Card title={<>{w.reference} <Chip tone={woTone(w.status)}>{words(w.status)}</Chip></>}>
      {w.configuration && <ConfigurationNote s={s} c={w.configuration} />}
      {w.bomRevisions?.length > 0 && <p className="muted">Pinned recipes: {w.bomRevisions.map((b: any) => `${itemName(s, b.itemId)} rev ${b.revision} (yield ${b.yield})`).join('; ')}</p>}
      <p className="meta">Make {qty(w.quantity)} {itemName(s, w.itemId)} by {day(w.requiredBy)}{w.bomRevision && ` · pinned to BOM revision ${w.bomRevision}`}</p><p>{w.reason}</p>{w.engineeringBomIds && <p>Engineering review pins: {Object.entries(w.engineeringBomIds).map(([itemId, bomId]) => `${itemName(s, itemId)} rev ${byId(s, 'boms', bomId)?.revision}`).join('; ')}. <a href="#make/boms">Review and acknowledge engineering changes</a>.</p>}
      {w.status === 'draft' && prod && <div className="actions"><button className="button primary" disabled={busy} onClick={() => run('wo.release', { workOrderId: w.id, version: w.version })}>Release and reserve materials</button></div>}
      {w.components.length > 0 && <Table head={['Material', 'Required', 'Issued', 'Reserved']} numeric={[1, 2, 3]}>{w.components.map((l: any) => <tr key={l.id}><td>{itemName(s, l.itemId)}</td><td className="num">{qty(l.required)} {unitOf(s, l.itemId)}</td><td className="num">{qty(l.issued)}</td><td className="num">{reserved(l.id).map(r => `${qty(r.quantity)} at ${locationName(s, r.locationId)}`).join(', ') || '0'}</td></tr>)}</Table>}
      {w.inventoryPolicy && <section aria-label="Inventory policy demand pegs"><h3>Inventory policy supply</h3><p>Planned destination: {locationName(s, w.inventoryPolicy.locationId)}.</p>{(w.inventoryPolicy.pegs ?? []).map((peg: any, i: number) => <p key={i}><a href={`#orders/${peg.orderId}`}>{byId(s, 'salesOrders', peg.orderId)?.reference ?? 'Original customer order'}</a> · {qty(peg.quantity)} · required {day(peg.requiredBy)}</p>)}</section>}
      <WorkLedger larder={larder} w={w} />
      <WorkOperations larder={larder} w={w} />
      <p>Output {qty(w.output)} · scrap {qty(w.scrap)} · standard cost {money(w.standardUnitCost)} each</p>
      {w.cost && <p>Materials used {money(w.cost.materials)} · variance {money(w.cost.variance)} · actual {money(w.cost.actualUnitCost)} each</p>}
      {(w.shortages ?? []).length > 0 && <p className="warn-text">Short: {stories(s, w, schedule(s, new Date())).join('; ')}. <button className="link" onClick={() => run('wo.reserve', { workOrderId: w.id })}>Try reserving again</button></p>}
    </Card>
    <CoProducts larder={larder} w={w} />
    <WorkBatchHistory larder={larder} w={w} />
    <WorkTransfers larder={larder} w={w} />
    <ReworkOrders larder={larder} jobId={w.id} />
    <WorkQuality larder={larder} w={w} />
    {w.status === 'released' && <Card title="Record the work">
      {can(s, ['manager', 'production', 'warehouse']) && <ScanPanel larder={larder} use="issue" doc={w} />}
      {can(s, ['manager', 'production', 'warehouse']) && <Form title="Issue materials" submit="Issue" busy={busy} onSubmit={d => run('wo.issue', { workOrderId: w.id, lines: w.components.map((l: any) => ({ itemId: l.itemId, locationId: text(d, 'locationId'), quantity: text(d, `q.${l.id}`), ...(text(d, `serials.${l.id}`) ? { serials: text(d, `serials.${l.id}`) } : {}) })).filter((l: any) => l.quantity && positive(l.quantity)) })}>
        <Choose label="From location" name="locationId" options={options(rows(s, 'locations'), r => r.name)} />
        {w.components.map((l: any) => <Field key={l.id} label={`${itemName(s, l.itemId)} actually used (${unitOf(s, l.itemId)})`} name={`q.${l.id}`} defaultValue={positive(minus(l.required, l.issued)) ? minus(l.required, l.issued) : ''} inputMode="decimal" required={false} />)}
        {w.components.filter((l: any) => serialTracked(s, l.itemId)).map((l: any) => <Field key={`serials.${l.id}`} label={`${itemName(s, l.itemId)} serials`} name={`serials.${l.id}`} hint={serialHint} required={false} />)}</Form>}
      {prod && !w.coProductPlan && <Form title="Record output" submit="Record output" busy={busy} onSubmit={d => run('wo.output', { workOrderId: w.id, version: w.version, locationId: text(d, 'locationId'), quantity: text(d, 'quantity') || '0', scrap: text(d, 'scrap') || '0', scrapReason: text(d, 'scrapReason'), lot: text(d, 'lot'), ...(text(d, 'serial') ? { serials: [text(d, 'serial')] } : {}), dates: readLotDates(d, 'dates.'), ...(Object.keys(Object.fromEntries(d)).some(k => k.startsWith('allocation.') && text(d, k)) ? { allocations: (s.workMaterialPools?.[w.id] ?? []).filter((a: Rec) => text(d, `allocation.${a.movementId}`)).map((a: Rec) => ({ movementId: a.movementId, quantity: text(d, `allocation.${a.movementId}`) })) } : {}) })}>
        <ScanOutputLabel workOrderId={w.id} /><Choose label="Into location" name="locationId" defaultValue={w.inventoryPolicy?.locationId ?? ''} options={options(rows(s, 'locations'), r => r.name)} /><Field label="Good quantity" name="quantity" inputMode="decimal" required={false} /><Field label="Scrapped" name="scrap" inputMode="decimal" required={false} /><Field label="Scrap reason" name="scrapReason" required={false} /><Field label="Batch" name="lot" required={false} />{serialTracked(s, w.itemId) && <Field label="Serial" name="serial" hint="One serialized unit per output" required={false} />}<LotDateFields prefix="dates." manufactured={false} />
        {w.traceAllocationVersion && <fieldset className="lines wide"><legend>Component lots used in this output batch</legend><p>For a partial batch, enter actual quantities from each issued lot. A single final batch uses all remaining issued inputs automatically. Split/merge jobs share source lots; choose the actual lot quantities within this job's WIP allowance.</p>{(s.workMaterialPools?.[w.id] ?? []).map((a: Rec) => <Field key={a.movementId} label={`${itemName(s, a.itemId)} · lot ${byId(s, 'lots', a.lotId)?.code ?? 'unlotted'} · source ${byId(s, 'workOrders', a.workOrderId)?.reference}`} name={`allocation.${a.movementId}`} required={false} hint={`Source unallocated ${a.quantity}; this job remaining ${a.jobRemaining}`} />)}</fieldset>}
      </Form>}
      {prod && !w.coProductPlan && <Form submit="Close work order" quiet busy={busy} note="Releases leftover reservations and records the material cost and variance." onSubmit={() => run('wo.close', { workOrderId: w.id, version: w.version })}><span /></Form>}
    </Card>}
  </div>
}
