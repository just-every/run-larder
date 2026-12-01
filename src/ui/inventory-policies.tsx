import { useState } from 'react'
import { byId, can, itemName, locationName, rows, type Rec } from './api'
import type { Larder } from './app'
import { Card, Choose, Empty, Field, Form, options, Table, text } from './controls'
import { day, money, qty, words } from './format'
import { InventoryPlanView } from './inventory-plan-view'

export function InventoryPolicies({ larder }: { larder: Larder }) {
  const s = larder.state!, run = larder.run, busy = larder.busy, policies = rows(s, 'inventoryPolicies')
  const maintain = can(s, ['manager', 'production', 'planner']), prepare = can(s, ['manager', 'buyer', 'production', 'planner', 'agent'])
  const [selected, setSelected] = useState('')
  const today = new Date().toISOString().slice(0, 10)
  const policyKey = (p: Rec) => `${p.itemId}:${p.locationId}`
  const current = new Map<string, Rec>()
  for (const p of policies) {
    if (p.effectiveOn > today) continue
    const prior = current.get(policyKey(p))
    if (!prior || p.effectiveOn > prior.effectiveOn || (p.effectiveOn === prior.effectiveOn && p.revision > prior.revision)) current.set(policyKey(p), p)
  }
  const activePolicies = policies.filter(p => current.get(policyKey(p)) === p)
  const policy = activePolicies.find(p => p.id === selected) ?? activePolicies.at(-1)
  const supplies = policy ? [...rows(s, 'workOrders').filter(w => w.itemId === policy.itemId && ['draft', 'released'].includes(w.status) && !w.inventoryPolicy).map(w => ({ value: `workOrders:${w.id}`, label: `${w.reference} · ${qty(w.quantity)}` })), ...rows(s, 'purchaseOrders').filter(p => ['draft', 'approved', 'confirmed', 'part received'].includes(p.status)).flatMap(p => p.lines.filter((l: any) => l.itemId === policy.itemId && !l.inventoryPolicy && !p.inventoryPolicy).map((l: any) => ({ value: `purchaseOrders:${p.id}:${l.id}`, label: `${p.reference} · ${qty(l.quantity)}` })))] : []
  return <>
    <Card title="SKU and location policies"><p>Plan stock replenishment or customer-pegged manufacturing/assembly. <a href="#more/setup">Catalog bulk edit</a> maintains the authoritative reorder, safety, min/max, default-bin and lead-time settings. Quantities use base units; dates and calendar-day lead times use UTC.</p>
      {!policies.length ? <Empty>No inventory policies yet.</Empty> : <Table head={['Item / settings location', 'Mode', 'Effective / revision', 'Batch / multiple']} numeric={[3]}>{policies.map(p => <tr key={p.id}><td>{itemName(s, p.itemId)}<small>{locationName(s, p.locationId)}</small></td><td>{words(p.mode)}</td><td>{day(p.effectiveOn)} · {p.revision}</td><td>{qty(p.batchSize)} / {qty(p.orderMultiple)}</td></tr>)}</Table>}
      {maintain && <Form title="Save an immutable policy revision" submit="Save inventory policy" busy={busy} onSubmit={d => {
        const itemId = text(d, 'itemId'), locationId = text(d, 'locationId'), previous = policies.filter(p => p.itemId === itemId && p.locationId === locationId).sort((a, b) => b.revision - a.revision)[0]
        return run('inventory.policy', { itemId, locationId, previousId: previous?.id ?? null, mode: text(d, 'mode'), effectiveOn: text(d, 'effectiveOn'), batchSize: text(d, 'batchSize'), orderMultiple: text(d, 'orderMultiple'), reason: text(d, 'reason') })
      }}><Choose label="Policy item" name="itemId" options={options(rows(s, 'items').filter(i => !i.archived), i => `${i.name} · ${i.sku}`)} /><Choose label="Policy settings location" name="locationId" options={options(rows(s, 'locations').filter(l => !l.archived), l => l.name)} /><Choose label="Supply policy" name="mode" options={['make-to-stock', 'make-to-order', 'assemble-to-order'].map(value => ({ value, label: words(value) }))} /><Field label="Policy effective date" name="effectiveOn" type="date" defaultValue={new Date().toISOString().slice(0, 10)} /><Field label="Batch size" name="batchSize" inputMode="decimal" defaultValue="1" /><Field label="Order multiple" name="orderMultiple" inputMode="decimal" defaultValue="1" /><Field label="Policy reason" name="reason" /></Form>}
    </Card>
    <InventoryBacktests larder={larder} today={today} />
    {prepare && policy && <Card title="Prepare an inventory plan"><Choose label="Inventory policy revision" name="policy" value={policy.id} onChange={(e: any) => setSelected(e.target.value)} options={activePolicies.map(p => ({ value: p.id, label: `${itemName(s, p.itemId)} · ${locationName(s, p.locationId)} · ${words(p.mode)} · revision ${p.revision}` }))} />
      <Form submit="Preview inventory plan" busy={busy} note="Choose confirmed customer orders for this bin. Previously assigned open demand is always included. Available stock above the inventory floor is shared in rank order; hard reservations stay protected. Late supply is labelled, never a feasible capacity promise." onSubmit={d => run('inventory.preview', { policyId: policy.id, orderIds: d.getAll('orderId').map(String), reason: text(d, 'reason') })}>
        <fieldset className="lines wide"><legend>Customer demand</legend>{rows(s, 'salesOrders').filter(o => ['confirmed', 'part shipped'].includes(o.status) && o.lines.some((l: any) => l.itemId === policy.itemId)).map(o => <label key={o.id} className="check"><input type="checkbox" name="orderId" value={o.id} /> {o.reference} · {day(o.promiseDate)}</label>)}<p className="muted">Leave empty for stock replenishment without new customer demand.</p></fieldset><Field label="Inventory planning reason" name="reason" />
      </Form>
      {maintain && supplies.length > 0 && <Form title="Locate existing supply" submit="Record supply planning bin" busy={busy} note="Give an existing document the policy’s physical bin. This adds planning metadata only; it changes no quantities, dates, spend or physical stock." onSubmit={d => { const [kind, documentId, lineId] = text(d, 'supply').split(':'); const doc = byId(s, kind, documentId)!; return run('inventory.supplyAssign', { policyId: policy.id, kind, documentId, lineId, version: doc.version, reason: text(d, 'reason') }) }}><Choose label="Unlocated supply document" name="supply" options={supplies} /><Field label="Supply location reason" name="reason" /></Form>}
    </Card>}
    {[...rows(s, 'inventoryPlans')].reverse().map(plan => <InventoryPlanView key={plan.id} larder={larder} plan={plan} />)}
  </>
}

