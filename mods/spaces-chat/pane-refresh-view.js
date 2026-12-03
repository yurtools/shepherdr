// Native, non-modal read status. No watches, clocks, modal or retry actions.
// The caller supplies a stable, read-only handler and the current scope statuses.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { TEXT, RADIUS, red } from "./ui.js";

export function refreshButton(id, label, t, onRefresh, onKey) {
  return h_flex().id(id).h(24).px(8).flex_none().items_center().rounded(RADIUS.control)
    .text_size(TEXT.label).text_color(t.muted).cursor_pointer().accessibility_label(label).tab_stop(true)
    .hover(el => el.bg(t.hover).text_color(t.foreground))
    .on_click(onRefresh)
    .when(!!onKey, el => el.on_key_down(onKey))
    .child("Refresh");
}

// Errors stay inspectable as words until a verified read succeeds. Automatic
// healthy reads are invisible; manually requested reads have a quiet status.
export function refreshDetail(id, statuses, t) {
  const lines = statuses.filter(s => s.phase !== "ready" || s.manual).map(s => {
    const prefix = s.label ? `${s.label}: ` : "";
    const text = s.error ? `${s.hasGood ? "Last verified data · " : "Not read · "}${s.error}${s.manual ? " · Retrying…" : ""}`
      : s.manual || s.phase === "refreshing" ? "Refreshing…" : "Reading…";
    return { key: s.key, text: prefix + text, error: !!s.error };
  });
  if (!lines.length) return null;
  return v_flex().id(id).flex_none().max_h(120).overflow_y_scrollbar().mx(6).my(4).p(8).gap(4).rounded(RADIUS.card).bg(t.surface)
    .border_1().border_color(t.border).text_size(TEXT.label)
    .children(lines.map(l => div().id(`${id}-${l.key}`).min_w(0).w_full()
      .text_color(l.error ? red() : t.muted).child(l.text)));
}
