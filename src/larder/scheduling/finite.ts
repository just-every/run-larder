// Read-only finite projection. Every occupied minute belongs to one named
// machine slot and one named live person; unconfigured work is never fabricated.
import { type Row, type State } from '../model'
import { decimal, format } from '../decimal'
import { activeBom } from '../bom'
import { deliveries } from '../sales-schedules'
import { commandTime } from '../clock'
import { canonicalJson } from '../../modules/import-kit/src/d1/index'
import { operationEffort, operationReady } from '../operation-effort'
import { predecessors } from '../operation-dependencies'
import { calendarMask, instant, integer, localGrid } from './calendars'

type Person = { id: string; name: string; role: string }
type Resource = { id: string; name: string; calendar: Row; available: Uint8Array; used: Uint8Array; capacity: number }
type Segment = { startsAt: string; endsAt: string }
export type ScheduledOperation = { key: string; workOrderId: string; reference: string; sequence: number; name: string; machineId: string; machine: string; machineSlot: number; operatorId: string; person: string; laborId: string; setupMinutes: number; runMinutes: number; queueMinutes: number; occupiedMinutes: number; startsAt: string; endsAt: string; intervals: Segment[]; predecessors: number[]; slackMinutes: number; critical: boolean; maintenanceIds: string[]; provisional: boolean; setupFamily: string; priorFamily: string; changeoverMinutes: number; cleanupMinutes: number; requiredTools: string[]; planningCost: string | null; comparisons: any[] }
const iso = (n: number) => new Date(n).toISOString()
const activeRoles = ['owner', 'manager', 'production', 'operator']
export function finitePlan(s: State, people: Person[], at = new Date().toISOString(), days = 14, options: { releaseBookings?: boolean } = {}) {
  const asOf = instant(at, 'plan start'), horizonDays = integer(days, 'plan horizon days', 1, 60)
  const from = Math.ceil(Date.parse(asOf) / 60000) * 60000, length = horizonDays * 1440, until = from + length * 60000
  const grids = new Map<string, ReturnType<typeof localGrid>>()
  const mask = (r: Row) => { if (!grids.has(r.timeZone)) grids.set(r.timeZone, localGrid(r.timeZone, from, length)); return calendarMask(r, grids.get(r.timeZone)!, from) }
  const machines: Resource[] = s.machineCalendars.flatMap(r => {
    const available = mask(r)
    // Open equipment holds remain a release gate after ETA. Any recovery beyond
    // that ETA is explicitly provisional, matching CAP-009's existing contract.
    for (const m of s.maintenance.filter(m => m.workCentre === r.name)) {
      const end = Date.parse(m.status === 'released' ? m.releasedAt : iso(until))
      for (let i = Math.max(0, Math.floor((Date.parse(m.startsAt) - from) / 60000)); i < length && from + i * 60000 < end; i++) available[i] = 0
    }
    return Array.from({ length: r.capacity }, (_, slot) => ({ id: `${r.id}:${slot + 1}`, name: r.name, calendar: r, available, used: new Uint8Array(length), capacity: 1 }))
  })
  const labor: Resource[] = s.laborCalendars.flatMap(r => {
    const available = mask(r)
    return r.operatorIds.flatMap((id: string) => {
      const person = people.find(p => p.id === id && activeRoles.includes(p.role))
      return person ? [{ id, name: person.name, calendar: r, available, used: new Uint8Array(length), capacity: r.capacity }] : []
    })
  })
  const families = new Map(machines.map(m => [m.id, m.calendar.sequencing?.initialFamily ?? ''])), machineCursor = new Map<string, number>()
  const operations: ScheduledOperation[] = [], unscheduled: any[] = [], jobs: any[] = [], protectionConflicts: string[] = []
  const pins = new Map<string, ScheduledOperation>()
  const bookings = s.scheduleBookings.filter(b => b.status === 'active' && (!options.releaseBookings || b.kind === 'quote-promise'))
  const quotePins = new Set(bookings.filter(b => b.kind === 'quote-promise').flatMap(b => b.operations.map((op: ScheduledOperation) => op.key)))
  const protectedPins = s.schedulePolicies[0]?.protectedOperations ?? []
  for (const op of [...bookings.flatMap(b => b.operations), ...protectedPins] as ScheduledOperation[]) pins.set(op.key, op)
  const fixed = new Map<string, ScheduledOperation>()
  const occupiedPins: ScheduledOperation[] = []
  for (const op of pins.values()) {
    const job = s.workOrders.find(w => w.id === op.workOrderId && ['draft','released'].includes(w.status))
    if (!job || job.operationStates?.some((t: any) => t.sequence === op.sequence && t.status === 'done')) continue
    const quote = quotePins.has(op.key)
    const crossesWindow = quote && (Date.parse(op.startsAt) < from || Date.parse(op.endsAt) > until)
    const m = machines.find(m => m.calendar.id === op.machineId && Number(m.id.split(':').at(-1)) === op.machineSlot), l = labor.find(l => l.id === op.operatorId && l.calendar.id === op.laborId)
    const slots = op.intervals.flatMap(span => {
      const start = (Date.parse(span.startsAt) - from) / 60000, end = (Date.parse(span.endsAt) - from) / 60000
      const a = quote ? Math.max(start, 0) : start, b = quote ? Math.min(end, length) : end
      return Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i)
    })
    if (quote && !slots.length) continue
    const valid = m && l && slots.length && slots.every(i=>Number.isInteger(i) && i>=0 && i<length && m.available[i] && !m.used[i] && l.available[i] && l.used[i]!<l.capacity)
    if (!valid) { protectionConflicts.push(op.key); continue }
    for(const i of slots){m.used[i]=1;l.used[i]=l.used[i]!+1}
    // A partial view still holds the remaining minutes of a committed
    // operation. Only a complete interval proves a finish inside this window.
    occupiedPins.push(op)
    if (!crossesWindow) fixed.set(op.key, op)
  }
  // Sequence-configured slots advance in temporal order. Never backfill a
  // different family before a later operation whose changeover was reviewed.
  for (const op of occupiedPins.sort((a,b)=>a.endsAt.localeCompare(b.endsAt))) {
    const id = `${op.machineId}:${op.machineSlot}`
    machineCursor.set(id,Date.parse(op.endsAt)); families.set(id,op.setupFamily || op.priorFamily)
  }
  const work = s.workOrders.filter(w => ['draft', 'released'].includes(w.status)).sort((a, b) => Number(Boolean(b.operationStates?.some((t: any) => ['running','paused'].includes(t.status)))) - Number(Boolean(a.operationStates?.some((t: any) => ['running','paused'].includes(t.status)))) || (a.rank ?? 1000001) - (b.rank ?? 1000001) || (b.priority ?? 0) - (a.priority ?? 0) || a.requiredBy.localeCompare(b.requiredBy) || a.reference.localeCompare(b.reference))
  for (const w of work) {
    const routing: any[] = w.status === 'released' ? w.routing ?? [] : (w.engineeringBomId ? s.boms.find(b => b.id === w.engineeringBomId) : activeBom(s, w.itemId))?.routing ?? []
    const placed = new Map<number, ScheduledOperation>(), blocked = new Set<number>(), complete = new Set<number>((w.operationStates ?? []).filter((t: any) => t.status === 'done').map((t: any) => t.sequence))
    const readyDate = Math.max(from, w.planningMaterialReadyAt ? Date.parse(w.planningMaterialReadyAt) : from, Date.parse((w.plannedStart || asOf.slice(0, 10)) + 'T00:00Z'), ...s.boms.filter(b => Object.values(w.engineeringBomIds ?? {}).includes(b.id)).map(b => Date.parse((b.effectiveOn ?? asOf.slice(0, 10)) + 'T00:00Z')))
    if (!routing.length) unscheduled.push({ workOrderId: w.id, reference: w.reference, sequence: null, reason: 'No routing on this job.' })
    for (const step of [...routing].sort((a, b) => a.sequence - b.sequence)) {
      if (complete.has(step.sequence)) continue
      const key = `${w.id}:${step.sequence}`, previous = predecessors(step), task = w.operationStates?.find((t: any) => t.sequence === step.sequence)
      if (w.planningMaterialBlock) {blocked.add(step.sequence);unscheduled.push({key,workOrderId:w.id,reference:w.reference,sequence:step.sequence,reason:w.planningMaterialBlock});continue}
      if (pins.has(key)) {
        const pinned=fixed.get(key)
        const machine=pinned&&machines.find(m=>m.calendar.id===pinned.machineId), person=pinned&&labor.find(l=>l.id===pinned.operatorId&&l.calendar.id===pinned.laborId)
        const earliest=Math.max(readyDate,operationReady(w,step,new Date(asOf))?.getTime()??from,...previous.map(n=>Date.parse(placed.get(n)?.endsAt??asOf)))+(step.queueMinutes??0)*60000
        const qualified=pinned&&machine&&person&&!previous.some(n=>blocked.has(n))&&Date.parse(pinned.startsAt)>=earliest&&(step.eligibleCentres?.length?step.eligibleCentres:[step.workCentre]).includes(pinned.machine)&&(step.requiredSkills??[]).every((skill:string)=>person.calendar.skills.includes(skill))&&(step.requiredTools??[]).every((tool:string)=>machine.calendar.sequencing?.tools.includes(tool))&&(!w.scheduleChoices?.[step.sequence]||w.scheduleChoices[step.sequence]===pinned.machine)
        if(qualified){const op=structuredClone(pinned);placed.set(step.sequence,op);operations.push(op)}
        else {blocked.add(step.sequence);unscheduled.push({key,workOrderId:w.id,reference:w.reference,sequence:step.sequence,reason:'Protected or booked interval is unavailable; explicit review required.'})}
        continue
      }
      const eligible = step.eligibleCentres?.length ? step.eligibleCentres : [step.workCentre]
      const choice = w.scheduleChoices?.[step.sequence]
      const centers = machines.filter(m => eligible.includes(m.name) && (!task?.workCentre || task.workCentre === m.name) && (!choice || choice === m.name) && (step.requiredTools ?? []).every((tool: string) => m.calendar.sequencing?.tools.includes(tool)))
      const peopleFor = labor.filter(l => (step.requiredSkills ?? []).every((skill: string) => l.calendar.skills.includes(skill)) && (!task?.assignment || task.assignment.operatorId === l.id))
      let reason = previous.some(n => blocked.has(n)) ? 'Predecessor is unscheduled.' : !centers.length ? 'No configured eligible machine.' : !peopleFor.length ? 'No live qualified person with a calendar.' : ''
      const ready = Math.max(readyDate, operationReady(w, step, new Date(asOf))?.getTime() ?? from, ...previous.map(n => Date.parse(placed.get(n)?.endsAt ?? asOf))) + (step.queueMinutes ?? 0) * 60000
      let best: { m: Resource; l: Resource; slots: number[]; duration: number; transition: any; priorFamily: string } | undefined
      if (!reason) for (const m of centers) for (const l of peopleFor) {
        // Queue time is elapsed waiting before resource occupation; efficiency
        // scales remaining setup/run effort, conservatively rounded to minutes.
        const effort = Math.max(0, operationEffort(w, step) - (task?.progress ? 0 : (step.queueMinutes ?? 0)))
        if (m.calendar.sequencing && !step.setupFamily) continue
        const priorFamily = families.get(m.id) ?? '', family = step.setupFamily ?? ''
        const transition = family && family !== priorFamily ? m.calendar.sequencing?.changeovers.find((t: any) => t.from === priorFamily && t.to === family) : { minutes: 0, cleanupMinutes: 0 }
        // A configured sequence family needs an explicit qualified transition.
        if (family && !transition) continue
        const duration = Math.max(1, Math.ceil((effort + (transition?.minutes ?? 0) + (transition?.cleanupMinutes ?? 0)) * 100 / m.calendar.efficiency)), slots: number[] = []
        for (let i = Math.max(0, Math.ceil((Math.max(ready, m.calendar.sequencing ? machineCursor.get(m.id) ?? from : from) - from) / 60000)); i < length; i++) {
          if (best && i > best.slots[best.slots.length - 1]!) break
          if (m.available[i] && !m.used[i] && l.available[i] && l.used[i]! < l.capacity) slots.push(i)
          if (slots.length === duration) break
        }
        if (slots.length === duration && (!best || slots[slots.length - 1]! < best.slots[best.slots.length - 1]!)) best = { m, l, slots, duration, transition, priorFamily }
      }
      if (!best) { reason ||= 'No joint machine/person capacity within the planning horizon.'; blocked.add(step.sequence); unscheduled.push({ key, workOrderId: w.id, reference: w.reference, sequence: step.sequence, name: step.name, reason }); continue }
      const { m, l, slots, duration, transition, priorFamily } = best, intervals: Segment[] = []
      for (const i of slots) {
        m.used[i] = 1; l.used[i] = l.used[i]! + 1
        const startsAt = iso(from + i * 60000), endsAt = iso(from + (i + 1) * 60000), last = intervals[intervals.length - 1]
        if (last?.endsAt === startsAt) last.endsAt = endsAt; else intervals.push({ startsAt, endsAt })
      }
      const startsAt = intervals[0]!.startsAt, endsAt = intervals[intervals.length - 1]!.endsAt
      const maintenanceIds = [...new Set([...previous.flatMap(n => placed.get(n)?.maintenanceIds ?? []), ...s.maintenance.filter(x => x.status === 'unreleased' && x.workCentre === m.name && x.startsAt < endsAt).map(x => x.id)])]
      families.set(m.id, step.setupFamily ?? priorFamily); machineCursor.set(m.id,Date.parse(endsAt))
      const planningCost = m.calendar.sequencing ? format((BigInt(duration) * decimal(m.calendar.sequencing.planningHourlyCost) + 30n) / 60n) : null
      const comparisons = m.calendar.sequencing ? [{ kind: 'internal', occupiedMinutes: duration, cost: planningCost }, { kind: 'overtime', cost: m.calendar.sequencing.overtimeHourlyCost ? format((BigInt(duration) * decimal(m.calendar.sequencing.overtimeHourlyCost) + 30n) / 60n) : null, basis: 'Planning tariff only; no overtime authorization or added capacity.' }, { kind: 'outsource', cost: m.calendar.sequencing.outsourceCost, leadDays: m.calendar.sequencing.outsourceDays, basis: 'Recorded service quote only; separate BUY-004 authority and custody required.' }] : []
      const op: ScheduledOperation = { setupFamily: step.setupFamily ?? '', priorFamily, changeoverMinutes: transition?.minutes ?? 0, cleanupMinutes: transition?.cleanupMinutes ?? 0, requiredTools: step.requiredTools ?? [], planningCost, comparisons, key, workOrderId: w.id, reference: w.reference, sequence: step.sequence, name: step.name, machineId: m.calendar.id, machine: m.name, machineSlot: Number(m.id.split(':').at(-1)), operatorId: l.id, person: l.name, laborId: l.calendar.id, setupMinutes: step.setupMinutes ?? 0, runMinutes: step.runMinutes ?? step.minutes ?? 0, queueMinutes: step.queueMinutes ?? 0, occupiedMinutes: duration, startsAt, endsAt, intervals, predecessors: previous, slackMinutes: 0, critical: false, maintenanceIds, provisional: maintenanceIds.length > 0 }
      placed.set(step.sequence, op); operations.push(op)
    }
    const jobOps = [...placed.values()]
    const completed = routing.length > 0 && routing.every(step => complete.has(step.sequence))
    const completedTimes = routing.map(step => w.operationStates?.find((t: any) => t.sequence === step.sequence)?.completedAt)
    const recorded = completed && completedTimes.every(at => typeof at === 'string' && Number.isFinite(Date.parse(at))) ? completedTimes.sort().at(-1) : null
    if (completed && !recorded) unscheduled.push({ workOrderId: w.id, reference: w.reference, sequence: null, reason: 'Completed legacy operations have no recorded finish time; the job date is unproven.' })
    const incomplete = unscheduled.some(u => u.workOrderId === w.id)
    const endsAt = jobOps.length ? jobOps.map(o => o.endsAt).sort().at(-1)! : recorded ?? null
    // CPM over this job's dependency graph uses occupied effort. Contention,
    // calendars and waiting are shown separately by the actual projected dates.
    const earliest = new Map<number, number>(), latest = new Map<number, number>()
    for (const o of jobOps) earliest.set(o.sequence, Math.max(0, ...o.predecessors.map(n => earliest.get(n) ?? 0)) + o.queueMinutes + o.occupiedMinutes)
    const pathMinutes = Math.max(0, ...earliest.values())
    for (const o of [...jobOps].reverse()) {
      const next = jobOps.filter(n => n.predecessors.includes(o.sequence))
      const end = Math.min(pathMinutes, ...next.map(n => latest.get(n.sequence)! - n.occupiedMinutes - n.queueMinutes))
      latest.set(o.sequence, end); o.slackMinutes = Math.max(0, end - earliest.get(o.sequence)!); o.critical = o.slackMinutes === 0
    }
    const dueAt = w.requiredBy + 'T23:59:59.999Z'
    jobs.push({ workOrderId: w.id, reference: w.reference, completionKind: completed ? 'recorded' : 'projected', dueAt, endsAt: incomplete ? null : endsAt, projectedLastAt: endsAt, late: !incomplete && endsAt !== null && endsAt > dueAt, unscheduled: incomplete, provisional: jobOps.some(o => o.provisional), criticalPath: jobOps.filter(o => o.critical).map(o => o.key), pathMinutes, dueSlackMinutes: !incomplete && endsAt ? Math.floor((Date.parse(dueAt) - Date.parse(endsAt)) / 60000) : null })
  }
  const promises = s.salesOrders.filter(o => ['confirmed', 'part shipped'].includes(o.status)).flatMap(order => order.lines.flatMap((line: any) => deliveries(order, line).map(delivery => {
    const linked = work.filter(w => (w.quotePromise?.orderId === order.id && w.quotePromise?.lineId === line.id) || (w.datedPlan?.requirement.documentId === order.id && w.datedPlan?.requirement.lineId === line.id) || (w.itemId === line.itemId && (w.demandSources ?? []).some((source: any) => source.documentId === order.id)))
    return { orderId: order.id, reference: order.reference, lineId: line.id, itemId: line.itemId, promiseDate: delivery.date, quantity: delivery.quantity, workOrderIds: linked.map(w => w.id), operationKeys: operations.filter(o => linked.some(w => w.id === o.workOrderId)).map(o => o.key), basis: linked.length ? 'Recorded MRP demand links; inspect every linked operation and blockers. Capacity projection alone does not prove material, shipping or quantity coverage.' : 'No recorded open work link; this promise has no finite production proof.' }
  })))
  const loads = [...machines, ...labor].map(r => ({ kind: machines.includes(r) ? 'machine' : 'labor', id: r.id, calendarId: r.calendar.id, name: r.name, capacityMinutes: r.available.reduce((n, v) => n + v * r.capacity, 0), bookedMinutes: r.used.reduce((n, v) => n + v, 0) })).map(r => ({ ...r, percent: r.capacityMinutes ? Math.round(r.bookedMinutes / r.capacityMinutes * 1000) / 10 : 0 }))
  const bottleneck = loads.filter(l => l.bookedMinutes > 0).sort((a, b) => b.percent - a.percent || b.bookedMinutes - a.bookedMinutes || a.id.localeCompare(b.id))[0] ?? null
  return { protectionConflicts, version: s.version, asOf, startsAt: iso(from), endsAt: iso(until), horizonDays, today: asOf.slice(0, 10), promises, operations, jobs, unscheduled, lateJobs: jobs.filter(j => j.late).map(j => j.workOrderId), unscheduledJobs: jobs.filter(j => j.unscheduled).map(j => j.workOrderId), loads, bottleneck, counts: { late: jobs.filter(j => j.late).length, unscheduled: jobs.filter(j => j.unscheduled).length }, semantics: 'Read-only finite projection; intervals are occupied minutes, queue is elapsed before occupation; CPM slack uses dependency effort and due slack uses projected finish. Drafts do not book or approve execution. Unreleased maintenance recovery is provisional.' }
}


