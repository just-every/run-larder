import { randomUUID } from 'node:crypto'
import { recoveryFixture } from './api/recovery-fixture.mjs'

// Each executing policy round needs an unconsumed comparison made by the native planner.
export default async function ({phase,request,origin,cookie}) {
  if (!['autonomous','held'].includes(phase) && !phase.startsWith('blocked:')) return {}
  const headers = {Origin:origin,Cookie:cookie,'Content-Type':'application/json'}
  const state = async () => {
    const response = await request(origin+'/api/larder/state', {headers})
    if (!response.ok) throw Error('Native recovery fixture state unavailable')
    return response.json()
  }
  async function command(type,payload,commandId = randomUUID()) {
    const response = await request(origin+'/api/larder/commands', {method:'POST',headers,body:JSON.stringify({commandId,type,payload})})
    const value = await response.json()
    if (!response.ok || !value.ok) throw Error(`Native recovery fixture command failed: ${type} (${value.error?.code ?? response.status})`)
    return value.result
  }
  const {parties} = await state()
  const workshop = {customer:parties.find(p=>p.kind==='customer'),supplier:parties.find(p=>p.kind==='supplier')}
  const start = new Date(Date.now() + 10*86400000)
  start.setUTCHours(0,0,0,0)
  const asOf = start.toISOString(), returned = new Date(+start + 5*86400000).toISOString()
  const {names} = await recoveryFixture({state,command}, workshop, undefined, {asOf,prefix:`Recovery ${randomUUID().slice(0,8)}`})
  const eventId = randomUUID()
  await command('maintenance.create', {workCentre:names[0],kind:'breakdown',expectedReturnAt:returned,repairOwner:'Workshop owner',note:'Recorded recovery fixture outage'}, eventId)
  const plan = (await state()).schedulePlans.find(p=>p.event?.commandId===eventId)
  const option = plan?.recoveryOptions?.[0]
  if (!option) throw Error('No feasible native outage recovery option')
  return {values:{recovery:{planId:plan.id,version:plan.version,optionId:option.id}}}
}
