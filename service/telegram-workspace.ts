// Telegram uses the web service's current Space, Task, and Chat routes.
// It never accepts a terminal address, task folder, request hash, or file path from Telegram.
import { createHash, randomUUID } from "node:crypto";
import { constants, readFileSync, statSync, type Stats } from "node:fs";
import { mkdir, mkdtemp, open, readlink, realpath, rmdir, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { acceptLabel, canAcceptEvidence, planningHeading, planningNeedsReview, words } from "../core/accept.js";
import { requestHash } from "../core/asks.js";
import { fencedParts } from "../core/chat-fences.js";
import { kindOf } from "../core/chat-reader.js";
import { expectedStamp, foregroundKind, terminalStamp } from "../core/remote-session.js";
import { featureChat, parseFeatureRoute } from "../web/shared/feature-route.ts";
import type { Message, Place, Question, Task, TaskPlanning } from "../web/shared/types.ts";
import type { Chats, Watcher } from "./chats.ts";
import type { Compat } from "./compat.ts";
import type { Hub } from "./hub.ts";
import { appHome, writable } from "./paths.ts";
import { privateJson } from "./telegram-settings.ts";
import { createTelegramFeature } from "./telegram-feature-create.ts";

export type TelegramTarget = { id: string; space: string; chat: string; name: string; kind: "assistant" | "feature"; state: string };
export type TelegramQuestion = {
  space: string; chat: string; id: string; revision: string; title: string; choices: string[]; from?: string;
  parts?: { title: string; choices: string[]; multi?: boolean }[];
  multi?: boolean; other?: boolean; plan?: string; noteRequiredFor?: number;
};
export type TelegramTask = {
  id: string; space: string; ref: string; name: string; state: string; progress?: number; planning?: string;
  taskKey?: string; ready: boolean; feature?: string; reason?: string; at?: number; canResume?: boolean; canDone?: boolean; unfinished?: boolean;
};
export type TelegramPost = { id: string; at: number; space: string; chat: string; from: string; text?: string; file?: { name: string; path: string }; who?: "you" | "agent" };
export type TelegramFeature = { id: string; space: string; name: string; kind: "assistant" | "feature"; state: string; chat?: string; lastOutput?: number };
export type TelegramState = {
  online: boolean; spaces: { id: string; name: string; canCreate?: boolean }[]; targets: TelegramTarget[]; tasks: TelegramTask[];
  questions: TelegramQuestion[]; posts: TelegramPost[]; features?: TelegramFeature[]; dialog?: TelegramPost[];
};
export type TelegramAnswer = { choice?: number; choices?: number[]; answers?: string[]; other?: string; note?: string };

type WorkspaceIO = {
  hub: Hub;
  compat: Compat;
  chats: Chats;
  attachedDir: string;
  activityFile?: string;
  capture: (filename: string) => Promise<void>;
  act: (body: any) => Promise<any>;
};
type Route = { space: string; chat: string; name: string; feature?: string; owner?: string };
type Followed = {
  address: string; stamp: string; route: Route; watcher: Watcher;
  questions: TelegramQuestion[]; posts: TelegramPost[]; dialog: TelegramPost[]; folder?: string;
  history?: { key?: string; replies: Message[] };
};
type Terminal = NonNullable<ReturnType<Hub["terminals"]["get"]>> & { foreground?: { pid: number; name?: string; cwd?: string } | null };
type Evidence = {
  decision_token?: string; decision_error?: string; summary?: string; details?: string;
  merges?: boolean; destination?: string; checks?: { text: string }; proof?: { title: string };
  planning?: TaskPlanning & { body?: string }; commits?: { count: number }; diff?: { files: number };
};

const MAX_FOLLOWED = 32;
export const TELEGRAM_TAIL_LIMIT = 40;
const RECENT = 10 * 60_000;
const ACTIVE_FEATURES = 2048;
const CATALOG_BUDGET = 4 * 1024 * 1024;
const MAX_DOWNLOAD = 20 * 1024 * 1024;
const MAX_UPLOAD = 50 * 1024 * 1024;
const CHANGED = "This conversation changed or its agent is no longer running.";
const TASK_CHANGED = "This task or plan changed. Review its current evidence.";
const QUESTION_CHANGED = "This question changed. List the current questions before answering.";
const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|od[tfsp]|rtf|csv|tsv|txt|md)$/i;
const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const SENSITIVE = /(^|[._ -])(secrets?|credentials?|passwords?|tokens?|private[-_ ]?key)([._ -]|$)/i;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function terminalReady(t: Terminal | undefined) {
  // Some Core list versions omit foreground; the command path checks the
  // full terminal independently. An observed shell is never an agent.
  return t?.state === "live" && !!t.pid && !!t.created_ms && (t.foreground ? !!foregroundKind(t) : !!kindOf(t));
}

