import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoundedWait, DISPOSED } from '../lib/bounded-wait.js';
import { Conversation, FIND, LOG, records } from '../core/chat-log.js';
import { ownWords } from '../core/chat-view.js';
import { ChatReader } from '../core/chat-reader.js';
import { foregroundKind, terminalStamp } from '../core/remote-session.js';

const source = readFileSync(new URL('../mods/chat/main.js', import.meta.url), 'utf8');
const method = (name: string) => {
  const match = new RegExp(`^  (?:async )?${name}\\(`, 'm').exec(source)!;
  return source.slice(match.index, source.indexOf('\n  }', match.index) + 4);
};
const line = (text: string) => JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text}]}})+'\n';
const log = (args: string[]) => {
  const r = Bun.spawnSync(['sh','-c',LOG,'log',...args]);
  return {code:r.exitCode,stdout:r.stdout.toString()};
};
function host(path: string, watchFolder: () => Promise<unknown>, io?: {hc:Function;exec:Function}) {
  const C = new Function('BoundedWait','DISPOSED','Conversation','records','ownWords','watchFolder','starting','openCard','hc','exec','FIND','foregroundKind','terminalStamp','runningFeatureAssistant','liveTaskTerminal',`
    const PAGE=200,KEEP=2000,KINDS={claude:'claude','claude-code':'claude',codex:'codex'},norm=s=>String(s??'').replace(/\\s+/g,' ').trim(),same=(a,b)=>norm(a)===norm(b);
    return class {${[...(io?['locate','acceptLog','refreshChat']:[]),'follow','readLatest','pull','rebuild','commitConversation','historyRecords','settlePending'].filter(n=>source.includes(' '+n+'(')).map(method).join('\n')}}
  `)(BoundedWait,DISPOSED,Conversation,records,ownWords,watchFolder,()=>false,()=>false,io?.hc,io?.exec,FIND,foregroundKind,terminalStamp,()=>true,()=>true);
  const v: any = new C();
  Object.assign(v,{path,kind:'codex',addr:'fixture',readEpoch:0,start:null,end:0,records:[],pending:[],replied:[],myReacts:new Map(),phase:'finding',
    log:async(args:string[])=>log(args),...(!io?{locate:async()=>{}}:{}),lookJobs:async()=>{},flag:async()=>{},status:()=>null,ownTerminal:()=>null,alerts:()=>{},drainQueue:()=>{},range:{start:9}});
  const cx = {sleep:async()=>{},notify(){},timer:{after(ms:number,fn:()=>void){const id=setTimeout(fn,1);return{cancel:()=>clearTimeout(id)}}}};
  return {v,cx};
}

