import { checkedWorktree } from './worktree.ts';
import { withOwnerAdmission, admissionCall, roleAdmissionScope } from "../core/managed-admission.js";
import { featureChat } from "../web/shared/feature-route.ts";
import { requireWebFeatures } from "./web-features.ts";
// What a web page may do, each the same way the window does it (the shared core, hc and herdr-task): send the
// person's words to an agent, stop it, mark an Assistant read, accept a Ready task, read a task's evidence.
// Anything else is refused. Inputs are checked here; commands run with argument lists, never a shell line.
import type { Hub } from "./hub.ts";
import { dirname, join } from "node:path";
import { appHome, writable } from "./paths.ts";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { sendBody, steerNow, messageBody, refusal, reactionLine, mentionedIn, taskTag } from "../core/send.js";
import { kindOf } from "../core/chat-reader.js";
import { remoteChatIo, remoteConnection, remoteTerminal, reopenRemote, expectedStamp, foregroundKind, sameSession, remoteFailure, REMOTE_UNREADY } from "../core/remote-session.js";
import { discardableTurn, FIND, LOG, records } from "../core/chat-log.js";
import { WORDS } from "../core/chat-view.js";
import * as AGa from "../core/agents.js";
import { answerCodex, codexModalRequest } from "./codex-ask.ts";
const { sessionOf, forkArgv, liveTaskAgent, FORK_LIVE } = AGa as any;
import * as SP from "../core/spaces.js";
const { READ, withMove, withSection, withoutSection, withSectionName, withIcon, withMachineLook, withOrder, withMachineOrder, DELETED, deletedSection, withRestoredSection } = SP as any;
import { sameFeatureBinding } from "../core/task-owner.js";
import type { Compat } from "./compat.ts";
import { worktreeAct } from "./worktrees.ts";
import { layoutScript } from "./layout-scripts.ts";
import { noteFailed, noteWithdrawn, once, onceFeature, wasWithdrawn } from "./send-once.ts";
import { readAgentCatalog, resolveAgentCatalog, catalogCommand, readAgentProfiles, resolveAgentProfile } from "./agent-catalog.ts";
import { execTemplate, homeOf } from "./spaces.ts";
import { pathOf } from "../core/newspace.js";
import * as MA from "../core/machine-add.js";
import { exec } from "./model.ts";
import { closeSaved, renameSaved, orderSaved, withoutSpace, splitId } from "./saved-spaces.ts";

// The window's own space log (lib/spacelog.js): a space the service closed or renamed with no window is traced there too
export function logSpace(action: string, id: string, name: string | null, extra: Record<string, unknown> = {}) {
  try {
    // where at each call, and never the real one under test (SHEP-131: a test once logged its fake spaces there)
    const file = writable(join(appHome(), "data", "backups", "space-log.jsonl"));
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), machine: splitId(id).machine, space: id, name, action, ...extra, by: "web, no window (service/saved-spaces.ts)" }) + "\n");
  } catch {}
}
const attachDir = () => join(appHome(), "data", "chat-attach");
/** files in one message at most (the page says so before it sends: web/plugins/chat/client.tsx) */
export const MAX_FILES = 50;
const ADDR = /^([\w.-]+\/)?t[0-9a-z]+$/;
const REF = /^[A-Z][A-Z0-9]*-\d+$/;
const MACHINE = /^[\w.-]+$/;

/** One page's message to its agent, its files' paths after its words. -> { ok, at } once it is in the agent's terminal
 *  (Claude Code's box clear: core/send.js settleBox), or { waiting } held for the agent's turn; else it throws. */
async function sendNow(hub: Hub, b: any, compat: Compat, again = false, guarded?: {address:string;io:ReturnType<typeof chatIo>}) {
  const a = addr(b.addr);
  const text = str(b.text ?? "").trim();
  if (!text && !(Array.isArray(b.attachments) && b.attachments.length)) throw new Error("nothing to send");
  const t = hub.terminals.get(a);
  if (!t || t.state !== "live") throw new Error("That agent isn't running.");
  const io = guarded?.io ?? chatIo(hub,a,t,compat.reader?.(a));
  if(io.verify)await io.verify();
  // files sent with it: their paths after the words, as the window's chat sends them (copied first to another machine)
  const sent: string[] = Array.isArray(b.attachments) ? b.attachments : [];
  // never some of them quietly
  if (sent.length > MAX_FILES) throw new Error(`At most ${MAX_FILES} files in one message.`);
  for (const p of sent) if (typeof p !== "string" || !p.startsWith(attachDir() + "/") || p.includes("/../")) throw new Error("That file isn't one sent from here.");
  // all at once
  const files = await Promise.all(sent.map(async (p) => {
    if (!a.includes("/")) return p;
    const put = await hc(["put", a, p, "--json"]);
    let landed: string | null = null;
    try { landed = JSON.parse(put.stdout || "{}").path ?? null; } catch {}
    if (put.code !== 0 || !landed) throw new Error("A file didn't reach that machine.");
    return landed;
  }));
  const body = [messageBody({ text, quote: typeof b.quote === "string" ? b.quote.slice(0, 2000) : null, tags: typeof b.tags === "string" ? b.tags : "" }), ...files].filter(Boolean).join("\n\n");
  // held on purpose (Ctrl+Enter, a long press): it goes once the agent stops working
  const st = (hub.terminals.get(a) as any)?.status?.state;
  if (b.hold && (st === "working" || st === "blocked")) {
    const cid = typeof b.cid === "string" ? b.cid.slice(0, 80) : undefined;
    // once it goes: the chat knows it again by its words (its id and files), so the page sees it went in
    const note = () => { if (cid) compat.noteSend?.(a, { cid, text, files: sent, at: Date.now() }); };
    held.push({ addr: a, kind: kindOf(t) ?? "", body, hub, cid, note, io });
    drain();
    return { ok: true, waiting: true, waitsFor: "turn" };
  }
  // when it began to go in, by this clock: the page knows it again in the chat by it (web/src/outbox.ts sameAs)
  const at = Date.now();
  // what it was, so the chat knows it again while it waits in the CLI's queue
  if (typeof b.cid === "string") compat.noteSend?.(guarded?b.chat:a, { cid: b.cid.slice(0, 80), text, files: sent, at });
  const r: any = await sendBody(io, a, kindOf(t) ?? "", body, again);
  // (stuck: it stayed in Claude Code's box; sent again with this id it gets only its Enter: send-once.ts)
  if (r.code !== 0) throw Object.assign(new Error(refusal(r).message), { stuck: !!r.stuck });
  return { ok: true, at };
}

// Messages held until their agent is free, sent in order, each once.
const held: { addr: string; kind: string; body: string; hub: Hub; cid?: string; now?: boolean; note?: () => void; io: ReturnType<typeof chatIo> }[] = [];
let draining: ReturnType<typeof setInterval> | null = null, busy = false;
function drain() {
  draining ??= setInterval(async () => {
    // one pass at a time: a slow send never overlaps the next tick
    if (busy) return;
    busy = true;
    try {
      for (const m of [...held]) {
        const st = (m.hub.terminals.get(m.addr) as any)?.status?.state;
        const alive = m.hub.terminals.get(m.addr)?.state === "live";
        if(m.io.verify)try{await m.io.verify();}catch{held.splice(held.indexOf(m),1);if(m.cid)noteFailed(m.addr,m.cid,REMOTE_UNREADY);continue;}
        if (alive && !m.now && (st === "working" || st === "blocked")) continue;
        const i = held.indexOf(m);
        if (i < 0) continue;
        held.splice(i, 1);
        // one that can't go now is told to its page (Chat.failed: Not sent, with Retry), never dropped quietly
        if (alive) m.note?.();
        const r: any = alive
          ? await sendBody(m.io, m.addr, m.kind, m.body).catch((e: Error) => ({ code: 1, stderr: e.message }))
          : { code: 1, stderr: "That agent isn't running." };
        if (r.code !== 0 && m.cid) noteFailed(m.addr, m.cid, refusal(r).message, !!r.stuck);
      }
    } finally {
      busy = false;
    }
    if (!held.length && draining) { clearInterval(draining); draining = null; }
  }, 1000);
}

// An Assistant whose CLI showed a screen of its own (trust this folder) before hc could hand it its first message: the
// template's words and the task go once it is idle past that screen, as the window's chat does (mods/chat follow()).
function firstWhenIdle(hub: Hub, addr: string, pending: {text:string,at:number,epoch:number}, onDeferred: (message:string)=>void, stillPending:()=>boolean, clear:()=>Promise<void>) {
  const {text,epoch,at:born}=pending;
  const until = Date.now() + 15 * 60_000;
  const timer = setInterval(async () => {
    const t: any = hub.terminals.get(addr);
    if (!t || t.state !== "live" || (t.turn ?? 0) > 0 || Date.now() > until || !stillPending()) return clearInterval(timer);
    if (t.status?.state !== "idle") return;
    clearInterval(timer);
    if(!addr.includes("/"))try{
      await withOwnerAdmission({hc,invoke:(argv,on)=>exec(hub,argv,on,35)},{kind:"web-first",scope:`terminal:${addr}:${t.created_ms}`,terminal:addr,created:t.created_ms,lane:"first-send",born,epoch},async permit=>{
        const latest:any=hub.terminals.get(addr);
        if(!latest||latest.state!=="live"||latest.turn>0||latest.created_ms!==t.created_ms||latest.pid!==t.pid||latest.status?.state!=="idle")throw new Error("The Assistant changed. Send the message deliberately.");
        if(!stillPending())throw new Error("The pending first message changed.");
        await permit.effect(()=>hub.send(addr,text));
        await clear();
      });
    }catch(e){onDeferred(String(e instanceof Error?e.message:e));}
  }, 2000);
}

