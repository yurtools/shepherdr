// The task header owns these reads. Task artifact clicks may independently
// verify their context, but the child pane has no record/artifact poll.
import { hc, spaces } from "herdr";
import { readDetail, sameValue } from "./detail-read.js";
import { taskSnapshot } from "./core/task-snapshot.js";
import { taskActionEligible } from "./task-snapshot.js";
import { taskOwner, sameFeatureBinding, autoPrefix } from "./core/task-owner.js";
import { threadIdentity } from "./task-thread-state.js";
import { GREP, publishedIds, taskArtifacts } from "./core/task-artifacts.js";

export const selectionKey = w => w ? JSON.stringify([threadIdentity(w), w.at ?? null]) : null;

export async function readTaskRecord(w, current, observe = () => {}) {
  const k = w?.key;
  if (!k || typeof k.slug !== "string" || !k.folder || (!Number.isSafeInteger(k.id) || k.id <= 0)) return { ok: false, error: "The exact task key is unavailable." };
  const fail = error => ({ ok: false, error });
  try {
    // Local Feature owners are bound to an exact core, just as remote ones
    // are bound to the verified connection. Verify before and after the read.
    const localOwner = async () => {
      if (k.machine || !w.featureOwner) return true;
      const r = await hc(["server", "status", "--json"]);
      return r.code === 0 && JSON.parse(r.stdout)?.core?.id === w.featureOwner.owner;
    };
    if (!await localOwner() || !current()) return fail("The task owner core is unavailable.");
    const r = await readDetail(k.machine, "task-record", k.slug, current, observe, { id: k.id, folder: k.folder });
    if (!current() || !r.ok) return r;
    if (k.machine && w.featureOwner && r.link?.id !== w.featureOwner.owner || !await localOwner() || !current())
      return fail("The task owner core is unavailable.");
    // Reuse the strict accepted list schema, on just the selected list and
    // optional usage sample. A malformed list cannot be ignored as auxiliary.
    if (r.envelope.folder !== null || r.envelope.files.some(pair => !Array.isArray(pair) || pair.length !== 2 ||
        ![k.slug + ".json", ".task-usage.json"].includes(pair[0])))
      return fail("The task list output does not match the requested source.");
    const snap = taskSnapshot({ code: 0, stdout: JSON.stringify(r.envelope) });
    if (!snap.ok) return fail(snap.error);
    const list = snap.lists[0];
    const hasFile = r.envelope.files.some(([name]) => name === k.slug + ".json");
    if (hasFile && (!list || snap.lists.length !== 1 || list.slug !== k.slug || list.folder !== k.folder || list.tasks.length > 1 || list.tasks.some(t => t.id !== k.id)))
      return fail("The task list no longer matches its recorded folder.");
    const source = [r.link, r.source];
    const task = list?.tasks.find(t => t.id === k.id);
    if (!task) return { ok: true, record: null, stamp: null, source };
    if (typeof list.recordDigest !== "string" || !/^[a-f0-9]{64}$/.test(list.recordDigest))
      return fail("The task record identity could not be verified.");
    if (w.created != null && task.created !== w.created) return fail("This task number now names a different task.");
    const owner = taskOwner(spaces(), k.machine, task.space);
    if (!owner || owner.id !== w.space || (task.feature ?? null) !== (w.feature ?? null) ||
        !sameFeatureBinding(task.featureOwner, w.featureOwner) ||
        w.task && w.task !== `${list.prefix || autoPrefix(list.folder)}-${task.id}`)
      return fail("The task no longer matches its recorded owner.");
    const record = { ...task, slug: k.slug, folder: list.folder, machine: k.machine ?? null, ref: w.task,
      usage: snap.usage?.[`${k.slug}#${k.id}`] ?? null };
    const scope = { machine: k.machine ?? null, folderCollision: !!w.folderCollision };
    return { ok: true, record, source,
      stamp: taskActionEligible(task, scope, "review") ? list.recordDigest : null,
      closeStamp: taskActionEligible(task, scope, "close") ? list.recordDigest : null };
  } catch { return fail("The task record or its owner could not be verified."); }
}

// Scope is the selection + immutable task identity, not its mutable agents
// and proof. Those inputs are separately checked against late artifact reads.
export function artsContext(w, record, source) {
  if (!w || !record) return null;
  const base = JSON.stringify([selectionKey(w), record.created ?? null, source]);
  const inputs = { ref: record.ref, folder: record.folder, machine: record.machine, agents: record.agents ?? [],
    folderCollision: !!w.folderCollision, proof: record.proof?.id ?? null, key: `${record.slug}#${record.id}` };
  return { base, inputs, inputKey: JSON.stringify(inputs), source };
}

export async function readTaskArts(context, current, observe = () => {}) {
  const { inputs, source } = context;
  const logs = inputs.agents.map(a => a.log).filter(x => typeof x === "string");
  // A complete JSON envelope includes grep's result; exit 1 is genuinely
  // no matches. An unavailable log or partial read cannot erase old rows.
  const r = await readDetail(inputs.machine, "task-artifacts", inputs.folder, current, observe, [logs, GREP]);
  if (!current() || !r.ok) return r;
  if (!sameValue(r.link, source[0]) || typeof r.said !== "string" ||
      r.said.split("\n").some(line => line && publishedIds(line).length !== 1))
    return { ok: false, error: "The task's artifact sources could not be verified." };
  const arts = r.items.filter(a => !a.taskKey || a.taskKey === inputs.key || a.id === inputs.proof);
  const ids = taskArtifacts(arts, { ...inputs, machine: null }, publishedIds(r.said));
  const byId = new Map(arts.map(a => [a.id, a]));
  const list = ids.map(id => {
    const a = byId.get(id);
    return { id, title: a.title, v: a.version, at: a.at, proof: id === inputs.proof, record: a };
  });
  return { ok: true, list, source: [r.link, r.source] };
}
