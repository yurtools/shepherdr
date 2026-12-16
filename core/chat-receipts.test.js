// Real scratch transcript files and helper processes; no real agent, account,
// core, prompts or terminal stream. The reader runs the production wire.
import {test,expect} from "bun:test";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,appendFileSync,rmSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ChatReader} from "./chat-reader.js";
import {FIND,LOG,foundLog,verifiedRecords,records,recordedSample,recordedCheck,RETAINED_BYTES} from "./chat-log.js";

const uuid=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const line=(ordinal,type,payload)=>JSON.stringify({ordinal,type,payload})+"\n";
const meta=(ordinal=0,logical=1,base=null,source="cli")=>line(ordinal,"session_meta",{id:uuid(logical),source,history_mode:"paginated",...(base?{history_base:base}:{})});
const reply=(text,n)=>line(n,"response_item",{type:"message",role:"assistant",id:uuid(n),content:[{type:"output_text",text}]});
const claude=(text,n,session=1)=>JSON.stringify({isSidechain:false,type:"assistant",uuid:uuid(n),sessionId:uuid(session),message:{role:"assistant",content:[{type:"text",text}]}})+"\n";
const texts=r=>r.conv.items.filter(i=>i.kind==="agent").map(i=>i.text);
const term=(kind,pid=process.pid)=>({address:"fixture",state:"live",created_ms:1,pid:2,foreground:{name:kind,pid},status:{app:kind}});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),"shep-receipts-"));
  const requests=[];
  const io={sh:async(script,args)=>{
    requests.push({script:script===FIND?"FIND":"LOG",op:args[1]==="receipt"?JSON.parse(args[3]).op:args[1]});
    const r=Bun.spawnSync(["sh","-c",script,...args],{env:{PATH:process.env.PATH,HOME:dir}});
    return{code:r.exitCode,stdout:r.stdout.toString(),stderr:r.stderr.toString()};
  }};
  const file=(account,logical,generation)=>{const folder=join(dir,account,"sessions","2026","01","01");mkdirSync(folder,{recursive:true});return join(folder,"rollout-2026-01-01-"+uuid(logical)+(generation?"_"+uuid(generation):"")+".jsonl");};
  const dispose=()=>rmSync(dir,{recursive:true,force:true});
  return{dir,io,file,dispose,requests};
}
// Use an actual isolated writer, not the Bun test runner's process tree. In
// the shared CI runner its unrelated children/runtime descriptors are not a
// provider's descriptor inventory. Every mutation is acknowledged by the same
// synthetic foreground before FIND, without sleeps or a PID/age guess.
function writer(f, config = {}){
  const p=Bun.spawn(["python3","-u","-c",`
import json, sys
opened = {}
for raw in sys.stdin:
    op, key, *args = json.loads(raw)
    if op == "open":
        opened[key] = open(args[0], args[1])
    else:
        opened.pop(key).close()
    print("ok", flush=True)
`],{env:{PATH:process.env.PATH,HOME:f.dir,...config},stdin:"pipe",stdout:"pipe",stderr:"inherit"});
  const reader=p.stdout.getReader();let next=0;
  async function command(args){
    p.stdin.write(JSON.stringify(args)+"\n");p.stdin.flush();
    let timer;
    try{
      const ack=async()=>{let text="";while(text.length<3){const result=await reader.read();if(result.done)break;text+=Buffer.from(result.value).toString();}return text;};
      const result=await Promise.race([ack(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("fixture writer did not acknowledge")),2000);})]);
      if(result!=="ok\n")throw Error("fixture writer failed");
    }finally{clearTimeout(timer);}
  }
  return{pid:p.pid,open:async(path,mode="a")=>{const key=++next;await command(["open",key,path,mode]);return key;},close:key=>command(["close",key]),dispose:async()=>{p.stdin.end();await p.exited;await reader.cancel();}};
}
const force=async(r,t=null)=>{await r.locate(t,true);return r.pull(true);};
const asFixed=(f,p)=>new ChatReader(f.io,"fixture").fixed(p,"codex");

// Hidden provider data grows raw receipts without growing the projected list.
const hiddenMiB=n=>line(0,"ignored",{text:"x".repeat(16300)}).repeat(Math.ceil(n*1024*1024/16350));

