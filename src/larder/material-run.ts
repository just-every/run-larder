import { commandTime } from './clock'
import { materialPassLimit, netMaterialPass } from './material-dates'
import type { Actor, State } from './model'
import { Problem, fail, forbidden } from './problem'
import { isScoped } from './scope'
import { authority, commit, load, saved } from './storage'

const roles = ['owner', 'manager', 'planner']
export const canRunMaterials = (actor: Actor) => roles.includes(actor.role) && !actor.agentDoor && !isScoped(actor)
export const materialRunCommands = ['plan.run.start', 'plan.run.cancel', 'plan.run.advance']
export const materialRunCron = '* * * * *'

type Status = 'queued' | 'running' | 'completed' | 'cancelled' | 'stale' | 'failed'
type Progress = {
  status: Status
  asOf: string
  inputVersion: number
  startedAt: string
  updatedAt: string
  passesCompleted: number
  passLimit: number
  proven: string[]
  message: string | null
}
type StoredRun = { id: string; version: number; requestedBy: string; session: string | null; progress: string; shortages?: string | null }
type MaterialRequirement = ReturnType<typeof netMaterialPass>['plan']['requirements'][number]
type Shortage = Pick<MaterialRequirement, 'itemId' | 'reference' | 'kind' | 'requiredBy' | 'shortage' | 'supply'>
const active = (status: Status) => status === 'queued' || status === 'running'
const stale = (progress: Progress, version: number, asOf: string) => progress.inputVersion !== version || progress.asOf !== asOf
const staleMessage = 'Planning records or the UTC planning day changed. Start a new run for current results.'
const maxResultBytes = 1024 * 1024

// Business archives retain the checkpoint itself. Only a locally authorized start can bind a session.
export function restoreMaterialRun(db: D1Database, run: { id: string; version: number; requestedBy: string; progress: Progress; shortages: Shortage[] | null }) {
  const progress = run?.progress
  if (!run || Object.keys(run).some(key => !['id', 'version', 'requestedBy', 'progress', 'shortages'].includes(key))
    || typeof run.id !== 'string' || !Number.isSafeInteger(run.version) || run.version < 1 || typeof run.requestedBy !== 'string'
    || !progress || !['queued', 'running', 'completed', 'cancelled', 'stale', 'failed'].includes(progress.status)
    || ![progress.asOf, progress.startedAt, progress.updatedAt].every(value => typeof value === 'string')
    || ![progress.inputVersion, progress.passesCompleted, progress.passLimit].every(value => Number.isSafeInteger(value) && value >= 0)
    || !Array.isArray(progress.proven) || !progress.proven.every(id => typeof id === 'string')
    || (progress.message !== null && typeof progress.message !== 'string')
    || (progress.status === 'completed' ? !Array.isArray(run.shortages) || !run.shortages.every(row => row &&
      [row.itemId, row.reference, row.kind, row.requiredBy, row.shortage, row.supply].every(value => typeof value === 'string'))
      : run.shortages !== null)) fail('ARCHIVE', 'The archived material run has an unsupported checkpoint or result.')
  return db.prepare(`INSERT INTO larder_material_run(slot,id,version,requested_by,progress,shortages) VALUES(1,?,?,?,?,?)`)
    .bind(run.id, run.version, run.requestedBy, JSON.stringify(progress), run.shortages && JSON.stringify(run.shortages))
}

function requirePlanner(actor: Actor) {
  if (!canRunMaterials(actor)) forbidden('Company-wide material runs require an owner, manager or planner with unrestricted access.')
}

async function readRun(db: D1Database) {
  return db.prepare(`SELECT r.id, r.version, r.requested_by AS requestedBy, b.actor AS session, r.progress
    FROM larder_material_run r LEFT JOIN larder_material_run_session b ON b.run_id=r.id WHERE r.slot=1`).first<StoredRun>()
}

function runView(run: Pick<StoredRun, 'id' | 'version'>, progress: Progress, version: number, now: string, bound: boolean) {
  const { proven, ...info } = progress
  const outdated = stale(progress, version, now.slice(0, 10))
  return {
    id: run.id, version: run.version, ...info,
    ...(active(progress.status) && outdated ? { status: 'stale' as const, message: staleMessage } : {}),
    ...(active(progress.status) && !bound ? { status: 'restored' as const, message: 'This unfinished run was restored. Start a new run to plan with current authority.' } : {}),
    stale: outdated, provenJobs: proven.length,
  }
}

