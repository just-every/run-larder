import { OrderMail } from './order-mail'
import { QuoteReview } from './quote-review'
import { DocumentPreviewLink } from './document-preview'
import { WavePicking } from './wave-picking'
import { ShipmentCertificates } from './certificates'
import { ScanPanel } from './scan'
import { serialHint, serialTracked } from './serials'
import { Fragment, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { byId, can, itemName, locationName, partyName, pickBalances, rows, sku, spareNow, unitOf, type LarderState, type PickBalance, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip, Choose, Details, Empty, Field, Form, Lines, Table, fileBase64, options, readLines, text } from './controls'
import { day, isZero, minus, money, negative, perUnit, plus, positive, qty, timesMoney, unitLabel, words } from './format'
import { NeedsList } from './needs'
import { ConfigurationNote, ConfigureQuote } from './configure'
import { FefoPick } from './lot-expiry'
import { OrderChanges } from './order-changes'
import { OrderAnswers } from './order-answers'
import { commercialValue } from './order-value'
import { invoiceStatuses, salesInvoice, OrderLines, OrderRank, OrderStatusActions, OrderStatusDisplay, SalesLineSupply, useOrderStatusList } from './order-status'

const reservedFor = (s: LarderState, orderId: string, lineId: string) => plus(...rows(s, 'reservations').filter(r => r.demandId === orderId && r.lineId === lineId).map(r => r.quantity))
const openOf = (l: any) => minus(minus(l.quantity, l.shipped), l.cancelled)
const statusTone = (status: string) => status === 'confirmed' || status === 'shipped' ? 'good' : status === 'part shipped' ? 'warn' : status === 'cancelled' ? 'bad' : 'neutral'
const externalChannels = [{ value: 'shopify', label: 'Shopify' }, { value: 'amazon', label: 'Amazon (merchant-fulfilled)' }]
const channels = [{ value: 'wholesale', label: 'Wholesale' }, ...externalChannels]
const channelOf = (order: Rec) => order.channelImport ? order.channel : 'wholesale'
const channelLabel = (order: Rec) => channels.find(channel => channel.value === channelOf(order))?.label
const externalReference = (order: Rec) => order.channelImport?.reference || order.customerReference
const moveInReference = (order: Rec) => order.sourceReference && `${order.sourceSystem === 'katana' ? 'Katana' : 'Odoo'} ${order.sourceReference}`

const invoiceKey = (order: Rec) => `${order.id}:${order.version}`
const mayInvoice = (s: LarderState) => {
  const scope = s.actor.scope
  return can(s, ['manager', 'accounts']) && !scope?.costs && scope?.locations == null
}

function InvoiceStatus({ status }: { status?: string }) {
  return <Chip tone={status === 'Invoiced' ? 'good' : status === 'Partially invoiced' ? 'warn' : 'neutral'}>{status ?? 'Restricted'}</Chip>
}

export function Orders({ larder, id }: { larder: Larder; id?: string }) {
  const s = larder.state!
  const [invoiceFilter, setInvoiceFilter] = useState('all'), [selectedOrders, setSelectedOrders] = useState<string[]>([])
  const clearSelection = () => setSelectedOrders([])
  const statuses = useOrderStatusList(s, 'sales', clearSelection)
  const [expanded, setExpanded] = useState<string[]>([])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filtersButton = useRef<HTMLButtonElement>(null)
  const [channel, setChannel] = useState('all')
  const order = id ? byId(s, 'salesOrders', id) : undefined
  if (order) return <OrderWorkspace key={order.id} larder={larder} order={order} />
  const list = statuses.list(rows(s, 'salesOrders').filter(order => channel === 'all' || channelOf(order) === channel)).filter(o => invoiceFilter === 'all' || salesInvoice(s, o.id)?.status === invoiceFilter)
  const eligible = (o: Rec) => mayInvoice(s) && salesInvoice(s, o.id)?.canInvoiceAll === true
  const eligibleOrders = new Map(list.filter(eligible).map(order => [invoiceKey(order), order]))
  const selected = selectedOrders.flatMap(key => eligibleOrders.get(key) ?? [])
  async function invoiceAll() {
    if (await larder.run('so.invoice', { orders: selected.map(o => ({ orderId: o.id, version: o.version })) })) clearSelection()
  }
  const constraints = [
    ...statuses.constraints,
    channel !== 'all' && `Channel · ${channels.find(c => c.value === channel)?.label}`,
    invoiceFilter !== 'all' && `Invoice · ${invoiceFilter}`,
  ].filter(Boolean)
  function clearFilters() {
    statuses.clearFilters()
    setChannel('all')
    setInvoiceFilter('all')
    filtersButton.current?.focus()
  }
  return <div className="page">
    <SalesTools larder={larder} />
    <Card className="sales-list" title="Open and recent orders" aside={<div className="sales-bulk">
      <span role="status" className="muted">{list.length} of {rows(s, 'salesOrders').length} orders</span>
      {list.some(eligible) && <button type="button" className="button" disabled={larder.busy || !selected.length} onClick={invoiceAll}>Invoice all</button>}
    </div>}>
      <div className="sales-filters" onKeyDown={e => {
        if (e.key === 'Escape' && filtersOpen) {
          setFiltersOpen(false)
          filtersButton.current?.focus()
        }
      }}>
        <div className="sales-toolbar">
          {statuses.sortField}
          {statuses.productionField}
          <button type="button" className="button" ref={filtersButton} aria-expanded={filtersOpen} aria-controls="sales-options"
            onClick={() => setFiltersOpen(open => !open)}>Filters</button>
        </div>
        <div id="sales-options" hidden={!filtersOpen}>
          {statuses.materialField}
          {statuses.rankField}
          <Choose label="Sales channel" name="sales-channel" value={channel} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { setChannel(e.target.value || 'all'); clearSelection() }} options={[{ value: 'all', label: 'All channels' }, ...channels]} />
          <Choose label="Invoice status" name="invoice-status" value={invoiceFilter} onChange={(e: ChangeEvent<HTMLSelectElement>) => { setInvoiceFilter(e.target.value || 'all'); clearSelection() }} options={[{ value: 'all', label: 'All' }, ...invoiceStatuses.map(value => ({ value, label: value }))]} />
        </div>
        {constraints.length > 0 && <div className="sales-constraints">
          {constraints.map(label => <span className="chip" key={String(label)}>{label}</span>)}
          <button className="button" type="button" onClick={clearFilters}>Clear filters</button>
        </div>}
      </div>
      {selected.length > 0 && <p className="sales-selection" role="status">{selected.length} selected · Each selected order will receive a local invoice.</p>}
      {list.length === 0 ? <Empty>{rows(s, 'salesOrders').length ? 'No orders match these filters.' : 'No orders yet. Quotes and imported orders will appear here.'}</Empty> :
        <Table head={['Order', 'Customer', 'Promised', 'Status', 'Materials / production', 'Remaining to ship', 'Invoice status', 'Value']} numeric={[7]}>{list.flatMap(o => {
          const status = statuses.status(o.id), open = expanded.includes(o.id)
          const key = invoiceKey(o), checked = selectedOrders.includes(key)
          return [<tr key={o.id}>
            <td><a href={`#orders/${o.id}`}>{o.reference}</a>{externalReference(o) && <small>{externalReference(o)}</small>}{o.sourceReference && <small>{moveInReference(o)}</small>}<OrderRank status={status} /><OrderStatusActions larder={larder} kind="sales" order={o} status={status} /></td>
            <td><div>{partyName(s, o.customerId)}<small>{channelLabel(o)}</small></div></td>
            <td>{day(o.promiseDate)}</td>
            <td><Chip tone={statusTone(o.status)}>{words(o.status)}</Chip></td>
            <td>
              <div>
                <OrderStatusDisplay s={s} status={status} summaryOnly />
                {!!status?.lines.length && <button type="button" className="material-toggle" aria-expanded={open}
                  aria-label={`${open ? 'Hide' : 'View'} materials for ${o.reference}`} aria-controls={open ? `materials-${o.id}` : undefined}
                  onClick={() => setExpanded(ids => open ? ids.filter(id => id !== o.id) : [...ids, o.id])}>
                  {open ? 'Hide materials' : 'View materials'}
                </button>}
              </div>
            </td>
            <td><div><RemainingToShip s={s} order={o} /></div></td>
            <td><div><InvoiceStatus status={salesInvoice(s, o.id)?.status} />{eligible(o) && <label className="check">
              <input type="checkbox" checked={checked} disabled={larder.busy || (!checked && selected.length >= 100)} onChange={e => setSelectedOrders(keys => e.target.checked ? [...keys, key] : keys.filter(id => id !== key))} aria-label={`Invoice ${o.reference}`} /> Invoice
            </label>}</div></td>
            <td className="num">{o.currency === 'CAD' ? <span style={{ whiteSpace: 'normal' }}>{commercialValue(s, o)}</span> : commercialValue(s, o)}</td></tr>,
          open && status && <tr key={`materials-${o.id}`} className="material-row">
            <td colSpan={8}><section id={`materials-${o.id}`} aria-label={`Materials for ${o.reference}`}>
              <h3>{o.reference} · Materials and production</h3>
              <div className="material-lines"><OrderLines s={s} status={status} /></div>
            </section></td>
          </tr>]
        })}</Table>}
    </Card>
  </div>
}

