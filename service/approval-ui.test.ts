import { beforeEach, expect, mock, test } from 'bun:test';
import { fakeHerdr } from './fake-herdr';
import { fakeGpuiBase, fakeGpuiKit, element, built, byId, handler } from './fake-gpui';
const state=new Map();let writes:any[]=[],notices:any[]=[],approvalResult:any={rows:[]},commands:any[]=[];
mock.module('herdr',()=>fakeHerdr({theme:()=>new Proxy({},{get:()=> '#111111'}),settings:()=>({}),shared:(k:string)=>state.get(k),setShared:(k:string,v:any)=>state.set(k,v),props:()=>({}),appHome:()=>'/test-app',openOverlay:(p:any)=>{commands.push(['overlay',p]);return 'fixture-overlay';},notify:(n:any)=>notices.push(n),exec:async(...args:any[])=>{commands.push(args);return{code:0,stdout:JSON.stringify(approvalResult),stderr:''}}}));
mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase());
const { approvalsInit, approvalsSection, approvalsFlush }=await import('../mods/shepherdr-settings/approval-section.js');
const { APPROVAL_MODES }=await import('../lib/approval.js');
const { rememberedControls }=await import('../mods/chat/approval-cards.js');
const { AskCards }=await import('../mods/chat/cards.js');
const { words, permissionStatus, requestHash }=await import('../core/asks.js');
const { strip }=await import('../mods/chat/strips.js');
const startPermission=(_ask:any,_action:string,cx:any,run:any)=>cx.spawn(run);
const { default: Approvals }=await import('../mods/workspace-approvals/main.js');
beforeEach(()=>{state.clear();writes=[];notices=[];commands=[];approvalResult={rows:[]};built.length=0;});
test('Agents exposes a manual default plus role overrides without changing settings on render',()=>{
 const cx:any={timer:{after(){}}};const view:any={scope:null,chain(_section:string,key:string){return[{value:key==='mode'?'manual':key==='policy'?'':undefined}]},scoped(){return{}},set(...args:any[]){writes.push(args)},row(_t:any,title:string,_about:any,control:any,_scope:any,below:any){return element().child(title).when(Boolean(control),(e:any)=>e.child(control)).when(Boolean(below),(e:any)=>e.child(below))}};
 approvalsInit(view,cx);approvalsSection(view,{dim:'#111'},cx);expect(writes).toEqual([]);
 expect(APPROVAL_MODES.find(([id])=>id==='assistant')).toEqual(['assistant','Independent review']);
 expect(byId('approval-mode-mode-manual')).toBeDefined();expect(byId('approval-mode-worker-inherit')).toBeDefined();
 handler(byId('approval-mode-worker-assistant'),'on_click')!({}, {stop_propagation(){},notify(){}});
 expect(writes[0].slice(0,3)).toEqual(['approvals','worker','assistant']);
});
test('remembered execution grants are absent for plans/questions and bind the requesting terminal',()=>{
 const host={terminal:()=> 'requester'};
 expect(rememberedControls({id:'id',words:{kind:'plan'}},host)).toEqual([]);
 expect(rememberedControls({id:'id',words:{kind:'questions'}},host)).toEqual([]);
 const controls=rememberedControls({id:'id',words:{kind:'permission'},req:{tool_input:{command:'git status'}}},host);
 expect(controls.map((x:any)=>x.label)).toEqual(['Allow for this task','Create rule…','Delegate decision']);
 const remote=rememberedControls({id:'id',machine:'remote',words:{kind:'permission'}},host);expect(remote.every((x:any)=>x.disabled)).toBe(true);
 const named=rememberedControls({id:'id',words:{kind:'permission'},req:{tool_name:'mcp__openmemory__openmemory_store_project',tool_input:{content:'test'}}},host);
 expect(named.find((c:any)=>c.label==='Create rule…')?.disabled).toBe(false);
});
test('Delegate decision button delegates the original request through the explicit helper route',async()=>{
 const ask={id:'worker.123.4',terminal:'worker',words:{kind:'permission'},req:{tool_name:'Bash',tool_input:{command:'git status | wc -l'}}};
 const review=rememberedControls(ask,{terminal:()=> 'assistant',startPermission}).find((c:any)=>c.label==='Delegate decision')!;
 approvalResult={action:'wait',reason:'Requesting independent review.'};
 await review.fn({spawn:async(fn:any)=>fn({notify(){}})});
 expect(commands).toHaveLength(1);
 expect(commands[0].slice(0,2)).toEqual(['python3',['/test-app/mods/chat/approval-policy.py','review','--request','/test-app/data/chat-asks/req/worker.123.4.json','--terminal','worker','--hash',requestHash(ask.req)]]);
 const req=ask.req,approval=permissionStatus(req,{version:1,request_hash:requestHash(req),state:'person',reason:'assistant-asked',review_reason:'The script destination is unknown. Please choose.'})!;
 const cards=new AskCards({reply(){}},{}),strips:any[]=cards.strips({...ask,approval});
 expect(strips.find((s:any)=>s.key==='status-detail')?.text).toBe(approval.detail);
 expect(strips.find((s:any)=>s.key==='actions').ctls.map((c:any)=>c.label)).toEqual(['Allow once','Deny','Advice']);
});

