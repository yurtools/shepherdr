// Durable task ownership is independent of the repository, worktree, selected
// tab and worker address. The task list's machine qualifies the recorded space.
export const bareSpace = id => typeof id === 'string' ? id.split('/').pop() : null;
export const addressMachine = addr => typeof addr === 'string' && addr.includes('/') ? addr.split('/')[0] : null;
export function taskOwner(spaces, machine, recorded) {
  if (typeof recorded !== 'string' || !recorded || (recorded.includes('/') && recorded !== (machine ? `${machine}/${bareSpace(recorded)}` : null))) return null;
  const found = spaces.filter(s => (s.machine ?? null) === (machine ?? null) && bareSpace(s.id) === bareSpace(recorded));
  return found.length === 1 ? found[0] : null;
}
export const taskIdentity = key => key ? JSON.stringify([key.machine ?? null, key.folder, key.slug, Number(key.id)]) : null;
export const qualifyAddress = (machine, addr) => addr && machine && !addr.includes('/') ? `${machine}/${addr}` : addr;

// Native Feature binding is a durable conversation identity, not a
// terminal address. Only construct it from stage 3a's verified owner result.
export function featureTaskBinding(scope, row) {
  const space = bareSpace(scope?.space);
  if (!scope?.owner || !space || (scope.space.includes('/') && scope.space !== `${scope.machine}/${space}`) || row?.space !== space || !row?.id || !row.creation ||
      !row.launch?.request || !row.session || !row.sessionOwner) throw new Error('The exact Feature owner is unavailable.');
  return { owner: scope.owner, space, feature: row.id, creation: row.creation, request: row.launch.request, session: row.session };
}
export function sameFeatureBinding(a, b) {
  if (!a || !b) return a == null && b == null;
  const keys = ['owner','space','feature','creation','request','session'];
  return keys.every(k => typeof a[k] === 'string' && !!a[k] && a[k] === b[k]);
}
export function workerFeatureBinding(labels) {
  const raw = labels?.['herdr.feature.binding'];
  if (raw == null) return null;
  try { return JSON.parse(raw) ?? false; } catch { return false; }
}
export function scopedTask(scope, task) {
  if (!scope || (scope.machine ?? null) !== (task.machine ?? null)) return false;
  const sp = task.space ?? task.queue?.space;
  const id = bareSpace(scope.space);
  if (!id || !taskOwner([{id, machine:scope.machine ?? null}], scope.machine, sp)) return false;
  if (scope.kind !== 'feature') return scope.kind === 'space';
  return !!scope.feature && task.feature === scope.feature && sameFeatureBinding(scope.featureOwner, task.featureOwner);
}

// A retained shell, another task reusing a terminal, or a worker with stale
// ownership labels is not the live conversation. Historical logs are separate.
export function liveTaskTerminal(term, key, task) {
  if (!term || term.state !== 'live' || addressMachine(term.address) !== (key.machine ?? null)) return false;
  const labels = term.labels ?? {};
  if (labels['herdr.task'] !== `${key.slug}#${key.id}`) return false;
  const space = labels['herdr.task.space'];
  if (space && (bareSpace(space) !== bareSpace(task.space) || (space.includes('/') && addressMachine(space) !== (key.machine ?? null)))) return false;
  if ((labels['herdr.feature'] ?? null) !== (task.feature ?? null)) return false;
  if (task.feature && (!space || !sameFeatureBinding(task.featureOwner, workerFeatureBinding(labels)))) return false;
  if (task.featureOwner) {
    const recorded=[...(task.agents??[]),...(task.reviewers??[])].some(a=>qualifyAddress(key.machine,a.address)===term.address);
    // Task Chat has the already resolved exact view, not the entire task
    // record. Its keyed, non-historical selected worker is the same proof.
    const selected=task.key && typeof task.key==="object" && taskIdentity(task.key)===taskIdentity(key)
      && !task.historical && task.terminal===term.address;
    if(!recorded&&!selected)return false;
  }
  if (term.program?.key === 'shell' || term.program?.shell) return false;
  const fg = term.foreground;
  const shell = /^-?(?:(?:ba|da|z|fi|k|tc|c)?sh|nu|pwsh)$/.test(String(fg?.name ?? '').split('/').pop());
  if (shell && Array.isArray(fg.argv)) {
    let command = false;
    for (const a of fg.argv.slice(1).map(String)) {
      if (a === '--command' || a.startsWith('--command=')) { command = true; break; }
      if (!a.startsWith('-') || a.startsWith('--')) break;
      if (a.slice(1).includes('c')) { command = true; break; }
    }
    if (!command) return false;
  }
  return true;
}

export function autoPrefix(folder) {
  const name = String(folder ?? "").split("/").filter(Boolean).pop() ?? "";
  const ws = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^A-Za-z]+/).filter(Boolean);
  let p = ws.length > 1 ? ws.map((w) => w[0]).join("").slice(0, 5) : (ws[0] ?? "").slice(0, 4);
  if (p.length < 2) p = ws.join("").length >= 2 ? ws.join("").slice(0, 2) : "TASK";
  return p.toUpperCase();
}
