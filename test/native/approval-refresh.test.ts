// Actual native manager, shared lane and progress journal; fake I/O and builders.
// Copy to a clean archive of 412bbdb9 for the same before replay.
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { fakeHerdr } from '../../service/fake-herdr';
import { fakeGpuiBase, fakeGpuiKit, built, byId, handler } from '../../service/fake-gpui';
import { requestHash } from '../../core/asks.js';

class Clock {
 t=0; jobs:any[]=[]; intervals:{ms:number,fn:Function}[]=[]; notifications=0; frames=0; sharedWrites=0; pendingFrame=false; errors:any[]=[]; onframe=()=>{};
 constructor(public frameDelay=16){}
 after(ms:number,fn:Function){this.jobs.push({at:this.t+ms,fn});}
 read(ms:number,value:any){return new Promise(resolve=>this.after(ms,()=>resolve(value)));}
 frame(){if(!this.pendingFrame){this.pendingFrame=true;this.after(this.frameDelay,()=>{this.pendingFrame=false;this.frames++;this.onframe();});}}
 cx:any={notify:()=>{this.notifications++;this.frame();},stop_propagation(){},spawn:(fn:Function)=>Promise.resolve(fn(this.cx)).catch(e=>this.errors.push(e)),timer:{every:(ms:number,fn:Function)=>this.intervals.push({ms,fn})},focus_handle:()=>({focus(){}})};
 async run(to:number){for(let i=0;;i++){for(let j=0;j<30;j++)await Promise.resolve();this.jobs.sort((a,b)=>a.at-b.at);const job=this.jobs[0];if(!job||job.at>to)break;if(i>20000)throw Error('fixture runaway');this.jobs.shift();this.t=job.at;job.fn();}this.t=to;for(let j=0;j<30;j++)await Promise.resolve();if(this.errors.length)throw this.errors[0];}
 tick(ms:number){this.intervals.find(i=>i.ms===ms)!.fn(this.cx);}
 metrics(){return {reads:reads.length,preparations,notifications:this.notifications,sharedWrites:this.sharedWrites,frames:this.frames,rowBuilds};}
}
const realNow=Date.now,wall=1780000000000;
let c=new Clock(),lag=30,dialog:any,ruleRows:any[],historyRows:any[],state:Map<string,any>,reads:any[],actions:any[],failure:string|null,store:string[],revision:string,info:any,preparations=0,rowBuilds=0,progressClosed=false;
const req={tool_name:'Bash',tool_input:{command:'git status'},cwd:'/fixture/project',session_id:'fixture-session'};
const hash=requestHash(req);
const theme=new Proxy({},{get:()=> '#111111'});
const context={account:'/fixture/account',cwd:'/fixture/project',terminal:'fixture',space:'A',task:'task-1',session:'fixture-session',request_key:'fixture-key'};
const rule=(i:number,space='A')=>({id:`rule-${i}`,scope:'space',match:'exact',decision:'allow',tool:'Bash',pattern:['git','status',String(i)],expires:0,account:context.account,cwd:context.cwd,space,session:context.session,task:context.task,inherited:false});
const history=(i:number,space='A')=>({id:`event-${i}`,at:wall-i,key:`key-${i}`,command:`git status ${i}`,account:context.account,space,decision:'allow',source:'user'});
const input=()=>({text:'',on(){},value(){return this.text;},set_value(v:string){this.text=v;},release(){}});
const reply=(value:any,code=0)=>({code,stdout:JSON.stringify(value),stderr:''});
Date.now=()=>wall+c.t;
mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase({InputState:{new:input}}));
mock.module('herdr',()=>fakeHerdr({theme:()=>theme,settings:()=>({}),props:()=>dialog,appHome:()=>'/fixture/app',shared:(k:string)=>state.get(k),setShared:(k:string,v:any)=>{if(JSON.stringify(state.get(k))!==JSON.stringify(v)){c.sharedWrites++;c.frame();}state.set(k,v);},closeOverlay:()=>actions.push(['close']),exec:async(bin:string,args:string[])=>{
 if(bin==='sh'){reads.push(['progress',c.t]);return c.read(lag,{code:0,stdout:progressClosed?'closed\n':`req\t${JSON.stringify(req)}\n`,stderr:''});}
 if(bin!=='python3'||!args[0].endsWith('/approval-policy.py'))throw Error('Unexpected fixture command');
 const cmd=args[1],space=args.includes('--space')?args[args.indexOf('--space')+1]:'',id=args.includes('--id')?args[args.indexOf('--id')+1]:null;
 if(['revoke','clear-history','grant','source-grant','history-grant'].includes(cmd)){actions.push([cmd,...args]);return c.read(lag,reply({ok:true,action:'wait',pending_stages:true}));}
 reads.push([cmd,c.t,space,id]);
 if(cmd==='rule-source'||cmd==='source-inspect'||cmd==='history-inspect')return c.read(lag,reply(info));
 if(cmd==='source-preview'||cmd==='history-preview')return c.read(lag,reply({valid:true,coverage:'Only this exact fixture action.'}));
 if(cmd==='observe-request')return c.read(lag,reply({complete:true,request_hash:hash,context:info.context}));
 if(!['list','history','observe-rules','observe-history'].includes(cmd))throw Error('Unexpected fixture command');
 const kind=cmd==='list'||cmd==='observe-rules'?'rules':'history';
 const rows=(kind==='rules'?ruleRows:historyRows).filter(r=>!space||!r.space||r.space===space||r.scope==='global');
 const snapshot:any={complete:true,kind,space,store:[...store],rows,expired:0,revision:kind==='history'?revision:null,...(id?{info}: {})};
 if(failure==='partial'){snapshot.complete=false;snapshot.rows=[];}
 if(failure==='schema')snapshot.rows=[{}];
 if(failure==='foreign')snapshot.space='other-source';
 const body=failure==='malformed'?{code:0,stdout:'{',stderr:''}:reply(snapshot,failure==='nonzero'?1:0);
 if(failure==='throw'){await c.read(lag,null);throw Error('Fixture read interrupted.');}
 return c.read(lag,body);
}}));
const {default:Approvals}=await import('../../mods/workspace-approvals/main.js');
const baseline=!('refreshList' in Approvals.prototype);
beforeEach(()=>{c=new Clock();lag=30;dialog={mode:'rules',space:'A',overlay:'fixture'};ruleRows=Array.from({length:120},(_,i)=>rule(i));historyRows=[history(1),history(2)];state=new Map();reads=[];actions=[];failure=null;store=['/fixture/approvals','1','2'];revision='a'.repeat(64);info={context:{...context},command:'git status',tool:'Bash',words:['git','status'],stages:[['git','status']],stage:0,suggested_prefix:'git status',request_hash:hash,rule_source:'captured-original-source'};preparations=0;rowBuilds=0;progressClosed=false;Date.now=()=>wall+c.t;});
afterEach(()=>{Date.now=realNow;built.length=0;});
const words=(e:any):string=>typeof e==='string'?e:(e?.kids??[]).map(words).join(' ');
let rendered:any;
function draw(v:any){built.length=0;rendered=v.render(c.cx);rowBuilds+=built.filter(e=>e.calls.some(([n,a]:any)=>n==='id'&&/^(revoke-|history-rule-)\d+$/.test(a[0]))).length;return rendered;}
function open(){const v:any=new Approvals();v.init({},c.cx);let prior=v.rows;c.onframe=()=>{if(prior!==v.rows){preparations++;prior=v.rows;}draw(v);};return v;}
function click(id:string){return handler(byId(id),'on_click')!;}
function phase(v:any){return v.lane?.phase??(v.error?'legacy-error':'legacy');}
const diff=(a:any,b:any)=>Object.fromEntries(Object.keys(a).map(k=>[k,b[k]-a[k]]));
const report=(name:string,data:any)=>console.log(name,JSON.stringify({revision:baseline?'before':'after',...data}));

