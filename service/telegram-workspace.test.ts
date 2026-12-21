import { expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Watcher } from "./chats.ts";
import { Compat } from "./compat.ts";
import { TelegramWorkspace } from "./telegram-workspace.ts";

const token = "a".repeat(64);
const syntheticPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);

async function fixture(activityFile?: string) {
  const dir = await mkdtemp(join(tmpdir(), "shep-telegram-workspace-"));
  const folder = join(dir, "project");
  await mkdir(folder);
  const t = (address: string, labels: Record<string, string> = {}) => ({
    address, pid: 15, created_ms: 19, state: "live", cwd: folder, labels,
    foreground: { pid: 20, name: "claude", cwd: folder }, status: { app: "claude", state: "working" },
  });
  const terminals = new Map([
    ["t1", t("t1", { "herdr.role": "coordinator", "herdr.coordinator.space": "sp" })],
    ["t2", t("t2", { "herdr.role": "feature", "herdr.feature": "f1", "herdr.coordinator.space": "sp" })],
    ["t3", t("t3", { "herdr.role": "coordinator", "herdr.coordinator.space": "private" })],
    ["t4", { ...t("t4"), foreground: { pid: 10, name: "bash", cwd: folder } }],
  ]);
  const watchers = new Map<string, Watcher>();
  const removed: string[] = [];
  const actions: any[] = [];
  const compat = new Compat();
  Object.assign(compat, { terminalsOf: (addr: string) => terminals.get(addr), terminalsAll: () => [...terminals.values()] });
  const spaces = [
    { id: "sp", name: "Project", folder, assistant: "t1", tabs: [{ id: "feature", name: "Telegram", terminals: ["t2"] }] },
    { id: "private", name: "Private", folder, assistant: "t3", tabs: [] },
    { id: "shell", name: "Shell", folder, assistant: "t4", tabs: [] },
  ];
  const plan = {
    id: 1, slug: "project", ref: "SHEP-1", key: "project#1", title: "Telegram plan", space: "sp", folder, section: "ready",
    planning: { kind: "plan", phase: "submitted", revision: 2 }, readRevision: "store-1",
  };
  const update = (rows: any[] = [plan]) => compat.snapshot({ host: "testing", user: "Person", machines: [], spaces, sections: [], rows });
  update();
  const hub = { terminals, up: true, connectionEpoch: 1, call: async (_method: string, { terminal }: { terminal:string }) => terminals.get(terminal) };
  const chats = {
    watch: (addr: string, watcher: Watcher, background: boolean) => { expect(background).toBe(true); watchers.set(addr, watcher); },
    unwatch: (addr: string) => { removed.push(addr); watchers.delete(addr); },
  };
  const attachedDir = join(dir, "attachments");
  const captures: string[] = [];
  const workspace = new TelegramWorkspace({
    hub: hub as never, compat, chats: chats as never, attachedDir, activityFile,
    capture: async filename => { captures.push(filename); await writeFile(filename, syntheticPng); },
    act: async body => {
      actions.push(body);
      if (body.type === "evidence") return { state: "ready", status: "ready", evidence: {
        decision_token: token, planning: { ...plan.planning, body: "Verify Telegram across settings scopes." },
      } };
      return { ok: true };
    },
  });
  return { workspace, hub, watches: watchers, terminals, folder, dir, compat, update, plan, removed, captures, actions, attachedDir };
}

