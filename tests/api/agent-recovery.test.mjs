import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, DECISION, VERSION, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { evidence, installation, workshop } from './harness.mjs'
import { recoveryBusiness, recoveryFixture } from './recovery-fixture.mjs'

async function pairedInstallation(t, held) {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { privateKey: pair.privateKey, issuer: 'https://business.example.test', installationId: randomUUID(), kid: 'test' }
  const keys = { [signer.kid]: await webcrypto.subtle.exportKey('jwk', pair.publicKey) }
  const owner = { sub: 'recovery-owner', email: 'owner@example.test' }
  const person = { sub: 'recovery-planner', email: 'planner@example.test' }
  const reviewer = { sub: 'recovery-reviewer', email: 'reviewer@example.test' }
  const h = await installation({ now: '2026-11-25T00:00:00.000Z', agentBindings: origin => ({
    RER_OWNER_CLAIM_ISSUER: signer.issuer, RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys),
    RER_BUSINESS_TRUST: JSON.stringify({ v:1, issuer:signer.issuer, audience:origin, subject:signer.installationId, email:owner.email, keys }),
  }) })
  t.after(() => h.close())
  const business = randomUUID(), iat = seconds()
  const settings = await signJws(pair.privateKey, signer.kid, 'rer-business-settings+jwt', {
    v:1, iss:signer.issuer, aud:h.origin, sub:signer.installationId, business, email:owner.email, owner_id:owner.sub, jti:randomUUID(), iat, exp:iat+300, rev:1, values:{}, logo:null,
    team:[{ id:person.sub, email:person.email, name:'Pat Planner', role:'admin', invite:1 }, { id:reviewer.sub, email:reviewer.email, name:'Dana Reviewer', role:'admin', invite:1 }],
  })
  const paired = await h.request('/api/rer/business-settings', { method:'POST', body:{settings}, as:'' })
  assert.equal(paired.status, 200, await paired.text())
  const planner = await h.confirmInvite(person.email, 'planner'), dana = await h.confirmInvite(reviewer.email)
  const context = { signer, origin:h.origin, business, person, agentId:randomUUID(), consent:randomUUID(), revision:0, seq:0,
    surface:{ specialist:'manufacturing planner', tools:[{scope:'manufacturing:read'}, {scope:'manufacturing:write'}] } }
  const document = autonomousPolicy()
  if (held) document.rules.push({ id:'named-outage-review', class:'standard', agent:context.agentId, do:'approval', approver:[`person:${reviewer.sub}`], wait:'PT1H' })
  const { policy } = await policyEnvelope(context, document)
  const policyResponse = await h.request('/api/rer/agent-policy', { method:'POST', body:{policy}, as:'' })
  assert.equal(policyResponse.status, 200, await policyResponse.text())
  const bearer = await accessToken(context)
  const readBearer = await accessToken({...context,agentId:randomUUID()})
  async function mcp(method, params = {}, token = bearer, status = 200) {
    const response = await fetch(h.origin + '/mcp', { method:'POST', headers:{ Origin:h.origin, Authorization:`Bearer ${token}`,
      'Content-Type':'application/json', 'MCP-Protocol-Version':VERSION, 'Mcp-Method':method, ...(params.name ? {'Mcp-Name':params.name} : {}) },
      body:JSON.stringify({jsonrpc:'2.0',id:randomUUID(),method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':VERSION}}}) })
    const body = await response.json()
    assert.equal(response.status, status, body.error?.message)
    return {body,result:body.result}
  }
  return {h,planner,dana,reviewer,context,mcp,
    foreignToken:()=>accessToken({...context,business:randomUUID(),agentId:randomUUID()}),
    adopt:(name,args,requestState)=>mcp('tools/call',{name,arguments:args,requestState}),
    read:(name,args)=>mcp('tools/call',{name,arguments:args},readBearer)}
}

function content(answer) {
  assert.equal(answer.result?.isError, false, errorCode(answer))
  return answer.result.structuredContent
}

for (const held of [true, false]) test(`AGENT-001 MCP machine-outage recovery ${held ? 'waits for the named reviewer' : 'books under autonomous policy'}, preserves the ship date, refuses stale inputs and replays once`, async t => {
  const {h,planner,dana,reviewer,context,mcp,foreignToken,adopt:callAdopt,read} = await pairedInstallation(t, held)
  const asOf = '2026-11-25T00:00:01.000Z'
  const w = await workshop(h)
  const {raw,names,order,job,po} = await recoveryFixture(h, w, planner, {asOf})
  await h.command('opening.record', {locationId:w.loc.id,countedOn:'2026-11-25',valuationBasis:'owner-estimate',countedBy:'Workshop owner',evidence:evidence(),lines:[{itemId:raw.id,quantity:'1',unitCost:'8'}]})
  await h.command('po.revise', {poId:po.id,version:po.version,expectedDate:'2026-11-26',note:'Supplier reports one day late'})
  const listed = (await mcp('tools/list')).result.tools.find(definition => definition.name === 'larder.schedule.adopt')
  assert.deepEqual(listed._meta['com.runeditrun/classes'], ['standard'])
  const adopt = (args, state) => callAdopt(listed.name, args, state)
  const readPlan = async commandId => {
    const snapshot = content(await read('larder.workspace.snapshot', {}))
    const summary = snapshot.recoveryPlans.find(p => p.event.commandId === commandId)
    assert.ok(summary, 'The recorded outage is discoverable through MCP')
    const plan = content(await read('larder.records.read', {kind:'schedule_plans',id:summary.id}))
    assert.equal(plan.version, summary.version)
    assert.equal(plan.recoveryOptions.length, 2)
    for (const option of plan.recoveryOptions) {
      assert.equal(option.feasible, true)
      assert.ok(names.slice(1).includes(option.movedOperations.find(op => op.workOrderId === job.id).machine))
      const promise = option.promiseEffects.find(effect => effect.orderId === order.id)
      assert.deepEqual([promise.beforeDate,promise.afterDate,promise.feasible], [order.promiseDate,order.promiseDate,true])
    }
    return plan
  }
  const argsFor = plan => ({planId:plan.id,version:plan.version,expected_revision:plan.version,optionId:plan.recoveryOptions[1].id,reason:'Keep the committed ship date during the outage',idempotency_key:randomUUID()})
  const approval = async (pending, option) => {
    assert.equal(pending.result.resultType, 'input_required')
    assert.equal(pending.result._meta[DECISION].disposition, 'approval')
    const {id} = pending.result._meta[APPROVAL]
    const path = `/agents/api/approvals/${id}`
    const read = await h.request(path, {as:dana.cookie})
    assert.equal(read.status, 200)
    const {approval} = await read.json()
    assert.deepEqual(approval.approvers, [`person:${reviewer.sub}`])
    assert.ok(approval.summary.items.some(item => item.includes(order.promiseDate)))
    assert.ok(approval.summary.items.some(item => item.includes(option.sequence[0].machine) && item.includes(option.sequence[0].startsAt)))
    return {path,body:{revision:approval.revision,summary_sha256:approval.summary_sha256}}
  }

  // An outage can occur after the configured window starts. The retained new
  // intervals must still be actionable, with enough time for the named review.
  await h.advanceClock('2026-11-25T10:00:00.000Z')
  const stopped = await h.send('maintenance.create', {workCentre:names[0],kind:'breakdown',expectedReturnAt:'2026-11-30T00:00:00Z',repairOwner:'Machine supervisor',note:'Primary spindle stopped'})
  assert.equal(stopped.res.status, 200)
  const stoppedPlan = await readPlan(stopped.commandId)
  const staleArgs = argsFor(stoppedPlan)
  await mcp('tools/call', {name:listed.name,arguments:staleArgs}, await foreignToken(), 401)
  const beforeHold = await recoveryBusiness(h)
  const staleApproval = held ? await approval(await adopt(staleArgs), stoppedPlan.recoveryOptions[1]) : null
  assert.deepEqual(await recoveryBusiness(h), beforeHold)
  if (staleApproval) {
    await h.command('member.scope', {operatorId:dana.id,locations:[w.store.id],reason:'Reviewer loses access to the source bin'})
    assert.equal((await h.request(staleApproval.path, {as:dana.cookie})).status, 403)
    assert.equal((await h.request(`${staleApproval.path}/approve`, {method:'POST',body:staleApproval.body,as:dana.cookie})).status, 403)
    const list = await h.request('/agents/api/approvals', {as:dana.cookie})
    assert.deepEqual((await list.json()).approvals, [])
    await h.command('member.scope', {operatorId:dana.id,locations:null,reason:'Restore the reviewer’s source-bin access'})
  }
  const revised = await h.send('maintenance.update', {maintenanceId:stopped.body.result.id,version:stopped.body.result.version,expectedReturnAt:'2026-12-01T00:00:00Z',repairOwner:'Machine supervisor',note:'Replacement spindle delayed'})
  assert.equal(revised.res.status, 200)
  const afterRevision = await recoveryBusiness(h)
  assert.equal(errorCode(await adopt(staleArgs)), 'stale')
  if (staleApproval) {
    const response = await h.request(`${staleApproval.path}/approve`, {method:'POST',body:staleApproval.body,as:dana.cookie})
    assert.equal((await response.json()).approval.state, 'refused')
  }
  assert.deepEqual(await recoveryBusiness(h), afterRevision)

  const plan = await readPlan(revised.commandId), args = argsFor(plan), chosen = plan.recoveryOptions[1]
  await h.command('approval.policy', {category:'schedule',thresholdMinutes:0,signatures:2,reason:'Exact schedule signatures required'})
  const signatureBaseline = await recoveryBusiness(h)
  assert.equal(errorCode(await adopt(args)), 'person_signature_required')
  assert.deepEqual(await recoveryBusiness(h), signatureBaseline)
  await h.command('approval.policy', {category:'schedule',thresholdMinutes:0,signatures:2,enabled:false,reason:'Return to company planning policy'})

  await h.advanceClock('2026-11-25T10:05:00.000Z')
  let answer = await adopt(args)
  const decision = answer.result._meta[DECISION]
  assert.deepEqual(decision.classes.map(({class:cls,facts})=>[cls,facts.measure,facts.optionDigest,facts.inputDigest]),
    [['standard',chosen.after.operations.length,chosen.classification.optionDigest,plan.inputDigest]])
  if (held) {
    const pending = await approval(answer, chosen)
    const beforeWrongReviewer = await recoveryBusiness(h)
    assert.equal((await h.state()).scheduleBookings.length, 0)
    assert.equal((await h.request(`${pending.path}/approve`, {method:'POST',body:pending.body,as:planner.cookie})).status, 403)
    assert.deepEqual(await recoveryBusiness(h), beforeWrongReviewer)
    const approved = await h.request(`${pending.path}/approve`, {method:'POST',body:pending.body,as:dana.cookie})
    assert.equal((await approved.json()).approval.state, 'executed')
    answer = await adopt(args, answer.result.requestState)
  } else assert.equal(decision.disposition, 'autonomous')
  const booked = content(answer)
  assert.equal(booked.selectedOptionId, chosen.id)
  assert.equal(booked.changedPromiseCount, 0)
  const after = await h.state()
  assert.equal(after.scheduleBookings.length, 1)
  const [booking] = after.scheduleBookings
  const intervals = operations => operations.map(({key,machineId,machineSlot,operatorId,intervals}) => ({key,machineId,machineSlot,operatorId,intervals}))
  assert.deepEqual(intervals(booking.operations), intervals(chosen.after.operations))
  assert.equal(booking.id, booked.bookingId)
  assert.equal(booking.approvedBy, null)
  assert.equal(after.schedulePlans.find(p => p.id === plan.id).personDecision, undefined)
  assert.deepEqual(booking.agentDecision, booked.agentDecision)
  assert.deepEqual([booked.agentDecision.kind,booked.agentDecision.agent.id,booked.agentDecision.for.id], ['agent',context.agentId,planner.id])
  assert.deepEqual(booked.agentDecision.policyApprovers, held ? [{id:dana.id,name:'Dana Reviewer'}] : [])
  assert.deepEqual(after.salesOrders.find(p => p.id === order.id), order)
  const finite = await (await h.request(`/api/larder/scheduling/finite?asOf=${encodeURIComponent(asOf)}&days=7`)).json()
  assert.ok(finite.provenance.operations.some(op => op.workOrderId === job.id && op.kind === 'active-booking' && op.booking.id === booking.id))
  const baseline = await recoveryBusiness(h)
  assert.deepEqual(content(await adopt(args)), booked)
  assert.equal(errorCode(await adopt({...args,optionId:plan.recoveryOptions[0].id})), 'idempotency_conflict')
  assert.equal(errorCode(await adopt({...args,idempotency_key:randomUUID()})), 'revision_conflict')
  assert.deepEqual(await recoveryBusiness(h), baseline)
  const lineage = baseline.commandAgents.find(row => row.command_id === booked.agentDecision.commandId)
  assert.deepEqual([lineage.agent_id,lineage.sponsor_id,JSON.parse(lineage.approvers)], [context.agentId,planner.id,booked.agentDecision.policyApprovers])
  const archive = await (await h.request('/api/larder/archive')).json()
  const csv = await (await h.request('/api/larder/archive.csv')).text()
  assert.ok(csv.includes('agentDecision') && csv.includes(booked.agentDecision.operationId))
  const restored = await installation(); t.after(() => restored.close())
  assert.equal((await restored.request('/api/larder/archive/restore', {method:'POST',body:archive})).status, 200)
  const readback = await (await restored.request('/api/larder/archive')).json()
  for (const collection of ['schedulePlans','scheduleBookings']) assert.deepEqual(readback.records[collection], archive.records[collection])
  assert.deepEqual(readback.commandAgents, archive.commandAgents)
  assert.deepEqual(readback.commands, archive.commands)
  assert.equal(restored.outboundCount(), 0)

  const custom = await h.command('role.custom', {name:'Planner without adoption',base:'planner',removedDoors:['schedule.adopt']})
  await h.command('role.assign', {operatorId:planner.id,customRoleId:custom.id})
  assert.equal(errorCode(await adopt(args)), 'forbidden')
  assert.equal((await h.state()).scheduleBookings.length, 1)

  const slot = booking.operations.find(op => op.workOrderId === job.id)
  const operation = {workOrderId:job.id,sequence:slot.sequence}
  let execution = await h.command('wo.operation.assign', {...operation,version:after.workOrders.find(w => w.id === job.id).version,operatorId:slot.operatorId})
  await h.advanceClock(slot.startsAt)
  execution = await h.command('wo.operation.start', {...operation,version:execution.version,workCentre:slot.machine,station:'Recovery bench',reason:'Start on the booked alternate'})
  await h.advanceClock(slot.endsAt)
  await h.command('wo.operation.complete', {...operation,version:execution.version,reason:'Recovered operation completed'})
  const day = slot.endsAt.slice(0,10)
  const performance = await h.request(`/api/larder/costing/performance?from=${day}&to=${day}&itemId=${job.itemId}`)
  assert.equal(performance.status, 200)
  const {scheduleAdherence} = (await performance.json()).metrics
  assert.equal(scheduleAdherence.percent, '100')
  assert.equal(scheduleAdherence.sources.find(source => source.workOrderId === job.id).scheduledEnd, slot.endsAt)
})