test('native permission strips keep visible status, distinct icons and manual keyboard actions',()=>{
 const replies:any[]=[],req={tool_name:'Bash',tool_input:{command:'git status'}},ask:any={id:'card',req,words:words(req)};
 const cards=new AskCards({reply:(_a:any,text:string)=>replies.push(text)},{});
 for(const state of ['checking','assistant','person']){
  ask.approval=permissionStatus(req,{version:1,request_hash:requestHash(req),state,reason:'no-rule',reviewer:'feature',delivery:'sent',expires:Date.now()/1000+15});
  const strips:any[]=cards.strips(ask),status=strips.find((s:any)=>s.kind==='status');expect(status.text).toBe(ask.approval.text);expect(strips[0].neutral).toBe(true);
  built.length=0;strip({muted:'#888'},status,false,false);
  expect(built.some((e:any)=>e.calls.some(([n,a]:any)=>n==='text_color'&&a[0]===(state==='person'?'#f5b544':'#888')))).toBe(true);
  if(state==='checking')expect(strips.flatMap((s:any)=>[...(s.links??[]),...(s.ctls??[])])).toEqual([]);
  else if(state==='assistant'){expect(strips.flatMap((s:any)=>s.ctls??[]).map(c=>c.label)).toEqual(['Decide myself']);strips.find(s=>s.key==='review-intervene').ctls[0].fn();}
  else expect(strips.find((s:any)=>s.key==='actions').ctls.map((c:any)=>c.label)).toEqual(['Allow once','Deny','Advice']);
 }
 cards.key(ask,{key:'escape'},{stop_propagation(){},notify(){}});expect(JSON.parse(replies[0]).hookSpecificOutput.decision.behavior).toBe('deny');
 const plan={id:'plan',req:{tool_name:'ExitPlanMode'},words:{kind:'plan',title:'Plan',detail:''}};
 expect(cards.strips(plan).some((s:any)=>s.kind==='status')).toBe(false);
 for(const tool_name of ['EnterPlanMode','request_user_input','request_user_input_async']){
  const req={tool_name,tool_input:{}};
  expect(cards.strips({id:'product-choice',req,words:words(req)}).flatMap((s:any)=>s.ctls??[]).some((c:any)=>c.label==='Advice')).toBe(false);
 }
});
test('native cards show partial coverage and unresolved deny reasons with ordinary decisions available',()=>{
 const req={tool_name:'Bash',tool_input:{command:'tail "$FILE"'}},cards=new AskCards({reply(){}},{});
 for(const reason of ['rule-partial','deny-uncertain']){
  const approval=permissionStatus(req,{version:1,request_hash:requestHash(req),state:'person',reason});
  const strips:any[]=cards.strips({id:'fixture',req,words:words(req),approval});
  expect(strips.find(s=>s.key==='status-detail').text).toContain(reason==='rule-partial'?'future matches':'may match a saved deny');
  expect(strips.find(s=>s.key==='actions').ctls.filter((c:any)=>['Allow once','Deny'].includes(c.label)).every((c:any)=>!c.disabled)).toBe(true);
 }
});
test('Advice binds the original hash and keeps Allow Deny and Delegate decision available while pending',async()=>{
 const req={session_id:'original',tool_name:'Bash',tool_input:{command:'cp report /tmp/report'}},id='worker.123.4',hash=requestHash(req),replies:any[]=[];
 const metadata={version:1,request_hash:hash,state:'person',reason:'assistant-asked',review_reason:'This writes outside the project.'};
 const advice={version:1,request_hash:hash,state:'pending',owner:'owner',owner_type:'feature',expires:Date.now()/1000+600};
 const cards=new AskCards({terminal:()=> 'worker',startPermission,reply:(_a:any,text:string)=>replies.push(text)},{});
 const ask:any={id,req,words:words(req),approval:permissionStatus(req,metadata)};
 const initial:any[]=cards.strips(ask),controls=initial.find((s:any)=>s.key==='actions').ctls;
 await controls.find((c:any)=>c.label==='Advice').fn({spawn:async(fn:any)=>fn({notify(){}})});
 expect(commands[0][1]).toEqual(['/test-app/mods/chat/approval-policy.py','advice','--request',`/test-app/data/chat-asks/req/${id}.json`,'--terminal','worker','--hash',hash]);
 ask.approval=permissionStatus(req,metadata,advice);
 const pending:any[]=cards.strips(ask),actions=pending.find(s=>s.key==='actions').ctls;
 expect(actions.find((c:any)=>c.label==='Advice').disabled).toBe(true);
 expect(actions.filter((c:any)=>['Allow once','Deny'].includes(c.label)).every((c:any)=>!c.disabled)).toBe(true);
 expect(pending.find(s=>s.key==='review-action').ctls[0].label).toBe('Delegate decision');
 expect(pending.find(s=>s.key==='status-detail').text).toContain(metadata.review_reason);
 actions.find((c:any)=>c.label==='Deny').fn({});expect(JSON.parse(replies[0]).hookSpecificOutput.decision.behavior).toBe('deny');
 expect(pending.find(s=>s.key==='advice-note').text).toContain('still waiting');
 ask.approval=permissionStatus(req,metadata,{...advice,state:'ready',summary:'Copies the file.',detail:'The destination may already exist.'});
 const ready:any[]=cards.strips(ask);expect(ready.find((s:any)=>s.key==='status-detail').text).toContain(metadata.review_reason);
});
test('independent queued and running activity stays compact; manual reveal is local and fallback exposes full controls',()=>{
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},id='fixture.1',expires=Date.now()/1000+120;
 const base={version:1,request_hash:requestHash(req),reviewer:'independent',expires};
 const inert=()=>{throw Error('fixture must not send');};
 const cards=new AskCards({terminal:()=> 'worker',reply:inert,startPermission:inert},{});
 const ask:any={id,req,words:words(req),approval:permissionStatus(req,{...base,state:'processing',delivery:'not-sent'})};
 const compact:any[]=cards.strips(ask);expect(compact.find(s=>s.key==='status').text).toContain('Preparing independent review');
 expect(compact.flatMap(s=>s.ctls??[]).map(c=>c.label)).toEqual(['Decide myself']);
 compact.find(s=>s.key==='review-intervene').ctls[0].fn();
 const expanded:any[]=cards.strips(ask);expect(expanded.find(s=>s.key==='delegation-note').text).toContain('first valid decision wins');
 expect(expanded.find(s=>s.key==='review-action').ctls[0].disabled).toBe(true);
 expect(expanded.find(s=>s.key==='actions').ctls.filter((c:any)=>['Allow once','Deny','Advice'].includes(c.label)).every((c:any)=>!c.disabled)).toBe(true);
 ask.approval=permissionStatus(req,{...base,state:'assistant',delivery:'sent'});
 const running:any[]=cards.strips(ask);expect(running.find(s=>s.key==='status-detail').text).toContain('start confirmed');
 running[0].links.find((c:any)=>c.label==='Hide controls').fn();
 const hidden:any[]=cards.strips(ask);expect(hidden.find(s=>s.key==='status').text).toBe('Waiting for independent review');
 expect(hidden.flatMap(s=>s.ctls??[]).map(c=>c.label)).toEqual(['Decide myself']);
 for(const [reason,detail] of [['assistant-asked','Independent reviewer asks you'],['review-invalid-result','could not be verified'],['review-expired','Independent review expired']]){
  ask.approval=permissionStatus(req,{...base,state:'person',reason,review_reason:'The target is unknown.'});
  const fallback:any[]=cards.strips(ask);expect(fallback.find(s=>s.key==='status-detail').text).toContain(detail);
  expect(fallback.find(s=>s.key==='review-action').ctls[0].disabled).toBe(false);
  expect(fallback.find(s=>s.key==='actions').ctls.filter((c:any)=>['Allow once','Deny','Advice'].includes(c.label)).every((c:any)=>!c.disabled)).toBe(true);
 }
});

