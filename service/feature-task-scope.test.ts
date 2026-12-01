import { expect, test } from 'bun:test';
import { Compat } from './compat';
import { verifiedFeatureTaskScope } from './feature-catalog';
import { inReviewScope } from '../core/review.js';
import { liveTaskTerminal, taskOwner } from '../core/task-owner.js';
import { remoteWorkerWaits } from '../mods/chat/task-timeline.js';
import { pushBody, PUSH } from './settings';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const machine='peer', owner='owner-peer', space='sp1', folder='/same/project';
const binding={owner,space,feature:'f1',creation:'create-1',request:'launch-1',session:'session-1'};
const record={id:'f1',space,folder,creation:binding.creation,launch:{request:binding.request},session:binding.session,sessionOwner:{address:'t1'}};
const scope={machine,owner,space};
const row={id:1,slug:'project',key:'project#1',ref:'SAME-1',title:'Built',folder,space,feature:'f1',featureOwner:binding,machine,worker:'peer/t2',section:'needs',needs:'asks',status:'needs',live:[{address:'peer/t2',status:'blocked'}],agents:[{address:'t2'}]};
const rows=[row,{...row,machine:null,worker:'t2',featureOwner:{...binding,owner:'local'}},{...row,machine:'other',worker:'other/t2',featureOwner:{...binding,owner:'other-core'}},{...row,id:2,ref:'SAME-2',key:'project#2',feature:'f2',featureOwner:{...binding,feature:'f2'},worker:'peer/t3',live:[{address:'peer/t3',status:'blocked'}]},{...row,id:3,ref:'SAME-3',key:'project#3',featureOwner:{...binding,session:'discarded'},worker:'peer/t4'}];
const spaces=[{id:space,folder,machine:null,name:'Local',tabs:[]},{id:'peer/sp1',folder,machine,name:'Peer',assistant:'peer/t0',tabs:[]},{id:'other/sp1',folder,machine:'other',name:'Other',tabs:[]}];

test('stage-4 scope obtained from verified session, not terminal label, and filters machine / owner / launch / session',async()=>{
  const calls:any[]=[];
  const controller:any={call:async(...args:any[])=>{calls.push(args);return {nativeTasks:1}},verifiedOwner:async(...args:any[])=>{calls.push(args);return {record,address:'peer/t1',state:'running'}}};
  const verified=await verifiedFeatureTaskScope(controller,scope,'f1','launch-1');
  expect(verified.featureOwner).toEqual(binding);
  expect(calls[1]).toEqual([scope,'f1','launch-1',null,true]);
  const compat=new Compat();
  const snap=compat.snapshot({host:'host',user:'Person',spaces,machines:[],sections:[],rows});
  expect(compat.featureRows(verified).map(r=>r.worker)).toEqual(['peer/t2']);
  expect(compat.featureRows({...verified,featureOwner:{...binding,owner:'new-core'}})).toEqual([]);
  expect(snap.tasks.map(t=>t.id)).toEqual(['peer:SAME-1','SAME-1','other:SAME-1','peer:SAME-2','peer:SAME-3']);
  expect(compat.taskOf('peer:SAME-1')?.featureOwner).toEqual(binding);
  const aggregate={kind:'space',machine,space:'peer/sp1',folder};
  expect(rows.filter(r=>inReviewScope(aggregate,r)).map(r=>r.ref)).toEqual(['SAME-1','SAME-2','SAME-3']);
  expect(rows.filter(r=>inReviewScope(verified,r))).toEqual([row]);
  // A foreign-qualified recorded ID is not the bare space's twin.
  expect(taskOwner(spaces,machine,'other/sp1')).toBeNull();
  expect(taskOwner(spaces,machine,'peer/other/sp1')).toBeNull();
  controller.call=async()=>({nativeTasks:undefined});
  await expect(verifiedFeatureTaskScope(controller,scope,'f1','launch-1')).rejects.toThrow('scoped Feature tasks');
});

test('copied remote worker permissions are explicitly unavailable and only the exact task/worker is offered',()=>{
  const verified={kind:'feature',machine,space,feature:'f1',featureOwner:binding};
  expect(remoteWorkerWaits(rows,verified)).toEqual([{task:row,terminal:'peer/t2'}]);
  const foreign={...row,live:[{address:'other/t2',status:'blocked'}]};
  expect(remoteWorkerWaits([foreign],verified)).toEqual([{task:foreign,terminal:null}]);
  const worker={address:'peer/t2',state:'live',foreground:{name:'claude',pid:12},labels:{'herdr.task':row.key,'herdr.task.space':'sp1','herdr.feature':'f1','herdr.feature.binding':JSON.stringify(binding)}};
  const key={machine,slug:'project',id:1};
  expect(liveTaskTerminal(worker,key,row)).toBe(true);
  const view={key:{...key,folder},space,feature:"f1",featureOwner:binding,terminal:"peer/t2"};
  expect(liveTaskTerminal(worker,{...key,folder},view)).toBe(true);
  expect(liveTaskTerminal({...worker,address:"peer/t9"},{...key,folder},view)).toBe(false);
  expect(liveTaskTerminal({...worker,address:'other/t2'},key,row)).toBe(false);
  expect(liveTaskTerminal({...worker,address:'peer/t9'},key,row)).toBe(false);
  expect(liveTaskTerminal({...worker,labels:{...worker.labels,'herdr.feature.binding':JSON.stringify({...binding,request:'other'})}},key,row)).toBe(false);
});

