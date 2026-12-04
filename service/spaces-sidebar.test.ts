// The window's Spaces sidebar (mods/spaces-chat) draws with no voice row (GitHub #869, SHEP-158): voiceRow() is null on
// a wide sidebar and with the voice add-on off, and herdr-app's child() throws on null, which blanked the whole sidebar.
// No window runs here, so gpui and herdr are stand-ins: an element's child()/children() refuse what herdr-app refuses.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { fakeHerdr } from "./fake-herdr";
import { fakeGpuiBase, fakeGpuiKit, EL, built, byId, handler, element } from "./fake-gpui";
const el = () => element();

const shared = new Map<string, unknown>();
// #1010: a linked machine's Autopilot file, read there (exec with { on }); this computer's through readTextFile.
let machinesNow: { name: string | null; layout?: string }[] = [];
let localPilot: string | null = null;
const farFiles: Record<string, string> = {};
const execImpl = async (_cmd: string, args: string[], opts?: { on?: string }) =>
  opts?.on && String(args?.[1] ?? "").includes(".autopilot.json") && farFiles[opts.on] != null
    ? { code: 0, stdout: farFiles[opts.on], stderr: "" } : { code: 1, stdout: "", stderr: "" };
let sidebarPx = 260;
const nativeActions: unknown[] = [], overlays: any[] = [];
const space = (id: string, active = false) => ({ id, name: id, active, machine: null as string | null, tabs: [] as unknown[], folder: "/tmp/x" });
let liveSpaces = [space("s1", true), space("s2")];
const theme = new Proxy({}, { get: () => "#000000" });
const herdr = {
  agents: () => [], panes: () => [], terminals: () => [], spaces: () => liveSpaces,
  appHome: () => "/nonexistent-app", home: () => "/nonexistent-home",
  exec: async (cmd: string, args: string[], opts?: { on?: string }) => execImpl(cmd, args, opts), hc: async () => ({ code: 1, stdout: "", stderr: "" }),
  run: (...args: unknown[]) => { nativeActions.push(args); }, openOverlay: (spec: any) => { overlays.push(spec); }, closeOverlay: () => {}, notify: () => {}, playSound: () => {},
  shared: (k: string) => shared.get(k), setShared: (k: string, v: unknown) => { shared.set(k, v); },
  machines: () => machinesNow, focused: () => null, knownAgents: () => [], settings: () => ({}),
  readTextFile: async (path: string) => (path.endsWith("/.autopilot.json") ? localPilot : null), writeTextFile: async () => {}, watchFolder: () => {},
  props: () => ({}), theme: () => theme, window: () => ({ platform: "linux" }), nextCommand: () => null,
  layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: sidebarPx } }] }),
};
mock.module("herdr", () => fakeHerdr(herdr));
mock.module("gpui-kit", () => fakeGpuiKit({ View: class {}, div: el, svg: el, image: el }));
mock.module("gpui-base", () => fakeGpuiBase({
  v_flex: el, h_flex: el, Button: { new: (id: string) => element("Button").id(id) }, Input: el, InputState: class {}, VirtualListScrollHandle: class {}, v_virtual_list: el, Scrollbar: el,
}));
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { default: Spaces, pilotKey } = await import("../mods/spaces-chat/main.js");
const cx: any = new Proxy({ timer: { every: () => {}, after: () => {} } }, { get: (t, k) => (t as any)[k] ?? (() => {}) });
const sidebar = () => { const s: any = new Spaces(); s.init({}, cx); return s.render(cx); };

describe("Spaces sidebar without a voice row (GitHub #869)", () => {
  beforeEach(() => { shared.clear(); sidebarPx = 260; liveSpaces = [space("s1", true), space("s2")]; });

  test("wide sidebar, voice on: no voice row, still draws", () => {
    expect(sidebar()[EL]).toBe(true);
  });

  test("voice add-on off: no voice row, wide or narrow", () => {
    shared.set("addons.off", ["voice"]);
    expect(sidebar()[EL]).toBe(true);
    sidebarPx = 100;
    expect(sidebar()[EL]).toBe(true);
  });

  test("a newly created space joins the sidebar after its folder lookup grace period", () => {
    const s: any = new Spaces(); s.init({}, cx);
    liveSpaces.push(space("s3"));
    s.visible();
    // The window gives git lookup a moment to avoid a row jumping to its repo. It must eventually appear.
    s.born.s3 = Date.now() - 1600;
    expect(s.visible().map((r: any) => r.w.id)).toContain("s3");
    expect(s.render(cx)[EL]).toBe(true);
  });

  test("the narrow rail keeps its voice button", () => {
    sidebarPx = 100;
    const s: any = new Spaces(); s.init({}, cx);
    expect(s.voiceRow(theme, true)?.[EL]).toBe(true);
    expect(s.render(cx)[EL]).toBe(true);
  });
});

