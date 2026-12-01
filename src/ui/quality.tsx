// Inspection plans, quality holds and recall reconciliation.
import { useEffect, useState, type ChangeEvent } from 'react'
import type { recallPack } from '../larder/recall'
import { Nonconformances } from './nonconformance'
import { byId, can, itemName, locationName, personName, rows, type LarderState, type Rec } from './api'
import type { Larder } from './app'
import { Card, Chip, Choose, Empty, Field, Form, Table, fileBase64, options, text } from './controls'
import { when, words } from './format'

const upload = async (d: FormData, name: string) => {
  const file = d.get(name) as File | null
  return file && file.size ? [{ name: file.name, contentType: file.type || 'application/octet-stream', base64: await fileBase64(file) }] : []
}
const fileInput = (label: string, name: string, required = false) => <label className="field wide"><span>{label}</span><input type="file" name={name} required={required} accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.txt,.xlsx" /></label>
const stageLabel = (p: Rec) => p.stage === 'in-process' ? `In-process after operation ${p.operationSequence}` : p.stage === 'receipt' ? 'Receipt' : 'Final'
const limits = (m: Rec) => `target ${m.target} ${m.unit} · limits ${m.lower}–${m.upper}`
const qualified = (s: LarderState) => can(s, ['manager', 'quality'])

export function QualityPlans({ larder }: { larder: Larder }) {
  const s = larder.state!, plans = [...rows(s, 'inspectionPlans')].reverse(), made = rows(s, 'items').filter(i => !i.archived)
  const receipt = plans.filter(p => p.status === 'approved' && p.stage === 'receipt'), holds = rows(s, 'qualityHolds').filter(h => h.status === 'open')
  return <>
    <RecallWorkspace larder={larder} />
    <Nonconformances larder={larder} />
    <Card title="Inspection plans">
      <p className="meta">Plans apply by SKU and BOM revision once an owner or manager approves them. A measurement passes when it has exactly the plan’s sample count and every sample lies within its inclusive limits; the mean is shown to six decimal places. A failed required inspection holds the stock and the job’s operations until an owner or manager releases it after a passing retest.</p>
      {plans.length === 0 ? <Empty>No inspection plans yet.</Empty> : <Table head={['Plan', 'Item and revision', 'Stage', 'Sampling rule', 'Status', '']}>{plans.map(p => <tr key={p.id}>
        <td><strong>{p.name}</strong>{p.attachments?.length > 0 && <small>Spec {p.attachments.map((a: Rec) => a.name).join(', ')}</small>}</td>
        <td>{itemName(s, p.itemId)} · {p.revision === null ? 'every revision' : `revision ${p.revision}`}</td><td>{stageLabel(p)}{!p.required && ' · advisory'}</td>
        <td>{p.sampleSize} sampled · {p.measurements.map((m: Rec) => `${m.name} ${limits(m)}`).join('; ')}</td>
        <td><Chip tone={p.status === 'approved' ? 'good' : p.status === 'draft' ? 'warn' : 'neutral'}>{words(p.status)}</Chip><small>Prepared by {personName(s, p.preparedBy)}{p.approval && ` · approved by ${personName(s, p.approval.by)} ${when(p.approval.at)}`}</small></td>
        <td>{p.status === 'draft' && qualified(s) && <button className="button" disabled={larder.busy} onClick={() => larder.run('quality.plan.approve', { planId: p.id, version: p.version })}>Approve plan {p.name}</button>}</td></tr>)}</Table>}
    </Card>
    {can(s, ['manager', 'production', 'quality']) && <Card title="New inspection plan"><Form submit="Save plan" busy={larder.busy} onSubmit={async d => larder.run('quality.plan.save', {
      itemId: text(d, 'itemId'), revision: text(d, 'revision') || null, stage: text(d, 'stage'), operationSequence: text(d, 'operationSequence') || undefined, name: text(d, 'name'), sampleSize: text(d, 'sampleSize'), required: text(d, 'required') !== 'advisory',
      measurements: [{ name: text(d, 'm.name'), unit: text(d, 'm.unit'), target: text(d, 'm.target'), lower: text(d, 'm.lower'), upper: text(d, 'm.upper') }], attachments: await upload(d, 'spec'),
    })}>
      <Choose label="Item" name="itemId" options={options(made, r => `${r.name} · ${r.sku}`)} /><Field label="BOM revision" name="revision" inputMode="numeric" required={false} hint="Leave empty for every revision" />
      <Choose label="Stage" name="stage" options={[{ value: 'receipt', label: 'Receipt' }, { value: 'in-process', label: 'In-process' }, { value: 'final', label: 'Final' }]} />
      <Field label="After operation" name="operationSequence" inputMode="numeric" required={false} hint="In-process checks only" /><Field label="Plan name" name="name" /><Field label="Sample size" name="sampleSize" inputMode="numeric" />
      <Choose label="Failure effect" name="required" defaultValue="required" options={[{ value: 'required', label: 'Required: a failure holds stock and work' }, { value: 'advisory', label: 'Advisory: record only' }]} />
      <Field label="Measurement" name="m.name" /><Field label="Unit" name="m.unit" /><Field label="Target" name="m.target" inputMode="decimal" /><Field label="Lower limit" name="m.lower" inputMode="decimal" /><Field label="Upper limit" name="m.upper" inputMode="decimal" />
      {fileInput('Specification or drawing', 'spec')}
    </Form></Card>}
    {receipt.length > 0 && <Card title="Receipt inspections">{receipt.map(p => <section key={p.id} aria-label={`Receipt inspection ${p.name}`}>
      <InspectForm larder={larder} plan={p} lots={rows(s, 'lots').filter(l => l.itemId === p.itemId && ['opening', 'receipt', 'subcontract', 'nesting'].includes(l.source))} />
      {rows(s, 'lots').filter(l => l.itemId === p.itemId && ['opening', 'receipt', 'subcontract', 'nesting'].includes(l.source)).map(l => <InspectionResults key={l.id} s={s} subjectId={l.id} title={`Lot ${l.code}`} />)}
    </section>)}</Card>}
    {holds.length > 0 && <Card title="Open quality holds">{holds.map(h => <HoldRelease key={h.id} larder={larder} hold={h} />)}</Card>}
  </>
}

