import { useState, type ChangeEvent } from 'react'
import { byId, can, itemName, type LarderState, type Rec } from './api'
import type { Larder } from './app'
import { Chip, Choose, Field, Form, text } from './controls'
import { day, minus, positive, qty, words } from './format'

type Kind = 'sales' | 'work'
type Supply = { kind: 'stock' | 'reservation' | 'purchase' | 'work'; documentId: string; reference: string; date: string; quantity: string }
type StatusLine = { id: string; itemId: string; ingredientStatus: string; productionStatus: string; required: string; available: string; missing: string; supplies: Supply[]; ingredients?: StatusLine[]; supplyingWork?: { documentId: string; quantity: string; lines: StatusLine[] }[] }
type OrderStatus = { id: string; rank: number; ingredientStatus: string; productionStatus: string; lines: StatusLine[] }
const materials = ['In stock', 'Expected', 'Not available', 'No BOM']
const production = ['not started', 'blocked', 'in progress', 'done', 'ready to ship']
export const invoiceStatuses = ['Not invoiced', 'Partially invoiced', 'Invoiced']
export const salesInvoice = (s: LarderState, id: string) => {
  const summary = s.salesInvoices?.[id]
  return typeof summary === 'object' ? summary : undefined
}
const suppliesOf = (line: StatusLine): Supply[] => [...line.supplies, ...(line.ingredients ?? []).flatMap(suppliesOf), ...(line.supplyingWork ?? []).flatMap(work => work.lines.flatMap(suppliesOf))]

export function useOrderStatusList(s: LarderState, kind: Kind, onFilterChange?: () => void) {
  const [sort, setSort] = useState('rank'), [material, setMaterial] = useState('all'), [product, setProduct] = useState('all'), [maxRank, setMaxRank] = useState('')
  const changeFilter = (set: (value: string) => void) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    set(e.target.value)
    onFilterChange?.()
  }
  const statuses: OrderStatus[] = Array.isArray(s.orderStatuses?.[kind]) ? s.orderStatuses[kind] : []
  const status = (id: string) => statuses.find(x => x.id === id)
  const list = (records: Rec[]) => records.filter(record => {
    const current = status(record.id)
    return (material === 'all' || current?.ingredientStatus === material) && (product === 'all' || current?.productionStatus === product) && (!maxRank || current !== undefined && current.rank <= Number(maxRank))
  }).sort((a, b) => {
    if (sort === 'invoice') {
      const position = (order: Rec) => {
        const index = invoiceStatuses.indexOf(salesInvoice(s, order.id)?.status ?? '')
        return index === -1 ? invoiceStatuses.length : index
      }
      const compared = position(a) - position(b)
      if (compared) return compared
    }
    const left = status(a.id), right = status(b.id)
    if (!left || !right) return left ? -1 : right ? 1 : a.id.localeCompare(b.id)
    const compared = sort === 'material' ? materials.indexOf(left.ingredientStatus) - materials.indexOf(right.ingredientStatus) : sort === 'production' ? production.indexOf(left.productionStatus) - production.indexOf(right.productionStatus) : 0
    return compared || left.rank - right.rank || a.id.localeCompare(b.id)
  })
  const prefix = kind === 'sales' ? 'SO' : 'MO'
  const sortField = <Choose label={kind === 'sales' ? 'Sort by' : `${prefix} sort`} name={`${kind}-sort`} value={sort} onChange={(e: ChangeEvent<HTMLSelectElement>) => setSort(e.target.value)} options={[{ value: 'rank', label: kind === 'sales' ? 'Rank ↑' : 'Rank (lower first)' }, { value: 'material', label: kind === 'sales' ? 'Materials' : 'Ingredient status' }, { value: 'production', label: kind === 'sales' ? 'Production' : 'Production status' }, ...(kind === 'sales' ? [{ value: 'invoice', label: 'Invoice' }] : [])]} />
  const rankField = <Field label={kind === 'sales' ? 'Maximum rank' : `${prefix} maximum rank`} name={`${kind}-max-rank`} type="number" min="1" step="1" required={false} value={maxRank} onChange={changeFilter(setMaxRank)} />
  const materialField = <Choose label={kind === 'sales' ? 'Materials' : `${prefix} ingredient status`} name={`${kind}-material`} value={material} onChange={changeFilter(setMaterial)} options={[{ value: 'all', label: kind === 'sales' ? 'All' : 'All ingredient statuses' }, ...materials.map(value => ({ value, label: value }))]} />
  const productionField = <Choose label={kind === 'sales' ? 'Production' : `${prefix} production status`} name={`${kind}-production`} value={product} onChange={changeFilter(setProduct)} options={[{ value: 'all', label: kind === 'sales' ? 'All' : 'All production statuses' }, ...production.map(value => ({ value, label: words(value) }))]} />
  const controls = <div className="form-grid" role="group" aria-label={`${prefix} list controls`}>
    {sortField}{rankField}{materialField}{productionField}
  </div>
  function clearFilters() {
    setMaxRank('')
    setMaterial('all')
    setProduct('all')
    onFilterChange?.()
  }
  const constraints = [
    maxRank && `Rank ≤ ${maxRank}`,
    material !== 'all' && `Materials · ${material}`,
    product !== 'all' && `Production · ${words(product)}`,
  ]
  return { status, list, controls, sortField, rankField, materialField, productionField, constraints, clearFilters }
}

