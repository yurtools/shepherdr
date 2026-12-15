import {expect,test} from 'bun:test';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Compat} from './compat';
import {webFeatures} from './web-features';
import {REMOTE_FEATURES_ENABLED} from '../core/feature-launch.js';
import {featureRoute} from '../web/shared/feature-route';
import {inReviewScope} from '../core/review.js';
import {act} from './actions';

import {fixture,a,b,folder,session,path,id,request,newId,newRequest,key,betaKey,reply} from '../test/fixtures/remote-feature-web-owner';

test('factory and public action remain gated, not a client-supplied opt-in',async()=>{
 expect(REMOTE_FEATURES_ENABLED).toBe(false);expect(webFeatures({} as any,new Compat(),()=>{})).toBeNull();
 await expect(act({} as any,{type:'feature-create',target:a,enable:true},new Compat())).rejects.toThrow('local spaces only');
});

test('durable web view isolates twin records and exact task review; native view claim is untouched',async()=>{
 const f=fixture();await Promise.all([f.features.refresh(a),f.features.refresh(b)]);
 const snap=f.snap(), alpha=snap.places.find(p=>p.id==='alpha/sp1')!,beta=snap.places.find(p=>p.id==='beta/sp1')!;
 expect(alpha.tabs?.[0]).toMatchObject({term:key,name:'Alpha feature',feature:{state:'running'}});
 expect(beta.tabs?.[0]).toMatchObject({term:betaKey,name:'Beta feature'});
 expect(snap.places.find(p=>p.id==='sp1')?.tabs).toBeUndefined();
 const scoped=f.features.taskScope(key)!;
 expect(f.compat.featureRows(scoped).map(r=>r.title)).toEqual(['alpha task']);
 expect(snap.tasks.filter(t=>inReviewScope(alpha.tabs![0].reviewScope,{...t,space:t.reviewSpace,machine:t.reviewMachine,folder:t.taskFolder})).map(t=>t.id)).toEqual(['alpha:SAME-1']);
 expect(snap.tasks.filter(t=>inReviewScope(alpha.reviewScope,{...t,space:t.reviewSpace,machine:t.reviewMachine,folder:t.taskFolder})).map(t=>t.id)).toEqual(['alpha:SAME-1','alpha:SAME-2']);
 await f.features.action({type:'feature-rename',key,name:'Renamed alpha'});await f.features.action({type:'feature-status',key,status:'completed'});
 expect(f.features.tabs('alpha/sp1')[0]).toMatchObject({name:'Renamed alpha',feature:{status:'completed'}});
 expect(f.features.tabs('beta/sp1')[0].name).toBe('Beta feature');expect((f.alphaRow as any).viewPending).toBe('host-token');expect(f.calls.some(x=>x.w.op.startsWith('view-'))).toBe(false);
});

test('late listing cannot replace another core or resurrect offline ownership; reconnect retains same route',async()=>{
 const f=fixture();await f.features.refresh(a);expect(f.features.addr(key)).toBe('alpha/t1');
 let release!:()=>void;f.delay(new Promise<void>(r=>release=r));const old=f.features.refresh(a);await Bun.sleep(5);
 f.links[0].state='offline';f.snap();release();await old;
 expect(f.features.tabs('alpha/sp1')[0].feature?.stale).toBe(true);expect(f.features.addr(key)).toBeNull();
 f.delay(null);f.links[0].state='connected';f.snap();await f.features.refresh(a);expect(f.features.addr(key)).toBe('alpha/t1');
 f.links[0].id='replacement-core';f.snap();expect(f.features.addr(key)).toBeNull();await expect(f.features.verify(key)).rejects.toThrow();
});

test('chosen reply once, lost create and lost start reconcile original request; wrong helper, profile and stale reply refuse',async()=>{
 const f=fixture(), body={type:'feature-create',target:a,id:newId,request:newRequest,name:'From reply',source:{chat:'p:alpha:sp1',history:'h1',message:'chosen',text:reply.text}};
 f.setCap(false);await expect(f.features.action(body)).rejects.toThrow('compatible integrated Feature helper');expect(f.launches).toEqual([]);
 f.setCap(true);await expect(f.features.action({...body,source:{...body.source,text:'Stale'}})).rejects.toThrow('selected reply changed');
 f.loseCreate();await expect(f.features.action(body)).rejects.toThrow('lost create result');
 const create=f.calls.find(x=>x.w.op==='create-native');expect(create.on).toBe('alpha');expect(create.w.context.match(/Chosen objective/g)).toHaveLength(1);expect(create.w.context).toContain('Earlier context');expect(create.w.context).not.toContain('Not selected');
 f.reader.conv.items=[];f.setRefused('Assigned account unavailable');await expect(f.features.action({...body,source:undefined,reconcileOnly:true})).rejects.toThrow('Assigned account unavailable');expect(f.launches).toEqual([]);
 f.setRefused('');f.loseStart();await expect(f.features.action({...body,source:undefined,reconcileOnly:true})).rejects.toThrow('lost start result');
 expect(await f.features.action({...body,source:undefined,reconcileOnly:true})).toMatchObject({key:featureRoute({...a,id:newId}),state:'running'});
 expect(f.launches).toEqual([newId]);expect(f.calls.filter(x=>x.w.op==='create-native')).toHaveLength(1);expect(f.calls.some(x=>x.w.op.startsWith('view-'))).toBe(false);
});

