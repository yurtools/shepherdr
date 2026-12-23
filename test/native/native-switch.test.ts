// Exact header methods + real persistent controller, with an inert 0.1.20
// host model. No real app, process, permission, task helper or terminal IO.
import { beforeEach, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { branch, leaf, leaves, split, remove, type Node } from "../fixtures/native-switch-geometry";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiKit, fakeGpuiBase, byId, built, handler } from "../../service/fake-gpui";
import { rememberChatRead } from "../../mods/chat/resume-cache.js";

const KEY = "workspace.native-switches";
const LABEL = "herdr.chat";
const ok = (v: any = {}) => ({ code: 0, stdout: JSON.stringify(v), stderr: "" });
const rejected = () => ({ code: 1, stdout: '{"error":"fixture refusal"}', stderr: "" });
const lost = () => ({ code: 1, stdout: "", stderr: "fixture lost receipt" });
const clone = <T>(x: T): T => structuredClone(x);
type Pane = { pane: string, tab: string, mod?: string, terminal?: string, zoomed?: boolean };
type Event = { at: number, op: string, [k: string]: any };
class Host {
  clock = 0; serial = 0; delay = 0; rpc = 1; trace: Event[] = [];
  pending: { at: number, fn: () => void }[] = [];
  state = new Map<string, any>([["addons.off", ["autopilot"]]]);
  ps: Pane[] = []; ts: any[] = [];
  tab = "tab"; space = "space"; focus = "old"; shown: string | null = null;
  errors: string[] = []; jobs: Promise<any>[] = []; tick: (() => void) | null = null;
  close: (() => void) | null = null; props = { pane: "old" };
  mode = "chat"; agent: any; feature: any = null; placementDelay = 0; parkDelay = 0;
  bindDelay = 0; labelDelay = 0; wrongTab = false; wrongSibling = false; unavailable = false; link = "core-a";
  refusal = ""; missingReceipt = ""; neverApply = ""; labelNoop = false; badBind = false; summaryForeground = true; sortedShared = false;
  peakActive = 0; unsafe = 0; launches = 0; selectionChange: (() => void) | null = null;
  beforeExec: ((cmd: string) => void) | null = null; afterLabel: (() => void) | null = null;
  holdGet: (() => Promise<void>) | null = null;
  holdGeometry: (() => Promise<void>) | null = null; holdFeatureGet: (() => Promise<void>) | null = null;
  afterFeatureGet: (() => void) | null = null; afterFeatureUpdate: (() => void) | null = null;
  layoutReadMs = 0; layoutTimeouts: number[] = [];
  commands: string[] = []; reusedReceipt = ""; errorAfterApply = "";
  // The installed host maintains herdr.space for mounted terminals; parking
  // removes it. Keep/park may change that label before the next full hc get.
  mountLabels = false;
  roots = new Map<string,Node>();
  zoom: string|null = null;
  root(tab:string) {
    const ps=this.ps.filter(p=>p.tab===tab).map(p=>p.pane), old=this.roots.get(tab);
    if(old&&leaves(old).length===ps.length&&leaves(old).every(id=>ps.includes(id)))return old;
    const n=branch(`${tab}-root`,"row",ps.map(id=>leaf(id)));this.roots.set(tab,n);return n;
  }
  constructor(mode = "chat", feature = false, companion = false) {
    this.mode = mode;
    this.agent = { address: "agent", state: "live", created_ms: 21, pid: 41, keep: true,
      foreground: { pid: 42, name: "codex" }, argv: ["env", "CODEX_HOME=/fixture/account", "codex"],
      report: { session_id: "fixture-logical" }, program: { agent: true, name: "Codex" }, labels: {} };
    if (mode === "chat" && !companion) this.agent.labels[LABEL] = "old";
    if (feature) {
      Object.assign(this.agent.labels, { "herdr.role": "feature", "herdr.feature": "f",
        "herdr.coordinator.space": "space", "herdr.chat.slot": "feature-f" });
      this.feature = { id: "f", space: "space", folder: "/fixture", kind: "codex", session: "fixture-logical",
        home: "/fixture/account", settings: { profile: "fixture" }, name: "Feature", terminal: "agent",
        created: 101, status: "active", pane: "stale", tab: "stale", view: mode };
      this.state.set("workspace.features", [clone(this.feature)]);
      this.state.set("coordinator.slots", { "feature-f": { feature: "f", space: "space", folder: "/fixture", pane: "stale", tab: "stale" } });
    }
    this.ts = [this.agent];
    this.ps = [{ pane: "old", tab: "tab", ...(mode === "chat" ? { mod: "chat" } : { terminal: "agent" }) }];
    if (companion) {
      this.agent.labels[LABEL] = "primary";
      this.ps.push({ pane: "primary", tab: "other", mod: "chat" });
      if (mode === "terminal") { this.ps[0].terminal = "display-0"; this.shell("display-0"); this.shown = "agent"; }
      this.state.set("workspace.companions", { extra: { pane: "old", tab: "tab", terminal: "agent", mode, label: "Extra" } });
    }
    this.ps.push({ pane: "unrelated", tab: "other", terminal: "unrelated-shell" });
    this.shell("unrelated-shell");
  }
  shell(address: string) {
    const p = 200 + this.ts.length;
    this.ts.push({ address, state: "live", created_ms: p, pid: p, foreground: { name: "bash", pid: p }, labels: {}, keep: true });
  }
  nextCommand() {return this.commands.length?Promise.resolve(this.commands.shift()):new Promise(()=>{});}
  note(op: string, data = {}) { this.trace.push({ at: this.clock, op, leaves: this.ps.filter(p => p.tab === "tab").map(p => p.pane), focus: this.focus, ...data }); }
  advance(ms: number) {
    this.clock += ms;
    for (;;) {
      const i = this.pending.findIndex(e => e.at <= this.clock);
      if (i < 0) break;
      this.pending.splice(i, 1)[0].fn();
    }
  }
  later(ms: number, fn: () => void) { if (!ms) fn(); else this.pending.push({ at: this.clock + ms, fn }); }
  select(pane: string) {
    this.focus = pane; this.tab = this.ps.find(p => p.pane === pane)?.tab ?? this.tab;
    this.shown = null;
  }
  mount(p: Pane, after = this.focus, direction = "right") { const root=this.root(p.tab); if(!split(root,after,p.pane,direction))root.children!.push(leaf(p.pane)); this.zoom=null; const i=this.ps.findIndex(x=>x.pane===after);this.ps.splice(i<0?this.ps.length:i+1,0,p); this.select(p.pane); this.note("mounted", { pane:p.pane, tab:p.tab, owner:p.terminal ?? null }); }
  inventory() { return clone(this.ps).map(p=>({...p,zoomed:this.zoom===p.pane})); }
  summary() { return clone(this.ts).map(t=>{if(!this.summaryForeground)delete t.foreground;return t;}); }
  readShared(k:string) {
    const v=clone(this.state.get(k));
    const sort=(v:any):any=>v&&typeof v==="object"?(Array.isArray(v)?v.map(sort):Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])]))):v;
    return this.sortedShared?sort(v):v;
  }
  spaces() { return [{ id: this.space, active: true, machine: null, tabs: ["tab","other"].map(id => ({
    id, active: this.tab === id, zoomed: this.ps.some(p=>p.tab===id&&p.pane===this.zoom), panes: this.ps.filter(p => p.tab === id).length })) }]; }
  focused() { return { space: this.space, tab: this.tab, pane: this.focus,
    terminal: this.ps.find(p => p.pane === this.focus)?.terminal ?? null, shown: this.shown }; }
  getRecord() { return this.state.get(KEY)?.[this.agent.address]; }
  set(k:string, v:any) {
    this.state.set(k, clone(v));
    this.note("shared",{key:k});
    if (k === KEY) {
      const active = Object.values(v).filter((r:any) => ["queued","running"].includes(r.phase)).length;
      this.peakActive = Math.max(this.peakActive, active);
      this.note("journal", { phase: this.getRecord()?.phase ?? "done", placement: this.getRecord()?.placement, retirement: this.getRecord()?.retirement });
    }
  }
  guardRetire(pane:string, requireLink:boolean) {
    const r = this.getRecord(), old = this.ps.find(p=>p.pane===pane), replacement=this.ps.find(p=>p.pane===r?.replacement);
    if (!old || !replacement || old.tab !== replacement.tab || this.ps.filter(p=>p.tab===old.tab).length < 2 ||
        (requireLink && (r.modeTo === "chat" ? this.agent.labels[LABEL] !== replacement.pane :
          this.agent.labels[LABEL] || replacement.terminal !== this.agent.address))) {
      this.unsafe++; throw Error("TRIPWIRE: unsafe source retirement");
    }
  }
  async hc(a:string[]) {
    const [cmd,address] = a; this.advance(this.rpc);
    if (cmd === "get") {
      this.note("get", { address }); if (this.holdGet) await this.holdGet();
      const t = this.ts.find(t=>t.address===address); return t ? ok(t) : rejected();
    }
    if (cmd === "label") {
      this.note("label", { value:a[2].split("=")[1] });
      const r = this.getRecord();
      const restoring = r?.retry && r.placement === 'ack' && r.placementPending === false && !r.retirement &&
        r.mode === 'terminal' && r.modeTo === 'chat' && !r.chat && a[2] === `${LABEL}=` &&
        this.agent.labels[LABEL] === r.replacement && !this.ps.some(p=>p.pane===r.replacement) &&
        this.ps.filter(p=>p.tab===r.tab).length === 1 && this.ps.some(p=>p.pane===r.pane && p.terminal===this.agent.address);
      if (!restoring && !this.ps.some(p=>p.pane===r?.replacement && p.tab===r.tab)) { this.unsafe++; throw Error("TRIPWIRE: label before mount"); }
      this.advance(this.labelDelay);
      if (this.refusal === "label") return rejected();
      if (!this.labelNoop) this.agent.labels[LABEL] = a[2].split("=")[1];
      this.afterLabel?.();
      return ok();
    }
    if (cmd === "keep") { this.note("core.keep"); this.agent.keep = true; return this.refusal === "core.keep" ? rejected() : ok(); }
    if (cmd === "machine" && a[1] === "ls") return ok({ machines: [{ name:"peer", state:"connected", id:this.link, session:"default" }] });
    this.launches++; throw Error("TRIPWIRE: unexpected hc " + cmd);
  }
  async exec(bin:string,a:string[],options:any = {}) {
    if (bin === "sh" && a[2] === "native-switch-layout") {
      if (this.holdGeometry) await this.holdGeometry();
      this.layoutTimeouts.push(options.timeout);
      if (this.layoutReadMs > (options.timeout ?? Infinity)) throw Error('fixture read-only geometry timeout');
      this.advance(this.rpc + this.layoutReadMs);this.note("doc.get");
      return ok({result:{value:{spaces:[{id:"space",tabs:["tab","other"].map(id=>({id,root:this.root(id),zoomed:this.ps.some(p=>p.tab===id&&p.pane===this.zoom)?this.zoom:null}))}]}}});
    }
    if (bin !== "herdr-app" || a[0] !== "do") { this.launches++; throw Error("TRIPWIRE: unexpected exec"); }
    const cmd=a[1], d=JSON.parse(a[2]); this.advance(this.rpc);
    this.note(cmd,d); this.beforeExec?.(cmd);
    if (this.refusal === cmd) return rejected();
    if (cmd === "pane.focus") { this.select(d.pane); return ok(); }
    if (cmd === "pane.zoom") { this.zoom=this.zoom===d.pane?null:d.pane;return ok(); }
    if (cmd === "terminal.keep" || cmd === "pane.split") {
      const pane="made-"+(++this.serial);
      const dest = cmd === "terminal.keep" ? this.tab : this.ps.find(p=>p.pane===d.pane)?.tab;
      const p:Pane = { pane, tab: this.wrongTab ? "other" : dest!,
        ...(cmd === "terminal.keep" ? { terminal: d.terminal } : d.mod ? { mod:d.mod } : { terminal:"display-"+this.serial }) };
      if (!dest) throw Error("TRIPWIRE: missing source");
      const target=cmd==="terminal.keep"?(this.wrongSibling?"sibling":this.focus):d.pane;
      const mount = () => {
        if (cmd === "terminal.keep") {
          this.agent.keep = true;
          if (this.mountLabels) this.agent.labels["herdr.space"] = this.space;
        }
        if (!p.mod && cmd === "pane.split") this.shell(p.terminal!);
        this.mount(p,target,d.place??d.direction);
      };
      if (cmd !== this.neverApply) this.later(this.placementDelay,mount);
      this.selectionChange?.();
      return this.errorAfterApply===cmd?rejected():this.missingReceipt === cmd ? lost() : ok({ pane:this.reusedReceipt||pane, pending: !!this.placementDelay });
    }
    if (cmd === "terminal.park") {
      const p = this.ps.find(p=>p.terminal===d.terminal)!;
      this.guardRetire(p?.pane,true);
      if (cmd !== this.neverApply) this.later(this.parkDelay,()=>{
        remove(this.root(p.tab),p.pane);this.ps=this.ps.filter(x=>x!==p);this.agent.keep=false;
        if (this.mountLabels) delete this.agent.labels["herdr.space"];
        this.note("parked");
      });
      return this.missingReceipt === cmd ? lost() : ok({ pending: true });
    }
    if (cmd === "terminal.show") {
      if (this.ps.some(p=>p.terminal===d.terminal)) { this.select(this.ps.find(p=>p.terminal===d.terminal)!.pane); return ok(); }
      this.select(d.pane); this.shown=d.terminal; return ok();
    }
    if (cmd === "pane.close") {
      this.guardRetire(d.pane,!this.getRecord()?.extra);
      const old=this.ps.find(p=>p.pane===d.pane)!;remove(this.root(old.tab),old.pane);this.ps=this.ps.filter(p=>p.pane!==d.pane);this.note("closed");return ok();
    }
    this.launches++;throw Error("TRIPWIRE: unexpected command "+cmd);
  }
  async call(cmd:string,p:any) {
    this.advance(this.rpc); this.note(cmd,{pane:p.pane});
    if (cmd === "feature-get") { if (this.holdFeatureGet) await this.holdFeatureGet(); this.afterFeatureGet?.(); return clone(this.feature); }
    if (cmd === "feature-update") {
      const r=this.getRecord();
      const restoring = r?.retry && r.placement === 'ack' && r.placementPending === false && !r.retirement &&
        r.mode === 'terminal' && r.modeTo === 'chat' && !r.chat && this.agent.labels[LABEL] === '' &&
        p.pane === r.featurePosition[0] && p.tab === r.featurePosition[1] && p.view === r.featurePosition[2] &&
        !this.ps.some(p=>p.pane===r.replacement) && this.ps.filter(p=>p.tab===r.tab).length === 1;
      if (!restoring && !this.ps.some(p=>p.pane===r?.replacement && p.tab===r.tab)) { this.unsafe++;throw Error("TRIPWIRE: Feature bind before mount"); }
      this.advance(this.bindDelay);
      if (this.refusal === cmd) throw Error("fixture bind refused");
      if (!this.badBind) Object.assign(this.feature,p);
      this.afterFeatureUpdate?.();
      return clone(this.feature);
    }
    throw Error("unexpected feature call");
  }
  cx = { notify:()=>this.note("notify"), timer:{every:(_ms:number,f:any)=>this.tick=()=>f(this.cx),after:()=>{}},
    sleep:async(ms:number)=>{this.advance(ms);await Promise.resolve();},
    spawn:(fn:any)=>{const work=Promise.resolve(fn(this.cx));this.jobs.push(work);return work;},
    stop_propagation:()=>{} };
  async drain() { this.tick?.(); await Promise.all(this.jobs.splice(0)); }
}
let h: Host = new Host();
mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({
  panes:()=>h.inventory(), terminals:()=>h.summary(), spaces:()=>h.spaces(), focused:()=>h.focused(),
  machines:()=>[{name:h.agent.address.includes("/")?"peer":null,layout:h.unavailable?"unavailable":"ready"}],
  nextCommand:()=>h.nextCommand(),
  props:()=>h.props, theme:()=>new Proxy({}, {get:()=>"#555555"}), home:()=>"/fixture",
  shared:(k:string)=>h.readShared(k), setShared:(k:string,v:any)=>h.set(k,v),
  hc:(a:string[])=>h.hc(a), exec:(b:string,a:string[],options:any)=>b==="sh"&&a[1]?.includes("SHEPHERDR_HOME")?Promise.resolve(ok({})):h.exec(b,a,options),
  run:(cmd:string)=>{h.launches++;throw Error("TRIPWIRE: queued "+cmd);},
  notify:(e:any)=>h.note("toast",{title:e?.title}), agents:()=>[],
}));
const { default: Header } = await import("../../mods/pane-chat/main.js");
const S = { ...await import("../../mods/tabs-tasks/native-switch.js"), ...await import("../../mods/tabs-tasks/native-switch-controller.js") };
const C = await import("../../mods/pane-chat/companions.js");
const { default: Chat } = await import("../../mods/chat/main.js");
const header = () => Object.create(Header.prototype);
function setup(mode="chat", feature=false, companion=false) {
  h = new Host(mode, feature, companion);
  h.close=S.watchNativeSwitches(h.cx,e=>h.errors.push(String(e)),{workspaceCall:(c:string,p:any)=>h.call(c,p),directionFor:async()=>"down"});
  return h;
}
function press(mode=h.mode, pane="old") {
  const v=header();
  if (mode==="terminal") v.toChat(h.ps.find(p=>p.pane===pane),h.cx);
  else v.toTerminal(pane,h.cx);
}
const ops = () => h.trace.map(e=>e.op);
const count = (op:string) => ops().filter(x=>x===op).length;
function untouched() { expect(h.unsafe).toBe(0); expect(h.launches).toBe(0); expect(h.agent.pid).toBe(41); expect(h.agent.foreground.pid).toBe(42); }
function success(mode:string, feature=false) {
  expect(h.errors).toEqual([]);
  expect(h.ps.filter(p=>p.tab==="tab")).toHaveLength(1);
  expect(h.getRecord()).toBeUndefined();
  const p=h.ps.find(p=>p.tab==="tab")!;
  if (mode==="chat") { expect(p.mod).toBe("chat");expect(h.agent.labels[LABEL]).toBe(p.pane); }
  else { expect(p.terminal).toBe("agent");expect(h.agent.labels[LABEL]??"").toBe(""); }
  expect(h.agent.keep).toBe(true);
  expect(h.agent.created_ms).toBe(21);expect(h.agent.report.session_id).toBe("fixture-logical");expect(h.agent.argv).toEqual(["env","CODEX_HOME=/fixture/account","codex"]);
  if(feature) {
    expect(h.feature).toMatchObject({pane:p.pane,tab:"tab",view:mode,session:"fixture-logical",home:"/fixture/account"});
    expect(h.state.get("coordinator.slots")["feature-f"].pane).toBe(p.pane);
  }
  expect(h.peakActive).toBe(1);untouched();
}
beforeEach(()=>{built.length=0;setup();});

