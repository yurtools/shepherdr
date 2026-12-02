// Actual Files controller and native description builders, inert host.
// The first two replays preserve SHEP-107 audit.mjs's exact schedule,
// delays and event at 3010ms. Copy into a clean accepted-base archive for
// the before run (the legacy wire intentionally lacks the new end marker).
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiBase, fakeGpuiKit, built, byId, handler } from "../../service/fake-gpui";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

class Clock {
  t = 0; jobs: any[] = []; errors: any[] = []; pendingFrame = false;
  notifications = 0; frames = 0; intervals: { ms: number, fn: Function }[] = [];
  suspended = false; mounted = true; onframe = () => {};
  constructor(public delay = 16) {}
  after(ms: number, fn: Function) {
    const j = { at: this.t + ms, fn }; this.jobs.push(j);
    return { cancel: () => { j.fn = () => {}; } };
  }
  read(ms: number, result: any) { return new Promise((res, rej) => this.after(ms, () => result instanceof Error ? rej(result) : res(result))); }
  notify() {
    this.notifications++;
    if (this.mounted && !this.pendingFrame) {
      this.pendingFrame = true;
      this.after(this.delay, () => { this.pendingFrame = false; if (this.mounted) { this.frames++; this.onframe(); } });
    }
  }
  cx: any = {
    notify: () => this.notify(), stop_propagation() {},
    spawn: (fn: Function) => this.suspended ? undefined : Promise.resolve(fn(this.cx)).catch(e => this.errors.push(e)),
    timer: { every: (ms: number, fn: Function) => this.intervals.push({ ms, fn }) },
  };
  async flush() { for (let i = 0; i < 120; i++) await Promise.resolve(); }
  async run(to: number) {
    let steps = 0;
    for (;;) {
      await this.flush(); this.jobs.sort((a, b) => a.at - b.at);
      const j = this.jobs[0];
      if (!j || j.at > to) break;
      if (++steps > 10000) throw Error("fixture runaway");
      this.jobs.shift(); this.t = j.at; j.fn();
    }
    this.t = to; await this.flush();
    if (this.errors.length) throw this.errors[0];
  }
}

