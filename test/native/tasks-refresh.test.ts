// Real Tasks controller and description builder, inert host, deterministic
// schedule from SHEP-107. Can be copied to the accepted base for a before run.
// No Herdr process, task/helper command, native window or real task data.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { taskProjection } from "../fixtures/task-projection";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiBase, fakeGpuiKit, built, byId, handler } from "../../service/fake-gpui";
import { createHash } from "node:crypto";

class Clock {
  t = 0; jobs: any[] = []; errors: any[] = []; pendingFrame = false;
  notifications = 0; frames = 0; intervals: { ms: number, fn: Function }[] = [];
  suspended = false; onframe = () => {};
  constructor(public delay: number) {}
  after(ms: number, fn: Function) { const job = { at: this.t + ms, fn }; this.jobs.push(job); return { cancel: () => { job.fn = () => {}; } }; }
  read(ms: number, value: any) { return new Promise((res, rej) => this.after(ms, () => value instanceof Error ? rej(value) : res(value))); }
  notify() {
    this.notifications++;
    if (!this.pendingFrame) {
      this.pendingFrame = true;
      this.after(this.delay, () => { this.pendingFrame = false; this.frames++; this.onframe(); });
    }
  }
  cx: any = {
    notify: () => this.notify(), stop_propagation() {},
    focus_handle: () => ({ focuses: 0, focus() { this.focuses++; } }),
    spawn: (f: Function) => this.suspended ? undefined : Promise.resolve(f(this.cx)).catch(e => this.errors.push(e)),
    sleep: (ms: number) => this.read(ms, undefined),
    timer: { after: (ms: number, fn: Function) => this.after(ms, () => fn(this.cx)),
      every: (ms: number, fn: Function) => { this.intervals.push({ ms, fn }); } },
  };
  async flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
  async run(to: number) {
    let steps = 0;
    for (;;) {
      await this.flush();
      this.jobs.sort((a, b) => a.at - b.at);
      const job = this.jobs[0];
      if (!job || job.at > to) break;
      if (++steps > 10000) throw new Error("fixture runaway");
      this.jobs.shift(); this.t = job.at; job.fn();
    }
    this.t = to; await this.flush();
    if (this.errors.length) throw this.errors[0];
  }
}

const wall = 1780000000000, oldNow = Date.now;
const t = new Proxy({}, { get: (_, key) => String(key) });
const rootLayout = { id: "root", children: [{ id: "tasks-thread" }] };
let machineReads = 0;
let c: Clock, wait: number, ms: any[], spaces: any[], terms: any[], shown: any[], props: any, shared: Map<string, any>, saved: Map<string, string>;
let files: Map<string, any[]>, stores: Map<string, any[]>, links: Map<string, string>, failures: Map<string, any>;
let reads: any[], detailReads: any[], overlays: any[], notices: any[], commands: any[], closed: any[], prepares: number, rows: number, draws: number;
let nextWatch: ((v: any) => void) | null, watches: number;

const task = (id = 1, state = "ready", extra = {}) => ({ id, title: `Fixture task ${id}`, state, created: wall - 600000, space: "owner", ...extra });
const list = (tasks = [task()], slug = "fixture", folder = "/synthetic") => ({ folder, name: "Synthetic", slug, prefix: "FIX", tasks });
const put = (rows: any[], machine = "", slug = "fixture", folder = "/synthetic") => files.set(machine, [[slug + ".json", list(rows, slug, folder)]]);
const result = (machine: string, legacy: boolean) => {
  const failure = failures.get(machine);
  const f = files.get(machine) ?? [];
  const stdout = legacy ? f.map(([name, data]) => name + "\n" + JSON.stringify(data) + "\n@@herdr-task-list@@\n").join("")
    : JSON.stringify({ version: 1, store: stores.get(machine) ?? ["/fixture/tasks", "1", "2"], complete: true, files: f });
  if (failure instanceof Error) return failure;
  if (failure === "partial") return { code: 0, stdout: JSON.stringify({ version: 1, store: stores.get(machine) ?? ["/fixture/tasks", "1", "2"], complete: false, files: f }), stderr: "" };
  if (failure === "malformed") return { code: 0, stdout: stdout.slice(0, -5), stderr: "" };
  if (failure === "nonzero") return { code: 1, stdout, stderr: "fixture error" };
  return { code: 0, stdout, stderr: "" };
};

mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({
  home: () => "/fixture", appHome: () => "/fixture/app", theme: () => t, props: () => props,
  shared: (k: string) => shared.get(k), setShared: (k: string, v: any) => { shared.set(k, v); },
  layout: () => rootLayout, machines: () => { machineReads++; return ms; }, spaces: () => spaces, agents: () => shown, terminals: () => terms, panes: () => [],
  nextCommand: () => new Promise(() => {}),
  watchFolder: () => { watches++; const p: any = new Promise(r => { nextWatch = r; }); p.cancel = () => nextWatch?.([]); return p; },
  readTextFile: async (path: string) => {
    const hit = files.get("")?.find(([name]) => path.endsWith("/" + name));
    return hit ? JSON.stringify(hit[1]) : null;
  },
  exec: async (bin: string, args: string[], opts: any) => {
    // Only the actual inspected read-only commands are accepted. Schedule
    // dispatch is recorded as a synthetic receipt, never a subprocess.
    if (bin === "sh" && args[4] === "task-close") {
      const machine = opts?.on ?? "", query = JSON.parse(args[6]);
      detailReads.push({ machine, mode: args[4], slug: args[5], query });
      const f = files.get(machine) ?? [], selected = f.find(([name]) => name === args[5] + ".json");
      const collision = f.filter(([, d]) => Array.isArray(d?.tasks) && d.folder === query.folder).length !== 1;
      const list = selected?.[1], task = list?.tasks.find((t: any) => t.id === query.id);
      const copy = task && { ...task }, prompt = copy?.prompt;
      if (typeof prompt === "string") delete copy.prompt;
      const projected = list && { slug: args[5], folder: list.folder, prefix: list.prefix, project_id: list.project_id,
        kind: list.kind, config: list.config, promptDigest: typeof prompt === "string" ? createHash("sha256").update(prompt).digest("hex") : null,
        tasks: copy ? [copy] : [] };
      const error = failures.get(machine) || collision || list?.folder !== query.folder;
      return c.read(wait, { code: 0, stdout: JSON.stringify({ version: 1, store: stores.get(machine) ?? ["/fixture/tasks", "1", "2"],
        folder: null, complete: !error, files: error ? null : [[args[5] + ".json", projected]], error: error ? "An index contains invalid data." : null }), stderr: "" });
    }
    if (bin === "sh" && args[2] === "task-list") {
      const rows = (files.get(opts?.on ?? "") ?? []).filter(([name, d]) => Array.isArray(d?.tasks)).map(([name,d]) => ({...d,slug:name.slice(0,-5)}));
      return c.read(wait,{code:0,stdout:JSON.stringify(taskProjection(rows,args[4],args[5],JSON.parse(args[6]))),stderr:""});
    }
    if (bin === "sh" && args[0] === "-c" && args[1].includes("SHEP_TASKS") && /@@herdr-task-list@@|exec python3 -c/.test(args[1])) {
      const machine = opts?.on ?? "";
      reads.push({ at: c.t, machine });
      return c.read(wait, result(machine, args[1].includes("@@herdr-task-list@@")));
    }
    if (bin === "/fixture/app/mods/tasks/bin/herdr-task") {
      commands.push({ bin, args }); return { code: 0, stdout: "{}", stderr: "" };
    }
    throw new Error("Unexpected fixture exec: " + bin);
  },
  hc: async (args: string[]) => {
    if (args.join(" ") === "machine ls --json") return { code: 0, stdout: JSON.stringify({ machines: ms.filter(m => m.name).map(m => ({ name: m.name, id: links.get(m.name), state: m.layout !== "unavailable" ? "connected" : "disconnected", session: "fixture" })) }) };
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify(terms.find(k => k.address === args[1]) ?? {}) };
    throw new Error("Unexpected fixture hc: " + args[0]);
  },
  run: (cmd: string, data: any) => commands.push({ cmd, data }),
  openOverlay: (p: any) => overlays.push(p), closeOverlay: (id: any) => closed.push(id), notify: (n: any) => notices.push(n),
}));
const taskModule = await import("../../mods/tasks/main.js");
const Tasks = taskModule.default, TASK_PAGE_ITEMS = taskModule.TASK_PAGE_ITEMS ?? 40;
const { default: TasksMenu } = await import("../../mods/tasks-menu/main.js");
const baseline = typeof (Tasks.prototype as any).source !== "function";
const requests = await import("../../mods/tasks/native-requests.js").catch(()=>null);

