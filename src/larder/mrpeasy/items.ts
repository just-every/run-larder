import { unitName } from '../catalogue'
import { oneOf, text, type Row, type State } from '../model'
import { fail, Problem } from '../problem'
import { parseCsv } from '../odoo/csv'
import type { Rejection } from '../odoo/map'

export const MRPEASY_ITEMS_MAPPING = 'mrpeasy-stock-items-1'
type File = { name: string; content: string }
export type MrpeasyItem = { sourceId: string; sku: string; name: string; baseUnit: string; kind: 'buy' | 'make'; category: string }

// The original can contain site-level stock and costs outside the catalogue.
// Keep those bytes in the archive rather than in routine review responses.
export function mrpeasyReview(batch: Row): Row {
  if (batch.kit !== 'mrpeasy') return batch
  return {
    ...batch, files: batch.files.map(({ content: _original, ...metadata }: Record<string, unknown>) => metadata),
  }
}

// The Items grid exports the selected columns. These labels cover the English
// grid's core headers and the documented labels for optional item fields.
const columns = {
  sku: ['part no.', 'part number'],
  name: ['part description'],
  baseUnit: ['unit of measurement', 'unit', 'uom'],
  procured: ['procured', 'procured item', 'is procured item', 'this is a procured item'],
  inventory: ['inventory item', 'is inventory item', 'this is an inventory item'],
  category: ['product group'],
}

export function mrpeasyDefaults(input?: { baseUnit?: unknown; kind?: unknown }) {
  return {
    baseUnit: unitName(input?.baseUnit ?? 'each', 'fallback base unit'),
    kind: oneOf(input?.kind ?? 'buy', ['buy', 'make'], 'fallback item type'),
  }
}

function flag(value: string, name: string) {
  switch (value.toLowerCase()) {
    case '': return undefined
    case 'yes': case '1': return true
    case 'no': case '0': return false
    default: return fail('ROW', `${name} must be Yes, No, 1 or 0.`)
  }
}

// MRPeasy's regional setting can export comma or semicolon separated files.
// Match both required headings so punctuation in a custom label cannot pick the dialect.
function itemsSeparator(file: File): ',' | ';' {
  const heading = file.content.match(/[^\r\n]+/)?.[0] ?? ''
  if (!heading.includes(';')) return ','
  try {
    const keys = (parseCsv(heading, file.name, { separator: ';' })[0] ?? []).map(h => h.trim().toLowerCase())
    if (columns.sku.some(h => keys.includes(h)) && columns.name.some(h => keys.includes(h))) return ';'
  } catch (error) {
    if (!(error instanceof Problem)) throw error
  }
  return ','
}

export function mapMrpeasyItems(s: State, file: File, defaults: ReturnType<typeof mrpeasyDefaults>) {
  if (file.content.includes('\0')) fail('CSV', `${file.name}: save the MRPeasy CSV as UTF-8.`)
  const lines: number[] = []
  const rows = parseCsv(file.content, file.name, { separator: itemsSeparator(file), keepEmptyRecords: true, onRow: line => lines.push(line) })
  const header = (rows.shift() ?? []).map(h => h.trim())
  const keys = header.map(h => h.toLowerCase())
  if (new Set(keys).size !== keys.length) fail('KIT_SHAPE', `${file.name} repeats a column.`)
  const indexes = Object.fromEntries(Object.entries(columns).map(([field, labels]) => {
    const matches = keys.filter(h => labels.includes(h))
    if (matches.length > 1) fail('KIT_SHAPE', `${file.name} includes more than one ${field} column.`)
    return [field, matches.length ? keys.indexOf(matches[0]) : -1]
  })) as Record<keyof typeof columns, number>
  if (indexes.sku < 0 || indexes.name < 0) fail('KIT_SHAPE', `${file.name}: the MRPeasy Stock → Items CSV must include Part No. and Part description.`)
  if (!rows.length) fail('KIT_SHAPE', `${file.name} has no item rows.`)

  const read = (cells: string[], field: keyof typeof columns) => cells[indexes[field]]?.trim() ?? ''
  const occurrences = new Map<string, number>()
  for (const cells of rows) {
    const key = read(cells, 'sku').toLowerCase()
    if (key && cells.length === header.length) occurrences.set(key, (occurrences.get(key) ?? 0) + 1)
  }
  const existingSkus = new Set(s.items.map(item => item.sku.toLowerCase()))
  const existingSources = new Set(s.items.flatMap(item => typeof item.sourceId === 'string' ? [item.sourceId.toLowerCase()] : []))
  const items: MrpeasyItem[] = [], rejected: Rejection[] = [], skipped: Rejection[] = []
  rows.forEach((cells, index) => {
    const part = read(cells, 'sku')
    const location = { file: file.name, line: lines[index + 1], sourceId: part }
    try {
      if (cells.length !== header.length) fail('ROW', `This row has ${cells.length} values for ${header.length} columns.`)
      const sku = text(part, 'Part No.', 64)
      const sourceId = `mrpeasy:${sku}`
      if (existingSources.has(sourceId.toLowerCase()) || existingSkus.has(sku.toLowerCase())) {
        skipped.push({ ...location, reason: 'This part number already exists in Larder.' })
        return
      }
      if ((occurrences.get(sku.toLowerCase()) ?? 0) > 1) fail('ROW', 'This part number appears more than once in the CSV.')
      if (flag(read(cells, 'inventory'), 'Inventory item') === false) {
        skipped.push({ ...location, reason: 'This is a non-inventory item.' })
        return
      }
      const procured = flag(read(cells, 'procured'), 'Procured item')
      const category = read(cells, 'category')
      items.push({
        sku, sourceId, name: text(read(cells, 'name'), 'Part description', 200),
        baseUnit: unitName(read(cells, 'baseUnit') || defaults.baseUnit, 'Unit of measurement'),
        kind: procured === undefined ? defaults.kind : procured ? 'buy' : 'make',
        category: category ? text(category, 'Product group', 200) : '',
      })
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      rejected.push({ ...location, reason: error.message })
    }
  })
  const extra = header.filter((_, index) => !Object.values(indexes).includes(index))
  return { items, rejected, skipped, unsupported: extra.length ? [{ file: file.name, columns: extra }] : [], files: [{ name: file.name, model: 'stock-items', rows: rows.length }] }
}
