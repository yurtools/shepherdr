// Actual native controllers + inert GPUI descriptions. The same audit replay
// runs in a clean archive of a81772e6 (no new helper import needed there).
// Fake clock and read delays, NOT measurements of native pixels or latency.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { fakeHerdr } from "../../service/fake-herdr";
import { artifactOwner } from "../../core/artifact-owner.js";
import { fakeGpuiBase, fakeGpuiKit, built, byId, handler } from "../../service/fake-gpui";

class Clock {
  t = 0; jobs: any[] = []; errors: any[] = []; pendingFrame = false;
  notifications = 0; frames = 0; sharedWrites = 0;
  intervals: { ms: number, fn: Function }[] = []; onframe = () => {};
  constructor(public frameDelay = 16) {}
  after(ms: number, fn: Function) { const job = { at: this.t + ms, fn }; this.jobs.push(job); return { cancel: () => { job.fn = () => {}; } }; }
  read(ms: number, value: any) { return new Promise((resolve, reject) => this.after(ms, () => value instanceof Error ? reject(value) : resolve(value))); }
  frame() {
    if (!this.pendingFrame) {
      this.pendingFrame = true;
      this.after(this.frameDelay, () => { this.pendingFrame = false; this.frames++; this.onframe(); });
    }
  }
  cx: any = {
    notify: () => { this.notifications++; this.frame(); }, stop_propagation() {}, bind_keys() {},
    focus_handle: () => ({ focuses: 0, focus() { this.focuses++; } }),
    spawn: (f: Function) => Promise.resolve(f(this.cx)).catch(e => this.errors.push(e)),
    sleep: (ms: number) => this.read(ms, undefined),
    timer: { after: (ms: number, f: Function) => this.after(ms, () => f(this.cx)),
      every: (ms: number, fn: Function) => { this.intervals.push({ ms, fn }); } },
    open_url: (url: string) => actions.push(["url", url]), write_to_clipboard: (url: string) => actions.push(["copy", url]),
  };
  async flush() { for (let i = 0; i < 80; i++) await Promise.resolve(); }
  async run(to: number) {
    for (let i = 0; ; i++) {
      await this.flush(); this.jobs.sort((a, b) => a.at - b.at);
      const job = this.jobs[0]; if (!job || job.at > to) break;
      if (i > 10000) throw new Error("fixture runaway");
      this.jobs.shift(); this.t = job.at; job.fn();
    }
    this.t = to; await this.flush();
    if (this.errors.length) throw this.errors[0];
  }
}
const wall = 1780000000000, oldNow = Date.now;
const folder = "/fixture/repo", slug = "fixture", title = "Fixture";
const theme = new Proxy({}, { get: () => "#444444" });
const artifact = (i = 1, version = 1) => ({ id: "fixture-" + i.toString(16).padStart(4, "0"), title: title + " " + i,
  version, folder, task: "FIX-1", taskKey: slug + "#1", space: "owner", at: wall - 100, created: wall - 100,
  versions: Array.from({ length: version }, (_, j) => ({ v: j + 1, at: wall - 100, publisher: "worker" })) });
