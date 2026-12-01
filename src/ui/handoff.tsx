import { useState } from 'react'
import { decimal } from '../larder/decimal'
import { CostReports } from './cost-reports'
import { byId, can, personName, rows, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip, Choose, Empty, Field, Form, Table, text } from './controls'
import { day, localDay, money, qty, when, words } from './format'

const tone = (status: string) => status === 'acknowledged' ? 'good' : status === 'mismatch' ? 'bad' : 'warn'

// Accepts the accountant's reply: one line per entry, "line,ledger reference,amount".
function parseAck(raw: string) {
  return raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean).filter(l => !/^line\b/i.test(l)).map(l => { const [lineId, ledgerId, amount, ...note] = l.split(',').map(x => x.trim()); return { lineId, ledgerId, amount, note: note.join(', ') } })
}

export function Handoff({ larder, id }: { larder: Larder; id?: string }) {
  if (id && ['margins','variances','performance'].includes(id)) return <CostReports key={id} larder={larder} report={id} />
  const s = larder.state!, batch = id ? byId(s, 'handoffs', id) : undefined, journal = id ? byId(s, 'journalAdjustments', id) : undefined
  const access = can(s, ['manager', 'accounts'])
  return <div className="page">
    <header className="page-head"><p className="eyebrow">Handoff</p><h1>{journal?.reference ?? batch?.reference ?? 'Accountant handoff'}</h1>
      <p className="meta">Prepare operational costs, receipts, invoice lines and journal adjustments for your accountant's ledger.</p></header>
    <nav aria-label="Cost reports"><a href="#handoff/margins">Order margins</a> · <a href="#handoff/variances">Job cost variances</a> · <a href="#handoff/performance">Production performance</a></nav>
    {journal ? <Journal larder={larder} j={journal} /> : batch ? <Batch larder={larder} h={batch} /> : <>
      <Card title="Ready to hand off" aside={<Chip tone={s.pendingHandoff ? 'info' : 'good'}>{s.pendingHandoff} movements</Chip>}>
        {access ? <Form submit="Prepare handoff batch" busy={larder.busy} onSubmit={async d => { const r = await larder.run('handoff.prepare', { note: text(d, 'note') }); if (r) window.location.hash = `handoff/${r.id}`; return r }}><Field label="Note for the accountant" name="note" required={false} /></Form> : <Empty>Ask a manager or your accounts person to prepare the handoff.</Empty>}
      </Card>
      <Card title="Batches">{rows(s, 'handoffs').length === 0 ? <Empty>No batches yet.</Empty> :
        <Table head={['Batch', 'Prepared', 'Lines', 'Net amount', 'Status']} numeric={[2, 3]}>{[...rows(s, 'handoffs')].reverse().map(h => <tr key={h.id}><td><a href={`#handoff/${h.id}`}>{h.reference}</a></td><td>{when(h.createdAt)} by {personName(s, h.createdBy)}</td><td className="num">{qty(String(h.lines.length))}</td><td className="num">{money(h.total)}</td><td><Chip tone={tone(h.status)}>{words(h.status)}</Chip></td></tr>)}</Table>}</Card>
      {(s.journalAccess?.prepare || s.journalAccess?.approve) && <Card title="Journal adjustments">
        {rows(s, 'journalAdjustments').length === 0 ? <Empty>Open a handoff batch to prepare an adjustment for one of its lines.</Empty> :
          <Table head={['Journal', 'Source batch', 'Date', 'Debits and credits', 'Status']} numeric={[3]}>
            {[...rows(s, 'journalAdjustments')].reverse().map(j => <tr key={j.id}><td><a href={`#handoff/${j.id}`}>{j.reference}</a></td><td>{j.source.reference}</td><td>{day(j.date)}</td><td className="num">{money(j.totalUsd)}</td><td><JournalStatus j={j} /></td></tr>)}
          </Table>}
      </Card>}
    </>}
  </div>
}

