// Move-in commands: preview (a dry run that writes only the
// review record), commit (published through Base's import kit, which journals
// the job and keeps the original files) and undo (refused once later work
// depends on what was moved in).
import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, sha256, undoD1Import, type D1ImportContext, type D1Sql, type D1TargetAdapter, type SourceBundle, type TargetRow } from '../../modules/import-kit/src/d1/index'
import { auditInsertSql, auditParams, type AuditEntry } from '../audit'
import { saveItem } from '../catalogue'
import { decimal, format } from '../decimal'
import { applyFishbowlParts, FISHBOWL_PARTS_MAPPING, mapFishbowlParts } from '../fishbowl/parts'
import { mapMrpeasyItems, MRPEASY_ITEMS_MAPPING, mrpeasyDefaults } from '../mrpeasy/items'
import { applyKatana, KATANA_MAPPING, mapKatana as mapKatanaCatalogue, type KatanaOptions } from '../katana'
import { fail, forbidden } from '../problem'
import { calendarDay, mapKatana } from '../katana/map'
import { allow, approver } from '../roles'
import { isScoped } from '../scope'
import { authority, load } from '../storage'
import { valuationBases } from '../warehouse'
import { collections, bump, date, fresh, get, list, oneOf, optionalText, row, text, type Actor, type Context, type Row, type State } from '../model'
import { applyPlan } from './apply'
import { mapOdoo, usdCurrency, type Currency, type ImportPlan, type MoveInFile } from './map'
import { valuate, type Valuation } from './valuation'

export const MAPPING = 'odoo-import-compatible-2'
const mappings = { odoo: MAPPING, katana: 'katana-csv-1' }
type Kit = keyof typeof mappings
const LIMIT = 1536 * 1024

function checkImportSize(batch: Row, newItems?: number) {
  // Publication binds the record JSON inside a JSON array. Reserve space
  // below D1's 2 MB limit for the approval, command envelope and undo reason.
  const record = newItems === undefined ? batch : {
    ...batch, created: Array.from({ length: newItems }, () => ({ kind: 'items', id: batch.id, version: 1 })),
  }
  const bytes = new TextEncoder().encode(JSON.stringify([['imports', batch.id, batch.version, JSON.stringify(record)]])).length
  if (bytes > 1_950_000) fail('KIT_SIZE', 'This move-in is too large to commit as one batch. Split the CSV into smaller files with the same headers or export smaller groups, then preview each file.')
}

const unitsBefore = (s: State) => Object.assign({}, ...s.imports.filter(i => i.status === 'committed' && (!i.kit || i.kit === 'odoo')).map(i => i.plan.units))
const counts = (plan: ImportPlan) => ({ contacts: plan.parties.length, products: plan.items.length, locations: plan.locations.length, boms: plan.boms.length, openingLines: plan.openings.reduce((n, o) => n + o.lines.length, 0), salesOrders: plan.salesOrders.length, purchaseOrders: plan.purchaseOrders.length })

// Keep Katana identities out of Odoo's External ID lookups while still checking
// native SKU, location and contact collisions across both sources.
function odooState(s: State): State {
  const odooRows = (rows: Row[]) => rows.map(r => r.sourceSystem === 'katana' ? { ...r, sourceId: null } : r)
  return { ...s, items: odooRows(s.items), parties: odooRows(s.parties), locations: odooRows(s.locations), boms: odooRows(s.boms), salesOrders: odooRows(s.salesOrders) }
}

function mapSource(c: Context, kit: Kit, files: MoveInFile[], currency: Currency) {
  if (kit === 'katana') return mapKatana(c, files, currency)
  const s = c.s
  const state = odooState(s), plan = mapOdoo(state, files, unitsBefore(s), currency)
  return { plan, valuation: (asOf: string) => valuate(state, files, plan, currency, asOf), itemVersions: [] }
}

function previewFingerprint(plan: ImportPlan, valuation: Valuation | null, itemVersions: [string, number][]) {
  return sha256(canonicalJson({ plan, valuation, ...(itemVersions.length ? { itemVersions } : {}) }))
}

