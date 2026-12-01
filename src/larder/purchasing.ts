import { supplierTerms, quotedLines, validateQuoteLines, purchaseDate, purchaseNextDate } from './supplier-terms'
import { commercialClassification, purchaseTerms } from './commercial-classification'
import { plansFor, receiptInspections } from './quality-holds'
// Purchase orders: draft, approve, supplier confirmation, revised delivery,
// partial receipt with supplier lots, and quarantine decisions.
import { assertLotNotHeld } from './quality'
import { approvedCertificates, requiredTypes } from './certificate-policy'
import { requireCatalogLot } from './catalog-fields'
import { attach } from './attachments'
import { toBase } from './catalogue'
import { SCALE, decimal, format, times } from './decimal'
import { isSerial, newSerials } from './serials'
import { fail } from './problem'
import { allow, approver } from './roles'
import { authorize, gate } from './approval-policy'
import { averageCost, balance, move } from './stock'
import { lotBlock, lotDates } from './lot-dates'
import { damaged, overAllowance, tolerancePercent } from './receiving'
import { materialDates } from './material-dates'
import type { MaterialSource } from './material-demand'
import { deliveryDate } from './sales-schedules'
import { bump, date, fresh, get, list, newId, nextReference, oneOf, optionalText, row, text, type Context, type Row } from './model'

export function draftPurchase(c: Context, p: any, preparedBy?: string): Row {
  const supplier = get(c.s, 'parties', p.supplierId, 'supplier')
  if (supplier.kind === 'customer') fail('INPUT', `${supplier.name} is set up as a customer only.`)
  const expectedDate = date(p.expectedDate, 'expected date')
  const lines = list(p.lines).map((l: any) => {
    const item = get(c.s, 'items', l.itemId, 'item')
    if (item.archived) fail('ARCHIVED', `${item.name} is archived and cannot be bought.`)
    const quantity = toBase(item, l.quantity, l.unit), unitPrice = decimal(l.unitPrice, 'unit price')
    return { id: newId(), itemId: item.id, quantity: format(quantity), unitPrice: format(unitPrice), received: '0', rejected: '0', tolerancePercent: tolerancePercent(l.tolerancePercent), expectedDate: l.expectedDate ? date(l.expectedDate, 'line delivery date') : expectedDate }
  })
  validateQuoteLines(c, supplier.id, lines, p.requiredBy)
  const exposure = lines.reduce((n, l) => n + times(decimal(l.quantity), decimal(l.unitPrice)), 0n)
  return row(c, 'purchaseOrders', {
    reference: nextReference(c.s.purchaseOrders, 'PO'), supplierId: supplier.id, lines, supplierSnapshot: structuredClone({ id: supplier.id, name: supplier.name, terms: supplier.terms }), currency: 'USD', expectedDate: lines.map(l => l.expectedDate).sort()[0],
    requiredBy: p.requiredBy ? date(p.requiredBy, 'required-by date') : '', reason: text(p.reason, 'reason', 1000), exposure: format(exposure),
    billingStatus: 'Not billed', paymentState: 'not connected', status: 'draft', preparedBy: preparedBy ?? c.actor.id, history: [], supplierReference: '', confirmedDate: '',
  })
}

// How a supplier's confirmation reached the buyer when it was not received by Larder's own mail (BUY-007 fills the same field later).
export const confirmationSources = ['phone', 'email', 'portal', 'in person', 'other'] as const

export const status = (po: Row) => po.lines.every((l: any) => decimal(l.quantity) === 0n) ? 'cancelled' : po.lines.every((l: any) => decimal(l.received) >= decimal(l.quantity)) ? 'received' : po.lines.some((l: any) => decimal(l.received) > 0n) ? 'part received' : po.supplierReference ? 'confirmed' : 'approved'

function replyPreview(c: Context, po: Row, line: any, expectedDate: string) {
  const previousDate = purchaseDate(po, line)
  if (expectedDate === previousDate && expectedDate === line.confirmedDate) fail('STATE', 'The supplier has already confirmed this delivery date.')
  const asOf = c.now.slice(0, 10)
  const revised = { ...po, lines: po.lines.map((l: any) => l.id === line.id ? { ...l, expectedDate } : l) }
  const salesOrders = new Set(c.s.salesOrders.map(order => order.id))
  const project = (purchaseOrders: Row[]) => {
    const plan = materialDates({ ...c.s, purchaseOrders }, asOf)
    const promises = new Map<string, { orderId: string; reference: string; lineId: string; itemId: string; promiseDate: string; requiredBy: string; shortage: bigint; sources: MaterialSource[] }>()
    for (const r of plan.requirements) {
      // A dependent BOM requirement can also come from a forecast or work order.
      if (!salesOrders.has(r.documentId) || (r.kind !== 'sales' && r.kind !== 'dependent')) continue
      const promiseDate = r.path[0]?.timing?.receiptOn ?? r.requiredBy
      const key = JSON.stringify([r.documentId, r.lineId, r.kind, r.itemId, promiseDate, r.requiredBy])
      const existing = promises.get(key)
      if (existing) {
        existing.shortage += decimal(r.shortage)
        existing.sources.push(...r.sources)
      } else {
        promises.set(key, { orderId: r.documentId, reference: r.reference, lineId: r.lineId, itemId: r.itemId, promiseDate, requiredBy: r.requiredBy, shortage: decimal(r.shortage), sources: [...r.sources] })
      }
    }
    return promises
  }
  const current = project(c.s.purchaseOrders)
  const proposed = project(c.s.purchaseOrders.map(p => p.id === po.id ? revised : p))
  const lastSupplyOn = (sources: MaterialSource[] = []) => sources.map(source => source.date).sort().at(-1) ?? null
  const impact = [...new Set([...current.keys(), ...proposed.keys()])].flatMap(key => {
    const before = current.get(key), after = proposed.get(key)
    const beforeShort = before?.shortage ?? 0n, afterShort = after?.shortage ?? 0n
    if (beforeShort === afterShort && JSON.stringify(before?.sources ?? []) === JSON.stringify(after?.sources ?? [])) return []
    const { shortage, sources, ...promise } = (after ?? before)!
    return [{ ...promise, beforeShort: format(beforeShort), afterShort: format(afterShort),
      beforeLastSupplyOn: lastSupplyOn(before?.sources), afterLastSupplyOn: lastSupplyOn(after?.sources) }]
  })
  return { poVersion: po.version, previousDate, asOf, impact }
}