test("hidden-heavy growth uses the 32 MiB cap and advances a verified recent window on Refresh",async()=>{
  const f=fixture(),path=join(f.dir,"byte-window.jsonl");
  try{
    writeFileSync(path,Array.from({length:500},(_,i)=>reply("Initial "+i+" "+"x".repeat(2000),i)).join(""));
    const r=asFixed(f,path);await r.pull(true);
    appendFileSync(path,hiddenMiB(18));await r.pull(true);
    expect(r.end-r.start).toBeGreaterThan(16*1024*1024);
    expect(r.records.length).toBeLessThan(2000);
    const before=r.start;
    appendFileSync(path,hiddenMiB(16)+Array.from({length:250},(_,i)=>reply("Latest "+i,1000+i)).join(""));
    await force(r);
    expect(r.start).toBeGreaterThan(before);expect(r.end-r.start).toBeLessThanOrEqual(24*1024*1024);
    expect(texts(r).at(-1)).toBe("Latest 249");expect(r.reconcileNeeded).toBe(false);
    appendFileSync(path,reply("Still following",1300));await r.pull(true);
    expect(texts(r).at(-1)).toBe("Still following");
  }finally{f.dispose();}
});

test("window advancement refuses an old rewrite and retains the last verified conversation",async()=>{
  const f=fixture(),path=join(f.dir,"window-rewrite.jsonl");
  try{
    const initial=reply("Original",1)+hiddenMiB(2);
    writeFileSync(path,initial);const r=asFixed(f,path);await r.pull(true);
    const old=r.conv,end=r.end;
    writeFileSync(path,initial.replace("Original","Replaced")+hiddenMiB(24)+reply("Newest",2));
    await expect(force(r)).rejects.toThrow("fully verified");
    expect(r.conv).toBe(old);expect(r.end).toBe(end);expect(r.reconcileNeeded).toBe(true);
    await expect(r.pull(true)).rejects.toThrow();expect(r.conv).toBe(old);
    // Repair the actual old bytes. Now full verification and window advance
    // may succeed; capacity recovery never blesses a changed old receipt.
    writeFileSync(path,initial+hiddenMiB(24)+reply("Newest",2));await force(r);
    expect(texts(r).at(-1)).toBe("Newest");
  }finally{f.dispose();}
});

test("small hidden records advance before exhausting the full-verification record budget",async()=>{
  const f=fixture(),path=join(f.dir,"raw-record-window.jsonl");
  try{
    writeFileSync(path,line(0,"ignored",{}));const r=asFixed(f,path);await r.pull(true);
    appendFileSync(path,line(0,"ignored",{}).repeat(11000));
    // Even an unchanged empty projection must publish its new history boundary.
    expect(await r.pull(true)).toBe(true);
    expect(r.start).toBeGreaterThan(0);
    expect(r.byteReceipt.spans.reduce((n,s)=>n+s[3],0)).toBeLessThanOrEqual(7500);
    appendFileSync(path,reply("Newest",2));await r.pull(true);
    await force(r);expect(texts(r).at(-1)).toBe("Newest");
  }finally{f.dispose();}
});

test("explicit earlier history is not silently discarded at the raw-byte cap",async()=>{
  const f=fixture(),path=join(f.dir,"protected-byte-window.jsonl");
  try{
    writeFileSync(path,Array.from({length:600},(_,i)=>reply("History "+i+" "+"x".repeat(3000),i)).join(""));
    const r=asFixed(f,path);await r.pull(true);expect(r.start).toBeGreaterThan(0);
    await r.earlier(true);expect(r.start).toBe(0);
    const old=r.conv,end=r.end;
    appendFileSync(path,hiddenMiB(33)+reply("Newest",1000));
    await expect(force(r)).rejects.toThrow("fully verified");
    expect(r.start).toBe(0);expect(r.end).toBe(end);expect(r.conv).toBe(old);
  }finally{f.dispose();}
});