const oldNow = Date.now, wall = 1780000000000;
const t = new Proxy({}, { get: (_, name) => String(name) });
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const nonrepo = { code: 128, stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git\n" };
const err = { code: 1, stdout: "", stderr: "fixture error" };
const file = (name: string) => ({ name, dir: false });
const dir = (name: string) => ({ name, dir: true });
const space = (folder = "/synthetic", machine: string | null = null, id = "owner") =>
  ({ id, folder, machine, name: "Fixture", active: true, tabs: [{ id: id + "-tab", active: true }] });
let c: Clock, wait: number, linkWait: number, active: any, machineState: string, link: string;
let trees: Map<string, any[]>, faults: Map<string, any>, git: Map<string, any>, gitHints: Map<string, string>, gitFault: any;
let shared: Map<string, any>, storage: Map<string, string>, calls: any[], actions: any[], overlays: any[];
let watchCount: number, watchPeak: number, watchActive: number, watchResolve: ((v: any) => void) | null, prepares: number, rowBuilds: number, draws: number;
let activeReads: Map<string, number>, peakReads: number, opened: any[], focus: any;

const source = (path: string, on: string | null = null) => `${on ?? ""}:${path}`;
const put = (path: string, rows: any[], on: string | null = null) => trees.set(source(path, on), rows);
const wire = (rows: any[], hint?: string) => rows.map(row => (row.dir ? "d" : "f") + "\0" + row.name + "\0").join("") + (baseline ? "" : (hint ? "git\0" + hint + "\0" : "") + "end\0");

mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({
  spaces: () => active ? [active] : [], focused: () => focus, panes: () => opened, theme: () => t,
  machines: () => [{ name: null, layout: "ready" }, { name: "remote", layout: machineState }, { name: "other", layout: "ready" }],
  window: () => ({ platform: "linux" }), appHome: () => "/fixture/never-read",
  shared: (k: string) => shared.get(k), setShared: (k: string, v: any) => { shared.set(k, v); actions.push(["shared", k, v]); },
  run: (name: string, args: any) => actions.push([name, args]),
  openOverlay: (spec: any) => overlays.push(spec), pickFolder: () => { throw Error("Unexpected folder picker"); },
  hc: async (args: string[]) => {
    if (args.join(" ") !== "machine ls --json") throw Error("Unexpected hc");
    calls.push({ at: c.t, kind: "link" });
    return c.read(linkWait, ok(JSON.stringify({ machines: [{ name: "remote", id: link, state: machineState === "unavailable" ? "disconnected" : "connected", session: "fixture" },
      { name: "other", id: "other-id", state: "connected", session: "fixture" }] })));
  },
  watchFolder: (path: string) => {
    watchCount++; watchPeak = Math.max(watchPeak, ++watchActive);
    calls.push({ at: c.t, kind: "watch", path });
    let done = false, resolve!: (v: any) => void;
    const p: any = new Promise(r => { resolve = r; });
    const settle = (v: any) => { if (!done) { done = true; watchActive--; resolve(v); } };
    watchResolve = settle;
    p.cancel = () => settle([]);
    return p;
  },
  exec: async (bin: string, args: string[], opts: any) => {
    const on = opts?.on ?? null;
    if (bin === "sh" && args[0] === "-c" && args[2] === "files") {
      const path = args[3], k = source(path, on);
      calls.push({ at: c.t, kind: "dir", path, on });
      const n = (activeReads.get(k) ?? 0) + 1; activeReads.set(k, n); peakReads = Math.max(peakReads, n);
      try { return await c.read(wait, faults.get(k) ?? ok(wire(trees.get(k) ?? [], args[4] === "git" ? gitHints.get(k) ?? (git.has(k) ? "present" : "absent") : undefined))); }
      finally { activeReads.set(k, (activeReads.get(k) ?? 1) - 1); }
    }
    if (bin === "git") {
      const k = source(opts.cwd, on), marks = git.get(k);
      if (args[0] === "rev-parse") { calls.push({ at: c.t, kind: "top", on }); return c.read(1, marks === undefined ? nonrepo : ok(opts.cwd + "\n")); }
      if (args[0] === "--no-optional-locks" && args.includes("status") && args.includes("-z")) {
        calls.push({ at: c.t, kind: "marks", on }); return c.read(1, gitFault ?? ok(marks));
      }
    }
    // Record intended navigation, never actually dispatch any host process.
    if (bin === "herdr-app" && args[0] === "do") {
      actions.push([args[1], JSON.parse(args[2])]); return ok('{"pane":"new-document"}');
    }
    throw Error("Unexpected fixture exec " + bin);
  },
}));
const { default: Files } = await import("../../mods/workspace-files/main.js");
const baseline = typeof (Files.prototype as any).scan !== "function";
const readers: any = baseline ? null : await import("../../mods/workspace-files/tree-read.js");

beforeEach(() => {
  c = new Clock(); wait = 30; linkWait = 1; active = space(); machineState = "ready"; link = "remote-id";
  trees = new Map(); faults = new Map(); git = new Map(); gitHints = new Map(); gitFault = null; shared = new Map(); storage = new Map();
  calls = []; actions = []; overlays = []; watchCount = watchPeak = watchActive = 0; watchResolve = null;
  prepares = rowBuilds = draws = peakReads = 0; activeReads = new Map();
  opened = [{ pane: "document", tab: "owner-tab", mod: "workspace-document", focused: true }]; focus = { space: "owner", tab: "owner-tab" };
  globalThis.localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) } as Storage;
  Date.now = () => wall + c.t;
});
afterEach(() => { Date.now = oldNow; built.length = 0; });

const words = (e: any): string => typeof e === "string" || typeof e === "number" ? String(e) : (e?.kids ?? []).map(words).join(" ");
const keys = () => built.flatMap(e => e.calls.filter(([k, a]: any) => k === "id" && String(a[0]).startsWith("file-")).map(([, a]: any) => a[0]));
function render(p: any) { built.length = 0; draws++; const b = p.render(c.cx); rowBuilds += keys().length; return b; }
const click = (id: string, kind = "on_click", e: any = {}) => handler(byId(id), kind)!(e, c.cx);
const list = (p: any, path = "") => p.entries.get(path)?.map((x: any) => x.name).join(",") ?? "empty";
const lane = (p: any, path = "") => p.context.dirs.get(path);
const stale = (p: any) => baseline ? !!p.error : !!lane(p).error;
const scans = () => calls.filter(x => x.kind === "dir");
const stats = () => ({ scans: scans().length, prepares, notifications: c.notifications, proxyFrames: c.frames, draws, rowBuilds, peakSamePathReads: peakReads });

