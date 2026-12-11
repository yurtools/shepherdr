import { launcherAgents } from "./workspace-store.js";
import { workspaceCall, startFeature, REMOTE_FEATURES_ENABLED } from "./features.js";
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, knownAgents, run, hc, setShared, openOverlay, closeOverlay, props, window, keys } from "herdr";
import { spaces, panes, inRender } from "./live.js";
import { coordinatorTab, hasRunningAssistant, requestCoordinator } from "./coordinator.js";
import { H, TEXT, RADIUS, toast } from "./ui.js";
import { catalog, catalogCall, profilePick, flatCatalog, flatProfilePick } from "./agent.js";
import { remoteConnection } from "./core/remote-session.js";
// The rows' words, the Assistant's row and the agents offered: core/menus.js (the web app's + menu reads the same).
import { NEW_MENU, assistantRow, agentChoices, agentHint } from "./core/menus.js";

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
    this.agents = []; this.catalog = {chats:[],hidden_agents:[]};
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async cx => {
      const space=spaces().find(s=>s.active),machine=space?.machine??null;
      this.menuSpace=space?.id;
      this.ownerLink=machine?await remoteConnection(hc,machine+"/t0").catch(()=>null):null;
      try { this.catalog = await workspaceCall("catalog"); this.agents = await knownAgents({ on: machine }); }
      catch { this.failed = true; }
      this.agents=launcherAgents(this.agents,this.catalog);
      // One v3 owner catalog drives registered rows; old linked helpers
      // can still supply their v2/terminal compatibility projection.
      const generic=this.agents.filter(a=>!a.shepherdrAgentManifest&&!["codex","claude"].includes(a.key));
      this.agents=generic.filter(a=>!a.key?.startsWith("custom-"));
      try{
        if(machine&&(!this.ownerLink||JSON.stringify(this.ownerLink)!==JSON.stringify(await remoteConnection(hc,machine+"/t0"))))throw new Error("The selected owner changed.");
        const flat=await flatCatalog(machine),all=flat.profiles,rows=all.filter(p=>p.enabled);
        if(machine&&JSON.stringify(this.ownerLink)!==JSON.stringify(await remoteConnection(hc,machine+"/t0")))throw new Error("The selected owner changed.");
        const legacy=new Set(flat.legacyKeys??[]),ids=new Set(all.map(p=>p.id));
        const commands=new Set(all.filter(p=>p.adapter==="terminal").map(p=>JSON.stringify([p.executable,...p.args])));
        this.agents=generic.filter(a=>!ids.has(a.key)&&(!a.key?.startsWith("custom-")||legacy.has(a.key))&&!commands.has(JSON.stringify(a.run)));
        this.agents.unshift(...rows.map(p=>({key:"profile:"+p.id,name:p.name,icon:p.adapter==="codex-native"?"icons/codex.svg":p.adapter==="claude-native"?"icons/claude.svg":"icons/shell.svg",installed:p.available===true&&p.adapter!=="acp",flat:p})));
      }catch{
        try{
          const terminal=await catalogCall("terminal-list",null,machine);
          const legacy=new Set(terminal.legacyKeys??[]);
          this.agents=generic.filter(a=>!a.key?.startsWith("custom-")||legacy.has(a.key));
          const entries=terminal.agents.map(a=>({key:a.id,name:a.name,icon:"icons/shell.svg",installed:a.available===true,run:[a.executable,...a.args],manifest:true}));
          const commands=new Set(entries.map(a=>JSON.stringify(a.run)));
          this.agents=this.agents.filter(a=>!commands.has(JSON.stringify(a.run)));this.agents.push(...entries);
        }catch{}
        try{
          const c=await catalog(machine);
          const accounts=c.profiles.filter(p=>p.enabled&&c.installations.find(i=>i.id===p.installation)?.enabled);
          this.agents.unshift(...accounts.map(p=>({key:"registered:"+p.id,name:(p.agent==="codex"?"Codex":"Claude Code")+" · "+p.name,
            icon:p.agent==="codex"?"icons/codex.svg":"icons/claude.svg",installed:p.available===true,
            selection:{agent:p.agent,profile:p.id,installation:p.installation}})));
        }catch{this.registryFailed=true;}
      }
      if(this.menuSpace!==spaces().find(s=>s.active)?.id)this.agents=[];
      cx.notify();
    });
  }
  async startAgent(a,space){
    try{
      if(!space||space.id!==this.menuSpace||spaces().find(s=>s.active)?.id!==space.id)throw new Error("The selected workspace changed.");
      const check=async()=>{if(space.machine&&(!this.ownerLink||JSON.stringify(this.ownerLink)!==JSON.stringify(await remoteConnection(hc,space.machine+"/t0"))))throw new Error("The selected owner changed.");};
      if(space.machine)await check();
      let argv=a.run;
      if(a.flat){
        const resolved=await flatProfilePick(a.flat,space.machine??null);
        if(spaces().find(s=>s.active)?.id!==space.id)throw new Error("The selected workspace changed.");
        argv=[...resolved.prefix,...(resolved.adapter==="codex-native"?["--no-daemon"]:[])];
      }
      if(a.selection){const pick=await profilePick(a.selection,space.machine??null);if(spaces().find(s=>s.active)?.id!==space.id)throw new Error("The selected workspace changed.");argv=[...pick.launch,...(pick.agent==="codex"?["--no-daemon"]:[])];}
      if(a.manifest){
        const current=(await catalogCall("terminal-list",null,space.machine??null)).agents.find(r=>r.id===a.key&&r.available);
        if(!current||JSON.stringify([current.executable,...current.args])!==JSON.stringify(argv)||spaces().find(s=>s.active)?.id!==space.id)
          throw new Error("The custom launcher changed. Reopen the + menu.");
      }
      if(!argv?.length)throw new Error("Agent unavailable.");
      if(space.machine)await check();if(spaces().find(s=>s.active)?.id!==space.id)throw new Error("The selected workspace changed.");
      run("tab.new",{name:a.name,space:space.id,argv});
    }catch(e){toast({title:"Agent did not open",body:String(e.message??e),level:"error"});}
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
    const visible=a=>a.flat||a.selection||a.manifest||!this.catalog.hidden_agents.includes(a.key);
    const installed = this.agents.filter(a => a.installed && visible(a));
    const choices = agentChoices(this.agents.filter(visible));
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
          () => void this.startAgent(a,space), a.flat?.adapter==="acp"&&!a.installed?"ACP not ready":agentHint(a, i), a.installed)))
        .when(this.agents.length === 0, el => el.child(div().px(8).py(6).text_color(t.dim).child(this.failed ? NEW_MENU.failed : NEW_MENU.loading))))
      .child(div().h(1).mx(8).my(5).bg(t.border))
      .child(this.row("space", svg("mods/workspace-chrome/plus.svg").size(14), NEW_MENU.space, () => run("tabs-tasks.newspace"), shortcut("tabs-tasks.newspace") || shortcut("space.new")))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(14), NEW_MENU.worktreeNew, () => openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } }), "", Boolean(space)))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(14), NEW_MENU.worktreeOpen, () => openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } }), "", Boolean(space)))
      .child(this.row("manage-launchers", svg("mods/workspace-chrome/settings.svg").size(14), "Manage agents…", () => openOverlay({mod:"shepherdr-settings",kind:"dialog",frame:"none",width:800,height:0.86,props:{registryOnly:true}})))
      .child(this.row("manage-shortcuts",svg("mods/workspace-chrome/settings.svg").size(14),"Manage other shortcuts…",()=>openOverlay({mod:"workspace-launchers",kind:"dialog",width:940,height:740,props:{mode:"manage"}})));
  }
}