test("an oversize single record fails without consuming the old cursor",async()=>{
  const f=fixture(),path=join(f.dir,"single-oversize.jsonl");
  try{
    writeFileSync(path,reply("First",1));const r=asFixed(f,path);await r.pull(true);
    const old=r.conv,end=r.end;
    appendFileSync(path,line(2,"ignored",{text:"x".repeat(RETAINED_BYTES+1)}));
    await expect(r.pull(true)).rejects.toThrow("fully verified");expect(r.conv).toBe(old);expect(r.end).toBe(end);
    await expect(asFixed(f,path).pull(true)).rejects.toThrow("fully verified");
  }finally{f.dispose();}
});

test("a full Refresh verifies earlier retained chunks even when growth leaves the tail boundary intact",async()=>{
  const f=fixture(),path=join(f.dir,"fixed.jsonl");
  try{
    const n=1000,entries=Array.from({length:n},(_,i)=>reply("Original "+String(i).padStart(4,"0")+" "+"x".repeat(180),i+1));
    writeFileSync(path,entries.join(""));
    const r=asFixed(f,path);await r.pull(true);r.keep=10000;
    const old=r.conv,refs=r.records,from=r.start;
    expect(r.byteReceipt.spans.length).toBeGreaterThan(4);
    writeFileSync(path,entries.join("").replace("Original 0002","Replaced 0002")+reply("Newest suffix",n+1));
    await force(r);
    expect(texts(r)[2]).toStartWith("Replaced 0002");
    expect(texts(r).at(-1)).toBe("Newest suffix");
    expect(texts(r)).toHaveLength(n+1);expect(r.start).toBe(from);
    expect(r.records[1]).toBe(refs[1]);expect(r.records[2]).not.toBe(refs[2]);expect(r.records[900]).toBe(refs[900]);
    expect(texts({conv:old})[2]).toStartWith("Original 0002");
    const current=r.conv;await force(r);expect(r.conv).toBe(current);
  }finally{f.dispose();}
});

test("explicitly earlier history is verified, reconciled and retained on equal and growing rewrites",async()=>{
  const f=fixture(),path=join(f.dir,"earlier.jsonl");
  try{
    const entries=Array.from({length:2200},(_,i)=>reply("Message "+String(i).padStart(4,"0")+" "+"x".repeat(500),i+1));
    writeFileSync(path,entries.join(""));
    const r=asFixed(f,path);await r.pull(true);expect(r.start).toBeGreaterThan(0);
    await r.earlier(true);expect(r.start).toBe(0);expect(r.records).toHaveLength(2200);
    writeFileSync(path,entries.join("").replace("Message 0003","Message with different length 0003"));
    await force(r);expect(texts(r)[3]).toStartWith("Message with different length 0003");expect(texts(r)).toHaveLength(2200);
    appendFileSync(path,reply("Append after earlier read",2201));await r.pull(true);
    expect(r.start).toBe(0);expect(texts(r)).toHaveLength(2201);expect(texts(r).at(-1)).toBe("Append after earlier read");
  }finally{f.dispose();}
});

test("a hidden malformed provider line cannot be consumed as an equal Refresh",async()=>{
  const f=fixture(),path=join(f.dir,"partial.jsonl");
  try{
    const first=reply("First",1),hidden=line(2,"ignored",{status:"valid"}),last=reply("Last",3);
    writeFileSync(path,first+hidden+last);const r=asFixed(f,path);await r.pull(true);
    const old=r.conv,end=r.end;
    writeFileSync(path,first+hidden.replace('"valid"','INVALID')+last);
    await expect(force(r)).rejects.toThrow("fully verified");expect(r.conv).toBe(old);expect(r.end).toBe(end);
    // Growth must not clear the failed full verification by accepting tail bytes.
    appendFileSync(path,reply("New",4));await expect(r.pull(true)).rejects.toThrow();expect(r.conv).toBe(old);expect(r.reconcileNeeded).toBe(true);
    writeFileSync(path,first+hidden+last+reply("New",4).slice(0,-1));await expect(force(r)).rejects.toThrow();
    appendFileSync(path,"\n");await force(r);expect(texts(r)).toEqual(["First","Last","New"]);
  }finally{f.dispose();}
});