function panel() {
  const p: any = Object.create(Files.prototype);
  c.suspended = true; p.init({}, c.cx); c.suspended = false;
  const method = baseline ? "loadFolder" : "prepare", original = p[method].bind(p);
  p[method] = baseline ? async (...args: any[]) => {
    const before = p.entries.get(args[0]); await original(...args);
    if (p.entries.get(args[0]) !== before) prepares++;
  } : (...args: any[]) => { prepares++; return original(...args); };
  c.onframe = () => render(p);
  return p;
}
const refresh = (p: any, manual = false) => p.refresh(c.cx, manual);
async function settle(p: any, ms = 200) { refresh(p); await c.run(c.t + ms); }
const watch = (paths: any) => watchResolve?.(paths);
const noActions = () => { expect(actions).toEqual([]); expect(overlays).toEqual([]); };

for (const lag of [false, true]) test(`SHEP-107 Files schedule: ${lag ? "delayed" : "idle"}`, async () => {
  c = new Clock(lag ? 250 : 16); wait = lag ? 750 : 30;
  const p = panel(), timeline: any[] = [];
  put("/synthetic", [file("a.txt")]);
  c.onframe = () => { render(p); timeline.push([c.t, list(p), stale(p)]); };
  for (const at of [0, 1000, 2000, 3000]) c.after(at, () => refresh(p));
  c.after(3010, () => { put("/synthetic", [file("a.txt"), file("b.txt")]); watch(["b.txt"]); });
  c.after(6000, () => { faults.set(source("/synthetic"), Error("synthetic read failure")); refresh(p); });
  c.after(7500, () => { faults.clear(); refresh(p); });
  await c.run(10000);
  const latency = timeline.find(x => x[1].includes("b.txt"))[0] - 3010;
  const output = { case: "audit", mode: lag ? "delayed" : "idle", durationMs: 10000, ...stats(),
    newFileLatencyMs: latency, retainedOnError: timeline.some(x => x[1] !== "empty" && x[2]), timeline };
  console.log(JSON.stringify(output));
  expect(output.retainedOnError).toBe(true);
  if (baseline) { expect(output.scans).toBe(6); expect(output.notifications).toBe(6); expect(output.proxyFrames).toBe(6); expect(latency).toBe(lag ? 5491 : 4537); }
  expect(output.scans).toBe(7); // exactly the previously lost event, no timer change
  expect(output.notifications).toBe(4); expect(output.proxyFrames).toBe(4); expect(latency).toBe(lag ? 1742 : 68);
  expect(c.intervals.map(i => i.ms)).toEqual([10000]); expect(peakReads).toBe(1); noActions();
  p.close(); await c.run(c.t + 1); expect(watchActive).toBe(0);
});

for (const lag of [false, true]) test(`500 files, 100 equal automatic reads: ${lag ? "delayed" : "idle"}`, async () => {
  c = new Clock(lag ? 250 : 16); wait = lag ? 750 : 30;
  const p = panel();
  put("/synthetic", Array.from({ length: 500 }, (_, i) => file("file-" + i + ".txt")));
  await settle(p, 1200);
  const original = p.entries.get(""), originalMap = p.entries;
  expect(original.length).toBe(500); expect(rowBuilds).toBe(500);
  calls = []; prepares = rowBuilds = draws = c.notifications = c.frames = 0;
  for (let i = 0; i < 100; i++) c.after(i * 1000, () => refresh(p));
  await c.run(c.t + 101000);
  console.log(JSON.stringify({ case: "100 equal", mode: lag ? "delayed" : "idle", files: 500, ...stats(), sameRows: p.entries.get("") === original, sameMap: p.entries === originalMap }));
  expect(scans().length).toBe(100); expect(prepares).toBe(0); expect(c.notifications).toBe(0);
  expect(c.frames).toBe(0); expect(rowBuilds).toBe(0); expect(p.entries).toBe(originalMap); expect(p.entries.get("")).toBe(original);
  noActions(); p.close();
});

