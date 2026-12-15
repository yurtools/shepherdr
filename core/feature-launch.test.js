import {test, expect} from 'bun:test';
import {bindingOf,terminalStamp} from './remote-session.js';
import {FeatureCatalog} from './feature-catalog.js';
import {RemoteFeatureLaunch, REMOTE_FEATURES_ENABLED, featureReply, linkedFeatureScope, featureKey, nativeFeatureViews, primaryFeatureView, newFeatureIntent} from './feature-launch.js';
import {assistantOf, featureViews} from './spaces.js';
import {featureActivity} from './feature-state.js';

const alpha={machine:'alpha',owner:'owner-alpha',space:'sp1'};
const beta={machine:'beta',owner:'owner-beta',space:'sp1'};
const folder='/owner/project';
const request='start-request';
const session='12345678-1234-4321-1234-123456789abc';
const path=`/owner/account/sessions/rollout-2026-01-01-${session}.jsonl`;
const labels=(s=alpha)=>({'herdr.role':'feature','herdr.feature':'f1','herdr.chat.slot':'feature-f1',
 'herdr.chat.origin':'slot:feature-f1','herdr.coordinator.space':'sp1','herdr.resume.remote':s.owner,'herdr.feature.start':request});
const terminal=(s=alpha)=>({address:`${s.machine}/t1`,state:'live',created_ms:42,pid:10,cwd:folder,
 foreground:{name:'codex',pid:11,cwd:folder},status:{app:'codex',state:'idle'},labels:labels(s),keep:true});
const record=()=>({id:'f1',space:'sp1',name:'Named Feature',folder,settings:{agent:'codex',profile:'owner-profile'},
 creation:'digest-immutable',status:'active',started:true,terminal:'t1',launch:{version:1,request,state:'running',kind:'codex',folder,home:'/owner/account',
 receipt:{address:'t1',created:42,pid:10,foreground:11,kind:'codex',cwd:folder,folder}}});
const ok = out => ({code:0,stdout:JSON.stringify(out),stderr:''});
const reply = {id:'bar:reply',of:'reply',side:'agent',text:'Exact reply'};
const items=[{id:'q',kind:'user',text:'Context before'},{id:'tool',kind:'tool',text:'Do not repeat this call'},
 {id:'reply',kind:'agent',text:'Exact reply'},{id:'later',kind:'agent',text:'Unrelated later reply'}];

test('the selected reply is exact, bounded once, and has no stale-tail fallback',()=>{
 const out=featureReply(items,reply,session);
 expect(out.source).toEqual({session,message:'reply'});
 expect(out.context.match(/Exact reply/g)).toHaveLength(1);
 expect(out.context).toContain('Context before');
 expect(out.context).not.toContain('Unrelated later reply');
 expect(out.context).not.toContain('Do not repeat this call');
 for(const bad of [{...reply,of:'missing'},{...reply,text:'Earlier rendering'},{...reply,side:'user'}])
  expect(()=>featureReply(items,bad,session)).toThrow();
 expect(()=>featureReply(items,reply,null)).toThrow();
 expect(()=>featureReply([...items,items[2]],reply,session)).toThrow();
 const large='🎉'.repeat(30000), row={...reply,text:large};
 const bounded=featureReply([{id:'before',kind:'user',text:large},{...items[2],text:large}],row,session);
 expect(Buffer.byteLength(bounded.context)).toBeLessThan(60000);
 expect(bounded.context).not.toContain('�');
});

