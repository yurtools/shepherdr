import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TelegramAPIError, TelegramClient, type TelegramAPI, type TelegramButton, type TelegramMedia, type TelegramMessage, type TelegramUpdate } from "./telegram-api.ts";
import { TelegramAudit } from "./telegram-audit.ts";
import { agentCode, answerButtons, argument, commandButton, commandOf, describeQuestion, fileCode, HELP, parseAnswer, questionCode, spaceCode, sum, taskCode, TelegramInputError, type TelegramCommandButton } from "./telegram-commands.ts";
import { privateJson, TelegramSettings, type TelegramFocus, type TelegramRoute } from "./telegram-settings.ts";
import { TELEGRAM_TAIL_LIMIT, type TelegramPost, type TelegramState, type TelegramTarget, type TelegramTask, type TelegramWorkspace } from "./telegram-workspace.ts";

const DAY = 86_400_000;
const CODE_LIFETIME = 10 * 60_000;
const MAX_QUEUE = 100;
const LIMIT = 3900;
const PAGE_SIZE = 6;
const MENU = ["/updates", "/status", "/questions", "/ready"];
const EMPTY: TelegramState = { online: false, spaces: [], targets: [], tasks: [], questions: [], posts: [] };
type Workspace = Pick<TelegramWorkspace, "sample" | "close" | "watched" | "currentTarget" | "tail" | "createFeature" | "send" | "answer" | "review" | "accept" | "file" | "screenshot">;

type MessageOptions = { buttons?: TelegramCommandButton[]; omitPreview?: boolean };
type FocusedSource = { selection: TelegramFocus; chat: string };
type Notice = MessageOptions & { space: string; route: TelegramRoute; text: string; key: string; since: number; mini?: string; focus?: FocusedSource };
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
type Card = MessageOptions & { text: string; buttons: TelegramCommandButton[] };

