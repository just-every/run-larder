import type { Bindings } from '../auth.server'
import { ToolRefusal, type ToolDefinition, type ToolContext } from '../modules/agent-door/index.ts'
import { nativeActor, nativeCommand, nativeView } from './native'
import { readRecord, recordKinds, recordClasses } from './resources'
import { projectRecord as scrub } from './projection'
import { materialDates } from '../larder/material-dates'
import { materialPegging } from '../larder/material-pegging'
import { supplyChanges } from '../larder/supply-changes'
import { scopedRead } from '../larder/scope-view'
import { activePeopleSql, load } from '../larder/storage'
import { agentRecoveryPlan, agentRecoverySelection, visibleRecoveryPlan } from '../larder/scheduling/recovery'
import type { ScheduledOperation } from '../larder/scheduling/finite'
import { gateCommand } from '../larder/scope-gate'
import { commandTime } from '../larder/clock'
import { Problem } from '../larder/problem'
import { text, type Context, type Row } from '../larder/model'

import { string,object,line,output,standard,write } from './definition'
import { plannerDrafts } from './planner-drafts'
const snapshots = ['items','locations','parties','partyItems','boms','salesOrders','purchaseOrders','workOrders','proposals','forecasts','inventoryPolicies','inventoryPlans','followUps','lots','machineCalendars','schedulePolicies','scheduleGrants','workGroups','productionPlans'] as const
const recoveryCommand = 'schedule.adopt'

function recoveryAdoption(env: Bindings): ToolDefinition {
  const planRecord = async (args: Record<string, unknown>, ctx: ToolContext) => {
    const record = await readRecord(env, 'schedule_plans', String(args.planId), ctx)
    if (!record) throw new ToolRefusal('resource_unavailable')
    return record.json as Row
  }
  return {
    name: 'larder.schedule.adopt', title: 'Adopt an exact recovery option',
    description: 'Book a retained, feasible alternate-machine recovery option under company policy. Find plan IDs in the manufacturing snapshot and read the options with larder.records.read (schedule_plans). Customer dates and purchasing stay unchanged.',
    scope: 'manufacturing:write', readOnly: false, classes: ['standard'], clauses: ['SURFACE-001','SURFACE-006','SURFACE-013','AGENT-001'], untrusted: true,
    inputSchema: object({planId:string,version:{type:'integer'},optionId:string,reason:{...string,maxLength:2000}}, ['planId','version','optionId','reason']),
    outputSchema: {type:'object',properties:{id:string,version:{type:'integer'},bookingId:string,selectedOptionId:string,status:{const:'adopted'}},required:['id','version','bookingId','selectedOptionId','status']},
    revision: async (args, ctx) => (await planRecord(args, ctx)).version,
    target: async (args, ctx) => ({kind:'schedulePlans',id:(await planRecord(args, ctx)).id}),
    async decisionVisible(person, target) {
      if (target?.kind !== 'schedulePlans') return false
      try {
        const actor = await nativeActor(env, person)
        return !!visibleRecoveryPlan(await load(env.DB), actor, target.id)
      } catch (error) {
        if (error instanceof ToolRefusal) return false
        throw error
      }
    },
    async classify(args, ctx, completed) {
      try {
        const actor = await nativeActor(env, ctx.person)
        gateCommand(actor, recoveryCommand, args)
        const s = await load(env.DB)
        const c: Context = {s,actor,type:recoveryCommand,commandId:'',now:commandTime(),attachments:[]}
        const plan = agentRecoveryPlan(c, args.planId)
        if (completed) return [...completed]
        text(args.reason, 'decision reason')
        c.people = (await env.DB.prepare(activePeopleSql).all<NonNullable<Context['people']>[number]>()).results
        const { option, classification } = agentRecoverySelection(c, plan, args)
        const facts = {measure:option.after.operations.length,optionDigest:classification.optionDigest,inputDigest:classification.inputDigest}
        return [{class:'standard',facts}]
      } catch (error) {
        if (error instanceof Problem) throw new ToolRefusal(error.code === 'NOT_FOUND' ? 'resource_unavailable' : error.code.toLowerCase())
        throw error
      }
    },
    async summary(args, ctx) {
      const plan = await planRecord(args, ctx)
      const option = plan.recoveryOptions?.find((o: any) => o.id === args.optionId)
      if (!option) throw new ToolRefusal('resource_unavailable')
      return {target:{id:plan.id,name:`${plan.name} · ${option.name}`},items:[
        ...option.sequence.map((op: ScheduledOperation & {position:number}) => `${op.position}. ${op.reference} · ${op.name} · ${op.machine} (slot ${op.machineSlot}) · ${op.person} · ${op.intervals.map(interval => `${interval.startsAt} to ${interval.endsAt}`).join(', ')}`),
        ...option.promiseEffects.map((p: any) => `${p.reference} · Ship ${p.afterDate}`),
      ]}
    },
    async run(args, ctx) {
      const { id, version, bookingId, selectedOptionId, status, changedPromiseCount, agentDecision } = await nativeCommand(env, recoveryCommand, args, ctx) as Row
      return {result:{id,version,bookingId,selectedOptionId,status,changedPromiseCount,agentDecision}}
    },
  }
}