test("settings from retained Feature Chat transfer only after the same agent is safely parked", async () => {
  setup("terminal", true);
  managedMountLabels(true);
  const presentation={version:1, source:"source", epoch:1, key:"retained", visible:true, terminal:null, mod:"chat"};
  const owner=S.switchState.stamp(h.agent);
  Object.assign(h.ps[0], {presentation});
  h.state.set("workspace.pane-presentations", {old:{pane:"old",tab:"tab",key:"retained",source:"source",owner,verified:owner}});
  h.parkDelay=200;
  h.beforeExec=()=>expect(h.state.get("chat.settings-restart")).toBeUndefined();
  const pick={agent:"codex",model:"new-model",effort:"high",perm:"read-only",fast:false};
  expect(S.requestPaneSwitch("old", "chat", "agent", h.agent, pick)).toBe(true);
  await h.drain();
  success("chat",true);
  expect(h.state.get("chat.settings-restart")).toMatchObject({pane:h.focus,owner,pick});
  expect(count("terminal.park")).toBe(1);
});

test("covering a retained Chat after Apply cancels the settings promotion before placement", async () => {
  setup("terminal");
  const presentation={version:1,source:"source",epoch:1,key:"retained",visible:true,terminal:null,mod:"chat"};
  const owner=S.switchState.stamp(h.agent);
  Object.assign(h.ps[0],{presentation});
  h.state.set("workspace.pane-presentations",{old:{pane:"old",tab:"tab",key:"retained",source:"source",owner,verified:owner}});
  expect(S.requestPaneSwitch("old","chat","agent",h.agent,{agent:"codex",effort:"high"})).toBe(true);
  Object.assign(h.ps[0],{presentation:{...presentation,epoch:2,visible:false}});
  await h.drain();
  expect(h.errors[0]).toContain("original Chat view changed");
  expect(count("pane.split")).toBe(0);
  expect(h.state.get("chat.settings-restart")).toBeUndefined();
  untouched();
});

