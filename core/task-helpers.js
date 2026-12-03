// Effective activity of task-owned helpers. Shared by the window and service;
// keep in step with herdr-task's helper_status(), scoped_helpers() and helper_activity().
import { addressMachine, qualifyAddress } from "./task-owner.js";

// A task helper's label and parent must belong to the same exact task and
// machine. A qualified parent on a different machine is not its local ID.
export const taskParent = term => typeof term?.parent === "string" ? qualifyAddress(addressMachine(term.address), term.parent) || null : null;
const HELPER_ROLES = ["reviewer", "helper"];
export function taskHelperMatches(term, key, live) {
  if (typeof term?.address !== "string" || !term.address || addressMachine(term.address) !== (key.machine ?? null) ||
      term.labels?.["herdr.task"] !== `${key.slug}#${key.id}` ||
      !HELPER_ROLES.includes(term.labels?.["herdr.role"]) || !term.parent) return false;
  return live.some(a => a.address === taskParent(term) &&
    !["reviewer", "helper", "coordinator", "feature"].includes(a.role));
}

const SHELL_NAMES = new Set(["bash", "zsh", "fish", "sh", "dash", "ksh", "tcsh", "csh", "nu", "xonsh", "pwsh", "powershell", "elvish"]);
const reports = new Set(["working", "blocked", "idle", "done"]);
const quiet = st => st === "idle" || st === "done";
const reportedStatus = term => typeof term?.status === "object" ? term.status?.state ?? null : term?.status ?? null;
function commandShell(argv) {
  for (const a of argv.slice(1).map(String)) {
    if (a === "--command" || a.startsWith("--command=")) return true;
    if (!a.startsWith("-") || a.startsWith("--")) break;
    if (a.slice(1).includes("c")) return true;
  }
  return false;
}

// Same as herdr-task's helper_status(). Status, agent and program labels may
// be retained from a dead agent. The foreground can disprove that report;
// unknown metadata cannot prove either exit or current activity.
export function helperStatus(term, st = reportedStatus(term)) {
  if (term?.state === "finished") return "done";
  if (term?.state !== "live" || ("pid" in term && (!Number.isInteger(term.pid) || term.pid <= 0))) return null;
  const fg = term.foreground;
  if (fg != null && typeof fg !== "object") return null;
  if (fg && "pid" in fg && (!Number.isInteger(fg.pid) || fg.pid <= 0)) return null;
  const name = String(fg?.name ?? "").split("/").pop().replace(/^-+/, "");
  if (SHELL_NAMES.has(name)) {
    if (!Array.isArray(fg.argv) || !fg.argv.length || !fg.argv.every(a => typeof a === "string")) return quiet(st) ? st : null;
    if (!commandShell(fg.argv)) return "done";
  } else if (!name) return quiet(st) ? st : null;
  return reports.has(st) ? st : null;
}

// Native/core terminal lists can omit foreground (especially after a link
// reconnect). The owner's scheduler has read the detail. Match its bounded
// observation to this live terminal's generation, parent and report, never
// use an old observation to contradict current foreground or unavailable link.
export const HELPER_ACTIVITY_MAX_AGE = 45_000;
/** @returns {{ address: string, status: string | null }[]} */
export function taskHelpers(terms, key, task, live, { shown = new Map(), available = true, now = Date.now() } = {}) {
  return terms.filter(k => taskHelperMatches(k, key, live)).map(k => {
    const st = shown.get(k.address)?.status ?? reportedStatus(k);
    let status = k.state === "finished" ? "done" : available ? helperStatus(k, st) : null;
    if (available && status == null && k.state === "live" && !k.foreground?.name && (!k.foreground || (typeof k.foreground === "object" && !("pid" in k.foreground))) &&
        Number.isInteger(k.created_ms) && k.created_ms > 0 && Number.isInteger(k.pid) && k.pid > 0) {
      const obs = (Array.isArray(task.helper_activity) ? task.helper_activity : []).find(o =>
        o && typeof o.address === "string" && typeof o.parent === "string" &&
        qualifyAddress(key.machine, o.address) === k.address && qualifyAddress(key.machine, o.parent) === taskParent(k) &&
        o.created === k.created_ms && o.pid === k.pid && (o.since ?? null) === (k.status_ms ?? null) &&
        o.reported === st && Number.isFinite(o.at) && now - o.at <= HELPER_ACTIVITY_MAX_AGE && o.at - now <= 5000);
      if (obs && reports.has(obs.status)) status = obs.status;
    }
    return { address: k.address, status };
  });
}
