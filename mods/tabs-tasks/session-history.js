import { workspaceCall } from "./workspace-store.js";
// Local saved Codex sessions. The tab bar owns launch/structural work; dialogs may close at once.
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
    row.cwd, row.kind, row.profile, row.account, row.feature, row.terminal,
    row.argv, row.model, row.effort, row.sandbox, row.approval, row.title]);
}
export function previewKey(row) {
  return JSON.stringify([row.key, row.home, row.session, row.path]);
}
const text = x => typeof x === "string" && x.length > 0;
const path = x => text(x) && x.startsWith("/");
const optionalText = x => x == null || typeof x === "string";
function validRow(row, scope) {
  return row && row.space === scope.space && row.folder === scope.folder &&
    row.kind === "codex" && text(row.key) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(row.session) &&
    path(row.home) && path(row.path) && path(row.cwd) && text(row.title) && text(row.account) && text(row.profile) &&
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
  if (!row.home?.startsWith("/") || !/^[0-9a-fA-F-]{36}$/.test(row.session)) throw new Error("This session has no valid account or session ID.");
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
    const { openFeature } = await import("./features.js");
    const record = await workspaceCall("feature-get", {id:row.feature,space:scope.space});
    check();
    if (record.id !== row.feature || record.space !== scope.space || record.session !== row.session || record.home !== row.home)
      throw new Error("The Feature's original session changed. Open its Feature record instead.");
    return openFeature(record);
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
  const argv = sessionArgv(row);
  let opened;
  if (req.beside) {
    const target = currentPanes().find(p => p.pane === req.beside);
    if (!target || !space.tabs.some(t => t.id === target.tab)) throw new Error("The pane beside which you were opening has closed.");
    await app("tab.select", { id: target.tab });
    check();
    if (!currentPanes().some(p => p.pane === target.pane && p.tab === target.tab)) throw new Error("The original beside pane closed.");
    await app("pane.focus", { pane: target.pane });
    check();
    if (!currentPanes().some(p => p.pane === target.pane && p.tab === target.tab) ||
        req.expected && focused()?.pane !== target.pane) throw new Error("The original beside pane changed.");
    const fresh = await historyRead("get", scope, req.key);
    check();
    if (historyRowKey(fresh.session) !== historyRowKey(row) ||
        !currentPanes().some(p => p.pane === target.pane && p.tab === target.tab) ||
        req.expected && focused()?.pane !== target.pane) throw new Error("The original session or beside pane changed.");
    opened = await app("terminal.open", { argv, folder: row.cwd, name: row.title === "Assistant" ? "Assistant history" : row.title, place: "right" });
  } else opened = await app("tab.new", { space: space.id, argv, folder: row.cwd, name: row.title === "Assistant" ? "Assistant history" : row.title });
  const address = opened.terminal;
  if (!address) throw new Error("Herdr didn't return the resumed agent. Check its new tab.");
  await hc(["label", address, `herdr.session=${row.key}`, `herdr.chat.origin=history:${row.key}`]);
  const terminalPane = opened.pane ?? currentPanes().find(p => p.terminal === address)?.pane;
  if (!terminalPane) throw new Error("The resumed agent is open in Terminal mode.");
  if (!req.expected || currentSpaces().some(s => s.active && s.id === req.space) &&
      shared("sessions.openreq")?.nonce === req.nonce && currentPanes().some(p => p.pane === terminalPane && p.terminal === address))
    await app("pane.focus", { pane: terminalPane });
  return terminalPane;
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
  if(feature && !chat.featureRecord?.creation && !chat.t?.labels?.['herdr.feature.start'] && !chat.machine && !chat.addr?.includes('/') && !chat.companion && !chat.thread && chat.path && chat.argv && (chat.kind!=='codex'||chat.dflt?.home&&chat.dfltFor===`${chat.kind}|${chat.t?.foreground?.pid}`)) {
    const session=sessionOf(chat.kind,chat.path);
    const record={id:feature,kind:chat.kind,session,home:chat.dflt?.home,argv:chat.argv,terminal:chat.addr};
    const sig=JSON.stringify(record);
    if(session && chat.featureSaved!==sig && !chat.featureSaving){
      chat.featureSaving=true;
      cx.spawn(async()=>{try{if(chat.addr===record.terminal&&sessionOf(chat.kind,chat.path)===session){await workspaceCall('feature-update',record);chat.featureSaved=sig;}}finally{chat.featureSaving=false;}});
    }
  }
  if (chat.gatedFeature?.()||chat.featureRecord?.creation||chat.t?.labels?.["herdr.feature.start"]) return;
  if (chat.kind !== "codex" || chat.companion || chat.thread || !chat.dflt?.home || !chat.path || chat.dfltFor!==`${chat.kind}|${chat.t?.foreground?.pid}`) return;
  const session = sessionOf("codex", chat.path);
  const pane = panes().find(p => p.pane === chat.myPane());
  const space = spaces().find(s => s.tabs.some(t => t.id === pane?.tab));
  if (!session || !space || space.machine) return;
  const tab = space.tabs.find(t => t.id === pane.tab);
  const row = { ...(feature ? { feature } : {}), kind: "codex", home: chat.dflt.home, session, space: space.id, title: tab?.name, argv: resumeArgv("codex", chat.argv ?? ["codex"], session) };
  const signature = JSON.stringify(row);
  if (signature === chat.historySaved || chat.historySaving) return;
  chat.historySaving = true;
  cx.spawn(async () => {
    try {
      const r = await exec("python3", [helper(), "capture", signature]);
      if (r.code === 0) {
        chat.historySaved = signature;
      }
    } finally { chat.historySaving = false; }
  });
}