export async function materialRunRead(db: D1Database, actor: Actor) {
  requirePlanner(actor)
  const now = commandTime(), guard = authority(actor)
  const [access, runs] = await db.batch([
    db.prepare(`SELECT (${guard.sql}) AS live, EXISTS(
      SELECT 1 FROM larder_records WHERE kind='countSessions' AND json_extract(data,'$.counterId')=?
      AND json_extract(data,'$.status')<>'complete' AND json_extract(data,'$.scheduledOn')<=?) AS blind`).bind(...guard.params, actor.id, now.slice(0, 10)),
    db.prepare(`SELECT r.id, r.version, r.progress, r.shortages, EXISTS(SELECT 1 FROM larder_material_run_session b WHERE b.run_id=r.id) AS bound,
      (SELECT version FROM larder_meta WHERE id=1) AS inputVersion FROM larder_material_run r WHERE r.slot=1`),
  ])
  const permission = access.results[0] as { live: number; blind: number } | undefined
  if (permission?.live !== 1) throw new Problem('AUTH', 'Your session or role changed. Sign in again.', null, 401)
  if (permission.blind === 1) forbidden('Finish your assigned blind count before reading material runs.')
  const run = runs.results[0] as (StoredRun & { inputVersion: number; bound: number }) | undefined
  if (!run) return null
  return { ...runView(run, JSON.parse(run.progress), run.inputVersion, now, Boolean(run.bound)), shortages: run.shortages ? JSON.parse(run.shortages) as Shortage[] : null }
}

async function advance(db: D1Database, session: string, progress: Progress, s: State, now: string) {
  const requester: Actor = JSON.parse(session)
  const guard = authority(requester)
  const live = (await db.prepare(`SELECT CASE WHEN (${guard.sql}) THEN 1 ELSE 0 END AS ok`).bind(...guard.params).first<{ ok: number }>())?.ok === 1
  const next: Progress = { ...progress, updatedAt: now }
  let shortages: string | null = null
  if (!live) {
    next.status = 'failed'
    next.message = 'The requester no longer has the session or permissions used to start this run. Start a new run after signing in.'
  } else if (stale(progress, s.version, now.slice(0, 10))) {
    next.status = 'stale'
    next.message = staleMessage
  } else {
    try {
      const pass = netMaterialPass(s, progress.asOf, progress.proven)
      next.passesCompleted++
      next.proven = pass.feasible
      if (pass.next && next.passesCompleted < progress.passLimit) {
        next.status = 'running'
      } else {
        const rows = pass.plan.requirements.filter(r => r.shortage !== '0').map(({ itemId, reference, kind, requiredBy, shortage, supply }): Shortage => ({ itemId, reference, kind, requiredBy, shortage, supply }))
        shortages = JSON.stringify(rows)
        if (new TextEncoder().encode(shortages).length > maxResultBytes) {
          shortages = null
          next.status = 'failed'
          next.message = 'The dated shortage results exceed the 1 MiB run limit.'
        } else next.status = 'completed'
      }
    } catch (error) {
      next.status = 'failed'
      next.message = error instanceof Problem ? error.message : 'Material planning could not complete this pass. Start a new run to try again.'
    }
  }
  // Recheck against the live clock at write time. A concurrent command,
  // cancellation or role change leaves the checkpoint intact.
  const current = authority(requester)
  return { next, shortages, fence: { sql: `(SELECT version FROM larder_meta WHERE id=1)=? AND (${current.sql})=?`, params: [s.version, ...current.params, Number(live)] } }
}

export async function runDueMaterialPlan(db: D1Database) {
  const run = await readRun(db)
  if (!run?.session) return
  const progress: Progress = JSON.parse(run.progress)
  if (!active(progress.status)) return
  const { next, shortages, fence } = await advance(db, run.session, progress, await load(db), commandTime())
  await db.prepare(`UPDATE larder_material_run SET version=version+1, progress=?, shortages=?
    WHERE slot=1 AND id=? AND version=? AND ${fence.sql}`).bind(JSON.stringify(next), shortages, run.id, run.version, ...fence.params).run()
}

