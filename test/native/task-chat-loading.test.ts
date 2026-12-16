// Run in its own preloaded Bun process. The actual PanelHost creates a Chat
// with its actual init, but only the transcript/controller work is driven.
// No live host, task helper, provider, permission, or agent action.
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeHerdr } from "../../service/fake-herdr";
import { element, fakeGpuiBase, fakeGpuiKit, handler } from "../../service/fake-gpui";
import { Conversation, FIND, LOG, logOwner, records } from "../../core/chat-log.js";
import { bindChatMount, layoutMount } from "../../mods/chat/presentation.js";
import { takeChatRead } from "../../mods/chat/resume-cache.js";

const t = { foreground: "#fff", background: "#111", dim: "#aaa", muted: "#aaa", border: "#444", surface: "#222", hover: "#333" };
const tree = () => JSON.parse(readFileSync(new URL("../../layouts/shepherdr.json", import.meta.url), "utf8"));
const node = (n: any, key: string): any => n.id === key ? n : n.children?.map((c: any) => node(c, key)).find(Boolean);
const message = (text: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } }) + "\n";
const record = (id: number, path: string, historical = false) => ({
  terminal: "worker-" + id, task: "FIX-" + id, title: "Fixture task", key: { machine: null, slug: "fixture", folder: "/fixture", id },
  space: "fixture-space", feature: "fixture-feature", session: "synthetic-session-" + id,
  historical, log: path ? { path, kind: "codex" } : null, mode: "chat", open: true, at: id,
});
const freshTerminal = (want: any) => ({ address: want.terminal, state: "live", keep: false, cwd: "/fixture", foreground: { pid: fixture.writer.pid, name: "codex", cwd: "/fixture", argv: ["codex"] },
  status: { state: "idle", app: "codex" }, labels: { "herdr.task": `fixture#${want.key.id}`, "herdr.task.space": want.space, "herdr.feature": want.feature, "herdr.role": "worker" } });
