// A task's Artifacts (SHEP-60): what its agent and its helpers made or updated, its proof first (marked Proof), then
// newest first; each with its title (without the task's id in front), how many versions and when. A click opens it in
// the artifact viewer (its versions, Mark up) over the task's chat. A child of the Tasks panel's task view, beside
// Files, Changes and Browser; the header finds them (mods/chat/panel.js loadArts, core/task-artifacts.js, as the web's
// Artifacts tab) into shared "tasks.thread.artifacts" and counts them on its switch. None: a quiet line.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, setShared } from "herdr";
import { activeTaskThread, threadIdentity } from "./task-thread-state.js";
import { openViewer } from "./artview.js";
import { titleInTask } from "./core/task-artifacts.js";
import { TEXT, RADIUS, toast } from "./ui.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { selectionKey, readTaskRecord, artsContext, readTaskArts } from "./task-detail-read.js";
import { sameValue } from "./detail-read.js";

const ICON = "mods/artifacts/artifacts.svg";

// "just now", "5m ago", "2h ago", "3d ago", as the web and the Artifacts panel say it
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}

// Only the exact task selection and current record source, never another
// task's shared result. Status is independent of the last verified rows.
function mine(w = activeTaskThread()) {
  const a = shared("tasks.thread.artifacts"), where = shared("tasks.thread.where");
  if (!a || !w || a.identity !== threadIdentity(w) || a.selection !== selectionKey(w)) return null;
  if (a.list && (where?.selection !== a.selection || where?.reader !== a.reader || !sameValue(where.recordSource, a.taskSource))) return null;
  return a;
}
const recordStatus = w => {
  const status = shared("tasks.thread.recordStatus");
  return status?.selection === selectionKey(w) ? status : { phase: "pending", hasGood: false };
};
const lease = a => a && JSON.stringify([a.selection, a.source, a.inputKey, a.epoch, a.revision, a.generation]);
export default class TaskArtifacts extends View {
  init(_props, cx) {
    this.opening = null;
    // "2h ago" moves on
    cx.timer.every(60000, (cx) => cx.notify());
  }

  refresh(w, cx) {
    if (!w?.key || selectionKey(activeTaskThread()) !== selectionKey(w)) return;
    setShared("tasks.thread.artifacts.refresh", { selection: selectionKey(w), nonce: `${Date.now()}:${Math.random()}` });
    cx.notify();
  }

  open(a, snap, w, record, cx) {
    const expected = lease(snap), selection = selectionKey(w);
    const current = () => !this.closed && selectionKey(activeTaskThread()) === selection &&
      recordStatus(w).phase === "ready" && recordStatus(w).reader === record.reader && recordStatus(w).revision === record.revision && recordStatus(w).epoch === record.epoch && mine(w)?.status?.phase === "ready" && lease(mine(w)) === expected;
    if (!current() || this.opening?.selection === selection) return;
    const opening = this.opening = { id: a.id, selection };
    cx.notify();
    const area = shared("chat.areas")?.thread?.area ?? null;
    const verify = async () => {
      if (!current()) return false;
      const task = await readTaskRecord(w, current);
      if (!current() || !task.ok || !task.record || !sameValue(task.source, snap.taskSource)) return false;
      const context = artsContext(w, task.record, task.source);
      if (context.inputKey !== snap.inputKey) return false;
      const r = await readTaskArts(context, current);
      return current() && r.ok && sameValue(r.source, snap.source) && sameValue(r.list.find(row => row.id === a.id), a);
    };
    cx.spawn(async (cx) => {
      try {
        if (!await verify() || !current()) {
          toast({ title: "Artifact changed", body: "Refresh the artifacts and open it again.", level: "error" }); return;
        }
        const indexed = a.record;
        await openViewer({ id: a.id, title: a.title, version: a.v, latest: a.v, machine: snap.machine }, area, undefined,
          { current, verify, matches: r => r.id === a.id && r.version === a.v && r.folder === indexed.folder &&
            (r.created ?? null) === (indexed.created ?? null) && r.title === a.title });
      } finally {
        if (this.opening === opening) { this.opening = null; cx.notify(); }
      }
    });
  }

  close() { this.closed = true; }

  note(t, title, text) {
    return v_flex().flex_1().items_center().justify_center().px(24).gap(6)
      .child(svg(ICON).size(18).flex_none().text_color(t.dim))
      .child(div().pt(2).text_size(13).font_medium().text_color(t.muted).child(title))
      .when(Boolean(text), (el) => el.child(div().max_w(260).text_center().text_size(TEXT.label).text_color(t.dim).child(text)));
  }

  row(t, a, snap, w, record, ready) {
    const busy = this.opening?.id === a.id && this.opening.selection === snap.selection;
    return h_flex().id(`task-art-${a.id}`).w_full().min_w(0).px(10).py(8).gap(10).items_start().rounded(RADIUS.control)
      .when(ready, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.open(a, snap, w, record, cx); }))
      .child(div().pt(1).flex_none().child(svg(ICON).size(14).text_color(a.proof ? t.accent : t.dim)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().min_w(0).gap(8).items_center()
          .child(div().min_w(0).truncate().text_size(13).text_color(t.foreground).child(titleInTask(a.title, snap.ref, a.proof)))
          .when(Boolean(a.proof), (el) => el.child(div().flex_none().h(18).px(7).flex().items_center().rounded(9).bg(t.selected)
            .text_size(11).font_medium().text_color(t.muted).child("Proof"))))
        .child(div().min_w(0).truncate().text_size(TEXT.label).text_color(t.dim)
          .child(busy ? "Opening…" : [`${a.v} ${a.v === 1 ? "version" : "versions"}`, a.at ? ago(a.at) : null].filter(Boolean).join(" · "))));
  }

  render(_cx) {
    const t = theme();
    const root = v_flex().id("task-artifacts").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13);
    const w = activeTaskThread();
    if (!w) return root.child(this.note(t, "No task open."));
    const a = mine(w), record = recordStatus(w);
    const status = a?.status ?? (record.missing
      ? { phase: "error", error: "The task record no longer exists.", hasGood: false }
      : record.phase === "ready" ? { phase: "pending", hasGood: false } : record);
    const ready = status.phase === "ready" && record.phase === "ready";
    const statuses = [{ key: "artifacts", ...status }];
    if (a?.list && record.phase !== "ready") statuses.push({ key: "record", label: "Task", ...record });
    const detail = refreshDetail("task-art-refresh-detail", statuses, t);
    root.child(h_flex().h(34).flex_none().px(8).items_center().gap(6).border_b(1).border_color(t.border)
      .child(div().flex_1().text_size(TEXT.label).text_color(t.muted).child("Task artifacts"))
      .child(refreshButton("task-art-refresh", "Refresh task artifacts", t, (_e, cx) => this.refresh(w, cx), (e, cx) => {
        if (["enter", "space"].includes(e.keystroke)) { cx.stop_propagation(); this.refresh(w, cx); }
      })));
    if (detail) root.child(detail);
    if (!a?.list) return root;
    if (!a.list.length) return root.child(this.note(t, "No artifacts yet", "Reports and proofs this task's agent makes show here."));
    return root.child(v_flex().id("task-artifacts-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(2)
      .children(a.list.map(x => this.row(t, x, a, w, record, ready))));
  }
}