test.skipIf(baseline)("manual burst, persistent error, equal recovery, valid empty, stable selection and controls", async () => {
  const p = panel(); put("/synthetic", [dir("sub"), file("a.txt")]);
  put("/synthetic/sub", [file("draft.txt")]);
  await settle(p); render(p);
  click("file-sub"); await c.run(c.t + 200); render(p);
  click("file-sub/draft.txt"); await c.run(c.t + 10);
  const draft = { saved: "original", text: "unfinished edit", cursor: 8, preview: "editor" };
  shared.set("fixture.document.state", draft);
  const documentOpen = shared.get("workspace.document.open"), stored = storage.get("tree-state");
  const rows = p.entries.get("sub"), root = p.entries.get(""), folders = p.folders, selected = p.file;
  const good = lane(p, "sub").good, checked = lane(p, "sub").checkedAt;
  actions = []; render(p);
  const refreshClick = handler(byId("files-refresh"), "on_click")!, refreshKey = handler(byId("files-refresh"), "on_key_down")!;
  expect(byId("files-refresh").calls).toContainEqual(["accessibility_label", ["Refresh files"]]);
  expect(byId("files-refresh").calls).toContainEqual(["tab_stop", [true]]);
  expect(byId("files-tree").calls).toContainEqual(["overflow_y_scrollbar", []]);
  const oldFile = handler(byId("file-sub/draft.txt"), "on_click")!;
  const oldMenu = handler(byId("file-sub/draft.txt"), "on_mouse_down")!;
  const oldPane = handler(byId("another-document"), "on_click")!;
  faults.set(source("/synthetic/sub"), { code: 0, stdout: "f\0partial.txt\0", stderr: "" });
  await settle(p); const bad = render(p);
  expect(words(bad)).toContain("sub: Last verified data");
  expect(words(bad)).toContain("Incomplete folder listing");
  expect(lane(p).phase).toBe("ready"); expect(lane(p, "sub").phase).toBe("stale");
  expect(lane(p, "sub").checkedAt).toBe(checked); expect(lane(p, "sub").good).toBe(good); expect(p.entries.get("sub")).toBe(rows);
  oldFile({}, c.cx); oldMenu({ position: { x: 10, y: 10 } }, c.cx); oldPane({}, c.cx); await c.run(c.t + 5); noActions();
  // Clicking Refresh during an automatic read latches one trailing scan,
  // preserves the same pending error and clears progress after equal recovery.
  faults.clear(); calls = []; prepares = 0;
  refresh(p);
  for (let i = 0; i < 12; i++) refreshClick({}, c.cx);
  refreshKey({ key: "enter" }, c.cx);
  expect(p.context.scan.manual).toBe(true);
  expect(words(render(p))).toContain("Retrying");
  await c.run(c.t + 220);
  expect(scans().length).toBe(4); expect(peakReads).toBe(1);
  expect(p.context.scan.manual).toBe(false); expect(lane(p, "sub").phase).toBe("ready");
  expect(lane(p, "sub").checkedAt).toBeGreaterThan(checked); expect(lane(p, "sub").good).toBe(good);
  expect(p.entries.get("sub")).toBe(rows); expect(p.entries.get("")).toBe(root); expect(prepares).toBe(0);
  expect(p.folders).toBe(folders); expect(p.file).toBe(selected); expect(storage.get("tree-state")).toBe(stored);
  expect(shared.get("workspace.document.open")).toBe(documentOpen); expect(shared.get("fixture.document.state")).toBe(draft);
  const fresh = render(p); expect(words(fresh)).not.toContain("Retrying"); expect(words(fresh)).not.toContain("Incomplete folder");
  expect(handler(byId("files-refresh"), "on_click")).toBe(refreshClick);
  oldFile({}, c.cx); await c.run(c.t + 5); noActions(); // old token not revived
  click("file-sub/draft.txt", "on_mouse_down", { position: { x: 10, y: 20 } });
  await c.run(c.t + 5); expect(overlays[0].props).toEqual({ file: "/synthetic/sub/draft.txt", root: "/synthetic", on: null, space: "owner", targets: false });
  actions = []; overlays = [];
  put("/synthetic", []); await settle(p); expect(list(p)).toBe("");
  expect(words(render(p))).toContain("No files"); expect(p.file).toBe(selected); expect(p.folders).toBe(folders);
  expect(lane(p, "sub")).toBeUndefined(); noActions(); p.close();
});