for(const [delay,frame] of [[30,16],[750,250]]){
 test(`observed list equal/new/overlap ${delay}ms / ${frame}ms`,async()=>{
  c=new Clock(frame);lag=delay;ruleRows=Array.from({length:500},(_,i)=>rule(i));const v=open();await c.run(delay+frame+1);const original=v.rows,prefix=v.prefix,handle=v.handle;
  // List has no automatic read timer. Preserve actual 1.5s keyboard renewal.
  const idleStart=c.metrics(),idleTime=c.t;for(let t=idleTime+1500;t<=idleTime+15000;t+=1500){await c.run(t);c.tick(1500);}await c.run(c.t+frame+1);const idle=diff(idleStart,c.metrics());
  // Inject repeat reads through the real load method, not an added timer.
  const start=c.metrics();for(let i=0;i<10;i++){v.load(c.cx);await c.run(c.t+delay+frame+1);}const equal=diff(start,c.metrics()),sameRef=v.rows===original;
  // Manual Refresh is explicitly busy. Measure only the changed data becoming visible.
  let visible:number|null=null;const oldFrame=c.onframe;c.onframe=()=>{oldFrame();if(words(rendered).includes('new observation'))visible??=c.t;};
  const event=c.t;ruleRows[499]={...ruleRows[499],pattern:['new observation']};draw(v);click('approval-refresh')({},c.cx);await c.run(c.t+delay+2*frame+1);const latency=visible==null?null:visible-event;
  const overlapStart=c.metrics();v.load(c.cx);await c.run(c.t+1);v.load(c.cx);v.load(c.cx);v.load(c.cx);await c.run(c.t+2*delay+2*frame+1);const overlap=diff(overlapStart,c.metrics());
  report('list replay',{delay,frame,idle,equal,sameRef,overlap,eventToVisibleMs:latency,draftRetained:v.prefix===prefix,focusRetained:v.handle===handle,timers:c.intervals.map(i=>i.ms),actions:actions.length});
  expect(idle.reads).toBe(0);expect(equal.reads).toBe(10);expect(equal.preparations).toBe(0);expect(equal.notifications).toBe(0);expect(equal.frames).toBe(0);expect(equal.rowBuilds).toBe(0);expect(sameRef).toBe(true);expect(overlap.reads).toBe(2);expect(latency).toBe(delay+frame);expect(v.prefix).toBe(prefix);expect(v.handle).toBe(handle);expect(c.intervals.map(i=>i.ms)).toEqual([1500]);expect(actions).toHaveLength(0);v.close();
 });
}

