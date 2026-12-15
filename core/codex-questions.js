// Codex async questions are messages, not the blocking request_user_input picker.
// Their call result only acknowledges presentation. A later, exact user reply
// envelope identifies each question by its tool call and original array index.
import { codexQuestions } from "./asks.js";

const TOOL = "request_user_input_async";
const OPEN = "<send_user_message_question_reply>";
const CLOSE = "</send_user_message_question_reply>";
const MAX_WIRE = 262144;
const MAX_QUESTIONS = 32;
const text = (value, limit) => typeof value === "string" && value.trim().length > 0 && value.length <= limit;
const call = (value) => {
  if (!text(value, 2048)) return false;
  try { encodeURIComponent(value); return true; } catch { return false; }
};

/** Codex terminal framing: at most 512 UTF-8 bytes, on a character boundary,
 * then CR and LF become spaces. Keep this portable to the native JS runtime. */
export function questionFrame(question) {
  if (typeof question !== "string") return "";
  let bytes = 0, frame = "";
  for (const character of question) {
    const point = character.codePointAt(0);
    const size = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes + size > 512) break;
    bytes += size; frame += character;
  }
  return frame.replace(/[\r\n]/g, " ");
}

function itemId(value) {
  if (!text(value, 8192)) return false;
  try {
    const id = JSON.parse(value);
    return Array.isArray(id) && id.length === 3 && id[0] === TOOL && call(id[1]) && Number.isInteger(id[2]) && id[2] >= 0 && id[2] < MAX_QUESTIONS && JSON.stringify(id) === value;
  } catch { return false; }
}

/** Complete ask items, one per valid question. Invalid entries never renumber later questions. */
export function asyncQuestions(args, callId) {
  if (!call(callId)) return [];
  let parsed = args;
  try {
    if (typeof args === "string") {
      if (args.length > MAX_WIRE) return [];
      parsed = JSON.parse(args);
    }
  } catch { return []; }
  if (!Array.isArray(parsed?.questions) || parsed.questions.length > MAX_QUESTIONS) return [];
  return parsed.questions.flatMap((raw, index) => {
    if (!raw || typeof raw !== "object" || !text(raw.question ?? raw.title, 8192) || raw.header != null && (typeof raw.header !== "string" || raw.header.length > 1024)) return [];
    if (raw.options != null && (!Array.isArray(raw.options) || raw.options.length > 32 || raw.options.some(option => {
      if (typeof option === "string") return !text(option, 4096);
      return !option || !text(option.label, 4096) || option.description != null && (typeof option.description !== "string" || option.description.length > 8192);
    }))) return [];
    const [question] = codexQuestions({ questions: [raw] });
    if (!question) return [];
    const questionItemId = JSON.stringify([TOOL, callId, index]);
    return [{ kind: "ask", async: true, callId, questionItemId,
      id: `caq:${encodeURIComponent(callId)}:${index}`,
      text: [question.text, ...question.choices.map(choice => `- ${choice.label}${choice.description ? `: ${choice.description}` : ""}`)].join("\n"),
      questions: [question] }];
  });
}

function validReply(reply) {
  return reply && typeof reply === "object" && itemId(reply.questionItemId) && text(reply.question, 8192) && text(reply.answer, 65536);
}

/** Exact provider envelope, or null when the reply is incomplete or too large. */
export function questionReply(questionItemId, question, answer) {
  const reply = { questionItemId, question, answer };
  if (!validReply(reply)) return null;
  const envelope = OPEN + JSON.stringify([reply]) + CLOSE;
  return envelope.length <= MAX_WIRE ? envelope : null;
}

/** Recognize only a complete envelope (also allowing Codex's standard IDE context prefix). */
export function questionReplies(value) {
  if (typeof value !== "string" || value.length > MAX_WIRE) return [];
  let source = value.trim();
  if (source.startsWith("# Context from my IDE setup:\n")) {
    const delimiter = "\n## My request for Codex:\n";
    const index = source.lastIndexOf(delimiter);
    if (index < 0) return [];
    source = source.slice(index + delimiter.length).trim();
  }
  if (!source.startsWith(OPEN) || !source.endsWith(CLOSE)) return [];
  try {
    const parsed = JSON.parse(source.slice(OPEN.length, -CLOSE.length));
    const replies = Array.isArray(parsed) ? parsed : [parsed];
    return replies.length > 0 && replies.length <= MAX_QUESTIONS && replies.every(validReply)
      ? replies.map(({ questionItemId, question, answer }) => ({ questionItemId, question, answer })) : [];
  } catch { return []; }
}