test('a rejected folder watch cannot permanently stop native automatic transcript updates',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-watch-')),path=join(dir,'fixture.jsonl');
  try {
    writeFileSync(path,line('First recorded reply'));
    let opened=0;
    const {v,cx}=host(path,()=>{
      opened++;
      if(opened===1){appendFileSync(path,line('Late recorded reply'));return Promise.reject(Error('watch unavailable'));}
      v.historical=true;return Promise.resolve(null);
    });
    try {await v.follow(cx);} catch {} // a failed follower is the bug, not the test's outcome
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['First recorded reply','Late recorded reply']);
    expect(opened).toBe(2);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('a synchronous watch open error and a quiet watcher both fall back to the log',async()=>{
  for(const mode of ['throw','quiet']){
    const dir=mkdtempSync(join(tmpdir(),'chat-watch-fallback-')),path=join(dir,'fixture.jsonl');
    try{
      writeFileSync(path,line('First recorded reply'));
      let opened=0;
      const {v,cx}=host(path,()=>{
        opened++;
        appendFileSync(path,line('Reply without a folder event'));
        v.historical=true;
        if(mode==='throw')throw Error('watch open unavailable');
        return new Promise(()=>{});
      });
      await v.follow(cx);
      expect(v.conv.items.map((i:any)=>i.text)).toEqual(['First recorded reply','Reply without a folder event']);
      expect(opened).toBe(1);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});

test('a cold page does not advance into a partial record larger than its scan window',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-partial-')),path=join(dir,'fixture.jsonl');
  try{
    const first=line('First recorded reply'),large=line('x'.repeat(1300000));
    writeFileSync(path,first+large.slice(0,-1));
    const page=records(log(['page',path,'999999999999999','200']).stdout);
    expect(Number(page.head[2])).toBe(Buffer.byteLength(first));
    appendFileSync(path,'\n'+line('Late recorded reply'));
    const tail=records(log(['tail',path,page.head[2]]).stdout);
    const conv=new Conversation('codex');conv.feed([...page.records,...tail.records]);
    expect(conv.items.map(i=>i.text)).toEqual(['First recorded reply','Late recorded reply']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

// Real FIND with a synthetic Claude session registry, and real LOG. No live
// core, terminal, provider process, HOME change in the parent, or permission.
const claudeUser=(text:string,uuid:string)=>JSON.stringify({isSidechain:false,uuid,type:'user',message:{role:'user',content:text}})+'\n';
const claudeLine=(text:string,uuid:string)=>JSON.stringify({isSidechain:false,type:'assistant',uuid,message:{role:'assistant',content:[{type:'text',text}]}})+'\n';
function manualFixture(dir:string) {
  const pid=process.pid, id='11112222-3333-4444-5555-666677778888';
  const registry=join(dir,'.claude','sessions'), project=join(dir,'.claude','projects','fixture');
  mkdirSync(registry,{recursive:true});mkdirSync(project,{recursive:true});
  const path=join(project,id+'.jsonl');
  writeFileSync(join(registry,pid+'.json'),JSON.stringify({sessionId:id}));
  writeFileSync(path,claudeLine('Already recorded','one'));
  const terminal={address:'fixture',state:'live',pid:42,created_ms:100,foreground:{pid,name:'claude',cwd:'/fixture'},status:{app:'claude-code'},cwd:'/fixture',labels:{}};
  let lookups=0,finds=0,failFind=false;
  const {v,cx}=host(path,()=>Promise.resolve(null),{
    hc:async(args:string[])=>{expect(args).toEqual(['get','fixture','--json']);lookups++;return{code:0,stdout:JSON.stringify(terminal)}},
    exec:async(cmd:string,args:string[])=>{
      expect(cmd).toBe('sh');expect(args).toEqual(['-c',FIND,'chat','claude',String(pid)]);finds++;
      if(failFind)return{code:1,stdout:''};
      const r=Bun.spawnSync([cmd,...args],{env:{PATH:process.env.PATH!,HOME:dir}});
      return{code:r.exitCode,stdout:r.stdout.toString()};
    }
  });
  Object.assign(v,{kind:'claude',gatedFeature:()=>false,pinned:false,scrollTop:42,draft:{text:'Unsent draft'},asks:[{id:'inert-card'}],
    reset(){throw Error('same session must not reset');}});
  const spawned:Promise<void>[]=[];
  Object.assign(cx,{spawn(fn:Function){spawned.push(fn(cx));}});
  return{v,cx,path,terminal,spawned,registry,project,counts:()=>({lookups,finds}),fail:()=>{failFind=true},recover:()=>{failFind=false}};
}

test('native Refresh queues behind an older sample, coalesces clicks, and merges the newly recorded reply once',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-native-'));
  try{
    const h=manualFixture(dir),{v,cx,path}=h;
    await v.pull(cx);
    const old=v.conv, draft=v.draft, asks=v.asks;
    let release!:()=>void, reads=0;
    v.log=async(args:string[])=>{
      const sample=log(args);reads++;
      if(reads===1)await new Promise<void>(r=>{release=r;});
      return sample;
    };
    const auto=v.readLatest(cx,false);
    appendFileSync(path,claudeUser('Recorded Terminal prompt','prompt')+claudeLine('Latest message after Terminal use','two'));
    v.refreshChat(cx);v.refreshChat(cx);
    expect(v.refreshStatus).toBe('Refreshing…');
    expect(h.spawned).toHaveLength(1);
    expect(h.counts()).toEqual({lookups:0,finds:0});
    release();await auto;await h.spawned[0];
    expect(h.counts()).toEqual({lookups:1,finds:1});
    expect(reads).toBe(2);
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Already recorded','Recorded Terminal prompt','Latest message after Terminal use']);
    expect(v.refreshStatus).toBe('Recorded messages checked');
    expect(v.pinned).toBe(false);expect(v.scrollTop).toBe(42);expect(v.draft).toBe(draft);expect(v.asks).toBe(asks);
    expect(old.items).toHaveLength(1);
    const published=v.conv;
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.conv).toBe(published);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('native Refresh failures preserve a ready conversation and are retryable; closing invalidates a late result',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-retry-'));
  try{
    const h=manualFixture(dir),{v,cx,path}=h;
    await v.pull(cx);const old=v.conv,end=v.end;
    appendFileSync(path,claudeLine('Late reply','two'));
    h.fail();v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.refreshStatus).toContain('Cannot read');expect(v.conv).toBe(old);expect(v.end).toBe(end);
    h.recover();v.log=async()=>({code:1,stdout:'T 999 0 999\n'});
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.refreshStatus).toContain('Try again');expect(v.conv).toBe(old);expect(v.end).toBe(end);
    v.log=async(args:string[])=>log(args);
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Already recorded','Late reply']);
    appendFileSync(path,claudeLine('Must not publish after closing','three'));
    const published=v.conv;let release!:(r:any)=>void;
    v.log=async(args:string[])=>new Promise(r=>{release=()=>r(log(args))});
    v.refreshChat(cx);
    for(let i=0;i<100&&!release;i++)await Bun.sleep(5);
    expect(release).toBeDefined();
    v.historyClosed=true;release(null);await h.spawned.at(-1);
    expect(v.conv).toBe(published);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('same-path replacement is read as a new page, never as an appended suffix',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-inode-')),path=join(dir,'fixture.jsonl');
  try{
    writeFileSync(path,line('Original recorded history'));
    const reader=new ChatReader({sh:async(_s:string,args:string[])=>log(args.slice(1))},'fixture').fixed(path,'codex');
    expect(await reader.pull()).toBe(true);const key=reader.historyKey;
    renameSync(path,path+'.previous');
    writeFileSync(path,line('Replacement first message')+line('Replacement second message'));
    expect(await reader.pull(true)).toBe(true);
    expect(reader.conv!.items.map(i=>i.text)).toEqual(['Replacement first message','Replacement second message']);
    expect(reader.historyKey).not.toBe(key);expect(reader.pinned).toBe(true);
    expect(await reader.pull(true)).toBe(false);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('an idle partial tail is not consumed until its newline arrives',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-tail-')),path=join(dir,'fixture.jsonl');
  try{
    writeFileSync(path,line('First'));
    const reader=new ChatReader({sh:async(_s:string,args:string[])=>log(args.slice(1))},'fixture').fixed(path,'codex');
    await reader.pull();const end=reader.end,conv=reader.conv;
    const next=line('Late complete reply — unicode');
    appendFileSync(path,next.slice(0,-1));
    expect(await reader.pull()).toBe(false);expect(reader.end).toBe(end);expect(reader.conv).toBe(conv);
    appendFileSync(path,'\n');
    expect(await reader.pull()).toBe(true);expect(await reader.pull()).toBe(false);
    expect(reader.conv!.items.map(i=>i.text)).toEqual(['First','Late complete reply — unicode']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('native Refresh re-resolves a provider-created session path without restarting the process',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-new-session-'));
  try{
    const h=manualFixture(dir),{v,cx,registry,project}=h;
    h.terminal.foreground.name='wrapper'; // status + exact process-tree FIND, as automatic follows locally
    await v.pull(cx);const old=v.conv,epoch=v.readEpoch;
    const id='99992222-3333-4444-5555-666677778888',next=join(project,id+'.jsonl');
    writeFileSync(next,claudeLine('The new recorded conversation','new'));
    writeFileSync(join(registry,process.pid+'.json'),JSON.stringify({sessionId:id}));
    v.reset=()=>{v.readEpoch++;v.start=null;v.end=0;v.records=[];v.conv=null;v.logIdentity=null;};
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.path).toBe(next);expect(v.readEpoch).toBe(epoch+1);
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['The new recorded conversation']);
    expect(old.items.map((i:any)=>i.text)).toEqual(['Already recorded']);
    expect(v.refreshStatus).toBe('Recorded messages checked');
    expect(h.counts()).toEqual({lookups:1,finds:1});
  }finally{rmSync(dir,{recursive:true,force:true});}
});