function SupplyReferences({ supplies }: { supplies: Supply[] }) {
  const expected = supplies.filter(supply => ['purchase', 'work'].includes(supply.kind))
  const unique = expected.filter((supply, index) => expected.findIndex(other => other.kind === supply.kind && other.documentId === supply.documentId && other.date === supply.date) === index)
  return <>{unique.map(supply => <small key={`${supply.kind}:${supply.documentId}:${supply.date}`}><a href={`#make/${supply.kind === 'purchase' ? 'po' : 'wo'}/${supply.documentId}`}>{supply.reference}</a> · {supply.date ? day(supply.date) : 'Date not recorded'}</small>)}</>
}

function StatusSummary({ material, production: product, supplies }: { material: string; production: string; supplies: Supply[] }) {
  return <>Materials <Chip tone={material === 'In stock' ? 'good' : material === 'Expected' ? 'info' : 'warn'}>{material}</Chip> <Chip>{words(product)}</Chip><SupplyReferences supplies={supplies} /></>
}

// A make item's ingredients can be in stock while its finished units are still due.
export function SalesLineSupply({ s, orderId, lineId }: { s: LarderState; orderId: string; lineId: string }) {
  const orders: OrderStatus[] = Array.isArray(s.orderStatuses?.sales) ? s.orderStatuses.sales : []
  const line = orders.find(o => o.id === orderId)?.lines.find(l => l.id === lineId)
  if (!line || !positive(minus(line.required, line.available))) return null
  return <p className="muted">At this rank, stock covers {qty(line.available)} of {qty(line.required)}.
    {line.supplies.filter(x => x.kind === 'work' || x.kind === 'purchase').map((x, i) =>
      <span key={i}> {qty(x.quantity)} planned from {x.reference} · {day(x.date)}.</span>)}
  </p>
}

function LineStatus({ line, s }: { line: StatusLine; s: LarderState }) {
  return <div>
    <strong>{itemName(s, line.itemId)}</strong><br />
    <StatusSummary material={line.ingredientStatus} production={line.productionStatus} supplies={suppliesOf(line)} />
    <small>Required {qty(line.required)} · Covered by stock {qty(line.available)} · Missing after planned supply and materials {qty(line.missing)}</small>
    {(line.ingredients ?? []).map((ingredient, index) => <LineStatus key={`${ingredient.id}:${index}`} line={ingredient} s={s} />)}
    {(line.supplyingWork ?? []).map(work => {
      const supply = line.supplies.find(source => source.kind === 'work' && source.documentId === work.documentId)
      return <section key={work.documentId} aria-label="Supplying work component coverage">
        <p className="muted">Supplying work component coverage · <a href={`#make/wo/${work.documentId}`}>{supply?.reference ?? byId(s, 'workOrders', work.documentId)?.reference ?? 'Work order'}</a> · {qty(work.quantity)} {itemName(s, line.itemId)}</p>
        {work.lines.map(component => <LineStatus key={component.id} line={component} s={s} />)}
      </section>
    })}
  </div>
}

export function OrderLines({ status, s }: { status: OrderStatus; s: LarderState }) {
  return <>{status.lines.map(line => <LineStatus key={line.id} line={line} s={s} />)}</>
}

export function OrderStatusDisplay({ status, s, summaryOnly }: { status?: OrderStatus; s: LarderState; summaryOnly?: boolean }) {
  if (!status) return <span className="muted">Status not available.</span>
  return <div>
    <StatusSummary material={status.ingredientStatus} production={status.productionStatus} supplies={status.lines.flatMap(suppliesOf)} />
    {!summaryOnly && <OrderLines status={status} s={s} />}
  </div>
}

export function OrderRank({ status }: { status?: OrderStatus }) {
  return <small>{status ? `Rank ${status.rank}` : 'Rank not available'}</small>
}

export function OrderStatusActions({ larder, order, kind, status }: { larder: Larder; order: Rec; kind: Kind; status?: OrderStatus }) {
  const s = larder.state!
  const open = kind === 'sales' ? ['quote', 'confirmed', 'part shipped'].includes(order.status) : ['draft', 'released'].includes(order.status)
  if (!can(s, ['manager', 'production', 'planner']) || !open) return null
  return <details>
    <summary>Update {order.reference}</summary>
    <p className="muted">Lower ranks receive available supply first. Changing rank preserves existing reservations and customer promises.</p>
    <Form submit="Save rank" busy={larder.busy} onSubmit={d => larder.run('order.rank', { kind, orderId: order.id, version: order.version, rank: Number(text(d, 'rank')) })}>
      <Field key={status?.rank} label={`${order.reference} rank`} name="rank" type="number" min="1" max="1000000" step="1" defaultValue={status?.rank} />
    </Form>
    {kind === 'work' && <Form submit="Save expected completion" busy={larder.busy} onSubmit={d => larder.run('work.expected', { workOrderId: order.id, version: order.version, expectedOn: text(d, 'expectedOn') })}>
      <Field key={order.expectedOn ?? order.requiredBy} label={`${order.reference} expected completion`} name="expectedOn" type="date" defaultValue={order.expectedOn ?? order.requiredBy} />
    </Form>}
  </details>
}
