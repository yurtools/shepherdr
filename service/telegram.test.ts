import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TelegramAPI, TelegramMedia, TelegramMessage, TelegramUpdate } from "./telegram-api.ts";
import { agentCode, fileCode, questionCode, taskCode } from "./telegram-commands.ts";
import { TelegramSettings } from "./telegram-settings.ts";
import { Telegram } from "./telegram.ts";
import type { TelegramAnswer, TelegramPost, TelegramQuestion, TelegramState, TelegramTarget, TelegramTask } from "./telegram-workspace.ts";

const TOKEN = "123456:abcdefghijklmnop0123456789";
const TIME = 1_900_000_000_000;
const direct = "123";
const channel = "-100123";
const agent: TelegramTarget = { space: "alpha", id: "report", chat: "t:report", name: "Report export", kind: "feature", state: "Working" };
const other: TelegramTarget = { space: "beta", id: "other", chat: "t:other", name: "Billing", kind: "feature", state: "Working" };
const readyPlan: TelegramTask = { space: "alpha", id: "task1", ref: "SHEP-10", name: "Export plan", state: "ready", planning: "Plan", ready: true };
const question: TelegramQuestion = { space: "alpha", chat: agent.chat, revision: "rev1", id: "q1", title: "Which format?", choices: ["PDF", "HTML"] };
const plan = { ...question, id: "q2", title: "Approve this plan?", plan: "Implementation. ".repeat(320), choices: ["Approve", "Keep planning"] };
const post: TelegramPost = { space: "alpha", chat: agent.chat, id: "file1", at: TIME + 10_000, from: agent.name, file: { name: "report.pdf", path: "/test/report.pdf" } };

class FakeTelegram implements TelegramAPI {
  incoming: TelegramUpdate[] = [];
  sent: { chat: string; text: string }[] = [];
  files: { chat: string; file: File }[] = [];
  offsets: (number | undefined)[] = [];
  downloads: TelegramMedia[] = [];
  async getUsername() { return "shepherdr_bot"; }
  async updates(offset?: number) {
    this.offsets.push(offset);
    return this.incoming.splice(0);
  }
  async sendText(chat: string, text: string) { this.sent.push({ chat, text }); }
  async sendFile(chat: string, file: File) { this.files.push({ chat, file }); }
  async download(media: TelegramMedia) {
    this.downloads.push(media);
    return new File(["fixture"], media.file_name ?? "file", { type: media.mime_type });
  }
}

function fixture(dir = mkdtempSync(join(tmpdir(), "shep-telegram-"))) {
  let clock = TIME;
  let serving = true;
  let id = 1;
  const api = new FakeTelegram();
  const sent: { t: TelegramTarget; text: string; file?: File }[] = [];
  const decisions: { q: TelegramQuestion; answer: TelegramAnswer }[] = [];
  const accepted: [TelegramTask, string][] = [];
  const state: TelegramState = {
    online: true, spaces: [{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }],
    targets: [agent, other], tasks: [readyPlan], questions: [question, plan], posts: [post],
  };
  const telegram = new Telegram({ dir, serving: () => serving, client: () => api, now: () => clock, workspace: {
    sample: allows => ({
      ...state,
      targets: state.targets.filter(t => allows(t.space)),
      tasks: state.tasks.filter(t => allows(t.space)),
      questions: state.questions.filter(q => allows(q.space)),
      posts: state.posts.filter(p => allows(p.space)),
    }),
    currentTarget: () => true,
    close() {},
    watched: () => [],
    async send(t, text, file, allowed) { if (allowed?.()) sent.push({ t, text, file }); },
    async answer(q, answer, allowed) { if (allowed?.()) decisions.push({ q, answer }); },
    async review(t) { return { stamp: "revision", text: `Evidence for ${t.name}`, label: "Accept plan" }; },
    async accept(t, stamp, allowed) { if (allowed?.()) accepted.push([t, stamp]); },
    async file() { return new File(["document"], "report.pdf", { type: "application/pdf" }); },
    async screenshot() { return new File(["png"], "editor.png", { type: "image/png" }); },
  } });
  const add = (text: string, extra: Partial<TelegramMessage> = {}, chat = direct, updateId = id++) => {
    clock += 2000;
    const kind = chat.startsWith("-") ? "channel" : "private";
    const msg: TelegramMessage = {
      chat: { type: kind, id: Number(chat) }, date: clock / 1000, message_id: updateId, text,
      ...(kind === "channel" ? { sender_chat: { id: Number(chat) } } : { from: { id: Number(chat) } }), ...extra,
    };
    api.incoming.push(kind === "channel" ? { update_id: updateId, channel_post: msg } : { update_id: updateId, message: msg });
  };
  const command = async (...args: Parameters<typeof add>) => { add(...args); await telegram.tick(); };
  return { telegram, api, state, dir, sent, decisions, accepted, add, command, stopServing: () => { serving = false; } };
}