test("a full Refresh beyond retained record budget is an explicit failure, not an equal success",async()=>{
  const f=fixture(),path=join(f.dir,"budget.jsonl");
  try{
    const raw='{"type":"ignored"}\n'.repeat(9950)+reply("Visible",1);
    writeFileSync(path,raw);const r=asFixed(f,path);await r.pull(true);r.keep=10000;
    appendFileSync(path,'{"type":"ignored"}\n'.repeat(100));await r.pull(true);
    const old=r.conv,end=r.end;
    await expect(force(r)).rejects.toThrow("read budget");
    expect(r.conv).toBe(old);expect(r.end).toBe(end);expect(r.reconcileNeeded).toBe(true);
    await expect(r.pull(true)).rejects.toThrow("read budget");expect(r.conv).toBe(old);
  }finally{f.dispose();}
});

test("receipt discovery never selects a guardian, read-only parent, or another writable main candidate",async()=>{
  const f=fixture(),w=writer(f);
  try{
    const main=f.file("account",1),parent=f.file("account",2),guard=f.file("account",3),other=f.file("other-account",4);
    writeFileSync(main,meta()+reply("Main",1));writeFileSync(parent,meta(0,2));writeFileSync(guard,meta(0,3,null,{subagent:{other:"guardian"}}));writeFileSync(other,meta(0,4)+reply("Other",1));
    const mainFd=await w.open(main);await w.open(parent,"r");await w.open(guard);
    const t=term("codex",w.pid),source=foundLog(await f.io.sh(FIND,["chat","codex",String(w.pid),"receipt"]));
    expect(source[4]).toBe(uuid(1));expect(source[5]).toBe(main);expect(source[7]).toBe(w.pid);
    const r=new ChatReader(f.io,"fixture");await r.locate(t,true);await r.pull(true);const old=r.conv,key=r.historyKey;
    await w.open(other);await expect(r.locate(t,true)).rejects.toThrow("Cannot read");
    expect(r.conv).toBe(old);expect(r.logUnverified).toBe(true);
    await w.close(mainFd);await r.locate(t,true);await r.pull(true);
    expect(r.historyKey).not.toBe(key);expect(texts(r)).toEqual(["Other"]);expect(r.sourceReceipt[3]).toBe(join(f.dir,"other-account"));
    // A logical UUID in metadata must agree with the filename, not a generation suffix.
    writeFileSync(other,meta(0,5)+reply("Invalid identity",1));
    await expect(r.locate(t,true)).rejects.toThrow("Cannot read");
  }finally{await w.dispose();f.dispose();}
});

test("Claude registry parse is exact and ambiguity, stale generation and wrong recorded UUID fail closed",async()=>{
  const f=fixture(), config=join(f.dir,".claude"), w=writer(f,{CLAUDE_CONFIG_DIR:config});
  try{
    const registry=join(config,"sessions",w.pid+".json"),project=join(config,"projects","a");
    mkdirSync(join(config,"sessions"),{recursive:true});mkdirSync(project,{recursive:true});
    const path=join(project,uuid(1)+".jsonl"),reg={pid:w.pid,sessionId:uuid(1)};
    writeFileSync(registry,JSON.stringify(reg,null,2));writeFileSync(path,claude("Current",1));
    await w.open(path,"r");
    const r=new ChatReader(f.io,"fixture"),t=term("claude",w.pid);await r.locate(t,true);await r.pull(true);const old=r.conv;
    const duplicate=join(config,"projects","b");mkdirSync(duplicate);
    writeFileSync(join(duplicate,uuid(1)+".jsonl"),claude("Unrelated",1));
    await expect(r.locate(t,true)).rejects.toThrow("Cannot read");expect(r.conv).toBe(old);
    rmSync(duplicate,{recursive:true});writeFileSync(registry,JSON.stringify({...reg,pid:w.pid+1}));
    await expect(r.locate(t,true)).rejects.toThrow("Cannot read");
    if(process.platform==="linux"){
      writeFileSync(registry,JSON.stringify({...reg,startedAt:1}));await expect(r.locate(t,true)).rejects.toThrow("Cannot read");
    }
    writeFileSync(registry,JSON.stringify(reg));writeFileSync(path,claude("Wrong UUID",1,2));
    await r.locate(t,true);await expect(r.pull(true)).rejects.toThrow("fully verified");expect(r.conv).toBe(old);
    writeFileSync(path,claude("Current corrected",1));await force(r,t);expect(texts(r)).toEqual(["Current corrected"]);
    writeFileSync(registry,JSON.stringify({...reg,sessionId:uuid(2)}));
    await expect(r.locate(t,true)).rejects.toThrow("Cannot read");expect(texts(r)).toEqual(["Current corrected"]);
  }finally{await w.dispose();f.dispose();}
});