// A non-USD source records its currency and the rate to USD it was converted at, with when and from where.
function sourceCurrency(input: any, day: (value: unknown, label: string) => string): Currency {
  if (input === undefined || input === null || input.code === undefined || input.code === 'USD') return usdCurrency
  const code = typeof input.code === 'string' && /^[A-Z]{3}$/.test(input.code) ? input.code : fail('INPUT', 'Name the source currency as a three-letter code such as AUD.', { field: 'currency.code' })
  return { code, rateToUsd: format(decimal(input.rateToUsd, 'conversion rate to USD', { positive: true })), recordedOn: day(input.recordedOn, 'rate date'), source: text(input.source, 'rate source', 200) }
}

function preview(c: Context, p: any) {
  const kit = oneOf(p.kit === undefined ? 'odoo' : p.kit, ['odoo', 'katana', 'mrpeasy', 'fishbowl'] as const, 'kit')
  const files: MoveInFile[] = list(p.files, 'files', kit === 'odoo' || kit === 'katana' ? 8 : 1).map((f: any) => ({ name: text(f?.name, 'file name', 200), model: f.model, content: typeof f.content === 'string' ? f.content : fail('INPUT', 'Each file needs its CSV text.') }))
  if (new Set(files.map(f => f.name)).size !== files.length) fail('KIT_FILE', 'Each uploaded file needs a unique name.')
  const size = files.reduce((n, f) => n + new TextEncoder().encode(f.content).length, 0)
  if (size > LIMIT) fail('KIT_SIZE', 'A move-in batch is limited to 1.5 MiB of CSV. Move in master data and open orders in separate batches.')
  if (kit === 'mrpeasy') {
    const defaults = mrpeasyDefaults(p.defaults)
    const file = files[0]
    const plan = mapMrpeasyItems(c.s, file, defaults), valuation = null
    const described = { ...plan.files[0], sha256: sha256(new TextEncoder().encode(file.content)), size, content: file.content }
    const batch = row(c, 'imports', { label: text(p.label, 'label', 200), kit, mappingVersion: MRPEASY_ITEMS_MAPPING, files: [described], defaults, opening: null, currency: usdCurrency, valuation, plan, fingerprint: sha256(canonicalJson({ plan, valuation })), counts: { products: plan.items.length }, rejected: plan.rejected, skipped: plan.skipped, unsupported: plan.unsupported, status: 'previewed', preparedBy: c.actor.id })
    checkImportSize(batch, plan.items.length)
    return batch
  }
  const label = text(p.label, 'label', 200)
  if (kit === 'katana') requireKatanaReview(c.actor)
  const catalogue = kit === 'katana' && (p.katana !== undefined ||
    (files.length === 1 && !/^(products|materials|recipes|batches|sales-orders)\.csv$/i.test(files[0].name)))
  if (catalogue) {
    if (files.length !== 1) fail('KIT_FILE', 'Choose one Katana Inventory list CSV.')
    requireKatanaReview(c.actor)
    const asOf = p.katana?.asOf === undefined || p.katana.asOf === '' ? null : date(p.katana.asOf, 'Katana inventory date')
    if (asOf && new Date(asOf + 'T00:00:00Z').toISOString().slice(0, 10) !== asOf) fail('INPUT', 'Enter a valid Katana inventory date (YYYY-MM-DD).')
    const katana: KatanaOptions = {
      defaultKind: oneOf(p.katana?.defaultKind ?? 'buy', ['buy', 'make'] as const, 'default item kind'),
      defaultUnit: optionalText(p.katana?.defaultUnit, 'default unit', 40),
      asOf,
    }
    const { plan, valuation, fingerprint } = stageKatana(c.s, files[0], katana)
    const batch = row(c, 'imports', {
      label, kit: 'katana', katana, mappingVersion: KATANA_MAPPING, files: describeFiles(files, plan.files), opening: null, currency: null,
      valuation, plan, fingerprint, counts: { products: plan.items.length }, rejected: plan.rejected, skipped: plan.skipped,
      unsupported: plan.unsupported, status: 'previewed', preparedBy: c.actor.id,
    })
    checkImportSize(batch, plan.items.length)
    return batch
  }
  const common = { label, kit, status: 'previewed', preparedBy: c.actor.id }
  if (kit === 'fishbowl') {
    if (files.length !== 1) fail('KIT_FILE', 'Choose one Fishbowl Part CSV.')
    const kind = oneOf(p.kind ?? 'buy', ['buy', 'make'] as const, 'procurement type')
    const plan = mapFishbowlParts(c.s, files[0], kind)
    const sourceVersion = optionalText(p.sourceVersion, 'Fishbowl version', 80) || null
    const batch = row(c, 'imports', { ...common, mappingVersion: FISHBOWL_PARTS_MAPPING, sourceVersion, kind, files: describeFiles(files, plan.files), opening: null, valuation: null, plan, fingerprint: fishbowlFingerprint(plan, sourceVersion), counts: { parts: plan.items.length }, rejected: plan.rejected, skipped: plan.skipped, unsupported: plan.unsupported })
    checkImportSize(batch, plan.items.length)
    return batch
  }
  const day = kit === 'katana' ? calendarDay : date
  const currency = sourceCurrency(p.currency, day)
  const { plan, valuation: valueStock, itemVersions } = mapSource(c, kit, files, currency)
  const hasStock = kit === 'katana' && plan.files.some(f => f.model === 'batches')
  const opening = plan.openings.length || hasStock ? { countedOn: day(p.opening?.countedOn, 'count date'), valuationBasis: oneOf(p.opening?.valuationBasis, valuationBases, 'valuation basis'), countedBy: text(p.opening?.countedBy, 'counted by', 120) } : null
  const described = describeFiles(files, plan.files)
  const valuation = opening ? valueStock(opening.countedOn) : null
  const batch = row(c, 'imports', { label, kit, mappingVersion: mappings[kit], files: described, opening, currency, valuation, plan, fingerprint: previewFingerprint(plan, valuation, itemVersions), counts: counts(plan), rejected: plan.rejected, skipped: plan.skipped, unsupported: plan.unsupported, status: 'previewed', preparedBy: c.actor.id })
  checkImportSize(batch)
  return batch
}

