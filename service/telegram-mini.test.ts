import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentCode, fileCode, questionCode, taskCode } from "./telegram-commands.ts";
import { TelegramMini, type TelegramMiniIO } from "./telegram-mini.ts";
import { TelegramMiniAuth } from "./telegram-mini-auth.ts";
import { TelegramSettings } from "./telegram-settings.ts";
import type { TelegramQuestion, TelegramState, TelegramTarget, TelegramTask } from "./telegram-workspace.ts";
import type { MiniSnapshot } from "../web/shared/telegram-mini.ts";

const BOT = "12345:abcdefghijklmnopqrstuvwxyz123456";
const TIME = Date.now();
const OWNER = "owner";
const ready: TelegramTask = { id: "PRJ-1", space: "project", ref: "PRJ-1", name: "Ship", taskKey: "project#1", state: "ready", ready: true, feature: "open" };
const blocked: TelegramTask = { id: "PRJ-2", space: "project", ref: "PRJ-2", name: "Blocked", taskKey: "project#2", state: "need", ready: false, canResume: true };
const todo: TelegramTask = { id: "PRJ-3", space: "project", ref: "PRJ-3", name: "Todo", taskKey: "project#3", state: "todo", ready: false, canDone: true };
const target: TelegramTarget = { id: "project:open", space: "project", chat: "t:core-terminal", name: "Open feature", kind: "feature", state: "working" };
const question: TelegramQuestion = { space: "project", chat: target.chat, id: "question-now", revision: "internal-question-revision", title: "Ready?", choices: ["Yes", "No"] };
const post = { id: "file-now", space: "project", chat: target.chat, at: TIME, from: "Open", file: { name: "plan.pdf", path: "/private/physical/plan.pdf" } };
const decision = "b".repeat(64);

function signed(user: number, query: string) {
  const fields = new URLSearchParams({ auth_date: String(Math.floor(TIME / 1000)), query_id: query, user: JSON.stringify({ id: user }) });
  const key = createHmac("sha256", "WebAppData").update(BOT).digest();
  const text = [...fields].sort().map(([k, v]) => `${k}=${v}`).join("\n");
  fields.set("hash", createHmac("sha256", key).update(text).digest("hex"));
  return fields.toString();
}

async function fixture(overrides: Partial<TelegramMiniIO["workspace"]> = {}) {
  const settings = new TelegramSettings(join(await mkdtemp(join(tmpdir(), "telegram-mini-")), "telegram.json"));
  settings.save(null, { mode: "enabled", token: BOT, target: "-100501", screenshots: true, miniUser: "1001" });
  settings.save("hidden", { mode: "enabled", target: "-100502", miniUser: "1002" });
  const route = settings.route("project")!;
  const since = TIME - 5000;
  settings.follow(route, since);
  settings.follow(route, null);
  const state: TelegramState = {
    online: true, spaces: [{ id: "project", name: "Project" }, { id: "hidden", name: "Hidden" }],
    targets: [target], tasks: [ready, blocked, todo, { ...ready, id: "HIDE-1", space: "hidden", name: "Secret project information" }],
    questions: [question], posts: [post], dialog: [post, { ...post, id: "reply", file: undefined, from: "You", who: "you", text: "Go ahead." }],
    features: [
      { id: "main", space: "project", name: "Assistant", kind: "assistant", state: "stopped" },
      { id: "open", space: "project", name: "Open feature", kind: "feature", state: "working", chat: target.chat },
      { id: "worked", space: "project", name: "Recent activity", kind: "feature", state: "stopped", lastOutput: TIME - 1000 },
      { id: "old", space: "project", name: "Old history", kind: "feature", state: "stopped", lastOutput: TIME - 6000 },
    ],
  };
  const calls: unknown[] = [];
  const auth = new TelegramMiniAuth(settings, () => TIME);
  const workspace: TelegramMiniIO["workspace"] = {
    async review(task) { calls.push(["review", task.id]); return { stamp: decision, text: "Review the plan.", label: "Accept plan" }; },
    async accept(task, stamp, allow) { expect(allow?.()).toBe(true); calls.push(["accept", task.id, stamp]); },
    async answer(q, answer, allow) { expect(allow?.()).toBe(true); calls.push(["answer", q.revision, answer]); },
    async send(t, text, file, allow) { expect(allow?.()).toBe(true); calls.push(["send", t.chat, text, await file?.text()]); },
    async changeTask(t, action, allow) { expect(allow?.()).toBe(true); calls.push([action, t.id]); },
    async screenshot() { return new File(["shot"], "editor.png", { type: "image/png" }); },
    async file(item) { calls.push(["file", item.file?.path]); return new File(["bytes"], "plan.pdf", { type: "application/pdf" }); },
    ...overrides,
  };
  const mini = new TelegramMini({ workspace, state: () => state, settings, auth, available: () => true });
  async function request(op: string, value?: object | FormData, session = "", owner = OWNER) {
    const content = value && !(value instanceof FormData) ? { "content-type": "application/json" } : undefined;
    const headers = new Headers(content);
    headers.set("X-Telegram-Session", session);
    return mini.handle(new Request(`http://test/api/telegram-mini/${op}`, {
      method: value ? "POST" : "GET", headers, body: value instanceof FormData ? value : value ? JSON.stringify(value) : undefined,
    }), op.split("?")[0], owner);
  }
  const login = async (query = "a", user = 1001) => {
    const result = await request("login", { initData: signed(user, query) });
    expect(result.status).toBe(200);
    return (await result.json() as { session: string }).session;
  };
  return { request, login, settings, calls, state, since };
}