test.skipIf(baseline)("Git marks fail independently, malformed/nonzero root retains content, genuine empty differs from initial error", async () => {
  const p = panel(), k = source("/synthetic");
  faults.set(k, err); await settle(p);
  expect(lane(p).phase).toBe("error"); expect(words(render(p))).not.toContain("No files");
  faults.clear(); put("/synthetic", [file("a.txt")]); git.set(k, " M a.txt\0"); await settle(p);
  const marks = p.marks, markGood = p.context.git.good, checked = p.context.git.checkedAt;
  expect(marks["/synthetic/a.txt"]).toBe("M");
  gitFault = { code: 1, stdout: "", stderr: "" }; put("/synthetic", [file("a.txt"), file("new.txt")]); await settle(p);
  expect(lane(p).phase).toBe("ready"); expect(list(p)).toBe("a.txt,new.txt");
  expect(p.context.git.phase).toBe("stale"); expect(p.context.git.checkedAt).toBe(checked);
  expect(p.marks).toBe(marks); expect(p.context.git.good).toBe(markGood);
  const html = render(p); expect(words(html)).toContain("Git marks: Last verified data"); expect(words(html)).toContain("M?");
  // A healthy current file remains navigable while Git decoration is stale.
  click("file-new.txt"); await c.run(c.t + 5);
  expect(shared.get("workspace.document.open").file).toBe("/synthetic/new.txt"); actions = [];
  gitFault = { code: 0, stdout: " M a.txt", stderr: "" }; await settle(p); expect(p.marks).toBe(marks);
  expect(p.context.git.error).toContain("Incomplete Git status");
  gitFault = null; git.delete(k); gitHints.set(k, "present"); await settle(p);
  expect(p.context.git.phase).toBe("stale"); expect(p.marks).toBe(marks);
  expect(p.context.git.error).toContain("Git repository could not be verified");
  gitHints.clear(); git.set(k, " M a.txt\0"); prepares = 0; await settle(p);
  expect(p.context.git.phase).toBe("ready"); expect(p.context.git.good).toBe(markGood); expect(prepares).toBe(0);
  const root = p.entries.get(""), rootChecked = lane(p).checkedAt;
  for (const invalid of [ok(""), ok("x\0a.txt\0end\0"), ok("f\0a.txt\0"), { ...ok(wire([])), code: 1 }]) {
    faults.set(k, invalid); await settle(p); expect(p.entries.get("")).toBe(root); expect(lane(p).checkedAt).toBe(rootChecked); expect(stale(p)).toBe(true);
  }
  faults.clear(); put("/synthetic", []); git.delete(k); await settle(p);
  expect(lane(p).phase).toBe("ready"); expect(list(p)).toBe(""); expect(words(render(p))).toContain("No files");
  expect(p.marks).toEqual({}); noActions(); p.close();
});

test.skipIf(baseline)("expansion while scanning, collapse/reopen fences late children; collapsed + Pane stays on selected document", async () => {
  const p = panel(); put("/synthetic", [dir("sub"), file("a.txt")]);
  put("/synthetic/sub", [file("one.txt")]); await settle(p); render(p);
  refresh(p); await c.run(c.t + 5);
  click("file-sub"); await c.run(c.t + 200);
  expect(list(p, "sub")).toBe("one.txt"); expect(peakReads).toBe(1);
  render(p); click("file-sub/one.txt"); await c.run(c.t + 5); expect(p.file).toBe("sub/one.txt");
  actions = []; render(p); const oldPane = handler(byId("another-document"), "on_click")!;
  refresh(p); await c.run(c.t + 35); // root read finishes, child in progress
  const old = lane(p, "sub"); click("file-sub"); render(p); click("file-sub");
  put("/synthetic/sub", [file("two.txt")]); await c.run(c.t + 200);
  expect(old.disposed).toBe(true); expect(lane(p, "sub")).not.toBe(old); expect(list(p, "sub")).toBe("two.txt");
  expect(p.file).toBe("sub/one.txt"); oldPane({}, c.cx); await c.run(c.t + 5); noActions();
  render(p); click("file-sub/two.txt"); await c.run(c.t + 5); actions = [];
  render(p); click("file-sub"); render(p); click("another-document");
  await c.run(c.t + 100); expect(actions.find(a => a[0] === "pane.split")[1].props.file).toBe("/synthetic/sub/two.txt");
  expect(p.folders.has("sub")).toBe(false); expect(peakReads).toBe(1); p.close();
});