function OrderInvoices({ larder, order }: { larder: Larder; order: Rec }) {
  const s = larder.state!, summary = salesInvoice(s, order.id)
  const lines = (order.lines as { id: string; itemId: string }[]).map((line, i) => ({
    ...line, number: i + 1, available: summary?.lines?.find(l => l.lineId === line.id)?.available,
  })).filter(line => positive(line.available))
  const target = { orderId: order.id, version: order.version }
  return <Card title="Invoices">
    <InvoiceStatus status={summary?.status} />
    {mayInvoice(s) && summary?.canInvoiceAll === true && <>
      <p className="muted">Invoices are recorded locally from posted shipments.</p>
      <button type="button" className="button" disabled={larder.busy} onClick={() => larder.run('so.invoice', target)}>Invoice all</button>
      {!!lines.length && <details>
        <summary>Invoice some…</summary>
        <Form submit="Record selected quantities" busy={larder.busy} onSubmit={d => larder.run('so.invoice', { ...target, lines: lines.map(line => ({ lineId: line.id, quantity: text(d, line.id) })).filter(line => line.quantity && !isZero(line.quantity)) })}>
          {lines.map(line => <Field key={line.id} label={`Line ${line.number}: ${itemName(s, line.itemId)} invoice quantity`} name={line.id} inputMode="decimal" required={false} hint={`${qty(line.available)} ${unitLabel(unitOf(s, line.itemId))} available to invoice`} />)}
        </Form>
      </details>}
    </>}
  </Card>
}

