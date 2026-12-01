// Read local Katana tables into the same reviewed plan that publishes Odoo move-ins.
import { activeBom } from '../bom'
import { validateBomGraph } from '../bom-explosion'
import { unitName } from '../catalogue'
import { hasCertificateRequirements } from '../certificate-policy'
import { decimal, format, times } from '../decimal'
import { date, oneOf, optionalText, text, type Row, type State } from '../model'
import { fromSource } from '../move-in-source'
import { Problem, fail } from '../problem'
import { parseCsv } from '../odoo/csv'
import type { Currency, OdooFile, Plan, Rejection } from '../odoo/map'
import type { StockValueRow } from '../odoo/valuation'

export const katanaStockFile = 'stock'
const shapes = {
  items: { required: ['Variant ID', 'SKU', 'Name', 'Unit of measure', 'Type', 'Average cost'], optional: ['Sales price', 'Archived'] },
  recipes: { required: ['Recipe ID', 'Product variant ID', 'Ingredient variant ID', 'Quantity'], optional: [] },
  stock: { required: ['Stock ID', 'Variant ID', 'Location ID', 'Location', 'Batch number', 'In stock', 'Unit cost'], optional: [] },
  'sales-orders': { required: ['Order ID', 'Order number', 'Customer ID', 'Customer', 'Delivery deadline', 'Status', 'Variant ID', 'Quantity', 'Delivered quantity', 'Price per unit'], optional: ['Customer reference'] },
}
type Model = keyof typeof shapes
type CsvRow = { file: string; line: number; cells: Record<string, string> }

function readTables(files: OdooFile[]) {
  const tables = new Map<Model, CsvRow[]>()
  const described: Plan['files'] = [], unsupported: Plan['unsupported'] = []
  for (const file of files) {
    const model = (file.model ?? file.name.toLowerCase().replace(/\.csv$/, '')) as Model
    if (!Object.hasOwn(shapes, model)) fail('KIT_FILE', `${file.name}: use items.csv, recipes.csv, stock.csv or sales-orders.csv for Katana.`)
    if (tables.has(model)) fail('KIT_FILE', `Send one Katana CSV for ${model}.`)
    const numbers: number[] = [], csv = parseCsv(file.content, file.name, numbers)
    const header = (csv.shift() ?? []).map(h => h.trim())
    const { required, optional } = shapes[model]
    const missing = required.filter(h => !header.includes(h))
    if (missing.length) fail('KIT_SHAPE', `${file.name}: missing ${missing.join(', ')}.`, { file: file.name, missing })
    if (new Set(header).size !== header.length) fail('KIT_SHAPE', `${file.name} repeats a column.`)
    const known = new Set([...required, ...optional])
    const extra = header.filter(h => !known.has(h))
    if (extra.length) unsupported.push({ file: file.name, columns: extra })
    const records = csv.map((values, index) => {
      const line = numbers[index + 1]
      if (values.length !== header.length) fail('KIT_SHAPE', `${file.name} line ${line} has ${values.length} values for ${header.length} columns.`)
      return { file: file.name, line, cells: Object.fromEntries(header.map((h, i) => [h, values[i].trim()])) }
    })
    tables.set(model, records)
    described.push({ name: file.name, model, rows: records.length })
  }
  return { tables, described, unsupported }
}

function groupById(rows: CsvRow[], field: string, rejected: Rejection[]) {
  const groups = new Map<string, CsvRow[]>()
  for (const r of rows) {
    const id = r.cells[field]
    if (!id || id.length > 200) {
      rejected.push({ file: r.file, line: r.line, sourceId: id, reason: `${field} is required (at most 200 characters).` })
      continue
    }
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(r)
  }
  return groups
}

function readAmount(value: string, name: string, options?: Parameters<typeof decimal>[2]) {
  return decimal(value.replace(/(\.\d*?)0+$/, (_, part: string) => part === '.' ? '' : part), name, options)
}

