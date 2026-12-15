// Execute the actual native Inbox reader and copied Chat controller with an
// inert transport. Nothing initializes a mod or reaches Herdr, policy, keys,
// terminals, or a real request. The only real collector runs in scratch.
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
const root=resolve(process.argv[2]??'.'), before=process.argv.includes('--before');
const source=p=>readFileSync(join(root,p),'utf8');
const load=p=>import(pathToFileURL(join(root,p)));
const {requestHash,permissionStatus,permissionActivity,words}=await load('core/asks.js');
const {reqReason,REASONS}=await load('core/needs.js');
const {RefreshLane}=await load('core/pane-refresh.js');
const inbox=source('lib/inbox.js'),chat=source('mods/chat/main.js');
const method=(name)=>{const a=chat.search(new RegExp(`^  (?:async )?${name}\\(`,'m'));assert.ok(a>=0,name);return chat.slice(a,chat.indexOf('\n  }',a)+4);};
const fn=(name)=>{const a=inbox.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`,'m'));assert.ok(a>=0,name);return inbox.slice(a,inbox.indexOf('\n}',a)+2).replace(/^export /,'');};
const make=(body,deps)=>new Function(...Object.keys(deps),body)(...Object.values(deps));
const trip=()=>{throw Error('Action path is forbidden in this fixture');};
const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'},session_id:'fixture-session'};
const hash=requestHash(req), id=`worker.${Math.floor(Date.now()/1000)-600}.123`;
const receipt=(state)=>JSON.stringify({version:1,request_hash:hash,state,reason:state==='person'?'manual':undefined});
const task={id:1,key:'fixture#1',ref:'FIX-1',folder:'/fixture',space:'space',feature:'feature',title:'Synthetic task',live:[{address:'worker'}]};
let terminal={address:'worker',state:'live',status:'blocked',created_ms:1,pid:2,foreground:{pid:3,name:'claude'},labels:{'herdr.task':task.key,'herdr.task.space':task.space,'herdr.feature':task.feature}};
let currentTask=task, hidden=false, state=null, alerts=0, calls=0, result, clock=0, notifications=0;
let openRows=[[id,JSON.stringify(req),receipt('person'),null]], endValues=new Map(), handed=[];
const fakeRead=async p=>openRows.some(r=>p.endsWith(`${r[0]}.json`))?JSON.stringify(req):p.endsWith('.status')?openRows[0]?.[2]??null:null;
const set=(rows=openRows,ends=new Map(),hands=[])=>{openRows=rows;endValues=ends;handed=hands;result=null;};
const jobs=[];
const cx={notify(){notifications++;},timer:{after(_ms,f){jobs.push(()=>f(cx));}},spawn(f){jobs.push(()=>f(cx));}};
const flush=async()=>{while(jobs.length)await jobs.shift()();};
const noSecrets={items:()=>[]}, cardHost={keep(){},refreshPermissionFocus(){}};
const store=new Map(), localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)};
const oldRead=before?make(fn('readAsks')+';return readAsks;',{
  exec:async()=>{calls++;return result??{code:0,stdout:openRows.map(a=>a[0]+'.json').join('\n')};},readTextFile:fakeRead,ASKS:()=>'/fixture',
  requestHash,permissionStatus,onScreen:()=>hidden,seenAt:new Map(),alerted:new Set(),put:(_k,v)=>{state=v;},alert:async()=>{alerts++;},release:trip
}):null;
if(before){
  const C=make(`return class {${method('workerAsks')}}`,{shared:()=>state,readTextFile:fakeRead,words,requestHash,permissionStatus,UNREAD_APPROVAL:'Unverified'});
  const closes=[];const v=Object.assign(new C(),{workerTasks:()=>new Map([['worker',task]]),shownAsks:new Map(),readingAsks:new Set(),answeredAsks:new Set(),secretCards:noSecrets,workerCards:cardHost,workerAskEnded:(a,how)=>closes.push({id:a.id,how}),askDir:'/fixture'});
  for(const [label,failure] of [['present',null],['nonzero',{code:1,stdout:''}],['same present',null]]){
    result=failure;const t=performance.now();await oldRead();v.workerAsks(cx);await flush();const cards=v.workerAsks(cx);console.log(`${label}: ${state.length} listed, ${cards.length} copied, ${closes.length} quiet ends; ${(performance.now()-t).toFixed(3)} ms`);
  }
  assert.equal(closes.length,1,'accepted behavior confuses failure with close');
} else {
  const native=await load('mods/chat/native-requests.js');
  const {requestIdentity,UNKNOWN_END,HANDOFF_END,TERMINAL_END,INBOX_REQUESTS}=native;
  const dependencies={...native,exec:async(bin,args)=>{
    calls++;assert.equal(bin,'python3');assert.equal(args[0],'-c');assert.equal(args[1],native.NATIVE_REQUEST_SAMPLE);assert.equal(args[2],'/fixture');
    return result??{code:0,stdout:JSON.stringify({complete:true,rows:openRows,ends:args.slice(3).map(id=>[id,endValues.get(id)??null]),handed})};
  },ASKS:()=>'/fixture',shared:k=>k===INBOX_REQUESTS?state:null,terminals:()=>[terminal],onScreen:()=>hidden,same:native.sameRequestValue,words,REASONS,permissionActivity,
    seenAt:new Map(),alerted:new Set(),put:(_k,v)=>{state=v;},alert:async()=>{alerts++;},release:trip};
  const read=make(fn('readAsks')+';return readAsks;',dependencies),lane=new RefreshLane('fixture');
  const items=make(fn('items')+';return items;',{...dependencies,forgetUnblocked(){},blockedSince:()=>0});
  const C=make(`return class {${['copiedAskScope','workerAsks','workerAskEnded','askDecisionCurrent','loadAskEnds'].map(method).join('\n')}}`,{
    ...dependencies,requestHash,words,readTextFile:fakeRead,askAt:id=>Number(id.split('.').at(-2))*1000+999,localStorage,approvalTitle:x=>x});
  const v=Object.assign(new C(),{addr:'feature-assistant',readEpoch:1,feature:'feature',assistant:()=> 'space',workerTasks:()=>new Map([['worker',currentTask]]),spaceTasks:[task],shownAsks:new Map(),readingAsks:new Set(),answeredAsks:new Set(),secretCards:noSecrets,workerCards:cardHost,askDir:'/fixture',afterNews:(_r,at)=>at,askEnds:[],decisionsReady:()=>true});
  const project=async()=>{v.workerAsks(cx);await flush();v.wasks=v.workerAsks(cx);return v.wasks;};
  const step=async(label)=>{const t=performance.now();await read(lane);const cards=await project();const enabled=cards.filter(a=>v.askDecisionCurrent(a,true)).length;console.log(`${label}: ${state.phase}; ${items().length} needs, ${cards.length} copied, ${enabled} current, ${v.askEnds.length} quiet ends; ${(performance.now()-t).toFixed(3)} ms`);return cards;};
  let cards=await step('present');assert.equal(cards.length,1);const card=cards[0],rev=state.revision;assert.ok(v.askDecisionCurrent(card,true));
  for(const failure of [{code:1,stdout:''},{code:0,stdout:'{"complete":false,"rows":[],"ends":[],"handed":[]}'},{code:0,stdout:'truncated'},{code:0,stdout:JSON.stringify({complete:true,rows:[[id,'{',null,null]],ends:[[id,null]],handed:[]})}]){
    result=failure;cards=await step('unavailable');assert.equal(cards[0],card);assert.equal(items().length,1);assert.equal(items()[0].stale,true);assert.equal(v.askDecisionCurrent(card,true),false);assert.equal(v.askEnds.length,0);
  }
  assert.equal(alerts,0);result=null;cards=await step('equal recovery');assert.equal(cards[0],card);assert.ok(v.askDecisionCurrent(card,true));assert.ok(state.revision>rev);const fresh=state.revision;
  await step('equal fresh');assert.equal(state.revision,fresh);
  const savedTerminal=terminal;terminal={...terminal,state:'unknown'};cards=await step('owner metadata unavailable');assert.equal(cards[0],card);assert.equal(v.askDecisionCurrent(card,true),false);assert.equal(v.askEnds.length,0);terminal=savedTerminal;await step('owner metadata recovered');
  hidden=true;cards=await step('terminal shown');assert.equal(cards.length,0);assert.equal(v.askEnds.length,0);assert.equal(v.shownAsks.get(id),card);
  hidden=false;cards=await step('chat shown');assert.equal(cards[0],card);
  // A close time is now, not the ten-minute-old request's creation time.
  terminal={...terminal,status:"working"};set([]);cards=await step('verified close');assert.equal(cards.length,0);assert.equal(v.askEnds.length,1);assert.equal(v.askEnds[0].how,UNKNOWN_END);
  const first=v.askEnds[0];assert.ok(Date.now()-first.endedAt<5000);assert.ok(first.endedAt-first.at>120000);
  await step('verified empty again');assert.equal(v.askEnds[0],first);
  set([],new Map([[id,'Answered in the terminal']]));await step('late matching end');assert.equal(v.askEnds.length,1);assert.equal(v.askEnds[0].how,'Answered in the terminal');assert.equal(v.askEnds[0].at,first.at);assert.equal(v.askEnds[0].endedAt,first.endedAt);
  const repaired=v.askEnds[0];await step('late receipt again');assert.equal(v.askEnds[0],repaired);
  assert.equal(alerts,0);
  // An old request ID cannot be donated to a replacement owner, even when
  // the task happens to have the same display reference.
  terminal={...terminal,status:"blocked"};set([[id,JSON.stringify(req),receipt('person'),null]]);cards=await step('closed identity reappears');assert.equal(cards.length,0);assert.equal(state.phase,'stale');
  const nextId=id.replace(/123$/,'124');set([[nextId,JSON.stringify(req),receipt('person'),null]]);await step('distinct request for replacement check');
  terminal={...terminal,created_ms:99,pid:99};currentTask={...task,key:'replacement#1',feature:'other'};terminal.labels={'herdr.task':currentTask.key,'herdr.task.space':currentTask.space,'herdr.feature':currentTask.feature};v.spaceTasks=[currentTask];
  cards=await step('replacement terminal/task/Feature');assert.equal(cards.length,0);assert.equal(state.rows[0].unverified,true);assert.equal(state.rows[0].conflicted,true);assert.equal(v.askEnds.length,1);
  const oldRow={id:'loss.123.456',terminal:'loss',requestHash:hash,owner:{address:'loss',created:1},unverified:true,conflicted:false};
  const closedLoss=native.projectNativeRequests({rows:[],ends:new Map(),handed:new Map()},{rows:[oldRow],closed:[]},new Map(),()=>false,()=>'',Date.now());
  assert.equal(closedLoss.closed.length,1);assert.equal(closedLoss.closed[0].how,UNKNOWN_END);
  const conflicting=native.projectNativeRequests({rows:[],ends:new Map(),handed:new Map()},{rows:[{...oldRow,conflicted:true}],closed:[]},new Map(),()=>false,()=>'',Date.now());assert.equal(conflicting.closed.length,0);
  // An isolated read after disposal cannot publish or re-enable a card.
  lane.dispose();const retired=state;await read(lane,true);assert.equal(state,retired);
  // Maintenance hand-back's existing exclusive response must succeed before
  // an informational end is recorded; refresh above never called it.
  let writes=[],reject=true;
  const release=make(fn('release')+';return release;',{ASKS:()=>'/fixture',TERMINAL_END,writeTextFile:async(path,text,expected)=>{
    writes.push([path,text,expected]);if(reject)throw Error('synthetic conflict');}});
  await release(id);assert.equal(writes.length,1);reject=false;writes=[];await release(id);
  assert.equal(writes.length,2);assert.equal(writes[0][1],'');assert.equal(writes[1][1],TERMINAL_END+'\n');assert.ok(writes.every(w=>w[2]===null));
  // Real scratch collector: liveness only probes this test process. No real
  // hook, command under review, policy or answer writer is started.
  const scratch=mkdtempSync(join(tmpdir(),'native-request-sample-')), sid=`fixture.123.${process.pid}`;
  try{
    for(const d of ['req','ans','end'])mkdirSync(join(scratch,d));
    const run=(ended=[])=>{const r=spawnSync('python3',['-c',native.NATIVE_REQUEST_SAMPLE,scratch,...ended],{encoding:'utf8'});return {code:r.status,stdout:r.stdout};};
    writeFileSync(join(scratch,'req',sid+'.json'),JSON.stringify(req));writeFileSync(join(scratch,'req',sid+'.status'),receipt('person'));
    assert.equal(native.parseNativeRequests(run(),[]).rows.length,1);
    rmSync(join(scratch,'req',sid+'.status'));mkdirSync(join(scratch,'req',sid+'.status'));
    assert.notEqual(run().code,0);rmSync(join(scratch,'req',sid+'.status'),{recursive:true});
    writeFileSync(join(scratch,'ans',sid+'.json'),''); // synthetic inert handoff observation
    const hand=native.parseNativeRequests(run([sid]),[sid]);assert.equal(hand.rows.length,0);assert.equal(hand.handed.get(sid),hash);
    const old={id:sid,terminal:'fixture',requestHash:hash,owner:{address:'fixture'}};
    assert.equal(native.projectNativeRequests(hand,{rows:[old],closed:[]},new Map(),()=>false,()=>'',Date.now()).closed[0].how,HANDOFF_END);
    const closed=native.projectNativeRequests(hand,{rows:[old],closed:[]},new Map(),()=>false,()=>'',Date.now());
    const late={rows:[],ends:new Map([[sid,TERMINAL_END]]),handed:new Map()};
    assert.equal(native.projectNativeRequests(late,closed,new Map(),()=>false,()=>'',Date.now()).closed[0].how,TERMINAL_END);
    rmSync(join(scratch,'ans'),{recursive:true});assert.notEqual(run().code,0);
    mkdirSync(join(scratch,'ans'));rmSync(join(scratch,'req'),{recursive:true});assert.notEqual(run().code,0);
    console.log('Scratch collector: complete, unreadable sidecar, empty-answer handoff, unavailable ans/req verified.');
  }finally{rmSync(scratch,{recursive:true,force:true});}
  console.log(`Tripwires: ${calls} read-only transports, ${alerts} alerts; no action, policy, live request, or replay.`);
}