type RecallPack = ReturnType<typeof recallPack>
type RecallShipment = RecallPack['shipments'][number]
type RecallLine = RecallShipment['lines'][number]

function RecallWorkspace({ larder }: { larder: Larder }) {
  const s = larder.state!
  const recalls = [...rows(s, 'recalls')].reverse()
  const [selected, setSelected] = useState('')
  const active = recalls.find(r => r.id === selected) ?? recalls[0]
  const path = active ? `/api/larder/recalls/${active.id}.json` : ''
  const authority = JSON.stringify([s.actor.id, s.actor.role, s.actor.scope])
  const [result, setResult] = useState<{ path: string; authority: string; version: number; pack?: RecallPack; error?: string }>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const request = { path, authority, version: s.version }
    void (async () => {
      try {
        const response = await fetch(path, { cache: 'no-store', signal: controller.signal })
        if (!response.ok) {
          const body = await response.json() as { error?: { message?: string } }
          throw new Error(body.error?.message ?? 'The recall could not be loaded.')
        }
        const pack = await response.json() as RecallPack
        if (!controller.signal.aborted) setResult({ ...request, pack })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ ...request, error: error instanceof Error ? error.message : 'The recall could not be loaded.' })
      }
    })()
    return () => controller.abort()
  }, [path, authority, s.version])

  const current = result?.path === path && result.authority === authority ? result : undefined
  const pack = current?.pack
  const editable = qualified(s) && pack?.recall.status === 'open'
  const busy = larder.busy || current?.version !== s.version
  const recallInput = { recallId: pack?.recall.id, version: pack?.recall.version }
  const customers = pack ? [...new Map(pack.shipments.filter(sh => sh.lines.some(l => l.netShipped !== '0')).map(sh => [sh.customerId, sh])).values()] : []
  const lots = rows(s, 'lots').filter(l => !l.ownerId)

  return <Card title="Recall workspace">
    {qualified(s) && lots.length > 0 && <details><summary>Open a source-lot recall</summary>
      <Form submit="Open recall and hold stock" busy={larder.busy} onSubmit={async d => {
        const r = await larder.run('recall.open', { lotId: text(d, 'lotId'), reason: text(d, 'reason'), evidence: await upload(d, 'evidence') })
        if (r) setSelected(r.id)
        return r
      }}>
        <Choose label="Source lot" name="lotId" options={options(lots, l => `${l.code} · ${itemName(s, l.itemId)}`)} />
        <Field label="Recall reason" name="reason" maxLength={2000} />
        {fileInput('Recall evidence', 'evidence', true)}
      </Form>
    </details>}
    {active ? <Choose label="Recall" name="recallId" value={active.id} onChange={(e: ChangeEvent<HTMLSelectElement>) => setSelected(e.target.value)}
      options={options(recalls, r => `${r.reference} · Lot ${byId(s, 'lots', r.sourceLotId)?.code ?? 'restricted'}`)} /> : <Empty>No recalls recorded.</Empty>}
    {active && !current && <p role="status">Loading recall…</p>}
    {current?.error && <p role="status">{current.error}</p>}
    {pack && <section aria-label={`Recall ${pack.recall.reference}`}>
      <h3>{pack.recall.reference} · {pack.recall.status}</h3>
      <p>{pack.recall.reason}</p>
      <p className="meta">Opened by {pack.recall.ownerName} · {when(pack.recall.createdAt)}</p>
      <a className="button" href={path} download={`${pack.recall.reference}-reconciliation.json`}>Download recall reconciliation</a>
      <p className="meta">Reconciliation export. Notice delivery, clearance and the final compliance pack are pending.</p>
      {editable && <button type="button" className="button" disabled={busy} onClick={() => larder.run('recall.expand', recallInput)}>Refresh affected lots</button>}
      {customers.map(sh => <section key={sh.customerId} aria-label={`Acknowledgments from ${sh.customerName}`}>
        <h3>{sh.customerName}</h3>
        {sh.acknowledgments.length ? <ul>{sh.acknowledgments.map(a => <li key={a.id}>{a.note} · {a.byName} · {when(a.at)} <RecallEvidence files={a.evidence} /></li>)}</ul> : <p className="meta">No acknowledgment recorded.</p>}
        {editable && <Form title={`Acknowledge ${sh.customerName}`} submit="Record acknowledgment" busy={busy} onSubmit={async d => larder.run('recall.acknowledge', {
          ...recallInput, customerId: sh.customerId, note: text(d, 'note'), evidence: await upload(d, 'evidence'),
        })}>
          <Field label="Customer response" name="note" maxLength={400} />
          {fileInput('Acknowledgment evidence', 'evidence')}
        </Form>}
      </section>)}
      <h3>Shipment reconciliation</h3>
      <p className="meta">Link quarantined return receipts to count them as recovered. Destruction after return moves those units from quarantine to the destroyed column.</p>
      {!pack.shipments.length && <Empty>No affected shipments recorded.</Empty>}
      {pack.shipments.map(sh => <section key={sh.shipmentId} aria-label={`Shipment ${sh.reference}`}>
        <h3>{sh.reference} · {sh.customerName}</h3>
        <p className="meta"><a href={`#orders/${sh.orderId}`}>{sh.orderReference}</a> · Shipped {when(sh.shippedAt)}</p>
        <Table head={['Item and lot', 'Net shipped', 'Returned in quarantine', 'Destroyed after return', 'Destroyed at customer', 'Unrecovered']} numeric={[1, 2, 3, 4, 5]}>
          {sh.lines.map(line => <tr key={line.movementId}>
            <td>{itemName(s, line.itemId)} · {byId(s, 'lots', line.lotId)?.code}</td>
            {[line.netShipped, line.returnedInQuarantine, line.destroyedAfterReturn, line.destroyedAtCustomer, line.unrecovered].map((q, i) => <td key={i} className="num">{q} {line.unit}</td>)}
          </tr>)}
        </Table>
        {sh.lines.map(line => <RecallLineActions key={line.movementId} larder={larder} line={line} recallInput={recallInput} editable={editable} busy={busy} />)}
      </section>)}
    </section>}
  </Card>
}

