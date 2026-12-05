// One task drill-in owns one terminal block. Resolve the task from the source
// list before selecting its recorded space; never let the current tab decide.
import { shared, setShared, run, layout, spaces, terminals, exec, hc, home, notify } from 'herdr';
import { spaces as renderSpaces } from './live.js';
import { readTaskList, TaskListReadError, taskListsForFolder } from './task-list-read.js';
import { remoteConnection } from "./core/remote-session.js";
import { taskOwner, liveTaskTerminal, addressMachine, qualifyAddress, autoPrefix, sameFeatureBinding, bareSpace } from './core/task-owner.js';

import { VIEWS, spaceKey, stored, threadIdentity, activeTaskThread, updateTaskThread } from './task-thread-state.js';

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const hit = find(child, id); if (hit) return hit; }
  return null;
}
const refOf = (list, task) => `${list.prefix || autoPrefix(list.folder)}-${task.id}`;
export async function checkedTaskCore(machine, binding) {
  if (!binding) return;
  if (machine) {
    const link = await remoteConnection(hc, `${machine}/task`);
    if (link.id !== binding.owner) throw new Error('The Feature task belongs to a different owner core.');
  } else {
    const r = await hc(["server","status","--json"]);
    const status = JSON.parse(r.stdout || "null");
    if (r.code !== 0 || status?.core?.id !== binding.owner) throw new Error('The Feature task owner core is unavailable.');
  }
}
// An explicit list key wins over a terminal's labels. Ref-only news or links
// must supply the original folder; an address-only click uses its exact label.
export async function resolveTaskView(want, fallback = null) {
  const candidate = want.terminal && terminals().find(t => t.address === want.terminal);
  const label = candidate?.labels?.['herdr.task'];
  const parts = String(label ?? '').split('#');
  const [slug, id] = parts.length === 2 && /^[1-9][0-9]*$/.test(parts[1]) ? parts : [];
  const explicit = want.key ?? null;
  const machine = explicit ? explicit.machine ?? null : want.machine !== undefined ? want.machine ?? null : addressMachine(want.terminal);
  if (machine != null && (typeof machine !== 'string' || !machine || machine.includes('/') || machine.includes('\0')))
    throw new Error('The task machine is invalid.');
  let list, task, readError = null, folderCollision = want.folderCollision === true;
  const refMatches = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  if (explicit && (!explicit.slug || !Number.isSafeInteger(explicit.id) || explicit.id <= 0))
    throw new Error('The task key is invalid.');
  if (explicit?.slug || (!want.folder && slug && id)) {
    const k = explicit?.slug ? explicit : { slug, id: Number(id) };
    if (!Number.isSafeInteger(k.id) || k.id <= 0) throw new Error('The task key is invalid.');
    try { list = await readTaskList(machine, k.slug, Number(k.id), explicit?.folder); }
    catch (e) {
      // Only a freshly clicked Tasks row may supply the already verified
      // record. It is routing evidence for Terminal, never Chat or actions.
      if (!(e instanceof TaskListReadError) || !explicit || !fallback || !fallback.current?.() || !want.terminal ||
          fallback.list.slug !== k.slug || fallback.list.folder !== explicit.folder ||
          (fallback.list.machine ?? null) !== machine || fallback.task.id !== Number(k.id)) throw e;
      list = { ...fallback.list, tasks: [fallback.task], lookupLink: e.link };
      readError = e.message;
    }
    if (explicit?.folder && explicit.folder !== list.folder) throw new Error('The task list no longer matches the requested folder.');
    task = list.tasks.find(t => Number(t.id) === Number(k.id));
  } else if (want.folder && want.task) {
    let folder = want.folder;
    if (folder === "~" || folder.startsWith("~/")) {
      const root = machine ? (await exec('sh', ['-c', 'printf "%s" "$HOME"'], { on: machine })).stdout : home();
      if (!root) throw new Error('The requested folder could not be resolved on that machine.');
      folder = root + folder.slice(1);
    }
    const lists = await taskListsForFolder(machine, folder, want.task, (l,t) => refMatches(refOf(l,t), want.task));
    folderCollision = lists.length > 1;
    const matches = lists.flatMap(l => l.tasks.filter(t => refMatches(refOf(l, t), want.task)).map(t => [l, t]));
    if (matches.length === 1) [list, task] = matches[0];
  }
  if (!task || (want.task && !refMatches(want.task, refOf(list, task)) && want.task !== String(task.id))) throw new Error('The exact task was not found. Open it from its task list.');
  const expectedCreated = want.created ?? fallback?.task?.created;
  if (expectedCreated != null && task.created !== expectedCreated) throw new Error('This task number now names a different task.');
  const key = { machine, folder: list.folder, slug: list.slug, id: Number(task.id) };
  const space = taskOwner(spaces(), machine, task.space);
  if (!task.space) throw new Error(`${refOf(list, task)} has no recorded owning space.`);
  if (!space) throw new Error(`${refOf(list, task)}'s recorded owning space is unavailable on its machine.`);
  if (want.space && !taskOwner([space], machine, want.space)) throw new Error('The task no longer belongs to the requested space.');
  if (want.feature !== undefined && (want.feature ?? null) !== (task.feature ?? null)) throw new Error('The task no longer belongs to the requested Feature.');
  if (want.featureOwner !== undefined && !sameFeatureBinding(want.featureOwner, task.featureOwner)) throw new Error('The task no longer belongs to the requested Feature conversation.');
  if (task.featureOwner && (!sameFeatureBinding(task.featureOwner, task.featureOwner) ||
      task.featureOwner.feature !== task.feature || task.featureOwner.space !== bareSpace(task.space)))
    throw new Error('The task has an invalid Feature conversation identity.');
  await checkedTaskCore(machine, task.featureOwner);
  const candidates = ["running", "ready"].includes(task.state) ? terminals().filter(t => liveTaskTerminal(t, key, task)) : [];
  // Native summaries can retain "live"/Codex after the process went back to
  // its shell. Check the actual core record before making it an interactive view.
  const checked = await Promise.all(candidates.map(async t => {
    try {
      const r = await hc(["get", t.address, "--json"]);
      const actual = JSON.parse(r.stdout || "null");
      // A fallback needs stronger positive proof than the cached summary:
      // the core must still report this exact address and owning space label.
      if (readError && (actual?.address !== t.address || (t.created_ms != null && actual.created_ms !== t.created_ms) ||
          (t.pid != null && actual.pid !== t.pid) || !actual?.labels?.['herdr.task.space'] ||
          !taskOwner([space], machine, actual.labels['herdr.task.space']))) return null;
      return r.code === 0 && (!task.featureOwner || actual?.address===t.address) && liveTaskTerminal({ ...actual, address: t.address }, key, task) ? { ...t, ...actual, address: t.address } : null;
    } catch { return null; }
  }));
  await checkedTaskCore(machine, task.featureOwner);
  if (machine && JSON.stringify(await remoteConnection(hc, `${machine}/task`)) !== JSON.stringify(list.lookupLink))
    throw new Error('Machine connection changed during the task opening.');
  const valid = checked.filter(Boolean);
  const ownAgents = valid.filter(t => !(['reviewer', 'helper'].includes(t.labels?.['herdr.role']) && t.parent));

  const preferred = valid.find(t => t.address === want.terminal);
  const workers = ownAgents.filter(t => !['reviewer', 'helper'].includes(t.labels?.['herdr.role']));
  const selected = preferred ?? workers.find(t => (t.status?.state ?? t.status) === 'blocked') ?? workers[0] ?? ownAgents[0];
  // A click on a particular agent is not a request for some other agent.
  const last = task.agents?.at(-1);
  if (want.terminal && (want.exactWorker || (!explicit && !want.folder)) && !preferred &&
      (selected || qualifyAddress(machine, last?.address) !== want.terminal)) throw new Error('That worker is no longer the live agent for this task.');
  if (readError && (!preferred || !candidate || !fallback.current?.() ||
      candidate.created_ms != null && preferred.created_ms !== candidate.created_ms ||
      candidate.pid != null && preferred.pid !== candidate.pid)) throw new Error(readError);
  const historical = !selected && !!last?.address;
  const saved = selected ? [...(task.agents ?? [])].reverse().find(a => qualifyAddress(machine, a.address) === selected.address) : last;
  return { terminal: selected?.address ?? qualifyAddress(machine, last?.address) ?? null,
    task: refOf(list, task), title: task.title, created: task.created ?? null, key, space: space.id, feature: task.feature ?? null, featureOwner: task.featureOwner ?? null,
    folderCollision, ...(readError ? { metadataError: readError } : {}),
    historical, ...(selected ? { workerStamp: { created_ms: selected.created_ms ?? null, pid: selected.pid ?? null } } : {}),
    log: saved?.log ? { path: saved.log, kind: saved.agent ?? null } : null,
    session: saved?.session ?? null,
    note: selected || historical ? null : want.note ?? (task.started ? 'No saved conversation is available.' : "This task hasn't started.") };
}

