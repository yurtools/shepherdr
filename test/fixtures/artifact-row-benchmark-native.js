// Synthetic actual native recipe/index eager descriptions, outside live app state.
import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme } from "herdr";
import Artifacts from "./artifacts.js";
import RecipeView from "./recipe-view.js";
import { artifactSnapshot } from "./core/detail-snapshot.js";
import { problems, withIds } from "./recipe.js";
import { kind, count, busy, query } from "./bench-config.js";
const root = "/fixture/repo";
const noop = () => {};
const trip = () => { throw Error("fixture action refused"); };
function table(n) {
  const recipe = { recipe: 1, blocks: [{ type: "table", id: "table-fixture",
    columns: Array.from({ length: 8 }, (_, j) => ({ label: "Column " + j, align: j % 2 ? "right" : "left" })),
    rows: Array.from({ length: n }, (_, i) => Array.from({ length: 8 }, (_, j) => "Cell-" + i + "-" + j)) }] };
  if (problems(recipe).length) throw Error("Invalid fixture");
  return withIds(recipe).blocks[0];
}
function index(n) {
  const rows = Array.from({ length: n }, (_, i) => {
    const folder = root + "-" + Math.floor(i / 100);
    return { id: "report-" + i, title: "Report " + i, task: "FIX-" + i, publisher: "fixture",
      version: 2, folder, at: 1700000000000 - i * 1000, created: 1699999900000 - i * 1000,
      versions: [{ v: 1, at: 1699999900000 - i * 1000 }, { v: 2, at: 1700000000000 - i * 1000 }] };
  });
  const files = [];
  for (let i = 0; i < n; i += 100) files.push(["repo-" + i + ".json", { folder: rows[i].folder, artifacts: rows.slice(i, i + 100) }]);
  const got = artifactSnapshot({ folder: null, files }, "all", root);
  if (!got.ok || got.items.length !== n) throw Error("Invalid index fixture");
  return got;
}
export default class Benchmark extends View {
  init(_, cx) {
    const inert = { timer: { every: noop }, bind_keys: noop, focus_handle: () => cx.focus_handle(), spawn: trip, notify: noop };
    if (kind === "table") {
      this.host = Object.create(RecipeView.prototype);
      this.host.init({}, inert);
      this.block = table(count);
    } else {
      this.host = Object.create(Artifacts.prototype);
      this.host.init({}, inert);
      this.host.scope();
      const data = index(count);
      this.host.lane.good = { data, contentKey: "fixture", authorityKey: "fixture" };
      this.host.items = data.items;
      this.host.store = { folder: data.folder, name: "", machine: null };
      this.host.query.set_value(query);
      const row = this.host.row.bind(this.host);
      this.host.row = (...args) => { this.built++; return row(...args); };
    }
  }
  render(cx) {
    this.built = 0;
    const t = theme();
    const b0 = performance.now();
    let checksum = 0;
    if (busy) for (let i = 0; i < 20000; i++) checksum = (checksum + (i ^ (i >>> 3))) | 0;
    const busyMs = performance.now() - b0;
    const start = performance.now();
    const element = kind === "table" ? this.host.block(this.block, t, cx) : this.host.render(cx);
    const ms = performance.now() - start;
    return v_flex().child(div().child("ART_BENCH " + JSON.stringify({ kind, count, busy, query, ms, busyMs, checksum, built: this.built }))).child(element);
  }
}
