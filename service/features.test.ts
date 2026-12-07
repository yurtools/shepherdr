import { beforeEach, expect, mock, test } from 'bun:test';
import { fakeHerdr } from './fake-herdr';
import {fakeGpuiKit,fakeGpuiBase} from './fake-gpui';
mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase());
let calls:any[],ps:any[],ts:any[],ss:any[],rows:any[],state:Map<string,any>,focusSpace:string;
const ok=(value:any={})=>({code:0,stdout:JSON.stringify(value),stderr:''});
function launch(args:string[]){
 const labels=Object.fromEntries(args.flatMap((a,i)=>a==='--label'?[args[i+1].split(/=(.*)/s).slice(0,2)]:[]));
 ts.push({address:'t-new',state:'live',created_ms:11,pid:22,foreground:{pid:23,name:'codex'},labels,keep:true});
 return {address:'t-new',first_message:{sent:true}};
}
mock.module('herdr',()=>fakeHerdr({appHome:()=>'/app',home:()=>'/person',spaces:()=>ss,panes:()=>ps,terminals:()=>ts,focused:()=>({space:focusSpace}),
 shared:(k:string)=>state.get(k),setShared:(k:string,v:any)=>state.set(k,v),run:(cmd:string,args:any)=>calls.push([cmd,args]),openOverlay:(spec:any)=>calls.push(['overlay',spec]),
 hc:async(args:any)=>{
  calls.push(['hc',args]);
  if(args[0]==='label'){
   const owner=ts.find(t=>t.address===args[1]);
   if(owner)for(const field of args.slice(2)){const at=field.indexOf('=');owner.labels[field.slice(0,at)]=field.slice(at+1);}
  }
  return ok(args[0]==='run'?launch(args):args[0]==='ls'?{terminals:ts}:args[0]==='get'?ts.find(t=>t.address===args[1])??{}:{});
 },
 exec:async(bin:string,args:string[])=>{
  calls.push([bin,args]);
  if(bin==='sh'&&args[2]==='managed-admission'){
   const req=JSON.parse(args[3]),owner='fixture-owner';
   if(req.op==='claim')return ok({version:1,admissionMode:"scoped",owner,epoch:0,token:'fixture'});
   if(req.op==='dispatch'){
    calls.push(['hc',req.argv]);
    return ok({version:1,admissionMode:"scoped",owner,epoch:0,result:ok(launch(req.argv))});
   }
   return ok({version:1,admissionMode:"scoped",owner,epoch:0});
  }
  if(args[1]==='feature-get'){const p=JSON.parse(args[2]);return ok(rows.find(r=>r.id===p.id));}
  if(args[1]==='feature-update'){const p=JSON.parse(args[2]);rows=rows.map(r=>r.id===p.id?{...r,...p}:r);return ok(rows.find(r=>r.id===p.id));}
  if(bin==='herdr-app'){
   const p=JSON.parse(args[2]);
   if(args[1]==='space.select')focusSpace=p.id;
   if(args[1]==='terminal.keep'){
    ss.find(s=>s.id===focusSpace).tabs.push({id:'feature-tab',panes:1});
    ps.push({pane:'feature-pane',tab:'feature-tab',terminal:p.terminal});
    return ok({pane:'feature-pane',pending:true});
   }
   return ok({tab:'feature-tab',pane:'feature-pane'});
  }
  return ok({features:rows});
 }}));