const revision = (...fields: unknown[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const allowedNow = (allowed?: () => boolean) => {
  if (allowed && !allowed()) throw new Error("This Telegram route changed.");
};

function taskProjection(t: Task): TelegramTask {
  const progress = t.report?.progress;
  const planning = planningNeedsReview(t.planning) ? planningHeading(t.planning) : null;
  const current = !t.accepting && !t.readError && !t.actionError && !t.archived && !!t.taskKey;
  const manualDone = current && !planning && !t.agent?.running && !t.branch && !t.pr &&
    ["need", "todo", "queued", "scheduled"].includes(t.status);
  return {
    id: t.id, space: t.place, ref: t.ref ?? t.id, name: t.name,
    state: t.readError ? "unavailable" : t.status,
    ...(typeof progress === "number" && Number.isFinite(progress) ? { progress: Math.round(Math.min(100, Math.max(0, progress))) } : {}),
    ...(planning ? { planning } : {}),
    taskKey: t.taskKey, ready: current && t.status === "ready", unfinished: t.status !== "done",
    feature: t.featureOwner?.feature ?? t.feature,
    reason: (t.sub || t.report?.msg || t.readError)?.slice(0, 600), at: t.at,
    canResume: current && !planning && t.status === "need" && !!t.agent && t.agent.running === false,
    canDone: manualDone,
  };
}

function questionProjection(space: string, chat: string, q: Question, planRevision?: string): TelegramQuestion | null {
  if ((q.kind !== "Question" && q.kind !== "Plan") || q.approval || q.requestHash || q.inventoryStale || q.terminalOnly || q.terminal || q.press ||
      q.questionRequest?.rows.some(row => row.secret) || !(q.questionRevision || planRevision) ||
      !(q.choices.length || q.parts?.length || q.other)) return null;
  return {
    space, chat, id: q.id, revision: q.questionRevision ?? planRevision!,
    title: q.title, choices: q.choices.map(c => c.label),
    ...(q.parts ? { parts: q.parts.map(p => ({ title: p.title, choices: p.choices.map(c => c.label), multi: p.multi })) } : {}),
    multi: q.multi, other: q.other, plan: q.kind === "Plan" ? q.plan : undefined, noteRequiredFor: q.noteRequiredFor,
  };
}

function reviewSummary(t: Task, e: Evidence) {
  const { summary, details } = words(e);
  return [
    `${t.ref ?? t.id} · ${t.name}`,
    e.planning ? planningHeading(e.planning) : "",
    e.planning?.body,
    summary, details,
    e.checks?.text,
    e.diff ? `${e.diff.files} changed files` : "",
    e.commits?.count ? `${e.commits.count} commits` : "",
    e.proof ? `Proof · ${e.proof.title}` : "",
    e.merges && e.destination ? `Merge into ${e.destination}` : "",
    acceptLabel(e),
  ].filter(Boolean).join("\n\n");
}

const nameFor = (name: string) => basename(name).replace(/[^\p{L}\p{N}_. -]+/gu, "-").replace(/^[-. ]+/, "").slice(-100) || "attachment";
function within(root: string, file: string) {
  const rel = relative(root, file);
  return !!rel && !isAbsolute(rel) && rel.split(sep).every(part => part && !part.startsWith(".") && !SENSITIVE.test(part));
}

// Compat already projects Chat pictures into file rows. Ordinary Markdown
// documents remain links in Chat, so collect explicit links outside code.
function documentLinks(text: string, cwd: string) {
  const documents = new Set<string>();
  const textWithoutPaths = [...fencedParts(text)].map(part => {
    if (part.type === "code") return part.raw ?? "";
    return (part.text ?? "").split(/(`+[^\x60]*`+)/).map((chunk, i) => i % 2 ? chunk : chunk.replace(
      /\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^\s()]+)\s*\)/g, (match, label: string, raw: string) => {
        let path = raw.replace(/^<(.*)>$/, "$1");
        try { path = decodeURIComponent(path.replace(/^file:\/\/\//i, "/")); } catch { return match; }
        if (!DOCUMENT.test(path) || /^[a-z][\w+.-]*:/i.test(path) || path.startsWith("//")) return match;
        const target = resolve(cwd, path);
        if (documents.size < 8 && !path.split("/").includes("..")) documents.add(target);
        return label || basename(path);
      },
    )).join("");
  }).join("");
  return { text: textWithoutPaths, documents };
}

async function regularFile(path: string, max: number, validate?: (fd: number, opened: Stats) => Promise<void>) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > max || !stat.size) throw new Error("This file is unavailable or exceeds the Telegram size limit.");
    await validate?.(file.fd, stat);
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("This file changed while it was being read.");
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.mtimeMs !== stat.mtimeMs || after.size !== stat.size)
      throw new Error("This file changed while it was being read.");
    await validate?.(file.fd, stat);
    return bytes;
  } finally { await file.close(); }
}