test("same logical Codex generation retains only validated lineage, and invalid cuts never mix histories",async()=>{
  const f=fixture(),w=writer(f),t=term("codex",w.pid);
  f.io.yieldReplay=async()=>{await Bun.sleep(0);};
  try{
    const one=f.file("account",1),two=f.file("account",1,2);
    const prefix=meta()+reply("Retained prefix",1);
    writeFileSync(one,prefix+reply("Discarded tail",2));const fd=await w.open(one);
    const r=new ChatReader(f.io,"fixture");await r.locate(t,true);await r.pull(true);const old=r.conv,ref=r.records[0],key=r.historyKey;
    const cut={thread_id:uuid(1),end_byte_offset:Buffer.byteLength(prefix),end_ordinal_exclusive:2};
    writeFileSync(two,meta(2,1,{...cut,end_byte_offset:7})+reply("New generation",3));await w.close(fd);await w.open(two);
    await r.locate(t,true);expect(r.historyKey).not.toBe(key);expect(r.sourceReceipt[4]).toBe(uuid(1));
    await expect(r.pull(true)).rejects.toThrow("fully verified");expect(r.conv).toBe(old);
    writeFileSync(two,meta(2,1,cut)+reply("New generation",3));await force(r,t);
    expect(texts(r)).toEqual(["Retained prefix","New generation"]);expect(r.records[0]).toBe(ref);
    expect(r.byteReceipt.identity).toHaveLength(2);expect(r.byteReceipt.identity[0][2]).toBe(cut.end_byte_offset);
    // A retained parent's same-size edit changes consumed bytes without changing
    // the leaf's physical size, path, metadata, logical UUID, or generation.
    writeFileSync(one,readFileSync(one,"utf8").replace("Retained prefix","Replaced prefix"));
    await force(r,t);expect(texts(r)).toEqual(["Replaced prefix","New generation"]);
    writeFileSync(two,meta(2,1,{...cut,end_ordinal_exclusive:3})+reply("Invalid cut",3));
    const good=r.conv;await r.locate(t,true);await expect(r.pull(true)).rejects.toThrow();expect(r.conv).toBe(good);
  }finally{await w.dispose();f.dispose();}
});

test("a rewrite after sampling but before commit is rejected and a fresh sample recovers",async()=>{
  const f=fixture(),path=join(f.dir,"delayed.jsonl");
  try{
    writeFileSync(path,reply("Initial",1));const r=asFixed(f,path);await r.pull(true);
    const previous=r.conv,end=r.end,real=r.log.bind(r);let changed=false;
    appendFileSync(path,reply("First sample",2));
    r.log=async args=>{
      const result=await real(args);
      if(!changed&&JSON.parse(args[2]).op==="reconcile"){
        changed=true;writeFileSync(path,readFileSync(path,"utf8").replace("First sample","Final sample"));
      }
      return result;
    };
    await expect(force(r)).rejects.toThrow("changed during");expect(r.conv).toBe(previous);expect(r.end).toBe(end);
    r.log=real;await force(r);expect(texts(r)).toEqual(["Initial","Final sample"]);
  }finally{f.dispose();}
});

