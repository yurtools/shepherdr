// SHEP-107 accepted controller schedule, replayed against exact source
// (node test/fixtures/chat-refresh-replay.mjs <archive-or-worktree>).
// Real follower, readLatest, pull, LOG, Conversation; injected IO/frame timing,
// not GPUI, a provider, host paint, or real action. No live paths or helpers.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const root=resolve(process.argv[2]??'.'), get=p=>fs.readFileSync(root+'/'+p,'utf8');
const imp=p=>import(pathToFileURL(root+'/'+p));
function cls(source,deps,methods) {
 const src=methods.map(m=>{
  const a=new RegExp('^  (?:async )?'+m+'\\(', 'm').exec(source);assert(a,m);
  return source.slice(a.index,source.indexOf('\n  }',a.index)+4);
 }).join('\n');
 return new Function(...Object.keys(deps),'return class {\n'+src+'\n}')( ...Object.values(deps));
}
class Clock {
 constructor(delay=0){this.t=0;this.q=[];this.delay=delay;this.notifications=0;this.frames=0;this.pending=false;this.pendingWork=[];}
 after(ms, fn){let job={at:this.t+ms,fn};this.q.push(job);return{cancel:()=>{job.fn=null}}}
 notify(){this.notifications++;this.dirty=true;this.schedule()} hide(){this.hidden=true;} show(){this.hidden=false;this.schedule()} schedule(){if(this.hidden||!this.dirty||this.pending)return;this.pending=true;this.after(this.delay||16,()=>{this.pending=false;if(this.hidden||!this.dirty)return;this.dirty=false;this.frames++;this.onframe?.()})}
 cx(){return {notify:()=>this.notify(),spawn:f=>{const p=Promise.resolve(f(this.cx()));this.pendingWork.push(p);return p},timer:{after:(ms,fn)=>this.after(ms,()=>fn(this.cx())),every:()=>{}},focus_handle:()=>({}),sleep:ms=>new Promise(r=>this.after(ms,r))}}
 read(ms,val){return new Promise((res,rej)=>this.after(ms,()=>val instanceof Error?rej(val):res(val)))}
 async run(to){let steps=0;for(;;){for(let i=0;i<25;i++)await Promise.resolve();this.q.sort((a,b)=>a.at-b.at);const j=this.q[0];if(!j||j.at>to)break;assert(++steps<10000);this.q.shift();this.t=j.at;j.fn?.()}this.t=to;for(let i=0;i<25;i++)await Promise.resolve()}
}

