// A task list contains progress clocks, live terminal status, helper activity,
// prompts and other fields for the Tasks panel and composer. The native
// timeline needs only these fields for a link, a news event or a worker binding.
// Keep the full lists for sending task tags and opening the review queue.
import { scopedTask, qualifyAddress, addressMachine } from "./core/task-owner.js";
import { publishedDocument } from "./core/accept.js";

export function taskLink(x) {
  if (!x) return null;
  const { id, ref, key, folder, title, feature, featureOwner, machine, unresolved, mentionOnly, folderCollision } = x;
  return { id, ref, key, folder, title, space: x.space ?? x.queue?.space, feature, featureOwner, machine, unresolved, mentionOnly, ...(folderCollision ? { folderCollision: true } : {}) };
}

export function taskTimelineInputs(tasks, spaceTasks, space, feature, machine) {
  const links = list => (list ?? []).map(x => [taskLink(x), !!x.archived]);
  const scoped = space ? (spaceTasks ?? []).filter(x => (x.space ?? x.queue?.space) === space && x.ref && (!feature || x.feature === feature && (!x.featureOwner || machine))) : [];
  // The exact address-to-task map is also used by start screens, worker asks
  // and sender names. A status change on an address is not a binding change.
  const workers = new Map();
  const planProofs = new Map();
  if (!machine) for (const x of scoped) if ((x.feature ?? null) === (feature ?? null) && !x.featureOwner) {
    for (const a of x.live ?? []) if (a.address && !workers.has(a.address)) workers.set(a.address, taskLink(x));
  }
  const news = scoped.map(x => {
    const afterReady = ['deferred', 'merging', 'done'].includes(x.status);
    const state = x.status === 'ready' || x.status === 'needs' ? x.status : afterReady ? 'after-ready' : null;
    // Only a synthesized Ready event can read the summary; a progress report
    // (including one from a worker that is blocked) is not a news event.
    const summary = x.ready_at && (x.status === 'ready' || afterReady) ? x.summary : null;
    const plan = publishedDocument(x);
    if (plan && x.proof?.id && !x.folderCollision) {
      const id = x.proof.id;
      planProofs.set(id, planProofs.has(id) ? null : x.ref);
    }
    return [taskLink(x), x.started, x.ready_at, x.done_at, summary, state, (x.live ?? []).map(a => a.address), plan, plan ? x.proof?.id : null,
      ...(machine && x.featureOwner ? [x.needs,x.held_ask,x.trust_ask,(x.live??[]).map(a=>a.status)] : [])];
  });
  return { links: JSON.stringify([links(tasks), links(spaceTasks)]), news: JSON.stringify(news), workers: JSON.stringify([...workers]), planProofs };
}


/** Remote copied permission cards intentionally have no write transport.
 * A blocked worker row only offers an exact drill-in, never a local ask ID. */
export function remoteWorkerWaits(rows, scope) {
  if (!scope?.machine || !scope.featureOwner) return [];
  return (rows ?? []).filter(x => scopedTask(scope, x) && x.ref && x.folder && x.key &&
    (x.needs === 'asks' || x.held_ask || x.live?.some(a => a.status === 'blocked'))).flatMap(x => {
    const blocked = (x.live ?? []).filter(a => a.status === 'blocked' || a.address === x.held_ask || a.address === x.trust_ask);
    const candidates = blocked.length ? blocked : x.live ?? [];
    const exact = candidates.map(a=>qualifyAddress(scope.machine,a.address))
      .filter(a=>addressMachine(a)===scope.machine && a.split("/").length===2);
    if (!blocked.length && exact.length!==1) return [{task:x,terminal:null}];
    return exact.length ? [...new Set(exact)].map(terminal=>({task:x,terminal})) : [{task:x,terminal:null}];
  });
}
