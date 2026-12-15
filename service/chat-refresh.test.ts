import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoundedWait, DISPOSED } from '../lib/bounded-wait.js';
import { Conversation, FIND, LOG, records, verifiedRecords, foundLog, recordedSample, recordedCheck, logOwner, sameLogThread } from '../core/chat-log.js';
import { FIND_LIMITS } from '../core/chat-find.js';
import { ownWords } from '../core/chat-view.js';
import { BgJobs } from '../core/bg-jobs.js';
import { RefreshLane } from '../core/pane-refresh.js';
import { observeCore } from '../core/core-observation.js';
import { ChatReader } from '../core/chat-reader.js';
import { foregroundKind, terminalStamp } from '../core/remote-session.js';

const source = readFileSync(new URL('../mods/chat/main.js', import.meta.url), 'utf8');
const method = (name: string) => {
  const match = new RegExp(`^  (?:async )?${name}\\(`, 'm').exec(source)!;
  return source.slice(match.index, source.indexOf('\n  }', match.index) + 4);
};
const line = (text: string) => JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text}]}})+'\n';
const log = (args: string[],home?:string) => {
  const r = Bun.spawnSync(['sh','-c',LOG,'log',...args],home?{env:{PATH:process.env.PATH!,HOME:home}}:{});
  return {code:r.exitCode,stdout:r.stdout.toString()};
};
function host(path: string, watchFolder: () => Promise<unknown>, io?: {hc:Function;exec:Function;remoteConnection?:Function}) {
  const C = new Function('observeCore','BoundedWait','DISPOSED','Conversation','records','verifiedRecords','RefreshLane','BgJobs','remoteConnection','ownWords','watchFolder','starting','openCard','hc','exec','FIND','foregroundKind','terminalStamp','runningFeatureAssistant','liveTaskTerminal','foundLog','recordedSample','recordedCheck','logOwner','sameLogThread','FIND_LIMITS','terminals','viewTrace','diagnosticError',`
    const PAGE=200,KEEP=2000,KINDS={claude:'claude','claude-code':'claude',codex:'codex'},norm=s=>String(s??'').replace(/\\s+/g,' ').trim(),same=(a,b)=>norm(a)===norm(b);
    return class {${[...(io?['locate','locateRecordedTask','acceptLog','refreshChat']:[]),'follow','readScope','readLatest','reset','set','pull','rebuild','commitConversation','historyRecords','settlePending'].filter(n=>source.includes(' '+n+'(')).map(method).join('\n')}}
  `)(observeCore,BoundedWait,DISPOSED,Conversation,records,verifiedRecords,RefreshLane,BgJobs,io?.remoteConnection,ownWords,watchFolder,()=>false,()=>false,io?.hc,io?.exec,FIND,foregroundKind,terminalStamp,()=>true,()=>true,foundLog,recordedSample,recordedCheck,logOwner,sameLogThread,FIND_LIMITS,()=>[],()=>({mark(){},finish(){}}),(error:any)=>String(error?.message??error??''));
  const v: any = new C();
  Object.assign(v,{path,kind:'codex',addr:'fixture',readEpoch:0,start:null,end:0,records:[],pending:[],replied:[],myReacts:new Map(),phase:'finding',
    log:async(args:string[])=>log(args),...(!io?{locate:async()=>{}}:{}),retryPreparation:()=>{},clearHistory(){},clearLinkedMarkdown(){},observeJobs(){},flag:async()=>{},status:()=>null,ownTerminal:()=>null,alerts:()=>{},drainQueue:()=>{},range:{start:9}});
  const cx = {sleep:async()=>{},notify(){},timer:{after(ms:number,fn:()=>void){const id=setTimeout(fn,1);return{cancel:()=>clearTimeout(id)}}}};
  return {v,cx};
}

