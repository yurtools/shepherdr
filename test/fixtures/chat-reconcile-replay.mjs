// SHEP-137: the same scratch reproduction runs on accepted main and this
// branch. Extract the real native read controller; execute the actual FIND
// and LOG with synthetic registry/rollout files. No terminal output/actions.
import fs from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";

const root=resolve(process.argv[2]??"."),expectFixed=process.argv.includes("--assert-fixed");
const imp=p=>import(pathToFileURL(join(root,p)));
const C=await imp("core/chat-log.js"), V=await imp("core/chat-view.js");
const {RefreshLane}=await imp("core/pane-refresh.js"),{BgJobs}=await imp("core/bg-jobs.js");
const {foregroundKind,terminalStamp}=await imp("core/remote-session.js");
const {liveTaskTerminal}=await imp("core/task-owner.js"),{runningFeatureAssistant}=await imp("core/spaces.js");
const {ChatReader}=await imp("core/chat-reader.js");
const source=fs.readFileSync(join(root,"mods/chat/main.js"),"utf8");
const extract=name=>{
  const m=new RegExp("^  (?:async )?"+name+"\\(","m").exec(source);assert(m,name);
  return source.slice(m.index,source.indexOf("\n  }",m.index)+4);
};
let f;
const counts=()=>({get:0,find:0,data:0,check:0,wire:0,records:0,notify:0,spawn:0,active:0,peak:0});
const forbidden=()=>{throw Error("Unexpected action or lifecycle write");};
const io=async(script,args)=>{
  const isFind=script===C.FIND;let kind;
  if(isFind){
    f.c.find++;assert.equal(args[0],"chat");assert.equal(args[1],f.kind);assert.equal(Number(args[2]),process.pid);
  }else{
    assert.equal(script,C.LOG);assert(f.paths.includes(args[2]));
    kind=args[1]==="receipt"?JSON.parse(args[3]).op:args[1];
    assert(["page","tail","reconcile","check","earlier"].includes(kind));
    f.c[kind==="check"?"check":"data"]++;
  }
  f.c.active++;f.c.peak=Math.max(f.c.peak,f.c.active);
  try {
    const p=spawnSync("sh",["-c",script,...args],{env:{HOME:f.dir,PATH:"/usr/bin:/bin"},encoding:"utf8",timeout:10000,maxBuffer:16*1024*1024});
    if(p.error)throw p.error;
    if(!isFind){f.c.wire+=Buffer.byteLength(p.stdout);f.c.records+=C.records(p.stdout).records.length;}
    const result={code:p.status,stdout:p.stdout,stderr:p.stderr};
    if(!isFind&&kind!=="check"&&f.delay){const gate=f.delay;f.delay=null;await gate();}
    return result;
  } finally{f.c.active--;}
};
const deps={...C,RefreshLane,BgJobs,ownWords:V.ownWords,liveTaskTerminal,runningFeatureAssistant,foregroundKind,terminalStamp,
  KINDS:{claude:"claude",codex:"codex","claude-code":"claude"},PAGE:200,KEEP:2000,FIND_LIMITS:{pageRecords:10000},
  norm:s=>String(s??"").trim(),same:(a,b)=>a===b,
  hc:async args=>{assert.deepEqual(args,["get","fixture","--json"]);f.c.get++;return{code:0,stdout:JSON.stringify(f.terminal)};},
  exec:async(cmd,args,opts)=>{assert.equal(cmd,"sh");assert.equal(opts.on,null);return io(args[1],args.slice(2));},
  panes:()=>[{pane:"chat-fixture",mod:"chat"}],terminals:()=>[f.terminal],
  starting:()=>false,rememberChatSession:()=>{},agent:{launchPrefix:forbidden},slash:{},remoteConnection:forbidden,
  checkedTaskCore:forbidden,reopenRemote:forbidden,setShared:()=>{},INBOX_REFRESH:"inert"};