function managedMountLabels(feature=false) {
  h.mountLabels=true;
  Object.assign(h.agent.labels, {"herdr.space": "space", "herdr.coordinator.space": "space",
    "herdr.role": feature?"feature":"coordinator", "herdr.chat.slot": feature?"feature-f":"coord-slot",
    "herdr.chat.origin": feature?"slot:feature-f":"slot:coord-slot"});
}
test("host mount labels change on park and keep: Assistant and Feature round trip preserves exact conversation", async()=>{
  for(const feature of [false,true]){
    setup("terminal",feature);managedMountLabels(feature);
    h.placementDelay=130;h.parkDelay=210;
    const old=clone(h.agent);
    press();await h.drain();success("chat",feature);
    expect(h.agent.labels["herdr.space"]).toBeUndefined();
    const pane=h.ps.find(p=>p.tab==="tab")!.pane;
    // A retained Chat detail can still have the last mounted label. Its
    // exact address, durable role, account and session remain unchanged.
    S.requestPaneSwitch(pane,"terminal","agent",old);
    await h.drain();success("terminal",feature);
    expect(h.agent.labels["herdr.space"]).toBe("space");
    expect(count("terminal.keep")).toBe(1);expect(count("terminal.park")).toBe(1);
    expect(count("pane.split")).toBe(1);expect(count("pane.close")).toBe(1);
    press("terminal",h.ps.find(p=>p.tab==="tab")!.pane);await h.drain();success("chat",feature);
    expect(count("terminal.park")).toBe(2);expect(count("pane.split")).toBe(2);
  }
});
test("already parked receipt from installed controller reconciles without another placement or retirement",async()=>{
  setup("terminal");managedMountLabels();
  // Interrupt the old controller after it received park admission but before
  // the mounted/parked observation. Persist exactly the old journal shape.
  h.parkDelay=200;h.beforeExec=cmd=>{if(cmd==="terminal.park")h.later(100,()=>h.close?.());};
  press();await h.drain();h.advance(300);
  expect(h.getRecord()?.retirement).toBe("ack");
  expect(h.agent.labels["herdr.space"]).toBeUndefined();
  h.agent.keep=true; // the mounted Chat already restored core keep
  h.close=S.watchNativeSwitches(h.cx,e=>h.errors.push(String(e)),{workspaceCall:(c:string,p:any)=>h.call(c,p)});
  const pane=h.ps.find(p=>p.tab==="tab")!.pane;h.select(pane);
  h.errors=[];press("chat",pane);await h.drain();success("chat");
  expect(count("terminal.park")).toBe(1);expect(count("pane.split")).toBe(1);expect(count("terminal.keep")).toBe(0);
  press("chat",pane);await h.drain();success("terminal");
});
test("foreign mount labels and durable role changes never authorize retirement",async()=>{
  for(const change of ["foreign-mount","durable-role","slot","session"]){
    setup("chat");delete h.agent.labels["herdr.space"];
    Object.assign(h.agent.labels,{"herdr.role":"coordinator","herdr.coordinator.space":"space","herdr.chat.slot":"coord-slot"});
    h.mountLabels=true;h.placementDelay=130;
    h.selectionChange=()=>h.later(135,()=>{
      if(change==="foreign-mount")h.agent.labels["herdr.space"]="another-space";
      if(change==="durable-role")h.agent.labels["herdr.coordinator.space"]="another-space";
      if(change==="slot")h.agent.labels["herdr.chat.slot"]="another-slot";
      if(change==="session")h.agent.report.session_id="another-session";
    });
    press();await h.drain();expect(h.errors).not.toEqual([]);
    expect(count("pane.close")).toBe(0);expect(count("label")).toBe(0);untouched();
  }
});
test("a retained shell or an unfinished Feature placement cannot be claimed by switching",async()=>{
  setup("terminal");managedMountLabels();h.agent.foreground={name:"bash",pid:41};
  press();await h.drain();expect(h.errors[0]).toContain("foreground agent");expect(count("pane.split")).toBe(0);
  expect(count("terminal.park")).toBe(0);expect(h.getRecord()).toBeUndefined();
  setup("terminal",true);managedMountLabels(true);
  h.state.set("workspace.feature.placements",{f:{id:"f",space:"space",terminal:"agent"}});
  expect(S.switchSource("old")).toBeNull();press();await h.drain();
  expect(count("pane.split")).toBe(0);expect(count("terminal.park")).toBe(0);untouched();
});
test("exact headers wait for pending keep and park, ordinary and legacy Feature", async()=>{
  for (const feat of [false,true]) for (const from of ["chat","terminal"]) {
    setup(from,feat);h.placementDelay=230;h.parkDelay=320;h.bindDelay=180;h.labelDelay=160;
    press();await h.drain();success(from==="chat"?"terminal":"chat",feat);
    const mount=ops().indexOf("mounted"), link=ops().indexOf("label"), retire=ops().indexOf(from==="chat"?"pane.close":"terminal.park");
    expect(mount).toBeLessThan(link);expect(link).toBeLessThan(retire);
    if(feat) expect(ops().indexOf("feature-update")).toBeLessThan(retire);
    console.log("SWITCH_TRACE "+JSON.stringify({from,feature:feat,trace:h.trace.filter(e=>["terminal.keep","pane.split","mounted","label","feature-update","pane.close","terminal.park","parked","core.keep","closed"].includes(e.op))}));
  }
});
test("repeated clicks, key and Chat explicit action admit exactly one intent across header disposal",async()=>{
  h.placementDelay=230;
  const expected=S.switchSource("old");
  for(let i=0;i<25;i++){
    press();
    S.requestNativeSwitch(expected,"terminal",{key:true});
    S.requestPaneSwitch("old","terminal","agent");
  }
  await h.drain();success("terminal");expect(count("terminal.keep")).toBe(1);expect(count("pane.close")).toBe(1);
  expect(()=>S.requestNativeSwitch(expected,"terminal",{key:true})).toThrow();
});
test("actual nextCommand header loop ignores duplicate key commands while a switch is queued",async()=>{
  h.commands=Array(25).fill("toggle");
  const v=header();
  v.init({}, {timer:{every(){}},spawn:(fn:any)=>{void fn(h.cx);}});
  // The host queues the key command into the existing header copy. The
  // controller owns a separate lifetime and has not dispatched anything yet.
  for(let i=0;i<35;i++)await Promise.resolve();
  expect(h.getRecord()?.phase).toBe("queued");expect(count("terminal.keep")).toBe(0);
  v.closeChat("old"); // retained close control cannot race this switch
  await h.drain();success("terminal");expect(count("terminal.keep")).toBe(1);
});
test("retained click, ambiguous Chat, changed session/account/foreground/creation refuse before a command",async()=>{
  for(const change of ["pane","ambiguous","session","account","foreground","created"]){
    setup();const expected=S.switchSource("old");
    if(change==="pane")h.ps[0].pane="different";
    if(change==="ambiguous")h.ts.push({...clone(h.agent),address:"impostor"});
    if(change==="session")h.agent.report.session_id="different";
    if(change==="account")h.agent.argv[1]="CODEX_HOME=/fixture/another";
    if(change==="foreground")h.agent.foreground.pid++;
    if(change==="created")h.agent.created_ms++;
    expect(()=>S.requestNativeSwitch(expected,"terminal")).toThrow();
    await h.drain();expect(count("terminal.keep")).toBe(0);expect(count("pane.close")).toBe(0);
  }
});
test("pointer captures retained rendered pane identity rather than current owner",async()=>{
  const v=header();h.props={pane:"old"};v.render(h.cx);
  const button=byId("ph-mode-old-terminal")!;expect(button).toBeDefined();
  const old=handler(button,"on_click")!;
  h.agent.created_ms++;old({},h.cx);await h.drain();
  expect(count("terminal.keep")).toBe(0);
});
test("Chat's Open Terminal posts its own address, never focus-and-toggle",async()=>{
  const v:any=Object.create(Chat.prototype);
  Object.assign(v,{thread:false,companion:null,addr:"agent",t:clone(h.agent),myPane:()=>"old",gatedFeature:()=>false});
  v.toTerminal();await h.drain();success("terminal");expect(count("pane.focus")).toBe(0);
});
test("Chat full identity fences a list without foreground; shared JSON key ordering is not identity",async()=>{
  h.summaryForeground=false;h.sortedShared=true;
  S.requestPaneSwitch("old","terminal","agent",clone(h.agent));await h.drain();success("terminal");
  setup();h.summaryForeground=false;const observed=clone(h.agent);
  S.requestPaneSwitch("old","terminal","agent",observed);h.agent.foreground.pid++;
  await h.drain();expect(count("terminal.keep")).toBe(0);
});
test("selection changes while pending and implicit keep targets a different tab",async()=>{
  h.placementDelay=200;h.selectionChange=()=>h.select("unrelated");press();await h.drain();
  expect(h.errors[0]).toContain("Selection changed");expect(count("label")).toBe(0);expect(count("pane.close")).toBe(0);
  h.advance(500);expect(h.ps.some(p=>p.pane==="old")).toBe(true);
  // Explicit retry from the exact surviving view: reuse the admitted pane.
  h.select("old");h.errors=[];press();await h.drain();success("terminal");expect(count("terminal.keep")).toBe(1);
  setup();h.wrongTab=true;press();await h.drain();
  expect(h.errors[0]).toContain("different destination");expect(count("label")).toBe(0);expect(count("pane.close")).toBe(0);
  h.select("old");press();await h.drain();expect(count("terminal.keep")).toBe(1);untouched();
});
test("an acknowledgement naming a preexisting Chat is not a new replacement receipt",async()=>{
  setup("terminal");h.ps.push({pane:"already",mod:"chat",tab:"tab"});h.reusedReceipt="already";
  press();await h.drain();expect(count("label")).toBe(0);expect(count("terminal.park")).toBe(0);
  expect(h.getRecord()?.phase).toBe("uncertain");untouched();
});
test("implicit keep placed beside the wrong sibling in the original tab is not retired",async()=>{
  h.ps.push({pane:"sibling",tab:"tab",terminal:"sibling-shell"});h.shell("sibling-shell");
  h.wrongSibling=true;press();await h.drain();
  expect(h.errors[0]).toMatch(/different pane|geometry changed/);expect(count("label")).toBe(0);expect(count("pane.close")).toBe(0);untouched();
});
test("error-only, lost or unmounted pending placement never dispatches twice",async()=>{
  for (const from of ["chat","terminal"]){
    const placement=from==="chat"?"terminal.keep":"pane.split", retirement=from==="chat"?"pane.close":"terminal.park";
    setup(from);h.refusal=placement;press();await h.drain();
    expect(h.getRecord()?.phase).toBe('uncertain');expect(count(retirement)).toBe(0);
    h.refusal="";h.errors=[];press();await h.drain();
    expect(count(placement)).toBe(1);expect(count(retirement)).toBe(0);untouched();
    setup(from);h.missingReceipt=placement;h.neverApply=placement;press();await h.drain();
    expect(h.getRecord()?.phase).toBe("uncertain");press();await h.drain();
    expect(count(placement)).toBe(1);expect(count(retirement)).toBe(0);untouched();
  }
  setup();h.placementDelay=5000;press();await h.drain();
  expect(h.getRecord()?.phase).toBe("uncertain");expect(count("pane.close")).toBe(0);
  h.advance(5000);h.select("old");h.errors=[];press();await h.drain();success("terminal");expect(count("terminal.keep")).toBe(1);
});
test("error-only park, unknown park, delayed label and refused/false Feature receipt leave both safe views",async()=>{
  setup("terminal");h.refusal="terminal.park";press();await h.drain();
  expect(h.ps.filter(p=>p.tab==="tab")).toHaveLength(2);expect(h.getRecord()?.retirement).toBe("issued");
  h.refusal="";h.errors=[];h.select("old");press();await h.drain();
  expect(h.getRecord()?.phase).toBe('uncertain');expect(count("pane.split")).toBe(1);expect(count('terminal.park')).toBe(1);untouched();
  setup("terminal");h.neverApply="terminal.park";press();await h.drain();
  h.select("old");press();await h.drain();expect(count("terminal.park")).toBe(1);expect(h.getRecord()?.phase).toBe("uncertain");
  for(const fault of ["label","labelNoop","feature-update","badBind","selection"]){
    setup("chat",true);h.placementDelay=140;
    if(fault==="labelNoop")h.labelNoop=true;else if(fault==="badBind")h.badBind=true;
    else if(fault==="selection")h.afterLabel=()=>h.select("unrelated");else h.refusal=fault;
    press();await h.drain();
    expect(count("pane.close")).toBe(0);expect(h.ps.some(p=>p.pane==="old")).toBe(true);expect(h.getRecord()?.phase).toBe("uncertain");untouched();
  }
});
test('an error response after creating the replacement preserves the issued intent and both views',async()=>{
 for(const from of ['chat','terminal']){
  setup(from);const command=from==='chat'?'terminal.keep':'pane.split';h.errorAfterApply=command;
  press();await h.drain();expect(h.ps.filter(p=>p.tab==='tab')).toHaveLength(2);
  expect(h.getRecord()?.phase).toBe('uncertain');expect(h.getRecord()?.placement).toBe('issued');
  h.select('old');press();await h.drain();expect(count(command)).toBe(1);
  expect(count('pane.close')).toBe(0);expect(count('terminal.park')).toBe(0);untouched();
 }
});
test('legacy rejected receipts are unknown completions and cannot authorize another structural command',async()=>{
 for(const stage of ['placement','retirement']){
  setup('terminal');const command=stage==='placement'?'pane.split':'terminal.park';h.refusal=command;
  press();await h.drain();h.set(KEY,{[h.agent.address]:{...h.getRecord(),[stage]:'rejected'}});
  h.refusal='';h.errors=[];h.select('old');press();await h.drain();
  expect(h.getRecord()?.phase).toBe('uncertain');expect(h.getRecord()?.[stage]).toBe('issued');
  expect(count(command)).toBe(1);untouched();
 }
});
test("source closes, connection unavailable, identity replaces, or controller reloads after admission",async()=>{
  for (const fault of ["close","disconnect","replace","reload"]){
    setup();h.placementDelay=250;
    h.selectionChange=()=>{
      if(fault==="close")h.ps=h.ps.filter(p=>p.pane!=="old");
      if(fault==="disconnect")h.unavailable=true;
      if(fault==="replace")h.agent.created_ms++;
      if(fault==="reload")h.close?.();
    };
    press();await h.drain();h.advance(500);
    expect(count("pane.close")).toBe(0);expect(count("label")).toBe(0);
    if(fault==="reload"){
      h.close=S.watchNativeSwitches(h.cx,e=>h.errors.push(String(e)),{workspaceCall:(c:string,p:any)=>h.call(c,p)});
      await h.drain();expect(h.getRecord()?.phase).toBe("uncertain");expect(count("terminal.keep")).toBe(1);
      h.select("old");press();await h.drain();
      expect(h.getRecord()?.phase).toBe("uncertain");expect(count("terminal.keep")).toBe(1);
      expect(count("pane.close")).toBe(0);expect(h.errors.at(-1)).toContain("placement receipt was lost");
    }
    untouched();
  }
});
test("synthetic linked terminal refuses a changed connection before dispatch",async()=>{
  h.agent.address="peer/agent";h.ps=[{pane:"peer/old",mod:"chat",tab:"peer/tab"}];
  h.space="peer/space";h.tab="peer/tab";h.focus="peer/old";
  h.spaces=()=>[{id:h.space,active:true,machine:"peer" as any,tabs:[{id:h.tab,active:true,panes:1}]}];
  h.holdGet=async()=>{h.link="core-b";};
  S.requestPaneSwitch("peer/old","terminal","peer/agent");await h.drain();
  expect(h.errors[0]).toContain("connection changed");expect(count("terminal.keep")).toBe(0);expect(count("pane.close")).toBe(0);
});
test("controller reload after the placement receipt reconciles only the known replacement",async()=>{
  h.placementDelay=240;
  h.selectionChange=()=>h.later(100,()=>h.close?.());
  press();await h.drain();h.advance(1000);
  expect(h.getRecord()?.replacement).toBe("made-1");expect(count("pane.close")).toBe(0);
  h.close=S.watchNativeSwitches(h.cx,e=>h.errors.push(String(e)),{workspaceCall:(c:string,p:any)=>h.call(c,p)});
  await h.drain();expect(h.getRecord()?.phase).toBe("uncertain");
  h.select("old");press();await h.drain();success("terminal");expect(count("terminal.keep")).toBe(1);
});
test("already-owned same-tab Terminal needs no placement; a different tab and inconsistent pane count refuse",async()=>{
  h.ps.push({pane:"owned",tab:"tab",terminal:"agent"});
  press();await h.drain();expect(count("terminal.keep")).toBe(0);success("terminal");
  setup();h.ps.push({pane:"owned",tab:"other",terminal:"agent"});
  press();await h.drain();expect(count("pane.close")).toBe(0);expect(count("label")).toBe(0);untouched();
  setup();const original=h.spaces.bind(h);h.spaces=()=>{const s=original();s[0].tabs[0].panes=1;return s;};
  press();await h.drain();expect(count("pane.close")).toBe(0);expect(count("label")).toBe(0);
});
test("weighted first, middle, last and mixed-axis slots retain exact geometry, zoom and width",async()=>{
  let geometryFailures=0,zoomFailures=0,selectionFailures=0,structural=0;
  for(const from of ["chat","terminal"])for(const axis of ["row","column"])for(const index of [0,1,2])for(const zoomed of [false,true]) {
    setup(from);h.state.set("chat.width",zoomed?"comfortable":"wide");
    const old=h.ps[0],others=["sibling-a","sibling-b"].map(id=>({pane:id,tab:"tab",terminal:`${id}-shell`}));
    for(const p of others)h.shell(p.terminal);
    const ordered=[...others];ordered.splice(index,0,old as any);h.ps=[...ordered,...h.ps.slice(1)];
    const siblings=ordered.map((p,i)=>leaf(p.pane,{weight:[.25,.5,.75][i]}));
    const root=branch("tab-root",axis,siblings);
    // A mixed-axis ancestor does not change the leaf's immediate split axis.
    const mixed=branch("root",axis==="row"?"column":"row",[root,leaf("bottom",{weight:2})]);
    root.size={weight:3};h.ps.splice(3,0,{pane:"bottom",tab:"tab",terminal:"bottom-shell"});h.shell("bottom-shell");
    h.roots.set("tab",mixed);h.zoom=zoomed?"old":null;
    const before=clone(mixed);press();await h.drain();
    expect(h.errors).toEqual([]);expect(h.getRecord()).toBeUndefined();
    const replace=(n:Node):Node=>n.id==="old"?{...n,id:"made-1"}:n.children?{...n,children:n.children.map(replace)}:n;
    if(JSON.stringify(h.root("tab"))!==JSON.stringify(replace(before)))geometryFailures++;
    if(h.zoom!==(zoomed?"made-1":null))zoomFailures++;
    if(h.focus!=="made-1"||count("pane.focus"))selectionFailures++;
    expect(h.state.get("chat.width")).toBe(zoomed?"comfortable":"wide");
    structural+=count("pane.split")+count("terminal.keep")+count("terminal.park")+count("pane.close");untouched();
  }
  console.log("GEOMETRY_TRACE "+JSON.stringify({scenarios:24,geometryFailures,zoomFailures,selectionFailures,structural}));
  expect(geometryFailures).toBe(0);expect(zoomFailures).toBe(0);expect(selectionFailures).toBe(0);expect(structural).toBe(48);
});
test("fixed slot geometry, unsupported layout, and changed sibling receipt are fenced",async()=>{
  for(const from of ["chat","terminal"]){
    setup(from);h.ps.push({pane:"sibling",tab:"tab",terminal:"sibling-shell"});h.shell("sibling-shell");
    const initial=branch("tab-root","row",[leaf("sibling",{weight:3}),leaf("old",{px:270})]);h.roots.set("tab",initial);
    press();await h.drain();expect(h.errors).toEqual([]);expect(h.root("tab").children).toEqual([leaf("sibling",{weight:3}),leaf("made-1",{px:270})]);untouched();
    setup(from);h.roots.set("tab",branch("tab-root","stack",[leaf("old")]));press();await h.drain();
    expect(h.errors[0]).toContain("unsupported arrangement");expect(count("pane.split")+count("terminal.keep")).toBe(0);
    setup(from);h.ps.push({pane:"sibling",tab:"tab",terminal:"sibling-shell"});h.shell("sibling-shell");h.afterLabel=()=>{h.root("tab").children!.find(c=>c.id==="sibling")!.size={weight:5};};
    press();await h.drain();expect(h.errors[0]).toContain("geometry changed");expect(count("pane.close")+count("terminal.park")).toBe(0);expect(h.ps.some(p=>p.pane==="old")).toBe(true);untouched();
  }
});
test("companion swaps retain the parked owner; prove projection before retiring Chat; mounted owner refused",async()=>{
  setup("terminal",false,true);
  const record=C.companionFor("old");C.requestCompanionMode(record,"chat");await h.drain();
  expect(h.errors).toEqual([]);expect(h.state.get("workspace.companions").extra).toMatchObject({pane:"made-1",mode:"chat"});
  expect(count("terminal.park")).toBe(0);expect(count("label")).toBe(0);
  C.requestCompanionMode(C.companionFor("made-1"),"terminal");await h.drain();
  expect(h.errors).toEqual([]);expect(h.state.get("workspace.companions").extra).toMatchObject({pane:"made-2",mode:"terminal"});
  expect(ops().lastIndexOf("terminal.show")).toBeLessThan(ops().lastIndexOf("pane.close"));
  expect(h.agent.labels[LABEL]).toBe("primary");expect(h.shown).toBe("agent");untouched();
  setup("chat",false,true);h.ps.push({pane:"owner",tab:"other",terminal:"agent"});
  C.requestCompanionMode(C.companionFor("old"),"terminal");await h.drain();
  expect(h.errors[0]).toContain("cannot project");expect(count("pane.split")).toBe(0);expect(count("pane.close")).toBe(0);
});
test("companion shell or binding changes; no speculative cleanup",async()=>{
  setup("terminal",false,true);h.ts.find(t=>t.address==="display-0").foreground={pid:123,name:"vim"};
  C.requestCompanionMode(C.companionFor("old"),"chat");await h.drain();
  expect(count("pane.split")).toBe(0);expect(count("pane.close")).toBe(0);
  setup("chat",false,true);h.placementDelay=100;h.selectionChange=()=>h.state.set("workspace.companions",{extra:{pane:"different",tab:"tab",terminal:"agent",mode:"chat"}});
  C.requestCompanionMode(C.companionFor("old"),"terminal");await h.drain();
  expect(count("pane.close")).toBe(0);expect(count("terminal.show")).toBe(0);untouched();
});