function supplierReply(c: Context, type: string, p: any): Row {
  if (type === 'po.reply.preview') {
    const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order'); fresh(po, p.version)
    const line = replyLine(po, p.lineId)
    const expectedDate = deliveryDate(p.expectedDate)
    const source = oneOf(p.source, confirmationSources, 'source')
    const reference = text(p.reference, 'supplier reply reference', 120)
    const message = text(p.message, 'quoted supplier reply', 4000)
    const preview = replyPreview(c, po, line, expectedDate)
    const evidence = p.evidence ? attach(c, p.evidence) : null
    for (const prior of c.s.supplierReplies.filter(r => r.poId === po.id && r.lineId === line.id && r.status === 'preview')) bump(prior, { status: 'superseded' })
    return row(c, 'supplierReplies', { poId: po.id, lineId: line.id, itemId: line.itemId, expectedDate, source, reference, message, evidence, ...preview, stateVersion: c.s.version + 1, status: 'preview' })
  }

  const review = get(c.s, 'supplierReplies', p.reviewId, 'supplier reply review'); fresh(review, p.version)
  if (review.status !== 'preview') fail('STATE', 'This supplier reply review has already been decided or replaced.')
  const po = get(c.s, 'purchaseOrders', review.poId, 'purchase order')
  if (type === 'po.reply.approve' && (review.refreshRequired || review.stateVersion !== c.s.version || review.asOf !== c.now.slice(0, 10) || review.poVersion !== po.version)) {
    fail('STALE', 'Planning inputs changed. Refresh and review the supplier reply before approval.')
  }
  const line = replyLine(po, review.lineId)
  const preview = replyPreview(c, po, line, review.expectedDate)
  if (type === 'po.reply.refresh') {
    delete review.refreshRequired
    return bump(review, { ...preview, stateVersion: c.s.version + 1 })
  }
  if (preview.previousDate !== review.previousDate || JSON.stringify(preview.impact) !== JSON.stringify(review.impact)) fail('STALE', 'Planning inputs changed. Refresh and review the supplier reply before approval.')

  const schedulesBefore = structuredClone(po.lines)
  // Preserve the delivery of older lines that still inherit the order header date.
  for (const l of po.lines) l.expectedDate ??= po.expectedDate
  const { expectedDate, source, reference } = review
  Object.assign(line, { expectedDate, confirmedDate: expectedDate, confirmation: { date: expectedDate, source, reference, by: c.actor.id, at: c.now } })
  po.history.push({ at: c.now, by: c.actor.id, change: 'supplier reply approved', from: review.previousDate, to: expectedDate, source, note: reference, line: line.id, replyId: review.id, schedulesBefore, schedulesAfter: structuredClone(po.lines) })
  po.supplierReference ||= reference
  bump(po, { confirmedDate: expectedDate, expectedDate: purchaseNextDate(po), status: status(po) })
  return bump(review, { status: 'approved', approvedBy: c.actor.id, approvedRole: c.actor.role, approvedAt: c.now, approvedCommandId: c.commandId, appliedPoVersion: po.version })
}

function replyLine(po: Row, lineId: unknown) {
  if (!['approved', 'confirmed', 'part received'].includes(po.status)) fail('STATE', 'Attach supplier replies to open, approved purchase orders.')
  return deliveryTargets(po, text(lineId, 'purchase order line', 100))[0]
}

