import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { cents, decimal, times } from '../decimal'
import { date, list, row, text, type Context, type Row, type State } from '../model'
import { fail } from '../problem'
import { gateCommand } from '../scope-gate'
import { move } from '../stock'
import { mapKatana, type KatanaPlan, type Options, type Team } from './map'
import { groupBy, readCapture, sourceKey, type File } from './capture'

export const KATANA_MAPPING = 'katana-api-v1'
const LIMIT = 512 * 1024

export async function nativeTeam(env: Bindings): Promise<Team> {
  const result = await env.DB.prepare('SELECT id,email,display_name AS name,status,version FROM oa_operators').all<Team['existing'][number]>()
  return { existing: result.results, allowList: env.AUTH_ALLOW_LIST?.split(',').map(e => e.trim().toLowerCase()).filter(Boolean) }
}

export function stageKatana(s: State, batch: Pick<Row, string>, team: Team, now: string) {
  const plan = mapKatana(s, batch.files, batch.options, team, now)
  const total = plan.openings.reduce((sum, l) => sum + times(decimal(l.quantity), decimal(l.unitCost)), 0n)
  const valuation = plan.receipt.inventory?.input ? { larder: { totalUsd: cents(total) }, carriedOnly: true } : null
  return { plan, valuation, fingerprint: sha256(canonicalJson({ plan, files: batch.files.map((f: any) => f.sha256), options: batch.options })) }
}

export function previewKatana(c: Context, p: any, team: Team) {
  const input = list<File>(p.files, 'files', 64).map(f => ({
    name: text(f?.name, 'file name', 120),
    content: typeof f?.content === 'string' ? f.content : fail('KIT_FILE', 'Each Katana file needs its original JSON text.'),
  }))
  if (p.sourceCurrency !== 'USD') fail('INPUT', 'Declare USD as the Katana factory base currency. Other base currencies need a reviewed conversion.')
  if (new Set(input.map(f => f.name)).size !== input.length) fail('KIT_FILE', 'Use distinct filenames for capture pages.')
  if (input.reduce((sum, f) => sum + new TextEncoder().encode(f.content).length, 0) > LIMIT) fail('KIT_SIZE', 'A Katana capture is limited to 512 KiB of original JSON.')
  const files = readCapture(input.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))).files
  const roleEntries = p.roles ?? {}
  if (!roleEntries || typeof roleEntries !== 'object' || Array.isArray(roleEntries)) fail('INPUT', 'Supply role selections by Katana user ID.')
  const entries = Object.entries(roleEntries)
  if (entries.length > 500 || entries.some(([id, role]) => !sourceKey(id) || typeof role !== 'string')) fail('INPUT', 'Supply role selections by Katana user ID.')
  const options: Options = {
    countedOn: p.opening ? date(p.opening.countedOn, 'stock count date') : '',
    countedBy: p.opening ? text(p.opening.countedBy, 'counted by', 120) : '',
    roles: Object.fromEntries(entries) as Options['roles'],
  }
  const captureId = sha256(canonicalJson({ files: files.map(({ name, sha256 }) => [name, sha256]), options }))
  const same = c.s.imports.find(b => b.kit === 'katana' && b.captureId === captureId && ['committed', 'restored'].includes(b.status))
  if (same) {
    checkRestoredTeam(same, team)
    return same
  }
  const data = { kit: 'katana', label: text(p.label, 'label', 200), mappingVersion: KATANA_MAPPING, files, options, captureId, hasUsers: files.some(f => f.model === 'users') }
  const { plan, valuation, fingerprint } = stageKatana(c.s, data, team, c.now)
  const preview = c.s.imports.find(b => b.kit === 'katana' && b.captureId === captureId && b.fingerprint === fingerprint && b.status === 'previewed')
  if (preview) return preview
  return row(c, 'imports', { ...data, plan, valuation, fingerprint, receipt: plan.receipt, carried: plan.carried, counts: Object.fromEntries(Object.entries(plan.receipt).map(([entity, n]) => [entity, n.carried])), rejected: plan.rejected, notes: plan.notes, skipped: [], unsupported: [], status: 'previewed', preparedBy: c.actor.id })
}

// A business archive preserves role history but cannot restore native sign-ins.
export function checkRestoredTeam(batch: Row, team: Team) {
  if (batch.status !== 'restored' || !batch.hasUsers) return
  const people = new Map(team.existing.map(p => [p.id, p]))
  const missing = [...batch.plan.members, ...batch.plan.linkedPeople].filter(p => {
    const person = people.get(p.id)
    return person?.status !== 'active' || person.email !== p.email
  })
  if (missing.length) fail('RESTORED_TEAM', 'This historical receipt includes people whose native accounts were not restored. Recover the installation checkpoint or reconcile these identities with the owner.', { sourceIds: missing.map(p => p.sourceId) })
}

export function applyKatana(c: Context, batch: Row, plan: KatanaPlan) {
  for (const { kind, data } of plan.records) {
    if (kind === 'salesOrders') gateCommand(c.actor, 'so.confirm', {})
    if (kind === 'purchaseOrders' && data.status !== 'draft') gateCommand(c.actor, 'po.approve', {})
    row(c, kind, { ...data, importId: batch.id, ...(kind === 'salesOrders' || kind === 'purchaseOrders' ? { preparedBy: c.actor.id } : {}) })
  }
  for (const member of plan.members) row(c, 'roles', { id: member.id, role: member.role, importId: batch.id })
  for (const [id, lines] of groupBy(plan.openings, l => l.openingId)) {
    const opening = row(c, 'openings', { id, reference: `Katana ${lines[0]!.inventoryId}`, locationId: lines[0]!.locationId,
      countedOn: batch.options.countedOn, countedBy: batch.options.countedBy, valuationBasis: 'source-average-cost', importId: batch.id,
      lines: lines.map(({ itemId, quantity, unitCost, lotId, sourceId }) => ({ itemId, quantity, unitCost, lotId, sourceId })),
    })
    for (const l of lines) move(c, { ...l, quantity: decimal(l.quantity), unitCost: decimal(l.unitCost), kind: 'opening', documentKind: 'openings', documentId: opening.id,
      reason: `Katana opening stock counted on ${batch.options.countedOn}`, importId: batch.id,
    })
  }
  for (const order of plan.records.filter(r => r.kind === 'purchaseOrders' && r.data.status !== 'draft')) {
    const po = c.s.purchaseOrders.find(p => p.id === order.data.id)!
    const approval = row(c, 'approvals', { subjectKind: 'purchaseOrders', subjectId: po.id, subjectVersion: po.version, decision: 'approved',
      role: c.actor.role, note: 'Accepted the open Katana purchase order with the move-in.', importId: batch.id,
      terms: structuredClone({ supplierId: po.supplierId, lines: po.lines, expectedDate: po.expectedDate, exposure: po.exposure, currency: po.currency, supplier: po.supplierSnapshot }),
    })
    po.approvalId = approval.id
    po.approvedBy = c.actor.id
  }
}

export function katanaReview(batch: Row, owner: boolean) {
  const { plan, options: _options, ...rest } = batch
  const team = owner ? [
    ...plan.members.map(({ sourceId, name, email, role }: KatanaPlan['members'][number]) => ({ sourceId, name, email, role })),
    ...plan.linkedPeople.map(({ sourceId, name, email }: KatanaPlan['linkedPeople'][number]) => ({ sourceId, name, email, role: 'Keep existing role' })),
  ] : []
  return { ...rest, team, files: batch.files.map(({ content: _content, ...file }: File) => file) }
}