describe("Autopilot rocket for a linked machine's spaces (GitHub #1010)", () => {
  const remote = (id: string) => ({ id: `vmb/${id}`, name: id, active: false, machine: "vmb", tabs: [], folder: "/tmp/y" });
  // cx.spawn runs the read at once and hands back its promise, so the test waits for it.
  let last: Promise<unknown> | null = null;
  const run: any = new Proxy({ timer: { every: () => {}, after: () => {} }, spawn: (f: any) => { last = f(run); } }, { get: (t, k) => (t as any)[k] ?? (() => {}) });
  const read = async (s: any) => { s.readPilots(run); await last; };

  beforeEach(() => {
    shared.clear(); sidebarPx = 260;
    liveSpaces = [space("s1", true), remote("sp1"), remote("sp2")];
    machinesNow = [{ name: null, layout: "ready" }, { name: "vmb", layout: "ready" }];
    localPilot = JSON.stringify({ spaces: { s1: { on: true } } });
    farFiles.vmb = JSON.stringify({ spaces: { sp1: { on: true }, sp2: { on: true, inflight: true } } });
  });

  test("a linked machine's space on Autopilot gets the rocket, as this computer's does", async () => {
    const s: any = new Spaces(); s.init({}, cx); s.pilotTick = 0;
    await read(s);
    expect(s.pilots.get(pilotKey(liveSpaces[0]))).toBe("on");
    expect(s.pilots.get(pilotKey(liveSpaces[1]))).toBe("on");
    expect(s.pilots.get(pilotKey(liveSpaces[2]))).toBe("waking");
    expect(s.pilotMark(liveSpaces[1], theme)?.[EL]).toBe(true);
    expect(s.render(cx)[EL]).toBe(true);
  });

  test("an offline machine isn't asked; what it said last stays until it answers", async () => {
    const s: any = new Spaces(); s.pilots = new Map();
    await read(s);
    machinesNow = [{ name: null, layout: "ready" }, { name: "vmb", layout: "offline" }];
    delete farFiles.vmb;
    await read(s); await read(s); await read(s);
    expect(s.pilots.get("vmb/sp1")).toBe("on");
  });

  test("turned off there: its rocket goes at the next read there", async () => {
    const s: any = new Spaces(); s.pilots = new Map();
    await read(s);
    farFiles.vmb = JSON.stringify({ spaces: { sp1: { on: false } } });
    await read(s); await read(s); await read(s);
    expect(s.pilots.has("vmb/sp1")).toBe(false);
    expect(s.pilotMark(liveSpaces[1], theme)).toBeNull();
  });
});