test("Mini App filters scope and features and does not serialize internal paths or tokens", async () => {
  const f = await fixture();
  expect((await f.request("snapshot")).status).toBe(401);
  expect((await f.request("login", { initData: signed(9999, "wrong") })).status).toBe(401);
  const session = await f.login();
  expect((await f.request("snapshot", undefined, session, "another-owner")).status).toBe(401);
  const raw = await (await f.request("snapshot", undefined, session)).text();
  expect(raw).not.toContain(BOT);
  expect(raw).not.toContain("Secret project");
  expect(raw).not.toContain("physical");
  expect(raw).not.toContain("internal-question-revision");
  expect(raw).not.toContain(target.chat);
  const snapshot = JSON.parse(raw) as MiniSnapshot;
  expect(snapshot.spaces).toEqual([{ id: "project", name: "Project", following: false, since: f.since, screenshots: true }]);
  expect(snapshot.features.map(f => f.name)).toEqual(["Assistant", "Open feature", "Recent activity"]);
  expect(snapshot.tasks[0].feature).toBe(snapshot.features[1].id);
  expect(snapshot.features[1].chat).toBe(agentCode(target));
  expect(snapshot.questions[0].id).toBe(questionCode(question));
  expect(snapshot.posts[0].file).toEqual({ name: "plan.pdf" });
  expect(snapshot.posts[1]).toMatchObject({ from: "You", who: "you", text: "Go ahead." });
  const blockedByScope = await f.request("action", { kind: "review", space: "hidden", task: taskCode(ready) }, session);
  expect(blockedByScope.status).toBe(404);
  expect(f.calls).toEqual([]);
});

test("review receipts bind task, destination, and session and can be used once", async () => {
  const f = await fixture();
  const session = await f.login(), another = await f.login("b");
  const task = taskCode(ready);
  const show = await f.request("action", { kind: "review", space: "project", task }, session);
  const raw = await show.text();
  expect(raw).not.toContain(decision);
  const { review } = JSON.parse(raw);
  expect(review).toMatchObject({ task, text: "Review the plan.", label: "Accept plan" });
  const action = { kind: "accept", space: "project", task, receipt: review.receipt };
  expect((await f.request("action", action, another)).status).toBe(409);
  expect((await f.request("action", action, session)).status).toBe(200);
  expect((await f.request("action", action, session)).status).toBe(409);
  expect(f.calls).toEqual([["review", ready.id], ["accept", ready.id, decision]]);
});

test("routes the structured answer, approved task controls, and attachment to their existing workspace handlers", async () => {
  const f = await fixture();
  const session = await f.login();
  const action = (kind: string, fields: object) => f.request("action", { kind, space: "project", ...fields }, session);
  expect((await action("resume", { task: taskCode(blocked) })).status).toBe(200);
  expect((await action("done", { task: taskCode(ready) })).status).toBe(404);
  expect((await action("done", { task: taskCode(todo) })).status).toBe(200);
  expect((await action("answer", { question: questionCode(question), answer: { choice: 0 } })).status).toBe(200);
  expect((await action("answer", { question: questionCode(question), answer: { choice: 3.5 } })).status).toBe(400);
  const form = new FormData();
  form.set("action", JSON.stringify({ kind: "send", space: "project", chat: agentCode(target), text: "Change this." }));
  form.set("file", new File(["report"], "report.txt"));
  expect((await f.request("action", form, session)).status).toBe(200);
  const file = await f.request("attachment?id=" + fileCode(post), undefined, session);
  expect(file.headers.get("cache-control")).toBe("no-store");
  expect(await file.text()).toBe("bytes");
  expect((await f.request("attachment?id=/etc/passwd", undefined, session)).status).toBe(404);
  expect(f.calls).toEqual([["resume", blocked.id], ["done", todo.id], ["answer", question.revision, { choice: 0 }],
    ["send", target.chat, "Change this.", "report"], ["file", post.file.path]]);
});

test("withholds the screenshot if the destination changes during capture", async () => {
  let finish!: (file: File) => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const capture = new Promise<File>(resolve => { finish = resolve; });
  const f = await fixture({ async screenshot() { start(); return capture; } });
  const session = await f.login();
  const operation = f.request("screenshot?space=project", undefined, session);
  await started;
  f.settings.save(null, { mode: "enabled", screenshots: false });
  finish(new File(["private image"], "editor.png", { type: "image/png" }));
  const response = await operation;
  expect(response.status).toBe(403);
  expect(await response.text()).not.toContain("private image");
  const forbidden = await f.request("screenshot?space=project", undefined, session);
  expect(forbidden.status).toBe(403);
});


test("accepts a full-length Unicode message while bounding an oversized action", async () => {
  const f = await fixture();
  const session = await f.login();
  const text = "文".repeat(12_000);
  const send = { kind: "send", space: "project", chat: agentCode(target), text };
  expect((await f.request("action", send, session)).status).toBe(200);
  expect(f.calls).toEqual([["send", target.chat, text, undefined]]);
  expect((await f.request("action", { ...send, surplus: "x".repeat(256 * 1024) }, session)).status).toBe(413);
  expect(f.calls).toHaveLength(1);
});