// The task's record always wins, including when another open is pending.
// Re-read selection after the asynchronous native command, before changing layout.
export async function openWorkerView(want, { panel = true, mode = null, review = null, fallback = null } = {}) {
  const nonce = `${Date.now()}:${Math.random()}`;
  setShared('tasks.thread.opening', nonce);
  const current = () => shared('tasks.thread.opening') === nonce;
  try {
    const view = await resolveTaskView(want, review ? null : fallback);
    if (!current()) return { ok: false, why: 'A newer task opening replaced this request.' };
    if (!review && !find(layout(), "tasks-thread") && !find(layout(), "tasks-thread-body")) throw new Error("This layout has no task Chat panel.");
    const space = taskOwner(spaces(), view.key.machine, view.space);
    if (!space) throw new Error('The task’s recorded owning space is unavailable.');
    const waitingAt = Date.now();
    while (shared('tasks.thread.selecting')) {
      if (!current()) return { ok: false, why: 'A newer task opening replaced this request.' };
      const lock = shared('tasks.thread.selecting');
      if (Date.now() - lock.at > 15000) { setShared('tasks.thread.selecting', null); break; }
      if (Date.now() - waitingAt > 15000) throw new Error('Another space selection did not finish.');
      await exec('sleep', ['0.05']);
    }
    if (!current()) return { ok: false, why: 'A newer task opening replaced this request.' };
    if (!taskOwner(spaces(), view.key.machine, view.space)?.active) {
      const old = activeTaskThread();
      // Do not show the previous space's raw terminal during a cross-space selection.
      const raw = find(layout(), 'tasks-thread-body')?.active === 'tasks-thread-term';
      if (raw) run('layout.select', { stack: 'tasks-thread-body', child: 'tasks-thread-chat' });
      setShared('tasks.thread.selecting', { nonce, at: Date.now() });
      try {
        const r = await exec('herdr-app', ['do', 'space.select', '--id', space.id]);
        if (!current()) return { ok: false, why: 'A newer task opening replaced this request.' };
        if (r.code !== 0 || !taskOwner(spaces(), view.key.machine, view.space)?.active) {
          if (raw && old && threadIdentity(activeTaskThread()) === threadIdentity(old)) showTaskMode(old, old.mode ?? 'chat');
          throw new Error('The task’s recorded owning space could not be selected.');
        }
      } finally {
        if (shared('tasks.thread.selecting')?.nonce === nonce) setShared('tasks.thread.selecting', null);
      }
    }
    if (view.metadataError && !fallback?.current?.()) throw new Error('The task row is no longer verified. Refresh tasks and try again.');
    if (review) { review(view); return { ok: true, view }; }
    const previous = stored(space);
    const changed = threadIdentity(view) !== threadIdentity(previous) || taskTerminalBinding(view) !== taskTerminalBinding(previous);
    const shown = shared('tasks.thread.displayed');
    const otherView = shown !== threadIdentity(view) || previous?.open === false;
    const next = { ...view, open: true, at: Math.max(Date.now(), (previous?.at ?? 0) + 1), mode: view.metadataError ? "terminal" : mode ?? (changed ? (view.terminal && !view.historical ? 'terminal' : 'chat') : previous?.mode ?? 'chat') };
    if ((changed || otherView) && find(layout(), 'tasks-thread-body')?.active === 'tasks-thread-term' && !exactTaskTerminal(next))
      run('layout.select', { stack: 'tasks-thread-body', child: 'tasks-thread-chat' });
    setShared(VIEWS, { ...shared(VIEWS), [spaceKey(space)]: next });
    setShared('tasks.thread', next);
    setShared('tasks.thread.displayed', threadIdentity(next));
    if (panel || !space.active) run('layout.select', { stack: 'panel-body', child: 'tasks' });
    run('layout.select', { stack: 'tasks', child: 'tasks-thread' });
    if (find(layout(), 'tasks-thread-body') && (changed || otherView || mode || view.metadataError || previous?.metadataError)) showTaskMode(next, next.mode);
    else {
      // A second click on the same task refreshes its open generation
      // without changing the visible tab. Carry an outstanding exact
      // terminal request across that refresh (the header may be busy).
      const pending = shared('tasks.thread.termreq');
      if (next.mode === 'terminal' && pending?.identity === threadIdentity(next))
        setShared('tasks.thread.termreq', { ...pending, selection: next.at, binding: taskTerminalBinding(next), at: Math.max(Date.now(), pending.at + 1) });
    }
    if (panel || !space.active) run('layout.show', { id: 'panel' });
    if (view.metadataError) notify({ title: 'Task Chat unavailable', body: view.metadataError + ' The existing Terminal is available; retry Chat when ready.', level: 'error' });
    return { ok: true, view: next };
  } catch (e) {
    const why = String(e?.message ?? e);
    if (current()) notify({ title: 'Task did not open', body: why, level: 'error' });
    return { ok: false, why };
  }
}