test('native cards visibly distinguish Advice not sent from review waiting on a busy owner',()=>{
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},base={version:1,request_hash:requestHash(req)};
 const review={...base,state:'assistant',reviewer:'feature',reason:'review-pending',delivery:'sent',owner_availability:'busy',expires:Date.now()/1000+300};
 const advice={...base,state:'busy',delivery:'not-sent',owner_availability:'busy'};
 const click=()=>{throw Error('fixture must never send')};
 const cards=new AskCards({reply:click,startPermission:click},{});
 const ask={id:'fixture.1',req,words:words(req),approval:permissionStatus(req,review,advice)};
 const compact:any[]=cards.strips(ask);expect(compact.flatMap(s=>s.ctls??[]).map(c=>c.label)).toEqual(['Decide myself']);expect(cards.replyWith(ask,'typed message',{})).toBe(false);
 compact.find(s=>s.key==='review-intervene').ctls[0].fn();
 const strips:any[]=cards.strips(ask);
 expect(strips.find(s=>s.key==='status-detail').text).toContain('acknowledgment not confirmed');
 expect(strips.find(s=>s.key==='delegation-note').text).toContain('first valid decision wins');
 expect(strips.find(s=>s.key==='status-detail').text).toContain('busy or blocked');
 expect(strips.find(s=>s.key==='advice-summary').text).toContain('Advice was not sent');
 expect(strips.find(s=>s.key==='information-note').text).toContain('return the decision to you');
 const actions=strips.find(s=>s.key==='actions').ctls;
 expect(actions.filter((c:any)=>['Allow once','Deny','Advice'].includes(c.label)).every((c:any)=>!c.disabled)).toBe(true);
 expect(strips.find(s=>s.key==='review-action').ctls[0].disabled).toBe(true);
 ask.approval=permissionStatus(req,{...review,state:'person',reason:'review-unavailable',delivery:'failed'},{...advice,state:'unavailable',delivery:'failed'});
 const failed:any[]=cards.strips(ask);
 expect(failed.find(s=>s.key==='status-detail').text).toContain('Review delivery failed');
 expect(failed.find(s=>s.key==='advice-summary').text).toContain('Advice delivery failed');
 expect(failed.find(s=>s.key==='review-action').ctls[0].disabled).toBe(false);
});
test('the approval manager holds and releases dialog keyboard ownership',()=>{
 const c:any=new Approvals(),cx:any={focus_handle:()=>({focus(){}}),spawn(){},timer:{every(){}}};c.init({},cx);expect(state.get('keyboard.holder').who).toContain('dialog:approvals:');c.close();expect(state.get('keyboard.holder').who).toBeNull();
});
test('task pipeline grant feedback distinguishes a saved partial rule from a decision receipt',async()=>{
 for(const action of ['deny','wait','allow']){
  approvalResult={action,reason:'Actual pipeline result'};
  let outcome:any;
  const req={tool_name:'Bash',tool_input:{command:'synthetic pipeline'}};
  const controls=rememberedControls({id:'fixture',words:{kind:'permission'},req},{terminal:()=> 'fixture',startPermission:async(_a:any,_action:string,_cx:any,run:any)=>{outcome=await run();}});
  await controls[0].fn({});
  expect(outcome).toBe(action==='wait'?'saved':'delivered');
  expect(commands.at(-1)[1]).toContain(requestHash(req));
 }
});

