import { saveItem, unitName } from './catalogue'
import { optionalText, text, type Context, type State } from './model'
import { parseCsvRows } from './odoo/csv'
import type { MoveInFile, Rejection } from './odoo/map'
import { fail, Problem } from './problem'

export const KATANA_MAPPING = 'katana-inventory-list-1'
export type KatanaOptions = { defaultKind: 'buy' | 'make'; defaultUnit: string; asOf: string | null }

// Katana's Stock → Inventory list CSV contains one row per variant. The
// inventory figures are retained in the source file for review. In stock can
// include unusable stock, and this report does not identify lots or bins.
export function mapKatana(s: State, file: MoveInFile, options: KatanaOptions) {
  const rows = parseCsvRows(file.content, file.name)
  const headers = (rows.shift()?.cells ?? []).map(h => h.trim())
  const keys = headers.map(h => h.toLowerCase())
  if (new Set(keys).size !== keys.length) fail('KIT_SHAPE', `${file.name} repeats a column.`)
  const column = (...name: string[]) => keys.findIndex(h => name.includes(h))
  const skuColumn = column('variant code', 'variant code / sku', 'sku')
  const nameColumn = column('name', 'item name', 'item')
  const unitColumn = column('units of measure', 'unit of measure', 'uom', 'unit')
  const categoryColumn = column('category')
  const stockColumn = column('in stock', 'in stock quantity')
  if ([skuColumn, nameColumn, stockColumn].includes(-1)) {
    fail('KIT_SHAPE', `${file.name} must be a Katana Inventory list CSV with Variant code, Name and In stock columns.`)
  }
  const unmapped = headers.filter((_, i) => ![skuColumn, nameColumn, unitColumn, categoryColumn].includes(i))
  const rejected: Rejection[] = [], skipped: Rejection[] = []
  type Item = { sku: string; name: string; category: string; baseUnit: string; sourceId: string; kind: KatanaOptions['defaultKind'] }
  const candidates = new Map<string, { item: Item; origin: Omit<Rejection, 'reason'> }[]>()
  const existingSkus = new Map(s.items.map(i => [String(i.sku).toLowerCase(), i]))
  const sourceIds = new Set(s.items.filter(i => i.sourceSystem === 'katana').map(i => i.sourceId))

  for (const { line, cells } of rows) {
    const source = (cells[skuColumn] ?? '').trim()
    const origin = { file: file.name, line, sourceId: source }
    try {
      if (cells.length !== headers.length) fail('KIT_SHAPE', `Expected ${headers.length} values, found ${cells.length}.`)
      const sku = text(source, 'Variant code (SKU)', 64)
      const key = sku.toLowerCase(), sourceId = `katana:sku:${key}`
      const name = text(cells[nameColumn], 'Name', 200)
      const unit = cells[unitColumn]?.trim() || options.defaultUnit
      if (!unit) fail('INPUT', 'The unit is blank. Enter a default unit for this file or correct the source row.')
      const category = optionalText(cells[categoryColumn]?.trim(), 'Category', 200)
      const item = { sku, name, category, baseUnit: unitName(unit), sourceId, kind: options.defaultKind }
      if (sourceIds.has(sourceId)) {
        skipped.push({ ...origin, reason: 'This Katana SKU was already moved in. The existing item was left as it was.' })
      } else if (existingSkus.has(key)) {
        rejected.push({ ...origin, reason: `SKU ${sku} already belongs to ${existingSkus.get(key)!.name} in Larder.` })
      } else {
        const group = candidates.get(key)
        if (group) group.push({ item, origin })
        else candidates.set(key, [{ item, origin }])
      }
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      rejected.push({ ...origin, reason: error.message })
    }
  }

  const items: Item[] = []
  for (const group of candidates.values()) {
    const first = group[0]
    if (group.some(row => JSON.stringify(row.item) !== JSON.stringify(first.item))) {
      for (const { origin } of group) rejected.push({ ...origin, reason: 'Rows for this SKU disagree on the catalogue fields. Correct them before moving in.' })
      continue
    }
    items.push(first.item)
    for (const { origin } of group.slice(1)) skipped.push({ ...origin, reason: 'The same catalogue item appears on another row in this file.' })
  }

  return {
    items, rejected: rejected.sort((a, b) => a.line - b.line), skipped: skipped.sort((a, b) => a.line - b.line),
    files: [{ name: file.name, model: 'inventory-list', rows: rows.length }],
    unsupported: unmapped.length ? [{ file: file.name, columns: unmapped }] : [],
    asOf: options.asOf,
  }
}

export function applyKatana(c: Context, importId: string, plan: ReturnType<typeof mapKatana>) {
  for (const item of plan.items) {
    Object.assign(saveItem(c, item, importId), { sourceSystem: 'katana' })
  }
}
