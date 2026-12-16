// Pure, cooperative Tasks list preparation. No native elements, host reads,
// permissions, action tokens or callbacks cross a yield.
import { ORDER, RANK_OF, place, order, refOf, taskPinKey, inSpace, machineName, queueReason, secondLine } from './core/tasks.js';
import { taskOwner } from './core/task-owner.js';

export const PREP_CHUNK = 128;
export const LARGE_LIST = 300;
// Keep queued rows alongside running and ready work while the background
// plan is rebuilding. Their wait reason uses the current worker count.
export const projectInFrame = task => task.state === 'queued' || task.state === 'running' || task.state === 'ready';
export const terminalKey = (machine, label) => JSON.stringify([machine ?? null, label]);
export const route = p => `${p.list.machine ?? ''}:${p.list.folder}:${refOf(p.list, p.task)}`;
export const exactRoute = p => `${route(p)}|${p.list.slug}#${p.task.id}`;
export const inboxKey = x => `${x.machine ?? ''}:${x.folder}:${x.ref}${x.taskKey ? '|' + x.taskKey : ''}`;

// Stable bounded merge sort: native Array.sort on an entire large array
// is one indivisible foreground operation. Sort runs, then merge in slices.
export function* sortedRows(rows, compare) {
  if (rows.length <= PREP_CHUNK) return rows.sort(compare);
  for (let i = 0; i < rows.length; i += PREP_CHUNK) {
    const run = rows.slice(i, i + PREP_CHUNK).sort(compare);
    for (let j = 0; j < run.length; j++) rows[i + j] = run[j];
    yield;
  }
  let from = rows, started = performance.now();
  for (let width = PREP_CHUNK; width < rows.length; width *= 2) {
    const to = [];
    for (let i = 0; i < rows.length; i += width * 2) {
      let a = i, b = Math.min(i + width, rows.length);
      const middle = b, end = Math.min(i + width * 2, rows.length);
      while (a < middle || b < end) {
        to.push(b >= end || a < middle && compare(from[a], from[b]) <= 0 ? from[a++] : from[b++]);
        if (to.length % PREP_CHUNK === 0 || to.length % 16 === 0 && performance.now() - started >= 2) {
          yield; started = performance.now();
        }
      }
    }
    from = to;
  }
  return from;
}

// Index numeric IDs per verified list, not a lossy folder-only task key.
// History and ordinary records use the same identity; a terminal label can
// find a candidate, but only current liveTaskTerminal checks can revive it.
export function* buildIndex(lists) {
  const archived = [], scheduled = [], byList = new Map(), bySlug = new Map(), byPrefix = new Map();
  const records = new Map(), byMachineSlug = new Map(), byFolder = new Map(), listOrder = new Map();
  let count = 0, started = performance.now();
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };
  for (const list of lists) {
    const active = [], statics = [], history = new Map(), ids = new Map(), dynamic = [], taskById = new Map();
    byList.set(list, active);
    records.set(list, { ids, dynamic, statics, taskById });
    listOrder.set(list, listOrder.size);
    byMachineSlug.set(terminalKey(list.machine, list.slug), list);
    add(byFolder, `${list.machine ?? ''}:${list.folder}`, list);
    add(byPrefix, `${list.machine ?? ''}:${list.folder}:${list.prefix}-`, ids);
    for (const [index, task] of list.tasks.entries()) {
      const inFrame = projectInFrame(task);
      const p = inFrame ? null : place(list, task);
      const entry = { list, task, index, p };
      if (task.state === 'scheduled' && typeof task.scheduled_for === 'number') scheduled.push(task.scheduled_for);
      ids.set(task.id, entry); taskById.set(task.id, task);
      if (inFrame) dynamic.push(entry);
      if (task.state === 'done' && task.archived) { archived.push(p); history.set(task.id, entry); }
      else { active.push(entry); if (!inFrame) statics.push(entry); }
      if (++count % PREP_CHUNK === 0 || performance.now() - started >= 2) { yield; started = performance.now(); }
    }
    if (history.size) add(bySlug, terminalKey(list.machine, list.slug), history);
  }
  return { lists, archived: yield* sortedRows(archived, (a, b) => (b.task.archived ?? 0) - (a.task.archived ?? 0)),
    byList, bySlug, byPrefix, records, byMachineSlug, byFolder, listOrder, count, activeCount: count - archived.length,
    scheduled: yield* sortedRows(scheduled, (a, b) => a - b) };
}

export const finish = work => { let step; do { step = work.next(); } while (!step.done); return step.value; };

