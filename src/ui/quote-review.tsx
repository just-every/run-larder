import { Card, Field, Form, Choose, Table, Details, text } from './controls'
import { byId, can, itemName, locationName, type Rec } from './api'
import type { Larder } from './app'
import { day, money, qty } from './format'

export function QuoteReview({ larder, order }: { larder: Larder; order: Rec }) {
  const s = larder.state!, review = order.quoteReview
  if (!can(s, ['manager', 'sales'])) return null
  const scope = (s.actor as { scope?: { locations: string[] | null; costs: boolean; removed?: string[] } }).scope
  const scoped = scope?.locations !== null && scope?.locations !== undefined || scope?.costs
  if (scoped) return null
  const canBook = !scope?.removed?.some(door => door === 'so.confirm' || door === 'wo.release')
  if (order.status !== 'quote') {
    const promise = order.quotePromise
    if (!promise) return null
    const booking = byId(s, 'scheduleBookings', promise.bookingId)
    return <Card title="Booked quote ship date">
      <p>{day(promise.shipDate)} · {promise.optionName} · Recorded at confirmation</p>
      <ul>{promise.work.map((entry: any) => {
        const work = byId(s, 'workOrders', entry.workOrderId)
        return work && <li key={work.id}><a href={`#make/wo/${work.id}`}>{work.reference}</a> · {itemName(s, work.itemId)} · {qty(work.quantity)}
          <ul>{entry.materials.map((material: any) => <li key={material.reservationId}>{qty(material.quantity)} {itemName(s, material.itemId)} reserved at {locationName(s, material.locationId)} at confirmation</li>)}</ul>
        </li>
      })}</ul>
      {booking && <Table head={['Operation', 'Machine and qualified person', 'Booked intervals (UTC)']}>{booking.operations.map((op: any) => <tr key={op.key}>
        <td>{op.reference} · {op.name}</td><td>{op.machine} · {op.person}</td><td>{op.intervals.map((span: any) => <p key={span.startsAt}>{span.startsAt} to {span.endsAt}</p>)}</td>
      </tr>)}</Table>}
    </Card>
  }
  const stale = review && review.inputVersion !== s.version
  const planningStart = review?.asOf?.slice(0, 16)
  const futurePlanningStart = planningStart && Date.parse(`${planningStart}:00.000Z`) > Date.now() ? planningStart : ''
  return <Card title="Costed quote preparation">
    <p>Compare customer terms, full delivery, partial delivery and assumed overtime before making a commitment. This review books no supply or capacity and sends nothing.</p>
    {review && <section aria-label="Costed quote review">
      {stale && <p role="status">Business records changed. Larder checks the current stock and calendars when you accept.</p>}
      {!review.bookingInputDigest && <p>Prepare fresh options to book a ship date.</p>}
      <p><strong>{review.currency} {money(review.totalAmount)}</strong> · USD {money(review.totalUsdAmount)}</p>
      <p>USD {review.usdRate} per {review.currency} · rate recorded {day(review.rateDate)} · {review.rateReference}</p>
      <p>Valid through {day(review.validUntil)} · {review.paymentTerms}</p>
      <Table head={['Product', 'Quantity', 'Customer unit price', 'Discount', 'Line amount', 'USD value']} numeric={[1, 2, 3, 4, 5]}>{review.lines.map((line: any) => <tr key={line.lineId}><td>{itemName(s, line.itemId)}</td><td>{qty(line.quantity)}</td><td>{review.currency} {qty(line.unitPrice)}</td><td>{review.currency} {money(line.discountAmount)}</td><td>{review.currency} {money(line.amount)}</td><td>USD {money(line.usdAmount)}</td></tr>)}</Table>
      <p>Freight: {review.currency} {money(review.freightAmount)} · USD {money(review.freightUsdAmount)}</p>
      <p>Estimated cost: {review.estimate.totalCost === null ? 'Unknown' : `USD ${money(review.estimate.totalCost)}`} · Estimated margin: {review.marginUsdAmount === null ? 'Unknown' : `${review.currency} ${money(review.marginAmount)} · USD ${money(review.marginUsdAmount)} · ${qty(review.marginPercent)}%`}</p>
      <Details label="Estimate sources" value={review.estimate} s={s} />
      <p>{review.reason}</p>
      <p>Declared quote tariffs: labor USD {review.estimate.quoteTariffs.laborCostRate ?? 'Unknown'}, machine USD {review.estimate.quoteTariffs.machineCostRate ?? 'Unknown'}, overhead USD {review.estimate.quoteTariffs.overheadCostRate ?? 'Unknown'} per hour. Additional overtime tariff: USD {review.overtimePremiumRate ?? 'Unknown'} per hour outside original joint calendars.</p>
      <Table head={['Alternative', 'Delivery quantities and dates', 'Estimated cost and margin', 'Material and capacity evidence']}>{review.options.map((option: any) => <tr key={option.id} aria-label={option.name}>
        <td>{option.name}<p>{option.kind === 'overtime' ? 'Assumption only; separate overtime authorization required.' : option.basis}</p>
          {option.kind === 'full-batch' && (option.bookingBlock ? <p>{option.bookingBlock}</p> : review.bookingInputDigest && canBook && <button type="button" className="button primary" disabled={larder.busy} onClick={() => larder.run('so.confirm', { orderId: order.id, version: order.version, optionId: option.id })}>Accept {option.name.toLowerCase()}</button>)}
        </td>
        <td>{(option.deliveries ?? option.work.map((work: any, i: number) => ({ ...work, workOrderId: String(i), leg: 'full', shipDate: option.shipDate }))).map((delivery: any) => <p key={delivery.workOrderId}>{itemName(s, delivery.itemId)} · {qty(delivery.quantity)} · {delivery.leg} · {day(delivery.shipDate)}</p>)}<p>Complete by {day(option.shipDate)}</p></td>
        <td><p>Cost: {option.estimate?.totalCost == null ? 'Unknown' : `USD ${money(option.estimate?.totalCost)}`}</p><p>Margin: {option.marginUsdAmount == null ? 'Unknown' : `${review.currency} ${money(option.marginAmount)} · USD ${money(option.marginUsdAmount)} · ${qty(option.marginPercent)}%`}</p>{option.estimate && <Details label="Option cost sources" value={option.estimate} s={s} />}</td>
        <td>{option.operations.map((op: any) => <div key={op.key}><p>{op.name} · {op.machine} · {op.person}</p>{op.intervals.map((span: any) => <p key={span.startsAt}>{span.startsAt} to {span.endsAt}</p>)}</div>)}{option.material.map((effect: any) => effect.items?.map((part: any) => <div key={`${effect.workOrderId}-${part.itemId}`}><p>{itemName(s, part.itemId)} · required {qty(part.required)}</p>{part.supplies.map((supply: any, i: number) => <p key={i}>{supply.reference} · {supply.kind} · {qty(supply.quantity)} · {supply.date ? day(supply.date) : 'Current physical stock'}</p>)}</div>))}<Details label="Material sources" value={option.material} s={s} />{option.overtime?.map((window: any, i: number) => <p key={i}>Assumed {window.kind}: {window.name} · {window.startsAt} to {window.endsAt} · {window.reason}</p>)}</td>
      </tr>)}</Table>
      <details><summary>Unavailable comparisons</summary>{review.rejected?.map((item: any, i: number) => <p key={i}>{item.kind} · {item.reason}</p>)}</details>
      <p>{review.rounding}</p>
      <p>Accepting an eligible full batch confirms the order, reserves its materials and books the displayed machine and person. Partial delivery and assumed overtime are comparisons.</p>
      <Form submit="Discard preparation" quiet busy={larder.busy} onSubmit={d => larder.run('so.reviewClear', { orderId: order.id, version: order.version, reason: text(d, 'discardReason') })}><Field label="Reason to discard preparation" name="discardReason" hint="Returns to the original USD quote; reviewed prices and dates are not applied." /></Form>
    </section>}
    <Form key={order.version} title={review ? 'Refresh preparation' : 'Customer terms and estimates'} submit="Prepare costed options" busy={larder.busy} onSubmit={d => larder.run('so.review', { orderId: order.id, version: order.version, currency: text(d, 'currency'), usdRate: text(d, 'usdRate'), rateDate: text(d, 'rateDate'), rateReference: text(d, 'rateReference'), validUntil: text(d, 'validUntil'), paymentTerms: text(d, 'paymentTerms'), discountPercent: text(d, 'discountPercent'), freight: text(d, 'freight'), laborCostRate: text(d, 'laborCostRate'), machineCostRate: text(d, 'machineCostRate'), overheadCostRate: text(d, 'overheadCostRate'),
      ...(text(d, 'planningStart') ? { asOf: text(d, 'planningStart') + ':00.000Z' } : {}),
      ...(order.lines.some((line: any) => text(d, `partial.${line.id}`)) ? { partialLines: order.lines.map((line: any) => ({ lineId: line.id, quantity: text(d, `partial.${line.id}`) || '0' })), remainderStart: text(d, 'remainderStart') } : {}),
      ...(text(d, 'overtimeMachine') || text(d, 'overtimeLabor') ? { overtime: [{ kind: 'machine', id: text(d, 'overtimeMachine') }, { kind: 'labor', id: text(d, 'overtimeLabor') }].filter(window => window.id).map(window => ({ ...window, startsAt: text(d, 'overtimeStart') + ':00.000Z', endsAt: text(d, 'overtimeEnd') + ':00.000Z', reason: text(d, 'overtimeReason') })), overtimePremiumRate: text(d, 'overtimePremiumRate') } : {}), lines: order.lines.map((line: any) => ({ lineId: line.id, unitPrice: text(d, `price.${line.id}`) })) })}>
      <Choose label="Customer quote currency" name="currency" defaultValue={review?.currency ?? 'USD'} options={[{ value: 'USD', label: 'USD' }, { value: 'CAD', label: 'CAD' }]} />
      <Field label="USD per customer currency unit" name="usdRate" defaultValue={review?.usdRate ?? '1'} inputMode="decimal" />
      <Field label="Exchange rate date" name="rateDate" type="date" required={false} defaultValue={review?.rateDate} />
      <Field label="Exchange rate reference" name="rateReference" required={false} defaultValue={review?.rateReference} hint="Required for CAD. Name the source of the recorded rate." />
      <Field label="Quote valid through" name="validUntil" type="date" defaultValue={review?.validUntil ?? order.promiseDate} />
      <Field label="Payment terms" name="paymentTerms" defaultValue={review?.paymentTerms ?? 'Net 30'} />
      <Field label="Discount percent" name="discountPercent" defaultValue={review?.discountPercent ?? '0'} inputMode="decimal" />
      <Field label="Customer currency freight" name="freight" defaultValue={review?.freightAmount ?? '0'} inputMode="decimal" />
      <Field label="Estimated labor tariff USD per hour" name="laborCostRate" defaultValue={review?.estimate.quoteTariffs?.laborCostRate ?? ''} required={false} inputMode="decimal" hint="Quote estimate only. Blank means unknown." />
      <Field label="Estimated machine tariff USD per hour" name="machineCostRate" defaultValue={review?.estimate.quoteTariffs?.machineCostRate ?? ''} required={false} inputMode="decimal" />
      <Field label="Estimated overhead tariff USD per hour" name="overheadCostRate" defaultValue={review?.estimate.quoteTariffs?.overheadCostRate ?? ''} required={false} inputMode="decimal" />
      <fieldset className="wide"><legend>Delivery assumptions</legend>
        <p>Optional comparisons use a separate copy of the current plan. These inputs authorize no overtime or customer commitment. All times below are UTC.</p>
        <Field label="Planning start UTC" name="planningStart" type="datetime-local" required={false} defaultValue={futurePlanningStart} hint="Blank starts at the current server time." />
        {order.lines.map((line: any, i: number) => <Field key={line.id} label={`Line ${i + 1} first delivery quantity`} name={`partial.${line.id}`} required={false} inputMode="decimal" defaultValue={review?.partialLines?.find((part: any) => part.lineId === line.id)?.quantity} />)}
        <Field label="Remainder starts no earlier than" name="remainderStart" type="date" required={false} defaultValue={review?.remainderStart ?? ''} />
        <Choose label="Assumed overtime machine" name="overtimeMachine" required={false} defaultValue={review?.overtime?.find((window: any) => window.kind === 'machine')?.id ?? ''} options={s.machineCalendars.map((calendar: Rec) => ({ value: calendar.id, label: calendar.name }))} />
        <Choose label="Assumed overtime person calendar" name="overtimeLabor" required={false} defaultValue={review?.overtime?.find((window: any) => window.kind === 'labor')?.id ?? ''} options={s.laborCalendars.map((calendar: Rec) => ({ value: calendar.id, label: calendar.name }))} />
        <Field label="Assumed overtime start UTC" name="overtimeStart" type="datetime-local" required={false} defaultValue={review?.overtime?.[0]?.startsAt?.slice(0, 16)} />
        <Field label="Assumed overtime end UTC" name="overtimeEnd" type="datetime-local" required={false} defaultValue={review?.overtime?.[0]?.endsAt?.slice(0, 16)} />
        <Field label="Additional overtime tariff USD per hour" name="overtimePremiumRate" required={false} inputMode="decimal" defaultValue={review?.overtimePremiumRate ?? ''} />
        <Field label="Overtime assumption reason" name="overtimeReason" required={false} defaultValue={review?.overtime?.[0]?.reason ?? ''} />
      </fieldset>
      {order.lines.map((line: any, i: number) => <Field key={line.id} label={`Line ${i + 1} customer currency unit price`} name={`price.${line.id}`} defaultValue={review?.lines.find((quoted: any) => quoted.lineId === line.id)?.unitPrice ?? line.unitPrice} inputMode="decimal" />)}
    </Form>
  </Card>
}