const same = (a: TelegramRoute | null, b: TelegramRoute) => a?.token === b.token && a.target === b.target;
const pair = (r: TelegramRoute) => r.token + "\0" + r.target;
const inputs = (r: TelegramRoute) => r.target.startsWith("-") ? "channel" : "private";
const commandButtons = (...commands: string[]) => commands.map(command => commandButton(command, command));
const EXIT_DIALOG = [commandButton("Exit", "/exit")];
const DIALOG_MENU = [
  commandButton("Recent messages", "/tail"),
  commandButton("Switch agent", "/agents"),
  commandButton("Menu", "/start"),
  ...EXIT_DIALOG,
];
const telegramId = (value: number | undefined) => Number.isSafeInteger(value) ? String(value) : null;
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
  readonly audit: TelegramAudit;
  private cursorFile: string;
  private cursors: Record<string, Cursor>;
  private lanes = new Map<string, Lane>();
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
    this.audit = new TelegramAudit(join(o.dir, "telegram-audit.json"), () => this.now());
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
    this.audit.expire();
    if (!this.o.serving() || !this.settings.active()) { this.suspend(); return; }
    this.suspended = false;
    try {
      this.view = this.o.workspace.sample(space => this.settings.route(space) !== null, target => this.isFocused(target));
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
      const command = `/question ${key}`;
      if (!priorQuestions.has(key) && this.first(key)) this.notice(q.space, key,
        `${this.source(q.space, { chat: q.chat, name: q.from })}\n${sum(q.title)}\n${command}`,
        { focus: this.focusedSource(q), deepLink: `question-${key}`, buttons: [commandButton(q.plan ? "Read plan" : "Open question", command)] });
    }
    const features = new Map(prior.targets.filter(t => t.kind === "feature").map(t => [agentCode(t), t]));
    for (const t of next.targets) {
      if (t.kind !== "feature" || !["working", "blocked"].includes(t.state) || features.get(agentCode(t))?.state === t.state) continue;
      const status = t.state === "working" ? "Working" : "Needs you";
      this.notice(t.space, agentCode(t), `${this.source(t.space, { chat: t.chat, name: t.name })}\n${status}`,
        { focus: this.focusedSource(t), buttons: [this.contactButton(t, this.settings.route(t.space))] });
    }
    const before = new Map(prior.tasks.map(task => [taskCode(task), task]));
    for (const task of next.tasks) {
      const old = before.get(taskCode(task));
      if (!old && task.state !== "work") continue;
      const progress = (v: number | undefined) => v === undefined ? -1 : Math.floor(v / 10);
      if (old?.state !== task.state || (task.state === "work" && progress(task.progress) > progress(old?.progress))) {
        const key = taskCode(task);
        const command = `/review ${key}`;
        const feature = next.features?.find(f => f.space === task.space && f.id === task.feature && f.chat);
        const focus = feature?.chat ? this.focusedSource({ space: task.space, chat: feature.chat }) : undefined;
        this.notice(task.space, key, this.taskLine(task) + (task.ready ? `\n${command}` : ""), task.ready
          ? { focus, deepLink: `task-${key}`, buttons: [commandButton("Review", command)] } : { focus });
      }
    }
    const found = new Set(prior.posts.map(fileCode));
    for (const post of next.posts) {
      if (post.at <= this.cutoff || found.has(fileCode(post)) || !this.first(fileCode(post))) continue;
      const key = fileCode(post);
      const command = `/file ${key}`;
      const attachment = post.file ? `\n${sum(post.file.name)} · ${command}` : "";
      this.notice(post.space, key, `${this.source(post.space, { chat: post.chat, name: post.from })}\n${sum(post.text ?? "", 3200)}${attachment}`,
        { occurredAt: post.at, focus: this.focusedSource(post), omitPreview: !!post.file,
          buttons: post.file ? [commandButton("Download", command)] : undefined });
    }
  }

  private isFocused(target: TelegramTarget) {
    const route = this.settings.route(target.space);
    const selection = route && this.settings.focusFor(route);
    return !!selection && selection.space === target.space && selection.agent === agentCode(target);
  }

  private focusedSource({ space, chat, at }: Pick<TelegramPost, "space" | "chat"> & { at?: number }): FocusedSource | undefined {
    const route = this.settings.route(space);
    const selection = route && this.settings.focusFor(route);
    if (!selection || selection.space !== space || (at !== undefined && at <= selection.since)) return;
    const matches = this.view.targets.filter(t => t.space === space && agentCode(t) === selection.agent);
    if (matches.length === 1 && matches[0].chat === chat && this.o.workspace.currentTarget(matches[0])) return { selection, chat };
  }

  private leaveDialog(route: TelegramRoute) {
    const focus = this.settings.focusFor(route);
    if (!focus) return false;
    this.settings.setFocus(route);
    for (const [key, notice] of this.queue) if (notice.focus?.selection === focus && same(notice.route, route)) this.queue.delete(key);
    return true;
  }

  private first(key: string) {
    if (this.seen.has(key)) return false;
    if (this.seen.size >= 4096) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(key, this.now());
    return true;
  }

  private source(space: string, { chat, feature, name }: { chat?: string; feature?: string; name?: string }) {
    const place = this.view.spaces.find(item => item.id === space);
    const target = chat ? this.view.targets.find(item => item.space === space && item.chat === chat) : undefined;
    const owner = target ?? this.view.features?.find(item => item.space === space &&
      ((feature !== undefined && item.id === feature) || (chat !== undefined && item.chat === chat)));
    const label = owner?.kind === "assistant" ? "Main Assistant" : owner?.name || name || "Conversation unavailable";
    return `${sum(place?.name ?? "Space", 80)} → ${sum(label, 120)}`;
  }

  private taskSource(task: TelegramTask) {
    return this.source(task.space, { feature: task.feature, name: task.feature ? "Feature unavailable" : "Main Assistant" });
  }

  private taskLine(t: TelegramTask) {
    return `${this.taskSource(t)} · ${t.ref} ${sum(t.name)} · ${taskState(t.state)}${t.progress === undefined ? "" : ` · ${t.progress}%`}${t.planning ? ` · ${t.planning}` : ""}`;
  }

  private notice(space: string, key: string, text: string,
    { occurredAt, deepLink, focus, ...options }: MessageOptions & { occurredAt?: number; deepLink?: string; focus?: FocusedSource } = {}) {
    const route = this.settings.route(space);
    if (!route) return;
    if (!focus && this.settings.focusFor(route)) return;
    if (focus && occurredAt !== undefined && occurredAt <= focus.selection.since) focus = undefined;
    const since = focus?.selection.since ?? this.settings.followingSince(route);
    const mini = this.settings.miniRoute(space);
    if (since === null || (occurredAt !== undefined && occurredAt <= since) || (mini && !deepLink && !focus)) return;
    if (this.queue.size >= MAX_QUEUE) this.queue.delete(this.queue.keys().next().value!);
    this.queue.set(key, { space, route, text, key, since, focus, mini: mini && !focus ? deepLink : undefined, ...options });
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
        const current = () => this.view.online && this.allowed(ctx, item.space) && (item.focus
          ? this.focusedSource({ space: item.space, chat: item.focus.chat })?.selection === item.focus.selection
          : !this.settings.focusFor(item.route) && this.settings.followingSince(item.route) === item.since);
        if (!current()) return [];
        handled.add(k);
        const send = async () => {
          const link = item.mini ? await this.appLink(ctx, item.mini).catch(() => null) : null;
          const text = link ? `${item.text.slice(0, item.text.lastIndexOf("\n"))}\nOpen in Shepherdr ${link}` : item.text;
          await this.text(ctx, text, current, { buttons: link ? undefined : item.buttons, omitPreview: item.omitPreview });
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
        if (!m) continue;
        const chat = telegramId(m.chat?.id);
        const sender = telegramId(m.from?.id);
        const route = chat && this.routes().get(token + "\0" + chat);
        const reason = !chat || !Number.isFinite(m.date) ? "Invalid Telegram message metadata." :
          !route ? "Chat is not configured for this bot." :
          m.forward_origin || m.forward_date ? "Forwarded message." :
          !admitted(route, update) ? "Sender did not match the configured chat." :
          m.date <= Math.floor(this.cutoff / 1000) ? "Message predates the current connection." : undefined;
        if (reason || !route) {
          this.audit.record({ direction: "incoming", result: "ignored", chat, sender, reason });
          continue;
        }
        const preview = typeof m.text === "string" && !mediaOf(m) ? this.settings.redact(m.text) : undefined;
        this.audit.record({ direction: "incoming", result: "admitted", chat, sender, preview });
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

  private async botUsername(ctx: Context) {
    if (ctx.lane.username) return ctx.lane.username;
    const username = (await ctx.lane.api.getUsername(ctx.lane.abort.signal)).toLowerCase();
    if (!/^[a-z0-9_]{1,64}$/.test(username)) throw new TelegramInputError("Telegram did not identify this bot.");
    ctx.lane.username = username;
    return username;
  }

  private menu(ctx: Context) {
    const sameChat = this.view.spaces.filter(space => this.allowed(ctx, space.id));
    return commandButtons(...MENU, "/on", ...(this.settings.followingSince(ctx.route) === null ? [] : ["/off"]),
      "/agents", ...(inputs(ctx.route) === "private" ? ["/new"] : []), "/files",
      ...(sameChat.some(space => this.settings.route(space.id)?.screenshots) || this.settings.route(null)?.screenshots &&
        same(this.settings.route(null), ctx.route) ? ["/screenshot"] : []),
      ...(sameChat.some(space => same(this.settings.miniRoute(space.id), ctx.route)) ||
        same(this.settings.miniRoute(null), ctx.route) ? ["/app"] : []), "/help");
  }

  private withButton(target: TelegramTarget) {
    return commandButton(`With ${sum(target.name, 35)}`, `/with ${agentCode(target)}`);
  }

  private sendButton(target: TelegramTarget) {
    return commandButton("Send message", `/send ${agentCode(target)} `);
  }

  private contactButton(target: TelegramTarget, route: TelegramRoute | null) {
    return route && inputs(route) === "private" ? this.withButton(target) : this.sendButton(target);
  }

  private keyboard(ctx: Context, buttons?: TelegramCommandButton[], dialogMenu = false): TelegramButton[] {
    const focused = this.settings.focusFor(ctx.route);
    const actions = focused ? (dialogMenu ? DIALOG_MENU : EXIT_DIALOG) : buttons?.length ? buttons : this.menu(ctx);
    const all = focused || actions.some(button => button.command === "/help" || button.command === "/start")
      ? actions : [...actions, commandButton("Menu", "/start")];
    return all.map(button => ({
      text: this.settings.redact(button.text),
      copy_text: { text: this.settings.redact(button.command) },
    }));
  }

  private async text(ctx: Context, text: string, guard: () => boolean = () => true,
    { buttons, omitPreview, dialogMenu }: MessageOptions & { dialogMenu?: boolean } = {}) {
    const chunks = split(this.settings.redact(text));
    if (!chunks.length || !this.allowed(ctx) || !guard()) return false;
    for (const [index, chunk] of chunks.entries()) {
      const words = chunk.startsWith("/") ? "Shepherdr\n" + chunk : chunk;
      const last = index === chunks.length - 1;
      const keyboard = this.keyboard(ctx, last ? buttons : undefined, last && dialogMenu);
      if (!await this.out(ctx, async () => {
        await ctx.lane.api.sendText(ctx.route.target, words, ctx.lane.abort.signal, keyboard);
        this.audit.record({ direction: "outgoing", result: "sent", chat: ctx.route.target, sender: null, preview: omitPreview ? undefined : words });
      }, guard)) return false;
    }
    return chunks.length > 0;
  }

  private async sendFile(ctx: Context, file: File, caption: string, guard: () => boolean, buttons?: TelegramCommandButton[]) {
    if (!this.allowed(ctx) || !guard()) return false;
    const keyboard = this.keyboard(ctx, buttons);
    return this.out(ctx, () => ctx.lane.api.sendFile(ctx.route.target, file, this.settings.redact(caption), ctx.lane.abort.signal, keyboard), guard);
  }

  private async appLink(ctx: Context, open = "") {
    const username = await this.botUsername(ctx);
    return `https://t.me/${username}?startapp${open ? `=${encodeURIComponent(open)}` : ""}`;
  }

  private async replay(ctx: Context, target: TelegramTarget, selection: TelegramFocus, count: number) {
    const current = () => this.view.online && this.allowed(ctx, target.space) &&
      this.settings.focusFor(ctx.route) === selection && this.o.workspace.currentTarget(target);
    if (!current()) return;
    const source = this.source(target.space, target);
    const history = this.o.workspace.tail(target, count);
    if (!history.length) return this.text(ctx, `${source}\nNo agent messages are available yet.`, current);

    const downloads = new Set(this.view.posts.filter(p => p.space === target.space && p.chat === target.chat && p.file).map(fileCode));
    const messages = history.map(parts => {
      const body: string[] = [];
      const time = new Date(parts[0].at);
      if (parts[0].at > 0 && Number.isFinite(time.getTime())) body.push(time.toISOString().replace("T", " ").slice(0, 16) + " UTC");
      for (const part of parts) {
        if (part.text) body.push(part.text);
        if (!part.file) continue;
        const name = sum(part.file.name, 90);
        const key = fileCode(part);
        body.push(downloads.has(key) ? `${name} · /file ${key}` : name);
      }
      return body.join("\n");
    });
    const title = `${source}\nRecent messages · ${history.length}`;
    const text = this.settings.redact([title, ...messages].join("\n\n"));
    if (text.length > LIMIT)
      return this.sendFile(ctx, new File([text], "recent-messages.txt", { type: "text/plain" }), title, current);
    return this.text(ctx, text, current, { omitPreview: history.some(parts => parts.some(part => !!part.file)) });
  }

  private async dispatch(ctx: Context, m: TelegramMessage) {
    if (!this.allowed(ctx)) return;
    const raw = m.text ?? m.caption;
    const text = typeof raw === "string" ? raw.trim() : "";
    const command = commandOf(text);
    const media = mediaOf(m);
    const personal = inputs(ctx.route) === "private";
    if (!command && (!personal || (!media && !text))) return;
    if (command?.username) {
      if (command.username !== await this.botUsername(ctx) || !this.allowed(ctx)) return;
    }
    const leftDialog = text.startsWith("/") && command?.verb !== "tail" && this.leaveDialog(ctx.route);
    if (!command && text.startsWith("/")) return this.text(ctx, "Choose a command from the buttons.");
    const verb = command?.verb ?? "send";
    const input = command?.input ?? "";
    const [code, rest] = argument(input);
    const inScope = (space: string) => this.allowed(ctx, space) && this.view.online;
    const guardSpaces = (spaces: string[]) => () => spaces.every(inScope);
    const reply = (words: string, guard?: () => boolean, buttons?: TelegramCommandButton[]) => this.text(ctx, words, guard, { buttons });
    const pageNumber = () => {
      const page = input ? Number(input) : 1;
      if (!/^[1-9]\d*$/.test(input || "1") || !Number.isSafeInteger(page)) throw new TelegramInputError(`Use /${verb} or /${verb} 2 for the next page.`);
      return page;
    };
    const cards = async <T extends { space: string }>(items: T[], empty: string, render: (item: T) => Card, reverse = false) => {
      const page = pageNumber();
      if (!items.length) return reply(empty);
      const start = (page - 1) * PAGE_SIZE;
      const batch = items.slice(start, start + PAGE_SIZE);
      if (!batch.length) return reply("No more items on that page.", undefined, commandButtons(`/${verb}`));
      if (reverse) batch.reverse();
      for (const [index, item] of batch.entries()) {
        const card = render(item);
        if (index === batch.length - 1 && start + batch.length < items.length)
          card.buttons.push(commandButton("Next page", `/${verb} ${page + 1}`));
        if (!await this.text(ctx, card.text, () => inScope(item.space), card)) return false;
      }
      return true;
    };
    const choose = <T>(items: T[], key: (item: T) => string, wanted: string, help: string): T => {
      const found = items.filter(item => key(item) === wanted);
      if (found.length !== 1) throw new TelegramInputError(help);
      return found[0];
    };
    if (verb === "start") return reply("Shepherdr\nTap a button, then paste and send the command here.",
      undefined, this.menu(ctx));
    if (verb === "help") return reply(HELP, undefined, this.menu(ctx));
    if (verb === "quit" || verb === "exit") return reply(leftDialog ? "Dialog closed. Choose another agent when you’re ready." : "No active dialog.",
      undefined, this.menu(ctx));
    if (verb === "app") {
      const configured = [null, ...this.view.spaces.map(space => space.id)]
        .some(space => same(this.settings.miniRoute(space), ctx.route));
      if (!configured) throw new TelegramInputError("Set a Mini App user ID for this destination in Shepherdr Settings.");
      return reply(`Open Shepherdr ${await this.appLink(ctx)}`);
    }
    if (verb === "on" || verb === "off") {
      if (input || media) throw new TelegramInputError(`Send /${verb} by itself.`);
      const words = this.follow(ctx.route, verb === "on");
      return reply(words, undefined, this.menu(ctx));
    }
    if (!this.view.online) return reply("Shepherdr is reconnecting. Try again when the workspace is available.");
    const targets = this.view.targets.filter(t => inScope(t.space));
    const tasks = this.view.tasks.filter(t => inScope(t.space));
    const questions = this.view.questions.filter(q => inScope(q.space));
    const files = this.view.posts.filter(p => p.file && inScope(p.space));
    const ready = tasks.filter(t => t.ready);
    const agentLine = (t: typeof targets[number]) => `${this.source(t.space, { chat: t.chat, name: t.name })} · ${t.state}`;
    switch (verb) {
      case "status": {
        const page = pageNumber();
        const start = (page - 1) * PAGE_SIZE;
        const listed = targets.slice(start, start + PAGE_SIZE);
        const active = tasks.filter(t => ["work", "need", "merging"].includes(t.state));
        const buttons = listed.map(t => this.contactButton(t, ctx.route));
        if (start + listed.length < targets.length) buttons.push(commandButton("Next status page", `/status ${page + 1}`));
        return reply([
          this.settings.followingSince(ctx.route) === null ? "Automatic updates are paused." : "Automatic updates are on.",
          listed.length ? "Running conversations\n" + lines(listed, agentLine) : targets.length ? "No more conversations on this page." : "No running conversations.",
          active.length ? "Active tasks\n" + lines(active, t => this.taskLine(t)) : "No active tasks.",
          `${questions.length} question(s) · ${ready.length} ready for review`,
        ].join("\n\n"), guardSpaces([...listed, ...active, ...questions, ...ready].map(i => i.space)),
        [...buttons, ...this.menu(ctx)]);
      }
      case "updates": {
        const recent = this.view.posts.filter(p => (p.text || p.file) && inScope(p.space))
          .sort((a, b) => b.at - a.at);
        return cards(recent, "No recent conversation updates. Use /status for current progress.", p => {
          const date = new Date(p.at);
          const time = p.at > 0 && Number.isFinite(date.getTime()) ? date.toISOString().replace("T", " ").slice(0, 16) + " UTC" : "";
          const download = `/file ${fileCode(p)}`;
          return {
            text: [this.source(p.space, { chat: p.chat, name: p.from }), time, p.text && sum(p.text, 3200),
              p.file && `${sum(p.file.name, 90)} · ${download}`].filter(Boolean).join("\n"),
            buttons: p.file ? [commandButton("Download", download)] : commandButtons("/agents"),
            omitPreview: !!p.file,
          };
        }, true);
      }
      case "agents":
        return cards(targets, "No running Assistants or Features.", t => {
          const buttons = personal ? [this.withButton(t), this.sendButton(t)] : [this.sendButton(t)];
          return { text: `${agentLine(t)}\n${buttons[0].command.trim()}`, buttons };
        });
      case "with":
      case "use": {
        if (!personal) throw new TelegramInputError("Use /send AGENT MESSAGE in a channel.");
        const t = choose(targets, agentCode, code, "Choose a running conversation from /agents.");
        if (rest || !this.o.workspace.currentTarget(t)) throw new TelegramInputError("Choose the exact running conversation from /agents.");
        const selection = { space: t.space, agent: agentCode(t), since: this.now() };
        this.settings.setFocus(ctx.route, selection);
        for (const [key, notice] of this.queue) if (same(notice.route, ctx.route)) this.queue.delete(key);
        return this.text(ctx, `${this.source(t.space, { chat: t.chat, name: t.name })}\nDialog open. Type a message or send an attachment. Only this conversation’s updates will arrive here. /tail replays recent messages. Other commands leave the dialog or switch agents.`,
          () => inScope(t.space) && this.settings.focusFor(ctx.route) === selection,
          { dialogMenu: true });
      }
      case "tail": {
        const selection = this.settings.focusFor(ctx.route);
        if (!selection) return reply("Open a dialog with /with before requesting its messages.", undefined, commandButtons("/agents"));
        const count = input ? Number(input) : 10;
        if (!/^[1-9]\d*$/.test(input || "10") || count > TELEGRAM_TAIL_LIMIT || media)
          return reply(`Use /tail for 10 messages or /tail N with a count from 1 to ${TELEGRAM_TAIL_LIMIT}.`);
        const t = choose(targets.filter(t => t.space === selection.space), agentCode, selection.agent,
          "The selected conversation is unavailable. Choose a running conversation from /agents.");
        return this.replay(ctx, t, selection, count);
      }
      case "new": {
        if (!personal) throw new TelegramInputError("Create Features from an authorized private chat.");
        const spaces = this.view.spaces.filter(space => space.canCreate && inScope(space.id));
        if (!code || (!rest && /^[1-9]\d*$/.test(code))) {
          return cards(spaces.map(space => ({ ...space, space: space.id })), "No local spaces are available for creating a Feature.", space => ({
            text: `New Feature in ${sum(space.name)}\n/new ${spaceCode(space.id)} NAME`,
            buttons: [commandButton("Select space", `/new ${spaceCode(space.id)} `)],
          }));
        }
        const space = choose(spaces, item => spaceCode(item.id), code, "Choose a local space from /new.");
        const guard = () => inScope(space.id);
        if (!rest) return reply(`Enter a name for the new Feature in ${sum(space.name)}.`, guard,
          [commandButton("Enter Feature name", `/new ${code} `)]);
        if ([...rest].length > 80 || /[\x00-\x1f\x7f]/.test(rest) || media)
          return reply("Use a single Feature name of up to 80 characters.", guard,
            [commandButton("Enter Feature name", `/new ${code} `)]);
        const result = await this.o.workspace.createFeature(space.id, rest, guard);
        if (!guard()) return;
        const withCode = agentCode({ space: space.id, id: `${space.id}:${result.id}` });
        return reply(`${this.source(space.id, { name: rest })}\n${result.pending ? "The IDE has yet to confirm the launch. Check /agents before trying again." : "Feature created. Open its dialog to send a message."}\n/with ${withCode}`,
          guard, [commandButton(`With ${sum(rest, 35)}`, `/with ${withCode}`), ...commandButtons("/agents", "/status")]);
      }
      case "send": {
        const selection = command ? undefined : this.settings.focusFor(ctx.route);
        if (!command && !selection) return reply("Choose a Feature or Assistant to send a message.", undefined, this.menu(ctx));
        const t = choose(selection ? targets.filter(t => t.space === selection.space) : targets, agentCode,
          selection?.agent ?? code, "Choose a running conversation with /with AGENT or send once with /send AGENT MESSAGE.");
        const message = command ? rest : text;
        if (!message && !media) throw new TelegramInputError("Include a message or attach a file.");
        const guard = () => inScope(t.space) && (!selection || this.settings.focusFor(ctx.route) === selection) &&
          this.o.workspace.currentTarget(t);
        if (!guard()) throw new TelegramInputError("That conversation is no longer available. Try /agents.");
        const file = media ? await ctx.lane.api.download(media, ctx.lane.abort.signal) : undefined;
        if (!guard()) return;
        await this.o.workspace.send(t, message, file, guard);
        return reply(`${this.source(t.space, { chat: t.chat, name: t.name })}\nMessage sent.`, guard,
          selection ? undefined :
            [...(personal ? [this.withButton(t)] : []), ...commandButtons("/updates", "/agents")]);
      }
      case "questions":
        return cards(questions, "No questions waiting.", q => {
          const source = this.source(q.space, { chat: q.chat, name: q.from });
          const open = `/question ${questionCode(q)}`;
          const simple = !q.plan && !q.parts?.length && !q.multi && q.choices.length <= 8;
          return {
            text: `${simple ? describeQuestion(q, source) : `${source}\n${sum(q.title)}`}\n${open}`,
            buttons: [commandButton(q.plan ? "Read plan" : "Open question", open),
              ...(simple ? answerButtons(q) : [])],
          };
        });
      case "question": {
        const q = choose(questions, questionCode, code, "This question is unavailable or changed. Refresh with /questions.");
        const guard = () => inScope(q.space);
        const source = this.source(q.space, { chat: q.chat, name: q.from });
        const detail = describeQuestion(q, source);
        const buttons = answerButtons(q);
        const delivered = detail.length > LIMIT && q.plan
          ? await this.sendFile(ctx, new File([this.settings.redact(detail)], "plan.txt", { type: "text/plain" }),
            `${source}\n${q.title}\nRead the plan before sending your decision.`, guard, buttons)
          : await reply(detail, guard, buttons);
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
        return reply(`${this.source(q.space, { chat: q.chat, name: q.from })}\nAnswer sent.`, guard, commandButtons("/questions"));
      }
      case "ready":
        return cards(ready, "No tasks or plans waiting for acceptance.", t => {
          const review = `/review ${taskCode(t)}`;
          return { text: `${this.taskLine(t)}\n${review}`, buttons: [commandButton("Review", review)] };
        });
      case "review": {
        const t = choose(ready, taskCode, code, "Choose a ready item from /ready.");
        const guard = () => inScope(t.space);
        const reviewed = await this.o.workspace.review(t);
        if (!guard()) return;
        const source = this.taskSource(t);
        const evidence = this.settings.redact(`${source}\n${reviewed.text}`);
        const delivered = evidence.length > LIMIT
          ? await this.sendFile(ctx, new File([evidence], "review.txt", { type: "text/plain" }), `${source}\nReview for ${t.ref}`, guard, commandButtons("/ready"))
          : await reply(evidence, guard, commandButtons("/ready"));
        if (!delivered || !guard()) return;
        const confirmation = randomBytes(6).toString("hex");
        if (this.reviews.size >= MAX_QUEUE) this.reviews.delete(this.reviews.keys().next().value!);
        this.reviews.set(confirmation, { route: ctx.route, task: t, stamp: reviewed.stamp, expires: this.now() + CODE_LIFETIME });
        const accept = `/accept ${confirmation}`;
        return reply(`${source}\n${t.ref} · ${reviewed.label}\nAfter reading the review, send ${accept} within 10 minutes.`, guard,
          [commandButton("Accept reviewed revision", accept)]);
      }
      case "accept": {
        const review = this.reviews.get(code);
        if (!review || !same(review.route, ctx.route) || review.expires <= this.now() || !inScope(review.task.space))
          throw new TelegramInputError("That acceptance code is unavailable. Use /review to see the current evidence.");
        this.reviews.delete(code);
        const guard = () => inScope(review.task.space);
        await this.o.workspace.accept(review.task, review.stamp, guard);
        return reply(`${this.taskSource(review.task)}\nAccepted ${review.task.ref}.`, guard, commandButtons("/ready", "/status"));
      }
      case "files":
        return cards(files, "No recent conversation files.", p => {
          const download = `/file ${fileCode(p)}`;
          return {
            text: `${this.source(p.space, { chat: p.chat, name: p.from })}\n${p.file!.name} · ${download}`,
            buttons: [commandButton("Download", download)],
            omitPreview: true,
          };
        });
      case "file": {
        const p = choose(files, fileCode, code, "Choose a file from /files.");
        return this.sendFile(ctx, await this.o.workspace.file(p), `${this.source(p.space, { chat: p.chat, name: p.from })}\n${p.file!.name}`,
          () => inScope(p.space), commandButtons("/files"));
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
