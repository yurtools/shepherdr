// Inert eager materialization of the actual Files description. Copy
// mods/workspace-files to scratch, rename main.js to files.js, then use
// this as main.js. Never call Files.init(), a watch, read or file action.
import { View } from "gpui-kit";
import { v_flex, ScrollHandle } from "gpui-base";
import { theme } from "herdr";
import Files from "./files.js";
import { RefreshLane } from "./core/pane-refresh.js";

const noop = () => {};
const data = rows => ({ rows, limited: false });
const lane = (scope, value, error = null) => {
  const l = new RefreshLane(scope);
  if (value !== null) l.good = { data: value, contentKey: JSON.stringify(value), authorityKey: JSON.stringify(value) };
  l.error = error;
  return l;
};
function fixture(state) {
  const host = Object.create(Files.prototype), root = "/fixture/project", key = "synthetic-" + state;
  const rootData = data([{ name: "sub", dir: true }, { name: "current.txt", dir: false }]);
  const child = data([{ name: "retained.txt", dir: false }]);
  const marks = { [root + "/current.txt"]: "M" };
  const missing = state === "error", stale = state === "stale";
  const ctx = { cwd: root, key, space: "fixture", on: null, scan: new RefreshLane(key), dirs: new Map(),
    git: lane(key + "/git", missing ? null : marks, stale ? "Git status could not be read." : missing ? "Project folder could not be verified." : null),
    refreshClick: noop, refreshKey: noop };
  if (missing) ctx.scan.manual = true;
  ctx.dirs.set("", lane(key, missing ? null : rootData, missing ? "Incomplete folder listing." : null));
  if (!missing) ctx.dirs.set("sub", lane(key + "/sub", child, stale ? "Folder is unavailable." : null));
  Object.assign(host, { root, on: null, context: ctx, entries: new Map(missing ? [] : [["", rootData.rows], ["sub", child.rows]]),
    folders: new Set(missing ? [] : ["sub"]), file: missing ? null : "current.txt", selectionRevision: 0,
    marks: missing ? {} : marks, limited: false, rowClick: noop, rowMenu: noop, anotherDocument: noop, chooseRoot: noop });
  if (host.project) {
    ctx.paths = [...ctx.dirs.keys()];
    ctx.issues = new Set([...ctx.dirs].filter(([, l]) => l.error).map(([path]) => path));
    host.scroll = ScrollHandle.new();
    host.resetProjection();
    const builder = host.project(ctx, false);
    let step = builder.next();
    while (!step.done) step = builder.next();
    host.publishProjection(step.value);
  }
  return host;
}
export default class Fixture extends View {
  init() { this.panels = ["ready", "stale", "error"].map(fixture); }
  render() {
    const t = theme();
    return v_flex().w(320).gap(8).bg(t.background).text_color(t.foreground)
      .children(this.panels.map(p => p.view(p.context, t, "fixture-tab").id(p.context.key).h(220).flex_none()));
  }
}