beforeEach(() => {
  c = new Clock(16); wait = 30; ms = [{ name: null, layout: "ready" }];
  spaces = [{ id: "owner", folder: "/synthetic", name: "Synthetic", active: true, machine: null }];
  terms = []; shown = []; props = null; shared = new Map(); saved = new Map();
  files = new Map(); stores = new Map(); links = new Map(); failures = new Map();
  reads = []; detailReads = []; overlays = []; commands = []; notices = []; closed = [];
  prepares = rows = draws = watches = machineReads = 0; nextWatch = null;
  Date.now = () => wall + c.t;
  globalThis.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) } as Storage;
});
afterEach(() => { Date.now = oldNow; built.length = 0; });

const words = (e: any): string => typeof e === "string" || typeof e === "number" ? String(e) : (e?.kids ?? []).map(words).join(" ");
const render = (p: any) => { built.length = 0; draws++; return p.render(c.cx); };
const click = (id: string, kind = "on_click") => handler(byId(id), kind)!({}, c.cx);
const stateOf = (p: any, machine = null) => p.lists.find((l: any) => (l.machine ?? null) === machine)?.tasks[0]?.state ?? "empty";
const errorOf = (p: any, machine = "") => baseline ? p.error : p.sources.get(machine)?.lane.error;
const load = (p: any, machine = null, manual = false) => p.load(c.cx, machine, manual);

function panel({ watch = false } = {}) {
  const p: any = Object.create(Tasks.prototype);
  // Preserve actual init timer registration, but only the audit's injected
  // read schedule drives the replay. Separate test drives the actual watch.
  if (!watch) p.watch = () => {};
  c.suspended = true; p.init({}, c.cx); c.suspended = false;
  const query = { text: "", focuses: 0, value() { return this.text; }, set_value(v: string) { this.text = v; }, focus() { this.focuses++; } };
  p.query = query; p.width = 760;
  const merge = p.merge.bind(p); p.merge = (...args: any[]) => { prepares++; return merge(...args); };
  const row = p.row.bind(p); p.row = (...args: any[]) => { rows++; return row(...args); };
  c.onframe = () => { render(p); };
  return p;
}
async function once(p: any, machine: string | null = null) { void load(p, machine); await c.run(c.t + wait + c.delay + 5); }
const stats = () => ({ reads: reads.length, prepares, notifications: c.notifications, proxyFrames: c.frames, draws, rowBuilds: rows });

for (const lag of [false, true]) test(`audit schedule: ${lag ? "delayed" : "idle"} (same 10s Ready overlap)`, async () => {
  c = new Clock(lag ? 250 : 16); wait = lag ? 750 : 30;
  const p = panel(), timeline: any[] = [];
  put([task(1, "running")]);
  c.onframe = () => { render(p); timeline.push([c.t, stateOf(p), !!errorOf(p)]); };
  c.after(0, () => load(p)); c.after(1000, () => load(p)); c.after(2000, () => load(p));
  c.after(3000, () => load(p)); c.after(3010, () => { put([task(1, "ready")]); load(p); load(p); });
  c.after(6000, () => { failures.set("", Error("synthetic read failure")); load(p); });
  c.after(7500, () => { failures.clear(); load(p); });
  c.after(9000, () => { failures.set("", "nonzero"); put([task(1, "done")]); load(p); });
  await c.run(10000);
  const readyLatencyMs = timeline.find(x => x[1] === "ready")[0] - 3010;
  const retainedOnError = timeline.some(x => x[1] === "ready" && x[2]);
  const nonzeroExitAccepted = stateOf(p) === "done";
  console.log(JSON.stringify({ case: "audit", mode: lag ? "delayed" : "idle", durationMs: 10000, ...stats(), readyLatencyMs, retainedOnError, nonzeroExitAccepted, timeline }));
  expect(reads).toHaveLength(8); expect(readyLatencyMs).toBe(lag ? 1740 : 66);
  expect(retainedOnError).toBe(true); expect(nonzeroExitAccepted).toBe(false);
  expect(prepares).toBe(2); expect(c.notifications).toBe(5); expect(c.frames).toBe(5);
  expect(c.intervals.map(x => x.ms)).toEqual([10000, 10000, 60000]);
});

for (const lag of [false, true]) test(`100 identical healthy reads on 120 rows: ${lag ? "delayed" : "idle"}`, async () => {
  c = new Clock(lag ? 250 : 16); wait = lag ? 750 : 30;
  const p = panel(); put(Array.from({ length: 120 }, (_, i) => task(i + 1, "todo")));
  await once(p); const firstRows = rows, originalList = p.lists[0], originalTask = originalList.tasks[0];
  expect(firstRows).toBe(TASK_PAGE_ITEMS - 1);
  const originalArchiveIndex = p.archiveIndex;
  reads.length = 0; prepares = rows = draws = c.notifications = c.frames = 0;
  const start = c.t;
  for (let i = 0; i < 100; i++) c.after(i * 1000, () => load(p));
  await c.run(start + 101000);
  console.log(JSON.stringify({ case: "100 equal", mode: lag ? "delayed" : "idle", rows: 120, durationMs: c.t - start, ...stats(),
    sameList: p.lists[0] === originalList, sameTask: p.lists[0].tasks[0] === originalTask, intervals: c.intervals.map(x => x.ms) }));
  expect(reads).toHaveLength(100); expect(prepares).toBe(0); expect(c.notifications).toBe(0); expect(c.frames).toBe(0);
  expect(rows).toBe(0); expect(p.lists[0]).toBe(originalList); expect(p.lists[0].tasks[0]).toBe(originalTask); expect(p.archiveIndex).toBe(originalArchiveIndex);
});

test.skipIf(baseline)("manual burst, watchdog registration, equal recovery, real focus/search/filter/pin state", async () => {
  const p = panel(); put([task(1, "todo"), task(2, "ready")]); await once(p);
  expect(c.intervals.map(x => x.ms)).toEqual([10000, 10000, 60000]);
  p.setFilters(["todo", "ready"]); p.here = true; p.query.set_value("Fixture");
  shared.set("tasks.pinned", [":/synthetic#1"]); shared.set("tasks.group", "status");
  const thread = { key: { machine: null, folder: "/synthetic", slug: "fixture", id: 2 }, task: "FIX-2", space: "owner", open: true, mode: "chat" };
  const bySpace = { '[null,"owner"]': thread };
  shared.set("tasks.thread", thread); shared.set("tasks.thread.bySpace", bySpace);
  p.searching = true;
  const query = p.query, focus = p.listFocus, shut = p.shutKeys;
  render(p); const refresh = handler(byId("task-refresh"), "on_click");
  expect(byId("task-refresh").calls).toContainEqual(["accessibility_label", ["Refresh tasks"]]);
  expect(byId("task-refresh").calls).toContainEqual(["tooltip", ["Refresh tasks"]]);
  expect(byId("task-refresh").kids.map((el: any) => el.kind)).toEqual(["svg"]);
  expect(byId("task-list").calls).toContainEqual(["track_focus", [focus]]);
  reads.length = 0; prepares = 0;
  // Request during an automatic read; only one trailing manual read.
  void load(p); for (let i = 0; i < 15; i++) refresh!({}, c.cx);
  await c.run(c.t + 35);
  expect(reads).toHaveLength(2); expect(p.sources.get("").lane.manual).toBe(true);
  await c.run(c.t + 90);
  expect(reads).toHaveLength(2); expect(prepares).toBe(0); expect(p.sources.get("").lane.phase).toBe("ready");
  render(p); expect(handler(byId("task-refresh"), "on_click")).toBe(refresh);
  expect(p.query).toBe(query); expect(query.value()).toBe("Fixture"); expect(p.listFocus).toBe(focus); expect(p.shutKeys).toBe(shut);
  expect(p.filters).toEqual(["ready", "todo"]); expect(p.here).toBe(true); expect(p.searching).toBe(true);
  expect(shared.get("tasks.pinned")).toEqual([":/synthetic#1"]); expect(shared.get("tasks.group")).toBe("status");
  expect(shared.get("tasks.thread")).toBe(thread); expect(shared.get("tasks.thread.bySpace")).toBe(bySpace);
  expect(query.focuses).toBe(0); expect(focus.focuses).toBe(0);
  expect(byId("task-list").calls).toContainEqual(["track_focus", [focus]]);
  expect(commands).toEqual([]);
});

test.skipIf(baseline)("watch and 10s fallback use the real load path, no added timer", async () => {
  const p = panel(); put([task(1, "todo")]); await once(p);
  // Start the actual watch with inert watchFolder; no command loop or scheduler.
  Tasks.prototype.watch.call(p, c.cx); await c.flush();
  expect(watches).toBe(1);
  put([task(1, "ready")]); nextWatch!(false); await c.run(c.t + 100);
  expect(stateOf(p)).toBe("ready"); expect(reads).toHaveLength(2);
  expect(watches).toBe(2);
  // Independent registered local fallback callback, with a missed watch.
  put([task(1, "done")]); c.intervals[1].fn(c.cx); await c.run(c.t + 100);
  expect(stateOf(p)).toBe("done"); expect(reads).toHaveLength(3);
  expect(c.intervals.map(x => x.ms)).toEqual([10000, 10000, 60000]); p.close();
});