test('closing immediately saves review policy to its captured space, without saving stale scope text',async()=>{
 let saved:any;const view:any={scope:'first',approvalBoxScope:'first',approvalGeneration:0,approvalBox:{value:()=> 'Only local tests'},chain:()=>[{value:''}],target(next:any,scope:string){return(next.spaces[scope]??={})},drop(){},apply:async(fn:any)=>{const next:any={spaces:{}};await Promise.resolve();fn(next);saved=next;}};
 const done=approvalsFlush(view);view.scope='second';await done;expect(saved.spaces.first.approvals.policy).toBe('Only local tests');expect(saved.spaces.second).toBeUndefined();saved=null;await approvalsFlush(view);expect(saved).toBeNull();
});

test('cancel independent Advice uses the original attempt even in another native view; no decision is sent', async()=>{
 const id='worker.123.4',attempt='1'.repeat(32),req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},hash=requestHash(req);
 const base={version:1,request_hash:hash,request_id:id};
 const approval=permissionStatus(req,{...base,state:'person',reason:'manual'},{...base,source:'worker',state:'pending',attempt,expires:Date.now()/1000+14},id);
 const cards=new AskCards({terminal:()=> 'worker',reply(){throw Error('Must not answer')},startPermission}, {});
 const ask={id,req,words:words(req),approval};
 const strips:any[]=cards.strips(ask);
 const cancel=strips.find(s=>s.key==='advice-wait').ctls[0];
 expect(cancel.label).toBe('Cancel advice');expect(cancel.disabled).toBe(false);
 expect(strips.find(s=>s.key==='actions').ctls.slice(0,2).every((c:any)=>!c.disabled)).toBe(true);
 const remoteStrips:any[]=cards.strips({...ask,machine:'other'});
 const remote=remoteStrips.find(s=>s.key==='advice-wait').ctls[0];
 expect(remote.disabled).toBe(true);
 await cancel.fn({spawn:async(fn:any)=>fn({notify(){}})});
 expect(commands[0][1]).toEqual(['/test-app/mods/chat/approval-policy.py','cancel-advice','--request',`/test-app/data/chat-asks/req/${id}.json`,'--terminal','worker','--hash',hash,'--attempt',attempt]);
 expect(commands).toHaveLength(1);
});