test('guarded send targets original account and foreground; a retained Bash or reused address cannot receive it',async()=>{
 const f=fixture();await f.features.refresh(a);
 const reader={kind:'codex',pid:11,path,historyKey:'same-history'};
 await expect(f.features.delivery(key,f.hub,reader,'stale')).rejects.toThrow();
 await expect(f.features.delivery(key,f.hub,{...reader,path:path.replace('/account/','/different/')},reader.historyKey)).rejects.toThrow();
 const {io,address}=await f.features.delivery(key,f.hub,reader,reader.historyKey);expect(address).toBe('alpha/t1');
 expect((await io.hc(['send',address,'person message'])).code).toBe(0);expect(f.sends).toEqual([['alpha/t1','person message','idle']]);
 f.alphaTerm.foreground={name:'bash',pid:26,cwd:folder};f.alphaTerm.status={state:'idle'};
 expect((await io.hc(['send',address,'must not arrive'])).code).not.toBe(0);expect(f.sends).toHaveLength(1);
 await f.features.refresh(a);expect(f.features.addr(key)).toBeNull();expect(f.features.tabs('alpha/sp1')[0].term).toBe(key);
 expect(f.features.addr(betaKey)).toBeNull();await f.features.refresh(b);expect(f.features.addr(betaKey)).toBe('beta/t1');
});

test('exact worker terminal drill-in refuses a local twin, changed binding, or reused foreground',async()=>{
 const f=fixture();await f.features.refresh(a);
 // Publish a new owner observation, rather than editing Compat's projection.
 const row:any=f.taskRows.find(r=>r.machine==='alpha'&&r.id===1)!;
 row.worker='alpha/t5';row.agents=[{address:'t5'}];row.section='needs';row.needs='asks';row.started=1000;
 const term:any={address:'alpha/t5',state:'live',created_ms:55,pid:50,cwd:folder,foreground:{name:'codex',pid:51,cwd:folder},status:{app:'codex',state:'blocked'},labels:{'herdr.task':'project#1','herdr.task.space':'sp1','herdr.feature':'f1','herdr.feature.binding':JSON.stringify(row.featureOwner)}};
 f.terms.set(term.address,term);f.snap();
 expect(await f.features.verifyWorker('alpha:SAME-1')).toMatchObject({address:'alpha/t5'});
 const reader={kind:'codex',machine:'alpha',path,pid:11,historyKey:'h',start:0,conv:{items:[]}};
 const chat=f.compat.chat(key,reader,f.alphaTerm);
 const copied=chat.messages.find(m=>m.id==='worker-unavailable:alpha:SAME-1');
 expect(copied?.news?.task).toBe('alpha:SAME-1');expect(copied?.question).toBeUndefined();
 term.labels['herdr.feature.binding']=JSON.stringify({...row.featureOwner,owner:'local'});
 await expect(f.features.verifyWorker('alpha:SAME-1')).rejects.toThrow('worker changed');
 term.labels['herdr.feature.binding']=JSON.stringify(row.featureOwner);term.foreground.name='bash';
 await expect(f.features.verifyWorker('alpha:SAME-1')).rejects.toThrow('worker changed');
});

