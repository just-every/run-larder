// Schedule: where the shop starts each shift. The chart and the selected job's panel share one plan, computed
// from the records on every load; a planner's reschedule proposal is drawn as ghosts until a person decides.
import { Capacity } from './capacity'
import { Maintenance } from '../maintenance'
import { useEffect, useRef, useState } from 'react'
import { rows } from '../api'
import type { Larder } from '../app'
import type { Mode } from '../shell'
import { Card } from '../controls'
import { Icon } from '../icons'
import { clock, dayName } from '../format'
import { Agenda, Gantt } from './gantt'
import { JobPanel, Worklog } from './panel'
import { addDays, openWork, schedule, SHIFT, startOfDay } from './plan'
import { coveredBy } from '../supply'

export function Schedule({ larder, mode }: { larder: Larder; mode: Mode }) {
  const s = larder.state!, now = new Date()
  const [offset, setOffset] = useState(0), [picked, setPicked] = useState<string>()
  function showSection(section: HTMLElement | null) {
    section?.focus({ preventScroll: true })
    section?.scrollIntoView()
  }
  const capacity = useRef<HTMLDetailsElement>(null), maintenance = useRef<HTMLDivElement>(null)
  function showCapacity() {
    if (!capacity.current) return
    capacity.current.open = true
    showSection(capacity.current.querySelector('summary'))
  }
  useEffect(() => {
    function followLink() {
      if (location.hash === '#schedule/capacity') showCapacity()
      if (location.hash === '#schedule/maintenance') showSection(maintenance.current)
    }
    followLink()
    window.addEventListener('hashchange', followLink)
    return () => window.removeEventListener('hashchange', followLink)
  }, [])
  const span = mode === 'week' ? 7 : 1, from = addDays(startOfDay(now), offset), last = addDays(from, span - 1)
  const plan = schedule(s, now)
  const proposal = rows(s, 'proposals').find(p => p.status === 'awaiting approval' && p.kind === 'reschedule' && !p.context?.capacity)
  const changes = Object.fromEntries((proposal?.plan.changes ?? []).map((ch: any) => [ch.workOrderId, { plannedStart: ch.plannedStart, ...(Number.isSafeInteger(ch.priority) ? { priority: ch.priority } : {}) }]))
  const proposed = proposal ? schedule(s, now, changes) : undefined
  const ghosts = proposed ? proposed.ops.filter(o => o.workOrder.id in changes) : []
  const moving = new Set(Object.keys(changes))
  const due = new Map(openWork(s).flatMap(w => { const d = coveredBy(s, w, plan); return d ? [[w.id, d] as const] : [] }))
  const fallback = Object.keys(changes)[0] ?? (plan.ops.find(o => o.late || o.short) ?? plan.ops[0])?.workOrder.id
  const selected = plan.ops.some(o => o.workOrder.id === picked) ? picked : fallback
  const job = plan.ops.find(o => o.workOrder.id === selected)?.workOrder
  const to = addDays(from, span), inSpan = plan.ops.some(o => o.end > from && o.start < to), next = plan.ops.filter(o => o.start >= to).sort((a, b) => a.start.getTime() - b.start.getTime())[0]
  const hours = (h: number) => clock(new Date(2026, 0, 1, h)).replace(':00', '')
  return <div className="page schedule">
    <header className="page-head schedule-head">
      <h1>Schedule</h1>
      <div className="range">
        <p className="num">{mode === 'week' ? `${dayName(from)} – ${dayName(last)}, ${last.getFullYear()}` : `${dayName(from)}, ${from.getFullYear()}`}</p>
        <div className="paired"><button type="button" className="button icon-only has-tooltip" aria-label={`Previous ${mode}`} aria-describedby="schedule-previous-tooltip" onClick={() => setOffset(offset - span)}><Icon name="back" /><span className="control-tooltip" id="schedule-previous-tooltip" role="tooltip">Previous {mode}</span></button><button type="button" className="button icon-only has-tooltip" aria-label={`Next ${mode}`} aria-describedby="schedule-next-tooltip" onClick={() => setOffset(offset + span)}><Icon name="chevron" /><span className="control-tooltip" id="schedule-next-tooltip" role="tooltip">Next {mode}</span></button></div>
        <button type="button" className="button" disabled={offset === 0} onClick={() => setOffset(0)}>Today</button>
      </div>
    </header>
    <div className="schedule-tools">
      <p><strong>Work center load</strong> · Weekday shift estimate</p>
      <div>
        <button type="button" className="button" aria-controls="capacity-tools" onClick={showCapacity}>Finite capacity</button>
        <button type="button" className="button" onClick={() => showSection(maintenance.current)}>Maintenance</button>
      </div>
    </div>
    {plan.centers.length === 0 ? <Card title="Nothing scheduled yet" className="schedule-empty">
      <p>The schedule lays out draft and released work orders by work center, from the routing on each item's bill of materials: one line per step with its work center and minutes for each unit.</p>
      <div className="actions"><a className="button primary" href="#make/boms">Add a routing</a><a className="button" href="#make/wo">Draft a work order</a></div>
    </Card> : <div className={`schedule-grid ${job && job.id in changes ? 'deciding' : ''}`}>
      <div className="schedule-main">
        {!inSpan && <p className="schedule-quiet" role="status"><strong>Nothing planned {mode === 'week' ? `${dayName(from)} – ${dayName(last)}` : `on ${dayName(from)}`}.</strong> {plan.ops.length === 0 ? 'No work order is open.' : next ? `The next step starts ${dayName(next.start)}.` : ''} <a href="#make/wo">Work orders</a></p>}
        <Gantt plan={plan} ghosts={ghosts} moving={moving} due={due} from={from} mode={mode} now={now} selected={selected} onSelect={setPicked} />
        <Agenda plan={plan} ghosts={ghosts} due={due} from={from} mode={mode} selected={selected} onSelect={setPicked} />
        <p className="schedule-note">Each work center runs one weekday shift, {hours(SHIFT.start)} to {hours(SHIFT.end)}; steps run in priority order, one job at a time.</p>
        {openWork(s).some(w => w.operationStates?.some((t: any) => t.progress || t.downtime?.length)) && <p className="schedule-note">Reported job minutes and estimated resume times update this plan. A paused operation remains paused until an explicit resume; progress reports never post output or change customer promises.</p>}
        <Worklog s={s} />
      </div>
      <div className="schedule-side">
        {job && <JobPanel larder={larder} w={job} plan={plan} proposed={proposed} proposal={proposal} now={now} />}
      </div>
    </div>}
    <Capacity larder={larder} ref={capacity} />
    <div ref={maintenance} tabIndex={-1} className="schedule-maintenance"><Maintenance larder={larder} plan={plan} /></div>
  </div>
}
