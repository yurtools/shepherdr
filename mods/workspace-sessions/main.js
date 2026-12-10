import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, TextView } from "gpui-base";
import { props, theme, closeOverlay, nextCommand, spaces as currentSpaces } from "herdr";
import { spaces, inRender } from "./live.js";
import { historyScope, historyKey, historyRowKey, previewKey, requestSession } from "./session-history.js";
import { button, segmented, plainError } from "./ui.js";
import { keepKeys, dropKeys } from "./keyholder.js";
import Sidebar from "./sidebar.js";
import { stamp } from "./stamp.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { sameHistoryScope, sameRenderedScope, readHistoryList, readHistoryPreview, readStatus, refreshKey } from "./history-refresh.js";
export default class Sessions extends View {
  init(_props, cx) {
    if (props()?.sidebar) { this.sidebar = new Sidebar(); this.sidebar.init(cx); return; }
    this.handle = cx.focus_handle(); this.handle.focus();
    this.keyHolder = `dialog:sessions:${props()?.overlay ?? "history"}`;
    keepKeys(this.keyHolder);
    cx.timer.every(1500, () => keepKeys(this.keyHolder));
    this.search = InputState.new({ placeholder: "Search conversations or accounts…" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.search.focus();
    cx.timer.after(300, () => this.search.focus());
    this.filter = "closed"; this.rows = []; this.messages = []; this.lane = null; this.previewLane = null;
    this.refresh(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "refresh") this.refresh(cx, true);
        if (command === "all") { this.filter = "all"; cx.notify(); }
        if (command.startsWith("preview-")) { const row = this.rows.find(r => r.key === command.slice(8)); if (row) this.select(row, cx); }
      }
    });
  }
  close() {
    if (this.sidebar) return this.sidebar.close();
    this.closed = true; this.lane?.dispose(); this.previewLane?.dispose();
    this.search?.release(); dropKeys(this.keyHolder);
  }
  refresh(cx, manual = false) {
    if (this.closed) return;
    const space = currentSpaces().find(s => s.id === props()?.space);
    let scope, error;
    try { scope = historyScope(space); } catch (e) { error = plainError(e); }
    const identity = scope ? historyKey(scope) : null;
    if (!this.lane || identity !== this.lane.scope) {
      this.lane?.dispose(); this.previewLane?.dispose();
      this.lane = scope ? new RefreshLane(identity) : null;
      this.scope = scope; this.scopeError = error; this.spaceName = space?.name || "This space";
      this.rows = []; this.selected = null; this.messages = []; this.previewLane = null;
      cx.notify();
    }
    const lane = this.lane;
    if (!lane) return;
    cx.spawn(async cx => {
      const leading = !lane.flight, previewAt = this.previewRequests ?? 0;
      await lane.request(ticket => readHistoryList(lane, ticket, scope, scope.space), delta => {
        if (this.closed || this.lane !== lane) return;
        if (delta.content) {
          this.rows = lane.good?.data ?? [];
          const row = this.rows.find(r => r.key === this.selected?.key) ??
            this.rows.find(r => r.key === props()?.selected) ?? this.rows.find(r => !r.terminal) ?? this.rows[0];
          const before = this.previewLane;
          this.setSelection(row);
          if (this.previewLane && this.previewLane !== before) this.readPreview(cx, lane.manual);
        }
        if (delta.content || delta.status) cx.notify();
      }, { manual });
      if (this.closed || this.lane !== lane || !leading) return;
      if (!sameHistoryScope(scope, props()?.space)) { this.refresh(cx); return; }
      // The preview is independently read even on an equal successful list.
      // The leading burst (including a dirty trailing read) owns this request.
      if (lane.phase === "ready" && this.selected && (this.previewRequests ?? 0) === previewAt) this.readPreview(cx, manual);
    });
  }
  setSelection(row) {
    if (row && this.selected && previewKey(row) === previewKey(this.selected)) {
      this.selected = row; return;
    }
    this.previewLane?.dispose();
    this.selected = row ?? null; this.messages = [];
    this.previewLane = row ? new RefreshLane(JSON.stringify([historyKey(this.scope), previewKey(row)])) : null;
  }
  select(row, cx) {
    if (this.closed || !sameHistoryScope(this.scope, props()?.space) ||
        !this.rows.some(r => historyRowKey(r) === historyRowKey(row))) return;
    const before = this.previewLane;
    this.setSelection(row);
    if (before !== this.previewLane) cx.notify();
    this.readPreview(cx);
  }
  readPreview(cx, manual = false) {
    const lane = this.previewLane, row = this.selected, scope = this.scope;
    if (!lane || !row) return;
    this.previewRequests = (this.previewRequests ?? 0) + 1;
    const current = () => !this.closed && lane === this.previewLane && sameHistoryScope(scope, props()?.space) &&
      previewKey(row) === previewKey(this.selected);
    cx.spawn(async cx => {
      await lane.request(ticket => readHistoryPreview(lane, ticket, scope, row, current), delta => {
        if (!current()) return;
        if (delta.content) this.messages = lane.good?.data ?? [];
        if (delta.content || delta.status) cx.notify();
      }, { manual });
    });
  }
  open(row, token, selection, beside = null) {
    if (this.closed || !row || !this.lane?.permits(token) || !sameHistoryScope(this.scope) ||
        props()?.space !== this.scope.space || selection !== this.previewLane || !this.selected ||
        historyRowKey(this.selected) !== historyRowKey(row) || beside && props()?.pane !== beside) return;
    requestSession(this.scope, row, beside);
    closeOverlay(props()?.overlay);
  }
  render(cx) { return inRender(() => this.sidebar ? this.sidebar.draw(cx) : this.draw(cx)); }
  draw(cx) {
    const t = theme(), current = sameRenderedScope(this.scope, spaces().find(s => s.id === props()?.space)), selected = current ? this.selected : null, q = this.search.value().trim().toLowerCase();
    const token = current ? this.lane?.authority() : null, previewLane = this.previewLane, besidePane = props()?.pane;
    const listDetail = refreshDetail("sessions-list-read", [readStatus(current ? this.lane : null, "Sessions", this.scopeError)], t);
    const previewDetail = selected ? refreshDetail("sessions-preview-read", [readStatus(this.previewLane, "Preview")], t) : null;
    const refresh = (_e, cx) => { cx.stop_propagation(); this.refresh(cx, true); };
    const filtered = (current ? this.rows : []).filter(r => (this.filter === "all" || !r.terminal) && (!q || `${r.title} ${r.tabTitle ?? ""} ${r.account} ${r.kind} ${r.cwd}`.toLowerCase().includes(q)));
    const list = filtered.slice(0, 100);
    const muted = text => div().text_size(12).text_color(t.dim).child(text);
    const left = v_flex().w(320).flex_none().h_full().min_h(0).border_r(1).border_color(t.border)
      .child(v_flex().p(12).gap(10)
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Sessions"))
        .child(muted(this.spaceName ?? "This space"))
        .child(Input.new(this.search).w_full().text_size(13))
        .child(segmented("sessions-filter", [["closed", "Closed"], ["all", "All"]], this.filter, (id, _e, cx) => { this.filter = id; cx.notify(); })))
      .when(!!listDetail, el => el.child(listDetail))
      .child(v_flex().id("session-list").flex_1().min_h(0).overflow_y_scroll().px(6).pb(8).gap(3)
        .children(list.map(row => v_flex().id(`session-${row.key}`).p(10).gap(5).rounded(8).cursor_pointer()
          .bg(selected?.key === row.key ? t.selected : t.popover).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.select(row, cx))
          .child(div().truncate().font_medium().text_size(13).text_color(t.foreground).child(row.title))
          .child(h_flex().gap(7).text_size(11).text_color(t.dim).child(row.kind==="claude"?"Claude Code":"Codex").child(row.account).child(row.terminal ? "Open" : "Closed").child(stamp(row.updated)))
          .child(div().truncate().text_size(11).text_color(t.dim).child(row.cwd))))
        .when(current && this.lane?.phase === "ready" && !list.length, el => el.child(div().p(10).child(muted(q ? "No matching conversations." : this.filter === "closed" ? "No closed conversations yet. All shows running sessions too." : "No saved conversations in this space’s folder yet."))))
        .when(filtered.length > list.length, el => el.child(div().p(10).child(muted("Showing 100 results. Search to narrow the list.")))))
      .child(h_flex().p(10).gap(8).items_center().child(muted(current && this.lane?.good ? `${filtered.length} conversations` : "Conversations")).child(div().flex_1())
        .child(refreshButton("sessions-refresh", "Refresh sessions and preview", t, refresh, refreshKey(refresh))));
    const right = v_flex().flex_1().min_w(0).h_full().min_h(0)
      .child(h_flex().flex_none().p(16).gap(8).items_center().border_b(1).border_color(t.border)
        .child(v_flex().flex_1().min_w(0).gap(5)
          .child(div().truncate().font_medium().text_size(14).text_color(t.foreground).child(selected?.title ?? "Choose a conversation"))
          .when(Boolean(selected), el => el.child(muted(`${selected?.account} · ${selected?.model ?? "Saved model"}${selected?.effort ? ` · ${selected.effort}` : ""}`))))
        .when(Boolean(selected), el => el.child(button("sessions-resume", "Open", { kind: "primary", disabled: !token, onClick: () => this.open(selected, token, previewLane) }))
          .child(button("sessions-beside", "Beside", { kind: "secondary", disabled: !token || !props()?.pane, onClick: () => this.open(selected, token, previewLane, besidePane) })))
        .child(button("sessions-close", "×", { kind: "plain", onClick: () => closeOverlay(props()?.overlay) })))
      .child(v_flex().id("session-preview").flex_1().min_h(0).overflow_y_scroll().p(18).gap(14)
        .when(!!previewDetail, el => el.child(previewDetail))
        .when(!selected, el => el.child(muted("Closed conversations stay available here. Open reads the saved conversation without starting an agent.")))
        .children((selected ? this.messages : []).map((message, i) => v_flex().gap(6).p(10).rounded(8).when(message.role === "user", el => el.bg(t.raised))
          .child(div().text_size(11).text_color(t.dim).child(message.role === "user" ? "You" : selected?.kind==="claude"?"Claude Code":"Codex"))
          .child(TextView.markdown(`history-${selected?.key}-${i}`, message.text).selectable(true))))
        .when(Boolean(selected) && this.previewLane?.phase === "ready" && !this.messages.length, el => el.child(muted("No recent messages in this preview.")))
        .when(Boolean(selected) && this.previewLane?.phase === "ready", el => el.child(muted("Recent messages · Open shows the saved conversation in read-only Chat with Find."))));
    return h_flex().id("space-sessions").track_focus(this.handle).size_full().min_h(0).rounded(12).border_1().border_color(t.border).bg(t.popover).overflow_hidden()
      .on_key_down((e) => { if (e.key === "escape") closeOverlay(props()?.overlay); })
      .child(left).child(right);
  }
}
