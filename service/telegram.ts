import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TelegramAPIError, TelegramClient, type TelegramAPI, type TelegramMedia, type TelegramMessage, type TelegramUpdate } from "./telegram-api.ts";
import { agentCode, argument, commandOf, describeQuestion, fileCode, HELP, parseAnswer, questionCode, sum, taskCode, TelegramInputError } from "./telegram-commands.ts";
import { privateJson, TelegramSettings, type TelegramRoute } from "./telegram-settings.ts";
import type { TelegramState, TelegramTask, TelegramWorkspace } from "./telegram-workspace.ts";

const DAY = 86_400_000;
const CODE_LIFETIME = 10 * 60_000;
const MAX_QUEUE = 100;
const LIMIT = 3900;
const EMPTY: TelegramState = { online: false, spaces: [], targets: [], tasks: [], questions: [], posts: [] };
type Workspace = Pick<TelegramWorkspace, "sample" | "close" | "watched" | "currentTarget" | "send" | "answer" | "review" | "accept" | "file" | "screenshot">;

type Notice = { space: string; route: TelegramRoute; text: string; key: string; since: number; mini?: string };
type Cursor = { id: number; at: number };
type Review = { route: TelegramRoute; task: TelegramTask; stamp: string; expires: number };
type Lane = {
  api: TelegramAPI;
  abort: AbortController;
  busy: boolean;
  nextPoll: number;
  delay: number;
  username?: string;
};
type Context = { lane: Lane; route: TelegramRoute };

const same = (a: TelegramRoute | null, b: TelegramRoute) => a?.token === b.token && a.target === b.target;
const pair = (r: TelegramRoute) => r.token + "\0" + r.target;
const inputs = (r: TelegramRoute) => r.target.startsWith("-") ? "channel" : "private";
const taskState = (state: string) => ({
  work: "Working", need: "Needs you", ready: "Ready for review", merging: "Merging",
  done: "Done", queued: "Queued", scheduled: "Scheduled", deferred: "Later", todo: "To do",
})[state] ?? state;
function lines<T>(items: T[], label: (item: T) => string) {
  return [...items.slice(0, 40).map(label), ...(items.length > 40 ? [`… and ${items.length - 40} more`] : [])].join("\n");
}

function split(text: string) {
  const parts: string[] = [];
  while (text.length > LIMIT) {
    const newline = text.lastIndexOf("\n", LIMIT);
    let cut = newline > LIMIT / 2 ? newline : LIMIT;
    if (/^[\uDC00-\uDFFF]$/.test(text[cut])) cut--;
    parts.push(text.slice(0, cut));
    text = text.slice(cut).trimStart();
  }
  if (text) parts.push(text);
  return parts;
}

function admitted(route: TelegramRoute, update: TelegramUpdate) {
  if (inputs(route) === "channel") {
    const m = update.channel_post;
    return m && m.chat.type === "channel" && String(m.chat.id) === route.target &&
      (!m.sender_chat || m.sender_chat.id === m.chat.id) && !m.from?.is_bot && !m.forward_origin && !m.forward_date ? m : undefined;
  }
  const m = update.message;
  return m && m.chat.type === "private" && String(m.chat.id) === route.target &&
    m.from?.id === m.chat.id && !m.from.is_bot && !m.forward_origin && !m.forward_date ? m : undefined;
}

function mediaOf(message: TelegramMessage): TelegramMedia | undefined {
  if (message.document) return message.document;
  const photo = message.photo?.at(-1);
  return photo ? { ...photo, file_name: "photo.jpg", mime_type: "image/jpeg" } : undefined;
}

export class Telegram {
  readonly settings: TelegramSettings;
  private cursorFile: string;
  private cursors: Record<string, Cursor>;
  private lanes = new Map<string, Lane>();
  private choices = new Map<string, string>();
  private reviews = new Map<string, Review>();
  private readPlans = new Map<string, number>();
  private queue = new Map<string, Notice>();
  private seen = new Map<string, number>();
  private sending = new Map<string, Promise<unknown>>();
  private sendAfter = new Map<string, number>();
  private view: TelegramState = EMPTY;
  private previous: TelegramState | null = null;
  private cutoff: number;
  private flushing = false;
  private timer?: ReturnType<typeof setInterval>;
  private suspended = true;

