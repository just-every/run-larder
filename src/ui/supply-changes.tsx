import { useEffect, useState } from 'react'
import { can, rows, type Rec } from './api'
import type { Larder } from './app'
import { Chip, Choose, Field, Form, text } from './controls'
import { day, qty, words } from './format'

const noun: Record<string, string> = { expedite: 'Ask for it sooner', defer: 'Ask for it later', cancel: 'Cancel the unneeded quantity' }
const action: Record<string, string> = { expedite: 'Expedite', defer: 'Deferral', cancel: 'Cancellation' }
const deliveryLabels: Record<string, string> = {
  local: 'Saved to local outbox', accepted: 'Accepted by mail provider', rejected: 'Mail provider rejected the message',
  rate_limited: 'Mail provider rate limited the send', uncertain: 'Delivery uncertain',
}

export function ApprovedSupplyChanges({ larder, po }: { larder: Larder; po: Rec }) {
  const s = larder.state!
  const changes = rows(s, 'approvals').filter(a => a.subjectId === po.id && a.category === 'supply-change' && a.decision === 'approved')
  if (!changes.length) return null
  const supplier = rows(s, 'parties').find(p => p.id === po.supplierId)
  const buyer = can(s, ['manager', 'buyer'])
  return <section aria-label="Approved supply changes">
    <h3>Approved supply changes</h3>
    {changes.map(a => {
      const rec = a.recommendation, delivery = a.delivery
      const index = po.lines.findIndex((line: any) => line.id === rec.lineId), line = po.lines[index]
      const unit = a.supplierTerms?.unit ?? rows(s, 'items').find(i => i.id === rec.itemId)?.baseUnit
      const ordered = a.revisedOrderedQuantity
      const confirmation = a.cancellationConfirmation
      const status = delivery ? deliveryLabels[delivery.status] ?? deliveryLabels.uncertain : a.canSend ? 'Ready to send' : 'Approval no longer current'
      return <div className="line" key={a.id}>
        <p><strong>{action[rec.kind]} · line {index + 1}</strong> <Chip tone={delivery?.status === 'uncertain' || delivery?.status === 'rejected' || delivery?.status === 'rate_limited' ? 'warn' : 'info'}>{status}</Chip></p>
        <p>{rec.kind === 'cancel'
          ? <>Requested cancellation of {qty(rec.quantity)} {unit}.{ordered !== undefined && ` Revised ordered quantity ${qty(ordered)} ${unit}.`}
            {confirmation ? ` Supplier confirmed ${qty(confirmation.orderedQuantity)} ${unit} · ${words(confirmation.source)} · ${confirmation.reference}.`
              : ' Supplier acknowledgment pending.'}</>
          : <>Requested {qty(rec.quantity)} {unit} by {day(rec.requestedDate)}. Supplier-confirmed date {line?.confirmedDate ? day(line.confirmedDate) : 'pending'}.</>}
        </p>
        {delivery && <details className="details">
          <summary>View supplier email</summary>
          <dl><dt>From</dt><dd>{delivery.message.from}</dd><dt>To</dt><dd>{delivery.message.to.join(', ')}</dd><dt>Subject</dt><dd>{delivery.message.subject}</dd></dl>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{delivery.message.text}</p>
        </details>}
        {delivery?.status === 'uncertain' && <p className="muted">Check with the supplier before following up.</p>}
        {rec.kind === 'cancel' && delivery && !confirmation && buyer && ordered !== undefined && <details className="details">
          <summary>Record supplier acknowledgment</summary>
          <Form submit="Save acknowledgment" quiet busy={larder.busy} onSubmit={d => larder.run('supply.change.confirmCancellation', {
            poId: po.id, approvalId: a.id, version: a.version, orderedQuantity: text(d, 'quantity'),
            source: text(d, 'source'), supplierReference: text(d, 'reference'),
          })}>
            <Field label="Supplier-confirmed ordered quantity" name="quantity" inputMode="decimal" />
            <Choose label="Acknowledgment received by" name="source" options={['phone', 'email', 'portal', 'in person', 'other'].map(value => ({ value, label: words(value) }))} />
            <Field label="Acknowledgment reference" name="reference" />
          </Form>
        </details>}
        {a.canSend && buyer && supplier?.email && <div>
          <p className="muted" style={{ overflowWrap: 'anywhere' }}>To {supplier.email}</p>
          <button type="button" className="button" disabled={larder.busy} onClick={() => void larder.run('supply.change.send', { poId: po.id, approvalId: a.id, recipient: supplier.email })}>Send to supplier</button>
        </div>}
      </div>
    })}
    {supplier && buyer && changes.some(a => a.canSend) && <details className="details">
      <summary>{supplier.email ? 'Edit supplier email' : 'Add supplier email'}</summary>
      <Form submit="Save supplier email" quiet busy={larder.busy} onSubmit={d => larder.run('party.save', {
        id: supplier.id, version: supplier.version, name: supplier.name, kind: supplier.kind,
        email: text(d, 'email'), terms: supplier.terms, ein: supplier.ein, abn: supplier.abn, minShelfLifeDays: supplier.minShelfLifeDays,
      })}>
        <Field label="Supplier email" name="email" type="email" defaultValue={supplier.email} />
      </Form>
    </details>}
  </section>
}