test("Telegram settings inherit credentials, hide tokens, and require a screenshot grant for a different target", () => {
  const dir = mkdtempSync(join(tmpdir(), "shep-telegram-config-"));
  const file = join(dir, "telegram.json");
  const settings = new TelegramSettings(file);
  expect(settings.route("alpha")).toBeNull();
  settings.save(null, { mode: "enabled", token: TOKEN, target: direct, screenshots: true });
  expect(settings.route("alpha")).toEqual({ token: TOKEN, target: direct, screenshots: true });
  settings.save("alpha", { mode: "inherit", target: channel });
  expect(settings.route("alpha")).toEqual({ token: TOKEN, target: channel, screenshots: false });
  settings.save("alpha", { mode: "disabled" });
  expect(settings.route("alpha")).toBeNull();
  expect(JSON.stringify(settings.view(null))).not.toContain(TOKEN);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(() => settings.save(null, { mode: "enabled", target: "not numeric" })).toThrow("numeric");
  expect(new TelegramSettings(file).route("beta")?.target).toBe(direct);
});

test("scoped status, messages, documents, and screenshots only reach the admitted chat", async () => {
  const { telegram, api, command, add, sent } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct, screenshots: true });
  telegram.settings.save("beta", { mode: "enabled", target: channel });
  add("/status", { from: { id: 999 } });
  add("/status", {}, "999");
  add("/status", { sender_chat: { id: -555 } }, channel);
  await telegram.tick();
  expect(api.sent).toEqual([]);
  add("/status");
  add("/status", {}, channel);
  await telegram.tick();
  const personal = api.sent.find(m => m.chat === direct)?.text;
  const broadcast = api.sent.find(m => m.chat === channel)?.text;
  expect(personal).toContain("Report export");
  expect(personal).not.toContain("Billing");
  expect(broadcast).toContain("Billing");
  expect(broadcast).not.toContain("Report export");
  await command(`/send@shepherdr_bot ${agentCode(agent)} Revise the draft`, {
    document: { file_id: "doc", file_name: "input.pdf", mime_type: "application/pdf" },
  });
  expect(sent[0]?.t).toEqual(agent);
  expect(sent[0]?.text).toBe("Revise the draft");
  expect(sent[0]?.file?.name).toBe("input.pdf");
  await command(`/send ${agentCode(agent)} cross-over`, {}, channel);
  expect(sent).toHaveLength(1);
  await command(`/send ${agentCode(other)} Check the billing change`, {}, channel);
  expect(sent[1]).toMatchObject({ t: other, text: "Check the billing change" });
  await command(`/file ${fileCode(post)}`);
  await command("/screenshot", {}, channel);
  expect(api.files.map(m => [m.chat, m.file.name])).toEqual([[direct, "report.pdf"]]);
  await command("/screenshot");
  expect(api.files.map(m => [m.chat, m.file.name])).toEqual([[direct, "report.pdf"], [direct, "editor.png"]]);
  telegram.close();
}, 15_000);

test("questions use the exact revision, and accepting a plan requires reading the evidence", async () => {
  const { telegram, api, state, command, decisions, accepted } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  await command(`/answer ${questionCode(question)} 1`);
  expect(decisions).toEqual([{ q: question, answer: { choice: 0 } }]);
  state.questions = [{ ...question, revision: "rev2" }, plan];
  await command(`/answer ${questionCode(question)} 2`);
  expect(decisions).toHaveLength(1);
  await command(`/answer ${questionCode(plan)} 1`);
  expect(decisions).toHaveLength(1);
  await command(`/question ${questionCode(plan)}`);
  const reviewed = api.files[0]?.file;
  expect(await reviewed?.text()).toContain(plan.plan);
  await command(`/answer ${questionCode(plan)} 1`);
  expect(decisions[1]?.q).toEqual(plan);
  await command(`/review ${taskCode(readyPlan)}`);
  const code = api.sent.flatMap(m => m.text.match(/\/accept [\da-f]{12}/) ?? []).at(-1);
  expect(code).toBeDefined();
  await command(code!);
  await command(code!);
  expect(accepted).toEqual([[readyPlan, "revision"]]);
  telegram.close();
}, 20_000);