const Chat=new Function(...Object.keys(deps),"return class {\n"+[
  "reset","locate","locateRecordedTask","acceptLog","readScope","readLatest","refreshChat","pull","rebuild","commitConversation","historyRecords","settlePending","set"
].map(extract).join("\n")+"\n}")(...Object.values(deps));
const uuid=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const stamp="2026-01-01T00:00:00Z";
const line=(ordinal,type,payload)=>JSON.stringify({timestamp:stamp,ordinal,type,payload})+"\n";
const meta=(n=0,base=null,sid=uuid(1),source="cli")=>line(n,"session_meta",{id:sid,source,history_mode:"paginated",...(base?{history_base:base}:{})});
const message=(text,n=1)=>f.kind==="codex"?line(n,"response_item",{type:"message",role:"assistant",id:uuid(n),content:[{type:"output_text",text}]}):
  JSON.stringify({isSidechain:false,type:"assistant",uuid:uuid(n),timestamp:stamp,sessionId:uuid(1),message:{role:"assistant",content:[{type:"text",text}]}})+"\n";
const rows=v=>v?.conv?.items.filter(i=>i.kind==="agent").map(i=>i.text)??[];
function setup(kind,role="ordinary"){
  const dir=fs.mkdtempSync(join(tmpdir(),"shep137-fixture-")),folder=join(dir,kind==="codex"?"account/sessions/2026/01/01":".claude/projects/fixture");
  fs.mkdirSync(folder,{recursive:true});
  const path=join(folder,kind==="codex"?"rollout-2026-01-01-"+uuid(1)+".jsonl":uuid(1)+".jsonl");
  const labels={"herdr.chat":"chat-fixture",...(role==="feature"?{"herdr.role":"feature","herdr.feature":"feature","herdr.coordinator.space":"space"}:role==="task"?{"herdr.role":"worker","herdr.task":"fixture#1","herdr.task.space":"space","herdr.feature":"feature"}:{})};
  f={dir,kind,role,folder,path,paths:[path],c:counts(),fds:[],terminal:{address:"fixture",state:"live",keep:true,created_ms:123,pid:42,cwd:"/fixture",foreground:{pid:process.pid,name:kind,cwd:"/fixture",argv:[kind]},status:{app:kind},labels}};
  fs.writeFileSync(path,(kind==="codex"?meta():"")+message("old text"));
  if(kind==="codex")f.fds.push(fs.openSync(path,"a"));
  else{
    const reg=join(dir,".claude/sessions");fs.mkdirSync(reg,{recursive:true});
    f.registry=join(reg,process.pid+".json");
    fs.writeFileSync(f.registry,JSON.stringify({pid:process.pid,sessionId:uuid(1)}));
  }
}
function cleanup(){for(const fd of f.fds)fs.closeSync(fd);fs.rmSync(f.dir,{recursive:true,force:true});f=null;}
function view(){
  const v=new Chat(),jobs=[],draft={text:"synthetic draft"},selection={id:"synthetic selection"};
  const cx={notify(){f.c.notify++},sleep:async()=>{},spawn(fn){f.c.spawn++;jobs.push(Promise.resolve(fn(cx)));return jobs.at(-1);}};
  Object.assign(v,{addr:"fixture",machine:null,role:f.role==="task"?"worker":f.role==="feature"?"feature":null,thread:f.role==="task",
    feature:f.role==="ordinary"?null:"feature",taskKey:{machine:null,slug:"fixture",id:1,folder:"/fixture"},taskView:f.role==="task"?{space:"space",feature:"feature"}:null,
    currentFeature:()=>({id:"feature",space:"space"}),gatedFeature:()=>false,historyClosed:false,phase:"finding",readEpoch:0,path:null,kind:null,start:null,end:0,conv:null,
    records:[],pending:[],replied:[],myReacts:new Map(),own:new Set(),asks:[],cards:{keep(){}},dfltFor:f.kind+"|"+process.pid,
    pinned:false,range:{start:8},draft,selection,clearHistory(){},clearLinkedMarkdown(){},retryPreparation(){},loadFirst(){},
    log:args=>io(C.LOG,["log",...args]),readRequests:async()=>{},assistant:()=>false,loadEarlier:forbidden,checkLost:forbidden,follow_to:forbidden});
  return {v,cx,jobs,retained:()=>v.draft===draft&&v.selection===selection,
    async refresh(){const n=jobs.length;v.refreshChat(cx);if(jobs.length>n)await jobs.at(-1);},
    async cold(){await v.readLatest(cx,true);assert.equal(v.chatRead.phase,"ready",v.chatRead.error);},
    close(){v.historyClosed=true;v.chatRead?.dispose();}};
}
const out=(scenario,data)=>console.log(JSON.stringify({scenario,...data}));
const delta=old=>Object.fromEntries(Object.keys(old).map(k=>[k,f.c[k]-old[k]]));
let corrected=0;
for(const kind of ["claude","codex"])for(const role of ["ordinary","feature","task"]){
  setup(kind,role);
  try{
    const h=view();await h.cold();
    fs.appendFileSync(f.path,message("second msg",2));await h.refresh();
    assert.deepEqual(rows(h.v),["old text","second msg"]);const old=h.v.conv,record=h.v.records[0],st=fs.statSync(f.path);
    h.v.pinned=false;
    fs.writeFileSync(f.path,fs.readFileSync(f.path,"utf8").replace("second msg","newest msg"));
    const next=fs.statSync(f.path);assert.equal(st.ino,next.ino);assert.equal(st.size,next.size);
    const before={...f.c};await h.refresh();await h.refresh();
    const actual=rows(h.v),metrics=delta(before),exact=actual.join("|")==="old text|newest msg";
    corrected+=Number(exact);
    assert(h.retained());assert(!h.v.pinned);assert.deepEqual(rows({conv:old}),["old text","second msg"]);
    if(expectFixed){assert(exact);assert.equal(h.v.chatRead.phase,"ready");assert.equal(h.v.records[0],record);}
    const cold=view();await cold.cold();assert.deepEqual(rows(cold.v),["old text","newest msg"]);
    out("same-size rewrite",{kind,role,exact,phase:h.v.chatRead.phase,wireBytes:metrics.wire,reads:metrics.data,checks:metrics.check,find:metrics.find,get:metrics.get,records:metrics.records,unchangedRecordRef:h.v.records[0]===record});
    h.close();cold.close();
  }finally{cleanup();}
}
out("same-size total",{exact:corrected,total:6});if(expectFixed)assert.equal(corrected,6);
for(const kind of ["claude","codex"]){
  setup(kind);
  try{
    const h=view();await h.cold();const raw=fs.readFileSync(f.path,"utf8");
    fs.writeFileSync(f.path,raw.replace("old text","new text")+message("new suffix",2));
    await h.refresh();const actual=rows(h.v);
    if(expectFixed)assert.deepEqual(actual,["new text","new suffix"]);
    out("rewrite and append",{kind,actual,phase:h.v.chatRead.phase});
    h.close();
  }finally{cleanup();}
}
setup("claude");
try{
  const h=view();await h.cold();let release,sampled;
  const sampledPromise=new Promise(r=>sampled=r);
  f.delay=()=>{sampled();return new Promise(r=>release=r);};
  const before={...f.c};h.v.refreshChat(h.cx);await sampledPromise;
  fs.appendFileSync(f.path,message("completed during Refresh",2));
  h.v.refreshChat(h.cx);h.v.refreshChat(h.cx);assert.equal(h.v.chatRead.manual,true);
  release();await h.jobs.at(-1);const metrics=delta(before),actual=rows(h.v);
  if(expectFixed){assert.deepEqual(actual,["old text","completed during Refresh"]);assert.equal(metrics.data,2);assert.equal(metrics.spawn,1);assert.equal(h.v.chatRead.phase,"ready");}
  out("three clicks after sample",{clicks:3,dataReads:metrics.data,checks:metrics.check,find:metrics.find,get:metrics.get,spawn:metrics.spawn,peak:f.c.peak,actual,phase:h.v.chatRead.phase});
  h.close();
}finally{cleanup();}
for(const kind of ["claude","codex"]){
  setup(kind);
  try{
    const r=new ChatReader({sh:io},"fixture");await r.locate(f.terminal,true);await r.pull(true);
    const old=r.conv,raw=fs.readFileSync(f.path,"utf8");fs.writeFileSync(f.path,raw.replace("old text","new text")+message("new suffix",2));
    await r.locate(f.terminal,true);await r.pull(true);const actual=rows(r);
    if(expectFixed)assert.deepEqual(actual,["new text","new suffix"]);
    out("shared service reader",{kind,actual,immutable:rows({conv:old}).join()==="old text"});
  }finally{cleanup();}
}