test('failed/partial/foreign reads retain same rows; equal recovery does not revive retained callbacks; genuine empty',async()=>{
 const v=open();await c.run(100);draw(v);const old=click('revoke-0'),original=v.rows;
 const states:any[]=[];for(const kind of ['nonzero','malformed','partial','schema','foreign','throw']){failure=kind;v.load(c.cx);await c.run(c.t+100);states.push({kind,kept:original===v.rows,phase:phase(v),error:words(rendered).includes('Last verified data')});}
 old({},c.cx);await c.run(c.t+100);const staleActions=actions.length;failure=null;v.load(c.cx);await c.run(c.t+100);const equalRef=v.rows===original,ready=phase(v);old({},c.cx);await c.run(c.t+100);const revived=actions.length-staleActions;
 ruleRows=[];v.load(c.cx);await c.run(c.t+100);const empty=words(rendered).includes('No saved execution rules.');
 report('failure/recovery',{states,staleActions,equalRef,ready,revived,empty});
 expect(states.every(s=>s.kept&&s.phase==='stale'&&s.error)).toBe(true);expect(staleActions).toBe(0);expect(equalRef).toBe(true);expect(ready).toBe('ready');expect(revived).toBe(0);expect(empty).toBe(true);v.close();
});

test('scope and store replacement fence late reads and old controls; a failed first read is not empty',async()=>{
 const v=open();await c.run(100);draw(v);const old=click('revoke-0');lag=750;v.load(c.cx);await c.run(110);
 dialog={...dialog,space:'B'};ruleRows=[rule(700,'B')];lag=30;draw(v);const priorVisible=words(rendered).includes('git status 119');old({},c.cx);v.load(c.cx);await c.run(200);const b=v.rows[0]?.id;
 dialog={...dialog,space:'A'};ruleRows=[rule(800)];failure='nonzero';draw(v);v.load(c.cx);await c.run(250);const failedEmpty=words(rendered).includes('No saved execution rules.'),error=phase(v);failure=null;v.load(c.cx);await c.run(1000);const final=v.rows[0]?.id;draw(v);const beforeReplacement=click('revoke-0');store=['/fixture/approvals','1','3'];v.load(c.cx);await c.run(1080);beforeReplacement({},c.cx);await c.run(1180);
 report('scope/store',{priorVisible,b,failedEmpty,error,final,actions:actions.length});expect(priorVisible).toBe(false);expect(b).toBe('rule-700');expect(failedEmpty).toBe(false);expect(error).toBe('error');expect(final).toBe('rule-800');expect(actions).toHaveLength(0);v.close();
});

