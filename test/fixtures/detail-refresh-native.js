// Inert eager native materialization; not pixels or pointer dispatch.
// Scratch: copy the four scoped mod directories into ONE fixture directory
// (their shared copies agree), rename their main.js as artifacts.js,
// task-artifacts.js, task-pr.js, retain chat/panel.js as panel.js. Replace
// dirs.js (no top-level shell), task-thread-state.js and taskwhere.js with
// synthetic stubs before using this as main.js. Never run a real mod init.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";
import Artifacts from "./artifacts.js";
import TaskArtifacts from "./task-artifacts.js";
import PullRequest from "./task-pr.js";
import { PanelHost } from "./panel.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { where } from "./taskwhere.js";

const noop = () => {};
const index = { id: "fixture-1234", title: "Synthetic report", version: 2, folder: "/fixture/repo",
  task: "FIX-1", at: 1000, created: 1000, versions: [{ v: 1 }, { v: 2 }] };
const status = { phase: "stale", error: "An index contains invalid data.", manual: false, hasGood: true };
const task = { id: 1, slug: "fixture", folder: "/fixture/repo", ref: "FIX-1", title: "Synthetic task",
  created: 1000, state: "ready", space: "fixture", agents: [] };
const want = { task: "FIX-1", title: task.title, terminal: null, historical: true };
const pr = { number: 12, title: "Synthetic pull request", state: "open", url: "https://github.example/fixture/repo/pull/12",
  files: 1, add: 2, del: 1, head: "fixture", base: "main",
  checks: [{ name: "Synthetic check", url: "https://github.example/fixture/check", state: "pass" }] };
function lane(key, data, error) {
  const result = new RefreshLane(key);
  result.good = { data, contentKey: "fixture", authorityKey: "fixture" };
  result.error = error;
  return result;
}

export default class Fixture extends View {
  init() {
    this.artifacts = Object.create(Artifacts.prototype);
    Object.assign(this.artifacts, { all: true, opening: null, refresh: noop, open: noop });
    this.taskArts = Object.create(TaskArtifacts.prototype);
    Object.assign(this.taskArts, { opening: null, open: noop });
    this.header = Object.create(PanelHost.prototype);
    Object.assign(this.header, { rec: task, cur: want, recordLane: lane("record", { record: task, stamp: "fixture" }, "The task record could not be verified."),
      taskUsage: () => null, dot: () => div().size(14).bg("#888888"), refreshTask: noop, accept: noop,
      accepting: false });
    this.pr = Object.create(PullRequest.prototype);
    this.pr.scope(where());
    this.pr.lane.good = { data: { pr }, contentKey: "fixture", authorityKey: "fixture" };
    this.pr.lane.error = "GitHub didn't answer. Refresh to retry.";
  }
  render(cx) {
    const t = theme();
    const labels = (id, title, label) => h_flex().h(34).px(8).gap(6).items_center()
      .child(div().flex_1().child(title)).child(refreshButton(id, label, t, noop, noop));
    const view = { machine: null, people: new Map(), openMods: new Set(), shown: null, token: null };
    return v_flex().w(340).gap(8).bg(t.background).text_color(t.foreground)
      .child(v_flex().id("artifact-fixture").border_1().border_color(t.border)
        .child(labels("art-refresh", "Artifacts", "Refresh artifacts"))
        .child(refreshDetail("art-fixture-detail", [{ key: "list", ...status }], t))
        .child(this.artifacts.row(index, t, view)))
      .child(v_flex().id("header-fixture").border_1().border_color(t.border).gap(8)
        .child(this.header.barRow(t, "idle", null))
        .child(this.header.taskBlock(t, { want, st: "idle", addr: null })))
      .child(v_flex().id("task-artifact-fixture").border_1().border_color(t.border)
        .child(labels("task-art-refresh", "Task artifacts", "Refresh task artifacts"))
        .child(refreshDetail("task-art-fixture-detail", [{ key: "list", ...status, manual: true }], t))
        .child(this.taskArts.row(t, { id: index.id, title: index.title, v: index.version, proof: true, at: index.at },
          { ref: task.ref, selection: "fixture" }, want, status, false)))
      .child(this.pr.render(cx).h(260).flex_none());
  }
}
