import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, DECISION, VERSION, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { installation, workshop } from './harness.mjs'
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
  async function mcp(method, params = {}, token = bearer) {
    const response = await fetch(h.origin + '/mcp', { method:'POST', headers:{ Origin:h.origin, Authorization:`Bearer ${token}`,
      'Content-Type':'application/json', 'MCP-Protocol-Version':VERSION, 'Mcp-Method':method, ...(params.name ? {'Mcp-Name':params.name} : {}) },
      body:JSON.stringify({jsonrpc:'2.0',id:randomUUID(),method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':VERSION}}}) })
    const body = await response.json()
    assert.equal(response.status, 200, body.error?.message)
    return {body,result:body.result}
  }
  return {h,planner,dana,reviewer,context,mcp,
    adopt:(name,args,requestState)=>mcp('tools/call',{name,arguments:args,requestState}),
    read:(name,args)=>mcp('tools/call',{name,arguments:args},readBearer)}
}

function content(answer) {
  assert.equal(answer.result?.isError, false, errorCode(answer))
  return answer.result.structuredContent
}

for (const held of [true, false]) test(`AGENT-001 MCP machine-outage recovery ${held ? 'waits for the named reviewer' : 'books under autonomous policy'}, preserves the ship date, refuses stale inputs and replays once`, async t => {
  const {h,planner,dana,reviewer,context,mcp,adopt:callAdopt,read} = await pairedInstallation(t, held)
  const asOf = '2026-11-25T00:00:01.000Z'
  const {names,order,job,po} = await recoveryFixture(h, await workshop(h), planner, {asOf})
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
  const approval = async pending => {
    assert.equal(pending.result.resultType, 'input_required')
    assert.equal(pending.result._meta[DECISION].disposition, 'approval')
    const {id} = pending.result._meta[APPROVAL]
    const path = `/agents/api/approvals/${id}`
    const read = await h.request(path, {as:dana.cookie})
    assert.equal(read.status, 200)
    const {approval} = await read.json()
    assert.deepEqual(approval.approvers, [`person:${reviewer.sub}`])
    assert.ok(approval.summary.items.some(item => item.includes(order.promiseDate)))
    return {path:`${path}/approve`,body:{revision:approval.revision,summary_sha256:approval.summary_sha256}}
  }

  const stopped = await h.send('maintenance.create', {workCentre:names[0],kind:'breakdown',expectedReturnAt:'2026-11-30T00:00:00Z',repairOwner:'Machine supervisor',note:'Primary spindle stopped'})
  assert.equal(stopped.res.status, 200)
  const staleArgs = argsFor(await readPlan(stopped.commandId))
  const beforeHold = await recoveryBusiness(h)
  const staleApproval = held ? await approval(await adopt(staleArgs)) : null
  assert.deepEqual(await recoveryBusiness(h), beforeHold)
  const revised = await h.send('maintenance.update', {maintenanceId:stopped.body.result.id,version:stopped.body.result.version,expectedReturnAt:'2026-12-01T00:00:00Z',repairOwner:'Machine supervisor',note:'Replacement spindle delayed'})
  assert.equal(revised.res.status, 200)
  const afterRevision = await recoveryBusiness(h)
  assert.equal(errorCode(await adopt(staleArgs)), 'stale')
  if (staleApproval) {
    const response = await h.request(staleApproval.path, {method:'POST',body:staleApproval.body,as:dana.cookie})
    assert.equal((await response.json()).approval.state, 'refused')
  }
  assert.deepEqual(await recoveryBusiness(h), afterRevision)

  const plan = await readPlan(revised.commandId), args = argsFor(plan), chosen = plan.recoveryOptions[1]
  await h.command('approval.policy', {category:'schedule',thresholdMinutes:0,signatures:2,reason:'Exact schedule signatures required'})
  const signatureBaseline = await recoveryBusiness(h)
  assert.equal(errorCode(await adopt(args)), 'person_signature_required')
  assert.deepEqual(await recoveryBusiness(h), signatureBaseline)
  await h.command('approval.policy', {category:'schedule',thresholdMinutes:0,signatures:2,enabled:false,reason:'Return to company planning policy'})

  // The finite scheduler rounds its start up to the next minute. Commit must
  // use that exact reviewed start even when the requested instant has passed.
  await h.advanceClock('2026-11-25T00:00:02.000Z')
  let answer = await adopt(args)
  const decision = answer.result._meta[DECISION]
  assert.deepEqual(decision.classes.map(({class:cls,facts})=>[cls,facts.measure,facts.optionDigest,facts.inputDigest]),
    [['standard',chosen.after.operations.length,chosen.classification.optionDigest,plan.inputDigest]])
  if (held) {
    const pending = await approval(answer)
    const beforeWrongReviewer = await recoveryBusiness(h)
    assert.equal((await h.state()).scheduleBookings.length, 0)
    assert.equal((await h.request(pending.path, {method:'POST',body:pending.body,as:planner.cookie})).status, 403)
    assert.deepEqual(await recoveryBusiness(h), beforeWrongReviewer)
    const approved = await h.request(pending.path, {method:'POST',body:pending.body,as:dana.cookie})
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
})