test('history clear rechecks complete inventory; historical editor retains draft but cannot save changed context',async()=>{
 dialog={...dialog,mode:'history'};const v=open();await c.run(100);draw(v);const clear=click('approval-clear-history');revision='b'.repeat(64);clear({},c.cx);await c.run(200);expect(actions).toHaveLength(0);
 v.load(c.cx);await c.run(300);draw(v);click('history-rule-0')({},c.cx);await c.run(500);expect(v.mode).toBe('history-grant');v.prefix.set_value('git status');v.queuePreview(c.cx);await c.run(600);draw(v);const old=click('approval-save-rule');v.prefix.set_value('git status --short');v.queuePreview(c.cx);await c.run(700);old({},c.cx);await c.run(800);expect(actions).toHaveLength(0);
 draw(v);const save=click('approval-save-rule'),draft=v.prefix.value();info={...info,context:{...info.context,cwd:'/fixture/replacement'}};save({},c.cx);await c.run(1000);report('history guard',{actions:actions.length,draftKept:v.prefix.value()===draft,stale:words(rendered).includes('not verified for saving')});expect(actions).toHaveLength(0);expect(v.prefix.value()).toBe(draft);expect(words(rendered)).toContain('not verified for saving');v.close();
});

test('fresh explicit revoke dispatches only after observation; failure never replays',async()=>{
 const v=open();await c.run(100);draw(v);const fresh=click('revoke-0');fresh({},c.cx);await c.run(300);expect(actions.map(a=>a[0])).toEqual(['revoke']);expect(reads.filter(r=>r[0]==='observe-rules')).toHaveLength(3);fresh({},c.cx);await c.run(400);expect(actions).toHaveLength(1);v.close();
});

for(const [delay,frame] of [[30,16],[750,250]]){
 test(`captured editor stays usable after source resolution ${delay}ms / ${frame}ms`,async()=>{
  c=new Clock(frame);lag=delay;dialog={mode:'grant',id:'fixture',terminal:'fixture',requestHash:hash,overlay:'fixture'};
  const v=open();await c.run(2*delay+2*frame+1);const initial=c.metrics();
  progressClosed=true;const k=JSON.stringify(['fixture',hash]);state.set('chat.permission-progress',{[k]:{decision:{phase:'closed',action:'allow'}}});
  for(let i=1;i<=10;i++){await c.run(c.t+3000);c.tick(1500);}await c.run(c.t+frame+1);
  expect(diff(initial,c.metrics()).reads).toBe(0);expect(c.intervals.map(i=>i.ms)).toEqual([1500]);
  draw(v);expect(words(rendered)).not.toContain('not verified for saving');
  const save=click('approval-save-rule');save({},c.cx);save({},c.cx);await c.run(c.t+delay+frame+1);
  expect(actions.map(a=>a[0])).toEqual(['source-grant']);expect(actions[0]).toContain('captured-original-source');
  expect(actions[0]).not.toContain('--respond');expect(actions[0]).not.toContain('--request');
  expect(reads.some(r=>r[0]==='observe-request'||r[0]==='progress')).toBe(false);
  save({},c.cx);await c.run(c.t+delay+frame+1);expect(actions).toHaveLength(1);v.close();
 });
}

test('captured rule source keeps its original context when the request is replaced',async()=>{
 dialog={mode:'grant',id:'fixture',terminal:'fixture',requestHash:hash,overlay:'fixture'};const v=open();await c.run(200);draw(v);
 const original=v.info,save=click('approval-save-rule');info={...info,rule_source:'different-source',context:{...info.context,cwd:'/fixture/other'}};
 save({},c.cx);await c.run(400);
 expect(actions.map(a=>a[0])).toEqual(['source-grant']);expect(actions[0]).toContain('captured-original-source');expect(actions[0]).not.toContain('different-source');
 expect(v.info).toBe(original);expect(v.info.context.cwd).toBe('/fixture/project');v.close();
});