test("space scoping follows only approved destination agents and rechecks exact foreground before a send", async () => {
  const f = await fixture();
  const sample = f.workspace.sample(space => space !== "private");
  expect(sample.spaces.map(s => s.id)).toEqual(["sp", "private", "shell"]);
  expect(sample.targets.map(a => [a.name, a.kind])).toEqual([["Assistant", "assistant"], ["Telegram", "feature"]]);
  expect(f.workspace.watched()).toEqual(["t1", "t2"]);

  const feature = sample.targets[1];
  await f.workspace.send(feature, "Read this", new File(["notes"], "notes.md"));
  const [action] = f.actions;
  expect(action).toMatchObject({ type: "send", chat: feature.chat, text: "Read this", human: true });
  expect(await readFile(action.attachments[0], "utf8")).toBe("notes");
  expect((await lstat(action.attachments[0])).mode & 0o777).toBe(0o600);

  const old = f.terminals.get("t2")!;
  f.hub.call = async () => ({ ...old, foreground: { ...old.foreground, name: "bash" } });
  await expect(f.workspace.send(feature, "Do not send")).rejects.toThrow("conversation changed");
  f.hub.call = async () => old;
  await expect(f.workspace.send(feature, "Revoked", new File(["draft"], "draft.txt"), () => false)).rejects.toThrow("Telegram route changed");
  expect(f.actions).toHaveLength(1);

  f.workspace.sample(() => false);
  expect(f.removed).toEqual(["t1", "t2"]);
  f.hub.connectionEpoch++;
  expect(f.workspace.currentTarget(feature)).toBe(false);
});

test("calls the existing decision path for the exact current task or plan revision", async () => {
  const f = await fixture();
  const task = f.workspace.sample(space => space === "sp").tasks[0];
  const review = await f.workspace.review(task);
  expect(review).toEqual({ stamp: token, label: "Accept plan", text: "SHEP-1 · Telegram plan\n\nPlan · Revision 2\n\nVerify Telegram across settings scopes.\n\nAccept plan" });
  await f.workspace.accept(task, review.stamp);
  expect(f.actions).toEqual([
    { type: "evidence", task: "SHEP-1", taskKey: "project#1", featureOwner: undefined, readRevision: "store-1" },
    { type: "accept", task: "SHEP-1", taskKey: "project#1", featureOwner: undefined, readRevision: "store-1", expect: token },
  ]);
  f.update([{ ...f.plan, section: "done", done_at: Date.now() }]);
  await expect(f.workspace.accept(task, review.stamp)).rejects.toThrow("task or plan changed");
});

test("exposes human questions and CLI plans while keeping permissions, secrets and stale revisions out", async () => {
  const f = await fixture();
  const human = { id: "human", terminal: "t1", questionRevision: "live-card", words: { kind: "questions", questions: [{ text: "Which branch?", options: [{ name: "Main" }] }] } };
  const records = new Map<string, { id:string; terminal:string; words: { kind:string; title?:string; detail?:string }; questionRevision?:string; question?:unknown; req?:unknown; stale?:boolean }>([
    ["human", human],
    ["permission", { id: "permission", terminal: "t1", words: { kind: "permission" } }],
    ["plan", { id: "plan", terminal: "t1", req: { tool_name: "ExitPlanMode" }, words: { kind: "plan", title: "Implement", detail: "The body" } }],
    ["secret", { ...human, id: "secret", question: { rows: [{ secret: true }] } }],
    ["stale", { ...human, id: "stale", stale: true }],
  ]);
  f.compat.asks = { open: records, of: address => [...records.values()].filter(value => value.terminal === address) };
  const { questions } = f.workspace.sample(space => space === "sp");
  expect(questions.map(q => q.id)).toEqual(["human", "plan"]);
  expect(questions[1]).toMatchObject({ plan: "The body", choices: ["Approve", "Keep planning"] });

  await f.workspace.answer(questions[0], { choice: 0 });
  expect(f.actions[0]).toMatchObject({ type: "answer", question: "human", chat: "p:sp", revision: "live-card", choice: 0 });
  records.set("human", { ...human, questionRevision: "replaced" });
  await expect(f.workspace.answer(questions[0], { choice: 0 })).rejects.toThrow("question changed");
  expect(f.actions).toHaveLength(1);
});

