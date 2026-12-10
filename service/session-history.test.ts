import { beforeEach, expect, mock, test } from "bun:test";
import { fakeHerdr } from "./fake-herdr";
import { fakeGpuiBase, fakeGpuiKit } from "./fake-gpui";
let verified = true;
let calls: any[] = [], row: any, ps: any[], ts: any[], ss: any[], viewProps: any;
let document: any;
let listRead: ((args: string[]) => Promise<any>) | null;
let getRead: (() => Promise<any>) | null;
const state = new Map<string, any>();
const storage=new Map<string,string>();
(globalThis as any).localStorage={getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)};
mock.module("herdr", () => fakeHerdr({
  props: () => viewProps,
  focused: () => ({ pane: "target" }),
  openOverlay: (args: any) => calls.push(["overlay", args]),
  appHome: () => "/fake-app", shared: (k: string) => state.get(k), setShared: (k: string, v: any) => state.set(k, v),
  panes: () => ps, terminals: () => ts,
  spaces: () => ss,
  run: (name: string, args: any) => calls.push([name, args]),
  hc: async (args: string[]) => { calls.push(["hc", args]); return { code: 0, stdout: "{}", stderr: "" }; },
  exec: async (bin: string, args: string[]) => {
    if (bin === "python3" && args[1] === "list" && listRead) return listRead(args);
    if (bin === "python3" && args[1] === "get" && getRead) return getRead();
    if (bin === "python3") return { code: 0, stdout: JSON.stringify({ session: row, folder: row.folder, truncated: false, liveVerified: verified }), stderr: "" };
    if(bin==="sh")return {code:0,stdout:JSON.stringify({result:{value:document}}),stderr:""};
    const name = args[1], data = JSON.parse(args[2]); calls.push([name, data]);
    if (name === "tab.new" || name === "pane.split") {
      const pane=`new-${ps.length}`, tab=name==="tab.new"?`tab-${ps.length}`:"tab";
      ps.push({pane,tab,mod:data.mod});
      if(name==="tab.new")ss[0].tabs.push({id:tab});
      document={spaces:[{id:"space",tabs:[{id:tab,root:{id:pane,content:{mod:data.mod,props:data.props}}}]}]};
      return {code:0,stdout:JSON.stringify({pane,tab}),stderr:""};
    }
    return { code: 0, stdout: "{}", stderr: "" };
  },
}));
mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
const { default: Sessions } = await import("../mods/workspace-sessions/main.js");
const { default: Sidebar } = await import("../mods/workspace-sessions/sidebar.js");
const H = await import("../mods/tabs-tasks/session-history.js");
beforeEach(() => {
  ss = [{ id: "space", name: "First space", active: true, folder: "/project", tabs: [{ id: "tab" }] }];
  viewProps = { overlay: "history-dialog" }; listRead = null; getRead = null;
  verified = true; calls = []; document=null; ps = [{ pane: "target", tab: "tab" }]; ts = []; state.clear();storage.clear();
  row = { kind: "codex", identity:"1:2", path: "/account-two/sessions/rollout.jsonl", account: "Account two", profile: "two",
    space: "space", folder: "/project", updated: 1, argv: [], home: "/account-two", session: "00000000-0000-0000-0000-000000000001", key: "key", cwd: "/project", title: "Saved chat", model: "model-one", effort: "high", sandbox: "workspace-write", approval: "on-request" };
});
test("a resumed folder-history session explicitly uses its own account and saved model/policy", () => {
  const a = H.sessionArgv(row);
  expect(a).toContain("CODEX_HOME=/account-two");
  expect(a).toContain("resume"); expect(a).toContain(row.session);
  expect(a).toContain("model-one"); expect(a).toContain('model_reasoning_effort="high"');
  expect(a).toContain("workspace-write"); expect(a).toContain("on-request");
});
test("a captured argv retains options while replacing the session and forcing the owning account", () => {
  row.argv = ["env", "CODEX_HOME=/wrong-account", "codex", "resume", "--no-daemon", "--sandbox", "read-only", "old-session"];
  const a = H.sessionArgv(row);
  expect(a).toContain("CODEX_HOME=/account-two"); expect(a).not.toContain("CODEX_HOME=/wrong-account");
  expect(a).toContain("read-only"); expect(a).not.toContain("old-session"); expect(a.at(-1)).toBe(row.session);
});
test("missing original account/session information fails without a fallback account", () => {
  expect(() => H.sessionArgv({ session: row.session })).toThrow();
  expect(() => H.sessionArgv({ ...row, session: "--last" })).toThrow();
});
test("a closed session opens only a read-only Chat with exact account/session log", async () => {
  const pane=await H.openSavedSession({space:"space",key:"key"});
  expect(pane).toBe("new-1");
  const opened=calls.find(c=>c[0]==="tab.new")[1];
  expect(opened).toMatchObject({space:"space",name:"Saved chat",mod:"chat",props:{thread:true,historical:true,
    savedHistory:{kind:"codex",home:row.home,session:row.session,path:row.path,identity:row.identity,key:row.key,space:"space",folder:"/project"}}});
  expect(opened.argv).toBeUndefined();expect(opened.props.terminal).toBeUndefined();expect(opened.props.role).toBeUndefined();
  expect(calls).toHaveLength(1);
});
test("repeat-open focuses only the exact verified history node, not reused pane IDs",async()=>{
  await H.openSavedSession({space:"space",key:"key"});
  await H.openSavedSession({space:"space",key:"key"});
  expect(calls.map(c=>c[0])).toEqual(["tab.new","tab.select","pane.focus"]);
  document.spaces[0].tabs[0].root.content.props={role:"coordinator"};
  await H.openSavedSession({space:"space",key:"key"});
  expect(calls.map(c=>c[0])).toEqual(["tab.new","tab.select","pane.focus","tab.new"]);
});
test("an already running session focuses its existing chat instead of launching a duplicate", async () => {
  row.terminal = "t2";
  ps.push({ pane: "owner", tab: "tab", mod: "chat" });
  ts.push({ address: "t2", labels: { "herdr.chat": "owner" } });
  await H.openSavedSession({ space: "space", key: "key" });
  expect(calls).toEqual([["tab.select", { id: "tab" }], ["pane.focus", { pane: "owner" }]]);
});
test("opening read-only beside validates the target and never opens a terminal", async () => {
  await expect(H.openSavedSession({ space: "space", key: "key", beside: "missing" })).rejects.toThrow("closed");
  expect(calls.length).toBe(0);
  await H.openSavedSession({ space: "space", key: "key", beside: "target" });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject(["pane.split",{pane:"target",direction:"right",mod:"chat",props:{historical:true,savedHistory:{session:row.session}}}]);
});