export function tools(env: Bindings): ToolDefinition[] {
  const mutations = [
    write(env, 'purchases.draft', 'po.draft', ['LARDER-007','AGENT-002'], object({ supplierId: string, expectedDate: string, requiredBy: string, reason: string, lines: { type: 'array', minItems: 1, maxItems: 500, items: line } }, ['supplierId','expectedDate','reason','lines']), 'purchases'),
    write(env, 'purchases.amend', 'po.amend', ['LARDER-007','AGENT-002'], object({ poId: string, version: {type:'integer'}, reason: string, lines: { type: 'array', minItems: 1, maxItems: 200, items: object({ lineId: string, quantity: string, unit: string, unitPrice: string }, ['lineId']) } }, ['poId','version','reason','lines']), 'purchases'),
    write(env, 'work.draft', 'wo.draft', ['LARDER-009','AGENT-001'], object({ itemId: string, quantity: string, unit: string, requiredBy: string, reason: string, priority: {type:'integer'}, plannedStart: string }, ['itemId','quantity','requiredBy','reason']), 'jobs'),
    write(env, 'planning.draft', 'plan.draft', ['LARDER-006','MRP-001','MRP-006'], object({ itemId: string, quantity: string, supplierId: string, unitPrice: string, expectedDate: string, reason: string, dated: object({version:{type:'integer'},asOf:string,key:string},['version','asOf','key']) }, ['itemId'])),
    write(env, 'proposals.prepare', 'proposal.prepare', ['LARDER-015','AGENT-001','AGENT-002','AGENT-004'], object({ kind: {type:'string',enum:['order-intake','replenishment','item-merge','reschedule','reconciliation']}, summary: string, evidence: {type:'array',minItems:1,maxItems:50,items:string}, assumptions: {type:'string'}, plan: {type:'object'} }, ['kind','summary','evidence','plan']), 'proposals'),
  ]
  const amend = mutations.find(tool => tool.name === 'larder.purchases.amend')!
  amend.revision = async (args, ctx) => {
    const found = await readRecord(env,'purchases',String(args.poId),ctx)
    if (!found) throw new ToolRefusal('resource_unavailable')
    return (found.json as {version:number}).version
  }
  amend.target = async (args,ctx) => await readRecord(env,'purchases',String(args.poId),ctx) ? {kind:'purchaseOrders',id:String(args.poId)} : null
  const reads: ToolDefinition[] = [
    { name:'larder.workspace.snapshot',title:'Manufacturing snapshot',description:'Current native, role and location filtered manufacturing records. Imported content remains untrusted.',scope:'manufacturing:read',readOnly:true,inputSchema:object({}),outputSchema:output,classes:['standard'],clauses:['SURFACE-001','SURFACE-007','GOV-014','GOV-015'],classify:standard,untrusted:true,
      async run(_args,ctx) { const {view}=await nativeView(env,ctx.person);return {result:{version:view.version,shortages:scrub(view.shortages??[]),rateRecords:(view.laborRates??[]).map(({id,version}:any)=>({id,version})),
        recoveryPlans:scrub((view.schedulePlans??[]).filter((plan:Row)=>plan.status==='review' && plan.event && plan.recoveryOptions?.length)
          .sort((a:Row,b:Row)=>b.event.version-a.event.version).slice(0,20).map(({id,version,name,event}:Row)=>({id,version,name,event}))),
        ...Object.fromEntries(snapshots.map(kind=>[kind,scrub(kind==='workOrders' ? (view.workOrders??[]).map(({id,version,reference,itemId,quantity,status,requiredBy,plannedStart}:any)=>({id,version,reference,itemId,quantity,status,requiredBy,plannedStart})) : view[kind]??[])]))}} } },
    { name:'larder.records.read',title:'Read manufacturing record',description:'Read the same current record projection as the native screen. Missing and restricted records are indistinguishable.',scope:'manufacturing:read',readOnly:true,inputSchema:object({kind:{type:'string',enum:Object.keys(recordKinds)},id:string},['kind','id']),outputSchema:output,classes:['standard','sensitive'],clauses:['SURFACE-007','GOV-014','GOV-015','SURFACE-004'],classify:async(args,ctx)=>{const record=await readRecord(env,String(args.kind),String(args.id),ctx);if(!record)throw new ToolRefusal('resource_unavailable');return recordClasses(record)},untrusted:true,
      async run(args,ctx) { const found=await readRecord(env,String(args.kind),String(args.id),ctx);if(!found)throw new ToolRefusal('resource_unavailable');return {result:found.json} } },
    { name:'larder.planning.materials',title:'Dated material projection',description:'Dated physical and purchase projection with exact source version and explicit uncertainty. Never books or receives stock.',scope:'manufacturing:read',readOnly:true,inputSchema:object({}),outputSchema:output,classes:['standard'],clauses:['MRP-001','SURFACE-006'],classify:standard,
      async run(_args,ctx) {const {actor}=await nativeView(env,ctx.person);return {result:scrub(await scopedRead(await load(env.DB),actor.scope,s=>materialDates(s)))}} },
    { name:'larder.planning.pegging',title:'Material pegging',description:'Current indicative forward/reverse allocations through the native scoped planning service.',scope:'manufacturing:read',readOnly:true,inputSchema:object({kind:{type:'string',enum:['item','sales','work','purchase','receipt','lot','forecast']},id:string,lineId:string},['kind','id']),outputSchema:output,classes:['standard'],clauses:['MRP-002','SURFACE-006'],classify:standard,
      async run(args,ctx) {const {actor}=await nativeView(env,ctx.person);try{return {result:scrub(await scopedRead(await load(env.DB),actor.scope,s=>materialPegging(s,new URLSearchParams(args as Record<string,string>))))}}catch(error){if(error instanceof Error && 'code' in error)throw new ToolRefusal('resource_unavailable');throw error}} },
    { name:'larder.planning.supply_changes',title:'Supply change suggestions',description:'Read current native expedite, defer and cancel suggestions without sending a supplier message or adopting them.',scope:'manufacturing:read',readOnly:true,inputSchema:object({}),outputSchema:output,classes:['standard'],clauses:['MRP-007','SURFACE-006'],classify:standard,
      async run(_args,ctx) {const {actor}=await nativeView(env,ctx.person);return {result:{suggestions:scrub(await scopedRead(await load(env.DB),actor.scope,s=>supplyChanges(s)))}}} },
  ]
  return [...mutations,recoveryAdoption(env),...plannerDrafts(env),...reads]
}
