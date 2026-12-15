import { expect,test } from 'bun:test';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexQuestions } from './codex-questions.ts';
import { asyncQuestions,questionReplies } from '../core/codex-questions.js';
const uuid='01234567-1234-7123-8123-123456789abc';
function fixture() {
 const dir=mkdtempSync(join(tmpdir(),'codex-question-store-')), file=join(dir,'questions.json');
 const t:any={address:'t1',state:'live',created_ms:100,pid:42,foreground:{pid:43,name:'codex'},status:{app:'codex',state:'working'}};
 const calls:string[]=[];let fail=false, pause:Promise<void>|undefined;
 const reader:any={kind:'codex',state:'ready',path:`/fixture/account/sessions/2026/12/07/rollout-2026-12-07T00-00-00-${uuid}.jsonl`,pid:43,historyKey:'one',conv:{items:asyncQuestions({questions:[{title:'Which fixture?',options:['North','South']}]},'call-one').map((x:any)=>({...x,at:10000}))}};
 const hub:any={connected:true,connectionEpoch:1,terminals:new Map([['t1',t]]),on:()=>()=>{},call:async()=>t,
  send:async(a:string,body:string)=>{calls.push(body);if(pause)await pause;if(fail)throw new Error('Disconnected');return {code:0};}};
 let onRead:()=>void=()=>{};
 const chats:any={reader:()=>reader,watch:(_a:string,fn:any,bg:boolean)=>{expect(bg).toBe(true);onRead=()=>fn(reader,t);},unwatch:()=>{},refresh:async()=>{onRead();}};
 const options={file,now:()=>10000,binding:()=>({task:{slug:'fixture',id:1,ref:'FIX-1',space:'s1',feature:null,title:'Fixture'},owner:'t2'})};
 const registry=new CodexQuestions(hub,chats,options);registry.start();onRead();
 return {registry,hub,chats,reader,t,calls,file,options,flush:onRead,setFail:()=>{fail=true;},setPause:(p:Promise<void>)=>{pause=p;},close:()=>{registry.stop();rmSync(dir,{recursive:true,force:true});}};
}
test('working Codex questions are shared without an open Chat; one exact envelope per submission',async()=>{
 const f=fixture();try{
  const row=f.registry.snapshot().rows[0];expect(row.state).toBe('open');expect(row.owner).toBe('t2');
  expect(row.notify).toBe(true);expect(row.source.session).toBe(uuid);
  let release!:()=>void;f.setPause(new Promise(resolve=>{release=resolve;}));
  const first=f.registry.answer(row.id,'North',row.questionRevision);
  await expect(f.registry.answer(row.id,'South',row.questionRevision)).rejects.toThrow('already submitted');
  release();await first;
  expect(f.calls).toHaveLength(1);expect(questionReplies(f.calls[0])[0]).toMatchObject({questionItemId:row.questionItemId,question:'Which fixture?',answer:'North'});
  expect(f.registry.snapshot().rows[0].state).toBe('sent');
  f.reader.conv.items[0].closed='answered';f.flush();expect(f.registry.snapshot().rows[0].state).toBe('answered');
 }finally{f.close();}
});
test('a replaced foreground cannot receive a reply',async()=>{
 const f=fixture();try{const row=f.registry.snapshot().rows[0],id=row.id;f.t.foreground.pid=99;
  await expect(f.registry.answer(id,'North',row.questionRevision)).rejects.toThrow('unavailable');expect(f.calls).toEqual([]);
 }finally{f.close();}
});
test("changed choice payload refuses stale revisions; secret or ambiguous rows cannot be stored",async()=>{
 const f=fixture();try{
  const old=f.registry.snapshot().rows[0];
  f.reader.conv.items[0].questions[0].choices=[{label:"East"},{label:"West"}];f.flush();
  const current=f.registry.snapshot().rows[0];
  expect(current.questionRevision).not.toBe(old.questionRevision);
  await expect(f.registry.answerChoice(old.id,{choice:0},old.questionRevision)).rejects.toThrow("changed");
  await expect(f.registry.answerChoice(current.id,{choice:9},current.questionRevision)).rejects.toThrow("valid");
  expect(f.calls).toEqual([]);
  f.reader.conv.items.push(...asyncQuestions({questions:[{title:"Fixture secret",isSecret:true}]},"secret-call"));
  f.flush();expect(readFileSync(f.file,"utf8")).not.toContain("Fixture secret");
  await f.registry.answerChoice(current.id,{choice:1},current.questionRevision);
  expect(questionReplies(f.calls[0])[0].answer).toBe("West");
 }finally{f.close();}
});
test('disconnect delivery stays uncertain through a service restart and cannot be replayed',async()=>{
 const f=fixture();try{const row=f.registry.snapshot().rows[0],id=row.id;f.setFail();await expect(f.registry.answer(id,'North',row.questionRevision)).rejects.toThrow('confirmed');
  expect(f.registry.snapshot().rows[0].state).toBe('uncertain');
  const restored=new CodexQuestions(f.hub,f.chats,f.options);restored.observe('t1',f.reader,f.t);
  await expect(restored.answer(id,'North',row.questionRevision)).rejects.toThrow('may have arrived');expect(f.calls).toHaveLength(1);
  const saved=readFileSync(f.file,'utf8');expect(saved).not.toContain('"answer":"North"');
 }finally{f.close();}
});
test('historical questions remain visible without generating new owner alerts; dismiss sends no input',()=>{
 const f=fixture();try{f.reader.conv.items=asyncQuestions({questions:[{title:'Old?'}]},'old').map((x:any)=>({...x,at:1}));f.flush();
  const row=f.registry.snapshot().rows.find(r=>r.question.text==='Old?')!;expect(row.notify).toBe(false);
  f.registry.dismiss(row.id,row.questionRevision);expect(f.calls).toEqual([]);expect(f.registry.snapshot().rows.find(r=>r.id===row.id)?.state).toBe('dismissed');
 }finally{f.close();}
});