test.skipIf(baseline)("root/machine/tab switch, remote link loss and replacement, old native callbacks cannot dispatch", async () => {
  const p = panel(); put("/synthetic", [file("local.txt")]); await settle(p); render(p);
  const oldClick = handler(byId("file-local.txt"), "on_click")!, oldMenu = handler(byId("file-local.txt"), "on_mouse_down")!;
  const oldRefresh = handler(byId("files-refresh"), "on_click")!;
  const old = p.context; refresh(p); await c.run(c.t + 5);
  active = space("/elsewhere", "remote", "remote-owner"); focus = { space: "remote-owner", tab: "remote-owner-tab" }; opened = [];
  put("/elsewhere", [file("remote.txt")], "remote"); render(p);
  oldClick({}, c.cx); oldMenu({}, c.cx); oldRefresh({}, c.cx); await c.run(c.t + 200);
  expect(old.scan.disposed).toBe(true); expect(old.dirs.get("").disposed).toBe(true); expect(watchActive).toBe(0);
  expect(list(p)).toBe("remote.txt"); expect(watchCount).toBe(1); noActions();
  render(p); const remoteClick = handler(byId("file-remote.txt"), "on_click")!;
  const rows = p.entries.get(""), good = lane(p).good;
  machineState = "unavailable"; await settle(p);
  expect(lane(p).phase).toBe("stale"); expect(p.entries.get("")).toBe(rows); expect(lane(p).good).toBe(good);
  remoteClick({}, c.cx); await c.run(c.t + 10); noActions();
  machineState = "ready"; await settle(p); expect(lane(p).good).toBe(good);
  remoteClick({}, c.cx); await c.run(c.t + 10); noActions(); // old authority not revived
  render(p); const nowClick = handler(byId("file-remote.txt"), "on_click")!;
  // The host's focus report can still name the previous tab while the
  // actual active tab has changed. A retained row must not act there.
  active.tabs = [{ id: "remote-owner-tab", active: false }, { id: "new-tab", active: true }];
  nowClick({}, c.cx); await c.run(c.t + 5); noActions();
  focus = { space: "remote-owner", tab: "new-tab" };
  render(p); const oldLinkMenu = handler(byId("file-remote.txt"), "on_mouse_down")!;
  link = "replacement-id"; put("/elsewhere", [file("replacement.txt")], "remote");
  oldLinkMenu({ position: {} }, c.cx); await c.run(c.t + 3);
  expect(list(p)).toBe("empty"); await c.run(c.t + 200);
  expect(list(p)).toBe("replacement.txt"); expect(lane(p).good).not.toBe(good); noActions();
  // Link changes during the delayed scan; neither old nor new data is fresh.
  refresh(p); await c.run(c.t + 5); link = "third-id";
  await c.run(c.t + 100); expect(lane(p).phase).toBe("error"); expect(list(p)).toBe("empty");
  await settle(p); expect(list(p)).toBe("replacement.txt");
  // Switch back restores local root's own view state, not remote content.
  active = space(); focus = { space: "owner", tab: "owner-tab" }; render(p);
  expect(list(p)).toBe("empty"); await c.run(c.t + 200); expect(list(p)).toBe("local.txt");
  p.close(); await c.run(c.t + 1); expect(watchActive).toBe(0); noActions();
});

