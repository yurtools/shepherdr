import { test, expect } from 'bun:test'
import { rebootAction } from './reboot-ui.ts'
import { preparationScreen, STOP_NOW, CHECKPOINT } from '../core/reboot-ui.js'
import { stopConfirmation } from '../core/reboot-control.js'
import type { RebootPresentation, RebootScopeEntry } from '../web/shared/types.ts'
import { fakeOwners, fixtureScope } from '../test/fixtures/reboot-ui-owners.ts'

const local = [fixtureScope[0]]
async function setup(mode=STOP_NOW,scope:RebootScopeEntry[]=fixtureScope){
  const f=fakeOwners()
  let v:any=await rebootAction(f.hub,{op:'open'})
  const go=async(op:string,extra:any={})=>{
    v=await rebootAction(f.hub,{op,revision:v.revision,...extra} as any);return v
  }
  await go('preview',{mode,scope})
  return {f,go,view:()=>v,screen:()=>preparationScreen(v,scope) as unknown as RebootPresentation}
}
test('preview deduplicates actual owner and excludes unsupported, offline and temporary routes',async()=>{
  const {f,go,view,screen}=await setup()
  expect(view().state.owners).toHaveLength(4)
  expect(screen().groups.find(g=>g.name.includes('Workshop alias'))?.status).toBe('Available for preview')
  expect(screen().lines.join(' ')).toContain('4 observed managed agent(s) · 1 owner(s) with unknown counts')
  expect(f.calls.filter(c=>c.op==='inventory')).toHaveLength(3)
  expect(f.calls.every(c=>['inventory','status'].includes(c.op))).toBe(true)
  await go('hold');await go('freeze')
  expect(view().state.plan.verifiedCount).toBe(3)
  expect(view().state.plan.unknownOwners).toEqual(['core-offline','core-old'])
  expect(screen().groups.find(g=>g.name.startsWith('Older core'))?.counts).toContain('Eligible count unknown')
  expect(screen().groups.find(g=>g.name.includes('Workshop'))?.uncertain[0]).toContain('Observed dependent child')
  expect(screen().groups.find(g=>g.name.startsWith('Offline desk'))?.counts).toBe('Agent count unknown')
  expect(f.calls.filter(c=>c.op==='stop')).toHaveLength(0)
  expect(view().state.ready).toBe(false)
  const confirm=stopConfirmation(view().state.plan)
  await go('confirm',{confirmation:confirm})
  expect(f.calls.filter(c=>c.op==='stop')).toHaveLength(0)
  await go('cancel')
  expect(view().state.plan.invalidated).toBe(true)
  expect(screen().groups.flatMap(g=>g.targets.flatMap(t=>t.actions)).some(a=>a.request.op==='stop')).toBe(false)
  for(const owner of ['core-local','core-peer'])expect(f.state[owner].hold).toBeNull()
  expect(view().state.phase).toBe('released')
  expect(f.calls.filter(c=>c.op==='rearm')).toHaveLength(0)
  await go('discard')
  expect(view().state).toBeNull()
})
test('stale revision, drift and duplicate clicks cannot dispatch a later or replacement target',async()=>{
  const {f,go,view}=await setup()
  await go('hold');await go('freeze')
  const confirm=stopConfirmation(view().state.plan), oldRevision=view().revision
  await go('confirm',{confirmation:confirm})
  const stop={op:'stop',owner:'core-local',target:'a'.repeat(64),confirmation:confirm}
  await expect(rebootAction(f.hub,{...stop,revision:oldRevision} as any)).rejects.toThrow('changed')
  const rev=view().revision
  const result=await Promise.allSettled([rebootAction(f.hub,{...stop,revision:rev} as any),rebootAction(f.hub,{...stop,revision:rev} as any)])
  expect(result.filter(x=>x.status==='fulfilled')).toHaveLength(1)
  expect(f.calls.filter(c=>c.op==='stop')).toHaveLength(1)
  const reopened:any=await rebootAction(f.hub,{op:'open'})
  f.drift()
  const r:any=await rebootAction(f.hub,{...stop,target:'b'.repeat(64),revision:reopened.revision} as any)
  expect(r.state.plan.invalidated).toBe(true)
  expect(r.state.confirmation).toBeNull()
  expect(r.state.error).toContain('Reconfirm')
  expect(f.calls.filter(c=>c.op==='stop')).toHaveLength(1)
  await expect(rebootAction(f.hub,{...stop,revision:r.revision} as any)).rejects.toThrow('not available')
})
test('route reassignment blocks all later steps; no alias substitute',async()=>{
  const {f,go,view}=await setup()
  await go('hold');await go('freeze');const confirmation=stopConfirmation(view().state.plan)
  await go('confirm',{confirmation});f.routeDrift()
  await go('stop',{owner:'core-local',target:'a'.repeat(64),confirmation})
  expect(view().state.plan.invalidated).toBe(true)
  expect(f.calls.filter(c=>c.op==='stop')).toHaveLength(0)
})
test('manual mode never calls red or sends; acknowledgement is not stop evidence',async()=>{
  const {f,go,view,screen}=await setup(CHECKPOINT,local)
  await go('hold');await go('freeze')
  for(const stage of ['checkpointing','acknowledged','exiting'])await go('checkpoint',{owner:'core-local',target:'a'.repeat(64),stage})
  expect(screen().groups[0].targets[0].stage).toContain('manual report')
  await go('refresh')
  expect(view().state.ready).toBe(false)
  expect(f.calls.filter(c=>c.op==='stop'||c.op==='confirm')).toHaveLength(0)
  await go('cancel')
  expect(f.state['core-local'].hold).toBeNull()
  expect(Object.values(f.state['core-local'].lanes).every(x=>x!==null)).toBe(true)
  expect(f.calls.filter(c=>c.op==='rearm')).toHaveLength(0)
})
test('only fresh all-owner stopped evidence establishes ready; release and resume are deliberate',async()=>{
  const {f,go,view}=await setup(STOP_NOW,local)
  await go('hold');await go('freeze');const confirmation=stopConfirmation(view().state.plan)
  await go('confirm',{confirmation})
  for(const target of ['a','b'].map(x=>x.repeat(64)))await go('stop',{owner:'core-local',target,confirmation})
  expect(view().state.ready).toBe(false) // receipt alone
  await go('refresh');expect(view().state.ready).toBe(true)
  const reopened:any=await rebootAction(f.hub,{op:'open'});expect(reopened.state.ready).toBe(false)
  await go('release',{owner:'core-local'});expect(view().state.ready).toBe(false)
  expect(f.calls.filter(c=>c.op==='resume'||c.op==='rearm')).toHaveLength(0)
  await go('resume',{owner:'core-local',target:'a'.repeat(64)})
  expect(f.calls.filter(c=>c.op==='resume')).toHaveLength(1)
})
test('lost stop receipt persists invalidation; only reconcile/cancel, no retry',async()=>{
  const {f,go,view}=await setup(STOP_NOW,local)
  await go('hold');await go('freeze');const confirmation=stopConfirmation(view().state.plan)
  await go('confirm',{confirmation});f.loseStop()
  await go('stop',{owner:'core-local',target:'a'.repeat(64),confirmation})
  expect(view().state.plan.invalidated).toBe(true)
  await go('refresh')
  expect(view().state.details['core-local'].admission.claim.kind).toBe('reboot-stop')
  await go('cancel')
  expect(f.state['core-local'].hold).toBeNull()
  expect(view().state.phase).toBe('released')
  expect(view().state.details['core-local'].admission.claim.kind).toBe('reboot-stop')
  await go('abandon',{owner:'core-local',target:'a'.repeat(64),inspected:true})
  expect(f.calls.filter(c=>c.op==='stop')).toHaveLength(1)
})
test('local-only and missing direct owner scope; unknown identities never red-confirm',async()=>{
  const {f,go,view,screen}=await setup(STOP_NOW,[...local,{machine:'temporary',name:'Temporary',coreId:'core-temp'},{machine:'unlinked',name:'Not linked',coreId:'core-other'}])
  expect(view().state.missing).toHaveLength(2)
  expect(screen().groups.filter(g=>g.counts==='Agent count unknown')).toHaveLength(2)
  await go('hold');await go('freeze')
  await expect(go('confirm',{confirmation:stopConfirmation(view().state.plan)})).rejects.toThrow('No confirmable')
  expect(f.calls.every(c=>c.owner==='core-local')).toBe(true)
})

