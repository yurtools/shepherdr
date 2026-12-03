// Run in its own preloaded Bun process. The actual PanelHost creates a Chat
// with its actual init, but only the transcript/controller work is driven.
// No live host, task helper, provider, permission, or agent action.
import { afterEach, expect, mock, test } from "bun:test";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeHerdr } from "../../service/fake-herdr";
import { element, fakeGpuiBase, fakeGpuiKit, handler } from "../../service/fake-gpui";
import { FIND, LOG } from "../../core/chat-log.js";
import { bindChatMount, layoutMount } from "../../mods/chat/presentation.js";

const t = { foreground: "#fff", background: "#111", dim: "#aaa", muted: "#aaa", border: "#444", surface: "#222", hover: "#333" };
const tree = () => JSON.parse(readFileSync(new URL("../../layouts/shepherdr.json", import.meta.url), "utf8"));
const node = (n: any, key: string): any => n.id === key ? n : n.children?.map((c: any) => node(c, key)).find(Boolean);
const message = (text: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } }) + "\n";
const record = (id: number, path: string, historical = false) => ({
  terminal: "worker-" + id, task: "FIX-" + id, title: "Fixture task", key: { machine: null, slug: "fixture", folder: "/fixture", id },
  space: "fixture-space", feature: "fixture-feature", session: "synthetic-session-" + id,
  historical, log: path ? { path, kind: "codex" } : null, mode: "chat", open: true, at: id,
});
const freshTerminal = (want: any) => ({ address: want.terminal, state: "live", keep: false, cwd: "/fixture", foreground: { pid: process.pid, name: "codex", cwd: "/fixture", argv: ["codex"] },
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
      expect(args.slice(2)).toEqual(["chat", "codex", String(process.pid), "receipt"]); fixture.finds++;
      if(fixture.findFail)return empty;
      const r=Bun.spawnSync(["sh",...args],{env:{PATH:process.env.PATH!,HOME:fixture.dir}});
      return {code:r.exitCode,stdout:r.stdout.toString()};
    }
    if (args[1] === LOG) {
      expect(args[3]).toBe("receipt");
      expect(fixture.paths ?? [fixture.path]).toContain(args[4]);
      const check=JSON.parse(args[5]).op==="check";
      if(check)fixture.checks++;else fixture.reads++;
      const r = Bun.spawnSync(["sh", ...args],{env:{PATH:process.env.PATH!,HOME:fixture.dir}});
      const result = fixture.readFail ? empty : fixture.readMalformed ? { code: 0, stdout: "malformed LOG response" } : { code: r.exitCode, stdout: r.stdout.toString() };
      if (fixture.delayRead&&!check) await fixture.delayRead();
      return result;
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
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "task-chat-load-")), root=join(dir,"account","sessions"), sid="00000000-0000-0000-0000-000000000001";
  mkdirSync(root,{recursive:true});
  const path=join(root,"rollout-2026-01-01-"+sid+".jsonl");
  writeFileSync(path,JSON.stringify({type:"session_meta",payload:{source:"cli",id:sid,history_mode:"legacy"}})+"\n"+message("Synthetic worker reply"));
  const fd=openSync(path,"a");
  const layout = tree();
  node(layout, "panel-body").active = "tasks"; node(layout, "tasks").active = "tasks-thread";
  node(layout, "tasks-thread-body").active = "tasks-thread-chat"; node(layout, "panel").hidden = false;
  values.clear(); values.set("chat.threads.v", 1); values.set("addons", {});
  fixture = { dir, path, fd, tree: layout, terminal: null, reads: 0, checks:0, finds: 0, lookups: 0,
    spaces: [{ id: "fixture-space", machine: null, active: true, tabs: [{ id: "feature-tab", active: true, zoomed: false, panes: 1 }] }],
    panes: [{ pane: "feature-pane", tab: "feature-tab", mod: "chat", terminal: null, zoomed: false, focused: true }] };
  return fixture;
}
afterEach(() => { if (fixture) {closeSync(fixture.fd);rmSync(fixture.dir, { recursive: true, force: true });} fixture = null; inner.chat = null; values.clear(); });

test("live-to-ended task keeps its exact saved transcript after a failed live locate", async () => {
  const f = setup(), { chat, cx, visibleRows } = await open(record(1, f.path));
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

test("the visible unfocused nested Chat reads, publishes and refreshes only its worker while Feature Chat has rows", async () => {
  const f = setup();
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
  const f = setup();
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
  const f = setup(), { chat, cx, visibleRows, spawned } = await open(record(1, f.path));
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
  const f = setup();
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
  const f = setup(), { chat, cx, visibleRows } = await open(record(1, f.path));
  f.findFail = true; await chat.readLatest(cx, true);
  f.terminal = { ...freshTerminal(f.want), labels: { "herdr.task": "different#1", "herdr.role": "worker" } };
  // No FIND is allowed for the other agent.
  f.findFail = false; await chat.follow(cx);
  expect(chat.historical).toBe(true); expect(chat.decisionsReady()).toBe(false);
  expect(f.finds).toBe(1); expect(f.reads).toBe(1);
  expect(visibleRows()).toEqual(["Synthetic worker reply"]);
});

test("a delayed retired nested reader cannot publish into a different task body or act through its old Refresh", async () => {
  const f = setup(), first = await open(record(1, f.path, true));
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
    const f=setup(), h=await open(record(1,f.path));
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
