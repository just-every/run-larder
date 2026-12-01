import { useEffect, useState } from 'react'
import type { materialDates } from '../larder/material-dates'
import { byId, can, itemName, locationName, partyName, rows, sku, unitOf, type LarderState } from './api'
import type { Larder } from './app'
import { Card, Empty, Field, Form, Table, text } from './controls'
import { day, perUnit, positive, qty, words } from './format'

type Projection = ReturnType<typeof materialDates>
type Requirement = Projection['requirements'][number]
type Suggestion = NonNullable<Requirement['suggestion']>
type MaterialPlan = Pick<Projection, 'asOf' | 'version' | 'blockedExplosions'> & {
  requirements: (Requirement | { restricted: string })[]
}

function DemandSource({ s, r }: { s: LarderState; r: Requirement }) {
  const order = byId(s, 'salesOrders', r.documentId), work = byId(s, 'workOrders', r.documentId)
  return <div>
    {order ? <a href={`#orders/${order.id}`}>{r.reference}</a> : work ? <a href={`#make/wo/${work.id}`}>{r.reference}</a> : r.reference}
    {r.locationId && <small>{locationName(s, r.locationId)}</small>}
    {r.path.length > 0 && <small>Via {r.path.map(b => `${itemName(s, b.itemId)} rev ${b.revision}`).join(' → ')}</small>}
  </div>
}

function SuggestedDates({ suggestion }: { suggestion: Suggestion }) {
  return <>
    <div>Release {suggestion.releaseOn ? day(suggestion.releaseOn) : 'unknown'}</div>
    <div>Receipt {day(suggestion.receiptOn)}</div>
  </>
}

export function DatedDraftSource({ s, plan }: { s: LarderState; plan: { requirement: Requirement; suggestion: Suggestion } }) {
  const { requirement, suggestion } = plan
  return <section aria-label="Reviewed material requirement">
    <h3>Reviewed material requirement</h3>
    <DemandSource s={s} r={requirement} />
    <p>{qty(suggestion.quantity)} {unitOf(s, requirement.itemId)} for demand due {day(requirement.requiredBy)}</p>
    <SuggestedDates suggestion={suggestion} />
  </section>
}

function DraftAction({ larder, plan, r, onStale }: { larder: Larder; plan: MaterialPlan; r: Requirement; onStale: () => void }) {
  const s = larder.state!
  if (r.linkedSupply.length) return <div>{r.linkedSupply.map(link => <div key={link.documentId}>
    <a href={`#make/${link.kind === 'purchase' ? 'po' : 'wo'}/${link.documentId}`}>{link.reference}</a> · {words(link.status)}
  </div>)}</div>
  const blocked = plan.blockedExplosions.find(b => b.itemId === r.itemId && b.documentId === r.documentId && b.lineId === r.lineId)
  if (blocked) return <small>{words(blocked.reason)}</small>
  if (rows(s, 'inventoryPolicies').some(p => p.itemId === r.itemId && p.effectiveOn <= plan.asOf)) return <a href="#make/policies">Review inventory policy</a>

  const suggestion = r.suggestion
  if (!suggestion || !can(s, ['manager', 'buyer', 'production', 'planner', 'agent'])) return null
  if (suggestion.kind === 'buy' && !suggestion.supplierId) return <small>Record supplier terms to draft</small>
  const buy = suggestion.kind === 'buy'
  return <details>
    <summary>{buy ? 'Review purchase draft' : 'Review work draft'}</summary>
    <Form submit={buy ? 'Draft purchase order' : 'Draft work order'} busy={larder.busy} quiet onSubmit={async d => {
      const result = await larder.run('plan.draft', {
        itemId: r.itemId, dated: { version: plan.version, asOf: plan.asOf, key: r.key },
        reason: text(d, 'reason'), ...(buy ? { unitPrice: text(d, 'unitPrice') } : {}),
      }, code => {
        if (code !== 'STALE') return false
        onStale()
        return true
      })
      if (result) window.location.hash = `make/${buy ? 'po' : 'wo'}/${result.id}`
      return result
    }}>
      {buy && <Field label="Unit price (USD)" name="unitPrice" inputMode="decimal" hint={`Price ${perUnit(unitOf(s, r.itemId))}`} />}
      <Field label="Draft reason" name="reason" maxLength={400} />
    </Form>
  </details>
}

export function DatedMaterialShortages({ larder }: { larder: Larder }) {
  const s = larder.state!
  const { refresh } = larder
  const [plan, setPlan] = useState<MaterialPlan | null>(null), [error, setError] = useState('')
  const [review, setReview] = useState(0), [stale, setStale] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const [res] = await Promise.all([
        fetch('/api/larder/planning/materials', { signal: controller.signal, credentials: 'same-origin', cache: 'no-store' }),
        refresh(),
      ])
      const body = await res.json() as MaterialPlan & { error?: { message?: string } }
      if (!res.ok) throw new Error(body.error?.message ?? 'Dated shortages could not load.')
      if (!controller.signal.aborted) setPlan(body)
    }
    void load().catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [refresh, review])

  const needsReview = stale || (plan !== null && plan.version !== s.version)
  const restricted = plan?.requirements.some(r => 'restricted' in r)
  const shortages = plan?.requirements.filter((r): r is Requirement => !('restricted' in r) && (positive(r.shortage) || r.linkedSupply.length > 0)) ?? []
  return <Card title="Dated material shortages" aside={<button className="button" disabled={larder.busy || (!plan && !error)} onClick={() => {
    setPlan(null); setError(''); setStale(false); setReview(n => n + 1)
  }}>Refresh dated shortages</button>}>
    {error && <p role="alert">{error}</p>}
    {!plan && !error && <p role="status">Loading dated shortages…</p>}
    {needsReview && <p role="status">Planning inputs changed. Refresh the dated shortages and review the updated suggestion.</p>}
    {plan && !needsReview && <>
      {restricted && <p className="muted">Some dated requirements include restricted locations.</p>}
      {shortages.length === 0 ? <Empty>No {restricted ? 'visible ' : ''}dated shortages or open linked supply.</Empty> :
      <Table head={['Item', 'Demand source', 'Needed by', 'Short', 'Proposed supply', 'Draft']} numeric={[3]}>
        {shortages.map(r => {
          const suggestion = r.suggestion
          return <tr key={r.key}>
            <td><strong>{itemName(s, r.itemId)} · {sku(s, r.itemId)}</strong></td>
            <td><DemandSource s={s} r={r} /></td>
            <td>{day(r.requiredBy)}</td>
            <td className="num">{qty(r.shortage)} {unitOf(s, r.itemId)}</td>
            <td>{suggestion ? <div>
              {suggestion.kind === 'buy' ? 'Buy' : 'Make'} {qty(suggestion.quantity)} {unitOf(s, r.itemId)}
              {suggestion.kind === 'buy' && suggestion.supplierId && <small>{partyName(s, suggestion.supplierId)}</small>}
              <SuggestedDates suggestion={suggestion} />
              {suggestion.requiresPastRelease && <small className="warn-text">Release date has passed</small>}
            </div> : <div>No dated suggestion{r.manufacturing && <small>{r.manufacturing.basis}</small>}</div>}</td>
            <td><DraftAction larder={larder} plan={plan} r={r} onStale={() => setStale(true)} /></td>
          </tr>
        })}
      </Table>}
    </>}
  </Card>
}