const {openFeature,featureSettings,startFeature,watchFeatures,executeNativeFeature,refreshLinkedFeatures}=await import('../mods/workspace-launchers/features.js');
const {nativeFeatureDraftKey}=await import('../mods/workspace-launchers/native-feature-routing.js');
beforeEach(()=>{calls=[];ps=[];ts=[];ss=[{id:'space',tabs:[]}];rows=[{...record}];state=new Map();focusSpace='space';});
const record:any={id:'stable-feature',space:'space',name:'Browser tabs',created:123,status:'active',folder:'/repo',settings:{agent:'codex',profile:'account-two'},session:'saved-id',home:'/account-two',argv:['env','CODEX_HOME=/account-two','codex']};
test('a feature opens with its persistent identity, original account and resumable record',async()=>{
 await openFeature(record);
 const args=JSON.parse(calls.find(c=>c[0]==='herdr-app'&&c[1][1]==='terminal.keep')[1][2]);
 expect(calls.some(c=>c[0]==='herdr-app'&&c[1][1]==='terminal.keep')).toBe(true);
 expect(args).toEqual({terminal:'t-new',place:'tab'});
 const launch=calls.find(c=>c[0]==='hc'&&c[1][0]==='run')[1];expect(launch).toContain('CODEX_HOME=/account-two');expect(launch).toContain('saved-id');expect(launch).toContain('herdr.feature=stable-feature');
 expect(state.get('coordinator.slots')['feature-stable-feature']).toMatchObject({feature:'stable-feature',pane:'feature-pane'});
});
test('clicking a running feature focuses its existing view without launching a duplicate',async()=>{
 ts=[{address:'t-feature',state:'live',program:{agent:true},labels:{'herdr.feature':'stable-feature','herdr.role':'feature','herdr.coordinator.space':'space','herdr.chat':'p-feature'}}];
 ps=[{pane:'p-feature',mod:'chat',tab:'old-tab'}];ss[0].tabs=[{id:'old-tab'}];
 await openFeature(record);expect(calls.some(c=>c[0]==='herdr-app')).toBe(false);expect(calls).toContainEqual(['pane.focus',{pane:'p-feature'}]);
 expect(calls).toContainEqual(['tab.rename',{id:'old-tab',name:record.name}]);
});
test('a closed view reattaches the same live Feature Assistant',async()=>{
 ts=[{address:'t-feature',state:'live',created_ms:11,pid:22,program:{agent:true},labels:{'herdr.feature':'stable-feature','herdr.role':'feature','herdr.coordinator.space':'space'}}];
 await openFeature(record);expect(calls.find(c=>c[0]==='hc'&&c[1][0]==='label')[1]).toContain('t-feature');expect(calls.find(c=>c[0]==='hc'&&c[1][0]==='label')[1]).toContain('herdr.chat=');
});
test('a stopped feature resumes in its existing pane rather than creating a second tab',async()=>{
 ps=[{pane:'old-pane',mod:'chat',tab:'old-tab'}];ss[0].tabs=[{id:'old-tab',name:'Codex'}];
 state.set('coordinator.slots',{'feature-stable-feature':{space:'space',feature:record.id,pane:'old-pane',tab:'old-tab'}});
 await openFeature({...record,pane:'obsolete-pane'});
 expect(calls.some(c=>c[0]==='herdr-app')).toBe(false);expect(state.get('workspace.feature.resume').record.id).toBe(record.id);
 expect(calls).toContainEqual(['tab.rename',{id:'old-tab',name:record.name}]);
});

