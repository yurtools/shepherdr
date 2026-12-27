import { workspaceCall, startFeature, REMOTE_FEATURES_ENABLED } from "./features.js";
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, hc, setShared, openOverlay, closeOverlay, props, window, keys } from "herdr";
import { spaces, panes, inRender } from "./live.js";
import { coordinatorTab, hasRunningAssistant, requestCoordinator } from "./coordinator.js";
import { H, TEXT, RADIUS, toast } from "./ui.js";
import { flatCatalog, flatProfilePick } from "./agent.js";
import { remoteConnection } from "./core/remote-session.js";
// The rows' words, the Assistant's row and the agents offered: core/menus.js (the web app's + menu reads the same).
import { NEW_MENU, assistantRow, agentChoices, agentHint } from "./core/menus.js";
import { profileAgentChoice } from "./core/agent-catalog.js";

function shortcut(name) {
  const k = keys().find(b => b.section === "global" && b.action === name);
  if (!k?.keys.trim()) return "";
  const mac = window()?.platform === "macos";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd" };
  return k.keys.trim().split(/\s+/).map(stroke => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") { key = "-"; parts.pop(); }
    const held = new Set(parts.map(m => alias[m.toLowerCase()] ?? m.toLowerCase()));
    if (/^[A-Z]$/.test(key)) held.add("shift");
    const label = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1).toLowerCase();
    return [...Object.keys(names).filter(m => held.has(m)).map(m => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

export default class NewMenu extends View {
  init(_props, cx) {
    this.agents = []; this.catalog = {chats:[]}; this.loading = true;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const space=spaces().find(s=>s.active),machine=space?.machine??null;
    this.menuScope=space?{id:space.id,machine,folder:space.folder??null}:null;
    // Browser shortcuts are separate from agent registration.
    cx.spawn(async cx => {
      try {
        const catalog=await workspaceCall("chat-shortcuts");
        this.catalog={chats:catalog.chats??[]};
      } catch {}
      cx.notify();
    });
    cx.spawn(async cx => {
      try {
        if (!this.menuScope) return;
        this.ownerLink=machine?await remoteConnection(hc,machine+"/t0"):null;
        await this.checkOwner(machine);
        const flat=await flatCatalog(machine);
        await this.checkOwner(machine);
        if (!this.menuCurrent()) throw new Error("The selected workspace changed.");
        this.agents=flat.profiles.map(p=>{
          const choice=profileAgentChoice(p);
          return {...choice,key:choice.kind,icon:p.adapter==="codex-native"?"icons/codex.svg":p.adapter==="claude-native"?"icons/claude.svg":"icons/shell.svg",flat:p};
        });
      } catch { this.registryFailed=true; }
      finally { this.loading=false; cx.notify(); }
    });
  }
  menuCurrent(space=spaces().find(s=>s.active)) {
    const matches=s=>s&&this.menuScope&&s.id===this.menuScope.id&&(s.machine??null)===this.menuScope.machine&&(s.folder??null)===this.menuScope.folder;
    return Boolean(matches(space)&&matches(spaces().find(s=>s.active)));
  }
  async checkOwner(machine) {
    if(machine&&(!this.ownerLink||JSON.stringify(this.ownerLink)!==JSON.stringify(await remoteConnection(hc,machine+"/t0"))))
      throw new Error("The selected owner changed.");
  }
  async startAgent(a,space) {
    try {
      if (!this.menuCurrent(space)) throw new Error("The selected workspace changed.");
      if (!a?.flat||!this.agents.includes(a)||!profileAgentChoice(a.flat).installed)
        throw new Error("The registered agent is unavailable. Reopen the + menu.");
      const machine=this.menuScope.machine;
      await this.checkOwner(machine);
      const resolved=await flatProfilePick(a.flat,machine);
      await this.checkOwner(machine);
      if (!this.menuCurrent(space)) throw new Error("The selected workspace changed.");
      const argv=[...resolved.prefix,...(resolved.adapter.endsWith('-native')?resolved.args:[]),...(resolved.adapter==="codex-native"?["--no-daemon"]:[])];
      run("tab.new",{name:a.name,space:space.id,...(this.menuScope.folder?{folder:this.menuScope.folder}:{}),argv});
    } catch(e) { toast({title:"Agent did not open",body:String(e.message??e),level:"error"}); }
  }
  row(id, icon, name, action, hint = "", enabled = true) {
    const t = theme();
    // lib/ui.js's menu row sizes (32, a 16 icon slot); its icon may be a picture, so drawn here.
    return h_flex().id(id).h(H.lg).px(8).gap(8).rounded(RADIUS.control).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click(() => { if (enabled) { closeOverlay(props().overlay); action(); } })
      .child(div().size(16).flex_none().flex().items_center().justify_center().child(icon))
      .child(div().flex_1().min_w(0).truncate().child(name)).child(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(hint));
  }
  // One copy of Herdr's live lists for the whole render (live.js): past ~50 ms Herdr stops it.
  render(cx) {
    return inRender(() => this.draw(cx));
  }

  draw() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const choices = agentChoices(this.menuCurrent(space)?this.agents:[]);
    const installed = choices.filter(a => a.installed);
    // One coordinator per space: once there is one, the row goes to it. On another machine it runs there.
    const coordTab = coordinatorTab(space);
    const coordinate = () => coordTab ? run("tab.select", { id: coordTab.id }) : requestCoordinator(space);
    const canCoordinate = Boolean(coordTab || space);
    const aRow = assistantRow({ open: Boolean(coordTab || space && hasRunningAssistant(space)) });
    return v_flex().min_h(0).w_full().h(Math.min(760, 305 + (Math.min(10, Math.max(1, choices.length)) + this.catalog.chats.length) * H.lg)).bg(t.popover).p(5).overflow_y_scrollbar().text_size(TEXT.body)
      .id("new-menu").track_focus(this.handle)
      .on_key_down((e) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        if (e.key === "c" && canCoordinate) { closeOverlay(props().overlay); coordinate(); return; }
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        closeOverlay(props().overlay);
        void this.startAgent(agent,space);
      })
      .child(this.row("terminal", svg("icons/shell.svg").size(14), NEW_MENU.terminal, () => run("tab.new", { space: space?.id }), shortcut("tab.new")))
      .child(this.row("coordinator", svg("mods/coordinator/network.svg").size(14), aRow.label, coordinate,
        aRow.hint, canCoordinate))
      .child(this.row("browser", svg("mods/coordinator/network.svg").size(14), "New browser tab…", () => openOverlay({mod:"workspace-launchers",kind:"dialog",width:640,height:490,props:{mode:"browser"}})))
      .child(this.row("feature", svg("mods/coordinator/network.svg").size(14), "Start feature…", () => startFeature(space), space?.machine&&!REMOTE_FEATURES_ENABLED ? "Local spaces only for now" : "", Boolean(space&&(!space.machine||REMOTE_FEATURES_ENABLED))))
      .children(this.catalog.chats.map(chat => this.row(`web-${chat.id}`, svg("mods/coordinator/network.svg").size(14), chat.name, () => { setShared("workspace.browser.request",{...chat,space:space?.id,at:Date.now(),nonce:Math.random()}); })))
      .child(div().h(28).flex_none().px(8).flex().items_center().text_size(TEXT.label).font_medium().text_color(t.dim).child(NEW_MENU.agents))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .children(choices.map((a, i) => this.row(a.key, a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14), a.name,
          () => void this.startAgent(a,space), agentHint(a, i), a.installed)))
        .when(choices.length === 0, el => el.child(div().px(8).py(6).text_color(t.dim).child(!space ? "Select a space first" : this.loading ? NEW_MENU.loading : this.registryFailed || !this.menuCurrent(space) ? NEW_MENU.failed : NEW_MENU.empty))))
      .child(div().h(1).mx(8).my(5).bg(t.border))
      .child(this.row("space", svg("mods/workspace-chrome/plus.svg").size(14), NEW_MENU.space, () => run("tabs-tasks.newspace"), shortcut("tabs-tasks.newspace") || shortcut("space.new")))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(14), NEW_MENU.worktreeNew, () => openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } }), "", Boolean(space)))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(14), NEW_MENU.worktreeOpen, () => openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } }), "", Boolean(space)))
      .child(this.row("manage-launchers", svg("mods/workspace-chrome/settings.svg").size(14), "Manage agents…", () => openOverlay({mod:"shepherdr-settings",kind:"dialog",frame:"none",width:800,height:0.86,props:{registryOnly:true}})))
      .child(this.row("manage-shortcuts",svg("mods/workspace-chrome/settings.svg").size(14),"Manage other shortcuts…",()=>openOverlay({mod:"workspace-launchers",kind:"dialog",width:940,height:740,props:{mode:"manage"}})));
  }
}
