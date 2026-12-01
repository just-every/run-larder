import { blindSessions } from './count-visibility'
import { get, type Actor, type Row, type State } from './model'
import { fail, forbidden } from './problem'
import { scopeOf } from './scope'
import { refuseHidden, visibleState } from './scope-view'
import { traceGraph, type TraceRow } from './trace-graph'

const materialKinds = new Set(['component consumed', 'issue', 'output', 'rework-source', 'repair-output', 'recovered-component', 'subcontract'])

function downstream(s: State, lotId: string) {
  const graph = traceGraph(s), outgoing = new Map<string, TraceRow[]>()
  for (const link of graph.links) {
    if (link.netQuantity === '0') continue
    // Shipments are endpoints. Shared orders, receipts and suppliers cannot connect lots.
    if (!materialKinds.has(link.kind) && link.kind !== 'shipment' && link.basis !== 'approved nesting offcut recovery') continue
    const edges = outgoing.get(link.from) ?? []
    edges.push(link)
    outgoing.set(link.from, edges)
  }
  const pending = [`lot:${lotId}`], seen = new Set(pending), genealogy: TraceRow[] = [], shipped: TraceRow[] = []
  for (const id of pending) {
    for (const link of outgoing.get(id) ?? []) {
      if (link.kind === 'shipment') {
        shipped.push(link)
        continue
      }
      const { id: edgeId, from, to, documentKind, documentId, reference, movementId, lotId, kind, date,
        quantity, unit, netQuantity, basis, allocationBasis } = link
      genealogy.push({ id: edgeId, from, to, documentKind, documentId, reference, date, quantity, unit, basis,
        ...(movementId ? { movementId } : {}), ...(lotId ? { lotId } : {}), ...(kind ? { kind } : {}),
        ...(netQuantity === undefined ? {} : { netQuantity }), ...(allocationBasis ? { allocationBasis } : {}),
        fromLabel: graph.nodes.get(from)!.label, toLabel: graph.nodes.get(to)!.label })
      if (seen.has(link.to)) continue
      seen.add(link.to)
      pending.push(link.to)
    }
  }
  return {
    lotIds: new Set(pending.flatMap(id => graph.nodes.get(id)?.lotId ?? [])),
    genealogy,
    shipped,
    hasUnlottedOutput: pending.some(id => graph.nodes.get(id)?.kind === 'untracked'),
  }
}

type EvidenceFile = { id: string; name: string; sha256: string }
const citeFile = ({ id, name, sha256 }: EvidenceFile) => ({ id, name, sha256 })
const citeCertificate = (c: Row) => ({
  id: c.id, lotId: c.lotId, reference: c.reference as string, type: c.type as string, status: c.status as string,
  documentVersion: c.documentVersion as string, expiresOn: c.expiresOn as string, file: citeFile(c.file),
})

type Measurement = {
  name: string; unit: string; target: string; lower: string; upper: string
  samples: string[]; mean: string; outside: number; passed: boolean
}
const citeMeasurement = ({ name, unit, target, lower, upper, samples, mean, outside, passed }: Measurement) =>
  ({ name, unit, target, lower, upper, samples, mean, outside, passed })
const characteristic = (m: Measurement) => JSON.stringify([m.name.toLowerCase(), m.unit])

export type QualityInvestigation = ReturnType<typeof qualityInvestigation>
export const canInvestigateQuality = (actor: Pick<Actor, 'role'>) => ['owner', 'manager', 'quality'].includes(actor.role)

export function qualityInvestigation(s: State, actor: Actor, inspectionId: string) {
  if (!canInvestigateQuality(actor) || blindSessions(s, actor).length) forbidden()
  const scope = scopeOf(actor), hidden = visibleState(s, scope).hidden
  refuseHidden(inspectionId, hidden)
  const inspection = get(s, 'inspections', inspectionId, 'inspection')
  if (inspection.passed || inspection.subjectKind !== 'lots') fail('INPUT', 'Choose a failed lot inspection.')
  const sourceLot = get(s, 'lots', inspection.subjectId, 'lot')
  const { lotIds, genealogy, shipped, hasUnlottedOutput } = downstream(s, sourceLot.id)
  const lots = s.lots.filter(l => lotIds.has(l.id)).map(l => ({
    id: l.id, code: l.code as string, itemId: l.itemId as string, item: get(s, 'items', l.itemId).name as string,
  }))
  const shipments = s.shipments.flatMap(shipment => {
    const links = shipped.filter(l => l.documentId === shipment.id)
    if (!links.length || !shipment.shippedAt) return []
    const order = get(s, 'salesOrders', shipment.orderId), customer = get(s, 'parties', order.customerId)
    return [{
      id: shipment.id, reference: shipment.reference as string, shippedAt: shipment.shippedAt as string,
      orderId: order.id, orderReference: order.reference as string, customerId: customer.id, customerName: customer.name as string,
      lines: links.map(link => {
        const movement = s.movements.find(m => m.id === link.movementId)!
        const snapshot = shipment.lines.flatMap((line: Row) => line.certificates ?? []).find((c: Row) => c.movementId === movement.id)
        return { movementId: movement.id, lotId: movement.lotId, itemId: movement.itemId, locationId: movement.locationId,
          quantity: link.netQuantity, unit: link.unit, certificatesAtShipment: (snapshot?.documents ?? []).map(citeCertificate) as ReturnType<typeof citeCertificate>[] }
      }),
    }]
  })
  const measurements = (inspection.measurements as Measurement[]).map(citeMeasurement)
  const failed = new Set(measurements.filter(m => !m.passed).map(characteristic))
  const recurringDefects = s.inspections.flatMap(other => {
    if (other.id === inspection.id || other.passed || other.itemId !== inspection.itemId || other.subjectKind !== 'lots' || !lotIds.has(other.subjectId)) return []
    const matches = (other.measurements as Measurement[]).filter(m => !m.passed && failed.has(characteristic(m)))
    return matches.length ? [{
      inspectionId: other.id, lotId: other.subjectId as string, inspectedAt: other.inspectedAt as string,
      planId: other.planId as string, planName: other.planName as string, planVersion: other.planVersion as number,
      measurements: matches.map(citeMeasurement), evidence: ((other.evidence ?? []) as EvidenceFile[]).map(citeFile),
    }] : []
  })
  const draft = {
    format: 'larder-quality-investigation-v1', status: 'draft', asOfVersion: s.version,
    sourceLotId: sourceLot.id,
    inspection: {
      id: inspection.id, planId: inspection.planId as string, planName: inspection.planName as string,
      planVersion: inspection.planVersion as number, inspectedAt: inspection.inspectedAt as string,
      inspectedBy: inspection.inspectedBy as string, measurements, evidence: ((inspection.evidence ?? []) as EvidenceFile[]).map(citeFile),
    },
    lots, genealogy, shipments, hasUnlottedOutput,
    certificates: s.certificates.filter(c => lotIds.has(c.lotId)).map(citeCertificate),
    recurringDefects,
  }
  // A partially visible investigation could give a false list of affected customers.
  refuseHidden(draft, hidden)
  return draft
}