function Batch({ larder, h }: { larder: Larder; h: Rec }) {
  const s = larder.state!, state = new Map<string, any>((h.reconciliation ?? []).map((r: any) => [r.lineId, r]))
  return <>
    <Card title="Lines" aside={<><Chip tone={tone(h.status)}>{words(h.status)}</Chip> {s.journalAccess?.prepare && <a className="button" href={`/api/larder/handoffs/${h.id}.csv`} download>Download CSV</a>}</>}>
      <Table head={['Date', 'Type', 'Document', 'Party', 'Item', 'Qty', 'Amount', 'Ledger']} numeric={[5, 6]}>{h.lines.map((l: any, i: number) => { const r = state.get(l.id); const moved = s.movements.find((m: any) => m.id === l.movementIds[0]); return <tr key={l.id}><td>{moved ? localDay(moved.createdAt) : day(l.date)}</td><td>{l.type}{l.corrects && <small>corrects {l.corrects.reference}</small>}</td><td>{l.document}<small>Line {i + 1}</small></td><td>{l.party}{l.partyReference && <small>{l.partyReference}</small>}</td><td>{l.itemName}</td><td className="num">{qty(l.quantity)}</td><td className="num">{money(l.amountCents)}</td><td>{r && r.state !== 'waiting' ? <><Chip tone={r.state === 'matched' ? 'good' : 'bad'}>{r.state === 'matched' ? r.ledgerId : `${r.ledgerId}: ${money(r.amount)}`}</Chip></> : <Chip>Waiting</Chip>}</td></tr> })}</Table>
    </Card>
    {can(s, ['manager', 'accounts']) && <Card title="Record the accountant's acknowledgement"><Form submit="Reconcile" busy={larder.busy} note="Paste one line per entry: line, ledger reference, amount. Amounts that differ are flagged as mismatches; a later entry for the same line records a correction." onSubmit={d => larder.run('handoff.acknowledge', { handoffId: h.id, version: h.version, entries: parseAck(text(d, 'entries')) })}>
      <label className="field wide"><span>Acknowledged lines</span><textarea name="entries" rows={6} required placeholder="line from the CSV,INV-1043,178.00" /></label></Form></Card>}
    {s.journalAccess?.prepare && <Card title="Prepare journal adjustment"><JournalForm key={h.id} larder={larder} batch={h} /></Card>}
    <p><a href="#handoff">All batches</a></p>
  </>
}

function sourceLineLabel(line: any, index: number) {
  return [`Line ${index + 1}`, line.type, line.document, line.itemSku || line.itemName, money(line.amountCents)].filter(Boolean).join(' · ')
}

function JournalStatus({ j }: { j: Rec }) {
  return <Chip tone={j.status === 'approved' ? 'good' : 'warn'}>{j.status === 'approved' ? 'Ready to export' : 'Awaiting approval'}</Chip>
}

