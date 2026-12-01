import { saveItem, unitName } from '../catalogue'
import { text, type Context, type Row, type State } from '../model'
import { fail, Problem } from '../problem'
import { parseCsvRows } from '../odoo/csv'

export const FISHBOWL_PARTS_MAPPING = 'fishbowl-parts-2'
const required = ['PartNumber', 'PartDescription', 'UOM', 'PartType']
const lotColumn = 'Tracks-Lot Number', serialColumn = 'Tracks-Serial Number'
const optional = ['Active', 'UPC', 'PrimaryTracking', lotColumn, serialColumn]
const partTypes = ['Inventory', 'Service', 'Labor', 'Overhead', 'Non-Inventory', 'Internal Use', 'Capital Equipment', 'Shipping']

type Part = {
  sku: string
  name: string
  baseUnit: string
  kind: 'buy' | 'make'
  barcode: string
  tracking: 'none' | 'batch' | 'serial'
  sourceId: string
}
type Diagnostic = { file: string; line: number; sourceId: string; reason: string }

function flag(value: string | undefined, column: string) {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return undefined
  if (normalized !== 'true' && normalized !== 'false') fail('ROW', `${column} must be true or false.`)
  return normalized === 'true'
}

function trackingMode(values: Record<string, string | undefined>, customTracking: string[]): Part['tracking'] {
  const primary = values.PrimaryTracking?.trim().toLowerCase()
  const primaryLot = primary === 'lot number', primarySerial = primary === 'serial number'
  if (primary && !primaryLot && !primarySerial) fail('ROW', 'PrimaryTracking names a tracking type Larder cannot map.')
  const lot = flag(values[lotColumn], lotColumn), serial = flag(values[serialColumn], serialColumn)
  if ((primaryLot && lot === false) || (primarySerial && serial === false)) {
    fail('ROW', 'PrimaryTracking conflicts with the corresponding tracking flag.')
  }
  const hasLot = lot ?? primaryLot, hasSerial = serial ?? primarySerial
  if (hasLot && hasSerial) fail('ROW', 'This part uses both lot and serial tracking. Larder supports one tracking mode per item.')
  for (const column of customTracking) {
    if (flag(values[column], column)) fail('ROW', `${column} is enabled and Larder cannot map that tracking type.`)
  }
  return hasSerial ? 'serial' : hasLot ? 'batch' : 'none'
}

export function mapFishbowlParts(s: State, file: { name: string; content: string }, kind: Part['kind']) {
  const records = parseCsvRows(file.content, file.name, { keepEmptyRecords: true })
  const header = (records.shift()?.cells ?? []).map(h => h.trim())
  const missing = required.filter(column => !header.includes(column))
  if (missing.length) fail('KIT_SHAPE', `${file.name}: Fishbowl Part CSV is missing ${missing.join(', ')}.`, { file: file.name, missing })
  if (new Set(header).size !== header.length) fail('KIT_SHAPE', `${file.name} repeats a column.`)

  const columns = header.filter(h => !required.includes(h) && !optional.includes(h))
  const customTracking = columns.filter(h => h.startsWith('Tracks-'))
  const items: Part[] = [], rejected: Diagnostic[] = [], skipped: Diagnostic[] = []
  const skus = new Set(s.items.map(i => i.sku.toLowerCase()))
  const sourceIds = new Set(s.items.flatMap(i => typeof i.sourceId === 'string' ? [i.sourceId.toLowerCase()] : []))
  const accepted = new Set<string>()
  for (const { line, cells } of records) {
    const values = Object.fromEntries(header.map((h, i) => [h, cells[i]]))
    const partNumber = values.PartNumber?.trim() ?? ''
    const diagnostic = (reason: string) => ({ file: file.name, line, sourceId: partNumber, reason })
    try {
      if (cells.length !== header.length) fail('ROW', `Expected ${header.length} columns, found ${cells.length}.`)
      const sku = text(partNumber, 'PartNumber', 64)
      const partType = values.PartType.trim()
      if (!partTypes.includes(partType)) fail('ROW', 'PartType must be a Fishbowl part type.')
      if (flag(values.Active, 'Active') === false) {
        skipped.push(diagnostic('Inactive Fishbowl part.'))
        continue
      }
      if (partType !== 'Inventory') {
        skipped.push(diagnostic(`Fishbowl ${partType} parts are outside the stocked catalogue.`))
        continue
      }
      const key = sku.toLowerCase(), sourceId = 'fishbowl:part:' + sku
      if (accepted.has(key)) fail('ROW', 'This PartNumber repeats a SKU in this file.')
      const name = text(values.PartDescription, 'PartDescription', 200)
      const baseUnit = unitName(values.UOM, 'UOM')
      const barcode = values.UPC?.trim() ?? ''
      if (barcode) text(barcode, 'UPC', 128)
      const tracking = trackingMode(values, customTracking)
      accepted.add(key)
      if (skus.has(key) || sourceIds.has(sourceId.toLowerCase())) {
        skipped.push(diagnostic('This part or SKU already exists in this Larder installation.'))
        continue
      }
      items.push({ sku, name, baseUnit, kind, barcode, tracking, sourceId })
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      rejected.push(diagnostic(error.message))
    }
  }
  return {
    items, rejected, skipped,
    unsupported: columns.length ? [{ file: file.name, columns }] : [],
    files: [{ name: file.name, model: 'Part', rows: records.length }],
  }
}

export function applyFishbowlParts(c: Context, batch: Row, plan: ReturnType<typeof mapFishbowlParts>) {
  for (const item of plan.items) saveItem(c, item, batch.id)
}