test("resume is blocked when active sessions cannot be checked", async () => {
  verified = false;
  await expect(H.openSavedSession({ space: "space", key: "key" })).rejects.toThrow("Cannot check running sessions");
  expect(calls.length).toBe(0);
});

test("session search holds the keyboard against the chat behind it and releases it on close", () => {
  const dialog: any = new Sessions();
  const cx: any = { notify() {}, focus_handle: () => ({ focus() {} }), spawn() {}, timer: { every() {}, after(_ms: number, fn: any) { fn(); } } };
  dialog.init({}, cx);
  expect(state.get("keyboard.holder").who).toBe("dialog:sessions:history-dialog");
  dialog.close();
  expect(state.get("keyboard.holder").who).toBeNull();
});

// Keep async tasks controllable so a response from the previous space can arrive last.
function sidebarContext() {
  const pending: Promise<any>[] = [];
  const cx: any = { notify() {}, timer: { every() {} }, spawn(fn: any) { pending.push(fn(cx)); } };
  return { cx, flush: () => Promise.all(pending) };
}
const listResult = (title: string, args?: string[]) => {
  const space = args?.[args.indexOf("--space") + 1] ?? ss.find(s => s.active)?.id;
  const folder = args?.[args.indexOf("--folder") + 1] ?? state.get("workspace.roots")?.[space] ?? ss.find(s => s.active)?.folder;
  return { code: 0, stdout: JSON.stringify({ sessions: [{ ...row, title, space, folder }], folder, truncated: false, liveVerified: true }), stderr: "" };
};
test("sidebar follows the selected space and explicit folder without taking the keyboard", async () => {
  const scopes: string[][] = [];
  listRead = async args => { scopes.push(args); return listResult(args[args.indexOf("--space") + 1], args); };
  state.set("workspace.roots", { second: "/override" });
  const sidebar: any = new Sidebar(), { cx, flush } = sidebarContext();
  sidebar.init(cx); await flush();
  expect(state.has("keyboard.holder")).toBe(false);
  expect(sidebar.rows[0].title).toBe("space");
  ss = [{ id: "second", active: true, folder: "/other" }];
  sidebar.sync(cx);
  expect(sidebar.rows).toEqual([]);
  await flush();
  expect(sidebar.rows[0].title).toBe("second");
  expect(scopes.at(-1)).toContain("/override");
  sidebar.open(sidebar.rows[0]);
  expect(calls.at(-1)).toEqual(["overlay", expect.objectContaining({ props: { space: "second", pane: "target", selected: "key" } })]);
  sidebar.close();
});
test("a late history response cannot replace the newly selected space or a closed sidebar", async () => {
  let resolveOld: any;
  listRead = args => args.includes("space") ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve(listResult("New space", args));
  const sidebar: any = new Sidebar(), { cx, flush } = sidebarContext();
  sidebar.init(cx);
  ss = [{ id: "second", active: true, folder: "/other" }];
  sidebar.sync(cx);
  await Promise.resolve(); await Promise.resolve();
  resolveOld(listResult("Old space")); await flush();
  expect(sidebar.rows[0].title).toBe("New space");
  listRead = () => new Promise(resolve => { resolveOld = resolve; });
  sidebar.sync(cx, true); sidebar.close();
  resolveOld(listResult("Closed view")); await flush();
  expect(sidebar.rows[0].title).toBe("New space");
});

