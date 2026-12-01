// FLOOR-002: clock time, recover refused stops and review corrections against the operation.
import { useState } from 'react'
import { maxRecoverySegments } from '../larder/time-clock-limits'
import { can, personName, rows, type Rec } from './api'
import type { Larder } from './app'
import { Chip, Choose, Field, Form, text } from './controls'
import { day, when, words } from './format'

const phases = ['setup', 'run', 'cleanup']
const reasons = ['breakdown', 'waiting-material', 'changeover', 'quality', 'break', 'other']
const hours = (e: Rec) => { const end = e.stoppedAt ? Date.parse(e.stoppedAt) : Date.now(), paused = (e.pauses ?? []).reduce((n: number, p: Rec) => n + Math.max(0, (p.stoppedAt ? Date.parse(p.stoppedAt) : end) - Date.parse(p.startedAt)), 0); return (Math.max(0, end - Date.parse(e.startedAt) - paused) / 3600000).toFixed(2) }
const iso = (local: string) => new Date(local).toISOString()

function RecoverClock({ larder, entry, sequence }: { larder: Larder; entry: Rec; sequence: number }) {
  const [count, setCount] = useState(1)
  return <Form title={`Step ${sequence} recover worked time`} submit="Submit worked segments" busy={larder.busy}
    note="Enter every period you worked in UTC, up to sixteen hours per segment. Leave out pauses and gaps. You can clock in again after a supervisor approves."
    onSubmit={d => larder.run('time.correct', {
      entryId: entry.id, reason: text(d, 'reason'),
      segments: Array.from({ length: count }, (_, i) => ({ startedAt: iso(`${text(d, `start.${i}`)}Z`), stoppedAt: iso(`${text(d, `stop.${i}`)}Z`) })),
    })}>
    <fieldset className="lines wide"><legend>Worked segments</legend>
      {Array.from({ length: count }, (_, i) => <div className="form-grid" key={i}>
        <Field label={`Segment ${i + 1} start (UTC)`} name={`start.${i}`} type="datetime-local" step="0.001" />
        <Field label={`Segment ${i + 1} stop (UTC)`} name={`stop.${i}`} type="datetime-local" step="0.001" />
      </div>)}
      <div className="actions">
        <button type="button" className="button" disabled={larder.busy || count === maxRecoverySegments} onClick={() => setCount(count + 1)}>Add worked segment</button>
        {count > 1 && <button type="button" className="button" disabled={larder.busy} onClick={() => setCount(count - 1)}>Remove last segment</button>}
      </div>
    </fieldset>
    <Field label="Recovery reason" name="reason" maxLength={400} />
  </Form>
}

function ClockMoment({ value, utc = false }: { value: string; utc?: boolean }) {
  return <time dateTime={value} title={value}>{utc ? value.replace('T', ' ').replace(/(\.000)?Z$/, ' UTC') : when(value)}</time>
}