// Equal long fields share their exact search result within one preparation.
// A displayed truncation is never used as a search key.
export function searchWords(q) { return { words: String(q).toLowerCase().split(/\s+/).filter(Boolean), long: new Map() }; }
export function searchFields(search, fields, status) {
  let remaining = search.words;
  const consume = value => {
    const raw = String(value ?? '');
    if (raw.length < 256) {
      const text = raw.toLowerCase();
      remaining = remaining.filter(word => !text.includes(word));
    } else {
      if (!search.long.has(raw)) {
        const text = raw.toLowerCase();
        search.long.set(raw, new Set(search.words.filter(word => text.includes(word))));
      }
      const found = search.long.get(raw);
      remaining = remaining.filter(word => !found.has(word));
    }
  };
  for (const field of fields) {
    if (!remaining.length) return true;
    if (field != null && field !== '') consume(field);
  }
  if (remaining.length && status) consume(status());
  return !remaining.length;
}

const sections = ORDER.slice(1, -1);
const orders = Object.fromEntries(ORDER.map(s => [s, order(s)]));
const ranked = (a, b) => RANK_OF[a.section] - RANK_OF[b.section] || orders[a.section](a, b);
const belongs = (p, here) => !here || inSpace(here, { machine: p.list.machine ?? null, folder: p.list.folder, space: p.task.space });

// The static pass receives immutable records and captured scope/search keys.
// A separate current live pass uses the same grouping/order rules. Neither
// pass holds native elements, callbacks or a permission decision.
export function* preparePlan(input) {
  const { index, visibleLists, live, revived, here, q, pins, named, asking, unique, spaces, now, running, history, partial, staticOnly } = input;
  const tasksOf = Object.fromEntries(sections.map(s => [s, []])), restOf = Object.fromEntries(sections.map(s => [s, []]));
  const extra = [], pinned = [], pinsForYou = [], pinNamed = new Set(), pinLive = new Set();
  const groups = new Map(), workGroups = new Map(), found = [], archived = [], accepted = [];
  const owners = new Map(), groupMeta = new Map(), namesByGroup = new Map([[groups, new Map()], [workGroups, new Map()]]);
  const extraEntries = partial ? input.waitingEntries : revived;
  const search = searchWords(q), today = new Date(now).toDateString();
  let doneToday = true, count = 0, started = performance.now();
  const ownerOf = (list, task) => {
    const key = JSON.stringify([list.machine ?? null, task.space ?? null]);
    if (!owners.has(key)) owners.set(key, taskOwner(spaces, list.machine, task.space));
    return owners.get(key);
  };
  const groupFor = (map, p) => {
    if (!groupMeta.has(p.list)) groupMeta.set(p.list, new Map());
    const bySpace = groupMeta.get(p.list), recorded = p.task.space ?? null;
    if (!bySpace.has(recorded)) {
      const owner = ownerOf(p.list, p.task);
      bySpace.set(recorded, { owner, key: JSON.stringify([p.list.machine, p.list.folder, owner?.id ?? null]), name: owner?.name ?? p.list.name });
    }
    const { owner, key, name } = bySpace.get(recorded);
    if (!map.has(key)) map.set(key, { key, list: p.list, owner, first: p, items: [], done: 0 });
    const names = namesByGroup.get(map);
    if (!names.has(name)) names.set(name, new Set());
    names.get(name).add(p.list.machine ?? null);
    return map.get(key);
  };
  const matchStatic = p => searchFields(search, [refOf(p.list, p.task), p.task.title, p.task.summary,
    p.task.pr?.number ? `#${p.task.pr.number}` : null, ownerOf(p.list, p.task)?.name ?? p.list.name, p.list.name, machineName(p.list.machine)],
    () => secondLine(p, null, p.section === 'queued' ? queueReason(p.list, p.task, running.get(p.list) ?? 0, index.records.get(p.list).taskById) : null, now));
  const tick = () => ++count % PREP_CHUNK === 0 || performance.now() - started >= 2;
  const add = p => {
    if (!belongs(p, here) || q && !(live.has(p.task) ? input.liveMatches.has(p.task) : matchStatic(p))) return;
    const pinnedNow = pins.size > 0 && pins.has(taskPinKey(p.list, p.task, pins));
    if (pinnedNow) {
      pinNamed.add(exactRoute(p));
      if (unique.has(route(p))) pinNamed.add(route(p));
      for (const a of p.live) pinLive.add(a.address);
    }
    const inNeeds = Boolean(named.size && (named.has(exactRoute(p)) || unique.has(route(p)) && named.has(route(p))) ||
      asking.size && p.live.some(a => asking.has(a.address)));
    const present = !inNeeds && p.section !== 'needs', rest = present && !pinnedNow;
    accepted.push({ p, pinnedNow, inNeeds, present, rest, group: rest ? groupFor(groups, p) : null,
      work: rest && !['ready', 'deferred', 'done'].includes(p.section) ? groupFor(workGroups, p) : null });
    if (rest && p.section === 'done' && (!p.task.done_at || new Date(p.task.done_at * (p.task.done_at < 1e12 ? 1000 : 1)).toDateString() !== today)) doneToday = false;
  };
  for (const list of visibleLists) {
    // Merge supplemental entries in source order.
    const normal = partial ? input.partialEntries.get(list) ?? [] : staticOnly ? index.records.get(list).statics : index.byList.get(list);
    const again = staticOnly ? [] : extraEntries?.get(list) ?? [];
    let i = 0, j = 0;
    while (i < normal.length || j < again.length) {
      const e = j >= again.length || i < normal.length && normal[i].index < again[j].index ? normal[i++] : again[j++];
      add(live.get(e.task) ?? e.p);
      if (tick()) { yield; started = performance.now(); }
    }
  }
  // A single stable sort feeds all presentations. Don't repeatedly sort
  // the whole list to produce For you, Status, Space, pins and chip counts.
  for (const e of yield* sortedRows(accepted, (a, b) => ranked(a.p, b.p))) {
    const { p, pinnedNow, inNeeds, present, rest, group, work } = e;
    if (pinnedNow) pinned.push(p);
    if (!inNeeds && p.section === 'needs') extra.push({ p, pin: pinnedNow });
    if (present) {
      tasksOf[p.section]?.push(p);
      if (pinnedNow && p.section !== 'ready' && p.section !== 'deferred') pinsForYou.push(p);
      if (rest) {
        restOf[p.section]?.push(p); group.items.push(p);
        if (p.section === 'done') group.done++;
        if (work) work.items.push(p);
      }
    }
    if (tick()) { yield; started = performance.now(); }
  }
  let archiveRows = archived, foundRows = found;
  if (!partial) {
    const visible = new Set(visibleLists), unfiltered = !here && !revived.size && visibleLists.length === index.lists.length;
    if (unfiltered) archiveRows = index.archived;
    else for (const p of index.archived) {
      if (visible.has(p.list) && !live.has(p.task) && belongs(p, here)) archived.push(p);
      if (tick()) { yield; started = performance.now(); }
    }
    if (q && history !== false) {
      if (unfiltered && history != null) foundRows = history;
      else for (const p of history ?? archiveRows) {
        if (visible.has(p.list) && !live.has(p.task) && belongs(p, here) && (history != null || matchStatic(p))) found.push(p);
        if (tick()) { yield; started = performance.now(); }
      }
    }
  }
  const finalizeGroups = function* (map) {
    const names = namesByGroup.get(map);
    for (const g of map.values()) {
      g.twin = names.get(g.owner?.name ?? g.list.name).size > 1;
      if (tick()) { yield; started = performance.now(); }
    }
    return [...map.values()];
  };
  return { tasksOf, restOf, extra, pinned, pinsForYou, groups: yield* finalizeGroups(groups), workGroups: yield* finalizeGroups(workGroups),
    groupNames: namesByGroup.get(groups), workNames: namesByGroup.get(workGroups), doneToday, pinNamed, pinLive,
    archived: archiveRows, found: q ? foundRows : archiveRows };
}

