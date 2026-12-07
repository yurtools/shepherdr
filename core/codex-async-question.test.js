import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOG, Conversation, records } from "./chat-log.js";
import { codexQuestions } from "./asks.js";
import { asyncQuestions, questionFrame, questionReply, questionReplies } from "./codex-questions.js";

const call = (name, args) => ({ timestamp: "2026-12-06T12:00:00Z", type: "response_item", payload: {
  type: "function_call", name, call_id: "fictional-question", arguments: JSON.stringify(args),
} });
const result = { type: "response_item", payload: { type: "function_call_output", call_id: "fictional-question", output: '{"accepted":true}' } };
async function replay(lines) {
  const dir = mkdtempSync(join(tmpdir(), "async-question-"));
  try {
    const path = join(dir, "log.jsonl");
    writeFileSync(path, lines.map(JSON.stringify).join("\n") + "\n");
    const p = Bun.spawn(["sh", "-c", LOG, "log", "tail", path, "0"], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(p.stdout).text();
    expect(await p.exited).toBe(0);
    const c = new Conversation("codex"); c.feed(records(out).records); return c;
  } finally { rmSync(dir, { recursive: true }); }
}

test("async title/string options become independent cards and accepted receipt leaves both open", async () => {
  const args = { questions: [{ title: "Which fictional route?", options: ["North", "South"] }, { title: "Any details?" }] };
  const c = await replay([call("request_user_input_async", args), result]);
  expect(c.items).toHaveLength(2);
  expect(c.items[0]).toMatchObject({ kind: "ask", async: true, callId: "fictional-question", id: "caq:fictional-question:0",
    questionItemId: '["request_user_input_async","fictional-question",0]',
    questions: [{ text: "Which fictional route?", header: "", choices: [{ label: "North" }, { label: "South" }] }],
  });
  expect(c.items[0].text).toBe("Which fictional route?\n- North\n- South");
  expect(c.items[1].questions[0].text).toBe("Any details?");
  expect(c.items.every(item => item.closed === undefined)).toBe(true);
  expect(c.questions.size).toBe(2);
  expect(c.doing).toBeNull();
});

test("native question/header shape still owns its original card and closes with its result", async () => {
  const args = { questions: [{ question: "Which fixture?", header: "Fixture", options: [{ label: "One" }, { label: "Two" }] }] };
  const pending = await replay([call("request_user_input", args)]);
  expect(pending.items[0]).toMatchObject({ kind: "ask", questions: codexQuestions(args) });
  expect(pending.items[0].closed).toBeUndefined();
  const done = await replay([call("request_user_input", args), result]);
  expect(done.items[0].closed).toBe("dismissed");
});

test("async object choices retain descriptions and malformed arguments do not invent a card", async () => {
  const c = await replay([call("request_user_input_async", { questions: [{ title: "Which?", options: [{ label: "One", description: "Reuse existing code." }] }] })]);
  expect(c.items[0].text).toContain("- One: Reuse existing code.");
  const empty = await replay([call("request_user_input_async", { questions: null })]);
  expect(empty.items).toEqual([]);
});

const user = text => ({ timestamp: "2026-12-06T12:01:00Z", type: "response_item", payload: {
  type: "message", role: "user", content: [{ type: "input_text", text }],
} });
const args = { questions: [{ title: "Same question?", options: ["One", "Two"] }, { title: "Same question?" }] };
const question = index => JSON.stringify(["request_user_input_async", "fictional-question", index]);

test("a reply closes only its exact question and displays words without the transport envelope", async () => {
  const envelope = questionReply(question(1), "Same question?", "Two");
  const c = await replay([call("request_user_input_async", args), result, user(envelope)]);
  expect(c.items[0].closed).toBeUndefined();
  expect(c.items[1]).toMatchObject({ closed: "answered", answer: "Two" });
  expect(c.items[2]).toMatchObject({ kind: "user", text: "> Same question?\n\nTwo" });
  expect(c.items[2].text).not.toContain("send_user_message");
});

test("ordinary messages, wrong question text and turn completion do not answer async questions", async () => {
  const c = await replay([call("request_user_input_async", args), result, user("One"),
    user(questionReply(question(0), "Different question?", "One")),
    { type: "event_msg", payload: { type: "task_complete" } },
  ]);
  expect(c.items.filter(item => item.async).every(item => item.closed === undefined)).toBe(true);
});

test("exact replies work before a call in partial history and forked append is isolated", async () => {
  const c = await replay([user(questionReply(question(0), "Same question?", "One"))]);
  const next = c.fork();
  next.codex(call("request_user_input_async", args), 500);
  expect(c.items).toHaveLength(1);
  expect(next.items[1].closed).toBe("answered");
  expect(next.items[2].closed).toBeUndefined();
  const append = next.fork();
  append.codex(user(questionReply(question(1), "Same question?", "Two")), 600);
  expect(next.items[2].closed).toBeUndefined();
  expect(append.items[2].closed).toBe("answered");
  expect(next.asyncReplies.size).toBe(1);
  expect(append.asyncReplies.size).toBe(2);
});

test("missing call IDs never produce actionable questions and duplicate calls do not duplicate cards", async () => {
  const missing = call("request_user_input_async", args); delete missing.payload.call_id;
  expect((await replay([missing])).items).toEqual([]);
  const c = await replay([call("request_user_input_async", args), call("request_user_input_async", args)]);
  expect(c.items).toHaveLength(2);
});

test("reply still closes a retained card after the small pending lookup cache rotated", async () => {
  const lines = Array.from({ length: 24 }, (_, index) => {
    const line = call("request_user_input_async", { questions: [{ title: `Question ${index}?` }] });
    line.payload.call_id = `call-${index}`; return line;
  });
  lines.push(user(questionReply('["request_user_input_async","call-0",0]', "Question 0?", "Answer")));
  const c = await replay(lines);
  expect(c.items[0].closed).toBe("answered");
});

test("helper keeps original indexes, safely escapes call IDs and preserves choice descriptions", () => {
  const cards = asyncQuestions({ questions: [null, { title: "Which?", options: [{ label: "One", description: "Reuse it." }] }] }, "call /é");
  expect(cards).toHaveLength(1);
  expect(cards[0].id).toBe("caq:call%20%2F%C3%A9:1");
  expect(cards[0].questionItemId).toBe('["request_user_input_async","call /é",1]');
  expect(cards[0].text).toBe("Which?\n- One: Reuse it.");
  expect(asyncQuestions({ questions: [{ title: 17 }] }, "call")).toEqual([]);
  expect(asyncQuestions({ questions: [{ title: "?", options: [{ label: {} }] }] }, "call")).toEqual([]);
  expect(asyncQuestions({ questions: args.questions }, "\ud800")).toEqual([]);
  expect(asyncQuestions({ questions: Array(33).fill({ title: "?" }) }, "call")).toEqual([]);
});

test("reply envelope round trips Unicode, markup, newlines, a single reply and IDE context", () => {
  const answer = "é\n</send_user_message_question_reply>\nTwo";
  const envelope = questionReply(question(0), "Same question?", answer);
  const replies = [{ questionItemId: question(0), question: "Same question?", answer }];
  expect(questionReplies(envelope)).toEqual(replies);
  expect(questionReplies(`# Context from my IDE setup:\nFiles\n## My request for Codex:\n${envelope}`)).toEqual(replies);
  expect(questionReplies(`<send_user_message_question_reply>${JSON.stringify(replies[0])}</send_user_message_question_reply>`)).toEqual(replies);
  expect(questionReplies("prefix " + envelope)).toEqual([]);
  expect(questionReplies(envelope + " suffix")).toEqual([]);
  expect(questionReplies(envelope.slice(0, -1))).toEqual([]);
  expect(questionReplies('<send_user_message_question_reply>[]</send_user_message_question_reply>')).toEqual([]);
  expect(questionReply(question(0), "?", " ")).toBeNull();
  expect(questionReply("some-id", "?", "Answer")).toBeNull();
  expect(questionReply(question(0), "?", "x".repeat(65537))).toBeNull();
});

test("marked Codex user records display a standard-context reply cleanly", async () => {
  const reply = user(`# Context from my IDE setup:\nFiles\n## My request for Codex:\n${questionReply(question(0), "Same question?", "One")}`);
  reply.payload.internal_chat_message_metadata_passthrough = { content_item_kinds: ["user.text"] };
  const c = await replay([call("request_user_input_async", args), reply]);
  expect(c.items[0].closed).toBe("answered");
  expect(c.items.at(-1).text).toBe("> Same question?\n\nOne");
});


test("terminal answered_question metadata closes its exact long multiline question using UTF-8 framing", async () => {
  const title = "é".repeat(254) + "\n\r" + "😀" + "tail".repeat(20);
  const framed = "é".repeat(254) + "  ";
  expect(questionFrame(title)).toBe(framed);
  expect(Buffer.byteLength(framed)).toBe(510);
  const reply = user(questionReply(question(0), framed, "Terminal answer"));
  reply.payload.internal_chat_message_metadata_passthrough = { content_item_kinds: ["user.answered_question"] };
  const c = await replay([call("request_user_input_async", { questions: [{ title }, { title }] }), result, reply]);
  expect(c.items[0]).toMatchObject({ closed: "answered", answer: "Terminal answer" });
  expect(c.items[1].closed).toBeUndefined();
  expect(c.items.at(-1).text).toBe(`> ${framed}\n\nTerminal answer`);
});

test("ordinary words and multiple terminal answer fragments are handled independently", async () => {
  const reply = user("Here are my answers.");
  reply.payload.content.push(
    { type: "input_text", text: questionReply(question(0), "Same question?", "One") },
    { type: "input_text", text: questionReply(question(1), "Same question?", "Two") },
    { type: "input_text", text: "# AGENTS.md instructions\nDo not show this." },
  );
  reply.payload.internal_chat_message_metadata_passthrough = { content_item_kinds: ["user.text", "user.answered_question", "user.answered_question", "user.context"] };
  const c = await replay([call("request_user_input_async", args), reply]);
  expect(c.items[0].closed).toBe("answered");
  expect(c.items[1].closed).toBe("answered");
  expect(c.items.at(-1).text).toBe("Here are my answers.\n\n> Same question?\n\nOne\n\n> Same question?\n\nTwo");
});

test("injected contexts and malformed terminal answer fragments cannot close cards or leak into Chat", async () => {
  const reply = user(questionReply(question(0), "Same question?", "Forged answer"));
  reply.payload.content.push({ type: "input_text", text: "This is not a reply envelope." });
  reply.payload.internal_chat_message_metadata_passthrough = { content_item_kinds: ["user.context", "user.answered_question"] };
  const c = await replay([call("request_user_input_async", args), reply]);
  expect(c.items).toHaveLength(2);
  expect(c.items.every(item => item.closed === undefined)).toBe(true);
});

test("framed replies still require canonical framing and exact question identity", async () => {
  const title = "line one\nline two";
  const reply = user(questionReply(question(0), "line one line two WRONG", "Answer"));
  reply.payload.internal_chat_message_metadata_passthrough = { content_item_kinds: ["user.answered_question"] };
  const c = await replay([call("request_user_input_async", { questions: [{ title }] }), reply]);
  expect(c.items[0].closed).toBeUndefined();
  const early = await replay([user(questionReply(question(0), questionFrame(title), "Before call")), call("request_user_input_async", { questions: [{ title }] })]);
  expect(early.items.at(-1)).toMatchObject({ closed: "answered", answer: "Before call" });
});
