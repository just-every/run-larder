import { averageCost } from './stock'
import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index'
import { saleCurrency } from './sales-money'
import { invoiceSales } from './sales-invoicing'
import { attach } from './attachments'
// Quotes, confirmed orders, atomic reservation, pick/pack/ship and cancellation.
import { assertLotNotHeld } from './quality'
import { approvedCertificates } from './certificate-policy'
import { lotDeviations } from './deviations'
import { open } from './availability'
import { customerAttestation, trimOrderReservations } from './order-changes'
import { commercialSnapshot, deliveryDate, pickedQuantity, refreshPromise, removeDeliveries, shippingAddressFields, taxJurisdiction } from './sales-schedules'
import { toBase } from './catalogue'
import { SCALE, decimal, format, max } from './decimal'
import { isSerial, stockSerials } from './serials'
import { fail } from './problem'
import { allow } from './roles'
import { gate, policyFor } from './approval-policy'
import { orderMargin } from './margin'
import { resolveFor } from './configurations'
import { consume, release, reserve, reservedQuantity, withdraw } from './stock'
import { dated, pickLots, shipBlock } from './lot-dates'
import { bump, date, fresh, get, list, newId, nextReference, oneOf, optionalText, row, text, type Context, type Row } from './model'

export function quoteLines(c: Context, lines: unknown) {
  return list(lines).map((line: any) => {
    const item = get(c.s, 'items', line.itemId, 'item')
    if (item.archived) fail('ARCHIVED', `${item.name} is archived and cannot be sold.`)
    // ENG-003: a configured line pins the resolved configuration (revision, choices, components, routing and cost).
    const configuration = line.configuration ? resolveFor(c.s, item.id, line.configuration) : undefined
    return { id: newId(), itemId: item.id, quantity: format(toBase(item, line.quantity, line.unit)), unitPrice: format(decimal(line.unitPrice ?? item.salePrice, 'unit price')), quotedUnitCost: decimal(item.standardCost??'0')>0n ? item.standardCost : averageCost(c.s,item.id)>0n ? format(averageCost(c.s,item.id)) : null, shipped: '0', returned: '0', cancelled: '0', ...(configuration ? { configuration } : {}) }
  })
}

export function createQuote(c: Context, p: any, preparedBy?: string): Row {
  const customer = get(c.s, 'parties', p.customerId, 'customer')
  if (customer.kind === 'supplier') fail('INPUT', `${customer.name} is set up as a supplier only.`)
  return row(c, 'salesOrders', { ...saleCurrency(p, c.now.slice(0, 10)), channel: optionalText(p.channel, 'sales channel', 80) || 'direct', reference: nextReference(c.s.salesOrders, 'SO'), customerId: customer.id, customerReference: optionalText(p.customerReference, 'customer reference', 120), promiseDate: date(p.promiseDate, 'promise date'), note: optionalText(p.note, 'note', 1000), billingAddress: optionalText(p.billingAddress, 'billing address', 2000), shippingAddress: optionalText(p.shippingAddress, 'shipping address', 2000), lines: quoteLines(c, p.lines), status: 'quote', preparedBy: preparedBy ?? c.actor.id })
}

const lineOf = (order: Row, lineId: unknown) => order.lines.find((l: any) => l.id === lineId) ?? fail('NOT_FOUND', 'That order line was not found.')

export function salesTaxEvidence(order: Row, today: string) {
  const certificate = order.resaleCertificate
  const evidenceStatus = !certificate ? 'missing-certificate'
    : certificate.expiresOn < today ? 'expired-certificate'
    : !order.shipToJurisdiction ? 'missing-jurisdiction'
    : certificate.jurisdiction !== order.shipToJurisdiction ? 'jurisdiction-mismatch'
    : 'matching-certificate'
  return { status: 'unresolved', evidenceStatus }
}

function reserveOrder(c: Context, order: Row, locationId?: string) {
  return order.lines.map((l: any) => {
    const wanted = max(0n, open(l) - reservedQuantity(c.s, order.id, l.id))
    const got = wanted > 0n ? reserve(c, { demandKind: 'sales', demandId: order.id, lineId: l.id, itemId: l.itemId }, wanted, locationId) : 0n
    return { lineId: l.id, reserved: format(reservedQuantity(c.s, order.id, l.id)), short: format(wanted - got) }
  })
}

