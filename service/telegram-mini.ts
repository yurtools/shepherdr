import { createHash, randomBytes } from "node:crypto";
import type { MiniAction, MiniAnswer, MiniFeature, MiniPost, MiniQuestion, MiniReview, MiniSnapshot, MiniTask } from "../web/shared/telegram-mini.ts";
import { agentCode, fileCode, questionCode, taskCode } from "./telegram-commands.ts";
import type { TelegramMiniActor, TelegramMiniAuth } from "./telegram-mini-auth.ts";
import type { TelegramMiniRoute, TelegramSettings } from "./telegram-settings.ts";
import type { TelegramFeature, TelegramPost, TelegramState, TelegramTask, TelegramWorkspace } from "./telegram-workspace.ts";

const LOGIN_LIMIT = 64 * 1024;
// Allow multipart question answers and a full 12,000-character message after JSON escaping.
const ACTION_LIMIT = 256 * 1024;
const FILE_LIMIT = 20 * 1024 * 1024;
const REVIEW_TTL = 10 * 60_000;
const MAX_REVIEWS = 512;
const SESSION_HEADER = "X-Telegram-Session";
const ID = /^[atqf][a-f0-9]{12}$/;
const FEATURE_KEY = (space: string, id: string) => JSON.stringify([space, id]);
const featureCode = (space: string, id: string) => "v" + createHash("sha256").update(FEATURE_KEY(space, id)).digest("hex").slice(0, 12);
const assetType = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "application/pdf"]);

export type TelegramMiniIO = {
  workspace: Pick<TelegramWorkspace, "send" | "answer" | "review" | "accept" | "changeTask" | "file" | "screenshot">;
  state: () => TelegramState;
  settings: Pick<TelegramSettings, "follow" | "followingSince" | "lastFollowedAt" | "redact">;
  auth: Pick<TelegramMiniAuth, "login" | "actor" | "route">;
  available: () => boolean;
};
type Viewer = { actor: TelegramMiniActor; owner: string; session: string };
type Review = { session: string; task: TelegramTask; token: string; target: string; stamp: string; expires: number };

class MiniError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const ok = () => json({ ok: true });
const denied = () => new MiniError("That item is unavailable in this Mini App.", 404);
const changed = () => new MiniError("This Telegram route changed. Reopen the Mini App.", 403);
const unavailable = () => new MiniError("Shepherdr is reconnecting. Try again when the workspace is available.", 503);

function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new MiniError("Choose a Mini App action.");
  return v as Record<string, unknown>;
}
function bounded(v: unknown, size: number) {
  if (typeof v !== "string" || v.length > size) throw new MiniError("Enter a supported value.");
  return v;
}
function handleId(v: unknown) {
  if (typeof v !== "string" || !ID.test(v)) throw denied();
  return v;
}
function index(v: unknown) {
  if (typeof v !== "number" || !Number.isInteger(v) || v < -1 || v > 100) throw new MiniError("Choose an offered answer.");
  return v;
}
function parseAnswer(v: unknown): MiniAnswer {
  const r = record(v);
  const answer: MiniAnswer = {};
  if (r.choice !== undefined) answer.choice = index(r.choice);
  if (r.choices !== undefined) {
    if (!Array.isArray(r.choices) || !r.choices.length || r.choices.length > 100) throw new MiniError("Choose an offered answer.");
    answer.choices = r.choices.map(index);
    if (answer.choices.some(n => n < 0) || new Set(answer.choices).size !== answer.choices.length)
      throw new MiniError("Choose an offered answer.");
  }
  if (r.answers !== undefined) {
    if (!Array.isArray(r.answers) || !r.answers.length || r.answers.length > 20) throw new MiniError("Answer each question.");
    answer.answers = r.answers.map(v => bounded(v, 1600).trim());
    if (answer.answers.some(s => !s)) throw new MiniError("Answer each question.");
  }
  if (r.other !== undefined) answer.other = bounded(r.other, 4000).trim();
  if (r.note !== undefined) answer.note = bounded(r.note, 4000).trim();
  if (answer.choice === undefined && !answer.choices && !answer.answers && !answer.other)
    throw new MiniError("Enter a reply.");
  return answer;
}