async function materialRunCommand(db: D1Database, actor: Actor, commandId: string, type: string, digest: string, payload: { runId?: unknown }, before: State) {
  const now = commandTime()
  const asOf = now.slice(0, 10)
  const current = await readRun(db)
  const previous: Progress | null = current ? JSON.parse(current.progress) : null
  let chosen: StoredRun, progress: Progress, shortages: string | null = null
  let fence = { sql: '1', params: [] as unknown[] }
  if (type === 'plan.run.start') {
    if (current?.session && previous && active(previous.status) && !stale(previous, before.version, asOf)) fail('STATE', 'A dated material run is already in progress.')
    chosen = { id: crypto.randomUUID(), version: 1, requestedBy: actor.id, session: JSON.stringify({ ...actor, name: '' }), progress: '' }
    progress = { status: 'queued', asOf, inputVersion: before.version, startedAt: now, updatedAt: now, passLimit: materialPassLimit(before), passesCompleted: 0, proven: [], message: null }
  } else {
    if (!current || !previous || current.id !== payload.runId) throw new Problem('NOT_FOUND', 'Choose the current dated material run.', null, 404)
    if (!current.session) return fail('STATE', 'Start a new material run after restore.')
    if (!active(previous.status)) fail('STATE', 'This dated material run has finished.')
    chosen = { ...current, version: current.version + 1 }
    if (type === 'plan.run.cancel') progress = { ...previous, status: 'cancelled', updatedAt: now }
    else {
      const step = await advance(db, current.session, previous, before, now)
      progress = step.next
      shortages = step.shortages
      fence = step.fence
    }
  }
  const guard = current
    ? { sql: 'EXISTS(SELECT 1 FROM larder_material_run WHERE slot=1 AND id=? AND version=?)', params: [current.id, current.version] }
    : { sql: 'NOT EXISTS(SELECT 1 FROM larder_material_run WHERE slot=1)', params: [] }
  const statements = [
    db.prepare(`INSERT INTO larder_guard(id,ok) VALUES(?,CASE WHEN ${guard.sql} AND ${fence.sql} THEN 1 ELSE 0 END)`).bind(crypto.randomUUID(), ...guard.params, ...fence.params),
    db.prepare(`INSERT INTO larder_material_run(slot,id,version,requested_by,progress,shortages) VALUES(1,?,?,?,?,?)
      ON CONFLICT(slot) DO UPDATE SET id=excluded.id, version=excluded.version, requested_by=excluded.requested_by, progress=excluded.progress, shortages=excluded.shortages`)
      .bind(chosen.id, chosen.version, chosen.requestedBy, JSON.stringify(progress), shortages),
  ]
  if (type === 'plan.run.start') statements.push(
    db.prepare(`INSERT INTO larder_material_run_session(slot,run_id,actor) VALUES(1,?,?)
      ON CONFLICT(slot) DO UPDATE SET run_id=excluded.run_id, actor=excluded.actor`).bind(chosen.id, chosen.session),
  )
  return commit(db, { s: before, actor, commandId, now, attachments: [] }, before, type, digest, runView(chosen, progress, before.version, now, true), [], undefined, statements)
}

export async function executeMaterialRunCommand(db: D1Database, actor: Actor, commandId: string, type: string, digest: string, payload: { runId?: unknown }) {
  requirePlanner(actor)
  for (let attempt = 0; attempt < 8; attempt++) {
    const replay = await saved(db, commandId, digest, actor)
    if (replay) return replay
    try {
      return await materialRunCommand(db, actor, commandId, type, digest, payload, await load(db))
    } catch (error) {
      // A duplicate identity or a guarded write raced with this attempt.
      const replay = await saved(db, commandId, digest, actor)
      if (replay) return replay
      if (!/CHECK constraint failed/.test(String((error as Error)?.message))) throw error
      const a = authority(actor)
      if ((await db.prepare(`SELECT CASE WHEN (${a.sql}) THEN 1 ELSE 0 END AS ok`).bind(...a.params).first<{ ok: number }>())?.ok !== 1)
        throw new Problem('AUTH', 'Your session or role changed. Sign in again.', null, 401)
    }
  }
  return fail('BUSY', 'The dated material run changed repeatedly. Send the same command again.')
}