function confirmOrder(c: Context, order: Row, reserveStock: boolean) {
  bump(order, { status: 'confirmed', confirmedBy: c.actor.id, confirmedAt: c.now })
  if (reserveStock) order.reservation = reserveOrder(c, order)
  return order
}

function channelObject(value: unknown, fields: string[], label: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INPUT', `${label} must be an object.`)
  const unsupported = Object.keys(value as object).filter(key => !fields.includes(key))
  if (unsupported.length) {
    const names = unsupported.slice(0, 5).map(key => JSON.stringify(key.slice(0, 80)))
    const remaining = unsupported.length - names.length
    fail('INPUT', `${label} has unsupported fields (${names.join(', ')}${remaining ? ` and ${remaining} more` : ''}). Nothing was imported.`)
  }
  return value as Record<string, unknown>
}

function importChannelOrders(c: Context, p: { channel: unknown; customerId: unknown; content: unknown }) {
  const channel = oneOf(p.channel, ['shopify', 'amazon'] as const, 'sales channel')
  const customer = get(c.s, 'parties', p.customerId, 'customer')
  const content = text(p.content, 'order file', 100_000)
  let data: unknown
  try {
    data = JSON.parse(content)
  } catch {
    return fail('INPUT', 'Choose a valid JSON order file.')
  }
  const file = channelObject(data, ['currency', 'orders'], 'The order file')
  oneOf(file.currency, ['USD'], 'order file currency')
  const existing = new Map<string, Row>(c.s.salesOrders.filter(order => order.channel === channel && order.channelImport)
    .map(order => [order.channelImport.sourceId, order]))
  const items = new Map(c.s.items.map(item => [item.sku.toLowerCase(), item]))
  const orders = list<unknown>(file.orders, 'orders', 25).map((value, orderIndex) => {
    const label = `Order ${orderIndex + 1}`
    const source = channelObject(value, ['sourceId', 'reference', 'promiseDate', 'fulfillment', 'lines'], label)
    const sourceId = text(source.sourceId, 'source order ID', 200)
    const reference = text(source.reference, 'external order reference', 120)
    const promiseDate = date(source.promiseDate, 'promise date')
    if (new Date(`${promiseDate}T00:00:00Z`).toISOString().slice(0, 10) !== promiseDate) fail('INPUT', 'Use a real calendar date for the promise date.')
    if (source.fulfillment !== 'merchant') fail('INPUT', 'Only merchant-fulfilled customer orders can be imported.')
    const lines = list<unknown>(source.lines, 'order lines', 50).map((value, lineIndex) => {
      const line = channelObject(value, ['sku', 'quantity', 'unitPrice'], `${label}, line ${lineIndex + 1}`)
      return {
        sku: text(line.sku, 'SKU', 64),
        quantity: format(decimal(line.quantity, 'quantity', { positive: true })),
        unitPrice: format(decimal(line.unitPrice, 'unit price')),
      }
    })
    // Keep the digest compatible with previously imported orders and independent of the current catalog.
    const normalizedLines = lines.map(line => ({ ...line, sku: line.sku.toLowerCase() }))
    const termsDigest = sha256(canonicalJson({ customerId: customer.id, reference, promiseDate, lines: normalizedLines }))
    const seen = existing.get(sourceId)
    if (seen) {
      if (seen.channelImport.termsDigest !== termsDigest) fail('IDEMPOTENCY', 'This source order ID already has different terms. Review the existing order before making an amendment.', { sourceId, reference: seen.reference })
      return { id: seen.id, reference: seen.reference, outcome: 'replayed' }
    }
    const order = createQuote(c, { customerId: customer.id, channel, customerReference: reference, promiseDate, lines: normalizedLines.map(line => {
      const item = items.get(line.sku) ?? fail('INPUT', `Order ${reference} has an unknown SKU: ${line.sku}.`)
      return { itemId: item.id, quantity: line.quantity, unitPrice: line.unitPrice }
    }) })
    order.channelImport = { sourceId, reference, termsDigest, original: { currency: file.currency, fulfillment: source.fulfillment, promiseDate, lines } }
    existing.set(sourceId, order)
    if (policyFor(c, 'margin', () => orderMargin(c.s, order.lines, '1'))) return { id: order.id, reference: order.reference, outcome: 'needs approval' }
    confirmOrder(c, order, true)
    return { id: order.id, reference: order.reference, outcome: 'imported' }
  })
  return { id: c.commandId, version: 1, orders }
}