test.skipIf(baseline)("nonzero, malformed, partial, repeated error, equal recovery and real empty preserve exactly the right data", async () => {
  const p = panel();
  failures.set("", "nonzero"); put([task()]); await once(p);
  expect(p.sources.get("").lane.phase).toBe("error");
  expect(words(render(p))).not.toContain("Nothing");
  failures.clear(); await once(p);
  const good = p.lists[0], token = p.authority(good);
  for (const problem of ["nonzero", "malformed", "partial"]) {
    failures.set("", problem); await once(p);
    expect(p.lists[0]).toBe(good); expect(p.sources.get("").lane.phase).toBe("stale");
    const text = words(render(p)); expect(text).toContain("Last verified"); expect(text).toContain("Fixture task 1");
    expect(byId("accept-:/synthetic:FIX-1")).toBeUndefined();
    expect(p.permits(token)).toBe(false);
    const n = c.notifications; await once(p); expect(c.notifications).toBe(n);
    failures.clear(); const prep = prepares; await once(p);
    expect(p.lists[0]).toBe(good); expect(prepares).toBe(prep);
    expect(p.sources.get("").lane.phase).toBe("ready"); expect(p.permits(token)).toBe(false);
  }
  files.set("", []); await once(p);
  expect(p.lists).toEqual([]); expect(p.sources.get("").lane.phase).toBe("ready");
  expect(words(render(p))).toContain("No tasks");
});

test.skipIf(baseline)("each machine is isolated; disconnection, identity change and late scope removal cannot republish", async () => {
  const p = panel(); ms.push({ name: "peer", layout: "ready" }); links.set("peer", "core-a");
  put([task(1, "ready")]); put([task(1, "todo", { title: "Peer task" })], "peer");
  await once(p); await once(p, "peer");
  const local = p.lists.find((l: any) => l.machine == null), peer = p.lists.find((l: any) => l.machine === "peer");
  const token = p.authority(peer);
  failures.set("peer", "partial"); await once(p, "peer");
  expect(p.lists.find((l: any) => l.machine == null)).toBe(local);
  expect(p.lists.find((l: any) => l.machine === "peer")).toBe(peer);
  expect(p.sources.get("").lane.phase).toBe("ready"); expect(p.sources.get("peer").lane.phase).toBe("stale");
  expect(words(render(p))).toContain("peer: Last verified data"); expect(p.permits(token)).toBe(false);
  ms[1].layout = "unavailable"; p.loadRemote(c.cx);
  expect(p.lists.includes(peer)).toBe(true); expect(p.authority(peer)).toBeNull();
  ms[1].layout = "ready"; failures.clear(); await once(p, "peer");
  expect(p.lists.includes(peer)).toBe(true); expect(p.permits(token)).toBe(false);
  // A new core with the same link name, then a partial read: no old peer rows.
  links.set("peer", "core-b"); failures.set("peer", "partial"); await once(p, "peer");
  expect(p.lists).toEqual([local]); expect(p.sources.get("peer").lane.phase).toBe("error");
  failures.clear(); await once(p, "peer");
  const previous = p.sources.get("peer");
  wait = 750; void load(p, "peer"); await c.flush();
  ms.pop(); p.loadRemote(c.cx); expect(previous.lane.disposed).toBe(true);
  ms.push({ name: "peer", layout: "ready" }); links.set("peer", "core-c");
  put([task(1, "done", { title: "New peer" })], "peer"); wait = 30; p.loadRemote(c.cx);
  await c.run(c.t + 1000);
  expect(p.sources.get("peer")).not.toBe(previous);
  expect(p.lists.find((l: any) => l.machine === "peer").tasks[0].title).toBe("New peer");
  // This space's Refresh only reads its machine, no cross-machine action.
  ms[1].layout = "ready"; spaces[0].active = false;
  spaces.push({ id: "peer/owner", machine: "peer", folder: "/synthetic", active: true });
  p.here = true; reads.length = 0; p.refresh(c.cx); await c.run(c.t + 150);
  expect(reads.map(x => x.machine)).toEqual(["peer"]);
});

test.skipIf(baseline)("Ready, progress, accepted helper foreground classifier and inbox still update with unchanged list polls", async () => {
  const p = panel();
  const owner = { address: "t1", state: "live", status: "idle", foreground: { name: "claude" }, created_ms: wall - 500000,
    status_ms: wall - 120000, pid: 10, labels: { "herdr.task": "fixture#1", "herdr.role": "worker" } };
  const helper = { address: "t2", parent: "t1", state: "live", status: "working", foreground: { name: "codex", argv: ["codex"] },
    created_ms: wall - 400000, status_ms: wall - 200000, pid: 20, labels: { "herdr.task": "fixture#1", "herdr.role": "reviewer" } };
  terms = [owner, helper]; shown = terms.map(k => ({ ...k, focused: k.address === "t1" }));
  put([task(1, "running", { started: wall - 500000, progress: { text: "Checking work", done: 20 } })]); await once(p);
  expect(p.place(p.lists[0], p.lists[0].tasks[0]).section).toBe("working");
  expect(words(render(p))).toContain("Checking work");
  put([task(1, "running", { started: wall - 500000, progress: { text: "New progress", done: 60 } })]); await once(p);
  expect(words(render(p))).toContain("New progress");
  // Host's independent live invalidation is not a Task list refresh.
  terms[1] = { ...helper, foreground: { name: "bash", argv: ["bash", "-i"] } };
  c.notify(); await c.run(c.t + 20);
  expect(p.place(p.lists[0], p.lists[0].tasks[0]).section).toBe("needs");
  shared.set("inbox.tasks", [{ kind: "check", ref: "OTHER-1", title: "New inbox item", folder: "/elsewhere" }]);
  c.notify(); await c.run(c.t + 20); expect(words(render(p))).toContain("New inbox item");
  put([task(1, "ready", { ready_at: wall + c.t })]); await once(p);
  expect(p.place(p.lists[0], p.lists[0].tasks[0]).section).toBe("ready");
  expect(words(render(p))).toContain("Review");
});

test.skipIf(baseline)("retained Review, row-menu lease, stale pin timer and actual dispatch validation (inert commands)", async () => {
  const p = panel();
  put([task(1, "ready"), task(2, "scheduled", { scheduled_for: wall + 3600000 })]); await once(p);
  render(p); const review = handler(byId("accept-:/synthetic:FIX-1"), "on_click")!;
  const right = handler(byId("task-:/synthetic#2"), "on_mouse_down")!;
  right({}, c.cx); props = { ...overlays.at(-1).props, overlay: "row" };
  const menu = new TasksMenu(); menu.init(props, c.cx);
  expect(shared.get("tasks.rowAuthority")).not.toBeNull();
  // A retained host description still has its old click callback. Failing a
  // read then equal recovery invalidates that exact action permanently.
  failures.set("", "partial"); await once(p);
  menu.render(c.cx); expect(handler(byId("tm-start-now:0"), "on_click")).toBeUndefined();
  review({}, c.cx); menu.choose(4); await c.run(c.t + 100);
  expect(overlays.filter(o => o.mod === "accept-card")).toEqual([]); expect(commands).toEqual([]);
  failures.clear(); await once(p); review({}, c.cx);
  await c.run(c.t + 100); expect(overlays.filter(o => o.mod === "accept-card")).toEqual([]);
  // Old right click may show Pin only, never scheduling.
  right({}, c.cx); expect(overlays.at(-1).props.status).toBeNull();
  // New menu, no new list read yet; actual underlying task changed before click.
  render(p); click("task-:/synthetic#2", "on_mouse_down"); props = { ...overlays.at(-1).props, overlay: "next" };
  const menu2 = new TasksMenu(); menu2.init(props, c.cx);
  put([task(1, "ready"), task(2, "running")]);
  menu2.choose(0); await c.run(c.t + 100); expect(commands).toEqual([]);
  // Valid current schedule, one synthetic dispatch; duplicate retained
  // callback can't repeat it.
  put([task(1, "ready"), task(2, "scheduled", { scheduled_for: wall + 3600000 })]);
  await once(p); render(p); click("task-:/synthetic#2", "on_mouse_down");
  props = { ...overlays.at(-1).props, overlay: "current" };
  const fresh = new TasksMenu(); fresh.init(props, c.cx); fresh.choose(0); fresh.choose(0);
  await c.run(c.t + 100); expect(commands).toHaveLength(1);
  expect(commands[0].args).toEqual(["edit", "FIX-2", "--in", "1h", "--task-key", "fixture#2", "--folder", "/synthetic", "--json"]);
  // A current verified Review only opens the evidence dialog, never Accept.
  render(p); click("accept-:/synthetic:FIX-1"); await c.run(c.t + 100);
  expect(overlays.filter(o => o.mod === "accept-card")).toHaveLength(1);
  expect(commands).toHaveLength(1);
  // A deferred prune enqueued when current is not authority after failure.
  shared.set("tasks.pinned", [":/synthetic#99"]);
  let prune: any;
  p.prunePins(p.lists.flatMap((l: any) => l.tasks.map((x: any) => p.place(l, x))), { timer: { after: (_ms: number, f: Function) => { prune = f; } } });
  failures.set("", "nonzero"); await once(p); prune();
  expect(shared.get("tasks.pinned")).toEqual([":/synthetic#99"]);
  const before = reads.length; p.close(); p.refresh(c.cx); await c.run(c.t + 100); expect(reads).toHaveLength(before);
});