test('native cancellation uses the shared presentation lane and one exact attempted helper dispatch',async()=>{
 const {nativePermission,startNativePermission}=await import('../mods/chat/permission-progress.js');
 const {cancelAdviceControl}=await import('../mods/chat/approval-cards.js');
 const {presentPermissionStrip}=await import('../mods/chat/permission-interaction.js');
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},id='worker.1.2',hash=requestHash(req),attempt='a'.repeat(32);
 const approval:any=permissionStatus(req,{version:1,request_hash:hash,state:'person',reason:'manual'},{version:1,request_hash:hash,source:'worker',request_id:id,attempt,state:'pending'},id)!;
 const ask={id,req,approval,words:words(req)},copy={...ask};
 const host={terminal:()=> 'worker',startPermission:(a:any,action:string,cx:any,run:any)=>startNativePermission(a,null,action,cx,run)};
 const jobs:Function[]=[];
 const cx={notify(){},spawn(fn:Function){jobs.push(fn);}};
 const control=cancelAdviceControl(ask,host),copied=cancelAdviceControl(copy,host);
 expect(control.fn(cx)).toBe(true);expect(copied.fn(cx)).toBe(false);
 const progress=nativePermission(copy,null);
 expect(presentPermissionStrip({kind:'permission-feedback',lane:'advice',advice:approval.advice},progress).text).toContain('Cancelling advice');
 expect(presentPermissionStrip({kind:'permission-controls',ctls:[copied]},progress).ctls[0].disabled).toBe(true);
 expect(commands).toHaveLength(0);expect(jobs).toHaveLength(1);
 await jobs[0]({notify(){}});expect(commands).toHaveLength(1);
 expect(commands[0][1]).toEqual(['/test-app/mods/chat/approval-policy.py','cancel-advice','--request',`/test-app/data/chat-asks/req/${id}.json`,'--terminal','worker','--hash',hash,'--attempt',attempt]);
 expect(presentPermissionStrip({kind:'permission-feedback',lane:'advice',advice:approval.advice},nativePermission(copy,null)).text).toContain('checking advice status');
 const next={...ask,approval:{...approval,advice:{...approval.advice!,attempt:'b'.repeat(32)}}};
 const nextControl=cancelAdviceControl(next,host);
 expect(presentPermissionStrip({kind:'permission-controls',ctls:[nextControl]},nativePermission(next,null)).ctls[0].disabled).toBe(false);
});