test("the posted row's exact account/folder/session decision is independently checked by the owner", async () => {
  H.requestSession({space:"space",folder:"/project"},row);
  const req=state.get("sessions.openreq");
  row={...row,home:"/another-account"};
  await expect(H.openSavedSession(req)).rejects.toThrow("session changed");
  expect(calls).toEqual([]);
  row={...row,home:"/account-two"};
  H.requestSession({space:"space",folder:"/project"},row);
  await H.openSavedSession(state.get("sessions.openreq"));
  expect(calls.find(c=>c[0]==="tab.new")[1].props.savedHistory.home).toBe("/account-two");
});
test("the queued original scope may change while the owner reads; no launch or navigation then", async () => {
  H.requestSession({space:"space",folder:"/project"},row);
  let resolve!: (result:any)=>void;
  getRead=()=>new Promise(r=>resolve=r);
  const original={code:0,stdout:JSON.stringify({session:row,folder:row.folder,truncated:false,liveVerified:true})};
  const pending=H.openSavedSession(state.get("sessions.openreq"));
  state.set("workspace.roots",{space:"/other"});
  resolve(original);
  await expect(pending).rejects.toThrow("original space changed");
  expect(calls).toEqual([]);
});

test("mount verification refuses a replaced recording or a newly live session",async()=>{
  await H.openSavedSession({space:"space",key:"key"});
  const saved=calls[0][1].props.savedHistory;
  expect(await H.verifySavedHistory(saved)).toMatchObject({path:row.path,identity:"1:2"});
  row={...row,identity:"1:3"};
  await expect(H.verifySavedHistory(saved)).rejects.toThrow("exact closed session");
  row={...row,identity:"1:2",terminal:"t9"};
  await expect(H.verifySavedHistory(saved)).rejects.toThrow("exact closed session");
  expect(calls.map(c=>c[0])).toEqual(["tab.new"]);
});

test("named Claude history opens the exact recorded account and never launches or resumes",async()=>{
  row={...row,kind:"claude",home:"/named-claude",path:"/named-claude/projects/project/"+row.session+".jsonl",account:"Claude work",profile:"claude-work",key:"claude-key"};
  const pane=await H.openSavedSession({space:"space",key:row.key});
  expect(pane).toBe("new-1");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject(["tab.new",{mod:"chat",props:{thread:true,historical:true,savedHistory:{kind:"claude",home:row.home,path:row.path,session:row.session,key:row.key,identity:row.identity}}}]);
  expect(calls[0][1].props.terminal).toBeUndefined();
  expect(()=>H.sessionArgv(row)).toThrow();
  const receipt=H.historyRowKey(row);
  row={...row,home:"/different-claude",path:"/different-claude/projects/project/"+row.session+".jsonl"};
  await expect(H.openSavedSession({space:"space",key:row.key,expected:receipt})).rejects.toThrow("changed");
  expect(calls).toHaveLength(1);
});
