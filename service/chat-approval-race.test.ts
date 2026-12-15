import {expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {permissionStatus,permissionActivity,requestHash,words} from '../core/asks.js';
import * as nativeRequests from '../mods/chat/native-requests.js';
import {RefreshLane} from '../core/pane-refresh.js';
import {terminalStamp} from '../core/remote-session.js';
import {permissionTaskKey} from '../mods/chat/permission-interaction.js';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const source=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
const constants=source.match(/const UNREAD_APPROVAL = [^\n]+\nconst approvalTitle = [^\n]+/)?.[0]??`const UNREAD_APPROVAL='Approval request details unavailable';const approvalTitle=title=>title;`;
function method(name:string){const at=source.indexOf(`  ${name}(`),a=at<0?source.indexOf(`  async ${name}(`):at;if(a<0)throw Error('Missing method '+name);return source.slice(a,source.indexOf('\n  }',a)+4);}
const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},id='fixture.123.456';
const snapshot=(rows:any[]=[],ends:any[]=[])=>({code:0,stdout:JSON.stringify({complete:true,rows,ends})});
const row=(value:any=req,status:any=null,advice:any=null)=>[id,typeof value==='string'?value:JSON.stringify(value),status&&JSON.stringify(status),advice&&JSON.stringify(advice)];
function fixture(){
 let response:any=snapshot([row()]),attempts=0,alerts=0,notifications=0,done:Promise<any>|undefined,deliveries=0,lookups=0,linkId='owner',switchOnLookup=0;
 const outcomes:any[]=[], terminal={address:'fixture',state:'live',created_ms:1,pid:2,foreground:{pid:3,name:'claude'},status:{app:'claude'},labels:{}};
 const dependencies={...nativeRequests,RefreshLane,words,permissionStatus,permissionActivity,requestHash,terminalStamp,permissionTaskKey,ASK_SNAPSHOT:'synthetic only',REMOTE_LIST:'synthetic only',remoteConnection:async()=>({machine:'peer',id:linkId,session:'fixture'}),
  exec:async()=>typeof response==='function'?response():response,
  hc:async()=>{if(++lookups===switchOnLookup)linkId='replacement';return{code:0,stdout:JSON.stringify(terminal)}},
  startNativePermission:(_a:any,_m:any,_action:any,_cx:any,run:any)=>{attempts++;done=run().catch(()=>{});return true;},
  answerAsk:async()=>{deliveries++;throw Error('already claimed');}};
 const C=new Function(...Object.keys(dependencies),`${constants}; return class {${['readAsks','readRequests','askScope','requestSample','decisionsReady','askDecisionCurrent','verifyAskDecision','startVerifiedPermission','submitPermission'].map(method).join('\n')}}`)(...Object.values(dependencies));
 const v:any=Object.assign(new C(),{addr:'fixture',readEpoch:1,askDir:'/synthetic',phase:'ready',t:terminal,
   chatRead:new RefreshLane('log'),asks:[],cards:{keep(){}},askEnded:(a:any,how:string)=>outcomes.push([a.id,how]),askEnds:[],loadAskEnds(){},
   updateAskEnd(){},askAlert(){alerts++;}});
 const cx={notify(){notifications++;}};
 return {v,cx,terminal,outcomes,read:async()=>{await v.chatRead.request(async()=>({ok:true,data:{},contentKey:1}),()=>{});await v.readAsks(cx);},
   set:(r:any)=>{response=r;},switchAt:(n:number)=>{switchOnLookup=n;},get attempts(){return attempts},get alerts(){return alerts},get notifications(){return notifications},get deliveries(){return deliveries},finished:()=>done};
}
test('an approval removed during Auto-review handoff never creates an unreadable request card',async()=>{
 const h=fixture();h.set(snapshot());await h.read();expect(h.v.asks).toEqual([]);expect(h.alerts).toBe(0);expect(h.outcomes).toEqual([]);
});
test('malformed approval details are neutral, unavailable and cannot erase a verified card',async()=>{
 const h=fixture();await h.read();const cards=h.v.asks,lease=h.v.askRead.authority();
 h.set(snapshot([row('{bad json')],[[id,null]]));await h.read();
 expect(h.v.askRead.phase).toBe('stale');expect(h.v.askRead.error).toBe('Approval request details unavailable');
 expect(h.v.asks).toBe(cards);expect(h.v.askDecisionCurrent(cards[0],false)).toBe(false);
 h.set(snapshot([row()],[[id,null]]));await h.read();
 expect(h.v.askRead.phase).toBe('ready');expect(h.v.asks).toBe(cards);expect(h.v.askRead.permits(lease)).toBe(false);
});
test('closing a request during its Advice read cannot leave a live native card',async()=>{
 const h=fixture();await h.read();
 h.set(snapshot([],[[id,'Sent to Codex Auto-review']]));await h.read();
 expect(h.v.asks).toEqual([]);expect(h.outcomes).toEqual([[id,'Sent to Codex Auto-review']]);
});
test('a late local permission read cannot publish into a replaced conversation on the same terminal',async()=>{
 const h=fixture();h.set(()=>{h.v.readEpoch++;return snapshot([row()]);});
 await h.read();expect(h.v.asks).toEqual([]);
});
test('a readable approval retains its actual command title',async()=>{
 const h=fixture();h.set(snapshot([row({tool_name:'Bash',tool_input:{command:'git status'}})]));await h.read();
 expect(h.v.asks[0].words.title).toContain('git status');
});
test('real scratch request collector distinguishes complete, absent and incomplete snapshots without decisions',()=>{
 const sourceScript=source.slice(source.indexOf('const ASK_SNAPSHOT ='),source.indexOf('const REMOTE_LIST ='));
 const script=new Function(sourceScript+'return ASK_SNAPSHOT;')();
 const dir=mkdtempSync(join(tmpdir(),'chat-requests-')),hook='fixture.123.'+process.pid;
 try{
  for(const name of ['req','ans','end'])mkdirSync(join(dir,name));
  const run=()=>Bun.spawnSync(['python3','-c',script,dir,'fixture','',hook]);
  const initial=run();expect(initial.exitCode).toBe(0);expect(JSON.parse(initial.stdout.toString())).toEqual({complete:true,rows:[],ends:[[hook,null]]});
  writeFileSync(join(dir,'req',hook+'.json'),JSON.stringify(req));
  writeFileSync(join(dir,'req',hook+'.status'),JSON.stringify({version:1,request_hash:requestHash(req),state:'person'}));
  const sample=run();expect(sample.exitCode).toBe(0);expect(JSON.parse(sample.stdout.toString()).rows[0][0]).toBe(hook);
  // A status that cannot be read is not an absent optional receipt.
  rmSync(join(dir,'req',hook+'.status'));mkdirSync(join(dir,'req',hook+'.status'));
  expect(run().exitCode).not.toBe(0);
  rmSync(join(dir,'req',hook+'.status'),{recursive:true});writeFileSync(join(dir,'ans',hook+'.json'),'');
  writeFileSync(join(dir,'end',hook),'Closed in Terminal');const closed=run();
  expect(JSON.parse(closed.stdout.toString())).toEqual({complete:true,rows:[],ends:[[hook,'Closed in Terminal']]});
  rmSync(join(dir,'req'),{recursive:true});expect(run().exitCode).not.toBe(0);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
function workerFixture(read:()=>Promise<string|null>=async()=>JSON.stringify(req)) {
 const task={id:1,key:'repo#1',ref:'TASK-1',folder:'/fixture',space:'space',feature:'feature',title:'Task',live:[{address:'worker'}]};
 const terminal={address:'worker',state:'live',created_ms:1,pid:2,labels:{'herdr.task':task.key,'herdr.task.space':task.space,'herdr.feature':task.feature}};
 const id='worker.123.456',hash=requestHash(req),owner=nativeRequests.requestOwner(terminal);
 let state:any={phase:'ready',revision:1,rows:[{id,terminal:'worker',requestHash:hash,owner,receiptKey:'receipt',approval:{state:'assistant',text:'Waiting for Feature Assistant review',attention:false}}],closed:[]};
 let pending=Promise.resolve(),ends:any[]=[];
 const deps={...nativeRequests,shared:()=>state,terminals:()=>[terminal],requestHash,words,readTextFile:read,askAt:()=>123000};
 const C=new Function(...Object.keys(deps),`return class {${['copiedAskScope','workerTasks','workerAsks'].map(method).join('\n')}}`)(...Object.values(deps));
 const v:any=Object.assign(new C(),{addr:'assistant',readEpoch:1,feature:'feature',assistant:()=> 'space',spaceTasks:[task],answeredAsks:new Set(),shownAsks:new Map(),readingAsks:new Set(),workerCards:{keep(){}},secretCards:{items:()=>[]},askDir:'/synthetic',loadAskEnds(){},askEnds:ends,workerAskEnded(a:any,how:string,at:number){ends.push({a,how,at});}});
 const cx={notify(){},timer:{after:(_n:number,fn:any)=>fn({...cx,spawn:(f:any)=>{pending=f(cx)}})}};
 return {v,task,terminal,id,hash,get state(){return state;},set state(value){state=value;},ends,project:()=>v.workerAsks(cx),done:()=>pending};
}
test('worker approval reads also ignore a request removed after the inbox listed it',async()=>{
 const h=workerFixture(async()=>null);h.project();await h.done();expect(h.v.shownAsks.size).toBe(0);expect(h.v.readingAsks.size).toBe(0);expect(h.ends).toEqual([]);
});
test('old persisted fallback titles become neutral without dropping approval outcomes',()=>{
 const C=new Function('localStorage',`${constants};return class {${method('loadAskEnds')}}`)({getItem:()=>JSON.stringify([{id:'old',title:"Claude asks for something the chat can't read",how:'Sent to Codex Auto-review'},{id:'real',title:'Run: git status',how:'Allowed'}])});
 const v:any=new C();v.addr='t1';v.loadAskEnds();expect(v.askEnds[0]).toMatchObject({title:'Approval request details unavailable',how:'Sent to Codex Auto-review'});expect(v.askEnds[1].title).toBe('Run: git status');
});

test('a visible native card refreshes status without re-alerting while the Assistant reviews',async()=>{
 const h=fixture();let metadata:any={version:1,request_hash:requestHash(req),state:'checking',expires:Date.now()/1000+15};
 h.set(snapshot([row(req,metadata)]));await h.read();expect(h.v.asks[0].approval.state).toBe('checking');expect(h.alerts).toBe(0);
 metadata={...metadata,state:'assistant',reviewer:'feature',delivery:'sent',expires:Date.now()/1000+300};h.set(snapshot([row(req,metadata)],[[id,null]]));await h.read();
 expect(h.v.asks[0].approval.text).toBe('Waiting for Feature Assistant review');expect(h.alerts).toBe(0);
 metadata={...metadata,state:'person',reason:'assistant-asked',review_reason:'The destination needs your choice.'};
 h.set(snapshot([row(req,metadata)],[[id,null]]));await h.read();
 expect(h.v.asks[0].approval.attention).toBe(true);expect(h.v.asks[0].approval.detail).toContain(metadata.review_reason);expect(h.alerts).toBe(1);
 const changes=h.notifications;await h.read();expect(h.notifications).toBe(changes);
 h.set(snapshot([],[[id,null]]));await h.read();expect(h.v.asks).toEqual([]);
});

test('a worker card in its Feature Assistant chat refreshes from the inbox status',async()=>{
 const h=workerFixture();h.project();await h.done();expect(h.project()[0].approval.state).toBe('assistant');
 h.state={...h.state,revision:2,rows:[{...h.state.rows[0],approval:{state:'person',text:'Waiting for your decision',attention:true}}]};
 expect(h.project()[0].approval.state).toBe('person');
});

test('a hidden child permission reaches only its space and Feature owner and closes once',async()=>{
 const h=workerFixture();
 for (const [space,feature] of [['other-space','feature'],['space','sibling-feature'],['space',null]]) {
  h.v.assistant=()=>space;h.v.feature=feature;
  expect(h.project()).toEqual([]);await h.done();expect(h.v.shownAsks.size).toBe(0);
 }
 h.v.assistant=()=> 'space';h.v.feature='feature';
 h.project();await h.done();
 const copied=h.project()[0];
 expect(copied).toMatchObject({id:h.id,terminal:'worker',requestHash:h.hash});
 h.state={...h.state,revision:2,rows:[],closed:[{...h.state.rows[0],how:'Denied',endedAt:123999}]};
 expect(h.project()).toEqual([]);expect(h.project()).toEqual([]);
 expect(h.ends).toEqual([{a:copied,how:'Denied',at:123999}]);
 h.v.assistant=()=> 'other-space';expect(h.project()).toEqual([]);
});

test('a late native transport error cannot invent an outcome; the reader reports the handoff',async()=>{
 const h=fixture();await h.read();const ask=h.v.asks[0];
 h.v.submitPermission(ask,'allow','Allowed in the chat',h.cx,false);await h.finished();
 expect(h.deliveries).toBe(1);expect(h.v.asks).toEqual([ask]);expect(h.outcomes).toEqual([]);
 h.set(snapshot([],[[id,'Sent to Codex Auto-review · final result not reported']]));await h.read();
 expect(h.outcomes).toEqual([[id,'Sent to Codex Auto-review · final result not reported']]);expect(h.v.asks).toEqual([]);
});
test('current render binding is not dispatch authority: exact changed receipt and stale recovery refuse old decisions',async()=>{
 const h=fixture();await h.read();const ask=h.v.asks[0],revision=h.v.decisionRevision;
 const altered={version:1,request_hash:requestHash(req),state:'person'};
 h.set(snapshot([row(req,altered)]));
 h.v.submitPermission(ask,'allow','Allowed in the chat',h.cx,false);await h.finished();expect(h.deliveries).toBe(0);
 h.set({code:1,stdout:''});await h.read();
 expect(h.v.submitPermission(ask,'allow','Allowed in the chat',h.cx,false)).toBe(false);
 h.set(snapshot([row()],[[id,null]]));await h.read();expect(h.v.asks[0]).toBe(ask);
 await expect(h.v.verifyAskDecision(ask,false,revision,JSON.stringify(ask.approval),ask.requestHash)).rejects.toThrow('not verified');
 expect(h.deliveries).toBe(0);
});
test('native progress writes before scheduling and uses the still-valid spawned context for completion',async()=>{
 const module=readFileSync(new URL('../lib/permission-progress.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').replace(/^export /gm,'');
 const p=await import('../core/permission-presentation.js');let sharedState:any,active=true,sends=0,notifies=0;
 const adapter=new Function('shared','setShared','requestHash',...Object.keys(p),module+'\nreturn {startNativePermission,nativePermission};')(()=>sharedState,(_k:string,v:any)=>{sharedState=v;},requestHash,...Object.values(p));
 const ask={id:'fixture.1.1',req:{tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},approval:{state:'person',text:'Waiting for your decision'}};
 const jobs:Promise<any>[]=[];
 const cx={notify(){if(!active)throw Error('expired click context');notifies++;},spawn(fn:any){jobs.push(Promise.resolve().then(()=>fn({notify(){notifies++;}})));}};
 expect(adapter.startNativePermission(ask,null,'deny',cx,async()=>{sends++;await Promise.resolve();return 'delivered';})).toBe(true);
 expect(adapter.nativePermission(ask,null).decision.phase).toBe('sending');expect(sends).toBe(0);
 expect(adapter.startNativePermission({...ask},null,'allow',cx,()=>{throw Error('duplicate');})).toBe(false);
 active=false;await Promise.all(jobs);expect(sends).toBe(1);expect(notifies).toBe(2);
 expect(adapter.nativePermission(ask,null).decision.phase).toBe('delivered');
});

test('remote permission observation cannot authorize dispatch across a relink during the final owner check',async()=>{
 const h=fixture();Object.assign(h.v,{machine:'peer',addr:'peer/fixture',readLink:{machine:'peer',id:'owner',session:'fixture'}});
 h.terminal.address='peer/fixture';await h.read();const ask=h.v.asks[0];
 const revision=h.v.decisionRevision;
 h.switchAt(2); // after exact hook and receipt sample, final owner lookup
 await expect(h.v.verifyAskDecision(ask,false,revision,JSON.stringify(ask.approval),ask.requestHash)).rejects.toThrow('not verified');
 expect(h.deliveries).toBe(0);expect(h.attempts).toBe(0);
});

test('native cancellation receipt schedules one exact fresh read after an older probe',async()=>{
 const source=readFileSync(new URL('../lib/permission-progress.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').replace(/^export /gm,'');
 const p=await import('../core/permission-presentation.js');let value:any,reads=0,calls=0,releaseRead:Function=()=>{},releaseSend:Function=()=>{};
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},id='fixture.1.2',hash=requestHash(req),target='a'.repeat(32);
 const advice={version:1,request_hash:hash,source:'worker',request_id:id,attempt:target,state:'pending'};
 const body=(state:string)=>({code:0,stdout:`req\t${JSON.stringify(req)}\nstatus\t${JSON.stringify({version:1,request_hash:hash,state:'person',reason:'manual'})}\nadvice\t${JSON.stringify({...advice,state})}\n`});
 const exec=(_bin:string,_args:string[])=>{reads++;return reads===1?new Promise(resolve=>releaseRead=()=>resolve(body('pending'))):Promise.resolve(body('cancelled'));};
 const adapter=new Function('shared','setShared','requestHash','exec',...Object.keys(p),source+'\nreturn {startNativePermission,nativePermission,pollNativePermission};')(()=>value,(_k:string,v:any)=>{value=v;},requestHash,exec,...Object.values(p));
 const ask={id,req,requestHash:hash,approval:{state:'person',advice:{source:'worker',attempt:target,state:'pending'}}};
 const jobs:Promise<any>[]=[];const cx={notify(){},spawn(fn:Function){const job=Promise.resolve().then(()=>fn(cx));jobs.push(job);return job;}};
 const run=async()=>{calls++;await new Promise(resolve=>releaseSend=resolve);return 'delivered';};
 expect(adapter.startNativePermission(ask,null,'cancel-advice',cx,run,'/synthetic')).toBe(true);
 adapter.pollNativePermission(ask,null,'/synthetic',cx);await Promise.resolve();expect(reads).toBe(1);expect(calls).toBe(1);
 releaseSend();await jobs[0];expect(reads).toBe(1);expect(adapter.nativePermission(ask,null).cancel.phase).toBe('delivered');
 releaseRead();await jobs[1];await jobs[2];expect(reads).toBe(2);expect(adapter.nativePermission(ask,null).cancel.phase).toBe('confirmed');
 expect(calls).toBe(1);
});

test('native cancel verification refuses a changed stage before dispatch and permits a fresh explicit click',async()=>{
 const h=fixture(),hash=requestHash(req),status={version:1,request_hash:hash,state:'person',reason:'manual'},advice={version:1,request_hash:hash,source:'worker',request_id:id,attempt:'a'.repeat(32),state:'processing',stage:'queued'};
 h.set(snapshot([row(req,status,advice)]));await h.read();const old=h.v.asks[0];
 const starting={...advice,stage:'starting'};h.set(snapshot([row(req,status,starting)]));let calls=0;
 const run=async()=>{calls++;return 'delivered';};
 expect(h.v.startVerifiedPermission(old,null,'cancel-advice',h.cx,run)).toBe(true);
 expect(await h.finished()).toBe('not-sent');expect(calls).toBe(0);
 h.set(snapshot([row(req,status,starting)],[[id,null]]));await h.read();
 h.set(snapshot([row(req,status,starting)]));expect(h.v.startVerifiedPermission(h.v.asks[0],null,'cancel-advice',h.cx,run)).toBe(true);
 expect(await h.finished()).toBe('delivered');expect(calls).toBe(1);
});