test("Telegram emits scoped progress and new questions once, and ignores duplicate updates after restart", async () => {
  const f = fixture();
  f.telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  f.state.questions = [];
  f.state.posts = [];
  f.state.tasks = [{ ...readyPlan, state: "work", progress: 10, ready: false }];
  await f.command("/on");
  f.state.tasks = [{ ...f.state.tasks[0], progress: 40 }];
  f.state.questions = [question];
  await f.telegram.tick();
  await f.telegram.tick();
  await f.telegram.tick();
  expect(f.api.sent.filter(m => m.text.includes("40%"))).toHaveLength(1);
  expect(f.api.sent.filter(m => m.text.includes("Which format?"))).toHaveLength(1);
  f.state.questions = [];
  await f.telegram.tick();
  f.state.questions = [question];
  await f.telegram.tick();
  expect(f.api.sent.filter(m => m.text.includes("Which format?"))).toHaveLength(1);
  await f.command(`/send ${agentCode(agent)} Once`, {}, direct, 10);
  expect(f.sent).toHaveLength(1);
  expect(JSON.parse(readFileSync(join(f.dir, "telegram-updates.json"), "utf8"))["123456"].id).toBe(10);
  f.telegram.close();
  const restarted = fixture(f.dir);
  expect(restarted.telegram.settings.followingSince(restarted.telegram.settings.route(null)!)).toBe(TIME + 2000);
  await restarted.command(`/send ${agentCode(agent)} Once`, {}, direct, 10);
  expect(restarted.api.offsets).toEqual([11]);
  expect(restarted.sent).toEqual([]);
  restarted.stopServing();
  await restarted.command("/status");
  expect(restarted.api.sent).toEqual([]);
  restarted.telegram.close();
}, 15_000);


test("Telegram is quiet by default and /on and /off affect only the destination's pushes", async () => {
  const f = fixture();
  f.telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  f.telegram.settings.save("beta", { mode: "enabled", target: channel });
  f.state.posts = [];
  await f.telegram.tick();
  f.state.posts = [{ ...post, id: "quiet", file: undefined, text: "Available on demand", at: TIME + 1000 }];
  await f.telegram.tick();
  expect(f.api.sent).toHaveLength(0);
  await f.command("/updates");
  expect(f.api.sent.at(-1)?.text).toContain("Available on demand");

  await f.command("/on");
  f.state.posts = [
    ...f.state.posts,
    { ...post, id: "old", file: undefined, text: "Late arrival from before /on", at: TIME + 3000 },
    { ...post, id: "latest", file: undefined, text: "Pushed to this chat", at: TIME + 5000 },
    { ...post, id: "other", file: undefined, space: other.space, chat: other.chat, text: "Other destination", at: TIME + 5000 },
  ];
  await f.telegram.tick();
  expect(f.api.sent.filter(m => m.text.includes("Pushed to this chat"))).toHaveLength(1);
  expect(f.api.sent.some(m => m.text.includes("Late arrival") || m.chat === channel)).toBe(false);

  await f.command("/off");
  const count = f.api.sent.length;
  f.state.posts.push({ ...post, id: "paused", file: undefined, text: "New while paused", at: TIME + 7000 });
  await f.telegram.tick();
  expect(f.api.sent).toHaveLength(count);
  await f.command("/updates");
  expect(f.api.sent.at(-1)?.text).toContain("New while paused");
  expect(f.api.sent.at(-1)?.text).not.toContain("Other destination");
  f.telegram.close();

  const restarted = fixture(f.dir);
  expect(restarted.telegram.settings.followingSince(restarted.telegram.settings.route(null)!)).toBeNull();
  restarted.telegram.close();
}, 15_000);


test("Mini App destinations keep status in the app and link actionable alerts", async () => {
  const f = fixture();
  f.telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct, miniUser: direct });
  f.state.questions = [];
  f.state.posts = [];
  f.state.tasks = [{ ...readyPlan, state: "work", progress: 20, ready: false }];
  await f.command("/app");
  expect(f.api.sent.at(-1)?.text).toContain("https://t.me/shepherdr_bot?startapp");
  await f.command("/on");
  f.state.posts = [{ ...post, id: "mini-post", text: "Routine reply", at: TIME + 6000 }];
  f.state.tasks = [{ ...f.state.tasks[0], progress: 70 }];
  await f.telegram.tick();
  expect(f.api.sent.some(m => m.text.includes("Routine reply") || m.text.includes("70%"))).toBe(false);
  f.state.tasks = [readyPlan];
  f.state.questions = [question];
  await f.telegram.tick();
  await f.telegram.tick();
  expect(f.api.sent.some(m => m.text.includes(`?startapp=question-${questionCode(question)}`))).toBe(true);
  expect(f.api.sent.some(m => m.text.includes(`?startapp=task-${taskCode(readyPlan)}`))).toBe(true);
  f.telegram.close();
}, 15_000);