  constructor(private o: {
    dir: string;
    workspace: Workspace;
    serving: () => boolean;
    client?: (token: string) => TelegramAPI;
    now?: () => number;
  }) {
    this.settings = new TelegramSettings(join(o.dir, "telegram.json"));
    this.cursorFile = join(o.dir, "telegram-updates.json");
    try {
      const stored = JSON.parse(readFileSync(this.cursorFile, "utf8"));
      this.cursors = Object.fromEntries(Object.entries(stored).filter(([bot, c]) =>
        /^\d{5,20}$/.test(bot) && Number.isSafeInteger((c as Cursor)?.id) && Number.isFinite((c as Cursor)?.at))) as Record<string, Cursor>;
    } catch { this.cursors = {}; }
    this.cutoff = this.now();
  }

  private now() { return this.o.now?.() ?? Date.now(); }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 2000);
    void this.tick();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.suspend();
  }

  changed() {
    this.cutoff = this.now();
    this.previous = null;
    this.queue.clear();
    this.seen.clear();
    this.choices.clear();
    this.reviews.clear();
    this.readPlans.clear();
    for (const lane of this.lanes.values()) lane.abort.abort();
    this.lanes.clear();
    void this.tick();
  }

  watched() { return this.o.serving() ? this.o.workspace.watched() : []; }

  snapshot(): TelegramState { return this.o.serving() ? this.view : EMPTY; }

  private suspend() {
    if (this.suspended) return;
    this.suspended = true;
    for (const lane of this.lanes.values()) lane.abort.abort();
    this.lanes.clear();
    this.queue.clear();
    this.seen.clear();
    this.reviews.clear();
    this.readPlans.clear();
    this.choices.clear();
    this.view = EMPTY;
    this.previous = null;
    this.o.workspace.close();
  }

  private routes() {
    const routes = new Map<string, TelegramRoute>();
    for (const space of [null, ...this.view.spaces.map(s => s.id)]) {
      const route = this.settings.route(space);
      if (route) routes.set(pair(route), route);
    }
    return routes;
  }

  private scope(route: TelegramRoute, space: string) {
    return this.view.spaces.some(s => s.id === space) && same(this.settings.route(space), route);
  }

  private allowed({ lane, route }: Context, space?: string) {
    return this.o.serving() && this.lanes.get(route.token) === lane && !lane.abort.signal.aborted &&
      (space === undefined ? this.routes().has(pair(route)) : this.scope(route, space));
  }

  async tick() {
    if (!this.o.serving() || !this.settings.active()) { this.suspend(); return; }
    this.suspended = false;
    try {
      this.view = this.o.workspace.sample(space => this.settings.route(space) !== null);
      const routes = this.routes();
      const tokens = new Set([...routes.values()].map(route => route.token));
      for (const [token, lane] of this.lanes) if (!tokens.has(token)) {
        lane.abort.abort();
        this.lanes.delete(token);
      }
      for (const token of tokens) if (!this.lanes.has(token)) this.lanes.set(token, {
        api: this.o.client?.(token) ?? new TelegramClient(token), abort: new AbortController(),
        busy: false, nextPoll: 0, delay: 2000,
      });
      this.observe();
      for (const [key, until] of this.sendAfter) if (until <= this.now()) this.sendAfter.delete(key);
      for (const [code, review] of this.reviews) if (review.expires <= this.now()) this.reviews.delete(code);
      for (const [key, until] of this.readPlans) if (until <= this.now()) this.readPlans.delete(key);
      await Promise.all([
        this.flush(),
        ...[...this.lanes].map(([token, lane]) => this.poll(token, lane)),
      ]);
    } catch {
      // A workspace read or Telegram error must leave the IDE's service running.
      this.previous = null;
    }
  }

  private observe() {
    const prior = this.previous;
    const next = this.view;
    this.previous = next.online ? next : null;
    if (!next.online) {
      this.queue.clear();
      return;
    }
    if (!prior) return;
    for (const [key, at] of this.seen) if (this.now() - at > DAY) this.seen.delete(key);
    const priorQuestions = new Set(prior.questions.map(questionCode));
    for (const q of next.questions) {
      const key = questionCode(q);
      if (!priorQuestions.has(key) && this.first(key)) this.notice(q.space, key,
        `${sum(q.title)}\nOpen it with /question ${key}.`, undefined, `question-${key}`);
    }
    const features = new Map(prior.targets.filter(t => t.kind === "feature").map(t => [agentCode(t), t]));
    for (const t of next.targets) {
      if (t.kind !== "feature" || !["working", "blocked"].includes(t.state) || features.get(agentCode(t))?.state === t.state) continue;
      const status = t.state === "working" ? "Working" : "Needs you";
      this.notice(t.space, agentCode(t), `${sum(t.name)} · ${status}`);
    }
    const before = new Map(prior.tasks.map(task => [taskCode(task), task]));
    for (const task of next.tasks) {
      const old = before.get(taskCode(task));
      if (!old && task.state !== "work") continue;
      const progress = (v: number | undefined) => v === undefined ? -1 : Math.floor(v / 10);
      if (old?.state !== task.state || (task.state === "work" && progress(task.progress) > progress(old?.progress))) {
        const key = taskCode(task);
        this.notice(task.space, key, this.taskLine(task) + (task.ready ? `\n/review ${key}` : ""), undefined, task.ready ? `task-${key}` : undefined);
      }
    }
    const found = new Set(prior.posts.map(fileCode));
    for (const post of next.posts) {
      if (post.at <= this.cutoff || found.has(fileCode(post)) || !this.first(fileCode(post))) continue;
      const attachment = post.file ? `\n${sum(post.file.name)} · /file ${fileCode(post)}` : "";
      this.notice(post.space, fileCode(post), `${sum(post.from)}\n${sum(post.text ?? "", 3200)}${attachment}`, post.at);
    }
  }

  private first(key: string) {
    if (this.seen.has(key)) return false;
    if (this.seen.size >= 4096) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(key, this.now());
    return true;
  }

  private taskLine(t: TelegramTask) {
    return `${taskCode(t)} · ${t.ref} ${sum(t.name)} · ${taskState(t.state)}${t.progress === undefined ? "" : ` · ${t.progress}%`}${t.planning ? ` · ${t.planning}` : ""}`;
  }

  private notice(space: string, key: string, text: string, occurredAt?: number, deepLink?: string) {
    const route = this.settings.route(space);
    if (!route) return;
    const since = this.settings.followingSince(route);
    const mini = this.settings.miniRoute(space);
    if (since === null || (occurredAt !== undefined && occurredAt <= since) || (mini && !deepLink)) return;
    if (this.queue.size >= MAX_QUEUE) this.queue.delete(this.queue.keys().next().value!);
    this.queue.set(key, { space, route, text, key, since, mini: mini ? deepLink : undefined });
  }

  private follow(route: TelegramRoute, on: boolean) {
    this.settings.follow(route, on ? this.now() : null);
    if (!on) for (const [key, item] of this.queue) if (same(item.route, route)) this.queue.delete(key);
    return on ? "Automatic updates are on for this chat." :
      "Automatic updates are paused. Use /updates, /status, or /questions anytime.";
  }

  private async flush() {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const handled = new Set<string>();
      await Promise.all([...this.queue.values()].flatMap(item => {
        const k = pair(item.route);
        if (handled.has(k) || this.now() < (this.sendAfter.get(k) ?? 0)) return [];
        const lane = this.lanes.get(item.route.token);
        this.queue.delete(item.key);
        if (!lane) return [];
        const ctx = { lane, route: item.route };
        const current = () => this.view.online && this.allowed(ctx, item.space) && this.settings.followingSince(item.route) === item.since;
        if (!current()) return [];
        handled.add(k);
        const send = async () => {
          const link = item.mini ? await this.appLink(ctx, item.mini).catch(() => null) : null;
          const text = link ? `${item.text.split("\n")[0]}\nOpen in Shepherdr ${link}` : item.text;
          await this.text(ctx, text, current);
        };
        return [send().catch(error => {
            if (error instanceof TelegramAPIError && error.status === 429 && !this.queue.has(item.key) && this.queue.size < MAX_QUEUE && current())
              this.queue.set(item.key, item);
          })];
      }));
    } finally { this.flushing = false; }
  }

  private async poll(token: string, lane: Lane) {
    if (lane.busy || this.now() < lane.nextPoll) return;
    lane.busy = true;
    const bot = token.split(":")[0];
    try {
      const cursor = this.cursors[bot];
      const offset = cursor && this.now() - cursor.at < 6 * DAY ? cursor.id + 1 : undefined;
      const updates = await lane.api.updates(offset, lane.abort.signal);
      for (const update of [...updates].sort((a, b) => a.update_id - b.update_id)) {
        if (this.lanes.get(token) !== lane || !this.o.serving()) return;
        const last = this.cursors[bot];
        if (last && this.now() - last.at < 6 * DAY && update.update_id <= last.id) continue;
        const next = { ...this.cursors, [bot]: { id: update.update_id, at: this.now() } };
        // Persist acknowledgement before dispatching a mutation. A crashed send can be checked in Shepherdr.
        privateJson(this.cursorFile, next);
        this.cursors = next;
        const m = update.message ?? update.channel_post;
        if (!m?.chat || !Number.isSafeInteger(m.chat.id) || !Number.isFinite(m.date)) continue;
        const route = this.routes().get(token + "\0" + String(m.chat.id));
        if (!route || !admitted(route, update) || m.date <= Math.floor(this.cutoff / 1000)) continue;
        const ctx = { lane, route };
        try {
          await this.dispatch(ctx, m);
        } catch (error) {
          const reason = error instanceof TelegramInputError || error instanceof TelegramAPIError ? error.message :
            "Shepherdr could not complete the request. Check the current state before retrying.";
          await this.text(ctx, reason).catch(() => undefined);
        }
      }
      lane.delay = 2000;
    } catch (error) {
      if (lane.abort.signal.aborted) return;
      const pause = error instanceof TelegramAPIError ? error.retryAfter : undefined;
      lane.nextPoll = this.now() + (pause ? Math.min(pause, 3600) * 1000 : lane.delay);
      lane.delay = Math.min(lane.delay * 2, 60_000);
    } finally { lane.busy = false; }
  }

  private async out(ctx: Context, send: () => Promise<void>, guard: () => boolean) {
    const key = pair(ctx.route);
    const before = this.sending.get(key);
    const next = (before ?? Promise.resolve()).catch(() => undefined).then(async () => {
      if (before) await Bun.sleep(1050);
      if (!this.allowed(ctx) || !guard()) return false;
      const backoff = this.sendAfter.get(key) ?? 0;
      if (backoff > this.now()) throw new TelegramAPIError("Telegram asked the bot to slow down.", 429);
      try { await send(); return true; }
      catch (error) {
        if (error instanceof TelegramAPIError && error.status === 429)
          this.sendAfter.set(key, this.now() + Math.min(error.retryAfter ?? 2, 3600) * 1000);
        throw error;
      }
    });
    this.sending.set(key, next);
    try { return await next; }
    finally {
      // Keep the last resolved send for one second so separate commands obey the same chat limit.
      setTimeout(() => { if (this.sending.get(key) === next) this.sending.delete(key); }, 1000).unref();
    }
  }

  private async text(ctx: Context, text: string, guard: () => boolean = () => true) {
    const chunks = split(this.settings.redact(text));
    for (const chunk of chunks) {
      const words = chunk.startsWith("/") ? "Shepherdr\n" + chunk : chunk;
      if (!await this.out(ctx, () => ctx.lane.api.sendText(ctx.route.target, words, ctx.lane.abort.signal), guard)) return false;
    }
    return chunks.length > 0;
  }

  private sendFile(ctx: Context, file: File, caption: string, guard: () => boolean) {
    return this.out(ctx, () => ctx.lane.api.sendFile(ctx.route.target, file, this.settings.redact(caption), ctx.lane.abort.signal), guard);
  }

  private async appLink(ctx: Context, open = "") {
    ctx.lane.username ??= (await ctx.lane.api.getUsername(ctx.lane.abort.signal)).toLowerCase();
    if (!/^[a-z0-9_]{1,64}$/.test(ctx.lane.username)) throw new TelegramInputError("This bot has no Mini App link.");
    return `https://t.me/${ctx.lane.username}?startapp${open ? `=${encodeURIComponent(open)}` : ""}`;
  }

  private async dispatch(ctx: Context, m: TelegramMessage) {
    if (!this.allowed(ctx)) return;
    const raw = m.text ?? m.caption;
    const text = typeof raw === "string" ? raw.trim() : "";
    const command = commandOf(text);
    const media = mediaOf(m);
    if (!command && (text.startsWith("/") || inputs(ctx.route) === "channel" || (!media && !text))) return;
    if (command?.username) {
      ctx.lane.username ??= (await ctx.lane.api.getUsername(ctx.lane.abort.signal)).toLowerCase();
      if (command.username !== ctx.lane.username || !this.allowed(ctx)) return;
    }
    const verb = command?.verb ?? "send";
    const input = command?.input ?? "";
    const [code, rest] = argument(input);
    const inScope = (space: string) => this.allowed(ctx, space) && this.view.online;
    const guardSpaces = (spaces: string[]) => () => spaces.every(inScope);
    const label = (space: string) => this.view.spaces.find(s => s.id === space)?.name ?? "Space";
    const reply = (words: string, guard?: () => boolean) => this.text(ctx, words, guard);
    const choose = <T>(items: T[], key: (item: T) => string, wanted: string, help: string): T => {
      const found = items.filter(item => key(item) === wanted);
      if (found.length !== 1) throw new TelegramInputError(help);
      return found[0];
    };
    if (verb === "help" || verb === "start") return reply(HELP);
    if (verb === "app") {
      const configured = [null, ...this.view.spaces.map(space => space.id)]
        .some(space => same(this.settings.miniRoute(space), ctx.route));
      if (!configured) throw new TelegramInputError("Set a Mini App user ID for this destination in Shepherdr Settings.");
      return reply(`Open Shepherdr ${await this.appLink(ctx)}`);
    }
    if (verb === "on" || verb === "off") {
      if (input || media) throw new TelegramInputError(`Send /${verb} by itself.`);
      return reply(this.follow(ctx.route, verb === "on"));
    }
    if (!this.view.online) return reply("Shepherdr is reconnecting. Try again when the workspace is available.");
    const targets = this.view.targets.filter(t => inScope(t.space));
    const tasks = this.view.tasks.filter(t => inScope(t.space));
    const questions = this.view.questions.filter(q => inScope(q.space));
    const files = this.view.posts.filter(p => p.file && inScope(p.space));
    const ready = tasks.filter(t => t.ready);
    const agentLine = (t: typeof targets[number]) => `${agentCode(t)} · ${label(t.space)} / ${sum(t.name)} · ${t.state}`;
    switch (verb) {
      case "status": {
        const features = targets.filter(t => t.kind === "feature");
        const active = tasks.filter(t => ["work", "need", "merging"].includes(t.state));
        return reply([
          this.settings.followingSince(ctx.route) === null ? "Automatic updates are paused." : "Automatic updates are on.",
          features.length ? "Running Features\n" + lines(features, agentLine) : "No running Features.",
          active.length ? "Active tasks\n" + lines(active, t => this.taskLine(t)) : "No active tasks.",
          `${questions.length} question(s) · ${ready.length} ready for review`,
        ].join("\n\n"), guardSpaces([...targets, ...tasks, ...questions].map(i => i.space)));
      }
      case "updates": {
        const recent = this.view.posts.filter(p => (p.text || p.file) && inScope(p.space))
          .sort((a, b) => b.at - a.at).slice(0, 6).reverse();
        const updates = recent.map(p => [
          `${sum(label(p.space), 60)} / ${sum(p.from, 120)}`,
          p.text ? sum(p.text, 350) : "",
          p.file ? `${sum(p.file.name, 90)} · /file ${fileCode(p)}` : "",
        ].filter(Boolean).join("\n")).join("\n\n");
        return reply(updates || "No recent conversation updates. Use /status for current progress.", guardSpaces(recent.map(p => p.space)));
      }
      case "agents":
        return reply(lines(targets, agentLine) || "No running Assistants or Features.", guardSpaces(targets.map(t => t.space)));
      case "use": {
        if (inputs(ctx.route) !== "private") throw new TelegramInputError("Use /send AGENT MESSAGE in a channel.");
        const t = choose(targets, agentCode, code, "Choose a running conversation from /agents.");
        this.choices.set(pair(ctx.route), agentCode(t));
        return reply(`Selected ${label(t.space)} / ${t.name}. Send a message or an attachment in this private chat.`, () => inScope(t.space));
      }
      case "send": {
        const selected = this.choices.get(pair(ctx.route));
        const wanted = command ? code : selected ?? (targets.length === 1 ? agentCode(targets[0]) : "");
        const t = choose(targets, agentCode, wanted, "Choose a conversation with /use AGENT or /send AGENT MESSAGE. Find its code in /agents.");
        const message = command ? rest : text;
        if (!message && !media) throw new TelegramInputError("Include a message or attach a file.");
        const guard = () => inScope(t.space) && !!this.o.workspace.currentTarget(t);
        if (!guard()) throw new TelegramInputError("That conversation is no longer available. Try /agents.");
        const file = media ? await ctx.lane.api.download(media, ctx.lane.abort.signal) : undefined;
        if (!guard()) return;
        await this.o.workspace.send(t, message, file, guard);
        return reply(`Sent to ${t.name}.`, guard);
      }
      case "questions":
        return reply(lines(questions, q => `${questionCode(q)} · ${label(q.space)} · ${sum(q.title)}`) || "No questions waiting.",
          guardSpaces(questions.map(q => q.space)));
      case "question": {
        const q = choose(questions, questionCode, code, "This question is unavailable or changed. Refresh with /questions.");
        const guard = () => inScope(q.space);
        const detail = describeQuestion(q);
        const delivered = detail.length > LIMIT && q.plan
          ? await this.sendFile(ctx, new File([this.settings.redact(detail)], "plan.txt", { type: "text/plain" }), q.title, guard)
          : await reply(detail, guard);
        if (delivered && q.plan && guard()) this.readPlans.set(pair(ctx.route) + "\0" + code, this.now() + CODE_LIFETIME);
        return;
      }
      case "answer": {
        const q = choose(questions, questionCode, code, "This question is unavailable or changed. Refresh with /questions.");
        const guard = () => inScope(q.space);
        const answer = parseAnswer(q, rest);
        const key = pair(ctx.route) + "\0" + code;
        if (q.plan && answer.choice === 0 && (this.readPlans.get(key) ?? 0) <= this.now())
          throw new TelegramInputError("Read the current plan with /question before approving it.");
        await this.o.workspace.answer(q, answer, guard);
        this.readPlans.delete(key);
        return reply("Answer sent.", guard);
      }
      case "ready":
        return reply(lines(ready, t => this.taskLine(t)) || "No tasks or plans waiting for acceptance.", guardSpaces(ready.map(t => t.space)));
      case "review": {
        const t = choose(ready, taskCode, code, "Choose a ready item from /ready.");
        const guard = () => inScope(t.space);
        const reviewed = await this.o.workspace.review(t);
        if (!guard()) return;
        const evidence = this.settings.redact(reviewed.text);
        const delivered = evidence.length > LIMIT
          ? await this.sendFile(ctx, new File([evidence], "review.txt", { type: "text/plain" }), `Review for ${t.ref}`, guard)
          : await reply(evidence, guard);
        if (!delivered || !guard()) return;
        const confirmation = randomBytes(6).toString("hex");
        if (this.reviews.size >= MAX_QUEUE) this.reviews.delete(this.reviews.keys().next().value!);
        this.reviews.set(confirmation, { route: ctx.route, task: t, stamp: reviewed.stamp, expires: this.now() + CODE_LIFETIME });
        return reply(`If this revision is ready to accept, send /accept ${confirmation} within 10 minutes.`, guard);
      }
      case "accept": {
        const review = this.reviews.get(code);
        if (!review || !same(review.route, ctx.route) || review.expires <= this.now() || !inScope(review.task.space))
          throw new TelegramInputError("That acceptance code is unavailable. Use /review to see the current evidence.");
        this.reviews.delete(code);
        const guard = () => inScope(review.task.space);
        await this.o.workspace.accept(review.task, review.stamp, guard);
        return reply(`Accepted ${review.task.ref}.`, guard);
      }
      case "files":
        return reply(lines(files, p => `${fileCode(p)} · ${label(p.space)} · ${p.file!.name}`) || "No recent conversation files.", guardSpaces(files.map(p => p.space)));
      case "file": {
        const p = choose(files, fileCode, code, "Choose a file from /files.");
        return this.sendFile(ctx, await this.o.workspace.file(p), p.file!.name, () => inScope(p.space));
      }
      case "screenshot": {
        const guard = () => this.view.online && this.allowed(ctx) && [null, ...this.view.spaces.map(s => s.id)].some(space => {
          const current = this.settings.route(space);
          return same(current, ctx.route) && current?.screenshots === true;
        });
        if (!guard()) throw new TelegramInputError("Enable full editor screenshots for this destination in Telegram settings.");
        return this.sendFile(ctx, await this.o.workspace.screenshot(), "Shepherdr editor", guard);
      }
      default: return reply("Unknown command. Send /help for available commands.");
    }
  }
}