function fixture() {
 const t=terminal(), peer=terminal(beta), local={...terminal(),address:'t1',labels:labels()};
 let rec=record(), observed=null, reserve=false, link={name:'alpha',state:'connected',id:alpha.owner},
  other={name:'beta',state:'connected',id:beta.owner};
 const commands=[], requests=[], companions={};
 const spaces=[{id:'sp1',machine:null,tabs:[{id:'tb'}]},
  {id:'alpha/sp1',machine:'alpha',active:true,tabs:[{id:'alpha/ordinary',name:'Ordinary',active:true}]},
  {id:'beta/sp1',machine:'beta',tabs:[{id:'beta/tb'}]}];
 const panes=[{pane:'p1',tab:'tb',terminal:'t1'},{pane:'alpha/base',tab:'alpha/ordinary',terminal:'alpha/t8'},
  {pane:'beta/p1',tab:'beta/tb',terminal:'beta/t1'}];
 const worker={address:'alpha/t5',state:'live',labels:{'herdr.feature':'f1','herdr.task':'TASK-1'}};
 const all=[t,peer,local,worker];
 const snapshot=()=>({spaces,panes,terminals:all,companions});
 const hc=async args=>{
  commands.push(['hc',...args]);
  if(args[0]==='machine')return ok({machines:[link,other]});
  if(args[0]==='get')return ok(all.find(t=>t.address===args[1]));
  if(args[0]==='keep'){t.keep=true;return ok({});}
  throw Error('Unexpected hc command: '+args[0]); // no launches, sends or remote probes in a test
 };
 const catalog=new FeatureCatalog(async(argv,on)=>{
  const w=JSON.parse(argv.at(-1)); requests.push({on,w});
  if(w.owner!==alpha.owner)return ok({version:1,owner:beta.owner,space:'sp1',features:[{id:'f1',space:'sp1',name:'Beta'}]});
  let result={version:1,owner:alpha.owner,space:'sp1'};
  if(w.generation&&JSON.stringify(w.generation)!==JSON.stringify(rec.sessionOwner))throw Error('Stale Feature generation');
  if(w.op==='capabilities')result.capabilities={catalog:1,nativeFreshStart:1,nativeSession:1,nativeTasks:1,webIntent:1,remoteLaunch:false,featureTemplatePresent:true,approvalHelperPresent:true};
  else if(w.op==='list')result.features=[rec];
  else if(w.op==='create-native')result.feature={...rec,started:false,launchIntent:w.request,context:w.context,source:w.source};
  else if(w.op==='session-sync'||w.op==='session-check'){
   const stamp={...terminalStamp(t),address:t.address.split('/').at(-1)},p=rec.sessionOwner??rec.launch.receipt;
   const {binding,...identity}=stamp;
   if(JSON.stringify(w.stamp)!==JSON.stringify(stamp)||JSON.stringify(identity)!==JSON.stringify(p))return {code:1,stdout:JSON.stringify({version:1,error:{code:'retained-unknown',message:'The Feature owner is not verified.'}})};
   if(w.op==='session-check'&&!rec.sessionOwner)throw Error('No captured proof');
   if(w.op==='session-sync')persistProvider(identity);
   result.feature=rec;
  }
  else if(w.op==='view-find')result.feature=Array.isArray(observed)?{...rec,observedView:null,observedViews:observed}:{...rec,observedView:observed};
  else if(w.op==='view-reserve'){
   if(reserve){result.feature={...rec,viewGranted:false};}
   else{rec={...rec,viewPending:w.token,viewPhase:'reserved'};result.feature={...rec,viewGranted:true};reserve=true;}
  }
  else if(w.op==='view-dispatch'){if(rec.viewPending!==w.token||rec.viewPhase!=='reserved')throw Error('Changed view claim');rec={...rec,viewPhase:'dispatched'};result.feature=rec;}
  else if(w.op==='view-cancel'){if(rec.viewPending!==w.token||rec.viewPhase!=='reserved')throw Error('Changed view claim');const {viewPending,viewPhase,...rest}=rec;rec={...rest,viewRevision:(rec.viewRevision??0)+1};reserve=false;result.feature=rec;}
  else if(w.op==='view-bind'){
   if(!observed||w.tab!==observed.tab||w.pane!==observed.pane||w.view!==observed.view)throw Error('Owner layout differs');
   const {viewPending,viewPhase,...rest}=rec;rec={...rest,...observed,viewRevision:(rec.viewRevision??0)+1};reserve=false;
   t.labels['herdr.coordinator.tab']=w.tab;t.labels['herdr.chat']=w.view==='chat'?w.pane:'';
   result.feature=rec;
  }else if(w.op==='view-detach'){rec={...rec,tab:null,pane:null,viewRevision:rec.viewRevision+1};t.labels['herdr.chat']='';t.labels['herdr.coordinator.tab']='';result.feature=rec;}
  else if(w.op==='rename'){rec={...rec,name:w.name};result.feature=rec;}
  else if(w.op==='status'){rec={...rec,status:w.status};result.feature=rec;}
  else if(['fresh-start','observe-start','get'].includes(w.op))result.feature=rec;
  else throw Error('Unexpected op '+w.op);
  return ok(result);
 });
 const persistProvider=identity=>{
  const argv=['env','CODEX_HOME=/owner/account','codex','--no-daemon'];
  rec={...rec,session,kind:'codex',home:'/owner/account',log:path,argv,sessionOwner:identity,launch:{...rec.launch,state:'running'}};
  t.labels['herdr.resume']=JSON.stringify({core:alpha.owner,owner:Object.fromEntries(Object.entries(bindingOf(t)).slice(0,8)),created:identity.created,pid:identity.pid,agent_pid:identity.foreground,kind:identity.kind,cwd:folder,session,log:path,argv});
 };
 const recover=async(on,args)=>{
  if(on===alpha.machine&&args[1]==='reboot-admission')return ok({version:1,admissionMode:'scoped',owner:alpha.owner,hold:null,claim:null,epoch:0});
  commands.push(['recover',on,args[0]]);
  if(on!==alpha.machine||args[1]!=='_remote-session')throw Error('Wrong owner helper');
  const req=JSON.parse(args[2]);
  if(req.core!==alpha.owner||req.terminal!=='t1'||!rec.sessionOwner||t.pid===rec.sessionOwner.pid||t.foreground.name!=='bash')return {code:1,stdout:'{}'};
  t.foreground={name:'codex',pid:21,cwd:folder};t.status={app:'codex',state:'idle'};
  const {binding,...identity}=terminalStamp(t);persistProvider({...identity,address:'t1'});
  return ok({kind:'codex',session,pid:21,cwd:folder});
 };
 const app=async (name,args)=>{
  commands.push([name,args]);
  if(name==='space.select'){spaces.forEach(s=>s.active=s.id===args.id);return {};}
  if(name==='terminal.keep'){
   const tab='alpha/feature-tab',pane='alpha/term';
   if(!spaces[1].tabs.some(t=>t.id===tab))spaces[1].tabs.push({id:tab,name:'Codex',named:false,active:true});
   panes.push({tab,pane,terminal:args.terminal});t.keep=true;
   observed={tab:'feature-tab',pane:'term',view:'terminal'};
   return {tab,pane};
  }
  if(name==='pane.split'){
   const target=panes.find(p=>p.pane===args.pane);
   if(args.mod==='chat') {
    const pane='alpha/chat';
    panes.push({pane,tab:target.tab,mod:'chat',props:args.props});
    return {pane};
   }
   panes.push({pane:'alpha/extra',tab:target.tab,terminal:'alpha/shell'});return {pane:'alpha/extra'};
  }
  if(name==='terminal.park'){
   const index=panes.findIndex(p=>p.terminal===args.terminal);
   panes.splice(index,1);t.keep=false;
   observed=panes.some(p=>p.pane==='alpha/chat')?{tab:'feature-tab',pane:'chat',view:'chat'}:null;
   return {};
  }
  if(name==='pane.close'){
   panes.splice(panes.findIndex(p=>p.pane===args.pane),1);
   observed=panes.some(p=>p.pane==='alpha/term')?{tab:'feature-tab',pane:'term',view:'terminal'}:null;
   return {};
  }
  if(name==='tab.rename'){
   const tab=spaces.flatMap(s=>s.tabs).find(t=>t.id===args.id);
   tab.name=args.name;tab.named=true;return {};
  }
  if(['tab.select','pane.focus','terminal.show'].includes(name))return {};
  throw Error('Unexpected native command '+name);
 };
 const views=nativeFeatureViews({app,hc,snapshot,registerCompanion:r=>companions[r.id??r.pane]=r,removeCompanion:id=>delete companions[id]});
 const io={...views,hc,catalog,sessionPath:async()=>path,exec:async(on,args)=>recover(on,args)};
 return {controller:new RemoteFeatureLaunch(io),io,t,peer,local,rec:()=>rec,commands,requests,spaces,panes,link,other,worker,
  setRecord:r=>rec=r,setObserved:o=>observed=o,snapshot};
}
test('scoped list, create, exact reply, rename and status never use controller folder or another same-ID owner',async()=>{
 const f=fixture(),c=f.controller;
 expect(REMOTE_FEATURES_ENABLED).toBe(false);
 expect(await linkedFeatureScope(f.io.hc,f.spaces[1])).toEqual(alpha);
 expect(featureKey(alpha,'alpha/f1')).not.toBe(featureKey(beta,'beta/f1'));
 expect(featureKey(alpha,'f1')).not.toBe(featureKey({...alpha,owner:'other-core'},'f1'));
 expect((await f.io.catalog.list(alpha)).features[0].name).toBe('Named Feature');
 expect((await f.io.catalog.list(beta)).features[0].name).toBe('Beta');
 await c.create(alpha,{id:'f1',request,name:'From plus',folder:'/controller/cwd',settings:{agent:'claude'}});
 const create=f.requests.at(-1).w;
 expect(create).toEqual({id:'f1',request,name:'From plus',op:'create-native',admission:1,version:1,owner:alpha.owner,space:'sp1'});
 await c.createFromReply(alpha,{id:'f1',request},{address:f.t.address,kind:'codex',path,items,row:reply});
 expect(f.requests.at(-1).w.source).toEqual({session,message:'reply'});
 expect(f.requests.at(-1).w.context).not.toContain('Unrelated later reply');
 const count=f.requests.length;
 await expect(c.createFromReply(alpha,{id:'f1',request},{address:f.peer.address,kind:'codex',path,items,row:reply})).rejects.toThrow('owner space');
 await expect(c.createFromReply(alpha,{id:'f1',request},{address:f.t.address,kind:'codex',path:'/different'+path,items,row:reply})).rejects.toThrow('another conversation');
 await expect(c.createFromReply(alpha,{id:'f1',request},{address:f.t.address,kind:'codex',path,items,row:{...reply,of:'stale'}})).rejects.toThrow();
 expect(f.requests.length).toBe(count);
 await c.rename(alpha,'alpha/f1','Changed'); await c.status(alpha,'f1','completed');
 expect(f.rec().name).toBe('Changed');expect(f.rec().status).toBe('completed');
 expect(f.io.catalog.cached(beta).features[0].name).toBe('Beta');
 expect(f.requests.filter(r=>r.w.op!=='list').every(r=>r.on==='alpha')).toBe(true);
});
test('fresh receipt uses exact owner, role, foreground, folder and request, never reused process or link',async()=>{
 const f=fixture(),c=f.controller;
 expect((await c.start(alpha,'f1',request)).address).toBe('alpha/t1');
 for(const [key,value] of [['herdr.role','coordinator'],['herdr.coordinator.space','sp2'],['herdr.feature','f2'],['herdr.feature.start','other'],['herdr.resume.remote','new-core'],['herdr.task','worker']]){
  const saved=f.t.labels[key];f.t.labels[key]=value;
  await expect(c.inspect(alpha,'f1',request)).rejects.toThrow('not verified');
  if(saved===undefined)delete f.t.labels[key];else f.t.labels[key]=saved;
 }
 f.t.foreground.name='bash';await expect(c.inspect(alpha,'f1',request)).rejects.toThrow('not verified');
 f.t.foreground.name='codex';f.t.foreground.pid=12;await expect(c.inspect(alpha,'f1',request)).rejects.toThrow('not verified');
 f.t.foreground.pid=11;f.t.foreground.cwd='/different';await expect(c.inspect(alpha,'f1',request)).rejects.toThrow('not verified');
 f.t.foreground.cwd=folder;f.link.id='replaced';await expect(c.inspect(alpha,'f1',request)).rejects.toThrow('owner changed');
 f.link.id=alpha.owner;f.link.state='offline';await expect(c.inspect(alpha,'f1',request)).rejects.toMatchObject({status:'offline'});
 f.link.state='connected';expect((await c.inspect(alpha,'f1',request)).address).toBe('alpha/t1');
 expect(f.commands.some(c=>['run','send','keys'].includes(c[1]))).toBe(false);
});
test('late result from replaced owner cannot authorize a view or another operation',async()=>{
 const f=fixture();
 const old=f.io.catalog.call.bind(f.io.catalog);
 f.io.catalog.call=async(...args)=>{const result=await old(...args);f.link.id='new-owner';return result;};
 await expect(f.controller.start(alpha,'f1',request)).rejects.toThrow();
 expect(f.commands.some(c=>c[0]==='tab.select'||c[0]==='terminal.keep')).toBe(false);
});
test('named primary view reopens one process, swaps Chat and Terminal, and Beside cannot steal primary',async()=>{
 const f=fixture(),c=f.controller;
 let view=await c.openPrimary(alpha,'f1',request,'view1');
 expect(view).toEqual({tab:'alpha/feature-tab',pane:'alpha/term',view:'terminal',address:'alpha/t1'});
 expect(f.spaces[1].tabs.at(-1)).toMatchObject({name:'Named Feature',named:true});
 expect(f.t.labels['herdr.coordinator.tab']).toBe('feature-tab');
 await c.rename(alpha,'f1','Renamed on owner');
 await c.reconcileName(alpha,'f1',request);
 expect(f.spaces[1].tabs.at(-1).name).toBe('Renamed on owner');
 await c.openPrimary(alpha,'f1',request,'view2');
 expect(f.commands.filter(c=>c[0]==='terminal.keep')).toHaveLength(1);
 await c.beside(alpha,'f1',request,'alpha/base');
 expect(f.snapshot().companions['alpha/extra']).toMatchObject({terminal:'alpha/t1',featureKey:featureKey(alpha,'f1')});
 expect(f.rec().tab).toBe('feature-tab');
 expect(f.spaces[1].tabs[0].name).toBe('Ordinary');
 view=await c.swap(alpha,'f1',request,'chat');
 expect(view.pane).toBe('alpha/chat');
 expect(f.t.labels['herdr.chat']).toBe('chat');
 expect(f.panes.find(p=>p.pane==='alpha/chat').props.featureBinding).toEqual({owner:alpha.owner,space:'sp1',id:'f1',request,terminal:'t1'});
 expect(f.t.keep).toBe(true);
 view=await c.swap(alpha,'f1',request,'terminal');
 expect(view.pane).toBe('alpha/term');
 expect(f.t.labels['herdr.chat']).toBe('');
 expect(f.t.pid).toBe(10);expect(f.t.foreground.pid).toBe(11);
 await c.closePrimary(alpha,'f1',request);
 expect(f.t.keep).toBe(true);expect(f.worker.state).toBe('live');expect(f.rec().pane).toBeNull();
 expect(f.commands.some(c=>['terminal.kill','tab.close','space.close'].includes(c[0])||c[1]==='send')).toBe(false);
});
test('a stale or reused primary pane cannot rename, focus or swap an unrelated tab',async()=>{
 const f=fixture(),c=f.controller;
 await c.openPrimary(alpha,'f1',request,'view1');
 const p=f.panes.find(p=>p.pane==='alpha/term');
 p.terminal='alpha/t8';
 const at=f.commands.length;
 await expect(c.openPrimary(alpha,'f1',request,'view2')).rejects.toThrow('not present');
 await expect(c.swap(alpha,'f1',request,'chat')).rejects.toThrow();
 await expect(c.closePrimary(alpha,'f1',request)).rejects.toThrow();
 expect(f.commands.slice(at).every(c=>c[0]==='hc')).toBe(true);
 const v={tab:'beta/tb',pane:'beta/p1',view:'terminal'};
 expect(()=>primaryFeatureView(alpha,f.rec(),v,f.snapshot())).toThrow();
});
test('local Features and ordinary remote Assistants still select only their own machine',()=>{
 const f=fixture();
 const local={id:'f1',space:'sp1',name:'Local'}, ordinary={...f.peer,labels:{'herdr.role':'coordinator','herdr.coordinator.space':'sp1'}};
 expect(assistantOf(f.spaces[2],[{...ordinary,address:'t7'},ordinary])).toBe(ordinary);
 expect(featureViews({...f.snapshot(),features:[local]}).byTab.get('tb')).toBe(local);
 expect(featureViews({...f.snapshot(),features:[local]}).byTab.has('beta/tb')).toBe(false);
 expect(featureActivity(local,[{...f.worker,status:'working'}]).workers).toBe(0);
});