export function TimeClock({ larder, w, sequence }: { larder: Larder; w: Rec; sequence: number }) {
  const s = larder.state!, all = rows(s, 'timeEntries'), entries = all.filter(e => e.workOrderId === w.id && e.sequence === sequence), live = (e: Rec) => ['open', 'paused'].includes(e.status)
  const mine = all.find(e => e.operatorId === s.actor.id && live(e)), here = mine && mine.workOrderId === w.id && mine.sequence === sequence
  const operate = can(s, ['manager', 'production', 'operator']), supervisor = can(s, ['manager'])
  const refused = (larder.details as { recoverEntryId?: string } | null)?.recoverEntryId
  const overlongIds: string[] = s.overlongClockIds ?? []
  const overlong = (e: Rec) => live(e) && (e.id === refused || overlongIds.includes(e.id))
  const pending = (e: Rec) => e.corrections?.some((c: Rec) => c.status === 'pending')
  const pendingRecovery = mine?.corrections?.some((c: Rec) => c.segments && c.status === 'pending')
  const correctable = entries.filter(e => (e.operatorId === s.actor.id || supervisor) && e.status !== 'withdrawn' && !overlong(e) && !pending(e))
  return <section aria-label={`Step ${sequence} time clock`}>
    <h4>Time clock</h4>
    {operate && w.status === 'released' && !mine && <div className="actions">{phases.map(phase => <button key={phase} type="button" className="button" disabled={larder.busy} onClick={() => larder.run('time.start', { workOrderId: w.id, sequence, phase })}>Clock {phase} on step {sequence}</button>)}</div>}
    {operate && w.status === 'released' && mine && !here && <p className="muted">Finish your clock on <a href={`#make/wo/${mine.workOrderId}`}>{mine.reference}, step {mine.sequence}</a> before clocking here.</p>}
    {here && operate && !pendingRecovery && <div className="actions"><Chip tone={mine.status === 'open' ? 'info' : 'warn'}>{words(mine.phase)} {mine.status === 'open' ? 'running' : 'paused'}</Chip>
      {mine.status === 'paused' ? <button type="button" className="button" disabled={larder.busy} onClick={() => larder.run('time.resume', { entryId: mine.id })}>Resume step {sequence}</button> :
        <Form submit={`Pause step ${sequence}`} busy={larder.busy} quiet onSubmit={d => larder.run('time.pause', { entryId: mine.id, reason: text(d, 'reason') })}><Choose label={`Step ${sequence} pause reason`} name="reason" options={reasons.map(r => ({ value: r, label: words(r) }))} /></Form>}
      <button type="button" className="button primary" disabled={larder.busy} onClick={() => larder.run('time.stop', { entryId: mine.id })}>Stop step {sequence}</button></div>}
    {entries.length > 0 && <ul aria-label={`Step ${sequence} clocked time`} className="history">{entries.map(e => {
      const needsRecovery = overlong(e)
      const utc = needsRecovery || Boolean(e.recoveryId || e.recoveredFromEntryId)
      return <li key={e.id}>
        {personName(s, e.operatorId)} · {words(e.phase)} · <ClockMoment value={e.startedAt} utc={utc} />
        {e.recoveryId ? ' · original clock recovered' : needsRecovery ? ' · overlong clock awaiting recovery' : <> to {e.stoppedAt ? <ClockMoment value={e.stoppedAt} utc={utc} /> : 'now'} · {hours(e)} h</>}
        {e.corrected && (e.recoveredFromEntryId ? ' · approved worked segment' : ' · corrected')}
        {(e.pauses ?? []).map((p: Rec) => <small key={p.id}>Pause ({words(p.reason)}) · <ClockMoment value={p.startedAt} utc={utc} />{p.stoppedAt ? <> to <ClockMoment value={p.stoppedAt} utc={utc} /></> : ' · no resume recorded'}{p.note && ` · ${p.note}`}</small>)}
        {(e.corrections ?? []).map((c: Rec) => <div key={c.id}>
          <small>{c.segments ? 'Recovery' : 'Correction'} {words(c.status)}{!c.segments && <>{' · '}<ClockMoment value={c.startedAt} /> to <ClockMoment value={c.stoppedAt} /></>} · {c.reason}{c.decisionReason && ` · ${c.decisionReason}`}</small>
          {c.segments && <ul>{c.segments.map((segment: Rec) => <li key={segment.startedAt}><ClockMoment value={segment.startedAt} utc /> to <ClockMoment value={segment.stoppedAt} utc /></li>)}</ul>}
          {c.status === 'pending' && supervisor && ((c.requestedBy !== s.actor.id && e.operatorId !== s.actor.id) || s.actor.role === 'owner') && <Form submit={`Decide ${c.segments ? 'recovery' : 'correction'} ${c.id.slice(0, 4)}`} busy={larder.busy} quiet onSubmit={d => larder.run('time.decide', { entryId: e.id, correctionId: c.id, decision: text(d, 'decision'), reason: text(d, 'reason') })}>
            <Choose label={`Decision ${c.id.slice(0, 4)}`} name="decision" options={[
              ...(!needsRecovery || c.segments ? [{ value: 'approve', label: 'Approve' }] : []), { value: 'decline', label: 'Decline' },
            ]} /><Field label={`Decision reason ${c.id.slice(0, 4)}`} name="reason" maxLength={400} /></Form>}
        </div>)}
        {operate && (e.operatorId === s.actor.id || supervisor) && needsRecovery && !e.corrections?.some((c: Rec) => c.segments && c.status === 'pending') && <RecoverClock larder={larder} entry={e} sequence={sequence} />}
      </li>})}</ul>}
    {operate && correctable.length > 0 && <Form title={`Step ${sequence} correct clocked time`} submit={`Ask for correction on step ${sequence}`} busy={larder.busy} quiet note="A missed or wrong start or stop is corrected with a reason; a supervisor approves it. Impossible or overlapping times are refused."
      onSubmit={d => larder.run('time.correct', { entryId: text(d, 'entryId'), startedAt: iso(text(d, 'startedAt')), stoppedAt: iso(text(d, 'stoppedAt')), reason: text(d, 'reason') })}>
      <Choose label={`Step ${sequence} entry to correct`} name="entryId" options={correctable.map(e => ({ value: e.id, label: `${personName(s, e.operatorId)} · ${words(e.phase)} · ${when(e.startedAt)}` }))} />
      <Field label={`Step ${sequence} correct start`} name="startedAt" type="datetime-local" /><Field label={`Step ${sequence} correct stop`} name="stoppedAt" type="datetime-local" /><Field label={`Step ${sequence} correction reason`} name="reason" /></Form>}
  </section>
}

export function TimeLocks({ larder }: { larder: Larder }) {
  const s = larder.state!, locks = [...rows(s, 'timeLocks')].reverse()
  if (!can(s, ['accounts']) && locks.length === 0) return null
  return <section aria-label="Locked time periods"><h4>Locked time periods</h4>
    {locks.length === 0 ? <p className="muted">No period is locked. Accounts lock a finished period so clocked time in it cannot change.</p> : <ul className="history">{locks.map(l => <li key={l.id}>Through {day(l.through)} · {words(l.status)} · {l.reason}{l.status === 'locked' && can(s, ['accounts']) && <Form submit={`Reopen through ${l.through}`} busy={larder.busy} quiet onSubmit={d => larder.run('time.reopen', { lockId: l.id, version: l.version, reason: text(d, 'reason') })}><Field label={`Reopen reason ${l.through}`} name="reason" /></Form>}</li>)}</ul>}
    {can(s, ['accounts']) && <Form submit="Lock period" busy={larder.busy} quiet onSubmit={d => larder.run('time.lock', { through: text(d, 'through'), reason: text(d, 'reason') })}><Field label="Lock through" name="through" type="date" /><Field label="Lock reason" name="reason" /></Form>}</section>
}
