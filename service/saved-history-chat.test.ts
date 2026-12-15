// Real native Chat read/Find and transcript reader against a disposable local
// recording. Host, core, commands and native UI are inert; no provider starts.
import { expect, mock, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, statSync, renameSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeHerdr } from './fake-herdr';
import { fakeGpuiBase, fakeGpuiKit, built, byId, element } from './fake-gpui';
const root=mkdtempSync(join(tmpdir(),'history-native-fixture-'));
const home=join(root,'account'), folder=join(root,'project');
mkdirSync(join(home,'sessions'),{recursive:true});mkdirSync(folder);
const session='00000000-0000-0000-0000-000000000001';
const path=join(home,'sessions',`rollout-2026-12-10-${session}.jsonl`);
const lines=[{type:'session_meta',payload:{id:session,cwd:folder,source:'cli'}},...Array.from({length:630},(_,i)=>({type:'response_item',payload:{type:'message',role:i%2?'assistant':'user',content:[{type:i%2?'output_text':'input_text',text:i===0?'Earlier unique violet needle':`Message ${i}`}]}}))];
writeFileSync(path,lines.map(x=>JSON.stringify(x)).join('\n')+'\n');
const st=statSync(path,{bigint:true}), identity=`${st.dev}:${st.ino}`;
const row={kind:'codex',home,path,session,identity,key:'fixture-key',space:'fixture-space',folder,cwd:folder,account:'Fixture',profile:'fixture',title:'Historical chat',updated:1,argv:[]};
const saved={...row,view:'old-view'};
const viewProps={historical:true,thread:true,savedHistory:saved,terminal:'stale-terminal',role:'coordinator',feature:'stale-feature'};
let execs:string[][]=[],writes:string[]=[];let readRow:any=row;
const state=new Map<string,any>();
const theme=new Proxy({}, {get:()=> '#222222'});
mock.module('herdr',()=>fakeHerdr({props:()=>viewProps,appHome:()=>root,home:()=>root,spaces:()=>[{id:row.space,folder,active:true,tabs:[{id:'old-tab',active:true}]}],
 panes:()=>[{pane:'old-pane',tab:'old-tab',mod:'chat'}],terminals:()=>[],agents:()=>[],machines:()=>[],focused:()=>({pane:'old-pane',tab:'old-tab'}),settings:()=>({}),theme:()=>theme,
 shared:(k:string)=>k==='shepherdr.settings'?{everywhere:{off:['insights']}}:state.get(k),setShared:(k:string,v:any)=>{writes.push(k);state.set(k,v);},
 window:()=>({platform:'linux'}),nextCommand:()=>new Promise(()=>{}),hc:()=>{throw Error('No live core command permitted');},run:()=>{throw Error('No live action permitted');},
 exec:async(bin:string,args:string[])=>{
   execs.push([bin,args[1]]);if(bin!=='python3')throw Error(`Unexpected host call ${bin}`);
   if(args[1]==='get')return {code:0,stdout:JSON.stringify({session:readRow,folder,truncated:false,liveVerified:true}),stderr:''};
   if(args[0]!=='-c')throw Error('Unexpected Python command');
   const p=Bun.spawnSync({cmd:[bin,...args],stdout:'pipe',stderr:'pipe'});
   return {code:p.exitCode,stdout:p.stdout.toString(),stderr:p.stderr.toString()};
 }
}));
class FindState {text='';focuses=0;static new(){return new this();} value(){return this.text;}set_value(v:string){this.text=v;}focus(){this.focuses++;}release(){}on(){}}
mock.module('gpui-kit',()=>fakeGpuiKit());
mock.module('gpui-base',()=>fakeGpuiBase({InputState:FindState,TextView:{html:()=>element(),markdown:()=>element()},TextareaState:{new(){throw Error('Historical Chat must not allocate a composer');}}}));
const {default:Chat}=await import('../mods/chat/main.js');
execs=[]; // module-level directory discovery is inert in this fixture
(globalThis as any).localStorage??={getItem:()=>null,setItem:()=>{}};
function context(){const jobs:Promise<any>[]=[],timers:Function[]=[];const cx:any={notify(){},focus_handle:()=>({focus(){}}),bind_keys(){},sleep:async()=>{},spawn(fn:any){jobs.push(Promise.resolve().then(()=>fn(cx)));},timer:{every(){throw Error('Historical Chat must not start agent timers');},after(_n:number,fn:any){timers.push(fn);return {cancel(){}};}},write_to_clipboard(){}};return {cx,jobs,timers};}

