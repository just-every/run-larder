// Map local Katana CSVs to the same reviewed plan Larder uses for Odoo.
import { binRoom } from '../bin-policy'
import { validateBomGraph } from '../bom-explosion'
import { unitName } from '../catalogue'
import { hasCertificateRequirements } from '../certificate-policy'
import { cents, decimal, format, times } from '../decimal'
import { date, optionalText, text, type Context, type Row, type State } from '../model'
import { fail, Problem } from '../problem'
import { lotRecalls } from '../recall-policy'
import { isSerial } from '../serials'
import { parseCsv } from '../odoo/csv'
import type { Currency, ImportPlan, MoveInFile, Rejection } from '../odoo/map'
import type { Valuation } from '../odoo/valuation'
import { ingredientColumn, katanaCsv, productColumn, skuColumn } from './shape'

type Model = keyof typeof katanaCsv
type CsvRow = { file: string; line: number; cells: Record<string, string> }

function readFiles(files: MoveInFile[], plan: ImportPlan) {
  const tables = new Map<Model, CsvRow[]>()
  for (const file of files) {
    const name = file.name.toLowerCase().replace(/\.csv$/, '')
    if (!Object.hasOwn(katanaCsv, name) || !/\.csv$/i.test(file.name)) fail('KIT_FILE', `${file.name}: use a Katana CSV file named products.csv, materials.csv, recipes.csv, batches.csv or sales-orders.csv.`)
    const model = name as Model
    if (tables.has(model)) fail('KIT_FILE', `Two files hold ${model}. Send one CSV per table.`)
    const rowLines: number[] = []
    const rows = parseCsv(file.content, file.name, rowLines)
    const header = (rows.shift() ?? []).map(h => h.trim())
    const shape = katanaCsv[model], missing = shape.required.filter(column => !header.includes(column))
    if (missing.length) fail('KIT_SHAPE', `${file.name}: missing ${missing.join(', ')}.`, { file: file.name, missing })
    if (new Set(header).size !== header.length) fail('KIT_SHAPE', `${file.name} repeats a column.`)
    const extra = header.filter(column => !shape.required.includes(column) && !shape.optional.includes(column))
    if (extra.length) plan.unsupported.push({ file: file.name, columns: extra })
    const records = rows.map((cells, i) => {
      const line = rowLines[i + 1]
      if (cells.length !== header.length) fail('KIT_SHAPE', `${file.name} line ${line} has ${cells.length} values for ${header.length} columns.`)
      return { file: file.name, line, cells: Object.fromEntries(header.map((column, j) => [column, cells[j].trim()])) }
    })
    tables.set(model, records)
    plan.files.push({ name: file.name, model, rows: records.length })
  }
  return tables
}

function groupBy(rows: CsvRow[], key: (r: CsvRow) => string) {
  const groups = new Map<string, CsvRow[]>()
  for (const row of rows) {
    const id = key(row)
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(row)
  }
  return groups
}

function diagnostic(r: CsvRow, sourceId: string, reason: string): Rejection {
  return { file: r.file, line: r.line, sourceId, reason }
}

function check<T>(r: CsvRow, id: string, rejected: Rejection[], read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    if (!(error instanceof Problem)) throw error
    rejected.push(diagnostic(r, id, error.message))
  }
}

