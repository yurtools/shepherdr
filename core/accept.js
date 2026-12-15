// The Accept card's words and its summary and details as read: what the person approves before a Ready task merges.
// mods/accept-card draws it in the window, web/src/screens/Accept.tsx in the web app; both read the same words and
// the same reading of `herdr-task show --evidence` from here.
// Shared core: the source is core/accept.js; bin/sync-shared copies it into the mods in lib/COPIES. Edit it here,
// never a copy.

// The card's words, as the window shows them.
export const ACCEPT = {
  title: (ref) => `Accept ${ref}?`,
  reading: "Reading the task…",
  noSummary: "No summary.",
  changes: "Changes",
  checks: "Checks",
  proof: "Proof",
  artifacts: "Artifacts",
  details: "Details",
  notGit: "Not a git folder.",
  noCommits: "No commits.",
  noFiles: "· Couldn't read the files",
  noChecks: "No GitHub checks here",
  noProof: "No proof artifact.",
  open: "Open",
  opening: "Opening…",
  cancel: "Cancel",
  close: "Close",
  accept: "Mark done",
  acceptMerge: "Accept & merge",
  acceptSpec: "Accept spec",
  acceptPlan: "Accept plan",
  accepting: "Accepting…",
  noTask: "No task to accept.",
};

// The Accept button's words (SHEP-225, #1046): what pressing it will do. herdr-task's evidence says `merges` when its
// branch has work to merge (whatever the Merge setting, Accept merges that first); plain Accept when it only marks the
// task done (it worked in the folder itself, or nothing is left to merge), and while the card is still being read.
export const planningName = (p) => p?.kind === "spec" ? "Spec" : p?.kind === "plan" || p?.kind === "work" ? "Plan" : null;
export const planningNeedsReview = (p) => p?.kind === "spec" || p?.kind === "plan";
export function planningActionLabel(p, ready) {
  const name = planningName(p);
  if (!name || ready && p.kind === "work") return null;
  const action = ready && planningNeedsReview(p) ? "Review" : "Open";
  return `${action} ${name.toLowerCase()}`;
}
export const acceptLabel = (e) => {
  if (e?.planning?.kind === "spec") return ACCEPT.acceptSpec;
  if (e?.planning?.kind === "plan") return ACCEPT.acceptPlan;
  return e?.merges ? ACCEPT.acceptMerge : ACCEPT.accept;
};

// Only this small projection of a task's stored planning revisions goes in task rows.
export function planningRow(task) {
  const p = task?.planning;
  if (!p) return null;
  const revision = p.approval?.revision ?? p.submitted ?? p.revisions?.at(-1)?.revision;
  if (!Number.isInteger(revision) || revision < 1) return null;
  const kind = task.kind === "spec" || task.kind === "plan" ? task.kind : "work";
  const phase = p.approval ? "approved" : p.abandoned ? "abandoned" : p.spec_superseded_by ? "superseded" : task.closure ? "closed" : p.submitted ? "submitted" : "draft";
  return { kind, phase, revision };
}

// The compact identity carried by a published document card. The viewer reads
// the body from the task store and checks this identity before showing it.
export function publishedDocument(task) {
  const record = task?.planning;
  const plan = record?.phase ? record : planningRow(task);
  if (!planningNeedsReview(plan) || !["submitted", "approved", "superseded", "closed"].includes(plan.phase) || !Number.isSafeInteger(plan.revision) || plan.revision < 1) return null;
  const digest = plan.digest ?? record.revisions?.find(r => r.revision === plan.revision)?.digest;
  if (!/^[a-f0-9]{64}$/.test(digest ?? "")) return null;
  return { kind: plan.kind, phase: plan.phase, revision: plan.revision, digest };
}

export const documentBadge = (plan) => {
  if (plan.phase === "closed" || plan.phase === "superseded") {
    const status = plan.phase === "closed" ? "Closed" : "Spec superseded";
    return `${planningName(plan)} · ${status} · Revision ${plan.revision}`;
  }
  return `${planningName(plan)} · ${plan.phase === "approved" ? "Approved" : "Submitted"} revision ${plan.revision}`;
};

export function closureLabel(closure) {
  if (closure?.outcome === "closed") return "Closed";
  if (closure?.outcome === "superseded") return closure.replacement?.ref ? `Superseded by ${closure.replacement.ref}` : "Superseded";
  if (closure?.outcome === "cancelled") return "Cancelled";
  return "Completed outside Shepherdr";
}

export const planningHasBody = (p) => Number.isInteger(p?.revision) && p.revision > 0 && typeof p.body === "string" && p.body.trim().length > 0;
export const canAcceptEvidence = (e, current = e?.planning) => !planningNeedsReview(current)
  || e?.planning?.kind === current.kind && e.planning.phase === "submitted" && planningHasBody(e.planning);

export function planningHeading(p) {
  const name = planningName(p);
  return name && Number.isInteger(p.revision) ? `${name} · Revision ${p.revision}` : name;
}

