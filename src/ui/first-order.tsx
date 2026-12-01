import { activeBom } from '../larder/bom-effectivity'
import { rows, type LarderState, type Rec } from './api'
import { Card, Chip } from './controls'

type Action = { href: string; label: string }
type Step = { title: string; done: boolean; detail: string; action: Action; alternate?: Action }

function shipmentHandoff(s: LarderState, order: Rec | undefined) {
  if (order?.status !== 'shipped') return { done: false }
  const shipments = new Set(rows(s, 'shipments').filter(sh => sh.orderId === order.id).map(sh => sh.id))
  const ledger = rows(s, 'movements')
  const shipped = new Set(ledger.filter(m => m.documentKind === 'shipments' && shipments.has(m.documentId)).map(m => m.id))
  const movements = ledger.filter(m => shipped.has(m.id) || shipped.has(m.reversesId))
  const lines = new Map<string, { batch: Rec; matched: boolean }>()
  for (const batch of rows(s, 'handoffs')) {
    const matched = new Set((batch.reconciliation ?? []).filter((line: Rec) => line.state === 'matched').map((line: Rec) => line.lineId))
    for (const line of batch.lines) {
      for (const id of line.movementIds) lines.set(id, { batch, matched: matched.has(line.id) })
    }
  }
  const waiting = movements.find(m => !lines.get(m.id)?.matched)
  return {
    done: movements.length > 0 && !waiting,
    batch: movements.every(m => lines.has(m.id)) && waiting ? lines.get(waiting.id)?.batch : undefined,
  }
}

const workCentres = (step: Rec): string[] => step.eligibleCentres?.length ? step.eligibleCentres : step.workCentre ? [step.workCentre] : []
const hasRouting = (bom: Rec | undefined) => bom?.routing?.length && bom.routing.every((step: Rec) => workCentres(step).length)

