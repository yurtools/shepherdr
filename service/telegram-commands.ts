import { createHash } from "node:crypto";
import type { TelegramAnswer, TelegramQuestion, TelegramTarget, TelegramTask, TelegramPost } from "./telegram-workspace.ts";

export class TelegramInputError extends Error {}

export const HELP = [
  "/app · Open the Shepherdr Mini App",
  "/on · Push new updates to this chat",
  "/off · Pause automatic updates",
  "/updates · Read recent conversation updates on demand",
  "/status · Running Features and tasks",
  "/agents · Choose a running Feature or Assistant",
  "/with AGENT · Talk to a Feature or Assistant in a private chat",
  "/tail [N] · Resend the latest messages from the selected conversation. Defaults to 10.",
  "/quit or /exit · Leave the current dialog. Commands other than /tail also leave it.",
  "/new · Choose a local space and create a Feature",
  "/send AGENT MESSAGE · Send to an Assistant or Feature (works with an attachment caption)",
  "/questions · Waiting questions and CLI plans",
  "/question QUESTION · Read the exact question or plan",
  "/answer QUESTION ANSWER · Reply with option numbers or text",
  "/ready · Tasks and plans awaiting acceptance",
  "/review TASK · Read evidence and get an acceptance code",
  "/accept CODE · Accept the reviewed revision",
  "/files · Recent files from Assistants and Features",
  "/file FILE · Download an image or document",
  "/screenshot · Capture the editor when enabled",
].join("\n");

const handle = (prefix: string, parts: unknown[]) => prefix + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
export const agentCode = (item: Pick<TelegramTarget, "space" | "id">) => handle("a", [item.space, item.id]);
export const spaceCode = (id: string) => handle("s", [id]);
export const taskCode = (item: TelegramTask) => handle("t", [item.space, item.id, item.taskKey]);
export const questionCode = (item: TelegramQuestion) => handle("q", [item.space, item.chat, item.id, item.revision]);
export const fileCode = (item: TelegramPost) => handle("f", [item.space, item.chat, item.id]);
export const sum = (text: string, max = 220) => text.length <= max ? text : text.slice(0, max - 1) + "…";
export type TelegramCommandButton = { text: string; command: string };
export const commandButton = (text: string, command: string): TelegramCommandButton => ({ text, command });

export function commandOf(text: string) {
  const match = /^\/([a-z]+)(?:@([a-z\d_]+))?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match ? { verb: match[1].toLowerCase(), username: match[2]?.toLowerCase(), input: match[3]?.trim() ?? "" } : null;
}

export function argument(input: string): [string, string] {
  const match = /^(\S+)(?:\s+([\s\S]+))?$/.exec(input);
  return [match?.[1] ?? "", match?.[2]?.trim() ?? ""];
}

export function describeQuestion(q: TelegramQuestion, source: string) {
  const choices = (items: string[]) => items.map((label, index) => `${index + 1}. ${sum(label)}`).join("\n");
  const lines = [source, `${questionCode(q)} · ${sum(q.title)}`];
  if (q.plan) lines.push(q.plan);
  if (q.parts?.length) {
    lines.push(...q.parts.map(part => sum(part.title) + "\n" + choices(part.choices)));
    lines.push("Separate answers with |. Use comma-separated option numbers for multiple selections.");
  } else if (q.choices.length) {
    lines.push(choices(q.choices));
    if (q.multi) lines.push("Use comma-separated option numbers for multiple selections.");
    if (q.noteRequiredFor !== undefined) lines.push(`Add a note after option ${q.noteRequiredFor + 1}.`);
  }
  return lines.join("\n");
}

export function answerButtons(q: TelegramQuestion) {
  const command = `/answer ${questionCode(q)}`;
  const answer = commandButton("Answer", `${command} `);
  if (q.parts?.length || q.multi) return [answer];
  const buttons = q.choices.slice(0, 8).map((label, index) =>
    commandButton(`${index + 1} · ${sum(label, 34)}`, `${command} ${index + 1}${q.noteRequiredFor === index ? " " : ""}`));
  if (q.other || q.choices.length > buttons.length) buttons.push(answer);
  return buttons;
}

function indices(text: string, size: number) {
  if (!/^\d+(?:\s*,\s*\d+)*$/.test(text)) return null;
  const positions = text.split(",").map(n => Number(n) - 1);
  if (positions.some(n => n < 0 || n >= size) || new Set(positions).size !== positions.length)
    throw new TelegramInputError("Choose the displayed option numbers.");
  return positions;
}

export function parseAnswer(q: TelegramQuestion, text: string): TelegramAnswer {
  if (!text) throw new TelegramInputError("Include your answer after the question code.");
  if (q.parts?.length) {
    const parts = text.split("|").map(part => part.trim());
    if (parts.length !== q.parts.length || parts.some(part => !part))
      throw new TelegramInputError("Give one answer per part, separated by |.");
    const answers = parts.map((part, i) => {
      const question = q.parts![i];
      const picks = question.choices.length ? indices(part, question.choices.length) : null;
      if (picks && !question.multi && picks.length > 1) throw new TelegramInputError("Pick one option for this question.");
      return picks ? picks.map(pick => question.choices[pick]).join(", ") : part;
    });
    return { answers };
  }
  const [option, note] = q.plan ? argument(text) : [text, ""];
  const picks = q.choices.length ? indices(option, q.choices.length) : null;
  if (!picks) {
    if (q.other) return { choice: -1, other: text };
    throw new TelegramInputError("Choose one of the displayed options.");
  }
  if (q.multi) return { choice: picks[0], choices: picks };
  if (picks.length !== 1) throw new TelegramInputError("Pick one option for this question.");
  const choice = picks[0];
  if (q.noteRequiredFor === choice && !note) throw new TelegramInputError("Include a note explaining what should change.");
  return { choice, ...(note ? { note } : {}) };
}