function RemainingToShip({ s, order }: { s: LarderState; order: Rec }) {
  if (order.status === 'quote') return <>—</>
  const lines = order.lines.filter((line: any) => positive(openOf(line)))
  return lines.length ? lines.map((line: any) => <div key={line.id}>{qty(openOf(line))} {unitLabel(unitOf(s, line.itemId))} · {sku(s, line.itemId)}</div>) : <>0</>
}

function SalesTools({ larder }: { larder: Larder }) {
  const s = larder.state!, scope = s.actor.scope
  const sales = can(s, ['manager', 'sales'])
  const canImport = sales && scope?.locations == null && !scope?.costs && !scope?.removed?.includes('so.confirm')
  const picking = can(s, ['manager', 'warehouse'])
  const review = picking && rows(s, 'pickWaves').some(w => w.status === 'review' && w.stateVersion === s.version)
  const [active, setActive] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  const tools = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!active) return
    const panel = tools.current?.querySelector<HTMLElement>('.sales-tool:not([hidden])')
    panel?.scrollIntoView({ block: 'start' })
    panel?.querySelector<HTMLElement>('form :is(input, select, textarea):enabled')?.focus()
  }, [active])
  function close() {
    setActive('')
    opener.current?.focus()
  }
  function action(id: 'quote' | 'wave' | 'import', label: string) {
    return <button type="button" className={id === 'quote' ? 'button primary' : 'button'}
      aria-controls={`sales-${id}`} aria-expanded={active === id} onClick={e => {
        opener.current = e.currentTarget
        setActive(active === id ? '' : id)
      }}>{label}</button>
  }
  const dismiss = <button type="button" className="button sales-close" onClick={close}>Close</button>
  return <>
    <header className="page-head sales-head">
      <h1>Sales orders</h1>
      <div>
        {canImport && action('import', 'Import')}
        {picking && action('wave', review ? 'Review wave' : 'Wave picking')}
        {sales && action('quote', 'New quote')}
      </div>
    </header>
    <div ref={tools} className="sales-tools" onKeyDown={e => {
      if (e.key === 'Escape' && !e.defaultPrevented) close()
    }}>
      {picking && <div id="sales-wave" hidden={active !== 'wave'} className="sales-tool">
        {dismiss}
        <WavePicking larder={larder} />
      </div>}
      {sales && <div id="sales-quote" hidden={active !== 'quote'} className="sales-tool">
        {dismiss}
        <Card title="New quote"><Form submit="Save quote" busy={larder.busy} onSubmit={async d => { const r = await larder.run('so.quote', { customerId: text(d, 'customerId'), promiseDate: text(d, 'promiseDate'), customerReference: text(d, 'customerReference'), lines: readLines(d) }); if (r) window.location.hash = `orders/${r.id}`; return r }}>
          <Choose label="Customer" name="customerId" options={options(rows(s, 'parties').filter(p => p.kind !== 'supplier'), r => r.name)} />
          <Field label="Promise date" name="promiseDate" type="date" />
          <Field label="Customer reference" name="customerReference" required={false} />
          <Lines items={rows(s, 'items').filter(i => !i.archived)} />
        </Form></Card>
        <ConfigureQuote larder={larder} />
      </div>}
      {canImport && <div id="sales-import" hidden={active !== 'import'} className="sales-tool">
        {dismiss}
        <ChannelOrderImport larder={larder} />
      </div>}
    </div>
  </>
}

