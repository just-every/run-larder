import { usTimeZones } from '../larder/business'
import { roles } from '../larder/roles'
import { personName, rows, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip, Choose, Empty, Field, Form, text } from './controls'
import { day, when, words } from './format'

const labels = { 'low-stock': 'Low stock', 'overdue-po': 'Overdue purchase orders' }
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const selectedAudience = (entry: { kind: string; value: string } | undefined) => entry ? `${entry.kind}:${entry.value}` : ''
const readAudience = (data: FormData, field: string) => {
  const [kind, value] = text(data, field).split(':')
  return { kind, value }
}

function AlertPolicy({ larder, kind, policy }: { larder: Larder; kind: keyof typeof labels; policy?: Rec }) {
  const s = larder.state!, title = labels[kind]
  const audience = [
    ...rows(s, 'people').filter(p => p.role !== 'agent').map(p => ({ value: `person:${p.id}`, label: p.name })),
    ...roles.filter(role => role !== 'agent').map(role => ({ value: `role:${role}`, label: `Role · ${words(role)}` })),
  ]
  const optionsFor = (entry: Parameters<typeof selectedAudience>[0]) => {
    const saved = selectedAudience(entry)
    return saved && !audience.some(option => option.value === saved)
      ? [{ value: saved, label: 'Unavailable team member' }, ...audience] : audience
  }
  return <details>
    <summary>{title} · {policy ? (policy.enabled ? 'Enabled' : 'Paused') : 'Set up'}</summary>
    <p className="muted">{kind === 'low-stock'
      ? <>Uses free, usable stock at each location and the highest of its reorder point, safety stock and minimum. Set these quantities in <a href="#more/setup">Catalog CSV</a>.</>
      : 'Uses the earliest purchase line past its expected date with quantity still awaiting usable acceptance. Recipients need access to all locations.'}</p>
    <Form key={policy?.version ?? 0} submit={`Save ${title.toLowerCase()} policy`} busy={larder.busy} onSubmit={d => larder.run('alert.save', {
      kind, version: policy?.version ?? 0, enabled: d.get('enabled') === 'on', recipient: readAudience(d, 'recipient'), escalation: readAudience(d, 'escalation'),
      timeZone: text(d, 'timeZone'), weekdays: d.getAll('weekday').map(Number), startsAt: text(d, 'startsAt'), endsAt: text(d, 'endsAt'),
      escalateAfterMinutes: Number(text(d, 'delay')),
    })}>
      <label className="check wide"><input name="enabled" type="checkbox" defaultChecked={policy?.enabled ?? true} /> Enable alerts</label>
      <Choose label="Recipient" name="recipient" options={optionsFor(policy?.recipient)} defaultValue={selectedAudience(policy?.recipient)} />
      <Choose label="Escalation recipient" name="escalation" options={optionsFor(policy?.escalation)} defaultValue={selectedAudience(policy?.escalation)} />
      <Choose label="US time zone" name="timeZone" options={usTimeZones.map(value => ({ value, label: value }))} defaultValue={policy?.timeZone ?? s.alertDefaults?.timeZone ?? 'America/New_York'} />
      <Field label="Escalation delay (minutes)" name="delay" type="number" min="15" max="10080" defaultValue={policy?.escalateAfterMinutes ?? 60} />
      <Field label="Working hours start" name="startsAt" type="time" defaultValue={policy?.startsAt ?? '09:00'} />
      <Field label="Working hours end" name="endsAt" type="time" defaultValue={policy?.endsAt ?? '17:00'} />
      <fieldset className="wide"><legend>Working days</legend>{weekdays.map((name, index) => <label className="check" key={name}>
        <input type="checkbox" name="weekday" value={index} defaultChecked={(policy?.weekdays ?? s.alertDefaults?.weekdays ?? [1, 2, 3, 4, 5]).includes(index)} /> {name}
      </label>)}</fieldset>
    </Form>
  </details>
}

function SourceLink({ source }: { source: Rec['source'] }) {
  return <>
    <strong><a href={source.kind === 'low-stock' ? '#stock' : `#make/po/${source.poId}`}>{source.title}</a></strong>
    <small className="muted">{source.kind === 'low-stock' ? `${source.available} ${source.unit} free · threshold ${source.threshold}` : `Expected ${day(source.dueOn)}`}</small>
  </>
}

export function ScheduledAlerts({ larder }: { larder: Larder }) {
  const s = larder.state!, mine = [...rows(s, 'myAlerts')].reverse()
  const policies = rows(s, 'alertPolicies'), open = rows(s, 'alertOccurrences').filter(entry => !entry.closedAt)
  const active = mine.filter(entry => !entry.closedAt), closed = mine.filter(entry => entry.closedAt)
  if (!s.canManageAlerts && !mine.length) return null
  const notices = (entries: Rec[]) => <ul className="queue alert-list">{entries.map(entry => <li key={entry.id}>
    <Chip tone={entry.stage === 'escalation' ? 'bad' : 'warn'}>{words(entry.stage)}</Chip>{' '}<SourceLink source={entry.source} />
    <small className="muted"><time dateTime={entry.at}>{when(entry.at)}</time>{entry.closedAt && ` · ${entry.closure === 'restored' ? 'Stopped on restore' : 'Resolved'} ${when(entry.closedAt)}`}</small>
  </li>)}</ul>
  return <Card title="In-app alerts" className="alerts">
    {active.length ? notices(active) : <Empty>No open alerts assigned to you.</Empty>}
    {closed.length > 0 && <details><summary>Alert history ({closed.length})</summary>{notices(closed)}</details>}
    {s.canManageAlerts && <details>
      <summary>Manage alert policies</summary>
      {Object.entries(labels).map(([kind]) => <AlertPolicy key={kind} larder={larder} kind={kind as keyof typeof labels} policy={policies.find(p => p.kind === kind)} />)}
      {policies.some(p => p.enabled) && <div className="actions"><button type="button" className="button" disabled={larder.busy} onClick={async () => {
        const result = await larder.run('alert.check', {})
        if (result) larder.setNotice(`Recorded ${result.recorded.initial} new alerts and ${result.recorded.escalated} escalations.`)
      }}>Check for due alerts</button></div>}
      {open.length > 0 && <><h3>Open alert occurrences</h3><ul className="queue alert-list">{open.map(entry => <li key={entry.id}>
        <SourceLink source={entry.source} />
        <small className="muted">Alerted {entry.initial.recipientIds.map((id: string) => personName(s, id)).join(', ')} · {when(entry.initial.at)}</small>
        {entry.escalation && <small className="muted">Escalated to {entry.escalation.recipientIds.map((id: string) => personName(s, id)).join(', ')} · {when(entry.escalation.at)}</small>}
        {!entry.escalation && entry.snoozedUntil && <small className="muted">Snoozed until {when(entry.snoozedUntil)}</small>}
        {!entry.escalation && policies.some(p => p.id === entry.policyId && p.enabled) && <Form submit="Snooze escalation" busy={larder.busy} quiet onSubmit={d => larder.run('alert.snooze', {
          occurrenceId: entry.id, version: entry.version, minutes: Number(text(d, 'minutes')),
        })}>
          <Field label="Snooze for (minutes)" name="minutes" type="number" min="15" max="10080" defaultValue="60" />
        </Form>}
      </li>)}</ul></>}
    </details>}
  </Card>
}