export function calendarDay(value: unknown, label: string) {
  const on = date(value, label)
  if (new Date(`${on}T00:00:00Z`).toISOString().slice(0, 10) !== on) fail('INPUT', `${label} must be a real calendar date.`)
  return on
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const katana = (record: Row) => record.sourceSystem === 'katana'
const usdDifference = (posted: bigint, source: bigint) => cents((BigInt(cents(posted).replace('.', '')) - BigInt(cents(source).replace('.', ''))) * 10000n)

function rejectCycles(s: State, plan: ImportPlan, recipes: Map<string, CsvRow[]>, on: string) {
  const itemIds = new Map(s.items.filter(katana).map(item => [item.sourceId, item.id]))
  for (const item of plan.items) itemIds.set(item.sourceId, `katana:${item.sourceId}`)
  const items = [...s.items, ...plan.items.map(item => ({ id: itemIds.get(item.sourceId)!, version: 1 }))]
  while (plan.boms.length) {
    const boms: Row[] = plan.boms.map(b => ({
      id: `katana:${b.sourceId}`, version: 1, revision: 1, status: 'active', itemId: itemIds.get(b.itemSource),
      components: b.components.map(c => ({ itemId: itemIds.get(c.itemSource) })),
    }))
    try {
      validateBomGraph({ ...s, items, boms: [...s.boms, ...boms] }, on)
      return
    } catch (error) {
      if (!(error instanceof Problem) || error.code !== 'BOM_CYCLE') throw error
      const { path } = error.details as { path: string[] }
      const cycle = new Set(path.slice(path.indexOf(path.at(-1)!)))
      const involved = plan.boms.filter(b => cycle.has(itemIds.get(b.itemSource)!))
      if (!involved.length) throw error
      for (const b of involved) for (const row of recipes.get(b.sourceId)!) {
        plan.rejected.push(diagnostic(row, b.sourceId, 'This recipe is part of a circular bill of materials.'))
      }
      plan.boms = plan.boms.filter(b => !involved.includes(b))
    }
  }
}

export function mapKatana(context: Context, files: MoveInFile[], currency: Currency) {
  const s = context.s, on = context.now.slice(0, 10)
  const plan: ImportPlan = { currency, units: {}, parties: [], items: [], locations: [], boms: [], openings: [], salesOrders: [], purchaseOrders: [], rejected: [], skipped: [], unsupported: [], files: [] }
  const tables = readFiles(files, plan), { rejected, skipped } = plan
  const rate = decimal(currency.rateToUsd, 'rate to USD', { positive: true })
  const usd = (amount: bigint) => times(amount, rate)
  const usdField = (amount: bigint, label: string) => format(decimal(format(usd(amount)), label))
  const recipes = groupBy(tables.get('recipes') ?? [], r => r.cells[productColumn])
  const importedUnits = new Map(s.imports.filter(b => b.kit === 'katana').map(b =>
    [b.id, new Map((b.plan as ImportPlan).items.map(i => [i.sourceId, i.baseUnit]))]))
  const itemGroups = groupBy([...(tables.get('products') ?? []), ...(tables.get('materials') ?? [])], r => r.cells[skuColumn].toLowerCase())
  const materialRows = new Set(tables.get('materials'))
  const blockedItems = new Set<string>()
  const repeats = (r: CsvRow, id: string) => skipped.push(diagnostic(r, id, 'Already moved in by an earlier Katana batch'))
  const existingItem = (sku: string) => s.items.find(i => katana(i) && i.sourceId === sku)
  for (const group of itemGroups.values()) for (const r of group) {
    const sku = r.cells[skuColumn]
    const usable = check(r, sku, rejected, () => {
      text(sku, 'SKU', 64)
      if (group.length > 1) fail('ROW', 'This SKU appears more than once in the item files.')
      const archive = r.cells.Archived?.toLowerCase() ?? ''
      if (!['', 'yes', 'no', 'true', 'false'].includes(archive)) fail('ROW', 'Archived must be Yes or No.')
      if (archive === 'yes' || archive === 'true') { skipped.push(diagnostic(r, sku, 'Archived item')); return }
      const baseUnit = unitName(r.cells['Unit of measure'])
      const earlier = existingItem(sku)
      if (earlier) {
        if (earlier.sku !== sku || earlier.baseUnit !== baseUnit) fail('ROW', `The item card for ${sku} does not match the SKU or base unit in Larder.`)
        repeats(r, sku)
        return true
      }
      const existing = s.items.find(i => sameName(i.sku, sku))
      if (existing) fail('ROW', `SKU ${sku} already belongs to ${existing.name} in Larder.`)
      const type = r.cells.Type?.toLowerCase() ?? ''
      if (!['', 'make', 'buy'].includes(type)) fail('ROW', 'Type must be Make or Buy.')
      const kind = type || (!materialRows.has(r) && recipes.has(sku) ? 'make' : 'buy')
      const standardCost = decimal(r.cells['Standard cost'] || '0', 'standard cost')
      const salePrice = decimal(r.cells['Sales price'] || '0', 'sales price')
      plan.items.push({ sourceId: sku, sku, name: text(r.cells.Name, 'name', 200), kind, baseUnit,
        unitSource: '', template: '', attributes: {}, conversions: [], templateSource: '',
        standardCost: usdField(standardCost, 'USD standard cost'), salePrice: usdField(salePrice, 'USD sales price'),
        source: { currency: currency.code, standardCost: format(standardCost), salePrice: format(salePrice) } })
      return true
    })
    if (!usable) blockedItems.add(sku)
  }
  const item = (sku: string) => {
    const planned = plan.items.find(i => i.sourceId === sku)
    const found = planned ?? existingItem(sku)
    if (!found || blockedItems.has(sku) || ('archived' in found && found.archived)) return fail('ROW', `SKU ${sku || '(blank)'} is missing, archived or rejected. Review its Katana item card.`)
    if (!planned) {
      const sourceUnit = importedUnits.get(found.importId)?.get(sku)
      if (found.sku !== sku || sourceUnit !== found.baseUnit) fail('ROW', `The original Katana item card for ${sku} does not match the SKU or base unit in Larder.`)
    }
    return found
  }

  const skipRemainder = (rows: CsvRow[], id: string, reason: string) => {
    const rejectedLines = new Set(rejected.filter(r => r.file === rows[0].file && r.sourceId === id).map(r => r.line))
    for (const r of rows) if (!rejectedLines.has(r.line)) skipped.push(diagnostic(r, id, reason))
  }

  // A rejected ingredient leaves the entire recipe out.
  for (const [sku, rows] of recipes) {
    if (s.boms.some(b => katana(b) && b.sourceId === sku)) { rows.forEach(r => repeats(r, sku)); continue }
    const priorItem = existingItem(sku)
    if (priorItem && s.boms.some(b => b.itemId === priorItem.id)) {
      rows.forEach(r => rejected.push(diagnostic(r, sku, 'This item already has BOM revisions in Larder.')))
      continue
    }
    const ingredients = groupBy(rows, r => r.cells[ingredientColumn])
    const components = rows.flatMap(r => {
      const component = check(r, sku, rejected, () => {
        if (item(sku).kind !== 'make') fail('ROW', `${sku} must be set up as a made item.`)
        const ingredient = item(r.cells[ingredientColumn])
        if (ingredient.sourceId === sku) fail('ROW', 'A product cannot be its own ingredient.')
        if (ingredients.get(ingredient.sourceId)!.length > 1) fail('ROW', 'This ingredient appears more than once in the recipe.')
        return { itemSource: ingredient.sourceId, quantity: format(decimal(r.cells.Quantity, 'recipe quantity', { positive: true })), note: optionalText(r.cells.Notes, 'ingredient notes', 400) }
      })
      return component ? [component] : []
    })
    if (components.length === rows.length) plan.boms.push({ sourceId: sku, itemSource: sku, components, routing: [] })
    else skipRemainder(rows, sku, 'The recipe contains rejected lines.')
  }
  rejectCycles(s, plan, recipes, on)

  const stock: (Rejection & { quantity: string; sourceValue: bigint | null; opening?: ImportPlan['openings'][number]['lines'][number]; excluded?: boolean })[] = []
  const stockGroups = groupBy(tables.get('batches') ?? [], r => JSON.stringify([r.cells[skuColumn], r.cells.Location.toLowerCase(), r.cells['Batch number']]))
  const lotExpiries = new Map<string, string>()
  for (const [sourceId, rows] of stockGroups) for (const r of rows) {
    const sku = r.cells[skuColumn], c = r.cells
    let sourceValue: bigint | null = null, excluded = false
    const opening = check(r, sourceId, rejected, () => {
      const value = decimal(c['Stock value'], 'stock value', { signed: true })
      sourceValue = value
      if (rows.length > 1) fail('ROW', 'This SKU and batch appear more than once at this location.')
      const quantity = decimal(c.Quantity, 'on-hand quantity', { signed: true })
      if (quantity === 0n && sourceValue === 0n) {
        excluded = true
        skipped.push(diagnostic(r, sourceId, 'Zero on hand'))
        return
      }
      if (quantity <= 0n) fail('ROW', 'Count this stock before moving it in. Opening quantity must be positive.')
      if (sourceValue < 0n) fail('ROW', 'Stock value cannot be negative.')
      item(sku)
      const name = text(c.Location, 'location', 120), lot = text(c['Batch number'], 'batch number', 100)
      const expiry = c['Expiration date'] ? calendarDay(c['Expiration date'], 'expiration date') : ''
      const locId = name.toLowerCase()
      const location = s.locations.find(l => katana(l) && l.sourceId === locId)
      if (location?.archived || (!location && s.locations.some(l => sameName(l.name, name)))) fail('ROW', `Location ${name} already exists or is archived in Larder.`)
      const priorItem = existingItem(sku)
      const unitCost = decimal(c['Unit cost'], 'stock unit cost'), proposedCost = usdField(unitCost, 'USD stock unit cost')
      const priorLot = priorItem && s.lots.find(l => l.itemId === priorItem.id && l.code === lot)
      const priorPosition = location && priorItem && s.movements.some(m => m.locationId === location.id && m.itemId === priorItem.id)
      if (priorPosition) {
        const sameOpening = s.openings.some(o => o.locationId === location.id && o.lines.some((l: any) =>
          l.itemId === priorItem.id && l.sourceId === sourceId && l.lotId === priorLot?.id && l.quantity === format(quantity) &&
          l.unitCost === proposedCost && l.sourceUnitCost === format(unitCost) && l.sourceStockValue === format(value) &&
          (l.sourceCurrency ?? 'USD') === currency.code && (l.conversionRate ?? '1') === currency.rateToUsd))
        if (sameOpening && (priorLot?.dates?.expiresOn ?? '') === expiry) {
          excluded = true
          repeats(r, sourceId)
          return
        }
        fail('ROW', 'This SKU already has stock history at this location. Use a stock count to change its balance.')
      }
      if (priorItem && (isSerial(priorItem) || hasCertificateRequirements(s, priorItem.id))) fail('ROW', 'This item needs a serial or certificate-controlled receipt.')
      const lotKey = JSON.stringify([sku, lot])
      const existingExpiry = priorLot ? priorLot.dates?.expiresOn ?? '' : lotExpiries.get(lotKey)
      if (existingExpiry !== undefined && existingExpiry !== expiry) fail('ROW', 'The same batch has conflicting expiration dates.')
      if (priorLot && !katana(priorLot)) fail('ROW', 'A lot with this code already exists for the item in Larder.')
      if (priorLot && (priorLot.status !== 'released' || priorLot.ownerId || lotRecalls(s, priorLot.id).length)) fail('ROW', 'The existing lot is held or outside company-owned available stock.')
      let group = plan.openings.find(o => o.locationSource === locId)
      if (location && priorItem) {
        const staged = group?.lines.filter(l => l.itemSource === sku).reduce((total, l) => total + decimal(l.quantity), 0n) ?? 0n
        binRoom(context, priorItem.id, location.id, priorLot?.id ?? '', quantity + staged)
      }
      lotExpiries.set(lotKey, expiry)
      if (!location && !plan.locations.some(l => l.sourceId === locId)) plan.locations.push({ sourceId: locId, name })
      if (!group) plan.openings.push(group = { locationSource: locId, lines: [] })
      const line = { itemSource: sku, lot, quantity: format(quantity), unitCost: proposedCost, sourceUnitCost: format(unitCost), line: r.line, katana: { sourceId, sourceStockValue: format(value), ...(expiry ? { dates: { expiresOn: expiry } } : {}) } }
      group.lines.push(line)
      return line
    })
    stock.push({ ...diagnostic(r, sourceId, rejected.find(x => x.file === r.file && x.line === r.line)?.reason ?? ''), quantity: c.Quantity, sourceValue, opening, excluded })
  }

  // One exported row per order line. A rejected line leaves the whole order out.
  for (const [orderNumber, rows] of groupBy(tables.get('sales-orders') ?? [], r => r.cells['Order number'])) {
    if (s.salesOrders.some(o => katana(o) && o.sourceId === orderNumber)) { rows.forEach(r => repeats(r, orderNumber)); continue }
    const head = rows[0], cells = head.cells
    const inconsistent = rows.filter(r => r.cells.Customer !== cells.Customer || r.cells['Delivery date'] !== cells['Delivery date'] || r.cells.Status !== cells.Status)
    if (inconsistent.length) {
      inconsistent.forEach(r => rejected.push(diagnostic(r, orderNumber, 'Order lines disagree on customer, delivery date or status.')))
      skipRemainder(rows, orderNumber, 'The sales order contains rejected lines.')
      continue
    }
    const document = check(head, orderNumber, rejected, () => {
      const status = cells.Status.toLowerCase()
      if (['delivered', 'cancelled', 'canceled', 'closed'].includes(status)) {
        rows.forEach(r => skipped.push(diagnostic(r, orderNumber, 'Closed sales order')))
        return
      }
      if (['packed', 'partially packed'].includes(status)) fail('ROW', 'Reconcile packed quantities with the stock count before moving this order in.')
      if (!['open', 'not shipped', 'not delivered', 'partially delivered', 'partially shipped'].includes(status)) fail('ROW', 'Use the open sales order export and verify this order status.')
      const reference = text(orderNumber, 'order number', 120), customer = text(cells.Customer, 'customer', 200)
      const partySource = customer.toLowerCase()
      const existing = s.parties.find(p => katana(p) && p.sourceId === partySource)
      if (existing?.archived || existing?.kind === 'supplier' || (!existing && s.parties.some(p => sameName(p.name, customer)))) fail('ROW', `Customer ${customer} already exists or is archived in Larder.`)
      return { sourceId: reference, reference, partySource, customer, existing, date: calendarDay(cells['Delivery date'], 'delivery date') }
    })
    if (!document) {
      if (rejected.some(r => r.file === head.file && r.line === head.line)) skipRemainder(rows, orderNumber, 'The sales order contains rejected lines.')
      continue
    }
    const lines = rows.flatMap(r => {
      const line = check(r, orderNumber, rejected, () => {
        const c = r.cells
        const ordered = decimal(c.Quantity, 'ordered quantity', { positive: true })
        if (cells.Status.toLowerCase().startsWith('partially ') && !c['Delivered quantity']) fail('ROW', 'Partly shipped orders need a delivered quantity on every line.')
        const done = decimal(c['Delivered quantity'] || '0', 'delivered quantity')
        if (done > ordered) fail('ROW', 'Delivered quantity exceeds ordered quantity.')
        if (done === ordered) return null
        const sourceUnitPrice = decimal(c['Unit price'], 'unit price')
        return { itemSource: item(c[skuColumn]).sourceId, quantity: format(ordered - done), unitPrice: usdField(sourceUnitPrice, 'USD unit price'), ordered: format(ordered), done: format(done), sourceUnitPrice: format(sourceUnitPrice) }
      })
      return line === undefined ? [] : [line]
    })
    if (lines.length !== rows.length) {
      skipRemainder(rows, orderNumber, 'The sales order contains rejected lines.')
      continue
    }
    const open = lines.filter(line => line !== null)
    rows.forEach((r, i) => { if (lines[i] === null) skipped.push(diagnostic(r, orderNumber, 'Fully delivered line')) })
    if (!open.length) continue
    const { customer, existing, ...order } = document
    if (!existing && !plan.parties.some(p => p.sourceId === order.partySource)) plan.parties.push({ sourceId: order.partySource, name: customer, kind: 'customer', email: '', abn: '' })
    plan.salesOrders.push({ ...order, partyReference: '', status: 'confirmed', katanaStatus: cells.Status, lines: open })
  }

  function valuation(asOf: string): Valuation {
    const exceptions: Valuation['exceptions'] = [], excluded: Valuation['excluded'] = []
    let sourceTotal = 0n, sourceRows = 0, larderTotal = 0n, larderRows = 0
    for (const { sourceValue, opening, quantity, ...r } of stock) {
      const { excluded: skip, ...base } = r
      if (skip) { excluded.push({ ...base, reason: skipped.find(x => x.file === r.file && x.line === r.line)!.reason }); continue }
      if (sourceValue === null) {
        exceptions.push({ ...base, quantity, kind: 'unvalued', sourceValue: null, sourceValueUsd: null, larderValueUsd: null })
        continue
      }
      sourceTotal += sourceValue
      sourceRows++
      const sourceUsd = usd(sourceValue)
      const posted = opening ? times(decimal(opening.quantity), decimal(opening.unitCost)) : 0n
      const values = { quantity, sourceValue: format(sourceValue), sourceValueUsd: format(sourceUsd), larderValueUsd: format(posted) }
      if (!opening) { exceptions.push({ ...base, ...values, kind: 'not-moved' }); continue }
      larderRows++
      larderTotal += posted
      if (usdDifference(posted, sourceUsd) !== '0.00') exceptions.push({ ...base, ...values, kind: 'rounding', reason: `The source reports ${cents(sourceUsd)} USD and Larder would post ${cents(posted)} USD.` })
    }
    const sourceUsd = usd(sourceTotal), differenceUsd = usdDifference(larderTotal, sourceUsd)
    return {
      currency: currency.code, rateToUsd: currency.rateToUsd, asOf,
      source: { rows: sourceRows, total: format(sourceTotal), totalUsd: cents(sourceUsd) },
      larder: { rows: larderRows, totalUsd: cents(larderTotal) }, differenceUsd,
      matched: differenceUsd === '0.00' && !exceptions.some(e => e.kind === 'unvalued'), exceptions, reviewCount: exceptions.length, excluded,
      lots: plan.openings.flatMap(o => o.lines.map(l => ({ sku: l.itemSource, lot: l.lot, quantity: l.quantity }))),
      stockValues: plan.openings.flatMap(o => o.lines.map(l => ({ sku: l.itemSource, lot: l.lot, location: plan.locations.find(p => p.sourceId === o.locationSource)?.name ?? s.locations.find(p => katana(p) && p.sourceId === o.locationSource)!.name, quantity: l.quantity, unitCostUsd: l.unitCost, valueUsd: cents(times(decimal(l.quantity), decimal(l.unitCost))), asOf }))),
    }
  }
  const usedItems = new Set([
    ...plan.boms.flatMap(b => [b.itemSource, ...b.components.map(c => c.itemSource)]),
    ...plan.openings.flatMap(o => o.lines.map(l => l.itemSource)),
    ...plan.salesOrders.flatMap(o => o.lines.map(l => l.itemSource)),
  ])
  const itemVersions = s.items.filter(i => katana(i) && usedItems.has(i.sourceId)).map((i): [string, number] => [i.id, i.version]).sort()
  return { plan, valuation, itemVersions }
}