// Use the actual Chat close/debounce methods with a data-only file writer.
// Provider content is fictional and the old hook handoff is an inert receipt.
const chatSource=readFileSync(new URL("../../mods/chat/main.js",import.meta.url),"utf8");
const method=(name:string)=>{
  const start=new RegExp(`^  (?:async )?${name}\\(`,"m").exec(chatSource)?.index;
  if(start==null)throw Error("Missing Chat method "+name);
  const end=chatSource.indexOf("\n  }",start);return chatSource.slice(start,end+4);
};
function draftHarness() {
  const trace:any[]=[],timers:{fn:Function,cancelled:boolean,cancel:()=>void}[]=[],jobs:Promise<any>[]=[],files=new Map<string,string>();let value="";
  let waitWrite:null|(()=>Promise<void>)=null, released=false;
  const fs={exists:async(p:string)=>files.has(p),unlink:async(p:string)=>{files.delete(p);},mkdir:async()=>{},
    writeFile:async(p:string,d:string)=>{trace.push(["write-start",JSON.parse(d).text]);if(waitWrite)await waitWrite();files.set(p,d);trace.push(["write-done",JSON.parse(d).text]);}};
  const C=new Function("fs","appHome","exec","rememberChatRead",`return class {${["close","saveSoon","saveDraft"].map(method).join("\n")}}`)(fs,()=>"/fictional",async()=>{trace.push(["inert handback"]);},rememberChatRead);
  const chat=new C();Object.assign(chat,{addr:"agent",machine:null,companion:null,historical:false,askDir:"/fixture",draftFile:"/fictional/draft.json",files:[],quote:null,queue:[],pending:[],
    box:{value:()=>{if(released)throw Error("released textarea read");return value;},release:()=>{released=true;trace.push(["release"]);}},findBox:{release(){}},scroll:{release(){}},dict:{cancel(){}},
    markTyping:()=>{},gatedFeature:()=>false,clearHistory:()=>{},clearLinkedMarkdown:async()=>{},rememberSwitchView:()=>true});
  const cx={timer:{after(_ms:number,fn:Function){const timer={fn,cancelled:false,cancel(){timer.cancelled=true;}};timers.push(timer);return timer;}},spawn(fn:Function){const p=Promise.resolve(fn(cx));jobs.push(p);return p;}};
  return {chat,cx,trace,timers,files,jobs, edit(text:string){value=text;chat.saveSoon(cx);}, delay(f:()=>Promise<void>){waitWrite=f;}, released:()=>released};
}
test("local switch close flushes an edit inside the debounce before handle release",async()=>{
  const d=draftHarness();d.edit("Fictional unsent text");await d.chat.close(d.cx);
  expect(d.released()).toBe(true);expect(JSON.parse(d.files.get(d.chat.draftFile)??"null")?.text).toBe("Fictional unsent text");
  expect(d.trace.findIndex(e=>e[0]==="write-done")).toBeLessThan(d.trace.findIndex(e=>e[0]==="release"));
  const n=d.trace.length;for(const timer of d.timers)timer.fn(d.cx);await Promise.all(d.jobs);expect(d.trace.length).toBe(n);
  const other=draftHarness();other.chat.rememberSwitchView=()=>false;other.edit("Other view");await other.chat.close(other.cx);expect(other.files.size).toBe(0);
});
test("a debounce spawned just before disposal cannot read a released textarea",async()=>{
  const d=draftHarness(),queued:Function[]=[];d.cx.spawn=(fn:Function)=>{queued.push(fn);return Promise.resolve();};
  d.edit("Fictional queued draft");d.timers[0].fn(d.cx);expect(queued).toHaveLength(1);
  await d.chat.close(d.cx);const n=d.trace.length;await queued[0](d.cx);expect(d.trace).toHaveLength(n);expect(d.released()).toBe(true);
});
test("rapid draft edits keep one timer, cancelled callbacks cannot publish",async()=>{
  const d=draftHarness();
  for(let i=50;i>=1;i--)d.edit("x".repeat(i));
  expect(d.timers.filter(t=>!t.cancelled)).toHaveLength(1);
  for(const timer of d.timers)timer.fn(d.cx); // even a cancelled callback has a revision fence
  await Promise.all(d.jobs);
  expect(d.trace.filter(e=>e[0]==="write-done")).toEqual([["write-done","x"]]);
  expect(d.chat.draftTimer).toBeNull();
  d.edit(""); d.timers.at(-1)!.fn(d.cx); await Promise.all(d.jobs);
  expect(d.files.size).toBe(0);
});
test("an edit supersedes a task already queued by a fired draft timer",async()=>{
  const d=draftHarness(),queued:Function[]=[];
  d.cx.spawn=(fn:Function)=>{queued.push(fn);return Promise.resolve();};
  d.edit("first");d.timers[0].fn(d.cx);
  d.edit("second");await queued[0](d.cx);
  expect(d.trace).toEqual([]);
  d.timers[1].fn(d.cx);await queued[1](d.cx);
  expect(d.trace.filter(e=>e[0]==="write-done")).toEqual([["write-done","second"]]);
});
test("a delayed older draft write never replaces the latest dirty snapshot on verified disposal",async()=>{
  const d=draftHarness();let release!:()=>void;let calls=0;
  d.delay(()=>++calls===1?new Promise<void>(r=>release=r):Promise.resolve());
  d.edit("First fictional draft");const first=d.chat.saveDraft();for(let i=0;i<30&&!release;i++)await Promise.resolve();expect(release).toBeDefined();
  d.edit("Newest fictional draft");const close=d.chat.close(d.cx);await Promise.resolve();expect(d.released()).toBe(false);expect(d.trace).toContainEqual(["inert handback"]);
  release();await Promise.all([first,close]);expect(JSON.parse(d.files.get(d.chat.draftFile)??"null").text).toBe("Newest fictional draft");
  expect(d.trace.filter(e=>e[0]==="write-done").map(e=>e[1])).toEqual(["First fictional draft","Newest fictional draft"]);expect(d.trace.at(-1)).toEqual(["release"]);
});
function chatView(pane:string,companion:string|null=null){
  const plan={rows:[{id:"row-a"},{id:"row-b"}],positions:new Map([["row-a",0],["row-b",1]])};
  const v:any=Object.create(Chat.prototype);Object.assign(v,{addr:h.agent.address,t:clone(h.agent),lastPane:pane,companion,logIdentity:"synthetic-inode",timelineIdentity:"synthetic-thread",history:{snapshot:plan},
    historyCurrent:()=>true,switchViewportPossible:true,pinned:false,range:{start:1},stick:false});return {v,plan};
}
test("plain data restores the anchor only after a verified same-owner round trip",async()=>{
  for(const companion of [false,true]){
    setup("chat",false,companion);const old=chatView("old",companion?"extra":null);
    h.beforeExec=cmd=>{if(cmd==="pane.close")expect(old.v.rememberSwitchView()).toBe(true);};
    if(companion)C.requestCompanionMode(C.companionFor("old"),"terminal");else press();await h.drain();
    expect(h.errors).toEqual([]);h.beforeExec=null;
    if(companion)C.requestCompanionMode(C.companionFor("made-1"),"chat");else press("terminal","made-1");await h.drain();
    expect(h.errors).toEqual([]);const next=chatView("made-2",companion?"extra":null);next.v.pinned=true;next.v.stick=true;
    const callbacks:Function[]=[];const cx={timer:{after(_ms:number,fn:Function){callbacks.push(fn);}},notify(){}};
    next.v.restoreSwitchView("made-2",next.plan,cx);expect(callbacks).toHaveLength(1);callbacks[0](cx);
    expect(next.v.pinned).toBe(false);expect(next.v.anchor.id).toBe("row-b");expect(next.v.reanchor).toBe(true);expect(next.v.stick).toBe(false);
    expect(h.state.get("workspace.native-switch-views")).toEqual({});
    if(companion)expect(h.agent.labels[LABEL]).toBe("primary");untouched();
  }
});
test("a stale or unverified viewport, missing anchor, or user scroll cannot change the new view",async()=>{
  for(const change of ["source","process","missing","user-scroll","wrong-pane","pin"]){
    setup();const old=chatView("old");if(change==="pin")old.v.pinned=true;h.beforeExec=cmd=>{if(cmd==="pane.close")old.v.rememberSwitchView();};press();await h.drain();h.beforeExec=null;press("terminal","made-1");await h.drain();
    expect(h.errors).toEqual([]);const next=chatView("made-2");next.v.pinned=true;
    if(change==="source")next.v.timelineIdentity="different recording";
    if(change==="process")next.v.t.pid++;
    if(change==="missing")next.plan.positions.delete("row-b");
    if(change==="user-scroll")next.v.pinned=false;
    const cx={timer:{after(_ms:number,fn:Function){fn(cx);}},notify(){}};
    next.v.restoreSwitchView(change==="wrong-pane"?"unrelated":"made-2",next.plan,cx);
    expect(next.v.anchor).toBeUndefined();expect(next.v.pinned).toBe(change!=="user-scroll");untouched();
  }
});