test('explicit web reopen restores the original kept session; reconnect never invokes recovery or follows a stale address',async()=>{
 const f=fixture();await f.features.refresh(a);
 const first=await f.features.verify(key), oldSession=first.record.session, oldHome=first.record.home;
 // Simulate an obsolete cached address; exact verification follows the
 // owner record, not the web projection. Do not attach the stale address.
 f.features.entry(key)!.live!.address='alpha/t99';
 expect((await f.features.verify(key)).address).toBe('alpha/t1');
 await f.features.refresh(a);expect(f.features.addr(key)).toBe('alpha/t1');
 f.alphaTerm.foreground={name:'bash',pid:25,cwd:folder};f.alphaTerm.status={state:'idle'};
 await f.features.refresh(a);expect(f.features.addr(key)).toBeNull();expect(f.recoveries).toEqual([]);
 await f.features.action({type:'feature-reopen',key});
 const current=await f.features.verify(key);expect(current.record.session).toBe(oldSession);expect(current.record.home).toBe(oldHome);expect(current.stamp.foreground).toBe(31);expect(f.features.addr(key)).toBe('alpha/t1');
 expect(f.features.tabs('alpha/sp1')[0].term).toBe(key);expect(f.recoveries).toHaveLength(1);expect(f.launches).toEqual([]);
 await f.features.action({type:'feature-reopen',key});expect(f.recoveries).toHaveLength(1);
});

test('missing owner layout and a foreign space cannot create a controller fallback row',async()=>{
 const f=fixture(),body={type:'feature-create',target:a,id:newId,request:newRequest,name:'Named feature'};
 await expect(f.features.action({...body,target:{...a,space:'other'}})).rejects.toThrow('owner or space');
 f.setLayout(false);await expect(f.features.action(body)).rejects.toThrow('no saved space layout');
 expect(f.launches).toEqual([]);expect(f.calls.every(x=>x.on==='alpha')).toBe(true);
});


test('late exact reply verification refuses a source row edited before the owner write',async()=>{
 const f=fixture();let release!:()=>void;f.delayReply(new Promise<void>(r=>release=r));
 const pending=f.features.action({type:'feature-create',target:a,id:newId,request:newRequest,name:'Chosen work',source:{chat:'p:alpha:sp1',history:'h1',message:'chosen',text:reply.text}});
 await Bun.sleep(5);f.reader.conv.items=f.reader.conv.items.map(x=>x.id==='chosen'?{...x,text:'Changed reply'}:x);release();
 await expect(pending).rejects.toThrow('reply changed');
 expect(f.calls.some(x=>x.w.op==='create-native')).toBe(false);expect(f.launches).toEqual([]);
});

test('a helper failure without its own cache cannot erase the service’s last known Feature',async()=>{
 const f=fixture();await f.features.refresh(a);
 const call=f.controller.list.bind(f.controller);
 f.controller.list=async()=>({status:'unsupported',stale:false,features:null,fetchedAt:null,error:'Older helper'});
 await f.features.refresh(a);
 expect(f.features.addr(key)).toBeNull();
 expect(f.features.tabs('alpha/sp1')[0]).toMatchObject({term:key,feature:{stale:true,state:'unavailable'}});
 expect(f.features.listing('alpha/sp1')).toMatchObject({status:'unsupported',stale:true});
 f.controller.list=async()=>({status:'error',stale:true,features:[],fetchedAt:null,error:'Failed cached empty result'});
 await f.features.refresh(a);
 expect(f.features.addr(key)).toBeNull();
 expect(f.features.tabs('alpha/sp1')[0]).toMatchObject({term:key,feature:{stale:true,state:'unavailable'}});
 f.controller.list=call;await f.features.refresh(a);
 expect(f.features.addr(key)).toBe('alpha/t1');
});

test('a Feature send cannot outlive the selected reader history or a link disconnect',async()=>{
 const f=fixture();await f.features.refresh(a);
 const reader={kind:'codex',pid:11,path,historyKey:'selected',epoch:1};
 const first=await f.features.delivery(key,f.hub,reader,'selected');
 reader.historyKey='replacement';
 expect((await first.io.hc(['send',first.address,'old draft'])).code).not.toBe(0);
 expect(f.sends).toEqual([]);
 const second=await f.features.delivery(key,f.hub,reader,'replacement');
 f.links[0].state='offline';f.snap();
 f.links[0].state='connected';f.snap();await f.features.refresh(a);
 expect((await second.io.hc(['send',second.address,'old connection'])).code).not.toBe(0);
 expect(f.sends).toEqual([]);
 const third=await f.features.delivery(key,f.hub,reader,'replacement');
 expect((await third.io.hc(['send',third.address,'explicit retry'])).code).toBe(0);
 expect(f.sends).toEqual([['alpha/t1','explicit retry','idle']]);
});