function RecallEvidence({ files }: { files: { id: string; name: string }[] }) {
  return <>{files.map(file => <a key={file.id} href={`/api/larder/attachments/${file.id}`} download>{file.name}</a>)}</>
}

function RecallLineActions({ larder, line, recallInput, editable, busy }: {
  larder: Larder; line: RecallLine; recallInput: object; editable: boolean; busy: boolean
}) {
  const s = larder.state!
  const shipmentInput = { ...recallInput, shipmentMovementId: line.movementId }
  const recordDestruction = async (d: FormData, returnMovementId?: string) => larder.run('recall.destroy', {
    ...shipmentInput, returnMovementId, quantity: text(d, 'quantity'), note: text(d, 'note'), evidence: await upload(d, 'evidence'),
  })
  const destructionFields = () => <>
    <Field label={`Destroyed quantity (${line.unit})`} name="quantity" inputMode="decimal" />
    <Field label="Destruction record" name="note" maxLength={400} />
    {fileInput('Destruction evidence', 'evidence', true)}
  </>
  const canRecordCustomerDestruction = editable && line.customerDestructionAvailable !== '0'
  if (!line.returns.length && !line.customerDestructions.length && !canRecordCustomerDestruction) return null
  return <details>
    <summary>Returns and destruction · {itemName(s, line.itemId)} · {byId(s, 'lots', line.lotId)?.code}</summary>
    {line.returns.map(ret => <section key={ret.movementId ?? ret.returnId} aria-label={`Return ${ret.reference}`}>
      <h4>{ret.reference} · {ret.quantity} {line.unit} {ret.locationId && `· ${locationName(s, ret.locationId)}`}</h4>
      {ret.link ? <p>Linked by {ret.link.byName} · {when(ret.link.at)} · {ret.link.note}</p> : <p className="meta">{ret.linkable ? 'Quarantined receipt awaiting link' : 'No traceable quarantined quantity to link'}</p>}
      {editable && ret.linkable && <Form title={`Link ${ret.reference}`} submit="Link quarantined return" busy={busy} onSubmit={d => larder.run('recall.linkReturn', {
        ...shipmentInput, returnMovementId: ret.movementId, note: text(d, 'note'),
      })}><Field label="Return link note" name="note" maxLength={400} /></Form>}
      {ret.destructions.map(d => <p key={d.id}>Destroyed after return · {d.quantity} {line.unit} · {d.note} · {d.byName} · {when(d.at)} <RecallEvidence files={d.evidence} /></p>)}
      {editable && ret.inQuarantine !== '0' && <Form title={`Destroy from ${ret.reference}`} submit="Record returned stock destruction" busy={busy} note={`Remaining on this receipt in quarantine · ${ret.inQuarantine} ${line.unit}`} onSubmit={d => recordDestruction(d, ret.movementId)}>{destructionFields()}</Form>}
    </section>)}
    {line.customerDestructions.map(d => <p key={d.id}>Destroyed at customer · {d.quantity} {line.unit} · {d.note} · {d.byName} · {when(d.at)} <RecallEvidence files={d.evidence} /></p>)}
    {canRecordCustomerDestruction && <Form title="Destruction at customer" submit="Record customer destruction" busy={busy} note={`Quantity eligible for customer destruction · ${line.customerDestructionAvailable} ${line.unit}`} onSubmit={d => recordDestruction(d)}>{destructionFields()}</Form>}
  </details>
}