function fixture(name='t55') {
 ss[0].tabs=[{id:'current-tab',name,named:false}];ps=[{pane:'current-pane',mod:'chat',tab:'current-tab'}];
 ts=[{address:'fixture-agent',state:'live',program:{agent:true},labels:{'herdr.feature':record.id,'herdr.role':'feature','herdr.chat':'current-pane'}}];
}
async function watcher() {
 const timers=new Map<number,any>(),pending:Promise<any>[]=[];
 const cx:any={timer:{every:(ms:number,f:any)=>timers.set(ms,f)},notify(){},spawn:(f:any)=>{const p=Promise.resolve(f(cx));pending.push(p);return p;}};
 watchFeatures(cx,(e:any)=>{throw e;});await Promise.all(pending);
 return async(ms=2000)=>{timers.get(ms)(cx);await Promise.all(pending);};
}
test('initial load repairs a terminal address even though the durable feature name never changed',async()=>{
 fixture();await watcher();expect(calls).toContainEqual(['tab.rename',{id:'current-tab',name:record.name}]);
 expect(state.get('workspace.features')).toEqual(rows);
});
test('unchanged records repair Codex drift and do not send repeated renames while the host catches up',async()=>{
 fixture();state.set('workspace.features',rows);const tick=await watcher();calls=[];
 ss[0].tabs[0].name='Codex';await tick();expect(calls).toContainEqual(['tab.rename',{id:'current-tab',name:record.name}]);
 calls=[];await tick();await tick();expect(calls.filter(c=>c[0]==='tab.rename')).toEqual([]);
 ss[0].tabs[0]={id:'current-tab',name:record.name,named:true};await tick();calls=[];
 ss[0].tabs[0].name='t55';await tick();expect(calls.filter(c=>c[0]==='tab.rename')).toHaveLength(1);
});
test('a feature rename follows current identity, never the obsolete stored tab',async()=>{
 fixture();ss[0].tabs.push({id:'obsolete-tab',name:'My terminal',named:true});ps.push({pane:'obsolete-pane',tab:'obsolete-tab',terminal:'shell'});
 state.set('workspace.features',rows);rows=[{...record,tab:'obsolete-tab',pane:'obsolete-pane',name:'Renamed feature'}];
 await watcher();expect(calls.filter(c=>c[0]==='tab.rename')).toEqual([['tab.rename',{id:'current-tab',name:'Renamed feature'}]]);
});
test('reopening a stale saved binding creates a feature view instead of claiming an unrelated chat',async()=>{
 ss[0].tabs=[{id:'unrelated-tab',name:'Manual name'}];ps=[{pane:'reused-pane',mod:'chat',tab:'unrelated-tab'}];
 await openFeature({...record,tab:'unrelated-tab',pane:'reused-pane'});
 expect(calls.some(c=>c[0]==='herdr-app')).toBe(true);expect(calls.some(c=>c[0]==='pane.focus'&&c[1].pane==='reused-pane')).toBe(false);
 expect(calls.filter(c=>c[0]==='tab.rename')).toEqual([]);
});
test('feature Rename requests change the canonical name before any tab reconciliation',async()=>{
 fixture();const tick=await watcher();calls=[];
 state.set('workspace.feature.request',{rename:{id:record.id,name:'New feature name'},nonce:1,at:Date.now()});await tick(150);
 expect(rows[0].name).toBe('New feature name');expect(state.get('workspace.features')[0].name).toBe('New feature name');
 expect(calls).toContainEqual(['tab.rename',{id:'current-tab',name:'New feature name'}]);
 expect(calls.some(c=>c[0]==='herdr-app')).toBe(false);
});

test('Feature Assistant account choices override the Assistant account, including an explicit primary account',()=>{
 const base={agent:'codex',profile:'codex-account-2',model:'gpt-model'};
 expect(featureSettings({coordinator:base})).toEqual(base);
 expect(featureSettings({coordinator:base,feature:{agent:'codex',model:'other'}})).toEqual({agent:'codex',model:'other'});
 expect(featureSettings({coordinator:{agent:'codex'},feature:base}).profile).toBe('codex-account-2');
});

test('Start feature uses a compact form instead of the launcher-manager dimensions',()=>{
 startFeature(ss[0]);expect(calls).toContainEqual(['overlay',expect.objectContaining({mod:'workspace-launchers',kind:'dialog',frame:'none',width:460,height:240,props:{mode:'feature',space:'space'}})]);
});

 test('remote Feature guard still refuses before creating a view or launching an agent',async()=>{
  ss=[{id:'peer/space',machine:'peer',tabs:[]}];
  await expect(openFeature({...record,space:'peer/space'})).rejects.toThrow('local spaces');
  expect(calls).toEqual([]);
 });

test('the linked plus and reply entry points cannot queue legacy creation, even with a valid context',()=>{
  const peer={id:'peer/space',machine:'peer',tabs:[]};
  ss=[peer];
  startFeature(peer);
  startFeature(peer,'A real reply',{session:'session',message:'reply'});
  expect(calls.some(c=>c[0]==='overlay')).toBe(false);
  expect(state.get('workspace.feature.request')).toBeUndefined();
});

test('a native owner claim cannot enter the legacy local launch path on its owner window',async()=>{
  await expect(openFeature({...record,creation:'native-digest',started:false,session:null})).rejects.toThrow('local spaces');
  expect(calls).toEqual([]);
});