test('native Chat advances hidden-heavy history and publishes the recent-history notice state',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'native-byte-window-')),path=join(dir,'fixture.jsonl');
  try{
    writeFileSync(path,line('First recorded reply'));
    const {v,cx}=host(path,async()=>null);await v.pull(cx);
    const hidden=JSON.stringify({type:'ignored',payload:{text:'x'.repeat(16300)}})+'\n';
    appendFileSync(path,hidden.repeat(1700)+Array.from({length:250},(_,i)=>line('Recent '+i)).join(''));
    await v.pull(cx);
    expect(v.historyWindowed).toBe(true);expect(v.start).toBeGreaterThan(0);
    expect(v.end-v.start).toBeLessThanOrEqual(24*1024*1024);
    expect(v.conv.items.at(-1).text).toBe('Recent 249');
    appendFileSync(path,line('Still following'));await v.pull(cx);
    expect(v.conv.items.at(-1).text).toBe('Still following');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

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
  let lookups=0,finds=0,failFind=false;const coreFailures=new Set<number>();
  const {v,cx}=host(path,()=>Promise.resolve(null),{
    hc:async(args:string[])=>{expect(args).toEqual(['get','fixture','--json']);lookups++;if(coreFailures.has(lookups))return{code:5,stdout:'',stderr:JSON.stringify({error:{kind:'unavailable'}})};return{code:0,stdout:JSON.stringify(terminal)}},
    exec:async(cmd:string,args:string[])=>{
      expect(cmd).toBe('sh');expect(args).toEqual(['-c',FIND,'chat','claude',String(pid),'receipt']);finds++;
      if(failFind)return{code:1,stdout:''};
      const r=Bun.spawnSync([cmd,...args],{env:{PATH:process.env.PATH!,HOME:dir}});
      return{code:r.exitCode,stdout:r.stdout.toString()};
    }
  });
  const r=Bun.spawnSync(['sh','-c',FIND,'chat','claude',String(pid),'receipt'],{env:{PATH:process.env.PATH!,HOME:dir}});
  const sourceReceipt=foundLog({code:r.exitCode,stdout:r.stdout.toString()});
  let askRefreshes=0;
  Object.assign(v,{sourceReceipt,logOwnerStamp:logOwner(terminal),log:(args:string[])=>log(args,dir),kind:'claude',assistant:()=>null,readRequests:async(_cx:any,manual:boolean)=>{expect(manual).toBe(true);askRefreshes++;},gatedFeature:()=>false,pinned:false,scrollTop:42,draft:{text:'Unsent draft'},asks:[{id:'inert-card'}],
    reset(){throw Error('same session must not reset');},
    follow(){throw Error('manual must not call follow');},drainQueue(){throw Error('manual must not drain');},flag(){throw Error('manual must not flag');}});
  const spawned:Promise<void>[]=[];
  Object.assign(cx,{spawn(fn:Function){spawned.push(fn(cx));}});
  return{v,cx,path,terminal,spawned,registry,project,failCoreAt:(...calls:number[])=>calls.forEach(n=>coreFailures.add(n)),askRefreshes:()=>askRefreshes,counts:()=>({lookups,finds}),fail:()=>{failFind=true},recover:()=>{failFind=false}};
}