// A rename or symlink in a parent can replace the file between realpath
// and open. Check the open descriptor before reading and again before export.
async function validateProjectFile(folder: string, root: string, path: string, fd: number, opened: Stats) {
  const observed = process.platform === "linux"
    ? await readlink(`/proc/self/fd/${fd}`).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    }) : null;
  const [seenRoot, seenPath, current] = await Promise.all([realpath(folder), realpath(path), stat(path)]);
  if (seenRoot !== root || seenPath !== path || (observed !== null && observed !== path) ||
      current.dev !== opened.dev || current.ino !== opened.ino) throw new Error("The project attachment changed.");
}

type CatalogFeature = { id: string; space: string; name: string; state: string };
const featureKey = (space: string, feature: string) => JSON.stringify([space, feature]);
type FeatureActivity = { owner: string; space: string; id: string; name: string; at: number };
const activityKey = (value: Pick<FeatureActivity, "space" | "id" | "owner">) => JSON.stringify([value.owner, value.space, value.id]);
function validActivity(value: unknown): value is FeatureActivity {
  const row = value as FeatureActivity | null;
  const sized = (s: unknown, size: number) => typeof s === "string" && s.length > 0 && s.length <= size;
  return !!row && sized(row.owner, 150) && sized(row.space, 300) && sized(row.id, 200) &&
    sized(row.name, 300) && Number.isSafeInteger(row.at) && row.at > 0 && row.at <= Date.now() + 60_000;
}


export class TelegramWorkspace {
  private follows = new Map<string, Followed>();
  private targetStamp = new WeakMap<TelegramTarget, string>();
  private features = new Map<string, TelegramFeature>();
  private activity = new Map<string, FeatureActivity>();
  private localFeatures: { stamp: string; rows: CatalogFeature[] } = { stamp: "", rows: [] };

  private catalog() {
    // The local desktop stores this catalog with an atomic rename. This
    // background read provides labels only and never authorizes a route.
    try {
      const path = join(appHome(), "data", "workspace-features.json");
      const stat = statSync(path);
      if (!stat.isFile() || stat.size > CATALOG_BUDGET) return [];
      const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
      if (this.localFeatures.stamp === stamp) return this.localFeatures.rows;
      const raw = JSON.parse(readFileSync(path, "utf8"));
      const rows = Object.entries(raw as Record<string, Partial<CatalogFeature> & {status?: string}>).flatMap(([id, row]) =>
        row && id === row.id && /^[a-zA-Z0-9_.-]{1,128}$/.test(id) && typeof row.space === "string" && typeof row.name === "string"
          ? [{ id, space: row.space, name: row.name.slice(0, 300), state: row.status === "completed" ? "done" : "stopped" }]
          : []);
      this.localFeatures = { stamp, rows };
      return rows;
    } catch { return []; }
  }

  constructor(private io: WorkspaceIO) {
    try {
      const path = io.activityFile;
      if (!path || statSync(path).size > CATALOG_BUDGET) return;
      const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (Array.isArray(saved)) {
        for (const row of saved.slice(0, ACTIVE_FEATURES)) if (validActivity(row)) this.activity.set(activityKey(row), row);
      }
    } catch { /* No saved activity yet. */ }
  }

  private spaceOwner(space: string) {
    const machine = this.io.compat.spaceOf(space)?.machine ?? null;
    const observed = this.io.compat.last?.machines.find(row => machine ? !row.here && row.machine === machine : row.here);
    return observed?.coreId ?? (!machine && !space.includes("/") ? "local" : undefined);
  }

  private rememberOutput(route: Route, at: number) {
    if (!route.feature || !route.owner || route.owner !== this.spaceOwner(route.space)) return;
    const feature = this.features.get(featureKey(route.space, route.feature));
    if (feature?.kind !== "feature" || at <= (feature.lastOutput ?? 0) || at > Date.now() + 60_000) return;
    const entry = { owner: route.owner, space: route.space, id: route.feature, name: route.name.slice(0, 300), at };
    if (!validActivity(entry)) return;
    feature.lastOutput = at;
    this.activity.set(activityKey(entry), entry);
    if (this.activity.size > ACTIVE_FEATURES) {
      const oldest = [...this.activity].reduce((a, b) => a[1].at < b[1].at ? a : b);
      this.activity.delete(oldest[0]);
    }
    try { if (this.io.activityFile) privateJson(this.io.activityFile, [...this.activity.values()]); }
    catch { /* This process can still use the observed output. */ }
  }