let fixture: any = null;
const values = new Map<string, any>();
const topProps = { panel: true };
const empty = { code: 1, stdout: "", stderr: "" };
mock.module("herdr", () => fakeHerdr({
  appHome: () => "/fixture-not-real", home: () => "/fixture-not-real", props: () => fixture?.props ?? topProps,
  shared: (k: string) => values.get(k), setShared: (k: string, v: any) => values.set(k, v),
  readTextFile: async () => null, theme: () => t, settings: () => ({}), window: () => ({ active: true }),
  machines: () => [], spaces: () => fixture?.spaces ?? [], panes: () => fixture?.panes ?? [],
  focused: () => ({ pane: "feature-pane", tab: "feature-tab" }),
  agents: () => [], terminals: () => fixture?.terminal ? [fixture.terminal] : [],
  layout: () => fixture?.tree,
  hc: async (args: string[]) => {
    expect(args).toEqual(["get", fixture.want.terminal, "--json"]); fixture.lookups++;
    return fixture.terminal ? { code: 0, stdout: JSON.stringify(fixture.terminal), stderr: "" } :
      { code: 1, stdout: "", stderr: JSON.stringify({ error: { kind: "not_found", message: "no terminal" } }) };
  },
  exec: async (_cmd: string, args: string[]) => {
    if (args[1] === FIND) {
      expect(args.slice(2,5)).toEqual(["chat", "codex", String(fixture.writer.pid)]);
      if(!fixture.benchmark)expect(args[5]).toBe("receipt");fixture.finds++;
      if(fixture.findFail)return empty;
      const start=performance.now(),r=Bun.spawnSync(["sh",...args],{env:{PATH:process.env.PATH!,HOME:fixture.dir}});
      if(fixture.benchmark){fixture.events.push({op:"FIND",start,sample:performance.now(),bytes:r.stdout.byteLength});if(fixture.delayMs)await Bun.sleep(fixture.delayMs);}
      return {code:r.exitCode,stdout:r.stdout.toString()};
    }
    if (args[1] === LOG) {
      if(!fixture.benchmark)expect(args[3]).toBe("receipt");
      expect(fixture.paths ?? [fixture.path]).toContain(args[4]);
      const receipt=args[3]==="receipt"?JSON.parse(args[5]):null,op=receipt?.op??args[3],check=op==="check";
      if(check)fixture.checks++;else fixture.reads++;
      const start=performance.now();
      const request=fixture.benchmark&&receipt?[...args.slice(0,5),JSON.stringify({...receipt,trace:true}),...args.slice(6)]:args;
      const r = Bun.spawnSync(["sh", ...request],{env:{PATH:process.env.PATH!,HOME:fixture.dir}});
      if (fixture.measureBytes) fixture.maxBytes = Math.max(fixture.maxBytes ?? 0, r.stdout.byteLength);
      const result = fixture.readFail ? empty : fixture.readMalformed ? { code: 0, stdout: "malformed LOG response" } : { code: r.exitCode, stdout: r.stdout.toString() };
      if(fixture.benchmark){
        let trace=null;try{trace=JSON.parse(r.stderr.toString())}catch{}
        fixture.events.push({op,start,sample:performance.now(),bytes:r.stdout.byteLength,records:records(result.stdout).records.length,trace});
        if(fixture.delayMs)await Bun.sleep(fixture.delayMs);
      }
      if (fixture.delayRead&&!check) await fixture.delayRead();
      return fixture.readerDiagnostic?{code:1,stdout:"partial\n",stderr:JSON.stringify({reader_error:fixture.readerDiagnostic})}:result;
    }
    // Only import-time dirs probe; never execute it, nor any other host command.
    if (!fixture) return empty;
    throw new Error("Unexpected host command");
  },
  run: (name: string, args: any) => {
    if (!fixture?.allowTerminal || !["layout.select","pane.focus"].includes(name)) throw new Error("Unexpected action");
    fixture.actions.push([name,args]);
    if(name==="layout.select"&&args.stack==="tasks-thread-body")node(fixture.tree,"tasks-thread-body").active=args.child;
  },
  notify: (v: any) => { if(fixture?.allowTerminal) fixture.actions.push(["notify",v]); },
  openOverlay: () => { throw new Error("Unexpected overlay"); },
}));
mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
(globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { default: Chat } = await import("../../mods/chat/main.js");
const { PanelHost, inner } = await import("../../mods/chat/panel.js");

test('native replay batches cheap records while preserving the exact conversation and private publication',async()=>{
 const input=Array.from({length:1000},(_,i)=>({kind:'J',off:i,data:message('Replay '+i).trim()}));
 const expected=new Conversation('codex');expected.feed(input);
 expect(expected.items.at(-1)?.text).toBe('Replay 999');
 const chat:any=Object.create(Chat.prototype);Object.assign(chat,{kind:'codex',records:[],readEpoch:1,own:new Set(['own']),historyClosed:false});
 const clock=spyOn(Date,'now').mockReturnValue(0);let wakeups=0;
 try {
  const next=await chat.rebuild(input,{sleep:async()=>{wakeups++;expect(chat.conv).toBeUndefined();}});
  expect(next.conv.items).toEqual(expected.items);expect([...next.own]).toEqual(['own']);
  expect(wakeups).toBeGreaterThan(0);expect(wakeups).toBeLessThan(20);expect(chat.conv).toBeUndefined();
 }finally{clock.mockRestore();}
});

test('expensive replay records yield at the time target and retire before publication on scope change',async()=>{
 let tick=0,feeds=0,wakeups=0;
 const candidate=new Conversation('codex'),feed=candidate.feed.bind(candidate);
 candidate.feed=(records:any)=>{feeds++;tick+=4;return feed(records);};
 const original={fork:()=>candidate},chat:any=Object.create(Chat.prototype);
 Object.assign(chat,{kind:'codex',conv:original,records:[],readEpoch:1,own:new Set(),historyClosed:false});
 const input=Array.from({length:100},(_,i)=>({kind:'J',off:i,data:message('Costly '+i).trim()}));
 const clock=spyOn(Date,'now').mockImplementation(()=>tick);
 try {
  const next=await chat.rebuild(input,{sleep:async()=>{wakeups++;expect(feeds).toBe(1);chat.readEpoch++;}});
  expect(next).toBeNull();expect(wakeups).toBe(1);expect(chat.conv).toBe(original);expect(chat.records).toEqual([]);
 }finally{clock.mockRestore();}
});

function cxFor() {
  const timers: any[] = [], spawned: any[] = [], notifications = { count: 0 };
  const cx: any = { notify: () => notifications.count++, timer: {
    after: (_ms: number, fn: any) => { const job = { fn, cancel() { job.fn = null; } }; timers.push(job); return job; },
    every: () => ({ cancel() {} }),
  }, spawn: (fn: any) => { spawned.push(fn); }, sleep: async () => {}, stop_propagation() {}, focus_handle: () => ({}), bind_keys() {} };
  return { cx, timers, spawned, notifications, drain() {
    let n = 0; while (timers.length && n++ < 10000) timers.shift().fn?.(cx);
    expect(timers).toHaveLength(0);
  }};
}
const words = (el: any): string => typeof el === "string" ? el : (el?.kids ?? []).map(words).join(" ");
function inertChat(K: any, props: any, h: ReturnType<typeof cxFor>) {
  const chat: any = new K();
  chat.init(props, h.cx);
  // Retain actual locate, follow, readLatest, pull, prepareHistory and
  // status builders. Don't drive the unrelated async init jobs or timers.
  Object.assign(chat, { alerts() {}, lookJobs: async () => {}, flag: async () => {}, drainQueue() {}, loadFirst() {},
    refocus() {}, myPane: () => null, loadAskEnds() {}, refreshFindLink() {}, syncPaneZoom() {},
    noteArea() {}, sizeBox() {}, brief: () => null, pills: () => [], mentioned: () => [],
    needViews() {}, needPeeks() {}, prepareLinkedMarkdown() {}, loadArts() {},
    composer: () => element("inert composer"), workerAsks: () => [], close: async () => {
      chat.logWait?.dispose(); chat.askWait?.dispose(); chat.clearHistory(true); chat.chatRead?.dispose(); chat.askRead?.dispose();
    }});
  return chat;
}
function prepare(chat: any, h: ReturnType<typeof cxFor>) {
  chat.prepareHistory(t, h.cx); h.drain();
  return chat.history?.snapshot?.rows;
}
async function open(want: any, existingBody?: any) {
  fixture.want = want; fixture.terminal = want.historical ? null : freshTerminal(want);
  values.set("tasks.thread.bySpace", { [JSON.stringify([null, want.space])]: want });
  const h = cxFor(), body: any = existingBody ?? new PanelHost(Chat, false);
  let chat: any, nestedProps: any;
  if (!existingBody) body.presentationMount = bindChatMount(topProps, fixture.tree, fixture.spaces, fixture.panes, true);
  await body.swap(want, { ...h.cx, new: (K: any, props: any) => {
    nestedProps = props; chat = inertChat(K, props, h);
    return { ...element("retained worker"), release() {} };
  }});
  expect(inner.chat).toBe(chat);
  expect(nestedProps).toMatchObject({ inner: true, thread: true, terminal: want.terminal, taskView: want });
  expect(chat.addr).toBe(want.terminal); expect(chat.thread).toBe(true);
  expect(body.renderBody(h.cx).kids[0]).toBe(body.entity);
  // No model Chat was misidentified as this child.
  expect(chat.presentationMount ?? null).toEqual(body.presentationMount ?? null);
  return { ...h, body, chat, visibleRows: () => prepare(chat, h)?.filter((r: any) => r.kind === "agent").map((r: any) => r.text) };
}

test("Feature Chat puts Review ready next to its Refresh control", () => {
  const props = { terminal: "feature-owner", role: "feature", feature: "fixture-feature", space: "fixture-space" };
  const h = cxFor();
  fixture = { props, spaces: [{ id: props.space, machine: null, active: true, tabs: [] }] };
  try {
    const chat = inertChat(Chat, props, h);
    Object.assign(chat, {
      phase: "finding",
      spaceTasks: [
        { feature: props.feature, space: props.space, status: "ready" },
        { feature: props.feature, space: props.space, status: "deferred" },
        { feature: "another-feature", space: props.space, status: "ready" },
      ],
    });
    const refresh = spyOn(chat, "refreshChat").mockImplementation(() => {});
    const hasId = (el: any, id: string) => el?.calls?.some(([name, args]: any) => name === "id" && args[0] === id);
    const view = chat.draw(h.cx);
    const row = view.kids.flatMap((el: any) => el?.kids ?? [])
      .find((el: any) => el?.kids?.some((child: any) => hasId(child, "chat-refresh")));
    expect(words(row)).toContain("Review ready (1)");
    expect(words(row)).toContain("Deferred 1");
    const control = row.kids.find((el: any) => hasId(el, "chat-refresh"));
    expect(control.calls).toContainEqual(["accessibility_label", ["Refresh recorded conversation"]]);
    handler(control, "on_click")!({}, h.cx);
    handler(control, "on_key_down")!({ key: "enter" }, h.cx);
    expect(refresh).toHaveBeenCalledTimes(2);
    chat.endedAssistant = true;
    const ended = chat.draw(h.cx);
    expect(words(ended)).toContain("Review ready (1)");
  } finally {
    fixture = null;
  }
});
// Like core/chat-receipts.test.js, use a separate synthetic provider
// process. The test runner's own children/descriptors are not the provider's
// writer inventory (particularly when CI launches other helper processes).
function providerWriter(dir: string) {
  const p=Bun.spawn(["python3","-u","-c",`
import json, sys
stream = None
for raw in sys.stdin:
    if stream:
        stream.close()
    stream = open(json.loads(raw), "a")
    print("ok", flush=True)
`],{env:{PATH:process.env.PATH!,HOME:dir},stdin:"pipe",stdout:"pipe",stderr:"inherit"});
  const reader=p.stdout.getReader();
  return {
    pid:p.pid,
    async select(path:string) {
      p.stdin.write(JSON.stringify(path)+"\n");p.stdin.flush();
      let timer:ReturnType<typeof setTimeout>|undefined;
      try {
        const ack=async()=>{
          let text="";
          while(text.length<3){const r=await reader.read();if(r.done)break;text+=Buffer.from(r.value).toString();}
          return text;
        };
        const seen=await Promise.race([ack(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Synthetic writer did not acknowledge")),2000);})]);
        if(seen!=="ok\n")throw Error("Synthetic writer failed");
      }finally{clearTimeout(timer);}
    },
    async dispose(){p.stdin.end();await p.exited;await reader.cancel();},
  };
}
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "task-chat-load-")), root=join(dir,"account","sessions"), sid="00000000-0000-0000-0000-000000000001";
  mkdirSync(root,{recursive:true});
  const path=join(root,"rollout-2026-01-01-"+sid+".jsonl");
  writeFileSync(path,JSON.stringify({type:"session_meta",payload:{source:"cli",id:sid,history_mode:"legacy"}})+"\n"+message("Synthetic worker reply"));
  const writer=providerWriter(dir);
  const layout = tree();
  node(layout, "panel-body").active = "tasks"; node(layout, "tasks").active = "tasks-thread";
  node(layout, "tasks-thread-body").active = "tasks-thread-chat"; node(layout, "panel").hidden = false;
  values.clear(); values.set("chat.threads.v", 1); values.set("addons", {});
  fixture = { dir, path, writer, tree: layout, terminal: null, reads: 0, checks:0, finds: 0, lookups: 0,
    spaces: [{ id: "fixture-space", machine: null, active: true, tabs: [{ id: "feature-tab", active: true, zoomed: false, panes: 1 }] }],
    panes: [{ pane: "feature-pane", tab: "feature-tab", mod: "chat", terminal: null, zoomed: false, focused: true }] };
  await writer.select(path);
  return fixture;
}
afterEach(async () => {
  if (fixture) { await fixture.writer.dispose(); rmSync(fixture.dir, { recursive:true, force:true }); }
  fixture=null; inner.chat=null; values.clear();
});

test("live-to-ended task keeps its exact saved transcript after a failed live locate", async () => {
  const f = await setup(), { chat, cx, visibleRows } = await open(record(1, f.path));
  f.findFail = true;
  try { await chat.readLatest(cx, true); } catch {} // older follower reported the same failed locate via its catch
  expect(chat.logUnverified).toBe(true); expect(chat.path).toBeNull(); expect(chat.conv).toBeNull();
  expect(chat.phase).toBe("finding");
  // Same task/worker, now gone. No guessed log, no restart, no new agent.
  f.terminal = null; f.findFail = false;
  await chat.follow(cx);
  console.log("ended transition:", JSON.stringify({ phase: chat.phase, historical: chat.historical, unverified: chat.logUnverified,
    readPhase: chat.chatRead?.phase, error: chat.chatRead?.error ?? null, reads: f.reads, items: chat.conv?.items.length ?? 0 }));
  expect(chat.historical).toBe(true);
  expect(chat.phase).toBe("ready");
  expect(chat.logWait.disposed).toBe(true);
  expect(f.reads).toBe(1);
  expect(visibleRows()).toEqual(["Synthetic worker reply"]);
});

test("historical task Chat pages a multi-megabyte provider log without a whole-file read", async () => {
  const f=await setup(), count=900;
  f.measureBytes=true;
  const prefix=readFileSync(f.path,"utf8").split("\n")[0]+"\n";
  writeFileSync(f.path,prefix+Array.from({length:count},(_,i)=>message("Synthetic reply "+i+" "+"x".repeat(8000))).join(""));
  const size=readFileSync(f.path).length;
  expect(size).toBeGreaterThan(7*1000*1000);
  const h=await open(record(1,f.path,true));
  await h.chat.follow(h.cx);
  expect(h.chat.chatRead.phase).toBe("ready");
  expect(h.chat.start).toBeGreaterThan(0);
  expect(h.visibleRows()?.at(-1)).toStartWith("Synthetic reply 899 ");
  const before=h.chat.start, reads=f.reads;
  h.chat.loadEarlier(h.cx); await h.spawned.at(-1)(h.cx);
  expect(h.chat.earlierError).toBeNull();
  expect(h.chat.start).toBeLessThan(before);
  expect(h.visibleRows()?.at(-1)).toStartWith("Synthetic reply 899 ");
  expect(f.reads).toBeGreaterThan(reads);
  expect(h.chat.decisionsReady()).toBe(false);
  expect(f.maxBytes).toBeLessThan(8*1024*1024);
  console.log(`provider log bytes=${size}; max LOG reply bytes=${f.maxBytes}; newest + earlier pages verified; read-only historical Chat`);
});

test("the visible unfocused nested Chat reads, publishes and refreshes only its worker while Feature Chat has rows", async () => {
  const f = await setup();
  const featurePath = join(f.dir, "feature.jsonl");
  writeFileSync(featurePath, message("Feature's own reply"));
  f.paths = [f.path, featurePath];
  const main = cxFor();
  f.props = { terminal: "feature-owner", role: "feature", feature: "fixture-feature" };
  const feature = inertChat(Chat, f.props, main);
  f.props = null;
  Object.assign(feature, { path: featurePath, kind: "codex", t: { cwd: "/fixture", labels: { "herdr.role": "feature", "herdr.coordinator.space": "fixture-space" } } });
  await feature.readLatest(main.cx, false);
  const featureRows = prepare(feature, main);
  expect(featureRows.filter((r: any) => r.kind === "agent").map((r: any) => r.text)).toEqual(["Feature's own reply"]);
  expect(feature.thread).toBe(false);
  const { chat, cx, visibleRows, spawned, notifications } = await open(record(1, f.path));
  // The main model Chat makes identity ambiguous, never absent.
  expect(chat.presentationMount).toBeNull();
  const initialReads = f.reads;
  let release!: () => void;
  f.delayRead = () => new Promise<void>(r => { release = r; });
  const initial = chat.readLatest(cx, true);
  for (let i = 0; !release && i < 200; i++) await Promise.resolve();
  expect(release).toBeDefined();
  expect(words(chat.refreshBar(t))).toContain("Recorded messages: Reading…");
  expect(words(chat.draw(cx))).toContain("Opening the conversation…");
  const queued = chat.readLatest(cx, false);
  // The trailing manual read uses the same scope, not the Feature pane.
  const first = release;
  f.delayRead = null; first(); await initial; await queued;
  expect(f.reads).toBe(initialReads + 2);
  expect(chat.chatRead.phase).toBe("ready");
  expect(visibleRows()).toEqual(["Synthetic worker reply"]);
  const snapshot = chat.history.snapshot, conv = chat.conv;
  const draft = { text: "Unsent synthetic draft" }, selection = { id: "fixture" };
  Object.assign(chat, { draft, findSelected: selection, pinned: false, scrollTop: 42 });
  const before = [f.reads, f.finds, f.lookups], notifyBefore = notifications.count;
  // Run the real button callback and its spawned read independently of
  // the Feature's view. The button is not a task action.
  const bar = chat.refreshBar(t), refresh = bar.kids[0].kids[1];
  const click = handler(refresh, "on_click")!;
  click({}, cx);
  await spawned.at(-1)(cx);
  expect([f.reads, f.finds, f.lookups]).toEqual([before[0]+1,before[1]+1,before[2]+2]);
  expect(chat.conv).toBe(conv); expect(chat.history.snapshot).toBe(snapshot);
  expect(chat.pinned).toBe(false); expect(chat.scrollTop).toBe(42);
  expect(chat.draft).toBe(draft); expect(chat.findSelected).toBe(selection);
  expect(feature.rows()).toBe(featureRows);
  expect(notifications.count).toBeGreaterThan(notifyBefore); // manual status
  const quiet = notifications.count;
  await chat.readLatest(cx, false);
  expect(notifications.count).toBe(quiet);
  expect(chat.conv).toBe(conv);

  // Provider appends a legitimate reply and the existing read sees it.
  appendFileSync(f.path, message("New worker reply"));
  await chat.readLatest(cx, false);
  expect(visibleRows()).toEqual(["Synthetic worker reply", "New worker reply"]);
  // Independently published task notice is not delayed by worker reads.
  const task = { ref: "FIX-1", key: "fixture#1", id: 1, title: "Fixture task", folder: "/fixture",
    space: "fixture-space", feature: "fixture-feature", started: 1, ready_at: 2, status: "ready", summary: "Synthetic ready" };
  const reads = f.reads;
  feature.spaceTasks = [task]; const updated = prepare(feature, main);
  expect(updated.some((r: any) => r.kind === "tasknews")).toBe(true);
  expect(updated.filter((r: any) => r.kind === "agent").map((r: any) => r.text)).toEqual(["Feature's own reply"]);
  expect(f.reads).toBe(reads);

});

test("historical saved, no saved log, inaccessible and recovered are different visible states", async () => {
  const f = await setup();
  const saved = await open(record(1, f.path, true));
  await saved.chat.follow(saved.cx);
  expect(saved.chat.chatRead.phase).toBe("ready"); expect(saved.visibleRows()).toEqual(["Synthetic worker reply"]);
  expect(saved.chat.decisionsReady()).toBe(false); expect(f.lookups).toBe(0); expect(f.finds).toBe(0);
  const noLog = await open(record(2, "", true), saved.body);
  await noLog.chat.follow(noLog.cx);
  expect(noLog.chat.phase).toBe("ended");
  expect(words(noLog.chat.draw(noLog.cx))).toContain("No saved conversation is available.");
  expect(f.reads).toBe(1);
  const inaccessible = await open(record(3, f.path, true), saved.body);
  f.readFail = true; await inaccessible.chat.follow(inaccessible.cx);
  expect(inaccessible.chat.chatRead.phase).toBe("error");
  expect(words(inaccessible.chat.draw(inaccessible.cx))).toContain("Recorded conversation unavailable");
  expect(words(inaccessible.chat.draw(inaccessible.cx))).not.toContain("Opening the conversation");
  expect(inaccessible.chat.conv).toBeNull();
  f.readFail = false;
  inaccessible.chat.refreshChat(inaccessible.cx);
  await inaccessible.spawned.at(-1)(inaccessible.cx);
  expect(inaccessible.chat.chatRead.phase).toBe("ready"); expect(inaccessible.visibleRows()).toEqual(["Synthetic worker reply"]);
  expect(f.lookups).toBe(0); expect(f.finds).toBe(0);
});

test("a retained worker log survives a failed live lookup and exact end, but old action context does not", async () => {
  const f = await setup(), { chat, cx, visibleRows, spawned } = await open(record(1, f.path));
  await chat.readLatest(cx, true);
  expect(visibleRows()).toEqual(["Synthetic worker reply"]);
  const old = chat.conv, oldPlan = chat.history.snapshot;
  expect(chat.decisionsReady()).toBe(true);
  f.findFail = true;
  await chat.readLatest(cx, true);
  expect(chat.chatRead.phase).toBe("stale"); expect(chat.conv).toBe(old);
  f.terminal = null; await chat.follow(cx);
  expect(chat.chatRead.phase).toBe("ready"); expect(chat.conv).toBe(old);
  expect(chat.history.snapshot).toBe(oldPlan); expect(chat.historyCurrent(oldPlan)).toBe(false);
  expect(chat.decisionsReady()).toBe(false); expect(chat.askRead).toBeNull();
  expect(visibleRows()).toEqual(["Synthetic worker reply"]);
  expect(chat.history.snapshot).not.toBe(oldPlan);
  const ready = chat.history.snapshot, reads = f.reads;
  chat.refreshChat(cx);
  // Historical read is path-only; an unrelated terminal can now reuse its address.
  f.terminal = { ...freshTerminal(f.want), labels: { "herdr.task": "wrong#9" } };
  f.readFail = true;
  await spawned.at(-1)(cx);
  expect(chat.chatRead.phase).toBe("stale"); expect(chat.conv).toBe(old); expect(chat.history.snapshot).toBe(ready);
  expect(chat.decisionsReady()).toBe(false); expect(f.reads).toBe(reads + 1);
  f.readFail = false;
  chat.refreshChat(cx); await spawned.at(-1)(cx);
  expect(chat.chatRead.phase).toBe("ready"); expect(chat.conv).toBe(old); expect(chat.history.snapshot).toBe(ready);
});

test("a proven hidden task body suspends unfinished preparation, and reveal uses the latest read without polling", async () => {
  const f = await setup();
  // Establish the root's unique layout identity before the Feature pane opens.
  f.panes[0].mod = null; f.panes[0].terminal = "model-terminal";
  const { chat, cx, body, drain, visibleRows } = await open(record(1, f.path, true));
  expect(chat.presentationMount).toEqual({ kind: "layout", slot: "tasks-thread-chat" });
  f.panes[0].mod = "chat"; f.panes[0].terminal = null;
  await chat.follow(cx);
  chat.prepareHistory(t, cx);
  const stack = node(f.tree, "tasks-thread-body");
  stack.active = "tasks-thread-pr";
  expect(layoutMount(chat.presentationMount, f.tree)).toBe("absent");
  drain(); expect(chat.history.snapshot).toBeNull(); expect(chat.history.busy).toBe(false);
  writeFileSync(f.path,readFileSync(f.path,"utf8").replace("Synthetic worker reply","Synthetic better reply"));
  await chat.readLatest(cx, true, true);
  const reads = f.reads;
  stack.active = "tasks-thread-chat";
  expect(layoutMount(chat.presentationMount, f.tree)).toBe("shown");
  expect(body.renderBody(cx).kids[0]).toBe(body.entity);
  expect(visibleRows()).toEqual(["Synthetic better reply"]);
  expect(f.reads).toBe(reads);
  // Inconsistent/replaced slot is unknown rather than absent.
  node(f.tree, "tasks-thread-chat").content.props = { panel: true, head: true };
  expect(chat.presentationAbsent()).toBe(false);
});

test("a reused address is not a live worker; the saved task path is the only read", async () => {
  const f = await setup(), { chat, cx, visibleRows } = await open(record(1, f.path));
  f.findFail = true; await chat.readLatest(cx, true);
  f.terminal = { ...freshTerminal(f.want), labels: { "herdr.task": "different#1", "herdr.role": "worker" } };
  // No FIND is allowed for the other agent.
  f.findFail = false; await chat.follow(cx);
  expect(chat.historical).toBe(true); expect(chat.decisionsReady()).toBe(false);
  expect(f.finds).toBe(1); expect(f.reads).toBe(1);
  expect(visibleRows()).toEqual(["Synthetic worker reply"]);
});

test("a delayed retired nested reader cannot publish into a different task body or act through its old Refresh", async () => {
  const f = await setup(), first = await open(record(1, f.path, true));
  let release!: () => void;
  f.delayRead = () => new Promise<void>(r => { release = r; });
  const old = first.chat.follow(first.cx);
  for (let i = 0; !release && i < 200; i++) await Promise.resolve();
  expect(release).toBeDefined();
  const lane = first.chat.chatRead, bar = first.chat.refreshBar(t), click = handler(bar.kids[0].kids[1], "on_click")!;
  const secondPath = join(f.dir, "second.jsonl");
  writeFileSync(secondPath, message("Other task's recorded reply"));
  f.path = secondPath; f.delayRead = null;
  const second = await open(record(2, secondPath, true), first.body);
  await second.chat.follow(second.cx);
  expect(second.visibleRows()).toEqual(["Other task's recorded reply"]);
  release(); await old;
  expect(lane.disposed).toBe(true); expect(first.chat.conv).toBeNull();
  expect(first.chat.historyClosed).toBe(true); expect(second.body.entity).toBe(first.body.entity);
  const n = first.spawned.length, reads = f.reads;
  click({}, first.cx);
  expect(first.spawned).toHaveLength(n); expect(f.reads).toBe(reads);
  expect(second.visibleRows()).toEqual(["Other task's recorded reply"]);
});

const { activeTaskThread } = await import("../../mods/chat/task-thread-state.js");
const { showTaskMode } = await import("../../mods/chat/task-view.js");
async function verifyTerminal(h: any, f: any) {
  expect(activeTaskThread()?.mode).toBe("terminal");
  expect(f.actions).toContainEqual(["notify",expect.objectContaining({title:"Task Chat unavailable"})]);
  node(f.tree,"tasks-thread-term").content={terminal:f.want.terminal};
  const head:any=new PanelHost(Chat,true);
  head.toTerminal(f.want.terminal,h.cx);
  await h.spawned.at(-1)(h.cx);
  expect(f.actions).toContainEqual(["pane.focus",{terminal:f.want.terminal}]);
  expect(node(f.tree,"tasks-thread-body").active).toBe("tasks-thread-term");
}
for(const fault of ["read", "parse", "prepare", "render"]) {
  test(`a Chat ${fault} failure leaves the exact existing task terminal available`,async()=>{
    const f=await setup(), h=await open(record(1,f.path));
    f.allowTerminal=true; f.actions=[];
    if(fault==="read"||fault==="parse"){
      f.readFail=fault==="read"; f.readMalformed=fault==="parse";
      await h.chat.readLatest(h.cx,true);
      expect(h.chat.chatRead.phase).toBe("error");
    }else{
      await h.chat.readLatest(h.cx,true);
      if(fault==="prepare"){
        h.chat.historyPlan=function*(){throw Error("synthetic preparation failure")};
        h.chat.prepareHistory(t,h.cx); h.drain();
        expect(h.chat.preparationError.error).toContain("preparation failure");
      }else h.chat.draw=()=>{throw Error("synthetic render failure")};
    }
    h.chat.render(h.cx);h.drain();
    await verifyTerminal(h,f);
    if(fault==="read"||fault==="parse"){
      // The stale error must not immediately bounce back on explicit Chat.
      showTaskMode(activeTaskThread(),"chat");
      h.chat.render(h.cx);h.drain();
      expect(activeTaskThread()?.mode).toBe("chat");
      f.readFail=f.readMalformed=false;
      await h.chat.readLatest(h.cx,true,true);
      expect(h.chat.chatRead.phase).toBe("ready");
      expect(h.visibleRows()).toEqual(["Synthetic worker reply"]);
    }
  });
}

test("reconciling a retained worker rewrites one row, keeps verified row refs and leaves the same body and draft",async()=>{
  const f=await setup(),h=await open(record(1,f.path));const {chat,cx,body,visibleRows}=h;
  appendFileSync(f.path,message("Second retained reply"));
  await chat.readLatest(cx,true);expect(visibleRows()).toEqual(["Synthetic worker reply","Second retained reply"]);
  const before=chat.history.snapshot, old=chat.conv, entity=body.entity, first=before.rows.find((r:any)=>r.kind==="agent");
  const second=before.rows.filter((r:any)=>r.kind==="agent")[1], key=before.keys[before.positions.get(first.id)];
  const draft={text:"Unsent fixture draft"};Object.assign(chat,{draft,pinned:false,scrollTop:42});
  writeFileSync(f.path,readFileSync(f.path,"utf8").replace("Second retained reply","Second replaced reply"));
  await chat.readLatest(cx,true,true);
  expect(chat.chatRead.phase).toBe("ready");
  expect(chat.history.snapshot).toBe(before);expect(chat.historyCurrent(before)).toBe(false);
  expect(old.items.map((r:any)=>r.text)).toEqual(["Synthetic worker reply","Second retained reply"]);
  expect(visibleRows()).toEqual(["Synthetic worker reply","Second replaced reply"]);
  const after=chat.history.snapshot;
  expect(after.index.get(first.id)).toBe(first);
  expect(after.keys[after.positions.get(first.id)]).toBe(key);
  expect(after.index.get(second.id)).not.toBe(second);
  expect(after.keys[after.positions.get(second.id)]).not.toBe(before.keys[before.positions.get(second.id)]);
  expect(chat.draft).toBe(draft);expect(chat.pinned).toBe(false);expect(chat.scrollTop).toBe(42);expect(body.entity).toBe(entity);
  const reads=f.reads,checks=f.checks,notifies=h.notifications.count;
  await chat.readLatest(cx,false);expect(chat.history.snapshot).toBe(after);
  expect(f.reads).toBe(reads+1);expect(f.checks).toBe(checks);expect(h.notifications.count).toBe(notifies);
});

for (const role of ["coordinator", "feature"]) test(`switching back to ${role} reuses a verified transcript and projects just the suffix`,async()=>{
  const f=await setup();
  const props={terminal:`${role}-owner`,role,space:"fixture-space",feature:role==="feature"?"fixture-feature":null};
  f.want=props;
  f.terminal={address:props.terminal,state:"live",created_ms:100,pid:42,cwd:"/fixture",
    foreground:{pid:f.writer.pid,name:"codex",cwd:"/fixture"},status:{state:"idle",app:"codex"},
    labels:{"herdr.role":role,"herdr.feature":props.feature,"herdr.coordinator.space":props.space}};
  if(props.feature)values.set("workspace.features",[{id:props.feature,space:props.space}]);
  appendFileSync(f.path,Array.from({length:120},(_,i)=>message("Synthetic prior reply "+i)).join(""));
  const newChat=(h:ReturnType<typeof cxFor>)=>{
    f.props=props;
    try{return inertChat(Chat,props,h);}finally{f.props=null;}
  };
  const initial=cxFor(), original=newChat(initial);
  await original.readLatest(initial.cx,true,true);
  const source=original.sourceReceipt, owner=logOwner(original.t), previous=original.records;
  expect(previous.length).toBeGreaterThan(100);
  Object.assign(original,{presentationObserved:"chat",presentationActive:true,
    presentationState:()=>({supported:true,active:false,token:"terminal"})});
  original.syncPresentation(initial.cx);

  appendFileSync(f.path,message("Appended in Terminal"));
  f.benchmark=true;f.events=[];
  const target=cxFor(), resumed=newChat(target);
  expect(takeChatRead(resumed,[...source.slice(0,6),"different:inode",...source.slice(7)],owner)).toBeNull();
  const accept=resumed.acceptLog.bind(resumed);
  resumed.acceptLog=(...args:any[])=>{
    accept(...args);
    expect(resumed.conv.items.some((item:any)=>item.text==="Synthetic worker reply")).toBe(true);
    expect(resumed.decisionsReady()).toBe(false);
  };
  await resumed.readLatest(target.cx,true,true);
  expect(resumed.chatRead.phase).toBe("ready");
  expect(resumed.conv.items.at(-1).text).toBe("Appended in Terminal");
  expect(resumed.records[0]).toBe(previous[0]);
  expect(f.events[0].op).toBe("FIND");
  expect(f.events.find((entry:any)=>entry.op==="reconcile")?.trace?.parsedRecords).toBe(1);
  expect(f.events.some((entry:any)=>entry.op==="page")).toBe(false);
});

test("cold Assistant Chat limits its first page and keeps earlier and concurrent messages reachable",async()=>{
  const f=await setup();
  const props={terminal:"cold-assistant",role:"coordinator",space:"fixture-space"};
  f.want=props;
  f.terminal={address:props.terminal,state:"live",created_ms:200,pid:42,cwd:"/fixture",
    foreground:{pid:f.writer.pid,name:"codex",cwd:"/fixture"},status:{state:"idle",app:"codex"},
    labels:{"herdr.role":props.role,"herdr.coordinator.space":props.space}};
  const header=readFileSync(f.path,"utf8").split("\n")[0]+"\n";
  const replies=Array.from({length:2000},(_,i)=>message("Synthetic reply "+i+"\n\nChecked **a path**.\n\n"+("text "+i+" ").repeat(20)));
  writeFileSync(f.path,header+replies.join(""));
  const h=cxFor();
  f.props=props;
  const chat=inertChat(Chat,props,h);
  f.props=null;
  const added="Reply recorded while the first page was being verified";
  f.delayRead=async()=>{
    f.delayRead=null;
    appendFileSync(f.path,message(added));
  };
  const texts=()=>chat.conv.items.map((item:any)=>item.text.split("\n")[0]);
  await chat.readLatest(h.cx,true,true);
  expect(chat.chatRead.phase).toBe("ready");
  expect(chat.tailAhead).toBe(true);
  const first=texts();
  expect(first).toHaveLength(200);
  expect(first[0]).toBe("Synthetic reply 1800");
  expect(first.at(-1)).toBe("Synthetic reply 1999");
  expect(prepare(chat,h)?.length).toBeLessThan(700);

  await chat.readLatest(h.cx,false);
  expect(texts()).toEqual([...first,added]);
  const start=chat.start, spawned=h.spawned.length;
  chat.loadEarlier(h.cx);
  expect(h.spawned).toHaveLength(spawned+1);
  await h.spawned.at(-1)(h.cx);
  expect(chat.earlierError).toBeNull();
  expect(chat.start).toBeLessThan(start);
  const earlier=texts();
  expect(earlier[0]).toBe("Synthetic reply 0");
  expect(earlier.slice(-201)).toEqual([...first,added]);
});

// Opt-in measurement only. Copy this fixture into an exact accepted archive
// and run the same test there; the bridge handles the old wire as well.
if(process.env.SHEP_RECONCILE_BENCH==="1")test("matched recorded read and row-plan benchmark",async()=>{
  const n=20;
  for(const busy of [false,true])for(const retained of [200,1000,2100]){
    const f=await setup(),prefix=readFileSync(f.path,"utf8").split("\n")[0]+"\n";
    f.benchmark=true;f.delayMs=busy?12:0;f.events=[];
    const anchor=(i:number)=>"Synthetic anchor revision "+String(i).padStart(2,"0");
    writeFileSync(f.path,prefix+message(anchor(0))+Array.from({length:retained-1},(_,i)=>message("Synthetic reply "+i)).join(""));
    let warm=await open(record(1,f.path));
    // Keep the requested 200/1000/2100+ record range in both revisions.
    warm.chat.finding=true;warm.chat.findQuery=()=>"";warm.chat.keepHistory=true;
    const setupView=async(h:any)=>{
      const commit=h.chat.commitConversation.bind(h.chat),notify=h.cx.notify;let last=h.chat.history?.snapshot;
      h.chat.commitConversation=(...args:any[])=>{const result=commit(...args);f.events.push({op:"data",at:performance.now()});return result;};
      h.cx.notify=()=>{notify();const now=h.chat.history?.snapshot;if(now&&now!==last){last=now;f.events.push({op:"plan",at:performance.now()});}};
    };
    await setupView(warm);
    await warm.chat.readLatest(warm.cx,true);
    // Initial discovery resets view-local flags. Establish the retained
    // large-history scenario after that reset, before the first append.
    warm.chat.finding=true;warm.chat.findQuery=()=>"";warm.chat.keepHistory=true;
    prepare(warm.chat,warm);
    const step=async(h:any,op:string,manual:boolean,committed:number,expected:string,locate=false)=>{
      const read=f.reads,check=f.checks,get=f.lookups,find=f.finds,notify=h.notifications.count;
      const before=h.chat.history?.snapshot,oldConv=h.chat.conv,start=performance.now(),eventStart=f.events.length;
      await h.chat.readLatest(h.cx,locate||manual,manual);
      const data=performance.now(),after=prepare(h.chat,h),end=performance.now();
      const plan=h.chat.history?.snapshot,trace=f.events.slice(eventStart);
      const actual=h.chat.conv?.items.find((item:any)=>item.kind==="agent")?.text;
      const equalPlan=before===plan,changed=before&&plan&&before!==plan;
      let stable=0,refs=0,possible=0;
      if(changed)for(const old of before.rows){
        if(old.kind!=="agent")continue;
        const row=plan.index.get(old.id);
        if(row?.text!==old.text)continue;
        possible++;if(before.keys[before.positions.get(old.id)]===plan.keys[plan.positions.get(old.id)])stable++;
        if(row===old)refs++;
      }
      // Only numbers, operation labels and synthetic verification booleans.
      console.log("BENCH "+JSON.stringify({busy,retained,op,success:h.chat.chatRead.phase==="ready"&&actual===expected,
        records:h.chat.records.length,provider:committed,start,data,end,readMs:data-start,planMs:end-data,totalMs:end-start,
        reads:f.reads-read,checks:f.checks-check,get:f.lookups-get,find:f.finds-find,notify:h.notifications.count-notify,
        equalPlan,unchangedConv:oldConv===h.chat.conv,stable,refs,possible,trace}));
      if(op==="equal")expect(equalPlan).toBe(true);
      if(op!=="rewrite"&&!after)throw Error("No prepared row plan");
    };
    for(let i=1;i<=n;i++){
      await step(warm,"equal",false,performance.now(),anchor(i-1));
      appendFileSync(f.path,Array.from({length:busy?4:1},(_,j)=>message("Streamed "+i+"."+j)).join(""));
      await step(warm,"append",false,performance.now(),anchor(i-1));
      writeFileSync(f.path,readFileSync(f.path,"utf8").replace(anchor(i-1),anchor(i)));
      const committed=performance.now();
      await step(warm,"rewrite",true,committed,anchor(i));
      const cold=await open(record(1,f.path));await setupView(cold);
      await step(cold,"cold",false,committed,anchor(i),true);
      // Both versions start their next healthy append/equal sample from the
      // same exact cold snapshot, even when the baseline failed to reconcile.
      await warm.chat.close(warm.cx);
      warm=cold;warm.chat.finding=true;warm.chat.findQuery=()=>"";warm.chat.keepHistory=true;
      prepare(warm.chat,warm);
    }
    await warm.chat.close(warm.cx);await f.writer.dispose();rmSync(f.dir,{recursive:true,force:true});fixture=null;inner.chat=null;values.clear();
  }
},600000);

test("shifted exact records preserve the selected anchor; a different provider record at the same offset gets a new key",async()=>{
  const f=await setup(),prefix=readFileSync(f.path,"utf8").split("\n")[0]+"\n";
  const item=(id:string,text:string)=>JSON.stringify({type:"response_item",payload:{type:"message",id,role:"assistant",content:[{type:"output_text",text}]}})+"\n";
  writeFileSync(f.path,prefix+item("first","First reply")+item("second","Keep this selected reply"));
  const h=await open(record(1,f.path));await h.chat.readLatest(h.cx,true);h.visibleRows();
  const prior=h.chat.history.snapshot.rows.filter((r:any)=>r.kind==="agent")[1];
  h.chat.pinned=false;h.chat.anchor={id:prior.id,until:Date.now()+3000};
  h.chat.findSelected={id:prior.id,part:0,start:0,ordinal:0};
  writeFileSync(f.path,prefix+item("first","First reply now much longer")+item("second","Keep this selected reply"));
  await h.chat.readLatest(h.cx,true,true);
  expect(h.visibleRows()).toEqual(["First reply now much longer","Keep this selected reply"]);
  const plan=h.chat.history.snapshot,current=plan.rows.filter((r:any)=>r.kind==="agent")[1];
  expect(current.id).not.toBe(prior.id);expect(h.chat.findSelected.id).toBe(current.id);
  expect(h.chat.anchor.id).toBe(current.id);expect(h.chat.reanchor).toBe(true);expect(h.chat.pinned).toBe(false);
  const key=plan.keys[plan.positions.get(current.id)];
  writeFileSync(f.path,prefix+item("first","First reply now much longer")+item("other!","Keep this selected reply"));
  await h.chat.readLatest(h.cx,true,true);
  expect(h.chat.findSelected).toBeNull();expect(h.visibleRows()).toEqual(["First reply now much longer","Keep this selected reply"]);
  const next=h.chat.history.snapshot;
  expect(next.index.get(current.id)).not.toBe(current);expect(next.keys[next.positions.get(current.id)]).not.toBe(key);
});

test("a new physical Codex generation retires old authority until the retained lineage is verified",async()=>{
  const f=await setup(),sid="00000000-0000-0000-0000-000000000001",gen="00000000-0000-0000-0000-000000000002";
  const line=(ordinal:number,type:string,payload:any)=>JSON.stringify({ordinal,type,payload})+"\n";
  const meta=(ordinal:number,base?:any)=>line(ordinal,"session_meta",{source:"cli",id:sid,history_mode:"paginated",...(base?{history_base:base}:{})});
  const msg=(ordinal:number,text:string)=>line(ordinal,"response_item",{type:"message",role:"assistant",content:[{type:"output_text",text}]});
  const prefix=meta(0)+msg(1,"Verified retained prefix");
  writeFileSync(f.path,prefix+msg(2,"Discarded reply"));
  const h=await open(record(1,f.path));await h.chat.readLatest(h.cx,true);
  expect(h.visibleRows()).toEqual(["Verified retained prefix","Discarded reply"]);
  const old=h.chat.history.snapshot,first=old.rows.find((r:any)=>r.kind==="agent"),draft={text:"Same thread draft"};
  h.chat.draft=draft;h.chat.pinned=false;
  const next=f.path.replace(".jsonl","_"+gen+".jsonl");
  const cut={thread_id:sid,end_byte_offset:Buffer.byteLength(prefix),end_ordinal_exclusive:2};
  writeFileSync(next,meta(2,{...cut,end_byte_offset:7})+msg(3,"Latest generation"));
  await f.writer.select(next);f.paths=[f.path,next];f.path=next;
  await h.chat.readLatest(h.cx,true,true);
  expect(h.chat.chatRead.phase).not.toBe("ready");expect(h.chat.decisionsReady()).toBe(false);
  expect(h.chat.historyCurrent(old)).toBe(false);expect(h.chat.prepareHistory(t,h.cx)).toBe(old);
  h.drain();expect(h.chat.history.snapshot).toBe(old); // no stale plan for the new generation
  writeFileSync(next,meta(2,cut)+msg(3,"Latest generation"));
  await h.chat.readLatest(h.cx,true,true);
  expect(h.chat.chatRead.phase).toBe("ready");expect(h.visibleRows()).toEqual(["Verified retained prefix","Latest generation"]);
  expect(h.chat.sourceReceipt[4]).toBe(sid);expect(h.chat.path).toBe(next);
  expect(h.chat.history.snapshot.index.get(first.id)).toBe(first);
  expect(h.chat.draft).toBe(draft);expect(h.chat.pinned).toBe(false);
});

test("space round trip retains the real Chat and prepared transcript without another read",async()=>{
  const f=await setup(),want=record(1,f.path,true),h=await open(want);
  await h.chat.follow(h.cx);
  expect(h.visibleRows()).toEqual(["Synthetic worker reply"]);
  const entity=h.body.entity,history=h.chat.history,snapshot=history.snapshot,reads=f.reads;
  h.chat.pinned=false;h.chat.anchor={key:"synthetic-anchor"};
  f.spaces[0].active=false;f.spaces.push({id:"other-space",machine:null,active:true,tabs:[]});
  await h.body.swap(null,h.cx);
  expect(h.chat.taskPanelHidden).toBe(true);
  expect(h.chat.presentationAbsent()).toBe(true);
  expect(h.chat.historyVisible(snapshot)).toBe(false);
  expect(h.chat.taskSelectionCurrent()).toBe(false);
  expect(h.chat.decisionsReady()).toBe(false);
  // Late composer events cannot read/clear the inactive draft or send/start.
  const box=h.chat.box;
  h.chat.box={value(){throw Error("Inactive draft was accessed");}};
  expect(()=>h.chat.send(h.cx)).not.toThrow();
  expect(()=>h.chat.deliver({text:"/status"},h.cx)).not.toThrow();
  expect(()=>h.chat.startAgent({text:"new work"},h.cx)).not.toThrow();
  expect(()=>h.chat.toTerminal()).not.toThrow();
  h.chat.box=box;
  f.spaces[0].active=true;f.spaces[1].active=false;
  await h.body.swap(want,{...h.cx,new(){throw Error("Unexpected fresh Chat");}});
  expect(h.body.renderBody(h.cx).kids[0]).toBe(entity);
  expect(inner.chat).toBe(h.chat);expect(h.chat.history).toBe(history);
  expect(h.chat.history.snapshot).toBe(snapshot);expect(h.chat.pinned).toBe(false);
  expect(h.chat.anchor).toEqual({key:"synthetic-anchor"});
  expect(h.visibleRows()).toEqual(["Synthetic worker reply"]);
  expect(f.reads).toBe(reads);
  await h.body.close(h.cx);
});


test('a failed refresh keeps verified Worker Chat readable and revokes decisions until equal recovery',async()=>{
 const f=await setup(),h=await open(record(1,f.path));
 await h.chat.readLatest(h.cx,true);
 expect(h.visibleRows()).toEqual(['Synthetic worker reply']);
 const entity=h.body.entity,conv=h.chat.conv,lane=h.chat.chatRead,oldAuthority=lane.authority();
 const draft={text:'Keep my unsent message'};Object.assign(h.chat,{draft,pinned:false,scrollTop:42});
 f.actions=[];f.readFail=true;
 await h.chat.readLatest(h.cx,false);
 expect(lane.phase).toBe('stale');expect(lane.permits(oldAuthority)).toBe(false);expect(h.chat.decisionsReady()).toBe(false);
 h.chat.render(h.cx);h.drain();
 expect(activeTaskThread()?.mode).toBe('chat');expect(activeTaskThread()?.chatError).toBeUndefined();
 expect(h.body.entity).toBe(entity);expect(h.chat.conv).toBe(conv);expect(h.chat.draft).toBe(draft);expect(h.chat.scrollTop).toBe(42);
 expect(h.visibleRows()).toEqual(['Synthetic worker reply']);expect(words(h.chat.refreshBar(t))).toContain('decisions unavailable');
 const errors=values.get('workspace.view-diagnostics').filter((r:any)=>r.kind==='chat-read'&&r.outcome==='error');
 expect(errors.at(-1).terminal).toBe(f.want.terminal);expect(errors.at(-1).error).toContain('Cannot read the recorded conversation');
 expect(f.actions.some((a:any)=>a[0]==='layout.select')).toBe(false);
 f.readFail=false;await h.chat.readLatest(h.cx,true,true);h.chat.render(h.cx);h.drain();
 expect(lane.phase).toBe('ready');expect(lane.permits(oldAuthority)).toBe(false);expect(h.chat.decisionsReady()).toBe(true);
 expect(h.visibleRows()).toEqual(['Synthetic worker reply']);expect(h.body.entity).toBe(entity);
});


test('the exact receipt helper failure reason reaches the refresh notice and bounded diagnostics',async()=>{
 const f=await setup(),h=await open(record(1,f.path));await h.chat.readLatest(h.cx,true);h.visibleRows();
 f.readerDiagnostic='ValueError: retained range budget';await h.chat.readLatest(h.cx,false);h.chat.render(h.cx);h.drain();
 expect(h.chat.chatRead.error).toContain('retained range budget');expect(activeTaskThread()?.mode).toBe('chat');
 expect(values.get('workspace.view-diagnostics').filter((r:any)=>r.kind==='chat-read').at(-1).error).toContain('retained range budget');
});