test.skipIf(baseline)("same-machine equal path root switch, late remote action, observed outage fences in-flight success", async () => {
  active = space("/first", "remote"); focus = { space: "owner", tab: "owner-tab" };
  const p = panel();
  put("/first", [dir("sub"), ...Array.from({ length: 499 }, (_, i) => file("same-" + i + ".txt"))], "remote");
  put("/first/sub", [file("selected.txt")], "remote");
  await settle(p); render(p); click("file-sub"); await c.run(c.t + 200); render(p);
  click("file-sub/selected.txt"); await c.run(c.t + 10);
  const selected = p.file, folders = [...p.folders], old = p.context;
  expect(selected).toBe("sub/selected.txt");
  actions = []; render(p);
  const oldPane = handler(byId("another-document"), "on_click")!;
  const oldClick = handler(byId("file-same-0.txt"), "on_click")!;
  // A remote action's link check completes only after the root changes.
  linkWait = 40; oldClick({}, c.cx); await c.run(c.t + 5);
  put("/second", [file("same-0.txt")], "remote"); active.folder = "/second"; render(p);
  expect(list(p)).toBe("empty"); oldPane({}, c.cx); await c.run(c.t + 200);
  expect(list(p)).toBe("same-0.txt"); expect(p.file).toBeNull(); expect([...p.folders]).toEqual([]);
  expect(old.scan.disposed).toBe(true); noActions();
  // A disconnected observation invalidates the ongoing ticket even if
  // the fake link recovers before its delayed read can return.
  linkWait = 1; put("/second", [file("should-not-publish.txt")], "remote");
  refresh(p); await c.run(c.t + 5); machineState = "unavailable"; refresh(p);
  expect(lane(p).phase).toBe("stale");
  machineState = "ready"; put("/second", [file("same-0.txt")], "remote");
  await c.run(c.t + 100); expect(list(p)).toBe("same-0.txt"); expect(lane(p).phase).toBe("stale");
  await settle(p); expect(lane(p).phase).toBe("ready"); expect(list(p)).toBe("same-0.txt");
  active.folder = "/first"; render(p); await c.run(c.t + 200);
  expect(p.file).toBe(selected); expect([...p.folders]).toEqual(folders); expect(p.entries.get("").length).toBe(500);
  expect(list(p, "sub")).toBe("selected.txt"); noActions(); p.close();
});

test.skipIf(baseline)("same watch and fallback while host skips a draw; current data on reveal, falsey watch and disposal", async () => {
  const p = panel(); put("/synthetic", [file("first.txt")]); await settle(p);
  expect(c.intervals.map(i => i.ms)).toEqual([10000]);
  const firstScans = scans().length; watch([]); await c.run(c.t + 5);
  expect(scans().length).toBe(firstScans); expect(watchActive).toBe(1); expect(watchPeak).toBe(1);
  c.mounted = false; const frames = c.frames;
  put("/synthetic", [file("second.txt")]); watch(["second.txt"]); await c.run(c.t + 150);
  expect(list(p)).toBe("second.txt"); expect(c.frames).toBe(frames);
  put("/synthetic", [file("fallback.txt")]); c.intervals[0].fn(c.cx); await c.run(c.t + 150);
  expect(list(p)).toBe("fallback.txt"); expect(c.frames).toBe(frames);
  const count = scans().length; c.mounted = true; expect(words(render(p))).toContain("fallback.txt");
  expect(scans().length).toBe(count);
  // Closing during a read disposes the lane and watch; no late notify/action.
  refresh(p); await c.run(c.t + 5); const context = p.context, notices = c.notifications;
  p.close(); await c.run(c.t + 150);
  expect(context.scan.disposed).toBe(true); expect(context.dirs.get("").disposed).toBe(true);
  expect(watchActive).toBe(0); expect(c.notifications).toBe(notices); noActions();
  console.log(JSON.stringify({ case: "hidden model", reads: count, framesWhileHidden: c.frames - frames, watchPeak, extraReadOnReveal: scans().length - count - 1, final: "fallback.txt" }));
});