// An address alone is not proof that the retained terminal block still
// belongs to the same task generation. This receipt is only a layout hint;
// every new Terminal request still verifies the live owner before exposing it.
export function taskTerminalBinding(want) {
  const stamp = want?.workerStamp;
  return want?.terminal && !want.historical && Number.isInteger(stamp?.created_ms) && stamp.created_ms > 0 && Number.isInteger(stamp?.pid) && stamp.pid > 0
    ? JSON.stringify([shared("layout") ?? null, threadIdentity(want), stamp.created_ms, stamp.pid]) : null;
}
export function exactTaskTerminal(want, tree = layout()) {
  const bound = taskTerminalBinding(want);
  return bound != null && shared('tasks.thread.termBound') === bound &&
    find(tree, 'tasks-thread-term')?.content?.terminal === want.terminal;
}
export function showTaskMode(want, mode) {
  const active = activeTaskThread();
  if (!want || threadIdentity(active) !== threadIdentity(want) || active.at !== want.at) return;
  const body = find(layout(), 'tasks-thread-body');
  const previous = shared('tasks.thread.termreq');
  const select = child => { if (body?.active !== child) run('layout.select', { stack: 'tasks-thread-body', child }); };
  if (mode === 'terminal' && want.terminal && !want.historical) {
    const exact = exactTaskTerminal(active);
    // Only hide a raw terminal which belongs to another/unverified worker.
    // An already shown exact terminal needs neither a selection nor a write.
    if (body?.active === 'tasks-thread-term') {
      if (exact && active.mode === 'terminal' && !previous) return;
      if (!exact) select('tasks-thread-chat');
    }
    if (active.mode !== mode) updateTaskThread(active, { mode });
    if (previous?.identity === threadIdentity(active) && previous.selection === active.at &&
        previous.terminal === active.terminal && previous.binding === taskTerminalBinding(active) && active.mode === mode) return;
    setShared('tasks.thread.termreq', { terminal: active.terminal, identity: threadIdentity(active), selection: active.at,
      binding: taskTerminalBinding(active), nonce: Math.random().toString(36), at: Math.max(Date.now(), (previous?.at ?? 0) + 1) });
    return;
  }
  const retry = mode === 'chat' && (active.mode !== 'chat' || active.chatError);
  if (active.mode !== mode || retry) updateTaskThread(active, { mode, ...(retry ? { chatAttempt: (active.chatAttempt ?? 0) + 1, chatError: null } : {}) });
  if (previous !== null) setShared('tasks.thread.termreq', null);
  select(['pr', 'browser', 'artifacts'].includes(mode) ? `tasks-thread-${mode}` : 'tasks-thread-chat');
}

