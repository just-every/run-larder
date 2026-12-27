import { saleAllocations, saleTotals } from './sales-money'
import { invoiceStatuses } from './sales-invoicing'
import { salesTaxEvidence } from './sales'
import { custodyBalances, ownershipBalances } from './warehouse-balances'
import { rateReaders } from './scheduling/calendars'
import { supplierPerformance } from './supplier-terms'
// What a signed-in person or agent reads: records, formatted ledger, positions,
// availability, shortages and the exception queue.
import { materialPoolView } from './production-trace'
import { materialCost } from './production-cost'
import { operationLedger } from './operation-ledger'
import { reservedQuantity } from './stock'
import { dispatchTasks } from './operations'
import { lostTimeReport } from './downtime'
import { engineeringAffectedWork } from './engineering'
import { masterSchedule } from './forecast-plan'
import { orderStatuses } from './order-status'
import { blindView } from './count-visibility'
import { availability, orderReservations } from './availability'
import { kitAvailability } from './kits'
import { format } from './decimal'
import { exceptionRows } from './exceptions'
import { alertView } from './scheduled-alerts'
import { followUpView } from './follow-up-state'
import { commandTime } from './clock'
import { shortages } from './planning'
import { cancellationOrderedQuantity, currentSupplyChange } from './supply-changes'
import { positions } from './stock'
import { fefoPlans, lotStatuses } from './lot-dates'
import { pendingHandoffCount } from './handoff'
import { signatureStatus } from './approval-policy'
import { importFileMetadata, isKatanaCatalogue, katanaReview } from './odoo/imports'
import { collections, type Actor, type Row, type State } from './model'
import { mrpeasyReview } from './mrpeasy/items'
import { canReadKatanaImports, isScoped, names, scopeOf } from './scope'
import { canReadSupplierReplies } from './scope-gate'
import { redactCosts, restricted } from './scope-cost'
import { readsWages, wageCarriers, withoutWages } from './wage-view'
import { purchaseOrdersWithHiddenReceipts, reconcile, visibleState } from './scope-view'
import { printDocumentView } from './labels'
import { canAccessOrderMail } from './roles'

export const movementView = (m: State['movements'][number]) => ({ ...m, quantity: format(m.quantity), unitCost: format(m.unitCost) })

// A scoped member reads only what their scope covers (GOV-001): see scope-view.ts.
export function stateView(s: State, actor: Actor, extra: Record<string, unknown>) {
  const scope = scopeOf(actor)
  let out: Record<string, any>
  if (scope.locations === null) {
    out = fullView(s, actor, extra)
    if (!out.blindCounting) out.printDocuments = printDocumentView(s, actor)
  }
  else {
    const visible = visibleState(s, scope)
    const full = fullView(s, actor, extra) as Record<string, any>, seen = fullView(visible.state, actor, extra) as Record<string, any>
    const records = new Set<string>([...collections, 'actor', 'version', 'movements', 'reservations'])
    out = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, records.has(k) || k in extra ? v : reconcile(full[k], v)]))
    if (!seen.blindCounting) out.printDocuments = printDocumentView(s, actor, visible.hidden)
    if (!seen.blindCounting) {
      const restrictedPrints = purchaseOrdersWithHiddenReceipts(s, visible.hidden)
      out.purchaseOrders = seen.purchaseOrders.map((po: Row) => restrictedPrints.has(po.id) ? { ...po, documentRestricted: true } : po)
    }
    // Cancelling hidden entries can leave the same numeric total. These balances
    // still depend on hidden sources, so equality alone cannot authorize them.
    out.ownershipBalances = seen.ownershipBalances.map((r: any) => [...s.movements, ...s.transfers, ...s.custodyLedger].some(source => source.itemId === r.itemId && names(source, visible.hidden)) ? { itemId: r.itemId, restricted: 'restricted (includes other locations)' } : r)
    out.custodyBalances = seen.custodyBalances.map((r: any) => s.custodyLedger.some(source => source.lotId === r.lotId && source.locationId === r.locationId && names(source, visible.hidden)) ? { itemId: r.itemId, restricted: 'restricted (includes other locations)' } : r)
  }
  if (scope.costs) { const { actor: me, version, ...rest } = out; out = { version, actor: me, ...redactCosts(rest) } }
  return out
}