function InventoryBacktests({ larder, today }: { larder: Larder; today: string }) {
  const s = larder.state!
  const authorized = can(s, ['manager', 'production', 'planner']) && !s.actor.scope?.costs
  const reviews = rows(s, 'inventoryBacktests')
  const items = rows(s, 'items').filter(item => item.kind === 'buy' && !item.archived)
  const locations = rows(s, 'locations').filter(location => !location.archived)
  return <>
    {authorized && items.length > 0 && locations.length > 0 && <Card title="Backtest replenishment policies">
      <Form submit="Compare batch sizes" busy={larder.busy} note="Replay dispatched sales demand and accepted-receipt lead times for one purchased SKU in its default bin. Both batches start with the same opening stock and use the same reorder settings." onSubmit={d => larder.run('inventory.backtest.preview', {
        itemId: text(d, 'itemId'), locationId: text(d, 'locationId'), from: text(d, 'from'), through: text(d, 'through'),
        batchA: text(d, 'batchA'), batchB: text(d, 'batchB'),
      })}>
        <Choose label="Backtest SKU" name="itemId" options={options(items, item => `${item.name} · ${item.sku}`)} />
        <Choose label="Backtest settings location" name="locationId" options={options(locations, location => location.name)} />
        <Field label="History start" name="from" type="date" max={today} />
        <Field label="History end" name="through" type="date" max={today} defaultValue={today} />
        <Field label="First batch size" name="batchA" inputMode="decimal" />
        <Field label="Second batch size" name="batchB" inputMode="decimal" />
      </Form>
    </Card>}
    {[...reviews].reverse().map(review => <BacktestView key={review.id} larder={larder} review={review} authorized={authorized} today={today} />)}
  </>
}