test.skipIf(baseline)("local legacy task review and archived Close use fresh exact records", async () => {
  const p = panel();
  const digest = "a".repeat(64);
  const feature = "legacy-feature";
  shared.set("workspace.features", [{ id: feature, space: "owner" }]);
  put([
    task(1, "ready", { feature }),
    task(2, "ready", { feature, kind: "plan", planning: { submitted: 1, revisions: [{ revision: 1, digest }] } }),
    task(3, "done", { feature, archived: wall - 1000 }),
  ]);
  await once(p);
  render(p);
  expect(words(byId("accept-:/synthetic:FIX-1"))).toBe("Review");
  click("accept-:/synthetic:FIX-1"); await c.run(c.t + 200);
  expect(overlays.at(-1)).toMatchObject({ mod: "accept-card", props: { key: "fixture#1", created: wall - 600000, feature } });
  render(p);
  click("accept-:/synthetic:FIX-2"); await c.run(c.t + 200);
  expect(overlays.at(-1)).toMatchObject({ mod: "accept-card", props: { key: "fixture#2", readDocument: true,
    planning: { kind: "plan", phase: "submitted", revision: 1, digest } } });

  p.archivedOpen = true;
  render(p);
  click("task-:/synthetic#3-menu");
  props = { ...overlays.at(-1).props, overlay: "row" };
  expect(props).toMatchObject({ pinnable: false, closable: true, ref: "FIX-3" });
  const menu = new TasksMenu(); menu.init(props, c.cx); menu.render(c.cx);
  click("tm-close-task:0"); await c.run(c.t + 200);
  expect(overlays.at(-1)).toMatchObject({ mod: "tasks-menu", props: { menu: "close-task", key: "fixture#3", completed: true } });
  expect(commands).toEqual([]);
});

test.skipIf(baseline)("Close survives unrelated list updates and a retained row can verify independently", async () => {
  const p = panel(); put([task(1, "ready"), task(2, "running")]); await once(p);
  render(p); const right = handler(byId("task-:/synthetic#1"), "on_mouse_down")!;
  right({}, c.cx); props = { ...overlays.at(-1).props, overlay: "row" };
  const menu = new TasksMenu(); menu.init(props, c.cx);
  put([task(1, "ready"), task(2, "running", { progress: { text: "updated" } })]); await once(p);
  const priorReads = reads.length;
  menu.render(c.cx); click("tm-close-task:1"); menu.choose(1); await c.run(c.t + 100);
  expect({ dialogs: overlays.filter(o => o.props?.menu === "close-task"), notices }).toMatchObject({ dialogs: [expect.anything()], notices: [] });
  right({}, c.cx); props = { ...overlays.at(-1).props, overlay: "retained" };
  const retained = new TasksMenu(); retained.init(props, c.cx); retained.render(c.cx);
  click("tm-close-task:0"); await c.run(c.t + 100);
  expect(overlays.filter(o => o.props?.menu === "close-task")).toHaveLength(2);
  expect(reads).toHaveLength(priorReads);
  expect(detailReads).toEqual([{ machine: "", mode: "task-close", slug: "fixture", query: { id: 1, folder: "/synthetic" } },
    { machine: "", mode: "task-close", slug: "fixture", query: { id: 1, folder: "/synthetic" } }]);
  expect(commands).toEqual([]);
});

test.skipIf(baseline)("a retained stale row can recover through an independent Close read", async () => {
  const p = panel(); put([task(1, "ready")]); await once(p);
  render(p); const right = handler(byId("task-:/synthetic#1"), "on_mouse_down")!;
  failures.set("", "nonzero"); await once(p); failures.clear();
  right({}, c.cx); props = { ...overlays.at(-1).props, overlay: "stale" };
  const menu = new TasksMenu(); menu.init(props, c.cx); menu.render(c.cx);
  click("tm-close-task:1"); await c.run(c.t + 100);
  expect(overlays.filter(o => o.props?.menu === "close-task")).toHaveLength(1);
  expect(commands).toEqual([]);
});

test.skipIf(baseline)("Close refuses changed, missing, ambiguous or unavailable exact targets", async () => {
  for (const change of ["record", "created", "owner", "missing", "collision", "store", "unavailable"]) {
    const p = panel(); put([task(1, "ready")]); await once(p);
    render(p); click("task-:/synthetic#1", "on_mouse_down");
    props = { ...overlays.at(-1).props, overlay: change };
    const menu = new TasksMenu(); menu.init(props, c.cx); menu.render(c.cx);
    if (change === "record") put([task(1, "running")]);
    if (change === "created") put([task(1, "ready", { created: wall })]);
    if (change === "owner") put([task(1, "ready", { feature: "other" })]);
    if (change === "missing") put([]);
    if (change === "collision") files.get("")!.push(["other.json", list([task(2)], "other")]);
    if (change === "store") stores.set("", ["/fixture/tasks", "3", "4"]);
    if (change === "unavailable") failures.set("", "nonzero");
    const before = overlays.length;
    click("tm-close-task:1"); await c.run(c.t + 100);
    expect(overlays.slice(before).filter(o => o.props?.menu === "close-task")).toEqual([]);
    expect(commands).toEqual([]);
    p.close(); failures.clear(); stores.clear(); built.length = 0;
  }
});

test.skipIf(baseline)("Close lease expires, is replaced, and ends with its menu", async () => {
  const p = panel(); put([task(1, "ready")]); await once(p);
  const open = (name: string) => {
    render(p); click("task-:/synthetic#1", "on_mouse_down");
    props = { ...overlays.at(-1).props, overlay: name };
    const menu = new TasksMenu(); menu.init(props, c.cx); return menu;
  };
  const expired = open("expired"); c.t += 120001; expired.choose(1); await c.run(c.t + 100);
  const old = open("old"); const oldProps = props; open("new"); props = oldProps;
  old.choose(1); await c.run(c.t + 100);
  const closing = open("closing"); closing.choose(1); await c.flush(); await closing.close(); await c.run(c.t + 100);
  expect(overlays.filter(o => o.props?.menu === "close-task")).toEqual([]);
  expect(commands).toEqual([]);
});

test.skipIf(baseline)("Close refuses a replaced remote connection", async () => {
  ms.push({ name: "peer", layout: "ready" }); links.set("peer", "core-a");
  const p = panel(); put([task(1, "ready")], "peer"); await once(p, "peer");
  render(p); click("task-peer:/synthetic#1", "on_mouse_down");
  props = { ...overlays.at(-1).props, overlay: "remote" };
  const menu = new TasksMenu(); menu.init(props, c.cx); menu.render(c.cx);
  links.set("peer", "core-b"); click("tm-close-task:1"); await c.run(c.t + 100);
  expect(overlays.filter(o => o.props?.menu === "close-task")).toEqual([]);
  expect(commands).toEqual([]);
});

test.skipIf(baseline)("usage refresh does not revoke unchanged task authority; unverified Feature and loading owner cannot act", async () => {
  const p = panel();
  put([task(1, "ready"), task(2, "ready", { feature: "old-feature-without-binding" })]);
  await once(p);
  const token = p.authority(p.lists[0]);
  render(p);
  expect(handler(byId("accept-:/synthetic:FIX-1"), "on_click")).toBeDefined();
  expect(byId("accept-:/synthetic:FIX-2")).toBeUndefined();
  files.get("")!.push([".task-usage.json", { "fixture#1": { at: wall + c.t } }]);
  await once(p); expect(p.permits(token)).toBe(true);
  ms.push({ name: "peer", layout: "loading" }); links.set("peer", "core-a");
  put([task(1, "ready")], "peer");
  expect(p.refreshStatuses(null).find((s: any) => s.key === "peer").phase).toBe("pending");
  p.loadRemote(c.cx); await c.run(c.t + 100);
  const peer = p.lists.find((l: any) => l.machine === "peer");
  expect(peer).toBeDefined(); expect(p.sources.get("peer").lane.phase).toBe("ready");
  expect(p.authority(peer)).toBeNull();
  ms[1].layout = "ready"; expect(p.authority(peer)).not.toBeNull();
  const previousTask = peer.tasks[0];
  const previousAuthority = p.authority(peer);
  // Even byte-identical output on a replacement link is a new epoch.
  links.set("peer", "core-replacement"); await once(p, "peer");
  const replacement = p.lists.find((l: any) => l.machine === "peer");
  expect(replacement.tasks[0]).toEqual(previousTask);
  expect(replacement.tasks[0]).not.toBe(previousTask);
  expect(p.permits(previousAuthority)).toBe(false);
});

