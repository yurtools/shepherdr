import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { RADIUS, TEXT } from "./ui.js";

const buttonWords = { login: "Reconnect", continue: "Continue", refresh: "Refresh", wait: "Checking…" };
const railWords = { login: "Login", continue: "Open", refresh: "Check", wait: "…" };

// The machine entry's second line is separate from the draggable/folding
// header. The action therefore cannot select a space or start a header drag.
export function connectionRow(t, name, status, collapsed, act) {
  const { label, action, reason, feedback } = status;
  const description = `${name}: ${label}. ${reason}${feedback ? ` ${feedback}` : ""}`;
  const row = v_flex().id(`machine-connection-${name}`).flex_none().px(collapsed ? 2 : 8).pb(5).gap(3);
  const detail = h_flex().gap(5).items_center().when(collapsed, el => el.justify_center());
  if (!collapsed) detail.child(div().flex_1().min_w(0).text_size(TEXT.label).text_color(t.muted).child(label));
  if (action) {
    const words = buttonWords[action];
    detail.child(Button.new(`machine-reconnect-${name}`).flex_none().h(24).px(collapsed ? 4 : 7).rounded(RADIUS.control)
      .border_1().border_color(t.input).bg(t.raised).text_color(t.foreground).text_size(TEXT.label)
      .accessibility_label(`${words} ${name}. ${description}`).tab_stop(action !== "wait")
      .disabled(action === "wait").when(action !== "wait", el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .focus(s => s.border_color(t.accent)).on_click((_e, cx) => { cx.stop_propagation(); act(action, cx); }))
      .child(collapsed ? railWords[action] : words));
  } else if (collapsed) detail.child(div().text_size(TEXT.label).text_color(t.dim).accessibility_label(description).child("·"));
  row.child(detail);
  if (!collapsed) row.child(div().text_size(TEXT.id).line_height("15px").text_color(t.dim).child(feedback || reason));
  return row;
}
