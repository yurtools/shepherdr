// Execute only the native question method with inert I/O, never Chat.init or a core.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Conversation } from "../core/chat-log.js";
import { terminalStamp } from "../core/remote-session.js";
import { codexOnScreen, codexQuestions, codexSteps } from "../core/asks.js";
const source = readFileSync(new URL("../mods/chat/main.js", import.meta.url), "utf8");
const start = source.indexOf("  answerCodex(ask, text, cx) {");
const end = source.indexOf("\n  pressScreen(", start);
const alerts: string[] = [];
const answer = new Function("codexOnScreen", "codexSteps", "terminalStamp", "toast", `return ({${source.slice(start, end)}}).answerCodex`)(codexOnScreen, codexSteps, terminalStamp, ({body}: any) => alerts.push(body));
const questions = codexQuestions({ questions: [{ question: "Fixture one?", options: ["A", "B"] }, { question: "Fixture two?", options: ["C", "D"] }] });
const screen = "Question 1/2 (2 unanswered) Fixture one? 1. A 2. B";
const text = JSON.stringify({ hookSpecificOutput: { decision: { behavior: "allow", updatedInput: { answers: { "Fixture one?": "A", "Fixture two?": "D" } } } } });
function fixture(run: (args: string[]) => Promise<any>) {
  alerts.length = 0;
  let conv = new Conversation("codex");
  conv.asked("fictional-call", {kind: "ask", id: "q0", text: "Fixture one?", questions: structuredClone(questions)});
  const ask = { item: conv.items[0] }, jobs: Promise<any>[] = [], sent: string[][] = [];
  const self: any = { addr: "fictional-t1", machine: null, kind: "codex", path: "/fictional/session.jsonl", logIdentity: "fictional-inode", logOwnerStamp: "fictional-owner", readEpoch: 1, historyClosed: false,
    t: {address:"fictional-t1",created_ms:1,pid:10,state:"live",foreground:{pid:11,name:"codex",cwd:"/fictional"}},
    codexCard: () => ({item: conv.items[0]}), sendIo: () => ({ hc: async (args: string[]) => { sent.push(args); return run(args); } }) };
  const cx: any = { spawn: (f: any) => jobs.push(Promise.resolve().then(() => f(cx))), notify() {}, sleep: async () => {} };
  return { self, ask, cx, sent, jobs, fork: () => { conv = conv.fork(); }, item: () => conv.items[0], press: () => answer.call(self, ask, text, cx) };
}
test("native questions refuse failed reads and stop after the first failed local key", async () => {
  const read = fixture(async () => ({code: 1, stdout: screen})); read.press(); await Promise.all(read.jobs);
  expect(read.sent).toHaveLength(1); expect(alerts[0]).toContain("can't be read");
  const key = fixture(async args => ({code: args[0] === "read" ? 0 : 1, stdout: screen})); key.press(); await Promise.all(key.jobs);
  expect(key.sent).toEqual([["read", "fictional-t1"], ["keys", "fictional-t1", "1"]]);
  expect(alerts[0]).toContain("didn't go through"); expect(key.self.codexAnswerBusy).toBeNull();
});
test("duplicate native submits cannot repeat the key sequence", async () => {
  const f = fixture(async () => ({code: 0, stdout: screen})); f.press(); f.press(); await Promise.all(f.jobs);
  expect(f.sent).toEqual([["read", "fictional-t1"], ["keys", "fictional-t1", "1"], ["keys", "fictional-t1", "2"]]);
  expect(f.self.codexAnswerBusy).toBeNull();
});
test("retired conversation during a read never receives an answer", async () => {
  const f = fixture(async () => { f.self.addr = "fictional-replacement"; return {code: 0, stdout: screen}; });
  f.press(); await Promise.all(f.jobs); expect(f.sent).toEqual([["read", "fictional-t1"]]);
});
test("a local paste failure stops before answering the next question", async () => {
  const f = fixture(async args => ({code: args[0] === "send" ? 1 : 0, stdout: screen}));
  const words = JSON.stringify({ hookSpecificOutput: { decision: { updatedInput: { answers: { "Fixture one?": "Other words", "Fixture two?": "C" } } } } });
  answer.call(f.self, f.ask, words, f.cx); await Promise.all(f.jobs);
  expect(f.sent.map(x => x[0])).toEqual(["read", "keys", "send"]); expect(alerts[0]).toContain("didn't go through");
});

for (const boundary of ["read", "keys", "sleep"]) test(`append fork during ${boundary} preserves a valid multi-question answer`, async () => {
  const f = fixture(async args => {
    if (args[0] === boundary) f.fork();
    return {code: 0, stdout: screen};
  });
  f.cx.sleep = async () => { if (boundary === "sleep") f.fork(); };
  f.press(); await Promise.all(f.jobs);
  expect(f.item()).not.toBe(f.ask.item);
  expect(f.sent).toEqual([["read", "fictional-t1"], ["keys", "fictional-t1", "1"], ["keys", "fictional-t1", "2"]]);
  expect(alerts).toEqual([]);
});
for (const change of ["payload", "id", "closed", "epoch", "terminal", "session"]) test(`changed ${change} during a read refuses native question input`, async () => {
  const f = fixture(async () => {
    f.fork();
    if (change === "payload") f.item().questions = [{...questions[0], text:"Changed question?"}, questions[1]];
    if (change === "id") f.item().id = "q100";
    if (change === "closed") f.item().closed = "dismissed";
    if (change === "epoch") f.self.readEpoch++;
    if (change === "terminal") f.self.t = {...f.self.t,created_ms:2,pid:20,foreground:{...f.self.t.foreground,pid:21}};
    if (change === "session") f.self.path = "/fictional/replacement.jsonl";
    return {code:0,stdout:screen};
  });
  f.press(); await Promise.all(f.jobs);
  expect(f.sent).toEqual([["read", "fictional-t1"]]);
  expect(f.self.codexAnswerBusy).toBeNull();
});
test("transport construction failure releases the native answer admission", async () => {
  const f = fixture(async () => ({code:0,stdout:screen}));
  const error = new Error("fictional setup failure"); f.self.sendIo = () => { throw error; };
  f.press();
  const results = await Promise.allSettled(f.jobs);
  expect(results[0]).toMatchObject({status:"fulfilled"});
  expect(alerts[0]).toContain("could not be sent");
  expect(f.self.codexAnswerBusy).toBeNull();
  expect(f.sent).toEqual([]);
});