test('another controller hold can be cancelled and released only by its exact owner operation; no adoption',async()=>{
  const f=fakeOwners()
  f.state['core-local'].hold={operation:'previous-controller',cancelled:false}
  f.state['core-local'].lanes=Object.fromEntries(Object.keys(f.state['core-local'].lanes).map(l=>[l,null]))
  let v:any=await rebootAction(f.hub,{op:'open'})
  v=await rebootAction(f.hub,{op:'preview',revision:v.revision,mode:STOP_NOW,scope:local})
  const screen=preparationScreen(v,local) as unknown as RebootPresentation
  expect(screen.groups[0].detail).toContain('previous-controller')
  expect(screen.actions.some(a=>a.request.op==='hold')).toBe(false)
  await expect(rebootAction(f.hub,{op:'cancel-existing',revision:v.revision,owner:'core-local',operation:'wrong'})).rejects.toThrow('changed')
  v=await rebootAction(f.hub,{op:'cancel-existing',revision:v.revision,owner:'core-local',operation:'previous-controller'})
  expect(f.state['core-local'].last).toMatchObject({operation:'previous-controller',cancelled:true})
  expect(f.state['core-local'].hold).toBeNull()
  expect(v.state.plan).toBeNull()
  expect(f.calls.filter(c=>['stop','resume','rearm','confirm'].includes(c.op))).toHaveLength(0)
})

