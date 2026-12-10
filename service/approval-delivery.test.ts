import {expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {permissionStatus,permissionActivity,requestHash,words} from '../core/asks.js';
import * as nativeRequests from '../mods/chat/native-requests.js';
import {RefreshLane} from '../core/pane-refresh.js';
import {Compat} from './compat.ts';
import {Asks} from './asks.ts';

test('real helper hand-back race and Advice persistence reach native and web conversions unchanged',async()=>{
 const folder=mkdtempSync(join(tmpdir(),'approval-delivery-'));
 const home=join(folder,'home');mkdirSync(home);
 // Give ONLY the mocked helper subprocess a disposable home and paths.
 // Never point the fixture's Python policy adapters at the real settings.
 const run=Bun.spawnSync(['python3','test/fixtures/approval-delivery.py',folder],{
  env:{...process.env,HOME:home,SHEPHERDR_HOME:join(home,'shepherdr'),SHEPHERDR_DATA:join(home,'data'),
   HERDR_TASK_SETTINGS:join(home,'settings.json'),HERDR_APP_HOME:join(home,'app')}});

 expect(run.exitCode).toBe(0);
 const f=JSON.parse(run.stdout.toString()),before=process.env.HERDR_APP_HOME;
 process.env.HERDR_APP_HOME=f.app;
 try{
  const source=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
  const method=(name:string)=>{const a=source.search(new RegExp('^  (?:async )?'+name+'\\(', 'm'));return source.slice(a,source.indexOf('\n  }',a)+4);};
  const read=(path:string)=>{try{return readFileSync(path,'utf8')}catch{return null}};
  // The helper fixture used an inert, synthetic hook PID. Stub only the
  // transport/liveness check; feed its real persisted receipts to Chat's
  // strict request adapter and lane.
  const exec=async()=>({code:0,stdout:JSON.stringify({complete:true,rows:[[f.id,read(f.path),read(f.path.replace('.json','.status')),read(f.path.replace('.json','.advice'))]],ends:(native.asks.length?[[f.id,null]]:[])})});
  const C=new Function(...Object.keys(nativeRequests),'exec','words','permissionStatus','permissionActivity','requestHash','RefreshLane','ASK_SNAPSHOT','UNREAD_APPROVAL',
    `return class {${['readAsks','readRequests','requestSample','askScope'].map(method).join('\n')}}`)(...Object.values(nativeRequests),exec,words,permissionStatus,permissionActivity,requestHash,RefreshLane,'inert','Approval request details unavailable');
  const native:any=new C();Object.assign(native,{addr:'fixture-worker',askDir:join(f.app,'data/chat-asks'),asks:[],askEnds:[],loadAskEnds(){},cards:{keep(){}},askAlert(){},askEnded(){}});
  // The owning Feature Assistant sees a worker card through the shared inbox,
  // rather than through its own terminal's local request reader.
  const inboxSource=readFileSync(new URL('../lib/inbox.js',import.meta.url),'utf8');
  const start=inboxSource.indexOf('async function readAsks('),inboxMethod=inboxSource.slice(start,inboxSource.indexOf('\n}',start)+2);
  const task={id:1,key:'fixture#1',ref:'FIX-1',folder:'/synthetic',space:'space',feature:'feature',title:'Fixture',live:[{address:'fixture-worker'}]};
  const terminal={address:'fixture-worker',state:'live',created_ms:1,pid:2,labels:{'herdr.task':task.key,'herdr.task.space':task.space,'herdr.feature':task.feature}};
  let state:any=null;
  const dependencies={...nativeRequests,exec:async(_bin:string,args:string[])=>({code:0,stdout:JSON.stringify({complete:true,rows:[[f.id,read(f.path),read(f.path.replace('.json','.status')),read(f.path.replace('.json','.advice'))]],ends:args.slice(3).map(id=>[id,null]),handed:[]})}),ASKS:()=>join(f.app,'data/chat-asks'),
   shared:()=>state,terminals:()=>[terminal],same:nativeRequests.sameRequestValue,onScreen:()=>false,words,permissionActivity,REASONS:{permission:'Asks permission',plan:'Plan to approve',question:'Question for you'},seenAt:new Map(),alerted:new Set(),put:(_key:string,value:any)=>{state=value},alert:async()=>{throw Error('unexpected alert')}};
  const inbox=new Function(...Object.keys(dependencies),inboxMethod+';return readAsks;')(...Object.values(dependencies));
  const lane=new RefreshLane('fixture');
  const W=new Function(...Object.keys(nativeRequests),'shared','terminals','requestHash','words','readTextFile','askAt',`return class {${['copiedAskScope','workerAsks'].map(method).join('\n')}}`)(...Object.values(nativeRequests),()=>state,()=>[terminal],requestHash,words,async(p:string)=>read(p),()=>0);
  const worker:any=new W();Object.assign(worker,{addr:'assistant',readEpoch:1,assistant:()=> 'space',feature:'feature',workerTasks:()=>new Map([['fixture-worker',task]]),spaceTasks:[task],askDir:join(f.app,'data/chat-asks'),shownAsks:new Map(),answeredAsks:new Set(),readingAsks:new Set(),workerCards:{keep(){}},secretCards:{items:()=>[]},loadAskEnds(){},askEnds:[]});
  let pending=Promise.resolve();const cx={notify(){},timer:{after:(_ms:number,fn:any)=>fn({spawn:(f:any)=>{pending=f(cx)}})}};
  const check=async()=>{
   await native.readAsks({notify(){}});
   await inbox(lane);worker.workerAsks(cx);await pending;const forwarded=worker.workerAsks(cx)[0];
   // The real hook creates all three directories before publishing req/.
   for(const name of ["ans","end"])mkdirSync(join(f.app,"data/chat-asks",name),{recursive:true});
   const service=new Asks();await (service as any).read();
   const web:any=new Compat().question(service.of('fixture-worker')[0],'fixture-chat');
   expect(web.approval).toEqual(native.asks[0].approval);
   expect(forwarded.approval).toEqual(web.approval);
   expect(web.approval.detail).toBe('Assistant asks you: '+f.rationale);
   expect(web.requestHash).toBe(f.requestHash);
   expect(web.approval.advice).toMatchObject({requestHash:f.requestHash,source:'worker',attempt:f.advice.attempt});
   expect(web.approval.advice.owner).toBeUndefined();
   expect(web.choices.map((c:any)=>c.label)).toEqual(['Allow','Deny']);
   expect(existsSync(join(f.app,'data/chat-asks/ans',f.id+'.json'))).toBe(false);
   return web;
  };
  writeFileSync(f.path.replace('.json','.advice'),JSON.stringify(f.advicePending));
  expect((await check()).approval.advice.state).toBe('pending');
  writeFileSync(f.path.replace('.json','.advice'),JSON.stringify(f.advice));
  const ready=await check();expect(ready.approval.advice.text).toContain('may replace');
  // Refresh/reopen creates new readers from persisted state, not an echoed string.
  native.asks=[];expect((await check()).approval).toEqual(ready.approval);
  // Reused ID with different content cannot inherit either explanation.
  writeFileSync(f.path,JSON.stringify({...f.request,session_id:'replacement',tool_input:{command:'git push'}}));
  await native.readAsks({notify(){}});expect(native.askRead.phase).toBe('stale');expect(native.askRead.authority()).toBeNull();
  expect(native.asks[0].requestHash).toBe(f.requestHash);
  expect(f.pending&&f.reviewUnchanged).toBe(true);expect(requestHash(f.request)).toBe(f.requestHash);
 }finally{if(before===undefined)delete process.env.HERDR_APP_HOME;else process.env.HERDR_APP_HOME=before;rmSync(folder,{recursive:true,force:true});}
});
