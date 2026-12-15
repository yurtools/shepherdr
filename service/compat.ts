import type { WebFeatures } from "./web-features.ts";
import { featureChat } from "../web/shared/feature-route.ts";
import { taskOwner, scopedTask, addressMachine, liveTaskTerminal, bareSpace } from "../core/task-owner.js";
import { FIND_LIMITS } from "../core/chat-find.js";
import { artifactOwner, artifactOwnerIndex } from "../core/artifact-owner.js";
// The web app is Shepherdr 2.1's screen (its design, phone layout and motion, kept as they were), fed with
// Shepherdr 3's data: this turns what the service builds with the shared core (spaces, tasks, chats) into the
// shapes 2.1's screen reads (web/shared/types.ts: Snapshot, Chat), and its chat keys back into terminals.
//   a space's chat (its Assistant):  p:<space id, "/" as ":">     a task's chat:  <task id>/worker
// A task id is its ref ("SHEP-7"), "<machine>:<ref>" on another machine, as 2.1 wrote them.
import { failedOf } from "./send-once.ts";
import type { Asks } from './asks.ts';
import type { CodexQuestions } from './codex-questions.ts';
import type { Snapshot, Place, Task, Need, Section, Machine, Chat, Message, Status, TaskStatus, StepKind, ActivityAnswer, Question, Artifact, SettingSection, Job } from "../web/shared/types.ts";
import * as T from "../core/tasks.js";
import * as SPc from "../core/spaces.js";
import { kindOf as kindOfTerm } from "../core/chat-reader.js";
import * as CL from "../core/chat-log.js";
import * as CV from "../core/chat-view.js";
import { taskArtifacts } from "../core/task-artifacts.js";
const { summary, names, pilotLine } = CL as any;
const { senderName, briefLabel, firstUser, firstKeys, newsTimeline, resolveArtifacts, unsigned, fromName, sentTo, selfName, subagentsOf, isHelper } = CV as any;
import { mentionMatcher } from "../core/send.js";
import * as MEc from "../core/mentions.js";
import * as SCc from "../core/screens.js";
import { codexChoice, permissionStatus, permissionActivity, requestHash } from "../core/asks.js";
import { codexModalRequest } from "./codex-ask.ts";
const { SCREEN } = SCc as any;
import { readFileSync } from "node:fs";
import { join } from "node:path";
const CLI_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex" };
import * as MNc from "../core/menus.js";
import * as APc from "../core/autopilot.js";
const { machineLabel } = MNc as any;
import { HOME, appHome } from "./paths.ts";
const { spaceName } = SPc as any;
import type { Where } from "./worktree.ts";
import * as AGc from "../core/agents.js";
const { current, rowFor, menuFor, modelName, levelName, NAMES } = AGc as any;
import * as NF from "../core/notify.js";
const { NOTIFY, everywhereOf, spaceLevel, machineLevel, machineOfSpace, spaceOwn, machineOwn } = NF as any;
// Settings › Notify's words, the window's own (core/settings.js)
import * as STcore from "../core/settings.js";
const STc = STcore as any;

const { ago } = T as any;

export type Row = any;
export type Space = any;

const SECTION: Record<string, TaskStatus> = { needs: "need", working: "work", merging: "merging", ready: "ready", deferred: "deferred", queued: "queued", scheduled: "scheduled", todo: "todo", done: "done" };
const AGENT: Record<string, Status> = { blocked: "need", working: "work", done: "idle", idle: "idle" };

// Autopilot's words and picks: core/autopilot.js, the window's Settings › Autopilot's too
const AP = APc as any;

/** What an Assistant's header shows of its Autopilot (3.0's switch): on, the next wake, queued or waking, its events,
 *  and whether its heartbeat is still empty (unchanged from herdr-task's starter: "Write a heartbeat") */
function headerPilot(a: any) {
  return { on: !!a?.on, next_run: a?.next_run ?? null, pending: !!a?.pending, inflight: !!a?.inflight, events: a?.events ?? [],
    blank: AP.blankBeat(a?.words) };
}


export const placeKey = (spaceId: string) => `p:${spaceId.replace("/", ":")}`;
export const taskId = (r: Row) => `${r.machine ? `${r.machine}:` : ""}${r.folderCollision ? `${encodeURIComponent(r.folder)}:${encodeURIComponent(r.slug)}:` : r.duplicate ? `${encodeURIComponent(r.folder)}:` : ""}${r.ref}`;

/** Only fields read by newsTimeline and the copied worker cards. Progress,
 *  terminal status, usage and estimates are not historical task news. */
export const newsKey = (rows: Row[]) => JSON.stringify(rows.filter(r => r.space && r.ref).map(r => {
  const afterReady = ["deferred", "merging", "done"].includes(r.section);
  const state = r.section === "ready" || r.section === "needs" ? r.section : afterReady ? "after-ready" : null;
  return [r.space, r.feature, r.featureOwner, r.folder, taskId(r), r.title, r.worker, r.started, r.ready_at, r.done_at, state,
    r.ready_at && (r.section === "ready" || afterReady) ? r.summary : null];
}));

// a news event's dot: what the task was at that moment
const NEWS: Record<string, TaskStatus> = { added: "todo", queued: "queued", started: "work", needs: "need", asks: "need", stalled: "need", failed: "need", ready: "ready", merging: "merging", merged: "done", done: "done", closed: "done" };
type Sent = { cid: string; text: string; files: string[]; at: number };
const said = (v: string) => v.replace(/\s+/g, " ").trim();
const base = (p: string) => p.split("/").pop() ?? p;

/** The page's id for one of the person's messages in the log: what it sent lately with the same words (the paths of
 *  its files after them taken off; pictures come as markers Claude Code took out), read from when it began to go in.
 *  Each send is one message (taken). */
export function sentAs(sends: Sent[], x: { text?: string; at?: number; images?: number; paths?: string[] }, taken: Set<string>): string | undefined {
  const at = x.at ?? 0;
  const s = sends.find((s) => {
    if (taken.has(s.cid) || at < s.at - 5000 || at - s.at > 30 * 60_000) return false;
    const names = new Set(s.files.map(base));
    const lines = String(x.text ?? "").split("\n");
    const words = said(lines.filter((l) => !(/^[/~]/.test(l.trim()) && names.has(base(l.trim())))).join("\n"));
    // (files alone: no words on either side)
    return words === said(s.text) && (!!words || s.files.length > 0);
  });
  if (s) taken.add(s.cid);
  return s?.cid;
}

// a message's reactions as 2.1 shows them: yours, the agent's, or both
function reactionsOf(list?: { emoji: string; by: string }[]) {
  if (!list?.length) return {};
  const by = new Map<string, Set<string>>();
  for (const r of list) (by.get(r.emoji) ?? by.set(r.emoji, new Set()).get(r.emoji)!).add(r.by);
  return { reactions: [...by].map(([emoji, s]) => ({ emoji, by: s.size > 1 ? "both" : s.has("you") ? "me" : "them" })) as any[] };
}
const STEP: Record<string, StepKind> = { run: "run", read: "read", edit: "edit", search: "search", web: "web", agent: "agent" };
const stepRow = (s: any, i: number) => ({ key: `${s.id ?? i}`, kind: STEP[s.kind] ?? "other", text: s.count > 1 ? `${s.line} ×${s.count}` : s.line, steps: [`${s.id ?? i}`], ...(s.out !== undefined ? { result: true } : {}) });

/** A tools row opened (GET api/activity?chat&what=turn&id): each step's line and what it printed, read from the log
 *  only now, as the window's open row (mods/chat loadResults). */
export async function activity(reader: any, id: string): Promise<ActivityAnswer> {
  const x = (reader?.conv?.items ?? []).find((i: any) => i.id === id && i.kind === "tools");
  if (!x) return { error: "That turn isn't in the chat any more." };
  let outs: Map<string,string>;
  try { outs = await reader.results?.(x.steps) ?? new Map(); }
  catch { return {error:"Recorded activity could not be read."}; }
  return { steps: x.steps.map((s: any, i: number) => ({ id: `${s.id ?? i}`, kind: STEP[s.kind] ?? "other", tool: s.kind, at: 0, end: 1, title: s.line, doing: s.line, target: "", ...(outs.has(s.id) ? { out: outs.get(s.id) } : {}) })) };
}

/** An artifact (herdr-artifact list) as 2.1's: its versions newest first, which space it belongs to (its folder's,
 *  here), and whether the web can draw it (a recipe) or only the window (an older GPUI one). */
/** herdr-task's automations as each space's (by its folder): the window's row words, its name, Paused or Didn't
 *  start, and when it runs next */
export function automationsBySpace(list: any[], spaces: Space[], spaceName: (s: Space) => string = (s) => s.name) {
  const out: Record<string, any[]> = {};
  for (const a of list) {
    // a list no space works in: under its folder's own key, named by its list (as the window's row)
    const s = spaces.find((x) => (x.machine ?? null) === (a.machine ?? null) && x.folder === a.folder);
    const next = !a.last_error && !a.paused && a.next_run ? [new Date(a.next_run).toLocaleString("en", { weekday: "short", hour: "numeric", minute: "2-digit" })] : [];
    // as the window's automation row (mods/tasks autoRow): its name, why it won't run as planned, when it runs next,
    // its last task (a tap opens it), where it is
    const ref = typeof a.last_task === "string" ? a.last_task : null;
    (out[s?.id ?? `${a.machine ?? ""}:${a.folder}`] ??= []).push({ name: a.title ?? a.id, when: a.last_error ? "Didn't start" : a.paused ? "Paused" : a.when ?? "", what: a.title ?? "", on: !a.paused, next,
      ...(a.last_error ? { error: String(a.last_error.message ?? ""), failed: a.last_error.kind === "fire" ? "fire" : "start" } : {}),
      ...(!a.last_error && !a.paused && a.next_run ? { nextAt: a.next_run } : {}),
      ...(a.taskRoute !== undefined ? (a.taskRoute ? {task:a.taskRoute} : {}) : ref ? { task: a.machine ? `${a.machine}:${ref}` : ref } : {}),
      listName: s ? spaceName(s) : a.list ?? a.folder, machine: a.machine ?? null,
      // --from (SHEP-14): the folder whose task events set it off, by its space's name there (else its last part),
      // and its machine (none: the automation's own)
      ...(a.from?.folder ? { from: fromOf(a, spaces, spaceName) } : {}) });
  }
  return out;
}

/** an automation's --from as its row says it: the other folder's machine (its own when none), that folder's space's
 *  name there (else the folder's last part) and the events it listens for */
