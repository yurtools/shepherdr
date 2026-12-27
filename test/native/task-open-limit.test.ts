// Real bounded reader against throwaway JSON files; inert native host and
// layout. The same row-click replay runs against the accepted base.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, truncateSync, renameSync, statSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiBase, fakeGpuiKit, element } from "../../service/fake-gpui";
const MiB = 1024 * 1024;
let root: string, file: string, list: any, task: any, terminal: any, space: any, state: Map<string, any>, calls: any[], tree: any;
let failRead = false, replaceRead = false, coreId: string, delayLookup: (() => Promise<void>) | null, linkId: string, lookupReads: number, maxOutput: number, legacyReads: number;
const theme = new Proxy({}, {get: () => "#888888"});
const ok = (value: any) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const body = () => tree.children[0];
const selection = () => state.get("tasks.thread");
mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({
  home: () => root ?? "/fixture", appHome: () => "/fixture", theme: () => theme, settings: () => ({}),
  layout: () => tree, spaces: () => [space], terminals: () => terminal ? [terminal] : [], agents: () => [], panes: () => [], machines: () => list?.machine ? [{name:list.machine, layout:"ready"}] : [],
  shared: (k: string) => structuredClone(state?.get(k)), setShared: (k: string,v: any) => state?.set(k,structuredClone(v)),
  hc: async (args: string[]) => {
    if (args.join(" ") === "server status --json") return ok({core:{id:coreId}});
    if (args.join(" ") === "machine ls --json") return ok({machines:[{name:"peer",id:linkId,session:"fixture",state:"connected"}]});
    expect(args).toEqual(["get", terminal.address, "--json"]);
    return ok(terminal);
  },
  readTextFile: async () => {
    legacyReads++;
    const data = readFileSync(file);
    if (data.length > MiB) throw Error("file exceeds 1mb");
    return data.toString("utf8");
  },
  exec: async (bin: string,args: string[],opts: any) => {
    if (bin === "sh" && (["task-list", "task-list-find"].includes(args[2]) || ["task", "task-record", "task-close"].includes(args[4]))) {
      expect(opts.on ?? null).toBe(list.machine ?? null);
      if (failRead) throw Error("synthetic read failure");
      // Exercise replacement during the owner-local read with the real
      // collector, immediately after reading the JSON from its open fd.
      const request = replaceRead ? args.map((a,i) => i === 3 ? a.replace("stamps[name] = receipt", "os.rename(path, path + '.old')\n    stamps[name] = receipt") : a) : args;
      const r = Bun.spawnSync(["sh", ...request], {env: {...process.env, SHEPHERDR_HOME: root, HOME: root}});
      await delayLookup?.();
      const stdout = r.stdout.toString();
      lookupReads++; maxOutput = Math.max(maxOutput, r.stdout.length);
      // The host exec contract is 8 MiB, not 10 MiB.
      // Reproduce the host's response ceiling; no truncated response may
      // be mistaken for a successful read.
      return { code: r.stdout.length > 8 * MiB ? 1 : r.exitCode, stdout: stdout.slice(0, 8 * MiB), stderr: r.stderr.toString() };
    }
    if (!root) return {code: 1, stdout: "", stderr: ""};
    throw Error("Unexpected command: " + bin);
  },
  notify: (args: any) => calls.push(["notify", args]),
  run: (name: string,args: any) => {
    calls.push([name,args]);
    if (name === "layout.select" && args.stack === "tasks-thread-body") body().active = args.child;
    expect(["terminal.open", "terminal.keep", "tab.new", "agent.start"].includes(name)).toBe(false);
  },
}));
const { default: Tasks } = await import("../../mods/tasks/main.js");
const { PanelHost } = await import("../../mods/chat/panel.js");
const { openWorkerView, showTaskMode } = await import("../../mods/chat/task-view.js");
const { activeTaskThread } = await import("../../mods/chat/task-thread-state.js");
const { readTaskRecord } = await import("../../mods/chat/task-detail-read.js");
const { closeActionStamp, verifyTaskClose, sourceIdentity } = await import("../../mods/tasks/task-snapshot.js");
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "task-open-limit-"));
  mkdirSync(join(root, "data", "tasks"), {recursive:true});
  writeFileSync(join(root, "data", "LAYOUT"), "2");
  file = join(root, "data", "tasks", "fixture.json");
  state = new Map(); calls=[]; lookupReads=0; maxOutput=0; legacyReads=0; failRead=false; replaceRead=false; delayLookup=null; linkId="core-peer"; coreId="core-local";
  task = {id: 1, title: "Fixture task", state: "running", space: "owner", feature: null, agents: [{address:"t1", agent:"codex", log:"/fixture/log.jsonl"}]};
  list = {slug:"fixture", prefix:"FIX", folder:"/fixture", tasks:[task]};
  terminal = {address:"t1", state:"live", program:{key:"codex"}, labels:{"herdr.task":"fixture#1","herdr.task.space":"owner"}, created_ms:1, pid:1};
  space = {id:"owner", active:true, machine:null};
  tree = {id:"tasks-thread", children:[{id:"tasks-thread-body", active:"tasks-thread-chat", children:[
    {id:"tasks-thread-chat"}, {id:"tasks-thread-term",content:{terminal:"t1"}}
  ]}]};
});
afterEach(() => rmSync(root, {recursive:true,force:true}));
function writeSize(size: number) {
  // Include an astral code point crossing the old fixed chunk boundary, while
  // still measuring the exact UTF-8 bytes on disk, not UTF-16 string length.
  const prefix = JSON.stringify({...list, padding:""}).slice(0,-2);
  const pad = "x".repeat(Math.max(0, 512*1024-Buffer.byteLength(prefix)-2)) + "😀";
  const rest = size - Buffer.byteLength(prefix + pad + '"}');
  writeFileSync(file, prefix + pad + "x".repeat(rest) + '"}');
}
function exceedBudget() {
  writeFileSync(file, JSON.stringify(list));
  truncateSync(file, 64 * MiB + 1);
}
function row() {
  return Object.create(Tasks.prototype).target({list,task,live:terminal?[{address:terminal.address,role:"worker"}]:[],section:"working"})();
}
async function focusTerminal() {
  const head: any = new PanelHost(null,true), jobs: Function[] = [];
  const cx = {notify(){}, spawn(fn:Function){jobs.push(fn)}};
  head.toTerminal(terminal.address,cx);
  for (const fn of jobs) await fn(cx);
  expect(body().active).toBe("tasks-thread-term");
  expect(calls).toContainEqual(["pane.focus",{terminal:terminal.address}]);
}
for (const size of [MiB - 1, MiB, MiB + 1, 10*MiB]) {
  test(`task row opens at ${size} UTF-8 bytes`,async () => {
    writeSize(size);
    const result = await row();
    expect(result).toMatchObject({ok:true,view:{terminal:"t1",mode:"terminal",historical:false}});
    expect(result.view.metadataError).toBeUndefined();
    expect(readFileSync(file).length).toBe(size);
    await focusTerminal();
    expect(lookupReads).toBe(1);
    expect(maxOutput).toBeLessThan(4096);
    expect(legacyReads).toBe(0);
    console.log(`bytes=${size}; bounded calls=${lookupReads}; largest stdout=${maxOutput}; readTextFile calls=${legacyReads}; existing terminal focused`);
  });
}
test("owner read budget exceeded fails Chat metadata but a verified live row opens Terminal",async () => {
  exceedBudget();
  expect(await row()).toMatchObject({ok:true,view:{mode:"terminal",metadataError:expect.stringContaining("read budget")}});
  expect(calls).toContainEqual(["notify",expect.objectContaining({title:"Task Chat unavailable"})]);
  await focusTerminal();
  showTaskMode(activeTaskThread(),"chat");
  const host:any = new PanelHost(null,false);
  const desc = host.renderBody({timer:{after(){throw Error("No Chat may be prepared from cached metadata")}}});
  const words=(e:any):string=>typeof e==="string"?e:(e?.kids??[]).map(words).join(" ");
  expect(words(desc)).toContain("Retry Chat");
  expect(words(desc)).toContain("read budget");
  // A corrected file, explicit retry, same live terminal and owner.
  writeSize(MiB+1);
  expect(await openWorkerView(activeTaskThread(),{mode:"chat"})).toMatchObject({ok:true,view:{mode:"chat",terminal:"t1"}});
  expect(selection().metadataError).toBeUndefined();
});
test("oversized history-only row fails closed, not a borrowed terminal",async () => {
  terminal=null; task.state="done"; exceedBudget();
  expect(await row()).toMatchObject({ok:false,why:expect.stringContaining("read budget")});
  expect(selection()).toBeUndefined();
});
for (const fault of ["unreadable","malformed","changed","utf8"]) {
  test(`metadata ${fault} cannot block the verified terminal`,async () => {
    writeSize(MiB+1);
    if (fault==="unreadable") failRead=true;
    if (fault==="malformed") writeFileSync(file,"{bad");
    if (fault==="changed") replaceRead=true;
    if (fault==="utf8") writeFileSync(file,Buffer.from([0xff]));
    expect(await row()).toMatchObject({ok:true,view:{terminal:"t1",metadataError:expect.any(String)}});
    await focusTerminal();
  });
}
test("wrong owner cannot become fallback terminal",async () => {
  exceedBudget(); terminal.labels["herdr.task.space"]="other";
  expect(await row()).toMatchObject({ok:false});
  expect(selection()).toBeUndefined();
});
test("linked row reads on its owner and focuses its own qualified terminal",async () => {
  list.machine="peer"; terminal.address="peer/t1"; space.id="peer/owner"; space.machine="peer"; body().children[1].content.terminal=terminal.address;
  writeSize(MiB+1);
  expect(await row()).toMatchObject({ok:true,view:{terminal:"peer/t1",space:"peer/owner",key:{machine:"peer",slug:"fixture"}}});
  await focusTerminal();
});
test("terminal opening does not construct Chat and Chat constructor failure falls back",async () => {
  writeSize(MiB+1); await row();
  const host:any = new PanelHost(null,false);
  const cx:any = {notify(){},timer:{after(){throw Error("Terminal must not queue Chat")}},new(){throw Error("synthetic Chat init failure")}};
  expect(host.renderBody(cx)).toBeDefined();
  expect(host.entity).toBeNull();
  showTaskMode(activeTaskThread(),"chat");
  await host.swap(activeTaskThread(),cx);
  expect(activeTaskThread()).toMatchObject({mode:"terminal",chatError:expect.stringContaining("prepared")});
  await focusTerminal();
  expect(host.swapping).toBe(false);
});
test("a small valid record opens normally; an unstarted task opens its note",async () => {
  writeFileSync(file,JSON.stringify(list));
  expect(await row()).toMatchObject({ok:true,view:{mode:"terminal",terminal:"t1"}});
  await focusTerminal();
  terminal=null;task.state="todo";task.agents=[];writeFileSync(file,JSON.stringify(list));
  expect(await row()).toMatchObject({ok:true,view:{mode:"chat",terminal:null,historical:false,note:"This task hasn't started."}});
});
test("a known different list identity cannot authorize a cached worker",async () => {
  writeFileSync(file,JSON.stringify({...list,folder:"/different",tasks:[{id:1}]}));
  expect(await row()).toMatchObject({ok:false,why:expect.stringContaining("requested folder")});
  expect(selection()).toBeUndefined();
});
test("the folder-only path finds the exact list without bulk-reading transport",async () => {
  writeSize(MiB+1);
  expect(await openWorkerView({folder:list.folder,task:"FIX-1"},{mode:"chat"})).toMatchObject({ok:true,view:{mode:"chat",terminal:"t1"}});
  expect(lookupReads).toBe(1);
  expect(maxOutput).toBeLessThan(4096);
});