  private terminal(chat: string): Terminal | undefined {
    const address = this.io.compat.addrOf(chat);
    return address ? this.io.hub.terminals.get(address) as Terminal | undefined : undefined;
  }

  private task(id: string) {
    const matches = this.io.compat.last?.tasks.filter(row => row.id === id) ?? [];
    return matches.length === 1 ? matches[0] : undefined;
  }

  private candidate(place: Place, chat: string) {
    if (place.status === "off" || this.io.compat.spaceOf(place.id)?.readError) return null;
    if (chat === place.chat && place.assistantTab?.live) return { id: chat, name: place.assistantTab.name || "Assistant", kind: "assistant" as const, state: place.assistantTab.state };
    const tab = place.tabs?.find(t => t.term === chat);
    if (!tab) return null;
    const linked = parseFeatureRoute(chat);
    const local = tab.reviewScope;
    if (linked && `${linked.machine}/${linked.space}` === place.id && tab.feature?.state === "running" && !tab.feature.stale)
      return { id: chat, name: tab.name, kind: "feature" as const, state: tab.state ?? "idle", feature: linked.id };
    if (!linked && local?.kind === "feature" && !local.machine && local.space === place.id && local.feature)
      return { id: `${place.id}:${local.feature}`, name: tab.name, kind: "feature" as const, state: tab.state ?? "idle", feature: local.feature };
    return null;
  }

  sample(inScope: (space: string) => boolean, focused: (target: TelegramTarget) => boolean = () => false): TelegramState {
    const snap = this.io.compat.last, online = this.io.hub.up && !!snap;
    const spaces = snap?.places.map(({ id, name }) => ({ id, name, canCreate: this.canCreate(id) })) ?? [];
    const targets: TelegramTarget[] = [], routes: Route[] = [], focusedRoutes: Route[] = [], workerRoutes: Route[] = [], tasks: TelegramTask[] = [];
    const scoped = snap?.places.filter(place => inScope(place.id)) ?? [];
    const spaceIds = new Set(scoped.map(place => place.id));
    const localIds = new Set(scoped.filter(place => !place.id.includes("/")).map(place => place.id));
    for (const [key, feature] of this.features) if (!spaceIds.has(feature.space)) this.features.delete(key);
    const features = new Map<string, TelegramFeature>();
    const owners = new Map(scoped.map(place => [place.id, this.spaceOwner(place.id)]));
    const addFeature = (feature: TelegramFeature) => {
      const key = featureKey(feature.space, feature.id);
      const owner = owners.get(feature.space);
      const past = owner && feature.kind === "feature" ? this.activity.get(activityKey({ ...feature, owner })) : undefined;
      features.set(key, { ...feature, lastOutput: past?.at });
    };
    for (const place of scoped) addFeature({
      id: place.chat, space: place.id, name: place.assistantTab?.name || "Assistant", kind: "assistant",
      state: !online || place.status === "off" ? "unavailable" : place.assistantTab?.live ? place.assistantTab.state : "stopped",
    });
    if (!online || !snap) {
      this.close();
      return { online, spaces, targets, tasks, questions: [], posts: [], features: [...features.values()] };
    }
    const available = new Set(scoped.filter(place => place.status !== "off" && !this.io.compat.spaceOf(place.id)?.readError).map(place => place.id));
    const byFeature = new Map<string, string>();
    for (const task of snap.tasks) {
      if (!spaceIds.has(task.place) || task.archived) continue;
      const row = taskProjection(task);
      if (!available.has(task.place)) Object.assign(row, { state: "unavailable", ready: false, canResume: false, canDone: false });
      tasks.push(row);
      if (available.has(task.place) && task.agent?.running && !task.featureOwner) workerRoutes.push({ space: task.place, chat: task.agent.chat, name: task.ref ?? task.name });
      if (!row.feature || task.readError) continue;
      const key = featureKey(task.place, row.feature);
      if (task.status === "need" || task.status === "work" && !byFeature.has(key)) byFeature.set(key, task.status === "need" ? "blocked" : "working");
    }
    for (const entry of this.catalog()) if (localIds.has(entry.space)) addFeature({ ...entry, kind: "feature" });
    for (const prior of this.activity.values()) {
      if (owners.get(prior.space) !== prior.owner || features.has(featureKey(prior.space, prior.id))) continue;
      addFeature({ id: prior.id, space: prior.space, name: prior.name, kind: "feature", state: "stopped" });
    }
    for (const task of tasks) if (task.feature && !features.has(featureKey(task.space, task.feature))) {
      addFeature({ id: task.feature, space: task.space, name: task.feature, kind: "feature", state: "stopped" });
    }
    for (const place of scoped) for (const chat of [place.chat, ...(place.tabs?.map(tab => tab.term) ?? [])]) {
      const choice = this.candidate(place, chat), term = this.terminal(chat);
      if (!choice) continue;
      const id = choice.feature ?? choice.id;
      const live = term && terminalReady(term);
      const state = live
        ? choice.state === "blocked" ? "blocked" : byFeature.get(featureKey(place.id, id)) ?? choice.state
        : choice.kind === "assistant" ? "stopped" : features.get(featureKey(place.id, id))?.state ?? "stopped";
      addFeature({ id, space: place.id, chat: live ? chat : undefined, name: choice.name, kind: choice.kind, state });
      if (!live || !term) continue;
      const target: TelegramTarget = { id: choice.id, space: place.id, chat, name: choice.name, kind: choice.kind, state };
      this.targetStamp.set(target, this.stamp(term));
      (focused(target) ? focusedRoutes : routes).push({ ...target, feature: id, owner: owners.get(place.id) });
      targets.push(target);
    }
    this.features = features;
    this.follow([...focusedRoutes, ...routes, ...workerRoutes]);
    const questions = this.questions();
    const recent = Date.now() - RECENT;
    const current = [...this.follows.values()].filter(f => this.routeCurrent(f.route, f.address, f.stamp));
    return {
      online, spaces, targets, tasks, questions,
      posts: current.flatMap(f => f.posts.filter(p => p.at >= recent)),
      dialog: current.flatMap(f => f.dialog),
      features: [...this.features.values()],
    };
  }

