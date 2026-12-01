import { changeEventRestoreInsert, changeEventParams } from './change-events'
// The complete business archive and its restore into an empty installation.
// Restore is one atomic write that also proves every stock position equals the
// archived reconciliation; a mismatch writes nothing.
import { saleCurrency } from './sales-money'
import type { Bindings } from '../auth.server'
import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index'
import { Problem, fail, forbidden } from './problem'
import { positions } from './stock'
import { authority, load, readState, stateQueries } from './storage'
import { movementView } from './view'
import { collections, type Actor } from './model'
import { archiveContent, readArchiveRequest, currencyDeclarations, checkMigration } from './currency-migration'

const FORMAT = 'larder-archive-v1'
// These are native USD records. Original source history and supplier quote
// currencies are independent declarations and must never be rewritten here.
const functionalMoney = ['businessProfiles', 'items', 'salesOrders', 'purchaseOrders', 'workOrders', 'laborRates', 'jobCharges', 'costLinks', 'costValuations', 'marginCharges', 'handoffs', 'inventoryBacktests'] as const
function checkFunctionalMoney(records: Partial<Record<(typeof functionalMoney)[number], any[]>>) {
  for (const kind of functionalMoney) for (const record of records[kind] ?? []) {
    // A customer sale declares its native price separately from USD costs.
    // This explicit recorded-rate shape is not a migration of legacy amounts.
    if (kind === 'salesOrders' && record.currency === 'CAD' && record.functionalCurrency === 'USD') { saleCurrency(record); continue }
    if ((record.currency !== undefined && record.currency !== 'USD') || (record.functionalCurrency !== undefined && record.functionalCurrency !== 'USD')) fail('CURRENCY_MIGRATION', 'A native monetary record conflicts with the declared USD functional currency. Supply a versioned recorded-rate migration; original amounts cannot be relabelled.')
  }
}

const base64 = (bytes: ArrayBuffer | Uint8Array) => { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s) }

export async function archive(env: Bindings, actor: Actor) {
  if (!['owner', 'manager'].includes(actor.role)) forbidden('Only the owner or a manager can export the business archive.')
  // Take one snapshot so an in-flight send cannot appear in the command and
  // attachment exports while missing from the records that prevent a resend.
  const [meta, records, movements, reservations, commands, attachments, people, historicalPeople, historicalRoles, currencyMigration, commandAgents, printAudit, printAuditErasures, changeEvents] = await env.DB.batch<any>([
    ...stateQueries(env.DB),
    env.DB.prepare('SELECT * FROM larder_commands ORDER BY created_at,id'),
    env.DB.prepare('SELECT * FROM larder_attachments ORDER BY created_at,id'),
    env.DB.prepare('SELECT id,display_name AS name FROM oa_operators ORDER BY id'),
    env.DB.prepare("SELECT data FROM larder_records WHERE kind='people' AND id='archive'"),
    env.DB.prepare("SELECT data FROM larder_records WHERE kind='archiveRoleHistory' AND id='archive'"),
    env.DB.prepare("SELECT data FROM larder_records WHERE kind='archiveCurrencyMigration' AND id='archive'"),
    env.DB.prepare('SELECT * FROM larder_command_agents ORDER BY command_id'),
    env.DB.prepare("SELECT * FROM larder_audit WHERE command_type='print.document' ORDER BY seq"),
    env.DB.prepare("SELECT * FROM larder_audit_erasures e WHERE EXISTS (SELECT 1 FROM larder_audit a WHERE a.erasure_id=e.id AND a.command_type='print.document') ORDER BY e.at,e.id"),
    env.DB.prepare('SELECT seq,data FROM larder_change_events ORDER BY seq'),
  ])
  const s = readState([meta, records, movements, reservations])
  checkFunctionalMoney(s)
  const content = {
    format: FORMAT, version: s.version, currency: 'USD', precision: 6,
    records: Object.fromEntries(collections.map(k => [k, s[k]])),
    currencyDeclarations: currencyDeclarations(Object.fromEntries(collections.map(k => [k, s[k]]))),
    ...(currencyMigration.results.length ? { currencyMigration: JSON.parse(currencyMigration.results[0].data) } : {}),
    movements: s.movements.map(m => ({ ...m, quantity: m.quantity.toString(), unitCost: m.unitCost.toString() })),
    reservations: s.reservations.map(r => ({ ...r, quantity: r.quantity.toString() })),
    changeEvents: changeEvents.results.map(r => ({ seq: r.seq, ...JSON.parse(r.data) })),
    commandAgents: commandAgents.results,
    printAudit: printAudit.results,
    printAuditErasures: printAuditErasures.results,
    commands: commands.results, people: [...new Map([...historicalPeople.results.flatMap((r: any) => JSON.parse(r.data)), ...people.results].map((p: any) => [p.id, p])).values()].map((p: any) => s.contactErasures.some(e => e.subjectKind === 'operator' && e.subjectId === p.id) ? { ...p, name: '[erased]' } : p),
    unmappedRoles: historicalRoles.results.flatMap((r: any) => JSON.parse(r.data)),
    attachments: attachments.results.map((a: any) => ({ ...a, bytes: base64(a.bytes) })),
    reconciliation: positions(s),
  }
  return { ...content, exportedAt: new Date().toISOString(), checksum: sha256(canonicalJson(content)), ledger: s.movements.map(movementView).length }
}

