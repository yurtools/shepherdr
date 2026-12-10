import { workspaceCall } from "./workspace-store.js";
// Local saved Codex and Claude sessions. The tab bar owns launch/structural work; dialogs may close at once.
import { appHome, exec, hc, run, shared, setShared, openOverlay, focused, spaces as currentSpaces, panes as currentPanes, terminals as currentTerminals } from "herdr";
import { panes, spaces, terminals } from "./live.js";
import { chatPane } from "./core/spaces.js";
import { resumeArgv, launchPrefix, sessionOf } from "./core/agents.js";
import { openBeside } from "./companions.js";

const helper = () => `${appHome()}/mods/workspace-sessions/bin/herdr-sessions`;
export function historyScope(space) {
  if (!space || space.machine || space.id.includes("/")) throw new Error("Session history is currently available on this computer.");
  const folder = shared("workspace.roots")?.[space.id] || space.folder;
  if (typeof folder !== "string" || !folder.startsWith("/")) throw new Error("Choose a project folder for this space first.");
  return { space: space.id, folder };
}
// Direct host lists at dispatch, not the per-render cache (which may survive
// an interrupted draw). The caller can opt into the selected space fence.
export function currentHistoryScope(spaceId = null) {
  const space = currentSpaces().find(s => spaceId == null ? s.active : s.id === spaceId);
  return historyScope(space);
}
export const historyKey = scope => JSON.stringify([scope?.space, scope?.folder]);
export function historyRowKey(row) {
  // Exact decision context; timestamps alone do not change a Resume decision.
  return JSON.stringify([row.key, row.space, row.folder, row.home, row.session, row.path,
    row.cwd, row.kind, row.identity, row.profile, row.account, row.feature, row.terminal,
    row.argv, row.model, row.effort, row.sandbox, row.approval, row.title]);
}
export function previewKey(row) {
  return JSON.stringify([row.key, row.kind, row.home, row.session, row.path, row.identity]);
}
const text = x => typeof x === "string" && x.length > 0;
const path = x => text(x) && x.startsWith("/");
const optionalText = x => x == null || typeof x === "string";
function validRow(row, scope) {
  return row && row.space === scope.space && row.folder === scope.folder &&
    ["codex","claude"].includes(row.kind) && text(row.key) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(row.session) &&
    path(row.home) && path(row.path) && /^\d+:\d+$/.test(row.identity) && path(row.cwd) && text(row.title) && text(row.account) && text(row.profile) &&
    Number.isFinite(row.updated) && Array.isArray(row.argv) && row.argv.every(a => typeof a === "string") &&
    ["terminal", "feature", "model", "effort", "sandbox", "approval", "tabTitle"].every(k => optionalText(row[k]));
}
export async function historyRead(command, scope, key = null) {
  let r;
  try { r = await exec("python3", [helper(), command, "--space", scope.space, "--folder", scope.folder ?? "", ...(key ? ["--key", key] : [])], { timeout: 20000 }); }
  catch { throw new Error("Couldn't read session history."); }
  let out; try { out = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0) throw new Error("Session reader failed." + (Number.isInteger(r.code) ? ` (Exit ${r.code})` : ""));
  if (!out || typeof out !== "object" || Array.isArray(out)) throw new Error("Malformed session reader reply.");
  if (out.error) throw new Error("Couldn't read session history.");
  if (out.folder !== scope.folder || out.truncated !== false) throw new Error(out.truncated === true ? "Session scan limit reached; history is incomplete." : "Session folder or scan result changed.");
  if (out.liveVerified !== true) throw new Error("Cannot check running sessions. Try again once herdr-core is connected.");
  if (command === "list") {
    if (!Array.isArray(out.sessions) || !out.sessions.every(row => validRow(row, scope)) ||
        new Set(out.sessions.map(row => row.key)).size !== out.sessions.length)
      throw new Error("Invalid session list.");
  } else if (!validRow(out.session, scope) || out.session.key !== key ||
      (command === "preview" && (!Array.isArray(out.messages) || !out.messages.every(m =>
        m && ["user", "assistant"].includes(m.role) && typeof m.text === "string")))) {
    throw new Error("Invalid session details.");
  }
  return out;
}
export function openHistory(space = spaces().find(s => s.active), selected = null) {
  openOverlay({ mod: "workspace-sessions", kind: "dialog", frame: "none", width: 1080, height: 0.86,
    props: { space: space?.id, pane: focused()?.pane, selected } });
}
export function requestSession(scope, row, beside = null) {
  setShared("sessions.openreq", { ...scope, key: row.key, expected: historyRowKey(row), beside, at: Date.now(), nonce: Math.random() });
}

