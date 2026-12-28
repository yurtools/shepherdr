// Scoped native index reads, with the same connection identity checks as
// Tasks. These never call a task/artifact helper, sync, or tick.
import { exec, hc, machines } from "herdr";
import { READ_DETAIL, DETAIL_SCRIPT, detailEnvelope, artifactSnapshot, artifactOwnerSnapshot, TASK_PROJECTION_LIMIT } from "./core/detail-snapshot.js";
import { remoteConnection } from "./core/remote-session.js";

const readable = machine => !machine || machines().some(m => m.name === machine && m.layout !== "unavailable");
export const detailLink = machine => machine ? remoteConnection(hc, `${machine}/detail`) : Promise.resolve(null);
export const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// observe(link, source?) is synchronous. Unknown store/folder identity on
// failure must not pretend the existing scope was replaced.
export async function readDetail(machine, mode, arg, current, observe = () => {}, extra = null) {
  try {
    if (!readable(machine)) throw new Error();
    const link = await detailLink(machine);
    if (!current()) return { ok: false, error: "Read replaced." };
    observe(link);
    const r = await exec("sh", ["-c", READ_DETAIL, "sh", DETAIL_SCRIPT, mode, arg, JSON.stringify(extra)], { on: machine ?? undefined, ...(["task-record", "task-close"].includes(mode) ? { timeout: 15000 } : {}) });
    if (!current()) return { ok: false, error: "Read replaced." };
    const after = await detailLink(machine);
    if (!current()) return { ok: false, error: "Read replaced." };
    if (!sameValue(link, after)) {
      observe(after);
      return { ok: false, error: "Machine connection changed during the read." };
    }
    if (!readable(machine)) throw new Error();
    if ((mode === "task-record" || mode === "task-close" || mode === "artifact-owners") && (typeof r?.stdout !== "string" || r.stdout.length > TASK_PROJECTION_LIMIT))
      return { ok: false, error: mode === "artifact-owners" ? "Artifact workspace ownership exceeds its read budget." : "The selected task output exceeds its read budget." };
    const result = detailEnvelope(r);
    if (result.source) observe(link, result.source);
    if (!result.ok) return result;
    if (mode === "task" || mode === "task-record" || mode === "task-close") return { ...result, link };
    if (mode === "artifact-owners") return { ...artifactOwnerSnapshot(result.envelope, machine), link, source: result.source };
    const documents = mode === "all" && result.envelope.documents
      ? artifactOwnerSnapshot({ folder: null, files: result.envelope.documents }, machine).documents : undefined;
    return { ...artifactSnapshot(result.envelope, mode, arg), link, source: result.source, said: result.envelope.said, documents };
  } catch {
    return { ok: false, error: "The index or its machine could not be reached." };
  }
}

// Rebase only the current ticket after observing actual source identity.
// A failed folder lookup has no canonical path; retain the checked folder
// when the store is unchanged instead of replacing good data with unknown.
export function observeDetail(lane, ticket, base, changed, link, source) {
  const old = lane.detailSource;
  const sameLink = old && sameValue(old[0], link);
  let next = source ?? (sameLink ? old[1] : null);
  if (sameLink && source && old[1] && sameValue(old[1][0], source[0]) && source[1] == null) next = old[1];
  const value = [link, next];
  if (!lane.current(ticket)) return;
  lane.detailSource = value;
  lane.rebase(ticket, JSON.stringify([base, value]), changed);
}