function readDate(value: string) {
  const on = date(value, 'Delivery deadline')
  if (new Date(on + 'T00:00:00Z').toISOString().slice(0, 10) !== on) fail('ROW', 'Delivery deadline must be a real calendar date.')
  return on
}

export function mapKatana(s: State, files: OdooFile[], currency: Currency, today: string): { plan: Plan; stock: StockValueRow[] } {
  const { tables, described, unsupported } = readTables(files)
  const plan: Plan = { currency, files: described, units: {}, parties: [], items: [], locations: [], boms: [], openings: [], salesOrders: [], purchaseOrders: [], rejected: [], skipped: [], unsupported }
  const stock: StockValueRow[] = []
  const rate = decimal(currency.rateToUsd), toUsd = (n: bigint) => format(decimal(format(times(n, rate)), 'USD amount'))
  const diagnostic = (rows: CsvRow[], id: string, reason: string) => rows.map(({ file, line }) => ({ file, line, sourceId: id, reason }))
  const guard = (rows: CsvRow[], id: string, fn: () => void) => {
    try { fn() } catch (e) {
      if (!(e instanceof Problem)) throw e
      plan.rejected.push(...diagnostic(rows, id, e.message))
    }
  }
  const source = (kind: 'items' | 'parties' | 'locations' | 'boms' | 'salesOrders', id: string) => s[kind].find(r => fromSource(r, 'katana', id))
  const rows = (model: Model) => tables.get(model) ?? []
  const groups = (model: Model, id: string) => groupById(rows(model), id, plan.rejected)
  const nameTaken = (records: (Row | { name: string })[], name: string) => records.some(r => r.name.toLowerCase() === name.toLowerCase())

  const variants = groups('items', 'Variant ID')
  const knownVariants = new Set<string>()
  for (const [id, group] of variants) guard(group, id, () => {
    if (group.length !== 1) fail('ROW', 'This Variant ID occurs more than once.')
    const c = group[0].cells, archived = c.Archived?.toLowerCase() || 'false'
    oneOf(archived, ['true', 'false'], 'Archived')
    if (archived === 'true') { plan.skipped.push(...diagnostic(group, id, 'Archived variant')); return }
    const sku = text(c.SKU, 'SKU', 64), name = text(c.Name, 'Name', 200), baseUnit = unitName(c['Unit of measure'])
    const type = oneOf(c.Type.toLowerCase(), ['make', 'buy'], 'Type')
    const existing = source('items', id)
    if (existing) {
      if (existing.sku !== sku || existing.baseUnit !== baseUnit) fail('ROW', 'The variant ID has a different SKU or unit in Larder.')
      knownVariants.add(id)
      fail('ROW', 'Already moved in by an earlier batch.')
    }
    if (s.items.some(i => i.sku.toLowerCase() === sku.toLowerCase()) || plan.items.some(i => i.sku.toLowerCase() === sku.toLowerCase())) fail('ROW', `SKU ${sku} is already in use.`)
    const cost = readAmount(c['Average cost'], 'Average cost'), price = readAmount(c['Sales price'] || '0', 'Sales price')
    plan.items.push({ sourceId: id, sku, name, baseUnit, kind: type, unitSource: '', template: '', templateSource: '', attributes: {}, conversions: [], standardCost: toUsd(cost), salePrice: toUsd(price), source: { currency: currency.code, standardCost: format(cost), salePrice: format(price) } })
  })
  const item = (id: string) => {
    const existing = source('items', id)
    const found = plan.items.find(i => i.sourceId === id) ?? existing
    if (!found || existing?.archived || (existing && variants.has(id) && !knownVariants.has(id))) return fail('ROW', `Variant ${id || '(blank)'} is missing, archived or rejected.`)
    return found
  }

  const recipes = groups('recipes', 'Recipe ID')
  for (const [id, group] of recipes) guard(group, id, () => {
    if (source('boms', id)) fail('ROW', 'Already moved in by an earlier batch.')
    const parent = group[0].cells['Product variant ID'], target = item(parent)
    if (target.kind !== 'make') fail('ROW', `${target.sku} must be marked Make to receive a recipe.`)
    const components = group.map(({ cells: c, line }) => {
      if (c['Product variant ID'] !== parent) fail('ROW', `Line ${line} gives this recipe a different product.`)
      const ingredient = c['Ingredient variant ID']
      if (ingredient === parent) fail('ROW', `Line ${line} lists the product as its own ingredient.`)
      item(ingredient)
      return { itemSource: ingredient, quantity: format(readAmount(c.Quantity, `Ingredient quantity on line ${line}`, { positive: true })) }
    })
    if (new Set(components.map(c => c.itemSource)).size !== components.length) fail('ROW', 'An ingredient occurs twice in this recipe.')
    if (plan.boms.some(b => b.itemSource === parent)) fail('ROW', `${target.sku} already has a recipe in this batch.`)
    plan.boms.push({ sourceId: id, itemSource: parent, components, routing: [] })
  })

  // Check the same effective graph as publication, including existing scheduled revisions.
  const stagedId = (id: string) => source('items', id)?.id ?? `katana:${id}`
  const graphItems = [...s.items, ...plan.items.map(i => ({ id: stagedId(i.sourceId), version: 1 }))]
  while (plan.boms.length) {
    const superseded = new Set(plan.boms.map(b => activeBom(s, stagedId(b.itemSource), today)?.id))
    const graphBoms = [
      ...s.boms.filter(b => !superseded.has(b.id)),
      ...plan.boms.map(b => ({ id: b.sourceId, version: 1, itemId: stagedId(b.itemSource), revision: Number.MAX_SAFE_INTEGER, status: 'active', components: b.components.map(c => ({ itemId: stagedId(c.itemSource) })) })),
    ]
    try {
      validateBomGraph({ ...s, items: graphItems, boms: graphBoms }, today)
      break
    } catch (e) {
      if (!(e instanceof Problem) || e.code !== 'BOM_CYCLE') throw e
      const path = new Set((e.details as { path: string[] }).path)
      const cyclic = plan.boms.filter(b => path.has(stagedId(b.itemSource)))
      if (!cyclic.length) throw e
      for (const b of cyclic) plan.rejected.push(...diagnostic(recipes.get(b.sourceId)!, b.sourceId, e.message))
      plan.boms = plan.boms.filter(b => !cyclic.includes(b))
    }
  }

  const stockRows = groups('stock', 'Stock ID')
  const opened = new Set(s.openings.filter(o => o.sourceKit === 'katana').flatMap(o => o.lines.map((l: { sourceId: string }) => l.sourceId)))
  for (const r of rows('stock')) {
    const c = r.cells, id = c['Stock ID'], locId = c['Location ID'], variant = c['Variant ID']
    const value: StockValueRow = { file: r.file, line: r.line, sourceId: id, quantityText: c['In stock'], quantity: null, cost: null }
    stock.push(value)
    guard([r], id, () => {
      value.quantity = readAmount(c['In stock'], 'In stock', { signed: true })
      value.cost = readAmount(c['Unit cost'], 'Unit cost')
    })
    if (value.quantity === null || value.cost === null || !stockRows.has(id)) continue
    guard([r], id, () => {
      if (stockRows.get(id)!.length !== 1) fail('ROW', 'This Stock ID occurs more than once.')
      const quantity = value.quantity!, cost = value.cost!
      if (quantity < 0n) fail('ROW', 'Negative on-hand stock needs a corrected count.')
      if (quantity === 0n) { plan.skipped.push(...diagnostic([r], id, 'Zero on hand')); return }
      if (opened.has(id)) fail('ROW', 'Already moved in by an earlier batch.')
      const product = item(variant), existing = source('items', variant)
      // The adapter opens available lot stock; controlled and serialized items need their own receipt evidence.
      if (existing && (existing.tracking === 'serial' || hasCertificateRequirements(s, existing.id)))
        fail('ROW', `${product.sku} requires a controlled or serial receipt.`)
      const lot = text(c['Batch number'], 'Batch number', 80)
      const loc = text(locId, 'Location ID', 200), name = text(c.Location, 'Location', 120)
      const place = source('locations', loc)
      const staged = plan.locations.find(l => l.sourceId === loc)
      if (place?.archived || (place && place.name !== name) || (staged && staged.name !== name)) fail('ROW', `Location ID ${loc} is archived or has a different name.`)
      if (!place && !staged && (nameTaken(s.locations, name) || nameTaken(plan.locations, name))) fail('ROW', `Location name ${name} is already in use.`)
      if (s.movements.some(m => m.locationId === place?.id && m.itemId === existing?.id)) fail('ROW', 'This variant already has stock history at that location.')
      const opening = plan.openings.find(o => o.locationSource === loc)
      if (opening?.lines.some(l => l.itemSource === variant && l.lot === lot)) fail('ROW', 'This variant and batch number occur twice at this location.')
      const line = { itemSource: variant, lot, quantity: format(quantity), unitCost: toUsd(cost), sourceUnitCost: format(cost), line: r.line, sourceId: id }
      if (!place && !staged) plan.locations.push({ sourceId: loc, name })
      if (opening) opening.lines.push(line)
      else plan.openings.push({ locationSource: loc, lines: [line] })
    })
  }

  for (const [id, group] of groups('sales-orders', 'Order ID')) guard(group, id, () => {
    const c = group[0].cells, status = c.Status.toLowerCase()
    const parentFields = ['Order number', 'Customer ID', 'Customer', 'Delivery deadline', 'Status', 'Customer reference']
    for (const r of group) if (parentFields.some(f => r.cells[f] !== c[f])) fail('ROW', `Line ${r.line} disagrees with the other rows of this order.`)
    if (status === 'delivered' || status === 'cancelled') { plan.skipped.push(...diagnostic(group, id, 'Closed sales order')); return }
    oneOf(status, ['open', 'not shipped', 'partially shipped', 'partially delivered'], 'Status')
    if (source('salesOrders', id)) fail('ROW', 'Already moved in by an earlier batch.')
    const reference = text(c['Order number'], 'Order number', 120), due = readDate(c['Delivery deadline'])
    const customer = text(c['Customer ID'], 'Customer ID', 200), name = text(c.Customer, 'Customer', 200)
    const partyReference = optionalText(c['Customer reference'], 'Customer reference', 200)
    const current = source('parties', customer), staged = plan.parties.find(p => p.sourceId === customer)
    if ((current && (current.name !== name || current.kind === 'supplier')) || (staged && staged.name !== name)) fail('ROW', `Customer ID ${customer} is not a customer with this name.`)
    if (!current && !staged && (nameTaken(s.parties, name) || nameTaken(plan.parties, name))) fail('ROW', `Customer name ${name} is already in use.`)
    const lines = group.map(({ cells: c, line }) => {
      const itemSource = c['Variant ID']
      item(itemSource)
      const ordered = readAmount(c.Quantity, `Quantity on line ${line}`, { positive: true })
      const done = readAmount(c['Delivered quantity'], `Delivered quantity on line ${line}`)
      if (done > ordered) fail('ROW', `Line ${line} shows more delivered than ordered.`)
      const price = readAmount(c['Price per unit'], `Price per unit on line ${line}`)
      return { itemSource, quantity: format(ordered - done), ordered: format(ordered), done: format(done), unitPrice: toUsd(price), sourceUnitPrice: format(price) }
    }).filter(l => l.quantity !== '0')
    if (!lines.length) { plan.skipped.push(...diagnostic(group, id, 'Nothing left to ship')); return }
    if (!current && !staged) plan.parties.push({ sourceId: customer, name, kind: 'customer', email: '', abn: '' })
    plan.salesOrders.push({ sourceId: id, reference, partySource: customer, date: due, partyReference, status: 'confirmed', lines })
  })
  return { plan, stock }
}