test('new create and start intent allocates two independent IDs once and preserves exact data for retry',()=>{
 const ids=['feature-uuid','request-uuid'];const intent=newFeatureIntent({name:'Example',source:{session,message:'reply'},context:'exact'},()=>ids.shift());
 expect(intent).toMatchObject({id:'feature-uuid',request:'request-uuid',context:'exact'});
 expect(Object.isFrozen(intent)).toBe(true);expect(Object.isFrozen(intent.source)).toBe(true);
 expect(ids).toEqual([]);
});

test('exact recovered owner retains durable ID, named tab, mode, provider and account without fresh start',async()=>{
 const f=fixture(),c=f.controller;
 const opened=await c.openPrimary(alpha,'f1',request,'first-view');
 await c.swap(alpha,'f1',request,'chat');
 const saved=f.rec(),before=f.commands.length;
 f.t.pid=20;f.t.foreground={name:'bash',pid:20,cwd:folder};f.t.status=null;
 await expect(c.restore(alpha,'f1',request,{resume:false})).rejects.toThrow('not ready');
 expect(f.commands.slice(before).some(q=>q[0]==='recover')).toBe(false);
 const result=await c.restore(alpha,'f1',request);
 expect(result.record.session).toBe(saved.session);expect(result.record.home).toBe(saved.home);
 expect(result.record.launch.receipt).toEqual(saved.launch.receipt);
 expect(result.record.sessionOwner).toMatchObject({pid:20,foreground:21});
 expect(result.record.id).toBe('f1');expect(result.address).toBe('alpha/t1');
 await c.reconcile(alpha,'f1',request);
 expect(f.rec().tab).toBe('feature-tab');expect(f.rec().view).toBe('chat');
 expect(f.spaces[1].tabs.find(t=>t.id===opened.tab)).toMatchObject({name:'Named Feature',named:true});
 expect(f.commands.slice(before).filter(q=>q[0]==='recover')).toHaveLength(1);
 expect(f.commands.slice(before).some(q=>['tab.select','pane.focus','terminal.keep','tab.new'].includes(q[0]))).toBe(false);
 await c.rename(alpha,'f1','Recovered name');await c.reconcileName(alpha,'f1',request);
 expect(f.spaces[1].tabs.find(t=>t.id===opened.tab).name).toBe('Recovered name');
 await c.swap(alpha,'f1',request,'terminal');
 await c.beside(alpha,'f1',request,'alpha/base');
 await c.closePrimary(alpha,'f1',request);
 expect(f.t.keep).toBe(true);expect(f.t.pid).toBe(20);expect(f.t.foreground.pid).toBe(21);
 expect(f.requests.filter(r=>r.w.op==='fresh-start')).toHaveLength(0);
 expect(f.commands.some(q=>q[0]==='hc'&&['run','send','keys'].includes(q[1]))).toBe(false);
 console.log('Recovered session: same named tab and Feature ID, exact new foreground, isolated Beside and close, no fresh start or replay.');
});