test("synthetic trace metrics: 20 each direction, idle and bounded-delay/burst",async()=>{
  for(const from of ["chat","terminal"])for(const busy of [false,true]){
    const samples:number[]=[],wall:number[]=[],reads:number[]=[],docs:number[]=[],focus:number[]=[],binds:number[]=[],sharedWrites:number[]=[],notifies:number[]=[];let failures=0,unsafe=0,peak=0,structural=0;
    for(let i=0;i<20;i++){
      setup(from,i%2===0);h.rpc=busy?4:1;h.placementDelay=busy?90+i*11:0;h.parkDelay=busy?120+i*7:0;
      h.labelDelay=busy?37:0;h.bindDelay=busy?51:0;
      const start=performance.now();
      for(let j=0;j<(busy?12:1);j++)press();
      await h.drain();wall.push(performance.now()-start);samples.push(h.clock);reads.push(count("get"));docs.push(count("doc.get"));focus.push(count("pane.focus"));binds.push(count("label")+count("feature-update"));sharedWrites.push(count("shared"));notifies.push(count("notify"));
      failures+=h.errors.length;unsafe+=h.unsafe;peak=Math.max(peak,h.peakActive);
      structural+=count("pane.split")+count("terminal.keep")+count("terminal.park")+count("pane.close");
      success(from==="chat"?"terminal":"chat",i%2===0);
    }
    const metric=(v:number[])=>{v.sort((a,b)=>a-b);return [v[9],v[18],v[19]].map(x=>+x.toFixed(3));};
    console.log("SWITCH_METRIC "+JSON.stringify({direction:from==="chat"?"Chat→Terminal":"Terminal→Chat",load:busy?"delay/burst":"idle",n:20,
      virtualMs:metric(samples),bunWallMs:metric(wall),getCalls:metric(reads),docReads:metric(docs),focusCalls:metric(focus),bindings:metric(binds),sharedWrites:metric(sharedWrites),notify:metric(notifies),structural,failures,unsafe,peak}));
    expect(structural).toBe(40);expect(peak).toBe(1);expect(failures).toBe(0);expect(unsafe).toBe(0);
  }
});

