import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestHash } from "../core/asks.js";
import { Asks } from "./asks.ts";
import { Compat } from "./compat.ts";
import { followSwitch, logLines } from "./usage.ts";
import { quickChoices } from "../web/shared/alerts.ts";

let home: string, dir: string, before: string|undefined;
const readers: Asks[]=[];
beforeEach(()=>{
  before=process.env.HERDR_APP_HOME;
  home=mkdtempSync(join(tmpdir(),"shep-inventory-"));
  process.env.HERDR_APP_HOME=home;
  dir=join(home,"data","chat-asks");
  for(const d of ["req","ans","end"])mkdirSync(join(dir,d),{recursive:true});
});
afterEach(()=>{
  for(const a of readers.splice(0))a.stop();
  if(before===undefined)delete process.env.HERDR_APP_HOME;else process.env.HERDR_APP_HOME=before;
  followSwitch(()=>false);
  rmSync(home,{recursive:true,force:true});
});
const make=()=>{const a=new Asks();readers.push(a);return a;};
const read=(a:Asks)=>(a as any).read() as Promise<void>;
const poll=(a:Asks)=>(a as any).poll() as Promise<void>;
const req={tool_name:"Read",tool_input:{file_path:"fixture.txt"},session_id:"original-session",cwd:"/fixture"};
const put=(id:string, body=req, state:string|null="person", age=180_000)=>{
  const path=join(dir,"req",id+".json");
  writeFileSync(path,JSON.stringify(body));
  const time=(Date.now()-age)/1000;utimesSync(path,time,time);
  if(state!==null)writeFileSync(join(dir,"req",id+".status"),JSON.stringify({version:1,request_hash:requestHash(body),state,reason:"manual",...(state==="checking"?{expires:Date.now()/1000+15}:{})}));
  else rmSync(join(dir,"req",id+".status"),{force:true});
  return path;
};
const snap=(a:Asks,terminal:string)=>{
  const c=new Compat() as any;c.asks=a;
  const row={section:"needs",needs:"asks",worker:terminal,ref:"FIX-1",machine:"fixture",folder:"/fixture",slug:"fixture",id:1,title:"Inert worker"};
  return c.snapshot({host:"fixture",user:"fixture",machines:[],spaces:[],sections:[],rows:[row]});
};

test("verified inventory retains original disabled card on missing, corrupt and partial reads; equal recovery and genuine close once",async()=>{
  followSwitch(()=>true);
  const id="retain.1700000000.9",path=put(id),a=make();
  const usage=logLines().length;await read(a);
  const first=a.of("retain")[0],c=new Compat();
  expect(first.stale).toBeUndefined();
  expect(snap(a,"retain").needs).toHaveLength(1);
  const revision=first.inventoryRevision;
  for(const fail of ["missing","corrupt","invalid utf8","partial"]){
    if(fail==="missing")renameSync(join(dir,"req"),join(dir,"away"));
    if(fail==="corrupt")writeFileSync(path,"{");
    if(fail==="invalid utf8"){const bytes=Buffer.from(JSON.stringify(req));bytes[bytes.indexOf("fixture.txt")]=0xff;writeFileSync(path,bytes);}
    if(fail==="partial")mkdirSync(join(dir,"req","other.1700000000.8.json"));
    await read(a);
    const card=a.of("retain")[0];
    expect(card).toMatchObject({id,at:first.at,req,stale:true});
    expect(quickChoices(c.question(card,"fixture"))).toEqual([]);
    expect(snap(a,"retain").needs[0].question.inventoryStale).toBe(true);
    expect(snap(a,"retain").tasks[0].sub).toBe("Request not verified");
    expect(a.endsOf("retain")).toEqual([]);
    expect(logLines().length).toBe(usage);
    let calls=0;
    await expect(a.information(id,requestHash(req),"advice",async()=>{calls++;return {code:0};})).rejects.toThrow("verified");
    expect(calls).toBe(0);
    expect(existsSync(join(dir,"ans",id+".json"))).toBe(false);
    expect((await a.observe(id,requestHash(req))).state).toBe("unknown");
    if(fail==="missing")renameSync(join(dir,"away"),join(dir,"req"));
    if(fail==="corrupt"||fail==="invalid utf8"){writeFileSync(path,JSON.stringify(req));utimesSync(path,first.at/1000,first.at/1000);}
    if(fail==="partial")rmSync(join(dir,"req","other.1700000000.8.json"),{recursive:true});
    await read(a);
    expect(a.of("retain")[0].stale).toBeUndefined();
    expect(a.of("retain")[0].inventoryRevision).not.toBe(revision);
    expect(a.of("retain")[0].at).toBe(first.at);
    expect(snap(a,"retain").needs).toHaveLength(1);
    expect(a.endsOf("retain")).toEqual([]);
  }
  rmSync(path);await read(a);await read(a);
  expect(a.of("retain")).toEqual([]);
  expect(a.endsOf("retain")).toEqual([expect.objectContaining({id,at:first.at,requestHash:requestHash(req),how:"No longer waiting",endedAt:expect.any(Number)})]);
  expect(logLines().length).toBe(usage+1);
});