export function purchasing(c: Context, type: string, p: any): Row | undefined {
  const prepared = (po: Row) => {
    po.classification = commercialClassification(c, po, 'prepared', ['money', 'commitment'], purchaseTerms(po))
    return po
  }
  if (/^po\.(bill|claim|landed)\./.test(type)) return purchaseAccounting(c, type, p)
  switch (type) {
    case 'po.reply.preview':
    case 'po.reply.refresh':
    case 'po.reply.approve':
      return supplierReply(c, type, p)
    case 'supplier.terms': return supplierTerms(c, p)
    case 'po.selectQuote':
      allow(c, ['manager', 'buyer', 'agent'])
      return prepared(draftPurchase(c, quotedLines(c, p)))
    case 'po.draft':
      allow(c, ['manager', 'buyer', 'agent'])
      return prepared(draftPurchase(c, p))
    case 'po.approve': {
      authorize(c, ['manager', 'buyer'], 'spend')
      const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order'); fresh(po, p.version)
      if (po.status !== 'draft') fail('STATE', 'Only a draft purchase order can be approved.')
      for (const l of po.lines) if (l.supplierQuote) {
        const ref = get(c.s, 'partyItems', l.supplierQuote.partyItemId, 'supplier terms')
        if (ref.version !== l.supplierQuote.version) fail('STALE', 'Supplier terms changed. Select the quote again before approval.')
      }
      const terms = purchaseTerms(po)
      // The existing digest already binds the subject version and normalized
      // terms. Keep its format so in-flight signatures retain their policy.
      const signed = gate(c, { category: 'spend', subjectKind: 'purchaseOrders', subject: po, measure: () => decimal(po.exposure), permitted: ['manager', 'buyer'], preparedBy: po.preparedBy, p })
      if (signed && 'pending' in signed) {
        signed.pending.classification = commercialClassification(c, po, 'pending', ['money', 'commitment'], terms)
        return signed.pending
      }
      const classification = commercialClassification(c, po, 'applied', ['money', 'commitment'], terms)
      const approval = row(c, 'approvals', { subjectKind: 'purchaseOrders', subjectId: po.id, subjectVersion: po.version, decision: 'approved', role: c.actor.role, note: optionalText(p.note, 'note', 400), terms: structuredClone({ supplierId: po.supplierId, lines: po.lines, expectedDate: po.expectedDate, exposure: po.exposure, currency: po.currency, supplier: po.supplierSnapshot }), ...(signed ? { signatureIds: signed.signatureIds, override: signed.override } : {}) })
      approval.classification = classification
      signed?.consume(approval.id)
      return bump(po, { status: 'approved', approvalId: approval.id, approvedBy: c.actor.id, classification })
    }
    case 'po.amend': {
      allow(c, ['manager', 'buyer', 'agent'])
      const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order'); fresh(po, p.version)
      if (po.status !== 'draft') fail('STATE', 'Only a draft purchase order can be amended; revise an approved order\'s delivery instead.')
      const changes = list(p.lines, 'lines', 200).map((x: any) => ({ line: po.lines.find((l: any) => l.id === x.lineId) ?? fail('NOT_FOUND', 'That purchase order line was not found.', { lineId: x.lineId }), x }))
      const note = text(p.reason, 'reason', 400)
      for (const { line, x } of changes) {
        if (line.supplierQuote) fail('QUOTE_LINE', 'This line was priced from supplier terms. Select the quote again instead of amending it.')
        if (x.quantity !== undefined) line.quantity = format(toBase(get(c.s, 'items', line.itemId, 'item'), x.quantity, x.unit))
        if (x.unitPrice !== undefined) line.unitPrice = format(decimal(x.unitPrice, 'unit price'))
      }
      po.history.push({ at: c.now, by: c.actor.id, change: 'draft amended', note })
      return prepared(bump(po, { exposure: format(po.lines.reduce((n: bigint, l: any) => n + times(decimal(l.quantity), decimal(l.unitPrice)), 0n)) }))
    }
    case 'po.confirm': {
      allow(c, ['manager', 'buyer'])
      const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order'); fresh(po, p.version)
      if (!['approved', 'confirmed', 'part received'].includes(po.status)) fail('STATE', 'Record supplier confirmation on an open approved purchase order.')
      const confirmedDate = date(p.confirmedDate, 'confirmed delivery date'), source = oneOf(p.source, confirmationSources, 'source'), reference = text(p.supplierReference, 'supplier reference', 120)
      const targets = deliveryTargets(po, p.lineId)
      const schedulesBefore = structuredClone(po.lines)
      // BUY-009: the line keeps what we asked for (requestedDate, set by an approved supply change) apart from what the supplier confirmed.
      for (const l of targets) { l.expectedDate = confirmedDate; l.confirmedDate = confirmedDate; l.confirmation = { date: confirmedDate, source, reference, by: c.actor.id, at: c.now } }
      const nextDate = purchaseNextDate(po)
      const evidence = p.evidence ? attach(c, p.evidence) : null
      po.history.push({ at: c.now, by: c.actor.id, change: 'supplier confirmed', from: po.expectedDate, to: confirmedDate, source, note: reference, evidence, schedulesBefore, schedulesAfter: structuredClone(po.lines) })
      return bump(po, { supplierReference: reference, confirmedDate, expectedDate: nextDate, status: po.status === 'part received' ? po.status : 'confirmed' })
    }
    case 'po.revise': {
      allow(c, ['manager', 'buyer'])
      const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order'); fresh(po, p.version)
      if (!['approved', 'confirmed', 'part received'].includes(po.status)) fail('STATE', 'Only an open approved purchase order can have its delivery revised.')
      const expectedDate = date(p.expectedDate, 'expected date')
      const targets = deliveryTargets(po, p.lineId), schedulesBefore = structuredClone(po.lines)
      for (const l of targets) l.expectedDate = expectedDate
      po.history.push({ at: c.now, by: c.actor.id, change: 'delivery revised', from: po.expectedDate, to: expectedDate, note: text(p.note, 'reason', 400), schedulesBefore, schedulesAfter: structuredClone(po.lines) })
      return bump(po, { expectedDate: purchaseNextDate(po) })
    }
    case 'receipt.create': {
      allow(c, ['manager', 'warehouse'])
      const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order')
      if (!['approved', 'confirmed', 'part received'].includes(po.status)) fail('STATE', 'Receive only against an approved purchase order.')
      const documents = p.documents === undefined ? [] : list(p.documents, 'documents', 10).map((d: any) => attach(c, d))
      const receipt = row(c, 'receipts', { reference: nextReference(c.s.receipts, 'GR'), poId: po.id, supplierReference: text(p.supplierReference, 'delivery reference', 120), documents, lines: [], status: 'received' })
      for (const l of list(p.lines)) {
        const line = po.lines.find((x: any) => x.id === l.lineId) ?? fail('NOT_FOUND', 'That purchase order line was not found.')
        const item = get(c.s, 'items', line.itemId, 'item'), location = get(c.s, 'locations', l.locationId, 'location'), q = toBase(item, l.quantity, l.unit)
        const outstanding = decimal(line.quantity) - decimal(line.received)
        if (q > overAllowance(line)) fail('OVER_RECEIPT', `Only ${format(outstanding)} ${item.baseUnit} of ${item.name} is still expected on ${po.reference}${decimal(line.tolerancePercent ?? '0') > 0n ? `, plus its ${line.tolerancePercent}% tolerance` : ''}.`, { lineId: line.id })
        let inspection = oneOf(l.inspection ?? 'accept', ['accept', 'quarantine'] as const, 'inspection')
        requireCatalogLot(item, l.lot)
        // TRACE-002: a serial item arrives as one named serial (a one-unit lot) per unit.
        const serials = isSerial(item) ? newSerials(c.s, item, l.serials, q) : []
        if (requiredTypes(c.s, item.id).length) {
          if (!serials.length) text(l.lot, 'lot required for controlled certificates', 80)
          inspection = 'quarantine'
        }
        const code = optionalText(l.lot, 'supplier lot', 80), dates = lotDates(l.dates, serials[0] ?? code, c.now.slice(0, 10)), damage = damaged(l.damage, q)
        if (serials.length && damage) fail('INPUT', 'Receive damaged serial units on their own line, held in quarantine.', { field: 'damage' })
        // Damaged units arrive in quarantine under their own lot, so they can never be allocated or issued as accepted stock.
        const parts = serials.length ? serials.map(serial => ({ quantity: SCALE, inspection, damage: null, serial })) : [{ quantity: q - (damage?.quantity ?? 0n), inspection, damage: null, serial: '' }, ...(damage ? [{ quantity: damage.quantity, inspection: 'quarantine' as const, damage, serial: '' }] : [])]
        for (const part of parts) {
          if (part.quantity <= 0n) continue
          const partCode = part.serial || (part.damage && code ? `${code}-DAMAGED` : code)
          const lot = partCode ? row(c, 'lots', { itemId: item.id, code: partCode, ...(part.serial ? { serial: true, supplierLot: code } : {}), supplierId: po.supplierId, source: 'receipt', documentId: receipt.id, status: part.inspection === 'quarantine' ? 'quarantined' : 'released', ...dates }) : null
          const movement = move(c, { itemId: item.id, locationId: location.id, status: part.inspection === 'quarantine' ? 'quarantine' : 'available', lotId: lot?.id, quantity: part.quantity, unitCost: decimal(line.unitPrice), kind: 'receipt', documentKind: 'receipts', documentId: receipt.id, reason: part.damage ? `Received damaged on ${po.reference}: ${part.damage.reason}` : part.serial ? `Received serial ${part.serial} on ${po.reference}` : `Received on ${po.reference}` })
          receipt.lines.push({ lineId: line.id, itemId: item.id, locationId: location.id, quantity: format(part.quantity), lotId: lot?.id ?? '', ...(part.serial ? { serial: part.serial } : {}), inspection: part.inspection, ...(part.damage ? { damageReason: part.damage.reason } : {}), movementId: movement.id, expectedDate: purchaseDate(po, line), approvedDate: c.s.approvals.find(a => a.id === po.approvalId)?.terms?.lines.find((l: any) => l.id === line.id)?.expectedDate ?? po.expectedDate })
        }
        line.received = format(decimal(line.received) + q)
      }
      bump(po, { status: status(po), expectedDate: purchaseNextDate(po) })
      return receipt
    }
    case 'quarantine.decide': {
      if (p.decision === 'release' && c.s.lots.some(l => l.id === p.lotId && l.coProduct)) fail('BATCH_RELEASE', 'Use the batch output release with current inspection evidence.')
      if (c.s.subcontractOrders.some(o => o.vendorLocationId === p.locationId && o.issued.some((i: any) => i.lotId === p.lotId))) fail('SUBCONTRACT_CUSTODY', 'Use the service order to receive work or return unused material.')
      if (p.decision === 'release' && c.s.lots.some(l => l.id === p.lotId && l.source === 'subcontract')) {
        for (const plan of plansFor(c.s, 'receipt', p.itemId, null).filter(p => p.required)) if (!c.s.inspections.filter(i => i.planId === plan.id && i.subjectId === p.lotId).at(-1)?.passed) fail('RETEST', 'Record a passing subcontract receipt inspection first.')
      }
      if (p.decision === 'release' && c.s.reworkOrders.some(w => w.status !== 'released' && w.outputLots?.some((x: any) => x.lotId === p.lotId))) fail('REWORK_RELEASE', 'Use the repair/unbuild order release with approved evidence.')
      allow(c, ['manager', 'warehouse'])
      if (c.actor.role === 'agent') fail('FORBIDDEN', 'Agents cannot release stock.')
      const item = get(c.s, 'items', p.itemId, 'item'), location = get(c.s, 'locations', p.locationId, 'location')
      const lotId = p.lotId ? get(c.s, 'lots', p.lotId, 'lot').id : ''
      const q = toBase(item, p.quantity, p.unit), decision = oneOf(p.decision, ['release', 'reject'] as const, 'decision')
      if (balance(c.s, item.id, location.id, 'quarantine', lotId) < q) fail('INSUFFICIENT_STOCK', `Only ${format(balance(c.s, item.id, location.id, 'quarantine', lotId))} ${item.baseUnit} is in quarantine there.`)
      if (decision === 'release') approvedCertificates(c.s, item.id, lotId, c.now.slice(0, 10))
      if (decision === 'release') assertLotNotHeld(c.s, lotId, 'released from quarantine')
      const lot = lotId ? get(c.s, 'lots', lotId) : undefined
      let recoveryEvidence: Record<string, unknown> | undefined
      if (decision === 'release' && lot?.source === 'nesting') {
        if (lot.itemId !== item.id) fail('INPUT', 'Release the recovered lot against its own item.')
        if (lotBlock(lot, c.now.slice(0, 10))) fail('LOT_BLOCKED', 'The recovered lot needs an authorized date disposition before release.')
        const inspections = receiptInspections(c.s, lot)
        if (!p.evidence) fail('EVIDENCE', 'Attach the recovered lot release record.')
        recoveryEvidence = { evidence: attach(c, p.evidence), inspections, certificates: approvedCertificates(c.s, item.id, lotId, c.now.slice(0, 10)) }
      }
      // GOV-002 thresholds on the value: a release makes it available (quality), a rejection writes it off (inventory adjustment).
      const signed = gate(c, { category: decision === 'release' ? 'quality' : 'inventoryAdjustment', subjectKind: lotId ? 'lots' : 'items', subject: lotId ? get(c.s, 'lots', lotId) : item, measure: () => times(q, averageCost(c.s, item.id)), permitted: ['manager', 'warehouse'], terms: { decision, itemId: item.id, locationId: location.id, lotId, quantity: format(q) }, p })
      if (signed && 'pending' in signed) return signed.pending
      const approval = row(c, 'approvals', { subjectKind: 'lots', subjectId: lotId || item.id, subjectVersion: lot?.version ?? 0, decision: decision === 'release' ? 'released' : 'rejected', role: c.actor.role, note: text(p.reason, 'reason', 400), quantity: format(q), locationId: location.id, ...(recoveryEvidence ?? {}), ...(signed ? { signatureIds: signed.signatureIds, override: signed.override } : {}) })
      signed?.consume(approval.id)
      const out = move(c, { itemId: item.id, locationId: location.id, status: 'quarantine', lotId, quantity: -q, kind: decision === 'release' ? 'release' : 'reject', documentKind: 'approvals', documentId: approval.id, reason: approval.note })
      if (decision === 'release') move(c, { itemId: item.id, locationId: location.id, status: 'available', lotId, quantity: q, unitCost: out.unitCost, kind: 'release', documentKind: 'approvals', documentId: approval.id, reason: approval.note })
      if (lotId && balance(c.s, item.id, location.id, 'quarantine', lotId) === 0n) {
        const lot = get(c.s, 'lots', lotId)
        bump(lot, { status: decision === 'release' ? 'released' : 'rejected' })
      }
      return approval
    }
  }
}