const B=await imp('mods/chat/bounded-wait.js');
const CLog=await imp('mods/chat/core/chat-log.js');
const CV=await imp('mods/chat/core/chat-view.js');
const refresh=await imp('core/pane-refresh.js');
const source=get('mods/chat/main.js'), migrated=source.includes('  readScope()');
const date=1772946000000;
const encode=(i)=>JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'Reply '+i}]},timestamp:new Date(date+i*1000).toISOString()});
function fixture(h,file,wait) {
 const cx=h.cx();let reads=0,checks=0,broken=false,watch,count=0,opens=0,active=0,peak=0;
 const append=()=>fs.appendFileSync(file,encode(++count)+'\n');
 const Chat=cls(source,{...B,...CLog,...refresh,ownWords:CV.ownWords,PAGE:200,KEEP:2000,FIND_LIMITS:{pageRecords:10000},
  norm:s=>String(s??'').trim(),same:(a,b)=>a===b,starting:()=>false,openCard:()=>false,
  Date:class extends Date{static now(){return 100000+h.t}},
  watchFolder:()=>{opens++;active++;peak=Math.max(peak,active);let live=true;const p=new Promise(r=>watch=x=>{if(live){live=false;active--;r(x)}});p.cancel=()=>watch?.([]);return p}},
  ['follow',...(migrated?['readScope']:[]),'readLatest','pull','rebuild','commitConversation','historyRecords','settlePending','refreshChat']);
 const draft={text:'Unsent synthetic draft'},selection={id:'message'};
 const ch=Object.assign(new Chat,{path:file,kind:'codex',addr:'synthetic',readEpoch:0,start:null,end:0,records:[],pending:[],replied:[],myReacts:new Map(),phase:'finding',own:new Set(),
   log:args=>{const check=args[0]==="receipt"&&JSON.parse(args[2]).op==="check";if(check)checks++;else reads++;if(broken)return h.read(wait,{code:1,stdout:''});const p=spawnSync('sh',['-c',CLog.LOG,'log',...args],{encoding:'utf8',timeout:5000});return h.read(wait,{code:p.status,stdout:p.stdout});},
   locate:async()=>true,assistant:()=>null,readRequests:async()=>{},retryPreparation(){},lookJobs:async()=>{},flag:async()=>{},status:()=>null,ownTerminal:()=>null,alerts:()=>{},drainQueue(){},
   range:{start:9},pinned:false,scrollTop:42,draft,findSelected:selection});
 return {ch,cx,append,trigger:()=>watch?.([]),fail:()=>{broken=true},recover:()=>{broken=false},
   metrics:()=>({reads,checks,watchOpens:opens,peakWatches:peak,activeWatches:active}),state:()=>[h.t,ch.conv?.items.length??0,!!(migrated?ch.chatRead?.error:ch.error),migrated?ch.chatRead?.phase??null:ch.refreshStatus??null],
   retained:()=>ch.draft===draft&&ch.findSelected===selection&&!ch.pinned&&ch.scrollTop===42};
}
const tmp=fs.mkdtempSync(join(tmpdir(),'chat-replay-'));
try{
 for(const lag of [false,true])for(const scenario of ['manual','visible','hidden']){
  const h=new Clock(lag?250:16),wait=lag?750:30,file=join(tmp,'synthetic.jsonl');
  fs.writeFileSync(file,'');const f=fixture(h,file,wait),{ch,cx}=f,rendered=[];f.append();
  h.onframe=()=>rendered.push(f.state());
  h.after(0,()=>ch.follow(cx));h.after(1000,()=>{f.append();f.trigger()});
  h.after(2200,()=>{if(scenario==='hidden')h.hide()});
  h.after(2500,f.trigger);h.after(3500,()=>{f.fail();f.trigger()});
  h.after(4700,()=>{f.recover();f.append();if(scenario==='manual'){ch.refreshChat(cx);ch.refreshChat(cx)}else f.trigger()});
  h.after(6000,()=>{if(scenario==='hidden')h.show()});
  h.after(7000,f.append); // no watch edge: original 4s fallback
  await h.run(12000);ch.historyClosed=true;ch.logWait?.dispose();await h.run(12001);
  assert(rendered.some(x=>x[1]===2));assert(rendered.some(x=>x[1]===4));assert(f.retained());assert.equal(f.metrics().peakWatches,1);
  if(scenario==='hidden'){assert(!rendered.some(x=>x[0]>=2200&&x[0]<6000));assert.equal(rendered.find(x=>x[0]>=6000)[1],3);}
  if(migrated&&scenario==='manual')assert.equal(rendered.find(x=>x[1]===3)[2],false,'manual success must clear stale at that frame');
  console.log(JSON.stringify({mode:lag?'delayed':'idle',scenario,durationMs:12000,...f.metrics(),notifications:h.notifications,proxyFrames:h.frames,
   watchReplyLatencyMs:rendered.find(x=>x[1]===2)[0]-1000,thirdReplyLatencyMs:rendered.find(x=>x[1]===3)[0]-4700,missedWatchLatencyMs:rendered.find(x=>x[1]===4)[0]-7000,
   staleAtRecoveredFrame:rendered.find(x=>x[1]===3)[2],retainedState:f.retained(),timeline:rendered}));
 }
 // Same damaged envelope on both revisions. Capture the public pull result;
 // strict native pull should reject it without consuming the cursor.
 const h=new Clock(),file=join(tmp,'malformed.jsonl');fs.writeFileSync(file,encode(1)+'\n');
 const f=fixture(h,file,30),{ch,cx}=f;
 const actual=ch.log;
 let outcome=ch.pull(cx,true);await h.run(100);assert.equal(await outcome,true);
 const first=ch.conv,end=ch.end;
 ch.log=async()=>({code:0,stdout:`T ${end+50} ${end} ${end+50} ${ch.logIdentity}\n`});
 let rejected=false;try{await ch.pull(cx,true)}catch{rejected=true}
 console.log(JSON.stringify({case:'truncated success envelope',rejected,oldCursorRetained:ch.end===end,oldConversationRetained:ch.conv===first}));
 if(process.argv.includes('--expect-resilience'))assert(rejected&&ch.end===end&&ch.conv===first);
 ch.log=actual;
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
