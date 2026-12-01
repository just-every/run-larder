// Apply a reviewed move-in plan to the in-memory state.
import { saveItem } from '../catalogue'
import { decimal, format, times } from '../decimal'
import { move } from '../stock'
import { activeBom } from '../bom'
import { validateBomGraph } from '../bom-explosion'
import { katanaStockFile } from '../katana/map'
import { fromSource, type MoveInKit } from '../move-in-source'
import { bump, newId, nextReference, row, type Context, type Row } from '../model'
import type { Plan } from './map'

export function applyPlan(c: Context, batch: Row, plan: Plan) {
  const importId = batch.id
  const kit: MoveInKit = batch.kit ?? 'odoo', katana = kit === 'katana'
  const vendor = katana ? 'Katana' : 'Odoo', identity = katana ? { sourceKit: kit } : {}
  // Non-USD amounts keep their source currency, original amount and the recorded rate to USD.
  const src = plan.currency.code === 'USD' ? {} : { sourceCurrency: plan.currency.code, conversionRate: plan.currency.rateToUsd }
  const party = (id: string) => c.s.parties.find(p => fromSource(p, kit, id))!.id
  const item = (id: string) => c.s.items.find(i => fromSource(i, kit, id))!
  const location = (id: string) => c.s.locations.find(l => fromSource(l, kit, id))!.id
  for (const p of plan.parties) row(c, 'parties', { name: p.name, kind: p.kind, email: p.email, abn: p.abn, terms: '', sourceId: p.sourceId, importId, ...identity })
  for (const i of plan.items) Object.assign(saveItem(c, { sku: i.sku, name: i.name, kind: i.kind, baseUnit: i.baseUnit, template: i.template, attributes: i.attributes, conversions: i.conversions, standardCost: i.standardCost, salePrice: i.salePrice, sourceId: i.sourceId }, importId), identity, plan.currency.code === 'USD' ? {} : { sourceCurrency: plan.currency.code, sourceStandardCost: i.source!.standardCost, sourceSalePrice: i.source!.salePrice, conversionRate: plan.currency.rateToUsd })
  for (const l of plan.locations) row(c, 'locations', { name: l.name, note: '', archived: false, sourceId: l.sourceId, importId, ...identity })
  for (const b of plan.boms) {
    const made = item(b.itemSource), previous = activeBom(c.s, made.id)
    if (previous) bump(previous, { status: 'superseded' })
    row(c, 'boms', { itemId: made.id, revision: Math.max(0, ...c.s.boms.filter(x => x.itemId === made.id).map(x => x.revision)) + 1, components: b.components.map(x => ({ itemId: item(x.itemSource).id, quantity: x.quantity, note: '' })), routing: b.routing.map((r, i) => ({ sequence: i + 1, ...r })), note: `Moved in from ${vendor}`, status: 'active', sourceId: b.sourceId, importId, ...identity })
  }
  validateBomGraph(c.s, c.now.slice(0, 10))
  for (const o of plan.openings) {
    const opening = row(c, 'openings', { reference: nextReference(c.s.openings, 'OS'), locationId: location(o.locationSource), countedOn: batch.opening.countedOn, valuationBasis: batch.opening.valuationBasis, countedBy: batch.opening.countedBy, evidence: batch.files.find((f: any) => f.model === (katana ? katanaStockFile : 'stock.quant')), lines: [], importId, ...identity })
    for (const l of o.lines) {
      const it = item(l.itemSource)
      const stagedLot = katana ? c.s.lots.find(r => r.importId === importId && r.itemId === it.id && r.code === l.lot) : undefined
      const lot = stagedLot ?? (l.lot ? row(c, 'lots', { itemId: it.id, code: l.lot, supplierId: null, source: 'opening', documentId: opening.id, status: 'released', importId, ...identity }) : null)
      move(c, { itemId: it.id, locationId: opening.locationId, status: 'available', lotId: lot?.id, quantity: decimal(l.quantity), unitCost: decimal(l.unitCost), kind: 'opening', documentKind: 'openings', documentId: opening.id, reason: `Opening count ${batch.opening.countedOn} moved in from ${vendor}`, importId })
      opening.lines.push({ itemId: it.id, quantity: l.quantity, unitCost: l.unitCost, lotId: lot?.id ?? '', ...(katana ? { sourceId: l.sourceId } : {}), ...(plan.currency.code === 'USD' ? {} : { sourceUnitCost: l.sourceUnitCost, ...src }) })
    }
  }
  for (const o of plan.salesOrders) row(c, 'salesOrders', {
    reference: nextReference(c.s.salesOrders, 'SO'), customerId: party(o.partySource), customerReference: o.partyReference, promiseDate: o.date, note: `Moved in from ${vendor} ${o.reference}`,
    lines: o.lines.map(l => ({ id: newId(), itemId: item(l.itemSource).id, quantity: l.quantity, unitPrice: l.unitPrice, shipped: '0', returned: '0', cancelled: '0', ...(katana ? { sourceOrdered: l.ordered, sourceDelivered: l.done } : { odooOrdered: l.ordered, odooDelivered: l.done }), ...(src.sourceCurrency ? { sourceUnitPrice: l.sourceUnitPrice, ...src } : {}) })),
    status: o.status, preparedBy: c.actor.id, ...(o.status === 'confirmed' ? { confirmedBy: c.actor.id, confirmedAt: c.now } : {}), sourceId: o.sourceId, sourceReference: o.reference, importId, ...identity,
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
