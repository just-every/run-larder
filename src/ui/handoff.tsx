import { CostReportNav, CostReports, InventoryClose } from './cost-reports'
import { byId, can, personName, rows, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip, Empty, Field, Form, Table, text } from './controls'
import { day, money, qty, when, words } from './format'

const tone = (status: string) => status === 'acknowledged' ? 'good' : status === 'mismatch' ? 'bad' : 'warn'

// Accepts the accountant's reply: one line per entry, "line,ledger reference,amount".
function parseAck(raw: string) {
  return raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean).filter(l => !/^line\b/i.test(l)).map(l => { const [lineId, ledgerId, amount, ...note] = l.split(',').map(x => x.trim()); return { lineId, ledgerId, amount, note: note.join(', ') } })
}

export function Handoff({ larder, id }: { larder: Larder; id?: string }) {
  if (id === 'periods') return <InventoryClose larder={larder} />
  if (id && ['margins','variances','performance'].includes(id)) return <CostReports key={id} larder={larder} report={id} />
  const s = larder.state!, batch = id ? byId(s, 'handoffs', id) : undefined
  const access = can(s, ['manager', 'accounts'])
  return <div className="page">
    <header className="page-head"><p className="eyebrow">Handoff</p><h1>{batch ? batch.reference : 'Accountant handoff'}</h1>
      <p className="meta">Larder prepares operational costs, receipts and invoice lines for your accountant's ledger. It posts no journals; the ledger stays the authority.</p></header>
    <CostReportNav />
    {batch ? <Batch larder={larder} h={batch} /> : <>
      <Card title="Ready to hand off" aside={<Chip tone={s.pendingHandoff ? 'info' : 'good'}>{s.pendingHandoff} movements</Chip>}>
        {access ? <Form submit="Prepare handoff batch" busy={larder.busy} onSubmit={async d => { const r = await larder.run('handoff.prepare', { note: text(d, 'note') }); if (r) window.location.hash = `handoff/${r.id}`; return r }}><Field label="Note for the accountant" name="note" required={false} /></Form> : <Empty>Ask a manager or your accounts person to prepare the handoff.</Empty>}
      </Card>
      <Card title="Batches">{rows(s, 'handoffs').length === 0 ? <Empty>No batches yet.</Empty> :
        <Table head={['Batch', 'Prepared', 'Lines', 'Net amount', 'Status']} numeric={[2, 3]}>{[...rows(s, 'handoffs')].reverse().map(h => <tr key={h.id}><td><a href={`#handoff/${h.id}`}>{h.reference}</a></td><td>{when(h.createdAt)} by {personName(s, h.createdBy)}</td><td className="num">{qty(String(h.lines.length))}</td><td className="num">{money(h.total)}</td><td><Chip tone={tone(h.status)}>{words(h.status)}</Chip></td></tr>)}</Table>}</Card>
    </>}
  </div>
}

function Batch({ larder, h }: { larder: Larder; h: Rec }) {
  const s = larder.state!, state = new Map<string, any>((h.reconciliation ?? []).map((r: any) => [r.lineId, r]))
  const lockedThrough = rows(s, 'costPeriods').at(-1)?.through
  const allLocked = lockedThrough && h.lines.every((line: any) => line.date <= lockedThrough)
  return <>
    <Card title="Lines" aside={<><Chip tone={tone(h.status)}>{words(h.status)}</Chip> <a className="button" href={`/api/larder/handoffs/${h.id}.csv`} download>Download CSV</a></>}>
      <Table head={['Posting date (UTC)', 'Type', 'Document', 'Party', 'Item', 'Qty', 'Amount', 'Ledger']} numeric={[5, 6]}>
        {h.lines.map((line: any) => {
          const ack = state.get(line.id)
          return <tr key={line.id}>
            <td>{day(line.date)}{lockedThrough && line.date <= lockedThrough && <small>Closed</small>}</td>
            <td>{line.type}
              {line.corrects && <small>Corrects <a href={`#handoff/${line.corrects.handoffId}`}>{line.corrects.reference}</a></small>}
              {line.correctsCostingMonth && <small>Closed costing month {line.correctsCostingMonth}</small>}
            </td>
            <td>{line.document}</td><td>{line.party}{line.partyReference && <small>{line.partyReference}</small>}</td>
            <td>{line.itemName}</td><td className="num">{qty(line.quantity)}</td><td className="num">{money(line.amountCents)}</td>
            <td>{ack && ack.state !== 'waiting'
              ? <Chip tone={ack.state === 'matched' ? 'good' : 'bad'}>{ack.state === 'matched' ? ack.ledgerId : `${ack.ledgerId}: ${money(ack.amount)}`}</Chip>
              : <Chip>Waiting</Chip>}</td>
          </tr>
        })}
      </Table>
    </Card>
    {allLocked && <p>This batch is locked by the <a href="#handoff/periods">inventory period close</a>.</p>}
    {!allLocked && can(s, ['manager', 'accounts']) && <Card title="Record the accountant's acknowledgement"><Form submit="Reconcile" busy={larder.busy} note="Paste each open line with its ledger reference and amount, separated by commas. A later entry can correct a mismatch on an open line." onSubmit={d => larder.run('handoff.acknowledge', { handoffId: h.id, version: h.version, entries: parseAck(text(d, 'entries')) })}>
      <label className="field wide"><span>Acknowledged lines</span><textarea name="entries" rows={6} required placeholder="line from the CSV,INV-1043,178.00" /></label></Form></Card>}
    <p><a href="#handoff">All batches</a></p>
  </>
}
