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
    sleep: (ms = 0) => this.read(Math.max(1, ms), undefined),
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
const repository = (name: string) => ({ ...dir(name), repository: true });
const space = (folder = "/synthetic", machine: string | null = null, id = "owner") =>
  ({ id, folder, machine, name: "Fixture", active: true, tabs: [{ id: id + "-tab", active: true }] });
let c: Clock, wait: number, linkWait: number, active: any, machineState: string, link: string;
let trees: Map<string, any[]>, faults: Map<string, any>, git: Map<string, any>, gitHints: Map<string, string>, gitFault: any;
let gitMissing: boolean, gitDelay: number, branch: string | null;
let explorerDelay: number, explorerRepos: Map<string, any>;
let shared: Map<string, any>, storage: Map<string, string>, calls: any[], actions: any[], overlays: any[];
let watchCount: number, watchPeak: number, watchActive: number, watchResolve: ((v: any) => void) | null, prepares: number, rowBuilds: number, draws: number;
let activeReads: Map<string, number>, peakReads: number, opened: any[], focus: any;
let scrollOffset: number, scrollRequests: number[], scrollReleased: boolean;

const source = (path: string, on: string | null = null) => `${on ?? ""}:${path}`;
const put = (path: string, rows: any[], on: string | null = null) => trees.set(source(path, on), rows);
const wire = (rows: any[], hint?: string) => rows.map(row => (row.repository ? "r" : row.dir ? "d" : "f") + "\0" + row.name + "\0").join("") + (baseline ? "" : (hint ? "git\0" + hint + "\0" : "") + "end\0");

mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase({ ScrollHandle: { new: () => ({
  offset: () => ({ x: 0, y: scrollOffset }),
  scroll_to_item: (i: number) => scrollRequests.push(i),
  release: () => { scrollReleased = true; },
}) } }));
mock.module("herdr", () => fakeHerdr({
  spaces: () => active ? [active] : [], focused: () => focus, panes: () => opened, theme: () => t,
  machines: () => [{ name: null, layout: "ready" }, { name: "remote", layout: machineState }, { name: "other", layout: "ready" }],
  window: () => ({ platform: "linux" }), appHome: () => "/fixture/never-read",
  readTextFile: async () => "fixture explorer source",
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
      try { return await c.read(wait, faults.get(k) ?? ok(wire(trees.get(k) ?? [], args[4] === "git" ? gitHints.get(k) ?? (gitMissing ? "missing" : git.has(k) ? "present" : "absent") : undefined))); }
      finally { activeReads.set(k, (activeReads.get(k) ?? 1) - 1); }
    }
    if (bin === "git") {
      const k = source(opts.cwd, on), marks = git.get(k);
      if (gitMissing) throw Error("cannot start git: program not found");
      if (args[0] === "symbolic-ref") return c.read(1, branch === null ? { code: 1, stdout: "", stderr: "" } : ok(branch + "\n"));
      if (args.join(" ") === "rev-parse --short HEAD") return c.read(1, ok("a1b2c3d\n"));
      if (args[0] === "rev-parse") { calls.push({ at: c.t, kind: "top", on }); return c.read(1, marks === undefined ? nonrepo : ok(opts.cwd + "\n")); }
      if (args[0] === "--no-optional-locks" && args.includes("status") && args.includes("-z")) {
        calls.push({ at: c.t, kind: "marks", on }); return c.read(gitDelay, gitFault ?? ok(marks));
      }
    }
    if (bin === "python3" && args[1] === "fixture explorer source") {
      const { groups, folder } = JSON.parse(args[2]);
      calls.push({ at: c.t, kind: "git-details", groups, on });
      const repos = explorerRepos.get(source(folder, on));
      return c.read(explorerDelay, !repos ? err : ok(JSON.stringify({ repos: groups.flatMap((g: any) => {
        const repo = repos.find((r: any) => r.path === g.path);
        return repo ? [{ ...repo, files: repo.files.filter((f: any) => g.files.includes(f.path)) }] : [];
      }) })));
    }
    // Record intended navigation, never actually dispatch any host process.
    if (bin === "herdr-app" && args[0] === "do") {
      actions.push([args[1], JSON.parse(args[2])]); return ok('{"pane":"new-document"}');
    }
    throw Error("Unexpected fixture exec " + bin);
  },
}));
const filesModule = await import("../../mods/workspace-files/main.js");
const { default: Files } = filesModule;
const PAGE_ROWS = (filesModule as any).PAGE_ROWS ?? 500;
const paged = typeof (Files.prototype as any).project === "function";
const baseline = typeof (Files.prototype as any).scan !== "function";
const readers: any = baseline ? null : await import("../../mods/workspace-files/tree-read.js");