async function run(cmd: string[]) {
  // a program that isn't there (herdr-app on a web-only install) fails as any other: its code, not a throw
  let p: ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>;
  // the window's herdr-app: SHEPHERDR_HERDR_APP in tests (as SHEPHERDR_HC for hc)
  if (cmd[0] === "herdr-app" && process.env.SHEPHERDR_HERDR_APP) cmd = [process.env.SHEPHERDR_HERDR_APP, ...cmd.slice(1)];
  if (cmd[0] === "herdr-task" && process.env.SHEPHERDR_HERDR_TASK) cmd = [process.env.SHEPHERDR_HERDR_TASK, ...cmd.slice(1)];
  try { p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore" }); }
  catch (e) { return { code: 127, stdout: "", stderr: String(e) }; }
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, stdout, stderr };
}

export const hc = (args: string[]) => run([process.env.SHEPHERDR_HC || "hc", ...args]);

/** Settings › Machines › Find machines (#967): what it would try (go false: contacts nothing), or one run now, as
 *  herdr-task machines find gives it on this machine; its refusals (add-on off, ran recently) come back as error */
export async function findMachines(go: boolean) {
  const r = await run(["herdr-task", "machines", "find", "--json", ...(go ? ["--go"] : [])]);
  try { return JSON.parse(r.stdout.trim().split("\n").pop() || ""); }
  catch { return { hosts: [], last: null, wait_ms: 0, error: r.stderr.trim().split("\n").pop() || "Find machines failed." }; }
}

// hc for core/send.js, its sends as the person's (Hub.send: no <hc from=…> tag on another machine)
const asPerson = (hub: Hub) => (args: string[]) => args[0] === "send" ? hub.send(args[1], args[2]) : hc(args);
// Stage 4 owns remote Feature web lifecycle. A native owner row is not a
// generic web agent destination (even if serving from its owner machine).
const nativeFeatureWeb = (t:any,a:string) => !!t?.labels?.['herdr.feature.start'] || !!t?.labels?.['herdr.feature.binding'] || a.includes('/') && t?.labels?.['herdr.role']==='feature';
function chatIo(hub:Hub,a:string,t:any,reader?:any){
  const base={hc:asPerson(hub),send:(addr:string,text:string,condition:"idle"|"working")=>hub.send(addr,text,condition),sleep:(ms:number)=>Bun.sleep(ms),status:()=>hub.terminals.get(a)?.status?.state??null};
  if(nativeFeatureWeb(t,a))return {...base,verify:async()=>{throw new Error(REMOTE_UNREADY);},hc:async()=>remoteFailure()};
  if(!a.includes('/'))return remoteChatIo(base,a,kindOf(t));
  // Use the same live service connection for the link/terminal check and send.
  // The rest of the service may reconnect; an in-flight message may not.
  const epoch=hub.connectionEpoch;
  const checked=async(args:string[])=>{
    if(!hub.connected||epoch!==hub.connectionEpoch)return {code:1,stdout:'',stderr:REMOTE_UNREADY};
    try{
      const result=args[0]==='machine'?await hub.call('machine.list'):args[0]==='get'?await hub.call('terminal.get',{terminal:args[1]}):null;
      if(epoch!==hub.connectionEpoch)return {code:1,stdout:'',stderr:REMOTE_UNREADY};
      return result?{code:0,stdout:JSON.stringify(result),stderr:''}:base.hc(args);
    }catch{return {code:1,stdout:'',stderr:REMOTE_UNREADY};}
  };
  const expectedPid=reader?.pid,expectedPath=reader?.path,kind=reader?.kind??kindOf(t);
  const checkSession=async (current:any)=>{
    if(nativeFeatureWeb(current,a))return false;
    if(expectedPid&&current.foreground?.pid!==expectedPid)return false;
    if(!expectedPath||!kind||!sessionOf(kind,expectedPath))return true;
    const found=await exec(hub,['sh','-c',FIND,'chat',kind,String(current.foreground.pid)],a.split('/')[0]);
    return found.code===0&&sameSession(kind,expectedPath,found.stdout.trim().split('\n').pop());
  };
  const io=remoteChatIo({...base,hc:checked,checkSession,send:(addr:string,text:string,condition:"idle"|"working")=>epoch===hub.connectionEpoch?hub.send(addr,text,condition):Promise.resolve({code:1,stdout:'',stderr:REMOTE_UNREADY})},a,kind,expectedStamp(t));
  return io;
}

/** The machines added (hc machine ls), as Add machine marks them: not the temporary ones. */
async function addedMachines() {
  const r = await hc(["machine", "ls", "--json"]).catch(() => null);
  try { return r?.code === 0 ? (JSON.parse(r.stdout).machines ?? []).filter((m: any) => !m.temporary) : []; } catch { return []; }
}
async function scopedTaskCall(hub: Hub, compat: Compat, args: string[], folder: string, machine: string | null, ref: string, expected: any, expectedKey?:string) {
  const t = compat.taskByScope?.(machine, folder, ref);
  if (!t) throw new Error("The exact task list is unavailable or ambiguous.");
  if (t.actionError) throw new Error(t.actionError);
  if (!t.featureOwner && !expected) {
    if (!t.key || expectedKey && expectedKey !== t.key) throw new Error("The exact task list changed. Refresh before trying again.");
    const scoped = [...args, "--task-key", t.key, "--folder", folder, "--json"];
    // Never send a folder-only mutation to another list. Old owner helpers
    // refuse the exact-key command; there is no unscoped fallback.
    if (machine) return exec(hub, ["sh","-c",'exec "$HOME/.local/bin/herdr-task" "$@"',"task",...scoped],machine,120);
    return run(["herdr-task",...scoped]);
  }
  if (!t.featureOwner || !expected || !sameFeatureBinding(t.featureOwner,expected)||expectedKey!==t.key)
    throw new Error("Use the verified Feature task route. The task owner could not be confirmed.");
  const scope = ["--feature-owner", JSON.stringify(t.featureOwner), "--task-key", t.key, ...(["start","resume","switch","fix","accept"].includes(args[0])?["--admission-protocol","1"]:[])];
  if (machine) {
    await requireWebFeatures(compat.features).verifyTask(machine,t.featureOwner);
    const link = await remoteConnection(hc, `${machine}/task`);
    if (link.id !== t.featureOwner.owner) throw new Error("The Feature task belongs to another owner core.");
    if(["start","resume","switch","fix","accept"].includes(args[0])){
      const state=await admissionCall((argv,on)=>exec(hub,argv,on,35),machine,link.id,{op:"status"});
      if(!Number.isInteger(state.epoch)||state.hold)throw new Error("Managed starts are held or unavailable on this owner.");
      scope.push("--admission-owner",link.id,"--admission-epoch",String(state.epoch));
    }
    // The target helper verifies the owner and exact task under its own
    // list lock. Old helpers refuse the scoped flags; no unscoped fallback.
    return exec(hub, ["sh","-c",'exec "$HOME/.local/bin/herdr-task" "$@"',"feature-task",
      ...args,...scope,"--folder",folder,"--json"],machine,120);
  }
  return run(["herdr-task",...args,...scope,"--folder",folder,"--json"]);
}

function str(v: unknown, max = 100_000) {
  if (typeof v !== "string" || v.length > max) throw new Error("bad input");
  return v;
}
function addr(v: unknown) {
  const a = str(v, 80);
  if (!ADDR.test(a)) throw new Error("bad terminal");
  return a;
}
function taskOf(b: any) {
  const ref = str(b.ref, 40), folder = str(b.folder, 4096), machine = b.machine == null ? null : str(b.machine, 80);
  if (!REF.test(ref) || !folder.startsWith("/") || (machine && !MACHINE.test(machine))) throw new Error("bad task");
  return { ref, folder, machine };
}

type Known = { kind: string; name: string; installed: boolean; run?: string[]; flat?: import("../web/shared/agent-catalog.ts").AgentProfile };
/** The agents a machine has, as the window's knownAgents() gives its + menu and Switch agent: the installed ones with
 *  their command, then the first two that aren't. Only the window can ask Herdr: it keeps them in its shared
 *  "machines.stats" (lib/machines.js). Without the window, Claude Code and Codex, looked for on that machine. */
async function knownAgents(hub: Hub, compat: Compat, machine: string | null): Promise<Known[]> {
  const s = (compat.shared?.value("machines.stats") as any)?.[machine ?? ""];
  if (Array.isArray(s?.agents) && s.agents.some((a: any) => Array.isArray(a.run)))
    return [...s.agents.map((a: any) => ({ kind: a.key, name: a.name, installed: true, run: a.run })),
      ...(Array.isArray(s.others) ? s.others.map((a: any) => ({ kind: a.key, name: a.name, installed: false })) : [])];
  const AGENTS: Record<string, { name: string; run: string[] }> = { claude: { name: "Claude Code", run: ["claude"] }, codex: { name: "Codex", run: ["codex"] } };
  const r = await exec(hub, ["sh", "-c", 'for c in "$@"; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done', "agents", ...Object.keys(AGENTS)], machine).catch(() => null);
  const have = new Set((r?.stdout ?? "").split("\n").filter(Boolean));
  return Object.entries(AGENTS).map(([kind, a]) => ({ kind, name: a.name, installed: have.has(kind), run: a.run }));
}

/** The dedicated read-only web Refresh route and the legacy compatibility
 * action share the same exact existing Chat lane. No action retry,
 * restoration, send or lifecycle method is reachable here. */
