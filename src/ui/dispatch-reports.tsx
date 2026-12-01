import { useCallback, useEffect, useState } from 'react'
import { byId, can, sendCommand } from './api'
import type { Larder } from './app'
import { Card, Chip, Choose, Field, Form, text } from './controls'
import { when, words } from './format'

type Target = { workOrderId: string; version: number; sequence: number }
type Report = { reference: string } & (
  | { type: 'time.record'; payload: Target & { phase: string; startedAt: string; stoppedAt: string; reason: string } }
  | { type: 'wo.operation.report'; payload: Target & { good: string; scrap: string; scrapReason: string; reason: string } }
)
type Entry = Report & { commandId: string; attempted?: boolean; problem?: { code: string; message: string } }
export type QueueReport = (report: Report) => Promise<boolean>

const retryable = ['UNCONFIRMED', 'BUSY', 'IMPORT_PUBLICATION', 'AUTH']
const storageError = 'Pending reports could not be accessed on this tablet. Check browser storage before recording more work.'

export function useDispatchReports(larder: Larder) {
  const actorId = larder.state!.actor.id
  const key = `larder:dispatch:reports:${actorId}`
  const { refresh } = larder
  const [entries, setEntries] = useState<Entry[]>([])
  const [online, setOnline] = useState(true)
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState('')

  const read = useCallback((): Entry[] => JSON.parse(localStorage.getItem(key) ?? '[]'), [key])
  const update = useCallback((change: (current: Entry[]) => Entry[]) => navigator.locks.request(key, () => {
    const next = change(read())
    localStorage.setItem(key, JSON.stringify(next))
    setEntries(next)
  }), [key, read])

  const send = useCallback(async () => {
    if (!navigator.onLine) return
    try {
      // Separate from the short storage lock so this tablet can capture reports during a slow request.
      await navigator.locks.request(`${key}:send`, { ifAvailable: true }, async lock => {
        if (!lock) return
        const pending = read().filter(entry => !entry.problem)
        if (!pending.length) return
        setSending(true)
        let accepted = 0, review = false, waiting = ''
        try {
          for (const { commandId } of pending) {
            if (!navigator.onLine) break
            let entry: Entry | undefined
            await update(current => current.map(report => {
              if (report.commandId !== commandId || report.problem) return report
              entry = { ...report, attempted: true }
              return entry
            }))
            if (!entry) continue
            const { type, payload } = entry
            let body
            try {
              body = await sendCommand({ commandId, type, payload, expectedActorId: actorId }, AbortSignal.timeout(8000))
            } catch {
              waiting = 'The server has not confirmed these reports yet. Pending reports will retry when it is reachable.'
              break
            }
            if (!body.ok) {
              const problem = body.error
              if (retryable.includes(problem.code)) { waiting = problem.message; break }
              review = true
              await update(current => current.map(report => report.commandId === commandId ? { ...report, problem } : report))
              continue
            }
            accepted++
            // Only an acknowledged quantity report advances the job by one version.
            // Carry that known change forward only for reports that have never been sent.
            const advance = type === 'wo.operation.report' && body.result.version === payload.version + 1
            await update(current => current.filter(report => report.commandId !== commandId).map(report =>
              advance && !report.attempted && report.payload.workOrderId === payload.workOrderId && report.payload.version === payload.version
                ? { ...report, payload: { ...report.payload, version: payload.version + 1 } } as Entry : report
            ))
          }
        } finally {
          if (accepted || review) await refresh().catch(() => {})
          const confirmation = accepted ? `Server accepted ${accepted} ${accepted === 1 ? 'report' : 'reports'}.` : ''
          setStatus([confirmation, waiting].filter(Boolean).join(' '))
          setSending(false)
        }
      })
    } catch {
      setStatus(storageError)
    }
  }, [actorId, key, read, refresh, update])

  useEffect(() => {
    const load = () => { try { setEntries(read()) } catch { setStatus(storageError) } }
    const connection = () => { setOnline(navigator.onLine); if (navigator.onLine) void send() }
    const storage = (event: StorageEvent) => { if (event.key === key || event.key === null) load() }
    load()
    connection()
    const timer = window.setInterval(send, 15000)
    window.addEventListener('storage', storage)
    window.addEventListener('online', connection)
    window.addEventListener('offline', connection)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('storage', storage)
      window.removeEventListener('online', connection)
      window.removeEventListener('offline', connection)
    }
  }, [key, read, send])

  const queue: QueueReport = async report => {
    try {
      await update(current => [...current, { ...report, commandId: crypto.randomUUID() }])
      setStatus('')
      void send()
      return true
    } catch {
      setStatus('This report could not be saved on the tablet. Keep the form open and try again.')
      return false
    }
  }

  async function retry(commandId: string, version?: number) {
    try {
      await update(current => current.map(report => {
        if (report.commandId !== commandId || !report.problem) return report
        if (report.problem.code === 'STALE') {
          if (version === undefined) return report
          return { ...report, commandId: crypto.randomUUID(), payload: { ...report.payload, version }, attempted: false, problem: undefined } as Entry
        }
        return { ...report, problem: undefined }
      }))
      void send()
    } catch { setStatus(storageError) }
  }

  async function remove(commandId: string) {
    try { await update(current => current.filter(report => report.commandId !== commandId || !report.problem)) }
    catch { setStatus(storageError) }
  }

  return { entries, online, sending, status, queue, send, retry, remove }
}