  watched() { return [...new Set([...this.follows.values()].map(f => f.address))]; }

  close() {
    for (const [chat, f] of this.follows) this.unwatch(chat, f);
  }

  private unwatch(chat: string, f: Followed) {
    this.follows.delete(chat);
    this.io.chats.unwatch(f.address, f.watcher);
  }

  private routeCurrent(route: Route, address: string, stamp: string): boolean {
    const t = this.terminal(route.chat);
    if (!this.io.hub.up || t?.address !== address || !terminalReady(t) || !t || stamp !== this.stamp(t)) return false;
    const place = this.io.compat.last?.places.find(p => p.id === route.space);
    if (!place || place.status === "off" || this.io.compat.spaceOf(place.id)?.readError) return false;
    if (route.chat.endsWith("/worker")) {
      const task = this.task(route.chat.slice(0, -7));
      return !!task && task.place === route.space && task.agent?.chat === route.chat && task.agent.running === true && !task.featureOwner && !task.readError;
    }
    return !!this.candidate(place, route.chat);
  }

  private stamp(t: Terminal) { return JSON.stringify([this.io.hub.connectionEpoch, expectedStamp(t)]); }

  currentTarget(target: TelegramTarget): boolean {
    const term = this.terminal(target.chat), stamp = this.targetStamp.get(target);
    return !!stamp && !!term && this.routeCurrent(target, term.address, stamp);
  }

  tail(target: TelegramTarget, count: number): TelegramPost[][] {
    const f = this.follows.get(target.chat);
    const history = f?.history;
    if (!f || !history || f.route.space !== target.space ||
        f.stamp !== this.targetStamp.get(target) || !this.currentTarget(target)) return [];
    return history.replies.flatMap(message => {
      const parts = this.post(f, `${history.key}:${message.id}`, message);
      return parts.length ? [parts] : [];
    }).slice(-count);
  }

  private canCreate(id: string) {
    const place = this.io.compat.last?.places.find(space => space.id === id);
    const space = this.io.compat.spaceOf(id);
    return this.io.hub.up && !id.includes("/") && !!place && place.status !== "off" && !!space && !space.machine && !space.readError;
  }

  async createFeature(space: string, name: string, allowed: () => boolean) {
    const current = () => allowed() && this.canCreate(space);
    if (!current()) throw new Error("That local space is no longer available for Feature creation.");
    return createTelegramFeature(space, name, current);
  }