test('offline and a replaced route retain stale rows; retry verifies original owner only',async()=>{
 const f=fixture(),c=f.controller;
 await c.verifiedOwner(alpha,'f1',request);
 expect((await c.list(alpha)).status).toBe('ok');
 f.link.state='offline';const stale=await c.list(alpha);
 expect(stale.stale).toBe(true);expect(stale.features[0].session).toBe(session);
 await expect(c.restore(alpha,'f1',request)).rejects.toThrow();
 f.link.state='connected';f.link.id='foreign-core';
 await expect(c.restore(alpha,'f1',request)).rejects.toThrow('owner changed');
 expect((await c.list(alpha)).stale).toBe(true);
 f.link.id=alpha.owner;
 expect((await c.restore(alpha,'f1',request)).record.session).toBe(session);
 expect((await c.list(alpha)).stale).toBe(false);
 expect(f.commands.some(q=>q[0]==='recover')).toBe(false);
});

test('late catalog response with changed foreground or stale provider label never opens or focuses',async()=>{
 for(const change of [f=>f.t.foreground.pid++,f=>{const r=JSON.parse(f.t.labels['herdr.resume']);r.session='different';f.t.labels['herdr.resume']=JSON.stringify(r);},f=>{const r=JSON.parse(f.t.labels['herdr.resume']);r.argv=['codex'];f.t.labels['herdr.resume']=JSON.stringify(r);},f=>f.link.id='replaced']){
  const f=fixture(),c=f.controller,call=f.io.catalog.call.bind(f.io.catalog);
  f.io.catalog.call=async(...args)=>{const r=await call(...args);if(args[1]==='session-sync')change(f);return r;};
  await expect(c.openPrimary(alpha,'f1',request,'late')).rejects.toThrow();
  expect(f.commands.some(q=>['tab.new','terminal.keep','tab.select','pane.focus'].includes(q[0]))).toBe(false);
 }
});