function ChannelOrderImport({ larder }: { larder: Larder }) {
  const s = larder.state!
  return <Card title="Import channel orders">
    <Form submit="Import orders" busy={larder.busy} note="Upload a file in the Larder JSON format for one channel and customer. Larder reserves available stock for orders that pass your margin policy." onSubmit={async d => {
      const file = d.get('file') as File
      const result = await larder.run('so.importChannel', { channel: text(d, 'channel'), customerId: text(d, 'customerId'), content: await file.text() })
      if (result) {
        const outcomes = result.orders.map((order: { outcome: string }) => order.outcome)
        larder.setNotice(`${outcomes.filter((outcome: string) => outcome === 'imported').length} imported, ${outcomes.filter((outcome: string) => outcome === 'replayed').length} already imported, ${outcomes.filter((outcome: string) => outcome === 'needs approval').length} awaiting margin approval.`)
      }
      return result
    }}>
      <Choose label="Import channel" name="channel" options={externalChannels} />
      <Choose label="Import customer" name="customerId" options={options(rows(s, 'parties').filter(p => p.kind !== 'supplier'), p => p.name)} />
      <Field label="Order JSON file" name="file" type="file" accept=".json,application/json" />
    </Form>
    <details><summary>Order file format</summary>
      <p>Supply a JSON object with <code>currency</code> set to <code>USD</code> and an <code>orders</code> array. Each order needs <code>sourceId</code>, <code>reference</code>, <code>promiseDate</code> (YYYY-MM-DD), <code>fulfillment</code> set to <code>merchant</code>, and a <code>lines</code> array. Each line needs a catalog <code>sku</code>, <code>quantity</code> in its base unit and <code>unitPrice</code> in USD. Write quantities and prices as decimal strings.</p>
    </details>
  </Card>
}


