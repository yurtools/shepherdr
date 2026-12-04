// Real bounded reader against throwaway JSON files; inert native host and
// layout. The same row-click replay runs against the accepted base.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiBase, fakeGpuiKit, element } from "../../service/fake-gpui";
const MiB = 1024 * 1024;
let root: string, file: string, list: any, task: any, terminal: any, space: any, state: Map<string, any>, calls: any[], tree: any;
let failChunk = false, mutateChunk = false, chunks: number, maxOutput: number, legacyReads: number;
const theme = new Proxy({}, {get: () => "#888888"});
const ok = (value: any) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const body = () => tree.children[0];
const selection = () => state.get("tasks.thread");
mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({
  home: () => root ?? "/fixture", appHome: () => "/fixture", theme: () => theme, settings: () => ({}),
  layout: () => tree, spaces: () => [space], terminals: () => terminal ? [terminal] : [], agents: () => [], panes: () => [], machines: () => [],
  shared: (k: string) => state?.get(k), setShared: (k: string,v: any) => state?.set(k,v),
  hc: async (args: string[]) => {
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
    if (bin === "sh" && ["task-list", "task-list-find"].includes(args[2])) {
      expect(opts.on ?? null).toBe(list.machine ?? null);
      if (failChunk) throw Error("synthetic read failure");
      if (mutateChunk && chunks === 1) writeFileSync(file, readFileSync(file).toString().replace("Fixture task", "Changed task"));
      const r = Bun.spawnSync(["sh", ...args], {env: {...process.env, SHEPHERDR_HOME: root}});
      const stdout = r.stdout.toString();
      chunks++; maxOutput = Math.max(maxOutput, r.stdout.length);
      // The host exec contract is 8 MiB, not 10 MiB.
      expect(r.stdout.length).toBeLessThan(8 * MiB);
      return { code: r.exitCode, stdout, stderr: r.stderr.toString() };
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
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "task-open-limit-"));
  mkdirSync(join(root, "data", "tasks"), {recursive:true});
  writeFileSync(join(root, "data", "LAYOUT"), "2");
  file = join(root, "data", "tasks", "fixture.json");
  state = new Map(); calls=[]; chunks=0; maxOutput=0; legacyReads=0; failChunk=false; mutateChunk=false;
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
  // Include an astral code point crossing the fixed chunk boundary, while
  // still measuring the exact UTF-8 bytes on disk, not UTF-16 string length.
  const prefix = JSON.stringify({...list, padding:""}).slice(0,-2);
  const pad = "x".repeat(Math.max(0, 512*1024-Buffer.byteLength(prefix)-2)) + "😀";
  const rest = size - Buffer.byteLength(prefix + pad + '"}');
  writeFileSync(file, prefix + pad + "x".repeat(rest) + '"}');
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
    console.log(`bytes=${size}; bounded calls=${chunks}; largest stdout=${maxOutput}; readTextFile calls=${legacyReads}; existing terminal focused`);
  });
}
test("10 MiB + 1 fails Chat metadata but a verified live row opens Terminal",async () => {
  writeSize(10*MiB+1);
  expect(await row()).toMatchObject({ok:true,view:{mode:"terminal",metadataError:expect.stringContaining("10 MiB")}});
  expect(calls).toContainEqual(["notify",expect.objectContaining({title:"Task Chat unavailable"})]);
  await focusTerminal();
  showTaskMode(activeTaskThread(),"chat");
  const host:any = new PanelHost(null,false);
  const desc = host.renderBody({timer:{after(){throw Error("No Chat may be prepared from cached metadata")}}});
  const words=(e:any):string=>typeof e==="string"?e:(e?.kids??[]).map(words).join(" ");
  expect(words(desc)).toContain("Retry Chat");
  expect(words(desc)).toContain("10 MiB");
  // A corrected file, explicit retry, same live terminal and owner.
  writeSize(MiB+1);
  expect(await openWorkerView(activeTaskThread(),{mode:"chat"})).toMatchObject({ok:true,view:{mode:"chat",terminal:"t1"}});
  expect(selection().metadataError).toBeUndefined();
});
test("oversized history-only row fails closed, not a borrowed terminal",async () => {
  terminal=null; task.state="done"; writeSize(10*MiB+1);
  expect(await row()).toMatchObject({ok:false,why:expect.stringContaining("10 MiB")});
  expect(selection()).toBeUndefined();
});
for (const fault of ["unreadable","malformed","changed","utf8"]) {
  test(`metadata ${fault} cannot block the verified terminal`,async () => {
    writeSize(MiB+1);
    if (fault==="unreadable") failChunk=true;
    if (fault==="malformed") writeFileSync(file,"{bad");
    if (fault==="changed") mutateChunk=true;
    if (fault==="utf8") writeFileSync(file,Buffer.from([0xff]));
    expect(await row()).toMatchObject({ok:true,view:{terminal:"t1",metadataError:expect.any(String)}});
    await focusTerminal();
  });
}
test("wrong owner cannot become fallback terminal",async () => {
  writeSize(10*MiB+1); terminal.labels["herdr.task.space"]="other";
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
  expect(chunks).toBeGreaterThan(1);
});

test("paged row layout availability does not replace the live fallback authority fence", async () => {
  writeSize(10*MiB+1);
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