  private follow(routes: Route[]) {
    const wanted = new Map<string, { route: Route; address: string; stamp: string }>();
    for (const route of routes) {
      if (wanted.size >= MAX_FOLLOWED) break;
      const t = this.terminal(route.chat);
      if (!t || !terminalReady(t) || wanted.has(route.chat)) continue;
      wanted.set(route.chat, { route, address: t.address, stamp: this.stamp(t) });
    }
    for (const [chat, f] of this.follows) {
      const w = wanted.get(chat);
      if (!w || w.stamp !== f.stamp || w.route.space !== f.route.space || w.route.feature !== f.route.feature ||
          w.route.name !== f.route.name || w.route.owner !== f.route.owner) this.unwatch(chat, f);
    }
    for (const [chat, { route, address, stamp }] of wanted) {
      if (this.follows.has(chat)) continue;
      let generation = 0;
      const watcher: Watcher = (reader, terminal) => {
        const current = () => this.follows.get(chat)?.watcher === watcher && this.routeCurrent(route, address, stamp);
        if (!current() || terminal?.address !== address) return;
        const publish = (t: Terminal) => {
          const f = this.follows.get(chat);
          if (!f || !current()) return;
          const view = this.io.compat.chat(chat, reader, t);
          const currentMessages = view.readError || view.notice || reader.logUnverified ? [] : view.messages;
          f.questions = currentMessages.flatMap(({ question: q }) => {
            if (!q || q.by || q.to !== chat || !/^(?:ca|cq):/.test(q.id) || !q.questionRequest || this.io.compat.asks?.open.has(q.id)) return [];
            const row = questionProjection(route.space, chat, q);
            return row ? [{ ...row, from: route.name }] : [];
          });
          f.folder = t.foreground?.cwd ?? t.cwd;
          const recent = Date.now() - RECENT;
          const visible = currentMessages.filter(m => !m.brief && !m.news && !m.question && !m.secret && !m.asked && !m.updated);
          const replies = visible.filter(m => m.who === "agent" && (m.text?.trim() || m.file));
          f.history = { key: reader.historyKey, replies: replies.slice(-TELEGRAM_TAIL_LIMIT) };
          this.rememberOutput(route, Math.max(0, ...replies.map(m => m.at ?? 0)));
          f.posts = replies.filter(m => (m.at ?? 0) >= recent).slice(-40)
            .flatMap(m => this.post(f, `${reader.historyKey}:${m.id}`, m));
          f.dialog = visible.slice(-40).flatMap<TelegramPost>(m => {
            const id = `${reader.historyKey}:${m.id}`;
            if (m.who === "you") {
              const text = m.text || m.file?.name;
              return text ? [{ id, at: m.at ?? 0, space: route.space, chat: route.chat, from: "You", text, who: "you" as const }] : [];
            }
            if (m.who !== "agent") return [];
            return this.post(f, id, m).flatMap(p => !p.file || p.at >= recent ? [{ ...p, who: "agent" as const }] : []);
          });
        };
        const pending = ++generation;
        const failed = () => {
          const f = this.follows.get(chat);
          if (f && pending === generation && current()) {
            f.questions = [];
            f.posts = [];
            f.dialog = [];
            f.history = undefined;
          }
        };
        if (featureChat(chat)) {
          void this.io.compat.features?.verify(chat, reader).then(live => {
            if (pending === generation && live.address === address) publish(live.terminal);
          }).catch(failed);
          return;
        }
        // A Core list snapshot may omit foreground, which the exact Codex
        // question proof needs. Verify through the full terminal read.
        if (!terminal.foreground?.pid && reader.kind === "codex" &&
            reader.conv?.items.some((item: { kind?: string; closed?: boolean }) => item.kind === "ask" && !item.closed)) {
          void this.exactAgent(chat).then(t => { if (pending === generation) publish(t); }).catch(failed);
          return;
        }
        publish(terminal);
      };
      this.follows.set(chat, { route, address, stamp, watcher, questions: [], posts: [], dialog: [] });
      this.io.chats.watch(address, watcher, true);
    }
  }

  private post(f: Followed, id: string, m: Message): TelegramPost[] {
    const base = { id, at: m.at ?? 0, space: f.route.space, chat: f.route.chat, from: f.route.name };
    const own = !f.address.includes("/");
    if (m.file) return own && PICTURE.test(m.file.name) ? [{ ...base, file: { name: m.file.name, path: m.file.path } }] : [];
    if (!m.text) return [];
    if (!own || !f.folder) return [{ ...base, text: m.text }];
    const { text, documents } = documentLinks(m.text, f.folder);
    return [{ ...base, text }, ...[...documents].filter(path => within(f.folder!, path)).map((path, i) => ({
      ...base, id: `${id}:doc${i}`, file: { name: basename(path), path },
    }))];
  }