export function fromOf(a: any, spaces: Space[], spaceName: (s: Space) => string = (s) => s.name) {
  const machine = a.from.machine ?? a.machine ?? null, folder = String(a.from.folder);
  const s = spaces.find((x) => (x.machine ?? null) === machine && x.folder === folder);
  return { machine, place: s ? spaceName(s) : folder.split("/").filter(Boolean).pop() ?? folder, events: Array.isArray(a.on) ? a.on.map(String) : [] };
}

/** Settings › Window's look switches, each on unless set to false (as the window reads them). */
export const LOOK = { tabs: "tabbar.tabs", worktrees: "sidebar.worktrees", unread: "sidebar.unread", red: "counts.red", green: "counts.green", filters: "tasks.filters", place: "tasks.place", helpers: "chat.helpers" } as const;
export const lookOf = (value: (k: string) => unknown) => Object.fromEntries(Object.entries(LOOK).map(([k, key]) => [k, value(key) !== false])) as Record<keyof typeof LOOK, boolean>;

/** Where a space's artifacts are kept, as herdr-artifact's locate(): a repo's main folder (a worktree's too), else its
 *  own folder; named by its last part ("~" at home), as the window's Artifacts header names it. */
export function artifactStore(s: { folder: string; machine?: string | null; git?: { repo?: string } | null }, home = HOME) {
  const repo = s.git?.repo ?? "";
  const folder = repo.endsWith("/.git") ? repo.slice(0, -5) : s.folder;
  // another machine's home: /home/<user>, /Users/<user> or /root, as herdr-artifact there names it "~"
  const atHome = s.machine ? /^\/(home\/[^/]+|Users\/[^/]+|root)\/?$/.test(folder) : folder === home;
  return { folder, key: `${s.machine ?? ""}|${folder}`, name: !repo && atHome ? "~" : folder.split("/").filter(Boolean).pop() ?? "/" };
}

/** unread: a space's chat counts as new until its Assistant's turn is read (core label herdr.chat.read). last is that
 *  turn, so a page's read mark (web/src/read-marks.ts) knows a newer reply from the one it marked: a fixed "new" (2)
 *  once made a page that had read a space never mark it again, and its row stayed bold (SHEP-19). */
export function unreadMarks(spaces: Space[], keyOf: (id: string) => string) {
  const last: Record<string, number> = {}, read: Record<string, number> = { "*": 0 };
  for (const s of spaces) {
    const k = keyOf(s.id), turn = Math.max(Number(s.turn) || 0, s.unread ? 1 : 0);
    last[k] = turn;
    read[k] = s.unread ? turn - 1 : turn;
  }
  return { last, read };
}

export function artifactOf(a: any, spaces: Space[], program: (addr: string) => string | null = () => null, tasks: any[] | ReturnType<typeof artifactOwnerIndex> = []): Artifact {
  const m = a.machine ?? null;
  const owner = typeof tasks === "function" ? tasks(a) : artifactOwner(a, tasks);
  const place = spaces.some((s) => s.id === owner && (s.machine ?? null) === m) ? owner! : "";
  // 3.0's row: "v3 · Claude Code · 2h ago": the program of the agent that published it while it runs, else nothing;
  // Mark up writes to that agent ("the agent" when it isn't known)
  const by = (a.publisher && program(m ? `${m}/${a.publisher}` : a.publisher)) || "";
  const recipe = (a.files ?? []).includes("recipe.json") && !(a.files ?? []).includes("main.js");
  // its folder's name as its registry has it (another machine's), else as herdr-artifact names it
  const name = a.folderName || (!m && a.folder === HOME ? "~" : String(a.folder ?? "").split("/").filter(Boolean).pop() ?? "");
  return {
    id: a.id, title: a.title, place, v: a.version, at: a.at, when: ago(a.at, false), by, keeper: by, kind: recipe ? "recipe" : "gpui",
    folder: a.folder ?? "", folderName: name, store: `${m ?? ""}|${a.folder ?? ""}`, ...(m ? { machine: m } : {}), ...(a.task ? { task: a.task } : {}),
    versions: [...(a.versions ?? [])].reverse().map((x: any) => ({ n: x.v, at: x.at, when: ago(x.at, false), by, html: x.v, ...(x.note ? { note: x.note } : {}),
      // herdr-artifact records each version's kind ("custom": a GPUI panel) and when the window took a custom one's picture
      ...(x.kind ? { kind: (x.kind === "recipe" ? "recipe" : "gpui") as "recipe" | "gpui" } : {}), ...(x.picture ? { picture: x.picture } : {}) })),
  };
}

/** Codex's own questions (a log's ask item with its questions) as a question card: its id cq:<item id>, answered on
 *  Codex's screen (service/actions.ts, core/asks.js codexSteps). */
export function codexQuestion(x: any, key: string, request?:ReturnType<typeof codexModalRequest>): Question {
  const qs: any[] = x.questions ?? [];
  if(request===null||!qs.length)return {id:`cq:${x.id}`,title:"Answer in Terminal",kind:"Question",to:key,choices:[],terminal:true,terminalOnly:true,noNote:true};
  const binding=request?{questionRevision:request.revision,questionRequest:request as Question["questionRequest"]}:{};
  const choices = (q: any) => q.choices.map(codexChoice);
  // no note: its picker has nowhere for one beside a pick
  if (qs.length > 1)
    return { ...binding,id: `cq:${x.id}`, title: `${qs.length} questions`, kind: "Question", to: key, choices: [], other: true, noNote: true,
      parts: qs.map((q) => ({ title: q.text, header: q.header || undefined, choices: choices(q) })) };
  return { ...binding,id: `cq:${x.id}`, title: qs[0].text, kind: "Question", to: key, other: true, noNote: true, choices: choices(qs[0]) };
}

// A snapshot is a complete task/space observation. Index its rows, never
// request/card data or a projection shared between routes. Ambiguous recorded
// owners continue to resolve through taskOwner, exactly as before.
class ChatTasks {
  readonly bySpace = new Map<string, Row[]>();
  readonly byFolder = new Map<string | null, Map<unknown, Row[]>>();
  readonly byId = new Map<string, Row>();
  readonly byPlace = new Map<string, Space>();
  readonly workerOf = new Map<string, string>();
  readonly workerKey: string;
  private newsKeys = new WeakMap<Row[], string>();
  private newsIndexes = new WeakMap<Row[], ReturnType<typeof CV.newsTaskIndex>>();
  private mentionIndexes = new WeakMap<Row[], { key: string; match: ReturnType<typeof mentionMatcher> }>();
  constructor(readonly rows: Row[], readonly spaces: Space[]) {
    const owners = new Map<string, string | null>(), workers: [string, string][] = [];
    const add = <K>(map: Map<K, Row[]>, key: K, r: Row) => {
      const group = map.get(key);
      if (group) group.push(r); else map.set(key, [r]);
    };
    for (const s of spaces) if (!this.byPlace.has(placeKey(s.id))) this.byPlace.set(placeKey(s.id), s);
    for (const r of rows) {
      const id = taskId(r);
      if (!this.byId.has(id)) this.byId.set(id, r);
      const machine = r.machine ?? null;
      let folders = this.byFolder.get(machine);
      if (!folders) this.byFolder.set(machine, folders = new Map());
      add(folders, r.folder, r);
      const ownerKey = JSON.stringify([machine, r.space]);
      if (!owners.has(ownerKey)) owners.set(ownerKey, taskOwner(spaces, machine, r.space)?.id ?? null);
      const owner = owners.get(ownerKey);
      if (owner && r.ref) add(this.bySpace, owner, r);
      if (r.worker) {
        workers.push([r.worker, r.ref]);
        this.workerOf.set(r.worker, r.ref);
      }
    }
    this.workerKey = JSON.stringify(workers);
  }

  newsKey(rows: Row[]) {
    let key = this.newsKeys.get(rows);
    if (key === undefined) {
      key = JSON.stringify(newsKey(rows));
      this.newsKeys.set(rows, key);
    }
    return key;
  }

  newsIndex(rows: Row[]) {
    let index = this.newsIndexes.get(rows);
    if (!index) {
      // Only news fields, no task prompts, requests or action receipts.
      index = CV.newsTaskIndex(rows.map(r => [r.ref, {
        ref: r.ref, folder: r.folder, id: r.id, slug: r.slug, key: r.key,
        title: r.title, summary: r.summary, status: r.section,
        started: r.started, ready_at: r.ready_at, done_at: r.done_at,
        machine: r.machine, duplicate: r.duplicate, folderCollision: r.folderCollision,
      }]));
      this.newsIndexes.set(rows, index);
    }
    return index;
  }

  mentions(rows: Row[]) {
    let index = this.mentionIndexes.get(rows);
    if (!index) {
      const tasks = rows.map(r => ({ref:r.ref,id:r.id,taskId:taskId(r),title:r.title,folder:r.folder}));
      index = { key: JSON.stringify(tasks.map(r => [r.ref,r.id,r.taskId,r.title,r.folder])), match: mentionMatcher(tasks) };
      this.mentionIndexes.set(rows, index);
    }
    return index;
  }

  folder(machine: string | null, folder: string | undefined) {
    return this.byFolder.get(machine)?.get(folder) ?? [];
  }
}

export class Compat {
  /** another machine's key -> the name people read for it (who sent a message: core/chat-view.js fromName) */
  machineNames = new Map<string, string>();
  /** chat key -> terminal address, from the last build */
  features: WebFeatures | null = null;
  codexQuestions: CodexQuestions | null = null;
  /** The existing task/space/Feature scope, independently checked against this live terminal. */
  codexQuestionBinding(t:any,terminals:Iterable<any>) {
    const rows=this.rows.filter(r=>!r.machine&&r.worker===t.address&&liveTaskTerminal(t,{machine:null,slug:r.slug,id:r.id},r));
    if(rows.length!==1)return null;
    const row=rows[0],space=taskOwner(this.spaceList,null,row.space);
    if(!space)return null;
    const candidates=[...terminals].filter(k=>k.address!==t.address&&!k.address.includes('/')&&k.state==='live'&&kindOfTerm(k)&&
      (row.feature ? k.labels?.['herdr.role']==='feature'&&k.labels?.['herdr.feature']===row.feature&&
        bareSpace(k.labels?.['herdr.coordinator.space']??k.labels?.['herdr.space'])===bareSpace(row.space)
        : k.address===space.assistant));
    // Ambiguous or unavailable owners get no copied card. The scheduler's
    // authoritative parent_for still owns automatic news delivery.
    const owner=candidates.length===1?candidates[0].address:undefined;
    return {task:{slug:row.slug,id:row.id,ref:row.ref,title:row.title,space:bareSpace(row.space),feature:row.feature??null},owner};
  }
  private chats = new Map<string, string>();
  /** task id -> where herdr-task finds it */
  private worktreeScopes = new Map<string, string>();
  worktreeScope(id: string) { return this.worktreeScopes.get(id); }
  private tasks = new Map<string, { ref: string; folder: string; machine: string | null; key: string; pin: string; actionError?: string; where: Where; featureOwner?: any }>();