test("paged row layout availability does not replace the live fallback authority fence", async () => {
  exceedBudget();
  const p = Object.create(Tasks.prototype);
  const placed = {list,task,live:[{address:terminal.address,role:"worker"}],section:"working"};
  const token = {};
  let verified = true;
  p.permits = (candidate: any) => candidate === token && verified;
  // The page has already determined the layout availability. The accepted
  // SHEP-144 callback must still verify its exact row authority at fallback.
  expect(p.guardedTarget(placed,token,false)).toBeNull();
  const click = p.guardedTarget(placed,token,true);
  const opening = click();
  verified = false;
  expect(await opening).toMatchObject({ok:false});
  expect(selection()).toBeUndefined();
  verified = true;
  expect(await p.guardedTarget(placed,token,true)()).toMatchObject({ok:true,view:{terminal:"t1",mode:"terminal",metadataError:expect.any(String)}});
});

test("a large store returns only the requested routing record, including an oversized task prompt", async () => {
  task.prompt = "selected prompt ".repeat(100000);
  list.tasks.push({id:2,title:"Unrelated",state:"done",prompt:"unrelated ".repeat(900000)});
  writeFileSync(file, JSON.stringify(list));
  expect(readFileSync(file).length).toBeGreaterThan(10 * MiB);
  const result = await row();
  expect(result).toMatchObject({ok:true,view:{terminal:"t1",mode:"terminal",historical:false}});
  expect(result.view.metadataError).toBeUndefined();
  expect(maxOutput).toBeLessThan(4096);
  expect(readFileSync(file,"utf8")).toBe(JSON.stringify(list));
  console.log(`large store source bytes=${readFileSync(file).length}; route reply bytes=${maxOutput}; no writes`);
});