// What the batch shows: applicable approved plans, every result and any open hold.
export function WorkQuality({ larder, w }: { larder: Larder; w: Rec }) {
  const s = larder.state!
  const plans = rows(s, 'inspectionPlans').filter(p => p.status === 'approved' && p.stage !== 'receipt' && p.itemId === w.itemId && (p.revision === null || p.revision === w.bomRevision))
  const results = rows(s, 'inspections').filter(x => x.subjectId === w.id), holds = rows(s, 'qualityHolds').filter(h => h.subjectId === w.id)
  if (!plans.length && !results.length) return null
  const lots = rows(s, 'lots').filter(l => l.source === 'production' && l.documentId === w.id)
  return <Card title="Quality checks">
    {lots.length > 0 && <p className="meta">Batch {lots.map(l => `lot ${l.code} (${words(l.status)})`).join(', ')}</p>}
    <InspectionResults s={s} subjectId={w.id} title={w.reference} />
    {holds.filter(h => h.status === 'open').map(h => <HoldRelease key={h.id} larder={larder} hold={h} />)}
    {holds.filter(h => h.status === 'released').map(h => <p key={h.id}>Hold on {h.planName} released by {personName(s, h.release.by)} {when(h.release.at)} after a passing retest: {h.release.reason} · evidence {h.release.evidence.map((e: Rec) => e.name).join(', ')}</p>)}
    {['released', 'closed'].includes(w.status) && can(s, ['manager', 'production', 'quality']) && plans.map(p => <InspectForm key={p.id} larder={larder} plan={p} workOrderId={w.id} />)}
  </Card>
}