function Availability({ s, line, larder, order, balances, showPicking }: { s: LarderState; line: Rec; larder: Larder; order: Rec; balances: PickBalance[]; showPicking: () => void }) {
  const itemId = line.itemId
  const a = s.availability.find((x: any) => x.itemId === itemId), item = byId(s, 'items', itemId)
  const pos = rows(s, 'purchaseOrders').filter(p => ['approved', 'confirmed', 'part received'].includes(p.status)).flatMap(p =>
    p.lines.filter((l: any) => l.itemId === itemId && positive(minus(l.quantity, l.received))).map((l: any) => `${p.reference} · due ${day(l.expectedDate ?? p.expectedDate)}`))
  const wos = rows(s, 'workOrders').filter(w => w.status === 'released' && w.itemId === itemId)
    .map(w => ({ w, remaining: minus(w.quantity, plus(w.output, w.scrap)) })).filter(x => positive(x.remaining))
  const short = s.shortages.find((x: any) => x.itemId === itemId)
  const reservedHere = plus(...rows(s, 'reservations').filter(r => r.itemId === itemId && r.demandId === order.id).map(r => r.quantity))
  const held = reservedFor(s, order.id, line.id)
  const here = balances.filter(x => x.r.lineId === line.id)
  const picked = plus(...here.map(x => x.picked)), packed = plus(...here.map(x => x.packed)), toPick = plus(...here.map(x => x.toPick))
  const open = ['confirmed', 'part shipped'].includes(order.status)
  return <Card title="Selected line availability" className="availability">
    <p className="item-title"><span><strong>{lineLabel(s, order, line.id, itemId)}</strong><span className="muted">{item?.sku} · {unitLabel(item?.baseUnit)}</span></span></p>
    {!a || a.restricted ? <p className="muted">{a?.restricted || 'Stock figures unavailable.'}</p> : <>
      {open && <p>{positive(line.shipped) && <>{qty(line.shipped)} shipped · </>}<strong>{qty(openOf(line))} left to ship</strong> · {qty(toPick)} to pick · {qty(picked)} picked · {qty(packed)} packed · {qty(minus(openOf(line), held))} unreserved</p>}
      <SalesLineSupply s={s} orderId={order.id} lineId={line.id} />
      <dl className="facts">
        <div><dt>On hand</dt><dd>{qty(a.onHand)}</dd></div>
        <div><dt>Reserved for this order</dt><dd>{qty(reservedHere)}</dd></div>
        <div><dt>Reserved for others</dt><dd>{qty(minus(a.reserved, reservedHere))}</dd></div>
        {!isZero(a.quarantine) && <div><dt>In quarantine</dt><dd>{qty(a.quarantine)}</dd></div>}
        {!isZero(a.expired) && <div><dt>Expired or due for retest</dt><dd>{qty(a.expired)}</dd></div>}
        <div><dt>Free now{negative(a.available) && <small>Reservations exceed usable stock</small>}</dt><dd>{qty(a.available)}</dd></div>
        <div><dt>Unreserved demand</dt><dd>{qty(a.unreservedDemand)}</dd></div>
        <div className="atp"><dt>Spare for new orders now</dt><dd>{qty(spareNow(a))}</dd></div>
        <div><dt>Expected from purchase<small>{pos.join(', ') || 'None open'}</small></dt><dd>{qty(a.expectedPurchase)}</dd></div>
        <div><dt>Expected from work orders{wos.length ? wos.map(({ w, remaining }) => <small key={w.id}>
          <a href={`#make/wo/${w.id}`}>{w.reference}</a> · {qty(remaining)} {w.expectedOn ? 'expected' : 'needed by'} {day(w.expectedOn ?? w.requiredBy)} · BOM rev {w.bomRevision}
        </small>) : <small>None released</small>}</dt><dd>{qty(a.expectedProduction)}</dd></div>
        <div><dt>Projected balance<small>Includes expected stock. Check dates and lot eligibility before promising.</small></dt><dd className={negative(a.availableToPromise) ? 'red' : ''}>{qty(a.availableToPromise)}</dd></div>
      </dl>
    </>}
    {open && <div className="stack">
      {can(s, ['manager', 'sales', 'warehouse']) && <button className="button primary" disabled={larder.busy} onClick={() => larder.run('so.reserve', { orderId: order.id })}>Reserve stock</button>}
      {short && can(s, ['manager', 'buyer', 'production', 'planner', 'agent']) && <button className="button" disabled={larder.busy} onClick={async () => { const r = await larder.run('plan.draft', { itemId }); if (r) window.location.hash = `make/${item?.kind === 'make' ? 'wo' : 'po'}/${r.id}` }}>{item?.kind === 'make' ? 'Draft work order' : 'Draft purchase order'} for {qty(short.shortage)} short</button>}
      <button type="button" className="button" onClick={showPicking}>Pick and pack</button>
    </div>}
  </Card>
}

const resaleEvidenceMessages: Record<string, string> = {
  'missing-certificate': 'No resale certificate attached.',
  'expired-certificate': 'The resale certificate has expired.',
  'missing-jurisdiction': 'Record the ship-to jurisdiction to check the certificate.',
  'jurisdiction-mismatch': 'The certificate jurisdiction differs from the ship-to jurisdiction.',
  'matching-certificate': 'Matching resale certificate on file.',
}

function OrderTaxEvidence({ larder, order }: { larder: Larder; order: Rec }) {
  const state = larder.state!
  const certificate = order.resaleCertificate
  const canEdit = order.status === 'quote' && can(state, ['manager', 'sales'])
  const save = (fields: object) => larder.run('so.taxEvidence', { orderId: order.id, version: order.version, ...fields })
  return <Card title="Sales tax and resale evidence" aside={<Chip tone="warn">Tax unresolved</Chip>}>
    <p>Ship-to jurisdiction <strong>{order.shipToJurisdiction || 'Unspecified'}</strong></p>
    <p>{resaleEvidenceMessages[state.salesTax?.[order.id]?.evidenceStatus ?? 'missing-certificate']}</p>
    {certificate && <p><a href={`/api/larder/attachments/${certificate.evidence.id}`} download>{certificate.evidence.name}</a>
      {' · '}{certificate.jurisdiction}{' · Expires '}{day(certificate.expiresOn)} (UTC)</p>}
    {canEdit && <>
      <Form key={order.shipToJurisdiction} submit="Save ship-to jurisdiction" quiet busy={larder.busy} onSubmit={d => save({ shipToJurisdiction: text(d, 'shipToJurisdiction') })}>
        <Field label="Ship-to jurisdiction" name="shipToJurisdiction" maxLength={2} defaultValue={order.shipToJurisdiction ?? ''} hint="Two-letter US state or DC code" />
      </Form>
      <Form submit={certificate ? 'Replace resale certificate' : 'Attach resale certificate'} busy={larder.busy} onSubmit={async d => {
        const file = d.get('evidence') as File
        return save({ resaleCertificate: {
          jurisdiction: text(d, 'jurisdiction'),
          expiresOn: text(d, 'expiresOn'),
          evidence: { name: file.name, contentType: file.type, base64: await fileBase64(file) },
        } })
      }}>
        <Field label="Certificate jurisdiction" name="jurisdiction" maxLength={2} hint="Two-letter US state or DC code" />
        <Field label="Certificate expiry (UTC date)" name="expiresOn" type="date" />
        <Field label="Resale certificate file" name="evidence" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.txt,.xlsx" hint="Up to 1 MiB" />
      </Form>
    </>}
  </Card>
}