test("header reads the exact task and usage from a list beyond exec's ceiling", async () => {
  task.created = 12345;
  task.prompt = "selected synthetic prompt ".repeat(50000);
  list.tasks.push({id:2,title:"Unrelated",state:"done",prompt:"unrelated ".repeat(900000)});
  writeFileSync(file, JSON.stringify(list));
  writeFileSync(join(root,"data","tasks",".task-usage.json"), JSON.stringify({"fixture#1":{seconds:12},"fixture#2":{padding:"ignored ".repeat(200000)}}));
  const want = { key:{machine:null,slug:"fixture",folder:"/fixture",id:1}, space:"owner", feature:null, task:"FIX-1" };
  const read = await readTaskRecord(want, () => true);
  expect(read).toMatchObject({ok:true,record:{id:1,title:task.title,created:12345,usage:{seconds:12}},stamp:expect.any(String)});
  expect(maxOutput).toBeLessThan(4096);
  expect(read.record.prompt).toBeUndefined();
  const priorSize = readFileSync(file).length, priorOutput = maxOutput;
  task.prompt += "revised";
  writeFileSync(file, JSON.stringify(list));
  const revised = await readTaskRecord(want, () => true);
  expect(revised.stamp).not.toBe(read.stamp);
  expect(revised.record).toEqual(read.record);
  // Unrelated prompts are never action evidence; the selected list's
  // configuration is, even when too large to send with the record.
  list.tasks[1].prompt += "unrelated edit";
  writeFileSync(file, JSON.stringify(list));
  expect((await readTaskRecord(want,()=>true)).stamp).toBe(revised.stamp);
  list.config={large:"x".repeat(2*MiB)};
  writeFileSync(file, JSON.stringify(list));
  const configured=await readTaskRecord(want,()=>true);
  expect(configured.stamp).not.toBe(revised.stamp);
  expect(configured.record).toEqual(revised.record);
  expect(maxOutput).toBeLessThan(4096);
  console.log(`header source bytes=${priorSize}; reply bytes=${priorOutput}; exact projected task/usage and full-record digest returned`);
});