async function readBody(req: Request, limit: number) {
  const count = Number(req.headers.get("content-length") ?? "0");
  if (!Number.isFinite(count) || count > limit) throw new MiniError("This request is too large.", 413);
  const reader = req.body?.getReader();
  if (!reader) throw new MiniError("Enter a request.");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) { await reader.cancel().catch(() => {}); throw new MiniError("This request is too large.", 413); }
      chunks.push(new Uint8Array(next.value));
    }
  } finally { reader.releaseLock(); }
  return new Blob(chunks);
}
function parseJson(value: string) {
  try { return record(JSON.parse(value)); }
  catch { throw new MiniError("Enter a supported request."); }
}
async function actionBody(req: Request) {
  const media = req.headers.get("content-type") ?? "";
  if (/^application\/json(?:;|$)/i.test(media))
    return { action: parseJson(await (await readBody(req, ACTION_LIMIT)).text()), file: undefined };
  if (!/^multipart\/form-data;/i.test(media)) throw new MiniError("Enter a supported request.", 415);
  const body = await readBody(req, FILE_LIMIT + ACTION_LIMIT + 20_000);
  const form = await new Response(body, { headers: { "content-type": media } }).formData().catch(() => null);
  if (!form || form.getAll("action").length !== 1 || form.getAll("file").length !== 1)
    throw new MiniError("Attach one file.");
  const action = parseJson(bounded(form.get("action"), ACTION_LIMIT));
  const file = form.get("file");
  if (action.kind !== "send" || !(file instanceof File) || !file.size || file.size > FILE_LIMIT)
    throw new MiniError("Attach a nonempty file up to 20 MB.");
  return { action, file };
}

