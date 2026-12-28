// The native list's strictly read-only source. No helper invocation, sync,
// scheduler, or mutation. Reuse this for an independent dispatch check.
import { exec, hc, machines, shared } from "herdr";
import { READ_TASK_SNAPSHOT, SNAPSHOT_SCRIPT, taskSnapshot } from "./core/task-snapshot.js";
import { remoteConnection } from "./core/remote-session.js";
import { autoPrefix, sameFeatureBinding, bareSpace } from "./core/task-owner.js";
import { createHash } from "crypto";
import { readDetail } from "./detail-read.js";

export const ROW_LEASE = "tasks.rowAuthority";
export const CLOSE_LEASE = "tasks.rowCloseAuthority";
// Reading a connected store does not need its entire native space layout.
// Decisions do need that current owner context.
export const machineReadable = machine => machine == null || machines().some(m => m.name === machine && m.layout !== "unavailable");
export const machineAvailable = machine => machine == null || machines().some(m => m.name === machine && m.layout === "ready");

// A changed link or store path/inode is a new identity, not a stale read
// of the old one. A disconnected link alone doesn't prove a new identity.
export async function readTaskSnapshot(machine, { cached = null, onLink = () => {}, onStore = () => {}, current = () => true, onInvalid = _metadata => {} } = {}) {
  let link = null;
  try {
    if (!machineReadable(machine)) throw new Error("Machine is not available.");
    if (machine) link = JSON.stringify(await remoteConnection(hc, `${machine}/task`));
    if (!current()) return { ok: false, error: "Task read was replaced." };
    onLink(link);
    const previous = cached?.link === link ? cached : null;
    const r = await exec("sh", ["-c", READ_TASK_SNAPSHOT, "sh", SNAPSHOT_SCRIPT, ...(previous?.receipt ? [previous.receipt] : [])], { on: machine ?? undefined });
    if (!current()) return { ok: false, error: "Task read was replaced." };
    if (machine) {
      const after = JSON.stringify(await remoteConnection(hc, `${machine}/task`));
      if (!current()) return { ok: false, error: "Task read was replaced." };
      if (link !== after) {
        onLink(after);
        return { ok: false, error: "Machine connection changed during the read." };
      }
    }
    if (!machineReadable(machine)) throw new Error("Machine is not available.");
    // A different link can coincidentally return byte-identical data and
    // store metadata. Validate/parse anew rather than borrow the old epoch.
    const snapshot = taskSnapshot(r, previous, onInvalid);
    if (snapshot.store) onStore(snapshot.store);
    return { ...snapshot, link };
  } catch {
    return { ok: false, error: "Task store or machine could not be reached." };
  }
}

export const sourceIdentity = (machine, link, store) => JSON.stringify([machine ?? null, link, store]);

// Immutable evidence for a row's action, not an approval token. A task
// record's creation time prevents a reused ID from inheriting a decision.
// Compare the relevant list and full task record, not a title or ref alone.
export function localLegacyTask(task, list) {
  return !!list && list.machine == null && task.featureOwner == null && typeof task.feature === "string" && !!task.feature
    && typeof task.space === "string" && !!task.space && bareSpace(task.space) === task.space;
}
function registeredLegacyFeature(task) {
  const records = shared("workspace.features");
  if (!Array.isArray(records)) return false;
  const matches = records.filter(r => r?.id === task.feature);
  return matches.length === 1 && matches[0].space === task.space && !matches[0].creation && !matches[0].misplaced;
}

export function taskActionEligible(task, list = null, legacyAction = null) {
  if (list?.folderCollision || !Number.isFinite(task.created) || task.created <= 0) return false;
  if (task.featureOwner == null) return !task.feature || localLegacyTask(task, list)
    && (legacyAction === "close" || legacyAction === "review" && registeredLegacyFeature(task));
  return sameFeatureBinding(task.featureOwner, task.featureOwner)
    && task.featureOwner.feature === task.feature && task.featureOwner.space === bareSpace(task.space);
}
export function taskActionStamp(list, task, legacyAction = null) {
  if (!taskActionEligible(task, list, legacyAction)) return null;
  // Usage and list-wide unrelated task updates do not change this task.
  return JSON.stringify([list.slug, list.folder, list.project_id ?? null, list.kind ?? null, list.config ?? null, list.prefix || autoPrefix(list.folder), task]);
}

// The selected prompt may be too large for native exec's response budget.
// Compare its digest while retaining equality for all other action fields.
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
export function closeActionStamp(list, task, legacyAction = null, projectedDigest = undefined) {
  if (!taskActionEligible(task, list, legacyAction)) return null;
  const copy = { ...task };
  const digest = projectedDigest === undefined && typeof copy.prompt === "string"
    ? createHash("sha256").update(copy.prompt).digest("hex") : projectedDigest ?? null;
  if (typeof copy.prompt === "string") delete copy.prompt;
  return JSON.stringify(ordered([list.slug, list.folder, list.project_id ?? null, list.kind ?? null, list.config ?? null,
    list.prefix || autoPrefix(list.folder), copy, digest]));
}

export async function verifyTaskClose(guard, current) {
  if (!guard || !current() || !machineAvailable(guard.machine)) return null;
  const r = await readDetail(guard.machine, "task-close", guard.slug, current, () => {}, { id: guard.id, folder: guard.folder });
  if (!current() || !r.ok || sourceIdentity(guard.machine, guard.machine ? JSON.stringify(r.link) : null, JSON.stringify(r.source?.[0])) !== guard.scope ||
      r.envelope.folder !== null || r.envelope.files.length !== 1 || r.envelope.files[0]?.[0] !== guard.slug + ".json") return null;
  const snapshot = taskSnapshot({ code: 0, stdout: JSON.stringify(r.envelope) });
  const list = snapshot.ok && snapshot.lists.length === 1 ? snapshot.lists[0] : null;
  const task = list?.tasks.length === 1 && list.tasks[0].id === guard.id ? list.tasks[0] : null;
  if (!task || list.folder !== guard.folder || !(list.promptDigest === null || /^[a-f0-9]{64}$/.test(list.promptDigest ?? "")) ||
      closeActionStamp({ ...list, machine: guard.machine }, task, guard.legacyAction, list.promptDigest) !== guard.stamp) return null;
  return { list: { ...list, machine: guard.machine, prefix: list.prefix || autoPrefix(list.folder) }, task };
}

export async function verifyTaskAction(guard, current) {
  if (!guard || !current() || !machineAvailable(guard.machine)) return null;
  const snapshot = await readTaskSnapshot(guard.machine, { current });
  if (!current() || !snapshot.ok || sourceIdentity(guard.machine, snapshot.link, snapshot.store) !== guard.scope) return null;
  const list = snapshot.lists.find(l => l.slug === guard.slug && l.folder === guard.folder);
  const task = list?.tasks.find(t => t.id === guard.id);
  if (!task) return null;
  if (taskActionStamp({ ...list, machine: guard.machine }, task, guard.legacyAction) !== guard.stamp) return null;
  return { list: { ...list, machine: guard.machine, prefix: list.prefix || autoPrefix(list.folder), usage: snapshot.usage }, task };
}