const pr = (state = "OPEN", number = 12) => ({ number, title: "Fixture PR", state, isDraft: false,
  url: `https://github.example/fixture/repo/pull/${number}`, headRefName: "fixture-branch", baseRefName: "main",
  additions: 1, deletions: 2, changedFiles: 1, statusCheckRollup: [{ __typename: "CheckRun", name: "Fixture check",
    status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.example/fixture/check" }] });
const task = (state = "ready", extra = {}) => ({ id: 1, title: "Fixture task", state, created: wall - 600000, space: "owner",
  agents: [], branch: "fixture-branch", pr: { number: 12, repo: "fixture/repo", url: pr().url }, ...extra });
const taskList = (rows: any[]) => ({ folder, slug, prefix: "FIX", tasks: rows });
const layoutOf = (active = "tasks-thread-artifacts", hidden = false) => ({ id: "root", children: [
  { id: "panel", hidden, children: [{ id: "panel-body", active: "tasks", children: [{ id: "tasks", active: "tasks-thread", children: [
    { id: "tasks-thread", children: [{ id: "tasks-thread-body", active, children: ["chat", "terminal", "artifacts", "pr", "browser"].map(n => ({ id: "tasks-thread-" + (n === "terminal" ? "term" : n) })) }] },
  ] }] }] },
] });
let c: Clock, lag: number, ss: any[], ms: any[], terms: any[], state: Map<string, any>, tree: any;
let lists: Map<string, any[]>, arts: Map<string, any[]>, prRows: Map<string, any>, failure: Map<string, string>, links: Map<string, string>;
let storeIds: Map<string, string>, reads: any[], actions: any[], notices: any[], watchOpens: any[], watchResults: any[];
let said: string, rows: number, prepares: number, draws: number, pulls: number;
const idOf = (m: string, kind: string) => [m, kind].join(":");
const store = (m: string, kind: string) => [`/fixture/${kind === "task" || kind === "artifact-owners" ? "tasks" : "artifacts"}`, "1", storeIds.get(idOf(m, kind)) ?? "2"];
const result = (m: string, mode: string, arg: string) => {
  const kind = mode === "artifact-owners" ? mode : mode === "task" ? "task" : mode === "task-artifacts" ? "task-artifacts" : "artifacts";
  const f = failure.get(idOf(m, kind));
  const fileRows = mode === "task" || mode === "artifact-owners" ? lists.get(m) ?? [] : arts.get(m) ?? [];
  const files = mode === "artifact-owners" ? [[slug + ".json", {slug,folder,prefix:"FIX",tasks:fileRows.map(t=>({id:t.id,space:t.space??null,proof:t.proof?.id??t.proof??null}))}]]
    : mode === "task" ? (fileRows.length ? [[arg + ".json", taskList(fileRows)]] : [])
    : mode === "all" && fileRows.length ? [...new Set(fileRows.map(a=>a.folder))].map((f,i)=>[`${slug}-${i}.json`,{folder:f,artifacts:fileRows.filter(a=>a.folder===f)}])
    : [[slug + ".json", { folder, artifacts: fileRows }]];
  const envelope = { version: 1, complete: true, store: store(m, kind), folder: mode === "folder" || mode === "task-artifacts" ? arg : null,
    files, error: null, said: mode === "task-artifacts" ? said : null };
  if (f === "throw") return new Error("synthetic outage");
  if (f === "malformed") return { code: 0, stdout: "{" };
  if (f === "partial") return { code: 0, stdout: JSON.stringify({ ...envelope, complete: false, files: [] }) };
  if (f === "schema") return { code: 0, stdout: JSON.stringify({ ...envelope, files: [[slug + ".json", {}]] }) };
  return { code: f === "nonzero" ? 1 : 0, stdout: JSON.stringify(envelope), stderr: f === "nonzero" ? "fixture failed" : "" };
};
const measured = (kind: string, m: string, value: any) => {
  reads.push({ at: c.t, kind, machine: m });
  return c.read(lag, value);
};
const legacyArtifactList = (m: string, kind: string) => {
  const f = failure.get(idOf(m, kind)), a = arts.get(m) ?? [];
  if (f === "throw") return new Error("synthetic outage");
  if (f === "malformed") return { code: 0, stdout: "{" };
  if (f === "partial") return { code: 0, stdout: JSON.stringify({ artifacts: [] }) };
  if (f === "schema") return { code: 0, stdout: "{}" };
  return { code: f === "nonzero" ? 1 : 0, stdout: JSON.stringify({ artifacts: a }), stderr: f ? "fixture failed" : "" };
};

mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({
  home: () => "/fixture", appHome: () => "/fixture/app", settings: () => ({}), theme: () => theme, props: () => null,
  shared: (k: string) => state?.get(k), setShared: (k: string, v: any) => {
    if (JSON.stringify(state.get(k)) !== JSON.stringify(v)) { c.sharedWrites++; c.frame(); }
    state.set(k, v);
  },
  spaces: () => ss, panes: () => [], terminals: () => terms, agents: () => [], machines: () => ms, layout: () => tree,
  run: (cmd: string, data: any) => actions.push(["layout", cmd, data]),
  openOverlay: (p: any) => actions.push(["overlay", p]), notify: (n: any) => notices.push(n),
  watchFolder: () => {
    let resolve: any, reject: any;
    const p: any = new Promise((y, n) => { resolve = y; reject = n; });
    p.cancel = () => { watchResults.push("cancel"); };
    watchOpens.push({ resolve, reject, p }); return p;
  },
  readTextFile: async (path: string) => {
    if (path.endsWith(".task-usage.json")) return null;
    if (path.endsWith(slug + ".json")) {
      const f = failure.get(":task");
      return measured("task", "", f === "throw" || f === "nonzero" ? new Error("fixture") : f ? "{" : JSON.stringify(taskList(lists.get("") ?? [])));
    }
    throw new Error("Unexpected text read in fixture");
  },
  exec: async (bin: string, args: string[], opts: any) => {
    const m = opts?.on ?? "";
    if (bin === "sh" && args[1]?.includes("exec python3 -c") && ["all", "folder", "task", "task-record", "task-artifacts", "artifact-owners"].includes(args[4])) {
      const mode = args[4] === "task-record" ? "task" : args[4];
      let r = result(m, mode, args[5]);
      if (args[4] === "task-record" && !(r instanceof Error) && r.code === 0) {
        try {
          const d = JSON.parse(r.stdout), q = JSON.parse(args[6]);
          for (const [, l] of d.files ?? []) if (Array.isArray(l.tasks)) {
            l.tasks = l.tasks.filter((t: any) => t.id === q.id);
            if (l.tasks.length) l.recordDigest = new Bun.CryptoHasher("sha256").update(JSON.stringify(l)).digest("hex");
          }
          r = {...r, stdout:JSON.stringify(d)};
        } catch {}
      }
      return measured(mode === "task" || mode === "task-artifacts" || mode === "artifact-owners" ? mode : "artifacts", m, r);
    }
    if (bin === "sh" && args[1]?.includes("printf") && args[1]?.includes('"home"')) return { code: 0, stdout: JSON.stringify({ home: "/fixture", config: "/fixture/config", data: "/fixture/data", state: "/fixture/state", on: true }) };
    if (bin === "sh" && args[1]?.includes("@@usage@@")) {
      const f = failure.get(idOf(m, "task"));
      return measured("task", m, { code: f === "nonzero" ? 1 : 0, stdout: f ? "{" : JSON.stringify(taskList(lists.get(m) ?? [])) + "\n@@usage@@\n{}" });
    }
    if (bin === "/fixture/app/mods/artifacts/bin/herdr-artifact") {
      const machine = args[0] === "--on" ? args[1] : "";
      const cmd = args.includes("list") ? "list" : args.includes("where") ? "where" : args.includes("show") ? "show" : args.includes("pull") ? "pull" : "";
      if (cmd === "where") return { code: 0, stdout: JSON.stringify({ folder, name: "repo", store: "/fixture/artifacts/fixture.json" }) };
      if (cmd === "list") { const kind = args.includes("--all") ? "artifacts" : "task-artifacts"; return measured(kind, machine, legacyArtifactList(machine, kind)); }
      if (cmd === "show") {
        const a=(arts.get(machine) ?? []).find(a => a.id === args[args.indexOf("show")+1]);
        const owners=(lists.get(machine)??[]).map(t=>({ key:slug+"#"+t.id,ref:"FIX-"+t.id,folder,space:t.space,proof:t.proof,machine:machine||null }));
        return {code:0,stdout:JSON.stringify(a&&{...a,space:artifactOwner({...a,machine:machine||null},owners)})};
      }
      if (cmd === "pull") { pulls++; return c.read(lag, { code: 0, stdout: JSON.stringify({ mod: "art-" + args[args.indexOf("pull") + 1] }) }); }
    }
    if (bin === "gh" && args[0] === "pr" && args[1] === "view") {
      const f = failure.get(idOf(m, "pr")), data = prRows.get(m);
      const value = f === "throw" ? new Error("fixture") : f === "absent" ? { code: 1, stdout: "", stderr: "no pull requests found for branch fixture-branch" }
        : { code: f === "nonzero" ? 1 : 0, stdout: f === "malformed" ? "{" : f === "partial" ? JSON.stringify({ number: 12 }) : JSON.stringify(data),
          stderr: f ? "fixture error" : "" };
      return measured("pr", m, value);
    }
    actions.push(["unexpected", bin, args]); throw new Error("Unexpected fixture exec: " + bin);
  },
  hc: async (args: string[]) => {
    if (args.join(" ") === "machine ls --json") return { code: 0, stdout: JSON.stringify({ machines: ms.filter(m => m.name).map(m => ({ name: m.name, id: links.get(m.name), session: "fixture", state: m.layout === "unavailable" ? "disconnected" : "connected" })) }) };
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify(terms.find(t => t.address === args[1])) };
    actions.push(["unexpected", "hc", args]); throw new Error("Unexpected fixture hc");
  },
}));
const { default: Artifacts } = await import("../../mods/artifacts/main.js");
const { PanelHost } = await import("../../mods/chat/panel.js");
const { default: TaskArtifacts } = await import("../../mods/task-artifacts/main.js");
const { default: PR } = await import("../../mods/task-pr/main.js");
const { threadIdentity } = await import("../../mods/chat/task-thread-state.js");
const baseline = typeof Artifacts.prototype.scope !== "function";

const want = (machine: string | null = null, at = wall, id = 1) => ({ space: machine ? machine + "/owner" : "owner", terminal: null,
  key: { machine, folder, slug, id }, task: "FIX-" + id, title: "Fixture task", at, open: true, historical: false, feature: null });
const select = (w: any) => {
  for (const s of ss) s.active = s.id === w.space;
  state.set("tasks.thread.bySpace", { [JSON.stringify([w.key.machine, w.space])]: w });
  state.set("tasks.thread.displayed", threadIdentity(w));
};
beforeEach(() => {
  c = new Clock(); lag = 30; ss = [{ id: "owner", machine: null, folder, active: true, tabs: [] }, { id: "vm/owner", machine: "vm", folder, active: false, tabs: [] }];
  ms = [{ name: null, layout: "ready" }, { name: "vm", layout: "ready" }]; terms = []; state = new Map();
  tree = layoutOf(); lists = new Map([["", [task()]], ["vm", [task()]]]); arts = new Map([["", [artifact()]], ["vm", [artifact(2)]]]);
  prRows = new Map([["", pr()], ["vm", pr()]]); failure = new Map(); links = new Map([["vm", "link-a"]]); storeIds = new Map();
  reads = []; actions = []; notices = []; watchOpens = []; watchResults = []; said = ""; prepares = rows = draws = pulls = 0;
  state.set("addons.off", ["insights"]); select(want());
  Date.now = () => wall + c.t;
});
afterEach(() => { Date.now = oldNow; built.length = 0; });
const words = (e: any): string => typeof e === "string" || typeof e === "number" ? String(e) : (e?.kids ?? []).map(words).join(" ");
const click = (id: string) => handler(byId(id), "on_click")!({}, c.cx);
const retained = (id: string) => handler(byId(id), "on_click")!;
const draw = (v: any) => { built.length = 0; draws++; return v.render(c.cx); };
function listPanel(watch = false) {
  const v: any = Object.create(Artifacts.prototype);
  if (!watch) v.watch = () => {};
  v.init({}, c.cx);
  v.query = { text: "", focuses: 0, value() { return this.text; }, set_value(v: string) { this.text = v; }, focus() { this.focuses++; } };
  const row = v.row.bind(v); v.row = (...args: any[]) => { rows++; return row(...args); };
  let prev = v.items;
  c.onframe = () => { if (v.items !== prev) { prepares++; prev = v.items; } draw(v); };
  draw(v);
  return v;
}
function detailPanel() {
  const h: any = new PanelHost(null, true), child: any = Object.create(TaskArtifacts.prototype);
  child.init({}, c.cx);
  const row = child.row.bind(child); child.row = (...args: any[]) => { rows++; return row(...args); };
  let prev = h.rec, prevList = state.get("tasks.thread.artifacts")?.list;
  c.onframe = () => {
    if (h.rec !== prev) { prepares++; prev = h.rec; }
    const published = state.get("tasks.thread.artifacts")?.list;
    if (published !== prevList) { if (JSON.stringify(published) !== JSON.stringify(prevList)) prepares++; prevList = published; }
    draw(h); draw(child);
  };
  draw(h); draw(child);
  return { h, child };
}
function prPanel() {
  const v: any = Object.create(PR.prototype); v.init({}, c.cx);
  let prev: any = null;
  c.onframe = () => { const res = baseline ? v.res : v.lane?.good?.data; if (res !== prev) { prepares++; prev = res; } draw(v);
    rows += built.filter(e => e.calls.some(([name, args]: any) => name === "id" && String(args[0]).startsWith("task-pr-check-"))).length; };
  draw(v); return v;
}
const reset = () => { reads.length = 0; c.notifications = c.frames = c.sharedWrites = prepares = rows = draws = 0; };
const stats = () => ({ reads: reads.length, prepares, notify: c.notifications, sharedWrites: c.sharedWrites, proxyFrames: c.frames, rowBuilds: rows, draws });
const listError = (v: any) => baseline ? v.error : v.lane.error;
const prData = (v: any) => baseline ? v.res : v.lane?.good?.data;
const taskArts = () => state.get("tasks.thread.artifacts")?.list;
const drain = async (ms = lag + c.frameDelay + 5) => c.run(c.t + ms);
const safe = () => expect(actions.filter(a => a[0] === "unexpected")).toEqual([]);

for (const delayed of [false, true]) test(`audit Artifacts 10s ${delayed ? "delayed" : "idle"}: overlap, failure, equal recovery`, async () => {
  c = new Clock(delayed ? 250 : 16); lag = delayed ? 750 : 30;
  const v = listPanel(); await drain(2 * lag + c.frameDelay + 5); reset();
  const start = c.t, timeline: any[] = [], frame = c.onframe;
  c.onframe = () => { frame(); timeline.push([c.t - start, v.items[0]?.version ?? 0, !!listError(v)]); };
  const load = () => v.load(c.cx);
  for (const ms of [0, 1000, 2000, 3000]) c.after(ms, load);
  c.after(3010, () => { arts.set("", [artifact(1, 2)]); load(); load(); });
  c.after(6000, () => { failure.set(":artifacts", "throw"); load(); });
  c.after(7500, () => { failure.clear(); load(); });
  c.after(9000, () => { failure.set(":artifacts", "nonzero"); arts.set("", [artifact(1, 3)]); load(); });
  await c.run(start + 10500);
  const latency = timeline.find(x => x[1] === 2)?.[0] - 3010;
  const recovered = timeline.some(x => x[0] >= 7500 && x[0] < 9000 && x[1] === 2 && !x[2]);
  console.log(JSON.stringify({ pane: "Artifacts", case: "audit", mode: delayed ? "delayed" : "idle", baseline,
    ...stats(), eventToVisibleMs: latency, recovered, timeline }));
  expect(v.items[0]?.version).toBe(2); expect(recovered).toBe(true);
  expect(reads).toHaveLength(8); expect(c.intervals.map(x => x.ms)).toEqual([4000, 60000]);
  expect(latency).toBe(delayed ? 1740 : 66); safe();
});

for (const delayed of [false, true]) test(`100 equal reads of 120 artifacts: ${delayed ? "delayed" : "idle"}`, async () => {
  c = new Clock(delayed ? 250 : 16); lag = delayed ? 750 : 30;
  arts.set("", Array.from({ length: 120 }, (_, i) => artifact(i + 1)));
  const v = listPanel(); await drain(2 * lag + c.frameDelay + 5); const original = v.items, first = v.items[0];
  v.query.set_value("Fixture"); reset(); const start = c.t;
  for (let i = 0; i < 100; i++) c.after(i * 1000, () => v.load(c.cx));
  await c.run(start + 101000);
  console.log(JSON.stringify({ pane: "Artifacts", case: "100 equal", mode: delayed ? "delayed" : "idle", baseline, ...stats(),
    sameItems: v.items === original, sameRow: v.items[0] === first, query: v.query.value() }));
  expect(reads).toHaveLength(100); expect(c.notifications).toBe(0); expect(c.frames).toBe(0); expect(rows).toBe(0); expect(v.items).toBe(original); safe();
});

for (const delayed of [false, true]) test(`task detail + artifact owner cadence: ${delayed ? "delayed" : "idle"}`, async () => {
  c = new Clock(delayed ? 250 : 16); lag = delayed ? 750 : 30;
  arts.set("", Array.from({ length: 120 }, (_, i) => artifact(i + 1)));
  const { h, child } = detailPanel(); await drain(3 * lag + c.frameDelay + 5);
  reset(); const start = c.t, timeline: any[] = [], frame = c.onframe, interval = c.intervals.find(x => x.ms === 3000)!;
  c.onframe = () => { frame(); timeline.push([c.t - start, h.rec?.state ?? null, taskArts()?.[0]?.v ?? null, !!h.recordLane?.error]); };
  for (let i = 1; i <= 15; i++) c.after(i * 3000, () => interval.fn(c.cx));
  c.after(6010, () => lists.set("", [task("running")]));
  c.after(18010, () => arts.set("", [artifact(1, 2), ...arts.get("")!.slice(1)]));
  c.after(24010, () => failure.set(":task", "malformed"));
  c.after(30010, () => failure.clear());
  await c.run(start + 47000);
  const taskLatency = timeline.find(x => x[1] === "running")?.[0] - 6010;
  const artifactLatency = timeline.find(x => x[2] === 2)?.[0] - 18010;
  console.log(JSON.stringify({ pane: "Task detail + artifacts", case: "45s cadence", mode: delayed ? "delayed" : "idle", baseline,
    ...stats(), taskReads: reads.filter(x => x.kind === "task").length, artifactReads: reads.filter(x => x.kind === "task-artifacts").length,
    taskLatency, artifactLatency, timeline }));
  expect(reads.filter(x => x.kind === "task")).toHaveLength(15);
  expect(timeline.some(x => x[1] === "running" && x[3])).toBe(true);
  expect(h.rec?.state).toBe("running"); expect(taskArts()?.[0]?.v).toBe(2);
  expect(c.intervals.map(x => x.ms).sort()).toEqual([3000, 60000].sort()); safe();
});

for (const delayed of [false, true]) test(`PR shown and 30s cadence: ${delayed ? "delayed" : "idle"}`, async () => {
  c = new Clock(delayed ? 250 : 16); lag = delayed ? 750 : 30;
  tree = layoutOf("tasks-thread-pr");
  const w = want(), identity = threadIdentity(w);
  state.set("tasks.thread.where", { identity, selection: JSON.stringify([identity, w.at]), terminal: null, ref: w.task,
    folder, machine: null, branch: "fixture-branch", pr: task().pr, recordSource: [null, [store("", "task"), null]],
    created: task().created, recordStatus: { hasGood: true, phase: "ready" }, recordAuthority: [1, 1] });
  const v = prPanel(); await drain(); reset(); const start = c.t, timeline: any[] = [], frame = c.onframe;
  c.onframe = () => { frame(); timeline.push([c.t - start, prData(v)?.pr?.state ?? null, !!(baseline ? v.res?.error : v.lane?.error)]); };
  const auto = c.intervals.find(x => x.ms === 30000)!;
  c.after(30000, () => auto.fn(c.cx)); // identical
  c.after(60000, () => { prRows.set("", pr("MERGED")); auto.fn(c.cx); });
  c.after(90000, () => { failure.set(":pr", "throw"); auto.fn(c.cx); });
  c.after(120000, () => { failure.clear(); auto.fn(c.cx); });
  c.after(150000, () => { tree = layoutOf("tasks-thread-pr", true); auto.fn(c.cx); });
  await c.run(start + 152000);
  console.log(JSON.stringify({ pane: "PR", case: "shown + 30s", mode: delayed ? "delayed" : "idle", baseline, ...stats(),
    eventToVisibleMs: timeline.find(x => x[1] === "merged")?.[0] - 60000, timeline }));
  expect(reads).toHaveLength(4); expect(timeline.some(x => x[1] === "merged" && x[2])).toBe(true);
  expect(prData(v)?.pr?.state).toBe("merged"); expect(c.intervals.map(x => x.ms)).toEqual([30000]); safe();
});

test.skipIf(baseline)("artifact manual burst, malformed/partial/nonzero/empty, filter, scope and retained callbacks", async () => {
  const v = listPanel(); await drain();
  const original = v.items, q = v.query, focus = v.listFocus;
  q.set_value("Fixture");
  draw(v); const old = retained("art-fixture-0001");
  for (const problem of ["malformed", "partial", "schema", "nonzero"]) {
    failure.set(":artifacts", problem);
    v.load(c.cx); await drain();
    expect(v.items).toBe(original); expect(listError(v)).toBeTruthy(); expect(words(draw(v))).toContain("Last verified data");
    failure.clear(); v.load(c.cx); await drain(); expect(v.items).toBe(original); expect(listError(v)).toBeNull();
  }
  old({}, c.cx); await drain(); expect(pulls).toBe(0); expect(actions).toEqual([]);
  reset(); draw(v); click("art-refresh"); click("art-refresh"); click("art-refresh");
  await drain(3 * lag + 100); expect(reads).toHaveLength(2);
  expect(v.query).toBe(q); expect(v.listFocus).toBe(focus); expect(q.value()).toBe("Fixture");
  v.load(c.cx); await c.flush(); select(want("vm")); draw(v); await drain(2 * lag + 100);
  expect(v.items[0].id).toBe(artifact(2).id);
  // A relink during the read cannot replace good old-machine information
  // with data from that link, and does retire the old source.
  v.load(c.cx); await c.flush(); links.set("vm", "link-b"); await drain();
  expect(v.lane.error).toBeTruthy(); expect(v.items).toEqual([]);
  v.load(c.cx); await drain(); expect(v.items[0].id).toBe(artifact(2).id);
  arts.set("vm", []); v.load(c.cx); await drain(); expect(words(draw(v))).toContain("No artifacts.");
  v.close(); expect(v.lane.disposed).toBe(true); safe();
});

test("large artifact index pages preserve exact rows, last-good state, filter and open authority", async () => {
  const inventory = Array.from({ length: 107 }, (_, i) => ({ ...artifact(i + 1, 2), task: `FIX-${i + 1}` }));
  arts.set("", inventory);
  const v = listPanel(); await drain();
  const original = v.items, focus = v.listFocus, input = v.query, scrolls: number[] = [];
  v.listScroll = { scroll_to_item: (i: number) => scrolls.push(i), release() {} };
  const ids = () => built.flatMap(e => e.calls.filter(([n, a]: any) => n === "id" && /^art-fixture-/.test(a[0])).map(([, a]: any) => a[0]));
  const want = (start: number, end: number) => inventory.slice(start, end).map(a => `art-${a.id}`);
  draw(v); expect(ids()).toEqual(want(0, 40));
  expect(handler(byId("art-page-prev"), "on_click")).toBeUndefined();
  const staleNext = retained("art-page-next");
  click("art-page-next"); draw(v); expect(ids()).toEqual(want(40, 80));
  staleNext({}, c.cx); draw(v); expect(ids()).toEqual(want(40, 80));
  // Keyboard as well as pointer navigation, then an exact last-page open.
  handler(byId("art-page-last"), "on_key_down")!({ keystroke: "enter" }, c.cx); draw(v);
  expect(ids()).toEqual(want(80, 107)); expect(words(draw(v))).toContain("Items 81–107 of 107");
  const retainedOpen = retained(want(106, 107)[0]);
  const scrollCount = scrolls.length;
  await drain(); reset(); v.load(c.cx); await drain();
  expect(v.items).toBe(original); expect(c.notifications).toBe(0); expect(scrolls.length).toBe(scrollCount);
  draw(v); expect(ids()).toEqual(want(80, 107));
  failure.set(":artifacts", "partial"); v.load(c.cx); await drain(); draw(v);
  expect(ids()).toEqual(want(80, 107)); expect(words(draw(v))).toContain("Last verified data");
  expect(handler(byId(want(106, 107)[0]), "on_click")).toBeUndefined();
  retainedOpen({}, c.cx); await drain(); expect(pulls).toBe(0);
  click("art-page-prev"); draw(v); expect(ids()).toEqual(want(40, 80));
  failure.clear(); v.load(c.cx); await drain(); draw(v);
  expect(v.items).toBe(original); expect(ids()).toEqual(want(40, 80));
  click("art-page-last"); draw(v); click(want(106, 107)[0]); await drain(6 * lag + 100);
  const opened = actions.find(a => a[0] === "overlay")[1].layout.children[0].content.props.artifact;
  expect(opened.id).toBe(inventory[106].id); expect(opened.version).toBe(2);
  const stalePager = retained("art-page-prev");
  input.set_value("FIX-107"); draw(v); expect(ids()).toEqual(want(106, 107));
  expect(byId("art-pager")).toBeUndefined(); stalePager({}, c.cx);
  input.set_value(""); draw(v); expect(ids()).toEqual(want(0, 40));
  expect(v.query).toBe(input); expect(v.listFocus).toBe(focus);
  click("art-page-last"); draw(v);
  arts.set("", inventory.slice(0, 45)); v.load(c.cx); await drain(); draw(v);
  expect(ids()).toEqual(want(40, 45)); expect(words(draw(v))).toContain("Items 41–45 of 45");
  click("art-all"); await drain(2*lag+100); draw(v); expect(ids()).toEqual(want(0, 40));
  expect(scrolls.every(i => i === 0)).toBe(true);
  v.close(); expect(v.lane.disposed).toBe(true); safe();
});

test("This workspace filter excludes same-folder siblings, resolves exact legacy task proof, and fences stale row opens", async () => {
  ss.push({id:"sibling",machine:null,folder,active:false,tabs:[]});
  const direct={...artifact(1),space:"owner",task:null,taskKey:null};
  const other={...artifact(2),space:"sibling",task:null,taskKey:null};
  const legacy={...artifact(3),space:null,task:null,taskKey:null};
  const unknown={...artifact(4),space:null,task:null,taskKey:null};
  const outside={...artifact(5),space:"owner",task:null,taskKey:null,folder:"/fixture/worktree"};
  arts.set("",[direct,other,legacy,unknown,outside]);
  lists.set("",[task("done",{proof:{id:legacy.id}})]);
  const v=listPanel();await drain(2*lag+100);draw(v);expect(v.items).toHaveLength(5);
  click("art-all");await drain(4*lag+100);draw(v);
  expect(v.items.map(a=>a.id)).toEqual([direct.id,legacy.id,outside.id]);expect(words(draw(v))).toContain("This workspace");expect(words(draw(v))).toContain("1 artifact without a verified workspace");
  const oldRow=retained(`art-${direct.id}`);
  v.page=2;v.load(c.cx);await c.flush();select({...want(),space:"sibling"});draw(v);
  expect(v.items).toEqual([]);expect(v.page).toBe(0);
  oldRow({},c.cx);await drain(5*lag+100);draw(v);expect(v.items.map(a=>a.id)).toEqual([other.id]);expect(pulls).toBe(0);
  const oldSibling=retained(`art-${other.id}`);
  // A task source failure keeps a clearly stale last verified scoped view,
  // while selecting a new workspace disposes all its previous rows.
  failure.set(":artifact-owners","partial");v.load(c.cx);await drain(2*lag+100);draw(v);expect(v.lane.error).toBeTruthy();expect(handler(byId(`art-${other.id}`),"on_click")).toBeUndefined();
  oldSibling({},c.cx);await drain(2*lag+100);expect(pulls).toBe(0);
  select(want());draw(v);await drain(2*lag+100);expect(v.items).toEqual([]);expect(v.lane.error).toBeTruthy();
  failure.clear();v.load(c.cx);await drain(2*lag+100);draw(v);expect(v.items.map(a=>a.id)).toEqual([direct.id,legacy.id,outside.id]);
  // A changed task binding before polling makes the old row inert even if
  // its artifact record is byte-identical.
  click(`art-${legacy.id}`);await drain(8*lag+100);
  const opened=actions.find(a=>a[0]==="overlay")[1].layout.children[0].content.props.artifact;
  expect(opened.id).toBe(legacy.id);expect(opened.space).toBe("owner");expect(pulls).toBe(1);
  draw(v);const openLegacy=retained(`art-${legacy.id}`);
  lists.set("",[task("done",{space:"sibling",proof:{id:legacy.id}})]);openLegacy({},c.cx);await drain(6*lag+100);expect(pulls).toBe(1);
  v.close();safe();
});

test("artifact word filtering still covers publisher, title, task, home alias and full folder path", () => {
  const v: any = Object.create(Artifacts.prototype), people = new Map([["worker", "Fixture Agent"], ["vm/worker", "Other Agent"]]);
  const a = { ...artifact(), publisher: "worker", task: "FIX-88", folder: "/fixture" };
  const found = (text: string, machine: string | null = null) => v.found(a, text.toLowerCase().split(/\s+/), { people, machine, homePath: "/fixture" });
  v.all = true;
  expect(found("FIX-88 agent ~")).toBe(true); expect(found("/fixture Fixture")).toBe(true);
  expect(found("Other fix-88", "vm")).toBe(true); expect(found("Other fix-88")).toBe(false);
  v.all = false;
  expect(found("FIX-88 agent")).toBe(true); expect(found("~")).toBe(false); expect(found("/fixture")).toBe(false);
});

test.skipIf(baseline)("one task-artifact owner, equal/error recovery, manual refresh and stale Review and artifact callbacks", async () => {
  const { h, child } = detailPanel(); await drain(3 * lag + 100);
  const original = taskArts(), record = h.rec;
  draw(h); const review = retained("thread-accept");
  draw(child); const open = retained("task-art-fixture-0001");
  expect(original).toHaveLength(1);
  failure.set(":task", "nonzero"); h.loadTask(null, c.cx); await drain();
  expect(h.rec).toBe(record); expect(h.recordLane.error).toBeTruthy();
  expect(taskArts()).toEqual(original); expect(words(draw(child))).toContain("Last verified data");
  review({}, c.cx); open({}, c.cx); await drain(); expect(actions).toEqual([]);
  failure.clear(); h.loadTask(null, c.cx); await drain();
  expect(h.rec).toBe(record); expect(h.recordLane.error).toBeNull();
  draw(child); click("task-art-refresh"); draw(h); await drain(3 * lag + 100);
  expect(state.get("tasks.thread.artifacts").status.phase).toBe("ready");
  expect(taskArts()).toEqual(original); expect(c.intervals.map(x => x.ms).sort()).toEqual([3000, 60000].sort());
  review({}, c.cx); open({}, c.cx); await drain(); expect(actions).toEqual([]); // old authority not revived
  draw(h); const freshReview = retained("thread-accept");
  // Record changes before polling catches up. Dispatch re-reads the exact task.
  lists.set("", [task("running")]); freshReview({}, c.cx); await drain();
  expect(actions).toEqual([]);
  lists.set("", [task()]); h.loadTask(null, c.cx); await drain();
  draw(h); click("thread-accept"); await drain(3 * lag + 100);
  expect(actions.filter(a => a[0] === "overlay")).toHaveLength(1);
  expect(actions[0][1].mod).toBe("accept-card"); // inert dialog only, no accept command
  failure.set(":task-artifacts", "partial"); draw(child); click("task-art-refresh"); draw(h); await drain(3 * lag + 100);
  expect(taskArts()).toEqual(original); expect(state.get("tasks.thread.artifacts").status.phase).toBe("stale");
  failure.clear(); arts.set("", []); draw(child); click("task-art-refresh"); draw(h); await drain(3 * lag + 100);
  expect(taskArts()).toEqual([]); expect(words(draw(child))).toContain("No artifacts yet");
  await h.close(c.cx); child.close(); safe();
});

test.skipIf(baseline)("a working task opens its exact draft plan from the task header", async () => {
  lists.set("", [task("running", { kind: "plan", planning: { revisions: [{ revision: 1 }] } })]);
  const { h, child } = detailPanel(); await drain(3 * lag + 100);
  draw(h); click("thread-accept"); await drain(3 * lag + 100);
  const opened = actions.filter(a => a[0] === "overlay");
  expect(opened).toHaveLength(1);
  expect(opened[0][1].mod).toBe("accept-card");
  expect(opened[0][1].props).toMatchObject({
    key: "fixture#1",
    planning: { kind: "plan", phase: "draft", revision: 1 },
  });
  await h.close(c.cx); child.close(); safe();
});

test.skipIf(baseline)("the task header restores Review and offers Close on an older local Feature", async () => {
  const feature = "legacy-feature";
  state.set("workspace.features", [{ id: feature, space: "owner" }]);
  select({ ...want(), feature });
  lists.set("", [task("ready", { feature })]);
  const { h, child } = detailPanel(); await drain(3 * lag + 100);
  draw(h);
  click("thread-accept"); await drain(3 * lag + 100);
  expect(actions.at(-1)?.[1]).toMatchObject({ mod: "accept-card", props: { key: "fixture#1", feature } });
  draw(h);
  const oldClose = retained("thread-close");
  oldClose({}, c.cx); await drain(3 * lag + 100);
  expect(actions.at(-1)?.[1]).toMatchObject({ mod: "tasks-menu", props: { menu: "close-task", key: "fixture#1", completed: false } });
  lists.set("", [task("done", { feature, archived: 1 })]);
  const before = actions.length;
  oldClose({}, c.cx); await drain(3 * lag + 100);
  expect(actions).toHaveLength(before);
  h.loadTask(null, c.cx); await drain(3 * lag + 100);
  draw(h); click("thread-close"); await drain(3 * lag + 100);
  expect(actions.at(-1)?.[1]).toMatchObject({ mod: "tasks-menu", props: { menu: "close-task", key: "fixture#1", completed: true } });
  await h.close(c.cx); child.close(); safe();
});

test.skipIf(baseline)("new task/owner selection fences late record and artifact results; selected task key cannot be reused", async () => {
  const { h, child } = detailPanel(); await drain(3 * lag + 100);
  const oldLane = h.recordLane, oldArts = h.artsLane;
  h.loadTask(null, c.cx, true, true); await c.flush();
  select(want("vm", wall + 1)); draw(h); await drain(4 * lag + 100);
  expect(oldLane.disposed).toBe(true); expect(oldArts.disposed).toBe(true);
  expect(h.rec.machine).toBe("vm"); expect(taskArts()?.[0].id).toBe(artifact(2).id);
  lists.set("vm", [task("ready", { created: wall - 300 })]); h.loadTask(null, c.cx); await drain();
  expect(h.rec).toBeNull(); expect(h.recordLane.error).toContain("different task"); expect(taskArts()).toBeUndefined();
  expect(words(draw(child))).not.toContain("No artifacts yet");
  select(want("vm", wall + 2)); draw(h); await drain(4 * lag + 100);
  expect(h.rec.created).toBe(wall - 300);
  lists.set("vm", []); h.loadTask(null, c.cx); await drain(); expect(h.rec).toBeNull(); expect(h.recordLane.phase).toBe("ready");
  expect(words(draw(child))).toContain("task record no longer exists"); safe();
});

test.skipIf(baseline)("PR partial, equal recovery and retained GitHub link; genuine absent branch and scope change", async () => {
  tree = layoutOf("tasks-thread-pr");
  const { h } = detailPanel(); await drain(3 * lag + 100); const v = prPanel(); await drain();
  const old = prData(v); draw(v); const link = retained("task-pr-open");
  for (const f of ["partial", "malformed", "nonzero"]) {
    failure.set(":pr", f); v.refresh(c.cx, true); await drain();
    expect(prData(v)).toBe(old); expect(words(draw(v))).toContain("Last verified data");
    failure.clear(); v.refresh(c.cx, true); await drain(); expect(prData(v)).toBe(old); expect(v.lane.phase).toBe("ready");
  }
  link({}, c.cx); await drain(); expect(actions).toEqual([]);
  draw(v); click("task-pr-open"); await drain(3 * lag + 100);
  expect(actions).toContainEqual(["url", pr().url]);
  const before = actions.length; draw(v); const stale = retained("task-pr-copy");
  lists.set("", [task("ready", { pr: { number: 13, repo: "fixture/repo", url: pr("OPEN", 13).url } })]);
  stale({}, c.cx); await drain(3 * lag + 100); expect(actions.length).toBe(before);
  h.loadTask(null, c.cx); await drain(); draw(v); prRows.set("", pr("OPEN", 13)); v.refresh(c.cx, true); await drain(2 * lag + 100);
  expect(prData(v)?.pr?.number).toBe(13);
  lists.set("", [task("ready", { pr: null })]); h.loadTask(null, c.cx); await drain(); draw(v);
  failure.set(":pr", "absent"); v.refresh(c.cx, true); await drain(2 * lag + 100);
  expect(prData(v)?.why).toBe("This task has no pull request."); safe();
});

test.skipIf(baseline)("local workspace ownership polls no more than every 30s; remote keeps 4s cadence; first failure is not empty", async () => {
  failure.set(":artifacts", "partial");
  const v = listPanel(); await drain();
  expect(words(draw(v))).toContain("Not read");
  expect(words(draw(v))).not.toContain("No artifacts.");
  failure.clear(); v.load(c.cx); await drain();
  const all = v.lane; draw(v); click("art-all"); await drain(2*lag+100);
  expect(all.disposed).toBe(true); expect(v.all).toBe(false); expect(v.items).toHaveLength(1);
  const auto = c.intervals.find(x => x.ms === 4000)!; reset();
  auto.fn(c.cx); await drain(2*lag+100); expect(reads).toHaveLength(0);
  await drain(30000); auto.fn(c.cx); await drain(2*lag+100); expect(reads.map(r=>r.kind)).toEqual(["artifacts","artifact-owners"]);
  reset(); select(want("vm")); auto.fn(c.cx); await drain(2*lag+100);
  expect(v.items[0].id).toBe(artifact(2).id);
  auto.fn(c.cx); await drain(2*lag+100); expect(reads).toHaveLength(4);
  expect(reads.map(r => r.machine)).toEqual(["vm", "vm", "vm", "vm"]); safe();
});

test.skipIf(baseline)("remote record is every fourth 3s tick, artifacts remain >=15s; equal reconnect retains data", async () => {
  select(want("vm"));
  const { h } = detailPanel(); await drain(3 * lag + 100);
  const interval = c.intervals.find(x => x.ms === 3000)!; reset(); const start = c.t;
  for (let i = 1; i <= 12; i++) c.after(i * 3000, () => interval.fn(c.cx));
  await c.run(start + 37000);
  expect(reads.filter(x => x.kind === "task").map(x => x.at - start)).toEqual([12000, 24000, 36000]);
  expect(reads.filter(x => x.kind === "task-artifacts")).toHaveLength(1);
  const record = h.rec, list = taskArts();
  ms.find(m => m.name === "vm").layout = "unavailable";
  h.loadTask(null, c.cx); await drain();
  expect(h.rec).toBe(record); expect(h.recordLane.error).toBeTruthy(); expect(taskArts()).toEqual(list);
  ms.find(m => m.name === "vm").layout = "ready";
  h.loadTask(null, c.cx); await drain();
  expect(h.rec).toBe(record); expect(h.recordLane.phase).toBe("ready");
  safe();
});

test.skipIf(baseline)("record and header-owned artifacts coalesce independent manual bursts", async () => {
  const { h } = detailPanel(); await drain(3 * lag + 100); reset();
  h.loadTask(null, c.cx, true); h.loadTask(null, c.cx, true); h.loadTask(null, c.cx, true);
  await drain(4 * lag + 100); expect(reads.filter(x => x.kind === "task")).toHaveLength(2);
  expect(reads.filter(x => x.kind === "task-artifacts")).toHaveLength(0);
  reset(); h.loadArts(h.rec, null, c.cx, true); h.loadArts(h.rec, null, c.cx, true); h.loadArts(h.rec, null, c.cx, true);
  await drain(4 * lag + 100); expect(reads.filter(x => x.kind === "task-artifacts")).toHaveLength(2);
  expect(reads.filter(x => x.kind === "task")).toHaveLength(0);
  expect(h.artsLane.phase).toBe("ready"); expect(actions).toEqual([]); safe();
});

test.skipIf(baseline)("PR only reads on its actual layout child; manual overlap and late selection are fenced", async () => {
  tree = layoutOf("tasks-thread-pr", true);
  const { h } = detailPanel(); await drain(3 * lag + 100); const v = prPanel(); reset();
  const testHidden = async (mutate: (t: any) => void) => {
    tree = layoutOf("tasks-thread-pr"); mutate(tree); v.refresh(c.cx, true); await drain();
  };
  await testHidden(t => t.children[0].hidden = true);
  await testHidden(t => t.children[0].children[0].active = "files");
  await testHidden(t => t.children[0].children[0].children[0].active = "tasks-list");
  await testHidden(t => t.children[0].children[0].children[0].children[0].children[0].active = "tasks-thread-chat");
  expect(reads).toHaveLength(0);
  tree = layoutOf("tasks-thread-pr");
  draw(v); await drain(); expect(reads).toHaveLength(1);
  reset(); draw(v); click("task-pr-refresh"); click("task-pr-refresh"); click("task-pr-refresh");
  await drain(4 * lag + 100); expect(reads).toHaveLength(2);
  const old = v.lane; v.refresh(c.cx, true); await c.flush();
  select(want("vm", wall + 1)); draw(h); draw(v); await drain(5 * lag + 100);
  expect(old.disposed).toBe(true); expect(prData(v)?.pr?.number).toBe(12);
  expect(v.key).toContain("vm"); expect(actions).toEqual([]); safe();
});

test.skipIf(baseline)("actual list row opens its verified viewer; switching while pulling cannot open the retired row", async () => {
  const v = listPanel(); await drain(); draw(v); click("art-fixture-0001");
  await drain(6 * lag + 100); expect(actions.filter(a => a[0] === "overlay")).toHaveLength(1);
  expect(actions.find(a => a[0] === "overlay")[1].layout.children[0].content.props.artifact.id).toBe(artifact().id);
  actions.length = 0; draw(v); const oldPulls = pulls; click("art-fixture-0001");
  await c.run(c.t + lag + 1); expect(pulls).toBe(oldPulls + 1);
  select(want("vm")); draw(v); await drain(6 * lag + 100);
  expect(actions).toEqual([]); expect(v.items[0].id).toBe(artifact(2).id); safe();
});

test.skipIf(baseline)("actual task-artifact row verifies task membership and viewer; delayed pull cannot follow a later task", async () => {
  const { h, child } = detailPanel(); await drain(3 * lag + 100); draw(child); click("task-art-fixture-0001");
  await drain(8 * lag + 100); expect(actions.filter(a => a[0] === "overlay")).toHaveLength(1);
  expect(actions.find(a => a[0] === "overlay")[1].layout.children[0].content.props.artifact.id).toBe(artifact().id);
  actions.length = 0; draw(child); const oldPulls = pulls; click("task-art-fixture-0001");
  await c.run(c.t + 2 * lag + 1); expect(pulls).toBe(oldPulls + 1);
  select(want("vm", wall + 1)); draw(h); draw(child); await drain(8 * lag + 100);
  expect(actions).toEqual([]); expect(taskArts()?.[0].id).toBe(artifact(2).id); safe();
});

for (const delayed of [false, true]) test(`100 equal task record reads / 120 task artifacts: ${delayed ? "delayed" : "idle"}`, async () => {
  c = new Clock(delayed ? 250 : 16); lag = delayed ? 750 : 30;
  arts.set("", Array.from({ length: 120 }, (_, i) => artifact(i + 1)));
  const { h } = detailPanel(); await drain(3 * lag + c.frameDelay + 5);
  const record = h.rec, list = taskArts(); reset(); const start = c.t;
  for (let i = 1; i <= 100; i++) c.after(i * 3000, () => h.loadTask(null, c.cx));
  await c.run(start + 303000);
  console.log(JSON.stringify({ pane: "Task detail + artifacts", case: "100 equal", mode: delayed ? "delayed" : "idle", baseline,
    ...stats(), taskReads: reads.filter(x => x.kind === "task").length, artifactReads: reads.filter(x => x.kind === "task-artifacts").length,
    sameRecord: h.rec === record, sameList: taskArts() === list }));
  expect(reads.filter(x => x.kind === "task")).toHaveLength(100);
  expect(prepares).toBe(0); expect(c.notifications).toBe(0); expect(c.frames).toBe(0); expect(rows).toBe(0);
  expect(h.rec).toBe(record); expect(taskArts()).toBe(list); safe();
});

for (const delayed of [false, true]) test(`100 equal PR reads / 120 check rows: ${delayed ? "delayed" : "idle"}`, async () => {
  c = new Clock(delayed ? 250 : 16); lag = delayed ? 750 : 30;
  tree = layoutOf("tasks-thread-pr");
  const w = want(), identity = threadIdentity(w);
  state.set("tasks.thread.where", { identity, selection: JSON.stringify([identity, w.at]), terminal: null, ref: w.task,
    folder, machine: null, branch: "fixture-branch", pr: task().pr, recordSource: [null, [store("", "task"), null]],
    created: task().created, recordStatus: { hasGood: true, phase: "ready" }, recordAuthority: [1, 1] });
  prRows.set("", { ...pr(), statusCheckRollup: Array.from({ length: 120 }, (_, i) => ({ ...pr().statusCheckRollup[0], name: "Check " + i })) });
  const v = prPanel(); await drain(); const original = prData(v); reset(); const start = c.t;
  for (let i = 1; i <= 100; i++) c.after(i * 30000, () => v.refresh(c.cx));
  await c.run(start + 3003000);
  console.log(JSON.stringify({ pane: "PR", case: "100 equal", mode: delayed ? "delayed" : "idle", baseline, ...stats(),
    sameData: prData(v) === original }));
  expect(reads).toHaveLength(100); expect(prepares).toBe(0); expect(c.notifications).toBe(0);
  expect(c.frames).toBe(0); expect(rows).toBe(0); expect(prData(v)).toBe(original); safe();
});

test.skipIf(baseline)("task body passes its exact retained root mount to a new nested Chat, not the worker's terminal pane", async () => {
  const body: any = new PanelHost(null, false), created: any[] = [];
  const mount = { kind: "layout", slot: "tasks-thread-chat" };
  body.presentationMount = mount;
  const w = { ...want(), terminal: "synthetic-worker" }; select(w);
  await body.swap(w, { ...c.cx, new: (_Chat: any, props: any) => { created.push(props); return { release() {} }; } });
  expect(created).toHaveLength(1); expect(created[0].presentationMount).toBe(mount);
  expect(created[0]).toMatchObject({ inner: true, thread: true, terminal: w.terminal });
  const other = { ...want(null, wall + 1, 2), terminal: "other-worker" }; select(other);
  // A replaced selection cannot instantiate another Chat with the old worker.
  await body.swap(w, { ...c.cx, new: () => { throw Error("obsolete body was instantiated"); } });
  expect(created).toHaveLength(1);expect(actions).toEqual([]);
});