// Saved argv keeps CLI options; folder-history entries restore the model, reasoning and basic
// permission policy recorded by Codex. Every launch explicitly retains the owning account home.
export function sessionArgv(row) {
  if (row.kind!=="codex" || !row.home?.startsWith("/") || !/^[0-9a-fA-F-]{36}$/.test(row.session)) throw new Error("This session has no valid account or session ID.");
  const old = Array.isArray(row.argv) ? row.argv : [];
  let base = old.some(a => /(^|\/)codex$/.test(a)) ? old : ["codex", "--no-daemon"];
  if (base !== old) {
    if (row.model) base.push("--model", row.model);
    if (row.effort) base.push("-c", `model_reasoning_effort=${JSON.stringify(row.effort)}`);
    const sandbox = ["read-only", "workspace-write", "danger-full-access"].includes(row.sandbox) ? row.sandbox : "workspace-write";
    const approval = ["untrusted", "on-failure", "on-request", "never"].includes(row.approval) ? row.approval : "on-request";
    base.push("--sandbox", sandbox, "--ask-for-approval", approval);
  }
  const resumed = resumeArgv("codex", base, row.session);
  const at = resumed.findIndex(a => /(^|\/)codex$/.test(a));
  return [...launchPrefix("codex", resumed, row.home), ...resumed.slice(at + 1)];
}
async function app(command, args) {
  const r = await exec("herdr-app", ["do", command, JSON.stringify(args)]);
  let out = {}; try { out = JSON.parse(r.stdout || "{}"); } catch {}
  if (r.code !== 0 || out.error) throw new Error(out.error || r.stderr || "Herdr didn't finish opening the session.");
  return out;
}
const HISTORICAL_VIEWS = "workspace.history-views";
const historyIdentity = row => JSON.stringify([row.kind,row.home,row.session,row.path,row.identity,row.key??null,row.feature??null]);
function savedLog(row) {
  if (!row || !["codex","claude"].includes(row.kind) || !path(row.home) || !path(row.path) ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(row.session) ||
      !/^\d+:\d+$/.test(row.identity) || (!text(row.key) && !text(row.feature))) throw new Error("Invalid saved conversation identity.");
  return {kind:row.kind,home:row.home,session:row.session,path:row.path,identity:row.identity,key:row.key??null,feature:row.feature??null};
}
const scopeIdentity = (scope,log) => JSON.stringify([historyKey(scope),historyIdentity(log)]);
export function historicalPane(view,saved) {
  const r=shared(HISTORICAL_VIEWS)?.[view];
  return r && (!saved||r.identity===scopeIdentity(saved,saved)) && currentPanes().some(p=>p.pane===r.pane&&p.tab===r.tab&&p.mod==="chat"&&!p.terminal) ? r.pane : null;
}
// A stale shared pane receipt never by itself authorizes navigation. Resolve
// the actual persisted mod props and exact pane/tab/space in the host tree.
async function confirmedHistoryPane(view,saved,r) {
  if(historicalPane(view,saved)!==r.pane)return false;
  try {
    const request=JSON.stringify({jsonrpc:"2.0",id:1,method:"doc.get",params:{name:"herdr-app"}})+"\n";
    const result=await exec("sh",["-c",'printf "%s" "$1" | hc connect',"history-view",request],{timeout:3000});
    if(result.code!==0)return false;
    const doc=JSON.parse(result.stdout).result?.value;
    const tab=doc?.spaces?.find(s=>s.id===saved.space)?.tabs?.find(t=>t.id===r.tab);
    const find=node=>!node?[]:[...(node.id===r.pane?[node]:[]),...(node.children??[]).flatMap(find)];
    const nodes=find(tab?.root);
    const p=nodes[0]?.content?.props;
    return nodes.length===1&&nodes[0].content?.mod==="chat"&&p?.thread===true&&p?.historical===true&&
      p.savedHistory?.view===view&&scopeIdentity(p.savedHistory,p.savedHistory)===scopeIdentity(saved,saved)&&historicalPane(view,saved)===r.pane;
  }catch{return false;}
}
export async function verifySavedHistory(saved) {
  const log=savedLog(saved), scope=currentHistoryScope(saved.space);
  if(scope.folder!==saved.folder) throw new Error("The saved conversation's project scope changed.");
  const fresh=log.key ? (await historyRead("get",scope,log.key)).session :
    await (await import("./features.js")).resolveFeatureHistory(scope,log.feature);
  if(!fresh || fresh.terminal || historyIdentity(fresh)!==historyIdentity(log) || historyKey(currentHistoryScope(saved.space))!==historyKey(scope))
    throw new Error("The saved conversation is no longer the exact closed session.");
  return log;
}
// Every transcript read stays inside the same already-verified account and
// regular-file generation. The normal receipt reader also verifies bytes;
// this gate never forwards output if the nominated file was replaced.
const SAVED_LOG_GATE = String.raw`
import json,os,stat,subprocess,sys
from pathlib import Path
kind,home,session,expected,script,mode,path,*args=sys.argv[1:]
p=Path(path)
def checked():
    if p.resolve(strict=True)!=p or not p.is_relative_to(Path(home)):
        raise ValueError("Saved log left its account")
    st=p.stat()
    if not stat.S_ISREG(st.st_mode) or f"{st.st_dev}:{st.st_ino}"!=expected:
        raise ValueError("Saved log identity changed")
    with p.open('rb') as src:
        # Codex's first record establishes the logical thread. Claude's
        # first session-bearing nonsidechain row establishes its session.
        remaining=2*1024*1024
        while remaining>0:
            line=src.readline(remaining+1);remaining-=len(line)
            if not line or remaining<0 or not line.endswith(b'\n'): break
            row=json.loads(line)
            if kind=='codex':
                if row.get('type')=='session_meta' and row.get('payload',{}).get('id')==session: return
                break
            if not row.get('isSidechain') and row.get('sessionId'):
                if row['sessionId']==session:return
                break
    raise ValueError("Saved log session changed")
try:
    checked()
    result=subprocess.run(['sh','-c',script,'log',mode,path,*args],capture_output=True)
    checked()
    sys.stdout.buffer.write(result.stdout);sys.stderr.buffer.write(result.stderr);sys.exit(result.returncode)
except (OSError,ValueError,TypeError,AttributeError):
    print("Saved recording is no longer the exact account/session",file=sys.stderr);sys.exit(1)
`;
export function historicalLog(saved, script, args) {
  const log=savedLog(saved);
  if(!Array.isArray(args)||args[1]!==log.path)throw new Error("Saved recording changed.");
  return exec("python3",["-c",SAVED_LOG_GATE,log.kind,log.home,log.session,log.identity,script,...args]);
}
export async function openHistoricalChat(scope,row,beside=null,check=()=>{}) {
  const current=(selected=true)=>{check(selected);if(historyKey(currentHistoryScope(scope.space))!==historyKey(scope))throw new Error("The original space changed.");};
  current();
  const saved={...savedLog(row),...scope};
  if(row.terminal)throw new Error("The session is already open.");
  const target=beside ? currentPanes().find(p=>p.pane===beside&&currentSpaces().some(s=>s.id===scope.space&&s.tabs.some(t=>t.id===p.tab))) : null;
  if(beside&&!target)throw new Error("The original beside pane closed.");
  await verifySavedHistory(saved);current();
  if(target&&!currentPanes().some(p=>p.pane===target.pane&&p.tab===target.tab))throw new Error("The original beside pane closed.");
  const identity=scopeIdentity(scope,saved);
  const prior=Object.entries(shared(HISTORICAL_VIEWS)??{}).find(([id,v])=>v.identity===identity&&historicalPane(id,saved)&&(!target||v.tab===target.tab));
  if(prior&&await confirmedHistoryPane(prior[0],saved,prior[1])){
    current();const [id,v]=prior;
    await app("tab.select",{id:v.tab});current(false);
    if(!await confirmedHistoryPane(id,saved,v))throw new Error("The original history view closed.");
    current(false);await app("pane.focus",{pane:v.pane});return v.pane;
  }
  current();
  if(target&&!currentPanes().some(p=>p.pane===target.pane&&p.tab===target.tab))throw new Error("The original beside pane closed.");
  const view=`history-${Date.now()}-${Math.random().toString(36).slice(2,12)}`;
  const title=row.title==="Assistant"?"Assistant history":row.title||"Saved conversation";
  const props={thread:true,historical:true,savedHistory:{...saved,view},title};
  const out=target ? await app("pane.split",{pane:target.pane,direction:"right",mod:"chat",props}) :
    await app("tab.new",{space:scope.space,name:title,mod:"chat",props});
  const pane=out.pane??(out.tab&&currentPanes().find(p=>p.tab===out.tab&&p.mod==="chat"&&!p.terminal)?.pane);
  const tab=out.tab??target?.tab??currentPanes().find(p=>p.pane===pane)?.tab;
  if(!pane||!tab)throw new Error("Herdr didn't confirm the historical chat pane.");
  const views=Object.fromEntries(Object.entries(shared(HISTORICAL_VIEWS)??{}).filter(([,v])=>currentPanes().some(p=>p.pane===v.pane&&p.tab===v.tab)));
  setShared(HISTORICAL_VIEWS,{...views,[view]:{pane,tab,title,identity}});
  return pane;
}