// Binary search of immutable scheduled instants: search must change when a
// task becomes due, not only at the next minute/day repaint.
export function dueCount(sorted, now) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (sorted[m] <= now) lo = m + 1; else hi = m; }
  return lo;
}

// Overlay the small, current live plan on the immutable sorted static plan.
// Binary insertion touches only sections/groups with a live record. Ties use
// exact source list order and ordinal, as the original stable sort did.
function combineRows(base, added, compare) {
  if (!added.length) return base;
  if (!base.length) return added;
  if (added.length > 32) {
    const result = []; let a = 0, b = 0;
    while (a < base.length || b < added.length) result.push(b >= added.length || a < base.length && compare(base[a], added[b]) <= 0 ? base[a++] : added[b++]);
    return result;
  }
  const result = base.slice();
  for (const p of added) {
    let lo = 0, hi = result.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (compare(result[mid], p) <= 0) lo = mid + 1; else hi = mid; }
    result.splice(lo, 0, p);
  }
  return result;
}
export function combinePlans(base, current, index, view = null) {
  if (!base) return current;
  const sourceOrder = (a, b) => index.listOrder.get(a.list) - index.listOrder.get(b.list) ||
    index.records.get(a.list).ids.get(a.task.id).index - index.records.get(b.list).ids.get(b.task.id).index;
  const compare = (a, b) => ranked(a, b) || sourceOrder(a, b);
  const sectionsOf = key => Object.fromEntries(sections.map(s => [s, combineRows(base[key][s], current[key][s], compare)]));
  const mergeGroups = (key, nameKey) => {
    const added = current[key];
    if (!added.length) return base[key];
    const byKey = new Map(added.map(g => [g.key, g])), names = base[nameKey], currentNames = current[nameKey];
    const twin = g => {
      const name = g.owner?.name ?? g.list.name, a = names.get(name), b = currentNames.get(name);
      return (a?.size ?? 0) > 1 || (b?.size ?? 0) > 1 || !!a && !!b && a.values().next().value !== b.values().next().value;
    };
    const groups = base[key].map(g => {
      const other = byKey.get(g.key);
      if (!other) return { ...g, twin: twin(g) };
      byKey.delete(g.key);
      const first = sourceOrder(g.first, other.first) <= 0 ? g : other;
      return { ...first, items: combineRows(g.items, other.items, compare), done: g.done + other.done, twin: twin(first) };
    });
    // A dynamic row may precede the static group's original representative.
    for (const g of byKey.values()) groups.push({ ...g, twin: twin(g) });
    groups.sort((a, b) => sourceOrder(a.first, b.first));
    return groups;
  };
  // Status/filtered/archived frames do not consume either owner grouping.
  // Even a few live workers otherwise copy large sorted static group arrays
  // twice per draw. Only overlay the grouping this frame actually displays.
  const space = !view || view.grouped && view.by === 'space';
  const you = !view || view.grouped && view.by === 'you';
  return { tasksOf: sectionsOf('tasksOf'), restOf: sectionsOf('restOf'), extra: current.extra,
    pinned: combineRows(base.pinned, current.pinned, compare), pinsForYou: combineRows(base.pinsForYou, current.pinsForYou, compare),
    groups: space ? mergeGroups('groups', 'groupNames') : base.groups,
    workGroups: you ? mergeGroups('workGroups', 'workNames') : base.workGroups, doneToday: base.doneToday && current.doneToday,
    pinNamed: { has: key => base.pinNamed.has(key) || current.pinNamed.has(key) }, pinLive: current.pinLive,
    archived: base.archived, found: base.found };
}