// Failure of a mounted Chat must not stop the independent terminal request.
// Scope the report to the precise opening and explicit Chat attempt.
export function taskChatFailed(want, reason) {
  const active = activeTaskThread();
  if (!active || threadIdentity(active) !== threadIdentity(want) || active.at !== want.at ||
      active.chatAttempt !== want.chatAttempt || active.mode !== 'chat' || active.chatError) return;
  updateTaskThread(active, { chatError: reason });
  if (!active.historical && active.terminal &&
      liveTaskTerminal(terminals().find(t => t.address === active.terminal), active.key, active)) {
    showTaskMode(active, 'terminal');
    notify({ title: 'Task Chat unavailable', body: reason + ' Opening the existing Terminal. Select Chat to retry.', level: 'error' });
  }
}

// Upgrade a saved keyed view without activating its space or borrowing the
// focused space. Unkeyed legacy state is deliberately not restored by address.
async function restoreSavedTask() {
  const legacy = shared('tasks.thread');
  const restoring = shared('tasks.thread.restoring');
  if (!legacy?.key || shared(VIEWS) || (restoring && Date.now() - restoring.at < 15000)) return;
  const opened = shared('tasks.thread.opening');
  const nonce = `${Date.now()}:${Math.random()}`;
  setShared('tasks.thread.restoring', { nonce, at: Date.now() });
  const mode = find(layout(), 'tasks-thread-body')?.active?.replace('tasks-thread-', '') ?? 'chat';
  // Keep the header mounted while it reads the legacy source, but never
  // display an unverified raw terminal in the meantime.
  run('layout.select', { stack: 'tasks-thread-body', child: 'tasks-thread-chat' });
  try {
    const view = await resolveTaskView(legacy);
    if (shared('tasks.thread.restoring')?.nonce !== nonce || shared('tasks.thread.opening') !== opened || shared(VIEWS)) return;
    const space = taskOwner(spaces(), view.key.machine, view.space);
    if (!space) return;
    const next = { ...view, open: true, mode: view.historical ? 'chat' : mode, at: Date.now() };
    setShared(VIEWS, { [spaceKey(space)]: next });
    if (space.active) {
      setShared('tasks.thread', next);
      setShared('tasks.thread.displayed', threadIdentity(next));
      showTaskMode(next, next.mode);
      run('layout.select', { stack: 'tasks', child: 'tasks-thread' });
    } else {
      setShared('tasks.thread.displayed', null);
      run('layout.select', { stack: 'tasks', child: 'tasks-list' });
    }
  } catch (e) {
    if (!shared(VIEWS) && shared('tasks.thread.opening') === opened) {
      setShared(VIEWS, {});
      setShared('tasks.thread.displayed', null);
      run('layout.select', { stack: 'tasks', child: 'tasks-list' });
      notify({ title: 'Saved task did not open', body: String(e?.message ?? e), level: 'error' });
    }
  } finally {
    if (shared('tasks.thread.restoring')?.nonce === nonce) setShared('tasks.thread.restoring', null);
  }
}