  verifyTaskRead: ((row:any)=>Promise<boolean>) | null = null;
  taskOf(id: string) { return this.tasks.get(id) ?? null; }
  taskRow(id:string) { const found=this.rows.filter(r=>taskId(r)===id);return found.length===1?found[0]:null; }
  taskByScope(machine: string | null, folder: string, ref: string) {
    const found = [...this.tasks.values()].filter(t=>t.machine===machine && t.folder===folder && t.ref===ref);
    return found.length===1 ? found[0] : null;
  }

  private rows: Row[] = [];
  private indexedTasks: ChatTasks | null = null;
  private chatTasks() {
    if (!this.indexedTasks || this.indexedTasks.rows !== this.rows || this.indexedTasks.spaces !== this.spaceList)
      this.indexedTasks = new ChatTasks(this.rows, this.spaceList);
    return this.indexedTasks;
  }
  /** the artifacts' registries as herdr-artifact lists them (versions with who published them), for a chat's publishes */
  private rawArts: any[] = [];
  /** the artifact ids each chat log says were published (service/task-logs.ts), set by main */
  taskLogs: { ids(path: string): string[]; error?(path:string):string|undefined } | null = null;
  private spaceList: Space[] = [];
  /** A space by its id: its folder and machine. */
  spaceOf(id: string) { const s = this.spaceList.find((x) => x.id === id); return s ? { id: s.id, folder: s.folder, machine: s.machine ?? null,...(s.readError ? {readError:s.readError} : {}) } : null; }
  /** Every space: its folder and machine (the worktree dialog's "open" marks). */
  private guardedNativeTab(t:any) {
    return t.nativeFeature===true||(t.terminals??[]).some((a:string)=>{
      const k=(this as any).terminalsOf?.(a), labels=k?.labels??{};
      return !!labels['herdr.feature.start']||(a.includes('/')&&labels['herdr.role']==='feature'&&!labels['herdr.task']);
    });
  }
  nativeFeatureTab(tab:string) { return this.spaceList.some(s=>(s.tabs??[]).some((t:any)=>t.id===tab&&this.guardedNativeTab(t))); }
  allSpaces() { return this.spaceList.map((s) => ({ id: s.id as string, folder: s.folder as string, machine: (s.machine ?? null) as string | null, ...((s as any).own ? { own: true } : {}) })); }

  /** The same scope used to project news and copied worker requests. */
  private chatScope(key: string, t: any, machine: string | null) {
    if (featureChat(key)) { const scope=this.features?.taskScope(key); return { space: scope?.space ?? null, spaceRows: scope ? this.featureRows(scope) : [] }; }
    const labels = t?.labels ?? {};
    const feature = key.startsWith("t:") && labels["herdr.role"] === "feature" && !labels["herdr.task"] ? labels["herdr.feature"] : null;
    // Generic web terminal Chat is not a verified linked Feature route.
    // Stage 4 supplies verifiedFeatureTaskScope to featureRows instead.
    if (feature && labels["herdr.feature.start"]) return { space: null, spaceRows: [] };
    const owner = feature ? labels["herdr.coordinator.space"] ?? labels["herdr.space"] : null;
    const space = key.startsWith("p:") ? key.slice(2).replace(":", "/") : taskOwner(this.spaceList, machine, owner)?.id ?? null;
    const rows = space ? this.chatTasks().bySpace.get(space) ?? [] : [];
    const spaceRows = feature ? rows.filter(r => scopedTask({kind:"feature",machine,space,feature},r)) : rows;
    return { space, spaceRows };
  }

  /** Rows for a fresh verifiedFeatureTaskScope. Read-only projection;
   * remote copied requests still need drill-in to the exact worker. */
  featureRows(scope: any) {
    if (!scope?.featureOwner || scope.kind !== "feature") return [];
    return this.rows.filter(r => r.ref && scopedTask(scope,r));
  }

  /** A selected worker's helper rows belong to its exact current task and machine. */
  private helperTaskOf(addr: string | null | undefined, terminal: any) {
    const key = terminal?.labels?.["herdr.task"];
    if (!addr || !key) return null;
    return this.rows.find(r => r.worker === addr && (r.machine ?? null) === addressMachine(addr) && `${r.slug}#${r.id}` === key) ?? null;
  }

  /** Snapshot dependencies for a watched chat, not its complete task records.
   *  Sender names can refer to workers outside the current space; keep those
   *  exact address bindings, but no worker reports or terminal statuses. */
  taskChatKey(key: string, reader: any, t: any) {
    const { spaceRows } = this.chatScope(key, t, reader.machine ?? null);
    const addresses = new Set([this.addrOf(key), ...spaceRows.map(r => r.worker)]);
    const index = this.chatTasks();
    // These are the same serialized fields as before. Snapshot-local task
    // metadata can be prepared once; dynamic helpers/secrets are read afresh.
    const helpers = (this.helperTaskOf(this.addrOf(key), t)?.subagents ?? []).map((h: any) => [h.address, h.status, h.ended]);
    const secrets = this.activeSecrets().filter(a => addresses.has(a.address));
    const fields = [index.newsKey(spaceRows), index.mentions(this.mentionRows(key)).key, index.workerKey,
      JSON.stringify(helpers), JSON.stringify(secrets), String(this.codexQuestions?.snapshot().revision??0)];
    return `[${fields.join(",")}]`;
  }

  /** The tasks a chat's messages can mention (#HAT-1): its folder's, on its machine, as the window's chat has them. */
  private mentionRows(chatKey: string) {
    if (featureChat(chatKey)) return this.featureRows(this.features?.taskScope(chatKey));
    const index = this.chatTasks();
    const t = chatKey.endsWith("/worker") ? index.byId.get(chatKey.slice(0, -7)) : null;
    const s = !t ? index.byPlace.get(chatKey) : null;
    return index.folder(t ? t.machine ?? null : s?.machine ?? null, t ? t.folder : s?.folder);
  }

  tasksFor(chatKey: string) {
    const rows = this.mentionRows(chatKey);
    if (featureChat(chatKey)) return rows.map(r=>({ref:r.ref,id:r.id,taskId:taskId(r),title:r.title,folder:r.folder,state:r.section}));
    return rows
      .map((r) => ({ ref: r.ref, id: r.id, taskId: taskId(r), title: r.title, status_text: r.sub ?? r.section, why: r.why, folder: r.folder, prompt: r.prompt, state: r.section }));
  }

  /** The person's shared choices (service/store.ts, its document) and their values now, set by main. */
  shared: { value(key: string): any; set(key: string, value: unknown): Promise<unknown> } | null = null;
  host = "";

  /** A machine's health and plan limits (service/machines.ts), set by main. */
  machineStats: ((m: string | null) => any) | null = null;

  /** The model menu and restarts (service/agents.ts), set by main. */
  /** The agent Shepherdr settings choose for a space's Assistant (main.ts: Settings.role), for a start from the web. */
  assistantPick: ((space: string) => any) | null = null;
  assistantInstructions: ((space:string)=>string) | null = null;
  agents: { info(addr: string, reader: any): Promise<unknown>; restart(addr: string, reader: any, pick: any): Promise<string>; choices(machine: string | null): Promise<unknown>; ownDefaults(): Promise<{ claude: unknown; codex: unknown }> } | null = null;

  /** Agents' secret asks (service/secrets.ts), set by main. */
  secrets: { asks(): { address: string; name: string; why: string }[] } | null = null;

  // Secret labels have no recorded timestamp. Remember when the service first
  // saw each active request, rather than moving its card on every projection.
  private secretTimes = new Map<string, number>();
  private operating(address:string) {
    const asks=this.asks?.of?.(address)??[];
    return !!asks.length&&asks.every(a=>permissionActivity(a.approval,a.stale,!!a.machine));
  }
  private attentionTimes = new Map<string, number>();
  private activeSecrets() {
    const asks = this.secrets?.asks() ?? [];
    const next = new Map<string, number>();
    const out = asks.map(a => {
      const id = `secret:${a.address}:${a.name}`;
      const at = this.secretTimes.get(id) ?? Date.now();
      next.set(id, at);
      return { ...a, id, at };
    });
    this.secretTimes = next;
    return out;
  }

  /** A secret ask as 2.1's masked card: kept for this space, this machine, or Everywhere. */
  secretAsk(a: { address: string; name: string; why: string }) {
    const t: any = (this as any).terminalsOf?.(a.address);
    const sp = ["herdr.space", "herdr.task.space", "herdr.coordinator.space"].map((k) => t?.labels?.[k]).find(Boolean);
    const m = a.address.includes("/") ? a.address.split("/")[0] : "";
    return { id: `secret:${a.address}:${a.name}`, name: a.name, ...(a.why ? { why: a.why } : {}),
      levels: [...(sp ? [{ id: `p:${m}:${sp}`, label: "This space" }] : []), { id: `m:${m}`, label: m || "This computer" }, { id: "all", label: "Everywhere" }] };
  }

  /** The reader of a chat someone follows now (service/chats.ts), set by main. */
  reader: ((addr: string) => any) | null = null;
  refreshChat: ((addr: string, historyKey?: string) => Promise<void>) | null = null;

  /** This machine's artifacts (service/artifacts.ts), set by main: notes and answers go through it. */
  artifacts: { say(id: string, v: number, text: string, spot?: string, machine?: string | null): Promise<unknown> } | null = null;

  /** Open hook asks (service/asks.ts), set by main: they show as cards in their chat and in Needs you. */
  asks: { of(terminal: string): any[]; open: Map<string, any>; information?: Asks['information']; observe?: Asks['observe']; permissionOperation?: Asks['permissionOperation'] } | null = null;

