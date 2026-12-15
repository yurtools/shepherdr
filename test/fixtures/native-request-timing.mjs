// Deterministic host-clock measurement of the actual native watch bodies and
// card builder. Synthetic status transitions/receipt, no transport, no policy,
// no real terminal, no actual permission answer. Timings are scheduling bounds
// in the simulated host, not native paint or provider performance.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { pathToFileURL } from 'node:url';
const root=resolve(process.argv[2]??'.'),before=process.argv.includes('--before');
const src=p=>readFileSync(join(root,p),'utf8'),load=p=>import(pathToFileURL(join(root,p)));
const asks=await load('core/asks.js'),waits=await load('lib/bounded-wait.js'),lane=await load('core/pane-refresh.js');
const native=before?{}:await load('mods/chat/native-requests.js');
const main=src('mods/chat/main.js'),inbox=src('lib/inbox.js'),cardsSrc=src('mods/chat/cards.js');
const method=name=>{const a=main.search(new RegExp(`^  (?:async )?${name}\\(`,'m'));return main.slice(a,main.indexOf('\n  }',a)+4);};
const make=(text,env)=>new Function(...Object.keys(env),text)(...Object.values(env));
const trip=()=>{throw Error('No actions in timing fixture');};
const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},hash=asks.requestHash(req),epoch=Date.now();
const id=`fixture.${Math.floor(epoch/1000)}.123`,status=state=>state?JSON.stringify({version:1,request_hash:hash,state,expires:state==='checking'?(epoch+15000)/1000:undefined}):null;
const approve=(state,at=0)=>before?asks.permissionStatus(req,status(state)):native.nativeApproval(req,status(state),null,id,epoch,epoch+at);
const stubCtl=(id)=>({id,label:id,fn:trip});
const Cards=make(cardsSrc.replace(/^import .*\n/gm,'').replace(/^export /gm,'')+'\nreturn AskCards;',{
  ...asks,...native,permissionFeedback:()=>'',rememberedControls:()=>[stubCtl('task'),stubCtl('rule'),stubCtl('review')],adviceControl:()=>stubCtl('advice'),cancelAdviceControl:()=>stubCtl('cancel'),InputState:{new:trip},div:trip});