describe("Machine status and reconnect in the left sidebar", () => {
  const a = { name: "remote-a", id: "a", state: "needs_login" };
  const b = { name: "remote-b", id: "b", state: "unreachable" };
  const healthy = { name: "healthy", id: "c", state: "connected" };
  const s3 = { ...space("remote-a/s3"), machine: a.name };
  const make = () => {
    shared.clear(); sidebarPx = 260; liveSpaces = [space("s1", true), s3];
    machinesNow = [{ name: null, layout: "ready" }, { name: a.name, layout: "offline" }];
    const s: any = new Spaces(); s.init({}, cx);
    // The same fixture can be replayed on the previous sidebar for the bug's
    // before-check: it had only the machine list, not the controller.
    if (s.links) { s.links.machines = [a, b, healthy]; s.links.read = true; }
    else { s.machines = [a, b, healthy]; s.machinesRead = true; }
    return s;
  };
  const text = (node: any): string[] => typeof node === "string" ? [node] : (node?.kids ?? []).flatMap(text);
  const render = (s: any, narrow = false) => { built.length = 0; return s.grouped(theme, narrow); };
  test("cleanup stays adjacent to power in wide headings and the collapsed rail",()=>{
    const s=make()
    for(const width of [260,44]){
      sidebarPx=width
      const selection=s.cleanupScope()
      s.cleanupView={revision:1,rows:[{owner:'a',aliases:['remote-a'],reachableAliases:[],state:'unknown',candidate:null},{owner:'c',aliases:['healthy'],reachableAliases:['healthy'],state:'pending',candidate:{operation:'p'}}]}
      s.cleanupReadKey=s.cleanupKey(selection)
      built.length=0;s.render(cx)
      for(const id of ['spaces-cleanup','machine-cleanup-local','machine-cleanup-remote-a','machine-cleanup-healthy']){
        const el=byId(id)
        expect(el).toBeDefined()
        expect(el.calls.some(([n,a]:any)=>n==='accessibility_label'&&a[0].startsWith('Release reboot hold'))).toBe(true)
      }
      expect(handler(byId('machine-cleanup-remote-a'),'on_key_down')).toBeUndefined()
      expect(handler(byId('machine-cleanup-healthy'),'on_key_down')).toBeDefined()
    }
  })
  test("machine rows expose exact actions and accessible labels without changing selection or folding", () => {
    const s = make(); render(s);
    expect(text(byId("machine-remote-a"))).not.toContain("Offline");
    const login = byId("machine-reconnect-remote-a");
    expect(text(byId("machine-connection-remote-a"))).toEqual(["Needs login", "Reconnect", "The link needs SSH login again."]);
    expect(login.calls).toContainEqual(["accessibility_label", ["Reconnect remote-a. remote-a: Needs login. The link needs SSH login again."]]);
    expect(login.calls).toContainEqual(["tab_stop", [true]]);
    expect(text(byId("machine-reconnect-remote-b"))).toEqual(["Refresh"]);
    expect(byId("machine-reconnect-healthy")).toBeUndefined();
    const actions: unknown[] = [];
    s.reconnectMachine = (m: unknown, intent: unknown) => { actions.push([m, intent]); };
    let stopped = false;
    handler(login, "on_click")!({}, { stop_propagation: () => { stopped = true; } });
    expect(stopped).toBe(true); expect(actions).toEqual([[a, "login"]]);
    expect(s.openOffline.size).toBe(0); expect(s.movingMachine).toBeUndefined();
    expect(liveSpaces.find(sp => sp.active)?.id).toBe("s1");
    expect(s.visible().map((r: any) => r.w.id)).toContain(s3.id);
    s.openOffline.add(a.name); render(s);
    expect(s.visible().map((r: any) => r.w.id)).toContain(s3.id);
  });
  test("narrow rail has a labelled action; pending and recovered rows update", () => {
    const s = make(); render(s, true);
    expect(text(byId("machine-reconnect-remote-a"))).toEqual(["↻"]);
    expect(byId("machine-reconnect-remote-a").calls).toContainEqual(["w", [20]]);
    expect(byId("machine-reconnect-remote-a").calls).toContainEqual(["tab_stop", [true]]);
    s.links.busy.add(JSON.stringify([a.id, a.name])); render(s);
    expect(text(byId("machine-reconnect-remote-a"))).toEqual(["Checking…"]);
    expect(handler(byId("machine-reconnect-remote-a"), "on_click")).toBeUndefined();
    s.links.busy.clear(); s.links.active.set(JSON.stringify([a.id, a.name]), "t7"); render(s);
    expect(text(byId("machine-reconnect-remote-a"))).toEqual(["Continue"]);
    s.links.machines = [{ ...a, state: "connected" }, b, healthy]; render(s);
    expect(byId("machine-reconnect-remote-a")).toBeUndefined();
    expect(byId("machine-add-remote-a")).toBeDefined();
  });
  test("click routes a synthetic local login PTY into a dialog without a space or tab command", async () => {
    const s = make(); render(s); overlays.length = 0; nativeActions.length = 0;
    const commands: string[][] = [];
    s.links.hc = async (args: string[]) => {
      commands.push(args);
      const value = args[0] === "machine" ? { machines: [a, b, healthy] } : args[0] === "ls" ? { terminals: [] } : { address: "t7" };
      return { code: 0, stdout: JSON.stringify(value), stderr: "" };
    };
    let pending: Promise<void> | undefined;
    const clickCx = { ...cx, spawn: (f: any) => { pending = f(clickCx); }, notify() {}, stop_propagation() {} };
    handler(byId("machine-reconnect-remote-a"), "on_click")!({}, clickCx);
    await pending;
    expect(commands[2].slice(commands[2].indexOf("--") + 1)).toEqual(["hc", "machine", "login", "--", a.name]);
    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toMatchObject({ kind: "dialog", key: "machine-login-t7", layout: { type: "column", children: [
      { content: { mod: "spaces-chat", props: { view: "login-bar", name: a.name } } }, { content: { terminal: "t7" } },
    ] } });
    expect(nativeActions).toEqual([]);
    expect(s.links.status(a, a.state).action).toBe("continue");
  });
});