function fullView(s: State, actor: Actor, extra: Record<string, unknown>) {
  const blind = blindView(s, actor, extra)
  if (blind) return blind
  const today = commandTime().slice(0, 10)
  const hiddenImports = new Set(s.imports.filter(b => isScoped(actor) || (b.kit === 'katana' && !canReadKatanaImports(actor))).map(b => b.id))
  const followUpCases = followUpView(s, today).filter(c => c.kind !== 'import' || !hiddenImports.has(c.id))
  const records = Object.fromEntries(collections.map(k => [k, ((k === 'laborRates' || ['costPolicies','jobCharges','costLinks','marginCharges','costValuations','reportSchedules'].includes(k)) && !rateReaders.includes(actor.role)) || (['businessProfiles', 'retentionPolicies', 'integrationGrants', 'auditErasures', 'retentionHolds', 'contactErasures'].includes(k) && actor.role !== 'owner') ? [] : s[k]]))
  // Move-in previews can contain source values that cannot be projected by scope.
  records.imports = s.imports.filter(batch => !hiddenImports.has(batch.id)).map(batch => {
    if (isKatanaCatalogue(batch)) return katanaReview(batch)
    if (batch.kit === 'fishbowl' || (batch.kit === 'katana' && actor.role === 'agent')) return { ...batch, files: importFileMetadata(batch) }
    return mrpeasyReview(batch)
  })
  records.printRuns = []
  records.followUps = s.followUps.filter(f => f.source.kind !== 'import' || !hiddenImports.has(f.source.id))
  if (scopeOf(actor).locations !== null) records.cutovers = []
  records.orderMail = s.orderMail.filter(mail => canAccessOrderMail(actor, mail.kind))
  // Scopes and custom roles are the owner's to read; everyone else sees only who holds which role.
  if (actor.role !== 'owner') { records.varianceAnalyses = []; records.roles = s.roles.map(({ id, version, role }) => ({ id, version, role })); records.customRoles = [] }
  if (!canReadSupplierReplies(actor)) records.supplierReplies = []
  records.approvalSignatures = s.approvalSignatures.map(x => ({ ...x, status: signatureStatus(s, x, new Date().toISOString(), extra.people as { id: string; role: string }[] | undefined) }))
  const purchases = new Map(s.purchaseOrders.map(po => [po.id, po]))
  records.approvals = s.approvals.map(a => {
    const po = purchases.get(a.subjectId)
    if (a.category !== 'supply-change' || a.decision !== 'approved' || !po) return a
    return { ...a, canSend: !a.delivery && Boolean(currentSupplyChange(po, a, today)),
      ...(a.recommendation.kind === 'cancel' ? { revisedOrderedQuantity: cancellationOrderedQuantity(a) } : {}) }
  })
  if (scopeOf(actor).locations !== null) records.salesOrders = s.salesOrders.map(({ quoteReview, quoteReviewHistory, quotePromise, ...order }) => order)
  // An older order can still carry the result of its last reserve command.
  // Read current holds without rewriting history or changing a replayed result.
  records.salesOrders = records.salesOrders.map(order => order.status === 'quote' ? order : { ...order, reservation: orderReservations(s, order) })
  // GOV-001: a rework wage rate, and every figure it follows from, is read only with wage authority (see wage-view.ts).
  records.reworkOrders = s.reworkOrders.map(r => readsWages(actor, r) ? r : withoutWages(r))
  const wages = wageCarriers(s, actor), job = <T>(w: Row, value: T) => wages.jobs.has(w.id) ? redactCosts(value) : value
  records.workOrders = records.workOrders.map(w => job(w, w))
  records.handoffs = records.handoffs.map(h => names(h, wages.movements) ? redactCosts(h) : h)
  const saleSources = saleAllocations(s)
  return {
    version: s.version, actor, ...records, salesMoney: saleTotals(s, saleSources), salesInvoices: invoiceStatuses(s, saleSources), supplierPerformance: supplierPerformance(s),
    salesTax: Object.fromEntries(s.salesOrders.map(order => [order.id, salesTaxEvidence(order, today)])),
    workMaterialPools: Object.fromEntries(s.workOrders.filter(w => w.status === 'released' || (w.outputs ?? []).some((b: any) => !b.allocations)).map(w => [w.id, job(w, materialPoolView(s, w))])),
    workTransferCosts: Object.fromEntries(s.workOrders.map(w => [w.id, wages.jobs.has(w.id) ? restricted : format(materialCost(s, w))])),
    operationLedgers: Object.fromEntries(s.workOrders.filter(w => w.status === 'released' && w.routing?.length).map(w => [w.id, job(w, operationLedger(w, materialCost(s, w), lineId => reservedQuantity(s, w.id, lineId)))])),
    orderStatuses: orderStatuses(s),
    masterSchedule: masterSchedule(s),
    lostTimeReport: lostTimeReport(s),
    dispatch: dispatchTasks(s, actor),
    engineeringImpacts: Object.fromEntries(s.items.filter(i => i.kind === 'make').map(i => [i.id, engineeringAffectedWork(s, i.id).map(w => job(w, w))])),
    movements: s.movements.map(m => wages.movements.has(m.id) ? { ...movementView(m), unitCost: restricted } : movementView(m)),
    reservations: s.reservations.map(r => ({ ...r, quantity: format(r.quantity) })),
    positions: positions(s),
    custodyBalances: custodyBalances(s),
    ownershipBalances: ownershipBalances(s),
    availability: s.items.map(i => availability(s, i.id, today)),
    kitAvailability: kitAvailability(s),
    shortages: shortages(s),
    exceptions: exceptionRows(followUpCases),
    followUpCases,
    ...alertView(s, actor),
    lotStatuses: lotStatuses(s, today),
    fefoPlans: fefoPlans(s, today),
    pendingHandoff: pendingHandoffCount(s),
    ...extra,
  }
}
