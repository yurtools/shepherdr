import { viewTrace } from "./view-diagnostics.js";
import { BoundedWait, TIMEOUT, DISPOSED } from "./bounded-wait.js";
import { openWorkerView } from './task-view.js';
import { readTaskList } from './task-list-read.js';
import { taskOwner, liveTaskTerminal } from "./core/task-owner.js";
import { taskHelpers } from "./core/task-helpers.js";
import { planningRow, planningActionLabel, publishedDocument } from "./core/accept.js";
// Tasks: named pieces of work with a prompt, one list per folder (the repo root in git, worktrees
// included). Each folder's list is ~/.herdr/tasks/<slug>.json on the machine the folder is on,
// changed only through the herdr-task CLI (bin/herdr-task), which coordinators and agents use.
// This panel only shows them: it reads those files, and a click opens the task in this panel
// (drill in: its chat). A running task's agents carry the label herdr.task=<key>; its status is
// theirs, read live.
// Every list on every machine: this computer's, and each connected machine's (read now and then).
// Grouped For you, by space or by status (shared "tasks.group", from the header's ⋯: mods/tasks-menu;
// core/tasks.js groupBy). For you (the default, SHEP-98, as Shepherdr's): what needs the person on
// top (everything that needs them, inbox.js, then Ready, flat, each row saying its space), Pinned,
// then each space's other work in status order under its name (a click opens the space), Done
// hidden behind its count at the end. The machine is never a group: a space's heading says it only
// when two machines have a space of that name.
// "Needs you" lists everything that needs the person (inbox.js), here or not.
// This space (the filter row's first chip, remembered by this panel): only the shown space's tasks, automations and
// Needs you (core/tasks.js inSpace); it follows the space picked. The tab bar's counts still cover every space.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { machines, exec, readTextFile, watchFolder, run, theme, nextCommand, shared, setShared, openOverlay, layout, notify, agents as currentAgents, terminals as currentTerminals, panes as currentPanes } from "herdr";
import { holdKeys } from "./keyholder.js";
import { spaces, panes, agents, terminals, inRender } from "./live.js";
// What needs the person, from every space and machine (lib/inbox.js, shared; the tab
// bar runs its engine): agents asking or waiting, task problems, failed automations, merges.
import { items as needs, ASKS, toAgent, reasonOf, reqReason, REASONS, fit, reportReason, countInSpace, operatingRequests } from "./inbox.js";
import { requestHash } from "./core/asks.js";
import { INBOX_REFRESH, inboxSnapshot, ownerMatches, requestIdentity } from "./native-requests.js";
import { taskDot, ownProgress } from "./dot.js";
import { taskMenu } from "./core/menus.js";
import { machinesInOrder, machineOrderOf, chatPane } from "./core/spaces.js";
// The rules for a task's status, order and words: shared with the web app (core/tasks.js).
import { RANK, STATUS, ORDER, GROUP_BY, groupBy, groupNow, machineOf, machineName, refOf, taskKey, exactTaskKey, taskPinKey, autoPrefix, place,
  queueReason, reportOf as report, secondLine, leftOf, matches, day, ago, capital, short, autoWhere, fromLine, inSpace, holdingItems, usageOf, usageLabel } from "./core/tasks.js";
import { loadFilters, saveFilters, normalizeFilters, toggleFilter, filterLabel, filterChoices, splitFilterChoices } from "./core/task-filters.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshDetail } from "./pane-refresh-view.js";
import { readTaskSnapshot, machineAvailable, sourceIdentity, localLegacyTask, taskActionEligible, taskActionStamp, closeActionStamp, verifyTaskAction, ROW_LEASE, CLOSE_LEASE } from "./task-snapshot.js";
import { dirs } from "./dirs.js";
import { TEXT, H, RADIUS, red, amber } from "./ui.js";
import { buildIndex, preparePlan, combinePlans, retainCompleted, finish, LARGE_LIST, projectInFrame, terminalKey as terminalTaskKey, route as taskRoute, exactRoute, inboxKey, searchWords, searchFields, dueCount } from "./task-plan.js";

export const TASK_PAGE_ITEMS = 24; // bounded eager descriptions (rows, headings, controls)
const LONG_REPORT = 4096, REPORT_PENDING = "Reading permission…";
const DONE_SHOWN = 5; // Done rows a group shows before "Show N more"
// Task ids in monospace, small and dim at the start of a row's second line (Herdr ships JetBrains Mono).
const ID_FONT = "JetBrains Mono", ID_SIZE = TEXT.id;
// Every machine has one strict, read-only snapshot lane.
// Pinned tasks, as Pinned spaces (mods/spaces-chat): a view choice, never a change to the task.
// Shared "tasks.pinned" = ["<machine, empty here>:<folder>#<id>"] (shared.json: survives
// restarts); the task chat's header (mods/chat/panel.js) and a row's right-click menu
// (mods/tasks-menu) pin with the same keys.
const PINS = "tasks.pinned";
const pinnedKeys = () => { const v = shared(PINS); return Array.isArray(v) ? v : []; };

// The space a list's folder is (a space on its machine working there), and its place in the
// sidebar's order: the list goes by that space's name, else its folder's.
// spaces() is read once a render (render() fills this), not once a row.
let spaceAt = null, ownerAt = null;
// the machines in the sidebar's order (shared "spaces-chat".machineOrder, SHEP-153): "" this computer, else names
const machineRank = () => {
  const keys = machinesInOrder([null, ...machines().map((m) => m.name).filter(Boolean)], machineOrderOf(shared("spaces-chat")));
  return (m) => { const i = keys.indexOf(m ?? ""); return i < 0 ? keys.length : i; };
};

function spaceOf(list) {
  // each space's place: its machine's in the sidebar's order, then Herdr's among its machine's
  if (!spaceAt) { spaceAt = new Map(); const rank = machineRank(), n = spaces().length + 1; for (const [j, s] of spaces().entries()) { const i = rank(s.machine) * n + j; const k = `${s.machine ?? ""}:${s.folder}`; if (!spaceAt.has(k)) spaceAt.set(k, { id: s.id, name: s.name, at: i, active: Boolean(s.active) }); } }
  return spaceAt.get(`${list.machine ?? ""}:${list.folder}`) ?? { name: list.name, at: Infinity };
}
function ownerOf(list, task) {
  if (!ownerAt) return taskOwner(spaces(), list.machine, task.space);
  const key = JSON.stringify([list.machine ?? null, task.space ?? null]);
  if (!ownerAt.has(key)) ownerAt.set(key, taskOwner(spaces(), list.machine, task.space));
  return ownerAt.get(key);
}
const placeName = (list, task = null) => task ? ownerOf(list, task)?.name ?? list.name : spaceOf(list).name;

// Search the complete immutable archive without building rows or holding a
// render callback across the scan. Scope/revival filtering happens on publish.
export function* archiveMatches(ticket) {
  const found = [], owners = new Map();
  let count = 0, started = performance.now();
  for (const p of ticket.index.archived) {
    const { list, task } = p, key = JSON.stringify([list.machine ?? null, task.space ?? null]);
    if (!owners.has(key)) owners.set(key, taskOwner(ticket.spaces, list.machine, task.space));
    if (matches(ticket.q, refOf(list, task), task.title, task.summary, task.pr?.number ? `#${task.pr.number}` : null,
      owners.get(key)?.name ?? list.name, list.name, machineName(list.machine))) found.push(p);
    if (++count >= 64 || performance.now() - started >= 2) {
      yield; count = 0; started = performance.now();
    }
  }
  return found;
}

export { GROUP_BY };

// a worker's own helper agent (SHEP-54): an hc child labelled reviewer or helper
const helper = (k) => ["reviewer", "helper"].includes(k.labels?.["herdr.role"]) && !!k.parent;