test("late receipt for an old request reconciles after restart, once and only for the original ID",async()=>{
  followSwitch(()=>true);
  const id="old.1700000000.10",path=put(id),a=make();
  await read(a);const at=a.of("old")[0].at;
  rmSync(path);await read(a);
  const end=a.endsOf("old")[0],usage=logLines().length;
  expect(Date.now()-at).toBeGreaterThan(120_000);
  expect(end.how).toBe("No longer waiting");expect(end.endedAt!>=at).toBe(true);
  a.stop();
  const restarted=make();
  writeFileSync(join(dir,"end","old.1700000000.11"),"Unrelated fixture receipt\n");await read(restarted);
  expect(restarted.endsOf("old")[0].how).toBe("No longer waiting");
  writeFileSync(join(dir,"end",id),"Answered in the terminal\n");await read(restarted);await read(restarted);
  expect(restarted.endsOf("old")).toEqual([{...end,how:"Answered in the terminal"}]);
  expect(logLines().length).toBe(usage);
  const twice=make();expect(twice.endsOf("old")).toEqual(restarted.endsOf("old"));
});

test("an observed reused ID and a receipt predating the original request stay neutral",async()=>{
  const id="reuse.1700000000.9",path=put(id),a=make();
  await read(a);rmSync(path);await read(a);
  put(id,{...req,session_id:"replacement"});await read(a);
  expect(a.of("reuse")[0].req.session_id).toBe("replacement");
  rmSync(path);await read(a);
  writeFileSync(join(dir,"end",id),"Unattributed receipt\n");await read(a);
  expect(a.endsOf("reuse").map(e=>e.how)).toEqual(["No longer waiting","No longer waiting"]);
  const other="predate.1700000000.9",p=put(other);await read(a);
  const old=join(dir,"end",other);writeFileSync(old,"Earlier receipt\n");utimesSync(old,1,1);
  rmSync(p);await read(a);
  expect(a.endsOf("predate")[0].how).toBe("No longer waiting");
});

test("unknown requests remain visible until an exact finite checking marker; manual and unknown require attention",async()=>{
  const id="check.1700000000.12",path=put(id,req,null,0),a=make();
  await read(a);expect(a.of("check")[0].approval).toMatchObject({state:"unknown",attention:true});
  expect(snap(a,"check").needs).toHaveLength(1);
  put(id,req,"checking",0);await read(a);
  expect(a.of("check")[0].approval.text).toBe("Checking saved rules…");
  expect(snap(a,"check").needs).toEqual([]);expect(snap(a,"check").tasks[0]).toMatchObject({status:"work",sub:"Checking saved rules…"});
  expect(quickChoices(new Compat().question(a.of("check")[0],"chat"))).toEqual([]);
  put(id,req,"person",0);await read(a);
  expect(a.of("check")[0].approval).toMatchObject({state:"person",attention:true});
  expect(snap(a,"check").needs).toHaveLength(1);
  rmSync(path);await read(a);
  put("unknown.1700000000.9",req,null);await read(a);
  expect(a.of("unknown")[0].approval).toMatchObject({state:"unknown",attention:true});
  expect(snap(a,"unknown").needs).toHaveLength(1);
});