test('abandoned reservation cancels only before dispatch, uncertain open never replays',async()=>{
 const f=fixture(),c=f.controller;
 await c.verifiedOwner(alpha,'f1',request);
 await c.call(alpha,'view-reserve',{id:'f1',request,revision:0,token:'abandoned',claim:1});
 const observed=await c.reconcile(alpha,'f1',request);
 expect(observed.view).toBeNull();expect(f.rec().viewPending).toBeUndefined();
 await c.call(alpha,'view-reserve',{id:'f1',request,revision:1,token:'dispatched',claim:1});
 await c.call(alpha,'view-dispatch',{id:'f1',request,revision:1,token:'dispatched'});
 expect((await c.reconcile(alpha,'f1',request)).uncertainView).toBe(true);
 await expect(c.openPrimary(alpha,'f1',request,'no-replay')).rejects.toThrow('already opening');
 expect(f.commands.some(q=>q[0]==='terminal.keep'||q[0]==='tab.new')).toBe(false);
 // Late exact layout observation binds the original claim, without opening or focusing.
 f.spaces[1].tabs.push({id:'alpha/feature-tab',name:'Retained',named:true});
 f.panes.push({pane:'alpha/term',tab:'alpha/feature-tab',terminal:'alpha/t1'});
 f.setObserved({pane:'term',tab:'feature-tab',view:'terminal'});
 await c.reconcile(alpha,'f1',request);
 expect(f.rec().viewPending).toBeUndefined();expect(f.rec().tab).toBe('feature-tab');
 expect(f.commands.some(q=>['tab.select','pane.focus','terminal.keep'].includes(q[0]))).toBe(false);
});