test.skipIf(baseline)("menu expiry and disposal during verification are fail-closed", async () => {
  const p = panel(); put([task(1, "scheduled", { scheduled_for: wall + 3600000 })]); await once(p);
  render(p); click("task-:/synthetic#1", "on_mouse_down");
  props = { ...overlays.at(-1).props, overlay: "expiry" };
  const menu = new TasksMenu(); menu.init(props, c.cx);
  // No timer to keep the lease alive or redraw an age label.
  c.t += 120001; menu.choose(0); await c.run(c.t + 100); expect(commands).toEqual([]);
  render(p); click("task-:/synthetic#1", "on_mouse_down"); props = { ...overlays.at(-1).props, overlay: "closing" };
  const next = new TasksMenu(); next.init(props, c.cx); next.choose(0); await c.flush();
  await next.close(); await c.run(c.t + 100); expect(commands).toEqual([]);
});

for (const lag of [false, true]) test(`folded Tasks and cut-off Done: no discarded builders (${lag ? "delayed" : "idle"})`, async () => {
  c = new Clock(lag ? 250 : 16); wait = lag ? 750 : 30;
  shared.set("tasks.group", "status");
  const p = panel(); const records = Array.from({ length: 120 }, (_, i) => task(i + 1, i < 60 ? "todo" : "done", { done_at: wall - i * 1000 }));
  p.shutKeys.add("todo"); put(records); await once(p);
  const first = rows, initial = stats(), focus = p.listFocus, query = p.query;
  const described = words(render(p));
  expect(described).toContain("Show 55 more"); expect(described).toContain("To do 60");
  expect(described).not.toContain("Fixture task 1 ");
  const builtFoldedRow = !!byId("task-:/synthetic#1"); // old code built this even though not a child
  const beforeEqual = stats(); await once(p); expect(stats().rowBuilds).toBe(beforeEqual.rowBuilds);
  const onframe = c.onframe; let visible: number | null = null;
  c.onframe = () => { onframe(); if (byId("accept-:/synthetic:FIX-1")) visible = c.t; };
  const eventAt = c.t; put([{ ...records[0], state: "ready" }, ...records.slice(1)]); await once(p);
  expect(visible).not.toBeNull();
  const readyLatencyMs = visible! - eventAt, beforeReveal = stats();
  click("head-todo"); await c.run(c.t + c.delay + 1); const unfolded = rows - beforeReveal.rowBuilds;
  expect(byId("task-:/synthetic#2")).toBeDefined(); expect(byId("task-:/synthetic#1")).toBeDefined();
  // Unfolding still exposes the entire group via explicit pages. The Done
  // expand control is on page two, after the remaining To do rows.
  for(let page=0;!byId("more-done")&&page<5;page++){
    click("task-page-next");await c.run(c.t+c.delay+1);
  }
  const beforeMore = rows; click("more-done"); await c.run(c.t + c.delay + 1); const expanded = rows - beforeMore;
  expect(expanded).toBeLessThanOrEqual(TASK_PAGE_ITEMS);
  const seen = new Set<string>();
  for (let page = 0; page < 7; page++) {
    p.pageStart = page * TASK_PAGE_ITEMS; render(p);
    for (const id of visibleTaskIds()) seen.add(id);
    if (!handlerIfPresent("task-page-next")) break;
  }
  expect(seen.size).toBe(120); expect(p.listFocus).toBe(focus); expect(p.query).toBe(query); expect(query.focuses).toBe(0);
  expect(commands).toEqual([]); expect(overlays).toEqual([]); expect(c.intervals.map(x => x.ms)).toEqual([10000, 10000, 60000]);
  console.log(JSON.stringify({ case: "folded task builders", mode: lag ? "delayed" : "idle", initial, first, builtFoldedRow, readyLatencyMs, unfolded, expanded, ...stats() }));
  expect(builtFoldedRow).toBe(false); expect(first).toBe(5); expect(readyLatencyMs).toBe(wait + c.delay); expect(unfolded).toBeLessThanOrEqual(TASK_PAGE_ITEMS);
});

test("same-folder moved-list aliases stay visible, open by slug, and refuse stale or ambiguous decisions", async () => {
  const p = panel();
  put([task(1, "ready", { title: "Current list task" })]);
  await once(p); render(p);
  const oldReview = handler(byId("accept-:/synthetic:FIX-1"), "on_click")!;
  shared.set("tasks.pinned", [":/synthetic#1"]);
  files.set("", [
    ["fixture.json", list([task(1, "ready", { title: "Current list task", agents: [{ address:"first-worker", log:"/fixture/first.jsonl", agent:"codex" }] })])],
    ["moved.json", {...list([task(1, "ready", { title:"Moved list task", agents:[{ address:"second-worker", log:"/fixture/second.jsonl", agent:"codex" }] })], "moved"), prefix:"OLD"}],
    ["unrelated.json", {...list([task(1, "ready", { title:"Unrelated task" })], "unrelated", "/elsewhere"),prefix:"ELSE"}],
  ]);
  // Store changed before the next list notification. A retained Review
  // independently reads the full envelope and must not open a dialog.
  oldReview({}, c.cx); await c.run(c.t + 100);
  expect(overlays.filter(o=>o.mod==="accept-card")).toEqual([]);
  await once(p); render(p);
  expect(p.sources.get("").lane.phase).toBe("ready");
  expect(p.lists.map((l:any)=>[l.slug,l.tasks[0].id,!!l.folderCollision]))
    .toEqual([["fixture",1,true],["moved",1,true],["unrelated",1,false]]);
  expect(byId("task-:/synthetic#1@fixture")).toBeDefined();
  expect(byId("task-:/synthetic#1@moved")).toBeDefined();
  expect(byId("task-:/elsewhere#1")).toBeDefined();
  expect(byId("accept-:/synthetic:FIX-1@fixture")).toBeUndefined();
  expect(byId("accept-:/synthetic:OLD-1@moved")).toBeUndefined();
  expect(handler(byId("accept-:/elsewhere:ELSE-1"),"on_click")).toBeDefined();
  expect(shared.get("tasks.pinned")).toEqual([":/synthetic#1"]); // don't attach or prune an ambiguous old pin
  click("task-:/synthetic#1@fixture"); await c.run(c.t + 100);
  expect(shared.get("tasks.thread")).toMatchObject({key:{slug:"fixture",id:1},task:"FIX-1",log:{path:"/fixture/first.jsonl"},folderCollision:true});
  click("task-:/synthetic#1@moved"); await c.run(c.t + 100);
  expect(shared.get("tasks.thread")).toMatchObject({key:{slug:"moved",id:1},task:"OLD-1",log:{path:"/fixture/second.jsonl"},folderCollision:true});
  expect(commands.filter(x=>x.bin)).toEqual([]);
  // Genuine malformed row in one list still fails the complete snapshot.
  files.get("")![1][1].tasks.push(task(1)); await once(p);
  expect(p.sources.get("").lane.phase).toBe("stale"); expect(p.lists).toHaveLength(3);
});