test('an uncertain Feature send receipt must never replay the same outbox request',async()=>{
 const data=process.env.SHEPHERDR_DATA;
 // The root suite includes other fixtures that replace and remove their
 // SHEPHERDR_DATA. The actual receipt ledger needs its own existing folder.
 process.env.SHEPHERDR_DATA=mkdtempSync(join(tmpdir(),'feature-send-receipt-'));
 try{
  const f=fixture();await f.features.refresh(a);
  f.compat.reader=(addr:string)=>addr==='alpha/t1'?{kind:'codex',pid:11,path,historyKey:'exact',epoch:1}:null;
  let dispatched=0;
  f.hub.send=async()=>{dispatched++;return {code:1,stdout:'',stderr:'Lost the delivery receipt'};};
  const body={type:'send',chat:key,text:'One request',cid:'stage5-uncertain-send',remoteHistory:'exact'};
  await expect(act(f.hub,body,f.compat)).rejects.toThrow('may already have arrived');
  await expect(act(f.hub,body,f.compat)).rejects.toThrow('may already have arrived');
  expect(dispatched).toBe(1);
 }finally{if(data===undefined)delete process.env.SHEPHERDR_DATA;else process.env.SHEPHERDR_DATA=data;}

});

test('Feature send refuses unverified attachments and missing message identity before dispatch',async()=>{
 const f=fixture();await f.features.refresh(a);
 f.compat.reader=(addr:string)=>addr==='alpha/t1'?{kind:'codex',pid:11,path,historyKey:'exact'}:null;
 const body={type:'send',chat:key,text:'One request',remoteHistory:'exact'};
 await expect(act(f.hub,body,f.compat)).rejects.toThrow('request identity');
 await expect(act(f.hub,{...body,cid:'with-file',attachments:['/synthetic/a.png']},f.compat)).rejects.toThrow('owner-scoped transfer');
 expect(f.sends).toEqual([]);
});

test('gated native Feature tabs cannot reappear as generic web tabs when parked or on their owner',async()=>{
 const {spacesFromDoc}=await import('../core/spaces.js');
 const root={spaces:[{id:'sp1',name:'Twin',folder,tabs:[
  {id:'parked',name:'Parked native Feature',root:{content:{mod:'chat',props:{role:'feature',featureBinding:{owner:'core-alpha',space:'sp1',id:'f1',request,terminal:'t8'},terminal:'t8'}}}},
  {id:'live',name:'Live native Feature',root:{content:{terminal:'t1'}}},
  {id:'ordinary',name:'Ordinary chat',root:{content:{terminal:'t0'}}}
 ]}]};
 const f=fixture(), c=new Compat();
 (c as any).terminalsOf=(addr:string)=>f.terms.get(addr);
 f.terms.set('t1',{...f.alphaTerm,address:'t1'});
 f.terms.set('t0',{address:'t0',state:'live',labels:{'herdr.role':'feature','herdr.feature':'legacy-local'}});
 const spaces=[...spacesFromDoc(root,'alpha' as any),...spacesFromDoc(root,null)];
 const snap=c.snapshot({host:'local',user:'Person',spaces,machines:[{name:'alpha',state:'connected',coreId:a.owner,here:false},{name:'local',state:'connected',here:true}],sections:[],rows:[]});
 expect(c.nativeFeatureTab('alpha/parked')).toBe(true);
 expect(c.nativeFeatureTab('parked')).toBe(true);
 expect(c.nativeFeatureTab('alpha/live')).toBe(true);
 expect(c.nativeFeatureTab('live')).toBe(true);
 expect(c.nativeFeatureTab('ordinary')).toBe(false);
 expect(snap.places.find(p=>p.id==='alpha/sp1')?.tabs?.map(t=>t.id)).toEqual(['alpha/ordinary']);
 expect(snap.places.find(p=>p.id==='sp1')?.tabs?.map(t=>t.id)).toEqual(['ordinary']);
 expect(c.addrOf('t:alpha/t8')).toBeNull();
 expect(c.addrOf('t:t1')).toBeNull();
 expect(c.addrOf('t:t0')).toBe('t0');
 // A direct stale tab command must refuse before touching any host. Point
 // at an inert executable even if a future regression crosses the guard.
 const fake=join(mkdtempSync(join(tmpdir(),'feature-tab-command-')),'herdr-app');
 writeFileSync(fake,'#!/bin/sh\nexit 1\n',{mode:0o755});
 const before=process.env.SHEPHERDR_HERDR_APP;process.env.SHEPHERDR_HERDR_APP=fake;
 try{
  await expect(act(f.hub,{type:'tab-rename',tab:'alpha/parked',name:'Wrong'},c)).rejects.toThrow('durable Feature');
  await expect(act(f.hub,{type:'tab-close',tab:'parked'},c)).rejects.toThrow('durable Feature');
  await expect(act(f.hub,{type:'tab-move',tab:'alpha/live',index:1},c)).rejects.toThrow('durable Feature');
 }finally{if(before===undefined)delete process.env.SHEPHERDR_HERDR_APP;else process.env.SHEPHERDR_HERDR_APP=before;}
});