test('retained Chat establishes one full receipt, follows incrementally, and preserves full Refresh and reveal checks', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-retained-tail-'));
  try{
    const h=manualFixture(dir),{v,cx,path}=h,ops:any[]=[];
    let token='presentation-one';
    Object.assign(v,{alternatePresentation:true,presentationState:()=>({token}),presentationCurrent:(t:string)=>t===token});
    v.log=async(args:string[])=>{const {op,full}=JSON.parse(args[2]);ops.push([op,full]);return log(args,dir);};
    await v.readLatest(cx,true);
    expect(v.chatRead.phase).toBe('ready');
    expect(v.presentationRead).toBe(token);
    expect(ops.splice(0)).toEqual([['page',undefined],['check',true]]);
    expect(h.counts()).toEqual({lookups:2,finds:1});

    appendFileSync(path,claudeLine('Incremental response','two'));
    await v.readLatest(cx,false);
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Already recorded','Incremental response']);
    expect(ops.splice(0)).toEqual([['tail',undefined]]);
    // Publication must still independently confirm the complete terminal stamp.
    expect(h.counts()).toEqual({lookups:3,finds:1});
    const old=v.conv;
    await v.readLatest(cx,false);
    expect(ops.splice(0)).toEqual([['tail',undefined]]);expect(v.conv).toBe(old);
    expect(h.counts()).toEqual({lookups:4,finds:1});

    // Periodic discovery remains read-only and does not force a full replay.
    await v.readLatest(cx,true);
    expect(ops.splice(0)).toEqual([['tail',undefined]]);
    expect(h.counts()).toEqual({lookups:6,finds:2});
    await v.readLatest(cx,true,true);
    expect(ops.splice(0)).toEqual([['reconcile',undefined],['check',true]]);
    expect(h.counts()).toEqual({lookups:8,finds:3});

    // Even if the first read crosses into a new presentation before its
    // lifecycle timer, it must re-establish a verified receipt, not inherit authority.
    token='presentation-two';
    await v.readLatest(cx,false);
    expect(ops.splice(0)).toEqual([['reconcile',undefined],['check',true]]);
    expect(v.presentationRead).toBe(token);expect(v.chatRead.phase).toBe('ready');
    await v.readLatest(cx,false);
    expect(ops.splice(0)).toEqual([['tail',undefined]]);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('retained incremental reads keep rewrite verification and reject an owner changed after sampling',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-retained-fence-'));
  try{
    const h=manualFixture(dir),{v,cx,path}=h,ops:any[]=[];
    v.alternatePresentation=true;
    v.log=async(args:string[])=>{const {op,full}=JSON.parse(args[2]);ops.push([op,full]);return log(args,dir);};
    await v.readLatest(cx,true);expect(v.chatRead.phase).toBe('ready');ops.length=0;
    writeFileSync(path,claudeLine('Edited recording','one'));
    await v.readLatest(cx,false);
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Edited recording']);
    expect(ops.splice(0)).toEqual([['tail',undefined],['check',true]]);
    const old=v.conv,end=v.end,authority=v.chatRead.authority(),read=v.log;
    appendFileSync(path,claudeLine('Unverified owner response','two'));
    v.log=async(args:string[])=>{const r=await read(args);h.terminal.created_ms++;return r;};
    await v.readLatest(cx,false);
    expect(ops).toEqual([['tail',undefined]]);expect(v.chatRead.phase).toBe('stale');
    expect(v.chatRead.permits(authority)).toBe(false);
    expect(v.conv).toBe(old);expect(v.end).toBe(end);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('native Refresh queues behind an older sample, coalesces clicks, and merges the newly recorded reply once',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-native-'));
  try{
    const h=manualFixture(dir),{v,cx,path}=h;
    await v.readLatest(cx,false);
    const old=v.conv, draft=v.draft, asks=v.asks;
    let release!:()=>void, reads=0;
    v.log=async(args:string[])=>{
      const sample=log(args,dir);if(JSON.parse(args[2]).op==="check")return sample;reads++;
      if(reads===1)await new Promise<void>(r=>{release=r;});
      return sample;
    };
    const auto=v.readLatest(cx,false);
    appendFileSync(path,claudeUser('Recorded Terminal prompt','prompt')+claudeLine('Latest message after Terminal use','two'));
    v.refreshChat(cx);v.refreshChat(cx);
    expect(v.chatRead.status.manual).toBe(true);
    expect(h.spawned).toHaveLength(1);expect(h.askRefreshes()).toBe(1);
    expect(h.counts()).toEqual({lookups:0,finds:0});
    release();await auto;await h.spawned[0];
    expect(h.counts()).toEqual({lookups:2,finds:1});
    expect(reads).toBe(2);
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Already recorded','Recorded Terminal prompt','Latest message after Terminal use']);
    expect(v.chatRead.phase).toBe('ready');
    expect(v.pinned).toBe(false);expect(v.scrollTop).toBe(42);expect(v.draft).toBe(draft);expect(v.asks).toBe(asks);
    expect(old.items).toHaveLength(1);
    const published=v.conv;
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.conv).toBe(published);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

// SHEP-123's independent request refresh must survive SHEP-137's manual
// trailing read. Only the recorded bytes are sampled again; an unrelated
// delayed request inventory must not hold the final conversation commit.
test('a delayed request inventory does not block the coalesced transcript Refresh',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-independent-'));
  let releaseAsk=()=>{},releaseSample=()=>{};
  try{
    const h=manualFixture(dir),{v,cx,path}=h;await v.readLatest(cx,false);
    let asks=0,reads=0,checks=0,askFinished=false,signalSample!:()=>void;
    const sampled=new Promise<void>(r=>{signalSample=r;});
    v.readRequests=async(_cx:any,manual:boolean)=>{
      expect(manual).toBe(true);asks++;
      await new Promise<void>(r=>{releaseAsk=r;});askFinished=true;
    };
    v.log=async(args:string[])=>{
      const sample=log(args,dir);
      if(JSON.parse(args[2]).op==='check'){checks++;return sample;}
      if(++reads===1)await new Promise<void>(r=>{releaseSample=r;signalSample();});
      return sample;
    };
    v.refreshChat(cx);await sampled;
    expect(asks).toBe(1);expect(askFinished).toBe(false);
    appendFileSync(path,claudeLine('Newest while inventory waits','two'));
    v.refreshChat(cx);v.refreshChat(cx);
    expect(h.spawned).toHaveLength(1);expect(v.chatRead.status.manual).toBe(true);
    const read=v.logRead;releaseSample();await read;
    expect(v.chatRead.phase).toBe('ready');expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Already recorded','Newest while inventory waits']);
    expect({asks,reads,checks,askFinished}).toEqual({asks:1,reads:2,checks:2,askFinished:false});
    releaseAsk();await h.spawned[0];expect(askFinished).toBe(true);
  }finally{releaseSample();releaseAsk();rmSync(dir,{recursive:true,force:true});}
});

test('native Refresh failures preserve a ready conversation and are retryable; closing invalidates a late result',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-retry-'));
  try{
    const h=manualFixture(dir),{v,cx,path}=h;
    await v.readLatest(cx,false);const old=v.conv,end=v.end;
    appendFileSync(path,claudeLine('Late reply','two'));
    h.fail();v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.chatRead.error).toContain('Cannot read');expect(v.conv).toBe(old);expect(v.end).toBe(end);
    h.recover();v.log=async()=>({code:1,stdout:'T 999 0 999\n'});
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.chatRead.error).toContain('Try again');expect(v.conv).toBe(old);expect(v.end).toBe(end);
    v.log=async(args:string[])=>log(args,dir);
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
    h.terminal.foreground.name='wrapper';v.logOwnerStamp=logOwner(h.terminal); // status + exact process-tree FIND, as automatic follows locally
    await v.readLatest(cx,false);const old=v.conv,epoch=v.readEpoch;
    const id='99992222-3333-4444-5555-666677778888',next=join(project,id+'.jsonl');
    writeFileSync(next,claudeLine('The new recorded conversation','new'));
    writeFileSync(join(registry,process.pid+'.json'),JSON.stringify({sessionId:id}));
    // The fixture rejects an unexpected reset; allow the actual reset here for a verified new provider path.
    delete v.reset;
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.path).toBe(next);expect(v.readEpoch).toBe(epoch+1);
    expect(v.conv.items.map((i:any)=>i.text)).toEqual(['The new recorded conversation']);
    expect(old.items.map((i:any)=>i.text)).toEqual(['Already recorded']);
    expect(v.chatRead.phase).toBe('ready');
    expect(h.counts()).toEqual({lookups:2,finds:1});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('automatic nonzero, malformed, partial and missing reads retain cursor and equal recovery clears stale without content work',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-lane-')),path=join(dir,'fixture.jsonl');
  try{
    writeFileSync(path,line('Verified reply'));
    const {v,cx}=host(path,()=>Promise.resolve(null));
    let notifications=0;cx.notify=()=>{notifications++;};
    await v.readLatest(cx,false);const conv=v.conv,oldRecords=v.records,end=v.end;
    const original=v.log,good=log(['tail',path,String(end)]);
    const baselineRevision=v.chatRead?.contentRevision;
    const baselineAuthority=v.chatRead?.authority();
    const baselineTime=v.chatRead?.checkedAt;
    for(const response of [
      {code:1,stdout:good.stdout},
      {code:0,stdout:'T '+end+' '+end+' '+end+'\n'},
      {code:0,stdout:good.stdout.replace('#done','')},
      {code:0,stdout:'missing\n'},
      {code:0,stdout:'lineage\n'},
      {code:0,stdout:'T '+(end+10)+' '+end+' '+end+' '+v.logIdentity+'\n#done\n'},
    ]){
      v.log=async()=>response;await v.readLatest(cx,false);
      expect(v.conv).toBe(conv);expect(v.records).toBe(oldRecords);expect(v.end).toBe(end);
      expect(v.chatRead?.phase).toBe('stale');expect(v.chatRead?.checkedAt).toBe(baselineTime);
    }
    v.log=original;await v.readLatest(cx,false);
    expect(v.chatRead.phase).toBe('ready');expect(v.chatRead.error).toBeNull();
    expect(v.conv).toBe(conv);expect(v.chatRead.contentRevision).toBe(baselineRevision);
    expect(v.chatRead.permits(baselineAuthority)).toBe(false);
    const count=notifications;
    for(let i=0;i<5;i++)await v.readLatest(cx,false);
    expect(notifications).toBe(count);
    appendFileSync(path,line('New verified message').slice(0,-1));
    await v.readLatest(cx,false);expect(v.chatRead.phase).toBe('stale');expect(v.end).toBe(end);
    appendFileSync(path,'\n');await v.readLatest(cx,false);
    expect(v.chatRead.phase).toBe('ready');expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Verified reply','New verified message']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a complete empty log is a verified empty snapshot; an old delayed scope cannot overwrite it',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-late-scope-')),path=join(dir,'fixture.jsonl'),next=join(dir,'next.jsonl');
  try{
    writeFileSync(path,line('Old reply'));writeFileSync(next,'');
    const {v,cx}=host(path,()=>Promise.resolve(null));await v.readLatest(cx,false);
    const oldLane=v.chatRead,oldConv=v.conv;let release!:()=>void;
    v.log=async(args:string[])=>{const r=log(args);await new Promise<void>(resolve=>{release=resolve;});return r;};
    appendFileSync(path,line('Late old reply'));const inflight=v.readLatest(cx,false);
    v.path=next;v.addr='new';v.readEpoch++;v.conv=null;v.start=null;v.end=0;v.records=[];v.logIdentity=null;v.byteReceipt=null;
    v.log=async(args:string[])=>log(args);
    await v.readLatest(cx,false);const empty=v.conv,scope=v.chatRead.scope;
    release();await inflight;
    expect(empty.items).toEqual([]);expect(v.conv).toBe(empty);expect(v.chatRead.phase).toBe('ready');
    expect(v.chatRead.scope).toBe(scope);expect(oldLane.disposed).toBe(true);
    expect(oldConv.items.map((x:any)=>x.text)).toEqual(['Old reply']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a confirmed new inode retires old history even when its first replacement page fails',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chat-native-generation-')),path=join(dir,'fixture.jsonl');
 try{
  writeFileSync(path,line('Old generation'));const {v,cx}=host(path,()=>Promise.resolve(null));
  await v.readLatest(cx,false);const old=v.conv,epoch=v.readEpoch;
  renameSync(path,path+'.old');writeFileSync(path,line('New generation'));
  v.log=async(args:string[])=>args[0]==='receipt'&&JSON.parse(args[2]).op==='page'?{code:1,stdout:''}:log(args);
  await v.readLatest(cx,false);
  expect(v.readEpoch).toBe(epoch+1);expect(v.conv).toBeNull();expect(v.chatRead.phase).toBe('error');
  expect(old.items[0].text).toBe('Old generation');
  v.log=async(args:string[])=>log(args);await v.readLatest(cx,false);
  expect(v.chatRead.phase).toBe('ready');expect(v.conv.items.map((r:any)=>r.text)).toEqual(['New generation']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('remote reads fence a late linked-machine replacement and refuse to sample another link',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chat-remote-scope-')),path=join(dir,'fixture.jsonl');
 try{
  writeFileSync(path,line('Remote verified'));
  let id='owner-1',checks=0,reads=0;
  const {v,cx}=host(path,()=>Promise.resolve(null),{hc:async()=>{throw Error('no lifecycle action')},exec:async()=>{throw Error('no write')},
   remoteConnection:async()=>{checks++;return{machine:'peer',id,session:'test'}}});
  Object.assign(v,{addr:'peer/fixture',machine:'peer',locate:async()=>true,log:async(args:string[])=>{reads++;return log(args)}});
  await v.readLatest(cx,false);const old=v.conv;expect(v.chatRead.phase).toBe('ready');
  appendFileSync(path,line('Not from the owner'));
  v.log=async(args:string[])=>{reads++;const result=log(args);id='owner-2';return result};
  await v.readLatest(cx,false);
  expect(v.conv).toBe(old);expect(v.chatRead.phase).toBe('stale');
  const before=reads;await v.readLatest(cx,false);
  expect(reads).toBe(before);expect(v.conv).toBeNull();expect(v.remoteUnavailable).toBe(true);expect(v.chatRead.phase).toBe('error');
  expect(checks).toBe(5);
 }finally{rmSync(dir,{recursive:true,force:true});}
});


// A Ready worker can disappear between a failed live FIND and the next
// existing follower pass. The recorded path came from that exact task view;
// the live discovery error must not poison its verified, one-shot history.
test('ended task reads its recorded log even after live session lookup failed', async () => {
  const dir=mkdtempSync(join(tmpdir(),'chat-ended-worker-')),path=join(dir,'fixture.jsonl');
  try {
    writeFileSync(path,line('Saved worker reply'));
    let gone=false,lookups=0,finds=0,reads=0;
    const {v,cx}=host(path,()=>{throw Error('recorded history must not open a watch');},{
      hc:async(args:string[])=>{
        expect(args).toEqual(['get','fixture','--json']);lookups++;
        return gone?{code:1,stdout:'',stderr:JSON.stringify({error:{kind:'not_found',message:'no terminal'}})}:
          {code:0,stdout:JSON.stringify({address:'fixture',state:'live',foreground:{pid:123,name:'codex'},status:{app:'codex'},labels:{}})};
      },
      exec:async(cmd:string,args:string[])=>{
        expect([cmd,...args]).toEqual(['sh','-c',FIND,'chat','codex','123','receipt']);finds++;return {code:1,stdout:''};
      }
    });
    Object.assign(v,{path:null,thread:true,taskView:{},taskKey:{},endedLog:{path,kind:'codex'},
      dfltFor:'codex|123',gatedFeature:()=>false,loadFirst(){},log:async(args:string[])=>{reads++;return log(args)}});
    await v.readLatest(cx,true);
    expect(v.chatRead.phase).toBe('error');expect(v.logUnverified).toBe(true);
    gone=true;
    await v.follow(cx);
    expect(v.historical).toBe(true);expect(v.logWait.disposed).toBe(true);
    expect(v.chatRead.phase).toBe('ready');expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Saved worker reply']);
    expect({lookups,finds,reads}).toEqual({lookups:2,finds:1,reads:1});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a terminal generation changed after the log sample cannot publish old authority',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chat-refresh-terminal-generation-'));
  try{
    const h=manualFixture(dir),{v,cx,path}=h;await v.readLatest(cx,false);
    const old=v.conv,end=v.end,real=v.log;
    appendFileSync(path,claudeLine('Uncommitted candidate','new'));
    let changed=false;
    v.log=async(args:string[])=>{
      const r=await real(args);
      if(!changed&&JSON.parse(args[2]).op==="reconcile"){changed=true;h.terminal.created_ms++;}
      return r;
    };
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.chatRead.phase).toBe('stale');expect(v.conv).toBe(old);expect(v.end).toBe(end);
    delete v.reset;v.log=real;
    v.refreshChat(cx);await h.spawned.at(-1);
    expect(v.chatRead.phase).toBe('ready');expect(v.conv.items.map((i:any)=>i.text)).toEqual(['Already recorded','Uncommitted candidate']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});


test('manual transcript refresh survives one unavailable metadata read and retains real failure',async()=>{
  for(const stage of ['locate','publication','persistent']){
    const dir=mkdtempSync(join(tmpdir(),'chat-read-unavailable-'));
    try{
      const h=manualFixture(dir);await h.v.readLatest(h.cx,false);
      const prior=h.v.conv,draft=h.v.draft,asks=h.v.asks;
      h.failCoreAt(...(stage==='persistent'?[1,2]:stage==='locate'?[1]:[2]));
      appendFileSync(h.path,claudeLine('Recorded during transport interruption','next'));
      await h.v.readLatest(h.cx,true,true);
      expect(h.v.draft).toBe(draft);expect(h.v.asks).toBe(asks);
      if(stage==='persistent'){
        expect(h.v.chatRead.phase).toBe('stale');expect(h.v.conv).toBe(prior);
        expect(h.counts().lookups).toBe(2);
      }else{
        expect(h.v.chatRead.phase).toBe('ready');
        expect(h.v.conv.items.map((i:any)=>i.text)).toEqual(['Already recorded','Recorded during transport interruption']);
        expect(h.counts().lookups).toBe(3);
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