test('a deduplicated alias changing owner invalidates scope instead of following it',async()=>{
  const {f,go,view}=await setup()
  await go('hold');await go('freeze');const confirmation=stopConfirmation(view().state.plan)
  await go('confirm',{confirmation});f.aliasDrift()
  await go('stop',{owner:'core-local',target:'a'.repeat(64),confirmation})
  expect(view().state.plan.invalidated).toBe(true)
  expect(f.calls.filter(c=>c.op==='stop')).toHaveLength(0)
  await go('cancel')
  expect(f.state['core-peer'].hold).toBeNull() // still the original frozen primary
})

test('web owner helper deadline remains 45 seconds with a five-second RPC margin', async () => {
  const f = fakeOwners(), calls: { on: string | null, seconds: number, rpcMs: number }[] = []
  const hub = { call: async (method: string, p: any, timeout?: number) => {
    if (method === 'machine.exec') calls.push({ on: p.on ?? null, seconds: p.timeout, rpcMs: timeout! })
    return f.hub.call(method, p, timeout)
  }} as any
  const opened = await rebootAction(hub, { op: 'open' })
  await rebootAction(hub, { op: 'preview', revision: opened.revision, mode: CHECKPOINT, scope: fixtureScope.slice(0, 2) })
  expect(new Set(calls.map(c => c.on))).toEqual(new Set([null, 'peer']))
  expect(calls.every(c => c.seconds === 45 && c.rpcMs === 50_000)).toBe(true)
})

// Isolate native GPUI/herdr mocks from other window mod suites.
test('actual native reboot dialog and millisecond transport contract', () => {
  const root = new URL('../', import.meta.url)
  const fixture = new URL('../test/native/reboot-ui.test.ts', import.meta.url)
  const result = Bun.spawnSync([process.execPath, 'test', fixture.pathname], { cwd: root.pathname, stdout:'pipe', stderr:'pipe' })
  if (result.exitCode !== 0) throw Error(new TextDecoder().decode(result.stdout)+new TextDecoder().decode(result.stderr))
  expect(result.exitCode).toBe(0)
})

test('reopened local startup receipt retires old preparation without replay and separates uncertain outcomes',async()=>{
  for(const uncertain of [false,true]){
    const {f,go,view}=await setup(STOP_NOW,local)
    await go('hold');await go('freeze');const confirmation=stopConfirmation(view().state.plan)
    await go('confirm',{confirmation})
    const prior=view().revision
    f.recoveredLocal(uncertain)
    const count=f.calls.length
    const opened:any=await rebootAction(f.hub,{op:'open'})
    const screen=preparationScreen(opened,local) as unknown as RebootPresentation
    expect(opened.revision).toBeGreaterThan(prior)
    expect(opened.state.ready).toBe(false)
    expect(screen.lines.join(' ')).toContain('Obsolete reboot hold cleared')
    expect(screen.groups[0].status).toContain(uncertain?'outstanding claim needs inspection':'automatic lanes restored')
    const actions=[...screen.actions,...screen.groups.flatMap(g=>[...g.actions,...g.targets.flatMap(t=>t.actions)])]
    expect(actions.some(a=>['stop','confirm','rearm','release'].includes(a.request.op))).toBe(false)
    expect(actions.some(a=>a.request.op==='discard')).toBe(true)
    expect(actions.some(a=>a.request.op==='abandon')).toBe(uncertain)
    await expect(rebootAction(f.hub,{op:'stop',revision:prior,owner:'core-local',target:'a'.repeat(64),confirmation} as any)).rejects.toThrow('changed')
    expect(f.calls.length).toBe(count) // opening and stale UI do not invoke any owner
  }
})

