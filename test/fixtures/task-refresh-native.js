// Inert eager native materialization. Copy mods/tasks into scratch,
// rename main.js to tasks.js, use this file as main.js. No Tasks.init(),
// watch, read, scheduler, task decision, or actual task/permission state.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import Tasks from "./tasks.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";

const t = {
  background: "#18181b", foreground: "#f4f4f5", muted: "#d4d4d8", dim: "#a1a1aa",
  border: "#3f3f46", surface: "#27272a", hover: "#3f3f46", selected: "#52525b",
};
const noop = () => {};
const ready = { phase: "ready", hasGood: true, manual: false, error: null };
const stale = { phase: "stale", hasGood: true, manual: false, error: "Task list reader exited with code 1." };
const missing = { phase: "error", hasGood: false, manual: false, error: "Task list output is incomplete." };

export default class Fixture extends View {
  init() {
    this.host = Object.create(Tasks.prototype);
    Object.assign(this.host, { accept: noop, rowMenu: noop });
    const list = { machine: null, folder: "/fixture", slug: "fixture", prefix: "FIX" };
    this.p = { list, task: { id: 1, title: "Synthetic ready task", created: 1000, state: "ready" }, section: "ready", live: [] };
  }
  render() {
    return v_flex().w(320).gap(8).bg(t.background).text_color(t.foreground)
      .children([ready, stale, { ...stale, manual: true }, missing, { phase: "pending", manual: true }].map((status, i) => {
        const detail = refreshDetail(`fixture-detail-${i}`, [{ key: "local", label: "This computer", ...status }], t);
        const token = status.phase === "ready" ? {} : null;
        const action = this.host.acceptButton(this.p, t, token);
        return v_flex().id(`fixture-${i}`).border_1().border_color(t.border)
          .child(h_flex().h(42).px(8).items_center().child(div().flex_1().child("Tasks"))
            .child(refreshButton(`fixture-refresh-${i}`, "Refresh tasks", t, noop, noop)))
          .when(!!detail, e => e.child(detail))
          .when(!!status.hasGood, e => e.child(this.host.line(`fixture-row-${i}`, {
            glyph: div().size(12).rounded(6).bg("#3dd68c"), ref: "FIX-1", title: "Synthetic ready task",
            sub: token ? "Ready to accept" : "Last verified", action,
          }, t)));
      }));
  }
}
