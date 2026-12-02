import { sha256 } from '../../modules/import-kit/src/d1/index'
import { fail } from '../problem'

export type File = { name: string; content: string }
export type SourceRow = { entity: string; file: string; line: number; sourceId: string; parentMismatch?: boolean; data: any }
export type Exception = Omit<SourceRow, 'data' | 'parentMismatch'> & { reason: string }
export type Receipt = Record<string, { input: number; carried: number; notCarried: number }>

const embedded = new Map<string, [string, string]>([
  ['products', ['variants', 'product_id']],
  ['materials', ['variants', 'material_id']],
  ['sales_orders', ['sales_order_rows', 'sales_order_id']],
  ['purchase_orders', ['purchase_order_rows', 'purchase_order_id']],
  ['sales_order_fulfillments', ['sales_order_fulfillment_rows', 'sales_order_fulfillment_id']],
])
const composite: Record<string, string[]> = {
  inventory: ['location_id', 'variant_id'],
  batch_stocks: ['location_id', 'variant_id', 'batch_id'],
  product_operation_rows: ['product_operation_row_id', 'product_variant_id'],
}

export function sourceKey(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(value)) return value
  return ''
}

export function recordId(sourceId: string) {
  const h = sha256(sourceId)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

// Compare decimal literals without converting their significands to floating
// point. Ordinary numbers keep their native type. When JSON rounded a value,
// pass its original token to the mapper for exact decimal or ID validation.
function numericKey(token: string) {
  const [mantissa, power = '0'] = token.toLowerCase().split('e')
  const [whole, fraction = ''] = mantissa!.split('.')
  const digits = (whole + fraction).replace(/^(-?)0+/, '$1')
  const coefficient = digits.replace(/0+$/, '')
  if (!coefficient || coefficient === '-') return '0'
  return coefficient + 'e' + (Number(power) - fraction.length + digits.length - coefficient.length)
}

function originalNumber(_key: string, value: unknown, context?: { source?: string }) {
  if (typeof value !== 'number') return value
  const token = context?.source
  if (token === undefined) throw new Error('The runtime needs lossless JSON number parsing.')
  if (token === String(value)) return value
  return !Number.isFinite(value) || numericKey(token) !== numericKey(String(value)) ? token : value
}

export function readCapture(files: File[]) {
  const tables = new Map<string, SourceRow[]>(), receipt: Receipt = Object.create(null)
  const described = files.map(file => {
    const match = /^([a-z][a-z0-9_]*)(?:\.page-[1-9][0-9]*)?\.json$/.exec(file.name)
    if (!match) return fail('KIT_FILE', 'Name each Katana response after its endpoint, such as products.json or products.page-2.json.')
    const entity = match[1]!
    let body: any
    try { body = JSON.parse(file.content, originalNumber) } catch { fail('KIT_SHAPE', `${file.name} is malformed JSON.`) }
    if (body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).some(k => k !== 'data'))
      fail('KIT_SHAPE', `${file.name} has fields outside the Katana list response. Supply the response body only.`)
    const records = entity === 'operators' && Array.isArray(body) ? body : body?.data
    if (!Array.isArray(records)) fail('KIT_SHAPE', `${file.name} does not contain a Katana list response.`)
    const add = (kind: string, data: any, line: number, parentMismatch = false) => {
      const tally = receipt[kind] ??= { input: 0, carried: 0, notCarried: 0 }
      tally.input++
      const parts = Object.hasOwn(composite, kind) ? composite[kind] : undefined
      const sourceId = parts ? parts.map(k => data?.[k] === null && k === 'batch_id' ? 'unbatched' : sourceKey(data?.[k])).join('/') : sourceKey(data?.id)
      const table = tables.get(kind) ?? []
      if (!tables.has(kind)) tables.set(kind, table)
      table.push({ entity: kind, file: file.name, line, sourceId, parentMismatch, data })
    }
    receipt[entity] ??= { input: 0, carried: 0, notCarried: 0 }
    records.forEach((data: any, index: number) => {
      const line = index + 1
      add(entity, data, line)
      const definition = embedded.get(entity)
      if (!definition) return
      const [field, foreignKey] = definition
      const children = data?.[field]
      if (children == null) return
      if (!Array.isArray(children)) fail('KIT_SHAPE', `${file.name} data row ${line}: ${field} must be an array.`)
      children.forEach((child: any) => {
        const declared = child?.[foreignKey]
        add(field, child, line, declared != null && sourceKey(declared) !== sourceKey(data?.id))
      })
    })
    const bytes = new TextEncoder().encode(file.content)
    return { ...file, model: entity, rows: records.length, sha256: sha256(bytes), size: bytes.length }
  })
  return { tables, receipt, files: described }
}

export function groupBy<T>(rows: T[], keyOf: (row: T) => string) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key = keyOf(row), group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return groups
}
