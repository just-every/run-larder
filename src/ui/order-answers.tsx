import { useEffect, useState } from 'react'
import type { OrderAnswer } from '../larder/order-answers'
import { itemName, unitOf, type LarderState } from './api'
import { Card, Table } from './controls'
import { day, money, qty, words } from './format'

export function OrderAnswers({ s, orderId }: { s: LarderState; orderId: string }) {
  return <Card title="Order explanations">
    <Question s={s} orderId={orderId} question="delay" title="Why is this order late?" />
    <Question s={s} orderId={orderId} question="margin" title="Why did its margin change?" />
  </Card>
}

function Question({ s, orderId, question, title }: {
  s: LarderState; orderId: string; question: OrderAnswer['kind']; title: string
}) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<{ key: string; answer?: OrderAnswer; error?: string }>()
  const key = JSON.stringify([orderId, s.version, s.actor])
  useEffect(() => {
    if (!open) return
    const request = new AbortController()
    setResult(undefined)
    fetch(`/api/larder/orders/${encodeURIComponent(orderId)}/explanations/${question}`, { cache: 'no-store', signal: request.signal })
      .then(async response => {
        if (!response.ok) {
          const body = await response.json() as { error?: { message: string } }
          throw Error(body.error?.message || 'This explanation could not load.')
        }
        const answer = await response.json() as OrderAnswer
        if (!request.signal.aborted) setResult({ key, answer })
      })
      .catch(error => {
        if (!request.signal.aborted) setResult({ key, error: error.message })
      })
    return () => request.abort()
  }, [key, open, orderId, question])

  const current = result?.key === key ? result : undefined
  const answer = current?.answer
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>
    {open && (!current ? <p role="status">Loading current evidence…</p> : current.error ? <p role="status">{current.error}</p> : answer && <>
      <p className="muted">As of <time dateTime={answer.asOf}>{day(answer.asOf)} at {answer.asOf.slice(11, 16)} UTC</time>.</p>
      {answer.kind === 'delay' ? <Delay s={s} answer={answer} /> : <Margin s={s} answer={answer} orderId={orderId} />}
    </>)}
  </details>
}

const itemQuantity = (s: LarderState, itemId: string, quantity: string) =>
  `${qty(quantity)} ${unitOf(s, itemId)} of ${itemName(s, itemId)}`

type DelayAnswer = Extract<OrderAnswer, { kind: 'delay'; restricted: false }>
type Shortage = Extract<DelayAnswer['overdue'][number], { restricted: false }>['shortages'][number]
function Shortages({ s, shortages }: { s: LarderState; shortages: Shortage[] }) {
  return shortages.length > 0 && <ul>{shortages.map(shortage => <li key={shortage.key}>
    Material shortage of {itemQuantity(s, shortage.itemId, shortage.quantity)} for {day(shortage.requiredBy)}.
    {!!shortage.purchases.length && <ul>{shortage.purchases.map(po => <li key={po.lineId}>
      <a href={`#make/po/${po.documentId}`}>{po.reference}</a> · {qty(po.quantity)} {unitOf(s, shortage.itemId)} outstanding · expected {day(po.date)}.
      {po.overdue ? ' Overdue purchase with an outstanding receipt.' : ' Purchase expected after the material was needed.'}
    </li>)}</ul>}
  </li>)}</ul>
}