// During a same-scope rebuild the current frame still owns live rows and
// actions. Keep the previous completed rows visible until the new index is
// ready, excluding tasks that have already reappeared as live work. Large
// waiting groups reuse their previous order and bind to current records.
export function retainCompleted(current, previous, live, revived, { waitingLookup, query, by } = {}) {
  const waiting = ["scheduled", "todo"];
  const active = new Set([...live.values()].map(exactRoute));
  for (const status of waiting) for (const row of current.tasksOf[status]) active.add(exactRoute(row));
  const lists = new Map(), matched = new Map();
  const lookup = p => {
    if (!waitingLookup) return null;
    if (!lists.has(p.list)) lists.set(p.list, waitingLookup.get(terminalKey(p.list.machine, p.list.slug)));
    const next = lists.get(p.list)?.get(p.task.id);
    return next?.list.folder === p.list.folder ? next : null;
  };
  const waitingNow = p => {
    if (!waitingLookup || !waiting.includes(p.section)) return null;
    if (!matched.has(p)) {
      const next = lookup(p), a = p.task, b = next?.task;
      const sameSearch = !query || !!b && a.title === b.title && a.summary === b.summary &&
        a.pr?.number === b.pr?.number && a.scheduled_for === b.scheduled_for;
      matched.set(p, next?.section === p.section && a.created === b.created && a.space === b.space && sameSearch ? next : null);
    }
    return matched.get(p);
  };
  const stillDone = p => !active.has(exactRoute(p)) && !lookup(p);
  const completed = rows => rows.filter(stillDone);
  const keep = p => p.section === "done" && stillDone(p) ? p : waitingNow(p);
  const archived = rows => revived.size ? completed(rows) : rows;
  const retainGroups = key => {
    const groups = new Map(current[key].map(g => [g.key, g]));
    for (const g of previous[key]) {
      const rows = waitingLookup ? g.items : g.done ? g.items.slice(-g.done) : [];
      const items = rows.map(keep).filter(Boolean);
      if (!items.length) continue;
      const existing = groups.get(g.key);
      const done = (existing?.done ?? 0) + items.filter(p => p.section === "done").length;
      groups.set(g.key, { ...(existing ?? g), done, items: [...(existing?.items ?? []), ...items] });
    }
    return [...groups.values()];
  };
  const sectionsOf = key => {
    const next = { ...current[key], done: completed(previous[key].done) };
    if (waitingLookup) for (const status of waiting) next[status] = previous[key][status].map(waitingNow).filter(Boolean);
    return next;
  };
  return { ...current, groups: by === "space" ? retainGroups("groups") : current.groups,
    workGroups: by === "you" && waitingLookup ? retainGroups("workGroups") : current.workGroups, doneToday: previous.doneToday,
    tasksOf: sectionsOf("tasksOf"), restOf: sectionsOf("restOf"),
    pinned: [...current.pinned, ...previous.pinned.map(keep).filter(Boolean)],
    pinsForYou: [...current.pinsForYou, ...previous.pinsForYou.map(keep).filter(Boolean)],
    archived: archived(previous.archived), found: archived(previous.found) };
}
