// Inert materialization of real Sessions/Feature draw methods and the
// shared native link status strips. Use sessions-refresh-native-setup.py
// to make a scratch mod; do NOT run workspace-sessions or Spaces init.
import { View, div } from "gpui-kit";
import { InputState, h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";
import Sessions from "./sessions.js";
import Sidebar from "./sidebar.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { connectionRow } from "./machine-connection-row.js";
import { scope, space, rows } from "./fixture-io.js";

function lane(data, error = null) {
  const l = new RefreshLane(JSON.stringify([scope.space, scope.folder]));
  if (data !== null) l.good = { data, contentKey: JSON.stringify(data), authorityKey: JSON.stringify(data) };
  l.error = error; return l;
}
const noop = () => {};
export default class Fixture extends View {
  init(_p,cx) {
    const search = () => InputState.new({placeholder:"Search…"});
    const sidebar = section => Object.assign(Object.create(Sidebar.prototype),{
      search:search(),filter:"all",section,space,scope,lane:lane(rows,"Session reader failed. (Exit 1)"),
      rows,featureActions:new Set(),selected:rows[1].key,width:300
    });
    this.sessions = sidebar("sessions");
    this.features = sidebar("features");
    this.dialog = Object.assign(Object.create(Sessions.prototype),{
      search:search(),filter:"all",scope,spaceName:space.name,lane:lane(rows),
      rows,selected:rows[1],messages:[{role:"assistant",text:"Retained preview from Account two."}],
      previewLane:lane([{role:"assistant",text:"Retained preview from Account two."}],"Session reader failed. (Exit 1)"),
      handle:cx.focus_handle()
    });
  }
  render(cx) {
    const t=theme(),status={key:"links",label:"Machine links",phase:"stale",error:"Could not read machine links and login status.",hasGood:true,manual:false};
    return v_flex().gap(8).bg(t.background).text_color(t.foreground)
      .child(h_flex().gap(8)
        .child(this.sessions.draw(cx).w(300).h(270).flex_none())
        .child(this.features.draw(cx).w(300).h(270).flex_none())
        .child(v_flex().w(280).h(270).flex_none()
          .child(div().p(8).child("Machine links"))
          .child(refreshDetail("fixture-link-detail",[status],t))
          .child(refreshButton("fixture-link-refresh","Refresh machine links",t,noop,noop))
          .child(connectionRow(t,"Fixture link",{label:"Disconnected",action:"refresh",reason:"The core is not connected."},false,noop))))
      .child(this.dialog.draw(cx).h(300).w(920).flex_none());
  }
}