test('one unavailable metadata observation after placement does not strand the verified switch',async()=>{
  for(const from of ['chat','terminal']){
    setup(from);const hc=h.hc.bind(h);let failed=false;
    h.hc=async args=>{
      if(args[0]==='get'&&h.getRecord()?.placement==='ack'&&!failed){
        failed=true;h.note('get-unavailable');return {code:5,stdout:'',stderr:JSON.stringify({error:{kind:'unavailable',message:'fixture transport unavailable'}})};
      }
      return hc(args);
    };
    press();await h.drain();
    expect(failed).toBe(true);success(from==='chat'?'terminal':'chat');
    expect(count('terminal.keep')+count('pane.split')).toBe(1);
    expect(count('pane.close')+count('terminal.park')).toBe(1);untouched();
  }
});

test('persistent unavailable reads are bounded and an owner change cannot authorize a retry',async()=>{
  for(const changed of [false,true]){
    setup();let calls=0;
    h.hc=async args=>{
      expect(args[0]).toBe('get');calls++;
      if(changed)h.agent.pid++;
      return {code:5,stdout:'',stderr:JSON.stringify({error:{kind:'unavailable',message:'fixture unavailable'}})};
    };
    press();await h.drain();
    expect(h.errors.length).toBe(1);
    expect(calls).toBe(changed?1:2);
    expect(count('terminal.keep')+count('pane.split')).toBe(0);
    expect(count('pane.close')+count('terminal.park')).toBe(0);
  }
});