function describeFiles(files: MoveInFile[], metadata: { name: string; model: string; rows: number }[]) {
  return files.map(f => {
    const bytes = new TextEncoder().encode(f.content), meta = metadata.find(row => row.name === f.name)!
    return { ...meta, sha256: sha256(bytes), size: bytes.length, content: f.content }
  })
}

function stageKatana(s: State, file: MoveInFile, options: KatanaOptions) {
  const plan = mapKatanaCatalogue(s, file, options)
  return { kit: 'katana-catalogue' as const, plan, valuation: null, fingerprint: sha256(canonicalJson({ plan, valuation: null })) }
}

function fishbowlFingerprint(plan: ReturnType<typeof mapFishbowlParts>, sourceVersion: string | null) {
  return sha256(canonicalJson({ plan, sourceVersion, mappingVersion: FISHBOWL_PARTS_MAPPING }))
}

// A staged batch mapped again against the records as they stand: nothing is written, so a rehearsal or a commit check can repeat it.
export function stagePlan(c: Context, batch: Row) {
  const s = c.s
  if (batch.kit === 'mrpeasy') {
    const plan = mapMrpeasyItems(s, batch.files[0], batch.defaults), valuation = null
    return { kit: 'mrpeasy' as const, plan, valuation, fingerprint: sha256(canonicalJson({ plan, valuation })) }
  }
  if (isKatanaCatalogue(batch)) return stageKatana(s, batch.files[0], batch.katana)
  if (batch.kit === 'fishbowl') {
    if (batch.mappingVersion !== FISHBOWL_PARTS_MAPPING) fail('STALE', 'The Fishbowl mapping changed. Preview the original file again before committing or rehearsing.')
    const plan = mapFishbowlParts(s, batch.files[0], batch.kind)
    return { kit: 'fishbowl' as const, plan, valuation: null, fingerprint: fishbowlFingerprint(plan, batch.sourceVersion) }
  }
  const currency: Currency = batch.currency ?? usdCurrency
  const kit: Kit = batch.kit === 'katana' ? 'katana' : 'odoo'
  const { plan, valuation: valueStock, itemVersions } = mapSource(c, kit, batch.files, currency)
  const valuation = batch.opening ? valueStock(batch.opening.countedOn) : null
  return { kit, plan, valuation, fingerprint: previewFingerprint(plan, valuation, itemVersions) }
}