// Verify the actual Needs row's retained callback, not a permission delivery.
test.skipIf(baseline||!requests)("Needs retains a disabled exact request on failure, renews only on verified recovery",async()=>{
  const {requestOwner,requestIdentity,INBOX_REQUESTS,INBOX_REFRESH}=requests!;
  const p=panel(),owner={address:"worker",state:"live",status:"blocked",created_ms:wall-500000,pid:30,labels:{"herdr.task":"fixture#1","herdr.task.space":"owner","herdr.role":"worker"}};
  terms=[owner];shown=terms;put([task(1,"running",{started:wall-500000})]);await once(p);
  const id="worker.1779999000.30",row={id,terminal:"worker",owner:requestOwner(owner),requestHash:"synthetic-hash",reason:"Asks permission",approval:{state:"person",attention:true}};
  const snap=(phase:string,revision:number,rows:any[]=[row])=>shared.set(INBOX_REQUESTS,{phase,revision,rows,closed:[]});
  const rowId=`need-ask:${id}`,opens:any[]=[];p.toWorker=(...a:any[])=>opens.push(a);
  snap("ready",1);render(p);const original=handler(byId(rowId),"on_click")!;expect(original).toBeDefined();
  // Paging/search must not turn a verified request reason into an
  // unqualified ID cache, or match that reason after its inventory goes stale.
  p.asks.set(requestIdentity(row),"Synthetic private reason");
  p.query.set_value("private reason");render(p);expect(byId(rowId)).toBeDefined();
  snap("stale",2);render(p);expect(byId(rowId)).toBeUndefined();
  p.query.set_value("");const stale=words(render(p));expect(stale).toContain("Request unavailable");expect(handler(byId(rowId),"on_click")).toBeUndefined();
  original({},c.cx);expect(opens).toEqual([]);
  snap("ready",3);render(p);original({},c.cx);expect(opens).toEqual([]);click(rowId);expect(opens).toHaveLength(1);
  const fresh=handler(byId(rowId),"on_click")!;terms=[{...owner,created_ms:wall,pid:31,labels:{...owner.labels,"herdr.task":"fixture#2"}}];fresh({},c.cx);expect(opens).toHaveLength(1);
  const before=commands.length;p.refresh(c.cx);await c.run(c.t+150);expect(shared.get(INBOX_REFRESH)).toBeDefined();expect(commands.length).toBe(before);
});