// MRP-007: the recommendations on one purchase order, each with the orders it affects, and the decision.
export function SupplyChanges({ larder, po }: { larder: Larder; po: Rec }) {
  const s = larder.state!, [plan, setPlan] = useState<any>(null), [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController(); setError('')
    fetch('/api/larder/planning/supply-changes', { signal: controller.signal, credentials: 'same-origin', cache: 'no-store' }).then(async r => { const b: any = await r.json(); if (!r.ok) throw Error(b.error?.message ?? 'Recommendations could not load.'); setPlan(b) }).catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [s.version])
  const mine = (plan?.recommendations ?? []).filter((r: any) => r.poId === po.id)
  if (error) return <p role="alert">{error}</p>
  if (!mine.length) return null
  const decide = can(s, ['manager', 'buyer'])
  return <div aria-label="Supply change recommendations"><h3>Supply changes to consider</h3>
    {mine.map((r: any) => <div className="line" key={r.key}>
      <p><Chip tone={r.kind === 'expedite' ? 'warn' : 'info'}>{noun[r.kind] ?? r.kind}</Chip> {qty(r.quantity)} {r.requestedDate && <>by {day(r.requestedDate)}</>}</p>
      <p className="muted">{r.reason}</p>
      {r.affected.length > 0 && <ul>{r.affected.map((a: any, i: number) => <li key={i}>{a.reference} needs {qty(a.shortage ?? a.quantity)} by {day(a.requiredBy)}</li>)}</ul>}
      {r.requested && <p className="muted">Requested: {r.requested.reason}</p>}
      {decide && !r.requested && <Form submit="Record decision" quiet busy={larder.busy} onSubmit={d => larder.run(`supply.change.${text(d, 'decision')}`, { key: r.key, version: plan.version, asOf: plan.asOf, inputsDigest: r.inputsDigest, reason: text(d, 'reason') })}>
        <Choose label="Decision" name="decision" options={[{ value: 'approve', label: 'Approve' }, { value: 'reject', label: 'Reject' }]} /><Field label="Reason" name="reason" />
      </Form>}
    </div>)}
    <p className="muted">Send a request from Approved supply changes. Use supplier confirmation to record the supplier’s date.</p>
  </div>
}

// BUY-002: reserve a receipt's accepted stock for the jobs and orders the dated plan pegs it to.
export function ReceiptAllocation({ larder, receipt }: { larder: Larder; receipt: Rec }) {
  const s = larder.state!, allocations = rows(s, 'approvals').filter(a => a.category === 'receipt-allocation' && a.subjectId === receipt.id)
  const allocate = async () => {
    const res = await fetch(`/api/larder/planning/pegging?kind=receipt&id=${receipt.id}`, { credentials: 'same-origin', cache: 'no-store' }), pegs: any = await res.json()
    if (!res.ok) return false
    return larder.run('receipt.allocate', { receiptId: receipt.id, version: pegs.version, asOf: pegs.asOf, reason: 'Allocate the accepted stock to the demand it is pegged to' })
  }
  return <span>{can(s, ['manager', 'warehouse']) && <button type="button" className="button" disabled={larder.busy} onClick={() => void allocate()}>Allocate accepted stock</button>}
    {allocations.map(a => <small key={a.id}> Allocated {a.allocated.map((x: any) => `${qty(x.quantity)} to ${x.reference}`).join(', ') || 'nothing new'}{(a.takenFrom ?? []).length > 0 && `, taking ${a.takenFrom.map((x: any) => `${qty(x.quantity)} from ${x.reference}`).join(', ')}`}{a.skipped.length > 0 && `; ${a.skipped.length} not allocated`}.</small>)}</span>
}