function lineLabel(s: LarderState, order: Rec, lineId: string, itemId: string) {
  const repeated = order.lines.some((l: any) => l.id !== lineId && l.itemId === itemId)
  const prefix = repeated ? `Line ${order.lines.findIndex((l: any) => l.id === lineId) + 1} · ` : ''
  return prefix + itemName(s, itemId)
}

function PickReservedStock({ larder, order, balances }: { larder: Larder; order: Rec; balances: PickBalance[] }) {
  const s = larder.state!
  if (!balances.length) return <Empty>Reserve stock before picking.</Empty>
  const picks = balances.filter(x => positive(x.toPick))
  if (!picks.length) return <Empty>All reserved units are already picked or packed.</Empty>
  function submit(d: FormData) {
    const lines = picks.map(({ r }) => {
      const lot = text(d, `lot.${r.id}`), serials = text(d, `serials.${r.id}`)
      return { lineId: r.lineId, locationId: r.locationId, quantity: text(d, r.id), lotId: !lot || lot === 'fefo' ? undefined : lot, ...(serials ? { serials } : {}) }
    }).filter(l => l.quantity && !isZero(l.quantity))
    return larder.run('shipment.pick', { orderId: order.id, lines })
  }
  return <>
    <ScanPanel larder={larder} use="pick" doc={order} />
    <Form title="Pick reserved stock" submit="Pick" busy={larder.busy} onSubmit={submit}>
      {picks.map(({ r, toPick }) => {
        const item = lineLabel(s, order, r.lineId, r.itemId), shelf = `${item} at ${locationName(s, r.locationId)}`
        const label = picks.some(x => x.r.lineId === r.lineId && x.r.locationId !== r.locationId) ? shelf : item
        return <Fragment key={`${r.id}:${toPick}`}>
          <Field label={`${shelf} (reserved ${qty(r.quantity)}, ${qty(toPick)} to pick)`} name={r.id} defaultValue={toPick} inputMode="decimal" required={false} />
          {serialTracked(s, r.itemId) && <Field label={`${label} serials`} name={`serials.${r.id}`} hint={serialHint} required={false} />}
          <FefoPick s={s} orderId={order.id} reservation={r} label={label} />
        </Fragment>
      })}
    </Form>
  </>
}