test.skipIf(baseline)("strict wire validation and actual read-only shell/Git on scratch data", () => {
  const { parseDirectory, gitTop, gitMarks, DIRECTORY_SCRIPT, folderSnapshot } = readers;
  expect(parseDirectory(ok("end\0"))).toEqual([]);
  expect(parseDirectory(ok("git\0absent\0end\0"), false, true)).toEqual({ entries: [], gitHint: "absent" });
  expect(() => parseDirectory(ok("end\0"), false, true)).toThrow();
  expect(parseDirectory(ok('{"complete":true,"entries":[],"gitHint":"present"}'), true, true)).toEqual({ entries: [], gitHint: "present" });
  expect(parseDirectory(ok('{"complete":true,"entries":[]}'), true)).toEqual([]);
  expect(parseDirectory(ok('{"complete":true,"entries":[{"name":"sub","dir":true}]}'), true)).toEqual([dir("sub")]);
  for (const bad of ["", "f\0a\0", "d\0\0end\0", "x\0a\0end\0", "f\0a\0d\0a\0end\0", "f\0..\0end\0", "f\0a/b\0end\0"])
    expect(() => parseDirectory(ok(bad))).toThrow();
  for (const bad of ["[]", "{}", '{"complete":false,"entries":[]}', '{"complete":true,"entries":[{"name":"file","dir":"false"}]}'])
    expect(() => parseDirectory(ok(bad), true)).toThrow();
  expect(() => parseDirectory({ ...ok("end\0"), code: 1 })).toThrow();
  expect(() => parseDirectory({ ...ok("end\0"), stderr: "partial read" })).toThrow();
  expect(gitTop(nonrepo)).toBeNull(); expect(() => gitTop(err)).toThrow();
  expect(() => gitTop({ code: 128, stdout: "", stderr: "fatal: detected dubious ownership" })).toThrow();
  expect(() => gitMarks(ok(" M a"), "/synthetic")).toThrow();
  expect(() => gitMarks(ok("?? ../escape\0"), "/synthetic")).toThrow();
  expect(() => gitMarks(ok("R  name\0old\0"), "/synthetic")).toThrow();
  expect(() => gitMarks(ok("?? a\0".repeat(5001)), "/synthetic")).toThrow();
  const root = mkdtempSync(join(tmpdir(), "shep-files-wire-"));
  const runCmd = (cmd: string, args: string[], cwd = root) => {
    const result = Bun.spawnSync([cmd, ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  try {
    mkdirSync(join(root, "empty")); mkdirSync(join(root, "sub")); mkdirSync(join(root, "large"));
    writeFileSync(join(root, "with space\n.txt"), "fixture"); writeFileSync(join(root, ".hidden"), "");
    symlinkSync("missing", join(root, "dangling")); symlinkSync("sub", join(root, "dir-link"));
    const listAt = (path: string, git = false) => runCmd("sh", ["-c", DIRECTORY_SCRIPT, "files", path, git ? "git" : ""]);
    expect(parseDirectory(listAt(join(root, "empty")))).toEqual([]);
    expect(() => parseDirectory(listAt(join(root, "absent")))).toThrow();
    const rows = parseDirectory(listAt(root));
    expect(rows).toContainEqual(file("with space\n.txt")); expect(rows).toContainEqual(file(".hidden"));
    expect(rows).toContainEqual(file("dangling")); expect(rows).toContainEqual(dir("dir-link"));
    for (let i = 0; i < 501; i++) writeFileSync(join(root, "large", String(i)), "");
    const bounded = folderSnapshot(parseDirectory(listAt(join(root, "large"))), 5000);
    expect(bounded.rows.length).toBe(500); expect(bounded.limited).toBe(true);
    expect(gitTop(runCmd("git", ["rev-parse", "--show-toplevel"]))).toBeNull();
    // The managed sandbox may inject an empty .git marker in temp's
    // ancestor. A corrupt marker must not be mistaken for verified absence.
    let ancestor = realpathSync(root), ancestorMarker = false;
    for (;;) {
      try { lstatSync(join(ancestor, ".git")); ancestorMarker = true; break; } catch {}
      if (dirname(ancestor) === ancestor) break;
      ancestor = dirname(ancestor);
    }
    expect(parseDirectory(listAt(root, true), false, true).gitHint).toBe(ancestorMarker ? "present" : "absent");
    mkdirSync(join(root, ".git"));
    expect(gitTop(runCmd("git", ["rev-parse", "--show-toplevel"]))).toBeNull();
    expect(parseDirectory(listAt(join(root, "sub"), true), false, true).gitHint).toBe("present");
    rmSync(join(root, ".git"), { recursive: true });
    expect(runCmd("git", ["init", "--quiet", "--template="]).code).toBe(0);
    const top = gitTop(runCmd("git", ["rev-parse", "--show-toplevel"]));
    const result = runCmd("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
    const marks = gitMarks(result, top);
    expect(marks[top + "/with space\n.txt"]).toBe("A"); expect(marks[top + "/dangling"]).toBe("A");
    expect(parseDirectory(listAt(root)).some((row: any) => row.name === ".git")).toBe(false);
    console.log(JSON.stringify({ case: "real scratch wire", explicitEmpty: true, nonrepo: true, rowsWithinLimit: bounded.rows.length, limited: bounded.limited, gitMarks: Object.keys(marks).length, literalNewline: true, danglingLink: true }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