test('keyboard Refresh keeps error visible through retries and coalesces manual overlap',async()=>{
 const v=open();await c.run(100);draw(v);const ref=v.rows;failure='nonzero';const refresh=byId('approval-refresh');
 expect(refresh.calls.some(([n,a]:any)=>n==='accessibility_label'&&a[0]==='Refresh execution rules')).toBe(true);
 expect(refresh.calls.some(([n,a]:any)=>n==='tab_stop'&&a[0]===true)).toBe(true);
 const key=handler(refresh,'on_key_down')!;key({key:'enter'},c.cx);await c.run(200);expect(words(rendered)).toContain('Last verified data');
 lag=750;failure=null;draw(v);const retry=handler(byId('approval-refresh'),'on_key_down')!;const before=reads.length;retry({key:'space'},c.cx);await c.run(220);expect(words(rendered)).toContain('Retrying…');retry({key:'enter'},c.cx);retry({key:'enter'},c.cx);await c.run(1800);
 expect(reads.length-before).toBe(2);expect(v.rows).toBe(ref);expect(phase(v)).toBe('ready');expect(words(rendered)).not.toContain('Last verified data');expect(actions).toHaveLength(0);v.close();
});

test('retained history controls never revive after a form selection and return',async()=>{
 dialog={...dialog,mode:'history'};const v=open();await c.run(100);draw(v);const oldClear=click('approval-clear-history'),oldChoose=click('history-rule-0');oldChoose({},c.cx);await c.run(300);draw(v);click('approval-history-back')({},c.cx);await c.run(400);expect(phase(v)).toBe('ready');
 const n=reads.length;oldClear({},c.cx);oldChoose({},c.cx);await c.run(500);expect(v.mode).toBe('history');expect(reads).toHaveLength(n);expect(actions).toHaveLength(0);v.close();
});

test('dispatch seeing replacement store retires the old rows without acting',async()=>{
 const v=open();await c.run(100);draw(v);const old=click('revoke-0');store=['/fixture/approvals','1','7'];old({},c.cx);await c.run(200);
 expect(v.rows).toHaveLength(0);expect(phase(v)).toBe('error');expect(words(rendered)).toContain('Approval store changed');expect(actions).toHaveLength(0);v.close();
});

test('hidden model does not add a reveal poll; covered and unfocused still receive visible state',async()=>{
 for(const visibility of ['absent','covered','visible-unfocused','split']){
  c=new Clock();lag=750;ruleRows=[rule(1)];const v=open();await c.run(800);let mounted=visibility!=='absent';let prior=v.rows;c.onframe=()=>{if(prior!==v.rows){preparations++;prior=v.rows;}if(mounted)draw(v);};
  const before=reads.length;ruleRows=[rule(2)];v.load(c.cx);await c.run(1600);expect(v.rows[0].id).toBe('rule-2');
  if(!mounted){mounted=true;draw(v);}expect(words(rendered)).toContain('git status 2');expect(reads.length-before).toBe(1);v.close();
 }
});

test('an observed request scope A-B-A switch retires even a pending first inspection',async()=>{
 dialog={mode:'grant',id:'fixture',terminal:'fixture',requestHash:hash,overlay:'fixture'};lag=750;
 const original={...dialog},v=open();await c.run(10);dialog={...dialog,id:'replacement',requestHash:'replacement-hash'};draw(v);
 dialog=original;draw(v);await c.run(1800);
 expect(v.info==null).toBe(true);expect(byId('approval-save-rule')).toBeUndefined();expect(words(rendered)).toContain('Approval context changed');expect(actions).toHaveLength(0);v.close();
});


test('an editor opened with a captured source never reopens or polls the old request',async()=>{
 dialog={mode:'grant',id:'fixture',terminal:'fixture',requestHash:hash,ruleSource:'captured-original-source',overlay:'fixture'};
 progressClosed=true;const v=open();await c.run(200);draw(v);
 expect(reads.map(r=>r[0])).toEqual(['source-inspect','source-preview']);
 expect(byId('approval-save-rule')).toBeDefined();click('approval-save-rule')({},c.cx);await c.run(400);
 expect(actions.map(a=>a[0])).toEqual(['source-grant']);expect(actions[0]).not.toContain('--respond');
 const original=dialog;dialog={...dialog,ruleSource:'different-source'};draw(v);dialog=original;draw(v);
 expect(words(rendered)).toContain('Approval context changed');v.close();
});