test("a concurrent append publishes the complete sampled prefix and still detects a rewrite with growth",async()=>{
  const f=fixture(),path=join(f.dir,"concurrent.jsonl"),mutation=join(f.dir,"mutation"),bin=join(f.dir,"bin");
  mkdirSync(bin);
  writeFileSync(join(bin,"awk"),[
    "#!/bin/sh",
    'if [ "$MUTATE_RECORDING" = append ]; then cat "$MUTATION" >> "$RECORDING"; fi',
    'if [ "$MUTATE_RECORDING" = rewrite ]; then cat "$MUTATION" > "$RECORDING"; fi',
    `exec "${Bun.which("awk")}" "$@"`,
    "",
  ].join("\n"),{mode:0o700});
  const log=(change="")=>async args=>{
    const result=Bun.spawnSync(["sh","-c",LOG,"log",...args],{env:{HOME:f.dir,PATH:`${bin}:${process.env.PATH}`,
      RECORDING:path,MUTATION:mutation,MUTATE_RECORDING:change}});
    return {code:result.exitCode,stdout:result.stdout.toString(),stderr:result.stderr.toString()};
  };
  try{
    const sample=(before,change)=>recordedSample(log(change),{...before,path,conv:{}});
    writeFileSync(path,reply("Initial",1));
    const first=await recordedSample(log(),{path,start:null,records:[]});
    appendFileSync(path,reply("First complete reply",2)+line(2,"event_msg",{type:"token_count"}));
    const next=reply("Second complete reply",3);
    writeFileSync(mutation,next.slice(0,-8));
    const inode=statSync(path).ino;
    const second=await sample(first,"append");
    expect(statSync(path).ino).toBe(inode);
    expect(second.end).toBe(second.byteReceipt.size);
    expect(second.ahead).toBe(true);
    expect(second.records[0]).toBe(first.records[0]);
    expect(await recordedCheck(log(),{path},second,true)).toBe(true);

    const partial=await sample(second);
    expect(partial.byteReceipt.incomplete).toBe(true);
    expect(partial.end).toBe(second.end);
    expect(partial.records).toBe(second.records);
    appendFileSync(path,next.slice(-8));
    const complete=await sample(partial);
    expect(complete.end).toBe(statSync(path).size);
    expect(complete.records.filter(r=>r.data.includes("Second complete reply"))).toHaveLength(1);

    appendFileSync(path,reply("Third reply",4)+line(4,"event_msg",{type:"token_count"}));
    writeFileSync(mutation,readFileSync(path,"utf8").replace("Initial","Changed")+reply("Added with the rewrite",5));
    await expect(sample(complete,"rewrite")).rejects.toThrow("fully verified");
    expect(statSync(path).ino).toBe(inode);
  }finally{f.dispose();}
});

test("cached tool offsets are refused until changed raw output is verified",async()=>{
  const f=fixture(),path=join(f.dir,"tool.jsonl");
  f.io.yieldReplay=async()=>{await Bun.sleep(0);};
  const call=line(1,"response_item",{type:"function_call",name:"shell_command",call_id:"tool-id",arguments:'{"command":"fixture"}'});
  const result=text=>line(2,"response_item",{type:"function_call_output",call_id:"tool-id",output:text});
  try{
    writeFileSync(path,call+result("old output"));const r=asFixed(f,path);await r.pull(true);
    const steps=r.conv.items.find(i=>i.kind==="tools").steps;
    expect((await r.results(steps)).get("tool-id")).toBe("old output");
    writeFileSync(path,call+result("new output"));
    await expect(r.results(steps)).rejects.toThrow("not available");
    await force(r);expect((await r.results(r.conv.items.find(i=>i.kind==="tools").steps)).get("tool-id")).toBe("new output");
  }finally{f.dispose();}
});

test("receipt envelopes cannot consume a truncated or fabricated range",async()=>{
  const f=fixture(),path=join(f.dir,"wire.jsonl");
  try{
    writeFileSync(path,reply("A real record",1));
    const result=await f.io.sh(LOG,["log","receipt",path,JSON.stringify({op:"page",want:200})]);
    const sample=verifiedRecords(result,true,null,true);expect(sample.receipt.spans).toHaveLength(1);
    for(const stdout of [result.stdout.replace("#done\n",""),result.stdout.replace("#receipt\t","#other\t"),result.stdout.replace('"start":0','"start":1')])
      expect(()=>verifiedRecords({code:0,stdout},true,null,true)).toThrow();
  }finally{f.dispose();}
});