test("exports only recent project-contained agent files and cleans up screenshot scratch", async () => {
  const f = await fixture();
  const path = join(f.folder, "report.pdf");
  const outside = join(f.dir, "outside.pdf");
  const img = join(f.folder, "check.png");
  await Promise.all([writeFile(path, "report"), writeFile(outside, "outside"), writeFile(img, syntheticPng)]);
  await symlink(outside, join(f.folder, "escape.pdf"));
  await symlink(f.dir, join(f.folder, "alias"), "dir");
  f.workspace.sample(space => space === "sp");

  const now = Date.now();
  const reader = { historyKey: "example", kind: "claude", conv: { items: [
    { id: "a", kind: "agent", at: now, text: "See [the report](report.pdf), [escape](escape.pdf), [alias](alias/outside.pdf), and [outside](../outside.pdf)." },
    { id: "b", kind: "agent", at: now, text: "![result](check.png)" },
    { id: "c", kind: "agent", at: now - 60 * 60 * 1000, text: "[expired](report.pdf)" },
  ] } };
  f.watches.get("t1")!(reader as never, f.terminals.get("t1")!);
  const posts = f.workspace.sample(space => space === "sp").posts;
  expect(posts.map(p => p.file?.name)).toEqual([undefined, "report.pdf", "escape.pdf", "outside.pdf", "check.png"]);
  const byName = (name: string) => posts.find(p => p.file?.name === name)!;
  expect(await (await f.workspace.file(byName("report.pdf"))).text()).toBe("report");
  expect(await (await f.workspace.file(byName("check.png"))).arrayBuffer()).toEqual(syntheticPng.buffer.slice(syntheticPng.byteOffset, syntheticPng.byteOffset + syntheticPng.byteLength));
  await expect(f.workspace.file(byName("escape.pdf"))).rejects.toThrow("unavailable");
  await expect(f.workspace.file(byName("outside.pdf"))).rejects.toThrow("unavailable");
  const image = await f.workspace.screenshot();
  expect({ name: image.name, type: image.type, size: image.size }).toEqual({ name: "shepherdr-editor.png", type: "image/png", size: 9 });
  await expect(lstat(f.captures[0])).rejects.toThrow("ENOENT");
});

test("tail retains older agent output independently of user messages and verifies the current route", async () => {
  const f = await fixture();
  const state = f.workspace.sample(() => true);
  const assistant = state.targets.find(t => t.chat === "p:sp")!;
  const other = state.targets.find(t => t.chat === "p:private")!;
  const old = Date.now() - 60 * 60_000;
  const items = Array.from({ length: 13 }, (_, i) => ({
    id: `agent-${i + 1}`, kind: "agent", at: old + i, text: `Agent reply ${i + 1}`,
  }));
  items.splice(12, 0, ...Array.from({ length: 42 }, (_, i) => ({
    id: `user-${i + 1}`, kind: "user", at: old + i, text: `User message ${i + 1}`,
  })));
  const reader = { historyKey: "agent-history", kind: "claude", conv: { items } };
  f.watches.get("t1")!(reader as never, f.terminals.get("t1")!);
  expect(f.workspace.sample(() => true).posts).toEqual([]);
  expect(f.workspace.tail(assistant, 2).map(parts => parts[0].text)).toEqual(["Agent reply 12", "Agent reply 13"]);
  expect(f.workspace.tail(other, 10)).toEqual([]);

  f.watches.get("t1")!({ ...reader, logUnverified: true } as never, f.terminals.get("t1")!);
  expect(f.workspace.tail(assistant, 10)).toEqual([]);
  f.watches.get("t1")!(reader as never, f.terminals.get("t1")!);
  f.hub.connectionEpoch++;
  expect(f.workspace.tail(assistant, 10)).toEqual([]);
  f.workspace.close();
});