test("Close verifies a bounded selected record and detects a folder collision on the real collector", async () => {
  task.created = 12345; task.prompt = "selected prompt ".repeat(100000);
  list.tasks.push({ id: 2, title: "Unrelated", state: "done", prompt: "unrelated ".repeat(900000) });
  list.config = { planning: true };
  writeFileSync(file, JSON.stringify(list));
  const dir = join(root, "data", "tasks"), stat = statSync(dir);
  const store = JSON.stringify([realpathSync(dir), String(stat.dev), String(stat.ino)]);
  const guard = { machine: null, scope: sourceIdentity(null, null, store), slug: "fixture", folder: list.folder,
    id: task.id, stamp: closeActionStamp(list, task), legacyAction: null };
  const sourceBytes = statSync(file).size;
  expect(await verifyTaskClose(guard, () => true)).toMatchObject({ task: { id: 1, created: 12345 } });
  expect(maxOutput).toBeLessThan(4096);
  const replyBytes = maxOutput;
  task.prompt += "changed"; writeFileSync(file, JSON.stringify(list));
  expect(await verifyTaskClose(guard, () => true)).toBeNull();
  task.prompt = task.prompt.slice(0, -7); writeFileSync(file, JSON.stringify(list));
  list.config.planning = false; writeFileSync(file, JSON.stringify(list));
  expect(await verifyTaskClose(guard, () => true)).toBeNull();
  list.config.planning = true; task.space = "other"; writeFileSync(file, JSON.stringify(list));
  expect(await verifyTaskClose(guard, () => true)).toBeNull();
  task.space = "owner"; writeFileSync(file, JSON.stringify(list));
  expect(await verifyTaskClose({ ...guard, scope: sourceIdentity(null, null, '["/other","1","2"]') }, () => true)).toBeNull();
  writeFileSync(join(dir, "alias.json"), JSON.stringify({ slug: "alias", folder: list.folder, tasks: [] }));
  expect(await verifyTaskClose(guard, () => true)).toBeNull();
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify(list));
  console.log(`Close source bytes=${sourceBytes}; projected reply bytes=${replyBytes}; changed prompt and folder collision refused; no writes`);
});
test("a selected oversized prompt still allows a verified header; oversized displayed metadata fails closed", async () => {
  terminal=null; task.state="done"; task.created=12345; task.prompt="p".repeat(5*MiB);
  writeFileSync(file,JSON.stringify(list));
  expect(await row()).toMatchObject({ok:true,view:{historical:true,mode:"chat",title:task.title}});
  expect(await readTaskRecord(selection(),()=>true)).toMatchObject({ok:true,stamp:expect.any(String),record:{title:task.title}});
  task.progress={text:"p".repeat(5*MiB)};
  writeFileSync(file,JSON.stringify(list));
  const read = await readTaskRecord(selection(),()=>true);
  expect(read).toMatchObject({ok:false,error:expect.stringContaining("read budget")});
  expect(read.stamp).toBeUndefined();
});
test("same folder and overlapping IDs preserve distinct keys; ambiguous refs do not open", async () => {
  terminal=null; task.state="done"; task.created=12345;writeSize(MiB+1);
  const alias={...list,slug:"alias",prefix:"ALIAS",tasks:[{...task,title:"Other task"}]};
  writeFileSync(join(root,"data","tasks","alias.json"),JSON.stringify(alias));
  expect(await openWorkerView({folder:list.folder,task:"ALIAS-1"})).toMatchObject({ok:true,view:{key:{slug:"alias"},title:"Other task",folderCollision:true}});
  const read=await readTaskRecord(selection(),()=>true);
  expect(read).toMatchObject({ok:true,stamp:null,record:{title:"Other task"}});
  writeFileSync(join(root,"data","tasks","alias.json"),JSON.stringify({...alias,prefix:"FIX"}));
  expect(await openWorkerView({folder:list.folder,task:"FIX-1"})).toMatchObject({ok:false});
  expect(selection().key.slug).toBe("alias");
  expect(await openWorkerView({key:{slug:"fixture",id:1,folder:list.folder,machine:null},task:"FIX-1"})).toMatchObject({ok:true,view:{key:{slug:"fixture"},title:task.title}});
});
test("duplicate numeric IDs or file identity are not cached routing evidence", async () => {
  for (const bad of [{...list,tasks:[task,task]},{...list,slug:"other"},{...list,tasks:[{...task,id:"1"}]}]) {
    writeFileSync(file,JSON.stringify(bad));
    expect(await row()).toMatchObject({ok:false,why:expect.stringContaining("identity")});
    expect(selection()).toBeUndefined();
  }
});
test("remote replacement while lookup is delayed cannot open the prior worker",async()=>{
  list.machine="peer";terminal.address="peer/t1";space.id="peer/owner";space.machine="peer";
  writeSize(MiB+1);
  delayLookup=async()=>{linkId="new-core";};
  expect(await row()).toMatchObject({ok:false,why:expect.stringContaining("connection changed")});
  expect(selection()).toBeUndefined();
});
test("a refreshed selection cannot attach a replaced task number",async()=>{
  task.created=12345;writeSize(MiB+1);
  expect(await row()).toMatchObject({ok:true,view:{created:12345}});
  const old=selection();
  task.created=12346;writeSize(MiB+1);
  expect(await readTaskRecord(old,()=>true)).toMatchObject({ok:false,error:expect.stringContaining("different task")});
  expect(await openWorkerView(old,{mode:"chat"})).toMatchObject({ok:false,why:expect.stringContaining("different task")});
});