test('existing push maps only selected machine settings and protects its own configuration',()=>{
  const body=pushBody({everywhere:{worker:{agent:'claude'}},machines:{peer:{worker:{agent:'claude',model:'peer'}}},spaces:{
    'sp1':{folder,worker:{agent:'codex',profile:'local'}},'other/sp1':{folder,worker:{agent:'codex',profile:'other'}},'peer/sp1':{folder,worker:{agent:'claude',model:'peer-worker'},reviewer:{agent:'codex',profile:'peer-reviewer'}}
  }},machine);
  const parsed=JSON.parse(body);
  expect(Object.keys(parsed.spaces)).toEqual(['sp1']);
  expect(parsed.spaces.sp1.worker.model).toBe('peer-worker');
  expect(parsed.spaces.sp1.reviewer.profile).toBe('peer-reviewer');
  // Real PUSH script, only a scratch destination and no machine transport.
  const root=mkdtempSync(join(tmpdir(),'shep-feature-settings-'));
  const cfg=join(root,'settings.json'), own=JSON.stringify({everywhere:{worker:{agent:'claude',model:'destination-own'}}});
  writeFileSync(cfg,own);
  const marker='f="$SHEP_SETTINGS";';
  const script=PUSH.slice(PUSH.indexOf(marker));
  const proc=Bun.spawnSync(['sh','-c',script,'push-fixture',body],{env:{...process.env,SHEP_SETTINGS:cfg}});
  expect(proc.exitCode).toBe(0);
  expect(proc.stdout.toString().trim()).toBe('own');
  expect(readFileSync(cfg,'utf8')).toBe(own);
});

test('generic task actions cannot borrow a changed native owner or omit its expected scope',async()=>{
  const {act}=await import('./actions');
  const compat=new Compat();
  compat.snapshot({host:'host',user:'Person',spaces,machines:[],sections:[],rows});
  const hub:any={call(){throw new Error('unexpected transport')}};
  await expect(act(hub,{type:'evidence',task:'peer:SAME-1'},compat)).rejects.toThrow('verified Feature task route');
  await expect(act(hub,{type:'evidence',task:'peer:SAME-1',featureOwner:{...binding,owner:'old-core'}},compat)).rejects.toThrow('verified Feature task route');
  await expect(act(hub,{type:'evidence',task:'peer:SAME-2',featureOwner:binding},compat)).rejects.toThrow('verified Feature task route');
});

test('native copied waiting card has only an exact terminal drill-in, never an approval write action',()=>{
  const source=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
  const from=source.indexOf('  *timelinePlan() {'),to=source.indexOf('\n  // Accept on a Ready task',from);
  const opens:any[]=[];
  const Card=new Function('remoteWorkerWaits','openCard','linkCtl','openWorkerView',`return class {${source.slice(from,to)}}`)(
    remoteWorkerWaits,()=>null,(id:string,label:string,fn:Function)=>({id,label,fn}),(...args:any[])=>opens.push(args));
  const v:any=new Card();
  Object.assign(v,{nativeFeatureBinding:{id:'f1'},featureTaskOwner:binding,feature:'f1',machine,spaceTasks:rows,asks:[],sasks:[],workerTasks:()=>new Map(),
    codexCard:()=>null,assistant:()=>space,afterNews:(_r:string,at:number)=>at,seenAt:()=>42});
  const g=v.timelinePlan();let next=g.next();while(!next.done)next=g.next();
  const cards=next.value;
  expect(cards).toHaveLength(1);
  expect(cards[0].strips[1].text).toContain('Decision unavailable here');
  const links=cards[0].strips[0].links;expect(links).toHaveLength(1);
  links[0].fn();
  expect(opens[0][0]).toMatchObject({terminal:'peer/t2',folder,key:{machine,folder,slug:'project',id:1},featureOwner:binding,exactWorker:true});
  expect(opens[0][1]).toEqual({mode:'terminal'});
  v.remoteTaskError=true;v.featureTaskOwner=null;v.spaceTasks=[];
  const missing=v.timelinePlan();let got=missing.next();while(!got.done)got=missing.next();
  expect(got.value[0].strips[1].text).toContain('could not be verified');
  expect(got.value[0].strips[0].links).toEqual([]);
});