const card=new Cards({reply:trip,toTerminal:trip,chatAbout:trip},{});
const controls=approval=>card.strips({id,req,words:asks.words(req),approval},{who:'Synthetic'}).flatMap(s=>[...(s.links??[]),...(s.ctls??[])]).filter(c=>c.fn&&!c.disabled).length;
function clock(){
  let now=0;const timers=new Set(),intervals=new Set(),jobs=[];
  const add=(ms,fn,every)=>{const set=every?intervals:timers;const h={at:now+ms,ms,fn,cancel(){set.delete(h);}};set.add(h);return h;};
  const cx={timer:{after:(ms,fn)=>add(ms,fn,false),every:(ms,fn)=>add(ms,fn,true)},notify(){},spawn(fn){const p=fn(cx);jobs.push(p);return p;},sleep:ms=>new Promise(resolve=>add(ms,resolve,false))};
  const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
  return {cx,flush,jobs,get now(){return now;},Date:class extends Date{static now(){return epoch+now;}},async to(target){
    await flush();for(;;){const due=[...timers,...intervals].filter(h=>h.at<=target).sort((a,b)=>a.at-b.at)[0];if(!due)break;now=due.at;
      if(timers.has(due))timers.delete(due);else due.at+=due.ms;due.fn(cx);await flush();}now=target;await flush();}};
}
const quietWatch=()=>{const p=new Promise(()=>{});p.cancel=()=>{};return p;};
async function directTransition(name,transition,initial='checking',when=180){
  const c=clock(),observations=[];
  const C=make(`return class {${method('watchAsks')}}`,{...waits,...native,Date:c.Date,exec:async()=>({code:0}),watchFolder:quietWatch});
  const v=Object.assign(new C(),{addr:'fixture',askDir:'/fixture',asks:[],askEnds:[],async readAsks(){const state=c.now<when?initial:transition;
     v.asks=state==='closed'?[]:[{id,firstSeen:epoch,approval:approve(state,c.now)}];observations.push({at:c.now,state:v.asks[0]?.approval.state??'closed'});}});
  const p=v.watchAsks(c.cx);await c.to(5300);v.askWait?.dispose();await p;
  const wanted=transition===null?'unknown':transition,found=observations.find(r=>r.at>=when&&r.state===wanted);
  assert.ok(found,`${name}: transition not observed`);return found.at-when;
}
async function inboxReceipt(){
  const c=clock();let stored=null,signal=null,reads=[],maintenance=0;
  const state=()=>stored??{phase:'pending',revision:0,engine:0,rows:[],closed:[]};
  const startAt=inbox.indexOf('export function startInbox'),body=inbox.slice(startAt,inbox.indexOf('\n// Touches the hook',startAt)).replace('export ','');
  const env={...waits,...native,...lane,Date:c.Date,ASKS:()=>'/fixture',watchFolder:quietWatch,exec:async()=>({code:0}),flags:async()=>{maintenance++;},maintainAsks:async()=>{maintenance++;},readTasks:async()=>{},agentAlerts(){},toAgent:trip,
    shared:k=>k===native.INBOX_REFRESH?signal:null,inboxSnapshot:state,put:(_k,v)=>{stored=v;},same:(a,b)=>JSON.stringify(a)===JSON.stringify(b),
    readAsks:async()=>{reads.push(c.now);if(!before)stored={...state(),phase:'ready',rows:c.now<100?[{approval:approve('person')}]:[],closed:[]};}};
  const start=make(`let started=null;${body};return startInbox;`,env),engine=start(c.cx);await c.to(100);signal={at:epoch+100,id};await c.to(4200);engine.dispose();await c.flush();await Promise.all(c.jobs);
  const first=reads.find(n=>n>=100);assert.ok(first);return {delay:first-100,maintenance};
}
async function feedback() {
  const c=clock(),data=new Map(),events=[];
  const presentation=await load('core/permission-presentation.js');
  const shared=k=>data.get(k),setShared=(k,v)=>{data.set(k,v);if(k===native.INBOX_REFRESH)events.push(['receipt refresh signal',c.now]);};
  const adapter=make(src('lib/permission-progress.js').replace(/^import .*\n/gm,'').replace(/^export /gm,'')+'\nreturn {startNativePermission,nativePermission};',{
    ...presentation,...asks,shared,setShared,exec:trip});
  const C=make(`return class {${method('startVerifiedPermission')}}`,{...native,...asks,shared,setShared,Date:c.Date,...adapter});
  const action={id,req,requestHash:hash,approval:approve('person'),sourceAddress:'fixture',sourceEpoch:1};
  const host=Object.assign(new C(),{addr:'fixture',readEpoch:1,decisionRevision:1,myPane:()=>"synthetic-pane",askDecisionCurrent:()=>true,
    async verifyAskDecision(){events.push(['inert verification',c.now]);},async readRequests(){events.push(['direct read requested',c.now]);}});
  const started=host.startVerifiedPermission(action,null,'deny',c.cx,async()=>{events.push(['fake transport entered',c.now]);await c.cx.sleep(100);return 'delivered';});
  assert.ok(started);assert.equal(adapter.nativePermission(action,null).decision.phase,'sending');
  events.push(['sending feedback',c.now]);await c.to(100);await Promise.all(c.jobs);
  assert.equal(adapter.nativePermission(action,null).decision.phase,'delivered');assert.ok(!adapter.nativePermission(action,null).closed);
  const refresh=events.find(e=>e[0]==='direct read requested');
  if(!before)assert.deepEqual(refresh,['direct read requested',100]);
  return {refresh:refresh?`${refresh[1]-100} ms after receipt`:'no immediate read; watcher only',sends:events.filter(e=>e[0]==='fake transport entered').length};
}
const checking=controls(approve('checking')),manual=controls(approve('person')),unknown=controls(approve(null,500)),initial=controls(approve(null));
const fast=await directTransition('auto-resolved','closed','checking',100),human=await directTransition('manual','person','checking',180),missing=await directTransition('missing status',null,null,0),receipt=await inboxReceipt();
console.log(`Controls at first observation: checking=${checking}, new missing metadata=${initial}, manual=${manual}, persistent unknown=${unknown}`);
console.log(`Quiet watch simulated delay after state change: auto closure ${fast} ms; manual ${human} ms; missing status attention ${missing} ms`);
console.log(`Receipt signal with quiet directory: Inbox close observation ${receipt.delay} ms after receipt (maintenance kept independent).`);
const latency=await feedback();console.log(`Button feedback: sending at 0 ms, fake receipt at 100 ms, direct refresh ${latency.refresh}; fake sends=${latency.sends}, no optimistic close.`);
if(!before){assert.equal(checking,0);assert.ok(initial>0&&manual>0&&unknown>0);assert.ok(fast<=300&&human<=300&&missing<=300&&receipt.delay<=500);}