export async function refreshChatRead(hub:Hub,compat:Compat,key:string,historyKey?:string) {
  if (featureChat(key)) {
    const f=requireWebFeatures(compat.features),addr=f.addr(key);
    if (!addr || !compat.refreshChat) throw new Error(REMOTE_UNREADY);
    await f.verify(key,compat.reader?.(addr));
    if(f.addr(key)!==addr)throw new Error("Conversation changed. Try again.");
    await compat.refreshChat(addr,historyKey);
    await f.verify(key,compat.reader?.(addr));
    if(f.addr(key)!==addr)throw new Error("Conversation changed. Try again.");
    return {ok:true};
  }
  const addr=compat.addrOf(key);
  if(!addr || nativeFeatureWeb(hub.terminals.get(addr),addr))throw new Error("Conversation is unavailable.");
  if(!compat.refreshChat)throw new Error("Refresh is unavailable. Try again.");
  await compat.refreshChat(addr,historyKey);
  if(compat.addrOf(key)!==addr)throw new Error("Conversation changed. Try again.");
  return {ok:true};
}

export async function act(hub: Hub, b: any, compat: Compat): Promise<unknown> {
  // A retained task row cannot silently dispatch against a replacement.
  // This is an independent read fence; the existing owner-side evidence
  // and task command checks still decide whether the operation is allowed.
  if (compat.verifyTaskRead && ['close','delete','archive','reopen','task-resume','schedule','evidence','accept','later'].includes(b?.type)) {
    const id = typeof b.task === 'string' ? b.task : typeof b.chat === 'string' && /\/(worker|Agent)$/.test(b.chat) ? b.chat.replace(/\/(worker|Agent)$/,'') : null;
    if (id) {
      const row = compat.taskRow(id);
      if (row?.folderCollision) throw new Error("Multiple task lists use this folder. Task actions are unavailable.");
      if (!row || b.readRevision !== undefined && b.readRevision !== row.readRevision || !await compat.verifyTaskRead(row) ||
          compat.taskRow(id)?.readRevision !== row.readRevision) throw new Error("Task data changed or is stale. Refresh before trying again.");
    }
  }
  // 2.1's screen names a chat by its key (compat.ts): its terminal here.
  const chat = (key: unknown) => {
    const a = typeof key === "string" ? compat.addrOf(key) : null;
    if (!a) throw new Error("That chat isn't here any more.");
    if(nativeFeatureWeb(hub.terminals.get(a),a)&&!['earlier','chat-refresh','send','react','remote-reopen','model-menu','restart','restart-info','rewind'].includes(b.type))throw new Error(REMOTE_UNREADY);
    return a;
  };
  if (b?.type==="chat-refresh" && typeof b.chat==="string") return refreshChatRead(hub,compat,b.chat,typeof b.historyKey==="string"?b.historyKey:undefined);
  if(typeof b?.type==='string'&&b.type.startsWith('feature-'))return requireWebFeatures(compat.features).action(b);
  if(featureChat(b?.chat)) {
    const f=requireWebFeatures(compat.features), key=b.chat;
    if(b.type==='remote-reopen')return f.action({type:'feature-reopen',key});
    if(b.type==='send') {
      const a=f.addr(key), reader=a&&compat.reader?.(a);
      if(!a||!reader||b.hold)throw new Error('Open the verified Feature Chat before sending. Held sends are unavailable for linked Features.');
      if(typeof b.cid!=='string'||!b.cid||b.cid.length>80)throw new Error('Use the original Feature message request identity.');
      if(Array.isArray(b.attachments)&&b.attachments.length)throw new Error('Linked Feature attachments are unavailable until owner-scoped transfer is verified.');
      const send=async(claim:()=>void)=>{
        const guarded=await f.delivery(key,hub,reader,b.remoteHistory,claim);
        if(guarded.address!==a)throw new Error(REMOTE_UNREADY);
        const quote=typeof b.reply==='string'?reader.conv?.items?.find((x:any)=>x.id===b.reply)?.text:null;
        if(b.reply&&!quote)throw new Error('The quoted reply changed.');
        const tags=mentionedIn(String(b.text??''),compat.tasksFor(key)).map((x:any)=>taskTag(x,x.ref)).join('');
        return sendNow(hub,{...b,addr:a,quote,tags},compat,false,guarded);
      };
      return onceFeature(`${key}:${b.cid}`,send);
    }
    if(b.type==='earlier'){
      const a=f.addr(key);if(!a)throw new Error(REMOTE_UNREADY);
      await f.verify(key,compat.reader?.(a));
      await (compat as any).earlier?.(a);
      await f.verify(key,compat.reader?.(a));return {ok:true};
    }
    throw new Error('This action is unavailable for linked Features. Use the verified Feature view or its own terminal.');
  }
  const workerId=typeof b?.chat==='string'&&b.chat.endsWith('/worker')?b.chat.slice(0,-7):null;
  if(workerId&&compat.taskOf(workerId)?.featureOwner&&['send','react','answer','rewind','discard-latest','fork','keys','text','stop','steer','stop-job','restart','restart-info','model-menu','tab-switch','remote-reopen','call'].includes(b.type))throw new Error('Use the exact Feature worker terminal. Chat actions are unavailable here.');
  if (b?.type === 'permission-state') {
    if (!compat.asks?.observe) return {state:'unknown'};
    return compat.asks.observe(str(b.question,200),str(b.hash,64));
  }
  if (b?.type === 'permission-info') {
    if (!compat.asks?.information || !['advice','review','cancel-advice'].includes(b.command)) throw new Error('Choose Advice or Delegate decision on a permission card.');
    const id = str(b.question,200), hash = str(b.hash,64);
    if (b.command==='cancel-advice' && (typeof b.attempt!=='string' || !/^[a-f0-9]{32}$/.test(b.attempt))) throw new Error('Refresh the advice attempt before cancelling.');
    const run = () => compat.asks!.information!(id,hash,b.command,argv=>exec(hub,argv,null,20),b.command==='cancel-advice'?b.attempt:undefined);
    // Cancellation must not wait for (or share the lock of) the in-flight advice call.
    if (b.command==='cancel-advice') await run();
    else if (compat.asks.permissionOperation) await compat.asks.permissionOperation(id,hash,b.command,run); else await run();
    return {ok:true};
  }
  if (b?.type === "answer" && typeof b.question === "string" && b.question.startsWith("scr-")) {
    // a CLI's start screen (service/watch.ts): a tap presses that choice, only on the screen the card was drawn from;
    // "Answer in terminal" just shows the terminal
    if (b.terminal === true) return { ok: true };
    const why = await (compat as any).watch?.press(str(b.question, 300), typeof b.choice === "number" ? b.choice : -1);
    return why ? { ok: false, error: why } : { ok: true };
  }
  if(b?.type==='answer'&&typeof b.question==='string'&&b.question.startsWith('ca:')) {
    const registry=compat.codexQuestions;
    const a=chat(b.chat), row=registry?.snapshot().rows.find(r=>r.id===b.question);
    if(!registry||!row||(row.address!==a&&row.owner!==a))throw new Error('This question does not belong to the current conversation.');
    if(b.terminal===true||b.talk===true)return {ok:true};
    if(b.dismiss===true){registry.dismiss(row.id,b.revision);return {ok:true};}
    await registry.answerChoice(row.id,b,b.revision);
    return {ok:true};
  }
  if (b?.type === "answer" && typeof b.question === "string" && b.question.startsWith("cq:")) {
    // Codex's own questions (compat.ts codexQuestion): answered on its screen, as a person would
    const a = chat(b.chat);
    const reader=compat.reader?.(a), terminal=hub.terminals.get(a);
    const item=(reader?.conv?.items??[]).find((x:any)=>x.kind==="ask"&&x.id===b.question.slice(3));
    if(!item?.questions?.length||item.closed)throw new Error("That question was answered already.");
    const request=codexModalRequest(a,reader,terminal,item);
    if(!request||b.revision!==request.revision)throw new Error("That question changed. Refresh before answering.");
    const current=()=>{
      if(compat.addrOf(b.chat)!==a)return false;
      const liveReader=compat.reader?.(a), liveItem=(liveReader?.conv?.items??[]).find((x:any)=>x.kind==="ask"&&x.id===item.id);
      return codexModalRequest(a,liveReader,hub.terminals.get(a),liveItem)?.revision===request.revision;
    };
    const io=chatIo(hub,a,terminal,reader);
    const why=await answerCodex(io.hc,a,item.questions,b,request,current);
    if (why) throw new Error(why);
    return { ok: true };
  }
  if (b?.type === "answer" && typeof b.question === "string") {
    // a hook ask's card (its id is the request's): answered as the window's card answers it
    if (!compat.asks) throw new Error("No questions here.");
    const id = str(b.question,200), hash = typeof b.hash === "string" ? str(b.hash,64) : undefined;
    const ask=compat.asks.open?.get(id);
    const human=ask?.words?.kind==="questions";
    if(human){
      const a=typeof b.chat==="string"?compat.addrOf(b.chat):null;
      if(typeof compat.canAnswerQuestion==="function"?!compat.canAnswerQuestion(b.chat,ask.terminal):a!==ask.terminal)throw new Error("This question does not belong to the current conversation.");
      if(typeof b.revision!=="string"||b.revision.length>256)throw new Error("Refresh the question card before answering.");
      if(b.choices!==undefined&&(!Array.isArray(b.choices)||b.choices.some((x:unknown)=>!Number.isInteger(x)))||
         b.answers!==undefined&&(!Array.isArray(b.answers)||b.answers.length>32||b.answers.some((x:unknown)=>typeof x!=="string"||x.length>4000)))
        throw new Error("Invalid question answer.");
    }
    const run = () => (compat.asks as any).answer(id, { hash, ...(human?{revision:b.revision}:{}), choice: typeof b.choice === "number" ? b.choice : undefined,
      choices: Array.isArray(b.choices) ? b.choices.filter((n: unknown) => typeof n === "number") : undefined,
      note: typeof b.note === "string" ? b.note.slice(0, 4000) : undefined, other: typeof b.other === "string" ? b.other.slice(0, 4000) : undefined,
      answers: Array.isArray(b.answers) ? b.answers.slice(0, 20).map((x: unknown) => String(x ?? "").slice(0, 4000)) : undefined,
      terminal: b.terminal === true, talk: b.talk === true, dismiss: b.dismiss === true });
    if (hash && compat.asks.permissionOperation) await compat.asks.permissionOperation(id,hash,'deny',run); else await run();
    return { ok: true };
  }
  if (b?.type === "react" && typeof b.chat === "string" && typeof b.message === "string" && typeof b.emoji === "string" && b.emoji.length <= 16) {
    // a reaction toggles, as the window's: added unless it is yours already; the agent reads the core's reaction line
    const a = chat(b.chat), r = compat.reader?.(a);
    const item = r?.conv?.items?.find((x: any) => x.id === b.message);
    if (!item?.text) throw new Error("That message isn't in the chat any more.");
    const mine = (r.conv.reactions.get(b.message) ?? []).some((x: any) => x.by === "you" && x.emoji === b.emoji);
    if ((hub.terminals.get(a) as any)?.status?.state === "blocked") throw new Error("It's asking you something: answer that first.");
    const res = await chatIo(hub,a,hub.terminals.get(a),r).hc(["send",a,reactionLine(b.emoji,item.text,!mine)]);
    if (res.code !== 0) throw new Error(refusal(res).message);
    return { ok: true };
  }
  // the person's shared choices (pins, the sidebar, icons): in the service's document, in the window's own format
  const sh = compat.shared;
  if (b?.type === "pin" && typeof b.chat === "string" && b.chat.endsWith("/worker") && sh) {
    const t = compat.taskOf(b.chat.slice(0, -7));
    if (!t) throw new Error("That task isn't here any more.");
    const now = new Set<string>(Array.isArray(sh.value("tasks.pinned")) ? sh.value("tasks.pinned") : []);
    if (b.on) now.add(t.pin); else now.delete(t.pin);
    await sh.set("tasks.pinned", [...now]);
    return { ok: true };
  }
  const bar = () => sh!.value("spaces-chat") ?? {};
  const sec = (id: unknown) => (typeof id === "string" && id.startsWith("s:") ? id.slice(2) : null);
  if (b?.type === "move" && typeof b.id === "string" && typeof b.to === "string" && sh) {
    const to = b.to === "pinned" ? "pinned" : sec(b.to);
    await sh.set("spaces-chat", withMove(bar(), b.id, to, typeof b.before === "string" ? b.before : null));
    return { ok: true };
  }
  if (b?.type === "order" && sh && typeof b.under === "string" && Array.isArray(b.ids)) {
    // a dragged sidebar list, kept where the window keeps it: Pinned's and each section's spaces, and the sections'
    // order, in the shared sidebar data; a machine's own spaces in the window's order (space.move)
    const ids = b.ids.filter((x: unknown) => typeof x === "string").slice(0, 500) as string[];
    const d = structuredClone(bar());
    d.sections ??= []; d.pinned ??= [];
    const same = (a: string[], c: string[]) => a.length === c.length && a.every((x) => c.includes(x));
    if (b.under === "pinned") { if (!same(ids, d.pinned)) throw new Error("Pinned changed meanwhile."); d.pinned = ids; }
    else if (sec(b.under)) {
      const x = d.sections.find((y: any) => y.id === sec(b.under));
      if (!x || !same(ids, x.spaces ?? [])) throw new Error("That section changed meanwhile.");
      x.spaces = ids;
    } else if (b.under === "sections" || b.under.startsWith("sections:")) {
      // the sections at the top (Pinned among them, which isn't one of the data's) or a machine's: their new order
      const order = ids.map(sec).filter(Boolean) as string[];
      d.sections = [...order.map((id) => d.sections.find((y: any) => y.id === id)).filter(Boolean), ...d.sections.filter((y: any) => !order.includes(y.id))];
    } else if (b.under.startsWith("m:")) {
      // the order is the sidebar's own (core/spaces.js withOrder), so it holds on every device and for spaces Herdr
      // doesn't keep (the service's own, always last before SHEP-130); the rest of the machine's stay where they were
      const key = b.under.slice(2), machine = key === compat.host ? null : key;
      const all: any[] = compat.allSpaces?.() ?? [];
      const now = all.filter((s) => (s.machine ?? null) === machine).map((s) => s.id);
      await sh.set("spaces-chat", withOrder(bar(), machine, ids, now));
      // and Herdr's own order too, best effort, for the window and a release before this one: its spaces only
      const own = new Set(all.filter((s) => s.own).map((s) => s.id));
      const mine = ids.filter((id) => !own.has(id));
      try {
        for (const [i, id] of mine.entries()) {
          const r = await run(["herdr-app", "do", "space.move", "--id", id, "--index", String(i + 1)]);
          if (r.code !== 0) {
            // no window: the machine's saved spaces in that order (service/saved-spaces.ts)
            await orderSaved(hub, machine, mine);
            break;
          }
        }
      } catch {}
      return { ok: true };
    } else if (b.under === "all") {
      // the machines (m:<key>, this computer by its name): their order in the sidebar's data, "" for this computer, so
      // every device and the window show it (core/spaces.js withMachineOrder, SHEP-153)
      const keys = ids.filter((id) => id.startsWith("m:")).map((id) => (id.slice(2) === compat.host ? "" : id.slice(2)));
      await sh.set("spaces-chat", withMachineOrder(bar(), keys));
      return { ok: true };
    } else throw new Error("That list keeps its order.");
    await sh.set("spaces-chat", d);
    return { ok: true };
  }
  if (b?.type === "section" && sh) {
    if (b.op === "new" && typeof b.name === "string" && b.name.trim()) {
      const machine = typeof b.machine === "string" && b.machine !== compat.host ? b.machine : null;
      await sh.set("spaces-chat", withSection(bar(), { id: `sec-${Date.now().toString(36)}`, name: b.name.trim().slice(0, 60), machine, icon: typeof b.emoji === "string" ? b.emoji.slice(0, 16) : null }));
      return { ok: true };
    }
    if (b.op === "delete" && sec(b.id)) {
      // as the window's: at once, kept for its toast's Undo (shared "spaces-chat.deleted")
      const gone = deletedSection(bar(), sec(b.id));
      if (gone) await sh.set(DELETED, gone);
      await sh.set("spaces-chat", withoutSection(bar(), sec(b.id)));
      return { ok: true };
    }
    if (b.op === "restore") {
      const gone = sh.value(DELETED);
      if (!gone?.section) return { ok: false, error: "There is nothing to undo." };
      await sh.set(DELETED, null);
      await sh.set("spaces-chat", withRestoredSection(bar(), gone));
      return { ok: true };
    }
  }
  if (b?.type === "rename" && typeof b.id === "string" && typeof b.name === "string" && sh) {
    const name = b.name.trim().slice(0, 80);
    const icon = typeof b.emoji === "string" ? b.emoji.slice(0, 16) || null : undefined;
    if (sec(b.id)) { await sh.set("spaces-chat", withSectionName(bar(), sec(b.id), name, icon)); return { ok: true }; }
    if (b.id.startsWith("m:")) {
      // a machine's own name and emoji in the sidebar, as the window's Rename… (this computer is the snapshot's host)
      const key = b.id.slice(2);
      await sh.set("spaces-chat", withMachineLook(bar(), key === compat.host ? null : key, name, icon ?? null));
      return { ok: true };
    }
    // a space: its icon is ours; its name is Herdr's (the window renames it, when it runs)
    if (icon !== undefined) await sh.set("spaces-chat", withIcon(bar(), b.id, icon));
    // an empty name gives it Herdr's own back, as the window's Rename dialog does
    if (name || b.unname === true) {
      const r = await run(["herdr-app", "do", "space.rename", "--id", b.id, "--name", name]);
      // no window: its saved name (Herdr's own name back is the window's to give)
      if (r.code !== 0) {
        if (!name) throw new Error("Giving a space Herdr's own name back needs the Herdr window open.");
        const done = await renameSaved(hub, b.id, name);
        if (!done) throw new Error("That space isn't here any more.");
        logSpace("rename", b.id, done.was, { to: name });
      }
    }
    return { ok: true };
  }
  if (b?.type === "mode" && typeof b.place === "string" && (b.mode === "autopilot" || b.mode === "regular")) {
    // Autopilot: herdr-task's, per space (a plain switch, as the window's header); another machine's ("vm/sp1") is
    // switched by herdr-task there, told its folder from here, and its own scheduler wakes it
    if (!/^([\w.-]+\/)?[\w-]+$/.test(b.place)) throw new Error("bad space");
    const folder = compat.spaceOf(b.place)?.folder;
    const r = await run(["herdr-task", "autopilot", b.mode === "autopilot" ? "on" : "off", "--space", b.place,
      ...(b.place.includes("/") && folder ? ["--space-folder", folder] : []), "--json"]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || "Autopilot didn't change.");
    return { ok: true };
  }
  if (b?.type === "model-pin" && compat.agents && ["claude", "codex"].includes(b.agent) && typeof b.model === "string" && /^[\w.\[\]-]{1,60}$/.test(b.model)) {
    // the model menu's star: pinned to the top of its agent's list (core/agents.js PICKS_FILE, as the window's)
    return { ok: true, picks: (compat.agents as any).pin(b.agent, b.model) };
  }
  if ((b?.type === "restart-info" || b?.type === "model-menu" || b?.type === "restart") && typeof b.chat === "string" && compat.agents) {
    // the model menu: what it runs on and its choices (model-menu: the window's, mods/chat-models); a restart on
    // another model, effort, speed, permission mode or CLI
    const a = chat(b.chat), reader = compat.reader?.(a);
    if(nativeFeatureWeb(hub.terminals.get(a),a))throw new Error(REMOTE_UNREADY);
    if (b.type === "restart-info") return compat.agents.info(a, reader);
    if (b.type === "model-menu") return { ok: true, menu: await (compat.agents as any).menu(a, reader) };
    if (!["claude", "codex"].includes(b.kind)) throw new Error("Pick Claude Code or Codex.");
    const opt = (v: unknown) => (typeof v === "string" && /^[\w.\[\]-]{1,60}$/.test(v) ? v : undefined);
    const pick = { kind: b.kind, model: opt(b.model), effort: opt(b.effort), speed: opt(b.speed), perm: opt(b.perm) };
    // the model menu (live): in place when only the model, level or Fast changes; the restart sheet restarts
    if (b.live === true) return { ok: true, ...(await (compat.agents as any).change(a, reader, pick)) };
    const next = await compat.agents.restart(a, reader, pick);
    return { ok: true, terminal: next };
  }
  if (b?.type === "machine-hosts") {
    // Add machine, as the window's (mods/machine-add-chat, core/machine-add.js): the hosts in ~/.ssh/config, and the
    // machines added already (hc machine ls)
    const text = await Bun.file(join(homedir(), ".ssh", "config")).text().catch(() => null);
    return { hosts: MA.parseConfig(text), added: await addedMachines() };
  }
  if (b?.type === "machine-add" && typeof b.target === "string") {
    // another machine by ssh (hc machine add); an added Mac gets its Full Disk Access note
    const target = b.target.trim();
    if (!target || target.startsWith("-") || /\s/.test(target) || target.length > 200) return { error: MA.WORDS.failed };
    const r = await hc(["machine", "add", target, "--json"]).catch((e) => ({ code: 1, stderr: String(e), stdout: "" }));
    const why = MA.failure(r);
    if (!why) {
      const added = await addedMachines();
      const m = added.find((x: any) => x.target === target || x.name === target);
      const mac = m ? await exec(hub, ["sh", "-c", MA.MAC_CHECK], m.name).catch(() => null) : null;
      const [os, core] = (mac?.stdout ?? "").trim().split("\n");
      return { ok: true, added, ...(m && os === "Darwin" ? { mac: { name: m.name, core: core ?? "~/.local/bin/herdr-core" } } : {}) };
    }
    // the window answers it in a small terminal window of its own; the web has none to open, so it gets the window's
    // own fallback for that: the command to copy and run in any terminal
    if (MA.needsTerminal(why)) return { manual: true };
    return { error: why.message || MA.WORDS.failed };
  }
  if (b?.type === "machine-mac-open" && typeof b.machine === "string") {
    // the Mac's Full Disk Access setting, opened on its own screen
    await exec(hub, ["open", MA.MAC_SETTING], b.machine).catch(() => null);
    return { ok: true };
  }
  if (b?.type === "worktree" && typeof b.place === "string" && compat.shared) {
    const sp = compat.spaceOf(b.place);
    if (!sp) throw new Error("That space isn't here any more.");
    return worktreeAct(hub, sp, b, compat.shared, () => act(hub, { type: "space-remove", place: b.place }, compat).catch(() => null), compat.allSpaces());
  }
  if ((b?.type === "assistant-close" || b?.type === "assistant-hide") && typeof b.place === "string") {
    // 3.0's Close Assistant: its tab closes; "stop" ends the workers it started first, "keep" lets them finish
    const key = `p:${b.place.replace("/", ":")}`, a = compat.addrOf(key);
    const t: any = a ? hub.terminals.get(a) : null;
    if (!t) throw new Error("This space has no Assistant running.");
    const workers = [...hub.terminals.values()].filter((x: any) => x.state === "live" && x.parent === a).length;
    if (b.mode === "count") return { ok: true, workers };
    const rawTab = t.labels?.["herdr.coordinator.tab"];
    const tab = typeof rawTab === "string" && a?.includes("/") && !rawTab.includes("/")
      ? `${a.slice(0,a.lastIndexOf("/"))}/${rawTab}` : rawTab;
    const script = join(appHome(), "mods", "coordinator", b.type === "assistant-hide" ? "hide.sh" : "close.sh");
    if (!tab || !existsSync(script)) throw new Error("Closing an Assistant needs Shepherdr's window layout installed.");
    const r = await run(["bash", script, tab, a!, ...(b.type === "assistant-hide" ? [] : [b.mode === "stop" ? "stop" : "keep"])]);
    if (r.code !== 0) throw new Error("It didn't close: the Herdr window needs to be open.");
    return { ok: true };
  }
  if ((b?.type === "held-now" || b?.type === "held-drop") && typeof b.cid === "string") {
    // a queued message (the window's Send now and ×): sent at once, or taken back unsent
    const a = chat(b.chat), cid = str(b.cid, 80);
    const m = held.find((x) => x.cid === cid && x.addr === a && x.hub === hub);
    if (b.type === "held-drop" && wasWithdrawn(a, cid)) return { ok: true, withdrawn: true };
    if (!m) throw new Error("That message is no longer held. It may already have reached the agent. Check the conversation.");
    if (b.type === "held-drop") {
      // No await between finding the queue entry and taking it: the drain
      // claims entries synchronously before beginning delivery.
      noteWithdrawn(a, cid);
      held.splice(held.indexOf(m), 1);
      return { ok: true, withdrawn: true };
    }
    else { m.now = true; drain(); }
    return { ok: true };
  }
  if (b?.type === "tab-rename" && (typeof b.place === "string" || typeof b.tab === "string") && typeof b.name === "string") {
    // a tab's Rename… (3.0's tab menu, or a double-click on it): Herdr names the tab (an empty name: it is unnamed again,
    // as the window's prompt does). tab: its id; place: the space whose Assistant's tab it is.
    const a = typeof b.place === "string" ? compat.addrOf(`p:${b.place.replace("/", ":")}`) : null, t: any = a ? hub.terminals.get(a) : null;
    const tab = typeof b.tab === "string" ? b.tab : t?.labels?.["herdr.coordinator.tab"], name = b.name.trim().slice(0, 80);
    if (!tab || !/^[\w./:-]{1,200}$/.test(tab)) throw new Error("This space has no Assistant tab.");
    if(compat.nativeFeatureTab?.(tab))throw new Error('Use the durable Feature rename action.');
    const r = await run(["herdr-app", "do", "tab.rename", "--id", tab, "--name", name]);
    if (r.code !== 0) {
      // no window: its saved name; a tab's place reads the space's machine ("vm/…"), the Assistant's label its own id
      if (!name) throw new Error("Giving a tab Herdr's own name back needs the Herdr window open.");
      const there = a?.includes("/") && !tab.includes("/") ? `${a.split("/")[0]}/${tab}` : tab;
      if (!(await renameSaved(hub, there, name))) throw new Error("That tab isn't here any more.");
    }
    return { ok: true };
  }
  if ((b?.type === "tab-close" || b?.type === "tab-move" || b?.type === "tab-end") && typeof b.tab === "string" && /^[\w./:-]{1,200}$/.test(b.tab)) {
    // the tab bar's ×, a tab dragged onto another (index: from 1), and the pane header's End agent (its agent ends, its
    // tab closes), as the window's
    const targeted=typeof b.chat==='string'?compat.addrOf(b.chat):null;
    if(compat.nativeFeatureTab?.(b.tab)||featureChat(b.chat)||targeted&&nativeFeatureWeb(hub.terminals.get(targeted),targeted))throw new Error('Use the durable Feature view, not a native tab address.');
    if (b.type === "tab-end" && typeof b.chat === "string") { const a = compat.addrOf(b.chat); if (a) await hc(["kill", a]); }
    const r = b.type === "tab-move"
      ? await run(["herdr-app", "do", "tab.move", "--id", b.tab, "--index", String(Math.max(1, Math.floor(Number(b.index) || 1)))])
      : await run(["python3", join(appHome(), "mods", "coordinator", "close-tab.py"), b.tab]);
    if (r.code !== 0) throw new Error("Tabs are the Herdr window's: it needs the window open.");
    return { ok: true };
  }
  if ((b?.type === "tab-agents" || b?.type === "tab-new") && typeof b.place === "string") {
    // the tab bar's + (3.0's new-menu): a terminal, or an agent, as a new tab of the space, in its folder
    const sp = compat.spaceOf(b.place);
    if (!sp) throw new Error("That space isn't here any more.");
    const machine=sp.machine??null;
    const epoch=hub.connectionEpoch;
    const owner=async()=>{
      if(!machine)return null;
      if(!hub.connected||epoch!==hub.connectionEpoch)throw new Error("The selected machine is offline.");
      const rows=(await hub.call<{machines:any[]}>("machine.list")).machines.filter(m=>m.name===machine&&m.state==="connected");
      if(rows.length!==1||!rows[0].id)throw new Error("The selected machine changed or is offline.");
      return [rows[0].id,rows[0].session??null];
    };
    const before=await owner();
    const generic=(await knownAgents(hub,compat,machine)).filter(a=>!["claude","codex"].includes(a.kind));
    let known=generic.filter(a=>!a.kind.startsWith("custom-")),c:Awaited<ReturnType<typeof readAgentCatalog>>|null=null;
    const flat=await readAgentProfiles(hub,machine).catch(()=>null);
    if(flat){
      const all=flat.profiles,rows=all.filter(p=>p.enabled);
      const ids=new Set(all.map(p=>p.id)),legacy=new Set(flat.legacyKeys??[]);
      const commands=new Set(all.filter(p=>p.adapter==="terminal").map(p=>JSON.stringify([p.executable,...p.args])));
      known=generic.filter(a=>!ids.has(a.kind)&&(!a.kind.startsWith("custom-")||legacy.has(a.kind))&&!commands.has(JSON.stringify(a.run)));
      known.unshift(...rows.map(p=>({kind:"profile:"+p.id,name:p.name,installed:p.available===true&&p.adapter!=="acp",flat:p})));
    }else{
      c=await readAgentCatalog(hub,machine).catch(()=>null);
      if(c)known.unshift(...c.profiles.filter(p=>p.enabled&&c!.installations.find(i=>i.id===p.installation)?.enabled).map(p=>({kind:"registered:"+p.id,name:(p.agent==="codex"?"Codex":"Claude Code")+" · "+p.name,installed:p.available})));
      const terminal=await catalogCommand(hub,machine,"terminal-list").catch(()=>null);
      if(Array.isArray(terminal?.agents)){
        const custom=terminal.agents.filter((a:any)=>typeof a.id==="string"&&a.adapter==="terminal"&&typeof a.name==="string"&&typeof a.executable==="string"&&Array.isArray(a.args)&&a.args.every((v:unknown)=>typeof v==="string"));
        const legacy=new Set(Array.isArray(terminal.legacyKeys)?terminal.legacyKeys:[]);
        known.push(...generic.filter(a=>a.kind.startsWith("custom-")&&legacy.has(a.kind)));
        const commands=new Set(custom.map((a:any)=>JSON.stringify([a.executable,...a.args])));
        known=known.filter(a=>!commands.has(JSON.stringify(a.run)));known.push(...custom.map((a:any)=>({kind:a.id,name:a.name,installed:a.available===true,run:[a.executable,...a.args]})));
      }
    }
    if(JSON.stringify(before)!==JSON.stringify(await owner()))throw new Error("The selected machine changed.");
    const selectionStamp=(p:NonNullable<Known["flat"]>)=>createHash("sha256").update(JSON.stringify([sp.id,machine,before,sp.folder,p.id,p.adapter,p.executable,p.resolvedExecutable??null,p.home,p.args,p.installation??null,p.enabled,p.available])).digest("hex");
    if (b.type === "tab-agents") return {ok:true,agents:known.map(({kind,name,installed,flat:p})=>({kind,name,installed,...(p?{selectionStamp:selectionStamp(p)}:{})}))};
    let a = typeof b.kind === "string" ? known.find((x) => x.kind === b.kind && x.installed) : null;
    if(a?.flat){
      if(b.selectionStamp!==selectionStamp(a.flat))throw new Error("The selected agent profile changed. Reopen the + menu.");
      const resolved=await resolveAgentProfile(hub,machine,a.flat);
      a={...a,run:[...resolved.prefix,...(resolved.adapter==="codex-native"?["--no-daemon"]:[])]};
    }
    if(a?.kind.startsWith("registered:")){
      const p=c?.profiles.find(p=>"registered:"+p.id===a!.kind);
      if(!p)throw new Error("The selected registered account is unavailable.");
      const resolved=await resolveAgentCatalog(hub,machine,{agent:p.agent,profile:p.id,installation:p.installation});
      a={...a,run:[...resolved.prefix,...(p.agent==="codex"?["--no-daemon"]:[])]};
    }
    if(a&&!a.run?.length)a=null;
    if (b.kind != null && !a) throw new Error("Not an agent Shepherdr knows.");
    if(JSON.stringify(before)!==JSON.stringify(await owner())||compat.spaceOf(b.place)?.machine!==sp.machine)throw new Error("The selected workspace changed.");
    const r = await run(["herdr-app", "do", "tab.new", "--space", sp.id, "--folder", sp.folder || "~", ...(a ? ["--name", a.name, "--argv", JSON.stringify(a.run)] : [])]);
    if (r.code !== 0) throw new Error("A new tab opens in the Herdr window: it needs the window open.");
    return { ok: true };
  }
  if (b?.type === "space-commit" && typeof b.place === "string" && typeof b.message === "string") {
    // Herdr's Changes panel's Commit, for the space's folder: everything (git add -A), with the message typed
    const sp = compat.spaceOf(b.place), message = b.message.trim().slice(0, 10_000);
    if (!sp) throw new Error("That space isn't here any more.");
    if (!message) throw new Error("Type a commit message first.");
    if (b.scope !== undefined || b.observed !== undefined) {
      const scope = compat.worktreeScope(`space:${b.place}`);
      if (sp.readError || scope !== b.scope || !b.observed || !b.observed.readSource) throw new Error("Changes are not verified. Refresh before committing.");
      const current = await checkedWorktree(hub,sp,"diff",undefined,scope ? JSON.parse(scope)[0] : undefined);
      if (compat.worktreeScope(`space:${b.place}`) !== scope || current.error || JSON.stringify(current)!==JSON.stringify(b.observed))
        throw new Error("Changes or the repository changed. Refresh before committing.");
    }
    const r = await exec(hub, ["sh", "-c", 'cd "$1" && cd "$(git rev-parse --show-toplevel)" && git add -A && git commit -m "$2"', "commit", sp.folder, message], sp.machine ?? null);
    if (r.code !== 0) throw new Error(`Commit failed: ${(r.stderr || r.stdout).trim().split("\n").pop() ?? ""}`);
    return { ok: true };
  }
  if (b?.type === "tab-switch" && typeof b.chat === "string") {
    // a tab's Switch agent (3.0's: restart.sh with the agent's own command), and Restart for an agent that isn't Claude
    // Code or Codex (no kind: as it runs now; an Assistant again from its template)
    const a = compat.addrOf(b.chat), t: any = a ? hub.terminals.get(a) : null;
    if (!a || !t) throw new Error("Its agent isn't running.");
    if(nativeFeatureWeb(t,a))throw new Error(REMOTE_UNREADY);
    const known = await knownAgents(hub, compat, a.includes("/") ? a.split("/")[0] : null);
    const base = (s: unknown) => String(s ?? "").split(/[\\/]/).pop();
    const now = known.find((x) => x.kind === t.labels?.["herdr.agent"]) ?? known.find((x) => base(x.run?.[0]) === base(t.foreground?.argv?.[0] ?? t.argv?.[0]));
    const to = typeof b.kind === "string" ? known.find((x) => x.kind === b.kind && x.installed) : null;
    if (b.kind != null && !to?.run?.length) throw new Error("Not an agent installed there.");
    const assistant = t.labels?.["herdr.role"] === "coordinator" && !t.labels?.["herdr.agent"];
    const argv = to?.run ?? (assistant ? null : now?.run ?? null);
    const script = layoutScript("restart.sh");
    if (!script) throw new Error("This install can't restart agents: update Shepherdr on that machine.");
    const r = await run(["bash", script, a, ...(argv ? [JSON.stringify(argv)] : [])]);
    if (r.code !== 0) throw new Error("It didn't restart: the Herdr window needs to be open.");
    return { ok: true };
  }
  if (b?.type === "space-remove" && typeof b.place === "string" && compat.shared) {
    // Close a space: the window closes its own (herdr-app do space.close), or with no window the service closes it in
    // the window's saved spaces (service/saved-spaces.ts); the service forgets one of its own and ends its Assistant
    const own = Array.isArray(compat.shared.value("spaces")) ? compat.shared.value("spaces") : [];
    const mine = own.find((x: any) => (x.machine ? `${x.machine}/${x.id}` : x.id) === b.place);
    if (mine) {
      await compat.shared.set("spaces", own.filter((x: any) => x !== mine));
      for (const t of hub.terminals.values()) if (t.labels?.["herdr.coordinator.space"] === mine.id && (t.address.includes("/") ? t.address.split("/")[0] : null) === (mine.machine ?? null)) await hc(["kill", t.address]);
      return { ok: true };
    }
    const r = await run(["herdr-app", "do", "space.close", "--id", b.place, "--confirmed", "true"]);
    if (r.code !== 0) {
      const gone = await closeSaved(hub, b.place);
      if (!gone) throw new Error("That space isn't here any more.");
      logSpace("close", b.place, gone.name);
      const bar = compat.shared.value("spaces-chat") ?? {}, next = withoutSpace(bar, b.place);
      if (next !== bar) await compat.shared.set("spaces-chat", next);
    }
    return { ok: true };
  }
  if (b?.type === "discard-latest" && typeof b.chat === "string" && typeof b.message === "string" && typeof b.token === "string") {
    // The person confirms the actual rewind in Codex's own terminal. No keys
    // or history writes here: verify the exact latest turn and original writer,
    // then let the page open that terminal, not a second agent.
    const a = chat(b.chat), reader = compat.reader?.(a), path = reader?.path;
    const pid = reader?.pid, session = sessionOf("codex", path);
    if (reader?.kind !== "codex" || reader.pinned || !pid || !session || !path) throw new Error("That Codex conversation isn't live.");
    if (reader.historyMode !== "paginated") throw new Error("This Codex history format does not support native turn revert.");
    const check = async () => {
      if (chat(b.chat) !== a || held.some(m => m.addr === a && m.hub === hub)) throw new Error("The chat changed or has queued messages. Try again once they are withdrawn or settled.");
      const r = await hc(["get", a, "--json"]);
      let t: any = null; try { t = JSON.parse(r.stdout); } catch {}
      if (r.code || t?.state !== "live" || kindOf(t) !== "codex" || t.foreground?.pid !== pid ||
          !["idle", "done"].includes(t.status?.state)) throw new Error("Stop the original agent and wait until it is idle.");
    };
    await check();
    const machine = a.includes("/") ? a.split("/")[0] : null;
    const f = await exec(hub, ["sh", "-c", FIND, "chat", "codex", String(pid)], machine);
    if (f.code || f.stdout.trim() !== path) throw new Error("The active session changed. Select the latest prompt again.");
    const log = await exec(hub, ["sh", "-c", LOG, "log", "page", path, "999999999999999", "200"], machine);
    const parsed = records(log.stdout);
    const latest = !log.code && parsed.head[3] === "paginated" && discardableTurn(parsed.records, session);
    if (!latest || !latest.closed || latest.id !== b.message || latest.token !== b.token)
      throw new Error("That is no longer the latest completed or interrupted turn.");
    await check();
    return { ok: true, terminal: true };
  }
  if (b?.type === "rewind" && typeof b.chat === "string" && typeof b.message === "string") {
    // the CLI's own rewind on that message, as the window's: Claude Code's /rewind lists the prompts newest last (Up
    // once per later prompt); Codex's Esc Esc browses back from the last (Left). Then its terminal shows it.
    const a = chat(b.chat), t: any = hub.terminals.get(a), r = compat.reader?.(a);
    if (t?.status?.state === "working") throw new Error("The agent is working: stop it first, then rewind.");
    const users = (r?.conv?.items ?? []).filter((x: any) => x.kind === "user" && !x.from && !/^\//.test(x.text ?? ""));
    const i = users.findIndex((u: any) => u.id === b.message), back = i < 0 ? 1 : users.length - i;
    const io=chatIo(hub,a,t,r);if(io.verify)await io.verify();
    if ((kindOf(t) ?? "claude") === "claude") { const sent=await io.hc(["send",a,"/rewind"]);if(sent.code)throw new Error(refusal(sent).message);await Bun.sleep(700); await io.hc(["keys", a, ...Array(back).fill("up")]); }
    else { await io.hc(["keys", a, "esc", "esc"]); await Bun.sleep(500); if (back > 1) await io.hc(["keys", a, ...Array(back - 1).fill("left")]); }
    return { ok: true, terminal: true };
  }
  if (b?.type === "earlier" && typeof b.chat === "string") {
    // the chat scrolled to its top ("Loading earlier…"): the log's page before what it shows
    await (compat as any).earlier?.(chat(b.chat));
    return { ok: true };
  }
  if (b?.type === "fork" && typeof b.chat === "string") {
    // a copy of the conversation in a new tab of its space, through the CLI's own fork (the window makes the tab)
    const a = chat(b.chat), t: any = hub.terminals.get(a), r = compat.reader?.(a);
    if(nativeFeatureWeb(t,a))throw new Error(REMOTE_UNREADY);
    const kind = kindOf(t) ?? "claude", session = sessionOf(kind, r?.path ?? null);
    if (!session) throw new Error("This conversation has no saved session to fork.");
    // #1050: the task's agent still runs in that folder: the person says first whether a second agent should
    if (!b.force && liveTaskAgent(t, hub.terminals.values())) return { ok: false, ask: FORK_LIVE };
    const space = ["herdr.space", "herdr.task.space", "herdr.coordinator.space"].map((k) => t?.labels?.[k]).find(Boolean);
    const res = await run(["herdr-app", "do", "tab.new", ...(space ? ["--space", space] : []), "--folder", t?.foreground?.cwd ?? t?.cwd ?? "", "--argv", JSON.stringify(forkArgv(kind, t?.foreground?.argv ?? t?.argv ?? [], session))]);
    if (res.code !== 0) throw new Error("A fork opens as a tab in the Herdr window: it needs the window open.");
    return { ok: true };
  }
  if (b?.type === "keys" && typeof b.chat === "string" && Array.isArray(b.keys) && b.keys.length <= 32 && b.keys.every((k: unknown) => typeof k === "string" && k.length <= 40)) {
    const res = await hc(["keys", chat(b.chat), ...b.keys]);
    return { ok: res.code === 0 };
  }
  if (b?.type === "send" && typeof b.chat === "string" && b.chat.startsWith("p:") && !compat.addrOf(b.chat)) {
    // a space's Assistant chat with no Assistant yet: the first message starts it (the assistant template) with the
    // message as its task, as the window's empty Assistant chat does (mods/chat startAgent): in the window's slot for
    // this space (its tab's chat pane takes it), else as the service's own (spaces.ts, a web-only install)
    const space = b.chat.slice(2).replace(":", "/"), sp = compat.spaceOf(space);
    if (!sp) throw new Error("That space isn't here any more.");
    const bare = String(sp.id).split("/").pop()!;
    const slots: Record<string, any> = compat.shared?.value("coordinator.slots") ?? {};
    const [slot, rec] = Object.entries(slots).find(([key, r]) => !key.startsWith("feature-") && r && !r.feature && !String(r.slot??"").startsWith("feature-") && (r.space === sp.id || (!sp.machine && r.space === bare))) ?? [];
    const text = str(b.text ?? "").trim();
    if (!text) throw new Error("nothing to send");
    const files = Array.isArray(b.attachments) && !sp.machine ? b.attachments.filter((p: unknown) => typeof p === "string" && p.startsWith(attachDir() + "/") && !p.includes("/../")) : [];
    const task = [text, ...files].join("\n\n");
    // its machine offline: it waits (the web shows it waiting to be reached) and starts once the machine is back
    if(sp.machine){
      await remoteConnection(hc,`${sp.machine}/t0`);
      const listed=await exec(hub,['hc','ls','--all','--json','--label',`herdr.coordinator.space=${bare}`,'--label','herdr.role=coordinator'],sp.machine);
      let rows;try{rows=JSON.parse(listed.stdout).terminals;}catch{}
      if(listed.code||!Array.isArray(rows)||rows.length)throw new Error(REMOTE_UNREADY);
    }
    const labels = slot
      ? ["--label", `herdr.chat=${SP.chatLabel(rec.pane)}`, "--label", `herdr.chat.slot=${slot}`, "--label", `herdr.chat.origin=slot:${slot}`, "--label", "herdr.role=coordinator",
        "--label", `herdr.coordinator.space=${bare}`, ...(rec.tab ? ["--label", `herdr.coordinator.tab=${String(rec.tab).split("/").pop()}`] : [])]
      : ["--label", "herdr.role=coordinator", "--label", `herdr.coordinator.space=${bare}`, "--label", `herdr.space=${bare}`];
    return withOwnerAdmission({hc,invoke:(argv,on)=>exec(hub,argv,on,35)},{machine:sp.machine,kind:"web-role-start",scope:roleAdmissionScope(sp.id,slot)},async permit=>{
    const home = await homeOf(hub, sp.machine ?? null);
    const folder = pathOf(sp.folder || "~", home ?? "");
    if (!folder?.startsWith("/") || (!home && !(sp.folder||"").startsWith("/"))) throw new Error("Could not verify the Assistant’s project folder.");
    const tpl = await execTemplate(hub, "assistant", sp.machine ?? null, compat.assistantPick?.(sp.id) ?? null,compat.assistantInstructions?.(sp.id)??"",{space:bare,folder});
    let r;
    try {r=await permit.run(["run","--bg","--json","--no-parent","--keep","--cwd",folder,...labels,tpl.name,task]);}
    finally{tpl.done();}
    let out: any = {};
    try { out = JSON.parse(r.stdout || "{}"); } catch {}
    if (r.code !== 0 || !out.address) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || "The Assistant didn't start.");
    // what the person asked, for its chat to show apart from the template (the window's data/chat-first)
    const first = join(appHome(), "data", "chat-first");
    const addr = sp.machine && !String(out.address).includes("/") ? `${sp.machine}/${out.address}` : String(out.address);
    if(out.first_message?.sent===false&&tpl.words){
      if(sp.machine)throw new Error("The remote Assistant started but did not take the message. Your text is retained; reopen and retry deliberately.");
      const shared=compat.shared,key="workspace.role.first";
      if(!shared)throw new Error("The Assistant started but its pending first message could not be retained. Retry deliberately.");
      const pending={source:"web",text:`${tpl.words}\n\n${task}`,at:Date.now(),epoch:permit.epoch};
      await shared.set(key,{...(shared.value(key)??{}),[addr]:pending});
      const stillPending=()=>JSON.stringify(shared.value(key)?.[addr])===JSON.stringify(pending);
      firstWhenIdle(hub,addr,pending,why=>{if(typeof b.cid==="string")noteFailed(addr,b.cid,why);},stillPending,async()=>{
        if(stillPending()){const left={...(shared.value(key)??{})};delete left[addr];await shared.set(key,left);}
      });
    }
    try { mkdirSync(first, { recursive: true }); writeFileSync(writable(join(first, `${String(slot ?? addr).replace(/[^\w.-]/g, "_")}.txt`)), text); } catch {}
    return { ok: true, started: true };
    });
  }
  if(b?.type==="remote-reopen"&&typeof b.chat==="string"){
    const a=chat(b.chat);if(!a.includes("/"))throw new Error(REMOTE_UNREADY);
    const before=await remoteTerminal(hc,a);if(nativeFeatureWeb(before.t,a))throw new Error(REMOTE_UNREADY);
    await reopenRemote({hc,exec:(machine:string,args:string[])=>exec(hub,args,machine,35)},a,before.stamp);
    return {ok:true};
  }
  if (b?.type === "send" && typeof b.chat === "string") {
    // what it replies to (2.1 names the message by id) and the tasks it mentions, as the window's chat sends them
    const a = chat(b.chat), r = compat.reader?.(a);
    if(a.includes("/") && b.remoteHistory && r?.historyKey!==b.remoteHistory)throw new Error(REMOTE_UNREADY);
    const quoted = typeof b.reply === "string" ? r?.conv?.items?.find((x: any) => x.id === b.reply)?.text ?? null : null;
    const tags = mentionedIn(String(b.text ?? ""), compat.tasksFor(b.chat)).map((x: any) => taskTag(x, x.ref ?? `#${x.id}`)).join("");
    b = { ...b, addr: a, quote: quoted, tags };
  }
  else if ((b?.type === "stop" || b?.type === "steer") && typeof b.chat === "string") b = { ...b, addr: chat(b.chat) };
  else if (b?.type === "stop-job" && typeof b.chat === "string" && typeof b.job === "string") {
    // Stop on a background shell or watcher (core/bg-jobs.js): its processes end; its CLI then tells the agent
    const r = compat.reader?.(chat(b.chat));
    if (!r || !b.job.startsWith("b:") || !(await r.stopJob(b.job.slice(2)))) throw new Error("It isn't running any more.");
    return { ok: true };
  }
  else if ((b?.type === "close" || b?.type === "delete" || b?.type === "archive" || b?.type === "reopen" || b?.type === "task-resume" || b?.type === "schedule") && typeof b.chat === "string") {
    // a task's row menu: its chat key is "<task>/worker" (or 2.1's "/Agent")
    const t = compat.taskOf(b.chat.split("/")[0]);
    if (!t) throw new Error("That task isn't here any more.");
    if (t.actionError) throw new Error(t.actionError);
    if (b.taskKey && b.taskKey !== t.key) throw new Error("The exact task list changed.");
    b = { ...b, ref: t.ref, folder: t.folder, machine: t.machine, taskKey: t.featureOwner ? b.taskKey : t.key };
  }
  else if ((b?.type === "evidence" || b?.type === "accept" || b?.type === "later") && typeof b.task === "string") {
    const t = compat.taskOf(b.task);
    if (!t) throw new Error("That task isn't here any more.");
    if (t.actionError) throw new Error(t.actionError);
    if (b.taskKey && b.taskKey !== t.key) throw new Error("The exact task list changed.");
    b = { ...b, ref: t.ref, folder: t.folder, machine: t.machine, taskKey: t.featureOwner ? b.taskKey : t.key };
  }
  else if (b?.type === "read" && b.chats && typeof b.chats === "object") {
    for (const key of Object.keys(b.chats).slice(0, 20)) { const a = compat.addrOf(key); if (a) await act(hub, { type: "read", addr: a }, compat); }
    return { ok: true };
  }
  // a call started or ended on the page: its audio goes over /api/voice; nothing to keep here
  if (b?.type === "call") return { ok: true };
  if (b?.type === "artifact-delete" && typeof b.artifact === "string") {
    // an artifact deleted from its ⋯, as herdr-artifact rm (it and its versions)
    if (!/^\w[\w.-]{0,119}$/.test(b.artifact)) throw new Error("Not an artifact.");
    const r = await run(["herdr-artifact", "rm", "--json", "--", b.artifact]);
    if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout).trim().split("\n").pop() || "It wasn't deleted." };
    return { ok: true };
  }
  if ((b?.type === "artifact-send" || b?.type === "artifact-note" || b?.type === "artifact-say") && typeof b.artifact === "string" && compat.artifacts) {
    // a recipe's answer or a note on one of its blocks: to the agent that keeps the artifact
    const text = str(b.text ?? b.note, 4000).trim();
    if (!text) throw new Error("Nothing to send.");
    return compat.artifacts.say(str(b.artifact, 100), Number(b.v) || 1, text, typeof b.target === "string" ? b.target.slice(0, 300) : undefined, b.machine !== undefined ? b.machine : compat.spaceOf(b.place)?.machine ?? null);
  }
  switch (b?.type) {
    case "send": {
      // one page's send asked again (its answer lost on the way, a reload, Retry): the same one, never twice
      const cid = typeof b.cid === "string" && b.cid ? b.cid.slice(0, 80) : null;
      if (!cid) return sendNow(hub, b, compat);
      return once(cid, (again) => sendNow(hub, b, compat, again));
    }
    case "steer": {
      // Send now on a message in Claude Code's own queue (#662): its Ctrl+Enter, only while its screen offers it
      const a = addr(b.addr), t = hub.terminals.get(a);
      if (!t || t.state !== "live") throw new Error("That agent isn't running.");
      const io=chatIo(hub,a,t,compat.reader?.(a));
      if (!(await steerNow(io, a))) throw new Error(WORDS.notNow);
      return { ok: true };
    }
    case "stop": {
      const destination=addr(b.addr);if(nativeFeatureWeb(hub.terminals.get(destination),destination))throw new Error(REMOTE_UNREADY);
      const r = await hc(["interrupt", destination]);
      return { ok: r.code === 0 };
    }
    case "read": {
      const a = addr(b.addr), t: any = hub.terminals.get(a);
      if (!t || t.labels?.["herdr.role"] !== "coordinator" || !(t.turn > 0)) return { ok: true };
      const r = await hc(["label", a, `${READ}=${t.turn}`]);
      return { ok: r.code === 0 };
    }
    case "evidence": {
      const { ref, folder, machine } = taskOf(b);
      const r = await scopedTaskCall(hub,compat,["show", ref, "--evidence"], folder, machine, ref,b.featureOwner,b.taskKey);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "herdr-task show failed");
      return JSON.parse(r.stdout);
    }
    case "accept": {
      const { ref, folder, machine } = taskOf(b);
      if (b.expect != null && (typeof b.expect !== "string" || !/^[a-f0-9]{64}$/.test(b.expect))) throw new Error("Invalid review evidence. Refresh the card.");
      const preceding = b.preceding ?? [];
      if (!Array.isArray(preceding) || preceding.length > 200 || preceding.some((x: unknown) => typeof x !== "string" || !/^[a-f0-9]{64}$/.test(x))) throw new Error("Invalid preceding review results.");
      const r = await scopedTaskCall(hub,compat,["accept", ref, ...(b.expect ? ["--expect", b.expect] : []), ...preceding.flatMap((x: string) => ["--after-accept", x])], folder, machine, ref,b.featureOwner,b.taskKey);
      let out: any = null;
      try { out = JSON.parse(r.stdout); } catch {}
      if (r.code !== 0 || out?.error) throw new Error(out?.error || r.stderr.trim() || "herdr-task accept failed");
      return out ?? { ok: true };
    }
    case "later": {
      const { ref, folder, machine } = taskOf(b);
      const r = await scopedTaskCall(hub,compat,["later", ref, ...(b.restore ? ["--restore"] : [])], folder, machine, ref,b.featureOwner,b.taskKey);
      let out: any; try { out = JSON.parse(r.stdout); } catch {}
      if (r.code !== 0 || out?.error) throw new Error(out?.error || r.stderr.trim() || "Could not change Later.");
      return out;
    }
    case "task-resume": {
      // an ended task's Resume (the window's): herdr-task starts its agent again on its session
      const { ref, folder, machine } = taskOf(b);
      const r = await scopedTaskCall(hub,compat,["resume", ref], folder, machine, ref,b.featureOwner,b.taskKey);
      let out: any = null;
      try { out = JSON.parse(r.stdout); } catch {}
      if (r.code !== 0 || out?.error || !out?.terminal) throw new Error(out?.error || r.stderr.trim().split("\n").pop() || "Its agent didn't start.");
      return { ok: true, terminal: out.terminal };
    }
    // a task's Start later (SHEP-38): herdr-task schedules it, takes that back, or starts it now; its words refused come back
    case "schedule": {
      const { ref, folder, machine } = taskOf(b);
      const args = b.now ? ["start", ref, "--now"] : b.off ? ["edit", ref, "--at", ""]
        : typeof b.in === "string" ? ["edit", ref, "--in", str(b.in, 80)] : ["edit", ref, "--at", str(b.at, 80)];
      const r = await scopedTaskCall(hub,compat,args,folder,machine,ref,b.featureOwner,b.taskKey);
      let out: any = null;
      try { out = JSON.parse(r.stdout); } catch {}
      if (r.code !== 0 || out?.error) return { ok: false, error: out?.error || r.stderr.trim().split("\n").pop() || "herdr-task refused it." };
      return { ok: true, why: out?.why ?? null };
    }
    // the person's own calls on a task, as herdr-task makes them: done, removed, or back from the archive
    case "close": case "delete": case "archive": case "reopen": {
      if (b.type === "archive" && b.on !== false) throw new Error("Done tasks archive themselves: Settings › Tasks › Archive Done after.");
      const { ref, folder, machine } = taskOf(b);
      const r = await scopedTaskCall(hub,compat,[b.type === "close" ? "done" : b.type === "delete" ? "rm" : b.type === "reopen" ? "reopen" : "unarchive", ref], folder, machine, ref,b.featureOwner,b.taskKey);
      let out: any = null;
      try { out = JSON.parse(r.stdout); } catch {}
      if (r.code !== 0 || out?.error) return { ok: false, error: out?.error || r.stderr.trim().split("\n").pop() || "herdr-task refused it." };
      return { ok: true };
    }
  }
  // 2.1 has more buttons than this service answers yet: they say so plainly
  throw new Error("Not on the web yet: use the Herdr window for this.");
}