beforeEach(() => {
  c = new Clock(); wait = 30; linkWait = 1; active = space(); machineState = "ready"; link = "remote-id";
  gitMissing = false; gitDelay = 1; branch = "main";
  explorerDelay = 1; explorerRepos = new Map();
  trees = new Map(); faults = new Map(); git = new Map(); gitHints = new Map(); gitFault = null; shared = new Map(); storage = new Map();
  calls = []; actions = []; overlays = []; watchCount = watchPeak = watchActive = 0; watchResolve = null;
  scrollOffset = 0; scrollRequests = []; scrollReleased = false;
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

test("folder badges and file icons refresh independently in a non-repository workspace", async () => {
  const p = panel();
  put("/synthetic", [repository("api"), repository("client"), dir("notes")]);
  put("/synthetic/api", [file("changed.txt"), file("pushed.txt"), file("unpushed.txt")]);
  const api = { path: "api", branch: "backend", detached: false, behind: 2, files: [
    { path: "api/changed.txt", state: "modified" }, { path: "api/pushed.txt", state: "pushed" },
    { path: "api/unpushed.txt", state: "ahead" },
  ] };
  const client = { path: "client", branch: "feature/frontend-branch-with-a-really-long-name/final-review", detached: false, behind: 0, files: [] };
  explorerRepos.set(source("/synthetic"), [api, client]);
  await settle(p); render(p);
  expect(words(byId("git-branch-api"))).toContain("↓2");
  expect(words(byId("git-branch-api"))).toContain("backend");
  expect(byId("git-branch-api")?.calls).toContainEqual(["tooltip", ["backend\n2 commits behind upstream"]]);
  expect(words(byId("file-client"))).toContain(client.branch);
  expect(byId("git-branch-client")?.calls).toContainEqual(["tooltip", [client.branch]]);
  expect(byId("file-client")?.calls).toContainEqual(["accessibility_label", [`Collapsed folder client, ${client.branch}`]]);
  expect(words(byId("file-notes")).trim()).toBe("notes");
  expect(calls.find(call => call.kind === "git-details").groups).toEqual([{ path: "api", files: [] }, { path: "client", files: [] }]);
  explorerDelay = 300;
  click("file-api");
  await c.run(c.t + 130); render(p);
  expect(words(byId("file-api/changed.txt"))).toContain("changed.txt");
  expect(words(byId("file-api/changed.txt"))).not.toContain("●");
  await c.run(c.t + 700); render(p);
  expect(words(byId("file-api/changed.txt"))).toContain("●");
  expect(words(byId("file-api/pushed.txt"))).toContain("✓");
  expect(words(byId("file-api/unpushed.txt"))).toContain("↑");
  const projection = p.projection;
  const scrolls = scrollRequests.length;
  const notifications = c.notifications;
  await settle(p, 700);
  expect(c.notifications).toBe(notifications);
  explorerRepos.set(source("/synthetic"), [{ ...api, branch: "release", behind: 0, files: [] }, client]);
  await settle(p, 700); render(p);
  expect(words(byId("file-api"))).toContain("release");
  expect(words(byId("file-api"))).not.toContain("↓");
  expect(p.projection).toBe(projection);
  expect(scrollRequests.length).toBe(scrolls);
  gitMissing = true;
  const reads = calls.filter(call => call.kind === "git-details").length;
  await settle(p); render(p);
  expect(calls.filter(call => call.kind === "git-details").length).toBe(reads);
  expect(words(byId("file-api"))).not.toContain("release");
  p.close();
});

test("a late Git details reply cannot decorate a replacement remote core", async () => {
  const p = panel();
  active = space("/synthetic", "remote");
  put("/synthetic", [repository("api")], "remote");
  const key = source("/synthetic", "remote");
  explorerDelay = 500;
  explorerRepos.set(key, [{ path: "api", branch: "replaced-branch", detached: false, behind: 3, files: [] }]);
  await settle(p, 100);
  expect(calls.filter(c => c.kind === "git-details")).toHaveLength(1);
  link = "new-core";
  explorerDelay = 1;
  explorerRepos.set(key, [{ path: "api", branch: "current-branch", detached: false, behind: 0, files: [] }]);
  await settle(p, 700); render(p);
  expect(words(byId("file-api"))).toContain("current-branch");
  expect(words(byId("file-api"))).not.toContain("replaced-branch");
  expect(words(byId("file-api"))).not.toContain("↓");
  p.close();
});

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
  expect(output.notifications).toBe(4); expect(output.proxyFrames).toBe(4); expect(latency).toBeLessThanOrEqual(lag ? 1742 : 68);
  expect(c.intervals.map(i => i.ms)).toEqual([10000]); expect(peakReads).toBe(1); noActions();
  p.close(); await c.run(c.t + 1); expect(watchActive).toBe(0);
});

