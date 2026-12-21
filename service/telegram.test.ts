import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TelegramAPI, TelegramButton, TelegramMedia, TelegramMessage, TelegramUpdate } from "./telegram-api.ts";
import { agentCode, fileCode, questionCode, spaceCode, taskCode } from "./telegram-commands.ts";
import { TelegramSettings } from "./telegram-settings.ts";
import { Telegram } from "./telegram.ts";
import type { TelegramAnswer, TelegramPost, TelegramQuestion, TelegramState, TelegramTarget, TelegramTask } from "./telegram-workspace.ts";

const TOKEN = "123456:abcdefghijklmnop0123456789";
const TIME = 1_900_000_000_000;
const direct = "123";
const channel = "-100123";
const agent: TelegramTarget = { space: "alpha", id: "report", chat: "t:report", name: "Report export", kind: "feature", state: "Working" };
const other: TelegramTarget = { space: "beta", id: "other", chat: "t:other", name: "Billing", kind: "feature", state: "Working" };
const readyPlan: TelegramTask = { space: "alpha", id: "task1", ref: "SHEP-10", name: "Export plan", state: "ready", planning: "Plan", ready: true, feature: agent.id };
const question: TelegramQuestion = { space: "alpha", chat: agent.chat, revision: "rev1", id: "q1", title: "Which format?", choices: ["PDF", "HTML"] };
const plan = { ...question, id: "q2", title: "Approve this plan?", plan: "Implementation. ".repeat(320), choices: ["Approve", "Keep planning"], noteRequiredFor: 1 };
const post: TelegramPost = { space: "alpha", chat: agent.chat, id: "file1", at: TIME + 10_000, from: agent.name, file: { name: "report.pdf", path: "/test/report.pdf" } };

class FakeTelegram implements TelegramAPI {
  incoming: TelegramUpdate[] = [];
  sent: { chat: string; text: string; buttons?: readonly TelegramButton[] }[] = [];
  files: { chat: string; file: File; caption?: string; buttons?: readonly TelegramButton[] }[] = [];
  offsets: (number | undefined)[] = [];
  downloads: TelegramMedia[] = [];
  failNextText = false;
  onUsernameLookup?: () => void;
  async getUsername() {
    this.onUsernameLookup?.();
    return "shepherdr_bot";
  }
  async updates(offset?: number) {
    this.offsets.push(offset);
    return this.incoming.splice(0);
  }
  async sendText(chat: string, text: string, _signal?: AbortSignal, buttons?: readonly TelegramButton[]) {
    if (this.failNextText) {
      this.failNextText = false;
      throw new Error("Delivery failed");
    }
    this.sent.push({ chat, text, buttons });
  }
  async sendFile(chat: string, file: File, caption?: string, _signal?: AbortSignal, buttons?: readonly TelegramButton[]) {
    this.files.push({ chat, file, caption, buttons });
  }
  async download(media: TelegramMedia) {
    this.downloads.push(media);
    return new File(["fixture"], media.file_name ?? "file", { type: media.mime_type });
  }
}