export function InspectForm({ larder, plan, workOrderId, reworkOrderId, nonconformanceId, lots, lotId }: { larder: Larder; plan: Rec; workOrderId?: string; reworkOrderId?: string; nonconformanceId?: string; lots?: Rec[]; lotId?: string }) {
  return <Form title={`Record ${plan.name}`} submit="Record inspection" busy={larder.busy} note={`${stageLabel(plan)} · ${plan.sampleSize} samples per measurement. Separate samples with spaces, commas or new lines.`} onSubmit={async d => larder.run('quality.inspect', {
    planId: plan.id, planVersion: plan.version, workOrderId, reworkOrderId, nonconformanceId, quantity: nonconformanceId ? text(d, 'quantity') : undefined, lotId: lotId ?? (text(d, 'lotId') || undefined), note: text(d, 'note'), evidence: await upload(d, 'evidence'),
    samples: Object.fromEntries(plan.measurements.map((m: Rec, i: number) => [m.name, text(d, `samples.${i}`).split(/[\s,]+/).filter(Boolean)])),
  })}>
    {nonconformanceId && <Field label="Inspected case quantity" name="quantity" inputMode="decimal" />}
    {lots && <Choose label="Received lot" name="lotId" options={options(lots, r => `Lot ${r.code}`)} />}
    {plan.measurements.map((m: Rec, i: number) => <label key={m.name} className="field wide"><span>{`${m.name} samples (${m.unit})`}</span><textarea aria-label={`${m.name} samples (${m.unit})`} name={`samples.${i}`} required rows={3} /><small>{limits(m)}</small></label>)}
    <Field label="Note" name="note" required={false} />{fileInput('Measurement record', 'evidence')}
  </Form>
}

export function InspectionResults({ s, subjectId, title }: { s: LarderState; subjectId: string; title: string }) {
  const results = rows(s, 'inspections').filter(x => x.subjectId === subjectId)
  if (!results.length) return null
  return <section aria-label={`Inspection results for ${title}`}><h3>Inspection results · {title}</h3>
    <Table head={['Inspection', 'Measurement', 'Sampled', 'Mean', 'Limits', 'Result', 'Signed off']}>{results.flatMap(x => x.measurements.map((m: Rec) => <tr key={`${x.id}:${m.name}`}>
      <td>{x.planName}{x.retestOf && <small>Retest</small>}</td><td>{m.name}</td><td>{m.count} sampled</td><td>avg {m.mean} {m.unit}</td><td>limits {m.lower}–{m.upper}</td>
      <td>{m.passed ? <Chip tone="good">Passed</Chip> : <Chip tone="bad">{`Failed · ${m.outside} outside`}</Chip>}</td>
      <td>{personName(s, x.inspectedBy)} {when(x.inspectedAt)}{x.evidence?.length > 0 && <small>Evidence {x.evidence.map((e: Rec) => e.name).join(', ')}</small>}<small>Plan approved by {personName(s, byId(s, 'inspectionPlans', x.planId)?.approval?.by)}</small></td></tr>))}</Table>
    <details><summary>Individual samples</summary><ul>{results.flatMap(x => x.measurements.map((m: Rec) => <li key={`${x.id}:${m.name}`}>{when(x.inspectedAt)} {m.name}: {m.samples.join(', ')} {m.unit}</li>))}</ul></details>
  </section>
}

export function HoldRelease({ larder, hold }: { larder: Larder; hold: Rec }) {
  const s = larder.state!
  return <section aria-label={`Quality hold ${hold.planName}`}><p className="warn-text" role="status">Quality hold: {hold.planName} failed on {String(hold.failedAt).slice(0, 10)} ({hold.failures.join('; ')}). {hold.held.length ? `Held ${hold.held.map((x: Rec) => `${x.quantity} of lot ${byId(s, 'lots', x.lotId)?.code}`).join(', ')} in quarantine.` : 'No available stock was held.'}{hold.unreserved.length > 0 && ` Released ${hold.unreserved.length} reservation(s) the held stock covered.`}</p>
    {qualified(s) && <Form title={`Release hold ${hold.planName}`} submit="Release after passing retest" busy={larder.busy} note="Release needs a later passing result under the same approved plan; both results stay on record." onSubmit={async d => larder.run('quality.release', { holdId: hold.id, version: hold.version, reason: text(d, 'reason'), evidence: await upload(d, 'evidence') })}>
      <Field label="Release reason" name="reason" />{fileInput('Retest or disposition record', 'evidence', true)}
    </Form>}
  </section>
}