export function planningStatus(p) {
  if (p?.phase === "closed") return closureLabel(p.closure);
  if (p?.phase === "abandoned") return "Abandoned";
  if (p?.hold?.ref) return `Waiting on ${p.hold.ref}`;
  if (p?.superseded_by?.ref) return `Superseded by ${p.superseded_by.ref}`;
  if (p?.spec_superseded_by?.ref) return `Spec superseded by ${p.spec_superseded_by.ref}`;
  if (p?.phase === "approved") return p.approval?.source === "setting" ? "Approved automatically" : "Approved";
  if (p?.review?.revision === p?.revision) {
    if (p?.review?.decision === "revise") return "Revision requested";
    if (p?.review?.decision === "needs-decision") return "Waiting for a decision";
    if (p?.review?.decision === "proceed") return p.kind === "work" ? "Ready to implement" : "Plan review complete";
  }
  if (p?.phase === "submitted") return "Submitted for review";
  return "Draft";
}

export function planningReviewReason(p) {
  if (p?.phase === "closed") return p.closure?.message || null;
  if (p?.phase === "abandoned") return typeof p.abandoned?.reason === "string" ? p.abandoned.reason : null;
  return p?.review?.revision === p?.revision && typeof p?.review?.reason === "string" ? p.review.reason : null;
}

export function planningReferences(p) {
  return [["Spec", p?.spec], ["Plan", p?.parent_plan], ["Revises", p?.revises]]
    .filter(([, target]) => typeof target?.ref === "string" && Number.isInteger(target.revision))
    .map(([label, target]) => `${label} ${target.ref} · Revision ${target.revision}`);
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// "3 commits", "12 files changed", "And 4 more"
export const commitsLine = (n) => plural(n, "commit");
export const filesLine = (n) => `${plural(n, "file")} changed`;
export const moreLine = (n) => `And ${n} more`;
// A proof artifact's title without its task's ref ("HERD-4: Login works" -> "Login works").
export const proofTitle = (title) => String(title ?? "").replace(/^[A-Z]+-\d+:\s*/, "");

// Where a task no longer Ready is now, calmly: x = { state, accepted_at?, status_text? }.
export function whereNow(x) {
  if (x.state === "done") return x.accepted_at ? "Already accepted." : "Already done.";
  return `Not ready right now: it's in ${x.status_text ?? x.state}.`;
}

// herdr-task ready's SUMMARY_MAX (as Shepherdr's): an older, longer summary shows its first sentence and folds the
// rest under Details.
export const SUMMARY_MAX = 160;

// { summary, details }: a summary written before the limit, too long to read at a glance, keeps its first sentence
// (or its first words) up top and the whole text under Details.
export function words(e) {
  const said = String(e?.summary ?? "").replace(/\s+/g, " ").trim();
  const details = String(e?.details ?? "").trim();
  if (said.length <= SUMMARY_MAX || details) return { summary: said, details };
  const head = said.slice(0, SUMMARY_MAX);
  const stop = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  const cut = stop >= 40 ? head.slice(0, stop + 1) : `${head.slice(0, Math.max(head.lastIndexOf(" "), 40)).trim()}…`;
  return { summary: cut, details: e.summary.trim() };
}

// Details to read, as markdown. An agent's own markdown (bullets, headings, code blocks) stays as written. Older plain
// text, one dense paragraph or plain lines, becomes short bullets: split at "; " and at sentence ends outside
// brackets, without their end punctuation, a leftover fragment of one or two words joined to the bullet before, and
// only clear paths (a folder and a file with its extension, or ~/ ./ /) as code; other file names stay plain words.
const MARKDOWN = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|```|>\s)/m;
const PATH = /(^|[\s(,;:"'])((?:~|\.{1,2})?\/?[\w.@-]+(?:\/[\w.@-]+)+\/?)(?=$|[\s),;:"'.!?])/g;
const ABBR = /(?:^|\s)(?:e\.g|i\.e|etc|vs|cf|approx|incl|[A-Za-z])\.$/i;

const codify = (s) => s.replace(PATH, (m, pre, tok) => {
  const end = tok.match(/\.+$/)?.[0] ?? "";
  const path = tok.slice(0, tok.length - end.length);
  const clear = /^(?:~|\.{1,2})?\//.test(path) || path.endsWith("/") || /\.[A-Za-z]{1,5}$/.test(path);
  return clear ? `${pre}\`${path}\`${end}` : m;
});

function sentences(line) {
  const out = [];
  let cur = "", depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    cur += c;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === ";" || (/[.!?]/.test(c) && /^\s/.test(line[i + 1] ?? "") && !ABBR.test(cur)))) {
      out.push(cur);
      cur = "";
    }
  }
  out.push(cur);
  return out.map((s) => s.trim().replace(/[;.,:]+$/, "").trim()).filter(Boolean);
}

export function readable(text) {
  const s = String(text ?? "").trim();
  if (!s || MARKDOWN.test(s)) return s;
  const items = [];
  for (const x of s.split(/\n+/).flatMap((l) => sentences(l.trim()))) {
    if (items.length && x.split(/\s+/).length < 3) items[items.length - 1] += `; ${x}`;
    else items.push(x);
  }
  return items.length < 2 ? codify(s) : items.map((x) => `- ${codify(x)}`).join("\n");
}

export const consequence = (e) => {
  if (planningNeedsReview(e?.planning)) {
    return e.planning.kind === "spec" ? "Approves this spec revision for planning." : "Approves this plan revision.";
  }
  return e?.merges ? `Approves merging this work into ${e.destination ?? "its base branch"}. It stays unfinished until the merge succeeds.` : "Records completion of this output. No merge is needed.";
};