export function sales(c: Context, type: string, p: any): Row | undefined {
  switch (type) {
    case 'so.importChannel': {
      allow(c, ['manager', 'sales'])
      return importChannelOrders(c, p)
    }
    case 'so.quote': {
      allow(c, ['manager', 'sales'])
      if (!p.orderId) return createQuote(c, p)
      const order = get(c.s, 'salesOrders', p.orderId, 'order'); fresh(order, p.version)
      if (order.status !== 'quote') fail('STATE', 'Only a quote can be edited here. Prepare a reviewed amendment for a confirmed order.')
      if (order.quoteReview) fail('QUOTE_PREPARATION', 'Explicitly discard the current costed review with a reason before editing the original USD quote.')
      const shippingAddress = p.shippingAddress === undefined ? order.shippingAddress ?? '' : optionalText(p.shippingAddress, 'shipping address', 2000)
      return bump(order, {
        customerReference: optionalText(p.customerReference, 'customer reference', 120),
        promiseDate: date(p.promiseDate, 'promise date'),
        note: optionalText(p.note, 'note', 1000),
        billingAddress: p.billingAddress === undefined ? order.billingAddress ?? '' : optionalText(p.billingAddress, 'billing address', 2000),
        ...shippingAddressFields(order, shippingAddress),
        ...saleCurrency({ currency: order.currency, usdRate: order.usdRate, rateDate: order.rateDate, rateReference: order.rateReference, ...p }, c.now.slice(0, 10)),
        lines: quoteLines(c, p.lines),
      })
    }
    case 'so.taxEvidence': {
      allow(c, ['manager', 'sales'])
      const order = get(c.s, 'salesOrders', p.orderId, 'order'); fresh(order, p.version)
      if (order.status !== 'quote') fail('STATE', 'Record resale evidence on a quote before confirming it.')
      if (Object.keys(p).some(key => !['orderId', 'version', 'shipToJurisdiction', 'resaleCertificate'].includes(key)) ||
        (p.shipToJurisdiction === undefined && p.resaleCertificate === undefined)) fail('INPUT', 'Enter a ship-to jurisdiction or attach a resale certificate.')
      const changes: Record<string, unknown> = {}
      if (p.shipToJurisdiction !== undefined) changes.shipToJurisdiction = taxJurisdiction(p.shipToJurisdiction, 'Ship-to jurisdiction')
      if (p.resaleCertificate !== undefined) {
        const certificate = p.resaleCertificate
        const jurisdiction = taxJurisdiction(certificate?.jurisdiction, 'Certificate jurisdiction')
        const expiresOn = deliveryDate(certificate?.expiresOn, 'Certificate expiry')
        changes.resaleCertificate = { jurisdiction, expiresOn, evidence: attach(c, certificate.evidence), attachedAt: c.now, attachedBy: c.actor.id }
      }
      return bump(order, changes)
    }
    case 'so.confirm': {
      allow(c, ['manager', 'sales'])
      const order = get(c.s, 'salesOrders', p.orderId, 'order'); fresh(order, p.version)
      if (order.status !== 'quote') fail('STATE', 'Only a quote can be confirmed.')
      if (order.quoteReview) fail('QUOTE_PREPARATION', 'Choose an eligible full-batch option or discard the review before confirming the original quote.')
      // GOV-002 margin floor: an order below it needs the policy's signatures from managers.
      const signed = gate(c, { category: 'margin', subjectKind: 'salesOrders', subject: order, measure: () => orderMargin(c.s, order.lines, order.usdRate ?? '1'), permitted: ['manager'], preparedBy: order.preparedBy, p })
      if (signed && 'pending' in signed) return signed.pending
      if (signed) signed.consume(row(c, 'approvals', { subjectKind: 'salesOrders', subjectId: order.id, subjectVersion: order.version, decision: 'approved', role: c.actor.role, category: 'margin', signatureIds: signed.signatureIds, override: signed.override }).id)
      return confirmOrder(c, order, p.reserve !== false)
    }
    case 'so.invoice': {
      allow(c, ['manager', 'accounts'])
      return invoiceSales(c, p)
    }
    case 'so.reserve': {
      allow(c, ['manager', 'sales', 'warehouse'])
      const order = get(c.s, 'salesOrders', p.orderId, 'order')
      if (!['confirmed', 'part shipped'].includes(order.status)) fail('STATE', 'Confirm the order before reserving stock.')
      const result = reserveOrder(c, order, p.locationId || undefined)
      bump(order, { reservation: result })
      return order
    }
    case 'so.cancelLine': {
      allow(c, ['manager', 'sales'])
      const order = get(c.s, 'salesOrders', p.orderId, 'order'); fresh(order, p.version)
      const line = lineOf(order, p.lineId), item = get(c.s, 'items', line.itemId, 'item'), q = toBase(item, p.quantity, p.unit)
      if (q > open(line)) fail('INPUT', `Only ${format(open(line))} ${item.baseUnit} is still open on this line.`)
      if (!['confirmed', 'part shipped'].includes(order.status)) fail('STATE', 'Cancel only open confirmed work.')
      if (open(line) - q < pickedQuantity(c.s, order.id, line.id)) fail('PICKED_COMMITMENT', 'Undo the picked or packed shipment before cancelling its quantity.')
      const before = commercialSnapshot(order), customerApproval = customerAttestation(c, p.customerApproval)
      removeDeliveries(order, line, q, true)
      line.cancelled = format(decimal(line.cancelled) + q)
      trimOrderReservations(c, order)
      refreshPromise(order)
      if (order.lines.every((l: any) => open(l) === 0n)) { release(c, order.id); order.status = order.lines.some((l: any) => decimal(l.shipped) > 0n) ? 'shipped' : 'cancelled' }
      bump(order, { commercialRevision: (order.commercialRevision ?? 1) + 1 })
      order.changeHistory = [...(order.changeHistory ?? []), { kind: 'line cancellation', before, after: commercialSnapshot(order), by: c.actor.id, at: c.now, reason: optionalText(p.reason, 'cancellation reason', 1000), customerApproval }]
      return order
    }
    case 'shipment.pick': {
      allow(c, ['manager', 'warehouse'])
      const order = get(c.s, 'salesOrders', p.orderId, 'order')
      if (!['confirmed', 'part shipped'].includes(order.status)) fail('STATE', 'Only a confirmed order can be picked.')
      const selecting = new Map<string, bigint>(), picking = new Set<string>()
      const lines = list(p.lines).flatMap((l: any) => {
        const line = lineOf(order, l.lineId), item = get(c.s, 'items', line.itemId, 'item'), location = get(c.s, 'locations', l.locationId, 'location')
        const q = toBase(item, l.quantity, l.unit)
        const reservedHere = c.s.reservations.find(r => r.demandId === order.id && r.lineId === line.id && r.locationId === location.id)?.quantity ?? 0n
        const selectionKey = `${line.id}:${location.id}`, selected = selecting.get(selectionKey) ?? 0n
        if (pickedQuantity(c.s, order.id, line.id, location.id) + selected + q > reservedHere) fail('NOT_RESERVED', `Only ${format(reservedHere - pickedQuantity(c.s, order.id, line.id, location.id))} ${item.baseUnit} of ${item.name} is reserved at ${location.name} and not yet picked.`)
        selecting.set(selectionKey, selected + q)
        const promisedSchedules = commercialSnapshot(order).lines.find((snapshot: any) => snapshot.id === line.id)?.schedules
        // TRACE-002: a serial item is picked by naming each serial, once across open picks.
        if (isSerial(item)) return stockSerials(c.s, item, l.serials, q, location.id).map(lot => {
          const held = c.s.shipments.find(x => ['picked', 'packed'].includes(x.status) && x.lines.some((pl: any) => pl.lotId === lot.id))
          if (held || picking.has(lot.id)) fail('SERIAL_PICKED', `Serial ${lot.code} is already picked${held ? ` on ${held.reference}` : ''}.`, { serial: lot.code })
          picking.add(lot.id); assertLotNotHeld(c.s, lot.id, 'picked'); pickLots(c, order, item.id, location.id, SCALE, lot.id)
          return { lineId: line.id, itemId: item.id, unitPrice: line.unitPrice, promisedSchedules, locationId: location.id, lotId: lot.id, serial: lot.code, quantity: format(SCALE) }
        })
        if (l.lotId) assertLotNotHeld(c.s, get(c.s, 'lots', l.lotId, 'lot').id, 'picked')
        return pickLots(c, order, item.id, location.id, q, l.lotId ? get(c.s, 'lots', l.lotId, 'lot').id : '').map(x => ({ lineId: line.id, itemId: item.id, unitPrice: line.unitPrice, promisedSchedules, locationId: location.id, lotId: x.lotId, quantity: format(x.quantity) }))
      })
      return row(c, 'shipments', { reference: nextReference(c.s.shipments, 'SH'), orderId: order.id, lines, commercialTerms: { currency: order.currency ?? 'USD', usdRate: order.usdRate ?? '1', rateDate: order.rateDate ?? null, rateReference: order.rateReference ?? '', allocationPolicy: 'cumulative exact products; source-negating corrections', billingAddress: order.billingAddress ?? '', shippingAddress: order.shippingAddress ?? '', customerReference: order.customerReference, promiseDate: order.promiseDate, commercialRevision: order.commercialRevision ?? 1, orderVersion: order.version, recordedAt: c.now }, status: 'picked', packages: 0, weightKg: '0', carrier: '', tracking: '' })
    }
    case 'shipment.unpick': {
      allow(c, ['manager', 'warehouse'])
      const shipment = get(c.s, 'shipments', p.shipmentId, 'shipment'); fresh(shipment, p.version)
      if (!['picked', 'packed'].includes(shipment.status)) fail('STATE', 'Only an unshipped pick can be undone.')
      return bump(shipment, { status: 'cancelled', unpickedBy: c.actor.id, unpickedAt: c.now, unpickReason: text(p.reason, 'unpick reason', 400) })
    }
    case 'shipment.pack': {
      allow(c, ['manager', 'warehouse'])
      const shipment = get(c.s, 'shipments', p.shipmentId, 'shipment'); fresh(shipment, p.version)
      if (shipment.status !== 'picked') fail('STATE', 'Only a picked shipment can be packed.')
      if (!Number.isSafeInteger(p.packages) || p.packages < 1 || p.packages > 999) fail('INPUT', 'Packages must be between 1 and 999.')
      return bump(shipment, { status: 'packed', packages: p.packages, weightKg: format(decimal(p.weightKg ?? '0', 'weight')) })
    }
    case 'shipment.ship': {
      allow(c, ['manager', 'warehouse'])
      const shipment = get(c.s, 'shipments', p.shipmentId, 'shipment'); fresh(shipment, p.version)
      if (shipment.status !== 'packed') fail('STATE', 'Pack the shipment before shipping it.')
      const order = get(c.s, 'salesOrders', shipment.orderId, 'order')
      for (const l of shipment.lines) {
        const q = decimal(l.quantity), line = lineOf(order, l.lineId)
        assertLotNotHeld(c.s, l.lotId, `shipped on ${shipment.reference}`)
        const shelf = dated(c.s, l.itemId, order.customerId) ? shipBlock(c.s, l.lotId, c.now.slice(0, 10), order.customerId) : ''
        if (shelf) fail('FEFO_INELIGIBLE', `${shipment.reference} cannot ship lot ${c.s.lots.find(lot => lot.id === l.lotId)?.code ?? 'unlotted'}: ${shelf}. Undo the pick and pick an eligible lot.`, { lotId: l.lotId })
        consume(c, order.id, l.lineId, l.locationId, q)
        const movements = withdraw(c, { itemId: l.itemId, locationId: l.locationId, status: 'available', lotId: l.lotId, quantity: -q, kind: 'shipment', documentKind: 'shipments', documentId: shipment.id, reason: `Shipped on ${order.reference}` })
        l.certificates = movements.map(m => ({ movementId: m.id, itemId: m.itemId, lotId: m.lotId, lot: c.s.lots.find(lot => lot.id === m.lotId)?.code ?? '', sku: get(c.s, 'items', m.itemId).sku, quantity: format(-m.quantity), documents: structuredClone(approvedCertificates(c.s, m.itemId, m.lotId, c.now.slice(0, 10), order.customerId)), ...(lotDeviations(c.s, m.lotId).length ? { deviations: lotDeviations(c.s, m.lotId) } : {}) }))
        l.movementIds = movements.map(movement => movement.id)
        l.deliveryMovements = movements.map(movement => ({ movementId: movement.id, schedules: removeDeliveries(order, line, -movement.quantity) }))
        l.deliveries = l.deliveryMovements.flatMap((delivery: any) => delivery.schedules)
        line.shipped = format(decimal(line.shipped) + q)
      }
      refreshPromise(order)
      order.status = order.lines.every((l: any) => open(l) === 0n) ? 'shipped' : 'part shipped'
      bump(order, {})
      return bump(shipment, { status: 'shipped', carrier: text(p.carrier, 'carrier', 120), tracking: optionalText(p.tracking, 'tracking', 120), shippedAt: c.now, shippedBy: c.actor.id })
    }
  }
}