test('source native open/change requests keep exact scope and view targets and do not focus after selection changes',async()=>{
 const scope={machine:'peer',owner:'core-peer',space:'space'},calls:any[]=[];
 const view={tab:'peer/tab',pane:'peer/pane',address:'peer/t1',view:'terminal'};
 const c:any={restore:async(...a:any[])=>calls.push(['restore',...a]),reconcile:async(...a:any[])=>{calls.push(['reconcile',...a]);return {view};},
  openPrimary:async(...a:any[])=>calls.push(['open',...a]),primary:async(...a:any[])=>({view}),swap:async(...a:any[])=>calls.push(['swap',...a])};
 const action={scope,id:'same-id',request:'claim',terminal:'peer/t1',pane:'peer/pane',tab:'peer/tab',token:'once',selection:'selected'};
 await executeNativeFeature({...action,type:'open'},c,()=>'other-tab');
 expect(calls.map(x=>x[0])).toEqual(['restore','reconcile']);
 await executeNativeFeature({...action,type:'swap',mode:'chat'},c,()=>'selected');
 expect(calls.at(-1).slice(0,6)).toEqual(['swap',scope,'same-id','claim','chat',view]);
 await expect(executeNativeFeature({...action,pane:'peer/reused',type:'swap',mode:'chat'},c,()=>'selected')).rejects.toThrow('original Feature view changed');
 expect(calls.filter(x=>x[0]==='swap')).toHaveLength(1);
});

test('a late scoped native list cannot replace a newer route/core observation, and offline is not empty',async()=>{
 const space={id:'peer/space',machine:'peer'},scope1={machine:'peer',owner:'owner-one',space:'space'},scope2={...scope1,owner:'owner-two'};
 let owner='owner-one',offline=false,resolveOld:any;
 const hc=async()=>({code:0,stdout:JSON.stringify({machines:[{name:'peer',state:offline?'offline':'connected',id:owner}]})});
 let started=false;const c:any={list:async(s:any)=>s.owner==='owner-one'?await new Promise(r=>{resolveOld=r;started=true;}):{status:'ok',stale:false,features:[{id:'same-id',name:'Owner two',log:'/owner-only/sessions/log',home:'/owner-only/home',argv:['codex'],context:'private context'}],fetchedAt:2}};
 const older=refreshLinkedFeatures(space,c,hc);while(!started)await Promise.resolve();
 owner='owner-two';const latest=await refreshLinkedFeatures(space,c,hc);
 expect(latest.scope).toEqual(scope2);resolveOld({status:'ok',stale:false,features:[{id:'same-id',name:'Owner one'}],fetchedAt:1});await older;
 expect(state.get('workspace.linked-features')[space.id].scope).toEqual(scope2);
 expect(state.get('workspace.linked-features')[space.id].features[0].name).toBe('Owner two');
 expect(state.get('workspace.linked-features')[space.id].features[0]).not.toHaveProperty('log');
 expect(state.get('workspace.linked-features')[space.id].features[0]).not.toHaveProperty('home');
 expect(state.get('workspace.linked-features')[space.id].features[0]).not.toHaveProperty('context');
 offline=true;const unavailable=await refreshLinkedFeatures(space,c,hc);expect(unavailable.stale).toBe(true);expect(unavailable.features[0].name).toBe('Owner two');
});


test('Feature drafts stay with durable owner, bare space and ID across recovered terminal and alias, not a local twin',()=>{
 const binding={owner:'core-a',space:'same-space',id:'same-feature',request:'request',terminal:'t1'};
 const key=nativeFeatureDraftKey(binding);
 expect(key).toMatch(/^native-feature-[0-9a-f]{64}$/);
 expect(nativeFeatureDraftKey({...binding,terminal:'t99'})).toBe(key);
 expect(nativeFeatureDraftKey({...binding,owner:'core-b'})).not.toBe(key);
 expect(nativeFeatureDraftKey({...binding,space:'other-space'})).not.toBe(key);
 expect(nativeFeatureDraftKey({owner:'o'.repeat(128),space:'s'.repeat(128),id:'f'.repeat(128)})?.length).toBeLessThan(100);
});
