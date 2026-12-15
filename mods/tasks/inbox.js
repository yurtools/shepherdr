import { chatForTerminal, paneTerminal, paneMode } from "./pane-presentation.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { INBOX_REQUESTS, INBOX_REFRESH, TERMINAL_END, inboxSnapshot, requestOwner, ownerMatches, projectNativeRequests, requestedEnds, NATIVE_REQUEST_SAMPLE, parseNativeRequests, requestPollMs } from "./native-requests.js";
import { BoundedWait, DISPOSED } from "./bounded-wait.js";
import { openWorkerView } from './task-view.js';
// What needs the person, from every space and machine: the Tasks panel's "Needs you" (mods/tasks;
// there is no Inbox panel). Items are derived
// each time from what is there now and never stored, so they go once handled:
//   ask      a Claude agent asks (a permission, a plan, questions) through the chat's
//            PermissionRequest hook (mods/chat/ask-hook.sh): answered on its chat's card
//   blocked  any other agent waiting for the person (its live status), here or elsewhere
//   merge    a task in Ready (herdr-task's status ready): kept in "inbox.tasks" but not an
//            item, since it sits in Tasks' Ready, not Needs you (ready(): the green counts)
//   check    a task with something wrong (failing checks, a conflict, ...: its attention)
//   stopped  a task whose agent ended before it said ready ("Agent stopped")
//   waiting  a task whose agent went quiet without saying ready (herdr-task's derived status:
//            Needs you, needs "reply"): why (its own status line, its question or last words)
//   auto     an automation that failed to fire or to start its task
//   provider an assistant (coordinator) its model's provider kept cutting off: herdr-task tick
//            told it to carry on after 1, 2, 4 and 8 minutes, and the fifth try was cut off too,
//            or the error is one waiting can't fix (signed out, out of allowance)
//
// Each item says why in at most 40 characters (reasonOf: as Shepherdr, a standard reason or the
// agent's own question cut to fit, never its message pasted): the Tasks row, the red counts'
// alerts and toasts say the same. A task's reason is herdr-task's (its why); an ask's comes from
// the hook's request; a waiting agent's from its own status report (OSC 7501 kind).
//
// The engine (startInbox) runs in the tab bar, which is always loaded. It shares what takes a
// program to find out: shared "inbox.asks" (waiting requests), "inbox.tasks", "inbox.autos".
// Live agents are read where the items are made (items()).
//
// The hook (mods/chat/ask-hook.sh) asks the chat every time, whoever reads it (the web app, a
// phone); the flag the engine touches (data/chat-asks/open/<terminal>) matters only where hc or jq
// is missing. Claude shows its own prompt in its terminal meanwhile; Codex waits on the hook, so
// a Codex agent's ask is released once its terminal comes on screen, and Codex asks there.
//
// Shared: the source is lib/inbox.js; bin/sync-shared copies it into each mod in lib/COPIES.
// Edit lib/inbox.js, never a mod's copy, then run bin/sync-shared.

import { requestHash, words, permissionActivity } from "./core/asks.js";
import { LINE_MAX, REASONS, fit, reqReason, reportReason } from "./core/needs.js";
import { SH } from "./core/paths.js";
import { dirsReady } from "./dirs.js";
import { notifies, spaceOfTerminal } from "./notify.js";
import { toast, toastWho as whoOf } from "./ui.js";
import { exec, appHome, home, focused, shared, setShared, watchFolder, readTextFile, writeTextFile, playSound, settings, run, layout } from "herdr";
import { terminals, agents, panes, spaces } from "./live.js";
import { taskOwner, addressMachine } from "./core/task-owner.js";
import { chatPane, runningFeatureAssistant } from "./core/spaces.js";

