import { keepAttachment } from './attachments'
import { fresh, get, oneOf, optionalText, row, text, type Actor, type Context, type Row, type State } from './model'
import { printCode, printedCode, type PrintKind } from './print-codes'
import { fail, forbidden } from './problem'
import { scopeOf, type Scope } from './scope'
import { refuseHidden, visibleState } from './scope-view'

const printCollection = { lot: 'lots', traveler: 'workOrders' } as const

function printRole(actor: Actor, kind: PrintKind) {
  return !actor.agentDoor && (['owner', 'manager', 'production', 'operator'].includes(actor.role) ||
    (kind === 'lot' && actor.role === 'warehouse'))
}

export function requirePrintRole(actor: Actor, value: unknown) {
  const kind = oneOf(value, ['lot', 'traveler'] as const, 'print document kind')
  if (!printRole(actor, kind)) forbidden('Your role cannot print this document.')
  return kind
}

// Lot identity can remain visible for local stock operations even if some of
// its history is hidden. A portable document needs all its source locations.
export function hiddenPrintDocuments(s: State, scope: Scope, hidden = visibleState(s, scope).hidden) {
  if (scope.locations === null) return hidden
  const blocked = new Set(hidden), locations = new Set(scope.locations)
  for (const m of s.movements) {
    if (locations.has(m.locationId)) continue
    if (m.lotId) blocked.add(m.lotId)
    if (m.documentKind === 'workOrders') blocked.add(m.documentId)
  }
  for (const entry of s.custodyLedger) if (!locations.has(entry.locationId)) blocked.add(entry.lotId)
  for (const r of s.reservations) if (r.demandKind === 'work' && !locations.has(r.locationId)) blocked.add(r.demandId)
  return blocked
}

function printable(kind: PrintKind, document: Row) {
  return (kind === 'lot' ? !document.serial : Boolean(document.bomId)) && printedCode(printCode(kind, document.id))?.id === document.id
}

export function printDocumentView(s: State, actor: Actor, hidden?: Set<string>) {
  const blocked = hiddenPrintDocuments(s, scopeOf(actor), hidden)
  const issued = new Set(s.printRuns.map(run => run.documentId))
  const view = (kind: PrintKind) => printRole(actor, kind) ? Object.fromEntries(
    s[printCollection[kind]].filter(r => !blocked.has(r.id) && printable(kind, r)).map(r => [r.id, issued.has(r.id)]),
  ) : {}
  return { lot: view('lot'), traveler: view('traveler') }
}

export async function printDocument(c: Context, p: any) {
  const kind = requirePrintRole(c.actor, p.kind)
  const scope = scopeOf(c.actor), visible = visibleState(c.s, scope)
  refuseHidden(p.documentId, hiddenPrintDocuments(c.s, scope, visible.hidden))
  const document = get(visible.state, printCollection[kind], p.documentId, kind === 'lot' ? 'lot' : 'work order')
  fresh(document, p.version)
  if (kind === 'lot' && document.serial) fail('INPUT', 'Choose a lot for the Zebra label.')
  if (kind === 'traveler' && !document.bomId) fail('INPUT', 'Release the job to pin its BOM before printing a traveler.')

  const reprint = c.s.printRuns.some(run => run.kind === kind && run.documentId === document.id)
  if (reprint) text(p.reason, 'reprint reason', 240)
  else optionalText(p.reason, 'print reason', 240)
  const item = get(visible.state, 'items', document.itemId, 'item'), code = printCode(kind, document.id)
  if (printedCode(code)?.id !== document.id) fail('INPUT', 'This record has no scannable identifier.')
  const extension = kind === 'lot' ? 'zpl' : 'pdf'
  const name = `larder-${kind === 'lot' ? 'lot' : 'job'}-${String(document.code ?? document.reference).replace(/[^a-z0-9_-]/gi, '_').slice(0, 80)}.${extension}`
  const { jobTraveler, zebraLot } = await import('./label-formats')
  const bytes = kind === 'lot' ? zebraLot(document, item, code) : await jobTraveler(document, item, code)
  const file = keepAttachment(c, name, kind === 'lot' ? 'application/vnd.zebra-zpl' : 'application/pdf', bytes)
  return row(c, 'printRuns', { kind, documentId: document.id, documentVersion: document.version, attachmentId: file.id, reprint })
}

// A retry can fetch the bytes of that issuance again, under current authority.
export function printFileAllowed(s: State, actor: Actor, run: Row) {
  const kind = run.kind as PrintKind
  return run.createdBy === actor.id && printRole(actor, kind) &&
    !hiddenPrintDocuments(s, scopeOf(actor)).has(run.documentId) &&
    s[printCollection[kind]].some(r => r.id === run.documentId)
}