  /** A hook ask as 2.1's question card (core/asks.js words: a permission, a plan, or a question). */
  question(a: any, key: string): Question {
    const w = a.words, freshness = { ...(a.stale ? { inventoryStale: true } : {}), ...(a.inventoryRevision ? { inventoryRevision: a.inventoryRevision } : {}) };
    if (w.kind === "questions") {
      const binding={...(a.questionRevision?{questionRevision:a.questionRevision}:{}),...(a.question?{questionRequest:a.question}:{})};
      if(w.terminalOnly||!w.questions?.length)return {...freshness,...binding,id:a.id,title:"Answer in Terminal",kind:"Question",to:key,choices:[],terminal:true,terminalOnly:true,noNote:true};
      const q = w.questions[0];
      const choices = (x: any) => x.options.map((o: any) => ({ label: o.name, ...(o.description ? { description: o.description } : {}), ...(o.recommended ? { recommended: true } : {}), ...(o.preview ? { preview: o.preview } : {}) }));
      // several questions: one card with a step for each, then one to check the answers (3.0's card)
      if (w.questions.length > 1)
        return { ...freshness,...binding, id: a.id, title: `${w.questions.length} questions`, kind: "Question", to: key, choices: [], other: true,
          parts: w.questions.map((x: any) => ({ title: x.text, header: x.header || undefined, multi: x.multi, choices: choices(x) })) };
      return { ...freshness,...binding, id: a.id, title: q.text, kind: "Question", to: key, multi: q.multi, other: true, choices: choices(q) };
    }
    // the request word for word in a code block whose fence no run of backticks in it can close; one too long to show
    // whole says so (and can't be allowed from here: service/asks.ts)
    const fence = "`".repeat(Math.max(3, ...[...String(w.detail ?? "").matchAll(/`+/g)].map((m) => m[0].length + 1)));
    // cut short: the window's card's words (mods/chat cards.js)
    const cut = "\n\nSome of it is too long for the chat; the terminal shows it all.";
    const detail = w.detail ? `${fence}text\n${w.detail}\n${fence}${w.cut ? cut : ""}` : undefined;
    return w.kind === "plan"
      ? { ...freshness, id: a.id, title: w.title, kind: "Plan", to: key, plan: `${w.detail ?? ""}${w.cut ? cut : ""}`, choices: [{ label: "Approve" }, { label: "Keep planning" }], noteRequiredFor: 1 }
      : { ...freshness, id: a.id, title: w.title, kind: "Question", to: key, approval: a.approval ?? permissionStatus(a.req, undefined), requestHash: requestHash(a.req), permissionLocal: !a.machine, ...(detail ? { plan: detail } : {}), choices: [{ label: "Allow" }, { label: "Deny" }] };
  }
  last: Snapshot | null = null;
  /** chat key -> the files its messages show (a chat's images): the only ones /api/file serves for it */
  files = new Map<string, Set<string>>();
  fileOf(key: string, path: string) { return (!featureChat(key)||this.features?.addr(key))&&this.files.get(key)?.has(path) ? path : null; }
  /** agent address -> what pages sent it lately (service/actions.ts): a message waiting in its CLI's queue is known
   *  again by its words, and shows with the page's id and files */
  sends = new Map<string, Sent[]>();
  noteSend(addr: string, s: Sent) {
    this.sends.set(addr, [...(this.sends.get(addr) ?? []).filter((x) => x.cid !== s.cid && Date.now() - x.at < 30 * 60_000), s].slice(-20));
  }

  addrOf(key: string) { return featureChat(key) ? this.features?.addr(key) ?? null : this.chats.get(key) ?? null; }

  /** Human questions retain the asking address, including the exact ordinary
   * Worker copied into its Assistant's chat. A generic/native Feature
   * route is never a substitute for its verified owner-specific transport. */
  canAnswerQuestion(key:string,address:string) {
    if(featureChat(key))return false;
    const addr=this.addrOf(key);
    if(!addr||addr.startsWith("log:"))return false;
    if(/\/(worker|Agent)$/.test(key)&&this.taskOf(key.replace(/\/(worker|Agent)$/,""))?.featureOwner)return false;
    const t=(this as any).terminalsOf?.(addr),target=(this as any).terminalsOf?.(address);
    if([t,target].some(k=>k?.labels?.["herdr.feature.start"]||k?.labels?.["herdr.feature.binding"]))return false;
    if(addr===address)return true;
    if(addressMachine(addr)!==addressMachine(address))return false;
    const {spaceRows}=this.chatScope(key,t,addressMachine(addr));
    return spaceRows.filter(r=>r.worker===address&&r.ref&&!r.featureOwner).length===1;
  }

  snapshot(input: { host: string; user: string; machines: { name: string; here: boolean; state: string; coreId?: string }[]; spaces: Space[]; sections: any[]; rows: Row[]; artifacts?: any[]; settings?: SettingSection[]; off?: string[]; offPlugins?: string[]; automations?: any[]; taskReads?: Snapshot["taskReads"]; spaceReads?: Snapshot["spaceReads"]; artifactReads?: Snapshot["artifactReads"] }): Snapshot {
    const { host, spaces } = input;
    // Collision flags belong to this projection. The Model's rows also back
    // the legacy view source; decorating them must not change that payload
    // after publication, including while its JSON is deferred for no clients.
    const rows = input.rows.map(row => ({ ...row }));
    this.worktreeScopes = new Map();
    const core = (machine: string | null) => input.machines.find(m => machine ? !m.here && m.name === machine : m.here)?.coreId ?? null;
    const spaceScope = (s: Space) => JSON.stringify([core(s.machine ?? null), s.id, s.folder]);
    for (const s of spaces) this.worktreeScopes.set(`space:${s.id}`, spaceScope(s));
    this.host = host;
    this.rows = rows;
    this.indexedTasks = null;
    this.rawArts = input.artifacts ?? [];
    this.spaceList = spaces;
    this.features?.observe(spaces,input.machines);
    const chats = new Map<string, string>();
    this.machineNames = new Map();
    const machines: Machine[] = input.machines.map((m) => {
      // named as the window's sidebar names it: the person's name for it, else its own; this computer "This computer"
      const key = m.here ? host : m.name, look = (this.shared?.value("spaces-chat") ?? {}).machines?.[m.here ? "" : m.name] ?? {};
      if (!m.here) this.machineNames.set(m.name, machineLabel(m.name, look.name));
      return { id: `m:${key}`, coreId: m.coreId, machine: key, name: machineLabel(m.here ? null : m.name, look.name), ownName: m.here ? "This computer" : m.name, ...(look.icon ? { emoji: look.icon } : {}), status: m.state === "connected" ? "idle" : "off", ...(m.here ? { here: true } : {}), ...(m.state === "connecting" ? { connecting: true } : {}), ...(this.machineStats?.(m.here ? null : m.name) ?? {}) } as Machine;
    });
    // The list's canonical folder and the owning space are independent.
    // A deleted recorded owner is not replaced by a space working in that folder.
    const ownerOfRow = new Map<Row, string>();
    const placeOf = (r: Row): string => {
      const owner = ownerOfRow.get(r);
      if (owner !== undefined) return owner;
      const resolved = taskOwner(spaces, r.machine, r.space)?.id ?? "";
      ownerOfRow.set(r, resolved);
      return resolved;
    };
    const placeName = (r: Row) => places.find(p => p.id === placeOf(r))?.name ?? r.list ?? "";

    const places: Place[] = spaces.map((s) => {
      const key = placeKey(s.id);
      if (s.assistant) chats.set(key, s.assistant);
      // its other tabs: each tab's first terminal, opened by the key t:<address> (the Assistant's tab is its chat)
      // (3.0's tab bar: its id, its name as the bar shows it, what runs in it, its status and folder)
      const named = (n: unknown) => typeof n === "string" && !!n && !/^tb\d+$/.test(n);
      const shortHome = (p: string | null | undefined) => (!p ? "" : s.machine ? p : p === HOME ? "~" : p.startsWith(HOME + "/") ? `~${p.slice(HOME.length)}` : p);
      const stateOf = (k: any) => (k?.status?.state==="blocked"&&this.operating(k.address) ? "working" : ["working", "blocked", "done", "idle"].includes(k?.status?.state) ? k.status.state : "idle");
      // which of the machine's known agents a terminal runs (the window's entryFor), by the window's machines.stats
      const known: any[] = (this.shared?.value("machines.stats") as any)?.[s.machine ?? ""]?.agents ?? [];
      const base = (v: unknown) => String(v ?? "").split(/[\\/]/).pop();
      const agentIn = (k: any) => {
        const e = known.find((a) => a.key === k?.labels?.["herdr.agent"]) ?? known.find((a) => Array.isArray(a.run) && base(a.run[0]) === base(k?.foreground?.argv?.[0] ?? k?.argv?.[0]));
        return e ? { key: e.key as string, name: e.name as string } : null;
      };
      const tabs:any[] =(s.tabs ?? []).filter((t:any)=>!this.guardedNativeTab(t)).map((t: any) => ({ id: t.id, raw: t.name, addr: (t.terminals ?? [])[0] })).filter((t: any) => t.addr && t.addr !== s.assistant)
        .map((t: any) => {
          const k: any = (this as any).terminalsOf?.(t.addr), cli = kindOfTerm(k), agent = agentIn(k);
          chats.set(`t:${t.addr}`, t.addr);
          const prog = cli ? CLI_NAMES[cli] ?? cli : agent?.name ?? null;
          const reviewScope = !s.machine && !k?.labels?.["herdr.feature.start"] && k?.labels?.["herdr.role"] === "feature" && k.labels["herdr.feature"] && !k.labels["herdr.task"] ? { kind: "feature" as const,
            feature: k.labels["herdr.feature"], space: k.labels["herdr.coordinator.space"] ?? k.labels["herdr.space"] ?? s.id,
            machine: s.machine ?? null, folder: s.folder, name: t.raw || "Feature" } : undefined;
          return { reviewScope, id: t.id, name: (MNc as any).tabName(named(t.raw) ? t.raw : "", prog), named: named(t.raw), term: `t:${t.addr}`,
            ...(cli ? { cli } : {}), ...(agent || cli ? { agent: agent?.key ?? cli } : {}), state: stateOf(k), where: shortHome(k?.foreground?.cwd ?? k?.cwd),
            // what its pane header calls it: the agent, else the program in front, else its title
            prog: prog ?? (k?.foreground?.name || k?.title || "Shell") };
        }).filter(Boolean);
      const featureCatalog=this.features?.listing(s.id);
      if(featureCatalog) { for(const tab of this.features!.tabs(s.id)){ tabs.push(tab); const address=this.features!.addr(tab.term);if(address)chats.set(tab.term,address); } }
      // the Assistant's own tab (first in the bar): the tab its terminal or chat is in
      const ak: any = s.assistant ? (this as any).terminalsOf?.(s.assistant) : null;
      const atLabel = ak?.labels?.["herdr.coordinator.tab"] ?? ak?.labels?.["herdr.tab"];
      const own = (s.tabs ?? []).find((t: any) => (t.terminals ?? []).includes(s.assistant) || (atLabel && (t.id === atLabel || t.id === `${s.machine}/${atLabel}`)));
      const assistantTab = { ...(own ? { id: own.id } : {}), name: named(own?.name) ? own.name : "Assistant", named: named(own?.name), state: s.assistant ? stateOf(ak) : "idle", live: !!s.assistant, ...(kindOfTerm(ak) ? { cli: kindOfTerm(ak) } : {}),
        ...(agentIn(ak) || kindOfTerm(ak) ? { agent: agentIn(ak)?.key ?? kindOfTerm(ak) } : {}) };
      const name = spaceName(s, { home: s.machine ? null : HOME, repo: s.git?.name ?? null });
      // what 3.0's pane header says under it: "Assistant · Claude Code" (just "Assistant" until it has started), and the
      // folder it works in, home shortened to ~
      const kind = s.assistant ? kindOfTerm((this as any).terminalsOf?.(s.assistant)) : null;
      const header = `Assistant${kind ? ` · ${CLI_NAMES[kind] ?? kind}` : ""}`;
      const where = s.machine ? s.folder : s.folder === HOME ? "~" : s.folder.startsWith(HOME + "/") ? `~${s.folder.slice(HOME.length)}` : s.folder;
      // the folder the header shows, as the window's (mods/pane-chat): where its Assistant works now, home as ~ (another
      // machine's too, as its own window shows it); the space's folder until it has one
      const live = ak?.foreground?.cwd ?? ak?.cwd;
      const cwd = live ? (s.machine ? SPc.tilde(live) : shortHome(live)) : null;
      return { id: s.id, worktreeScope: spaceScope(s), ...(featureCatalog?{featureCatalog}:{}), reviewScope: { kind: "space" as const, space: s.id, folder: s.folder, machine: s.machine ?? null, name }, name, ...(!s.name || s.name === "~" ? { unnamed: true } : {}), ...(s.icon ? { emoji: s.icon } : {}),...(s.git ? { git: s.git.linked ? "linked" : "main", repo: s.git.repo, gitName: s.git.name, branch: s.git.branch ?? null } : {}), ...(s.git?.linked ? { worktree: true } : {}), machine: s.machine ?? host, level: 0, status: s.readError ? "off" : AGENT[s.assistantStatus==="blocked"&&s.assistant&&this.operating(s.assistant)?"working":s.assistantStatus] ?? "idle", mode: s.autopilot ? "autopilot" : "regular", chat: key, header, where, ...(cwd ? { cwd } : {}), assistantTab, ...(s.pilot ? { pilot: headerPilot(s.pilot) } : {}),store: artifactStore(s as any), ...((s as any).changedAt ? { changedAt: (s as any).changedAt } : {}),...(tabs.length ? { tabs } : {}) };
    });

    // every agent's own helper agents (SHEP-54): their chats open by t:<address>, as a tab's
    for (const k of (this as any).terminalsAll?.() ?? []) if (isHelper(k)) chats.set(`t:${k.address}`, k.address);
    // Qualify colliding refs by folder, and refuse the ambiguous legacy identity.
    const refs = new Map<string, number>(), folders = new Map<string, Set<string>>();
    for (const r of rows) {
      const key = `${r.machine ?? ""}:${r.ref}`, folder = JSON.stringify([r.machine ?? null, r.folder]);
      refs.set(key, (refs.get(key) ?? 0) + 1);
      if (!folders.has(folder)) folders.set(folder, new Set());
      folders.get(folder)!.add(r.slug);
    }
    for (const r of rows) {
      r.duplicate = (refs.get(`${r.machine ?? ""}:${r.ref}`) ?? 0) > 1;
      r.folderCollision = !!r.folderCollision || folders.get(JSON.stringify([r.machine ?? null, r.folder]))!.size > 1;
    }
    this.indexedTasks = null;
    this.tasks = new Map(rows.map((r) => [taskId(r), { ref: r.ref, folder: r.folder, machine: r.machine ?? null, key: `${r.slug}#${r.id}`, pin: r.pinKey ?? r.key,
      actionError: r.folderCollision ? "Multiple task lists use this folder. Task actions are unavailable." : undefined, featureOwner:r.featureOwner??undefined,
      where: { folder: r.worktree, machine: r.machine ?? null, base: r.base, start: r.start, branch: r.branch, pr: r.pr } }]));
    // one older than 10 minutes was left by a quit (as the window reads it)
    const acc = this.shared?.value("tasks.accepting") ?? {};
    const accepting = (r: Row) => { const at = acc?.[`${r.machine ?? ""}:${r.folder}:${r.ref}`]; return typeof at === "number" && Date.now() - at < 600000; };
    const tasks: Task[] = rows.filter((r) => r.section !== "done" || (r.done_at && Date.now() - r.done_at < 7 * 86400000)).map((r) => {
      const id = taskId(r);
      const scope = JSON.stringify([core(r.machine ?? null), r.sourceScope ?? null, r.folder, r.slug, r.id, r.created ?? null, r.worktree, r.base, r.start, r.branch, r.pr ?? null]);
      this.worktreeScopes.set(id, scope);
      if (r.worker) chats.set(`${id}/worker`, r.worker);
      else if (r.lastLog) chats.set(`${id}/worker`, `log:${r.machine ?? ""}|${r.lastLog.kind}|${r.lastLog.path}`);
      const artifactLogIds = r.machine ? [] : (r.logs ?? []).flatMap((p:string) => this.taskLogs?.ids(p) ?? []);
      // The task scheduler's state stays authoritative for task actions.
      // The permission reader can give its blocked row a more precise
      // display reason without presenting checking as a manual decision.
      const workerAsks = r.section === "needs" && r.needs === "asks" && r.worker ? this.asks?.of(r.worker) ?? [] : [];
      const otherWaiting=(r.agents??[]).some((a:any)=>!!a.address&&a.address!==r.worker&&!a.ended&&(this as any).terminalsOf?.(a.address)?.status?.state==="blocked"&&!this.operating(a.address));
      const operation=!otherWaiting&&workerAsks.length&&workerAsks.every(a=>permissionActivity(a.approval,a.stale,!!a.machine));
      const section=operation?"working":r.section;
      const askSub = workerAsks.some(a=>a.stale) ? "Request not verified" : operation ? workerAsks[0].approval.text : r.sub;
      const artifactLogError = !r.machine && this.taskLogs?.error && (r.logs ?? []).map((p:string)=>this.taskLogs!.error!(p)).find(Boolean);
      const t: Task = {
        ...(artifactLogError ? {artifactReadError:artifactLogError} : {}),
        id, worktreeScope: scope, ...(r.folderCollision ? {actionError:"Multiple task lists use this folder. Task actions are unavailable."} : {}), ...(r.readError ? {readError:r.readError} : {}), ...(r.readRevision ? {readRevision:r.readRevision} : {}), ref: r.ref, taskKey:`${r.slug}#${r.id}`, feature: r.feature ?? undefined, featureOwner: r.featureOwner ?? undefined, reviewMachine: r.machine ?? null, reviewSpace: placeOf(r) || r.space || undefined, name: r.title, status: SECTION[section] ?? "todo", place: placeOf(r), listName: placeName(r), age: r.started ? ago(r.started, false) : "",
        state: section, on: r.machine ?? host, created: "", ...(r.folder ? { taskFolder: r.folder } : {}),
        // its latest news (ms), as Jump orders tasks newest first
        at: Math.max(0, ...[r.done_at, r.ready_at, r.started].filter((x: unknown): x is number => typeof x === "number")),
        ...(askSub ? { sub: askSub } : {}),
        ...(r.usage ? { usage: r.usage } : {}),
        // its worker's own helper agents (SHEP-54), named in its detail's header; each one's row is over its chat's box
        ...(r.subagents?.length ? { subagents: r.subagents.map((x: any) => ({ chat: `t:${x.address}`, title: x.title, status: x.status, at: x.at, ...(x.ended ? { ended: x.ended } : {}) })) } : {}),
        // the window's Accept card accepting it now (shared "tasks.accepting", mods/accept-card): "Accepting…"
        ...(accepting(r) ? { accepting: true } : {}),
        // the minutes left under a Working row's dot, as the window writes them (core/tasks.js leftOf: "6m", "<1m", "2h")
        ...(r.left ? { left: r.left } : {}),
        ...(r.scheduled_for ? { startsAt: r.scheduled_for } : {}),
        ...(r.done_at ? { doneAt: r.done_at } : {}),
        // it ran (an agent once started): never "hasn't started", its summary when its chat is gone (SHEP-26)
        ...(r.started ? { started: r.started } : {}), ...(r.summary ? { summary: r.summary } : {}), ...(r.details ? { details: r.details } : {}),
        ...(r.planning ? { planning: r.planning } : {}),
        ...(r.pr ? { pr: { number: r.pr.number, url: r.pr.url } } : {}),
        ...(r.branch ? { branch: r.branch } : {}), ...(r.base ? { base: r.base } : {}),
        // its Artifacts tab (SHEP-60): its proof first, then newest first; its chat logs as the fallback (this machine's)
        ...((arts) => (arts.length ? { artifacts: arts } : {}))(taskArtifacts(this.rawArts, { ref: r.ref, folder: r.folder, key: `${r.slug}#${r.id}`, folderCollision:r.folderCollision, machine: r.machine ?? null, agents: r.agents, proof: r.proof },
          artifactLogIds)),
        ...(r.proof ? { proof: r.proof } : {}),
        // the task's browser (agent-browser), relayed for this machine's tasks
        ...(r.machine ? { browser: { ready: false, hint: `This task runs on ${r.machine}. Its browser can be watched only from that machine's Herdr for now.` } } : { browser: { ready: true } }),
        ...(r.pinned ? { pinned: 1 } : {}),
        ...(r.archived ? { archived: r.done_at ?? 1 } : {}),
        // what its agent last said, as the window's task header (mods/chat/panel.js reportLine): working, its words (a
        // provider retry's line first) and minutes left; needing you, frozen with the % it stopped at
        ...(r.said ? { report: { msg: r.section === "working" && r.why ? r.why : r.said.text, ...(r.said.done != null ? { progress: r.said.done } : {}),
          ...(r.said.left != null && !r.said.paused ? { eta: r.said.left } : {}), ...(r.said.paused ? { paused: true } : {}) } }
          : r.section === "working" && r.why ? { report: { msg: r.why, ...(r.pct != null ? { progress: r.pct } : {}) } } : {}),
        ...(r.worker ? { agent: { chat: `${id}/worker`, role: "worker", cli: "claude", status: section === "needs" ? "need" : "work", running: true, age: "", note: "" } } : {}),
        ...(!r.worker && r.lastLog ? { agent: { chat: `${id}/worker`, role: "worker", cli: r.lastLog.kind, status: "idle", running: false, age: "", note: "" } } : {}),
      };
      return t;
    });

    const attentionTimes = new Map<string, number>();
    const attentionAt = (key: string, recorded?: number) => {
      const at = recorded ?? this.attentionTimes.get(key) ?? Date.now();
      attentionTimes.set(key, at);
      return at;
    };
    const needs: Need[] = [
      ...rows.filter((r) => r.section === "needs" && !r.archived).map((r) => ({ id: "attention", chat: `${taskId(r)}/worker`, place: placeOf(r), task: taskId(r), at: attentionAt(`${taskId(r)}/worker`, r.started), text: r.sub ?? "" })),
      ...spaces.filter((s) => s.assistantStatus === "blocked").map((s) => ({ id: "attention", chat: placeKey(s.id), place: s.id, at: attentionAt(placeKey(s.id)), text: "Waits for you" })),
    ];

    this.attentionTimes = attentionTimes;

    // hook asks waiting on the person: each a Need with its card
    const keyOf = new Map([...chats].map(([k, a]) => [a, k]));
    const processing = new Set<string>();
    for (const a of this.asks?.open.values() ?? []) {
      const key = keyOf.get(a.terminal);
      if (!key) continue;
      if (permissionActivity(a.approval,a.stale,!!a.machine)) { processing.add(key); continue; }
      const task = key.endsWith("/worker") ? key.slice(0, -7) : undefined;
      const place = task ? tasks.find((x) => x.id === task)?.place ?? "" : places.find((p) => p.chat === key)?.id ?? "";
      needs.push({ id: a.id, chat: key, place, ...(task ? { task } : {}), at: a.at, question: this.question(a, key) });
    }

    for (const a of this.activeSecrets()) {
      const key = keyOf.get(a.address);
      if (!key) continue;
      const task = key.endsWith("/worker") ? key.slice(0, -7) : undefined;
      const place = task ? tasks.find((x) => x.id === task)?.place ?? "" : places.find((p) => p.chat === key)?.id ?? "";
      needs.push({ id: `secret:${a.address}:${a.name}`, chat: key, place, ...(task ? { task } : {}), at: a.at, secret: this.secretAsk(a) });
    }

    // 'attention' is an agent waiting with no card: one whose chat has a card (its question, a secret) needs you once,
    // not twice (one toast, one alert, one in the counts)
    const carded = new Set(needs.filter((x) => x.id !== "attention").map((x) => x.chat));
    for (let i = needs.length - 1; i >= 0; i--) if (needs[i].id === "attention" && (carded.has(needs[i].chat) || processing.has(needs[i].chat))) needs.splice(i, 1);

    const pinned = spaces.filter((s) => s.pinned).map((s) => s.id);
    const sections: Section[] = [
      ...(pinned.length ? [{ id: "pinned", name: "Pinned", spaces: pinned }] : []),
      ...input.sections.map((x: any) => ({ id: `s:${x.id}`, name: x.name, ...(x.icon ? { emoji: x.icon } : {}), machine: x.machine ?? host, spaces: x.spaces ?? [] })),
    ];

    const { last, read } = unreadMarks(spaces, placeKey);

    // Notify (3.0's All / Needs me / Off): a row per space's level and Everywhere, as 2.1's Settings and space menu read it
    const n = this.shared?.value("notify") ?? {};
    const level = (s: Space) => spaceLevel(n, s.id), parent = (s: Space) => machineLevel(n, machineOfSpace(s.id));
    const notify: SettingSection[] = [
      { name: "Notify", level: "all", rows: [{ label: "Notify", key: "notify", value: everywhereOf(n), options: [...NOTIFY], hint: STc.NOTIFY_ABOUT,
        // as the window's Everywhere: the spaces that set their own
        ...(spaces.some((s) => spaceOwn(n, s.id)) ? { others: spaces.filter((s) => spaceOwn(n, s.id)).map((s) => ({ id: s.id, name: places.find((p) => p.id === s.id)?.name ?? s.name })) } : {}) },
        // machines that set their own before machine scope went: still applied, shown with Reset (the window's)
        ...Object.entries((n as any).machines ?? {}).filter(([, v]) => NOTIFY.includes(v as string)).map(([m, v]) =>
          ({ label: STc.machineLabel(m), key: `notify.machine@${m}`, value: "", button: STc.RESET, hint: STc.notifyMachineAbout(v) }))] },
      // (push alerts on this phone or browser: the alerts plugin's part on top of this page, web/plugins/alerts/device.tsx)
      ...spaces.map((s) => {
        // "Inherited from Everywhere", or its machine's own set before
        const m = machineOfSpace(s.id), from = STc.fromWord(machineOwn(n, m) ? "machine" : "everywhere", m);
        return { name: "Notify", level: s.id, rows: [{ label: "Notify", key: "notify", value: level(s), options: [...NOTIFY], hint: STc.NOTIFY_ABOUT,
          ...(spaceOwn(n, s.id) ? { inherits: { value: parent(s), from } } : { from }) }] };
      }),
    ];


    this.chats = chats;
    const artifactOwnerOf = artifactOwnerIndex(rows);
    this.last = {
      terminalTransport: "core", taskReads: input.taskReads, spaceReads:input.spaceReads, artifactReads: input.artifactReads, name: "Shepherdr", host, user: input.user, places, machines, tasks, automations: automationsBySpace((input.automations ?? []).map(a => {
        if (!a.slug) return a;
        const hits = rows.filter(r => (r.machine ?? null) === (a.machine ?? null) && r.folder === a.folder && r.slug === a.slug && r.ref === a.last_task);
        return {...a, taskRoute: hits.length === 1 ? taskId(hits[0]) : null};
      }), spaces, (s) => places.find((p) => p.id === s.id)?.name ?? s.name), asks: {}, needs, settings: [...(input.settings ?? []), ...notify],
      artifacts: (input.artifacts ?? []).map((a) => artifactOf(a, spaces, (addr) => { const k = kindOfTerm((this as any).terminalsOf?.(addr)); return k ? CLI_NAMES[k] ?? k : null; }, artifactOwnerOf)),
      sections, last, read, off: input.offPlugins ?? [],
      // the Window page's look switches (shared keys the window reads too): the web follows the same ones
      look: lookOf((k) => this.shared?.value(k)),
      // Herdr's Files and Changes panels, as the window's tab bar offers them (unset: both)
      panels: Array.isArray(this.shared?.value("workspace.panels")) ? this.shared!.value("workspace.panels").filter((x: unknown) => x === "files" || x === "changes") : ["files", "changes"],
    };
    return this.last;
  }