function download(file: File, screenshot = false) {
  const type = screenshot ? "image/png" : assetType.has(file.type) ? file.type : "application/octet-stream";
  const name = encodeURIComponent(file.name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(file, { headers: {
    "content-type": type, "content-disposition": `attachment; filename*=UTF-8''${name}`,
    "content-security-policy": "default-src 'none'; sandbox", "cache-control": "no-store", "x-content-type-options": "nosniff",
  } });
}

export class TelegramMini {
  private reviews = new Map<string, Review>();
  private active = new Set<string>();

  constructor(private readonly io: TelegramMiniIO) {}

  async handle(req: Request, operation: string, owner: string): Promise<Response> {
    try {
      if (!this.io.available()) throw unavailable();
      if (operation === "login") {
        if (req.method !== "POST") throw new MiniError("Method unavailable.", 405);
        const body = parseJson(await (await readBody(req, LOGIN_LIMIT)).text());
        try { return json({ session: this.io.auth.login(bounded(body.initData, 16384), this.io.state().spaces.map(s => s.id), owner) }); }
        catch { throw new MiniError("Telegram sign-in was refused. Reopen the Mini App or check your operator settings.", 401); }
      }
      const session = req.headers.get(SESSION_HEADER) ?? "";
      const actor = this.io.auth.actor(session, owner);
      if (!actor) throw new MiniError("Reopen the Telegram Mini App to sign in.", 401);
      const viewer: Viewer = { actor, owner, session };
      if (operation === "snapshot" && req.method === "GET") return json(this.snapshot(viewer));
      if (operation === "action" && req.method === "POST") {
        const { action, file } = await actionBody(req);
        return await this.action(viewer, action, file);
      }
      if (operation === "attachment" && req.method === "GET") return await this.attachment(viewer, new URL(req.url).searchParams.get("id"));
      if (operation === "screenshot" && req.method === "GET") return await this.screenshot(viewer, new URL(req.url).searchParams.get("space"));
      throw new MiniError("Mini App request unavailable.", 404);
    } catch (error) {
      return error instanceof MiniError
        ? json({ error: error.message }, error.status)
        : json({ error: "Shepherdr could not complete this request. Refresh and try again." }, 409);
    }
  }

  private route(viewer: Viewer, space: string) {
    const actor = this.io.auth.actor(viewer.session, viewer.owner);
    if (!this.io.available() || !actor || actor.token !== viewer.actor.token || actor.userId !== viewer.actor.userId ||
        !this.io.state().spaces.some(s => s.id === space)) return null;
    return this.io.auth.route(actor, space);
  }

  private requireRoute(viewer: Viewer, space: string) {
    const r = this.route(viewer, space);
    if (!r) throw denied();
    return r;
  }

  private guard(viewer: Viewer, space: string, expected: TelegramMiniRoute, screenshot = false) {
    return () => {
      const r = this.route(viewer, space);
      return !!r && r.token === expected.token && r.target === expected.target && (!screenshot || r.screenshots);
    };
  }

  private snapshot(viewer: Viewer): MiniSnapshot {
    const state = this.io.state();
    const scopes = new Map(state.spaces.flatMap(s => {
      const route = this.io.auth.route(viewer.actor, s.id);
      return route ? [[s.id, route] as const] : [];
    }));
    const strip = (value: string) => this.io.settings.redact(value);
    const spaces = state.spaces.flatMap(s => {
      const route = scopes.get(s.id);
      return route ? [{ ...s, name: strip(s.name), following: this.io.settings.followingSince(route) !== null,
        since: this.io.settings.lastFollowedAt(route), screenshots: route.screenshots }] : [];
    });
    const since = new Map(spaces.map(s => [s.id, s.since]));
    const targets = new Map(state.targets.filter(t => scopes.has(t.space)).map(t => [FEATURE_KEY(t.space, t.chat), agentCode(t)]));
    const sources = state.tasks.filter(t => scopes.has(t.space));
    const counts = new Map<string, number>();
    for (const task of sources) if (task.feature && (task.unfinished ?? task.state !== "done")) {
      const key = FEATURE_KEY(task.space, task.feature);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const fallback: TelegramFeature[] = state.targets.map(t => ({ ...t, chat: t.chat }));
    const known = new Map((state.features ?? fallback).filter(f => scopes.has(f.space)).map(f => [FEATURE_KEY(f.space, f.id), f]));
    for (const t of sources) if (t.feature) {
      const key = FEATURE_KEY(t.space, t.feature);
      if (!known.has(key)) known.set(key, { id: t.feature, space: t.space, name: t.feature, state: "stopped", kind: "feature" });
    }
    const features: MiniFeature[] = [...known.values()].flatMap(f => {
      const openTasks = counts.get(FEATURE_KEY(f.space, f.id)) ?? 0;
      const after = since.get(f.space);
      const qualifies = after != null && f.lastOutput != null && f.lastOutput > after;
      if (f.kind !== "assistant" && !openTasks && !qualifies) return [];
      return [{ id: featureCode(f.space, f.id), space: f.space, name: strip(f.name), kind: f.kind, state: f.state,
        chat: f.chat && targets.get(FEATURE_KEY(f.space, f.chat)), lastOutput: f.lastOutput, openTasks }];
    });
    const tasks: MiniTask[] = sources.map(t => ({
      id: taskCode(t), space: t.space, feature: t.feature && featureCode(t.space, t.feature), ref: t.ref, name: strip(t.name),
      state: t.state, progress: t.progress, planning: t.planning, ready: t.ready, reason: t.reason && strip(t.reason),
      at: t.at, canResume: t.canResume, canDone: t.canDone,
    }));
    const questions: MiniQuestion[] = state.questions.filter(q => scopes.has(q.space)).map(q => ({
      id: questionCode(q), space: q.space, chat: targets.get(FEATURE_KEY(q.space, q.chat)) ?? "",
      title: strip(q.title), choices: q.choices.map(strip), from: q.from && strip(q.from),
      parts: q.parts?.map(part => ({ ...part, title: strip(part.title), choices: part.choices.map(strip) })),
      multi: q.multi, other: q.other, plan: q.plan && strip(q.plan), noteRequiredFor: q.noteRequiredFor,
    }));
    const posts: MiniPost[] = (state.dialog ?? state.posts).flatMap(p => {
      const chat = targets.get(FEATURE_KEY(p.space, p.chat));
      if (!chat) return [];
      return [{ id: fileCode(p), at: p.at, space: p.space, chat, from: strip(p.from), text: p.text && strip(p.text).slice(0, 12_000),
        file: p.file && { name: strip(p.file.name) }, who: p.who ?? "agent" }];
    });
    return { online: state.online, spaces, features, tasks, questions, posts };
  }

  private async action(viewer: Viewer, input: Record<string, unknown>, file?: File) {
    const action = input as unknown as MiniAction;
    const space = bounded(action.space, 300), route = this.requireRoute(viewer, space);
    const current = this.guard(viewer, space, route);
    if (action.kind === "follow") {
      if (typeof action.on !== "boolean") throw new MiniError("Choose whether to follow this chat.");
      this.io.settings.follow(route, action.on ? Date.now() : null);
      return ok();
    }
    const state = this.io.state();
    if (!state.online) throw unavailable();
    switch (action.kind) {
      case "send": {
        const handle = handleId(action.chat), text = bounded(action.text, 12_000);
        const target = state.targets.find(t => t.space === space && agentCode(t) === handle);
        if (!target) throw denied();
        if (!text.trim() && !file) throw new MiniError("Enter a message or attachment.");
        return await this.once(space, handle, async () => {
          await this.io.workspace.send(target, text.trim(), file, current);
          return ok();
        });
      }
      case "answer": {
        const handle = handleId(action.question), answer = parseAnswer(action.answer);
        const q = state.questions.find(q => q.space === space && questionCode(q) === handle);
        if (!q) throw denied();
        return await this.once(space, handle, async () => {
          await this.io.workspace.answer(q, answer, current);
          return ok();
        });
      }
      case "review":
      case "accept":
      case "resume":
      case "done": {
        const handle = handleId(action.task);
        const task = state.tasks.find(t => t.space === space && taskCode(t) === handle);
        if (!task) throw denied();
        return await this.once(space, handle, async () => {
          if (action.kind === "review") return await this.review(viewer, task, handle, route, current);
          if (action.kind === "accept") return await this.accept(viewer, task, bounded(action.receipt, 96), route, current);
          if (action.kind === "resume" && !task.canResume || action.kind === "done" && !task.canDone) throw denied();
          await this.io.workspace.changeTask(task, action.kind, current);
          return ok();
        });
      }
      default: throw new MiniError("Choose a Mini App action.");
    }
  }

  private async once<T>(space: string, id: string, work: () => Promise<T>): Promise<T> {
    const key = FEATURE_KEY(space, id);
    if (this.active.has(key)) throw new MiniError("This item already has a request in progress.", 409);
    this.active.add(key);
    try { return await work(); }
    finally { this.active.delete(key); }
  }

  private async review(viewer: Viewer, task: TelegramTask, id: string, route: TelegramMiniRoute, current: () => boolean) {
    if (!task.ready) throw denied();
    const reviewed = await this.io.workspace.review(task);
    if (!current()) throw changed();
    const now = Date.now();
    for (const [key, pending] of this.reviews) if (pending.expires <= now) this.reviews.delete(key);
    if (this.reviews.size >= MAX_REVIEWS) this.reviews.delete(this.reviews.keys().next().value!);
    const receipt = randomBytes(24).toString("base64url");
    this.reviews.set(receipt, { session: viewer.session, task, stamp: reviewed.stamp, token: route.token, target: route.target, expires: now + REVIEW_TTL });
    const review: MiniReview = { task: id, receipt, text: this.io.settings.redact(reviewed.text), label: reviewed.label };
    return json({ review });
  }

  private async accept(viewer: Viewer, task: TelegramTask, receipt: string, route: TelegramMiniRoute, current: () => boolean) {
    const review = this.reviews.get(receipt);
    if (!task.ready || !review || viewer.session !== review.session || review.expires <= Date.now() ||
        review.task.space !== task.space || taskCode(review.task) !== taskCode(task) ||
        review.token !== route.token || review.target !== route.target) throw new MiniError("Open a fresh review before accepting this item.", 409);
    if (!current()) throw changed();
    this.reviews.delete(receipt);
    await this.io.workspace.accept(review.task, review.stamp, current);
    return ok();
  }

  private async attachment(viewer: Viewer, id: string | null) {
    const handle = handleId(id);
    const state = this.io.state();
    const matches = state.posts.filter(p => p.file && fileCode(p) === handle);
    if (matches.length !== 1) throw denied();
    const post: TelegramPost = matches[0];
    const expected = this.requireRoute(viewer, post.space);
    const file = await this.io.workspace.file(post);
    if (!this.guard(viewer, post.space, expected)()) throw changed();
    return download(file);
  }

  private async screenshot(viewer: Viewer, id: string | null) {
    const space = bounded(id, 300), expected = this.requireRoute(viewer, space);
    if (!expected.screenshots) throw new MiniError("Screenshots are disabled for this destination.", 403);
    return await this.once("", "screenshot", async () => {
      const current = this.guard(viewer, space, expected, true);
      if (!current()) throw changed();
      const file = await this.io.workspace.screenshot();
      if (!current()) throw changed();
      return download(file, true);
    });
  }
}