test('large question payloads cannot erase delivery claims on restart',async()=>{
 const f=fixture();try{
  const first=f.registry.snapshot().rows[0];f.setFail();await expect(f.registry.answer(first.id,'North',first.questionRevision)).rejects.toThrow();
  for(let n=0;n<24;n++) {
   const item=asyncQuestions({questions:[{title:'Large question '+n,options:['x'.repeat(4090)]}]},'large'+n)[0];
   item.questions[0].choices=Array.from({length:32},(_,i)=>({label:String(i)+'x'.repeat(4087),description:'d'.repeat(4000)}));
   f.reader.conv.items.push({...item,at:10000});
  }
  f.flush();expect(Buffer.byteLength(readFileSync(f.file,'utf8'))).toBeLessThan(4*1024*1024);
  const saved=JSON.parse(readFileSync(f.file,'utf8'));expect(saved.rows.find((r:any)=>r.id===first.id).state).toBe('uncertain');
  const restored=new CodexQuestions(f.hub,f.chats,f.options);restored.observe('t1',f.reader,f.t);
  await expect(restored.answer(first.id,'North',first.questionRevision)).rejects.toThrow('may have arrived');expect(f.calls).toHaveLength(1);
 }finally{f.close();}
});

test('verified observation heartbeats preserve notifications without revision churn and invalidate stale sources',()=>{
 const f=fixture();try{
  let now=10000;(f.options as any).now=()=>now;(f.registry as any).now=()=>now;
  const revision=f.registry.snapshot().revision;
  for(let n=0;n<17;n++){now+=10000;f.flush();}
  let saved=JSON.parse(readFileSync(f.file,'utf8'));
  expect(saved.updatedAt).toBeGreaterThanOrEqual(now-30000);expect(saved.rows[0].available).toBe(true);
  expect(f.registry.snapshot().revision).toBe(revision);
  f.reader.logUnverified=true;f.flush();saved=JSON.parse(readFileSync(f.file,'utf8'));expect(saved.rows[0].available).not.toBe(true);
  expect(f.registry.snapshot().rows).toEqual([]);
  f.reader.logUnverified=false;f.flush();expect(f.registry.snapshot().rows[0].state).toBe('open');expect(f.registry.snapshot().revision).toBeGreaterThan(revision);
 }finally{f.close();}
});