test('explicit retry replaces only a completed obsolete receipt with exact unchanged source geometry',async()=>{
 setup('terminal',true);h.neverApply='pane.split';press();await h.drain();
 expect(h.getRecord()?.phase).toBe('uncertain');expect(h.getRecord()?.placementPending).toBe(false);expect(count('pane.split')).toBe(1);
 h.neverApply='';h.errors=[];press();await h.drain();success('chat',true);
 expect(count('pane.split')).toBe(2);expect(count('terminal.park')).toBe(1);
 const rows=h.state.get('workspace.view-diagnostics');expect(rows.at(-1).outcome).toBe('ready');
 expect(rows.at(-1).steps.some((s:any)=>s.stage==='obsolete-receipt-retired')).toBe(true);untouched();
});

test('local Chat split receipts without a pending field recover after a mounted replacement disappears',async()=>{
 for(const legacy of ['current','null','missing']){
  setup('terminal',true);h.root('tab').children![0].size={weight:1};
  const exec=h.exec.bind(h);let failLayout=true;
  h.exec=async(bin,a)=>{
   if(bin==='sh'&&a[2]==='native-switch-layout'&&h.getRecord()?.replacement&&failLayout){
    failLayout=false;throw Error('fixture layout read timed out');
   }
   const out=await exec(bin,a);
   if(bin==='herdr-app'&&a[1]==='pane.split'&&out.code===0){
    const reply=JSON.parse(out.stdout);delete reply.pending;return ok(reply);
   }
   return out;
  };
  press();await h.drain();
  const r=h.getRecord();expect(r.phase).toBe('uncertain');expect(r.placementPending).toBe(false);
  expect(h.ps.some(p=>p.pane===r.replacement)).toBe(true);expect(count('terminal.park')).toBe(0);
  remove(h.root('tab'),r.replacement);h.ps=h.ps.filter(p=>p.pane!==r.replacement);h.select('old');
  if(legacy!=='current'){
   if(legacy==='missing')delete r.placementPending;else r.placementPending=null;
   h.state.set(KEY,{agent:r});
  }
  // Recreating the controller must not dispatch or discard the receipt.
  h.close?.();h.close=S.watchNativeSwitches(h.cx,e=>h.errors.push(String(e)),{workspaceCall:(c:string,p:any)=>h.call(c,p)});
  await h.drain();expect(count('pane.split')).toBe(1);expect(h.getRecord()).toBeDefined();
  h.errors=[];press();await h.drain();success('chat',true);
  expect(count('pane.split')).toBe(2);expect(count('terminal.park')).toBe(1);untouched();
 }
});

test('pending, unknown keep, lost, changed geometry or changed Feature never permit stale-placement replay',async()=>{
 for(const changed of ['pending','unknown-keep','lost','geometry','feature','slot']){
  setup('terminal',true);h.neverApply='pane.split';press();await h.drain();
  const r=h.getRecord();
  if(changed==='pending')r.placementPending=true;
  if(changed==='unknown-keep'){delete r.placementPending;r.mode='chat';r.modeTo='terminal';}
  if(changed==='lost'){r.placement='issued';delete r.placementPending;}
  h.state.set(KEY,{agent:r});
  if(changed==='geometry')h.root('tab').children![0].size={weight:3};
  if(changed==='feature')h.feature.pane='foreign';
  if(changed==='folder')h.feature.folder='/foreign-folder';
  if(changed==='slot')h.state.set('coordinator.slots',{'feature-f':{feature:'f',space:'space',pane:'foreign',tab:'tab',folder:'/fixture'}});
  h.errors=[];h.neverApply='';press();await h.drain();
  expect(count('pane.split')).toBe(1);expect(count('terminal.park')).toBe(0);expect(h.getRecord()?.phase).toBe('uncertain');untouched();
 }
});


function originalFeaturePosition() {
  h.root('tab').children![0].size={weight:1};
  Object.assign(h.feature,{pane:'old',tab:'tab',view:'terminal'});
  h.state.set('workspace.features',[clone(h.feature)]);
  h.state.set('coordinator.slots',{'feature-f':{feature:'f',space:'space',folder:'/fixture',pane:'old',tab:'tab'}});
}
function loseReplacement() {
  const r=h.getRecord();
  remove(h.root('tab'),r.replacement);
  h.ps=h.ps.filter(p=>p.pane!==r.replacement);h.select('old');
}

test('selection changing during the precommit Feature read cannot change Chat ownership',async()=>{
 setup('terminal',true);originalFeaturePosition();
 h.afterFeatureGet=()=>{if(h.getRecord()?.placement==='ack'&&!h.agent.labels[LABEL])h.select('unrelated');};
 press();await h.drain();
 expect(h.errors[0]).toContain('Selection changed');expect(count('label')).toBe(0);expect(count('feature-update')).toBe(0);
 expect(h.agent.labels[LABEL]).toBeUndefined();expect(h.feature.pane).toBe('old');expect(count('terminal.park')).toBe(0);untouched();
});

test('explicit retry restores only its vanished Chat partial bindings then waits for a new press',async()=>{
 for(const stage of ['label','catalog','slot']){
  setup('terminal',true);originalFeaturePosition();let lost=false;
  const lose=()=>{if(lost)return;lost=true;loseReplacement();};
  if(stage==='label')h.afterLabel=lose;
  else h.afterFeatureUpdate=()=>{
   if(stage==='slot'&&!lost)h.state.set('coordinator.slots',{'feature-f':{feature:'f',space:'space',folder:'/fixture',pane:h.getRecord().replacement,tab:'tab'}});
   lose();
  };
  press();await h.drain();expect(lost).toBe(true);expect(h.getRecord()?.phase).toBe('uncertain');
  const missing=h.getRecord().replacement;expect(h.agent.labels[LABEL]).toBe(missing);
  expect(count('pane.split')).toBe(1);expect(count('terminal.park')).toBe(0);
  h.afterLabel=null;h.afterFeatureUpdate=null;h.errors=[];h.select('old');press();await h.drain();
  expect(h.errors).toHaveLength(1);expect(h.errors[0]).toContain('Click Chat again');
  expect(h.getRecord()).toBeUndefined();expect(h.agent.labels[LABEL]).toBe('');
  expect(h.feature.pane).toBe('old');expect(h.feature.view).toBe('terminal');
  expect(h.state.get('coordinator.slots')['feature-f'].pane).toBe('old');
  expect(count('pane.split')).toBe(1);expect(count('terminal.park')).toBe(0);expect(h.ps.find(p=>p.pane==='old')?.terminal).toBe('agent');
  expect(h.state.get('workspace.view-diagnostics').at(-1).steps.some((s:any)=>s.stage==='partial-bindings-reconciled')).toBe(true);
  h.errors=[];press();await h.drain();success('chat',true);expect(count('pane.split')).toBe(2);expect(count('terminal.park')).toBe(1);untouched();
 }
});

