// Artifact ownership is a durable space ID, never a selected pane, title or folder match.
// Old task artifacts can recover it from the task's exact list/ref or proof ID.
export const artifactKey = (a) => a.machine ? `${a.machine}/${a.id}` : `/${a.id}`;
export const spaceKey = (space, machine = null) => !space ? null : machine && !space.startsWith(`${machine}/`) ? `${machine}/${space}` : space;

// Index one observed task inventory once. The same resolution is used by
// native scoped lists and web projection; each candidate contributes its
// recorded owner or null, and disagreement never chooses a fallback.
export function artifactOwnerIndex(tasks = []) {
  const candidates = new Map();
  const key = (machine, ...parts) => JSON.stringify([machine, ...parts]);
  const put = (k, owner) => {
    const owners = candidates.get(k) ?? new Set();
    owners.add(owner); candidates.set(k, owners);
  };
  for (const t of tasks) {
    const machine = t.machine ?? null, owner = spaceKey(t.space, machine), proof = t.proof?.id ?? t.proof;
    if (proof) put(key(machine, "proof", proof), owner);
    if (t.key) put(key(machine, "key", t.key), owner);
    put(key(machine, "key", `${t.slug}#${t.id}`), owner);
    if (typeof t.folder === "string") put(key(machine, "ref", t.folder, String(t.ref).toUpperCase()), owner);
  }
  return (a) => {
    if (!a?.id) return null;
    const machine = a.machine ?? null;
    const proof = candidates.get(key(machine, "proof", a.id));
    const named = a.taskKey ? candidates.get(key(machine, "key", a.taskKey))
      : a.task && typeof a.folder === "string" ? candidates.get(key(machine, "ref", a.folder, String(a.task).toUpperCase())) : undefined;
    // A matched task with no owner is not evidence of the stored artifact's
    // space. Likewise a conflicting proof/ref must not select either owner.
    if (proof || named) {
      const owners = new Set([...(proof ?? []), ...(named ?? [])]);
      return owners.size === 1 ? [...owners][0] : null;
    }
    return spaceKey(a.space, machine);
  };
}

export function artifactOwner(a, tasks = []) { return artifactOwnerIndex(tasks)(a); }

// A qualified ID is portable through history, async replies and split panes. Old bare links
// work only when unambiguous; an explicit local request uses machine=null.
/** @template T
 * @param {T[] | undefined} arts
 * @param {string} id
 * @param {string | null | undefined} [machine]
 * @returns {T | null}
 */
export function findArtifact(arts = [], id, machine = undefined) {
  if (!id) return null;
  const matches = arts.filter((a) => machine !== undefined
    ? a.id === id && (a.machine ?? null) === machine
    : id.includes('/') ? artifactKey(a) === id : a.id === id);
  return matches.length === 1 ? matches[0] : null;
}