test("transcript cards expose structured, current Codex questions only", async () => {
  const f = await fixture();
  const structured = {
    id: "cq:current", to: "p:sp", title: "Which option?", kind: "Question", choices: [{ label: "A" }],
    questionRevision: "current", questionRequest: { rows: [{ secret: false }] },
  };
  const cards = [
    structured,
    { ...structured, id: "ca:free-form", kind: "Form" },
    { ...structured, id: "ca:secret", questionRequest: { rows: [{ secret: true }] } },
    { ...structured, id: "cq:terminal", terminalOnly: true },
    { ...structured, id: "cq:stale", inventoryStale: true },
    { ...structured, id: "cq:copied", by: { chat: "SHEP-2/worker" } },
    { ...structured, id: "missing-request", questionRequest: undefined },
  ];
  Object.assign(f.compat, { chat: () => ({ messages: cards.map(question => ({ question })) }) });
  f.workspace.sample(space => space === "sp");
  f.watches.get("t1")!({ historyKey: "only-current" } as never, f.terminals.get("t1")!);
  expect(f.workspace.sample(space => space === "sp").questions.map(q => q.id)).toEqual(["cq:current"]);
});


test("retains real Feature output for the same space after closing the tab and restarting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shep-telegram-activity-"));
  const activityFile = join(dir, "activity.json");
  const first = await fixture(activityFile);
  first.workspace.sample(space => space === "sp");
  const at = Date.now();
  const reader = { historyKey: "feature-recording", kind: "claude", conv: { items: [
    { id: "output", kind: "agent", at, text: "An observable Feature reply." },
  ] } };
  first.watches.get("t2")!(reader as never, first.terminals.get("t2")!);
  expect(first.workspace.sample(space => space === "sp").features?.find(f => f.id === "f1")?.lastOutput).toBe(at);
  const stored = await readFile(activityFile, "utf8");
  expect(JSON.parse(stored)).toEqual([{ owner: "local", space: "sp", id: "f1", name: "Telegram", at }]);
  expect((await lstat(activityFile)).mode & 0o777).toBe(0o600);
  const restarted = await fixture(activityFile);
  restarted.terminals.delete("t2");
  restarted.update();
  expect(restarted.workspace.sample(space => space === "private").features?.every(f => f.id !== "f1")).toBe(true);
  const available = restarted.workspace.sample(space => space === "sp").features?.find(f => f.id === "f1");
  expect(available).toMatchObject({ id: "f1", space: "sp", name: "Telegram", state: "stopped", lastOutput: at });
  expect(available?.chat).toBeUndefined();
});

test("online task controls borrow the exact accepted action path and never mark a plan done directly", async () => {
  const f = await fixture();
  const ordinary = { ...f.plan, id: 2, ref: "SHEP-2", key: "project#2", title: "Clean up", section: "todo", planning: undefined };
  const blocked = { ...ordinary, id: 3, ref: "SHEP-3", key: "project#3", title: "Retry a stopped task",
    section: "needs", lastLog: { path: "log", kind: "claude" } };
  f.update([f.plan, ordinary, blocked]);
  const state = f.workspace.sample(space => space === "sp");
  const plan = state.tasks.find(t => t.ref === "SHEP-1")!;
  const finish = state.tasks.find(t => t.ref === "SHEP-2")!;
  const resume = state.tasks.find(t => t.ref === "SHEP-3")!;
  expect(plan.canDone).toBe(false);
  expect(finish.canDone).toBe(true);
  expect(resume.canResume).toBe(true);
  await expect(f.workspace.changeTask(plan, "done")).rejects.toThrow("task or plan changed");
  await expect(f.workspace.changeTask(resume, "resume", () => false)).rejects.toThrow("Telegram route changed");
  await f.workspace.changeTask(finish, "done");
  await f.workspace.changeTask(resume, "resume");
  expect(f.actions).toEqual([
    { type: "close", chat: "SHEP-2/worker", taskKey: "project#2", readRevision: "store-1", featureOwner: undefined },
    { type: "task-resume", chat: "SHEP-3/worker", taskKey: "project#3", readRevision: "store-1", featureOwner: undefined },
  ]);
});