export function DispatchReports({ larder, reports }: { larder: Larder; reports: ReturnType<typeof useDispatchReports> }) {
  const { entries, online, sending, status, send, retry, remove } = reports
  const s = larder.state!
  const pending = entries.length ? `${entries.length} ${entries.length === 1 ? 'report' : 'reports'} pending.` : ''
  return <Card title="Report sync" aside={entries.some(entry => !entry.problem) && <button className="button" type="button" disabled={!online || sending} onClick={() => void send()}>Send pending reports</button>}>
    <p role="status">{[online ? '' : 'Offline. Keep Dispatch open to record reports on this tablet.', pending, sending ? 'Sending pending reports…' : status].filter(Boolean).join(' ')}</p>
    {entries.length === 0 && <p className="muted">Time and quantity reports stay on this tablet until the server accepts them.</p>}
    {entries.length > 0 && <ul className="history" aria-label="Local reports">{entries.map(entry => {
      const { commandId, payload, problem } = entry
      const stale = problem?.code === 'STALE'
      const work = stale ? byId(s, 'workOrders', payload.workOrderId) : undefined
      const task = work?.operationStates?.find((step: any) => step.sequence === payload.sequence)
      const assigned = task?.assignment?.operatorId === s.actor.id
      const canResend = work?.status === 'released' && work.version > payload.version &&
        (entry.type === 'time.record' ? assigned && task.status !== 'done' : task?.status === 'running' && (can(s, ['manager']) || assigned && task.startedBy === s.actor.id))
      return <li key={commandId}>
        <p><Chip tone="warn">Pending</Chip>{problem && <> <Chip tone="bad">{stale ? 'Conflict' : 'Needs attention'}</Chip></>} {entry.reference} · Step {payload.sequence} · {entry.type === 'time.record'
          ? `${words(entry.payload.phase)} time, ${when(entry.payload.startedAt)} to ${when(entry.payload.stoppedAt)}`
          : `${entry.payload.good} good · ${entry.payload.scrap} scrap`}</p>
        <p>{payload.reason}{entry.type === 'wo.operation.report' && entry.payload.scrapReason && ` · ${entry.payload.scrapReason}`}</p>
        {problem && <p>{stale ? 'This job changed while the report was pending. Review the current job before sending.' : problem.message}</p>}
        {stale && work && <p><a href={`#make/wo/${work.id}`}>Review {work.reference}</a> · Captured at version {payload.version} · Current version {work.version} · Step {words(task?.status ?? 'unavailable')}</p>}
        {problem && <div className="actions">
          {canResend && <button className="button" type="button" disabled={!online || sending} onClick={() => void retry(commandId, work.version)}>Send against version {work.version}</button>}
          {!stale && <button className="button" type="button" disabled={!online || sending} onClick={() => void retry(commandId)}>Retry same report</button>}
          <button className="button" type="button" onClick={() => { if (window.confirm('Remove this report from the tablet?')) void remove(commandId) }}>Remove from tablet</button>
        </div>}
      </li>
    })}</ul>}
  </Card>
}

export function ReportWorkedTime({ target, reference, queue }: { target: Target; reference: string; queue: QueueReport }) {
  const { sequence } = target
  const [error, setError] = useState('')
  return <details>
    <summary>Report time already worked</summary>
    {error && <p className="warn-text" role="alert">{error}</p>}
    <Form submit={`Record step ${sequence} worked time`} onSubmit={data => {
      const start = new Date(text(data, 'startedAt')), stop = new Date(text(data, 'stoppedAt'))
      if (!(start < stop) || stop.getTime() > Date.now() || stop.getTime() - start.getTime() > 16 * 3600000) {
        setError('Enter a completed time span of up to sixteen hours, with the stop after the start.')
        return false
      }
      const reason = text(data, 'reason')
      if (!reason) { setError('Enter a reason for the time report.'); return false }
      setError('')
      return queue({ reference, type: 'time.record', payload: { ...target, phase: text(data, 'phase'), startedAt: start.toISOString(), stoppedAt: stop.toISOString(), reason } })
    }}>
      <Choose label={`Step ${sequence} worked phase`} name="phase" defaultValue="run" options={['setup', 'run', 'cleanup'].map(value => ({ value, label: words(value) }))} />
      <Field label={`Step ${sequence} worked start`} name="startedAt" type="datetime-local" />
      <Field label={`Step ${sequence} worked stop`} name="stoppedAt" type="datetime-local" />
      <Field label={`Step ${sequence} time report reason`} name="reason" maxLength={400} />
    </Form>
  </details>
}
