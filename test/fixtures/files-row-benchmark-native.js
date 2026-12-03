// Inert actual native eager builder benchmark, identical fixture for the
// accepted SHA and the paged implementation. No real Files.init, filesystem,
// actions, timers, watches, link or application data. A fresh check per sample.
// The driver writes only synthetic configuration to bench-config.js.
import { View, div } from "gpui-kit";
import { ScrollHandle, v_flex } from "gpui-base";
import { theme } from "herdr";
import Files from "./files.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { count, warm, busy, full } from "./bench-config.js";

const root = "/fixture/project", tab = "fixture-tab";
const noop = () => {};
const dir = name => ({ name, dir: true }), file = name => ({ name, dir: false });
const lane = (scope, rows) => {
  const l = new RefreshLane(scope);
  const value = { rows, limited: false };
  l.good = { data: value, contentKey: JSON.stringify(value), authorityKey: JSON.stringify(value) };
  return l;
};

function fixture(n) {
  // First sizes are flat. 1503 is the audit's 3 * 500 files + 3 folders.
  // 5000 is 10 folders + 4990 files, within TOTAL. Every listing <=500.
  const host = Object.create(Files.prototype), entries = new Map(), dirs = new Map(), folders = new Set();
  const children = n > 500 ? Math.ceil(n / 501) : 0;
  const roots = children ? Array.from({ length: children }, (_, i) => dir("folder-" + String(i).padStart(2, "0"))) :
    Array.from({ length: n }, (_, i) => file("file-" + String(i).padStart(4, "0") + ".txt"));
  entries.set("", roots);
  let remaining = n - roots.length;
  for (const child of children ? roots : []) {
    folders.add(child.name);
    const size = Math.min(500, remaining);
    entries.set(child.name, Array.from({ length: size }, (_, i) => file("file-" + String(i).padStart(4, "0") + ".txt")));
    remaining -= size;
  }
  for (const [path, rows] of entries) dirs.set(path, lane(path, rows));
  const git = new RefreshLane("git");
  git.good = { data: {}, contentKey: "{}", authorityKey: "{}" };
  const context = { cwd: root, key: "fixture", space: "fixture", on: null, dirs, paths: [...dirs.keys()], issues: new Set(), git,
    scan: new RefreshLane("fixture"), refreshClick: noop, refreshKey: noop };
  Object.assign(host, { root, on: null, context, entries, folders, file: null, selectionRevision: 0, marks: {},
    limited: false, rowClick: noop, rowMenu: noop, anotherDocument: noop, chooseRoot: noop });
  const prep = [];
  if (host.project) {
    host.scroll = ScrollHandle.new();
    host.resetProjection();
    const work = host.project(context, false);
    let step;
    do {
      const start = performance.now();
      step = work.next();
      prep.push(performance.now() - start);
    } while (!step.done);
    const start = performance.now();
    host.publishProjection(step.value);
    prep.push(performance.now() - start);
    if (host.projection.rows.length !== n) throw Error("wrong projection count");
  } else {
    const start = performance.now();
    host.prepare(context, false);
    prep.push(performance.now() - start);
  }
  return { host, context, prep };
}

function draw(f, t, full) {
  const { host, context } = f;
  // For full descriptions, record actual row builders as well as elapsed.
  if (full) {
    let rows;
    const original = host.rows;
    host.rows = function (...args) { const built = original.apply(this, args); rows = built.length; return built; };
    const element = host.view(context, t, tab);
    host.rows = original;
    return { element, rows };
  }
  const rows = host.project ? host.rows(t, context, tab) : host.rows("", 0, [], t, context, tab);
  return { element: div().children(rows), rows: rows.length };
}

export default class Benchmark extends View {
  init() {
    this.f = fixture(count);
    // Warm the same row-building code with a 40-row description; avoids a
    // second unbounded legacy draw in the same 50ms native render budget.
    if (warm) this.w = fixture(40);
  }
  render() {
    const t = theme();
    if (this.w) draw(this.w, t, full);
    // Bounded adjacent foreground computation, not concurrent system stress.
    // Same operation and iteration count for both versions.
    const busyStart = performance.now();
    let checksum = 0;
    if (busy) for (let i = 0; i < 20000; i++) checksum = (checksum + (i ^ (i >>> 3))) | 0;
    const busyMs = performance.now() - busyStart;
    const start = performance.now();
    const { element, rows } = draw(this.f, t, full);
    const ms = performance.now() - start;
    const report = "FILES_BENCH " + JSON.stringify({ count, warm, busy, full, rows, ms, busyMs, checksum, prep: this.f.prep });
    return v_flex().child(div().child(report)).child(element);
  }
}