export async function openSavedSession(req) {
  const space = currentSpaces().find(s => s.id === req.space);
  const scope = historyScope(space);
  const check = (selected = true) => {
    const now = currentHistoryScope(req.space);
    if (historyKey(now) !== historyKey(scope) || req.folder != null && req.folder !== now.folder ||
        req.nonce != null && (shared("sessions.openreq")?.nonce !== req.nonce || Date.now() - req.at > 15000) ||
        selected && req.expected && !currentSpaces().some(s => s.id === req.space && s.active))
      throw new Error("The session's original space changed. Refresh and try again.");
  };
  check();
  const result = await historyRead("get", scope, req.key);
  check();
  const row = result.session;
  if (req.expected && historyRowKey(row) !== req.expected) throw new Error("The session changed. Refresh its history first.");
  if (row.feature) {
    const { openFeatureView } = await import("./features.js");
    const record = await workspaceCall("feature-get", {id:row.feature,space:scope.space});
    check();
    if (record.id !== row.feature || record.space !== scope.space || record.session !== row.session || record.home !== row.home || (record.kind??"codex")!==row.kind)
      throw new Error("The Feature's original session changed. Open its Feature record instead.");
    return openFeatureView(record,{beside:req.beside,check});
  }
  if((shared('workspace.features')??[]).some(r=>r.creation&&r.space===scope.space&&r.session===row.session&&r.home===row.home)||
     currentTerminals().some(t=>t.address===row.terminal&&t.labels?.['herdr.feature.start']))
    throw new Error('Open this machine-owned Feature from its Feature record. Its session will not be launched from general history.');
  if (row.terminal) {
    if (req.beside) {
      if (!currentPanes().some(p => p.pane === req.beside && space.tabs.some(t => t.id === p.tab))) throw new Error("The original beside pane closed.");
      return openBeside(req.beside, { terminal: row.terminal, id: row.terminal, label: row.title, origin: currentTerminals().find(k => k.address === row.terminal)?.labels?.["herdr.chat.origin"] || row.terminal });
    }
    const owner = currentPanes().find(p => p.terminal === row.terminal || p.pane === chatPane(currentTerminals().find(k => k.address === row.terminal)));
    if (!owner) throw new Error("That session is already running. Use Beside to open another view.");
    const ownerSpace = currentSpaces().find(s => s.tabs.some(t => t.id === owner.tab));
    if (ownerSpace && ownerSpace.id !== space.id) await app("space.select", { id: ownerSpace.id });
    const stillOwner = () => currentPanes().some(p => p.pane === owner.pane && p.tab === owner.tab &&
      (p.terminal === row.terminal || p.pane === chatPane(currentTerminals().find(k => k.address === row.terminal))));
    check(false);
    if (!stillOwner()) throw new Error("The original session view changed.");
    await app("tab.select", { id: owner.tab });
    check(false);
    if (!stillOwner() || !currentSpaces().some(s => s.active && s.tabs.some(t => t.id === owner.tab && t.active))) {
      // The user's selection may have changed while the command was running.
      if (req.expected) throw new Error("The original session view changed.");
    }
    return app("pane.focus", { pane: owner.pane });
  }
  return openHistoricalChat(scope, row, req.beside, check);

}
export function watchSessionHistory(cx, onError) {
  let seen = shared("sessions.openreq")?.nonce, busy = false;
  cx.timer.every(150, (cx) => {
    const req = shared("sessions.openreq");
    if (!req || req.nonce === seen || busy) return;
    seen = req.nonce;
    if (Date.now() - req.at > 15000) return;
    busy = true;
    cx.spawn(async (cx) => {
      try { await openSavedSession(req); } catch (e) { onError(e); }
      finally { busy = false; cx.notify(); }
    });
  });
}