function snapshot(before: State, after: State, importId: string) {
  const created: { kind: string; id: string; version: number }[] = [], changed: { kind: string; data: Row }[] = []
  for (const kind of collections) for (const r of after[kind]) {
    const old = before[kind].find(x => x.id === r.id)
    if (!old) created.push({ kind, id: r.id, version: r.version })
    else if (r.id !== importId && JSON.stringify(old) !== JSON.stringify(r)) changed.push({ kind, data: old })
  }
  return { created, changed, changedVersions: changed.map(x => ({ kind: x.kind, id: x.data.id, version: after[x.kind as (typeof collections)[number]].find(r => r.id === x.data.id)!.version })) }
}

// Anything recorded after the move-in that relies on it blocks undo.
export function undoDependencies(s: State, batch: Row) {
  const created = new Set(batch.created.map((x: any) => x.id)), out: string[] = []
  for (const m of s.movements) if (m.importId !== batch.id && (created.has(m.itemId) || created.has(m.locationId) || created.has(m.documentId))) out.push(`stock movement ${m.kind} (${m.reason})`)
  for (const r of s.reservations) if (created.has(r.demandId) || created.has(r.itemId)) out.push('a reservation on moved-in stock or orders')
  const moved = new Set(s.movements.filter(m => m.importId === batch.id).map(m => m.id))
  for (const h of s.handoffs) if (h.lines.some((l: any) => l.movementIds.some((id: string) => moved.has(id)))) out.push(`${h.reference} handed moved-in stock to the accountant`)
  for (const x of [...batch.created, ...batch.changedVersions]) { const r = s[x.kind as (typeof collections)[number]]?.find(y => y.id === x.id); if (r && r.version !== x.version) out.push(`${r.reference ?? r.sku ?? r.name ?? x.kind} was changed after the move-in`) }
  const refers = (v: unknown): boolean => typeof v === 'string' ? created.has(v) : Array.isArray(v) ? v.some(refers) : !!v && typeof v === 'object' && Object.values(v).some(refers)
  for (const kind of collections) if (kind !== 'imports') for (const r of s[kind]) if ((kind !== 'retentionHolds' || r.active) && !created.has(r.id) && refers(r)) out.push(`${r.reference ?? r.name ?? kind} refers to moved-in records`)
  return [...new Set(out)]
}