test('a private pending restart remains visible without blocking cooperative freeze or hold release', async () => {
  const {f,go,screen}=await setup(CHECKPOINT,local)
  await go('hold')
  f.state['core-local'].pendingRestarts=[{operation:'aaaaaaaaaaaa',old:'t1',phase:'launching'}]
  await go('refresh')
  expect(screen().groups[0].status).toContain('Restart recovery pending')
  expect(screen().groups[0].detail).toContain('aaaaaaaaaaaa / launching')
  expect(screen().actions.some(a=>a.request.op==='freeze')).toBe(true)
  await go('freeze')
  expect(f.calls.filter(c=>c.op==='freeze')).toHaveLength(1)
  await go('release',{owner:'core-local'})
  expect(f.state['core-local'].hold).toBeNull()
})


test('checkpoint preparation requests supported handoffs once and distinguishes delivery from readiness',async()=>{
 const {f,go,view,screen}=await setup(CHECKPOINT,local)
 f.state['core-local'].handoffAvailable=true
 await go('hold');await go('freeze')
 expect(f.calls.filter(c=>c.op==='request-handoff')).toHaveLength(2)
 expect(screen().groups[0].targets.every(t=>t.detail.includes('Handoff request: delivered'))).toBe(true)
 expect(view().state.ready).toBe(false)
 await go('refresh')
 expect(f.calls.filter(c=>c.op==='request-handoff')).toHaveLength(2)
 expect(screen().groups[0].targets.flatMap(t=>t.actions).some(a=>a.request.op==='request-handoff')).toBe(false)
 await go('cancel')
 expect(f.state['core-local'].hold).toBeNull()
 expect(screen().lines.join(' ')).toContain('Holds released')
})
test('lost handoff receipt remains uncertain and is never retried on refresh',async()=>{
 const {f,go,view,screen}=await setup(CHECKPOINT,local)
 f.state['core-local'].handoffAvailable=true;f.state['core-local'].loseHandoff=true
 await go('hold');await go('freeze')
 expect(f.calls.filter(c=>c.op==='request-handoff')).toHaveLength(2)
 expect(screen().groups[0].targets.every(t=>t.detail.includes('Handoff request: unknown'))).toBe(true)
 await go('refresh')
 expect(f.calls.filter(c=>c.op==='request-handoff')).toHaveLength(2)
 expect(view().state.ready).toBe(false)
 expect(screen().groups[0].targets.flatMap(t=>t.actions).some(a=>a.request.op==='request-handoff')).toBe(false)
})

test('cooperative preparation and cancellation proceed with unrelated legacy and restart uncertainty',async()=>{
 const {f,go,view,screen}=await setup(CHECKPOINT,local),o=f.state['core-local']
 o.claim={kind:'role-start',phase:'uncertain',token:'legacy-other-target',legacyUnscoped:true}
 o.pendingRestarts=[{operation:'bbbbbbbbbbbb',old:'other-terminal',phase:'unknown'}]
 o.handoffAvailable=true
 await go('hold');await go('freeze')
 expect(f.calls.filter(c=>c.op==='request-handoff')).toHaveLength(2)
 expect(view().state.plan.invalidated).toBe(false)
 expect(view().state.details['core-local'].admission.admissionDrained).toBe(false)
 expect(view().state.ready).toBe(false)
 expect(screen().groups[0].detail).toContain('bbbbbbbbbbbb')
 await go('refresh')
 expect(view().state.plan.invalidated).toBe(false)
 expect(view().state.ready).toBe(false)
 await go('cancel')
 expect(o.hold).toBeNull()
 expect(Object.values(o.lanes).every(x=>x!==null)).toBe(true)
 expect(o.claim.token).toBe('legacy-other-target')
 expect(o.pendingRestarts).toHaveLength(1)
 expect(view().state.phase).toBe('released')
 expect(screen().groups.flatMap(g=>g.actions).some(a=>String(a.request.op)==='rearm')).toBe(false)
})