test('foreign or unknown missing-Chat bindings never authorize rollback',async()=>{
 for(const changed of ['label','feature','slot','folder','owner','geometry','pending','retirement']){
  setup('terminal',true);originalFeaturePosition();let lost=false;
  h.afterFeatureUpdate=()=>{if(!lost){lost=true;loseReplacement();}};
  press();await h.drain();h.afterFeatureUpdate=null;
  const r=h.getRecord();
  if(changed==='label')h.agent.labels[LABEL]='foreign';
  if(changed==='feature')h.feature.pane='foreign';
  if(changed==='folder')h.feature.folder='/foreign-folder';
  if(changed==='slot')h.state.set('coordinator.slots',{'feature-f':{feature:'f',space:'space',folder:'/fixture',pane:'foreign',tab:'tab'}});
  if(changed==='owner')h.agent.pid++;
  if(changed==='geometry')h.root('tab').children![0].size={weight:3};
  if(changed==='pending')r.placementPending=true;
  if(changed==='retirement')r.retirement='issued';
  h.state.set(KEY,{agent:r});h.errors=[];h.select('old');const writes=count('label')+count('feature-update');
  const slots=clone(h.state.get('coordinator.slots'));
  press();await h.drain();if(changed!=='owner')expect(h.getRecord()).toBeDefined();
  expect(count('label')+count('feature-update')).toBe(writes);expect(h.state.get('coordinator.slots')).toEqual(slots);
  expect(count('pane.split')).toBe(1);expect(count('terminal.park')).toBe(0);expect(h.ps.find(p=>p.pane==='old')?.terminal).toBe('agent');
  expect(h.unsafe).toBe(0);expect(h.launches).toBe(0);
 }
});

test('read-only geometry has a bounded budget that tolerates an observed slow core read',async()=>{
 setup('terminal');h.layoutReadMs=6600;
 press();await h.drain();success('chat');
 expect(h.layoutTimeouts.length).toBeGreaterThan(0);expect(h.layoutTimeouts.every(ms=>ms===10000)).toBe(true);untouched();
 setup('terminal');h.layoutReadMs=10001;
 press();await h.drain();expect(h.errors[0]).toContain('geometry timeout');expect(count('pane.split')).toBe(0);
 expect(count('label')).toBe(0);expect(count('terminal.park')).toBe(0);untouched();
});

for(const growing of [false,true])test(`transcript following stays bounded while process inspection is pending (${growing?"growing":"still"})`,async()=>{
  const chat:any=Object.create(Chat.prototype),events:string[]=[],jobs:Promise<any>[]=[];
  let finish!:()=>void;const blocked=new Promise<void>(yes=>finish=yes);
  Object.assign(chat,{historyClosed:false,taskPanelHidden:false,machine:"peer",addr:"peer/agent",readEpoch:1,
    phase:"ready",path:null,pending:[],chatRead:{phase:"ready"},
    readLatest:async(_cx:any,locate:boolean)=>{events.push(locate?"locate transcript":"follow transcript");chat.tailAhead=growing;},lookJobs:async()=>{events.push("jobs-start");await blocked;events.push("jobs-end");},
    flag:async()=>{events.push("heartbeat");},ownTerminal:()=>null,status:()=>"idle",alerts:()=>events.push("alerts"),drainQueue:()=>events.push("queue")});
  const cx:any={notify:()=>{},spawn:(fn:any)=>{const job=fn(cx);jobs.push(job);return job;},sleep:async()=>{events.push("next-read-wait");chat.historyClosed=true;}};
  await chat.follow(cx);
  expect(events).toEqual(["locate transcript",...(growing?["follow transcript"]:[]),"jobs-start","heartbeat","alerts","queue","next-read-wait"]);
  finish();await Promise.all(jobs);expect(events.at(-1)).toBe("jobs-end");
});

const microtasks = async () => { for(let i=0;i<120;i++) await Promise.resolve(); };
test("preparation overlaps independent owner/Feature reads and keeps geometry last",async()=>{
 setup("terminal",true);let featureDone!:()=>void,ownerDone!:()=>void,gets=0;
 const featureWait=new Promise<void>(yes=>featureDone=yes),ownerWait=new Promise<void>(yes=>ownerDone=yes),started:string[]=[];
 h.holdFeatureGet=async()=>{started.push("feature");await featureWait;};
 h.holdGet=async()=>{if(++gets===2){started.push("owner");await ownerWait;}};
 h.holdGeometry=async()=>{started.push("layout");};
 press();const work=h.drain();await microtasks();
 expect(started).toEqual(["feature","owner"]);expect(count("pane.split")).toBe(0);
 featureDone();await microtasks();expect(started).toEqual(["feature","owner"]);expect(count("pane.split")).toBe(0);
 ownerDone();await work;success("chat",true);
 expect(started[2]).toBe("layout");
 expect(count("get")).toBe(9);expect(count("feature-get")).toBe(5);expect(count("doc.get")).toBe(4);
 expect(count("pane.split")).toBe(1);expect(count("terminal.park")).toBe(1);
});
test("owner identity changing during parallel pre-placement reads prevents every ownership mutation",async()=>{
 for(const change of ["account","session","foreground"]){
  setup("terminal",true);let finish!:()=>void;const held=new Promise<void>(yes=>finish=yes);let reads=0;
  h.holdFeatureGet=async()=>{reads++;await held;};
  press();const work=h.drain();await microtasks();expect(reads).toBe(1);
  if(change==="account") h.agent.argv=["env","CODEX_HOME=/different/account","codex"];
  if(change==="session") h.agent.report.session_id="different-session";
  if(change==="foreground") h.agent.foreground.pid++;
  finish();await work;expect(h.errors.length).toBeGreaterThan(0);
  expect(count("pane.split")).toBe(0);expect(count("label")).toBe(0);expect(count("feature-update")).toBe(0);expect(count("terminal.park")).toBe(0);
 }
});
test("failed parallel phase waits for its other observation before the receipt can be finalized",async()=>{
 setup("terminal",true);let finish!:()=>void,gets=0;const held=new Promise<void>(yes=>finish=yes);let pending=true;
 h.holdGet=async()=>{if(++gets===2)await held;};h.afterFeatureGet=()=>{h.feature.home="/foreign/account";};
 press();const work=h.drain().finally(()=>{pending=false;});await microtasks();
 expect(pending).toBe(true);expect(h.getRecord()?.phase).toBe("running");expect(count("pane.split")).toBe(0);
 finish();await work;expect(pending).toBe(false);expect(h.errors.length).toBeGreaterThan(0);expect(count("pane.split")).toBe(0);
});
test("geometry changed during the final pre-placement owner read uses the new axes",async()=>{
 setup("terminal",true);let gets=0;h.holdGet=async()=>{if(++gets===2)h.root("tab").type="column";};
 press();await h.drain();success("chat",true);expect(count("pane.split")).toBe(1);expect(count("terminal.park")).toBe(1);
});

test("geometry changed during the final retirement owner read keeps the original pane",async()=>{
 setup("terminal",true);let gets=0;h.holdGet=async()=>{if(++gets===7){await microtasks();h.root("tab").type="column";}};
 press();await h.drain();expect(h.errors.some(e=>e.includes("geometry changed"))).toBe(true);
 expect(count("pane.split")).toBe(1);expect(count("terminal.park")).toBe(0);expect(h.ps.some(p=>p.pane==="old")).toBe(true);untouched();
});
test("an owner read finishing before a slow Feature read is refreshed before placement",async()=>{
 for(const changed of ["session","foreground"]){
  setup("terminal",true);let finish!:()=>void;const held=new Promise<void>(yes=>finish=yes);
  h.holdFeatureGet=async()=>{await held;};h.summaryForeground=false;
  // Hide session/foreground in summaries: only a fresh full core read can
  // detect a change after its earlier response. Inventories are not authority.
  const summary=h.summary.bind(h);h.summary=()=>summary().map(t=>{delete t.report;return t;});
  press();const work=h.drain();await microtasks();expect(count("get")).toBe(2);
  if(changed==="session")h.agent.report.session_id="changed-while-catalog-pending";
  else h.agent.foreground.pid++;
  finish();await work;
  expect(count("get")).toBe(3);expect(count("pane.split")).toBe(0);expect(h.errors.length).toBeGreaterThan(0);
 }
});