for (const lag of [false, true]) test(`500 files, 100 equal automatic reads: ${lag ? "delayed" : "idle"}`, async () => {
  c = new Clock(lag ? 250 : 16); wait = lag ? 750 : 30;
  const p = panel();
  put("/synthetic", Array.from({ length: 500 }, (_, i) => file("file-" + i + ".txt")));
  await settle(p, 1200);
  const original = p.entries.get(""), originalMap = p.entries;
  expect(original.length).toBe(500); expect(rowBuilds).toBe(PAGE_ROWS);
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
    const noGitResult = Bun.spawnSync(["/bin/sh", "-c", DIRECTORY_SCRIPT, "files", root, "git"], {
      env: { ...process.env, PATH: join(root, "missing-path") },
    });
    expect(parseDirectory({ code: noGitResult.exitCode, stdout: noGitResult.stdout.toString(), stderr: noGitResult.stderr.toString() }, false, true).gitHint).toBe("missing");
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

// Same source/admission workload on the accepted base and changed tree.
// The row-count assertion deliberately reproduces the unbounded eager
// construction on the base. Order is independently computed from lanes.
const files = (n: number) => Array.from({ length: n }, (_, i) => file("file-" + String(i).padStart(4, "0") + ".txt"));
function nested(n: number) {
  if (n <= 500) { put("/synthetic", files(n)); return []; }
  const folders = Array.from({ length: Math.ceil(n / 501) }, (_, i) => "folder-" + String(i).padStart(2, "0"));
  put("/synthetic", folders.map(dir));
  let remaining = n - folders.length;
  for (const path of folders) {
    const size = Math.min(500, remaining);
    put("/synthetic/" + path, files(size)); remaining -= size;
  }
  return folders;
}
async function loaded(n: number) {
  wait = 1;
  const folders = nested(n), p = panel();
  refresh(p);
  for (const path of folders) p.folders.add(path);
  await c.run(c.t + 250);
  return p;
}
function expectedOrder(p: any, prefix = "", depth = 0, out: string[] = []) {
  if (depth > 40) return out;
  for (const entry of p.entries.get(prefix) ?? []) {
    if (out.length >= 5000) break;
    const path = prefix ? prefix + "/" + entry.name : entry.name;
    out.push(path);
    if (entry.dir && p.folders.has(path)) expectedOrder(p, path, depth + 1, out);
  }
  return out;
}

for (const n of [50, 200, 500, 1503, 5000]) test.skipIf(baseline)(`bounded eager row regression: ${n} admitted entries`, async () => {
  const p = await loaded(n);
  const expected = expectedOrder(p);
  expect(expected.length).toBe(n);
  expect([...p.entries.values()].every((list: any[]) => list.length <= 500)).toBe(true);
  render(p);
  const maxRows = keys().length;
  console.log(JSON.stringify({ case: "bounded eager rows", count: n, eager: maxRows, projection: paged ? p.projection.rows.length : n }));
  expect(maxRows).toBeLessThanOrEqual(40);
  const projected = p.projection.rows;
  expect(projected.map((r: any) => r.path)).toEqual(expected);
  expect(projected.every((r: any, i: number) => r.index === i && Object.isFrozen(r) && p.projection.byPath.get(r.path) === r)).toBe(true);
  expect(Object.isFrozen(projected)).toBe(true);
  const walked: string[] = [];
  for (let page = 0; page < Math.ceil(n / 40); page++) {
    render(p); expect(keys().length).toBeLessThanOrEqual(40);
    walked.push(...keys().map(k => k.slice(5)));
    if (page + 1 < Math.ceil(n / 40)) click("files-next");
  }
  expect(walked).toEqual(expected);
  expect(p.projection.rows).toBe(projected);
  expect(rowBuilds).toBeLessThanOrEqual((Math.ceil(n / 40) + 3) * 40);
  p.close(); expect(scrollReleased).toBe(true); noActions();
});

test.skipIf(!paged)("ordinary callbacks, pager keys, off-page + Pane and Reveal use exact row and selection", async () => {
  const p = await loaded(1503);
  render(p);
  expect(byId("files-next").calls).toContainEqual(["tab_stop", [true]]);
  expect(byId("files-next").calls).toContainEqual(["accessibility_label", ["Next file page"]]);
  expect(byId("files-tree").calls).toContainEqual(["track_scroll", [p.scroll]]);
  const first = p.projection.rows[1].path;
  const retainedClick = handler(byId("file-" + first), "on_click")!;
  const retainedMenu = handler(byId("file-" + first), "on_mouse_down")!;
  const retainedNext = handler(byId("files-next"), "on_click")!;
  click("files-next", "on_key_down", { key: "pagedown" });
  expect(p.pageStart).toBe(40); expect(scrollRequests.at(-1)).toBe(0);
  retainedClick({ modifiers: { shift: true } }, c.cx); retainedMenu({ position: {} }, c.cx); retainedNext({}, c.cx);
  await c.run(c.t + 2); noActions(); expect(p.pageStart).toBe(40);
  render(p);
  const path = p.projection.rows[43].path;
  click("file-" + path, "on_mouse_down", { position: { x: 17, y: 22 } });
  await c.run(c.t + 2);
  expect(overlays[0].at).toEqual({ x: 17, y: 22 });
  expect(overlays[0].props).toEqual({ file: "/synthetic/" + path, root: "/synthetic", space: "owner", on: null, targets: false });
  overlays = [];
  click("file-" + path, "on_click", { modifiers: { shift: true } });
  await c.run(c.t + 2);
  expect(actions.find(a => a[0] === "pane.split")[1].props.file).toBe("/synthetic/" + path);
  expect(p.file).toBe(path); actions = [];
  render(p); const staleReveal = handler(byId("files-reveal"), "on_click")!;
  click("files-last", "on_key_down", { key: "end" });
  expect(p.pageStart).toBe(1480); expect(scrollRequests.at(-1)).toBe(0);
  render(p);
  expect(keys().length).toBe(23); expect(words(byId("files-pager"))).toContain("1481–1503 / 1503");
  click("another-document"); await c.run(c.t + 2);
  expect(actions.find(a => a[0] === "pane.split")[1].props.file).toBe("/synthetic/" + path); actions = [];
  render(p); staleReveal({}, c.cx); expect(p.pageStart).toBe(1480);
  click("files-reveal", "on_key_down", { key: "enter" });
  expect(p.pageStart).toBe(40); expect(scrollRequests.at(-1)).toBe(3);
  render(p); expect(byId("file-" + path).calls).toContainEqual(["bg", ["selected"]]);
  click("files-prev", "on_key_down", { key: "pageup" }); expect(p.pageStart).toBe(0);
  render(p); click("files-next", "on_key_down", { key: "end" }); expect(p.pageStart).toBe(1480);
  render(p); click("files-first", "on_key_down", { key: "home" }); expect(p.pageStart).toBe(0);
  render(p); click("file-" + first); await c.run(c.t + 2);
  expect(shared.get("workspace.document.open").file).toBe("/synthetic/" + first);
  expect(actions.some(a => a[0] === "pane.split")).toBe(false);
  p.close(); expect(scrollReleased).toBe(true);
});

test.skipIf(!paged)("chunked preparation keeps last complete page, anchors by path, no new authority on old rows", async () => {
  const p = await loaded(200);
  render(p); click("files-next"); render(p); click("files-next");
  scrollOffset = 6 + 28 * 7;
  const anchor = p.projection.rows[p.pageStart + 7].path;
  const old = p.projection, prior = p.pageStart;
  render(p); const oldClick = handler(byId("file-" + anchor), "on_click")!;
  let chunks = 0, publications = 0;
  const project = p.project.bind(p), publish = p.publishProjection.bind(p);
  p.project = function* (...args: any[]) {
    const gen = project(...args);
    for (;;) { const step = gen.next(); chunks++; if (step.done) return step.value; yield; }
  };
  p.publishProjection = (value: any) => { publications++; publish(value); };
  put("/synthetic", [file("000-new.txt"), ...files(200)]);
  watch(["000-new.txt"]); await c.run(c.t + 2);
  expect(p.context.preparing).toBe(true); expect(p.projection).toBe(old);
  expect(chunks).toBeGreaterThanOrEqual(1);
  const pending = render(p); expect(words(pending)).toContain("Updating file list");
  expect(words(pending)).not.toContain("No files");
  oldClick({}, c.cx); click("file-" + anchor); // even a new callback on the retained old page is fenced
  await c.run(c.t + 40);
  noActions(); expect(p.context.preparing).toBe(false);
  expect(chunks).toBeGreaterThan(1); expect(publications).toBe(1);
  expect(p.pageStart).toBe(prior + 1);
  expect(p.projection.rows[p.pageStart + 7].path).toBe(anchor);
  expect(scrollRequests.at(-1)).toBe(0); // unchanged in-page offset needs no native scroll request
  const next = p.projection; chunks = publications = 0;
  git.set(source("/synthetic"), " M " + anchor + "\0");
  await settle(p);
  expect(p.projection).toBe(next); expect(chunks).toBe(0); expect(publications).toBe(0);
  expect(words(render(p))).toContain("M");
  gitFault = ok(" M " + anchor); await settle(p);
  expect(p.projection).toBe(next); expect(words(render(p))).toContain("M?");
  gitFault = null; await settle(p); expect(p.projection).toBe(next);
  expect(words(render(p))).not.toContain("M?");
  // Removed top-visible item falls back to a surviving neighbour.
  put("/synthetic", [file("000-new.txt"), ...files(200).filter(r => r.name !== anchor)]);
  watch([anchor]); await c.run(c.t + 50);
  expect(p.projection.byPath.has(anchor)).toBe(false);
  expect(p.projection.rows[p.pageStart + 7].path).toBe(old.rows[prior + 8].path);
  p.close(); noActions();
});

test.skipIf(!paged)("superseded expansion projection, off-page folder errors, scope and close during preparation", async () => {
  const p = await loaded(1503);
  const rootGood = lane(p).good, old = p.projection, firstFolder = "folder-00";
  scrollOffset = 6 + 28 * 4;
  render(p); click("file-" + firstFolder + "/file-0000.txt"); await c.run(c.t + 2); actions = [];
  // The retained tree stays intact while an external child revision is prepared.
  put("/synthetic/" + firstFolder, files(499)); watch(["child"]);
  await c.run(c.t + 5);
  expect(p.context.preparing).toBe(true); expect(p.projection).toBe(old); expect(lane(p).good).toBe(rootGood);
  render(p); const retiredChild = handler(byId("file-" + firstFolder + "/file-0000.txt"), "on_click")!;
  const oldLane = lane(p, firstFolder);
  click("file-" + firstFolder);
  retiredChild({}, c.cx); await c.run(c.t + 150);
  expect(oldLane.disposed).toBe(true); expect(p.projection.byPath.has(firstFolder + "/file-0000.txt")).toBe(false);
  expect(p.projection.byPath.get(firstFolder).open).toBe(false);
  expect(p.projection.rows[p.pageStart].path).toBe(firstFolder);
  expect(p.file).toBe(firstFolder + "/file-0000.txt"); noActions();
  const snapshot = p.projection;
  faults.set(source("/synthetic/folder-02"), err); await settle(p);
  expect(p.projection).toBe(snapshot); expect(words(render(p))).toContain("1 other folder read");
  click("files-last"); render(p);
  expect(words(render(p))).toContain("folder-02: Last verified data");
  faults.clear(); await settle(p); expect(p.projection).toBe(snapshot);
  expect(words(render(p))).not.toContain("Last verified data");
  // Known scope change while a large projection is between slices.
  put("/synthetic/folder-02", files(498)); watch(["external"]); await c.run(c.t + 5);
  expect(p.context.preparing).toBe(true);
  const oldContext = p.context;
  active = space("/other"); put("/other", [file("new.txt")]); render(p);
  await c.run(c.t + 100);
  expect(oldContext.scan.disposed).toBe(true); expect(oldContext.projectionRequest).toBeNull();
  expect(p.projection.rows.map((r: any) => r.path)).toEqual(["new.txt"]); expect(watchActive).toBe(1);
  // Close while a subsequent projection is pending, not just a reader.
  put("/other", files(500)); watch(["all"]); await c.run(c.t + 2);
  expect(p.context.preparing).toBe(true);
  const notices = c.notifications; p.close(); await c.run(c.t + 100);
  expect(c.notifications).toBe(notices); expect(watchActive).toBe(0); expect(scrollReleased).toBe(true); noActions();
});

test.skipIf(!paged)("nested depth bound and 5000 total admission retain original traversal", async () => {
  wait = 1;
  const p = panel(); refresh(p);
  // A legal folder chain whose contents extend beyond the render depth.
  let prefix = "";
  for (let i = 0; i < 45; i++) {
    put("/synthetic" + (prefix ? "/" + prefix : ""), [dir("deep"), file("sibling.txt")]);
    prefix = prefix ? prefix + "/deep" : "deep";
    p.folders.add(prefix);
  }
  put("/synthetic/" + prefix, [file("hidden-by-depth.txt")]);
  await c.run(c.t + 250);
  expect(p.projection.rows.map((r: any) => r.path)).toEqual(expectedOrder(p));
  expect(Math.max(...p.projection.rows.map((r: any) => r.depth))).toBe(40);
  expect(p.projection.rows.length).toBe(82);
  p.close();
});

test.skipIf(!paged)("page request before layout anchors the requested path; failed projection retries equal data", async () => {
  const p = await loaded(200);
  const snapshot = p.projection;
  scrollOffset = 6 + 28 * 15; // last layout belongs to page zero
  render(p); c.delay = 100;
  click("files-next"); // do not render the next page yet
  const requested = snapshot.rows[40].path;
  put("/synthetic", [file("000-new.txt"), ...files(200)]);
  watch(["external"]); await c.run(c.t + 30);
  expect(p.pageStart).toBe(41);
  expect(p.projection.rows[p.pageStart].path).toBe(requested);
  expect(scrollRequests.at(-1)).toBe(0);
  const complete = p.projection, project = p.project.bind(p);
  p.project = function* () { yield; throw Error("fixture projection interrupted"); };
  put("/synthetic", [file("000-newer.txt"), ...files(200)]);
  watch(["external"]); await c.run(c.t + 30);
  expect(p.projection).toBe(complete);
  expect(words(render(p))).toContain("File list could not be prepared");
  const count = prepares;
  p.project = project;
  await settle(p); // equal wire data, retry a failed projection only
  expect(prepares).toBe(count + 1);
  expect(p.projection.byPath.has("000-newer.txt")).toBe(true);
  expect(words(render(p))).not.toContain("File list could not be prepared");
  p.close(); noActions();
});

test.skipIf(!paged)("5000 admission under expanded, partially read and per-folder limited inputs", async () => {
  const p = await loaded(5000);
  const snapshot = p.projection;
  // First folder has 501 entries, last expands past the global cap.
  put("/synthetic/folder-00", files(501));
  put("/synthetic/folder-09", files(500));
  await settle(p, 250);
  expect(p.limited).toBe(true);
  expect(p.projection.rows.length).toBe(5000);
  expect(p.entries.get("folder-00").length).toBe(500);
  expect(p.entries.get("folder-09").length).toBe(490);
  expect(p.projection.rows.map((r: any) => r.path)).toEqual(expectedOrder(p));
  expect(p.projection.rows).not.toBe(snapshot.rows);
  const limited = p.projection, before = prepares;
  await settle(p, 250);
  expect(p.projection).toBe(limited); expect(prepares).toBe(before);
  // A stale child retains its last admitted rows and cannot borrow authority
  // from a healthy parent while pages show other unaffected rows.
  faults.set(source("/synthetic/folder-09"), { code: 0, stdout: "f\0partial", stderr: "" });
  await settle(p, 250); expect(p.projection).toBe(limited);
  expect(words(render(p))).toContain("other folder read needs attention");
  click("files-last"); render(p);
  const path = p.projection.rows.at(-1).path;
  click("file-" + path); await c.run(c.t + 2); noActions();
  expect(words(render(p))).toContain("Last verified data");
  p.close();
});

test.skipIf(!paged)("nested lower counts retain directory-first depth-first order and all rows are reachable", async () => {
  for (const n of [50, 200, 500, 1500]) {
    const folders = n > 500 ? ["a", "b", "c"] : ["a", "b"];
    const paths = [...folders, "a/sub"];
    // Include a legal second-level child, and deliberately unsorted
    // listings; the reader's existing directory-first ordering owns this.
    put("/synthetic", [...folders].reverse().map(dir));
    let remaining = n - paths.length;
    for (const path of paths) {
      const size = Math.min(path === "a" ? 499 : 500, Math.ceil(remaining / (paths.length - paths.indexOf(path))));
      put("/synthetic/" + path, [...files(size).reverse(), ...(path === "a" ? [dir("sub")] : [])]);
      remaining -= size;
    }
    const p = panel(); wait = 1; refresh(p);
    for (const path of paths) p.folders.add(path);
    await c.run(c.t + 250);
    const expected = expectedOrder(p);
    expect(expected.length).toBe(n);
    expect(p.projection.rows.map((r: any) => r.path)).toEqual(expected);
    expect(expected.slice(0, 3)).toEqual(["a", "a/sub", "a/sub/file-0000.txt"]);
    const walked: string[] = [];
    for (let page = 0; page < Math.ceil(n / 40); page++) {
      render(p); expect(keys().length).toBeLessThanOrEqual(40);
      walked.push(...keys().map(k => k.slice(5)));
      if (page + 1 < Math.ceil(n / 40)) click("files-next");
    }
    expect(walked).toEqual(expected);
    p.close(); await c.run(c.t + 2);
    // Each iteration starts a separate saved root/selection state.
    storage.clear(); noActions(); expect(watchActive).toBe(0);
  }
});

test.skipIf(!paged)("remote link replacement during chunked preparation retires the old projection and row authority", async () => {
  active = space("/synthetic", "remote"); wait = 1;
  put("/synthetic", [dir("a"), dir("b")], "remote");
  put("/synthetic/a", files(500), "remote"); put("/synthetic/b", files(500), "remote");
  const p = panel(); refresh(p); p.folders.add("a"); p.folders.add("b");
  await c.run(c.t + 100);
  const old = p.context, projection = p.projection;
  put("/synthetic/b", files(499), "remote");
  refresh(p); await c.run(c.t + 6); // 2 link observations, 3 dirs, Git top
  expect(old.preparing).toBe(true); expect(p.projection).toBe(projection);
  render(p); const menu = handler(byId("file-a/file-0000.txt"), "on_mouse_down")!;
  // The unaffected row is still on the retained page, but its live machine
  // connection is replaced before a new action can be dispatched.
  link = "replacement-link"; put("/synthetic", [file("replacement.txt")], "remote");
  menu({ position: { x: 3, y: 7 } }, c.cx);
  await c.run(c.t + 100);
  expect(old.scan.disposed).toBe(true); expect(old.projectionRequest).toBeNull();
  expect(p.projection.rows.map((r: any) => r.path)).toEqual(["replacement.txt"]);
  expect(p.context.link).not.toBe(old.link); expect(watchActive).toBe(0); noActions();
  p.close();
});

test("cold remote expand does one verified folder read without waiting for Git or siblings", async () => {
  c = new Clock(16); wait = 80; linkWait = 20; active = space("/synthetic", "remote", "remote/owner");
  const p = panel(), names = ["a", "b", "c", "d", "e", "z"];
  put("/synthetic", names.map(dir), "remote");
  git.set(source("/synthetic", "remote"), "");
  for (const n of names) put("/synthetic/" + n, [file(n + ".txt")], "remote");
  await settle(p, 1000);
  for (const n of names.slice(0, 5)) {
    render(p); click("file-" + n); await c.run(c.t + 230);
  }
  gitDelay = 1500;
  refresh(p);
  await c.run(c.t + 550);
  expect(p.context.git.flight).not.toBeNull();
  calls = [];
  render(p);
  const started = c.t;
  click("file-z");
  let firstChildren: number | null = null;
  c.onframe = () => { render(p); if (firstChildren === null && p.entries.has("z")) firstChildren = c.t - started; };
  await c.run(c.t + 200);
  expect(scans().map(r => r.path)).toEqual(["/synthetic/z"]);
  expect(firstChildren).not.toBeNull(); expect(firstChildren).toBeLessThanOrEqual(200);
  expect(p.context.git.flight).not.toBeNull();
  console.log(JSON.stringify({ case: "cold expand with five expanded siblings and Git pending", firstChildren, folderReads: scans().length }));
  p.close();
});

test("a workspace with no Git keeps a working tree and omits Git status", async () => {
  for (const on of [null, "remote"]) {
    const p = panel();
    active = space("/synthetic", on);
    gitMissing = true;
    put("/synthetic", [dir("project"), file("root.txt")], on);
    put("/synthetic/project", [file("child.txt")], on);
    await settle(p);
    expect(lane(p).phase).toBe("ready");
    expect(p.context.git.phase).toBe("ready");
    expect(p.context.head).toBeNull();
    expect(calls.filter(x => x.kind === "top" || x.kind === "marks")).toEqual([]);
    render(p); click("file-project");
    await c.run(c.t + 150);
    expect(list(p, "project")).toBe("child.txt");
    expect(words(render(p))).not.toContain("Git is unavailable");
    p.close();
  }
});

test("branch context updates for a checkout and a detached HEAD without rebuilding the tree", async () => {
  const p = panel(), src = source("/synthetic");
  git.set(src, " M tracked.txt\0");
  put("/synthetic", [file("tracked.txt")]);
  await settle(p);
  expect(p.context.head).toMatchObject({ branch: "main", detached: false });
  const tree = p.projection;
  branch = "topic/one";
  await settle(p); expect(p.context.head.branch).toBe("topic/one");
  branch = null;
  await settle(p); expect(p.context.head).toMatchObject({ branch: "a1b2c3d", detached: true });
  expect(p.projection).toBe(tree);
  expect(words(render(p))).toContain("Detached · a1b2c3d");
  expect(byId("files-root-branch")?.calls).toContainEqual(["tooltip", ["Detached · a1b2c3d\n/synthetic"]]);
  click("files-root-branch");
  expect(actions).toContainEqual(["layout.select", { stack: "panel-body", child: "changes" }]);
  click("files-find");
  expect(overlays.at(-1)?.props).toMatchObject({ intent: "open", root: "/synthetic", tab: "owner-tab" });
  p.close();
});

test("the name filter preserves parent context, expansion and the selected document", async () => {
  const p = panel();
  put("/synthetic", [dir("src"), file("readme.txt")]);
  put("/synthetic/src", [file("Engine.ts"), file("worker.ts")]);
  await settle(p); render(p); click("file-src"); await c.run(c.t + 70);
  render(p); click("file-src/worker.ts"); await c.run(c.t + 10);
  actions = []; p.setFilter("ENGINE", c.cx);
  expect(p.projection.rows.map((r: any) => r.path)).toEqual(["src", "src/Engine.ts"]);
  expect(p.file).toBe("src/worker.ts");
  expect(p.folders.has("src")).toBe(true);
  p.setFilter("", c.cx);
  expect(p.projection.byPath.has("src/worker.ts")).toBe(true);
  expect(p.file).toBe("src/worker.ts");
  render(p); click("files-collapse"); await c.run(c.t + 25);
  expect(p.folders.size).toBe(0);
  render(p); click("files-reveal"); await c.run(c.t + 100);
  expect(p.folders.has("src")).toBe(true);
  expect(p.focusedPath).toBe("src/worker.ts");
  noActions();
  p.close();
});

test("an unambiguous native watch event rereads only the changed expanded parent", async () => {
  const p = panel();
  put("/synthetic", [dir("first"), dir("second")]);
  put("/synthetic/first", [file("existing.txt")]);
  put("/synthetic/second", [file("untouched.txt")]);
  await settle(p); render(p); click("file-first"); await c.run(c.t + 100);
  render(p); click("file-second"); await c.run(c.t + 100);
  put("/synthetic/first", [file("changed.txt")]); calls = [];
  watch(["/synthetic/first/changed.txt"]); await c.run(c.t + 100);
  expect(scans().map(r => r.path)).toEqual(["/synthetic/first"]);
  expect(list(p, "first")).toBe("changed.txt");
  expect(list(p, "second")).toBe("untouched.txt");
  p.close();
});