test('Allow once, Deny, Delegate decision and Advice publish feedback before any helper work',async()=>{
 const {nativePermission,startNativePermission}=await import('../mods/chat/permission-progress.js');
 const {permissionFeedback}=await import('../core/permission-presentation.js');
 for(const action of ['allow','deny','review','advice']){
  state.clear();let notified=0,delivered=0;const jobs:Function[]=[];
  const ask={id:'synthetic.'+action,req:{tool_name:'Read',tool_input:{file_path:'fixture.txt'}},approval:{state:'person'}};
  const cx={notify(){notified++},spawn(fn:Function){jobs.push(fn)}};
  expect(startNativePermission(ask,null,action,cx,async()=>{delivered++;return 'delivered'})).toBe(true);
  expect(notified).toBe(1);expect(delivered).toBe(0);
  const lane=action==='advice'?'advice':'decision';
  expect(permissionFeedback(nativePermission(ask,null),lane)).toMatch(/Sending|Requesting/);
  expect(startNativePermission({...ask},null,action,cx,async()=>{throw Error('duplicate')})).toBe(false);
  await jobs[0](cx);expect(delivered).toBe(1);
 }
});


test('Create rule captures the requesting worker before opening, independently of decision progress',async()=>{
 const {presentPermissionStrip}=await import('../mods/chat/permission-interaction.js');
 for(const copied of [false,true]){
  commands=[];const req={tool_name:'Bash',tool_input:{command:'git status'}},ask:any={id:'worker.123.4',words:words(req),req,...(copied?{terminal:'worker'}:{})};
  approvalResult={rule_source:'authenticated-source'};
  const control=rememberedControls(ask,{terminal:()=>copied?'assistant':'worker'}).find((c:any)=>c.label==='Create rule…')!;
  const strip:any=presentPermissionStrip({kind:'permission-controls',ctls:[control]},{closed:true,decision:{phase:'sending',action:'allow'}});
  expect(strip.ctls[0].disabled).toBe(false);
  await control.fn({},()=>true);
  expect(commands[0][1]).toEqual(['/test-app/mods/chat/approval-policy.py','rule-source','--request','/test-app/data/chat-asks/req/worker.123.4.json','--terminal','worker','--hash',requestHash(req)]);
  expect(commands[1][0]).toBe('overlay');expect(commands[1][1].props).toMatchObject({mode:'grant',terminal:'worker',ruleSource:'authenticated-source'});
 }
});

test('leaving the source view while capture is pending cannot open a rule editor over another view',async()=>{
 const req={tool_name:'Bash',tool_input:{command:'git status'}},ask={id:'worker.123.4',words:words(req),req};
 approvalResult={rule_source:'authenticated-source'};let current=true;
 const control=rememberedControls(ask,{terminal:()=> 'worker'}).find((c:any)=>c.label==='Create rule…')!;
 const work=control.fn({},()=>current);current=false;await work;
 expect(commands).toHaveLength(1);expect(commands[0][1][1]).toBe('rule-source');
});