test('actual saved Chat reads complete earlier history and Find, with no composer/actions or live agent',async()=>{
  const h:any=new Chat(),{cx,jobs,timers}=context();h.init({},cx);await jobs[0];
  expect(h.addr).toBeNull();expect(h.role).toBeNull();expect(h.thread).toBe(true);expect(h.historical).toBe(true);expect(h.box).toBeUndefined();
  expect(h.phase).toBe('ready');expect(h.start).toBe(0);expect(h.records.length).toBeGreaterThan(600);
  expect(h.conv.items.some((m:any)=>m.text==='Earlier unique violet needle')).toBe(true);
  h.openFind(cx);h.findBox.set_value('violet needle');
  built.length=0;h.draw(cx);
  expect(byId('history-find')).toBeDefined();expect(byId('chat-composer')).toBeUndefined();
  for(let n=0;timers.length&&n<5000;n++)timers.shift()!(cx);
  expect(h.preparationError?.error??null).toBeNull();
  expect(h.history.snapshot.findTotal).toBe(1);
  expect(h.history.snapshot.rows.some((m:any)=>m.text==='Earlier unique violet needle'&&m.find.hits.length===1)).toBe(true);
  built.length=0;h.draw(cx);
  expect(byId("history-find")).toBeDefined();expect(byId("chat-find")).toBeDefined();expect(byId("chat-composer")).toBeUndefined();
  expect(h.history.snapshot.rows.filter((m:any)=>m.kind==='band').every((m:any)=>m.bar.acts.every((a:any)=>a==='copy'))).toBe(true);
  h.send(cx);h.enter(cx,false);h.deliver({text:'Never send'},cx);h.toTerminal();h.act({},'fork',cx);h.act({},'reply',cx);
  expect(writes.every(k=>k==="workspace.view-diagnostics")).toBe(true);expect(execs.every(c=>c[0]==='python3')).toBe(true);
  await h.close(cx);
});

test('saved Chat will not read a replacement inode or missing exact session',async()=>{
  renameSync(path,path+'.old');writeFileSync(path,readFileSync(path+'.old'));
  const a:any=new Chat(),{cx,jobs}=context();a.init({},cx);await jobs[0];
  expect(a.conv).toBeNull();expect(a.chatRead.error).toBeTruthy();await a.close(cx);
  renameSync(path,path+'.unavailable');
  const missing:any=new Chat(), absent=context();missing.init({},absent.cx);await absent.jobs[0];
  expect(missing.conv).toBeNull();expect(missing.chatRead.error).toBeTruthy();await missing.close(absent.cx);
  readRow={...row,identity:'999:999'};
  const b:any=new Chat(),next=context();b.init({},next.cx);await next.jobs[0];
  expect(b.conv).toBeNull();expect(b.chatRead.error).toContain('exact closed session');await b.close(next.cx);
});

test('named Claude saved recording opens complete read-only Chat and Find, without provider commands',async()=>{
  const named=join(root,'named-claude'),project=join(named,'projects','fixture');
  mkdirSync(project,{recursive:true});
  const sid='00000000-0000-0000-0000-000000000002',log=join(project,sid+'.jsonl');
  const rows=Array.from({length:630},(_,i)=>{
    const message={role:i%2?'assistant':'user',content:[{type:'text',text:i===0?'Earlier Claude cobalt needle':`Claude message ${i}`}]};
    const meta={sessionId:sid,cwd:folder};
    return i%2?{isSidechain:false,type:'assistant',uuid:`fixture-${i}`,message,...meta}:{isSidechain:false,type:'user',message,uuid:`fixture-${i}`,...meta};
  });
  writeFileSync(log,rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
  const st=statSync(log,{bigint:true});
  const namedRow={...row,kind:'claude',home:named,path:log,session:sid,identity:`${st.dev}:${st.ino}`,key:'claude-key',account:'Claude work',profile:'work'};
  const original=viewProps.savedHistory;
  readRow=namedRow;viewProps.savedHistory={...namedRow,view:'claude-view'};
  try{
    const h:any=new Chat(),{cx,jobs,timers}=context();
    h.init({},cx);await jobs[0];
    expect(h.addr).toBeNull();expect(h.role).toBeNull();expect(h.box).toBeUndefined();
    expect(h.phase).toBe('ready');expect(h.kind).toBe('claude');
    expect(h.conv.items.some((m:any)=>m.text==='Earlier Claude cobalt needle')).toBe(true);
    h.openFind(cx);h.findBox.set_value('cobalt needle');built.length=0;h.draw(cx);
    for(let n=0;timers.length&&n<5000;n++)timers.shift()!(cx);
    expect(h.history.snapshot.findTotal).toBe(1);
    expect(h.history.snapshot.rows.some((m:any)=>m.text==='Earlier Claude cobalt needle'&&m.find.hits.length===1)).toBe(true);
    expect(byId('chat-composer')).toBeUndefined();
    h.send(cx);h.toTerminal();h.act({},'fork',cx);
    expect(execs.every(c=>c[0]==='python3')).toBe(true);
    await h.close(cx);
  }finally{readRow=row;viewProps.savedHistory=original;}
});
