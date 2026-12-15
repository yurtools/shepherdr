// Inert owner protocol fixture shared by controller tests and the built web
// UI proof. Every "stop" is an array mutation; no process, network link or
// installed helper is contacted. Unexpected commands/RPCs throw.
import { STOP_NOW, CHECKPOINT, STOP_RISK } from '../../core/reboot-control.js'

const copy = <T>(v: T): T => structuredClone(v)
const lanes = ['scheduler','native','first-send','advice','recovery','news','autopilot']
const target=(id:string,address:string,role:string,sp:string)=>({identity:id.repeat(64),info:{address,role,space:sp,kind:'codex',session:'11111111-2222-3333-4444-555555555555',...(role==='worker'?{task:'sample#DEMO-1'}:{})},state:'requested',dispatch:'none',resume:'pending',agentStatus:'working'})
const owners={
  'core-local':{targets:[target('a','t1','assistant','demo'),target('b','t2','worker','demo')],unknown:[],excluded:3},
  'core-peer':{targets:[target('c','t1','feature','peer-demo')],unknown:[{address:'t3',role:'worker',state:'uncertain',reasons:[{code:'dependent',reason:'Observed dependent child'}]}],excluded:2},
  'core-old':{targets:[target('d','t4','assistant','old-demo')],unknown:[],excluded:1},
}
export const fixtureMachines = [
  {id:'m:fixture',machine:'fixture',name:'This computer',here:true,coreId:'core-local',status:'idle'},
  {id:'m:peer',machine:'peer',name:'Workshop',coreId:'core-peer',status:'idle'},
  {id:'m:alias',machine:'alias',name:'Workshop alias',coreId:'core-peer',status:'idle'},
  {id:'m:old',machine:'old',name:'Older core',coreId:'core-old',status:'idle'},
  {id:'m:offline',machine:'offline',name:'Offline desk',coreId:'core-offline',status:'off'},
] as const
export const fixtureScope=fixtureMachines.map(m=>({machine:'here' in m?null:m.machine,name:m.name,coreId:m.coreId}))
export function fakeOwners(){
  let revision=0, value:any=null, nonce=0, routeDrift=false, aliasDrift=false, loseStop=false, stale=false, loseCleanup=false, refuseCleanup=false
  const calls:{op:string,owner:string,target?:string}[]=[]
  const state:any=Object.fromEntries(Object.entries(owners).map(([id,o])=>[id,{...copy(o),epoch:0,revision:0,hold:null,last:null,claim:null,lanes:Object.fromEntries(lanes.map(l=>[l,0])),plans:{},plan:null,drift:false}]))
  const links=()=>({machines:[
    {name:'peer',id:routeDrift?'replacement':'core-peer',session:'default',state:'connected'},
    {name:'alias',id:aliasDrift?'replacement':'core-peer',session:'default',state:'connected'},
    {name:'old',id:'core-old',session:'default',state:'connected'},
    {name:'offline',id:'core-offline',session:'default',state:'unreachable'},
    {name:'temporary',id:'core-temp',session:'default',state:'connected',temporary:true},
  ]})
  const core=(id:string)=>({core:id,session:'default',coreVersion:id==='core-old'?'0.1.20':'0.1.21',protocolGeneration:1,process:{pid:42,start:['boot','100']}})
  const counts=(o:any)=>({assistant:o.targets.filter((t:any)=>t.info.role==='assistant'&&t.state!=='verified-stopped').length,feature:o.targets.filter((t:any)=>t.info.role==='feature'&&t.state!=='verified-stopped').length,worker:o.targets.filter((t:any)=>t.info.role==='worker'&&t.state!=='verified-stopped').length,uncertain:o.unknown.length,excluded:o.excluded})
  const observation=(id:string,o:any)=>({version:1,owner:core(id),complete:!o.unknown.length,counts:counts(o),rows:[...o.targets.filter((t:any)=>t.state!=='verified-stopped').map((t:any)=>({...t.info,state:'managed',reasons:[]})),...o.unknown],capability:{available:false,code:'no-verified-exact-instance-contract'}})
  const candidate=(o:any)=>{
    const pending=lanes.filter(l=>o.lanes[l]===null)
    return {operation:o.hold||pending.length?(o.hold??o.last)?.operation:null,held:!!o.hold,cancelled:!!o.hold?.cancelled,lanes:pending,
      blocked:o.cleanupBlocked??null}
  }
  const admission=(id:string,o:any)=>({version:1,admissionMode:"scoped",admissionDrained:!o.launchPending&&!o.claim?.legacyUnscoped,owner:id,epoch:o.epoch,revision:o.revision,hold:o.hold,claim:o.claim,pendingRestarts:o.pendingRestarts??[],last:o.last,startupRecovery:o.startupRecovery,automaticPending:lanes.filter(l=>o.lanes[l]===null),...(o.oldHelper?{}:{cleanup:candidate(o)})})
  const reply=(id:string,o:any,p:any,fresh=false)=>({version:1,owner:id,epoch:o.epoch,plan:copy(p),hold:o.hold,claim:o.claim,admissionDrained:!o.launchPending&&!o.claim?.legacyUnscoped,restartRecoveryError:o.restartRecoveryError??null,pendingRestarts:o.pendingRestarts??[],
    observation:fresh?observation(id,o):null,ready:fresh&&!!o.hold&&!o.hold.cancelled&&!o.claim&&!o.launchPending&&!o.pendingRestarts?.length&&!o.restartRecoveryError&&!p.drift&&!o.unknown.length&&o.targets.every((t:any)=>t.state==='verified-stopped')&&(p.mode===CHECKPOINT||!!p.confirmation),priorUnknown:[],priorUncertain:[]})
  const result=(v:any,code=0)=>({code,stdout:JSON.stringify(v),stderr:''})
  const refuse=(error:string)=>result({version:1,admissionMode:'scoped',error},1)
  const io={
    hc:async(args:string[])=>{if(args.join(' ')==='server status --json')return result({core:{id:'core-local'}});if(args.join(' ')==='machine ls --json')return result(links());throw Error('Unexpected fake hc command')},
    invoke:async(argv:string[],on:string|null)=>{
      if(argv[0]!=='sh'||argv[1]!=='-c'||!argv[2].startsWith('exec "$HOME/.local/bin/herdr-task" reboot-'))throw Error('Unexpected fake owner command')
      const route=on===null?'core-local':links().machines.find(m=>m.name===on)?.id
      if(argv[2].includes('reboot-ui-state')){
        if(on!==null)throw Error('Store not local')
        const p=JSON.parse(argv[4]);if(p.owner!=='core-local')throw Error('Wrong store owner')
        if(p.op==='put'){if(p.revision!==revision)return refuse('stale');value=copy(p.value);revision++}
        else if(p.op!=='get')throw Error('Unknown store op')
        return result({version:1,owner:'core-local',revision,value:copy(value),nonce:(++nonce).toString(16).padStart(32,'0')})
      }
      const id=argv[2].includes('reboot-inventory')?argv[4]:JSON.parse(argv[4]).owner
      if(route!==id||!state[id])throw Error('Unexpected route / unknown owner')
      const o=state[id]
      if(argv[2].includes('reboot-inventory')){calls.push({op:'inventory',owner:id});return result(observation(id,o))}
      const p=JSON.parse(argv[4]);calls.push({op:p.op,owner:id,target:p.target})
      if(p.version!==1)throw Error('Wrong version')
      if(argv[2].includes('reboot-admission')){
        if(p.op==='hold'){
          if(o.hold||p.revision!==o.revision)return refuse('Changed admission')
          o.epoch++;o.hold={operation:p.operation,cancelled:false};o.lanes=Object.fromEntries(lanes.map(l=>[l,null]));o.revision++
        } else if(p.op==='cancel'){
          if(o.hold?.operation!==p.operation)return refuse('Wrong hold');o.last={operation:p.operation,cancelled:true};o.hold=null;o.lanes=Object.fromEntries(lanes.map(l=>[l,o.epoch]));o.revision++
        } else if(p.op==='release'){
          if(o.hold?.operation!==p.operation)return refuse('Wrong hold');o.last={operation:p.operation};o.hold=null;o.lanes=Object.fromEntries(lanes.map(l=>[l,o.epoch]));o.revision++
        } else if(p.op==='rearm'){
          if(o.hold||o.last?.operation!==p.operation||o.claim)return refuse('Wrong release');o.lanes[p.lane]=1;o.revision++
        } else if(p.op==='cleanup'){
          const c=candidate(o)
          const reason=refuseCleanup?'Live execution lock is busy.':c.blocked|| (p.operation!==c.operation||p.revision!==o.revision||p.held!==c.held||JSON.stringify(p.lanes)!==JSON.stringify(c.lanes)?'The exact hold changed.':null)
          if(reason)return result({...admission(id,o),cleanupRefused:reason})
          o.last={...(o.last??{}),operation:p.operation,cleanup:{operation:p.operation,revision:p.revision,held:p.held,lanes:p.lanes}}
          o.hold=null;for(const l of p.lanes)o.lanes[l]=1;o.revision++
          if(loseCleanup)throw Error('Lost cleanup reply')
        } else if(p.op!=='status')throw Error('Unexpected fake admission op')
        return result(admission(id,o))
      }
      if(!argv[2].includes('reboot-control'))throw Error('Unexpected fake command')
      if(p.op==='freeze'){
        if(o.hold?.operation!==p.operation||o.hold.cancelled||p.mode===STOP_NOW&&(o.launchPending||o.claim||o.pendingRestarts?.length))return refuse('Hold unavailable')
        if(id==='core-old'&&p.mode===STOP_NOW)return refuse('No reviewed compatible owner terminal-stop contract')
        const plan={owner:core(id),operation:p.operation,plan:p.plan,epoch:o.epoch,mode:p.mode,counts:counts(o),capability:{available:id!=='core-old',atomic:false},handoffCapability:{available:!!o.handoffAvailable,atomic:false},exactCapability:{available:false},uncertain:o.unknown,targets:copy(o.targets.filter((t:any)=>t.state!=='verified-stopped')),confirmation:null,drift:false,reason:null}
        o.plans[p.plan]=plan;o.plan=p.plan;o.drift=false
        return result(reply(id,o,plan,true))
      }
      const plan=o.plans[p.plan]
      if(!plan||plan.operation!==p.operation)return refuse('Unknown frozen plan')
      const t=plan.targets.find((t:any)=>t.identity===p.target)
      if(p.op==='status')return result(reply(id,o,plan))
      if(p.op==='reconcile'){
        if(o.drift||stale){plan.drift=true;plan.reason='Observed identity drift';stale=false}
        return result(reply(id,o,plan,true))
      }
      if(p.op==='confirm'){
        const entry=p.confirmation?.scope.find((x:any)=>x.owner===id)
        if(plan.mode!==STOP_NOW||plan.drift||o.claim||o.launchPending||o.pendingRestarts?.length||o.hold?.operation!==p.operation||o.hold.cancelled||p.confirmation.risk!==STOP_RISK||entry?.plan!==p.plan||JSON.stringify(entry?.targets)!==JSON.stringify(plan.targets.map((t:any)=>t.identity).sort()))return refuse('Stale confirmation')
        plan.confirmation=copy(p.confirmation)
      }else if(p.op==='stop'){
        if(plan.drift||o.hold?.cancelled||!t||t.state!=='requested'||t.dispatch!=='none'||JSON.stringify(p.confirmation)!==JSON.stringify(plan.confirmation))return refuse('Not dispatchable')
        if(loseStop){o.claim={kind:'reboot-stop',phase:'uncertain',token:t.identity};t.state='unknown';t.dispatch='uncertain';plan.drift=true;throw Error('Lost stop reply')}
        t.state='verified-stopped';t.dispatch='receipted';o.targets.find((x:any)=>x.identity===t.identity).state='verified-stopped'
      }else if(p.op==='request-handoff'){
        if(plan.mode!==CHECKPOINT||!plan.handoffCapability?.available||!t||t.handoff&&t.handoff.state!=='not-dispatched')return refuse('No handoff target');
        t.handoff={state:o.loseHandoff?'unknown':'delivered',at:1};
        if(o.loseHandoff)throw Error('Lost handoff response');
      }else if(p.op==='checkpoint'){
        if(plan.mode!==CHECKPOINT||!t||o.hold?.cancelled)return refuse('No manual report')
        t.state=p.stage
      }else if(p.op==='resume'){
        if(o.hold||o.last?.operation!==p.operation||t?.state!=='verified-stopped'||t.resume!=='pending')return refuse('Resume unavailable')
        t.resume={state:'verified'}
      }else if(p.op==='abandon'){
        if((o.hold&&!o.hold.cancelled)||!o.claim||p.inspected!==true)return refuse('Unknown claim')
        o.claim=null
      }else throw Error('Unexpected fake control op: '+p.op)
      return result(reply(id,o,plan))
    },
  }
  const hub:any={async call(method:string,p:any){
    if(method==='server.status')return {core:{id:'core-local'}}
    if(method==='machine.list')return links()
    if(method==='machine.exec'){const r=await io.invoke(p.argv,p.on??null);return {...r,stdout:Buffer.from(r.stdout).toString('base64'),stderr:Buffer.from(r.stderr).toString('base64')}}
    throw Error('Unexpected fake RPC: '+method)
  }}
  // Synthetic projection of the owner-local startup receipt. All actual
  // generation/lock/CAS decisions are covered by test_reboot_startup.py.
  function recoveredLocal(uncertain=false){
    const id='core-local',o=state[id],d=value?.details[id];
    if(!o.hold||!d||!value||value.owners.length!==1)throw Error('Fixture requires a local held scope');
    const op=o.hold.operation,plan=o.plans[value.plans[id]];
    o.last={operation:op,releasedAt:1796200000000,startupRecovered:true};
    o.startupRecovery={operation:op,at:1796200000000,restoredLanes:lanes};
    o.hold=null;o.epoch++;o.revision++;o.lanes=Object.fromEntries(lanes.map(l=>[l,1796200000000]));
    if(uncertain&&plan){const t=plan.targets[0];t.state='unknown';t.dispatch='uncertain';o.claim={kind:'reboot-stop',phase:'uncertain',token:t.identity,startupInvalidated:op};}
    if(plan){plan.drift=true;plan.reason='Preparation predates the verified new owner core. Target outcomes are not inferred.';d.reply=reply(id,o,plan);}
    d.admission=admission(id,o);d.fresh=false;d.inventory=null;
    if(value.plan)value.plan.invalidated=true;
    value.confirmation=null;value.phase='released';value.startupRecovery=o.startupRecovery.at;revision++;
  }
  return {io,hub,calls,state,recoveredLocal,stored:()=>copy(value),routeDrift:()=>{routeDrift=true},aliasDrift:()=>{aliasDrift=true},loseStop:()=>{loseStop=true},loseCleanup:()=>{loseCleanup=true},refuseCleanup:()=>{refuseCleanup=true},drift:(id='core-peer')=>{state[id].drift=true},stale:()=>{stale=true}}
}
