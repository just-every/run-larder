import { useEffect, useState } from 'react'
import type { materialRunRead } from '../larder/material-run'
import { itemName, unitOf } from './api'
import type { Larder } from './app'
import { Card, Empty, Table } from './controls'
import { day, qty, words } from './format'

type Run = NonNullable<Awaited<ReturnType<typeof materialRunRead>>>

export function MaterialRun({ larder }: { larder: Larder }) {
  const s = larder.state!
  const [run, setRun] = useState<Run | null>()
  const [error, setError] = useState('')
  const [refresh, refreshRun] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function load() {
      try {
        const response = await fetch('/api/larder/planning/material-runs', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) {
          const body = await response.json() as { error?: { message?: string } }
          throw new Error(body.error?.message ?? 'The material run could not load.')
        }
        const result = await response.json() as Run | null
        if (controller.signal.aborted) return
        setRun(result)
        setError('')
      } catch (error) {
        if (controller.signal.aborted) return
        setRun(undefined)
        setError(error instanceof Error ? error.message : 'The material run could not load.')
      }
      timer = window.setTimeout(load, 5000)
    }
    void load()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [s.version, refresh])

  const active = run?.status === 'queued' || run?.status === 'running'
  async function act(command: string) {
    await larder.run(command, command === 'plan.run.start' ? {} : { runId: run?.id })
    refreshRun(n => n + 1)
  }

  return <Card title="Dated material run">
    {error && <p role="alert">{error}</p>}
    {run === undefined && !error && <p role="status">Loading material run…</p>}
    {run === null && <Empty>Run material planning to see what is short and when it is needed.</Empty>}
    {run && <p role="status">
      <strong>{words(run.status)}</strong> · As of <time dateTime={run.asOf}>{day(run.asOf)} UTC</time> · Netting passes completed: {run.passesCompleted} · Work orders with covered inputs: {run.provenJobs}
    </p>}
    {run?.message && <p className="warn-text">{run.message}</p>}
    {run?.status === 'completed' && run.stale && <p className="warn-text" role="status">Results are stale. Planning records or the UTC planning day changed. Start a new run before using these results.</p>}
    {run !== undefined && <div className="actions">
      {active ? <>
        <button type="button" className="button" disabled={larder.busy} onClick={() => void act('plan.run.advance')}>Run next pass</button>
        <button type="button" className="button" disabled={larder.busy} onClick={() => void act('plan.run.cancel')}>Cancel run</button>
      </> : <button type="button" className="button primary" disabled={larder.busy} onClick={() => void act('plan.run.start')}>Start material run</button>}
    </div>}
    {run?.shortages && (run.shortages.length ? <Table head={['Item', 'Short', 'Needed by', 'Demand', 'Supply']} numeric={[1]}>
      {run.shortages.map((row, i) => <tr key={i}>
        <td>{itemName(s, row.itemId)}</td><td className="num">{qty(row.shortage)} {unitOf(s, row.itemId)}</td>
        <td><time dateTime={row.requiredBy}>{day(row.requiredBy)}</time></td><td>{row.reference}</td><td>{words(row.supply)}</td>
      </tr>)}
    </Table> : <Empty>No dated shortages in this run.</Empty>)}
  </Card>
}