test("oversized appended bytes fail without consuming the retained cursor or sending oversized output",async()=>{
  const f=fixture(),path=join(f.dir,"bytes.jsonl");
  try{
    const original=reply("A verified reply",1);writeFileSync(path,original);
    const r=asFixed(f,path);await r.pull(true);const prev=r.conv,end=r.end;
    appendFileSync(path,reply("x".repeat(RETAINED_BYTES+1),2));
    await expect(force(r)).rejects.toThrow("read budget");
    expect(r.conv).toBe(prev);expect(r.end).toBe(end);expect(r.reconcileNeeded).toBe(true);
    writeFileSync(path,original+reply("Bounded replacement",2));await force(r);
    expect(texts(r)).toEqual(["A verified reply","Bounded replacement"]);
  }finally{f.dispose();}
});

test("plain text receipt projection matches the existing LOG bytes and complex events retain its filter",async()=>{
  const f=fixture(),path=join(f.dir,"projection.jsonl");
  try{
    for(const raw of [
      reply("café and \n multiline text",1)+reply("Unicode 漢字",2),
      claude("Simple Claude reply",1)+claude("Another reply",2),
      reply("Text",1)+line(2,"event_msg",{type:"task_complete"})+line(3,"response_item",{type:"function_call",name:"shell_command",call_id:"fixture",arguments:"{}"})+line(4,"response_item",{type:"function_call_output",call_id:"fixture",output:"Tool output"}),
      line(1,"response_item",{type:"message",role:"assistant",content:[{type:"output_text",text:"Text"}],data:"not displayed raw"})+reply("After",2),
    ]){
      writeFileSync(path,raw);
      const legacy=await f.io.sh(LOG,["log","page",path,"999999999999999","200"]);
      const receipt=await f.io.sh(LOG,["log","receipt",path,JSON.stringify({op:"page",want:200})]);
      expect(legacy.code).toBe(0);expect(receipt.code).toBe(0);
      expect(verifiedRecords(receipt,true,null,true).records).toEqual(records(legacy.stdout).records);
    }
  }finally{f.dispose();}
});

test("a bounded rewrite crossing the first retained byte aligns to a real record rather than mixing or dropping history",async()=>{
  const f=fixture(),path=join(f.dir,"shifted-page.jsonl");
  try{
    const entries=Array.from({length:2300},(_,i)=>reply("Message "+String(i).padStart(4,"0")+" "+"x".repeat(500),i+1));
    writeFileSync(path,entries.join(""));const r=asFixed(f,path);await r.pull(true);
    const start=r.start;expect(start).toBeGreaterThan(0);
    const before=texts(r).at(-1);
    // Shift every later physical offset by one byte before the retained page.
    writeFileSync(path,entries.join("").replace("Message 0000","Message 0000!"));
    await force(r);
    expect(r.start).toBeLessThan(start+2);expect(r.end).toBe(statSync(path).size);
    expect(texts(r).at(-1)).toBe(before);expect(new Set(texts(r)).size).toBe(texts(r).length);
  }finally{f.dispose();}
});

test("small appended text uses an exact receipt and malformed appended JSON cannot pass the shortcut",async()=>{
  const f=fixture(),path=join(f.dir,"append.jsonl");
  try{
    writeFileSync(path,reply("Initial",1));const r=asFixed(f,path);await r.pull(true);
    let trace;
    const real=r.log.bind(r);
    r.log=async args=>{
      const request=[...args];request[2]=JSON.stringify({...JSON.parse(args[2]),trace:true});
      const result=await real(request);
      try{trace=JSON.parse(result.stderr);}catch{trace=null;}
      return result;
    };
    appendFileSync(path,reply("Complete Unicode café",2));await r.pull(true);
    expect(texts(r)).toEqual(["Initial","Complete Unicode café"]);
    expect(r.end).toBe(statSync(path).size);expect(trace?.parsedRecords).toBe(1);
    const old=r.conv,end=r.end;
    appendFileSync(path,'{"type":"ignored","value":invalid}\n');
    await expect(r.pull(true)).rejects.toThrow("fully verified");
    expect(r.conv).toBe(old);expect(r.end).toBe(end);
  }finally{f.dispose();}
});