function OrderWorkspace({ larder, order }: { larder: Larder; order: Rec }) {
  const s = larder.state!, run = larder.run, busy = larder.busy
  const [selected, setSelected] = useState<string>(order.lines[0]?.id)
  const line = order.lines.find((l: any) => l.id === selected) ?? order.lines[0]
  const pickHeading = useRef<HTMLSpanElement>(null)
  function showPicking() {
    pickHeading.current?.focus({ preventScroll: true })
    pickHeading.current?.scrollIntoView({ block: 'center' })
  }
  const shipments = rows(s, 'shipments').filter(x => x.orderId === order.id)
  const units = order.lines.reduce((n: string, l: any) => plus(n, minus(l.quantity, l.cancelled ?? '0')), '0')
  const open = ['confirmed', 'part shipped'].includes(order.status), warehouse = can(s, ['manager', 'warehouse'])
  const reservations = rows(s, 'reservations').filter(r => r.demandId === order.id)
  const balances = pickBalances(s, reservations)
  return <div className="page workspace">
    <header className="page-head"><p className="eyebrow"><a href="#orders">Orders</a></p><h1>{order.reference}</h1>
      <p className="subtitle"><span className="customer">{partyName(s, order.customerId)}</span><Chip tone={statusTone(order.status)}>{words(order.status)}</Chip></p>
      <p className="meta">Promised {day(order.promiseDate)} · {order.lines.length} {order.lines.length === 1 ? 'item' : 'items'} · {qty(units)} {units === '1' ? 'unit' : 'units'}{order.channelImport ? ` · ${channelLabel(order)} ${order.channelImport.reference}` : order.customerReference && ` · Their ref ${order.customerReference}`}{order.sourceReference && ` · ${moveInReference(order)}`}</p></header>
    <div className="workspace-grid">
      <Card title="Order lines" className="lines-card">
        <DocumentPreviewLink state={s} kind="quote" record={order} />
        {order.currency && order.currency !== 'USD' && <>
          <p>{commercialValue(s, order)} · Recorded rate {order.usdRate} USD per {order.currency} on {day(order.rateDate)}</p>
          <p>Net shipped: {order.currency} {money(s.salesMoney?.[order.id]?.netAmount).replace('$', '')} · USD {money(s.salesMoney?.[order.id]?.netUsdAmount).replace('$', '')}</p>
          <p>Locally invoiced: {order.currency} {money(s.salesMoney?.[order.id]?.invoicedAmount).replace('$', '')} · USD {money(s.salesMoney?.[order.id]?.invoicedUsdAmount).replace('$', '')}. External books and delivery are separate.</p>
        </>}
        {!!order.invoices?.length && <details><summary>Local invoice history</summary><ul>{order.invoices.map((invoice: any) => <li key={invoice.id}>{invoice.reference} · {invoice.currency} {money(invoice.amount).replace('$', '')}{invoice.currency !== 'USD' && ` · USD ${money(invoice.usdAmount).replace('$', '')}`} · {day(invoice.createdAt)}</li>)}</ul></details>}
        <Table head={['Product', 'Ordered', 'Reserved', 'Shipped', 'Short']} numeric={[1, 2, 3, 4]} stack={false}>{order.lines.map((l: any) => {
          const reserved = reservedFor(s, order.id, l.id), short = order.status === 'quote' ? '0' : minus(openOf(l), reserved)
          return <tr key={l.id} className={line.id === l.id ? 'selected' : undefined} onClick={() => setSelected(l.id)}>
            <td><button type="button" className="row-button" aria-pressed={line.id === l.id} onClick={() => setSelected(l.id)}><span><strong>{lineLabel(s, order, l.id, l.itemId)}</strong><small>{sku(s, l.itemId)} · {positive(openOf(l)) || order.status === 'quote' ? <>Unshipped: {order.currency && order.currency !== 'USD' ? `${order.currency} ` : ''}{money(l.unitPrice)} {perUnit(unitOf(s, l.itemId))}</> : 'Prices retained on shipments'}</small>{l.schedules?.map((d: any, i: number) => <small key={i}>{qty(d.quantity)} due {day(d.date)}</small>)}</span></button></td>
            <td className="num">{qty(minus(l.quantity, l.cancelled))}{positive(l.cancelled) && <> agreed<small>{qty(l.cancelled)} cancelled</small></>}</td><td className="num">{qty(reserved)}</td><td className="num">{qty(l.shipped)}</td>
            <td className="num"><span className={`short ${positive(short) ? 'bad' : 'ok'}`}>{qty(short)}</span></td></tr>
        })}</Table>
        {order.lines.filter((l: any) => l.configuration).map((l: any) => <div key={`cfg-${l.id}`}><ConfigurationNote s={s} c={l.configuration} />{open && can(s, ['manager', 'production', 'planner']) && <button type="button" className="button" disabled={busy} onClick={() => run('wo.draft', { itemId: l.itemId, quantity: openOf(l), requiredBy: order.promiseDate, reason: `Configured line of ${order.reference}`, orderId: order.id, lineId: l.id })}>Draft work to this configuration</button>}</div>)}
        {order.status === 'quote' && can(s, ['manager', 'sales']) && <div className="actions"><button className="button primary" disabled={busy || !!order.quoteReview} onClick={() => run('so.confirm', { orderId: order.id, version: order.version })}>Confirm order and reserve stock</button></div>}
      </Card>
      {line && <Availability s={s} line={line} larder={larder} order={order} balances={balances} showPicking={showPicking} />}
      {open && reservations.length > 0 && <footer className="action-bar"><div><strong>{order.reference}</strong><p><span>{partyName(s, order.customerId)}</span><small>Promised {day(order.promiseDate)} · {qty(plus(...reservations.map(r => r.quantity)))} reserved</small></p></div><button type="button" className="button primary" onClick={showPicking}>Continue to pick &amp; pack →</button></footer>}
      <NeedsList larder={larder} compact />
    </div>
    <OrderAnswers key={order.id} s={s} orderId={order.id} />
    <OrderInvoices larder={larder} order={order} />
    <OrderTaxEvidence key={order.id} larder={larder} order={order} />
    <OrderMail key={order.id} larder={larder} kind="quote" order={order} />
    <QuoteReview larder={larder} order={order} />
    <OrderChanges larder={larder} order={order} />
    <div className="split">
      <Card title={<span tabIndex={-1} ref={pickHeading}>Pick, pack and ship</span>} className="pick">
        {shipments.length === 0 && <Empty>Nothing picked yet.</Empty>}
        {shipments.map(x => <article key={x.id} className="shipment"><h3>{x.reference} <Chip tone={x.status === 'shipped' ? 'good' : ['reversed', 'cancelled'].includes(x.status) ? 'bad' : 'info'}>{words(x.status)}</Chip></h3>
          <ul>{x.lines.map((l: any, i: number) => <li key={i}>{qty(l.quantity)} {itemName(s, l.itemId)} from {locationName(s, l.locationId)}{l.lotId && `, ${l.serial ? 'serial' : 'lot'} ${rows(s, 'lots').find(x => x.id === l.lotId)?.code ?? ''}`}</li>)}</ul>
          {x.commercialTerms && <Details label="Shipment commercial terms" value={x.commercialTerms} s={s} />}{x.status === 'shipped' && <p className="muted">{x.carrier}{x.tracking && ` · ${x.tracking}`}</p>}
          <ShipmentCertificates shipment={x} />
          {warehouse && x.status === 'picked' && <Form submit="Mark packed" busy={busy} onSubmit={d => run('shipment.pack', { shipmentId: x.id, version: x.version, packages: Number(text(d, 'packages')), weightKg: text(d, 'weightKg') || '0' })}><Field label="Packages" name="packages" type="number" min="1" defaultValue="1" /><Field label="Weight (kg)" name="weightKg" inputMode="decimal" required={false} /></Form>}
          {warehouse && ['picked', 'packed'].includes(x.status) && <Form title={`Undo ${x.reference} pick`} submit="Undo pick" quiet busy={busy} note="Use before dispatch. Stock and reservations stay with the order; record a separate cancellation to release them." onSubmit={d => run('shipment.unpick', { shipmentId: x.id, version: x.version, reason: text(d, 'reason') })}><Field label="Reason for undoing pick" name="reason" /></Form>}
          {warehouse && x.status === 'packed' && <Form submit="Ship" busy={busy} onSubmit={d => run('shipment.ship', { shipmentId: x.id, version: x.version, carrier: text(d, 'carrier'), tracking: text(d, 'tracking') })}><Field label="Carrier" name="carrier" /><Field label="Tracking" name="tracking" required={false} /></Form>}
        </article>)}
        {open && warehouse && <PickReservedStock larder={larder} order={order} balances={balances} />}
      </Card>
      <Card title="Changes and returns">
        {warehouse && order.lines.some((l: any) => positive(minus(l.shipped, l.returned))) && <Form title="Receive a return" submit="Receive return" busy={busy} onSubmit={d => run('return.receive', { orderId: order.id, lineId: text(d, 'lineId'), quantity: text(d, 'quantity'), locationId: text(d, 'locationId'), disposition: text(d, 'disposition'), reason: text(d, 'reason'), ...(text(d, 'serials') ? { serials: text(d, 'serials') } : {}) })}>
          <Choose label="Line" name="lineId" options={order.lines.filter((l: any) => positive(minus(l.shipped, l.returned))).map((l: any) => ({ value: l.id, label: `${itemName(s, l.itemId)} (shipped ${qty(l.shipped)})` }))} />
          <Field label="Quantity" name="quantity" inputMode="decimal" />{order.lines.some((l: any) => serialTracked(s, l.itemId)) && <Field label="Returned serials" name="serials" hint={serialHint} required={false} />}<Choose label="Into" name="locationId" options={options(rows(s, 'locations'), r => r.name)} />
          <Choose label="Condition" name="disposition" options={[{ value: 'quarantine', label: 'Hold in quarantine for inspection' }, { value: 'restock', label: 'Good: back to stock' }]} /><Field label="Reason" name="reason" /></Form>}
        {warehouse && shipments.filter(x => x.status === 'shipped').map(x => <Form key={x.id} title={`Correct ${x.reference}`} submit="Reverse shipment" quiet busy={busy} note="Use only when the parcel never left. Stock and the reservation come back; the original record stays." onSubmit={d => run('movement.reverse', { documentKind: 'shipments', documentId: x.id, reason: text(d, 'reason') })}><Field label="Reason" name="reason" /></Form>)}
        {!open && order.status !== 'quote' && <Empty>This order is {words(order.status).toLowerCase()}.</Empty>}
      </Card>
    </div>
  </div>
}
