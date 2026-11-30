import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, theme } from "herdr";
import { RADIUS, TEXT } from "./ui.js";

const buttonWords = { login: "Reconnect", continue: "Continue", refresh: "Refresh", wait: "Checking…" };
// Linux's collapsed rail is only 44 px wide before its list padding. Use a
// one-character control there; its full action and reason stay accessible.
const railWords = { login: "↻", continue: "›", refresh: "↻", wait: "…" };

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
    detail.child(Button.new(`machine-reconnect-${name}`).flex_none().h(24).px(collapsed ? 0 : 7).rounded(RADIUS.control)
      .when(collapsed, el => el.w(20).justify_center())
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

// Same supported layout-embedded terminal as Add machine, except this is an
// existing link's local login command. This does not need a selected tab or
// place a terminal in any space. The app closes the dialog when the PTY ends.
export function openLoginTerminal(address, name) {
  openOverlay({ kind: "dialog", key: `machine-login-${address}`, width: 640, height: 300, layout: {
    type: "column", children: [
      { type: "block", size: { px: 38 }, content: { mod: "spaces-chat", props: { view: "login-bar", name } } },
      { type: "block", content: { terminal: address } },
    ],
  } });
}

export function loginBar(t, name, close) {
  return h_flex().size_full().px(10).gap(8).items_center().bg(t.raised)
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(TEXT.body).text_color(t.foreground).truncate().child(`Reconnect ${name}`))
      .child(div().text_size(TEXT.id).text_color(t.muted).child("Authenticate here. Ctrl+C cancels.")))
    .child(Button.new("login-close").h(24).px(8).rounded(RADIUS.control).flex_none().text_size(TEXT.label)
      .text_color(t.foreground).accessibility_label("Hide login terminal").tab_stop(true).cursor_pointer()
      .hover(s => s.bg(t.hover)).focus(s => s.border_1().border_color(t.accent))
      .on_click((_e, cx) => { cx.stop_propagation(); close(); }).child("Hide"));
}

export class LoginBar {
  init() {}
  render() { const p = props(); return loginBar(theme(), p.name, () => closeOverlay(p.overlay)); }
}
