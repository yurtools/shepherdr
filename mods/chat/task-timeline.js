// A task list contains progress clocks, live terminal status, helper activity,
// prompts and other fields for the Tasks panel and composer. The native
// timeline needs only these fields for a link, a news event or a worker binding.
// Keep the full lists for sending task tags and opening the review queue.
export function taskLink(x) {
  if (!x) return null;
  const { id, ref, key, folder, title, feature, machine, unresolved, mentionOnly } = x;
  return { id, ref, key, folder, title, space: x.space ?? x.queue?.space, feature, machine, unresolved, mentionOnly };
}

export function taskTimelineInputs(tasks, spaceTasks, space, feature, machine) {
  const links = list => (list ?? []).map(x => [taskLink(x), !!x.archived]);
  const scoped = space ? (spaceTasks ?? []).filter(x => (x.space ?? x.queue?.space) === space && x.ref && (!feature || x.feature === feature)) : [];
  // The exact address-to-task map is also used by start screens, worker asks
  // and sender names. A status change on an address is not a binding change.
  const workers = new Map();
  if (!machine) for (const x of scoped) if ((x.feature ?? null) === (feature ?? null)) {
    for (const a of x.live ?? []) if (a.address && !workers.has(a.address)) workers.set(a.address, taskLink(x));
  }
  const news = scoped.map(x => {
    const afterReady = ['deferred', 'merging', 'done'].includes(x.status);
    const state = x.status === 'ready' || x.status === 'needs' ? x.status : afterReady ? 'after-ready' : null;
    // Only a synthesized Ready event can read the summary; a progress report
    // (including one from a worker that is blocked) is not a news event.
    const summary = x.ready_at && (x.status === 'ready' || afterReady) ? x.summary : null;
    return [taskLink(x), x.started, x.ready_at, x.done_at, summary, state, (x.live ?? []).map(a => a.address)];
  });
  return { links: JSON.stringify([links(tasks), links(spaceTasks)]), news: JSON.stringify(news), workers: JSON.stringify([...workers]) };
}
