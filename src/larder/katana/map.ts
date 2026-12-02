import { canonicalJson } from '../../modules/import-kit/src/d1/index'
import { saveItem } from '../catalogue'
import { decimal, exactDivide, format, SCALE, times } from '../decimal'
import { policyFor } from '../approval-policy'
import { orderMargin } from '../margin'
import { saleExtension } from '../sales-money'
import { roles } from '../roles'
import { normalizeRouting } from '../routing'
import { validateBomGraph } from '../bom-explosion'
import { date, oneOf, text, type Collection, type Context, type Row, type State } from '../model'
import { fail, Problem } from '../problem'
import { groupBy, readCapture, recordId, sourceKey, type Exception, type File, type SourceRow } from './capture'

export type NativePerson = { id: string; email: string; name: string; status: string; version: number }
export type Team = { existing: NativePerson[]; allowList?: string[] }
const memberRoles = roles.filter(role => role !== 'owner' && role !== 'agent')
export type Options = { countedOn: string; countedBy: string; roles: Record<string, string> }
type ImportRow = { kind: Collection; data: Record<string, any> }
type OpeningLine = { openingId: string; inventoryId: string; sourceId: string; itemId: string; locationId: string; quantity: string; unitCost: string; lotId: string; status: 'available' | 'quarantine' }

const qualified = (kind: string, id: unknown) => `katana:${kind}:${sourceKey(id) || String(id ?? '')}`
const issue = (r: SourceRow, reason: string): Exception => ({ entity: r.entity, file: r.file, line: r.line, sourceId: r.sourceId, reason })
const problem = (reason: string): never => fail('KIT_ROW', reason)
function amount(value: unknown, field: string, positive = false) {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : value
  if (typeof raw !== 'string') return problem(`${field} must be a decimal amount.`)
  return decimal(raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw, field, { positive })
}

function indexedRows(tables: Map<string, SourceRow[]>) {
  return groupBy([...tables.values()].flat(), r => qualified(r.entity, r.sourceId))
}

function checkTotals(row: Record<string, unknown>, expected: bigint, label: string) {
  decimal(format(expected), label + ' value')
  for (const field of ['total', 'total_in_base_currency']) {
    if (row[field] != null && amount(row[field], field) !== expected)
      problem(`The source ${label} ${field} does not reconcile to the native USD value.`)
  }
}

function sourceDay(value: unknown, field: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
    return problem(`${field} needs a date and explicit UTC offset.`)
  return date(value.slice(0, 10), field)
}

const hasValue = (v: unknown) => v !== undefined && v !== null && v !== '' && (!Array.isArray(v) || v.length > 0)
const named = (rows: Row[], name: string) => rows.some(x => x.name.toLowerCase() === name.toLowerCase())