test('explicit interrupted swap finishes the exact old/new views in the named tab; final tab cannot close',async()=>{
 const f=fixture(),c=f.controller;
 const original=await c.openPrimary(alpha,'f1',request,'initial');
 f.panes.push({pane:'alpha/chat',tab:original.tab,mod:'chat'});
 f.setObserved([{tab:'feature-tab',pane:'term',view:'terminal'},{tab:'feature-tab',pane:'chat',view:'chat'}]);
 await expect(c.reconcile(alpha,'f1',request)).rejects.toThrow('replacement is interrupted');
 const view=await c.swap(alpha,'f1',request,'chat',original);
 expect(view).toMatchObject({pane:'alpha/chat',tab:original.tab});
 expect(f.t.keep).toBe(true);expect(f.commands.filter(q=>q[0]==='pane.split')).toHaveLength(0);
 f.spaces[1].tabs=f.spaces[1].tabs.filter(t=>t.id===original.tab);
 f.panes.splice(f.panes.findIndex(p=>p.pane==='alpha/base'),1);
 await expect(c.closePrimary(alpha,'f1',request,view)).rejects.toThrow('Keep another tab');
 expect(f.panes.some(p=>p.pane==='alpha/chat')).toBe(true);
});


test('manual Feature Refresh uses only the already-captured owner and read-only view check',async()=>{
 const f=fixture(),c=f.controller;
 await c.openPrimary(alpha,'f1',request,'once');await c.swap(alpha,'f1',request,'chat');
 const n=f.requests.length,commands=f.commands.length,row=f.rec(),label=f.t.labels['herdr.resume'];
 const r=await c.primary(alpha,'f1',request,false,true);
 expect(r.view.view).toBe('chat');expect(f.rec()).toBe(row);expect(f.t.labels['herdr.resume']).toBe(label);
 const ops=f.requests.slice(n).map(r=>r.w.op);expect(ops).toEqual(['get','session-check','view-find']);expect(f.requests.at(-1).w.checkOnly).toBe(true);
 expect(f.commands.slice(commands).every(q=>q[0]==='hc')).toBe(true);
 f.t.foreground.pid=12;await expect(c.primary(alpha,'f1',request,false,true)).rejects.toThrow('not verified');
 expect(f.rec()).toBe(row);
});


