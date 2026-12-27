import { positive, qty, words } from './format'
import type { Larder } from './app'
import { byId, can, itemName, locationName, pickBalances, rows, type Rec } from './api'
import { Card, Field, Form, Table, text } from './controls'

export function WavePicking({ larder }: { larder: Larder }) {
  const s = larder.state!
  if (!can(s, ['manager', 'warehouse'])) return null
  const reserved = rows(s, 'reservations').filter(r => r.demandKind === 'sales' && byId(s, 'locations', r.locationId)?.binCode)
  const picks = pickBalances(s, reserved).filter(x => positive(x.toPick))
  const orders = rows(s, 'salesOrders').filter(o => ['confirmed', 'part shipped'].includes(o.status) && picks.some(({ r }) => r.demandId === o.id))
  function prepare(d: FormData) {
    const selected = orders.filter(o => d.get(o.id) === 'on').map(o => ({
      orderId: o.id,
      lines: picks.filter(({ r }) => r.demandId === o.id).map(({ r }) => ({
        lineId: r.lineId, locationId: r.locationId, quantity: text(d, `quantity.${r.id}`),
      })),
    }))
    return larder.run('wave.prepare', { reason: text(d, 'reason'), orders: selected })
  }
  return <Card title="Wave picking"><p>Review one bin-sequenced list, collect its exact quantities, then confirm the sort to each order. Reservations remain until shipment; a changed record requires a fresh wave.</p>
    {orders.length < 2 ? <p className="muted">A wave needs at least two orders with unpicked reservations in named site bins.</p> : <Form submit="Review pick wave" busy={larder.busy} onSubmit={prepare}>
      {orders.map(o => <label className="field" key={o.id}><span>Include {o.reference}</span><input type="checkbox" name={o.id} /></label>)}
      {picks.map(({ r, toPick }) => <Field key={`${r.id}:${toPick}`} label={`Pick quantity ${byId(s, 'salesOrders', r.demandId)?.reference} ${locationName(s, r.locationId)}`}
        name={`quantity.${r.id}`} defaultValue={toPick} hint={`${itemName(s, r.itemId)} · ${qty(toPick)} to pick`} inputMode="decimal" />)}
      <Field label="Wave review reason" name="reason" />
    </Form>}
    {rows(s, 'pickWaves').map(w => <section key={w.id} aria-label={`Wave ${w.reference}`}><h3>{w.reference} · {w.status}</h3>
      <Table head={['Bin', 'Item', 'Lot', 'Quantity', 'Sort to order']}>
        {w.lines.map((l: Rec, i: number) => <tr key={i}><td>{locationName(s, l.locationId)}<small>{byId(s, 'locations', l.locationId)?.binCode}</small></td><td>{itemName(s, l.itemId)}</td><td>{byId(s, 'lots', l.lotId)?.code ?? 'Unlotted'}</td><td>{l.quantity}</td><td>{l.reference}</td></tr>)}
      </Table>
      {w.status === 'review' && w.stateVersion !== s.version && <p>Review expired: prepare a new wave.</p>}
      {w.status === 'review' && w.stateVersion === s.version && <Form submit="Confirm picked and sorted wave" busy={larder.busy} onSubmit={d => larder.run('wave.pick', { waveId: w.id, version: w.version, reason: text(d, 'reason') })}><Field label={`Sort confirmation reason for ${w.reference}`} name="reason" /></Form>}
      {w.shipmentIds?.map((id: string) => {
        const shipment = byId(s, 'shipments', id)
        if (!shipment) return null
        const lines: Rec[] = shipment.lines
        const bins = lines.filter((line, i) => lines.findIndex(l => l.lineId === line.lineId && l.locationId === line.locationId) === i)
        return <p key={id}>
          <a href={`#orders/${shipment.orderId}`}>{byId(s, 'salesOrders', shipment.orderId)?.reference}</a>
          {' · '}{words(shipment.status)} {lines.map(l => `${qty(l.quantity)} ${itemName(s, l.itemId)}`).join(', ')}
          {['picked', 'packed'].includes(shipment.status) && ' · reservation retained until shipment'}
          {bins.map((l, i) => {
            const remaining = picks.find(({ r }) => r.demandId === shipment.orderId && r.lineId === l.lineId && r.locationId === l.locationId)
            return <span key={i}> · unpicked reserved {qty(remaining?.toPick)} at {locationName(s, l.locationId)}</span>
          })}
        </p>
      })}
    </section>)}
  </Card>
}