function Journal({ larder, j }: { larder: Larder; j: Rec }) {
  const s = larder.state!, approved = j.status === 'approved'
  const batch = byId(s, 'handoffs', j.source.handoffId)
  const sourceIndex = batch?.lines.findIndex((line: any) => line.id === j.source.lineId) ?? -1
  const signatures = rows(s, 'approvalSignatures').filter(sig => sig.category === 'ledger' && sig.subjectId === j.id)
  const current = signatures.filter(sig => sig.status === 'valid'), policy = rows(s, 'approvalPolicies').find(p => p.category === 'ledger' && p.enabled)
  const thresholdApplies = policy && decimal(j.totalUsd) >= decimal(policy.threshold)
  const required = current[0]?.signaturesRequired ?? (thresholdApplies ? policy.signatures : 1)
  const canReview = s.journalAccess?.approve && j.preparedBy !== s.actor.id
  const canSign = canReview && !current.some(sig => sig.signerId === s.actor.id || sig.seat === s.actor.id)
  const approve = (extra: object) => larder.run('handoff.journal.approve', { journalId: j.id, version: j.version, ...extra })
  return <>
    <Card title="Journal adjustment" aside={<><JournalStatus j={j} /> {approved && s.journalAccess?.prepare && <a className="button" href={`/api/larder/handoffs/journals/${j.id}.csv`} download>Download journal CSV</a>}</>}>
      <p><a href={`#handoff/${j.source.handoffId}`}>{j.source.reference}</a> · {sourceIndex >= 0 ? sourceLineLabel(batch!.lines[sourceIndex], sourceIndex) : j.source.lineId}</p>
      <p>{day(j.date)} · {j.reason}</p>
      <Table head={['Account', 'Debit (USD)', 'Credit (USD)']} numeric={[1, 2]}>
        {j.lines.map((line: any, i: number) => <tr key={i}><td>{line.account}</td><td className="num">{line.side === 'debit' ? money(line.amountUsd) : '—'}</td><td className="num">{line.side === 'credit' ? money(line.amountUsd) : '—'}</td></tr>)}
        <tr><th scope="row">Total</th><td className="num">{money(j.totalUsd)}</td><td className="num">{money(j.totalUsd)}</td></tr>
      </Table>
    </Card>
    <Card title="Review">
      {approved ? <p>Released for export by {j.decision.name} on {when(j.decision.at)}.{j.decision.override && <small>Owner override: {j.decision.override.reason} (accountable: {j.decision.override.accountableName})</small>}</p>
        : <p>{current.length} of {required} approvals for revision {j.version}. Revising the journal invalidates earlier signatures.</p>}
      {signatures.length > 0 && <Table head={['Revision', 'Signer', 'Signed', 'Status']}>
        {signatures.map(sig => <tr key={sig.id}><td>{sig.subjectVersion}</td><td>{sig.signerName}{sig.onBehalfOf && <small>for {personName(s, sig.onBehalfOf)}</small>}</td><td>{when(sig.signedAt)}</td><td>{words(sig.status)}</td></tr>)}
      </Table>}
      {!approved && canSign && <Form submit="Approve journal revision" busy={larder.busy} onSubmit={d => approve({ note: text(d, 'note') })}><Field label="Approval note" name="note" required={false} /></Form>}
      {!approved && canReview && s.actor.role === 'owner' && (current.length > 0 || thresholdApplies) && <details><summary>Owner override</summary>
        <Form submit="Approve with override" busy={larder.busy} onSubmit={d => approve({ override: { accountableId: text(d, 'accountable'), reason: text(d, 'reason') } })}>
          <Choose label="Accountable person" name="accountable" options={rows(s, 'people').filter(p => ['owner', 'manager'].includes(p.role)).map(p => ({ value: p.id, label: p.name }))} />
          <Field label="Override reason" name="reason" maxLength={400} />
        </Form>
      </details>}
    </Card>
    {!approved && s.journalAccess?.prepare && (s.actor.id === j.preparedBy || s.actor.role === 'owner') && <Card title="Revise journal"><JournalForm key={`${j.id}:${j.version}`} larder={larder} journal={j} /></Card>}
    <p><a href="#handoff">All handoffs</a></p>
  </>
}

function JournalForm({ larder, batch, journal }: { larder: Larder; batch?: Rec; journal?: Rec }) {
  const [count, setCount] = useState(journal?.lines.length ?? 2)
  return <Form submit={journal ? 'Save journal revision' : 'Prepare journal draft'} busy={larder.busy} onSubmit={async d => {
    const terms = { date: text(d, 'date'), reason: text(d, 'reason'), lines: Array.from({ length: count }, (_, i) => ({ account: text(d, `account-${i}`), side: text(d, `side-${i}`), amountUsd: text(d, `amount-${i}`) })) }
    const result = journal ? await larder.run('handoff.journal.revise', { journalId: journal.id, version: journal.version, ...terms })
      : await larder.run('handoff.journal.prepare', { handoffId: batch!.id, lineId: text(d, 'source'), ...terms })
    if (result) window.location.hash = `handoff/${result.id}`
    return result
  }}>
    {batch && <Choose label="Source line" name="source" options={batch.lines.map((line: any, i: number) => ({ value: line.id, label: sourceLineLabel(line, i) }))} />}
    <Field label="Journal date" name="date" type="date" defaultValue={journal?.date} />
    <Field label="Reason" name="reason" defaultValue={journal?.reason} maxLength={400} />
    <fieldset className="lines wide"><legend>Journal lines</legend>
      {Array.from({ length: count }, (_, i) => <div className="line" key={i}>
        <Field label={`Account ${i + 1}`} name={`account-${i}`} defaultValue={journal?.lines[i]?.account} maxLength={120} />
        <Choose label={`Side ${i + 1}`} name={`side-${i}`} defaultValue={journal?.lines[i]?.side ?? (i === 0 ? 'debit' : 'credit')} options={[{ value: 'debit', label: 'Debit' }, { value: 'credit', label: 'Credit' }]} />
        <Field label={`Amount ${i + 1} (USD)`} name={`amount-${i}`} inputMode="decimal" defaultValue={journal?.lines[i]?.amountUsd} />
      </div>)}
      {count < 50 && <button type="button" className="button" onClick={() => setCount(count + 1)}>Add line</button>}
      {count > 2 && <button type="button" className="button" onClick={() => setCount(count - 1)}>Remove last line</button>}
    </fieldset>
  </Form>
}