export function mapKatana(s: State, files: File[], options: Options, team: Team, now: string) {
  const capture = readCapture(files)
  const rejected: Exception[] = [], notes: Exception[] = [], carried: { entity: string; sourceId: string; targetId: string }[] = []
  const records: ImportRow[] = [], openings: OpeningLine[] = []
  const members: { id: string; email: string; name: string; role: string; sourceId: string }[] = [], linkedPeople: (NativePerson & { sourceId: string })[] = []
  const done = new Set<SourceRow>()
  const prior = new Set(s.imports.filter(b => b.kit === 'katana' && ['committed', 'restored'].includes(b.status)).flatMap(b => (b.plan.carried as typeof carried).map(r => `${r.entity}:${r.sourceId}`)))
  const known = new Map<string, Row>()
  // Katana IDs are local to a factory. A later file cannot establish the
  // identity of an earlier customer, item or location by its numeric ID alone.
  const incoming = indexedRows(capture.tables)
  const originals = new Map<string, Map<string, SourceRow[]>>()
  for (const kind of ['items', 'locations', 'parties'] as const) for (const record of s[kind]) {
    if (!incoming.has(record.sourceId)) continue
    const batch = s.imports.find(b => b.id === record.importId && b.kit === 'katana')
    if (!batch || !['committed', 'restored'].includes(batch.status)) continue
    let old = originals.get(batch.id)
    if (!old) {
      old = indexedRows(readCapture(batch.files).tables)
      originals.set(batch.id, old)
    }
    const sameSource = (id: string) => {
      const rows = incoming.get(id), previous = old.get(id)
      return rows?.length === 1 && previous?.length === 1 && !rows[0]!.parentMismatch
        && canonicalJson(rows[0]!.data) === canonicalJson(previous[0]!.data)
    }
    if (sameSource(record.sourceId) && (!record.katanaParentId || sameSource(record.katanaParentId))) known.set(record.sourceId, record)
  }
  const found = (kind: string, id: unknown) => known.get(qualified(kind, id)) ?? problem(`Referenced ${kind} ID ${sourceKey(id) || '(missing)'} was not carried.`)
  const carry = (r: SourceRow, targetId: string) => {
    done.add(r)
    capture.receipt[r.entity]!.carried++
    carried.push({ entity: r.entity, sourceId: r.sourceId, targetId })
  }
  const reject = (r: SourceRow, reason: string) => {
    done.add(r)
    capture.receipt[r.entity]!.notCarried++
    rejected.push(issue(r, reason))
  }
  const note = (r: SourceRow, reason: string) => notes.push(issue(r, reason))
  const source = (r: SourceRow) => qualified(r.entity, r.sourceId)
  function add(kind: Collection, r: SourceRow, data: Record<string, any>) {
    const sourceId = source(r)
    const record: Row = { ...data, id: recordId(sourceId), sourceId, version: 1 }
    records.push({ kind, data: record })
    known.set(sourceId, record)
    carry(r, record.id)
    return record
  }
  const tables = new Map<string, SourceRow[]>()
  for (const [entity, raw] of capture.tables) {
    const byId = groupBy(raw, r => r.sourceId), rows: SourceRow[] = []
    for (const r of raw) {
      if (!r.data || typeof r.data !== 'object' || Array.isArray(r.data) || !r.sourceId || r.sourceId.split('/').includes('')) reject(r, 'Missing or invalid Katana record identity.')
      else if (r.parentMismatch) reject(r, 'The embedded row identifies a different parent from its enclosing Katana record.')
      else if (byId.get(r.sourceId)!.length > 1) {
        known.delete(source(r))
        reject(r, 'Repeated source ID in these capture files. Resolve the identity before importing it or its dependants.')
      }
      else if (prior.has(`${entity}:${r.sourceId}`)) reject(r, 'This source ID was already carried by an earlier move-in.')
      else if (r.data.deleted_at) reject(r, 'Soft-deleted in Katana.')
      else rows.push(r)
    }
    tables.set(entity, rows)
  }
  const rows = (kind: string) => tables.get(kind) ?? []
  const guarded = (r: SourceRow, fn: (d: any) => void) => {
    try { fn(r.data) }
    catch (e) { if (!(e instanceof Problem)) throw e; reject(r, e.message) }
  }
  const retained = (r: SourceRow, fields: string) => {
    const used = new Set(`id deleted_at ${fields}`.split(' '))
    const extra = Object.entries(r.data).filter(([key, value]) => !used.has(key) && hasValue(value)).map(([key]) => key).sort()
    if (extra.length) note(r, `Kept in the original capture only: ${extra.join(', ')}.`)
  }

  const emailSet = new Set<string>(), existingByEmail = new Map(team.existing.map(p => [p.email.toLowerCase(), p]))
  for (const r of rows('users')) guarded(r, d => {
    const email = text(d.email, 'email', 200).toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return problem('Missing or invalid sign-in email.')
    if (emailSet.has(email)) return problem('Another user row in this capture already uses this sign-in email.')
    emailSet.add(email)
    if (team.allowList && !team.allowList.includes(email)) return problem('This address is outside the installation sign-in allowlist.')
    const existing = existingByEmail.get(email)
    const role = options.roles[r.sourceId]
    if (existing) {
      if (existing.status !== 'active') return problem('The existing Larder identity is inactive or invited. The import cannot reactivate it.')
      if (role !== 'keep') return problem('Use the explicit “keep” role decision to link an existing active Larder identity.')
      carry(r, existing.id)
      linkedPeople.push({ ...existing, sourceId: r.sourceId })
      note(r, 'Linked to the existing active Larder identity. Its name and role stay as recorded in Larder.')
    } else {
      const name = text([d.firstName, d.lastName].filter(v => typeof v === 'string' && v.trim()).join(' '), 'display name', 120)
      const approvedRole = oneOf(role, memberRoles, 'owner-selected Larder role')
      const id = recordId(source(r))
      members.push({ id, name, email, role: approvedRole, sourceId: r.sourceId })
      carry(r, id)
    }
    retained(r, 'email firstName lastName')
  })

  const partyNames = [...s.parties]
  for (const entity of ['customers', 'suppliers']) for (const r of rows(entity)) guarded(r, d => {
    const name = text(d.name, 'contact name', 200)
    if (named(partyNames, name)) return problem('A contact with this name already exists. Distinct source IDs are never merged by name.')
    const email = hasValue(d.email) ? text(d.email, 'contact email', 200) : ''
    const party = add('parties', r, { name, kind: entity === 'customers' ? 'customer' : 'supplier', email, terms: '', abn: '', katanaPhone: typeof d.phone === 'string' ? d.phone : '', katanaComment: typeof d.comment === 'string' ? d.comment : '' })
    partyNames.push(party)
    retained(r, 'name email phone comment')
  })
  const places = [...s.locations]
  for (const r of rows('locations')) guarded(r, d => {
    const name = text(d.name, 'location name', 120)
    if (named(places, name)) return problem('A Larder location already uses this name.')
    places.push(add('locations', r, { name, note: '', archived: false }))
    retained(r, 'name')
  })

  const parents = new Map([...rows('products'), ...rows('materials')].map(r => [source(r), r]))
  const mappedParents = new Map<SourceRow, string>()
  const catalogue = { ...s, items: [...s.items] }
  const itemContext = { s: catalogue, now, actor: { id: '' } } as Context
  for (const r of rows('variants')) guarded(r, d => {
    const parentKind = sourceKey(d.product_id) ? 'products' : 'materials'
    const parent = parents.get(qualified(parentKind, d.product_id ?? d.material_id))
    if (!parent) return problem('Include the product or material that owns this variant.')
    const p = parent.data
    if (p.serial_tracked) return problem('Serial-tracked items need matching serial balances before they can be moved in.')
    if (p.is_auto_assembly || (p.is_producible && p.is_purchasable)) return problem('Automatic assembly or combined make/buy needs separate native supply rules.')
    if (!Array.isArray(d.config_attributes ?? [])) return problem('Katana config_attributes must be an array.')
    const attributes = Object.fromEntries((d.config_attributes ?? []).map((a: any) => [text(a?.config_name, 'option name', 60), text(a?.config_value, 'option value', 120)]))
    if (Object.keys(attributes).length !== (d.config_attributes ?? []).length) return problem('The variant repeats an option name.')
    const purchaseUnit = p.purchase_uom
    const factor = purchaseUnit ? amount(p.purchase_uom_conversion_rate, 'purchase UOM conversion', true) : SCALE
    const equalUnits = typeof purchaseUnit === 'string' && typeof p.uom === 'string' && purchaseUnit.trim().toLowerCase() === p.uom.trim().toLowerCase()
    if (equalUnits && factor !== SCALE) return problem('The purchase unit matches the base unit but has a different conversion.')
    const data = saveItem(itemContext, {
      sku: d.sku, name: p.name, kind: p.is_producible ? 'make' : 'buy', baseUnit: p.uom,
      template: Object.keys(attributes).length ? p.name : '', attributes, archived: Boolean(p.archived_at ?? d.archived_at),
      conversions: purchaseUnit && !equalUnits ? [{ unit: purchaseUnit, factor: format(factor) }] : [],
      salePrice: d.sales_price == null ? '0' : format(amount(d.sales_price, 'sales price')),
      category: p.category_name ?? '', tracking: p.batch_tracked ? 'batch' : 'none',
    })
    const { id: _id, createdAt: _at, createdBy: _by, ...item } = data
    const link = add('items', r, { ...item, katanaParentId: source(parent), katanaBatchTracked: p.batch_tracked === true, katanaSequential: p.operations_in_sequence === true, katanaNotes: typeof p.additional_info === 'string' ? p.additional_info : '' })
    // saveItem also staged this item in the catalogue used by graph validation.
    data.id = link.id
    if (!mappedParents.has(parent)) mappedParents.set(parent, link.id)
    retained(r, 'sku product_id material_id config_attributes sales_price archived_at type')
  })
  for (const parent of parents.values()) {
    const target = mappedParents.get(parent)
    if (target) {
      carry(parent, target)
      if (rows('variants').some(v => (parent.entity === 'products' ? sourceKey(v.data.product_id) : sourceKey(v.data.material_id)) === parent.sourceId && rejected.some(e => e.entity === 'variants' && e.sourceId === v.sourceId)))
        note(parent, 'Some variants could not be carried. See the variant exceptions.')
      retained(parent, 'name uom is_producible is_purchasable is_auto_assembly archived_at serial_tracked variants configs purchase_uom purchase_uom_conversion_rate category_name additional_info batch_tracked operations_in_sequence type')
    } else reject(parent, 'No variant from this product or material could be carried.')
  }

  // All ingredients in a variant's recipe move together. A partial recipe would change what a job consumes.
  const byVariant = (kind: string) => groupBy(capture.tables.get(kind) ?? [], r => sourceKey(r.data?.product_variant_id))
  const recipes = byVariant('bom_rows'), routes = byVariant('product_operation_rows')
  const boms: { id: string; data: Row; group: SourceRow[]; operations: SourceRow[] }[] = []
  for (const [variant, group] of recipes) {
    try {
      if ([...group, ...(routes.get(variant) ?? [])].some(r => done.has(r))) problem('An ingredient or operation was excluded. Resolve the whole recipe before publishing it.')
      const item = found('variants', variant)
      if (item.kind !== 'make' || item.archived) problem('The recipe owner is not an active made item.')
      if (s.boms.some(b => b.itemId === item.id)) problem('A native BOM already exists for this item.')
      const sorted = [...group].sort((a, b) => (a.data.rank ?? 0) - (b.data.rank ?? 0))
      const components = sorted.map(r => {
        const ingredient = found('variants', r.data.ingredient_variant_id)
        if (ingredient.archived) problem('The recipe uses an archived ingredient.')
        if (r.data.product_item_id != null && item.katanaParentId !== qualified('products', r.data.product_item_id)) problem('The recipe row names a different product from its variant.')
        return { itemId: ingredient.id, supply: ingredient.kind, quantity: format(amount(r.data.quantity, 'ingredient quantity', true)), note: typeof r.data.notes === 'string' ? r.data.notes : '', sourceId: source(r) }
      })
      if (new Set(components.map(c => c.itemId)).size !== components.length) problem('The recipe has multiple rows for the same ingredient.')
      const operations = [...(routes.get(variant) ?? [])].sort((a, b) => b.data.rank - a.data.rank)
      if (operations.length && !item.katanaSequential) problem('Parallel operations need their exact dependency graph before publishing the recipe.')
      const routing = normalizeRouting(operations.map(({ data: op }) => {
        if (qualified('products', op.product_id) !== item.katanaParentId) return problem('An operation names a different product from its variant.')
        if (!['setup', 'process'].includes(op.type) || (op.cost_parameter ?? op.cost_per_hour ?? 0) !== 0 || (op.planned_cost_per_unit ?? 0) !== 0) return problem('This operation type or explicit operation cost has no equivalent in the move-in.')
        const seconds = amount(op.planned_time_parameter ?? op.planned_time_per_unit, 'operation seconds')
        const mins = exactDivide(seconds, 60n * SCALE)
        if (mins === null) return problem('Operation duration does not convert exactly to minutes.')
        const minutes = Number(format(mins))
        return { name: op.operation_name, workCentre: op.resource_name, runMinutes: op.type === 'process' ? minutes : 0, setupMinutes: op.type === 'setup' ? minutes : 0 }
      }))
      const sourceId = qualified('bom', variant), id = recordId(sourceId)
      boms.push({ id, group, operations, data: { id, version: 1, sourceId, itemId: item.id, revision: 1, status: 'active', components, routing, note: 'Current Katana recipe at move-in' } })
    } catch (e) {
      if (!(e instanceof Problem)) throw e
      for (const r of group) if (!done.has(r)) reject(r, e.message)
    }
  }
  try {
    validateBomGraph({ ...catalogue, boms: [...s.boms, ...boms.map(x => x.data)] }, now.slice(0, 10))
    for (const b of boms) {
      records.push({ kind: 'boms', data: b.data })
      for (const r of b.group) { carry(r, b.id); retained(r, 'product_variant_id product_item_id ingredient_variant_id quantity notes rank') }
      for (const r of b.operations) { carry(r, b.id); retained(r, 'product_operation_row_id product_id product_variant_id operation_name resource_name type planned_time_parameter planned_time_per_unit rank group_boundary') }
    }
  } catch (e) {
    if (!(e instanceof Problem)) throw e
    for (const b of boms) for (const r of b.group) reject(r, `The combined recipe graph could not be published: ${e.message}`)
  }

  const stockGroup = (data: any) => `${sourceKey(data.location_id)}/${sourceKey(data.variant_id)}`
  const batches = groupBy(rows('batch_stocks'), r => stockGroup(r.data))
  const lots = new Map(s.lots.filter(l => l.sourceId?.startsWith('katana:lot:')).map(l => [
    l.sourceId.slice('katana:lot:'.length), { id: l.id, itemId: l.itemId, code: l.code, expiresOn: l.dates?.expiresOn ?? '', expiryAt: l.katanaExpiryAt ?? null, createdAt: l.katanaBatchCreatedAt ?? null },
  ]))
  for (const r of rows('inventory')) guarded(r, d => {
    const item = found('variants', d.variant_id), place = found('locations', d.location_id)
    if (place.archived || s.movements.some(m => m.itemId === item.id && m.locationId === place.id)) return problem('This position already has Larder stock history or is at an archived location.')
    if (item.archived || d.archived_at) return problem('Archived inventory cannot become live opening stock.')
    if (!options.countedOn || !options.countedBy) return problem('Opening stock needs its dated count and accountable counter.')
    const q = amount(d.quantity_in_stock, 'on-hand quantity', true), cost = amount(d.average_cost, 'average cost')
    const committed = amount(d.quantity_committed, 'committed quantity')
    if (committed !== 0n) return problem('Katana supplies an aggregate commitment here. Its demand allocations are needed before this stock can be made available.')
    const unusable = d.quantity_unusable == null ? 0n : amount(d.quantity_unusable, 'unusable quantity')
    if (unusable > q || (unusable > 0n && unusable < q)) return problem('Mixed usable and unusable stock needs bin-level evidence.')
    if (d.value_in_stock != null && times(q, cost) !== amount(d.value_in_stock, 'stock value')) return problem('Quantity times average cost does not match the source stock value at Larder precision.')
    const group = batches.get(stockGroup(d)) ?? []
    if (item.katanaBatchTracked && !group.length) return problem('The batch-tracked opening is missing its batch stock rows.')
    const status = unusable ? 'quarantine' : 'available'
    const sources = group.length ? group : [r]
    const staged = sources.map(b => {
      const qty = amount(b.data.quantity_in_stock, 'opening quantity', true)
      if (!Number.isSafeInteger(Number(qty)) || !Number.isSafeInteger(Number(cost))) return problem('The opening quantity or cost exceeds the exact ledger range.')
      const batchId = b.data.batch_id == null ? '' : sourceKey(b.data.batch_id)
      const lot = !batchId || b.data.batch_number === 'Unbatched' ? undefined : {
        id: recordId(qualified('lot', batchId)), itemId: item.id, code: text(b.data.batch_number, 'batch number', 120),
        expiresOn: b.data.expiration_date ? sourceDay(b.data.expiration_date, 'batch expiry') : '',
        expiryAt: b.data.expiration_date ?? null, createdAt: b.data.batch_created_date ?? null,
      }
      return { b, qty, lot, batchId }
    })
    if (item.katanaBatchTracked && staged.some(x => !x.lot)) return problem('Unbatched stock for a batch-tracked item cannot enter the live lot ledger.')
    if (staged.reduce((sum, x) => sum + x.qty, 0n) !== q) return problem('The batch rows do not reconcile to the inventory quantity.')
    for (const x of staged) {
      const old = lots.get(x.batchId)
      if (old && canonicalJson(old) !== canonicalJson(x.lot)) return problem('This batch ID has conflicting identifiers or dates.')
    }
    const openingId = recordId(source(r))
    for (const x of staged) {
      if (x.lot && !lots.has(x.batchId)) {
        lots.set(x.batchId, x.lot)
        records.push({ kind: 'lots', data: { id: x.lot.id, sourceId: qualified('lot', x.batchId), code: x.lot.code, itemId: item.id, supplierId: null, source: 'opening', documentId: openingId, status: 'released', dates: { expiresOn: x.lot.expiresOn }, katanaExpiryAt: x.lot.expiryAt, katanaBatchCreatedAt: x.lot.createdAt } })
      }
      openings.push({ openingId, inventoryId: r.sourceId, sourceId: source(x.b), itemId: item.id, locationId: place.id, lotId: x.lot?.id ?? '', quantity: format(x.qty), unitCost: format(cost), status })
      if (x.b !== r) {
        carry(x.b, x.lot?.id ?? openingId)
        retained(x.b, 'batch_id batch_number expiration_date batch_created_date location_id variant_id quantity_in_stock')
      }
    }
    carry(r, openingId)
    retained(r, 'variant_id location_id quantity_in_stock quantity_committed quantity_unusable average_cost value_in_stock archived_at')
  })
  for (const r of rows('batch_stocks')) if (!done.has(r)) reject(r, 'Its matching inventory opening could not be carried or is missing.')

  // Import only order states whose physical history can be accounted for without posting a new shipment or receipt.
  const groupLines = (kind: string, parent: string) => groupBy(capture.tables.get(kind) ?? [], r => sourceKey(r.data?.[parent]))
  const saleLines = groupLines('sales_order_rows', 'sales_order_id'), buyLines = groupLines('purchase_order_rows', 'purchase_order_id')
  const fulfillments = groupLines('sales_order_fulfillments', 'sales_order_id')
  const fulfillLines = new Map<string, SourceRow[]>()
  for (const f of rows('sales_order_fulfillment_rows')) {
    const parent = rows('sales_order_fulfillments').find(r => r.file === f.file && r.line === f.line)
    if (parent) {
      const entries = fulfillLines.get(parent.sourceId) ?? []
      if (!fulfillLines.has(parent.sourceId)) fulfillLines.set(parent.sourceId, entries)
      entries.push(f)
    }
  }
  const refs = new Set([...s.salesOrders, ...s.purchaseOrders].map(o => o.reference))
  for (const entity of ['sales_orders', 'purchase_orders']) for (const r of rows(entity)) guarded(r, d => {
    const sale = entity === 'sales_orders'
    const closed = sale ? ['DELIVERED', 'SHIPPED'].includes(d.status) : d.status === 'RECEIVED'
    if (closed) return problem('This closed order needs a historical order mapping before it can be published.')
    const status = sale ? ({ NOT_SHIPPED: 'confirmed', PARTIALLY_DELIVERED: 'part shipped', PARTIALLY_SHIPPED: 'part shipped' } as Record<string, string>)[d.status] :
      ({ DRAFT: 'draft', NOT_RECEIVED: 'approved', PARTIALLY_RECEIVED: 'part received' } as Record<string, string>)[d.status]
    if (!status) return problem('This order status has no safe live equivalent.')
    if (!sale && d.entity_type !== 'regular') return problem('Outsourced purchasing needs a subcontract move-in.')
    if (d.currency !== 'USD' || (d.conversion_rate != null && amount(d.conversion_rate, 'FX rate') !== SCALE)) return problem('This order needs an exact currency and base-value migration.')
    const billing = sale ? d.invoicing_status : d.billing_status
    if (billing != null && String(billing).toUpperCase() !== (sale ? 'NOT_INVOICED' : 'NOT_BILLED'))
      return problem('This order needs its existing invoices or bills before it can become a live order.')
    if (d.shipping_fee != null && (d.shipping_fee.tax_rate_id != null || amount(d.shipping_fee.amount, 'shipping fee') !== 0n))
      return problem('The shipping fee or its tax cannot be carried on this order.')
    const place = found('locations', d.location_id)
    const party = found(sale ? 'customers' : 'suppliers', sale ? d.customer_id : d.supplier_id)
    const reference = text(d.order_no, 'order number', 120)
    const ref = `${sale ? 'sale' : 'buy'}:${reference}`
    if (refs.has(ref) || refs.has(reference)) return problem('That order number is already in use.')
    const children = (sale ? saleLines : buyLines).get(r.sourceId) ?? []
    const inline = (sale ? d.sales_order_rows : d.purchase_order_rows) ?? []
    if (children.some(l => done.has(l)) || !children.length || (inline.length && inline.length !== children.length) || inline.some((l: any) => !children.some(x => x.sourceId === sourceKey(l?.id)))) return problem('Include every order line with its matching parent ID.')
    const deliveries = sale ? fulfillments.get(r.sourceId) ?? [] : []
    if (deliveries.some(f => done.has(f) || f.data.status !== 'DELIVERED')) return problem('Open picks or shipments need their exact stock custody and allocations.')
    if (sale && status === 'part shipped' && !deliveries.length) return problem('The partial order is missing its delivered fulfillments.')
    const quantities = new Map<string, bigint>()
    for (const f of deliveries) {
      const lines = fulfillLines.get(f.sourceId) ?? []
      if (!lines.length || lines.some(l => !children.some(c => c.sourceId === sourceKey(l.data.sales_order_row_id)))) return problem('A fulfillment is missing lines or references a different sales order.')
      if (f.data.sales_order_fulfillment_rows?.length !== lines.length) return problem('Every delivered fulfillment row must be present.')
      for (const l of lines) {
        const id = sourceKey(l.data.sales_order_row_id)
        quantities.set(id, (quantities.get(id) ?? 0n) + amount(l.data.quantity, 'fulfilled quantity', true))
      }
    }
    const lines: { id: string; sourceId: string; itemId: string; quantity: string; unitPrice: string; shipped?: string; received?: string }[] = children.map(l => {
      const data = l.data, item = found('variants', data.variant_id)
      if (item.archived) return problem('An open order uses an archived variant.')
      if (data.location_id != null && sourceKey(data.location_id) !== sourceKey(d.location_id)) return problem('A line is committed at a different location from the order.')
      if (sale && (data.product_availability === 'PICKED' || data.batch_transactions?.length || data.traceability?.length)) return problem('A picked line needs its exact lot and stock custody.')
      if (hasValue(data.total_discount) && amount(data.total_discount, 'discount') !== 0n) return problem('Line discounts need their own commercial mapping.')
      const qty = amount(data.quantity, 'ordered quantity', true), price = amount(data.price_per_unit, 'unit price')
      if (data.tax_rate_id != null || (data.landed_cost != null && amount(data.landed_cost, 'landed cost') !== 0n))
        return problem('Tax or landed cost needs its own commercial mapping.')
      if ((data.currency != null && data.currency !== 'USD') || (data.conversion_rate != null && amount(data.conversion_rate, 'line FX rate') !== SCALE))
        return problem('The order line currency or conversion rate conflicts with the declared USD basis.')
      if (data.price_per_unit_in_base_currency != null && amount(data.price_per_unit_in_base_currency, 'base unit price') !== price)
        return problem('The source base-currency price differs from the USD unit price.')
      if (!sale && data.purchase_uom && String(data.purchase_uom).trim().toLowerCase() !== item.baseUnit && data.purchase_uom_conversion_rate == null)
        return problem('A purchase unit different from the stock unit needs its recorded conversion rate.')
      const factor = sale || data.purchase_uom_conversion_rate == null ? SCALE : amount(data.purchase_uom_conversion_rate, 'purchase UOM conversion', true)
      if (qty * factor % SCALE !== 0n) return problem('A purchase quantity cannot be converted exactly.')
      const baseQty = times(qty, factor), unitPrice = exactDivide(price, factor)
      if (unitPrice === null) return problem('The purchase price does not convert exactly per base unit.')
      amount(format(baseQty), 'quantity in stock units', true)
      amount(format(unitPrice), 'price in stock units')
      const extension = sale ? saleExtension(baseQty, format(unitPrice)) : times(baseQty, unitPrice)
      checkTotals(data, extension, 'order line')
      if (data.received_date) sourceDay(data.received_date, 'received date')
      const fulfilled = sale ? quantities.get(l.sourceId) ?? 0n : data.received_date ? baseQty : 0n
      if (fulfilled > baseQty) return problem('Delivered or received quantity exceeds ordered quantity.')
      return { id: recordId(source(l)), sourceId: source(l), itemId: item.id, quantity: format(baseQty), unitPrice: format(unitPrice),
        ...(sale ? { shipped: format(fulfilled), returned: '0', cancelled: '0' } : { received: format(fulfilled), rejected: '0' }) }
    })
    for (const f of deliveries) sourceDay(f.data.picked_date ?? f.data.created_at, 'fulfillment date')
    const physical = lines.some(l => (l.shipped ?? l.received) !== '0')
    const partial = lines.some(l => l.quantity !== (l.shipped ?? l.received)) && physical
    if (status.startsWith('part ') !== partial || (physical && !partial)) return problem('Order state and delivered or received quantities do not agree.')
    const when = sourceDay(sale ? d.delivery_date : d.expected_arrival_date, sale ? 'promised date' : 'expected date')
    const noteText = typeof d.additional_info === 'string' ? d.additional_info : ''
    const created = d.order_created_date ?? null
    const total = lines.reduce((sum, l) => sum + (sale ? saleExtension(decimal(l.quantity), l.unitPrice) : times(decimal(l.quantity), decimal(l.unitPrice))), 0n)
    checkTotals(d, total, 'order')
    if (status !== 'draft' && policyFor(itemContext, sale ? 'margin' : 'spend', () => sale ? orderMargin(catalogue, lines) : total))
      return problem('This live order requires native approval under the installation policy. Its source status cannot supply those signatures.')
    const order = add(sale ? 'salesOrders' : 'purchaseOrders', r, { reference, locationId: place.id, lines, status, currency: 'USD', sourceReference: reference,
      katanaOrderCreatedAt: created, katanaDueAt: sale ? d.delivery_date : d.expected_arrival_date,
      ...(sale ? { customerId: party.id, customerReference: d.customer_ref ?? '', promiseDate: when, note: noteText, channel: typeof d.source === 'string' ? d.source : 'direct' } :
        { supplierId: party.id, supplierSnapshot: { id: party.id, name: party.name, terms: party.terms }, expectedDate: when, reason: noteText, requiredBy: '', history: [], supplierReference: '', confirmedDate: '', exposure: format(total) }),
    })
    refs.add(ref)
    for (const l of children) { carry(l, recordId(source(l))); retained(l, 'sales_order_id purchase_order_id variant_id location_id quantity price_per_unit purchase_uom purchase_uom_conversion_rate received_date') }
    retained(r, 'customer_id supplier_id order_no order_created_date delivery_date expected_arrival_date location_id status currency additional_info customer_ref source purchase_order_rows sales_order_rows conversion_rate entity_type')
    for (const f of deliveries) {
      const when = f.data.picked_date ?? f.data.created_at
      const history = add('sourceHistory', f, { kind: 'shipment', source: 'Katana', originalId: f.sourceId, reference, occurredAt: when, currency: 'USD', sourceStatus: 'DELIVERED',
        captureFile: f.file, summary: 'Delivered in Katana before move-in', references: [reference, ...[f.data.tracking_number].filter(v => typeof v === 'string')], orderId: order.id, attachments: [],
      })
      for (const l of fulfillLines.get(f.sourceId) ?? []) { carry(l, history.id); retained(l, 'sales_order_row_id quantity') }
      retained(f, 'sales_order_id picked_date status tracking_number sales_order_fulfillment_rows')
    }
  })
  const unsupported: Record<string, string> = {
    sales_order_rows: 'Its sales order could not be carried or is missing.',
    purchase_order_rows: 'Its purchase order could not be carried or is missing.',
    sales_order_fulfillments: 'Its matching sales order/fulfillment state could not be carried.',
    sales_order_fulfillment_rows: 'Its matching delivered fulfillment could not be carried.',
    manufacturing_orders: 'Manufacturing work needs the source job’s pinned recipe, operations, allocations and WIP evidence.',
    product_operation_rows: 'The matching Katana recipe or exact sequential routing could not be carried.',
    operators: 'Shop-floor operators in this endpoint have no sign-in email or transferable access identity.',
  }
  for (const [kind, entries] of tables) for (const r of entries) if (!done.has(r)) reject(r, unsupported[kind] ?? 'This Katana endpoint has no Larder mapping.')
  for (const [entity, tally] of Object.entries(capture.receipt)) {
    if (tally.input !== tally.carried + tally.notCarried) fail('KIT_RECONCILIATION', `Unbalanced Katana receipt for ${entity}.`)
  }
  return { records, openings, members, linkedPeople, receipt: capture.receipt, carried, rejected, notes }
}

export type KatanaPlan = ReturnType<typeof mapKatana>