export async function restore(env: Bindings, actor: Actor, request: Request) {
  if (actor.role !== 'owner') forbidden('Only the owner can restore an archive.')
  if (request.headers.get('origin') !== new URL(env.AUTH_ORIGIN).origin) throw new Problem('ORIGIN', 'Restore from this installation.', null, 403)
  const content = archiveContent(await readArchiveRequest(request))
  const unsupported = Object.keys(content.records ?? {}).filter(kind => !(collections as readonly string[]).includes(kind))
  if (unsupported.length) fail('ARCHIVE', 'This installation does not support every record collection in the archive.', { unsupported })
  // A legacy archive must first pass the explicit recorded-rate migration door.
  if (content.currency !== 'USD') fail('CURRENCY_MIGRATION', 'Restore requires an explicitly declared USD functional currency. Legacy non-USD amounts need a versioned migration with recorded rates and reconciliation; they cannot be relabelled.')
  checkFunctionalMoney(content.records ?? {})
  if (content.currencyDeclarations !== undefined && canonicalJson(content.currencyDeclarations) !== canonicalJson(currencyDeclarations(content.records ?? {}))) fail('CURRENCY_MIGRATION', 'Per-record currency declarations conflict with the archived records.')
  if (content.currencyMigration !== undefined) checkMigration(content.currencyMigration, content)
  const empty = await env.DB.prepare('SELECT (SELECT version FROM larder_meta WHERE id=1)=0 AND NOT EXISTS(SELECT 1 FROM larder_records) AND NOT EXISTS(SELECT 1 FROM larder_movements) AND NOT EXISTS(SELECT 1 FROM larder_commands) AND NOT EXISTS(SELECT 1 FROM larder_change_events) AS empty').first<{ empty: number }>()
  if (empty?.empty !== 1) fail('NOT_EMPTY', 'Restore only into an empty installation. This one already has records.')
  const db = env.DB, guard = authority(actor)
  const statements: D1PreparedStatement[] = [db.prepare(`INSERT INTO larder_guard(id,ok) VALUES(?,CASE WHEN (${guard.sql}) AND (SELECT version FROM larder_meta WHERE id=1)=0 AND NOT EXISTS(SELECT 1 FROM larder_records) AND NOT EXISTS(SELECT 1 FROM larder_movements) AND NOT EXISTS(SELECT 1 FROM larder_commands) AND NOT EXISTS(SELECT 1 FROM larder_change_events) THEN 1 ELSE 0 END)`).bind(crypto.randomUUID(), ...guard.params)]
  const operators = new Set((await db.prepare('SELECT id FROM oa_operators').all<{ id: string }>()).results.map(r => r.id))
  let skippedRoles = 0, pausedAlerts = 0, stoppedAlerts = 0
  const restoredAt = new Date().toISOString()
  const unmappedRoles = [...(content.unmappedRoles ?? [])]
  for (const kind of collections) for (const r of content.records[kind] ?? []) {
    if (kind === 'roles' && !operators.has(r.id)) { skippedRoles++; unmappedRoles.push(r); continue }
    if (kind === 'supplierReplies' && r.status === 'preview') {
      statements.push(db.prepare('INSERT INTO larder_records(kind,id,version,data) VALUES(?,?,?,?)').bind(kind, r.id, r.version, JSON.stringify({ ...r, refreshRequired: true })))
      continue
    }
    if (kind === 'alertPolicies' && r.enabled) pausedAlerts++
    if (kind === 'alertOccurrences' && !r.closedAt) stoppedAlerts++
    const data = kind === 'alertPolicies' && r.enabled ? { ...r, enabled: false, enabledBeforeRestore: r.enabled, restoredAt }
      : kind === 'alertOccurrences' && !r.closedAt ? { ...r, closedAt: restoredAt, closure: 'restored' }
      : kind === 'integrationGrants' ? { ...r, status: 'revoked', restoredAt: new Date().toISOString() } : kind === 'varianceAnalyses' ? { ...r, status: ['prepared','approved','running'].includes(r.status) ? 'revoked' : r.status, consentedBy: null, consentedAt: null, restoredAt: new Date().toISOString() } : kind === 'reportSchedules' ? { ...r, status:'paused', consent:null, restoredAt:new Date().toISOString() } : kind === 'imports' ? { ...r, status: r.status === 'committed' ? 'restored' : r.status } : kind === 'scheduleGrants' ? { ...r, version: r.version + 1, status: 'draft', approvedBy: null, approvedAt: null, restoredAt: new Date().toISOString(), history: [...(r.history ?? []), (({ history, ...original }) => original)(r)] } : r
    statements.push(db.prepare('INSERT INTO larder_records(kind,id,version,data) VALUES(?,?,?,?)').bind(kind, r.id, data.version, JSON.stringify(data)))
  }
  for (const m of content.movements) statements.push(db.prepare('INSERT INTO larder_movements VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(m.id, m.sequence, m.itemId, m.locationId, m.status, m.lotId, Number(m.quantity), Number(m.unitCost), m.kind, m.documentKind, m.documentId, m.reversesId, m.actorId, m.commandId, m.importId, m.reason, m.createdAt))
  for (const r of content.reservations) statements.push(db.prepare('INSERT INTO larder_reservations VALUES(?,?,?,?,?,?,?)').bind(r.id, r.demandKind, r.demandId, r.lineId, r.itemId, r.locationId, Number(r.quantity)))
  // Import retained facts directly, preserving cursors; never invoke an event
  // producer or execute the commands that originally produced them.
  for (const e of content.changeEvents ?? []) {
    const { seq, ...event } = e
    statements.push(db.prepare(changeEventRestoreInsert).bind(seq, ...changeEventParams(event)))
  }
  for (const c of content.commands) statements.push(db.prepare('INSERT INTO larder_commands VALUES(?,?,?,?,?,?)').bind(c.id, c.actor_id, c.type, c.digest, c.result, c.created_at))
  for (const a of content.commandAgents ?? []) statements.push(db.prepare('INSERT INTO larder_command_agents VALUES(?,?,?,?,?,?,?)').bind(a.command_id,a.agent_id,a.agent_name,a.sponsor_id,a.sponsor_name,a.operation_id,a.approvers))
  for (const e of content.printAuditErasures ?? []) {
    statements.push(db.prepare('INSERT INTO larder_audit_erasures(id,at,actor_id,subject_kind,subject_id,entries,scope) VALUES(?,?,?,?,?,?,?)')
      .bind(e.id, e.at, e.actor_id, e.subject_kind, e.subject_id, e.entries, e.scope))
  }
  for (const e of content.printAudit ?? []) {
    if (e.command_type !== 'print.document' || e.subject_kind !== 'printRuns') fail('ARCHIVE', 'The print audit contains an unrelated entry.')
    statements.push(db.prepare('INSERT INTO larder_audit(seq,id,at,actor_id,actor_name,actor_role,source,command_id,command_type,domain,subject_kind,subject_id,subject_version,op,before,after,reason,evidence,refs,erasure_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(e.seq, e.id, e.at, e.actor_id, e.actor_name, e.actor_role, e.source, e.command_id, e.command_type, e.domain, e.subject_kind, e.subject_id, e.subject_version, e.op, e.before, e.after, e.reason, e.evidence, e.refs, e.erasure_id))
  }
  for (const f of content.attachments) {
    const bytes = Uint8Array.from(atob(f.bytes), ch => ch.charCodeAt(0))
    if (sha256(bytes) !== f.sha256) fail('CHECKSUM', `Attachment ${f.name} does not match its digest.`)
    statements.push(db.prepare('INSERT INTO larder_attachments VALUES(?,?,?,?,?,?,?,?)').bind(f.id, f.name, f.content_type, f.size, f.sha256, bytes, f.created_by, f.created_at))
  }
  if (content.currencyMigration !== undefined) statements.push(db.prepare("INSERT INTO larder_records(kind,id,version,data) VALUES('archiveCurrencyMigration','archive',1,?)").bind(JSON.stringify(content.currencyMigration)))
  statements.push(db.prepare("INSERT INTO larder_records(kind,id,version,data) VALUES('people','archive',1,?)").bind(JSON.stringify(content.people)))
  statements.push(db.prepare("INSERT INTO larder_records(kind,id,version,data) VALUES('archiveRoleHistory','archive',1,?)").bind(JSON.stringify(unmappedRoles)))
  // Prove every archived position from the restored movements, inside the write.
  for (const p of content.reconciliation) statements.push(db.prepare("INSERT INTO larder_guard(id,ok) VALUES(?,CASE WHEN (SELECT COALESCE(SUM(quantity),0) FROM larder_movements WHERE item_id=? AND location_id=? AND status=? AND lot_id=?)=? THEN 1 ELSE 0 END)").bind(crypto.randomUUID(), p.itemId, p.locationId, p.status, p.lotId, scaled(p.quantity)))
  statements.push(db.prepare('INSERT INTO larder_guard(id,ok) VALUES(?,CASE WHEN (SELECT COUNT(*) FROM larder_movements)=? THEN 1 ELSE 0 END)').bind(crypto.randomUUID(), content.movements.length))
  statements.push(db.prepare('DELETE FROM larder_guard'), db.prepare('UPDATE larder_meta SET version=? WHERE id=1').bind(content.version))
  try { await db.batch(statements) }
  catch { fail('RECONCILE', 'The archive did not reconcile on restore; nothing was written.') }
  const after = positions(await load(db))
  return { ok: true, result: { restoredVersion: content.version, records: Object.fromEntries(collections.map(k => [k, (content.records[k] ?? []).length])), movements: content.movements.length, positions: after.length, skippedRoles, pausedAlerts, stoppedAlerts, attachments: content.attachments.length } }
}

function scaled(v: string) {
  const negative = v.startsWith('-'), [w, f = ''] = v.replace('-', '').split('.')
  const n = Number(BigInt(w) * 1000000n + BigInt(f.padEnd(6, '0')))
  return negative ? -n : n
}
