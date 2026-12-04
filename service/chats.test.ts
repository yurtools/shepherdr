import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hub } from "./hub.ts";
import { Chats } from "./chats.ts";

// A throwaway home with one Claude session: the agent with the fixture process PID writes to its log.
const home = mkdtempSync(join(tmpdir(), "chats-test-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
mkdirSync(join(home, ".claude", "projects", "-work-demo"), { recursive: true });
writeFileSync(join(home, ".claude", "sessions", process.pid+".json"), JSON.stringify({ pid: process.pid, sessionId: "0000aaaa-1111-2222-3333-444455556666" }));
const log = join(home, ".claude", "projects", "-work-demo", "0000aaaa-1111-2222-3333-444455556666.jsonl");
writeFileSync(log, JSON.stringify({ type: "user", uuid: "u1", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "hello there" } }) + "\n");

// The hub as herdr-core feeds it, its machine.exec run here in that home.
function hub() {
  const h = new Hub("hc");
  h.up = true;
  (h as any).client = {
    call: async (method: string, p: any) => {
      if (method !== "machine.exec") throw new Error(`no ${method} here`);
      const r = Bun.spawnSync(p.argv, { env: { PATH: process.env.PATH!, HOME: home } });
      const b64 = (b: Buffer) => b.toString("base64");
      return { code: r.exitCode, stdout: b64(r.stdout), stderr: b64(r.stderr) };
    },
    attach: async () => ({ close() {} }),
  };
  return h;
}
const feed = (h: Hub, type: string, terminal: string, data: any) =>
  (h as any).event({ jsonrpc: "2.0", method: "event", params: { seq: 1, type, terminal, data } });

test("a terminal's new program reaches its record (the core's foreground event)", () => {
  const h = hub();
  feed(h, "restarted", "t7", { address: "t7", state: "live", argv: ["bash"], cwd: "/work/demo", labels: {}, foreground: null });
  feed(h, "foreground", "t7", { name: "claude", pid: process.pid, argv: ["claude"], cwd: "/work/demo" });
  expect((h.terminals.get("t7") as any).foreground).toEqual({ name: "claude", pid: process.pid, argv: ["claude"], cwd: "/work/demo" });
});

// SHEP-87: an Assistant relaunched in its terminal showed "not a chat agent" until the service restarted.
test("a followed chat finds the log of an agent that starts in its terminal later", async () => {
  const h = hub();
  feed(h, "restarted", "t7", { address: "t7", state: "live", argv: ["bash"], cwd: "/work/demo", labels: {}, foreground: { name: "bash", pid: 4000, argv: ["bash"], cwd: "/work/demo" } });
  const chats = new Chats(h);
  const seen: string[] = [];
  chats.watch("t7", (r) => seen.push(String(r.state)));
  await Bun.sleep(300);
  expect(chats.reader("t7")!.state).toBe("none");
  feed(h, "foreground", "t7", { name: "claude", pid: process.pid, argv: ["claude"], cwd: "/work/demo" });
  for (let i = 0; i < 30 && chats.reader("t7")!.state !== "ready"; i++) await Bun.sleep(100);
  const r = chats.reader("t7")!;
  expect(r.state).toBe("ready");
  expect(r.path).toBe(log);
  expect(seen.at(-1)).toBe("ready");
});

// SHEP-90: a task's worker restarted in a new terminal (t1y's sh ended, t1z runs the agent): its followed chat stayed
// on the old terminal ("Can't find this conversation") until the service restarted, as the page sends the same key.
test("a followed task chat moves to its worker's new terminal by itself", async () => {
  const { Live } = await import("./live.ts");
  const h = hub();
  feed(h, "restarted", "t1y", { address: "t1y", state: "live", argv: ["sh"], cwd: "/work/demo", labels: {}, foreground: { name: "sh", pid: 4001, argv: ["sh"], cwd: "/work/demo" } });
  const map = new Map([["DEMO-1/worker", "t1y"]]);
  const live = new Live(h, { on() {}, load: async () => ({}) } as any, () => null, "test");
  live.chats = new Chats(h);
  live.compat = { addrOf: (k: string) => map.get(k) ?? null, chat: (k: string, r: any) => ({ key: k, state: r.state, path: r.path ?? null }) } as any;
  const got: any[] = [];
  const ws: any = { data: { who: "demo" }, readyState: 1, getBufferedAmount: () => 0, send: (t: string) => { const m = JSON.parse(t); if (m.type === "chat") got.push(m.chat); } };
  live.join(ws);
  live.message(ws, JSON.stringify({ type: "watch", chats: ["DEMO-1/worker"], visible: true }));
  for (let i = 0; i < 30 && !got.length; i++) await Bun.sleep(100);
  expect(got.at(-1)?.state).toBe("none");
  // herdr-task restarts the worker as a new terminal running the agent; the next snapshot maps the key there
  feed(h, "lost", "t1y", { state: "ended" });
  feed(h, "restarted", "t1z", { address: "t1z", state: "live", argv: ["claude"], cwd: "/work/demo", labels: {}, foreground: { name: "claude", pid: process.pid, argv: ["claude"], cwd: "/work/demo" } });
  map.set("DEMO-1/worker", "t1z");
  live.setSnapshot({ tasks: [{ id: "DEMO-1" }] });
  for (let i = 0; i < 30 && got.at(-1)?.state !== "ready"; i++) await Bun.sleep(100);
  expect(got.at(-1)).toEqual({ key: "DEMO-1/worker", state: "ready", path: log });
  expect(live.watched()).toEqual(["t1z"]);
});

// #748: herdr-core's live list can have no foreground for this machine's own terminals: hc get has it.
test("a local agent's chat is found when the live list lacks its foreground", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chats-hc-"));
  const fake = join(dir, "hc");
  writeFileSync(fake, `#!/bin/sh\necho '{"foreground":{"name":"claude","pid":${process.pid},"argv":["claude"],"cwd":"/work/demo"}}'\n`, { mode: 0o755 });
  const was = process.env.SHEPHERDR_HC;
  process.env.SHEPHERDR_HC = fake;
  try {
    const h = hub();
    feed(h, "restarted", "t5", { address: "t5", state: "live", argv: ["claude"], cwd: "/work/demo", labels: {}, foreground: null });
    const chats = new Chats(h);
    chats.watch("t5", () => {});
    for (let i = 0; i < 30 && chats.reader("t5")!.state !== "ready"; i++) await Bun.sleep(100);
    expect(chats.reader("t5")!.state).toBe("ready");
    expect(chats.reader("t5")!.path).toBe(log);
  } finally {
    if (was === undefined) delete process.env.SHEPHERDR_HC; else process.env.SHEPHERDR_HC = was;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("web Refresh resolves the exact foreground, queues behind a sampled tail, and republishes to its watcher", async () => {
  const { Live } = await import("./live.ts");
  const { act } = await import("./actions.ts");
  const { appendFileSync } = await import("node:fs");
  const h=hub();
  const term={address:"t92",state:"live",pid:4000,created_ms:1,argv:["claude"],cwd:"/work/demo",labels:{},foreground:{name:"claude",pid:process.pid,argv:["claude"],cwd:"/work/demo"}};
  feed(h,"restarted","t92",term);
  const client=(h as any).client,call=client.call;
  let lookups=0,fail=false;
  client.call=async(method:string,p:any)=>{
    if(method==="terminal.get"){lookups++;expect(p.terminal).toBe("t92");if(fail)throw Error("offline");return term;}
    expect(method).toBe("machine.exec");return call(method,p);
  };
  const chats=new Chats(h);
  const live=new Live(h,{on(){},load:async()=>({})} as any,()=>null,"test");
  const compat:any={
    addrOf:(k:string)=>k==="fixture/chat"?"t92":null,
    chat:(k:string,r:any)=>({key:k,historyKey:r.historyKey,messages:r.conv?.items.map((i:any)=>i.text)??[]}),
    refreshChat:(a:string,historyKey?:string)=>chats.refresh(a,historyKey),
  };
  live.chats=chats;live.compat=compat;
  const events:any[]=[];
  const ws:any={data:{who:"demo"},readyState:1,getBufferedAmount:()=>0,send:(t:string)=>{const m=JSON.parse(t);if(m.type==="chat")events.push(m.chat)}};
  live.join(ws);live.message(ws,JSON.stringify({type:"watch",chats:["fixture/chat"]}));
  for(let i=0;i<50&&chats.reader("t92")?.state!=="ready";i++)await Bun.sleep(20);
  const reader=chats.reader("t92")!,historyKey=reader.historyKey;
  expect(reader.state).toBe("ready");
  const original=reader.log.bind(reader);
  let release!:()=>void,reads=0;
  reader.log=async(args:string[])=>{
    const result=await original(args);
    if(++reads===1)await new Promise<void>(r=>{release=r});
    return result;
  };
  const auto=(chats as any).tick("t92");
  for(let i=0;i<100&&!release;i++)await Bun.sleep(10);
  expect(release).toBeDefined();
  appendFileSync(log,JSON.stringify({isSidechain:false,type:"assistant",uuid:"refresh-message",message:{role:"assistant",content:[{type:"text",text:"Latest reply recorded from Terminal"}]}})+"\n");
  const one=chats.refresh("t92",historyKey),two=chats.refresh("t92",historyKey);
  expect(one).toBe(two);expect(lookups).toBe(0);
  release();await auto;await one;
  expect(lookups).toBe(2);expect(reader.historyKey).toBe(historyKey);
  expect(events.at(-1).messages.filter((x:string)=>x==="Latest reply recorded from Terminal")).toHaveLength(1);
  const n=events.length;
  await act(h,{type:"chat-refresh",chat:"fixture/chat",historyKey},compat);
  expect(events.length).toBeGreaterThan(n); // same snapshot is explicitly retransmitted
  expect(events.at(-1).messages.filter((x:string)=>x==="Latest reply recorded from Terminal")).toHaveLength(1);
  fail=true;const previous=reader.conv;
  await expect(act(h,{type:"chat-refresh",chat:"fixture/chat",historyKey},compat)).rejects.toThrow("Cannot verify");
  expect(reader.conv).toBe(previous);
  fail=false;await act(h,{type:"chat-refresh",chat:"fixture/chat",historyKey},compat);
  live.leave(ws);
  expect(()=>chats.refresh("t92",historyKey)).toThrow("Chat is not open");
});

test("automatic web Chat failure and equal recovery retain immutable history, then a genuine append arrives",async()=>{
  const h=hub(), term={address:"t93",state:"live",pid:4000,created_ms:1,argv:["claude"],cwd:"/work/demo",labels:{},foreground:{name:"claude",pid:process.pid,argv:["claude"],cwd:"/work/demo"}};
  feed(h,"restarted","t93",term);
  const chats=new Chats(h), seen:any[]=[];
  const watch=(r:any)=>seen.push({conv:r.conv,history:r.historyKey,error:r.refreshError});
  chats.watch("t93",watch);
  for(let i=0;i<50&&chats.reader("t93")?.state!=="ready";i++)await Bun.sleep(20);
  const reader:any=chats.reader("t93")!,good=reader.conv,history=reader.historyKey,logRead=reader.log.bind(reader);
  expect(good).toBeTruthy();
  reader.log=async()=>({code:0,stdout:"T 100 100 100 1:2\n"}); // missing completion footer
  await (chats as any).tick("t93");
  expect(reader.conv).toBe(good);expect(reader.historyKey).toBe(history);expect(seen.at(-1).error).toBeTruthy();
  reader.log=logRead;
  await (chats as any).tick("t93");
  expect(reader.conv).toBe(good);expect(seen.at(-1).error).toBeUndefined();
  const n=seen.length;await (chats as any).tick("t93");expect(seen.length).toBe(n);
  appendFileSync(log,JSON.stringify({isSidechain:false,type:"assistant",uuid:"new-web-observation",message:{role:"assistant",content:[{type:"text",text:"New verified web observation"}]}})+"\n");
  await (chats as any).tick("t93");expect(reader.conv.items.some((i:any)=>i.text==="New verified web observation")).toBe(true);expect(seen.length).toBe(n+1);
  chats.unwatch("t93",watch);
});

test("three web Refresh requests after one sample coalesce one trailing reconciliation",async()=>{
  const h=hub(),term={address:"t137",state:"live",pid:4000,created_ms:1,cwd:"/work/demo",labels:{},foreground:{name:"claude",pid:process.pid,cwd:"/work/demo"}};
  feed(h,"restarted",term.address,term);
  const client=(h as any).client,call=client.call;
  let gets=0;
  client.call=async(method:string,p:any)=>{if(method==="terminal.get"){gets++;return term;}return call(method,p);};
  const chats=new Chats(h),watch=()=>{};
  chats.watch(term.address,watch);
  try{
    for(let i=0;i<100&&chats.reader(term.address)?.state!=="ready";i++)await Bun.sleep(20);
    const r=chats.reader(term.address)!,key=r.historyKey,original=r.log.bind(r);
    let release!:()=>void,reads=0,checks=0,sampled!:()=>void;
    const ready=new Promise<void>(resolve=>{sampled=resolve});
    r.log=async(args:string[])=>{
      const result=await original(args),op=JSON.parse(args[2]).op;
      if(op==="check")checks++;
      else if(++reads===1){sampled();await new Promise<void>(resolve=>{release=resolve});}
      return result;
    };
    const first=chats.refresh(term.address,key);await ready;
    appendFileSync(log,JSON.stringify({isSidechain:false,type:"assistant",uuid:"trailing-fixture",message:{role:"assistant",content:[{type:"text",text:"Trailing sample recorded reply"}]}})+"\n");
    const second=chats.refresh(term.address,key),third=chats.refresh(term.address,key);
    expect(second).toBe(first);expect(third).toBe(first);
    release();await first;
    expect(reads).toBe(2);expect(checks).toBe(2);expect(gets).toBe(4);
    expect(r.conv!.items.filter(i=>i.text==="Trailing sample recorded reply")).toHaveLength(1);
  }finally{chats.unwatch(term.address,watch);}
});

test("last watch closes during a sampled tail: reopened watch retains last good until a new verified read",async()=>{
  const h=hub(),term={address:"t131",state:"live",pid:4000,created_ms:1,cwd:"/work/demo",labels:{},foreground:{name:"claude",pid:process.pid,cwd:"/work/demo"}};
  feed(h,"restarted",term.address,term);
  const chats=new Chats(h),old:any[]=[],fresh:any[]=[];
  const first=(r:any)=>old.push(r.conv),second=(r:any)=>fresh.push(r.conv);
  chats.watch(term.address,first);
  try{
    for(let i=0;i<100&&chats.reader(term.address)?.state!=="ready";i++)await Bun.sleep(20);
    const r=chats.reader(term.address)!,good=r.conv;
    const f=(chats as any).followed.get(term.address);if(f.reading)await f.reading;
    const original=r.log.bind(r);
    let release!:()=>void, sampled!:()=>void, blocked=true;
    const seen=new Promise<void>(resolve=>sampled=resolve);
    r.log=async(args:string[])=>{
      const result=await original(args);
      if(blocked){blocked=false;sampled();await new Promise<void>(resolve=>release=resolve);}
      return result;
    };
    appendFileSync(log,JSON.stringify({isSidechain:false,type:"assistant",uuid:"closed-watch",timestamp:"2026-01-01T12:00:00Z",message:{role:"assistant",content:[{type:"text",text:"Newly verified after reconnect"}]}})+"\n");
    const read=(chats as any).tick(term.address);await seen;
    const n=old.length;chats.unwatch(term.address,first);
    chats.watch(term.address,second);expect(fresh).toEqual([good]);
    release();await read;
    expect(r.conv).toBe(good);expect(old).toHaveLength(n);expect(fresh).toEqual([good]);
    await (chats as any).tick(term.address);
    expect(r.conv!.items.filter(i=>i.text==="Newly verified after reconnect")).toHaveLength(1);
    expect(fresh.at(-1)).toBe(r.conv);
  }finally{chats.unwatch(term.address,first);chats.unwatch(term.address,second);}
});

test("multi-page publication yields and retains only the newest trailing view, including forced resend",async()=>{
  const h=hub();
  const chats:any=new Chats(h);
  // Exercise the real service fanout without a terminal or any transport.
  chats.tick=()=>Promise.resolve();
  const reader:any={historyKey:"fictional-history",path:"/fixture",sourceReceipt:[],records:[],conv:{items:[]},byteReceipt:{},resultRevision:0};
  const events:Array<[string,number,boolean]>=[];
  const watcher=(label:string)=>(r:any,_t:any,force:boolean)=>events.push([label,r.resultRevision,force]);
  const a=watcher("a"),b=watcher("b"),c=watcher("c");
  const f={reader,pages:new Set([a,b,c]),ready:true,watchEpoch:1};
  chats.followed.set("fixture",f);
  let release!:()=>void, yielded!:()=>void, first=true;
  const blocked=new Promise<void>(resolve=>yielded=resolve);
  chats.yieldPage=()=>first?(first=false,yielded(),new Promise<void>(resolve=>release=resolve)):Promise.resolve();
  const initial=chats.publish("fixture",f,true);
  await blocked;
  expect(events).toEqual([["a",0,true]]);
  // A newer complete view wins; no queue growth or re-projection of old
  // pages, even if several status observations arrive during the yield.
  for(let i=1;i<=8;i++){
    reader.resultRevision=i;reader.records=[i];reader.conv={items:[i]};
    expect(chats.publish("fixture",f)).toBe(initial);
  }
  chats.unwatch("fixture",b);
  release();await initial;
  expect(events).toEqual([["a",0,true],["a",8,true],["c",8,true]]);
  expect(f.pages.size).toBe(2);
  chats.unwatch("fixture",a);chats.unwatch("fixture",c);
  expect(chats.addresses()).toEqual([]);
  chats.followed.clear();
});
