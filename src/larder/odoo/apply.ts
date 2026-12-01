// Apply the reviewed move-in plan to the in-memory state.
import { saveItem } from '../catalogue'
import { decimal, format, times } from '../decimal'
import { move } from '../stock'
import { activeBom } from '../bom'
import { validateBomGraph } from '../bom-explosion'
import { bump, newId, nextReference, row, type Context, type Row } from '../model'
import type { ImportPlan } from './map'

export function applyPlan(c: Context, batch: Row, plan: ImportPlan) {
  const importId = batch.id
  const katana = batch.kit === 'katana', origin = katana ? 'Katana' : 'Odoo'
  const identity = katana ? { sourceSystem: 'katana' } : {}
  const fromKit = (r: Row, id: string) => r.sourceId === id && (r.sourceSystem === 'katana') === katana
  // Non-USD amounts keep their source currency, original amount and the recorded rate to USD.
  const src = plan.currency.code === 'USD' ? {} : { sourceCurrency: plan.currency.code, conversionRate: plan.currency.rateToUsd }
  const party = (id: string) => c.s.parties.find(p => fromKit(p, id))!.id
  const item = (id: string) => c.s.items.find(i => fromKit(i, id))!
  const location = (id: string) => c.s.locations.find(l => fromKit(l, id))!.id
  for (const p of plan.parties) row(c, 'parties', { name: p.name, kind: p.kind, email: p.email, abn: p.abn, terms: '', sourceId: p.sourceId, importId, ...identity })
  for (const i of plan.items) Object.assign(saveItem(c, { sku: i.sku, name: i.name, category: i.category, kind: i.kind, baseUnit: i.baseUnit, template: i.template, attributes: i.attributes, conversions: i.conversions, standardCost: i.standardCost, salePrice: i.salePrice, sourceId: i.sourceId }, importId), identity, plan.currency.code === 'USD' ? {} : { sourceCurrency: plan.currency.code, sourceStandardCost: i.source!.standardCost, sourceSalePrice: i.source!.salePrice, conversionRate: plan.currency.rateToUsd })
  for (const l of plan.locations) row(c, 'locations', { name: l.name, note: '', archived: false, sourceId: l.sourceId, importId, ...identity })
  for (const b of plan.boms) {
    const made = item(b.itemSource), previous = activeBom(c.s, made.id)
    if (previous) bump(previous, { status: 'superseded' })
    row(c, 'boms', { itemId: made.id, revision: Math.max(0, ...c.s.boms.filter(x => x.itemId === made.id).map(x => x.revision)) + 1, components: b.components.map(x => ({ itemId: item(x.itemSource).id, quantity: x.quantity, note: x.note ?? '' })), routing: b.routing.map((r, i) => ({ sequence: i + 1, ...r })), note: `Moved in from ${origin}`, status: 'active', sourceId: b.sourceId, importId, ...identity })
  }
  validateBomGraph(c.s, c.now.slice(0, 10))
  const stockFile = batch.files.find((f: any) => f.model === (katana ? 'batches' : 'stock.quant'))
  // Katana originals are retained by the batch and import journal. The opening
  // refers to the evidence digest without duplicating a whole location export.
  const evidence = katana && stockFile ? { name: stockFile.name, sha256: stockFile.sha256, size: stockFile.size } : stockFile
  for (const o of plan.openings) {
    const opening = row(c, 'openings', { reference: nextReference(c.s.openings, 'OS'), locationId: location(o.locationSource), countedOn: batch.opening.countedOn, valuationBasis: batch.opening.valuationBasis, countedBy: batch.opening.countedBy, evidence, lines: [], importId })
    for (const l of o.lines) {
      const it = item(l.itemSource)
      const earlier = katana ? c.s.lots.find(lot => lot.itemId === it.id && lot.code === l.lot && lot.sourceSystem === 'katana') : undefined
      const lot = l.lot ? earlier ?? row(c, 'lots', { itemId: it.id, code: l.lot, supplierId: null, source: 'opening', documentId: opening.id, status: 'released', importId, ...identity, ...(l.katana?.dates ? { dates: l.katana.dates } : {}) }) : null
      move(c, { itemId: it.id, locationId: opening.locationId, status: 'available', lotId: lot?.id, quantity: decimal(l.quantity), unitCost: decimal(l.unitCost), kind: 'opening', documentKind: 'openings', documentId: opening.id, reason: `Opening count ${batch.opening.countedOn} moved in from ${origin}`, importId })
      const sourceStock = l.katana ? { sourceId: l.katana.sourceId, sourceStockValue: l.katana.sourceStockValue } : {}
      opening.lines.push({ itemId: it.id, quantity: l.quantity, unitCost: l.unitCost, lotId: lot?.id ?? '', ...sourceStock, ...(katana || plan.currency.code !== 'USD' ? { sourceUnitCost: l.sourceUnitCost, ...src } : {}) })
    }
  }
  for (const o of plan.salesOrders) row(c, 'salesOrders', {
    reference: nextReference(c.s.salesOrders, 'SO'), customerId: party(o.partySource), customerReference: o.partyReference, promiseDate: o.date, note: `Moved in from ${origin} ${o.reference}`,
    lines: o.lines.map(l => ({ id: newId(), itemId: item(l.itemSource).id, quantity: l.quantity, unitPrice: l.unitPrice, shipped: '0', returned: '0', cancelled: '0', ...(katana ? { katanaOrdered: l.ordered, katanaDelivered: l.done } : { odooOrdered: l.ordered, odooDelivered: l.done }), ...(src.sourceCurrency ? { sourceUnitPrice: l.sourceUnitPrice, ...src } : {}) })),
    status: o.status, preparedBy: c.actor.id, ...(o.status === 'confirmed' ? { confirmedBy: c.actor.id, confirmedAt: c.now } : {}), sourceId: o.sourceId, sourceReference: o.reference, importId, ...identity, ...(o.katanaStatus ? { sourceStatus: o.katanaStatus } : {}),
  })
  for (const o of plan.purchaseOrders) {
    const lines = o.lines.map(l => ({ id: newId(), itemId: item(l.itemSource).id, quantity: l.quantity, unitPrice: l.unitPrice, received: '0', rejected: '0', odooOrdered: l.ordered, odooReceived: l.done, ...(src.sourceCurrency ? { sourceUnitPrice: l.sourceUnitPrice, ...src } : {}) }))
    const po = row(c, 'purchaseOrders', {
      reference: nextReference(c.s.purchaseOrders, 'PO'), supplierId: party(o.partySource), lines, expectedDate: o.date, requiredBy: '', reason: `Moved in from Odoo ${o.reference}`, currency: 'USD', ...src,
      exposure: format(lines.reduce((n, l) => n + times(decimal(l.quantity), decimal(l.unitPrice)), 0n)), status: o.status, preparedBy: c.actor.id, history: [], supplierReference: o.partyReference, confirmedDate: '', sourceId: o.sourceId, sourceReference: o.reference, importId,
    })
    if (o.status === 'approved') {
      const approval = row(c, 'approvals', { subjectKind: 'purchaseOrders', subjectId: po.id, subjectVersion: po.version, decision: 'approved', role: c.actor.role, note: `Approved in Odoo (${o.reference}); accepted with the move-in`, importId })
      bump(po, { approvalId: approval.id, approvedBy: c.actor.id })
    }
  }
}