  /** An Assistant's tasks' workers (its space's tasks with an agent), by the Assistant's address: [{ addr, ref }]. */
  workersOf(addr: string) {
    const key = [...this.chats].find(([k, a]) => a === addr && (k.startsWith("p:") || k.startsWith("t:")))?.[0];
    if (!key) return [];
    const t = (this as any).terminalsOf?.(addr);
    if (key.startsWith("t:") && addressMachine(addr)) return [];
    const {spaceRows} = this.chatScope(key,t,addressMachine(addr));
    return spaceRows.filter(r => r.worker && r.ref && !r.featureOwner)
      .map(r => ({ addr: r.worker as string, ref: r.ref as string }));
  }

  /** What the person asked an Assistant started from its chat (the window's data/chat-first/<slot>.txt), else null. */
  private firsts = new Map<string, { at: number; text: string | null }>();
  firstTask(t: any, addr?: string | null) {
    const safe = (s: string) => String(s).replace(/[^\w.-]/g, "_");
    const names = firstKeys({ labels: t?.labels, addr }).map((n: string) => join(appHome(), "data", "chat-first", `${safe(n)}.txt`));
    for (const f of names) {
      const was = this.firsts.get(f);
      if (was && Date.now() - was.at < 10_000) { if (was.text) return was.text; continue; }
      let text: string | null = null;
      try { text = readFileSync(f, "utf8"); } catch {}
      this.firsts.set(f, { at: Date.now(), text });
      if (text) return text;
    }
    return null;
  }