export default class Tasks extends View {
  init(_props, cx) {
    this.lists = [];       // [{ folder, name, kind, slug, prefix, machine, tasks }]: every machine's
    this.sources = new Map(); // machine name -> exact linked store identity and read lane
    this.source(null);
    this.closed = false;
    this.reviewSequence = 0;
    this.asks=new Map();this.reading=new Set();
    this.refreshClick = (_e, cx) => { cx.stop_propagation(); this.refresh(cx); };
    this.refreshKey = (e, cx) => { if (["enter", "space", " "].includes(e.key)) this.refreshClick(e, cx); };
    // Folded headings and groups showing all their Done rows, by group key: remembered.
    const saved = (k) => { try { const v = JSON.parse(localStorage.getItem(k) ?? "[]"); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); } };
    this.shutKeys = saved("shut");
    // Empty selection: All statuses (grouped). Otherwise the selected categories, flat.
    this.filters = loadFilters("filter");
    // This space: on or off, remembered (off at first: every space's, as before).
    try { this.here = localStorage.getItem("here") === "1"; } catch { this.here = false; }
    this.filterAt = shared("tasks.filterreq")?.at ?? 0;
    this.searchAt = shared("tasks.searchreq")?.at ?? 0;
    if (shared("tasks.menuopen")) setShared("tasks.menuopen", null); // left over if the app quit with More open
    this.allDone = saved("alldone");
    this.prefixes = new Map(); // another folder's list (not loaded here): "<machine> <slug>" -> its prefix (null: none found)
    // A toast asks for Needs you (shared "tasks.show"): only asks made from now on.
    this.shownAt = shared("tasks.show")?.at ?? 0;
    // The search field (Shepherdr's "Filter tasks"): filters as you type, Done and archived tasks
    // too. Esc clears it; F gets to it while the list holds the keyboard.
    this.query = InputState.new({ placeholder: "Filter tasks" });
    this.query.on("change", (_e, cx) => cx.notify());
    // Its search or list taking the keyboard: the Assistant chat beside it leaves it here (keyholder.js, #633).
    this.query.on("focus", (_e, cx) => { this.searching = true; holdKeys("tasks"); cx.notify(); });
    this.query.on("blur", (_e, cx) => { this.searching = false; cx.notify(); });
    this.listFocus = cx.focus_handle();
    this.listScroll = ScrollHandle.new();
    bindSearchKeys(cx, "tasks_search");
    // The Archived view (the "Archived" row at the bottom): this list's archived tasks instead.
    this.archivedOpen = false;
    // Keys: tasks.you, tasks.space, tasks.status group the list that way (tasks.machine and
    // tasks.machine-space, of old: For you);
    // tasks.filter-<status>; tasks.search goes to the search field.
    // The host cancels the pending receive when this copy closes or reloads.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "search") this.query.focus();
        // pane.go landed on this panel (mod.json "focusable"): the list takes the keyboard (F: the search field).
        else if (c === "focus") { holdKeys("tasks"); this.listFocus.focus(); }
        else if (GROUP_BY.includes(c) || ["folder", "machine", "machine-space"].includes(c)) setShared("tasks.group", groupBy(c));
        // tasks.filter-all, tasks.filter-needs, ...: the filter row's chip.
        else if (c.startsWith("filter-") && (c === "filter-all" || ORDER.includes(c.slice(7)))) {
          this.pickFilter(c.slice(7));
        }
        cx.notify();
      }
    });
    // This computer's lists, read again whenever ~/.local/share/shepherdr/tasks changes; every other machine's
    // (their files can't be watched) now and then.
    cx.spawn(async (cx) => this.load(cx, null));
    this.watch(cx);
    this.loadRemote(cx);
    cx.timer.every(10000, (cx) => this.loadRemote(cx));
    // The watch can end or fail (see watch()): this computer's lists are read again every 10 s anyway.
    cx.timer.every(10000, (cx) => this.load(cx, null));
    // Times like "4m" and "2h ago" move on by the minute.
    cx.timer.every(60000, (cx) => cx.notify());
  }

  // ~/.local/share/shepherdr/tasks here changes: read again. One watch for the panel's life.
  watch(cx) {
    if (this.watching) return;
    this.watching = true;
    const failed = Symbol('watch failed');
    // A failed watch is tried again after 5 s (it used to end here for good: no live updates until the panel reopened).
    cx.spawn(async (cx) => {
      const wait = this.taskWait = new BoundedWait();
      try {
        for (;;) {
          const got = await wait.next(cx, dirs().tasks, () => watchFolder(dirs().tasks), 5000, () => failed);
          if (got === DISPOSED) return;
          if (got === TIMEOUT) continue;
          if (got.value !== failed) await this.load(cx, null);
          else await cx.sleep(5000);
        }
      } finally { wait.dispose(); }
    });
  }

  close() {
    this.closed = true;
    this.planWanted = null; this.planResult = null; this.indexWanted = null;
    this.completedView = null;
    this.taskWait?.dispose();
    for (const source of this.sources.values()) source.lane.dispose();
    this.revokeMenu();
  }

  source(machine) {
    const key = machine ?? "";
    let source = this.sources.get(key);
    if (!source) {
      source = { machine, link: null, store: null, cached: null, lane: new RefreshLane(sourceIdentity(machine, null, null)) };
      this.sources.set(key, source);
    }
    return source;
  }

  changed(delta, cx) {
    if (this.closed) return;
    if (delta.authority || delta.status) this.revokeInvalidMenu();
    if (delta.content) this.merge(cx);
    if (delta.content || delta.status) cx.notify();
  }

  // Remote names that disappear retire their epoch entirely. A disconnected
  // but still registered machine retains its last verified rows, marked stale.
  reconcileSources(cx) {
    if (this.closed) return [];
    const ms = machines().filter(m => m.name);
    const names = new Set(ms.map(m => m.name));
    let removed = false;
    for (const [key, source] of this.sources) {
      if (key && !names.has(key)) {
        source.lane.dispose();
        this.sources.delete(key);
        removed = true;
      }
    }
    if (removed) { this.merge(cx); this.revokeInvalidMenu(); cx.notify(); }
    for (const m of ms) {
      const source = this.source(m.name);
      if (m.layout === "unavailable") source.lane.unavailable(
        "Machine is not available.",
        delta => this.changed(delta, cx));
    }
    return ms;
  }

  loadRemote(cx) {
    for (const m of this.reconcileSources(cx))
      if (m.layout !== "unavailable") cx.spawn(async cx => this.load(cx, m.name));
  }

  hereScope() {
    return this.here && shared("tasks.filters") !== false && !(this.jumpQ && this.query.value() === this.jumpQ)
      ? spaces().find(s => s.active) ?? null : null;
  }

  // Manual Refresh follows the displayed scope. The machine's task store is
  // the read unit even for This space; no scheduler, tick, CLI or sync route.
  refresh(cx) {
    if (this.closed) return;
    const ms = this.reconcileSources(cx);
    const here = this.hereScope();
    if (!here || !here.machine) {
      setShared(INBOX_REFRESH,{at:Date.now()});
      cx.spawn(async cx => this.load(cx, null, true));
    }
    for (const m of ms) if ((!here || here.machine === m.name) && m.layout !== "unavailable")
      cx.spawn(async cx => this.load(cx, m.name, true));
  }

  async load(cx, machine = null, manual = false) {
    if (this.closed) return;
    if (machine && !machines().some(m => m.name === machine)) { this.reconcileSources(cx); return; }
    const source = this.source(machine), lane = source.lane;
    const changed = delta => this.changed(delta, cx);
    await lane.request(async ticket => {
      const current = () => !this.closed && this.sources.get(machine ?? "") === source && lane.current(ticket)
        && (!machine || machines().some(m => m.name === machine));
      const rebase = () => {
        source.cached = null;
        lane.rebase(ticket, sourceIdentity(machine, source.link, source.store), changed);
      };
      const snapshot = await readTaskSnapshot(machine, {
        cached: source.cached, current,
        onInvalid: metadata => {
          if (current()) viewTrace("tasks-snapshot", { terminal: machine ? `${machine}/tasks` : "tasks" })
            .finish("error", JSON.stringify(metadata));
        },
        onLink: link => { if (link !== source.link) { source.link = link; source.store = null; rebase(); } },
        onStore: store => { if (store !== source.store) { source.store = store; rebase(); } },
      });
      if (!current()) {
        if (machine && !this.closed && !machines().some(m => m.name === machine)) this.reconcileSources(cx);
        return { ok: false, error: "Task read was replaced." };
      }
      if (!snapshot.ok) return snapshot;
      source.cached = snapshot;
      // Checked time still advances on an equal validated read. No new lists,
      // rows, merge, notify or visible busy flicker for a healthy automatic read.
      // A usage-only update is presentation, not a changed task record.
      // Keep the immutable list/index inputs; rows read current usage below.
      const data = lane.good?.authorityKey === snapshot.authorityKey ? lane.good.data : snapshot.lists.map(d => ({
        ...d, usage: snapshot.usage, machine, prefix: d.prefix || autoPrefix(d.folder),
        name: d.name || d.folder.split("/").filter(Boolean).pop() || d.folder,
      }));
      return { ok: true, data, contentKey: snapshot.contentKey, authorityKey: snapshot.authorityKey };
    }, changed, { manual });
    // Also drop a machine that was removed during an awaited read; a late
    // response cannot reinsert it. The next normal poll reads any new link.
    if (machine && !this.closed && !machines().some(m => m.name === machine)) this.reconcileSources(cx);
  }

  // Every machine's last verified lists as one, in the sidebar's order.
  merge(cx) {
    const rank = machineRank();
    const lists = [...this.sources.values()].sort((a, b) => rank(a.machine) - rank(b.machine))
      .flatMap(s => s.lane.good?.data ?? []);
    if (this.indexWanted === this.lists && lists.length === this.lists.length && lists.every((l, i) => l === this.lists[i])) return;
    this.lists = lists;
    this.critical = new Map();
    this.waitingEntries = new Map();
    let waitingCount = 0;
    for (const list of lists) {
      const entries = [], waiting = [];
      this.critical.set(list, entries);
      this.waitingEntries.set(list, waiting);
      for (let index = 0; index < list.tasks.length; index++) {
        const task = list.tasks[index];
        if (projectInFrame(task)) entries.push({ list, task, index });
        else if (task.state === "scheduled" || task.state === "todo") waiting.push({ list, task, index, p: place(list, task) });
      }
      waitingCount += waiting.length;
    }
    // Large backlogs reuse the last prepared grouping while the new one is
    // built. Index current records so that staging never revives an old row.
    this.waitingLookup = waitingCount >= LARGE_LIST ? new Map([...this.waitingEntries].map(([list, entries]) =>
      [terminalTaskKey(list.machine, list.slug), new Map(entries.map(e => [e.task.id, e.p]))])) : null;
    this.planWanted = null; this.planResult = null; this.pruneTicket = null;
    this.indexWanted = lists;
    if (!cx || lists.reduce((n, l) => n + l.tasks.length, 0) < LARGE_LIST) {
      this.archiveIndex = finish(buildIndex(lists)); return;
    }
    if (this.indexReading) return;
    this.indexReading = true;
    cx.spawn(async cx => {
      try {
        while (!this.closed && this.archiveIndex?.lists !== this.indexWanted) {
          const wanted = this.indexWanted, work = buildIndex(wanted);
          await cx.sleep(0);
          while (!this.closed && this.indexWanted === wanted) {
            const step = work.next();
            if (step.done) { this.archiveIndex = step.value; cx.notify(); break; }
            await cx.sleep(0);
          }
        }
      } finally { this.indexReading = false; }
    });
  }

  // A plan is data only. Exact tickets include every grouping/search input;
  // the current frame supplies live projections and the current inbox rows.
  // Large jobs are coalesced to one latest ticket, never a queue of frames.
  prepared(input, key, cx) {
    const same = a => a?.input.index === input.index && a.input.history === input.history && a.input.pins === input.pins && a.key === key;
    if (input.partial) { this.planWanted = null; return null; }
    if (!same(this.planWanted)) this.planWanted = { input, key };
    const wanted = this.planWanted;
    if (this.planResult?.ticket === wanted) return this.planResult.plan;
    const archiveWork = input.here || input.revived.size || input.visibleLists.length !== input.index.lists.length ? input.index.archived.length : 0;
    const smallSearch = input.q && input.history === null ? input.index.archived.length : 0;
    if (input.index.activeCount + archiveWork + smallSearch < LARGE_LIST || !input.index.activeCount && archiveWork <= 500 && smallSearch <= 200) {
      const plan = finish(preparePlan(input)); this.planResult = { ticket: wanted, plan }; return plan;
    }
    if (!this.planReading) {
      this.planReading = true;
      cx.spawn(async cx => {
        try {
          while (!this.closed && this.planWanted && this.planResult?.ticket !== this.planWanted) {
            const ticket = this.planWanted, work = preparePlan(ticket.input);
            await cx.sleep(0);
            while (!this.closed && this.planWanted === ticket) {
              const step = work.next();
              if (step.done) { this.planResult = { ticket, plan: step.value }; cx.notify(); break; }
              await cx.sleep(0);
            }
          }
        } finally { this.planReading = false; }
      });
    }
    return null;
  }

  refreshStatuses(here) {
    const known = new Map(this.machineList().filter(m => m.name).map(m => [m.name, m]));
    const keys = here ? [here.machine ?? null] : [null, ...known.keys()];
    return keys.map(machine => {
      const lane = this.sources.get(machine ?? "")?.lane;
      const status = lane?.status ?? { phase: "pending", hasGood: false, manual: false, error: null };
      const unavailable = machine && (!known.has(machine) || known.get(machine).layout === "unavailable");
      return { key: machine ?? "local", label: machineName(machine), ...status,
        ...(unavailable ? { phase: lane?.good ? "stale" : "error", error: status.error || "Machine is not available." } : {}) };
    });
  }

  // Authority is deliberately independent of retained rows. Host callbacks
  // can outlive a failed render or an equal recovery.
  authority(list) {
    const lane = this.sources.get(list.machine ?? "")?.lane;
    const available = !list.machine || (this.frame
      ? (this.frame.availableMachines ??= new Set(this.machineList().filter(m => m.layout === "ready").map(m => m.name))).has(list.machine)
      : machineAvailable(list.machine));
    return available && lane?.good?.data.includes(list) ? lane.authority() : null;
  }

  permits(token) {
    return !!token && !this.closed && token.lane.permits(token) &&
      [...this.sources.values()].some(s => s.lane === token.lane && machineAvailable(s.machine));
  }

  rowGuard(p, token, action = "review") {
    const legacyAction = localLegacyTask(p.task, p.list) ? action : null;
    const stamp = this.permits(token) ? taskActionStamp(p.list, p.task, legacyAction) : null;
    return stamp ? { machine: p.list.machine ?? null, scope: token.lane.scope, slug: p.list.slug, folder: p.list.folder,
      id: p.task.id, stamp, legacyAction } : null;
  }

  guardedTarget(p, token = this.authority(p.list), available = undefined) {
    const go = this.target(p, () => this.permits(token), available);
    return go && token ? () => { if (this.permits(token)) return go(); } : null;
  }

  // A host interruption can retain render caches along with old handlers.
  // Dispatch must not use the per-render/250 ms live.js bridge cache.
  withCurrentFrame(fn) {
    const previous = this.frame;
    this.frame = { agents: new Map(currentAgents().map(a => [a.address, a])), terminals: currentTerminals(), panes: currentPanes() };
    try { return fn(); } finally { this.frame = previous; }
  }

  currentPlace(list, task) { return this.withCurrentFrame(() => this.place(list, task)); }

  revokeMenu() {
    if (this.menuLease && shared(ROW_LEASE)?.nonce === this.menuLease.nonce) setShared(ROW_LEASE, null);
    if (this.menuLease && shared(CLOSE_LEASE)?.nonce === this.menuLease.nonce) setShared(CLOSE_LEASE, null);
    this.menuLease = null;
  }

  revokeInvalidMenu() {
    if (this.menuLease && !this.permits(this.menuLease.token) && shared(ROW_LEASE)?.nonce === this.menuLease.nonce) setShared(ROW_LEASE, null);
  }

  machineList() {
    return this.frame ? (this.frame.machines ??= machines()) : machines();
  }

  // Index candidates by machine-qualified task label once per frame. Still
  // check every candidate with the existing exact owner and foreground rules.
  taskTerminals(list, task, f) {
    if (!f.termsByTask) {
      f.termsByTask = new Map();
      for (const k of f.terminals ??= terminals()) {
        const label = k.labels?.["herdr.task"];
        if (!label) continue;
        const key = terminalTaskKey(machineOf(k.address), label);
        if (!f.termsByTask.has(key)) f.termsByTask.set(key, []);
        f.termsByTask.get(key).push(k);
      }
    }
    return f.termsByTask.size ? f.termsByTask.get(terminalTaskKey(list.machine, `${list.slug}#${task.id}`)) ?? [] : [];
  }

  termAt(address) {
    return this.frame ? (this.frame.termsByAddress ??= new Map((this.frame.terminals ??= terminals()).map(k=>[k.address,k]))).get(address) : terminals().find(k=>k.address===address);
  }

  agentAt(address) {
    return this.frame ? (this.frame.agents ??= new Map(agents().map(a=>[a.address,a]))).get(address) : agents().find(a=>a.address===address);
  }

  rowThreadAvailable() {
    return this.frame ? (this.frame.threadAvailable ??= threads()) : threads();
  }

  // A task's agents now: live terminals labelled with its key, on the folder's machine.
  live(list, task) {
    const m = list.machine ?? null;
    const f = this.frame ?? {};
    const candidates = this.taskTerminals(list, task, f);
    if (!candidates.length) return [];
    const shown = f.agents ??= new Map(agents().map((a) => [a.address, a]));
    return candidates.filter((k) => liveTaskTerminal(k, { machine: m, slug: list.slug, id: task.id }, task) && !helper(k))
      .map((k) => {
        // agents() knows when someone looked at a finished agent (done -> idle), as Herdr shows it.
        const a = shown.get(k.address);
        // No report yet: starting (counts as working).
        const st = a?.status ?? (RANK[k.status] ? k.status : null);
        const tab = k.labels?.["herdr.tab"];
        // Where it shows: its own pane, else the chat pane it's parked behind (mods/chat).
        if (!f.panesByTerminal) {
          f.panesByTerminal = new Map();
          for (const p of f.panes ??= panes()) if (!f.panesByTerminal.has(p.terminal)) f.panesByTerminal.set(p.terminal, p);
        }
        const pane = f.panesByTerminal.get(k.address)?.pane ?? chatPane(k);
        return { address: k.address, status: st, program: a?.program ?? k.program, tab: tab && m ? `${m}/${tab}` : tab, pane,
          role: k.labels?.["herdr.role"] ?? "worker", turn: k.turn, created: k.created_ms,
          // when its status last changed: a quiet agent needs the person only after core/tasks.js GRACE_MS
          ...(typeof k.status_ms === "number" ? { since: k.status_ms } : {}) };
      });
  }

  // A task's status (its section), why it needs the person, and its live agents: core/tasks.js's
  // place(), with what Herdr knows live (its agents now, whether its machine has loaded).
  place(list, task) {
    const st = task.state;
    if (st !== "running" && st !== "ready") return place(list, task);
    const live = this.live(list, task);
    const loaded = this.machineList().find((m) => (m.name ?? null) === (list.machine ?? null))?.layout !== "loading";
    const placed=place(list, task, { live, loaded, helpers: live.length ? this.helpers(list, task, live) : [] });
    if(placed.section!=="needs"||placed.needs!=="asks"||list.machine)return placed;
    const waiting=live.filter(a=>a.status==="blocked"||a.address===task.held_ask);
    const active=this.frame ? this.frame.operatingRequests??=operatingRequests() : operatingRequests();
    return waiting.length&&waiting.every(a=>active.has(a.address)) ?
      {...placed,section:"working",needs:null,why:active.get(waiting[0].address)} : placed;
  }

  // Its worker's own helper agents (SHEP-54: a reviewer it started as its hc child): never among its agents; one at
  // work or asking keeps the task Working (core/tasks.js place()).
  helpers(list, task, live) {
    const m = list.machine ?? null;
    const f = this.frame ?? {};
    const shown = f.agents ??= new Map(agents().map((a) => [a.address, a]));
    const layout = this.machineList().find(x => (x.name ?? null) === m)?.layout;
    const available = m == null || (layout != null && !["loading", "unavailable"].includes(layout));
    return taskHelpers(this.taskTerminals(list, task, f), { machine: m, slug: list.slug, id: task.id }, task, live, { shown, available });
  }

  // Why a queued task waits (core/tasks.js): the tasks it comes after, else the folder is full.
  queueReason(list, task) {
    const f = this.frame ?? {};
    const queues = f.queues ??= new Map();
    if (!queues.has(list)) queues.set(list, {
      running: f.running?.get(list) ?? list.tasks.filter(x => x.state === "running" && this.live(list, x).length).length,
      byId: this.archiveIndex?.lists === this.lists ? this.archiveIndex.records.get(list)?.taskById ?? new Map(list.tasks.map(x => [x.id,x])) : new Map(list.tasks.map(x => [x.id,x])), reasons: new Map(),
    });
    const { running, byId, reasons } = queues.get(list);
    if (!reasons.has(task)) reasons.set(task, queueReason(list, task, running, byId));
    return reasons.get(task);
  }

  // Herdr cuts off a render that takes too long ("interrupted"): one render reads terminals(),
  // agents(), panes() and each space's coordinator tab once (this.frame, live.js), not once per row.
  render(cx) {
    this.frame = {};
    try { return inRender(() => this.draw(cx)); } finally { this.frame = null; ownerAt = null; }
  }

  draw(cx) {
    spaceAt = null; ownerAt = new Map();
    const t = theme();
    // A toast's "needs you" (inbox.js showInbox): Needs you opens.
    const show = shared("tasks.show");
    if (show?.at && show.at !== this.shownAt) {
      this.shownAt = show.at; this.fold("needs", false);
      if (this.filters.length && !this.filters.includes("needs")) this.setFilters(["needs"]);
    }
    // More sends the whole selection (so rapid picks cannot be lost). Legacy scalar requests
    // from navigation explicitly replace the selection, rather than toggling it.
    const fq = shared("tasks.filterreq");
    if (fq?.at && fq.at !== this.filterAt) { this.filterAt = fq.at; this.setFilters(fq.keys ?? fq.key); }
    // Ctrl+K's jump (mods/jump) to a task with no chat to open: the list, searched for it, all statuses.
    const sq = shared("tasks.searchreq");
    if (sq?.at && sq.at !== this.searchAt) { this.searchAt = sq.at; this.setFilters(sq.filter ?? []); this.archivedOpen = false; this.query.set_value(String(sq.q ?? "")); this.jumpQ = String(sq.q ?? ""); }
    // Shepherdr settings' "Status filters" off (shared "tasks.filters" false): no row, all shown (This space too).
    const filters = shared("tasks.filters") !== false;
    // This space: the shown space's only; not for Ctrl+K's jump while its words are still in the search field.
    const here = this.hereScope();
    const statuses = this.refreshStatuses(here);
    const inboxRead=inboxSnapshot(shared);
    if((!here||!here.machine)&&["stale","error","refreshing"].includes(inboxRead.phase))statuses.push({key:"requests",label:"Permission requests",phase:inboxRead.phase,hasGood:inboxRead.rows.length>0,error:inboxRead.phase==="refreshing"?null:"Request inventory unavailable"});
    const verified = statuses.every(s => s.hasGood && !s.error);
    const detail = refreshDetail("task-refresh-detail", statuses, t);
    const registered = new Set(this.machineList().map(m => m.name));
    const visibleLists = this.lists.filter(l => !l.machine || registered.has(l.machine));
    const { input, key, inbox, archivePending, live } = this.planInputs(visibleLists, here, inboxRead, filters, cx);
    const q = input.q, selected = filters ? this.filters : [];
    const complete = this.prepared(this.staticInputs(input), key, cx), pending = !complete;
    // During a rebuild, show To do and Scheduled alongside current live
    // rows from the verified lists until the full static plan is ready.
    const waitingLookup = pending ? this.waitingLookup : null;
    const current = finish(preparePlan({ ...input, partial: true, waitingEntries: pending && !waitingLookup ? this.waitingEntries : null }));
    const by = groupNow(shared);
    const historyScope = JSON.stringify([here?.id, here?.machine, here?.folder, q, by,
      visibleLists.map(l => [l.machine, l.slug, l.folder, this.sources.get(l.machine ?? "")?.lane.scope])]);
    if (this.completedView?.scope !== historyScope) this.completedView = null;
    let plan = combinePlans(complete, current, input.index, { by, grouped: !selected.length && !this.archivedOpen });
    if (!pending && !archivePending) this.completedView = { scope: historyScope, plan };
    else if (this.completedView) {
      if (pending) plan = retainCompleted(current, this.completedView.plan, live, input.revived, {
        waitingLookup, query: q, by: !selected.length && !this.archivedOpen ? by : null,
      });
      else plan.found = this.completedView.plan.found;
    }
    const { tasksOf, restOf, pinned, pinsForYou, groups, workGroups, doneToday, pinNamed, pinLive, archived, found } = plan;
    const fresh = p => live.get(p.task) ?? p;
    const needList = [...inbox.filter(x => ["ask", "blocked", "provider", "check", "waiting", "stopped", "auto"].includes(x.kind))
      .map(x => ({ x, pin: pinNamed.has(inboxKey(x)) || Boolean(x.terminal && pinLive.has(x.terminal)) })), ...plan.extra];
    const renderNeed = n => n.x ? this.needRow(n.x, t) : this.row(fresh(n.p), t);
    const lists = [...visibleLists].sort((a, b) => spaceOf(a).at - spaceOf(b).at);
    this.multi = new Set(this.lists.filter(l => l.tasks.length || l.automations?.length).map(l => l.machine ?? "")).size > 1;
    const autos = lists.flatMap(l => (l.automations ?? []).filter(a => !q || matches(q, a.title, placeName(l), l.name, l.machine))
      .filter(a => !here || inSpace(here, { machine: l.machine ?? null, folder: l.folder, space: a.space })).map(a => [l, a]));
    // The filter row: All, then a chip for each status that holds something now.
    const count = (k) => (k === "needs" ? needList.length : k === "automations" ? autos.length : tasksOf[k].length);
    // A selected category stays selected even with no rows (scope, search or a task's status changed).
    const chips = filterChoices(selected, count);
    // What rows say of where they are: their space, never their machine (SHEP-98: a quiet detail);
    // by space, nothing (the headings say it). For you's space rows sit under their heading (bare).
    this.names = !selected.length && by === "space" ? { machine: false, space: false } : { machine: false, space: true };
    // Shepherdr settings' "Where on task rows" off (shared "tasks.place" false): rows say none.
    if (shared("tasks.place") === false) this.names = { machine: false, space: false };
    // Plan the entire logical list, but construct native elements only for
    // one explicit page. GPUI's lazy row renderers prohibit nested callbacks
    // (Review, right-click, and group controls), so keep eager rows bounded.
    const open = Boolean(q);
    const note = text => div().px(18).py(28).text_center().text_size(TEXT.label).text_color(t.dim).child(text);
    const body = [];
    const span = (length, render) => {
      if (length) body.push({ length, render, names: this.names });
    };
    const single = render => span(1, render);
    const flat = (rows, render) => span(rows.length, (start, end) =>
      v_flex().flex_none().gap(1).children(rows.slice(start, end).map(render)));
    const group = (key, label, rows, renderRow, opts = {}) => {
      const options = { open, ...opts, renderRow };
      const { shown, shut, more } = this.groupWindow(key, rows, options);
      span(1 + (shut ? 0 : shown.length + Number(more)), (start, end) =>
        this.group(key, label, rows, t, { ...options, window: [start, end] }));
    };
    const renderTask = p => this.row(fresh(p), t);
    const renderAuto = ([l, a]) => this.autoRow(l, a, [], t);
    if (this.archivedOpen) {
      this.names = { machine: true, space: true };
      span(Math.max(1, found.length), (start, end) => this.archivedView(found.slice(start, end), q, t, found.length, archivePending || pending));
    } else if (selected.length) {
      for (const k of selected.filter(k => k !== "automations"))
        flat(k === "needs" ? needList : tasksOf[k], k === "needs" ? renderNeed : renderTask);
      if (selected.includes("automations")) {
        if (selected.length === 1) flat(autos, renderAuto);
        else if (autos.length) group("automations", "Automations", autos, renderAuto, { open: true });
      }
      if (!body.length && verified && !pending) {
        const what = selected.length === 1 ? (selected[0] === "needs" ? "tasks that need you" : selected[0] === "automations" ? "automations" : `${filterLabel(selected[0])} tasks`) : "tasks in the selected statuses";
        single(() => note(q ? `No ${what} match “${q}”.` : `No ${what} to show.`));
      }
    } else {
      if (by === "you") {
        const mine = [...needList, ...tasksOf.ready.map(p => ({ p }))];
        if (mine.length) group("you", "For you", mine, renderNeed, { top: true });
        if (pinsForYou.length) group("pinned", "Pinned", pinsForYou, renderTask);
        for (const { list, owner, items:ps, twin } of workGroups) {
          span(1 + ps.length, (start, end) => this.spaceGroup({ ...list, owner },
            ps.slice(Math.max(0, start - 1), end - 1).map(p => this.row(fresh(p), t, true)), t, twin ? machineName(list.machine) : null, ps.length));
        }
        if (tasksOf.deferred.length) group("deferred", "Deferred · still Ready", tasksOf.deferred, renderTask);
        const done = restOf.done;
        if (done.length) {
          if (open || this.shut("done:open")) group("done", STATUS.done, done, renderTask, { done: done.length, onFold: () => this.fold("done:open", false) });
          else single(() => this.doneLine(done, t, doneToday));
        }
      } else {
        if (pinned.length) group("pinned", "Pinned", pinned, renderTask);
        const ownNeeds = needList.filter(n => !n.pin);
        if (ownNeeds.length) group("needs", STATUS.needs, ownNeeds, renderNeed);
        if (by === "status") {
          for (const s of ORDER.slice(1, -1)) {
            const ps = restOf[s];
            if (ps.length) group(s, STATUS[s], ps, renderTask, { done: s === "done" ? ps.length : 0 });
          }
        } else {
          for (const { list, owner, items:ps, twin, done } of groups) {
            group(`folder:${list.machine ?? ""}:${list.folder}:${owner?.id ?? ""}`, owner?.name ?? list.name, ps, renderTask,
              { note: twin ? machineName(list.machine) : null, done });
          }
        }
      }
      if (autos.length) group("automations", "Automations", autos, renderAuto);
      if (!body.length && verified && !q && !pending) single(() => note(here ? `Nothing in ${here.name}.` : this.emptyLine()));
      if (q && found.length) {
        this.names = { machine: true, space: true };
        group("archived", "Archived", found, renderTask);
      }
      if (q && !body.length && verified && !archivePending && !pending) single(() => note(`No tasks match “${q}”.`));
    }
    if (!this.archivedOpen && archived.length && (!q || selected.length)) single(() => this.archivedLink(archived.length, t));
    const page = this.pageBody(body, JSON.stringify([q, selected, by, here?.id, here?.machine, here?.folder, this.archivedOpen]), t, pending);

    return v_flex().id("tasks").size_full().min_h(0).on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } }).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().pl(14).pr(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Tasks"))
        .child(div().flex_1())
        .child(h_flex().id("task-refresh").size(H.sm).flex_none().items_center().justify_center().rounded(RADIUS.control)
          .cursor_pointer().text_color(t.muted).accessibility_label("Refresh tasks").tooltip("Refresh tasks").tab_stop(true)
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(this.refreshClick).on_key_down(this.refreshKey)
          .child(svg("mods/coordinator/rotate-ccw.svg").size(14).flex_none()))
        .child(h_flex().id("task-more").size(H.sm).flex_none().items_center().justify_center().rounded(RADIUS.control).cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          // Its menu (mods/tasks-menu): a 28 heading, then 32 rows (ui.js menuRow).
          .on_click(() => openOverlay({ mod: "tasks-menu", kind: "popup", at: "pointer", width: 200, height: 8 + 28 + 3 * 32, props: { menu: "group", current: by } }))
          .child(svg("mods/tasks/more.svg").size(14).flex_none())))
      .child(this.searchField(t))
      .when(!this.archivedOpen && filters, (el) => el.child(this.filterRow(chips, selected, t, here)))
      .when(Boolean(detail), el => el.child(detail))
      .when(pending, el => el.child(div().px(8).py(2).text_size(TEXT.label).text_color(t.dim).child("Preparing tasks · counts and pages pending")))
      .when(archivePending, el => el.child(div().px(8).py(2).text_size(TEXT.label).text_color(t.dim)
        .child("Searching archived tasks…")))
      .when(Boolean(this.frame.pendingSearch), el => el.child(div().px(8).py(2).text_size(TEXT.label).text_color(t.dim)
        .child("Reading permission details · search results pending")))
      .when(Boolean(page.pager), el => el.child(page.pager))
      // A press in the list gives it the keyboard: F then goes to the search field.
      .child(v_flex().id("task-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(6)
        .track_focus(this.listFocus)
        .when(!!this.listScroll, el => el.track_scroll(this.listScroll))
        .on_mouse_down("left", () => { holdKeys("tasks"); this.listFocus.focus(); })
        .on_key_down((e, cx) => {
          if (e.keystroke === "f" && !this.searching) { cx.stop_propagation(); this.query.focus(); cx.notify(); }
          else if (e.keystroke === "escape" && this.archivedOpen) { cx.stop_propagation(); this.archivedOpen = false; cx.notify(); }
        })
        .children(page.rows));
  }

  staticInputs(input) {
    const { index, visibleLists, revived, here, q, pins, staticNamed, staticUnique, spaces, now, running, history, partial } = input;
    // Only the immutable archived records that have revived are needed
    // for static partitioning. Do not retain a worker projection or card.
    const woke = new Map();
    for (const entries of revived.values()) for (const e of entries) woke.set(e.task, e.p);
    return { index, visibleLists, revived, here, q, pins, named: staticNamed, unique: staticUnique, asking: new Set(),
      spaces, now, running, history, partial, live: woke, liveMatches: new Set(), staticOnly: true };
  }

  // The current frame contains only the live-sensitive entries, not every
  // historical/static task. Retain no live verdict across a render.
  projectLive(visibleLists, index) {
    const visible = new Set(visibleLists), live = new Map(), revived = new Map(), running = new Map(), partialEntries = new Map();
    const dynamicLabels = new Set();
    for (const list of visibleLists) {
      const entries = index?.records.get(list).dynamic ?? this.critical?.get(list) ?? [];
      partialEntries.set(list, [...entries]); running.set(list, 0);
      for (const e of entries) {
        const p = this.place(list, e.task);
        live.set(e.task, p);
        dynamicLabels.add(terminalTaskKey(list.machine, `${list.slug}#${e.task.id}`));
        if (e.task.state === "running" && p.live.length) running.set(list, running.get(list) + 1);
      }
    }
    this.frame.running = running;
    // Archived workers can wake without a snapshot read. Look up only exact
    // terminal labels and recheck the existing live owner/foreground guard.
    const checked = new Set();
    for (const k of this.frame.terminals ??= terminals()) {
      const label = k.labels?.["herdr.task"];
      if (!label) continue;
      const machine = machineOf(k.address), key = terminalTaskKey(machine, label);
      if (checked.has(key) || dynamicLabels.has(key)) continue;
      checked.add(key);
      const cut = label.lastIndexOf("#"), id = Number(label.slice(cut + 1));
      if (cut < 0 || String(id) !== label.slice(cut + 1)) continue;
      const slug = label.slice(0, cut);
      // During initial preparation only, do a direct lookup for this exact
      // label rather than walking the archive. Ordinary live workers above
      // never need this fallback.
      const candidates = index ? (index.bySlug.get(terminalTaskKey(machine, slug)) ?? []).map(ids => ids.get(id))
        : visibleLists.filter(l => (l.machine ?? null) === machine && l.slug === slug).map(list => {
          const at = list.tasks.findIndex(t => t.id === id && t.state === "done" && t.archived);
          return at < 0 ? null : { task: list.tasks[at], index: at, p: place(list, list.tasks[at]) };
        });
      for (const e of candidates) {
        const p = e?.p;
        if (!p || live.has(p.task) || !visible.has(p.list) || this.shelved(p)) continue;
        live.set(p.task, p);
        if (!revived.has(p.list)) revived.set(p.list, []);
        revived.get(p.list).push(e); partialEntries.get(p.list).push(e);
      }
    }
    for (const es of revived.values()) es.sort((a, b) => a.index - b.index);
    for (const es of partialEntries.values()) es.sort((a, b) => a.index - b.index);
    return { visible, live, revived, running, partialEntries };
  }

  // Resolve stale/ambiguous legacy inbox references from numeric IDs, not
  // from a scan of every task. Authority is checked here, not saved in a plan.
  inboxTruth(rawInbox, visibleLists, index, visible, live) {
    const namedRoutes = new Set(rawInbox.filter(x => x.ref && x.folder).map(x => `${x.machine ?? ""}:${x.folder}:${x.ref}`));
    const truth = new Map(), routes = new Map(), staticRoutes = new Set();
    for (const key of namedRoutes) {
      const cut = key.lastIndexOf("-");
      if (cut < 0) continue;
      const id = Number(key.slice(cut + 1));
      const candidates = index ? (index.byPrefix.get(key.slice(0, cut + 1)) ?? []).map(ids => ids.get(id)).filter(Boolean)
        : visibleLists.filter(l => `${l.machine ?? ""}:${l.folder}:${l.prefix}-` === key.slice(0, cut + 1))
          .map(list => ({ list, task: list.tasks.find(t => t.id === id) })).filter(e => e.task);
      for (const e of candidates) {
        const p = live.get(e.task) ?? e.p ?? place(e.list, e.task);
        if (taskRoute(p) !== key || !visible.has(p.list)) continue;
        routes.set(key, (routes.get(key) ?? 0) + 1);
        if (!live.has(p.task) && !(p.task.state === "done" && p.task.archived)) {
          staticRoutes.add(key); staticRoutes.add(exactRoute(p));
        }
        if (this.authority(p.list)) { truth.set(key, p); truth.set(exactRoute(p), p); }
      }
    }
    for (const [key, n] of routes) if (n > 1) truth.delete(key);
    return { truth, staticRoutes, unique: new Set([...routes].filter(([, n]) => n === 1).map(([k]) => k)) };
  }

  // The terminal summary can retain an old blocked permission report after
  // the native agent has observed a later Working state. Resolve only this
  // synthetic display row, never an actual request or unavailable inventory.
  // Missing or ambiguous status timestamps are not evidence of resolution.
  currentInbox(rawInbox, live, inboxRead) {
    if (inboxRead.phase !== "ready" || !rawInbox.some(x => x.kind === "blocked")) return rawInbox;
    const current = inboxSnapshot(shared);
    if (current.phase !== "ready" || current.revision !== inboxRead.revision || current.engine !== inboxRead.engine) return rawInbox;
    const workers = new Set([...live.values()].flatMap(p => p.live.filter(a => a.status === "working").map(a => a.address)));
    const requests = new Set(current.rows.map(r => r.terminal));
    return rawInbox.filter(x => {
      if (x.kind !== "blocked" || x.key !== `blocked:${x.terminal}` || x.folder || x.ref || !workers.has(x.terminal) || requests.has(x.terminal)) return true;
      const term = this.termAt(x.terminal), agent = this.agentAt(x.terminal);
      return !(term?.report?.kind === "permission" && agent?.status === "working" &&
        Number.isFinite(term.status_ms) && term.status_ms > 0 && Number.isFinite(agent.since) && agent.since > term.status_ms);
    });
  }

  // Sparse exact pin lookup. The existing prune callback independently
  // checks the current lane token and revived worker before writing.
  pruneIndexedPins(index, visibleLists, visible, live, revived, pins, cx) {
    if (!index || !pins.size) return;
    const key = JSON.stringify([visibleLists.map(l => [l.machine, l.slug]),
      [...this.sources.values()].map(s => [s.machine, s.lane.epoch, s.lane.authorityRevision, s.lane.phase]),
      [...revived].map(([l, es]) => [l.machine, l.slug, es.map(e => e.task.id)]), this.machineList().map(m => [m.name, m.layout])]);
    if (this.pruneTicket?.index === index && this.pruneTicket.pins === pins && this.pruneTicket.key === key) return;
    this.pruneTicket = { index, pins, key };
    const active = [];
    for (const pin of pins) {
      const cut = pin.lastIndexOf("#"), suffix = /^(\d+)(?:@(.*))?$/.exec(pin.slice(cut + 1));
      if (cut < 0 || !suffix) continue;
      for (const l of index.byFolder.get(pin.slice(0, cut)) ?? []) {
        if (!visible.has(l)) continue;
        const e = index.records.get(l).ids.get(Number(suffix[1]));
        if (e && (!e.task.archived || e.task.state !== "done" || live.has(e.task))) active.push(live.get(e.task) ?? e.p ?? this.place(l, e.task));
      }
    }
    this.prunePins(active, cx);
  }

  planInputs(visibleLists, here, inboxRead, filters, cx) {
    let index = this.archiveIndex?.lists === this.lists ? this.archiveIndex : null;
    // Inert direct fixtures and the initial empty state have no lane merge.
    if (!index && this.indexWanted !== this.lists) index = this.archiveIndex = finish(buildIndex(this.lists));
    const { visible, live, revived, running, partialEntries } = this.projectLive(visibleLists, index);
    const rawInbox = needs(), { truth, staticRoutes, unique } = this.inboxTruth(rawInbox, visibleLists, index, visible, live);
    // Needs/Review authority and search are always current, including while
    // a large static plan is pending. Never save an inbox callback.
    let inbox = holdingItems(this.currentInbox(rawInbox, live, inboxRead), truth);
    const q = this.query.value().trim();
    if (here) inbox = inbox.filter(x => this.needHere(here, x));
    this.readAsks(inbox, cx); this.readPrefixes(inbox, cx); this.readReports(inbox, cx);
    if (q) inbox = inbox.filter(x => this.needFound(x, q));
    const selected = filters ? this.filters : [];
    const searchHistory = q && index && index.archived.length > 200 && (this.archivedOpen || !selected.length);
    const historyMatches = this.searchArchive(searchHistory ? index : null, q, cx);
    const archivePending = Boolean(searchHistory && historyMatches == null);
    const history = searchHistory ? historyMatches ?? false : this.archivedOpen || !selected.length ? null : false;
    const pins = this.pins(), named = new Set(inbox.filter(x => x.ref && x.folder).map(inboxKey)), asking = new Set(inbox.filter(x => x.terminal).map(x => x.terminal));
    for (const k of unique) if (!named.has(k)) unique.delete(k);
    const staticNamed = new Set([...named].filter(k => staticRoutes.has(k))), staticUnique = new Set([...unique].filter(k => staticRoutes.has(k)));
    this.pruneIndexedPins(index, visibleLists, visible, live, revived, pins, cx);
    const owners = spaces().map(s => ({ id: s.id, machine: s.machine ?? null, name: s.name }));
    const now = Date.now(), liveMatches = new Set();
    for (const p of live.values()) if (!q || this.found(p, q)) liveMatches.add(p.task);
    const input = { index, visibleLists, live, revived, here, q, pins, named, asking, unique, spaces: owners,
      now, running, history, partial: !index, partialEntries, liveMatches, staticNamed, staticUnique };
    // Live classification and focus do not invalidate static metadata.
    // Only exact inputs for static suppression, archive revival and search
    // (including scheduled words) do. The current frame handles queue reasons.
    const key = JSON.stringify([visibleLists.map(l => [l.machine, l.slug]), here ? [here.machine ?? null, here.id, here.folder] : null, q,
      [...staticNamed], [...staticUnique], owners, [...revived].map(([l, es]) => [l.machine, l.slug, es.map(e => e.task.id)]),
      new Date(now).toDateString(), q && index ? dueCount(index.scheduled, now) : null]);
    return { input, key, inbox, archivePending, live };
  }

  // Pages include headings and controls as well as rows; the first heading
  // is repeated when a page starts inside a group. Counts are always global.
  // Reset for an intentional view change, clamp on a shrinking refresh.
  pageBody(body, scope, t, pending = false) {
    if (scope !== this.pageScope) {
      this.pageScope = scope; this.pageStart = 0;
      this.listScroll?.scroll_to_item(0);
    }
    const total = body.reduce((n, x) => n + x.length, 0);
    const last = Math.max(0, Math.floor((total - 1) / TASK_PAGE_ITEMS) * TASK_PAGE_ITEMS);
    const start = Math.min(this.pageStart ?? 0, last);
    if (!pending && start !== this.pageStart) { this.pageStart = start; this.listScroll?.scroll_to_item(0); }
    const end = Math.min(start + TASK_PAGE_ITEMS, total);
    const rows = [], names = this.names;
    let at = 0;
    for (const part of body) {
      if (at >= end) break;
      if (at + part.length > start) {
        this.names = part.names;
        rows.push(part.render(Math.max(0, start - at), Math.min(part.length, end - at)));
      }
      at += part.length;
    }
    this.names = names;
    const button = (key, label, name, enabled, to) => h_flex().id(`task-page-${key}`).h(H.sm).px(8).items_center()
      .rounded(RADIUS.control).text_color(enabled ? t.foreground : t.dim)
      .accessibility_label(name + " tasks page")
      .when(enabled, el => {
        const go = (_e, cx) => {
          if (this.closed || this.pageScope !== scope || this.pageStart !== start) return;
          this.pageStart = to; this.listScroll?.scroll_to_item(0); cx.notify();
        };
        return el.cursor_pointer().hover(s => s.bg(t.hover)).tab_stop(true).on_click(go)
          .on_key_down((e, cx) => { if (["enter", "space", " "].includes(e.key)) { cx.stop_propagation(); go(e, cx); } });
      }).child(label);
    const pager = !pending && total > TASK_PAGE_ITEMS ? h_flex().id("task-pager").flex_none().px(6).gap(2).items_center().text_size(TEXT.label)
      .child(button("first", "«", "First", start > 0, 0))
      .child(button("prev", "‹", "Previous", start > 0, Math.max(0, start - TASK_PAGE_ITEMS)))
      .child(div().flex_1().text_center().min_w(0).truncate().text_color(t.dim).child(`Items ${start + 1}–${end} of ${total}`))
      .child(button("next", "›", "Next", end < total, end))
      .child(button("last", "»", "Last", end < total, last)) : null;
    return { rows, pager };
  }

  // The filter row: All statuses (not the header's All, which is folders), a chip for each status that wants a look (Needs you, Working, Ready) as
  // far as the panel's width allows, and the rest (and any that don't fit) behind More, a menu.
  // On narrow panels the scope chip gets its own line. Widths are estimated: about 7px a character at 12px.
  filterRow(chips, selected, t, here) {
    // Reserve space for a check even when a chip is off, so toggling never moves it.
    const est = (text, n, check = false) => 18 + text.length * 7 + (n > 0 ? 5 + String(n).length * 7 : 0) + (check ? 17 : 0);
    const MORE = 88; // enough for "More · 10" and the chevron
    const width = (this.width ?? 360) - 12;
    const fixed = est("All statuses", 0);
    const scope = est("This space", 0);
    // At very narrow widths keep More reachable, rather than clipping it after the scope chip.
    const first = ["needs", "working", "ready"].map((key) => chips.find((c) => c.key === key)).find(Boolean);
    const scopeOwnRow = chips.length > 0 && width < scope + fixed + (first ? est(first.label, first.count, true) : 0) + (chips.length > (first ? 1 : 0) ? MORE : 0);
    const room = width - fixed - (scopeOwnRow ? 0 : scope);
    const { shown, hidden, hiddenSelected } = splitFilterChoices(chips, room, (item) => est(item.label, item.count, true), MORE);
    const row = h_flex().flex_none().gap(2).overflow_hidden()
      .when(!scopeOwnRow, (el) => el.child(this.hereChip(here, t)))
      .child(this.chip("all", "All statuses", 0, selected.length === 0, t))
      .children(shown.map((item) => this.chip(item.key, item.label, item.count, item.on, t)))
      .when(hidden.length > 0, (el) => el.child(this.moreChip(hiddenSelected, hidden, selected, t)));
    return v_flex().id("task-filter").flex_none().px(6).pt(6).gap(2)
      .when(scopeOwnRow, (el) => el.child(h_flex().child(this.hereChip(here, t))))
      .child(row);
  }

  // More always says how many hidden categories are selected; every one has its own check in the menu.
  moreChip(picked, items, selected, t) {
    const open = Boolean(shared("tasks.menuopen"));
    const lit = picked ? t.selected : open ? t.hover : t.background;
    return h_flex().id("chip-more").h(H.sm).pl(8).pr(6).gap(4).flex_none().items_center().rounded(RADIUS.control).cursor_pointer().text_size(TEXT.label)
      .bg(lit).text_color(picked || open ? t.foreground : t.muted)
      .hover((s) => s.bg(picked ? t.selected : t.hover).text_color(t.foreground))
      .on_mouse_down("left", (e) => { this.moreAt = e.bounds; })
      .on_click(() => {
        const b = this.moreAt;
        openOverlay({ mod: "tasks-menu", kind: "popup", width: 200, height: 8 + items.length * 32,
          at: b ? { x: b.x, y: b.y + b.height + 4 } : "pointer", props: { menu: "filter", items, current: selected } });
      })
      .child(picked ? `More · ${picked}` : "More")
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(open ? t.muted : t.dim));
  }

  // A filter chip: each selected status has both a check and the selected background.
  chip(key, label, n, on, t) {
    return h_flex().id(`chip-${key}`).h(H.sm).px(8).gap(5).flex_none().items_center().rounded(RADIUS.control).cursor_pointer().text_size(TEXT.label)
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.pickFilter(key); cx.notify(); })
      .when(on && key !== "all", (el) => el.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none()))
      .child(label)
      .when(n > 0, (el) => el.child(div().text_color(t.dim).child(String(n))));
  }

  // This space: a toggle before the status chips (they toggle statuses; this narrows to the shown space whatever the
  // status). On, it sits on the soft background, as a picked chip.
  hereChip(here, t) {
    const on = this.here;
    return h_flex().id("chip-here").h(H.sm).px(8).gap(5).flex_none().items_center().rounded(RADIUS.control).cursor_pointer().text_size(TEXT.label)
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        this.here = !this.here;
        this.jumpQ = null;
        try { localStorage.setItem("here", this.here ? "1" : "0"); } catch {}
        cx.notify();
      })
      .child("This space");
  }

  // A Needs-you item of the shown space: its task's list or space (core/tasks.js inSpace), else the tab its agent is in
  // (inbox.js tabOf, as the tab bar counts it) is one of the space's.
  needHere(space, x) {
    if (x.folder && inSpace(space, { machine: x.machine ?? null, folder: x.folder, space: x.space })) return true;
    return countInSpace(space,[x])>0;
  }

  pickFilter(key) {
    this.setFilters(toggleFilter(this.filters, key));
  }

  setFilters(value) {
    this.filters = normalizeFilters(value);
    saveFilters("filter", this.filters);
  }

  // A row's second line (row()): Needs you and Merging, why; Working, what its agent says it's
  // doing (or a provider retry's line); Queued, what it waits for; Ready, when it got there (its
  // summary is the Accept card's, never this line's).
  statusLine(p, w = reportOf(p.task, p.section, p.live)) {
    return secondLine(p, w, p.section === "queued" ? this.queueReason(p.list, p.task) : null);
  }

  // Archived (herdr-task's archive_pass), unless its agent works or asks again: someone wrote to
  // it, and it's back (herdr-task's next tick makes that stick).
  shelved(p) {
    if (!p.task.archived || p.task.state !== "done") return false;
    return Boolean(p.task.closure || p.task.planning?.spec_superseded_by)
      || !this.live(p.list, p.task).some((a) => a.status === "working" || a.status === "blocked");
  }

  archiveTicket(index, q) {
    const owners = spaces().map(s => ({ id: s.id, machine: s.machine ?? null, name: s.name }));
    return { index, q, spaces: owners, ownerKey: JSON.stringify(owners) };
  }

  searchArchive(index, q, cx) {
    if (!index) { this.archiveWanted = null; this.archiveResult = null; return null; }
    const next = this.archiveTicket(index, q), previous = this.archiveWanted;
    if (previous?.index !== index || previous.q !== q || previous.ownerKey !== next.ownerKey) {
      this.archiveWanted = next;
      this.archiveResult = null;
    }
    const wanted = this.archiveWanted;
    if (this.archiveResult?.ticket === wanted) return this.archiveResult.rows;
    if (!this.archiveReading) {
      this.archiveReading = true;
      cx.spawn(async cx => {
        try {
          while (!this.closed && this.archiveWanted && this.archiveResult?.ticket !== this.archiveWanted) {
            const ticket = this.archiveWanted, work = archiveMatches(ticket);
            await cx.sleep(0);
            while (!this.closed && this.archiveWanted === ticket) {
              const step = work.next();
              if (step.done) {
                this.archiveResult = { ticket, rows: step.value };
                cx.notify();
                break;
              }
              await cx.sleep(0);
            }
          }
        } finally { this.archiveReading = false; }
      });
    }
    return null;
  }

  // Search words never cross the spaces separating fields. Lowercase
  // only fields that are needed, and reuse exact long strings within this
  // frame (e.g. a shared provider/queue report). Search still sees every
  // character, including the tail that isn't displayed.
  searchMatches(q, fields, status = null) {
    const f = this.frame ?? {};
    return searchFields(f.search ??= searchWords(q), fields, status);
  }

  // A task the search finds: by its id, title, full status line or summary
  // (and its pull request's number), or its space, folder and machine.
  found(p, q) {
    return this.searchMatches(q, [refOf(p.list, p.task), p.task.title, p.task.summary,
      p.task.pr?.number ? `#${p.task.pr.number}` : null,
      placeName(p.list, p.task), p.list.name, machineName(p.list.machine)], () => this.statusLine(p));
  }

  // A raw permission report must be checked for embedded newlines before
  // inferring a tool reason. That necessarily examines the complete body.
  // Do it outside render, one long report per cooperative turn; keep exact
  // message identity and never publish a superseded result.
  readReports(inbox, cx) {
    const wanted = new Map(), cache = this.reportReasons ??= new Map();
    const blocked = new Set(inbox.filter(x => x.kind === "blocked").map(x => x.terminal));
    if (blocked.size) for (const term of this.frame?.terminals ?? terminals()) {
      const r = term.report;
      if (blocked.has(term.address) && r?.kind === "permission" && typeof r.msg === "string" && r.msg.length > LONG_REPORT)
        wanted.set(term.address, r.msg);
    }
    this.reportWanted = wanted;
    for (const [address, v] of cache) if (wanted.get(address) !== v.msg) cache.delete(address);
    if (this.reportReading || ![...wanted.keys()].some(a => !cache.has(a))) return;
    this.reportReading = true;
    cx.spawn(async cx => {
      let changed = false;
      const parsed = new Map();
      try {
        while (!this.closed) {
          const pending = [...this.reportWanted].filter(([address]) => !cache.has(address));
          if (!pending.length) break;
          for (const [address, msg] of pending) {
            await cx.sleep(0);
            if (this.closed) return;
            if (this.reportWanted.get(address) !== msg || cache.has(address)) continue;
            if (!parsed.has(msg)) parsed.set(msg, reportReason(msg));
            cache.set(address, { msg, reason: parsed.get(msg) });
            changed = true;
          }
        }
      } finally {
        this.reportReading = false;
        if (changed && !this.closed) cx.notify();
      }
    });
  }

  needReason(item) {
    return reasonOf(item, null, (msg, address) => {
      if (typeof msg !== "string" || msg.length <= LONG_REPORT) return reportReason(msg);
      const cached = this.reportReasons?.get(address);
      return cached?.msg === msg ? cached.reason : REPORT_PENDING;
    });
  }

  // A Needs-you item the search finds: its task's id and title (or the agent's name) and why, or
  // where it is: its folder or space, and machine.
  needFound(x, q) {
    const ref = x.ref ?? (x.terminal ? this.taskRef(x.terminal) : null);
    const title = x.title ?? (x.terminal ? this.taskTitle(x.terminal) ?? agentName(x.terminal) : null);
    const space = x.terminal ? this.agentAt(x.terminal)?.space_name : null;
    const reason = this.needReason(x);
    if (reason === REPORT_PENDING) {
      if (this.frame) this.frame.pendingSearch = true;
      // Do not silently discard a possible match before its reason is read.
      return true;
    }
    return matches(q, ref, title, reason, x.kind==="ask"&&!x.stale?this.asks.get(requestIdentity(x)):null,
      x.name, space, machineName(x.machine ?? machineOf(x.terminal)));
  }

  // The search field, as Shepherdr's FilterBox: a magnifier, the box, and at its end F (its key)
  // while empty, or an X that clears it.
  searchField(t) {
    const q = this.query.value();
    return div().flex_none().px(6).pt(6)
      .child(h_flex().id("task-search").h(30).pl(9).pr(4).gap(7).items_center().rounded(8).border_1()
        .border_color(this.searching ? t.accent : t.input).bg(t.background)
        .key_context("tasks_search")
        .on_action("tasks_search_clear", (_e, cx) => { cx.stop_propagation(); this.clearSearch(cx); })
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.query).flex_1().min_w(0).text_size(13).text_color(t.foreground))
        .when(Boolean(q), (el) => el.child(h_flex().id("task-search-x").size(H.sm - 2).flex_none().items_center().justify_center().rounded(RADIUS.control)
          .cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.query.set_value(""); cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(13).flex_none())))
        .when(!q && !this.searching, (el) => el.child(searchKey(t))));
  }

  // Esc: clears the field; with nothing in it, the keyboard goes back to the list.
  clearSearch(cx) {
    if (this.query.value()) this.query.set_value("");
    else this.listFocus.focus();
    cx.notify();
  }

  // At the very bottom of the list, once it has archived tasks: "Archived", how many, and a
  // chevron; it opens them (Shepherdr's ArchivedLink). A button that opens a view, not a task.
  archivedLink(n, t) {
    return div().flex_none().pt(6).border_t(1).border_color(t.border)
      .child(h_flex().id("task-archived").h(32).px(8).gap(10).items_center().rounded(RADIUS.card).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.archivedOpen = true; cx.notify(); })
        .child(h_flex().w(14).h(14).flex_none().items_center().justify_center()
          .child(svg("mods/workspace-chrome/archive.svg").size(14).flex_none().text_color(t.dim)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child("Archived"))
        .child(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(String(n)))
        .child(svg("mods/workspace-chrome/chevron-right.svg").size(12).flex_none().text_color(t.dim)));
  }

  // The Archived view: back to the tasks, its heading and count, then the archived tasks, the
  // latest archived first (the search narrows them too).
  archivedView(ps, q, t, total = ps.length, pending = false) {
    const note = (text) => div().px(8).py(8).text_size(TEXT.label).text_color(t.dim).child(text);
    return v_flex().flex_none().gap(1)
      .child(h_flex().h(30).pl(2).pr(8).gap(6).items_center().text_size(TEXT.label)
        .child(h_flex().id("task-archived-back").size(H.sm).flex_none().items_center().justify_center().rounded(RADIUS.control).cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.archivedOpen = false; cx.notify(); })
          .child(svg("mods/workspace-chrome/chevron-left.svg").size(14).flex_none()))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.dim).child("Archived"))
        .child(div().flex_none().text_color(t.dim).child(total ? String(total) : "")))
      .children(ps.map((p) => this.row(p, t)))
      .when(!ps.length && !pending, (el) => el.child(note(q ? `No archived tasks match “${q}”.` : "No archived tasks. Done tasks come here on their own.")))
      .child(note("Archived tasks keep their chat and summary. Search finds them too."));
  }

  // The list's line when it shows nothing at all: how tasks come, unless there are some (all
  // archived, say).
  emptyLine() {
    return this.lists.some((l) => l.tasks.length) ? "Nothing to do." : "No tasks on any machine. Ask an Assistant to plan some.";
  }

  // Folded headings ("<group key>"), remembered.
  shut(key) { return this.shutKeys.has(key); }
  fold(key, shut) {
    if (shut) this.shutKeys.add(key); else this.shutKeys.delete(key);
    try { localStorage.setItem("shut", JSON.stringify([...this.shutKeys])); } catch {}
  }

  // A group: a heading that folds it (a chevron, its label and count; no icon: icons go on rows
  // only), then its rows. Done rows past the newest few wait behind "Show N more".
  // open (searching): every row shows, folded or not, and the heading is just a heading.
  // Task groups pass records + renderRow: never build discarded row descriptions or
  // their event handlers for a folded heading or the cut-off Done rows.
  // note: quiet after the label (by space, the machine when two machines have a space of that
  // name). top: For you's heading, a step above the others (its label brighter and larger: the
  // list's first thing to read). onFold: what a click on the heading does instead of folding it
  // (For you's opened Done goes back to its count).
  groupWindow(key, rows, { done = 0, open = false, onFold = null } = {}) {
    const shut = !open && !onFold && this.shut(key);
    const all = open || this.allDone.has(key);
    const cut = !all && done > DONE_SHOWN ? done - DONE_SHOWN : 0;
    return { shut, all, cut, shown: cut ? rows.slice(0, rows.length - cut) : rows,
      more: cut > 0 || (!open && all && done > DONE_SHOWN) };
  }

  group(key, label, rows, t, { done = 0, open = false, note = null, top = false, count = rows.length, onFold = null, renderRow = null, window = null } = {}) {
    const { shut, all, cut, shown, more } = this.groupWindow(key, rows, { done, open, onFold });
    const visible = window ? shown.slice(Math.max(0, window[0] - 1), Math.max(0, window[1] - 1)) : shown;
    const showMore = more && (!window || window[1] > shown.length + 1);
    return v_flex().flex_none().gap(1)
      // a step of room over each group, so groups read as sections (as the web's)
      .pt(6)
      // As Shepherdr's: the whole heading is the button; the chevron in the rows' icon column
      // (brighter on hover), the label small, its count right by it ("Ready 2"), not across the panel.
      .child(h_flex().id(`head-${key}`).h(28).px(8).gap(12).items_center().rounded(RADIUS.card).text_size(TEXT.label)
        .when(!open, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
          .on_hover((on, cx) => { this.hoverHead = on ? key : this.hoverHead === key ? null : this.hoverHead; cx.notify(); })
          .on_click((_e, cx) => { if (onFold) onFold(); else this.fold(key, !shut); cx.notify(); }))
        .child(h_flex().w(14).h(14).flex_none().items_center().justify_center()
          .child(svg(`mods/workspace-chrome/chevron-${shut ? "right" : "down"}.svg`).size(12).flex_none()
            .text_color(this.hoverHead === key ? t.foreground : t.dim)))
        .child(h_flex().id(`head-${key}-label`).flex_1().min_w(0).gap(6).items_center()
          .child(div().min_w(0).truncate().when(top, (el) => el.text_size(TEXT.body).font_semibold().text_color(t.foreground))
            .when(!top, (el) => el.font_medium().text_color(t.muted)).child(label))
          .when(Boolean(note), (el) => el.child(div().flex_none().text_color(t.dim).child(`· ${note}`)))
          .when(Boolean(count), (el) => el.child(div().flex_none().text_color(t.dim).child(String(count))))))
      .when(!shut, (el) => el.children(renderRow ? visible.map(renderRow) : visible)
        .when(showMore, (el) => el.child(h_flex().id(`more-${key}`).h(28).pl(32).pr(8).items_center().rounded(RADIUS.card).cursor_pointer()
          .text_size(TEXT.label).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            if (all) this.allDone.delete(key); else this.allDone.add(key);
            try { localStorage.setItem("alldone", JSON.stringify([...this.allDone])); } catch {}
            cx.notify();
          })
          .child(all ? "Show less" : `Show ${cut} more`))));
  }

  // For you: a space's name over its other work (Shepherdr's SpaceHeading): its emoji (else #) where
  // the rows' dots are, its name, its machine quieter (note), its count. A click opens the space
  // (its chat); a list no space works in is just its name.
  spaceGroup(list, rows, t, note, count = rows.length) {
    const sp = list.owner !== undefined ? list.owner ?? { name: list.name } : spaceOf(list);
    const icon = shared("spaces-chat")?.icons?.[sp.id] ?? null;
    const key = `space-${list.machine ?? ""}:${list.folder}:${sp.id ?? ""}`;
    return v_flex().flex_none().gap(1).pt(6)
      .child(h_flex().id(`head-${key}`).h(28).px(8).gap(12).items_center().rounded(RADIUS.card).text_size(TEXT.label)
        .when(Boolean(sp.id), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => run("space.select", { id: sp.id })))
        .child(h_flex().w(14).h(14).flex_none().items_center().justify_center()
          .child(div().text_size(icon ? 12 : TEXT.label).text_color(t.dim).child(icon ?? "#")))
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(div().min_w(0).truncate().font_medium().text_color(t.muted).child(sp.name))
          .when(Boolean(note), (el) => el.child(div().flex_none().text_color(t.dim).child(`· ${note}`)))
          .child(div().flex_none().text_color(t.dim).child(String(count)))))
      .children(rows);
  }

  // For you's Done, shut: one quiet line, "3 done today" (or "12 done", some older); a click shows them.
  doneLine(ps, t, all) {
    return h_flex().id("task-done-line").flex_none().mt(6).h(28).px(8).gap(12).items_center().rounded(RADIUS.card).cursor_pointer()
      .text_size(TEXT.label).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.muted))
      .on_click((_e, cx) => { this.fold("done:open", true); cx.notify(); })
      .child(h_flex().w(14).h(14).flex_none().items_center().justify_center()
        .child(svg("mods/workspace-chrome/chevron-right.svg").size(12).flex_none()))
      .child(`${ps.length} done${all ? " today" : ""}`);
  }

  // A row's status mark: Shepherdr's task dot (dot.js); a Working row's pie shows its % done.
  glyph(p, w) {
    return taskDot(p.section, { pct: w?.done });
  }

  // An automation (herdr-task auto), by its name (no id), and on the right when it runs next
  // ("Didn't start" in red). A click opens its last task.
  autoRow(list, a, placed, t, bare = false) {
    const id = Number(String(a.last_task ?? "").slice(String(list.prefix).length + 1));
    const candidate = this.archiveIndex?.lists === this.lists ? this.archiveIndex.records.get(list)?.ids.get(id)?.task : list.tasks.find((x) => `${list.prefix}-${x.id}` === a.last_task);
    const last = candidate && `${list.prefix}-${candidate.id}` === a.last_task ? candidate : null;
    const p = last && (placed.find((q) => q.task === last) ?? this.place(list, last));
    const go = p ? this.guardedTarget(p, this.authority(p.list), this.rowThreadAvailable()) : null;
    const err = a.last_error?.message;
    // Why it won't run as planned goes on the second line, as every reason does; when it runs next stays on the right.
    // One set off by another folder's task events (--from) says by what and where, unless something is wrong.
    const src = a.from?.folder ? { machine: a.from.machine ?? list.machine ?? null, folder: a.from.folder } : null;
    const from = src ? fromLine(a.on, `${machineName(src.machine)} · ${spaceOf(src).name ?? String(src.folder).split("/").filter(Boolean).pop()}`) : null;
    const sub = !this.authority(list) ? "Last verified" : err ? "Didn't start" : a.paused ? "Paused" : from;
    const when = !err && !a.paused && a.next_run ? day(a.next_run) : null;
    // Where it is: its machine (with more than one) and space whatever the grouping, as the Automations group sits
    // under no machine or space heading; none with "Where on task rows" off.
    const where = bare || shared("tasks.place") === false ? null : autoWhere(machineName(list.machine), placeName(list), this.multi);
    return this.line(`auto-${list.machine ?? ""}:${list.folder}#${a.id}${list.folderCollision ? "@" + encodeURIComponent(list.slug) : ""}`, {
      go, glyph: svg("mods/tasks/repeat.svg").size(14).flex_none().text_color(err ? red() : t.dim),
      ref: null, title: a.title, dim: a.paused, sub, meta: when, where,
    }, t);
  }

  // A "Needs you" item: which task (or agent) on its first line, and on the second why, in at
  // most 40 characters (inbox.js reasonOf: a standard reason or its own question, cut to fit).
  needRow(x, t) {
    // Where it is: a task's folder, an agent's space (and its machine, when not this computer).
    const at = this.whereOf(x.machine ?? machineOf(x.terminal), x.name ?? (x.terminal ? this.agentAt(x.terminal)?.space_name : null), true);
    const exact = ["check", "waiting", "stopped"].includes(x.kind) ? this.needTask(x) : null;
    const pin = exact ? this.rowMenuTarget(this.place(exact.list, exact.task), this.authority(exact.list)) : null;
    const v = (glyph, title, go, ref = x.ref, sub = this.needReason(x)) => this.line(`need-${x.key}`, { glyph, ref, title, go, where: at, sub, pin }, t);
    // An agent's item: its task's title when it works on one, else its name.
    const who = (address) => this.taskTitle(address) ?? agentName(address);
    switch (x.kind) {
      case "ask": {
        const go=()=>{
          const state=inboxSnapshot(shared),row=state.rows.find(a=>a.id===x.id&&a.requestHash===x.requestHash);
          if(state.phase==="ready"&&state.revision===x.inboxRevision&&row&&requestIdentity(row)===requestIdentity(x)&&!row.unverified&&!row.hidden&&ownerMatches(x,terminals().find(t=>t.address===x.terminal)))this.toWorker(x.terminal,x);
        };
        return v(needDot(),who(x.terminal),x.stale?null:go,this.taskRef(x.terminal),x.stale?reasonOf(x):this.asks.get(requestIdentity(x))??reasonOf(x));
      }
      case "blocked": return v(needDot(), who(x.terminal), () => this.toWorker(x.terminal), this.taskRef(x.terminal));
      case "provider": return v(needDot(), who(x.terminal), () => this.toWorker(x.terminal), this.taskRef(x.terminal));
      // A task's own item: the task opens, as its row anywhere does.
      case "check": return v(needDot(), x.title ?? x.ref, () => this.openNeed(x));
      case "waiting":
      case "stopped": return v(needDot(), x.title ?? x.ref, () => this.openNeed(x));
      // An automation goes by its name, with no id.
      case "auto": return v(svg("mods/tasks/repeat.svg").size(14).flex_none().text_color(red()),
        x.title ?? x.ref, () => {
        if (shared("tasks.filters") !== false && this.filters.length && !this.filters.includes("automations")) this.setFilters(["automations"]);
        this.fold("automations", false);
      }, null, x.error?.kind === "fire" ? "Didn't run" : "Didn't start its task");
    }
    return null;
  }

  // A task's Needs-you item (check, waiting, stopped): the task itself opens, as its row in any
  // group would; its list not read yet, its live agent's chat.
  needTask(x) {
    // The current index supplies the exact record for rendered inbox rows.
    // Until it catches up, their original click can still open the live agent.
    const index = this.archiveIndex;
    if (index?.lists !== this.lists) return null;
    const candidates = index.byFolder.get(`${x.machine ?? ""}:${x.folder}`) ?? [];
    if (candidates.length !== 1) return null;
    const list = candidates[0];
    const id = Number(x.ref?.split("-").at(-1));
    const entry = index.records.get(list)?.ids.get(id);
    return entry && refOf(list, entry.task) === x.ref && (!x.taskKey || x.taskKey === `${list.slug}#${id}`) ? entry : null;
  }

  openNeed(x) {
    let exact = this.needTask(x);
    if (!exact && this.archiveIndex?.lists !== this.lists) {
      const matches = this.lists.filter(l => (l.machine ?? null) === (x.machine ?? null) && l.folder === x.folder)
        .flatMap(list => list.tasks.filter(task => refOf(list, task) === x.ref && (!x.taskKey || x.taskKey === `${list.slug}#${task.id}`)).map(task => ({ list, task })));
      if (matches.length === 1) exact = matches[0];
    }
    const go = exact ? this.guardedTarget(this.place(exact.list, exact.task)) : null;
    if (go) go();
    else if (x.live?.[0]) this.toWorker(x.live[0], x);
  }

  // To an agent: a task's worker (a reviewer too) opens inside this panel (drill in); any other
  // agent (an Assistant asking) goes to its chat (inbox.js).
  toWorker(address, x = null) {
    const k = terminals().find((y) => y.address === address);
    const m = machineOf(address);
    if (x?.taskKey && k?.labels?.["herdr.task"] !== x.taskKey) return;
    if (threads() && k?.labels?.["herdr.task"]) {
      const [slug, id] = k.labels["herdr.task"].split("#");
      const list = this.listOf(slug, m);
      const task = list?.tasks.find((y) => String(y.id) === id);
      return openThread({ terminal: address, task: x?.ref ?? this.taskRef(address, k), title: x?.title ?? task?.title ?? "",
        key: list ? { machine: m, folder: list.folder, slug, id: Number(id) } : null, space: task?.space, feature: task?.feature, featureOwner:task?.featureOwner, folderCollision: !!list?.folderCollision });
    }
    toAgent(address);
  }

  // The task an agent works on (its herdr.task label), as its id, when its list is loaded.
  taskRef(address, term = this.termAt(address)) {
    const key = term?.labels?.["herdr.task"];
    const [slug, id] = String(key ?? "").split("#");
    const list = key && this.listOf(slug, machineOf(address));
    if (list) return refOf(list, { id });
    // Another folder's task: its list's prefix (readPrefixes).
    const pre = key && id ? this.prefixes.get(`${machineOf(address) ?? ""} ${slug}`) : null;
    return pre ? `${pre}-${id}` : null;
  }

  // The prefix of each list an agent's task (its herdr.task label) is in, when that list isn't
  // loaded here (another folder's, without All): read once from its file, so its row has its id.
  readPrefixes(list, cx) {
    if (!list.length) return;
    const byAddress = new Map(terminals().map(k => [k.address, k]));
    const loaded = new Set(this.lists.map(l => terminalTaskKey(l.machine, l.slug)));
    for (const it of list) {
      const key = it.terminal && byAddress.get(it.terminal)?.labels?.["herdr.task"];
      const slug = String(key ?? "").split("#")[0];
      const m = machineOf(it.terminal), at = `${m ?? ""} ${slug}`;
      if (!slug || this.prefixes.has(at) || loaded.has(terminalTaskKey(m, slug))) continue;
      this.prefixes.set(at, null);
      cx.spawn(async (cx) => {
        const d = await readTaskList(m, slug).catch(() => null);
        if (d?.folder) { this.prefixes.set(at, d.prefix || autoPrefix(d.folder)); cx.notify(); }
      });
    }
  }

  // A machine's list, by its slug (the herdr.task label's first part).
  listOf(slug, machine) {
    return (this.archiveIndex?.lists === this.lists ? this.archiveIndex.byMachineSlug.get(terminalTaskKey(machine,slug)) : this.lists.find((l) => l.slug === slug && (l.machine ?? null) === (machine ?? null))) ?? null;
  }

  // What a row says of where it is, on its right, as far as its group doesn't say it already
  // (this.names, set by render()): its machine (not this computer) and its space or folder.
  // need: a Needs you row: its space, whatever the grouping. Never the machine (SHEP-98).
  whereOf(machine, name, need = false) {
    const n = need ? { machine: false, space: shared("tasks.place") !== false } : this.names ?? { machine: false, space: true };
    return [n.machine ? machine : null, n.space ? name : null].filter(Boolean).join(" · ") || null;
  }

  // The title of the task an agent works on (its herdr.task label), when its list is loaded.
  taskTitle(address) {
    const key = this.termAt(address)?.labels?.["herdr.task"];
    const [slug, id] = String(key ?? "").split("#");
    const list=key&&this.listOf(slug,machineOf(address));
    const task=list&&(this.archiveIndex?.lists===this.lists?this.archiveIndex.records.get(list)?.ids.get(Number(id))?.task:list.tasks.find(x=>String(x.id)===id));
    return task&&String(task.id)===id?task.title||null:null;
  }

  // Cache the display reason only for the exact verified row. Do not put
  // a command/question's private text into persisted shared Inbox metadata.
  readAsks(list,cx) {
    const keys=new Set(list.filter(x=>x.kind==="ask").map(requestIdentity));
    for(const key of this.asks.keys())if(!keys.has(key))this.asks.delete(key);
    for(const it of list){
      if(it.kind!=="ask"||it.stale)continue;
      const key=requestIdentity(it);
      if(this.asks.has(key)||this.reading.has(key))continue;
      this.reading.add(key);
      cx.spawn(async cx=>{
        let req;try{req=JSON.parse(await readTextFile(`${ASKS()}/req/${it.id}.json`));}catch{}
        this.reading.delete(key);
        const snap=inboxSnapshot(shared);
        if(this.closed||!req||requestHash(req)!==it.requestHash||snap.phase!=="ready"||
          !snap.rows.some(r=>requestIdentity(r)===key&&!r.hidden&&!r.unverified)||
          !ownerMatches(it,terminals().find(t=>t.address===it.terminal)))return;
        this.asks.set(key,reqReason(req));cx.notify();
      });
    }
  }

  // Where a click on a task goes: always into it, inside this panel (drill in; never a tab, a
  // peek or the Assistant's box). Its worker while one runs (the one asking first; a reviewer
  // alone too); else its last agent's conversation, read from that agent's own log, with Resume
  // (mods/chat); a task that never started says why it waits. Nowhere in a layout without the view.
  target(p, current = () => true, available = threads()) {
    if (!available) return null;
    const { list, task } = p;
    const m = list.machine ?? null;
    const key = { machine: m, folder: list.folder, slug: list.slug, id: task.id };
    const open = (terminal, more = {}) => () => openThread({ terminal, task: refOf(list, task), title: task.title, key, space: task.space, feature: task.feature, featureOwner:task.featureOwner, folderCollision: !!list.folderCollision, ...more }, worker && terminal === worker.address ? { list, task, current } : null);
    const worker = p.live.find((x) => x.role !== "reviewer" && x.status === "blocked") ?? p.live.find((x) => x.role !== "reviewer") ?? p.live[0];
    if (worker) return open(worker.address);
    const last = task.agents?.[task.agents.length - 1];
    if (last?.address) return open(m ? `${m}/${last.address}` : last.address, { log: last.log ? { path: last.log, kind: last.agent ?? null } : null });
    return open(null, { note: p.section === "queued" ? capital(this.queueReason(list, task)) : "This task hasn't started." });
  }

  // bare: under For you's space heading, which says where it is.
  row(p, t, bare = false) {
    const { list, task, live, section } = p;
    const shown = this.frame ? (this.frame.agents ??= new Map(agents().map((a) => [a.address, a]))) : new Map(agents().map((a) => [a.address, a]));
    const focused = live.some((a) => shown.get(a.address)?.focused);
    // The second line, as Shepherdr's: Working, what its agent says it's doing (herdr-task status),
    // its time left short under the glyph, or a provider retry's line while Herdr waits; Needs you,
    // why; Queued, what it waits for ("after HERD-3"); Merging, why it waits. The id leads it.
    const w = reportOf(task, section, live);
    const sub = this.statusLine(p, w);
    // Scheduled (SHEP-38): its time until it starts under its calendar ("6h"), where a working row's time left goes, in grey.
    const left = leftOf(p, w);
    const source = this.sources?.get(list.machine ?? "");
    const samples = source?.cached?.ok && source.cached.contentKey === source.lane.good?.contentKey && source.lane.good.data.includes(list) ? source.cached.usage : list.usage;
    const usage = usageLabel(usageOf(samples?.[`${list.slug}#${task.id}`], section, live));
    // Pin / Unpin in its right-click menu (not an archived task's: archived ones drop out of Pinned).
    const key = taskKey(list, task);
    const token = this.authority(list);
    const document = publishedDocument(task);
    const hasAction = document || !task.planning?.spec_superseded_by
      && (planningRow(task) || ["ready", "deferred"].includes(section));
    const go = document && !list.folderCollision ? () => this.openDocument(p, document) : this.guardedTarget(p, token, this.rowThreadAvailable());
    return this.line(`task-${key}`, {
      go, glyph: this.glyph(p, w), ref: refOf(list, task), title: task.title,
      sub: list.folderCollision ? ["Multiple lists for this folder", sub].filter(Boolean).join(" · ") : sub, usage, left, leftColor: section === "scheduled" ? t.dim : null,
      dim: section === "done", selected: focused, where: bare ? null : this.whereOf(list.machine, placeName(list, task)),
      action: hasAction ? this.acceptButton(p, t, token) : null,
      pin: this.rowMenuTarget(p, token, sub),
    }, t);
  }

  openDocument({ list, task }, document) {
    if (this.closed || !this.lists.some(l => l.machine === list.machine && l.slug === list.slug && l.folder === list.folder && !l.folderCollision)) return;
    openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 700, height: 670,
      props: { ref: refOf(list, task), folder: list.folder, machine: list.machine ?? null, title: task.title,
        featureOwner: task.featureOwner, key: `${list.slug}#${task.id}`, feature: task.feature, space: task.space,
        created: task.created, planning: document, readDocument: true } });
  }

  // The person's pinned tasks (shared "tasks.pinned": task keys), once a render.
  pins() {
    if (!this.frame) return new Set(pinnedKeys());
    if (this.frame.pins) return this.frame.pins;
    const keys = pinnedKeys(), previous = this.pinInventory;
    // shared() returns fresh arrays. Keep an exact copy of the original
    // order/value (including duplicates) rather than hash, stringify or
    // rebuild a large membership set on every hover/progress redraw.
    if (!previous || keys.length !== previous.keys.length || !keys.every((key, i) => key === previous.keys[i])) {
      this.pinInventory = { keys: keys.slice(), set: new Set(keys) };
    }
    return this.frame.pins = this.pinInventory.set;
  }

  // A pinned task that's archived or deleted drops out, once its list is read (a list not read yet,
  // on a machine out of reach or caught mid-write, keeps its pins).
  prunePins(placed, cx) {
    const pins = pinnedKeys();
    if (!pins.length) return;
    const have = new Set(placed.flatMap(p => [taskKey(p.list, p.task), exactTaskKey(p.list, p.task)]));
    const read = new Map();
    for (const list of this.lists) {
      const folder = `${list.machine ?? ""}:${list.folder}`;
      const rows = read.get(folder) ?? [];
      rows.push({ list, token: this.authority(list) }); read.set(folder, rows);
    }
    const gone = [];
    for (const key of pins) {
      if (have.has(key)) continue;
      const cut = key.lastIndexOf("#"), suffix = /^(\d+)(?:@(.*))?$/.exec(key.slice(cut + 1));
      if (!suffix || cut < 0) continue;
      const candidates = read.get(key.slice(0, cut)) ?? [];
      const matches = suffix[2] == null ? candidates : candidates.filter(x => encodeURIComponent(x.list.slug) === suffix[2]);
      // Do not prune an unqualified pin against an arbitrary alias.
      if (matches.length === 1 && matches[0].token) gone.push({ key, id: Number(suffix[1]), ...matches[0] });
    }
    if (gone.length) cx.timer.after(0, () => {
      // A newer snapshot (including equal recovery) can invalidate this
      // deferred UI-state write. Never prune using unverified rows.
      const prune = new Set(gone.filter(({ list, token, id }) => {
        if (!this.permits(token)) return false;
        const task = list.tasks.find(t => t.id === id);
        return !task || this.withCurrentFrame(() => this.shelved(this.place(list, task)));
      }).map(x => x.key));
      if (prune.size) setShared(PINS, pinnedKeys().filter(k => !prune.has(k)));
    });
  }

  // The row's right-click menu (mods/tasks-menu): Pin / Unpin, at the pointer. Rows show no pin of
  // their own: a pinned task sits in the Pinned group.
  // A task not started yet also starts later (SHEP-38): a few times, and a scheduled one Start now and Unschedule
  // (core/menus.js taskMenu; the web's Other time… types any time, here the Assistant does).
  rowMenu(pin) {
    if (this.closed || (pin.machine && !machines().some(m => m.name === pin.machine))) return;
    const actual = this.listOf(pin.p.list.slug, pin.machine);
    const originalTarget = actual && actual.folder === pin.folder && actual.tasks.some(t => t.id === pin.p.task.id)
      && (this.permits(pin.token) || actual === pin.p.list);
    this.revokeMenu();
    // A popup from another Tasks view also replaces the previous menu.
    setShared(ROW_LEASE, null);
    setShared(CLOSE_LEASE, null);
    const guard = this.rowGuard(pin.p, pin.token, "close");
    const legacyAction = localLegacyTask(pin.p.task, pin.p.list) ? "close" : null;
    const stamp = pin.scope && closeActionStamp(pin.p.list, pin.p.task, legacyAction);
    const closeGuard = stamp ? { machine: pin.machine, scope: pin.scope, slug: pin.p.list.slug, folder: pin.folder,
      id: pin.p.task.id, stamp, legacyAction } : null;
    const status = guard && !guard.legacyAction && ["todo", "queued", "scheduled"].includes(pin.status) ? pin.status : null;
    const on = pinnedKeys().includes(pin.key);
    let lease = null;
    if (guard || closeGuard) {
      lease = { nonce: `${Date.now()}:${Math.random()}`, expiresAt: Date.now() + 120000 };
      this.menuLease = { nonce: lease.nonce, token: pin.token };
      if (guard) setShared(ROW_LEASE, lease);
      if (closeGuard) setShared(CLOSE_LEASE, lease);
    }
    const closable = true;
    const pinnable = pin.pinnable && !!originalTarget;
    const items = taskMenu({ pinned: on, status, closable, pinnable }).filter((x) => !x.typed);
    if (!items.length) return;
    // As tasks-menu draws it: a section per line or heading, 4 apart; a heading 28, a row 32.
    let height = 8, first = true;
    for (const x of items) {
      if ((x.sep || x.heading) && !first) height += 4;
      height += x.sep ? 0 : x.heading ? 28 : 32;
      first = false;
    }
    openOverlay({ mod: "tasks-menu", kind: "popup", at: "pointer", width: 220, height, props: { menu: "row", key: pin.key, on, status, closable, pinnable, machine: pin.machine, folder: pin.folder, ref: pin.ref, featureOwner:pin.featureOwner,
        taskKey:pin.taskKey, sub: pin.sub, guard, closeGuard, lease } });
  }

  rowMenuTarget(p, token, sub) {
    const { list, task, section } = p;
    const pinnable = !this.shelved(p);
    const lane = this.sources.get(list.machine ?? "")?.lane;
    const scope = lane?.good?.data.includes(list) ? lane.scope : null;
    return { key: taskPinKey(list, task, this.pins()), pinnable, status: section, token, scope, p,
      machine: list.machine ?? null, folder: list.folder, ref: refOf(list, task), featureOwner: task.featureOwner,
      taskKey: `${list.slug}#${task.id}`, sub: section === "scheduled" ? sub : null };
  }

  // Ready = "looks done, your call": Review (opens the Accept card) is the person's one action here, at the row's end. It merges first when there is something to merge (herdr-task accept follows the merge
  // settings), else it's done. "Accepting…" while the Accept card's accept runs (shared
  // "tasks.accepting", accepting()).
  acceptButton(p, t, token) {
    const key = `${p.list.machine ?? ""}:${p.list.folder}:${refOf(p.list, p.task)}`;
    const busy = accepting(key), verified = !!token && taskActionEligible(p.task, p.list, "review"), enabled = verified && !busy;
    const document = planningRow(p.task);
    const documentAction = planningActionLabel(document, ["ready", "deferred"].includes(p.section));
    const plan = publishedDocument(p.task);
    const viewPlan = plan && !p.list.folderCollision && (!verified || plan.phase !== "submitted");
    if (!verified && !viewPlan) return null;
    // Soft, as the chat header's Review: there is one per Ready row, so never the solid look.
    return h_flex().id(`accept-${key}${p.list.folderCollision ? "@" + encodeURIComponent(p.list.slug) : ""}`).h(24).px(10).flex_none().items_center().rounded(12).whitespace_nowrap()
      .text_size(TEXT.label).font_medium().text_color(t.foreground).bg(t.hover)
      .when(!enabled && !viewPlan, (el) => el.opacity(0.6))
      .when(enabled || Boolean(viewPlan), (el) => el.cursor_pointer().hover((s) => s.bg(t.selected))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (viewPlan) return this.openDocument(p, plan);
          const guard = this.rowGuard(p, token);
          if (documentAction) void this.openPlanning(token, guard);
          else void this.accept(p, token, guard);
        }))
      .child(viewPlan ? planningActionLabel(plan, false) : busy ? "Accepting…" : documentAction ?? "Review");
  }

  async openPlanning(token, guard) {
    if (!guard || !this.permits(token)) return;
    const request = ++this.reviewSequence;
    const current = () => this.permits(token) && this.reviewSequence === request;
    try {
      const verified = await verifyTaskAction(guard, current);
      if (!current()) return;
      if (!verified || !planningRow(verified.task)) throw new Error("The task changed. Refresh tasks and try again.");
      const { list, task } = verified;
      const exact = publishedDocument(task);
      if (exact?.kind === "plan" && exact.phase === "submitted") return this.openDocument({ list, task }, exact);
      openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 700, height: 670,
        props: { ref: refOf(list, task), folder: list.folder, machine: list.machine ?? null, title: task.title,
          featureOwner: task.featureOwner, key: `${list.slug}#${task.id}`, feature: task.feature, space: task.space, created: task.created,
          planning: planningRow(task) } });
    } catch (error) {
      if (current()) notify({ title: "Document unavailable", body: String(error?.message ?? error), level: "error" });
    }
  }

  // Accept shows what you approve first: the Accept card (mods/accept-card) runs herdr-task
  // accept from its own Accept; the list reads the change as it reads any.
  async accept(p, token, guard) {
    const refuse = () => notify({ title: "Review unavailable", body: "The task changed or could not be verified. Refresh tasks and try again.", level: "error" });
    if (!guard || !this.permits(token)) { if (!this.closed) refuse(); return; }
    const request = ++this.reviewSequence;
    const current = () => this.permits(token) && this.reviewSequence === request;
    try {
      const verified = await verifyTaskAction(guard, current);
      if (!verified || !current() || !["ready", "deferred"].includes(this.currentPlace(verified.list, verified.task).section)) {
        if (!this.closed && this.reviewSequence === request) refuse();
        return;
      }
      const { list, task } = verified;
      const key = `${list.machine ?? ""}:${list.folder}:${refOf(list, task)}`;
      if (accepting(key)) return;
      if (localLegacyTask(task, list)) {
        openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 640, height: 640,
          props: { ref: refOf(list, task), folder: list.folder, machine: null, title: task.title,
            key: `${list.slug}#${task.id}`, created: task.created, feature: task.feature, space: task.space } });
        return;
      }
      return await openWorkerView({ key: { machine: list.machine ?? null, folder: list.folder, slug: list.slug, id: task.id }, task: refOf(list, task), space: task.space, feature: task.feature, featureOwner:task.featureOwner },
        { review: async view => {
          const opening = shared("tasks.thread.opening");
          const sameOpening = () => current() && shared("tasks.thread.opening") === opening;
          try {
            const fresh = await verifyTaskAction(guard, sameOpening);
            if (!sameOpening()) return;
            if (!fresh || !["ready", "deferred"].includes(this.currentPlace(fresh.list, fresh.task).section)) { refuse(); return; }
            if (accepting(key)) return;
            // The Accept card itself obtains fresh evidence; its existing
            // decision token remains the authority for the eventual Accept.
            openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 640, height: 640,
              props: { ref: view.task, folder: view.key.folder, machine: view.key.machine, title: view.title, featureOwner:view.featureOwner, key:`${view.key.slug}#${view.key.id}`, feature:view.feature,space:view.space } });
          } catch { if (sameOpening()) refuse(); }
        } });
    } catch { if (!this.closed && this.reviewSequence === request) refuse(); }
  }

  // One row (as Shepherdr's web Tasks list), three parts with one job each:
  // - the glyph, level with the title, and under it, level with the second line, the time left
  //   ("2h", "<1m": short, in the working color, centred on the glyph; wider than it, it overflows
  //   evenly, so the column and the titles never move);
  // - the text: the title owns the first line, cut only at its own end; under it one quiet line read
  //   left to right, never pushed apart: the task's id (dim, monospace), what it says now (why it
  //   needs you or what its agent does: at most 40 characters, cut at a word), then where it is after
  //   a dot (it gives way first);
  // - the end, centred on the row: the one thing to act on or watch: Review or an automation's next
  //   run (`meta`).
  // A row with nothing under its title is one line. Nothing shows on hover: no tooltips (SHEP-25).
  // `pin`: { key, on }: Pin / Unpin in the row's right-click menu.
  line(id, { go, glyph, ref, title, sub, usage, left, leftColor, dim, selected, meta, metaColor, where, action, pin }, t) {
    // Every second line is at most 40 characters (herdr-task cuts an agent's own; this catches the
    // derived ones: a long queue, a check's message).
    // Capitalizing the original label would copy a potentially huge tail.
    // Test the same two raw units, then capitalize only the fitted prefix.
    let shown = sub ? fit(sub) : null;
    if (shown && /^[a-z](?![A-Z])/.test(String(sub).slice(0, 2))) shown = shown[0].toUpperCase() + shown.slice(1);
    const two = Boolean(ref) || Boolean(shown) || Boolean(where);
    const end = action ?? (meta ? div().flex_none().whitespace_nowrap().text_size(TEXT.label).text_color(metaColor ?? t.dim).child(meta) : null);
    const menu = (_e, cx) => { cx.stop_propagation(); this.rowMenu(pin); };
    const row = h_flex().id(id).relative().flex_none().px(8).gap(12).items_center().rounded(RADIUS.card)
      .when(Boolean(selected), (el) => el.bg(t.selected))
      .when(Boolean(pin), (el) => el.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.rowMenu(pin); }))
      .when(Boolean(go), (el) => el.cursor_pointer().hover((s) => s.bg(selected ? t.selected : t.hover)).on_click((_e, cx) => { go(); cx.notify(); }));
    const mark = h_flex().w(14).h(20).flex_none().items_center().justify_center().child(glyph);
    const head = div().id(`${id}-title`).min_w(0).truncate().text_color(dim ? t.muted : t.foreground).child(title);
    if (!two) return row.h(32).child(mark).child(head.flex_1()).when(Boolean(end), (el) => el.child(end));
    // The words keep their room: where it is takes only what is left after them, and gives way first.
    const second = h_flex().h(16).min_w(0).gap(6).items_center().text_size(TEXT.label)
      .when(Boolean(ref), (el) => el.child(div().flex_none().font_family(ID_FONT).text_size(ID_SIZE).text_color(t.dim).child(ref)))
      .when(Boolean(shown), (el) => el.child(div().id(`${id}-sub`).flex_shrink_1().min_w(0).truncate().text_color(t.muted).child(shown)))
      .when(Boolean(where), (el) => el.child(div().flex_shrink(1000).min_w(0).truncate().text_color(t.dim)
        .child(ref || shown ? `· ${where}` : where)));
    // The time left as tall as the second line (16), 2 under the glyph as the line is under the title.
    return row.py(8)
      .child(v_flex().w(14).flex_none().self_start().gap(2).child(mark)
        .when(Boolean(left), (el) => el.child(h_flex().w(14).h(16).items_center().justify_center().whitespace_nowrap()
          .font_family(ID_FONT).text_size(ID_SIZE).font_semibold().text_color(leftColor ?? amber()).child(left))))
      .child(v_flex().flex_1().min_w(0).gap(2).child(h_flex().h(20).min_w(0).items_center().child(head.flex_1())).child(second)
        .when(Boolean(usage), (el) => el.child(div().id(`${id}-usage`).h(16).min_w(0).truncate().text_size(TEXT.label).text_color(t.dim).child(usage))))
      .when(Boolean(end), (el) => el.child(end))
      .when(Boolean(pin), (el) => el.child(div().id(`${id}-menu`).size(H.sm).flex_none().flex().items_center().justify_center()
        .rounded(RADIUS.control).text_color(t.muted).accessibility_label(`Actions for ${ref}`).tab_stop(true)
        .cursor_pointer().hover(s => s.bg(t.selected)).on_click(menu)
        .on_key_down((e, cx) => { if (["enter", "space", " "].includes(e.key)) menu(e, cx); })
        .child(svg("mods/tasks/more.svg").size(14))));
  }

}

