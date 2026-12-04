import { test, expect } from 'bun:test'
import { rebootAction } from './reboot-ui.ts'
import { cleanupHeading, cleanupScreen, CHECKPOINT, preparationScreen } from '../core/reboot-ui.js'
import { fakeOwners, fixtureScope } from '../test/fixtures/reboot-ui-owners.ts'
import type { RebootCleanupView, RebootScopeEntry } from '../web/shared/types.ts'

const local=fixtureScope.slice(0,1), peer=fixtureScope.slice(1,2)
function fixture() {
  const f=fakeOwners()
  const status=(scope:RebootScopeEntry[]=local)=>rebootAction(f.hub,{op:'cleanup-status',scope})
  const cleanup=(confirmation:RebootCleanupView,scope:RebootScopeEntry[]=local)=>rebootAction(f.hub,{op:'cleanup',scope,confirmation})
  const seed=(id='core-local',released=false)=>{
    const o=f.state[id]
    o.hold=released?null:{operation:'example-'+id,cancelled:false}
    o.last=released?{operation:'example-'+id}:null
    for(const l of Object.keys(o.lanes))o.lanes[l]=null
    o.epoch++;o.revision++
  }
  return {f,status,cleanup,seed}
}
test('clean disabled; hold and released-only disarms enable; preview/cancel has no effect',async()=>{
  const {f,status,cleanup,seed}=fixture()
  expect(cleanupHeading(await status(),local)).toMatchObject({enabled:false,kind:'clean'})
  seed()
  const held=await status()
  expect(cleanupHeading(held,local)).toMatchObject({enabled:true,kind:'pending'})
  expect(cleanupScreen(held).lines[0]).toContain('Hold example-core-local')
  expect(cleanupScreen(held).lines[0]).toContain('Restore scheduler, native, first-send')
  // Merely observing/closing confirmation cannot affect the journal.
  expect(f.calls.every(c=>c.op==='status')).toBe(true)
  expect(f.state['core-local'].hold).not.toBeNull()
  const result=await cleanup(held)
  expect(result.error).toBeNull()
  expect(cleanupHeading(result,local)).toMatchObject({enabled:false,kind:'clean'})
  expect(f.state['core-local'].hold).toBeNull()
  expect(Object.values(f.state['core-local'].lanes).every(x=>x!==null)).toBe(true)
  expect(f.calls.filter(c=>c.op==='cleanup')).toHaveLength(1)
  seed('core-local',true);f.state['core-local'].lanes.scheduler=27
  const disarmed=await status()
  expect(cleanupHeading(disarmed,local).enabled).toBe(true)
  expect(cleanupScreen(disarmed).lines[0]).toContain('Released preparation')
  expect(disarmed.rows[0].candidate?.lanes).not.toContain('scheduler')
  await cleanup(disarmed)
  expect(f.state['core-local'].lanes.scheduler).toBe(27)
})
test('mixed owner scope is explicit; unknown never clean, aliases deduplicate, machine scope never releases peer',async()=>{
  const {f,status,cleanup,seed}=fixture()
  seed();seed('core-peer');f.state['core-old'].oldHelper=true
  const all=await status(fixtureScope)
  expect(cleanupHeading(all,fixtureScope)).toMatchObject({enabled:true,kind:'mixed'})
  expect(cleanupHeading(all,peer)).toMatchObject({enabled:true,kind:'pending'})
  expect(cleanupHeading(all,fixtureScope.slice(-1))).toMatchObject({enabled:false,kind:'unknown'})
  expect(cleanupScreen(all).lines.join(' ')).toContain('Unknown — not included')
  expect(all.rows.filter(r=>r.owner==='core-peer')).toHaveLength(1)
  await cleanup(await status(),local)
  expect(f.state['core-peer'].hold.operation).toBe('example-core-peer')
  expect(f.calls.filter(c=>c.op==='cleanup').map(c=>c.owner)).toEqual(['core-local'])
  await cleanup(await status(fixtureScope),fixtureScope)
  expect(f.calls.filter(c=>c.op==='cleanup').map(c=>c.owner)).toEqual(['core-local','core-peer'])
  expect(cleanupHeading(await status(fixtureScope),fixtureScope)).toMatchObject({enabled:false,kind:'unknown'})
})
test('claim or unresolved owner receipt enables inspection, not cleanup',async()=>{
  const {f,status,cleanup,seed}=fixture()
  seed()
  f.state['core-local'].claim={kind:'reboot-stop',phase:'uncertain'}
  let v=await status()
  expect(cleanupHeading(v,local).enabled).toBe(true)
  expect(cleanupScreen(v)).toMatchObject({confirm:false})
  expect(cleanupScreen(v).lines[0]).toContain('Outstanding reboot-stop claim (uncertain)')
  await expect(cleanup(v)).rejects.toThrow('blocked')
  f.state['core-local'].claim=null;f.state['core-local'].cleanupBlocked='Unverified stop receipt'
  v=await status()
  expect(cleanupScreen(v).confirm).toBe(false)
  expect(cleanupScreen(v).lines[0]).toContain('Unverified stop receipt')
  expect(f.calls.some(c=>c.op==='cleanup')).toBe(false)
})
test('stale scope, owner revision and duplicate controller CAS cannot clean a successor or repeat',async()=>{
  const {f,status,cleanup,seed}=fixture()
  seed('core-peer')
  const remote=await status(peer)
  f.routeDrift()
  await expect(cleanup(remote,peer)).rejects.toThrow('changed')
  expect(f.calls.some(c=>c.op==='cleanup')).toBe(false)
  seed()
  const stale=await status();f.state['core-local'].revision++
  await expect(cleanup(stale)).rejects.toThrow('changed')
  const c=await status()
  const results=await Promise.allSettled([cleanup(c),cleanup(c)])
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1)
  expect(f.calls.filter(c=>c.op==='cleanup')).toHaveLength(1)
})
test('lost owner cleanup reply stays pending until exact inspection; known refusal retains hold',async()=>{
  const {f,status,cleanup,seed}=fixture()
  seed()
  const v=await status();f.loseCleanup()
  await expect(cleanup(v)).rejects.toThrow('outcome unknown')
  const after=await status()
  expect(cleanupHeading(after,local)).toMatchObject({enabled:false,kind:'unknown'})
  expect(f.stored().pending.op).toBe('cleanup')
  const record:any=await rebootAction(f.hub,{op:'open'})
  expect(preparationScreen(record,local).lines.join(' ')).toContain('Never replay it')
  await expect(rebootAction(f.hub,{op:'cancel',revision:record.revision})).rejects.toThrow('Inspect')
  const inspected=await rebootAction(f.hub,{op:'refresh',revision:record.revision})
  expect(inspected.state).toBeNull()
  expect(cleanupHeading(await status(),local).kind).toBe('clean')
  expect(f.calls.filter(c=>c.op==='cleanup')).toHaveLength(1)
  seed();f.refuseCleanup()
  const refusal=await cleanup(await status())
  expect(refusal.error).toContain('execution lock')
  expect(cleanupHeading(refusal,local).enabled).toBe(true)
  expect(f.stored()).toBeNull()
})
test('selected machine cleanup invalidates recorded frozen scope without cancelling other owner',async()=>{
  const {f,status,cleanup}=fixture()
  let v=await rebootAction(f.hub,{op:'open'})
  v=await rebootAction(f.hub,{op:'preview',revision:v.revision,scope:fixtureScope.slice(0,3),mode:CHECKPOINT})
  v=await rebootAction(f.hub,{op:'hold',revision:v.revision})
  v=await rebootAction(f.hub,{op:'freeze',revision:v.revision})
  const c=await status()
  await cleanup(c)
  expect(f.stored().plan.invalidated).toBe(true)
  expect(f.stored().confirmation).toBeNull()
  expect(f.stored().owners).toHaveLength(2)
  expect(f.state['core-peer'].hold).not.toBeNull()
  expect(f.state['core-local'].hold).toBeNull()
  expect(f.calls.filter(c=>['stop','resume','rearm','cancel'].includes(c.op))).toEqual([])
  await expect(rebootAction(f.hub,{op:'cancel',revision:v.revision})).rejects.toThrow('changed')
})
test('startup and manual per-lane rearm are reflected by fresh cleanup status',async()=>{
  const {f,status}=fixture()
  let v=await rebootAction(f.hub,{op:'open'})
  v=await rebootAction(f.hub,{op:'preview',revision:v.revision,mode:CHECKPOINT,scope:local})
  v=await rebootAction(f.hub,{op:'hold',revision:v.revision})
  expect(cleanupHeading(await status(),local).enabled).toBe(true)
  v=await rebootAction(f.hub,{op:'release',revision:v.revision,owner:'core-local'})
  expect(cleanupHeading(await status(),local).enabled).toBe(true)
  for(const lane of Object.keys(f.state['core-local'].lanes)){
    v=await rebootAction(f.hub,{op:'rearm',revision:v.revision,owner:'core-local',lane})
  }
  expect(cleanupHeading(await status(),local).kind).toBe('clean')
  v=await rebootAction(f.hub,{op:'discard',revision:v.revision})
  v=await rebootAction(f.hub,{op:'preview',revision:v.revision,mode:CHECKPOINT,scope:local})
  v=await rebootAction(f.hub,{op:'hold',revision:v.revision})
  expect(cleanupHeading(await status(),local).enabled).toBe(true)
  f.recoveredLocal()
  expect(cleanupHeading(await status(),local).kind).toBe('clean')
})
test('route drift after CAS reservation but before invocation is a known refusal, not a stuck receipt',async()=>{
  const {f,status,cleanup,seed}=fixture()
  seed('core-peer')
  const c=await status(peer)
  const call=f.hub.call.bind(f.hub)
  f.hub.call=async(method:string,p:any)=>{
    const r=await call(method,p)
    if(method==='machine.exec'&&p.argv[2].includes('reboot-ui-state')){
      const body=JSON.parse(p.argv[4])
      if(body.op==='put'&&body.value?.pending?.op==='cleanup')f.routeDrift()
    }
    return r
  }
  const refused=await cleanup(c,peer)
  expect(refused.error).toContain('route or alias changed')
  expect(f.calls.filter(c=>c.op==='cleanup')).toHaveLength(0)
  expect(f.stored()).toBeNull()
  expect(f.state['core-peer'].hold.operation).toBe('example-core-peer')
  expect(cleanupHeading(refused,peer).kind).toBe('unknown')
})
test('lost final controller write keeps pending until verified owner receipt is observed',async()=>{
  const {f,status,cleanup,seed}=fixture()
  seed()
  const c=await status()
  const call=f.hub.call.bind(f.hub)
  f.hub.call=async(method:string,p:any)=>{
    if(method==='machine.exec'&&p.argv[2].includes('reboot-ui-state')){
      const body=JSON.parse(p.argv[4])
      if(body.op==='put'&&body.value===null)throw Error('Lost final controller write')
    }
    return call(method,p)
  }
  await expect(cleanup(c)).rejects.toThrow('Controller cleanup receipt unavailable')
  expect(f.stored().pending.op).toBe('cleanup')
  expect(cleanupHeading(await status(),local).kind).toBe('unknown')
  f.hub.call=call
  const open=await rebootAction(f.hub,{op:'open'})
  expect((await rebootAction(f.hub,{op:'refresh',revision:open.revision})).state).toBeNull()
  expect(cleanupHeading(await status(),local).kind).toBe('clean')
  expect(f.calls.filter(c=>c.op==='cleanup')).toHaveLength(1)
})