test('an old helper cannot start a native Feature or recover a captured shell via generic recovery',async()=>{
 const f=fixture(),c=f.controller;
 await c.verifiedOwner(alpha,'f1',request);
 const call=f.io.catalog.call.bind(f.io.catalog);
 f.io.catalog.call=async(...args)=>{const r=await call(...args);if(args[1]==='capabilities'){const {nativeSession,...old}=r;return old;}return r;};
 await expect(c.start(alpha,'f1',request)).rejects.toMatchObject({status:'unsupported'});
 f.t.pid=20;f.t.foreground={name:'bash',pid:20,cwd:folder};f.t.status=null;
 await expect(c.restore(alpha,'f1',request)).rejects.toMatchObject({status:'unsupported'});
 expect(f.requests.some(r=>r.w.op==='fresh-start')).toBe(false);expect(f.commands.some(q=>q[0]==='recover')).toBe(false);
});

// Stage 5: native + and reply use the same immutable create/start request as
// web. An older helper must not get a weaker unbound create or startup.
test('integrated native create binds the original request before any start',async()=>{
 const f=fixture(),c=f.controller;
 const original=f.io.catalog.call.bind(f.io.catalog);
 f.io.catalog.call=async(...args)=>{
  const r=await original(...args);
  if(args[1]==='capabilities')return {...r,nativeTasks:1,webIntent:1};
  if(args[1]==='create-native')return {...r,launchIntent:args[2].request};
  return r;
 };
 const intent={id:'f1',request:'native-request',name:'From plus'};
 const created=await c.create(alpha,intent);
 expect(f.requests.at(-1).w.request).toBe(intent.request);
 expect(created.launchIntent).toBe(intent.request);
});