export function imports(c: Context, type: string, p: any): Row | undefined {
  switch (type) {
    case 'import.preview':
      allow(c, ['manager', 'agent'])
      return preview(c, p)
    case 'import.commit': {
      approver(c, ['manager'])
      const batch = get(c.s, 'imports', p.importId, 'move-in')
      if (batch.kit === 'katana') requireKatanaReview(c.actor)
      fresh(batch, p.version)
      if (batch.status !== 'previewed') fail('STATE', 'Only a previewed move-in can be committed.')
      if (batch.rejected.length && p.acceptRejected !== batch.rejected.length) fail('REVIEW_REJECTED', `${batch.rejected.length} rows were rejected. Review them and confirm they stay out of this move-in.`, { rejected: batch.rejected.length })
      const staged = stagePlan(c, batch)
      if (staged.fingerprint !== batch.fingerprint) fail('STALE', 'Records changed since this preview. Preview the files again before committing.')
      const before = structuredClone(c.s)
      if (staged.kit === 'mrpeasy') {
        if (!staged.plan.items.length) fail('INPUT', 'There are no new MRPeasy items to commit.')
        for (const item of staged.plan.items) saveItem(c, item, batch.id)
      } else if (staged.kit === 'katana-catalogue') {
        if (!staged.plan.items.length) fail('NO_CHANGES', 'This Katana preview has no new items to commit.')
        applyKatana(c, batch.id, staged.plan)
      } else if (staged.kit === 'fishbowl') applyFishbowlParts(c, batch, staged.plan)
      else applyPlan(c, batch, staged.plan)

      const approval = row(c, 'approvals', { subjectKind: 'imports', subjectId: batch.id, subjectVersion: batch.version, decision: 'approved', role: c.actor.role, note: `Committed move-in; ${batch.rejected.length} rejected rows kept out` })
      const snap = snapshot(before, c.s, batch.id)
      bump(batch, { status: 'committed', approvalId: approval.id, committedBy: c.actor.id, committedAt: c.now, created: snap.created, changed: snap.changed, changedVersions: snap.changedVersions, movementIds: c.s.movements.filter(m => m.importId === batch.id).map(m => m.id) })
      checkImportSize(batch)
      return batch
    }
    case 'import.undo': {
      approver(c, ['manager'])
      const batch = get(c.s, 'imports', p.importId, 'move-in')
      if (batch.kit === 'katana') requireKatanaReview(c.actor)
      fresh(batch, p.version)
      if (batch.status !== 'committed') fail('STATE', batch.status === 'restored' ? 'A move-in restored from an archive is ordinary history; correct it with reversals.' : 'Only a committed move-in can be undone.')
      const blocking = undoDependencies(c.s, batch)
      if (blocking.length) fail('DEPENDENCY', 'Work has already been recorded on moved-in data, so the batch cannot simply be removed. Reverse that work first, or correct with reversals and counts.', { blocking })
      return bump(batch, { status: 'undone', undoneBy: c.actor.id, undoneAt: c.now, undoReason: text(p.reason, 'reason', 400) })
    }
  }
}

export function canReviewKatana(actor: Actor) {
  return !isScoped(actor) && ['owner', 'manager', 'agent'].includes(actor.role)
}

export function requireKatanaReview(actor: Actor) {
  if (!canReviewKatana(actor)) forbidden('Katana move-in review requires an unscoped owner, manager or agent.')
}

export function isKatanaCatalogue(b: Row) {
  return b.kit === 'katana' && b.mappingVersion === KATANA_MAPPING
}

export function batchReview(b: Row) {
  return { label: b.label, kit: b.kit, mappingVersion: b.mappingVersion, ...(b.kit === 'fishbowl' ? { sourceVersion: b.sourceVersion ?? null } : {}), status: b.status, files: importFileMetadata(b), counts: b.counts, ...(isKatanaCatalogue(b) ? { katana: b.katana, items: b.plan.items } : {}), currency: isKatanaCatalogue(b) ? null : b.currency ?? usdCurrency, valuation: b.valuation ?? null, reconciliation: b.reconciliation ?? null, rejected: b.rejected, skipped: b.skipped, unsupported: b.unsupported }
}

export function katanaReview(b: Row) {
  return { ...batchReview(b), id: b.id, version: b.version, createdAt: b.createdAt, preparedBy: b.preparedBy, fingerprint: b.fingerprint }
}

export function importFileMetadata(batch: Row) {
  return batch.files.map((f: any) => ({ name: f.name, model: f.model, sha256: f.sha256, size: f.size, rows: f.rows }))
}

// ---- Publication through Base's import kit -------------------------------------
const sql = (q: string, ...params: unknown[]): D1Sql => ({ sql: q, params })
const bigN = (v: bigint) => Number(v)
function groups<T>(rows: T[], limit = 96 * 1024) {
  const out: T[][] = []; let g: T[] = [], bytes = 2
  for (const r of rows) { const n = JSON.stringify(r).length + 1; if (g.length && bytes + n > limit) { out.push(g); g = []; bytes = 2 } g.push(r); bytes += n }
  if (g.length) out.push(g)
  return out
}
const base64 = (bytes: Uint8Array) => { let t = ''; for (const b of bytes) t += String.fromCharCode(b); return btoa(t) }
const pick = (i: number) => `json_extract(v.value,'$[${i}]')`