function Delay({ s, answer }: { s: LarderState; answer: Extract<OrderAnswer, { kind: 'delay' }> }) {
  if (answer.restricted) return <p className="warn-text">Some delivery evidence is outside your location access.</p>
  return <>
    {!answer.active && <p>This order has no open confirmed deliveries.</p>}
    {answer.active && !answer.overdue.length && !answer.missingDates && <p>No outstanding delivery is past its promised date.</p>}
    {answer.missingDates && <p className="warn-text">Missing evidence. Some outstanding quantities have no promised date.</p>}
    {!!answer.overdue.length && <p>These deliveries are past their promised dates. The material plan uses today’s supply and receipts.</p>}
    {answer.overdue.map((delivery, i) => <div key={`${delivery.lineId}:${delivery.date}:${i}`}>
      <p><strong>{itemQuantity(s, delivery.itemId, delivery.quantity)}</strong> · promised {day(delivery.date)}
        {!delivery.restricted && delivery.productionStatus && ` · ${words(delivery.productionStatus)}`}</p>
      {delivery.restricted ? <p className="warn-text">Some material evidence is outside your location access.</p> : <>
        <Shortages s={s} shortages={delivery.shortages} />
        {delivery.work.map(work => <div key={work.id}>
          <p><a href={`#make/wo/${work.id}`}>{work.reference}</a> · expected completion {day(work.completionOn)}.
            {work.inputsCovered ? ' Completion is expected after the material was needed.' : ' The current plan cannot verify its output for this delivery.'}</p>
          <Shortages s={s} shortages={work.shortages} />
        </div>)}
        {[...delivery.shortages, ...delivery.work.flatMap(w => w.shortages)].some(r => r.purchases.length > 0) &&
          <p className="muted">These purchases are potential supply for the shortages. The plan has yet to allocate them.</p>}
        {delivery.missing.map(gap => <p key={gap} className="warn-text">Missing evidence. {gap}</p>)}
      </>}
    </div>)}
  </>
}

const usd = (value: string | null) => value === null ? 'Unknown' : money(value)

function Margin({ s, answer, orderId }: { s: LarderState; answer: Extract<OrderAnswer, { kind: 'margin' }>; orderId: string }) {
  if (answer.restricted) return <p className="warn-text">Some margin evidence is outside your location access.</p>
  const report = `#handoff/margins/${orderId}`
  return <>
    <p>Margin is revenue less cost in USD. This report compares recognized margin plus the open commitment with the quote estimate on the current order terms.</p>
    <Table head={['Stage', 'Revenue', 'Cost', 'Margin']} numeric={[1, 2, 3]}>
      {answer.stages.map(stage => <tr key={stage.label}>
        <td>{stage.label}</td><td>{usd(stage.revenue)}</td><td>{usd(stage.cost)}</td><td>{usd(stage.margin)}</td>
      </tr>)}
    </Table>
    {answer.change === null ? <p className="warn-text">Missing evidence. The margin change cannot be calculated.</p> :
      <p><strong>Change from quote</strong> · {money(answer.change)}</p>}
    {answer.lines.map(line => <div key={line.lineId}>
      <p><strong>{itemName(s, line.itemId)}</strong> · {qty(line.netShipped)} net shipped · {qty(line.remainingQuantity)} open</p>
      {line.costVariance !== null && <p>Cost variance on the net shipped quantity · {money(line.costVariance)}</p>}
      {line.missing.map(gap => <p key={gap} className="warn-text">Missing evidence. {gap}.</p>)}
      {line.movements.length === 0 && <p className="muted">No exact shipment or return movements are recorded for this line.</p>}
      {!!(line.movements.length || line.charges.length || line.jobs.length) && <ul>
        {line.movements.map(movement => <li key={movement.id}>
          <a href={`/api/larder/v1/resources/movements/${movement.id}`}>{words(movement.kind)} movement</a> · {day(movement.date)} · {qty(movement.quantity)} {unitOf(s, line.itemId)}
          {' · '}{money(movement.revenue)} revenue · {money(movement.cost)} cost
          {movement.shipmentReference && <> · <a href={`/api/larder/v1/resources/shipments/${movement.shipmentId}`}>{movement.shipmentReference}</a></>}
          {movement.valuation && <> · <a href={`#make/wo/${movement.valuation.workOrderId}`}>Output valuation</a> approved {day(movement.valuation.date)}</>}
        </li>)}
        {line.charges.map(charge => <li key={charge.id}>
          <a href={report}>{words(charge.kind)} in cost report</a> · {day(charge.date)} · {money(charge.amount)} recorded · {money(charge.recognizedAmount)} recognized · {charge.quoted ? 'included in quote' : 'added after quote'}
        </li>)}
        {line.jobs.map(job => <li key={job.id}>
          <a href={`#make/wo/${job.id}`}>{job.reference}</a> · {qty(job.quantity)} {unitOf(s, line.itemId)} linked to this line
          {' · '}{usd(job.cost)} allocated cost
          {job.missing.map(gap => <p key={gap} className="warn-text">Missing evidence. {gap}.</p>)}
        </li>)}
      </ul>}
    </div>)}
    <p><a href={report}>Open this order’s cost report</a></p>
  </>
}