function BacktestView({ larder, review, authorized, today }: { larder: Larder; review: Rec; authorized: boolean; today: string }) {
  const s = larder.state!, policy = byId(s, 'inventoryPolicies', review.policyId)
  const fresh = review.stateVersion === s.version && review.asOf === today
  const approve = authorized && (s.actor.role === 'owner' || s.actor.id !== review.preparedBy) && !s.actor.scope?.removed?.includes('inventory.backtest.approve')
  const nextDay = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  const alternatives: { batchSize: string; filledOrders: number; orderFillPercent: string; averageOnHand: string; averageInventoryValue: string | null }[] = review.alternatives
  return <Card title={`Batch comparison · ${itemName(s, review.itemId)}`}>
    <p>{locationName(s, review.poolLocationId)} · {day(review.from)} to {day(review.through)} · {qty(review.demandOrders)} order-days · {qty(review.demandUnits)} units of dispatched demand</p>
    <Table head={['Batch size', 'Order-day fill rate', 'Average on-hand units', 'Average inventory value']} numeric={[0, 1, 2, 3]}>
      {alternatives.map(batch => <tr key={batch.batchSize}>
        <td>{qty(batch.batchSize)}</td>
        <td>{qty(batch.orderFillPercent)}%<small>{qty(batch.filledOrders)} of {qty(review.demandOrders)} order-days filled in full</small></td>
        <td>{qty(batch.averageOnHand)}</td>
        <td>{batch.averageInventoryValue === null ? 'Standard cost unavailable' : money(batch.averageInventoryValue)}</td>
      </tr>)}
    </Table>
    <p className="muted">The replay counts each order’s daily dispatched demand once. It drops any simulated shortfall at the end of the day. Value uses daily closing inventory at the current standard unit cost.</p>
    <details>
      <summary>History and policy settings</summary>
      <p>Opening stock {qty(review.openingOnHand)} · reorder point {qty(review.reorderPoint)} · protected floor {qty(review.floor)} · target {qty(review.target)} · order multiple {qty(review.orderMultiple)}</p>
      <Table head={['Accepted receipt', 'PO approved', 'Received', 'Lead days']} numeric={[3]}>
        {review.leadSamples.map((sample: { receiptId: string; approvedOn: string; receivedOn: string; days: number }) => <tr key={sample.receiptId}>
          <td>{byId(s, 'receipts', sample.receiptId)?.reference ?? 'Recorded receipt'}</td><td>{day(sample.approvedOn)}</td><td>{day(sample.receivedOn)}</td><td>{sample.days}</td>
        </tr>)}
      </Table>
    </details>
    {policy && <p>Revision {policy.revision} · batch size {qty(review.selectedBatchSize)} · effective {day(review.effectiveOn)}</p>}
    {review.status === 'preview' && !fresh && <p className="warn-text">Run a fresh backtest before approval.</p>}
    {review.status === 'preview' && fresh && !approve && <p>A different authorized person can approve this comparison. The owner may approve their own.</p>}
    {review.status === 'preview' && fresh && approve && <Form submit="Approve batch policy" busy={larder.busy} onSubmit={d => larder.run('inventory.backtest.approve', {
      backtestId: review.id, version: review.version, batchSize: text(d, 'batchSize'), effectiveOn: text(d, 'effectiveOn'), reason: text(d, 'reason'),
    })}>
      <Choose label="Reviewed batch size" name="batchSize" options={alternatives.map(batch => ({ value: batch.batchSize, label: qty(batch.batchSize) }))} />
      <Field label="Batch policy effective date" name="effectiveOn" type="date" min={nextDay} />
      <Field label="Batch policy approval reason" name="reason" />
    </Form>}
  </Card>
}