export function FirstOrderGuide({ s, showComplete = false }: { s: LarderState; showComplete?: boolean }) {
  if (s.actor.role !== 'owner') return null

  const order = rows(s, 'salesOrders').find(o => o.status !== 'cancelled')
  const handoff = shipmentHandoff(s, order)
  if (handoff.done) return showComplete
    ? <Card title="First order guide"><p>{order?.reference} shipped and its shipment lines are reconciled.</p></Card>
    : null

  const today = new Date().toISOString().slice(0, 10)
  const items = rows(s, 'items').filter(i => !i.archived)
  const made = items.filter(i => i.kind === 'make')
  const boms = { boms: rows(s, 'boms') }
  const madeForOrder = order
    ? made.filter(i => order.lines.some((line: Rec) => line.itemId === i.id))
    : [made.find(i => hasRouting(activeBom(boms, i.id, today))) ?? made[0]].filter(Boolean)
  const recipes = madeForOrder.map(i => activeBom(boms, i.id, today))
  const missingRecipe = madeForOrder.find((_, index) => !hasRouting(recipes[index]))
  const routing = recipes.flatMap(b => b?.routing ?? [])
  const bought = new Set(recipes.flatMap(b => (b?.components ?? [])
    .filter((line: Rec) => (line.supply ?? items.find(i => i.id === line.itemId)?.kind) === 'buy')
    .map((line: Rec) => line.itemId)))
  for (const line of order?.lines ?? []) {
    if (items.some(i => i.id === line.itemId && i.kind === 'buy')) bought.add(line.itemId)
  }
  const parties = rows(s, 'parties')
  const suppliers = new Set(parties.filter(p => p.kind !== 'customer').map(p => p.id))
  const pricedItems = new Set(rows(s, 'partyItems').filter(p => suppliers.has(p.partyId)).map(p => p.itemId))
  const missingSupplier = rows(s, 'items').find(i => bought.has(i.id) && !pricedItems.has(i.id))
  const machines = rows(s, 'machineCalendars').filter(m => m.effectiveTo >= today)
  const people = new Set(rows(s, 'people').filter(p => ['owner', 'manager', 'production', 'operator'].includes(p.role)).map(p => p.id))
  const labor = rows(s, 'laborCalendars').filter(l => l.effectiveTo >= today && l.operatorIds.some((id: string) => people.has(id)))
  const missingMachine = routing.find(step => !machines.some(m =>
    workCentres(step).includes(m.name)
    && (step.requiredTools ?? []).every((tool: string) => m.sequencing?.tools.includes(tool)),
  ))
  const missingLabor = routing.find(step => !labor.some(l => (step.requiredSkills ?? []).every((skill: string) => l.skills.includes(skill))))
  const policy = rows(s, 'costPolicies')
  const customer = parties.some(p => p.kind !== 'supplier')
  const shipped = order?.status === 'shipped'
  const jobs = order ? rows(s, 'workOrders').filter(w => w.configurationSource?.orderId === order.id ||
    w.demandSources?.some((source: Rec) => source.documentKind === 'salesOrders' && source.documentId === order.id)) : []
  const work = jobs.find(w => ['draft', 'released'].includes(w.status))
  const orderHref = order ? `#orders/${order.id}` : '#orders'
  const openOrder = { href: orderHref, label: order ? `Open ${order.reference}` : 'Open orders' }
  const steps: Step[] = [
    { title: 'Units', done: !!(order ? items.length : made.length),
      detail: 'Add the item you make and any materials you buy. Give each a base unit and record exact conversions for other units you use.',
      action: { href: '#settings/setup/items', label: 'Add items and units' } },
    { title: 'Locations', done: rows(s, 'locations').some(l => !l.archived),
      detail: 'Add a stock location for receiving materials and recording finished goods.',
      action: { href: '#settings/setup/locations', label: 'Add a location' } },
    { title: 'Bill of materials', done: order ? !missingRecipe : recipes.some(Boolean) && !missingRecipe,
      detail: missingRecipe ? `Save a current recipe and routing for ${missingRecipe.name}. Enter component quantities per finished unit and the named work center for each operation.`
        : 'Save a current recipe with its component quantities and routing.',
      action: { href: '#make/boms', label: 'Open bills of materials' } },
    { title: 'Suppliers', done: (!!order || recipes.some(Boolean)) && !missingRecipe && !missingSupplier,
      detail: !suppliers.size ? 'Add a supplier contact.' : missingSupplier
        ? `Add a supplier code, price and lead time for ${missingSupplier.name}.`
        : 'Record the code, price and lead time your supplier uses for a bought material.',
      action: suppliers.size ? { href: '#settings/setup/party-codes', label: 'Set supplier terms' } : { href: '#settings/setup/contacts', label: 'Add a supplier' } },
    { title: 'Calendars', done: order && !madeForOrder.length ? true : routing.length > 0 && !missingMachine && !missingLabor,
      detail: missingMachine ? `For ${missingMachine.name}, configure a machine calendar for ${workCentres(missingMachine).join(' or ')}. Add any required tools under Qualified tools and setup families.`
        : missingLabor ? `Add a labor calendar with an available person qualified for ${missingLabor.name}.`
        : 'Set working hours in Machine calendar settings and Labor calendar settings. Run the finite plan once a job is drafted.',
      action: !missingMachine && missingLabor ? { href: '#schedule/calendars/labor', label: 'Set labor calendars' }
        : { href: '#schedule/calendars', label: 'Set machine calendars' } },
    { title: 'Costing', done: (!!order && !madeForOrder.length) || policy.some(p => p.status === 'approved'),
      detail: policy.some(p => p.status === 'draft') ? 'Approve the draft costing policy before you release your first job.'
        : 'Set and approve the labor, machine and overhead rates used when work is released.',
      action: { href: '#handoff/variances/policy', label: 'Open costing policy' } },
    { title: 'First order', done: !!order && order.status !== 'quote',
      detail: order ? `Confirm ${order.reference} to reserve available stock and see the remaining shortage.` : customer
        ? 'Save a quote for your customer with quantities, prices and the promise date.'
        : 'Add the customer for your first order, then enter their quote in Orders.',
      action: order ? openOrder : customer ? { href: orderHref, label: 'Create a quote' }
        : { href: '#settings/setup/contacts', label: 'Add a customer' } },
    { title: 'Plan, make and ship', done: shipped,
      detail: work?.status === 'draft' ? `Check ${work.reference} in the finite plan for material and capacity timing, then release it to reserve materials.`
        : work?.status === 'released' ? `Cover any missing materials, then issue materials, record output and close ${work.reference}. Return to the order to reserve and ship the goods.`
        : jobs.some(w => w.status === 'closed') ? 'Reserve the finished stock on the order, then pick, pack and ship it. Check the order for any remaining shortage.'
        : 'Draft supply for any shortage shown on the confirmed order. Record counted stock or receive purchases as needed, then reserve, pick, pack and ship the order.',
      action: work?.status === 'draft' ? { href: '#schedule/finite', label: 'Check the finite plan' }
        : work ? { href: `#make/wo/${work.id}`, label: `Open ${work.reference}` } : openOrder,
      alternate: work?.status === 'draft' ? { href: `#make/wo/${work.id}`, label: `Open ${work.reference}` }
        : work?.shortages?.length ? { href: '#make/plan', label: 'Review shortages' }
        : { href: '#stock', label: 'Record opening stock' } },
    { title: 'Reconcile shipment', done: false,
      detail: handoff.batch ? 'Record the ledger reference and amount returned by your accountant for each shipment line.'
        : 'Prepare and download the accountant handoff CSV after shipping. Use the accountant’s reply to reconcile the shipment lines.',
      action: { href: handoff.batch ? `#handoff/${handoff.batch.id}` : '#handoff', label: handoff.batch ? `Open ${handoff.batch.reference}` : 'Open accountant handoff' } },
  ]
  const next = shipped ? steps.at(-1) : steps.find(step => !step.done)

  return <Card title="First order guide" className="checklist">
    <p>Use your workshop’s own records. Come back here to pick up where you left off.</p>
    <ol>{steps.map(step => <li key={step.title} className={step === next ? 'current' : undefined} aria-current={step === next ? 'step' : undefined}>
      <div className="guide-step"><strong>{step.done || step === next ? step.title : <a href={step.action.href}>{step.title}</a>}</strong><Chip tone={step.done ? 'good' : step === next ? 'info' : 'neutral'}>{step.done ? 'Done' : step === next ? 'Next' : 'To do'}</Chip></div>
      {step === next && <><p>{step.detail}</p><div className="actions">
        <a className="button primary" href={step.action.href}>{step.action.label}</a>
        {step.alternate && <a className="button" href={step.alternate.href}>{step.alternate.label}</a>}
      </div></>}
    </li>)}</ol>
    <p>Moving from Odoo? <a href="#settings/move-in/preview">Preview your export</a> to see rejected rows and unread columns.</p>
  </Card>
}
