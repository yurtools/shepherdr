// Why something needs the person, in a line of at most 40 characters: the reasons the Tasks list, the inbox and
// the web app all show. Shared core: the source is core/needs.js; bin/sync-shared copies it into the mods in
// lib/COPIES (beside lib/inbox.js, which re-exports it). Edit it here, never a copy.
import { words } from "./asks.js";

// At most this many characters, as Shepherdr's status lines (herdr-task's LINE_MAX).
export const LINE_MAX = 40;
export const REASONS = { plan: "Plan to approve", permission: "Asks permission", question: "Question for you",
  reply: "Waits for your reply", signedOut: "Signed out", stopped: "Agent stopped", trust: "Asks to trust this folder" };

// Whitespace scans use small slices. Some native engines copy a regexp's
// whole subject even for a match at a small lastIndex.
function nextMatch(raw, at, re, end = raw.length) {
  while (at < end) {
    const found = re.exec(raw.slice(at, Math.min(at + 1024, end)));
    if (found) return at + found.index;
    at += 1024;
  }
  return end;
}

// Only the first n+1 normalized UTF-16 units can affect the result.
// All-whitespace input or a long trailing run must still be inspected:
// an unseen non-space would change whether there is an ellipsis.
function fitted(raw, n, i = 0, end = raw.length, s = "") {
  while (i < end && s.length <= n) {
    if (/\s/.test(raw[i])) {
      i = nextMatch(raw, i, /\S/, end);
      if (i === end) break;
      if (s) s += " ";
    } else s += raw[i++];
  }
  if (s.length <= n) return s;
  let cut = s.slice(0, n - 1);
  if (cut.includes(" ") && s[n - 1] !== " ") cut = cut.slice(0, cut.lastIndexOf(" "));
  return cut.replace(/[ ,;:.-]+$/, "") + "…";
}

// One line of at most n characters, cut at a word ("…" at the end) when longer.
// A nonpositive width has no room even for an ellipsis.
export function fit(text, n = LINE_MAX) {
  n = Number(n);
  if (!(n >= 1)) return "";
  const raw = String(text ?? "");
  if (raw.length <= n) return raw.replace(/\s+/g, " ").trim();
  return fitted(raw, n);
}

// Why a hook's request waits (Claude's PermissionRequest): a plan, its question (cut to fit), or
// what a permission is for, as its card says it ("Run: npm test", "Edit mods/chat/main.js").
export function reqReason(req) {
  const tool = String(req?.tool_name ?? ""), v = req?.tool_input ?? {};
  if (tool === "ExitPlanMode") return REASONS.plan;
  if (tool === "AskUserQuestion") { const q = v?.questions?.[0]?.question; return q ? fit(q) : REASONS.question; }
  return fit(words(req).title) || REASONS.permission;
}

// What a permission is for from the agent's own report (OSC 7501 message: Claude's "approve
// Bash: npm test"), when no hook holds its request: "Run: npm test". Else null.
export function reportReason(msg) {
  const raw = String(msg ?? "");
  const start = nextMatch(raw, 0, /\S/);
  if (raw.slice(start, start + 7).toLowerCase() !== "approve" || !/\s/.test(raw[start + 7] ?? "")) return null;
  const tool = nextMatch(raw, start + 7, /\S/);
  // The old ^approve\s+(\S+?):\s*(.+)$ chooses the earliest colon
  // in the tool token for which a nonempty, single-line body remains.
  let colon = raw.indexOf(":", tool + 1);
  if (colon < 0 || nextMatch(raw, tool, /\s/, colon) < colon) return null;
  let end = raw.length;
  // Ignore trailing whitespace, without copying the whole trimmed message.
  while (end > colon + 1) {
    const at = Math.max(colon + 1, end - 1024);
    const tail = raw.slice(at, end).trimEnd();
    end = at + tail.length;
    if (tail.length) break;
  }
  let body = nextMatch(raw, colon + 1, /\S/, end);
  if (body === end) return null;
  // A newline within the body invalidates the match. Unlike the regexp,
  // these tests do not allocate the entire capture. A later colon at the
  // end of the initial token may consume the newline as leading whitespace.
  const newline = /[\n\r\u2028\u2029]/g;
  const multiline = at => {
    newline.lastIndex = at;
    const br = newline.exec(raw);
    return br != null && br.index < end;
  };
  if (multiline(body)) {
    const tokenEnd = nextMatch(raw, tool, /\s/, end);
    if (tokenEnd - 1 <= colon || raw[tokenEnd - 1] !== ":") return null;
    colon = tokenEnd - 1;
    body = nextMatch(raw, colon + 1, /\S/, end);
    if (body === end || multiline(body)) return null;
  }
  const label = raw.slice(tool, Math.min(colon, tool + LINE_MAX + 1));
  const prefix = label === "Bash" ? "Run: " : label === "WebFetch" ? "Fetch " : label + " ";
  return fitted(raw, LINE_MAX, body, end, prefix);
}