// GET provenance is computed from the current state, never copied from a
// retained scenario. Preparing or protecting an interval grants no adoption.
// Keep this separate from finitePlan: retained comparisons and their digests
// continue to describe the exact preview originally reviewed by a person.
export function finiteReadback(s: State, people: Person[], at = commandTime(), days = 14) {
  const plan = finitePlan(s, people, at, days)
  const horizon = { startsAt: plan.startsAt, endsAt: plan.endsAt, days: plan.horizonDays }
  const inputs = { inputVersion: s.version, asOf: plan.asOf }
  const intervalIdentity = (op: ScheduledOperation) => canonicalJson({
    key: op.key, workOrderId: op.workOrderId, sequence: op.sequence,
    machineId: op.machineId, machineSlot: op.machineSlot, laborId: op.laborId, operatorId: op.operatorId,
    startsAt: op.startsAt, endsAt: op.endsAt, occupiedMinutes: op.occupiedMinutes, intervals: op.intervals,
  })
  const routingBasis = (workOrderId: string, sequence: number | null) => {
    const work = s.workOrders.find(w => w.id === workOrderId)!
    const bom = work.status === 'released' ? undefined : work.engineeringBomId ? s.boms.find(b => b.id === work.engineeringBomId) : activeBom(s, work.itemId)
    const step = (work.status === 'released' ? work.routing : bom?.routing)?.find((r: any) => r.sequence === sequence)
    return { kind: work.status === 'released' ? 'pinned-work' : 'current-bom', workOrderVersion: work.version,
      bomId: work.status === 'released' ? work.bomId : bom?.id ?? null, revision: work.status === 'released' ? work.bomRevision : bom?.revision ?? null,
      sequence, requiredSkills: step?.requiredSkills ?? [], requiredTools: step?.requiredTools ?? [],
      eligibleCentres: step ? step.eligibleCentres?.length ? step.eligibleCentres : [step.workCentre] : [],
    }
  }
  const operationResults = plan.operations.map(op => {
    // Match both sides of the durable adoption link and exact occupancy.
    // Never infer adoption from an operation key, historical label or pin.
    const matches = s.scheduleBookings.filter(b => b.status === 'active' && Number.isSafeInteger(b.version) && b.version > 0
      && s.schedulePlans.some(p => p.id === b.planId && p.status === 'adopted' && p.bookingId === b.id && p.bookingVersion === b.version
        && p.after.operations.some((retained: ScheduledOperation) => intervalIdentity(retained) === intervalIdentity(op)))
      && b.operations.some((booked: ScheduledOperation) => intervalIdentity(booked) === intervalIdentity(op)))
    const booking = matches.length === 1 ? matches[0] : undefined
    const adoptedPlan = booking && s.schedulePlans.find(p => p.id === booking.planId)!
    return { key: op.key, workOrderId: op.workOrderId, sequence: op.sequence,
      machineId: op.machineId, machineSlot: op.machineSlot, laborId: op.laborId, operatorId: op.operatorId,
      startsAt: op.startsAt, endsAt: op.endsAt, occupiedMinutes: op.occupiedMinutes, intervals: op.intervals,
      ...inputs, kind: booking ? 'active-booking' : 'finite-projection', adopted: Boolean(booking), materialFeasibility: 'not-evaluated',
      booking: booking ? { id: booking.id, version: booking.version, planId: adoptedPlan!.id, planVersion: adoptedPlan!.version } : null,
      routingBasis: routingBasis(op.workOrderId, op.sequence),
    }
  })
  const failureCodes: Record<string, string> = {
    'No routing on this job.': 'NO_ROUTING',
    'Predecessor is unscheduled.': 'UNSCHEDULED_PREDECESSOR',
    'No configured eligible machine.': 'MISSING_MACHINE_CALENDAR',
    'No live qualified person with a calendar.': 'MISSING_QUALIFIED_PERSON_CALENDAR',
    'Protected or booked interval is unavailable; explicit review required.': 'UNAVAILABLE_PIN',
    'Completed legacy operations have no recorded finish time; the job date is unproven.': 'UNPROVEN_COMPLETION',
  }
  const unscheduled = plan.unscheduled.map(u => ({ ...u, code: failureCodes[u.reason] ?? (u.reason.endsWith('capacity within the planning horizon.') ? 'HORIZON_EXHAUSTED' : 'UNPROVEN_MATERIAL'), routingBasis: routingBasis(u.workOrderId, u.sequence) }))
  return { ...plan, unscheduled, provenance: { ...inputs, kind: 'finite-projection', adopted: false, materialFeasibility: 'not-evaluated', horizon, operations: operationResults },
    limitations: [
      'Capacity only: material feasibility, quality, source supply and customer promises require their own current evidence.',
      'Projected intervals and protected pins are not adopted bookings. Only an exact current active booking is identified on an operation.',
      'Missing eligible calendars, qualified live people and capacity within the bounded horizon remain explicit; no capacity outside the search is inferred.',
      'An active booking identifies retained internal intervals only; it grants no stock, overtime, spending or customer-promise authority.',
    ],
  }
}