// Capture ownership while the exact process/log/account are known, so later folder renames
// cannot lose the association. Folder scanning also recovers sessions closed before installation.
export function rememberChatSession(chat, cx) {
  const feature=chat.role==='feature' ? chat.feature : null;
  if(feature && !chat.featureRecord?.creation && !chat.t?.labels?.['herdr.feature.start'] && !chat.machine && !chat.addr?.includes('/') && !chat.companion && !chat.thread && chat.path && chat.argv && (chat.dflt?.home&&chat.dfltFor===`${chat.kind}|${chat.t?.foreground?.pid}`)) {
    const session=sessionOf(chat.kind,chat.path);
    const record={id:feature,kind:chat.kind,session,home:chat.dflt?.home,argv:chat.argv,terminal:chat.addr};
    const sig=JSON.stringify(record);
    if(session && chat.featureSaved!==sig && !chat.featureSaving){
      chat.featureSaving=true;
      cx.spawn(async()=>{try{if(chat.addr===record.terminal&&sessionOf(chat.kind,chat.path)===session){await workspaceCall('feature-update',record);chat.featureSaved=sig;}}finally{chat.featureSaving=false;}});
    }
  }
  if (chat.gatedFeature?.()||chat.featureRecord?.creation||chat.t?.labels?.["herdr.feature.start"]) return;
  if (!["codex","claude"].includes(chat.kind) || chat.companion || chat.thread || !chat.dflt?.home || !chat.path || chat.dfltFor!==`${chat.kind}|${chat.t?.foreground?.pid}`) return;
  const session = sessionOf(chat.kind, chat.path);
  const pane = panes().find(p => p.pane === chat.myPane());
  const space = spaces().find(s => s.tabs.some(t => t.id === pane?.tab));
  if (!session || !space || space.machine) return;
  const tab = space.tabs.find(t => t.id === pane.tab);
  const row = { ...(feature ? { feature } : {}), kind: chat.kind, home: chat.dflt.home, session, space: space.id, title: tab?.name, argv: resumeArgv(chat.kind, chat.argv ?? [chat.kind], session) };
  const signature = JSON.stringify(row);
  if (signature === chat.historySaved || chat.historySaving) return;
  const address=chat.addr,path=chat.path,pid=chat.t?.foreground?.pid;
  chat.historySaving = true;
  cx.spawn(async () => {
    try {
      if(chat.addr!==address||chat.path!==path||chat.kind!==row.kind||chat.dflt?.home!==row.home||chat.t?.foreground?.pid!==pid||chat.machine||chat.thread)return;
      const r = await exec("python3", [helper(), "capture", signature]);
      if (r.code === 0) {
        chat.historySaved = signature;
      }
    } finally { chat.historySaving = false; }
  });
}
