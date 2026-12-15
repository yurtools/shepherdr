// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane-chat" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
//
// Agent panes (Claude Code, Codex) also get a Chat / Terminal switch. Chat puts the `chat`
// mod in the agent pane's exact spot: it splits beside the agent's pane, then the agent's
// terminal is parked (it keeps running, without a pane), so the chat takes the whole slot and
// every other pane stays as it was. Terminal does the reverse: the terminal gets a pane
// beside the chat again and the chat closes. Parking turns core keep off; the chat turns it
// back on. Each swap's last step removes the pane this header is on, so it goes last.
// Which chat shows which agent is the agent's core label herdr.chat=<chat pane>: every screen
// sees it, and the agents list, tab bar, spaces and status bar read it (chat/parked.js).

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, run, theme, home, nextCommand, shared, setShared, openOverlay, focused } from "herdr";
import { panes, terminals, spaces, inRender } from "./live.js";
import { spaceName, chatPane, featureViews, isFeatureAssistant } from "./core/spaces.js";
import { apSpace, apWatch, apPoll, apGroup, apHeartbeatLink, COMPACT_BELOW } from "./autopilot.js";
import { button as uiButton, segmented, TEXT, RADIUS, toast, plainError } from "./ui.js";
import { on as addonOn } from "./addons.js";
// "End Claude Code?" and its buttons: core/menus.js (the web app's header asks in the same words).
import { endAgent } from "./core/menus.js";
import { companionFor, boundAgent, closeCompanion, requestCompanionMode, companionAgent } from "./companions.js";
import { popupBounds, popupAt } from "./popup.js";
import { switchSource, requestNativeSwitch, switchPending } from "./native-switch.js";
import { nativeFeatureRef, queueNativeFeature } from "./native-feature-routing.js";
import { closeAssistantPane } from "./coordinator.js";
import { paneMode, panePresentation, paneTerminal } from "./pane-presentation.js";
import { remoteMachine } from "./core/remote-session.js";

const CHAT = "chat";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// Chat reads Claude Code's and Codex's own session logs; other agents have no chat.
const chatty = (p) => Boolean(paneTerminal(p)) && (["claude-code", "codex"].includes(p.app) || terminals().some(k=>k.address===paneTerminal(p)&&k.state==="live"&&(["claude", "codex"].includes(k.program?.key)||["claude-code","codex"].includes(k.report?.app))) || ["claude", "codex"].includes(p.program?.key) ||
  (remoteMachine(paneTerminal(p)) && terminals().some(k=>k.address===paneTerminal(p)&&(k.labels?.["herdr.resume"]||k.labels?.["herdr.chat.origin"]||k.labels?.["herdr.role"]==="coordinator"))));

// A Coordinator tab's chat with no agent yet (mods/coordinator records it in shared
// "coordinator.slots"): it has the switch too; Terminal starts its agent first (mods/chat).
const lazySlot = (pane) => Object.values(shared("coordinator.slots") ?? {}).find((r) => r?.pane === pane) ?? null;

function featureOf(pane) {
  return featureViews({ features: shared('workspace.features') ?? [], spaces: spaces(), panes: panes(), terminals: terminals(),
    slots: shared('coordinator.slots') ?? {}, companions: shared('workspace.companions') ?? {} }).byPane.get(pane);
}
// The agent a chat pane shows.
const agentOf = (chat) => {
  const p=panes().find(p=>p.pane===chat);
  const native=panePresentation(p);
  const rows=terminals().filter(x=>x.state==='live'&&(native?.key&&native.mod==='chat'&&p.terminal
    ? x.address===p.terminal : chatPane(x)===chat));
  return rows.length===1?rows[0].address:null;
};