  private hookQuestion(route: Route, address: string, ask: any) {
    const { compat } = this.io;
    if ((ask.words?.kind !== "questions" && ask.words?.kind !== "plan") || ask.stale ||
        ask.words.terminalOnly || ask.words.cut || !compat.canAnswerQuestion(route.chat, address)) return null;
    const q = compat.question(ask, route.chat);
    if (q.kind === "Plan" && !q.plan?.trim()) return null;
    const planRevision = q.kind === "Plan" ? revision(address, requestHash(ask.req), ask.fileReceipt, q.inventoryRevision) : undefined;
    const row = questionProjection(route.space, route.chat, q, planRevision);
    return row ? { ...row, from: route.name } : null;
  }

  private questions() {
    const out = new Map<string, TelegramQuestion>();
    for (const f of this.follows.values()) {
      if (!this.routeCurrent(f.route, f.address, f.stamp)) continue;
      for (const ask of this.io.compat.asks?.of(f.address) ?? []) {
        const q = this.hookQuestion(f.route, f.address, ask);
        if (q) out.set(JSON.stringify([q.chat, q.id]), q);
      }
      for (const q of f.questions) out.set(JSON.stringify([q.chat, q.id]), q);
    }
    return [...out.values()];
  }

  private async exactAgent(chat: string) {
    const before = this.terminal(chat), epoch = this.io.hub.connectionEpoch;
    if (!before || !terminalReady(before)) throw new Error(CHANGED);
    const full = await this.io.hub.call<Terminal>("terminal.get", { terminal: before.address }, 5000).catch(() => null);
    const stamp = expectedStamp(before);
    const now = this.terminal(chat);
    const observed = terminalStamp(full);
    if (!full || !observed.kind || !now || !stamp || epoch !== this.io.hub.connectionEpoch ||
        !same(stamp, expectedStamp(now)) || !Object.entries(stamp).every(([key, value]) => value === undefined || same(value, observed[key as keyof typeof observed]))) throw new Error(CHANGED);
    return full;
  }

  async send(target: TelegramTarget, text: string, file?: File, allowed?: () => boolean) {
    if (!this.currentTarget(target)) throw new Error(CHANGED);
    if (file && featureChat(target.chat)) throw new Error("Attachments for linked Features require their native Chat.");
    let path: string | undefined, created = false, admitted = false;
    try {
      if (file) {
        if (!file.size || file.size > MAX_DOWNLOAD) throw new Error("Use a file up to 20 MB.");
        const folder = writable(this.io.attachedDir);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        path = writable(join(folder, `telegram-${randomUUID()}-${nameFor(file.name)}`));
        const dest = await open(path, "wx", 0o600);
        created = true;
        try { await dest.writeFile(new Uint8Array(await file.arrayBuffer())); }
        finally { await dest.close(); }
      }
      await this.exactAgent(target.chat);
      if (!this.currentTarget(target)) throw new Error(CHANGED);
      allowedNow(allowed);
      admitted = true;
      const r = await this.io.act({
        type: "send", chat: target.chat, text, human: true, cid: `telegram-${randomUUID()}`,
        ...(path ? { attachments: [path] } : {}),
      });
      if (r?.ok === false) throw new Error("The message was refused. Check the original conversation before trying again.");
    } finally {
      if (path && created && !admitted) await unlink(path).catch(() => {});
    }
  }

  async answer(question: TelegramQuestion, answer: TelegramAnswer, allowed?: () => boolean) {
    const found = () => this.questions().find(q => q.chat === question.chat && q.space === question.space && q.id === question.id && q.revision === question.revision);
    if (!found()) throw new Error(QUESTION_CHANGED);
    await this.exactAgent(question.chat);
    const q = found();
    if (!q) throw new Error(QUESTION_CHANGED);
    if (q.plan && answer.choice !== 0 && (answer.choice !== 1 || !answer.note?.trim()))
      throw new Error("Choose Approve or explain what must change.");
    allowedNow(allowed);
    const r = await this.io.act({
      type: "answer", chat: q.chat, question: q.id, revision: q.revision,
      choice: answer.choice, choices: answer.choices, answers: answer.answers, other: answer.other, note: answer.note,
    });
    if (r?.ok === false) throw new Error("The answer was refused. Check the original question before trying again.");
  }

  private ready(task: TelegramTask) {
    const t = this.task(task.id);
    const place = this.io.compat.last?.places.find(p => p.id === task.space);
    if (!this.io.hub.up || !place || place.status === "off" || !t || t.place !== task.space || t.taskKey !== task.taskKey || !taskProjection(t).ready ||
        this.io.compat.spaceOf(t.place)?.readError) throw new Error(TASK_CHANGED);
    return t;
  }