const CLI = () => `${appHome()}/mods/tasks/bin/herdr-task`;
export const ASKS = () => `${appHome()}/data/chat-asks`;
const pre = (machine, id) => (machine && id && !String(id).includes("/") ? `${machine}/${id}` : id ?? null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const put = (key, value) => { if (!same(shared(key), value)) setShared(key, value); };

// Claude Code here, live: the agents whose asks the hook can bring.
const claudeHere = (k) => k.state === "live" && !String(k.address).includes("/")
  && (k.program?.key === "claude" || k.agent === "claude-code" || k.report?.app === "claude-code");

// The chat pane showing a terminal, if one is open.
export function chatOf(address) {
  const c = chatPane(terminals().find((k) => k.address === address));
  const matches = chatForTerminal(panes(), address, c, true, shared("workspace.companions") ?? {});
  return matches.find(p=>p.pane===c)?.pane ?? matches[0]?.pane ?? null;
}

// On screen as a terminal: its pane is in the shown tab, with no chat showing it.
function onScreen(address) {
  const tab = focused()?.tab;
  return Boolean(tab) && panes().some((p) => paneTerminal(p) === address && p.tab === tab) && !chatOf(address) && !threadShown(address);
}

// A task worker's thread (mods/chat openThread(): shared "chat.threads" = { [pane]: { terminal,
// task, title } }) in the shown tab: its asks are answered on the thread's card there.
function threadShown(address) {
  const tab = focused()?.tab;
  return Boolean(tab) && Object.entries(shared("chat.threads") ?? {}).some(([pane, v]) => v?.terminal === address
    && panes().some((p) => p.pane === pane && paneMode(p) === "chat" && p.tab === tab));
}

// ---- the engine (the tab bar runs it) --------------------------------------------------------

// Weak ownership: an old module can survive hot reload. It must not keep the
// retired view's wait/continuation alive after the host cancels its tasks.
let started = null;
const alerted = new Set(), seenAt = new Map();

export function startInbox(cx) {
  if (started?.deref()) return;
  const wait = new BoundedWait(), lane = new RefreshLane(ASKS());
  const timers = [];
  let refresh = shared(INBOX_REFRESH), maintenance = false;
  const previous = inboxSnapshot(shared);
  lane.ownerEpoch=(previous.engine??0)+1;
  const owns=()=>!lane.disposed&&inboxSnapshot(shared).engine===lane.ownerEpoch;
  put(INBOX_REQUESTS,{...previous,engine:lane.ownerEpoch,phase:previous.rows.length?"stale":"pending",revision:previous.revision+1});
  const maintain = cx => {
    if (maintenance || !owns()) return;
    maintenance = true;
    cx.spawn(async () => { try { await maintainAsks(owns); } catch {} finally { maintenance=false; } });
  };
  const engine = { dispose() {
    if (started?.deref() === engine) started = null;
    if(owns()){
      const state=inboxSnapshot(shared);
      put(INBOX_REQUESTS,{...state,phase:state.rows.length?"stale":"pending",revision:state.revision+1});
    }
    wait.dispose(); lane.dispose();
    for (const timer of timers) timer.cancel();
    timers.length = 0;
  } };
  started = new WeakRef(engine);
  cx.spawn(async (cx) => {
    await exec("sh", ["-c", 'mkdir -p "$1/open" "$1/req" "$1/ans" "$1/end"', "x", ASKS()]).catch(() => {});
    maintain(cx);
    try { for (;;) {
      const key = `${ASKS()}/req`;
      // Arm the watch before sampling so a sidecar/close arriving during a
      // read causes a trailing observation rather than a full poll delay.
      const open = () => { try { return watchFolder(key); } catch(e) { return Promise.reject(e); } };
      wait.prepare(key,open);
      await readAsks(lane);
      if (lane.disposed) return;
      const state=inboxSnapshot(shared),interval=requestPollMs(state.rows,state.closed,4000);
      const failed=Symbol("request watch failed");
      const got=await wait.next(cx,key,open,interval,()=>failed);
      if(got===DISPOSED||!owns())return;
      if(got?.value===failed)await cx.sleep(interval);
    } } finally { engine.dispose(); }
  });
  cx.spawn(async () => { await readTasks().catch(() => {}); });
  // Agents' alerts (herdr-task alert): labels, so no program to run; a look each second.
  timers.push(cx.timer.every(1000, () => agentAlerts()));
  // Lifecycle maintenance is not a refresh. Manual and receipt-triggered
  // reads below never touch flags, prune files, or release a hook.
  timers.push(cx.timer.every(4000, maintain));
  timers.push(cx.timer.every(20000, (cx) => cx.spawn(async () => { await readTasks().catch(() => {}); })));
  // A thread asked for (shared "chat.threadreq") that no coordinator chat took within 1.5 s
  // (none open in that space, or it shows its terminal): go to the worker itself instead.
  let fellBack = null;
  timers.push(cx.timer.every(500, (cx) => {
    const next = shared(INBOX_REFRESH);
    if (next !== refresh && !same(next,refresh)) {
      refresh=next;
      cx.spawn(async()=>{await readAsks(lane,true);});
    }
    const q = shared("chat.threadreq");
    if (!q?.terminal || q.at === fellBack || shared("chat.threadack") === q.at) return;
    const age = Date.now() - q.at;
    if (age < 1500 || age > 6000) return;
    fellBack = q.at;
    toAgent(q.terminal);
  }));
  return engine;
}

// Touches the hook's flag for every Claude agent here that isn't on screen as a terminal.
async function flags() {
  const off = terminals().filter(claudeHere).map((k) => k.address).filter((a) => /^[\w.-]+$/.test(a) && !onScreen(a));
  if (off.length) await exec("sh", ["-c", 'cd "$1/open" && shift && touch -- "$@"', "x", ASKS(), ...off]);
}

// Maintenance retains the existing lifecycle behavior, but does not supply
// inventory truth. In particular, terminal visibility is not a closure.
async function maintainAsks(owns) {
  if(!owns())return;
  await flags().catch(() => {});
  if(!owns())return;
  // Old dead-hook files are cleaned independently of observational reads.
  // A permission/probe failure is not proof the hook died.
  await exec("python3",["-c",String.raw`
import os, re, sys
for name in os.listdir(sys.argv[1]):
    match = re.fullmatch(r'[\w.-]+\.\d+\.([1-9]\d*)\.json', name)
    if not match: continue
    try: os.kill(int(match[1]), 0)
    except ProcessLookupError:
        try: os.unlink(os.path.join(sys.argv[1], name))
        except FileNotFoundError: pass
    except PermissionError: pass
`,`${ASKS()}/req`],{timeout:15000}).catch(()=>{});
  const state = inboxSnapshot(shared);
  if(!owns()||state.phase!=="ready")return;
  const all=terminals(), candidates=state.rows.filter(a=>a.codex&&!a.unverified&&ownerMatches(a,all.find(k=>k.address===a.terminal))&&onScreen(a.terminal));
  if(!candidates.length)return;
  // Recheck actual open rows separately from publication. Never use a
  // retained row alone to release an already answered or changed request.
  const sample=parseNativeRequests(await exec("python3",["-c",NATIVE_REQUEST_SAMPLE,ASKS()],{timeout:15000}),[]);
  for(const a of candidates)if(owns()&&sample.rows.some(r=>r.id===a.id&&r.requestHash===a.requestHash)&&
    ownerMatches(a,terminals().find(k=>k.address===a.terminal))&&onScreen(a.terminal))await release(a.id);
}

// Single read lane: only a complete verified sample publishes a new set of
// rows/closures. Equal recovery changes authority without losing the rows.
async function readAsks(lane, manual=false) {
  const owns=()=>!lane.disposed&&(lane.ownerEpoch===undefined||inboxSnapshot(shared).engine===lane.ownerEpoch);
  if(!owns())return;
  await lane.request(async ticket => {
    const previous = inboxSnapshot(shared), ended = requestedEnds(previous);
    const before = new Map(terminals().map(t=>[t.address,requestOwner(t)]));
    const sample = parseNativeRequests(await exec("python3", ["-c", NATIVE_REQUEST_SAMPLE, ASKS(), ...ended], {timeout:15000}), ended);
    const after = new Map(terminals().map(t=>[t.address,requestOwner(t)]));
    for(const row of sample.rows) if(!same(before.get(row.terminal),after.get(row.terminal)))throw new Error("Request owner changed during observation.");
    if(!owns()||!lane.current(ticket))return {ok:false,error:"Request source changed."};
    const data=projectNativeRequests(sample,previous,after,onScreen,req=>words(req).kind==="permission"?REASONS.permission:words(req).kind==="plan"?REASONS.plan:REASONS.question);
    return {ok:true,data,contentKey:JSON.stringify(data)};
  }, ({content,status,authority}) => {
    if(!owns())return;
    const previous=inboxSnapshot(shared), data=lane.good?.data??previous;
    const next={engine:previous.engine,phase:lane.phase==="error"&&data.rows.length?"stale":lane.phase,revision:previous.revision+(authority||status?1:0),rows:data.rows,closed:data.closed};
    put(INBOX_REQUESTS,next);
    if(lane.phase!=="ready")return;
    // No new alert, count transition, or forget-on-failure. One alert per
    // exact row, only after verified attention. The old three-second delay
    // remains an alert de-duplication window, not an actionability delay.
    const now=Date.now(), left=next.rows.filter(a=>!a.hidden&&!a.unverified);
    for(const a of left) {
      if(!seenAt.has(a.id))seenAt.set(a.id,now);
      else if(!permissionActivity(a.approval,a.unverified,a.terminal.includes("/")) && now-seenAt.get(a.id)>=3000 && !alerted.has(a.id)){alerted.add(a.id);alert(a).catch(()=>{});}
    }
    for(const id of seenAt.keys())if(!next.rows.some(a=>a.id===id)){seenAt.delete(id);alerted.delete(id);}
  },{manual});
  // A successful equal poll still runs the delayed alert check, without
  // publishing a new revision or re-preparing any cards.
  const state=inboxSnapshot(shared);
  if(owns()&&lane.phase==="ready")for(const a of state.rows){
    if(a.hidden||a.unverified||permissionActivity(a.approval,a.unverified,a.terminal.includes("/"))||!seenAt.has(a.id)||Date.now()-seenAt.get(a.id)<3000||alerted.has(a.id))continue;
    alerted.add(a.id);alert(a).catch(()=>{});
  }
}

// No decision: Claude asks in its terminal.
async function release(id) {
  // The existing hand-back is an exclusive empty response (null expects a
  // new file). Write its informational receipt only after that claim wins.
  // A late receipt can explain the hand-back; it cannot decide anything.
  try{await writeTextFile(`${ASKS()}/ans/${id}.json`,"",null);}catch{return;}
  await writeTextFile(`${ASKS()}/end/${id}`,`${TERMINAL_END}\n`,null).catch(()=>{});
}

// A new ask nobody's chat shows: the sound and toast an agent needing you gets, unless Herdr
// already gave them (the agent shows as blocked). An open chat alerts by itself. It says why, as
// the Tasks row does.
async function alert(a) {
  const state=inboxSnapshot(shared);
  if(state.phase!=="ready"||!state.rows.some(r=>r.id===a.id&&r.requestHash===a.requestHash&&!r.unverified&&!r.hidden)||!ownerMatches(a,terminals().find(k=>k.address===a.terminal)))return;
  if (chatOf(a.terminal) || threadShown(a.terminal) || terminals().find((k) => k.address === a.terminal)?.status === "blocked") return;
  // An Assistant whose space's Notify is Off stays quiet.
  if (!notifies(terminals().find((k) => k.address === a.terminal), "need")) return;
  let req;try{req=JSON.parse(await readTextFile(`${ASKS()}/req/${a.id}.json`));}catch{return;}
  const latest=inboxSnapshot(shared),current=latest.rows.find(r=>r.id===a.id&&r.requestHash===a.requestHash);
  if(requestHash(req)!==a.requestHash||latest.phase!=="ready"||!current||current.hidden||current.unverified||permissionActivity(current.approval,current.unverified,current.terminal.includes("/")))return;
  const k=terminals().find(x=>x.address===a.terminal);
  if(!ownerMatches(a,k)||chatOf(a.terminal)||threadShown(a.terminal)||k?.status==="blocked"||!notifies(k,"need"))return;
  if (settings()?.sounds?.enabled !== false) playSound("blocked");
  toast({ title: `${whoOf(k)} · Needs you`, body: reqReason(req), level: "alert",
    action: { name: "tabs-tasks.inbox", args: {} } });
}

// ---- agents' alerts --------------------------------------------------------------------------

// `herdr-task alert "<title>" --body "<why>"` (as Shepherdr's `shepherdr alert`): the agent's own
// terminal gets the core label herdr.alert = { id, at, title, body, task?, about? }, which every
// Herdr client sees at once. Each new one: the blocked sound and a toast, a click on it goes to
// the agent (a task's chat in the Tasks panel). A task's agent, or an alert about a task
// (--task), always reaches the person; an Assistant's follows its space's Notify (notify.js).
// After a restart, only those from the last 15 seconds still show.
const ALERT = "herdr.alert";
const shownAlert = new Map(); // terminal -> the id of its alert last seen
let alertsFrom = 0;
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

function agentAlerts() {
  alertsFrom ||= Date.now() - 15000;
  for (const k of terminals()) {
    const raw = k.labels?.[ALERT];
    if (!raw) continue;
    let a = null;
    try { a = JSON.parse(raw); } catch {}
    if (!a?.id || shownAlert.get(k.address) === a.id) continue;
    shownAlert.set(k.address, a.id);
    if (!(Number(a.at) >= alertsFrom) || !(a.about || notifies(k, "need"))) continue;
    if (settings()?.sounds?.enabled !== false) playSound("blocked");
    toast({ title: clip(`${whoOf(k, a.task)} · ${String(a.title ?? "")}`, 60), body: clip(String(a.body ?? ""), 300), level: "alert",
      action: { name: `tabs-tasks.alert-${k.address.replace(/\//g, "~")}` } });
  }
}

// A click on an alert's toast (the tab bar's "alert-<terminal>" command; a mod command carries
// no args): a task's agent opens on its chat in the Tasks panel, anything else goes to the agent.
export function toAlert(args) {
  const terminal = args?.terminal;
  if (!terminal) return;
  const k = terminals().find((x) => x.address === terminal);
  if (k?.labels?.["herdr.task"] && hasNode(layout(), "tasks-thread")) {
    openWorkerView({ terminal, task: null, title: agentInfo(terminal)?.title ?? null });
    return;
  }
  toAgent(terminal);
}

// ---- reasons ------------------------------------------------------------------------------

// The reasons and their line (core/needs.js, shared with the web app), here as before.
export { LINE_MAX, REASONS, fit, reqReason, reportReason } from "./core/needs.js";

// Why an item needs the person, in at most LINE_MAX characters. req: an ask's request, when read.
export function reasonOf(item, req = null, reportLine = reportReason) {
  if (item.why) return item.why;
  if (item.kind === "ask") return req ? reqReason(req) : REASONS.question;
  if (item.kind === "blocked") {
    // A task worker: herdr-task's reason (its tool call, question, plan, or its report's kind).
    const t = (shared("inbox.tasks") ?? []).find((x) => x.kind === "asks" && x.live?.includes(item.terminal));
    if (t?.why) return t.why;
    const report = terminals().find((k) => k.address === item.terminal)?.report;
    const kind = report?.kind;
    return kind === "auth" ? REASONS.signedOut : kind === "permission" ? reportLine(report?.msg, item.terminal) ?? REASONS.permission : REASONS.question;
  }
  if (item.kind === "check") return fit(item.attention);
  // "Agent stopped" only when its process really ended; one alive and waiting (its own words
  // came as item.why above) waits for the person.
  if (item.kind === "stopped") return REASONS.stopped;
  if (item.kind === "waiting") return REASONS.reply;
  return null;
}

// Tasks and automations, here and on each machine that has tasks. One read at a time: a slow
// machine mustn't stack them every 20 s.
let reading = null;
function readTasks() {
  return reading ??= readTasksNow().finally(() => { reading = null; });
}

async function readTasksNow() {
  const r = await exec("sh", ["-c", SH + 'ls "$SHEP_TASKS/.remote" 2>/dev/null; true']).catch(() => null);
  const where = [null, ...(r?.stdout ?? "").split("\n").filter(Boolean)];
  const tasks = [], autos = [];
  for (const machine of where) {
    const on = machine ? ["--on", machine] : [];
    const list = await json(CLI(), [...on, "list", "--all", "--json"]);
    for (const g of Array.isArray(list) ? list : []) for (const x of g.tasks ?? []) {
      // Ready: herdr-task's own status, the same as Tasks' Ready group and Shepherdr's green
      // counts (not Merging, nor one whose agent asks: that agent is a "blocked" item).
      // "asks": its agent waits (a live blocked terminal, an item of its own): kept for its reason.
      // "provider": cut off by its model's provider, the tries used up (herdr-task tick).
      // A problem its agent is on (herdr-task's on_it(): Working, not Needs you) is no item.
      const kind = x.attention ? (x.needs === "attention" ? "check" : null) : x.state === "ready" ? (x.status === "ready" ? "merge" : x.status === "deferred" ? "deferred" : null)
        : x.needs === "stopped" || x.status === "stopped" ? "stopped" : x.needs === "reply" || x.needs === "provider" ? "waiting"
        : x.needs === "asks" ? "asks" : null;
      if (!kind) continue;
      const last = x.agents?.[x.agents.length - 1];
      tasks.push({ kind, machine, folder: g.folder, name: g.name, taskKey: x.key ?? null, ref: x.ref ?? `#${x.id}`, title: x.title, attention: x.attention ?? null, why: x.why ?? null,
        feature: x.feature ?? null, featureOwner: x.featureOwner ?? null, status: x.status, pr: x.pr ?? null, space: pre(machine, x.space), tab: pre(machine, x.tab), live: (x.live ?? []).map((a) => pre(machine, a.address)).filter(a=>a && (machine ? a.startsWith(machine+"/") && a.split("/").length===2 : !a.includes("/"))),
        merging: Boolean(x.merge_requested && x.live?.length), at: x.ready_at ?? last?.ended ?? last?.at ?? x.started ?? x.created ?? 0 });
    }
    const auto = await json(CLI(), [...on, "auto", "list", "--all", "--json"]);
    for (const a of Array.isArray(auto) ? auto : []) if (a?.last_error)
      autos.push({ machine, id: a.id, ref: a.ref ?? null, title: a.title, folder: a.folder, error: a.last_error, last_task: a.last_task ?? null });
  }
  put("inbox.tasks", tasks);
  put("inbox.autos", autos);
  await readRetries();
}

// Assistants (coordinators) here that their provider kept cutting off (herdr-task tick's
// .retries.json): an item each, and once a toast. Task workers' show on their tasks.
const told = new Set();
async function readRetries() {
  let rows = {};
  try { rows = JSON.parse(await readTextFile(`${(await dirsReady()).tasks}/.retries.json`) ?? "{}") ?? {}; } catch {}
  const over = Object.values(rows).filter((r) => r?.role === "coordinator" && r.over && r.reason && !r.stale
    && terminals().some((k) => k.address === r.address && k.state === "live"))
    .map((r) => ({ terminal: r.address, why: r.reason, cut: r.cut, at: r.at ?? 0 }));
  for (const r of over) if (!told.has(`${r.terminal}:${r.cut}`)) {
    told.add(`${r.terminal}:${r.cut}`);
    if (settings()?.sounds?.enabled !== false) playSound("blocked");
    toast({ title: `${whoOf(terminals().find((k) => k.address === r.terminal))} · ${r.why}`, body: "Write to it to carry on, or restart it.", level: "alert",
      action: { name: "tabs-tasks.inbox", args: {} } });
  }
  put("inbox.provider", over);
}

// Output the same as last time isn't parsed again (one entry per command: a few per machine).
// Not a file mtime check: herdr-task derives states (an agent gone quiet) without a file changing.
const parsed = new Map();
async function json(cmd, args) {
  const r = await exec(cmd, args).catch(() => null);
  if (!r || r.code !== 0) return null;
  const key = [cmd, ...args].join("\0"), last = parsed.get(key);
  if (last?.out === r.stdout) return last.value;
  let value = null;
  try { value = JSON.parse(r.stdout); } catch {}
  parsed.set(key, { out: r.stdout, value });
  return value;
}

// ---- the items ----------------------------------------------------------------------------

// Every item now, most urgent first: asks and waiting agents, then problems. These are Tasks'
// "Needs you" and the red counts; a task ready to merge isn't one (it's in Ready: ready()).
export function items() {
  const state = inboxSnapshot(shared), all = terminals();
  const by = new Map(all.map(t=>[t.address,t]));
  const asks = state.rows.filter(a=>a.owner&&(!requestOwner(by.get(a.terminal))||ownerMatches(a,by.get(a.terminal))));
  const quiet = a => permissionActivity(a.approval,state.phase!=="ready"||a.unverified||!ownerMatches(a,by.get(a.terminal)),a.terminal.includes("/"));
  const asking = new Set(asks.filter(a=>!a.hidden||quiet(a)).map(a=>a.terminal));
  const out = asks.filter(a=>!a.hidden && !quiet(a)).map(a=>({
    key:`ask:${a.id}`,kind:"ask",id:a.id,terminal:a.terminal,owner:a.owner,requestHash:a.requestHash,taskKey:a.owner.task,inboxRevision:state.revision,
    stale:state.phase!=="ready"||a.unverified||!ownerMatches(a,by.get(a.terminal)),why:state.phase!=="ready"||a.unverified||!ownerMatches(a,by.get(a.terminal))?"Request unavailable · refresh":a.reason,
    at:Number(a.id.split(".").at(-2))*1000||0
  }));
  forgetUnblocked(all);
  for (const k of all)
    if (k.state === "live" && k.status === "blocked" && !asking.has(k.address))
      out.push({ key: `blocked:${k.address}`, kind: "blocked", terminal: k.address, at: blockedSince(k.address) });
  const tasks = shared("inbox.tasks") ?? [];
  for (const x of tasks) if (x.kind !== "merge" && x.kind !== "deferred" && x.kind !== "asks") out.push({ key: `${x.kind}:${x.machine ?? ""}:${x.folder}:${x.ref}${x.taskKey ? ":" + x.taskKey : ""}`, ...x });
  for (const p of shared("inbox.provider") ?? []) if (!asking.has(p.terminal)) out.push({ key: `provider:${p.terminal}`, kind: "provider", ...p });
  for (const a of shared("inbox.autos") ?? []) out.push({ key: `auto:${a.machine ?? ""}:${a.id}`, kind: "auto", ...a, at: a.error?.at ?? 0 });
  return out;
}

export const count = () => items().length;

// Task-backed items use the canonical list's machine and recorded owner,
// never the terminal's selected tab or a same bare ID on another machine.
// Inbox rows are observations, not live native Feature session authority.
function taskItem(item) {
  if(item.folder && item.ref)return item;
  if(!item.terminal)return null;
  const found=(shared("inbox.tasks")??[]).filter(t=>t.live?.includes(item.terminal)&&(!item.owner||t.taskKey===item.owner.task));
  return found.length===1?found[0]:null;
}
function featureItem(item) {
  const task=taskItem(item);
  if(task?.feature||task?.featureOwner)return task;
  const k=item.terminal&&terminals().find(t=>t.address===item.terminal);
  const l=k?.labels??{};
  if(l["herdr.task"] && (l["herdr.feature"]||l["herdr.feature.binding"]))return {
    machine:addressMachine(k.address),space:l["herdr.feature.binding"]?null:l["herdr.task.space"],feature:l["herdr.feature"],
    // A native label without a canonical row isn't evidence of a verified owner.
    featureOwner:l["herdr.feature.binding"]?true:null
  };
  return null;
}
function featureTaskTab(task) {
  const space=taskOwner(spaces(),task.machine,task.space);
  if(!space||task.featureOwner||task.machine)return null;
  // Native linked per-tab badges require current owner/session/view proof;
  // a synchronous Inbox snapshot cannot supply that. Keep the aggregate
  // count and exact task drill-in instead of assigning it to a wrong tab.
  const found=terminals().filter(k=>runningFeatureAssistant(k,{id:task.feature,space:space.id})&&!k.labels?.["herdr.feature.start"]);
  if(found.length!==1)return null;
  const address=found[0].address;
  const pane=chatOf(address)??panes().find(p=>p.terminal===address)?.pane;
  const tab=panes().find(p=>p.pane===pane)?.tab;
  return space.tabs?.some(t=>t.id===tab)?tab:null;
}

// Keep space aggregate badges even when a Feature is paused/unverified and
// cannot own an individual tab badge. Counts do not authorize any action.
export function countInSpace(space, entries) {
  return entries.filter(item=>{
    const feature=featureItem(item);
    if(feature)return !!taskOwner([space],feature.machine,feature.space);
    const tab=tabOf(item);
    return !!tab&&space.tabs?.some(t=>t.id===tab);
  }).length;
}
export const needsInSpace=space=>countInSpace(space,items());
export const readyInSpace=space=>countInSpace(space,ready());

// The tab an item is in, for the red counts on tabs and spaces: its agent's (where its chat
// shows it, else its pane), or its task's. Task agents have no tab (herdr-task runs them with no
// pane, as hc children of the space's coordinator): theirs is their parent's, else their space's
// coordinator's (labels herdr.task.space, or a task's space).
export function tabOf(item, depth = 0) {
  const feature=featureItem(item);
  if(feature)return featureTaskTab(feature);
  const up = (address) => (address && depth < 3 ? tabOf({ terminal: address }, depth + 1) : null);
  if (!item.terminal) return item.tab ?? up(coordinatorOf(item.space)?.address);
  const pane = chatOf(item.terminal) ?? panes().find((p) => p.terminal === item.terminal)?.pane;
  const k = terminals().find((x) => x.address === item.terminal);
  const m = String(item.terminal).includes("/") ? item.terminal.split("/")[0] : null;
  const space = k?.labels?.["herdr.task.space"], parent = pre(m,k?.parent);
  return (pane && panes().find((p) => p.pane === pane)?.tab) || k?.labels?.["herdr.tab"]
    || up(parent&&addressMachine(parent)===m?parent:null) || up(space && coordinatorOf(m ? `${m}/${space}` : space)?.address) || null;
}

// A space's live coordinator ("vm/sp3": on that machine), or null.
function coordinatorOf(space) {
  if (!space) return null;
  const s = String(space), m = s.includes("/") ? s.split("/")[0] : null, id = m ? s.slice(m.length + 1) : s;
  return terminals().find((k) => k.state === "live" && !k.labels?.["herdr.feature"] && !k.labels?.["herdr.task"] &&
    (k.labels?.["herdr.role"] === "coordinator" || !k.labels?.["herdr.role"] && (k.template === "assistant" || k.template === "coordinator"))
    && (k.address.includes("/") ? k.address.split("/")[0] : null) === m
    && [k.labels?.["herdr.space"], k.labels?.["herdr.coordinator.space"]].includes(id)) ?? null;
}

// tab id -> how many items are in it.
export function countsByTab() {
  const m = new Map();
  for (const it of items()) { const tab = tabOf(it); if (tab) m.set(tab, (m.get(tab) ?? 0) + 1); }
  return m;
}

// Presentation-only: the original exact owner has at least one verified
// request and every such request is quiet operation activity.
export function operatingRequests(state=inboxSnapshot(shared), all=terminals()) {
  const by=new Map(all.map(t=>[t.address,t])), rows=new Map();
  if(state.phase!=="ready")return new Map();
  for(const a of state.rows){
    if(!rows.has(a.terminal))rows.set(a.terminal,[]);
    rows.get(a.terminal).push(a);
  }
  return new Map([...rows].filter(([address,asks])=>asks.every(a=>
    ownerMatches(a,by.get(address))&&permissionActivity(a.approval,a.unverified,address.includes("/")))).map(([address,asks])=>[address,asks[0].approval.text]));
}
export function operatingTabs() {
  const all=terminals(), active=operatingRequests(inboxSnapshot(shared),all), blocked=new Map();
  for(const k of all)if(k.state==="live"&&k.status==="blocked"){
    const tab=tabOf({terminal:k.address});
    if(tab)blocked.set(tab,(blocked.get(tab)??true)&&active.has(k.address));
  }
  return new Set([...blocked].filter(([,quiet])=>quiet).map(([tab])=>tab));
}

// The tasks in Tasks' Ready, for the green counts (beside the red ones), and per tab.
export const ready = () => (shared("inbox.tasks") ?? []).filter((x) => x.kind === "merge");
export const readyCount = () => ready().length;
export function readyByTab() {
  const m = new Map();
  for (const it of ready()) { const tab = tabOf(it); if (tab) m.set(tab, (m.get(tab) ?? 0) + 1); }
  return m;
}

// When an agent started waiting: the first time this window saw it so (its tab's last change
// when that is later is no better, so the first sight it is).
const since = new Map();
function blockedSince(address) {
  if (!since.has(address)) since.set(address, Date.now());
  return since.get(address);
}

// Those no longer waiting start over. One pass over one list: a terminals() per waiting agent,
// per waiting agent, took the status bar past Herdr's render time (SHEP-15).
function forgetUnblocked(all) {
  const blocked = new Set(all.filter((k) => k.status === "blocked").map((k) => k.address));
  for (const a of since.keys()) if (!blocked.has(a)) since.delete(a);
}

// ---- going there --------------------------------------------------------------------------

// Shows what needs the person: the Tasks panel on its Active tab (shared "tasks.show").
export function showInbox() {
  setShared("tasks.show", { tab: "active", at: Date.now() });
  run("layout.select", { stack: "panel-body", child: "tasks" });
  run("layout.show", { id: "panel" });
}

// To an agent: its chat if one shows it, else its pane, else Herdr finds it.
export function toAgent(address) {
  if (terminals().find(k => k.address === address)?.labels?.['herdr.task'] && hasNode(layout(), "tasks-thread")) {
    return openWorkerView({ terminal: address }, { mode: 'chat' });
  }
  const chat = chatOf(address);
  if (chat) { selectTabOf(chat); run("pane.focus", { pane: chat }); return; }
  // A task worker's thread, open beside its coordinator's chat (mods/chat).
  const thread = Object.entries(shared("chat.threads") ?? {}).find(([p, v]) => v?.terminal === address && panes().some((x) => x.pane === p))?.[0];
  if (thread) { selectTabOf(thread); run("pane.focus", { pane: thread }); return; }
  const p = panes().find((x) => x.terminal === address);
  if (p) { selectTab(p.tab); run("pane.focus", { pane: p.pane }); return; }
  // No pane (a task worker runs without one): peek at its terminal over the tab.
  peekTerminal(address);
}

// A terminal with no pane (a task worker or reviewer, which has no tab by design): its raw
// screen in the Tasks panel's task view, Terminal side (mods/chat/panel.js openTaskThread(),
// then requestWorkerTerminal()). A layout without that view gets Herdr's own peek.
const hasNode = (n, id) => Boolean(n && typeof n === "object") && (n.id === id || (n.children ?? []).some((c) => hasNode(c, id)));
export function peekTerminal(terminal, task = null, title = null) {
  if (!hasNode(layout(), "tasks-thread") || !terminals().find(k => k.address === terminal)?.labels?.["herdr.task"]) { run("terminal.peek", { terminal }); return; }
  openWorkerView({ terminal, task, title: title ?? agentInfo(terminal)?.title ?? null }, { mode: 'terminal' });
}

function selectTab(tab) {
  const s = spaces().find((x) => x.tabs.some((t) => t.id === tab));
  if (s && !s.active) run("space.select", { id: s.id });
  run("tab.select", { id: tab });
}
const selectTabOf = (pane) => { const p = panes().find((x) => x.pane === pane); if (p) selectTab(p.tab); };

// The agents an item is about, for its name and status.
export const agentInfo = (address) => agents().find((a) => a.address === address) ?? null;
export const terminalInfo = (address) => terminals().find((k) => k.address === address) ?? null;