// A parked agent, shown in a chat pane: what the header shows for it.
function parked(terminal) {
  const k = terminals().find((x) => x.address === terminal);
  if (!k) return null;
  const st = ["working", "blocked", "done", "idle"].includes(k.status) ? k.status : null;
  return { program: k.program, status: st, cwd: k.foreground?.cwd ?? k.cwd ?? null, title: k.title ?? "" };
}

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    // An Assistant's header: its Autopilot, looked at again now and then (the scheduler changes it).
    cx.timer.every(4000, (cx) => apPoll(this, cx));
    this.opening = false;
    // "pane-chat.toggle" (a key, or `herdr-app do`): the focused pane switches.
    // The host cancels the pending receive when this copy closes or reloads.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const self = this.me();
        if (!self || focused()?.pane !== self.pane) continue;
        if (c === "close") { this.closePane(self.pane); continue; }
        if (c === "close-view") { if (companionFor(self.pane) && !switchPending(self.pane)) closeCompanion(self.pane); continue; }
        if (c === "wide" || c === "comfortable") { setShared("chat.width", c); continue; }
        if (c === "beside") { this.openBeside(self.pane); continue; }
        if (c !== "toggle") continue;
        const extra = companionFor(self.pane);
        if (extra) this.extraMode(extra, (panePresentation(self) ? paneMode(self) : extra.mode) === "terminal" ? "chat" : "terminal", cx, switchSource(self.pane), true);
        else if (paneMode(self) === "chat") { if (agentOf(self.pane) || self.terminal) this.toTerminal(self.pane, cx, switchSource(self.pane), true); }
        else if (chatty(self)) this.toChat(self, cx, switchSource(self.pane), true);
      }
    });
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  extraMode(record, mode, _cx, source, key = false) {
    try { requestCompanionMode(record, mode, source, key); }
    catch (e) { toast({ title: "View didn't switch", body: plainError(e), level: "info" }); }
  }

  openBeside(pane) {
    openOverlay({ mod: "workspace-agents", kind: "popup", width: 420, height: 360,
      at: popupAt(this.besideAt, 420, 360), props: { pane } });
  }

  // A 24 px icon button (split, zoom, close).
  button(t, id, icon, command, args, fn = null) {
    return h_flex()
      .id(id)
      .size(24)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(RADIUS.control)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (fn) fn(cx); else run(command, args);
        cx.notify();
      })
      .child(svg(`mods/pane-chat/${icon}.svg`).size(14));
  }

  // Both entry points bind the rendered source, not whichever view happens to
  // be focused when the persistent controller receives the request.
  toChat(p, _cx, source = switchSource(p.pane), key = false) {
    const native = nativeFeatureRef(p.pane, p.terminal);
    if (native) { try { queueNativeFeature({ ...native, type: 'swap', mode: 'chat' }); }
      catch (e) { toast({ title: plainError(e), level: 'info' }); } return; }
    this.switchMode(source, "chat", key);
  }

  toTerminal(chat, _cx, source = switchSource(chat), key = false) {
    const native = nativeFeatureRef(chat, source?.owner.address ?? agentOf(chat));
    if (native) { try { queueNativeFeature({ ...native, type: 'swap', mode: 'terminal' }); }
      catch (e) { toast({ title: plainError(e), level: 'info' }); } return; }
    this.switchMode(source, "terminal", key);
  }

  switchMode(source, mode, key) {
    try {
      if (!source) throw new Error("That agent view is no longer verified.");
      requestNativeSwitch(source, mode, { key });
    } catch (e) { toast({ title: "View didn't switch", body: plainError(e), level: "info" }); }
  }

  startLazyTerminal(pane, slot) {
    // Starting a not-yet-started Assistant is a distinct existing action,
    // never a fallback for a failed same-session switch.
    const p = switchSource(pane);
    if (p || switchPending(pane) || !slot || !panes().some(x => x.pane === pane && x.mod === CHAT) ||
        agentOf(pane) || JSON.stringify(lazySlot(pane)) !== JSON.stringify(slot)) return;
    setShared("chat.startreq", { pane, at: Date.now() });
  }

  // A chat pane's ✕ does what an agent pane's does: ends the agent, and the pane goes. It asks
  // first, in the header itself ("End Claude Code?" End agent / Cancel): this.ending.
  refuseCoveredFeatureClose(pane) {
    const p=panes().find(p=>p.pane===pane), view=panePresentation(p);
    if(companionFor(pane)||!p?.terminal||!view?.visible||view.mod!==CHAT||
        !terminals().some(k=>k.address===p.terminal&&k.state==='live'&&k.labels?.['herdr.feature']))return false;
    toast({title:'Open Terminal before closing this pane',body:'Closing the terminal pane ends its running agent.',level:'info'});
    return true;
  }

  closeChat(chat) {
    if (switchPending(chat)) return;
    if (companionFor(chat)) { closeCompanion(chat); return; }
    const native=nativeFeatureRef(chat,agentOf(chat));
    if(native){try{queueNativeFeature({...native,type:'close'});}catch(e){toast({title:plainError(e),level:'info'});}return;}
    this.ending = false;
    if (this.refuseCoveredFeatureClose(chat) || closeAssistantPane(chat)) return;
    const terminal = agentOf(chat);
    if (terminal && !terminals().find(k=>k.address===terminal)?.labels?.["herdr.feature"]) run("terminal.kill", { terminal });
    run("pane.close", { pane: chat });
  }

  closePane(pane) {
    if (switchPending(pane)) return;
    const native=nativeFeatureRef(pane);
    if(native){try{queueNativeFeature({...native,type:'close'});}catch(e){toast({title:plainError(e),level:'info'});}return;}
    if (!this.refuseCoveredFeatureClose(pane) && !closeAssistantPane(pane)) run('pane.close',{pane});
  }

  // Chat | Terminal: the shared switch (ui.js segmented), as the task view's header has it.
  switcher(t, id, chatMode, onChat, onTerminal, pending = false) {
    return segmented(id, [["chat", "Chat"], ["terminal", "Terminal"]], chatMode ? "chat" : "terminal",
      (v, _e, cx) => (v === "chat" ? onChat(cx) : onTerminal(cx)), { disabled: pending });
  }

  // One copy of Herdr's live lists for the whole render (live.js): past ~50 ms Herdr stops it.
  render(cx) {
    return inRender(() => this.draw(cx));
  }

  draw(cx) {
    const t = theme();
    const self = this.me();
    if (!self) return div();
    // A chat pane wears its agent's header: same name, folder and status.
    const extra = companionFor(self.pane);
    const chatMode = panePresentation(self) ? paneMode(self) === "chat" : extra ? extra.mode !== "terminal" : self.mod === CHAT;
    const agent = extra ? boundAgent(extra)?.address : chatMode ? agentOf(self.pane) : self.mod === CHAT && panePresentation(self)?.visible ? paneTerminal(self) : null;
    const entry = agent ? { terminal: agent } : null;
    // The new header owns the display attachment: closing the replaced pane disposes its
    // caller. Wait until that old pane has gone, then attach only a missing projection.
    if (!panePresentation(self)?.key && !switchPending(self.pane) && extra?.mode === "terminal" && (!extra.changing || Date.now() - extra.changing > 5000) && !panes().some(p => p.pane === extra.pendingPane) && agent && self.focused && !this.projecting && focused()?.shown !== agent) {
      this.projecting = true;
      cx.timer.after(0, (cx) => {
        if (focused()?.pane === self.pane && focused()?.shown !== agent) {
          if (extra.terminal !== agent) companionAgent(extra.id, agent);
          else run("terminal.show", { pane: self.pane, terminal: agent });
        }
        cx.timer.after(300, (cx) => { this.projecting = false; cx.notify(); });
      });
    }
    const p = (entry && parked(entry.terminal)) ?? self;
    const lazy = chatMode && !entry && lazySlot(self.pane);
    // An artifact (mods/artifacts: mod "art-<id>") shows its title and version.
    const art = self.mod?.startsWith("art-") ? shared("artifacts.titles")?.[self.mod] ?? self.title : null;
    const prog = extra?.label ?? (self.mod === "workspace-document" ? "Document" : ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "Shell");
    // An Assistant reads as its space ("tor-gameboy"), never its role or what it runs (SHEP-36: the composer's model
    // menu says which agent): the space's name, then its folder, quieter.
    const labels = terminals().find((x) => x.address === (agent ?? self.terminal))?.labels ?? {};
    const terminal = terminals().find(x => x.address === (agent ?? self.terminal));
    const feature = featureOf(self.pane) ?? (extra && isFeatureAssistant(terminal) &&
      (shared('workspace.features') ?? []).find(x => x.id === labels['herdr.feature'] && spaces().some(s => s.id === x.space && s.tabs.some(t => t.id === self.tab))));
    const featureId = feature?.id;
    const featureName = feature?.name;
    const isAssistant = !featureId && (Boolean(lazy) || terminals().find((x) => x.address === (agent ?? self.terminal))?.labels?.["herdr.role"] === "coordinator");
    const space = isAssistant ? spaces().find((s) => s.tabs?.some((x) => x.id === self.tab)) : null;
    const name = art ?? featureName ?? (isAssistant ? spaceName(space, { home: home() }) : chatMode && p === self ? "Chat" : prog);
    const pic = featureId ? svg("mods/coordinator/network.svg").size(14).flex_none().text_color(t.dim) : art !== null ? svg("mods/artifacts/artifacts.svg").size(14).flex_none().text_color(t.dim) : icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = self.pane;
    // Retained descriptions may outlive the live pane. Capture the exact
    // rendered identity using the lists already read in this render.
    const canSwitch = extra ? Boolean(agent) : chatMode ? Boolean(entry) || Boolean(lazy) : chatty(self);
    const source = canSwitch ? switchSource(pane, panes(), terminals(), spaces()) : null;
    const pending = switchPending(pane);
    // An Assistant (chat or terminal): its Autopilot switch on the right, before the hover buttons (none while the
    // Autopilot add-on is off).
    const apFor = !featureId && addonOn("autopilot") ? apSpace(agent ?? (chatMode ? null : self.terminal), lazy || null) : null;
    apWatch(this, apFor, cx);
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .border_b(1)
      .border_color(t.border)
      .text_size(TEXT.label)
      .on_hover((hovered, cx) => { this.hovered = hovered; if (!hovered) this.ending = false; cx.notify(); })
      .on_size_change((size, cx) => { if (Math.round(size.width) !== this.width) { this.width = Math.round(size.width); cx.notify(); } })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().max_w(260).min_w(0).truncate().font_medium().text_color(t.foreground).child(name))
      // The folder gives way first; the switch keeps its width; the gap after pushes the rest right.
      .child(div().flex_shrink_1().min_w(0).truncate().text_color(t.dim).child(folder(p.cwd)))
      .child(div().flex_1())
      .child(h_flex().id(`ph-beside-${pane}`).h(24).px(6).flex_none().items_center().rounded(RADIUS.control)
        .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover))
        .on_mouse_down("left", e => { this.besideAt = popupBounds(e); })
        .on_click((_e, cx) => { cx.stop_propagation(); this.openBeside(pane); })
        .child("Beside…"))
      .when(chatMode, el => el.child(h_flex().id(`ph-width-${pane}`).h(24).px(6).flex_none().items_center().rounded(RADIUS.control)
        .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); setShared("chat.width", shared("chat.width") === "comfortable" ? "wide" : "comfortable"); })
        .child(shared("chat.width") === "comfortable" ? "Comfortable" : "Wide")))
      .when(Boolean(extra), el => el.child(this.button(t, `ph-view-close-${pane}`, "close", null, null, () => { if (!switchPending(pane)) closeCompanion(pane); })))
      // The status in words, right-aligned with the controls: "Working…" with its spinner, "Needs you", nothing at
      // rest (done is the normal state, no mark).
      .when(st === "working", el => el.child(h_flex().flex_none().gap(6).items_center().text_color(t.muted)
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900))
        .when((this.width ?? Infinity) >= COMPACT_BELOW, el => el.child(div().whitespace_nowrap().child("Working…")))))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(RADIUS.control).bg(t.blocked + "26").text_size(TEXT.id).font_semibold().text_color(t.blocked).child("Needs you")))
      // Autopilot sits with the other controls on the right, not mid-bar after the folder.
      // "Write a heartbeat" before it, so nothing after the switch comes and goes with it.
      .when(Boolean(apFor), (el) => el.child(apHeartbeatLink(this, apFor, pane) ?? div())
        .child(apGroup(this, t, apFor, pane, (this.width ?? Infinity) < COMPACT_BELOW)))
      // Ending a chat's agent asks first, in place of the hover buttons.
      .when(Boolean(entry) && this.ending === true, el => el
        .child(div().flex_none().whitespace_nowrap().text_color(t.foreground).child(endAgent(prog).ask))
        .child(uiButton(`ph-end-no-${pane}`, endAgent(prog).cancel, { kind: "plain", onClick: () => { this.ending = false; } }))
        .child(uiButton(`ph-end-${pane}`, endAgent(prog).verb, { kind: "primary", onClick: () => this.closeChat(pane) })))
      // Hover buttons come before the switch so Chat | Terminal never moves.
      .when(this.hovered && !(entry && this.ending === true), el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, self.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .when(!entry && !extra, el => el.child(this.button(t, `ph-x-${pane}`, "close", null, null, () => this.closePane(pane))))
        .when(Boolean(entry) && !extra, el => el.child(this.button(t, `ph-x-${pane}`, "close", null, null, () => { if(terminals().find(k=>k.address===entry?.terminal||k.address===entry?.address)?.labels?.["herdr.feature"])this.closeChat(pane);else if (!closeAssistantPane(pane)) this.ending = true; }))))
      .when(canSwitch, (el) => el.child(this.switcher(t, `ph-mode-${pane}`, chatMode,
        (cx) => extra ? this.extraMode(extra, "chat", cx, source) : this.toChat(self, cx, source),
        // No agent yet: the chat starts it (no first message) and then shows its terminal.
        (cx) => extra ? this.extraMode(extra, "terminal", cx, source) : (lazy && !source ? this.startLazyTerminal(pane, lazy) : this.toTerminal(pane, cx, source)), pending)));
  }
}