test("an absent or replaced store is not a successful stale header record", async () => {
  task.created=12345;writeSize(MiB+1);
  expect(await row()).toMatchObject({ok:true});
  const w=selection(), before=await readTaskRecord(w,()=>true);
  expect(before).toMatchObject({ok:true,stamp:expect.any(String)});
  const dir=join(root,"data","tasks");
  renameSync(dir,dir+"-old");
  const missing=await readTaskRecord(w,()=>true);
  expect(missing).toMatchObject({ok:true,record:null,stamp:null});
  expect(missing.source).not.toEqual(before.source);
  mkdirSync(dir);
  task.created=12346;writeSize(MiB+1);
  expect(await readTaskRecord(w,()=>true)).toMatchObject({ok:false,error:expect.stringContaining("different task")});
});
test("a delayed real projection cannot take focus after a newer open", async () => {
  terminal=null; task.state="done";
  list.tasks.push({...task,id:2,title:"Second task",agents:[]});
  writeSize(2*MiB);
  let release!:()=>void, started!:()=>void;
  const begun=new Promise<void>(r=>started=r);
  delayLookup=()=>new Promise<void>(r=>{release=r;delayLookup=null;started();});
  const first=row();await begun;
  const second=await openWorkerView({key:{machine:null,slug:"fixture",folder:list.folder,id:2}});
  expect(second).toMatchObject({ok:true,view:{title:"Second task",mode:"chat"}});
  release();
  expect(await first).toMatchObject({ok:false,why:expect.stringContaining("newer")});
  expect(selection().key.id).toBe(2);
});
for (const machine of [null,"peer"]) test(`exact Feature binding and core are retained on ${machine??"local"}`,async()=>{
  if(machine){list.machine=machine;terminal.address="peer/t1";space.id="peer/owner";space.machine=machine;}
  const binding={owner:machine?linkId:coreId,space:"owner",feature:"feature",creation:"creation",request:"request",session:"session"};
  task.feature="feature";task.featureOwner=binding;task.created=12345;
  terminal.labels["herdr.feature"]="feature";terminal.labels["herdr.feature.binding"]=JSON.stringify(binding);
  writeSize(MiB+1);
  expect(await row()).toMatchObject({ok:true,view:{terminal:terminal.address,featureOwner:binding}});
  expect(await readTaskRecord(selection(),()=>true)).toMatchObject({ok:true,stamp:expect.any(String),record:{featureOwner:binding}});
  if(machine)linkId="wrong-core";else coreId="wrong-core";
  expect(await openWorkerView(selection())).toMatchObject({ok:false,why:expect.stringContaining("core")});
  expect(await readTaskRecord(selection(),()=>true)).toMatchObject({ok:false});
});