test("a finite checking marker expires to attention on the same verified row without a closure",async()=>{
  const id="finite.1700000000.12",a=make();
  const path=put(id,req,"checking",0),status=join(dir,"req",id+".status");
  let now=Date.now();const clock=spyOn(Date,"now").mockImplementation(()=>now);
  try {
    const marker={version:1,request_hash:requestHash(req),state:"checking",expires:now/1000+15};
    writeFileSync(status,JSON.stringify(marker));await read(a);
    expect(a.of("finite")[0].approval).toMatchObject({state:"checking",attention:false});
    expect(quickChoices(new Compat().question(a.of("finite")[0],"chat"))).toEqual([]);
    expect(snap(a,"finite").needs).toEqual([]);
    // Later observation: identical files, only the wall clock advances.
    now+=16000;await read(a);
    expect(a.of("finite")[0]).toMatchObject({id,req,approval:{state:"unknown",attention:true}});
    expect(snap(a,"finite").needs).toHaveLength(1);
    expect(a.endsOf("finite")).toEqual([]);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(join(dir,"ans",id+".json"))).toBe(false);
  }finally{clock.mockRestore();}
});

test("remote framed inventory rejects partial/failed samples, fences delayed reconnect results and persists exact-owner late receipts",async()=>{
  const id="remote.1700000000.12",path=put(id),a=make(),remote="fake-link";
  let owner="original-machine",mode="ok",epoch=1,reset:((e:any)=>void)|undefined;
  let release:()=>void=()=>{}, started:()=>void=()=>{};
  let hold:Promise<void>|undefined,startedPromise:Promise<void>|undefined;
  const calls:any[]=[];
  const hub:any={
    get up(){return true;},get connectionEpoch(){return epoch;},
    on(fn:any){reset=fn;return()=>{reset=undefined;};},
    async call(method:string,p:any){
      if(method==="machine.list")return {machines:[{name:remote,id:owner,session:"synthetic",state:"connected"}]};
      expect(method).toBe("machine.exec");expect(p.input).toBeUndefined();calls.push(p.argv[3]);
      const r=Bun.spawnSync(p.argv,{env:{...process.env,HERDR_APP_HOME:home},stdin:"ignore"});
      if(mode==="failed")return {code:1,stdout:""};
      let value=JSON.parse(Buffer.from(r.stdout).toString("utf8"));
      if(mode==="partial")value.ends=[]; // missing the exact requested receipt slot
      if(mode==="partial-rows")value.rows=[]; // success-looking frame missing a listed request
      if(mode==="corrupt")value.rows[0][1]="{";
      if(hold){const wait=hold;hold=undefined;started();await wait;}
      return {code:0,stdout:Buffer.from(JSON.stringify(value)).toString("base64")};
    }
  };
  a.remote(hub,()=>[remote+"/remote"]);await poll(a);
  const first=a.of(remote+"/remote")[0];
  expect(first.req).toEqual(req);
  for(const failure of ["failed","partial","partial-rows","corrupt"]){
    mode=failure;await poll(a);expect(a.of(remote+"/remote")[0].stale).toBe(true);
    expect(a.endsOf(remote+"/remote")).toEqual([]);
    mode="ok";await poll(a);expect(a.of(remote+"/remote")[0].stale).toBeUndefined();
  }
  // A verified-looking old empty frame is held before delivery. A reset
  // fences it and queues a new sample of the restored original request.
  rmSync(path);
  hold=new Promise<void>(resolve=>{release=resolve;});
  startedPromise=new Promise<void>(resolve=>{started=resolve;});
  const old=poll(a);await startedPromise;
  put(id);epoch++;reset?.({type:"reset"});
  expect(a.of(remote+"/remote")[0].stale).toBe(true);
  release();await old;
  expect(a.of(remote+"/remote")[0].stale).toBeUndefined();
  expect(a.endsOf(remote+"/remote")).toEqual([]);
  expect(a.of(remote+"/remote")[0].at).toBe(first.at);
  rmSync(path);await poll(a);
  const end=a.endsOf(remote+"/remote")[0];
  expect(end.how).toBe("No longer waiting");
  a.stop();
  const restarted=make();restarted.remote(hub,()=>[]);
  // A connected machine with the same display name is not the owner.
  owner="replacement-machine";
  writeFileSync(join(dir,"end",id),"Answered in the terminal\n");await poll(restarted);
  expect(restarted.endsOf(remote+"/remote")).toEqual([]);
  expect(restarted.ends.find(e=>e.id===remote+"/"+id)?.how).toBe("No longer waiting");
  owner="original-machine";await poll(restarted);
  expect(restarted.endsOf(remote+"/remote")).toEqual([{...end,how:"Answered in the terminal"}]);
  expect(calls.every(c=>c==="inventory")).toBe(true);
});
