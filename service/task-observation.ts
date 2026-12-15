// One Model build's terminal inventory. Buckets narrow the search; the shared
// ownership/helper predicates still decide whether each candidate belongs.
// Never retain this observation across an await or use it to authorize actions.
import { addressMachine, liveTaskTerminal } from "../core/task-owner.js";
import { isHelper } from "../core/chat-view.js";
import { taskHelpers, taskHelperMatches } from "../core/task-helpers.js";

const SHELL = /^(ba|z|fi|da|k|tc|c)?sh$|^nu$|^pwsh$/;
/** A shell running a command, rather than the plain shell left by a dead agent. */
export function runsCommand(argv: unknown): boolean {
  if (!Array.isArray(argv)) return true; // unknown: its status decides
  for (const a of argv.slice(1).map(String)) {
    if (a === "--command" || a.startsWith("--command=")) return true;
    if (!a.startsWith("-") || a.startsWith("--")) break;
    if (a.slice(1).includes("c")) return true;
  }
  return false;
}

type Key = { machine?: string | null; slug: string; id: number };
export type TaskAgent = { address: string; status: string | null; role: string; turn: number; since: number; created?: number };
const bucketKey = (machine: string | null | undefined, label: unknown) => JSON.stringify([machine ?? null, label]);

export class TaskObservation {
  private buckets = new Map<string, any[]>();

  constructor(terminals: Iterable<any>) {
    for (const terminal of terminals) {
      const label = terminal.labels?.["herdr.task"];
      if (typeof label !== "string") continue;
      const key = bucketKey(addressMachine(terminal.address), label);
      const group = this.buckets.get(key);
      if (group) group.push(terminal); else this.buckets.set(key, [terminal]);
    }
  }

  candidates(key: Key): any[] {
    return this.buckets.get(bucketKey(key.machine, `${key.slug}#${key.id}`)) ?? [];
  }

  agents(key: Key, task: any): TaskAgent[] {
    const out: TaskAgent[] = [];
    for (const k of this.candidates(key)) {
      if (!liveTaskTerminal(k, key, task)) continue;
      const status = typeof k.status === "object" ? k.status?.state ?? null : null;
      // A shell running a launch command still holds its agent (#780), but a
      // plain shell cannot inherit the dead agent's retained Working status.
      const fg = k.foreground;
      if (SHELL.test(String(fg?.name ?? "").split("/").pop() ?? "") && (!status || !runsCommand(fg?.argv))) continue;
      if (isHelper(k)) continue;
      out.push({ address: k.address, status, role: k.labels?.["herdr.role"] ?? "worker", turn: Number(k.turn) || 0, created: k.created_ms, since: Number(k.status_ms) || 0 });
    }
    return out;
  }

  helpers(key: Key, task: any, live: TaskAgent[], available: boolean) {
    return taskHelpers(this.candidates(key), key, task, live, { available });
  }

  helperTerminals(key: Key, live: TaskAgent[]) {
    return this.candidates(key).filter(k => taskHelperMatches(k, key, live));
  }
}