  /** A CLI's start screen (core/screens.js card) as a card that presses a choice on a tap. */
  screenQuestion(c: any, key: string, by?: { ref: string; title: string; chat: string }): Question {
    return { id: c.id, title: SCREEN.title(c.cli), kind: "Question", to: key, ...(c.words ? { screen: c.words } : {}), press: true,
      choices: (c.choices ?? []).map((x: any) => ({ label: x.label, ...(x.description ? { description: x.description } : {}) })), ...(by ? { by } : {}) } as Question;
  }

  private observedTimes = new WeakMap<object, { history: unknown; times: Map<string, number> }>();
  private observedAt(reader: any, id: string) {
    let entry = this.observedTimes.get(reader);
    if (!entry || entry.history !== reader.historyKey) {
      entry = { history: reader.historyKey, times: new Map() };
      this.observedTimes.set(reader, entry);
    }
    const at = entry.times.get(id) ?? Date.now();
    entry.times.set(id, at);
    if (entry.times.size > 128) entry.times.delete(entry.times.keys().next().value!);
    return at;
  }

  /** A followed conversation (core/chat-reader.js) as 2.1's Chat. A run of tool calls (3.0's tools row) is 2.1's turn
   *  rows: the first three, then "N more" (activity()). */
  chat(key: string, reader: any, t: any): Chat {
    const messages: Message[] = [];
    let at = 0;
    const items: any[] = reader.conv?.items ?? [];
    const discard = !featureChat(key) && !t?.labels?.["herdr.feature.binding"] && reader.kind === "codex" && reader.historyMode === "paginated" && !reader.pinned && t?.state === "live"
      ? CL.discardableTurn(reader.records, AGc.sessionOf("codex", reader.path)) : null;
    const machine = reader.machine ?? null;
    const scopedWorker=!!t?.labels?.['herdr.feature.binding'];
    const st = typeof t?.status === "string" ? t.status : t?.status?.state ?? null;
    const term = (a: string) => (this as any).terminalsOf?.(a) ?? null;
    // an Assistant's chat: its space's tasks (as the window's newsLines(): Herdr's news in place, a start, ready or done
    // it never said from the task's own record), and their workers, by address, for who sent a message
    // Feature Assistants are terminal chats (t:…), not the space's p: chat.
    // Resolve their recorded owner with the same machine/space rules as tasks.
    const { space, spaceRows } = this.chatScope(key, t, machine);
    const workerOf = this.chatTasks().workerOf;
    // here: this machine's name in herdr-core (another machine's agent writes ours as "<here>/t75")
    const here = (this as any).coreName?.() ?? null;
    const sender = (from: string, text: string) => senderName(from, text, { find: term, machine, taskOf: (a: string) => workerOf.get(a) ?? null, here, machineName: (m: string) => this.machineNames.get(m) ?? null });
    // agent to agent as a group chat (SHEP-27): who sent a message (another Assistant by its machine and space), and
    // who this chat's own agent is when it sends one ("Assistant → SHEP-4")
    const taskLabel = String(t?.labels?.["herdr.task"] ?? "");
    const peers = { machineName: (m: string) => this.machineNames.get(m) ?? null, here: machine ?? here };
    const self = selfName({ assistant: key.startsWith("p:"), task: taskLabel ? workerOf.get(this.chats.get(key) ?? "") ?? (/^[a-z]+-\d+$/i.test(taskLabel) ? taskLabel.toUpperCase() : null) : null, kind: reader.kind });
    const news = space ? newsTimeline(items, [], { start: reader.start, taskIndex: this.chatTasks().newsIndex(spaceRows) }) : [];
    const linkedLegacyFeature = !!machine && key.startsWith("t:") && t?.labels?.["herdr.role"] === "feature";
    const newsLine = (e: any): Message => {
      // A legacy event with colliding refs is still history, but cannot open
      // a guessed task. Its timestamp remains the event's own recorded time.
      const task = e.task ? taskId(e.task) : "";
      return { id: e.id, who: "agent", at: CV.recordedNewsAt(e.at), news: { task, ref: e.ref, mark: e.mark, what: e.what, text: e.text, ...(e.live ? { live: true } : {}), ...(e.accept && !linkedLegacyFeature ? { accept: true } : {}) } };
    };
    const inline = new Map(news.filter((e: any) => !e.made).map((e: any) => [e.id, e]));
    const made = news.filter((e: any) => e.made);
    let mi = 0;
    // which artifact each publish made (core/chat-view.js resolveArtifacts, as the window's chat)
    const arts = resolveArtifacts(items, this.rawArts.filter((a: any) => (a.machine ?? null) === machine), String(reader.addr ?? "").split("/").pop());
    const template = t?.template ?? null, task = Boolean(t?.labels?.["herdr.task"]);
    const mentionsIn = this.chatTasks().mentions(this.mentionRows(key)).match;
    const own = this.chats.get(key);
    // what pages sent it, known again in the log: the page's id comes back on it
    const sends = (own && this.sends.get(featureChat(key)?key:own)) || [], takenSends = new Set<string>();
    const asking = !!own && (this.asks?.of(own) ?? []).some((a: any) => a.words?.kind === "questions");
    // Codex's own questions (request_user_input) waiting on its screen: a card that answers them there (SHEP-91), at
    // the end, in place of its "Asked you" box
    const codexAsk = !featureChat(key) && !t?.labels?.["herdr.feature.binding"] && reader.kind === "codex" && st === "blocked"
      ? [...items].reverse().find((x: any) => x.kind === "ask" && !x.async) : null;
    const codexCard = codexAsk && !codexAsk.closed && codexAsk.questions?.length ? codexAsk : null;
    // an Assistant started from its chat with the person's words: what they asked (data/chat-first, as the window's)
    // the session's first message: the first user item (core/chat-view.js firstUser)
    const fi = firstUser(items);
    const ft = reader.start === 0 && fi >= 0 ? this.firstTask(t, own)?.trim() : null;
    for (const [i, raw] of items.entries()) {
      let x = raw;
      if (x.at) at = x.at;
      while (mi < made.length && x.at && made[mi].at < x.at) messages.push(newsLine(made[mi++]));
      const reactions = reactionsOf(reader.conv?.reactions?.get(x.id));
      // the template's part a quiet "New session" row, the person's words their own message
      const first = i === fi && !!ft && x.kind === "user" && String(x.text ?? "").trim().endsWith(ft);
      if (first) {
        const body = String(x.text).trim().slice(0, -ft!.length).trim();
        if (body) messages.push({ id: `${x.id}:b`, who: "you", at: x.at, text: body, brief: { label: "New session" } });
        x = { ...x, text: ft };
      }
      // not typed by the person: a launch brief or another agent's message, as one quiet row
      const brief = x.kind === "user" && !first ? briefLabel(x, i, { start: reader.start, template, task, sender, ...peers, first: fi }) : null;
      if (brief) {
        const restart = /^<restart>/.test(x.text ?? "");
        messages.push({ id: x.id, who: "you", at: x.at, text: restart ? x.text.replace(/<\/?restart>/g, "") : x.from ? unsigned(x.text) : x.text, brief: { label: brief, ...(restart ? { bare: true } : {}), ...(x.from ? { from: fromName(x, sender, peers) } : {}) } });
      } else if (x.kind === "user" && (x.text || x.paths?.length || x.images)) {
        const sentCid = sends.length && !x.from ? sentAs(sends, x, takenSends) : undefined;
        const cid = sentCid ? { cid: sentCid } : {};
        // the tasks it mentions, as chips under it (core/send.js: the same matching as the window's)
        // one picked with @ already draws as a chip in its words (core/mentions.js): not again under them
        const parts = MEc.split(x.text ?? "");
        const inline = new Set(parts.filter((p: any) => p.task).map((p: any) => p.task.ref.toLowerCase()));
        const chips = x.text ? mentionsIn(x.text, parts).filter((r: any) => !inline.has(String(r.ref ?? "").toLowerCase())) : [];
        const mentions = chips.length ? { mentions: chips.map((r: any) => ({ task: r.taskId, ref: r.ref ?? `#${r.id}`, title: r.title })) } : {};
        // what it replies to: the message it names, which a press on its line brings into view (the window's goTo)
        const to = x.replyTo ? items.slice(0, i).reverse().find((y: any) => (y.kind === "user" || y.kind === "agent") && y.text && names(y.text, String(x.replyTo).slice(0, 60))) : null;
        if (x.text) messages.push({ id: x.id, who: "you", text: x.text, at: x.at, ...cid, ...(!first && discard && discard.id === x.id ? { discard: discard.token } : {}), ...(x.replyTo ? { reply: { text: x.replyTo, ...(to ? { id: to.id, who: to.kind === "user" ? "you" : "agent" } : {}) } } : {}), ...reactions, ...mentions } as Message);
        // the images sent with it, under its words as the window shows them; only files a chat names are ever served
        // (fileOf)
        for (const [n, path] of (x.paths ?? []).entries()) {
          (this.files.get(key) ?? this.files.set(key, new Set()).get(key)!).add(path);
          messages.push({ id: `${x.id}:f${n}`, who: "you", at: x.at, ...cid, file: { name: path.split("/").pop() ?? "image", path } } as Message);
        }
        // images Claude Code didn't say the source of: how many, as the window's paperclip line
        const unseen = (x.images ?? 0) - (x.paths?.length ?? 0);
        if (unseen > 0) messages.push({ id: `${x.id}:n`, who: "you", at: x.at, ...cid, images: unseen } as Message);
      }
      else if (x.kind === "sent" && x.text) {
        // a message it sent another agent: "Assistant → SHEP-4", a quiet row that opens to its words
        const to = sentTo(x, (a: string) => sender(a, ""));
        messages.push({ id: x.id, who: "agent", at: x.at, text: unsigned(x.text), brief: { label: `Message to ${to}`, from: self, to } });
      }
      else if (x.kind === "agent" && x.text) {
        // the pictures and videos it put in its words (core/chat-view.js mediaIn), each right under them as a file of
        // its own, as the person's are; only files a chat names are ever served (fileOf)
        const md = (CV as any).mediaIn(x.text, { cwd: t?.foreground?.cwd ?? t?.cwd ?? null, home: machine ? null : HOME }) as { text: string; media: { path: string; name: string; alt: string }[] };
        // the suggested next message it ends with (SHEP-186): the box shows it greyed out while nothing is typed
        if (md.text || !md.media.length) messages.push({ id: x.id, who: "agent", text: md.text || x.text, at: x.at, ...reactions, ...(x.suggest ? { suggest: x.suggest } : {}), ...(this.features && machine && (key.startsWith("p:") || featureChat(key)) && md.text === x.text ? { featureReply: true } : {}) });
        for (const [n, m] of md.media.entries()) {
          (this.files.get(key) ?? this.files.set(key, new Set()).get(key)!).add(m.path);
          messages.push({ id: `${x.id}:m${n}`, who: "agent", at: x.at, file: { name: m.name, path: m.path, ...(m.alt ? { alt: m.alt } : {}) }, ...(md.text || n ? {} : reactions) } as Message);
        }
      }
      else if (x.kind === "error" && x.text) messages.push({ id: x.id, who: "agent", text: x.text, at: x.at, error: true });
      // its own question asked now shows as its card (at the end), in place of its "Asked you" box, as the window's
      else if (x.kind === "ask" && !x.closed && (asking || x === codexCard || x.async && this.codexQuestions?.snapshot().rows.some(r=>r.address===own&&r.questionItemId===x.questionItemId))) continue;
      else if (x.kind === "ask" && x.text) messages.push({ id: x.id, who: "agent", text: x.text, at: x.at, asked: x.closed === "answered" ? "answered" : x.closed ? "dismissed" : "open" });
      else if (x.kind === "news" && x.ref) {
        // a task's news line in its Assistant's chat (<herdr-news task=… event=…>), as it was said
        const e = inline.get(x.id);
        if (e) messages.push(newsLine(e));
      } else if (x.kind === "pilot") {
        // an Autopilot wake: one quiet line, never its words (core/chat-log.js pilotLine)
        messages.push({ id: x.id, who: "agent", at: x.at, pilot: pilotLine(x) });
      } else if (x.kind === "artifact") {
        // a publish: its card (the latest of it) or line, as the artifacts plugin draws it; a quiet line while the
        // registry doesn't list it yet
        const r = arts.get(x.id);
        if (r) messages.push({ id: x.id, who: "agent", at: x.at, artifact: { id: r.id, v: r.v } });
        else if (Date.now() - (x.at ?? 0) < 180000) messages.push({ id: x.id, who: "agent", at: x.at, publishing: true });
      } else if (x.kind === "tools" && x.steps?.length) {
        // 3.0's tools row: one quiet line ("Ran a command"), opening to each step's line and what it printed
        const rows = x.steps.map(stepRow);
        messages.push({ id: x.id, who: "agent", at, activity: { id: x.id, at, end: at, rows, steps: x.steps.length, summary: summary(x.steps) } });
      }
    }
    while (mi < made.length) messages.push(newsLine(made[mi++]));
    const addr = this.chats.get(key);
    // what was typed while it works, waiting in its CLI's queue until it takes it (at its next step): shown at once,
    // quietly; one a page sent comes back with its id and files
    const busy = st === "working" || st === "blocked";
    for (const q of busy ? reader.conv?.queued?.() ?? [] : []) {
      const words = (v: string) => v.replace(/\s+/g, " ").trim();
      const s = (this.sends.get(featureChat(key)?key:addr??"") ?? []).find((x) => words(x.text) === words(q.text) && x.at <= q.at + 5000 && q.at - x.at < 10 * 60_000);
      const mark = { who: "you" as const, at: q.at, waiting: true, waitsFor: "queue" as const, ...(s ? { cid: s.cid } : {}) };
      if (q.text) messages.push({ id: q.id, text: q.text, ...mark } as Message);
      for (const [n, path] of (s?.files ?? []).entries()) messages.push({ id: `${q.id}:f${n}`, file: { name: path.split("/").pop() ?? "image", path }, ...mark } as Message);
      if (!s && q.images) messages.push({ id: `${q.id}:n`, images: q.images, ...mark } as Message);
    }
    // what the agent asks now, as cards at the end of its chat
    for (const a of addr && !featureChat(key) && !scopedWorker ? this.asks?.of(addr) ?? [] : []) messages.push({ id: `ask:${a.id}`, who: "agent", at: a.at, question: this.question(a, key) });
    if (codexCard) messages.push({ id: `ask:cq:${codexCard.id}`, who: "agent", at: codexCard.at ?? this.observedAt(reader, `ask:${codexCard.id}`), question: codexQuestion(codexCard, key,codexModalRequest(addr??"",reader,t,codexCard)) });
    for(const row of this.codexQuestions?.snapshot().rows??[]) {
      if(row.address!==addr&&row.owner!==addr)continue;
      const question:Question={id:row.id,title:row.question.text,kind:'Question',to:key,choices:row.question.choices.map(codexChoice),
        other:true,noNote:true,asyncCodex:true,questionRevision:row.questionRevision,...(row.request?{questionRequest:row.request as Question["questionRequest"]}:{}),...(row.address!==addr&&row.task?{by:{ref:row.task.ref,title:row.task.title,chat:`t:${row.address}`}}:{})};
      if(row.state==='open')messages.push({id:`ask:${row.id}`,who:'agent',at:row.at,question});
      else messages.push({id:`ask:${row.id}`,who:'agent',at:row.at,ended:`${row.task?.ref??'Codex'} · ${row.question.text} · ${
        row.state==='sending'?'Sending reply…':row.state==='sent'?'Reply sent; waiting for Codex to record it.':row.state==='answered'?'Answered':row.state==='dismissed'?'Dismissed in Herdr':row.error??'Delivery uncertain; check the original conversation.'}`});
    }
    const secrets = this.activeSecrets();
    for (const a of secrets.filter((x) => !featureChat(key) && !scopedWorker && x.address === addr)) messages.push({ id: `secret:${a.address}:${a.name}`, who: "agent", at: a.at, secret: this.secretAsk(a) } as Message);
    // asks that closed, as the window's quiet lines ("✓ Run: npm test · Allowed in the chat"); a question's own line is
    // its "Asked you" box, from the log
    const watch = (this as any).watch;
    const quiet = (id: string, at: number, text: string): Message => ({ id, who: "agent", at, ended: text });
    if (addr) for (const e of (this.asks as any)?.endsOf?.(addr) ?? []) if (e.kind !== "questions") messages.push(quiet(`ae:${e.id}${e.requestHash ? ":"+e.requestHash : ""}`, e.at, `${e.title} · ${e.how === "No longer waiting" ? "No longer waiting · outcome not reported" : e.how}`));
    // its start screens (core/screens.js): an open one as its card, the rest a line saying how they went
    const screens = (who: string, ref: string | null, by?: { ref: string; title: string; chat: string }) => {
      for (const c of watch?.cardsOf?.(who) ?? []) {
        if (c.state === "open") messages.push({ id: `card:${c.id}`, who: "agent", at: c.opened, question: this.screenQuestion(c, key, by) });
        else messages.push(quiet(`se:${c.id}`, c.opened, `${ref ? `${ref} · ` : ""}${SCREEN.ended(c.cli, c.how)}`));
      }
    };
    if (addr && !featureChat(key) && !scopedWorker) screens(addr, null);
    // an Assistant's chat: its tasks' workers' asks on their own cards, headed by their task (one per task, its oldest),
    // their secrets, their start screens, and how each closed
    if (space && !linkedLegacyFeature) for (const r of spaceRows.filter((r) => r.worker)) {
      if (r.featureOwner) {
        if (r.section === "needs" && r.needs === "asks") messages.push({id:`worker-unavailable:${taskId(r)}`,who:'agent',at:r.started??0,news:{task:taskId(r),ref:r.ref,mark:'needs',what:'Decision unavailable here',text:'Open the worker’s own task terminal.'}} as Message);
        continue;
      }
      const by = { ref: r.ref, title: r.title, chat: `${taskId(r)}/worker` };
      const a = (this.asks?.of(r.worker) ?? []).sort((p: any, q: any) => p.at - q.at)[0];
      if (a) messages.push({ id: `ask:${a.id}`, who: "agent", at: a.at, question: { ...this.question(a, key), by } as any });
      else for (const s of secrets.filter((x) => x.address === r.worker)) messages.push({ id: `secret:${s.address}:${s.name}`, who: "agent", at: s.at, secret: { ...this.secretAsk(s), by } } as Message);
      for (const e of (this.asks as any)?.endsOf?.(r.worker) ?? []) messages.push(quiet(`ae:${e.id}${e.requestHash ? ":"+e.requestHash : ""}`, e.at, `${r.ref} · ${e.title} · ${e.how === "No longer waiting" ? "No longer waiting · outcome not reported" : e.how}`));
      screens(r.worker, r.ref, by);
    }
    // the CLI's own subagents still at work, then its background shells and watchers, above the box (3.0: the helpers
    // list; core/bg-jobs.js)
    // first its own helper agents in herdr (SHEP-54: a reviewer it started as its hc child), each opening to its own chat
    const helperTask = this.helperTaskOf(addr, t);
    const kids = helperTask ? helperTask.subagents ?? [] : addr ? subagentsOf((this as any).terminalsAll?.() ?? [], addr) : [];
    const jobs: Job[] = [
      // (one that ended keeps its row a while, done, but no longer opens: its log is found by its running process)
      ...kids.map((s: any) => ({ id: `c:${s.address}`, kind: "child" as const, title: s.title, at: s.at, ...(s.ended ? {} : { chat: `t:${s.address}` }), status: s.status, role: s.role, ...(s.cli ? { cli: s.cli } : {}), ...(s.ended ? { ended: s.ended } : {}) })),
      ...(reader.conv?.running?.() ?? []).map((h: any, i: number) => ({ id: `h${i}`, kind: "agent" as const, title: h.desc, at: h.at ?? this.observedAt(reader, `helper:${h.desc}`) })),
      ...(reader.jobs?.() ?? []).map((j: any) => ({ id: `b:${j.id}`, kind: j.kind === "monitor" ? "monitor" as const : "shell" as const, title: j.label, at: j.at ?? this.observedAt(reader, `job:${j.id}`), command: j.cmd, stop: true, ...(j.path ? { more: "output" as const } : {}) })),
    ];
    // what it runs on, for the line under the box (core/agents.js: the window's model button says the same)
    let agent: any;
    try {
      // as the window's chat: the CLI's own settings fill what its arguments and log don't say; a resumed log's model
      // counts only once this process writes
      const kind = reader.kind ?? "claude", dflt = featureChat(key)?{}:(this.agents as any)?.cached?.(kind, machine) ?? {};
      let meta = reader.conv?.meta ?? {};
      if (t?.created_ms && meta.at && meta.at < t.created_ms) meta = { used: meta.used, window: meta.window };
      const c = current(kind, t?.foreground?.argv ?? t?.argv ?? [], meta, dflt);
      const row = rowFor(kind, c), label = menuFor(kind, {}).models.find((m: any) => m.id === row)?.name ?? modelName(c.model);
      // the window's model button (mods/chat pickParts): model, level, Fast
      const account=featureChat(key)?this.features?.entry(key)?.row.settings?.profile:null;
      const words = [c.label ?? modelName(c.model) ?? (featureChat(key)?NAMES[kind]:null), levelName(c.effort), c.fast ? "Fast" : null, ...(featureChat(key)?[account||'Primary account']:[])].filter(Boolean).join(" · ") || NAMES[kind] || "Agent";
      agent = { kind, words, ...(c.model ? { model: c.model, modelLabel: label } : {}), ...(c.effort ? { effort: c.effort } : {}), ...(c.model ? { runtime: { model: c.model, modelLabel: label, ...(c.effort ? { effort: c.effort } : {}), speed: c.fast ? "fast" : "normal", source: "session", at: meta.at ?? t?.created_ms ?? 0 } } : {}) };
    } catch {}
    // the first row: the log's very start, or earlier pages to load as it scrolls up
    const head = reader.start === 0 ? { top: true } : reader.start ? { earlier: true, ...((reader.records?.length ?? 0) >= FIND_LIMITS.pageRecords ? { historyLimited: true } : {}) } : {};
    // the window's lines over the box: what it does while it works (its log's call, else its CLI's status report:
    // core/chat-view.js, as the window's), only waiting (no spinner); asking in its terminal with no card here (Needs you)
    const report = CV.reportMsg(t);
    const cards = messages.some((m) => (m.question && !m.question.closed) || m.secret);
    const under = st === "working" ? { doing: CV.doingWords(reader.conv, report) ?? "", ...(reader.conv?.waiting ? { waits: true } : {}) }
      : st === "blocked" && !cards ? { blocked: report.replace(/^answer:\s*/i, "") } : {};
    // a note under the conversation (a lost session being started again: service/watch.ts)
    const note = addr ? watch?.notes?.get(addr)?.text : undefined;
    // instead of the conversation, the window's notice: still opening, not a chat agent, its log not found, ended
    const kind = kindOfTerm(t);
    const notice = addr?.includes("/") && !reader.pinned && (reader.state === "none" || reader.state === "missing" || (t && t.state !== "live")) ? "remote-unready"
      : reader.state === "lineage" ? "history-unavailable"
      : !reader.conv && (reader.state === "finding" || reader.state === "pending") ? "opening"
      : reader.state === "missing" && reader.pinned ? "gone"
      : reader.state === "none" || reader.state === "missing" ? ((t && t.state !== "live") || !t ? "ended" : kind ? "none" : "unsupported")
      : !reader.pinned && (!t || t.state !== "live") && !items.length ? "ended" : null;
    const failed = failedOf(addr);
    return { key, messages, ...((reader as any).refreshError ? {readError:(reader as any).refreshError} : {}), ...(addr?.includes("/")&&!reader.pinned?{remote:true}:{}), ...(reader.historyKey ? { historyKey: reader.historyKey } : {}), ...(failed.length ? { failed } : {}), ...head, ...under, ...(note ? { note } : {}), ...(notice && !((reader as any).refreshError && reader.conv) ? { notice } : {}), ...(agent ? { agent } : {}), ...(jobs.length ? { jobs } : {}), working: st === "working", cli: reader.kind === "codex" ? "codex" : "claude", ...(reader.pinned || (t && t.state !== "live") ? { finished: true } : {}) };
  }
}