function writeSql(before: State, after: State): D1Sql[] {
  const records: unknown[][] = []
  for (const kind of collections) for (const r of after[kind]) { const old = before[kind].find(x => x.id === r.id); if (!old || JSON.stringify(old) !== JSON.stringify(r)) records.push([kind, r.id, r.version, JSON.stringify(r)]) }
  const movements = after.movements.slice(before.movements.length).map(m => [m.id, m.sequence, m.itemId, m.locationId, m.status, m.lotId, bigN(m.quantity), bigN(m.unitCost), m.kind, m.documentKind, m.documentId, m.reversesId, m.actorId, m.commandId, m.importId, m.reason, m.createdAt])
  return [
    ...groups(records).map(g => sql(`INSERT INTO larder_records(kind,id,version,data) SELECT ${[0, 1, 2, 3].map(pick).join(',')} FROM json_each(?) v WHERE true ON CONFLICT(kind,id) DO UPDATE SET version=excluded.version,data=excluded.data`, JSON.stringify(g))),
    ...groups(movements).map(g => sql(`INSERT INTO larder_movements SELECT ${Array.from({ length: 17 }, (_, i) => pick(i)).join(',')} FROM json_each(?) v`, JSON.stringify(g))),
  ]
}

export async function publishImport(env: Bindings, c: Context, before: State, type: string, digest: string, batch: Row, audit: AuditEntry[]) {
  const db = env.DB, undo = type === 'import.undo', a = authority(c.actor)
  const response = { ok: true, result: isKatanaCatalogue(batch) ? katanaReview(batch) : batch, version: before.version + 1 }
  const bookkeeping = () => [
    ...audit.map(e => sql(auditInsertSql, ...auditParams(e))),
    sql('UPDATE larder_meta SET version=version+1 WHERE id=1'),
    sql('INSERT INTO larder_commands VALUES(?,?,?,?,?,?)', c.commandId, c.actor.id, type, digest, JSON.stringify(response), c.now),
  ]
  const versionGuard = () => sql('(SELECT version FROM larder_meta WHERE id=1)=?+CASE WHEN EXISTS(SELECT 1 FROM larder_commands WHERE id=?) THEN 1 ELSE 0 END', before.version, c.commandId)
  const targets: D1TargetAdapter = {
    async read(database, d, kind, key) {
      const g = await database.prepare('SELECT revision,descriptor FROM larder_import_graphs WHERE id=?').bind(key).first<any>()
      return g ? { destination: d, targetKind: kind, targetId: key, revision: g.revision, value: JSON.parse(g.descriptor) } : undefined
    },
    matches(r, d, k, key) { const parts = targets.matchesParts!(r, d, k, key); return { sql: parts.map(x => `(${x.sql})`).join(' AND '), params: parts.flatMap(x => x.params ?? []) } },
    matchesParts(r, _d, _k, key) {
      return [r ? sql('EXISTS(SELECT 1 FROM larder_import_graphs WHERE id=? AND revision=?)', key, r.revision) : sql('NOT EXISTS(SELECT 1 FROM larder_import_graphs WHERE id=?)', key), versionGuard()]
    },
    write(target) {
      return [...writeSql(before, c.s), sql('INSERT INTO larder_import_graphs VALUES(?,?,?)', target.targetId, target.revision, JSON.stringify(target.value)), ...bookkeeping()]
    },
    remove(_d, _k, key) {
      const created = JSON.stringify(batch.created.map((x: any) => [x.kind, x.id]))
      return [
        sql('INSERT INTO larder_guard VALUES(?,1)', 'import-undo:' + key),
        sql('DELETE FROM larder_movements WHERE import_id=?', key),
        sql("DELETE FROM larder_records WHERE EXISTS(SELECT 1 FROM json_each(?) v WHERE larder_records.kind=json_extract(v.value,'$[0]') AND larder_records.id=json_extract(v.value,'$[1]'))", created),
        ...groups(batch.changed.map((x: any) => [x.kind, x.data.id, x.data.version, JSON.stringify(x.data)])).map(g => sql(`INSERT INTO larder_records(kind,id,version,data) SELECT ${[0, 1, 2, 3].map(pick).join(',')} FROM json_each(?) v WHERE true ON CONFLICT(kind,id) DO UPDATE SET version=excluded.version,data=excluded.data`, JSON.stringify(g))),
        sql("UPDATE larder_records SET version=?,data=? WHERE kind='imports' AND id=?", batch.version, JSON.stringify(batch), key),
        sql('DELETE FROM larder_import_graphs WHERE id=?', key),
        ...bookkeeping(),
        sql('DELETE FROM larder_guard'),
      ]
    },
    async list(database, d) {
      const ids = (await database.prepare('SELECT id FROM larder_import_graphs').all<{ id: string }>()).results, out: TargetRow[] = []
      for (const r of ids) { const v = await targets.read(database, d, 'batch', r.id); if (v) out.push(v) }
      return out
    },
    matchesCount(n) { return sql('(SELECT COUNT(*) FROM larder_import_graphs)=?', n) },
  }
  const namespace = batch.kit ?? 'odoo'
  const operationKey = 'larder:' + batch.id
  const job = await db.prepare("SELECT id,principal_id FROM ik_jobs WHERE operation_key=? AND destination='larder' AND namespace=?")
    .bind(operationKey, namespace).first<{ id: string; principal_id: string }>()
  // Older jobs may be bound to the role which published them. The current
  // owner or manager still has to pass the live authorization predicate.
  const principalId = job && ['role:owner', 'role:manager'].includes(job.principal_id) ? job.principal_id : 'role:move-in-manager'
  const context: D1ImportContext = {
    destination: 'larder', namespace, mappingVersion: batch.mappingVersion, operationKey, batchSize: 1000,
    storage: { database: db, targets },
    // Owners and managers share move-in custody. The predicate still checks
    // the acting person's live session and role for each write.
    authorization: { principalId, predicate: () => ({ sql: a.sql, params: a.params }) },
  }
  if (undo) {
    if (!job) fail('IMPORT_JOURNAL', 'The move-in journal is missing.')
    const done = await undoD1Import(job!.id, context)
    if (done.state !== 'undone') fail('IMPORT_PUBLICATION', 'The undo did not finish. Send the same command again.')
    return
  }
  if (job) {
    const done = await applyD1ImportBatches(job.id, context)
    if (done.state !== 'completed') fail('IMPORT_PUBLICATION', 'The move-in did not finish. Send the same command again.')
    return
  }
  const descriptor = isKatanaCatalogue(batch)
    ? { importId: batch.id, fingerprint: batch.fingerprint }
    : { importId: batch.id, created: batch.created, movementIds: batch.movementIds, commandId: c.commandId }
  // One source entry per original file keeps the bytes, digests and row counts in
  // the kit's custody; the single native effect publishes the whole batch.
  const payload = { fingerprint: batch.fingerprint, files: batch.files.map((f: any) => ({ name: f.name, model: f.model, sha256: f.sha256, rows: f.rows })), counts: batch.counts, rejected: batch.rejected.length }
  const source: SourceBundle = {
    artifacts: batch.files.map((f: any) => ({ name: f.name, sha256: f.sha256, size: f.size, original: { status: 'available', base64: base64(new TextEncoder().encode(f.content)) } })),
    records: [{ namespace, kind: 'larder-batch', sourceId: batch.id, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: batch.files[0].sha256, location: { artifact: batch.files[0].name, row: 1 } }],
    diagnostics: [],
  }
  const plan = await planD1Import(source, { version: batch.mappingVersion, map: () => ({ effects: [{ targetKind: 'batch', targetId: batch.id, value: descriptor as any }] }) } as any, context)
  context.reviewedFingerprint = plan.fingerprint
  const created = await createD1ImportJob(plan, context)
  const done = await applyD1ImportBatches(created.id, context)
  if (done.state !== 'completed') fail('IMPORT_PUBLICATION', 'The move-in did not finish. Send the same command again.')
}