function deliveryTargets(po: Row, lineId: unknown): any[] {
  const targets = po.lines.filter((l: any) => (!lineId || l.id === lineId) && decimal(l.received) < decimal(l.quantity))
  if (!targets.length) fail('NOT_FOUND', 'Choose an outstanding delivery line.')
  return targets
}

// Financial records stay on their original PO and travel in the existing archive.
// Decisions below prepare accountant handoffs; they never contact a provider.
function purchaseAccounting(c: Context, type: string, p: any): Row {
  if (c.actor.scope?.costs) fail('FORBIDDEN', 'This door requires unrestricted cost access.')
  const po = get(c.s, 'purchaseOrders', p.poId, 'purchase order')
  fresh(po, p.version)
  const reason = text(p.reason, 'reason', 400)
  const stamp = () => ({ id: newId(), at: c.now, by: c.actor.id, reason })
  const bills = po.bills ??= [], claims = po.supplierClaims ??= [], charges = po.landedCharges ??= []
  const bill = () => bills.find((b: any) => b.id === p.billId) ?? fail('NOT_FOUND', 'Choose a bill on this purchase order.')
  const claim = () => claims.find((r: any) => r.id === p.claimId) ?? fail('NOT_FOUND', 'Choose a claim on this purchase order.')
  const saved = () => bump(po, {})
  if (type === 'po.bill.capture') {
    allow(c, ['accounts'])
    if (po.status === 'draft') fail('STATE', 'Approve the purchase order before capturing a bill.')
    const reference = text(p.reference, 'invoice reference', 120)
    if (c.s.purchaseOrders.some(o => o.supplierId === po.supplierId && (o.bills ?? []).some((b: any) => b.reference === reference))) fail('DUPLICATE_BILL', 'That supplier invoice is already captured.')
    const currency = text(p.currency, 'invoice currency', 3)
    if (!/^[A-Z]{3}$/.test(currency)) fail('INPUT', 'Invoice currency needs three uppercase letters.')
    const seen = new Set<string>()
    const lines = list(p.lines).map((x: any) => {
      const line = po.lines.find((l: any) => l.id === x.lineId) ?? fail('NOT_FOUND', 'Choose a purchase order line.')
      if (seen.has(line.id)) fail('INPUT', 'List each purchase order line once.'); seen.add(line.id)
      const quantity = decimal(x.quantity, 'billed quantity', { positive: true }), unitPrice = decimal(x.unitPrice, 'invoice unit price')
      const accepted = c.s.receipts.filter(r => r.poId === po.id).flatMap(r => r.lines).filter((l: any) => l.lineId === line.id && l.inspection === 'accept').reduce((n: bigint, l: any) => n + decimal(l.quantity), 0n)
      const prior = bills.filter((b: any) => b.status === 'ready for handoff').flatMap((b: any) => b.lines).filter((l: any) => l.lineId === line.id).reduce((n: bigint, l: any) => n + decimal(l.quantity), 0n)
      return { lineId: line.id, itemId: line.itemId, quantity: format(quantity), unitPrice: format(unitPrice), acceptedQuantity: format(accepted), priorBilledQuantity: format(prior), quantityVariance: format(quantity + prior - accepted), priceVariance: format(unitPrice - decimal(line.unitPrice)) }
    })
    const freight = decimal(p.freight ?? '0', 'freight'), tax = decimal(p.tax ?? '0', 'tax')
    bills.push({ ...stamp(), reference, currency, lines, freight: format(freight), tax: format(tax), amount: format(lines.reduce((n: bigint, l: any) => n + times(decimal(l.quantity), decimal(l.unitPrice)), freight + tax)), evidence: attach(c, p.evidence), preparedBy: c.actor.id, status: 'captured', paymentState: 'not connected' })
    return saved()
  }
  if (type === 'po.bill.resolve') {
    allow(c, ['accounts'])
    const b = bill(); approver(c, ['accounts'], b.preparedBy)
    if (!['captured', 'resolved'].includes(b.status)) fail('STATE', 'Resolve a captured invoice before approval.')
    // Recompute against current receipts and approved bills at decision time.
    for (const l of b.lines) {
      const accepted = c.s.receipts.filter(r => r.poId === po.id).flatMap(r => r.lines).filter((x: any) => x.lineId === l.lineId && x.inspection === 'accept').reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n)
      const prior = bills.filter((x: any) => x.status === 'ready for handoff').flatMap((x: any) => x.lines).filter((x: any) => x.lineId === l.lineId).reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n)
      l.acceptedQuantity = format(accepted); l.priorBilledQuantity = format(prior); l.quantityVariance = format(decimal(l.quantity) + prior - accepted)
    }
    Object.assign(b, { resolution: { ...stamp(), evidence: attach(c, p.evidence) }, resolutionPoVersion: po.version + 1, status: 'resolved' })
    return saved()
  }
  if (type === 'po.bill.approve') {
    allow(c, [])
    const b = bill()
    if (b.status !== 'resolved') fail('STATE', 'Resolve the exact invoice before owner approval.')
    if (b.resolutionPoVersion !== po.version) fail('STALE', 'Receipt or bill inputs changed after resolution; resolve the invoice again.')
    if (b.currency !== po.currency) fail('CURRENCY', 'Cross-currency bills need the connected ledger and a recorded conversion; no USD handoff is inferred.')
    Object.assign(b, { status: 'ready for handoff', approval: stamp() })
    po.billingStatus = po.lines.every((l: any) => bills.filter((b: any) => b.status === 'ready for handoff').flatMap((b: any) => b.lines).filter((b: any) => b.lineId === l.id).reduce((n: bigint, b: any) => n + decimal(b.quantity), 0n) >= decimal(l.quantity)) ? 'Billed' : 'Partially billed'
    po.paymentState = 'not connected'
    return saved()
  }
  if (type === 'po.claim.open') {
    allow(c, ['warehouse', 'manager'])
    const receipt = get(c.s, 'receipts', p.receiptId, 'receipt')
    if (receipt.poId !== po.id) fail('INPUT', 'The receipt belongs to another purchase order.')
    const source = receipt.lines.find((l: any) => l.movementId === p.movementId) ?? fail('NOT_FOUND', 'Choose an original receipt movement.')
    const lot = get(c.s, 'lots', source.lotId, 'received lot'), item = get(c.s, 'items', source.itemId, 'item')
    requireCatalogLot(item, lot.code)
    const quantity = toBase(item, p.quantity, p.unit), dueDate = date(p.dueDate, 'claim due date')
    if (dueDate < c.now.slice(0, 10)) fail('INPUT', 'Choose a current or future due date.')
    const committed = claims.filter((r: any) => r.movementId === source.movementId).reduce((n: bigint, r: any) => n + decimal(r.quantity), 0n)
    if (quantity + committed > decimal(source.quantity)) fail('CLAIM_QUANTITY', 'Claims cannot exceed the original receipt quantity.')
    const original = c.s.movements.find(m => m.id === source.movementId)!
    claims.push({ ...stamp(), receiptId: receipt.id, movementId: source.movementId, itemId: item.id, lotId: lot.id, locationId: source.locationId, quantity: format(quantity), unitCost: format(original.unitCost), purpose: oneOf(p.purpose, ['rejected', 'excess'] as const, 'return reason'), supplierRma: text(p.supplierRma, 'supplier RMA reference', 120), ownerId: c.actor.id, dueDate, evidence: attach(c, p.evidence), shipments: [], replacements: [], credits: [], status: 'open' })
    return saved()
  }
  if (type === 'po.claim.ship') {
    allow(c, [])
    const r = claim(), quantity = decimal(p.quantity, 'return quantity', { positive: true })
    const sent = r.shipments.reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n)
    if (quantity + sent > decimal(r.quantity)) fail('CLAIM_QUANTITY', 'Return only the unshipped claim quantity.')
    const stockStatus = oneOf(p.stockStatus, ['available', 'quarantine'] as const, 'stock status')
    if (stockStatus === 'available') assertLotNotHeld(c.s, r.lotId, 'returned to the supplier')
    if (r.purpose === 'rejected' && stockStatus !== 'quarantine') fail('STATE', 'Rejected returns ship only from quarantine.')
    const m = move(c, { itemId: r.itemId, lotId: r.lotId, locationId: r.locationId, status: stockStatus, quantity: -quantity, kind: 'supplier-return', documentKind: 'receipts', documentId: r.receiptId, reason: `${r.supplierRma}: ${reason}` })
    r.shipments.push({ ...stamp(), quantity: format(quantity), movementId: m.id, reference: text(p.reference, 'dispatch reference', 120), evidence: attach(c, p.evidence) })
    return saved()
  }
  if (type === 'po.claim.replace' || type === 'po.claim.credit') {
    allow(c, [])
    const r = claim(), quantity = decimal(p.quantity, 'settled quantity', { positive: true })
    const sent = r.shipments.reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n), settled = [...r.replacements, ...r.credits].reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n)
    if (settled + quantity > sent) fail('CLAIM_QUANTITY', 'Replacement and credit together cannot exceed the shipped quantity.')
    const reference = text(p.reference, 'supplier document reference', 120), evidence = attach(c, p.evidence)
    if (type === 'po.claim.replace') {
      const item = get(c.s, 'items', r.itemId)
      const code = text(p.lot, 'replacement lot', 80)
      if (isSerial(item)) newSerials(c.s, item, [code], quantity)
      const lot = row(c, 'lots', { itemId: r.itemId, code, ...(isSerial(item) ? { serial: true } : {}), supplierId: po.supplierId, source: 'receipt', documentId: r.receiptId, status: 'quarantined', replacementFor: r.lotId, claimId: r.id })
      const m = move(c, { itemId: r.itemId, lotId: lot.id, locationId: r.locationId, status: 'quarantine', quantity, unitCost: decimal(r.unitCost), kind: 'supplier-replacement', documentKind: 'receipts', documentId: r.receiptId, reason })
      r.replacements.push({ ...stamp(), quantity: format(quantity), lotId: lot.id, movementId: m.id, reference, evidence })
    } else {
      const b = bills.find((b: any) => b.id === p.billId && b.status === 'ready for handoff') ?? fail('STATE', 'Match the credit to an approved original bill.')
      const lineId = c.s.receipts.find(x => x.id === r.receiptId)!.lines.find((l: any) => l.movementId === r.movementId).lineId
      const billed = b.lines.find((l: any) => l.lineId === lineId) ?? fail('INPUT', 'The bill does not include this receipt line.')
      const credited = claims.filter((x: any) => c.s.receipts.find(y => y.id === x.receiptId)?.lines.some((l: any) => l.movementId === x.movementId && l.lineId === lineId)).flatMap((x: any) => x.credits).filter((x: any) => x.billId === b.id).reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n)
      if (credited + quantity > decimal(billed.quantity)) fail('CREDIT_QUANTITY', 'Credits cannot exceed the original billed quantity.')
      if (c.s.purchaseOrders.some(o => o.supplierId === po.supplierId && (o.supplierClaims ?? []).some((r: any) => r.credits.some((x: any) => x.reference === reference)))) fail('DUPLICATE_CREDIT', 'That supplier credit is already matched.')
      const amount = decimal(p.amount, 'credit amount', { positive: true })
      if (amount !== times(quantity, decimal(r.unitCost))) fail('CREDIT_VARIANCE', 'Resolve a credit price variance in the connected ledger; this handoff matches the original receipt basis exactly.')
      r.credits.push({ ...stamp(), quantity: format(quantity), amount: format(amount), billId: b.id, reference, evidence })
    }
    return saved()
  }
  if (type === 'po.claim.close') {
    allow(c, [])
    const r = claim()
    if (r.status !== 'open') fail('STATE', 'Close an open claim once.')
    const sent = r.shipments.reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n), settled = [...r.replacements, ...r.credits].reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n)
    if (sent !== decimal(r.quantity) || settled !== sent) fail('CLAIM_OPEN', 'Ship and settle every claimed unit before closure.')
    for (const credit of r.credits) if (!c.s.handoffs.some(h => h.lines.some((l: any) => (l.purchasingCorrectionIds ?? []).includes(credit.id) && h.reconciliation?.some((x: any) => x.lineId === l.id && x.state === 'matched')))) fail('CLAIM_OPEN', 'Reconcile every credit with an accountant acknowledgement first.')
    Object.assign(r, { status: 'closed', closure: stamp(), reconciliation: 'accountant acknowledged; not provider verified' })
    return saved()
  }
  if (type === 'po.landed.prepare') {
    allow(c, ['accounts'])
    const policy = oneOf(p.policy, ['quantity', 'value', 'weight'] as const, 'allocation policy'), amount = decimal(p.amount, 'landed charge', { signed: true })
    if (amount === 0n) fail('INPUT', 'A landed charge must be nonzero.')
    if ((amount < 0n || p.correctsId) && !charges.some((x: any) => x.id === p.correctsId && x.status === 'approved')) fail('INPUT', 'A negative correction must name an approved charge.')
    const seen = new Set<string>()
    const sources = list(p.sources).map((x: any) => {
      if (seen.has(x.movementId)) fail('INPUT', 'List each receipt movement once.'); seen.add(x.movementId)
      const m = c.s.movements.find(m => m.id === x.movementId && m.kind === 'receipt' && m.lotId && c.s.receipts.some(r => r.id === m.documentId && r.poId === po.id)) ?? fail('INPUT', 'Choose an exact lotted receipt on this purchase order.')
      const weight = policy === 'quantity' ? m.quantity : policy === 'value' ? times(m.quantity, m.unitCost) : decimal(x.weight, 'allocation weight', { positive: true })
      if (weight <= 0n) fail('INPUT', 'Allocation bases must be positive.')
      const movements = c.s.movements.filter(x => x.lotId === m.lotId)
      // Completed production needs exact downstream value attribution: never guess it from a job-level total.
      const out = movements.filter(x => x.quantity < 0n && !['transfer', 'release'].includes(x.kind))
      if (out.some(x => !['issue', 'shipment'].includes(x.kind) || (x.kind === 'issue' && c.s.workOrders.some(w => w.id === x.documentId && (decimal(w.output) > 0n || w.status === 'closed'))))) fail('LANDED_TRACE', 'This receipt needs downstream production or return cost attribution before allocation.')
      const stock = movements.reduce((n, x) => n + x.quantity, 0n), wip = -out.filter(x => x.kind === 'issue').reduce((n, x) => n + x.quantity, 0n), cogs = -out.filter(x => x.kind === 'shipment').reduce((n, x) => n + x.quantity, 0n)
      if (stock + wip + cogs !== m.quantity) fail('LANDED_TRACE', 'The receipt quantity does not reconcile to stock, open WIP and direct COGS.')
      return { movementId: m.id, itemId: m.itemId, lotId: m.lotId, weight, stock, wip, cogs, quantity: m.quantity }
    })
    const total = sources.reduce((n, x) => n + x.weight, 0n)
    let assigned = 0n, cumulative = 0n
    const lines = sources.map(x => {
      cumulative += x.weight
      const through = amount * cumulative / total, allocation = through - assigned; assigned = through
      const stock = allocation * x.stock / x.quantity, wip = allocation * (x.stock + x.wip) / x.quantity - stock
      return { movementId: x.movementId, itemId: x.itemId, lotId: x.lotId, weight: format(x.weight), quantity: format(x.quantity), amount: format(allocation), stock: format(stock), wip: format(wip), cogs: format(allocation - stock - wip) }
    })
    charges.push({ ...stamp(), kind: oneOf(p.kind, ['freight', 'duty', 'insurance', 'handling'] as const, 'charge kind'), policy, amount: format(amount), reference: text(p.reference, 'charge reference', 120), evidence: attach(c, p.evidence), correctsId: p.correctsId ?? '', lines, stateVersion: c.s.version + 1, status: 'draft' })
    return saved()
  }
  if (type === 'po.landed.approve') {
    allow(c, [])
    const charge = charges.find((x: any) => x.id === p.chargeId) ?? fail('NOT_FOUND', 'Choose a landed charge.')
    if (charge.status !== 'draft') fail('STATE', 'Approve a draft charge once.')
    if (c.s.purchaseOrders.some(o => o.supplierId === po.supplierId && (o.landedCharges ?? []).some((x: any) => x.status === 'approved' && x.reference === charge.reference))) fail('DUPLICATE_CHARGE', 'That supplier charge is already approved.')
    if (charge.stateVersion !== c.s.version) fail('STALE', 'Stock or financial records changed; prepare a fresh allocation.')
    Object.assign(charge, { status: 'approved', approval: stamp() })
    return saved()
  }
  return fail('COMMAND', 'Unknown purchasing accounting command.')
}
