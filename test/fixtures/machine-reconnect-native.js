// Scratch native check only: the real connection row, with made-up link
// states. No Spaces.init(), live core query, terminal, or overlay action.
import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { connectionStatus } from "./machine-links.js";
import { connectionRow, loginBar } from "./machine-connection-row.js";

const t = { foreground: "#f4f4f5", muted: "#d4d4d8", dim: "#a1a1aa", raised: "#27272a", input: "#52525b", hover: "#3f3f46", accent: "#f59e0b" };
const inert = () => { throw Error("The fixture must not start a login or refresh"); };
const examples = [
  ["Login required", "needs_login", false, false],
  ["Link disconnected", "unreachable", false, false],
  ["Core connecting", "connecting", false, false],
  ["Login terminal pending", "needs_login", true, false],
  ["Starting a login", "needs_login", false, true],
  ["Login ended", "needs_login", false, false, "Login ended without reconnecting. Try again if login is still needed."],
  ["Healthy link", "connected", false, false],
];
export default class Fixture extends View {
  render() {
    return v_flex().w(260).gap(4).children(examples.map(([name, state, active, busy, feedback], i) => {
      const machine = { name: `demo-${i}`, state };
      const status = connectionStatus(machine, state, active, busy, feedback);
      const box = v_flex().child(div().h(28).px(8).text_size(12).text_color(t.foreground).child(name));
      if (status) box.child(connectionRow(t, machine.name, status, false, inert));
      return box;
    })).child(v_flex().w(28).child(div().text_size(11).child("Rail"))
      .child(connectionRow(t, "narrow", connectionStatus({ name: "narrow" }, "needs_login", false, false), true, inert)))
      .child(div().w(260).h(38).child(loginBar(t, "demo-machine", inert)));
  }
}