// The persistent tab bar must request this even while the Task header is hidden
// behind the list. Keep layout/shared mutations out of either view's render.
export function scheduleTaskPanelReconcile(cx) {
  const saved = stored(renderSpaces().find(s => s.active));
  const want = saved?.open === false ? null : saved;
  if (shared('tasks.thread.displayed') === threadIdentity(want) &&
      (shared(VIEWS) || !shared('tasks.thread')?.key)) return;
  if (find(layout(), 'tasks-thread')) cx.timer.after(0, () => reconcileTaskPanel());
}

// The Tasks stack is shared by the window. When a person selects a different
// space, restore only that space's own selection, or return to the list.
export function reconcileTaskPanel() {
  const want = activeTaskThread();
  if (shared('tasks.thread.selecting')) return;
  if (!shared(VIEWS) && shared('tasks.thread')?.key) { void restoreSavedTask(); return; }
  if (shared('tasks.thread.displayed') === threadIdentity(want)) return;
  if (find(layout(), 'tasks-thread-body')?.active === 'tasks-thread-term' && !exactTaskTerminal(want))
    run('layout.select', { stack: 'tasks-thread-body', child: 'tasks-thread-chat' });
  if(want?.featureOwner) {
    if(shared('tasks.thread.openingNative')===threadIdentity(want))return;
    const id=threadIdentity(want);
    setShared('tasks.thread.openingNative',id);
    // Re-open the original keyed view, not the terminal that now happens
    // to carry its old address. No agent recovery or launch.
    void openWorkerView(want,{panel:false,mode:want.mode??"chat"}).then(r=>{
      if(!r.ok&&threadIdentity(activeTaskThread())===id){
        setShared('tasks.thread.displayed',id);run("layout.select",{stack:"tasks",child:"tasks-list"});
      }
    }).finally(()=>{if(shared('tasks.thread.openingNative')===id)setShared('tasks.thread.openingNative',null);});
    return;
  }
  setShared('tasks.thread.displayed', threadIdentity(want));
  if (!want) {
    setShared('tasks.thread.termreq', null);
    if (find(layout(), 'tasks-thread-body')?.active !== 'tasks-thread-chat')
      run('layout.select', { stack: 'tasks-thread-body', child: 'tasks-thread-chat' });
    run('layout.select', { stack: 'tasks', child: 'tasks-list' });
  } else {
    setShared('tasks.thread', want);
    // The previous space may have selected the list on the window-wide stack.
    // Restore this space's view without creating a new task opening generation.
    if (find(layout(), 'tasks')?.active !== 'tasks-thread')
      run('layout.select', { stack: 'tasks', child: 'tasks-thread' });
    showTaskMode(want, want.mode ?? 'chat');
  }
}