test('stage 3-only helper cannot create or claim a new integrated Feature',async()=>{
 const f=fixture(),c=f.controller;
 const call=f.io.catalog.call.bind(f.io.catalog);
 f.io.catalog.call=async(...args)=>{const r=await call(...args);if(args[1]==='capabilities'){const {nativeTasks,webIntent,...old}=r;return old;}return r;};
 // The helper predates the integrated intent and task capability.
 await expect(c.create(alpha,{id:'f1',request:'native-request',name:'New'})).rejects.toMatchObject({status:'unsupported'});
 await expect(c.start(alpha,'f1',request)).rejects.toMatchObject({status:'unsupported'});
 expect(f.requests.some(r=>['create-native','fresh-start'].includes(r.w.op))).toBe(false);
});

// The linked gate remains unchanged; this is the owner's explicitly recorded
// same-session successor contract, not a new Feature creation or recovery.
test('verified stopped Feature successor retains original receipt and checks current owner',async()=>{
 const f=fixture(),c=f.controller;
 await c.start(alpha,'f1',request);
 const saved=f.rec(),prior=saved.sessionOwner;
 f.t.address='alpha/t12';f.t.created_ms=200;f.t.pid=300;f.t.foreground.pid=301;
 const {binding,...stamp}=terminalStamp(f.t),current={...stamp,address:'t12'};
 const resumed={...saved,terminal:'t12',sessionOwner:current,rebootSuccessors:[{from:prior,receipt:current,session,plan:'plan1',target:'a'.repeat(64),stopped:{reason:'killed'}}]};
 let capture=JSON.parse(f.t.labels['herdr.resume']);capture={...capture,created:200,pid:300,agent_pid:301};f.t.labels['herdr.resume']=JSON.stringify(capture);
 f.setRecord(resumed);
 const live=await c.verifiedOwner(alpha,'f1',request,null,true);
 expect(live.address).toBe('alpha/t12');expect(live.record.launch.receipt).toEqual(saved.launch.receipt);
 expect(live.record.session).toBe(saved.session);
 f.setRecord({...resumed,rebootSuccessors:[]});await expect(c.verifiedOwner(alpha,'f1',request,null,true)).rejects.toThrow('not verified');
 expect(f.commands.some(c=>['run','send','keys'].includes(c[1]))).toBe(false);
});