// Collect exact displayed task IDs and reject duplicate rows within a page.
function visibleTaskIds() {
  const ids: string[] = [];
  const visit = (e: any) => {
    const id = e?.calls?.find(([name]: any) => name === "id")?.[1]?.[0];
    if (typeof id === "string" && /^task-:.*#\d+(?:@[^-]+)?$/.test(id)) ids.push(id);
    for (const kid of e?.kids ?? []) visit(kid);
  };
  visit(byId("task-list"));
  expect(new Set(ids).size).toBe(ids.length);
  return ids;
}
const handlerIfPresent = (id: string) => byId(id) ? handler(byId(id), "on_click") : undefined;

for (const [state, grouping] of [["queued", "status"], ["scheduled", "status"], ["todo", "status"], ["todo", "you"], ["todo", "space"]]) test(`a ${state} task stays visible during refresh (grouped by ${grouping})`, async () => {
  const p=panel(); shared.set("tasks.group", grouping);
  const waiting=task(1,state,{title:"Waiting on the fixture",
    ...(state==="scheduled"?{scheduled_for:wall+3600000}:{}),...(state==="todo"?{after:[2]}:{})});
  const others=Array.from({length:330},(_,i)=>task(i+2,i%2===0?"todo":"done",i%2===0?{}:{archived:wall-1000}));
  put([waiting,...others]); await once(p); await c.run(c.t+70);
  expect(p.filters).toEqual([]);
  render(p); expect(visibleTaskIds()).toContain("task-:/synthetic#1");

  const merge=p.merge.bind(p);
  let duringIndex: string[] | null=null;
  let duringWords="";
  p.merge=(cx:any)=>{
    merge(cx);
    expect(p.archiveIndex.lists).not.toBe(p.lists);
    render(p); duringIndex=visibleTaskIds();
    duringWords=words(byId("task-list"));
    expect(words(byId("tasks"))).toContain("Preparing tasks");
  };
  const current=[waiting,...others.slice(0,-1),{...others.at(-1),summary:"An unrelated task changed"}];
  put(current); await once(p); await c.run(c.t+70);
  expect(duringIndex).toContain("task-:/synthetic#1");
  render(p); expect(visibleTaskIds()).toContain("task-:/synthetic#1");

  // All statuses with a large current list takes a second deferred pass
  // after indexing. The waiting row still comes from the current snapshot.
  put(current.map((row,i)=>i?{...row,state:"todo",archived:undefined}:{...row,title:"Waiting on the updated fixture"}));
  await once(p); await c.run(c.t+70);
  expect(duringWords).toContain("Waiting on the updated fixture");
  p.planResult=null;
  render(p);
  expect(words(byId("tasks"))).toContain("Preparing tasks");
  expect(visibleTaskIds()).toContain("task-:/synthetic#1");
  await c.run(c.t+70); render(p);
  expect(visibleTaskIds().filter(id=>id==="task-:/synthetic#1")).toHaveLength(1);
  put(current.slice(1)); await once(p);
  expect(duringIndex).not.toContain("task-:/synthetic#1");
  render(p);expect(visibleTaskIds()).not.toContain("task-:/synthetic#1");
  expect(commands).toEqual([]);
});

test("large For you, Space and Status lists: complete pages, chip totals, pins and bounded native builders", async () => {
  const p = panel(), n = 240; p.width = 2000;
  const records = Array.from({ length: n }, (_, i) => task(i + 1, i % 6 === 0 ? "ready" : i % 6 === 1 ? "queued" : "todo",
    { ready_at: wall - i * 1000, title: "Synthetic row " + (i + 1), held: "synthetic " + "long ".repeat(40_000) }));
  // Use one long queue string, not a separate multi-megabyte store per row.
  records.forEach((t, i) => { if (i !== 1) delete t.held; });
  put(records); await once(p);
  shared.set("tasks.pinned", [":/synthetic#3", ":/synthetic#4"]);
  for (const by of ["you", "space", "status"]) {
    shared.set("tasks.group", by);
    let before = rows; machineReads = 0; render(p);
    expect(rows - before).toBeLessThanOrEqual(TASK_PAGE_ITEMS);
    expect(machineReads).toBeLessThanOrEqual(2);
    expect(words(byId("chip-ready"))).toContain("40");
    click("chip-more");
    expect(overlays.pop().props.items.find((x: any) => x.key === "queued").count).toBe(40);
    const seen = new Set<string>();
    let pages = 0;
    for (;;) {
      for (const id of visibleTaskIds()) { expect(seen.has(id)).toBe(false); seen.add(id); }
      if (!handlerIfPresent("task-page-next")) break;
      click("task-page-next"); before = rows; machineReads = 0; render(p);
      expect(rows - before).toBeLessThanOrEqual(TASK_PAGE_ITEMS);
      expect(machineReads).toBeLessThanOrEqual(2);
      expect(++pages).toBeLessThan(12);
    }
    expect(seen.size).toBe(n);
  }
  // Search resets the page and uses the full, not clipped, status.
  p.query.set_value("synthetic row 240"); render(p);
  expect(p.pageStart).toBe(0);
  expect(visibleTaskIds()).toContain("task-:/synthetic#240");
  p.query.set_value("long long"); render(p);
  expect(visibleTaskIds()).toEqual(["task-:/synthetic#2"]);
  p.query.set_value(""); p.setFilters(["queued"]); render(p);
  expect(visibleTaskIds().length).toBe(TASK_PAGE_ITEMS);
  expect(p.filters).toEqual(["queued"]);
  expect(commands).toEqual([]); expect(overlays).toEqual([]);
});

test("archive projection uses verified content and rechecks revived exact workers, search and stale inbox", async () => {
  const p = panel(), n = 500;
  put(Array.from({ length: n }, (_, i) => task(i + 1, "done", {
    archived: wall - i * 1000, done_at: wall - i * 1000, title: "History " + (i + 1),
  })));
  await once(p);
  const index = p.archiveIndex;
  shared.set("inbox.tasks", [{ kind: "waiting", folder: "/synthetic", ref: "FIX-500", title: "Old inbox" }]);
  p.archivedOpen = true;
  let before = rows; render(p);
  expect(rows - before).toBe(TASK_PAGE_ITEMS);
  expect(words(byId("task-list"))).toContain("Archived 500");
  expect(visibleTaskIds()[0]).toBe("task-:/synthetic#1");
  click("task-page-next"); render(p);
  expect(visibleTaskIds()[0]).toBe(`task-:/synthetic#${TASK_PAGE_ITEMS+1}`);
  p.query.set_value("History 500"); render(p);
  expect(words(byId("tasks"))).toContain("Searching archived tasks");
  // Replacing the search before its first continuation cannot publish the
  // old query. The full result is then used without repeating the search.
  p.query.set_value("History 499"); render(p);
  p.query.set_value("History 500"); render(p);
  await c.run(c.t + c.delay + 5);
  expect(visibleTaskIds()).toEqual(["task-:/synthetic#500"]);
  expect(p.pageStart).toBe(0);
  // A current exact active worker revives an archived record, no file read.
  terms = [{ address: "revived", state: "live", status: "working", program: { key: "codex" },
    labels: { "herdr.task": "fixture#500" } }];
  shown = [{ address: "revived", status: "working", focused: true }];
  render(p); expect(visibleTaskIds()).toEqual([]);
  p.archivedOpen = false; render(p);
  expect(visibleTaskIds()).toEqual(["task-:/synthetic#500"]);
  expect(words(byId("task-list"))).not.toContain("Old inbox");
  // A retained shell is not a revival. Same history index, fresh live verdict.
  terms[0].program = { key: "shell" };
  p.archivedOpen = true; render(p);
  expect(visibleTaskIds()).toEqual(["task-:/synthetic#500"]);
  expect(p.archiveIndex).toBe(index);
  const previousSearch = p.archiveResult;
  spaces[0].name = "Renamed history";
  p.query.set_value("Renamed history"); render(p);
  await c.run(c.t + c.delay + 5);
  expect(p.archiveResult).not.toBe(previousSearch);
  expect(p.archiveResult.rows.length).toBe(n);
  p.query.set_value("History 500"); render(p); await c.run(c.t + c.delay + 5);
  // Verified replacement retires that history even if the query is unchanged.
  put([task(1, "todo")]); await once(p);
  expect(p.archiveIndex).not.toBe(index); expect(visibleTaskIds()).toEqual([]);
  expect(commands).toEqual([]); expect(overlays).toEqual([]);
});

test("long blocked reasons are prepared outside draw, and a superseded report never decides the search", async () => {
  const p = panel();
  const msg = (word: string) => "approve Bash: " + word + " " + "payload ".repeat(32_000);
  put([task(1, "running")]); await once(p);
  terms = [{ address: "worker", state: "live", status: "blocked", program: { key: "codex" },
    labels: { "herdr.task": "fixture#1" }, report: { kind: "permission", msg: msg("oldword") } }];
  shown = [{ address: "worker", status: "blocked", focused: true }];
  p.query.set_value("oldword");
  render(p);
  expect(words(byId("task-list"))).toContain("Reading permission…");
  expect(words(byId("tasks"))).toContain("search results pending");
  expect(p.reportReasons.size).toBe(0);
  // The report changes before the scheduled continuation gets a turn.
  terms[0].report.msg = msg("newword"); render(p);
  await c.run(c.t + c.delay + 5);
  expect(p.reportReasons.get("worker").msg).toBe(msg("newword"));
  expect(words(render(p))).toContain("No tasks match");
  p.query.set_value("newword"); render(p);
  expect(words(byId("task-list"))).toContain("Run: newword");
  expect(words(byId("tasks"))).not.toContain("search results pending");
  // Same address with a multiline report falls back exactly as before.
  terms[0].report.msg = msg("newword") + "\nsecond line";
  render(p); await c.run(c.t + c.delay + 5);
  expect(p.reportReasons.get("worker").reason).toBeNull();
  p.query.set_value(""); render(p);
  expect(words(byId("task-list"))).toContain("Asks permission");
  terms[0].report.msg = msg("later"); render(p); p.close();
  await c.run(c.t + c.delay + 5);
  expect(p.reportReasons.has("worker")).toBe(false);
  expect(commands).toEqual([]); expect(overlays).toEqual([]);
});

test("resolved permission: newer exact Working observation replaces retained blocked summary", async () => {
  const { requestOwner, INBOX_REQUESTS } = requests!;
  const p=panel();
  const owner={address:"worker",state:"live",status:"blocked",created_ms:wall-500000,pid:30,status_ms:wall-1000,
    labels:{"herdr.task":"fixture#1","herdr.task.space":"owner","herdr.role":"worker"},
    foreground:{name:"codex"}, report:{kind:"permission",msg:"approve Bash: synthetic check"}};
  terms=[owner];shown=[{address:owner.address,status:"blocked",since:owner.status_ms}];
  put([task(1,"running",{started:wall-500000,progress:{text:"Testing exact replay",done:40}})]); await once(p);
  const id="worker.1779999000.30", row={id,terminal:"worker",owner:requestOwner(owner),requestHash:"fixture",reason:"Asks permission",approval:{state:"person",attention:true}};
  const snap=(phase:string,revision:number,rows:any[],closed:any[]=[])=>shared.set(INBOX_REQUESTS,{phase,revision,rows,closed});
  snap("ready",1,[row]);render(p);expect(byId(`need-ask:${id}`)).toBeDefined();
  // Hook inventory proves the request is gone. The same worker now has a
  // strictly newer status observation; the lower-level summary lags.
  shown=[{address:owner.address,status:"working",since:wall}];
  snap("ready",2,[],[{...row,endedAt:wall,how:"No longer waiting · outcome not reported"}]);
  render(p);expect(p.place(p.lists[0],p.lists[0].tasks[0]).section).toBe("working");
  expect(byId("need-blocked:worker")).toBeUndefined();
  expect(byId("task-:/synthetic#1")).toBeDefined();expect(words(byId("task-list"))).toContain("Testing exact replay");
  // A real request, unavailable inventory, or absence of ordered status
  // evidence is not suppressed. Neither is a newer blocked observation.
  snap("stale",3,[]);render(p);expect(byId("need-blocked:worker")).toBeDefined();
  snap("ready",4,[]);shown[0].since=null;render(p);expect(byId("need-blocked:worker")).toBeDefined();
  shown[0].since=wall;terms[0].status_ms=0;render(p);expect(byId("need-blocked:worker")).toBeDefined();
  terms[0].status_ms=wall+1;render(p);expect(byId("need-blocked:worker")).toBeDefined();
  terms[0].status_ms=wall-1000;snap("ready",5,[row]);render(p);expect(byId(`need-ask:${id}`)).toBeDefined();
  snap("ready",6,[]);shown[0].status="blocked";render(p);expect(byId("need-blocked:worker")).toBeDefined();
  expect(commands).toEqual([]);expect(overlays).toEqual([]);
});

test("large plan is coalesced; live status and exact Review stay current while preparation is pending", async () => {
  const p=panel(), n=1500; p.width=2000;
  const records=Array.from({length:n},(_,i)=>task(i+1,i===0?"running":i===1?"ready":i%3===0?"done":"todo",{done_at:wall-i*1000}));
  const worker={address:"worker",state:"live",status:"working",foreground:{name:"codex"},labels:{"herdr.task":"fixture#1","herdr.task.space":"owner","herdr.role":"worker"},status_ms:wall-1000};
  terms=[worker];shown=[worker]; put(records); await once(p); await c.run(c.t+50);render(p);
  const index=p.archiveIndex, plan=p.planResult, oldReview=handler(byId("accept-:/synthetic:FIX-2"),"on_click")!;
  expect(index.count).toBe(n);expect(plan.plan.tasksOf.working).toEqual([]);expect(byId("task-:/synthetic#1")).toBeDefined();
  const focus=p.listFocus, scroll=p.listScroll, query=p.query;expect(oldReview).toBeDefined();
  for(let i=0;i<20;i++)render(p);
  expect(p.planResult).toBe(plan);expect(p.archiveIndex).toBe(index);
  await once(p);expect(p.planResult).toBe(plan);expect(p.archiveIndex).toBe(index);
  spaces[0].active=false;render(p);expect(p.planResult).toBe(plan);spaces[0].active=true;
  files.get("")!.push([".task-usage.json", {"fixture#1":{at:wall+c.t,cpu_pct:25,rss_bytes:1048576,workers:{worker:1}}}]);
  await once(p);expect(words(render(p))).toContain("CPU 25%");expect(p.planResult).toBe(plan);expect(p.archiveIndex).toBe(index);
  failures.set("","partial");await once(p);expect(words(render(p))).toContain("Last verified");
  expect(p.planResult).toBe(plan);expect(p.archiveIndex).toBe(index);
  expect(byId("accept-:/synthetic:FIX-2")).toBeUndefined();
  failures.clear();await once(p);render(p);expect(p.planResult).toBe(plan);expect(p.archiveIndex).toBe(index);
  // Query supersession happens before the first deferred continuation.
  p.query.set_value("Fixture task 1499");render(p);const abandoned=p.planWanted;
  p.query.set_value("Fixture task 1500");render(p);expect(p.planWanted).not.toBe(abandoned);
  expect(words(byId("tasks"))).toContain("Preparing tasks");await c.run(c.t+60);render(p);
  expect(visibleTaskIds()).toEqual(["task-:/synthetic#1500"]);
  p.query.set_value("");render(p);await c.run(c.t+60);render(p);
  // Genuine current blocked state shows immediately, during re-preparation;
  // stale cached Working does not hide it or preserve a Review callback.
  const staticPlan=p.planResult;
  terms[0]={...worker,status:"blocked"};shown=[terms[0]];render(p);
  expect(byId("need-blocked:worker")).toBeDefined();expect(p.planResult).toBe(staticPlan);
  expect(words(byId("tasks"))).not.toContain("Preparing tasks");
  await c.run(c.t+60);render(p);expect(byId("need-blocked:worker")).toBeDefined();
  terms[0]={...worker,status:"working"};shown=[terms[0]];render(p);
  expect(byId("need-blocked:worker")).toBeUndefined();expect(byId("task-:/synthetic#1")).toBeDefined();
  // Replacement snapshot preempts pending index/plan. Old Review is revoked
  // even before the new index has finished. Equal recovery is not authority.
  put([{...records[0],state:"todo"},{...records[1],state:"todo"},...records.slice(2)]);await once(p);
  oldReview({},c.cx);await c.run(c.t+60);render(p);expect(overlays.filter(o=>o.mod==="accept-card")).toEqual([]);
  expect(p.archiveIndex).not.toBe(index);expect(p.planResult.plan.tasksOf.ready.length).toBe(0);
  expect(p.listFocus).toBe(focus);expect(p.listScroll).toBe(scroll);expect(p.query).toBe(query);
  expect(c.intervals.map(x=>x.ms)).toEqual([10000,10000,60000]);
  p.query.set_value("not present");render(p);p.close();await c.run(c.t+60);
  expect(p.planResult).toBeNull();expect(c.errors).toEqual([]);expect(commands).toEqual([]);
});

test("static/live overlay preserves exact counts, order, owner groups and archived membership at audit sizes", async () => {
  const P = await import("../../mods/tasks/task-plan.js");
  const T = await import("../../core/tasks.js");
  const id = (p: any) => JSON.stringify([p.list.machine, p.list.folder, p.list.slug, p.task.id]);
  const ids = (rows: any[]) => rows.map(id);
  const digest = (p: any) => ({
    sections: Object.fromEntries(Object.entries(p.tasksOf).map(([k,rs]: any) => [k,ids(rs)])),
    rest: Object.fromEntries(Object.entries(p.restOf).map(([k,rs]: any) => [k,ids(rs)])),
    pins:ids(p.pinned), youPins:ids(p.pinsForYou), extra:p.extra.map((n:any)=>[id(n.p),n.pin]),
    groups:p.groups.map((g:any)=>[g.key,g.list.slug,g.owner?.id,g.done,g.twin,ids(g.items)]),
    work:p.workGroups.map((g:any)=>[g.key,g.list.slug,g.owner?.id,g.twin,ids(g.items)]),
    archive:ids(p.archived),found:ids(p.found),today:p.doneToday,
  });
  for(const n of [50,500,1500,5000]) {
    const ownerSpaces=[{id:"owner",machine:null,folder:"/synthetic",name:"Twin"},{id:"peer/owner",machine:"peer",folder:"/synthetic",name:"Twin"}];
    const lists=Array.from({length:4},(_,g)=>({machine:g>=2?"peer":null,folder:"/synthetic",slug:`list-${g}`,prefix:"FIX",name:`Alias ${g}`,folderCollision:true,
      tasks:Array.from({length:Math.floor(n/4)+(g<n%4?1:0)},(_,i)=>task(i+1,i===0?"running":i===1?"ready":i%7===0?"done":i%7===1?"scheduled":i%7===2?"queued":i%7===3?"done":"todo",
        {space:g%2===0?"owner":g===1?null:"peer/owner",title:`Fixture ${g} row ${i+1}`,ready_at:wall-1000,started:wall-1000,
          done_at:wall-1000,scheduled_for:wall+1000,...(i%7===3?{archived:wall-i}:{}),...(i%7===2?{held:"Tail needle"}:{})}))}));
    const index=P.finish(P.buildIndex(lists));expect(index.count).toBe(n);
    const live=new Map(),revived=new Map(),running=new Map(),partialEntries=new Map(),pins=new Set<string>();
    for(const list of lists){
      const entries=index.records.get(list).dynamic, history=index.archived.find((p:any)=>p.list===list);
      partialEntries.set(list,[...entries]);running.set(list,1);
      for(const e of entries) live.set(e.task,T.place(list,e.task,{now:wall,live:e.task.state==="running"?[{address:`${list.slug}-worker`,status:"working",role:"worker"}]:[]}));
      if(history){const e=index.records.get(list).ids.get(history.task.id);revived.set(list,[e]);live.set(e.task,e.p);partialEntries.get(list).push(e);partialEntries.get(list).sort((a:any,b:any)=>a.index-b.index);}
      for(const t of list.tasks.filter((t:any)=>t.id%5===0))pins.add(T.exactTaskKey(list,t));
    }
    const unique=new Set<string>(),named=new Set<string>(),asking=new Set<string>();
    // A qualified legacy alias is ambiguous; an exact qualified ref still
    // suppresses only its own list. No accidental same-folder deduplication.
    const staticTask=lists[0].tasks[4];named.add(P.exactRoute({list:lists[0],task:staticTask}));
    for(const [q,here] of [["",null],["fixture",null],["",ownerSpaces[1]],["tail needle",null]] as any){
      const liveMatches=new Set([...live.values()].filter((p:any)=>!q||T.matches(q,p.task.title,
        p.section==='queued'?T.queueReason(p.list,p.task,running.get(p.list),index.records.get(p.list).taskById):null)).map((p:any)=>p.task));
      const input={index,visibleLists:lists,live,revived,here,q,pins,named,asking,unique,spaces:ownerSpaces,now:wall,running,history:null,partialEntries,liveMatches};
      const full=P.finish(P.preparePlan(input));
      const current=P.finish(P.preparePlan({...input,partial:true}));
      const statics=P.finish(P.preparePlan({...input,staticOnly:true,live:new Map([...live].filter(([t]:any)=>t.archived)),liveMatches:new Set()}));
      const merged=P.combinePlans(statics,current,index);
      expect(digest(merged)).toEqual(digest(full));
      const status=P.combinePlans(statics,current,index,{by:"status",grouped:true});
      expect(status.groups).toBe(statics.groups);expect(status.workGroups).toBe(statics.workGroups);
      expect(digest(status).sections).toEqual(digest(full).sections);expect(digest(status).rest).toEqual(digest(full).rest);
      const space=P.combinePlans(statics,current,index,{by:"space",grouped:true});
      expect(digest(space).groups).toEqual(digest(full).groups);expect(space.workGroups).toBe(statics.workGroups);
      const you=P.combinePlans(statics,current,index,{by:"you",grouped:true});
      expect(digest(you).work).toEqual(digest(full).work);expect(you.groups).toBe(statics.groups);
      if(!q&&!here){const rows=Object.values(merged.tasksOf).flat();expect(rows.length+merged.extra.length+merged.archived.length+1).toBe(n);expect(new Set(ids(rows)).size).toBe(rows.length);}
    }
    expect(P.dueCount(index.scheduled,wall)).toBe(0);expect(P.dueCount(index.scheduled,wall+1000)).toBe(index.scheduled.length);
  }
});

test("indexed pin pruning keeps a revived task, preserves an error pin, and rechecks on recovery", async () => {
  const p=panel();
  const records=Array.from({length:500},(_,i)=>task(i+1,i===0||i===2?"done":"todo",i===0||i===2?{archived:wall-1000,done_at:wall-1000}:{}));
  const worker={address:"revived",state:"live",status:"working",program:{key:"codex"},foreground:{name:"codex"},labels:{"herdr.task":"fixture#1","herdr.task.space":"owner"}};
  terms=[worker];shown=[worker];shared.set("tasks.pinned",[":/synthetic#1",":/synthetic#2",":/synthetic#3",":/synthetic#999"]);
  put(records);await once(p);await c.run(c.t+100);render(p);
  expect(shared.get("tasks.pinned")).toEqual([":/synthetic#1",":/synthetic#2"]);
  const pins=p.pinInventory, plan=p.planResult;
  shared.set("tasks.pinned",[...shared.get("tasks.pinned")]);render(p);
  expect(p.pinInventory).toBe(pins);expect(p.planResult).toBe(plan);
  expect(p.planResult.plan.archived.map((r:any)=>r.task.id)).toEqual([3]);
  const index=p.archiveIndex;
  terms=[{...worker,status:"idle"}];shown=[terms[0]];render(p);await c.run(c.t+100);render(p);
  expect(shared.get("tasks.pinned")).toEqual([":/synthetic#2"]);
  expect(p.archiveIndex).toBe(index);expect(p.planResult.plan.archived.map((r:any)=>r.task.id)).toEqual([1,3]);
  p.pageStart=TASK_PAGE_ITEMS*2;render(p);const focus=p.listFocus,scroll=p.listScroll;
  failures.set("","partial");await once(p);shared.set("tasks.pinned",[":/synthetic#2",":/synthetic#998"]);render(p);
  await c.run(c.t+100);expect(shared.get("tasks.pinned")).toContain(":/synthetic#998");
  expect(p.pageStart).toBe(TASK_PAGE_ITEMS*2);
  failures.clear();await once(p);await c.run(c.t+100);render(p);
  expect(shared.get("tasks.pinned")).toEqual([":/synthetic#2"]);expect(p.pageStart).toBe(TASK_PAGE_ITEMS*2);
  expect(p.listFocus).toBe(focus);expect(p.listScroll).toBe(scroll);expect(p.archiveIndex).toBe(index);
  expect(commands).toEqual([]);expect(overlays).toEqual([]);
});
