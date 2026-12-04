// Read-only, machine-local task routing. Only the requested task's routing
// fields (or list prefix) leave the owner; never materialize the list here.
import { exec, hc } from "herdr";
import { READ_DETAIL, DETAIL_SCRIPT, detailEnvelope, TASK_ROUTE_LIMIT } from "./core/detail-snapshot.js";
import { remoteConnection } from "./core/remote-session.js";
import { isTaskList } from "./core/tasklists.js";

export const validTaskSlug = slug => typeof slug === "string" && !!slug &&
  !slug.includes("/") && !slug.includes("\\") && !slug.includes("\0") && slug !== "." && slug !== "..";

export class TaskListReadError extends Error {
  constructor(message, link) { super(message); this.link = link; }
}
const validId = id => Number.isSafeInteger(id) && id > 0;
const validAgent = a => a && typeof a === "object" && !Array.isArray(a) &&
  ["address", "log", "agent", "session"].every(k => a[k] == null || typeof a[k] === "string");
const validTask = t => t && validId(t.id) && typeof t.title === "string" &&
  ["todo", "queued", "scheduled", "running", "ready", "done"].includes(t.state) &&
  ["space", "feature"].every(k => t[k] == null || typeof t[k] === "string") &&
  ["agents", "reviewers"].every(k => t[k] == null || Array.isArray(t[k]) && t[k].every(validAgent));

async function lookup(machine, mode, arg, query) {
  const link = machine ? await remoteConnection(hc, `${machine}/task`) : null;
  let r;
  try {
    r = await exec("sh", ["-c", READ_DETAIL, "task-list", DETAIL_SCRIPT, mode, arg, JSON.stringify(query)],
      { on: machine ?? undefined, timeout: 15000 });
  } catch {}
  // Recheck the link even on a failed transport. Cached row metadata is
  // never permission to fall back to a worker on a replacement core.
  if (machine && JSON.stringify(await remoteConnection(hc, `${machine}/task`)) !== JSON.stringify(link))
    throw new Error("Machine connection changed during the task lookup.");
  if (!r) throw new TaskListReadError("The task list could not be read.", link);
  if (typeof r.stdout !== "string" || r.stdout.length > TASK_ROUTE_LIMIT)
    throw new TaskListReadError("The task list output exceeds its read budget.", link);
  const result = detailEnvelope(r);
  if (!result.ok) {
    const why = result.error;
    // A known conflicting identity must never authorize cached routing.
    if (["The task list no longer matches the requested folder.",
      "The task list identity or records are invalid or duplicated."].includes(why)) throw new Error(why);
    throw new TaskListReadError(why, link);
  }
  const lists = [], slugs = new Set();
  if (result.envelope.folder !== null) throw new Error("The task lookup source is invalid.");
  for (const pair of result.envelope.files) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error("The task lookup output is invalid.");
    const [name, list] = pair;
    if (!isTaskList(list) || !list.folder.startsWith("/") || !validTaskSlug(list.slug) || name !== list.slug + ".json" ||
        slugs.has(list.slug) || list.prefix != null && typeof list.prefix !== "string" ||
        list.tasks.length > 1 || !list.tasks.every(validTask))
      throw new Error("The task lookup identity is invalid or duplicated.");
    slugs.add(list.slug);
    lists.push(list);
  }
  return { lists, link };
}

export async function readTaskList(machine, slug, id = null, expectedFolder = null) {
  if (!validTaskSlug(slug) || id !== null && !validId(id)) throw new Error("The task list key is invalid.");
  const { lists, link } = await lookup(machine, id === null ? "task-prefix" : "task-open", slug, { id, folder: expectedFolder });
  if (!lists.length) throw new TaskListReadError("The task list is unavailable.", link);
  const list = lists[0];
  if (lists.length !== 1 || list.slug !== slug || expectedFolder && expectedFolder !== list.folder ||
      list.tasks.some(t => t.id !== id))
    throw new Error("The task list no longer matches the requested folder or task key.");
  return { ...list, lookupLink: link };
}

export async function taskListsForFolder(machine, folder, ref, matchesTask) {
  const id = Number(String(ref).match(/-([1-9][0-9]*)$/)?.[1]);
  if (!validId(id)) throw new Error("The task key is invalid.");
  const { lists, link } = await lookup(machine, "task-folder", folder, id);
  if (lists.some(l => l.folder !== folder || l.tasks.some(t => t.id !== id)))
    throw new Error("The task list no longer matches the requested folder or task key.");
  return lists.map(l => ({ ...l, lookupLink: link, tasks: l.tasks.filter(t => matchesTask(l, t)) }));
}
