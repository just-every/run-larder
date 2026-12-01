import { cents, decimal, format, min } from './decimal'
import { bump, fresh, get, list, newId, type Context, type Row, type State } from './model'
import { fail } from './problem'
import { saleAllocations, type SaleAllocation } from './sales-money'

const invoiceAmount = (lines: SaleAllocation[], key: 'amount' | 'usdAmount') =>
  lines.reduce((total, line) => total + decimal(line[key], 'invoice amount', { signed: true }), 0n)

function sourcesByOrder(allocations: Map<string, SaleAllocation>) {
  const grouped = new Map<string, SaleAllocation[]>()
  for (const source of allocations.values()) {
    const sources = grouped.get(source.orderId) ?? []
    sources.push(source)
    grouped.set(source.orderId, sources)
  }
  return grouped
}

function invoiceBalance(order: Row, sources: SaleAllocation[]) {
  const used = new Map<string, bigint>()
  const invoicedLines = new Map<string, SaleAllocation[]>()
  for (const invoice of order.invoices ?? []) {
    for (const line of invoice.lines as SaleAllocation[]) {
      used.set(line.movementId, (used.get(line.movementId) ?? 0n) + decimal(line.quantity, 'invoiced quantity', { signed: true }))
      const entries = invoicedLines.get(line.movementId) ?? []
      entries.push(line)
      invoicedLines.set(line.movementId, entries)
    }
  }
  const shipmentIds = new Set(sources.filter(source => source.kind === 'shipment').map(source => source.movementId))
  const shipmentReversals = new Map(sources.filter(source => source.kind === 'correction' && shipmentIds.has(source.sourceMovementId)).map(source => [source.movementId, source.sourceMovementId]))
  const reversed = new Set(shipmentReversals.values())
  const shipped = sources.filter(source => source.kind === 'shipment' && !reversed.has(source.movementId))
  const remaining = (source: SaleAllocation) => decimal(source.quantity, 'shipped quantity', { signed: true }) - (used.get(source.movementId) ?? 0n)
  const pending = sources.flatMap(source => {
    if (reversed.has(source.movementId)) return []
    const reversedId = shipmentReversals.get(source.movementId)
    if (!reversedId) return remaining(source) === 0n ? [] : [source]
    // A voided shipment has nothing left to bill. Credit only the quantities
    // and exact cents already issued, even if the movement was sliced.
    const billed = invoicedLines.get(reversedId)
    if (!billed || used.has(source.movementId)) return []
    return [{ ...source, quantity: format(-used.get(reversedId)!), amount: cents(-invoiceAmount(billed, 'amount')), usdAmount: cents(-invoiceAmount(billed, 'usdAmount')) }]
  })
  return { used, shipped, remaining, pending }
}

export function invoiceStatuses(s: State, allocations: Map<string, SaleAllocation>) {
  const grouped = sourcesByOrder(allocations)
  return Object.fromEntries(s.salesOrders.map(order => {
    const { used, shipped, remaining, pending } = invoiceBalance(order, grouped.get(order.id) ?? [])
    const byLine = new Map<string, { invoiced: bigint; available: bigint }>()
    for (const source of shipped) {
      const totals = byLine.get(source.lineId) ?? { invoiced: 0n, available: 0n }
      totals.invoiced += used.get(source.movementId) ?? 0n
      totals.available += remaining(source)
      byLine.set(source.lineId, totals)
    }
    const lines = (order.lines as { id: string; quantity: string; cancelled?: string }[]).map(line => {
      const { invoiced, available } = byLine.get(line.id) ?? { invoiced: 0n, available: 0n }
      return { lineId: line.id, invoiced: format(invoiced), available: format(available), complete: invoiced >= decimal(line.quantity) - decimal(line.cancelled ?? '0') }
    })
    const status = lines.every(line => line.invoiced === '0') ? 'Not invoiced' : lines.every(line => line.complete) ? 'Invoiced' : 'Partially invoiced'
    return [order.id, { status, canInvoiceAll: pending.length > 0, lines: lines.map(({ lineId, invoiced, available }) => ({ lineId, invoiced, available })) }]
  }))
}