  private taskAction(type: "evidence" | "accept" | "close" | "task-resume", t: Task) {
    const target = type === "close" || type === "task-resume" ? { chat: `${t.id}/worker` } : { task: t.id };
    return { type, ...target, taskKey: t.taskKey, featureOwner: t.featureOwner, readRevision: t.readRevision };
  }

  async changeTask(task: TelegramTask, operation: "done" | "resume", allowed?: () => boolean) {
    const current = this.task(task.id), place = this.io.compat.last?.places.find(p => p.id === task.space);
    if (!this.io.hub.up || !place || place.status === "off" || this.io.compat.spaceOf(task.space)?.readError || !current ||
        current.place !== task.space || !task.taskKey || current.taskKey !== task.taskKey) throw new Error(TASK_CHANGED);
    const projected = taskProjection(current);
    if (operation === "done" ? !projected.canDone : !projected.canResume) throw new Error(TASK_CHANGED);
    allowedNow(allowed);
    const result = await this.io.act(this.taskAction(operation === "done" ? "close" : "task-resume", current));
    if (result?.ok === false || result?.error) throw new Error(typeof result.error === "string"
      ? result.error : "Shepherdr could not change this task.");
  }

  async review(task: TelegramTask) {
    const t = this.ready(task);
    const shown = await this.io.act(this.taskAction("evidence", t)) as { state?: string; status?: string; evidence?: Evidence } | undefined;
    if (!shown || shown.state !== "ready" || (shown.status && shown.status !== "ready") ||
        !shown.evidence || shown.evidence.decision_error || !/^[a-f0-9]{64}$/.test(shown.evidence.decision_token ?? "") ||
        !canAcceptEvidence(shown.evidence, t.planning) || this.ready(task).readRevision !== t.readRevision) throw new Error(TASK_CHANGED);
    return { stamp: shown.evidence.decision_token!, text: reviewSummary(t, shown.evidence), label: acceptLabel(shown.evidence) };
  }

  async accept(task: TelegramTask, stamp: string, allowed?: () => boolean) {
    const t = this.ready(task);
    if (!/^[a-f0-9]{64}$/.test(stamp)) throw new Error(TASK_CHANGED);
    allowedNow(allowed);
    const r = await this.io.act({ ...this.taskAction("accept", t), expect: stamp });
    if (r?.ok === false || r?.error) throw new Error("The decision could not be confirmed. Check the task before trying again.");
  }

  async file(post: TelegramPost): Promise<File> {
    const f = this.follows.get(post.chat);
    const source = f?.posts.find(p => p.id === post.id && p.space === post.space);
    const spec = source?.file;
    if (!f || !source || !spec || !post.file || !same(spec, post.file) || source.at + RECENT < Date.now() || !f.folder || f.address.includes("/") ||
        !this.routeCurrent(f.route, f.address, f.stamp) || !within(f.folder, spec.path) ||
        !(DOCUMENT.test(spec.name) || PICTURE.test(spec.name))) throw new Error("This attachment is no longer available.");
    if (PICTURE.test(spec.name) && this.io.compat.fileOf(post.chat, spec.path) !== spec.path)
      throw new Error("This image is no longer in the original conversation.");
    const read = async () => {
      const [root, path] = await Promise.all([realpath(f.folder!), realpath(spec.path)]);
      if (!within(root, path) || path !== join(root, relative(f.folder!, spec.path)) || extname(path).toLowerCase() !== extname(spec.name).toLowerCase())
        throw new Error("This attachment is outside the agent's project folder.");
      const bytes = await regularFile(path, MAX_UPLOAD, (fd, opened) => validateProjectFile(f.folder!, root, path, fd, opened));
      if (this.follows.get(post.chat) !== f || !this.routeCurrent(f.route, f.address, f.stamp) ||
          !f.posts.some(p => p.id === source.id && same(p.file, spec))) throw new Error(CHANGED);
      return new File([bytes], nameFor(spec.name), { type: Bun.file(path).type || "application/octet-stream" });
    };
    return read().catch(() => { throw new Error("This attachment is unavailable in the original project folder."); });
  }

  async screenshot() {
    const dir = await mkdtemp(join(tmpdir(), "shepherdr-telegram-"));
    const filename = join(dir, "editor.png");
    try {
      await this.io.capture(filename);
      const png = await regularFile(filename, MAX_UPLOAD);
      if (!png.subarray(0, PNG.length).equals(PNG)) throw new Error("The editor did not return a PNG screenshot.");
      return new File([png], "shepherdr-editor.png", { type: "image/png" });
    } catch { throw new Error("The editor screenshot could not be captured."); }
    finally {
      await unlink(filename).catch(() => {});
      await rmdir(dir).catch(() => {});
    }
  }
}
