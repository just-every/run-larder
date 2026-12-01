import { keepAttachment } from './attachments'
import { scrubText } from './audit'
import { jobTraveler, zebraLot } from './label-formats'
import { fresh, get, oneOf, optionalText, row, text, type Actor, type Context, type Row, type State } from './model'
import { printCode, printedCode, type PrintKind } from './print-codes'
import { fail, forbidden } from './problem'
import { scopeOf } from './scope'
import { refuseHidden, visibleState } from './scope-view'

export function printRole(actor: Actor, kind: PrintKind) {
  return !actor.agentDoor && (['owner', 'manager', 'production', 'operator'].includes(actor.role) ||
    (kind === 'lot' && actor.role === 'warehouse'))
}

export function requirePrintRole(actor: Actor, value: unknown) {
  const kind = oneOf(value, ['lot', 'traveler'] as const, 'print document kind')
  if (!printRole(actor, kind)) forbidden('Your role cannot print this document.')
  return kind
}

export async function printDocument(c: Context, p: any) {
  const kind = requirePrintRole(c.actor, p.kind)
  const visible = visibleState(c.s, scopeOf(c.actor))
  const collection = kind === 'lot' ? 'lots' : 'workOrders'
  refuseHidden(p.documentId, visible.hidden)
  const document = get(visible.state, collection, p.documentId, kind === 'lot' ? 'lot' : 'work order')
  fresh(document, p.version)
  if (kind === 'lot' && document.serial) fail('INPUT', 'Choose a lot for the Zebra label.')
  if (kind === 'traveler' && !document.bomId) fail('INPUT', 'Release the job to pin its BOM before printing a traveler.')

  const reprint = c.s.printRuns.some(run => run.kind === kind && run.documentId === document.id)
  const reason = scrubText(reprint ? text(p.reason, 'reprint reason', 240) : optionalText(p.reason, 'print reason', 240) || 'Initial print')
  const item = get(visible.state, 'items', document.itemId, 'item'), code = printCode(kind, document.id)
  if (printedCode(code)?.id !== document.id) fail('INPUT', 'This record has no scannable identifier.')
  const extension = kind === 'lot' ? 'zpl' : 'pdf'
  const name = `larder-${kind === 'lot' ? 'lot' : 'job'}-${String(document.code ?? document.reference).replace(/[^a-z0-9_-]/gi, '_').slice(0, 80)}.${extension}`
  const bytes = kind === 'lot' ? zebraLot(document, item, code) : await jobTraveler(document, item, code)
  const file = keepAttachment(c, name, kind === 'lot' ? 'application/vnd.zebra-zpl' : 'application/pdf', bytes)
  return row(c, 'printRuns', { kind, documentId: document.id, documentVersion: document.version, attachmentId: file.id, reprint, reason })
}

// A retry can fetch the bytes of that issuance again, under current authority.
export function printFileAllowed(s: State, actor: Actor, run: Row) {
  return run.createdBy === actor.id && printRole(actor, run.kind) &&
    visibleState(s, scopeOf(actor)).state.printRuns.some(row => row.id === run.id)
}