function fields(value: any, allowed: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    fail('INPUT', 'Send only order IDs, versions and any selected line quantities. Invoice values and sources are computed from posted shipments.')
  }
}

function invoiceOrder(c: Context, p: any, grouped: Map<string, SaleAllocation[]>) {
  fields(p, ['orderId', 'version', 'lines'])
  const order = get(c.s, 'salesOrders', p.orderId, 'order'); fresh(order, p.version)
  const { used, shipped, remaining, pending } = invoiceBalance(order, grouped.get(order.id) ?? [])
  const quantities = new Map<string, bigint>()
  if (p.lines !== undefined) {
    for (const entry of list(p.lines, 'invoice lines')) {
      fields(entry, ['lineId', 'quantity'])
      if (!order.lines.some((line: any) => line.id === entry.lineId) || quantities.has(entry.lineId)) {
        fail('INPUT', 'Choose each sales order line at most once.')
      }
      quantities.set(entry.lineId, decimal(entry.quantity, 'invoice quantity', { positive: true }))
    }
  }
  const lines: SaleAllocation[] = []
  const selected = p.lines !== undefined
  for (const source of selected ? shipped : pending) {
    const available = remaining(source)
    const quantity = selected ? min(available, quantities.get(source.lineId) ?? 0n) : available
    if (quantity === 0n) continue
    if (selected) quantities.set(source.lineId, quantities.get(source.lineId)! - quantity)
    const prior = used.get(source.movementId) ?? 0n
    if (prior === 0n && source.quantity === format(quantity)) {
      lines.push(source)
    } else {
      // Split the issued movement's cents by cumulative quantity so the final
      // slice always reconciles to the unchanged handoff and movement totals.
      const whole = decimal(source.quantity)
      const slice = (key: 'amount' | 'usdAmount') => {
        const minor = decimal(source[key], 'issued amount', { signed: true }) / 10000n
        const sign = minor < 0n ? -1n : 1n
        const through = (q: bigint) => sign * ((sign * minor * q * 2n + whole) / (whole * 2n))
        return cents((through(prior + quantity) - through(prior)) * 10000n)
      }
      lines.push({ ...source, quantity: format(quantity), amount: slice('amount'), usdAmount: slice('usdAmount') })
    }
  }
  if ([...quantities.values()].some(q => q > 0n)) {
    fail('INVOICE_EXCEEDS', 'Invoice only shipped quantities that have not already been invoiced.')
  }
  if (!lines.length) fail('NOTHING_TO_INVOICE', 'No uninvoiced shipped quantity or posted correction is available.')
  const history: Row[] = order.invoices ?? []
  const invoice = { id: newId(), version: 1, orderId: order.id, reference: `${order.reference}-INV-${history.length + 1}`, currency: order.currency ?? 'USD', usdRate: order.usdRate ?? '1', rateDate: order.rateDate ?? null, rateReference: order.rateReference ?? '', lines, amount: cents(invoiceAmount(lines, 'amount')), usdAmount: cents(invoiceAmount(lines, 'usdAmount')), createdAt: c.now, createdBy: c.actor.id, status: 'recorded locally; not sent or posted to external books' }
  bump(order, { invoices: [...history, invoice] })
  return invoice
}

export function invoiceSales(c: Context, p: any): Row {
  const grouped = sourcesByOrder(saleAllocations(c.s))
  if (p.orders === undefined) return invoiceOrder(c, p, grouped)

  fields(p, ['orders'])
  const orders = list(p.orders, 'orders', 100)
  const seen = new Set<string>()
  const invoices = orders.map(entry => {
    fields(entry, ['orderId', 'version'])
    if (seen.has(entry.orderId)) fail('INPUT', 'Choose each sales order at most once.')
    seen.add(entry.orderId)
    return invoiceOrder(c, entry, grouped)
  })
  return { id: c.commandId, version: 1, invoices }
}