function fixture(dir = mkdtempSync(join(tmpdir(), "shep-telegram-")), started = TIME) {
  let clock = started;
  let serving = true;
  let id = 1;
  const api = new FakeTelegram();
  const sent: { t: TelegramTarget; text: string; file?: File }[] = [];
  const decisions: { q: TelegramQuestion; answer: TelegramAnswer }[] = [];
  const accepted: [TelegramTask, string][] = [];
  const created: { space: string; name: string }[] = [];
  const history = new Map<string, TelegramPost[][]>();
  const state: TelegramState = {
    online: true, spaces: [{ id: "alpha", name: "Alpha", canCreate: true }, { id: "beta", name: "Beta", canCreate: false }],
    targets: [agent, other], tasks: [readyPlan], questions: [question, plan], posts: [post], features: [agent, other],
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
    tail: (target, count) => history.get(target.id)?.slice(-count) ?? [],
    close() {},
    watched: () => [],
    async createFeature(space, name, allowed) {
      if (allowed?.()) {
        created.push({ space, name });
        state.targets.push({ space, id: space + ":checkout", chat: "t:checkout", kind: "feature", name, state: "Idle" });
      }
      return { id: "checkout" };
    },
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
  return {
    telegram, api, state, dir, sent, decisions, accepted, created, history, add, command,
    advance: (milliseconds: number) => { clock += milliseconds; },
    stopServing: () => { serving = false; },
  };
}

const buttonCommands = (message?: { buttons?: readonly TelegramButton[] }) =>
  message?.buttons?.map(button => button.copy_text.text) ?? [];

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
  expect(buttonCommands(api.sent.find(m => m.chat === direct))).toContain(`/with ${agentCode(agent)}`);
  expect(buttonCommands(api.sent.find(m => m.chat === direct))).not.toContain(`/with ${agentCode(other)}`);
  expect(broadcast).toContain("Billing");
  expect(broadcast).not.toContain("Report export");
  expect(buttonCommands(api.sent.find(m => m.chat === channel)).some(command => command.startsWith("/with "))).toBe(false);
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

test("private and channel buttons copy full commands without needing the bot username", async () => {
  const { telegram, api, command } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  telegram.settings.save("beta", { mode: "enabled", target: channel });
  let lookups = 0;
  api.onUsernameLookup = () => { lookups++; };

  await command("/start");
  expect(api.sent).toHaveLength(1);
  expect(buttonCommands(api.sent[0])).toEqual(expect.arrayContaining([
    "/updates", "/status", "/questions", "/ready", "/on", "/agents", "/new",
  ]));
  expect(api.sent[0]?.buttons).toContainEqual({
    text: "/status", copy_text: { text: "/status" },
  });
  expect(telegram.settings.followingSince(telegram.settings.route(null)!)).toBeNull();
  await command("/agents");
  expect(api.sent.at(-1)?.text).toContain("Alpha → Report export");
  expect(api.sent.at(-1)?.text).toContain(`/with ${agentCode(agent)}`);
  expect(api.sent.at(-1)?.buttons).toContainEqual({
    text: "With Report export", copy_text: { text: `/with ${agentCode(agent)}` },
  });
  await command("/agents", {}, channel);
  expect(api.sent.at(-1)?.text).toContain("Beta → Billing");
  expect(api.sent.at(-1)?.buttons).toContainEqual({
    text: "Send message", copy_text: { text: `/send ${agentCode(other)} ` },
  });
  expect(buttonCommands(api.sent.at(-1)).some(command => command.startsWith("/with "))).toBe(false);
  await command("/unknown");
  expect(api.sent.at(-1)?.text).toContain("Unknown command");
  expect(buttonCommands(api.sent.at(-1))).toEqual(expect.arrayContaining(["/agents", "/help"]));
  expect(lookups).toBe(0);
  telegram.close();
}, 15_000);

test("an addressed command does not send a reply after the destination changes during username lookup", async () => {
  const { telegram, api, command } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  api.onUsernameLookup = () => {
    telegram.settings.save(null, { mode: "enabled", target: "987" });
    telegram.changed();
  };
  await command("/status@shepherdr_bot");
  expect(api.sent).toEqual([]);
  telegram.close();
});

test("with routes private messages and attachments exclusively to the selected target until quit", async () => {
  const { telegram, api, command, sent } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  await command(`/with ${agentCode(agent)}`);
  expect(api.sent.at(-1)?.text).toContain("Alpha → Report export");
  expect(buttonCommands(api.sent.at(-1))).toEqual(["/tail", "/agents", "/start", "/exit"]);

  await command(`/with ${agentCode(other)}`, { from: { id: 999 } });
  await command("/exit", { forward_origin: {} });
  await command("/exit@another_bot");
  await command("Keep the PDF layout");
  expect(api.sent.at(-1)?.buttons).toEqual([{ text: "Exit", copy_text: { text: "/exit" } }]);
  await command("", { document: { file_id: "image", file_name: "design.png", mime_type: "image/png" } });
  expect(buttonCommands(api.sent.at(-1))).toEqual(["/exit"]);
  expect(sent.map(m => [m.t.id, m.text, m.file?.name])).toEqual([
    [agent.id, "Keep the PDF layout", undefined],
    [agent.id, "", "design.png"],
  ]);

  await command(`/with ${agentCode(other)}`);
  await command("Check the invoice");
  await command("/quit");
  await command("Do not route this");
  expect(sent.map(m => [m.t.id, m.text])).toEqual([
    [agent.id, "Keep the PDF layout"],
    [agent.id, ""],
    [other.id, "Check the invoice"],
  ]);
  expect(buttonCommands(api.sent.at(-1))).toEqual(expect.arrayContaining(["/agents", "/new"]));
  telegram.close();
}, 15_000);

test("focus survives a restart, and exit or any other slash command clears it", async () => {
  const original = fixture();
  original.telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  await original.command(`/with ${agentCode(agent)}`);
  original.telegram.close();

  const { telegram, state, command, sent, api } = fixture(original.dir, TIME + 5000);
  state.targets = [agent];
  await command("After restarting", {}, direct, 20);
  expect(sent.map(m => m.text)).toEqual(["After restarting"]);
  await command("/exit", {}, direct, 21);
  await command("No default target", {}, direct, 22);
  await command(`/with ${agentCode(agent)}`, {}, direct, 23);
  await command("/status", {}, direct, 24);
  expect(buttonCommands(api.sent.at(-1))).toContain(`/with ${agentCode(agent)}`);
  await command("Still no default target", {}, direct, 25);
  await command(`/with ${agentCode(agent)}`, {}, direct, 26);
  await command("/unknown@shepherdr_bot", {}, direct, 27);
  await command("Still left by the unknown command", {}, direct, 28);
  expect(sent.map(m => m.text)).toEqual(["After restarting"]);
  await command(`/with ${agentCode(agent)}`, {}, direct, 29);
  await command(`/send ${agentCode(agent)} One message outside the dialog`, {}, direct, 30);
  await command("Still left by the one-off message", {}, direct, 31);
  expect(sent.map(m => m.text)).toEqual(["After restarting", "One message outside the dialog"]);
  telegram.close();
}, 20_000);

test("tail replays the selected agent's messages together in order and leaves the dialog open", async () => {
  const { telegram, api, command, history, sent } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  history.set(agent.id, Array.from({ length: 12 }, (_, i) => [
    { ...post, id: `agent-${i + 1}`, at: TIME - 60_000 + i, text: `Reply #${i + 1}`, file: undefined },
  ]));
  history.set(other.id, [[{ ...post, space: other.space, chat: other.chat, text: "Other agent history", file: undefined }]]);

  await command("/tail");
  expect(api.sent.at(-1)?.text).toContain("Open a dialog");
  await command(`/with ${agentCode(agent)}`);
  expect(buttonCommands(api.sent.at(-1))).toContain("/tail");
  const start = api.sent.length;
  await command("/tail");
  expect(api.sent.slice(start)).toHaveLength(1);
  expect(api.sent.at(-1)?.text.split("\n").filter(line => /^Reply #\d+$/.test(line))).toEqual(
    Array.from({ length: 10 }, (_, i) => `Reply #${i + 3}`),
  );
  expect(api.sent.at(-1)?.text).toStartWith("Alpha → Report export");
  expect(buttonCommands(api.sent.at(-1))).toEqual(["/exit"]);

  await command("/tail 2");
  expect(api.sent.at(-1)?.text.split("\n").filter(line => /^Reply #\d+$/.test(line))).toEqual(["Reply #11", "Reply #12"]);
  await command("/tail 41");
  expect(api.sent.at(-1)?.text).toContain("a count from 1 to 40");
  expect(buttonCommands(api.sent.at(-1))).toEqual(["/exit"]);
  await command("Continue the work");
  expect(sent.map(m => [m.t.id, m.text])).toEqual([[agent.id, "Continue the work"]]);

  await command(`/with ${agentCode(other)}`);
  await command("/tail 1");
  expect(api.sent.at(-1)?.text).toContain("Other agent history");
  await command("/exit");
  await command("/tail 1");
  expect(api.sent.at(-1)?.text).toContain("Open a dialog");
  telegram.close();
}, 30_000);

test("long tail replays are delivered together in one file with only Exit", async () => {
  const { telegram, api, command, history } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  const first = "First reply " + "x".repeat(2300);
  const last = "Last reply " + "y".repeat(2300);
  history.set(agent.id, [
    [{ ...post, id: "first", text: first, file: undefined }],
    [{ ...post, id: "last", text: last, file: undefined }, post],
  ]);
  await command(`/with ${agentCode(agent)}`);
  await command("/tail 2");
  expect(api.sent).toHaveLength(1);
  expect(api.files).toHaveLength(1);
  expect(api.files[0]?.file.name).toBe("recent-messages.txt");
  const transcript = await api.files[0].file.text();
  expect(transcript.indexOf(first)).toBeGreaterThan(0);
  expect(transcript.indexOf(last)).toBeGreaterThan(transcript.indexOf(first));
  expect(transcript).toContain(`report.pdf · /file ${fileCode(post)}`);
  expect(buttonCommands(api.files[0])).toEqual(["/exit"]);
  telegram.close();
});

test("a focused dialog stops routing in either direction after its space changes destinations", async () => {
  const { telegram, state, command, api, sent } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  state.posts = [];
  await command(`/with ${agentCode(agent)}`);
  telegram.settings.save("alpha", { mode: "enabled", target: channel });
  state.posts.push({ ...post, id: "new-recipient", at: TIME + 3000, text: "Reply after route change", file: undefined });
  await command("Do not send across routes");
  expect(sent).toEqual([]);
  expect(api.sent.some(m => m.text.includes("Reply after route change"))).toBe(false);
  expect(buttonCommands(api.sent.at(-1))).toEqual(["/exit"]);
  telegram.close();
});

test("with delivers only the selected agent's replies, questions, and progress, all with only Exit", async () => {
  const { telegram, state, command, api, advance } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  state.posts = [];
  state.questions = [];
  state.tasks = [{ ...readyPlan, state: "work", progress: 10, ready: false }];
  await telegram.tick();
  await command(`/with ${agentCode(agent)}`);
  const start = api.sent.length;
  advance(1500);
  state.posts = [
    { ...post, id: "old-reply", at: TIME + 1000, text: "Older reply", file: undefined },
    { ...post, id: "focused-reply", at: TIME + 3000, text: "Reply from the selection", file: undefined },
    { ...post, id: "other-reply", at: TIME + 3000, space: other.space, chat: other.chat, from: other.name,
      text: "Reply from another Feature", file: undefined },
  ];
  state.questions = [question, { ...question, id: "remote", space: other.space, chat: other.chat, title: "An unrelated question" }];
  state.targets = [{ ...agent, state: "working" }, other];
  state.tasks = [{ ...state.tasks[0], progress: 40 }];
  await telegram.tick();
  await telegram.tick();
  await telegram.tick();
  await telegram.tick();
  const focused = api.sent.slice(start);
  expect(focused).toHaveLength(4);
  expect(focused.some(m => m.text.endsWith("\nWorking"))).toBe(true);
  expect(focused.map(buttonCommands)).toEqual([["/exit"], ["/exit"], ["/exit"], ["/exit"]]);
  expect(api.sent.filter(m => m.text.includes("Reply from the selection"))).toHaveLength(1);
  expect(api.sent.filter(m => m.text.includes("40%"))).toHaveLength(1);
  expect(focused.find(m => m.text.includes(question.title))?.text).toContain(`/question ${questionCode(question)}`);
  expect(api.sent.some(m => /Older reply|Reply from another Feature|An unrelated question/.test(m.text))).toBe(false);

  await command("/quit");
  advance(1500);
  state.posts.push({ ...post, id: "after-quit", at: TIME + 6500, text: "Posted after quitting", file: undefined });
  await telegram.tick();
  expect(api.sent.some(m => m.text.includes("Posted after quitting"))).toBe(false);
  telegram.close();
}, 15_000);

test("with suspends other agents' updates while following is on, then resumes the general feed", async () => {
  const { telegram, state, command, api, advance } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  state.posts = [];
  await command("/on");
  await command(`/with ${agentCode(agent)}`);
  advance(2000);
  const incoming = { ...post, space: other.space, chat: other.chat, from: other.name, file: undefined };
  state.posts = [
    { ...post, id: "focused-while-on", at: TIME + 6000, text: "Selected reply while following", file: undefined },
    { ...incoming, id: "background-during-focus", at: TIME + 6000, text: "Background reply during dialog" },
  ];
  await telegram.tick();
  expect(api.sent.filter(m => m.text.includes("Selected reply while following"))).toHaveLength(1);
  await command("/exit");
  advance(2000);
  state.posts.push({ ...incoming, id: "background-after-focus", at: TIME + 10000, text: "New general reply after exit" });
  await telegram.tick();
  expect(api.sent.some(m => m.text.includes("Background reply during dialog"))).toBe(false);
  expect(api.sent.filter(m => m.text.includes("New general reply after exit"))).toHaveLength(1);
  telegram.close();
}, 15_000);

test("new exposes only eligible destinations and leaves conversation entry explicit", async () => {
  const { telegram, command, api, created, sent } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  await command(`/with ${agentCode(agent)}`);
  const startIndex = api.sent.length;
  await command("/new");
  expect(api.sent.slice(startIndex).flatMap(buttonCommands)).toContain(`/new ${spaceCode("alpha")} `);
  expect(api.sent.slice(startIndex).flatMap(buttonCommands)).not.toContain(`/new ${spaceCode("beta")} `);

  await command(`/new ${spaceCode("beta")} Ineligible Feature`);
  expect(created).toEqual([]);
  const creationIndex = api.sent.length;
  await command(`/new ${spaceCode("alpha")} Checkout receipt`);
  expect(created).toEqual([{ space: "alpha", name: "Checkout receipt" }]);
  const withCreated = `/with ${agentCode({ ...agent, id: "alpha:checkout" })}`;
  expect(api.sent.slice(creationIndex).flatMap(buttonCommands)).toEqual(expect.arrayContaining([withCreated, "/agents"]));
  await command("Do not send until I choose a Feature");
  expect(sent).toEqual([]);
  const agentIndex = api.sent.length;
  await command("/agents");
  const createdMessage = api.sent.slice(agentIndex).find(m => m.text.includes("Checkout receipt"));
  expect(buttonCommands(createdMessage)).toContain(withCreated);
  telegram.close();
}, 15_000);

test("questions use the exact revision, and accepting a plan requires reading the evidence", async () => {
  const { telegram, api, state, command, decisions, accepted } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  await command("/questions");
  expect(api.sent).toHaveLength(2);
  expect(api.sent[0]?.text).toContain("Alpha → Report export");
  expect(api.sent[0]?.text).toContain(question.title);
  expect(api.sent[1]?.text).toContain(plan.title);
  const openQuestion = `/question ${questionCode(question)}`;
  expect(buttonCommands(api.sent[0])).toEqual(expect.arrayContaining([
    openQuestion, `/answer ${questionCode(question)} 1`, `/answer ${questionCode(question)} 2`, "/start",
  ]));
  expect(buttonCommands(api.sent[1])).toEqual([`/question ${questionCode(plan)}`, "/start"]);
  await command(openQuestion);
  const options = buttonCommands(api.sent.at(-1));
  expect(options).toEqual([`/answer ${questionCode(question)} 1`, `/answer ${questionCode(question)} 2`, "/start"]);
  await command(options[0]);
  expect(decisions).toEqual([{ q: question, answer: { choice: 0 } }]);
  state.questions = [{ ...question, revision: "rev2" }, plan];
  await command(options[1]);
  expect(decisions).toHaveLength(1);
  await command(`/answer ${questionCode(plan)} 1`);
  expect(decisions).toHaveLength(1);
  await command(`/question ${questionCode(plan)}`);
  const reviewed = api.files[0];
  expect(reviewed?.caption).toContain("Alpha → Report export");
  expect(await reviewed?.file.text()).toContain(plan.plan);
  expect(buttonCommands(reviewed)).toEqual([
    `/answer ${questionCode(plan)} 1`, `/answer ${questionCode(plan)} 2 `, "/start",
  ]);
  await command(buttonCommands(reviewed)[0]);
  expect(decisions[1]?.q).toEqual(plan);
  await command("/ready");
  expect(api.sent.at(-1)?.text).toContain("Alpha → Report export");
  const reviewCommand = buttonCommands(api.sent.at(-1))[0];
  expect(reviewCommand).toBe(`/review ${taskCode(readyPlan)}`);
  await command(reviewCommand);
  expect(api.sent.at(-2)?.text).toContain("Evidence for Export plan");
  expect(buttonCommands(api.sent.at(-2)).some(command => command.startsWith("/accept "))).toBe(false);
  const [acceptCommand] = buttonCommands(api.sent.at(-1));
  expect(acceptCommand).toMatch(/^\/accept [\da-f]{12}$/);
  await command(acceptCommand);
  await command(acceptCommand);
  expect(accepted).toEqual([[readyPlan, "revision"]]);
  expect(JSON.stringify(telegram.audit.snapshot())).not.toContain(acceptCommand.split(" ")[1]);
  telegram.close();
}, 25_000);

test("updates send one sourced message per item, six items per request, with older items on demand", async () => {
  const { telegram, api, state, command } = fixture();
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  state.posts = Array.from({ length: 8 }, (_, index) => ({
    ...post, id: `update-${index}`, at: TIME + index * 60_000, text: `Update ${index}`, file: index === 7 ? post.file : undefined,
  }));
  await command("/updates");
  expect(api.sent).toHaveLength(6);
  for (const [index, message] of api.sent.entries()) {
    expect(message.text.split("\n").slice(0, 3)).toEqual([
      "Alpha → Report export",
      new Date(state.posts[index + 2].at).toISOString().replace("T", " ").slice(0, 16) + " UTC",
      `Update ${index + 2}`,
    ]);
    expect(message.text.match(/Update \d+/g)).toHaveLength(1);
  }
  expect(buttonCommands(api.sent.at(-1))).toEqual([`/file ${fileCode(state.posts[7])}`, "/updates 2", "/start"]);
  await command("/updates 2");
  expect(api.sent.slice(6).map(message => message.text.split("\n").at(-1))).toEqual(["Update 0", "Update 1"]);
  expect(buttonCommands(api.sent.at(-1))).not.toContain("/updates 3");
  telegram.close();
}, 15_000);

test("audit records incoming sender decisions and successful text delivery without ignored text or attachment details", async () => {
  const f = fixture();
  const { telegram, api, dir } = f;
  telegram.settings.save(null, { mode: "enabled", token: TOKEN, target: direct });
  f.add("Outsider text", {}, "999");
  f.add("Forwarded text", { forward_origin: {} });
  await telegram.tick();
  expect(api.sent).toHaveLength(0);
  expect(telegram.audit.snapshot().entries).toHaveLength(2);
  expect(telegram.audit.snapshot().entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ direction: "incoming", result: "ignored", chat: "999", sender: "999", reason: expect.any(String) }),
    expect.objectContaining({ direction: "incoming", result: "ignored", chat: direct, sender: direct, reason: expect.any(String) }),
  ]));
  expect(telegram.audit.snapshot().entries.every(entry => entry.preview === undefined)).toBe(true);

  api.failNextText = true;
  await f.command("/start");
  expect(api.sent).toHaveLength(1);
  expect(api.sent[0]?.text).not.toContain("Tap a button");
  expect(telegram.audit.snapshot().entries.filter(entry => entry.direction === "outgoing")).toHaveLength(1);
  await f.command(`/file ${fileCode(post)}`);
  expect(api.files).toHaveLength(1);
  expect(telegram.audit.snapshot().entries.filter(entry => entry.direction === "outgoing")).toHaveLength(1);

  await f.command(`/send ${agentCode(agent)} ${TOKEN}`, {
    document: { file_id: "doc", file_name: "private-attachment.pdf", mime_type: "application/pdf" },
  });
  await f.command(`/send ${agentCode(agent)} Credential reference ${TOKEN}`);
  await f.command("/files");
  expect(f.api.sent.at(-1)?.text).toContain(post.file!.name);
  const snapshot = telegram.audit.snapshot();
  expect(snapshot.entries).toContainEqual(expect.objectContaining({
    direction: "incoming", result: "admitted", chat: direct, sender: direct, at: expect.any(Number), preview: expect.stringContaining("Credential reference"),
  }));
  expect(snapshot.entries.filter(entry => entry.direction === "outgoing")).toHaveLength(4);
  expect(snapshot.entries[0]).toMatchObject({ direction: "outgoing", result: "sent" });
  expect(snapshot.entries[0]?.preview).toBeUndefined();
  const serialized = JSON.stringify(snapshot);
  for (const privateText of [TOKEN, "Outsider text", "Forwarded text", "Tap a button", "private-attachment.pdf", post.file!.name])
    expect(serialized).not.toContain(privateText);
  telegram.close();
  const restarted = fixture(dir);
  expect(restarted.telegram.audit.snapshot().entries).toEqual(snapshot.entries);
  restarted.telegram.close();
}, 15_000);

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