const searchKey = (t) => h_flex().h(18).px(5).mr(3).flex_none().items_center().rounded(4).border_1().border_color(t.border)
  .font_family(ID_FONT).text_size(TEXT.id).text_color(t.dim).child("F");

// Esc in a search field (key context `context`) clears it: the "<context>_clear" action.
const boundSearch = new Set();
function bindSearchKeys(cx, context) {
  if (boundSearch.has(context)) return;
  boundSearch.add(context);
  try { cx.bind_keys([{ keystroke: "escape", action: `${context}_clear`, context: `${context} > Input` }]); } catch {}
}

// An agent's name: the one it was given (hc --name), else its program's.
function agentName(address) {
  const k = terminals().find((x) => x.address === address);
  return k?.name || k?.program?.name || address;
}

// Task threads: a click drills into the task inside this panel (the layout's "tasks" stack: this
// list is "tasks-list", the task "tasks-thread", mods/chat/panel.js), never a side chat. Only
// where the shown layout has that view. Shared "tasks.thread" = { terminal (its agent, live or its
// last one; null: never started), task (its id), title, key ({ machine, folder, slug, id }), log
// ({ path, kind }: an ended agent's own log), note (why one never started waits), at }.
const hasNode = (n, id) => Boolean(n && typeof n === "object") && (n.id === id || (n.children ?? []).some((c) => hasNode(c, id)));
const threads = () => hasNode(layout(), "tasks-thread");
function openThread(want, fallback = null) {
  return openWorkerView(want, { fallback });
}

// The Accept card's accept under way (shared "tasks.accepting" = { "<machine>:<folder>:<ref>": at },
// mods/accept-card): its row says "Accepting…". One older than 10 minutes was left by a quit.
function accepting(key) {
  const at = shared("tasks.accepting")?.[key];
  return typeof at === "number" && Date.now() - at < 600000;
}

// Needs you's mark, whatever is needed: Shepherdr's red dot. What is needed shows in the row's words only.
const needDot = () => taskDot("needs");

// What a task's agent last said (core/tasks.js reportOf), with the progress its own terminal reports.
export function reportOf(task, section, live = []) {
  return report(task, section, ownProgress(live.map((a) => a.address)));
}
