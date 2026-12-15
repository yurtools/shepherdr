// A task's chat inside the Tasks panel (the person's decision: drill in, never a side chat).
// The layout's "tasks" stack holds the list ("tasks-list", mod tasks) and this view
// ("tasks-thread", a column): a header ("tasks-thread-head", mod chat with props { panel: true,
// head: true }: ‹ Tasks back to the list, the task, its worker's status, Accept and the main
// chat's Chat / Terminal switch) over a stack ("tasks-thread-body") of the worker's chat
// ("tasks-thread-chat", mod chat with props { panel: true }: a nested Chat made again for each
// worker) and its raw terminal ("tasks-thread-term", a layout terminal block). A task worker has
// no pane or tab, and none is made: the terminal block shows it where it runs.
// Which worker: shared "tasks.thread" = { terminal, task, title, at } (openTaskThread()). The
// Tasks list sends every task this way, with { key: { machine, folder, slug, id } } too: an
// ended task's last agent (its chat read from { log: { path, kind } }, with Resume) or, never
// started (terminal null), a { note } saying why it waits (mods/tasks target()).
// A Ready task (its worker said ready) gets Accept in the header, as its row in the list does:
// the person's one action on tasks (herdr-task accept: merges first when there's something to
// merge, else done). The task's record is read from its list file (its herdr.task label).
// Beside the chat and terminal the body stack holds the task's Pull request (mods/task-pr), its
// Artifacts (mods/task-artifacts) and its Browser (mods/task-browser: a live viewer in a terminal
// block of its own), picked in the header's second row, as Shepherdr's
// task side panel. All are one switcher (only one shows at a time), the main chat's header switch
// (ui.js segmented); Pull request only once the task has one. They show the task the header
// publishes (shared "tasks.thread.where", from its record: lib/taskwhere.js).

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, run, theme, exec, appHome, home, readTextFile, writeTextFile, notify, layout, openOverlay, machines, hc, spaces, terminals as currentTerminals } from "herdr";
import { terminals, agents } from "./live.js";
import { taskDot, ownProgress, estimated } from "./dot.js";
import { busyAgain, onIt, readyWait, place, usageOf, usageLabel } from "./core/tasks.js";
import { planningRow, planningActionLabel, publishedDocument } from "./core/accept.js";
import { button, segmented, TEXT, RADIUS, toast, plainError } from "./ui.js";
import { on as addonOn } from "./addons.js";
import { openWorkerView, showTaskMode, scheduleTaskPanelReconcile, taskChatFailed, checkedTaskCore, taskTerminalBinding, exactTaskTerminal } from './task-view.js';
import { activeTaskThread, threadIdentity, updateTaskThread, stored, spaceKey } from './task-thread-state.js';
import { liveTaskTerminal } from './core/task-owner.js';
import { taskHelpers } from './core/task-helpers.js';
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { detailLink, observeDetail, sameValue } from "./detail-read.js";
import { selectionKey, readTaskRecord, artsContext, readTaskArts } from "./task-detail-read.js";

// The task header's shared left edge, and task ids in the Tasks list's monospace (mods/tasks).
const EDGE = 12, ID_FONT = "JetBrains Mono";

export const STACK = "tasks", LIST = "tasks-list", THREAD = "tasks-thread";
export const BODY = "tasks-thread-body", CHAT = "tasks-thread-chat", TERM = "tasks-thread-term";
export const PR = "tasks-thread-pr";
export const BROWSER = "tasks-thread-browser";
// The task's Artifacts (mods/task-artifacts, SHEP-60): what its agent and its helpers made.
export const ARTIFACTS = "tasks-thread-artifacts";
// How often its artifacts are looked for again while it shows (a python start and a grep of its logs).
const ARTS_EVERY = 15000;

function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) { const hit = find(c, id); if (hit) return hit; }
  return null;
}

// The chat shown inside, for its cleanup: a nested view gets no close() of its own.
export const inner = { chat: null, task: null };

// Which task a "tasks.thread" names: its agent's terminal, else its key (one never started).
const wantId = threadIdentity;
// The retained entity belongs to a worker lifetime as well as its task id.
// Do not carry a previous process's draft/scroll into a reused address.
const bodyId = want => want ? JSON.stringify([wantId(want), want.workerStamp?.created_ms ?? null, want.workerStamp?.pid ?? null]) : null;

// Whether the shown layout has the drill-in view (else callers go to the agent instead).
export function hasTaskThread(node) {
  if (!node || typeof node !== "object") return false;
  if (node.id === THREAD) return true;
  return (node.children ?? []).some(hasTaskThread);
}

export function openTaskThread(terminal, task, title, mode = null) {
  return openWorkerView({ terminal, task: task ?? null, title: title ?? null, exactWorker: true }, { mode });
}

export const backToTasks = () => {
  const want = activeTaskThread();
  if (want) updateTaskThread(want, { open: false });
  setShared('tasks.thread.termreq', null);
  run("layout.select", { stack: STACK, child: LIST });
};

// Chat / Terminal: which the view shows now (the body stack's child).
export const terminalShown = () => find(layout(), BODY)?.active === TERM;
export const showWorkerChat = () => {
  const want = activeTaskThread();
  if (want) showTaskMode(want, "chat");
  else run("layout.select", { stack: BODY, child: CHAT });
};
// Asks the header for the worker's terminal (the chat's own "Open terminal", a slash menu): it
// has the timers the swap waits on. Shared "tasks.thread.termreq" = { terminal, at }.
export const requestWorkerTerminal = (terminal) => {
  const want = activeTaskThread();
  if (want?.terminal === terminal && !want.historical) showTaskMode(want, "terminal");
};

// The terminal block shows the worker: an edit of that one block in the layout's file (a mod
// can't draw a terminal, and a layout block can show any core terminal without giving it a pane;
// not layout.set, as the Artifacts sidebar explains). Only if the file is unchanged since it was
// read; else read again. Then Herdr reads the file (under a second): wait for the block.
async function pointTerm(addr, cx, current) {
  const name = shared("layout");
  if (typeof name !== "string" || !name) throw new Error("The selected layout is unavailable.");
  const path = `${appHome()}/layouts/${name}.json`;
  const check = () => {
    if (!current() || shared("layout") !== name || terminalShown()) throw new Error("The task terminal selection changed.");
  };
  for (let i = 0; ; i++) {
    check();
    const text = await readTextFile(path);
    check();
    const tree = JSON.parse(text ?? "null"), body = find(tree, BODY);
    if (!body) throw new Error("This layout has no task terminal.");
    if (body.type !== "stack" || !Array.isArray(body.children))
      throw new Error("This layout has no verified task terminal slot.");
    const at = body.children.findIndex(c => c.id === TERM);
    const old = body.children[at];
    if (old?.content?.terminal === addr) break; // a CAS already succeeded; wait for host reload
    if (!old) {
      // Core removes concrete layout terminal blocks when their process ends.
      // Restore only our reserved slot beside the recognized task Chat; the
      // caller verifies the exact live Worker before and after this CAS.
      const chatAt = body.children.findIndex(c => c.id === CHAT);
      const chat = body.children[chatAt];
      if (find(tree, TERM) || chat?.type !== "block" || chat.content?.mod !== "chat" || chat.content?.props?.panel !== true)
        throw new Error("This layout has no verified task terminal slot.");
      body.children.splice(chatAt + 1, 0, { id: TERM, type: "block", content: { terminal: addr } });
    } else {
      if (old.type !== "block" || !(typeof old.content?.terminal === "string" || old.content?.agent === "focused"))
        throw new Error("This layout has no verified task terminal slot.");
      body.children[at] = { ...old, content: { terminal: addr } };
    }
    check();
    try { await writeTextFile(path, JSON.stringify(tree, null, 2), text); break; }
    catch (e) { if (i >= 2) throw e; }
  }
  for (let i = 0; i < 30 && find(layout(), TERM)?.content?.terminal !== addr; i++) {
    check();
    await new Promise(r => cx.timer.after(100, () => r()));
  }
  check();
  if (find(layout(), TERM)?.content?.terminal !== addr) throw new Error("Herdr didn't load the layout with this terminal.");
}

// Shared by the actual body and the inert materialization fixture.
export function taskChatProblem(t, text, retry = null) {
  const root = v_flex().id("task-thread").size_full().items_center().justify_center().px(18)
    .gap(8).bg(t.background).text_size(TEXT.label).text_color(t.dim).child(text);
  return retry ? root.child(button("task-chat-retry", "Retry Chat", { onClick: retry })) : root;
}

export class PanelHost {
  // Two copies: the header (head: true) and the body, which holds the nested chat.
  constructor(Chat, head) {
    this.Chat = Chat;
    this.head = head === true;
    this.termReqAt = null;
    this.restartReqAt = shared("chat.restartreq")?.at ?? null;
    this.busy = false;     // the header's swap to the terminal, under way
    this.cur = null;
    this.entity = null;
    this.chat = null;
    // At most four task Chats, including the visible one. Keep only the
    // selected task per space, never an unbounded history of opened workers.
    this.retained = new Map();
    this.swapping = false;
    this.rec = null;       // the shown worker's task record (its list file's entry), or null
    this.accepting = false;
    this.ticks = 0;
    this.recordLane = null;
    this.artsLane = null;
    this.selection = null;
    this.closed = false;
    this.reader = `${Date.now()}:${Math.random()}`;
  }

  // Only the header owns the task's read lanes. Selection includes the
  // open generation, not just a terminal address or a reused task number.
  selectTask(want) {
    const selection = selectionKey(want);
    if (selection === this.selection) return false;
    this.recordLane?.dispose();
    this.artsLane?.dispose();
    this.cur = want;
    this.selection = selection;
    this.recordLane = want?.key && !want.metadataError ? new RefreshLane(selection) : null;
    this.artsLane = null;
    this.artsInput = null;
    this.artsAt = null;
    this.artsManual = false;
    this.expectedCreated = null;
    this.replacedTask = false;
    this.rec = null;
    inner.task = null;
    return true;
  }

  taskCurrent(lane, selection) {
    return !this.closed && this.recordLane === lane && this.selection === selection &&
      selectionKey(activeTaskThread()) === selection;
  }

  publishTask(lane, selection, cx, { content, status, authority }) {
    if (!this.taskCurrent(lane, selection)) return;
    const data = lane.good?.data;
    if (content || authority) {
      this.rec = data?.record ?? null;
      inner.task = this.rec ? { record: this.rec, terminal: this.cur.terminal ?? null, key: this.cur.key, reader: this.reader } : null;
    }
    const r = this.rec;
    const w = r ? { identity: wantId(this.cur), selection, terminal: this.cur.terminal ?? null, ref: r.ref,
      folder: r.worktree || r.folder || null, machine: r.machine ?? null, branch: r.branch ?? null,
      base: r.base ?? null, start: r.start ?? null, pr: r.pr ?? null, recordSource: data.source,
      created: r.created ?? null, reader: this.reader, recordStatus: lane.status, recordAuthority: [this.reader, lane.epoch, lane.authorityRevision] } : null;
    if (!sameValue(w, shared("tasks.thread.where") ?? null)) setShared("tasks.thread.where", w);
    const recordStatus = { selection, reader: this.reader, ...lane.status, revision: lane.authorityRevision, epoch: lane.epoch, missing: !!data && !r };
    if (!sameValue(recordStatus, shared("tasks.thread.recordStatus") ?? null)) setShared("tasks.thread.recordStatus", recordStatus);
    // Fence the artifact lane as soon as its owning record changes, including
    // a failure followed by an equal recovery within one task-read burst.
    if (this.artsLane) {
      const context = r && artsContext(this.cur, r, data?.source);
      if (!context || this.artsInput?.base !== context.base) {
        this.artsLane.dispose(); this.artsLane = null; this.artsInput = null;
        this.publishArts(null, selection, cx);
      } else {
        const inputsChanged = context.inputKey !== this.artsInput?.inputKey;
        this.artsInput = context;
        const reason = lane.error ? "The task record could not be verified." : inputsChanged ? "The task's artifact sources changed." : null;
        if (reason && (inputsChanged || this.artsLane.error !== reason || this.artsLane.flight?.valid))
          this.artsLane.unavailable(reason, () => this.publishArts(this.artsLane, selection, cx));
      }
    }
    if (content || status || authority) cx.notify();
  }

  // One scoped list file, plus the optional aggregate usage cache, on the
  // task's machine. Neither Refresh nor polling calls herdr-task.
  async loadTask(addr, cx, manual = false, artsManual = false) {
    if (!this.head || this.closed) return;
    const changedScope = this.selectTask(activeTaskThread());
    const lane = this.recordLane, selection = this.selection, cur = this.cur;
    if (changedScope) cx.notify();
    if (!lane) return;
    this.artsManual ||= artsManual;
    const changed = delta => this.publishTask(lane, selection, cx, delta);
    await lane.request(async ticket => {
      const current = () => this.taskCurrent(lane, selection) && lane.current(ticket);
      const read = await readTaskRecord(cur, current,
        (link, source) => { if (!this.replacedTask) observeDetail(lane, ticket, selection, changed, link, source); });
      if (!current() || !read.ok) return read;
      const r = read.record;
      if (this.replacedTask || r && this.expectedCreated != null && r.created !== this.expectedCreated) {
        // The key was reused. Never replace this selected task by another
        // one; a new deliberate opening establishes a new selection.
        if (!this.replacedTask) lane.rebase(ticket, JSON.stringify([selection, read.source, "replaced"]), changed);
        this.replacedTask = true;
        return { ok: false, error: "This task number now names a different task." };
      }
      if (r) this.expectedCreated ??= r.created ?? null;
      return { ok: true, data: read, contentKey: JSON.stringify([r, read.source]), authorityKey: JSON.stringify([read.stamp, read.closeStamp]) };
    }, changed, { manual });
    if (!this.taskCurrent(lane, selection) || lane.flight) return;
    // Even an equal task read drives the existing artifact cadence. Only
    // the leader of the read burst does so, never a joining request.
    const force = this.artsManual;
    this.artsManual = false;
    if (!find(layout(), ARTIFACTS) || !addonOn("artifacts")) return;
    if (!this.rec || lane.error) {
      if (lane.good && !this.rec || !lane.good) {
        this.artsLane?.dispose(); this.artsLane = null; this.artsInput = null;
        this.publishArts(null, selection, cx);
      }
      return;
    }
    await this.loadArts(this.rec, cur.terminal, cx, force);
  }

  publishArts(lane, selection, cx) {
    if (!this.taskCurrent(this.recordLane, selection) || lane !== this.artsLane) return;
    const good = lane?.good?.data;
    const v = lane ? { identity: wantId(this.cur), selection, reader: this.reader, terminal: this.cur.terminal ?? null,
      ref: this.rec?.ref ?? null, machine: this.rec?.machine ?? null, key: this.cur.key, folder: this.rec?.folder ?? null,
      space: this.cur.space, list: good?.list ?? null, inputKey: good?.inputKey ?? null,
      source: good?.source ?? null, taskSource: good?.taskSource ?? null,
      epoch: lane.epoch, revision: lane.authorityRevision, generation: lane.generation,
      status: lane.status } : null;
    if (!sameValue(v, shared("tasks.thread.artifacts") ?? null)) {
      setShared("tasks.thread.artifacts", v);
      cx.notify();
    }
  }

  // At least fifteen seconds between automatic task-artifact reads, and an
  // explicit read-only Refresh can join the flight. Input changes fence an
  // old log/proof result without silently taking it for the new membership.
  async loadArts(rec, addr, cx, manual = false) {
    const selection = this.selection, recordLane = this.recordLane;
    if (!this.head || !recordLane?.good || !this.taskCurrent(recordLane, selection) || recordLane.error || !rec) return;
    const context = artsContext(this.cur, rec, recordLane.good.data.source);
    if (!context) return;
    if (this.artsInput?.base !== context.base) {
      this.artsLane?.dispose();
      this.artsLane = new RefreshLane(context.base);
      // A shared presentation lease, not a content key or a decision token.
      this.artsLane.generation = `${Date.now()}:${Math.random()}`;
      this.artsAt = null;
    }
    const lane = this.artsLane, previous = this.artsInput;
    this.artsInput = context;
    const current = () => this.taskCurrent(recordLane, selection) && this.artsLane === lane &&
      !recordLane.error && this.artsInput?.base === context.base;
    const changed = () => { if (current()) this.publishArts(lane, selection, cx); };
    if (previous?.base !== context.base) changed();
    if (previous?.base === context.base && previous?.inputKey !== context.inputKey) {
      // Don't commit a list for inputs changed while it was being read.
      // Keep the same task's last good rows and retry at the bounded cadence.
      lane.unavailable("The task's artifact sources changed.", changed);
    }
    if (!manual && this.artsAt != null && Date.now() - this.artsAt < ARTS_EVERY) return;
    await lane.request(async ticket => {
      const input = this.artsInput;
      const reading = () => current() && lane.current(ticket) && this.artsInput?.inputKey === input?.inputKey &&
        artsContext(this.cur, recordLane.good?.data.record, recordLane.good?.data.source)?.inputKey === input?.inputKey;
      if (!reading()) return { ok: false, error: "The artifact read was replaced." };
      this.artsAt = Date.now();
      const r = await readTaskArts(input, reading,
        (link, source) => observeDetail(lane, ticket, input.base, changed, link, source));
      if (this.artsLane === lane) this.artsAt = Date.now();
      if (!reading() || !r.ok) return r;
      const data = { list: r.list, inputKey: input.inputKey, source: r.source, taskSource: input.source };
      return { ok: true, data, contentKey: JSON.stringify(data) };
    }, changed, { manual });
  }

  refreshTask(lane, selection, cx, arts = false) {
    if (this.taskCurrent(lane, selection)) cx.spawn(async (cx) => this.loadTask(this.cur?.terminal, cx, true, arts));
  }

  // Ready and nothing in the way (as the list's Ready group): not asking, no problem, not already merging, not
  // back at work.
  acceptable(st, addr) {
    const r = this.rec;
    return Boolean(!this.cur?.folderCollision && this.recordLane?.authority() && this.recordLane.good?.data.stamp && r && r.state === "ready" && !r.attention && st !== "blocked" && !readyWait(r, this.cur?.historical ? [] : [addr]))
      && !this.again(st, addr);
  }

  // Its worker took up work again since it said ready (core/tasks.js busyAgain()): Working, no Accept.
  again(st, addr) {
    const r = this.rec, k = addr && !this.cur?.historical ? terminals().find((x) => x.address === addr) : null;
    return Boolean(r && k) && busyAgain(r, [{ address: addr, status: st, turn: k.turn, role: k.labels?.["herdr.role"] ?? "worker" }]);
  }

  // Accept shows what you approve first: the Accept card (mods/accept-card) runs herdr-task
  // accept from its own Accept; the header reads the task again on its timer.
  accept(cx, lane, selection, token, evidence, document = false) {
    const current = () => this.taskCurrent(lane, selection) && !this.cur?.folderCollision && lane?.permits(token) && !!evidence?.stamp;
    const refuse = () => notify({ title: "Review unavailable", body: "The task changed or could not be verified. Refresh it and try again.", level: "error" });
    if (!current()) { if (!this.closed) refuse(); return; }
    const request = this.reviewRequest = (this.reviewRequest ?? 0) + 1;
    const valid = () => current() && this.reviewRequest === request;
    const want = this.cur, addr = want.terminal;
    cx.spawn(async (cx) => {
      try {
        const fresh = await readTaskRecord(want, valid);
        if (!valid() || !fresh.ok || !fresh.record || fresh.stamp !== evidence.stamp ||
            !sameValue(fresh.source, evidence.source)) return refuse();
        const r = fresh.record, k = want.key;
        // Recheck the selected worker directly, not the per-render cache.
        // Keep the header's existing Ready/blocked/working-again policy.
        const live = [];
        if (!document && !want.historical && addr) {
          const candidate = currentTerminals().find(t => t.address === addr);
          if (!liveTaskTerminal(candidate, k, r)) return refuse();
          const response = await hc(["get", addr, "--json"]);
          if (!valid() || response.code !== 0) return refuse();
          const actual = JSON.parse(response.stdout);
          if (actual?.address !== addr || !liveTaskTerminal(actual, k, r)) return refuse();
          live.push({ address: addr, status: actual.status?.state ?? actual.status,
            turn: actual.turn, role: actual.labels?.["herdr.role"] ?? "worker" });
        }
        const link = await detailLink(k.machine);
        if (!valid() || !sameValue(link, fresh.source[0])) return refuse();
        if (document ? !planningRow(r)
          : r.state !== "ready" || r.attention || live.some(t => t.status === "blocked")
            || readyWait(r, want.historical ? [] : [addr]) || busyAgain(r, live)) return refuse();
        // The record or PR pointer could change while a core status query
        // was outstanding. Recheck its exact evidence before opening.
        const final = await readTaskRecord(want, valid);
        if (!valid() || !final.ok || final.stamp !== evidence.stamp || !sameValue(final.source, evidence.source)) return refuse();
        // The existing card independently acquires its owner-side evidence
        // and conditional Accept token. Opening it is not accepting or merging.
        const plan = publishedDocument(r);
        const exactPlan = plan?.kind === "plan" && plan.phase === "submitted";
        openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: document ? 700 : 640, height: document ? 670 : 640,
          props: { ref: r.ref, folder: r.folder, machine: r.machine ?? null, title: r.title, featureOwner:r.featureOwner,
            key: `${r.slug}#${r.id}`, feature: r.feature, space: r.space, created: r.created,
            ...(exactPlan ? { planning: plan, readDocument: true } : { planning: planningRow(r) }) } });
      } catch { if (valid()) refuse(); }
    });
  }

  closeTask(cx, lane, selection, token, evidence) {
    const current = () => this.taskCurrent(lane, selection) && lane?.permits(token) && !this.cur?.folderCollision;
    if (!current() || !evidence?.closeStamp) return;
    const request = this.closeRequest = (this.closeRequest ?? 0) + 1;
    const valid = () => current() && this.closeRequest === request;
    const want = this.cur;
    cx.spawn(async () => {
      const fresh = await readTaskRecord(want, valid);
      if (!valid()) return;
      if (!fresh.ok || !fresh.record || fresh.closeStamp !== evidence.closeStamp || !sameValue(fresh.source, evidence.source)) {
        notify({ title: "Task action unavailable", body: "The task changed or could not be verified. Refresh it and try again.", level: "error" });
        return;
      }
      const r = fresh.record, completed = r.state === "done";
      openOverlay({ mod: "tasks-menu", kind: "dialog", modal: true, width: 480, height: completed ? 330 : 480,
        props: { menu: "close-task", machine: r.machine, folder: r.folder, key: `${r.slug}#${r.id}`, ref: r.ref,
          title: r.title, created: r.created, kind: r.kind, completed, featureOwner: r.featureOwner } });
    });
  }

  retainedSelection(want) {
    const space = spaces().find(s => spaceKey(s) === JSON.stringify([want?.key?.machine ?? null, want?.space]));
    const saved = space && stored(space);
    return saved?.open !== false && !saved?.metadataError && !saved?.chatError &&
      saved?.chatAttempt === want?.chatAttempt && bodyId(saved) === bodyId(want);
  }

  async retireChat(entry, cx) {
    if (!entry) return;
    try { await entry.chat?.close(cx); } catch {}
    entry.entity.release();
  }

  // A space switch hides its Chat without discarding prepared rows, native
  // scroll state or an unsent draft. A new task/lifetime still gets a new Chat.
  async swap(want, cx) {
    const current = () => {
      const active = activeTaskThread();
      return !this.closed && selectionKey(active) === selectionKey(want) && bodyId(active) === bodyId(want) &&
        active?.chatAttempt === want?.chatAttempt && active?.mode !== "terminal";
    };
    const old = this.entity && { entity: this.entity, chat: this.chat ?? inner.chat, want: this.cur };
    this.entity = null;
    this.chat = null;
    inner.chat = null;
    try {
      if (old) {
        if (old.chat) old.chat.taskPanelHidden = true;
        if (!this.closed && !this.swapError && this.retainedSelection(old.want)) this.retained.set(bodyId(old.want), old);
        else await this.retireChat(old, cx);
      }
      for (const [id, entry] of this.retained) {
        if (!this.retainedSelection(entry.want)) {
          this.retained.delete(id);
          await this.retireChat(entry, cx);
        }
      }
      if (!current()) { this.cur = null; return; }
      this.cur = want;
      this.rec = null;
      this.swapError = null;
      const kept = this.retained.get(bodyId(want));
      this.retained.delete(bodyId(want));
      // Reserve one slot for the selected Chat, even when that slot is empty.
      while (this.retained.size > 3) {
        const [id, entry] = this.retained.entries().next().value;
        this.retained.delete(id);
        await this.retireChat(entry, cx);
      }
      if (!current()) {
        await this.retireChat(kept, cx);
        this.cur = null;
        return;
      }
      if (kept) {
        this.entity = kept.entity;
        this.chat = inner.chat = kept.chat;
        this.chat.taskView = want;
        this.chat.taskPanelHidden = false;
        cx.notify(this.entity);
      } else if (want?.terminal && !want.metadataError) {
        this.entity = cx.new(this.Chat, { inner: true, thread: true, terminal: want.terminal, task: want.task, title: want.title,
          log: want.log ?? null, key: want.key ?? null, historical: want.historical, feature: want.feature, taskView: want, presentationMount: this.presentationMount });
        this.chat = inner.chat;
      }
    } catch {
      this.cur = want;
      this.swapError = "Chat could not be prepared.";
      taskChatFailed(want, this.swapError);
    } finally {
      this.swapping = false;
      cx.notify();
    }
  }

  async close(cx) {
    this.closed = true;
    if (this.head) {
      this.recordLane?.dispose(); this.artsLane?.dispose();
      if (inner.task?.reader === this.reader) inner.task = null;
      if (shared("tasks.thread.artifacts")?.reader === this.reader) setShared("tasks.thread.artifacts", null);
      if (shared("tasks.thread.where")?.reader === this.reader) setShared("tasks.thread.where", null);
      if (shared("tasks.thread.recordStatus")?.reader === this.reader) setShared("tasks.thread.recordStatus", null);
    } else {
      const entries = [...this.retained.values()];
      this.retained.clear();
      if (this.entity) entries.push({ entity: this.entity, chat: this.chat ?? inner.chat });
      this.entity = null; this.chat = null; inner.chat = null;
      await Promise.all(entries.map(entry => this.retireChat(entry, cx)));
    }
  }

  // The task's status dot, by the Tasks list's rules (mods/tasks place()): its record, then its
  // worker's own status. Nothing (an empty spot the dot's size) until its record is read.
  dot(st, addr) {
    const r = this.rec;
    if (!r) return div();
    const live = !this.cur?.historical && liveTaskTerminal(terminals().find((x) => x.address === addr), this.cur?.key ?? {}, r);
    const last = r.agents?.[r.agents.length - 1];
    const starting = !last?.ended && Date.now() - Math.max(0, ...[r.started, last?.at].filter((x) => typeof x === "number")) < 90000;
    // A problem (failing checks) its worker is on (core/tasks.js onIt()): Working; nobody on it: Needs you.
    const k = addr ? terminals().find((x) => x.address === addr) : null;
    const fixing = r.attention && onIt(r, live ? [{ address: addr, status: st, turn: k?.turn, role: k?.labels?.["herdr.role"] ?? "worker" }] : []);
    const s = ["todo", "queued", "scheduled", "done"].includes(r.state) ? r.state
      : (r.attention && !fixing) || st === "blocked" || r.retry?.over ? "needs"
      : fixing ? "working"
      : r.state === "ready" && !this.again(st, addr) ? (readyWait(r, live ? [addr] : []) ? "working" : "ready")
      : st === "working" || r.retry || starting ? "working" : "needs";
    return taskDot(s, { pct: (!this.cur?.historical ? ownProgress([addr])?.pct : null) ?? r.progress?.done, halo: true });
  }

  status(addr) {
    const a = agents().find((x) => x.address === addr);
    if (a) return a.status;
    const k = terminals().find((x) => x.address === addr);
    return ["working", "blocked", "done", "idle"].includes(k?.status) ? k.status : null;
  }

  // Chat → Terminal: the body stack shows the worker's terminal block, pointed at it first, and
  // the keyboard goes to it (typing reaches the worker, as in the main chat's Terminal).
  toTerminal(addr, cx) {
    const want = activeTaskThread(), rq = shared("tasks.thread.termreq");
    const selection = selectionKey(want), layoutName = shared("layout");
    if (this.busy || !want || want.historical || want.terminal !== addr || want.mode !== "terminal" ||
        !rq || rq.identity !== wantId(want) || rq.selection !== want.at || rq.terminal !== addr) return;
    const current = () => !this.closed && shared("layout") === layoutName && selectionKey(activeTaskThread()) === selection &&
      activeTaskThread()?.mode === "terminal" && sameValue(shared("tasks.thread.termreq"), rq) &&
      taskTerminalBinding(activeTaskThread()) === taskTerminalBinding(want);
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const verifyWorker = async () => {
          await checkedTaskCore(want.key.machine, want.featureOwner);
          if (!current()) return false;
          const result = await hc(["get", addr, "--json"]);
          const actual = JSON.parse(result.stdout || "null");
          if (result.code !== 0 || actual?.address !== addr || !liveTaskTerminal(actual, want.key, want) ||
              want.workerStamp?.created_ms != null && actual.created_ms !== want.workerStamp.created_ms ||
              want.workerStamp?.pid != null && actual.pid !== want.workerStamp.pid)
            throw new Error("The selected task terminal is no longer live.");
          await checkedTaskCore(want.key.machine, want.featureOwner);
          return current();
        };
        if (!await verifyWorker()) return;
        if (terminalShown() && !exactTaskTerminal(want)) throw new Error("The earlier task terminal is still visible.");
        if (find(layout(), TERM)?.content?.terminal !== addr) {
          await pointTerm(addr, cx, current);
          // The CAS reload can outlive the selected worker. Retain the
          // original full post-reload owner check, never infer it from a pointer.
          if (!await verifyWorker()) return;
        }
        if (!current() || find(layout(), TERM)?.content?.terminal !== addr) return;
        const live = currentTerminals().find(t => t.address === addr);
        if (!liveTaskTerminal(live, want.key, want) ||
            live?.created_ms != null && want.workerStamp?.created_ms != null && live.created_ms !== want.workerStamp.created_ms ||
            live?.pid != null && want.workerStamp?.pid != null && live.pid !== want.workerStamp.pid)
          throw new Error("The selected task terminal changed.");
        const binding = taskTerminalBinding(want);
        if (shared("tasks.thread.termBound") !== binding) setShared("tasks.thread.termBound", binding);
        const shown = terminalShown();
        if (!shown) {
          run("layout.select", { stack: BODY, child: TERM });
          run("pane.focus", { terminal: addr });
        }
        setShared("tasks.thread.termreq", null);
      } catch (e) {
        if (current()) {
          setShared("tasks.thread.termreq", null);
          toast({ title: "Terminal didn't open", body: plainError(e), level: "error" });
        }
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  // Chat | Terminal | Pull request | Artifacts | Browser: the main chat's header switch
  // (ui.js segmented, as mods/pane-chat). segs: { key, label, on, dead (can't open now), fn }.
  switcher(t, segs) {
    return segmented("thread-mode", segs.map((x) => [x.key, x.label, { disabled: x.dead }]),
      segs.find((x) => x.on)?.key ?? null, (v, _e, cx) => segs.find((x) => x.key === v)?.fn(cx));
  }

  render(cx) {
    return this.head ? this.renderHead(cx) : this.renderBody(cx);
  }

  // The body: the worker's chat (its terminal is the layout's own block beside it).
  renderBody(cx) {
    const want = activeTaskThread();
    // The temporary Chat block while the raw terminal pointer changes is
    // only a placeholder. Do not start, parse or render a nested Chat here.
    const t = theme();
    const status = (text, retry) => taskChatProblem(t, text, retry);
    if (want?.mode === "terminal" || want?.metadataError) {
      // Retire a previous task's Chat even while this body is only a
      // placeholder. Its cleanup is not awaited by the terminal controller.
      if (this.entity && (bodyId(want) !== bodyId(this.cur) || want.metadataError) && !this.swapping) {
        this.swapping = true;
        cx.timer.after(0, cx => cx.spawn(async cx => this.swap(want, cx)));
      }
      if (want.mode === "terminal") return status(shared("tasks.thread.termreq") ? "Opening Terminal…" : "Terminal unavailable. Retry from the task header.");
    }
    if (want?.metadataError) return status("Task Chat unavailable: " + want.metadataError, (_e, cx) => cx.spawn(async () => {
      await openWorkerView(want, { mode: "chat" });
    }));
    const retry = this.swapError && (want?.chatAttempt !== this.cur?.chatAttempt || want?.at !== this.cur?.at);
    if ((bodyId(want) !== bodyId(this.cur) || retry || this.cur?.metadataError) && !this.swapping) {
      this.swapping = true;
      cx.timer.after(0, (cx) => cx.spawn(async (cx) => this.swap(want, cx)));
    }
    if (this.entity && bodyId(want) === bodyId(this.cur) && inner.chat) inner.chat.taskView = want;
    if (this.swapError && selectionKey(want) === selectionKey(this.cur) && !retry)
      return status(this.swapError, () => showTaskMode(want, "chat"));
    // The model picker's Restart (shared "chat.restartreq"): a nested view isn't drawn again
    // when shared state changes, so the chat is asked to; it checks whether it's for it.
    const rr = shared("chat.restartreq");
    if (this.entity && rr?.at && rr.at !== this.restartReqAt) {
      this.restartReqAt = rr.at;
      const e = this.entity;
      cx.timer.after(0, (cx) => cx.notify(e));
    }
    if (!this.entity || bodyId(want) !== bodyId(this.cur))
      return status(want?.note ?? (want ? "Opening…" : "Pick a task to see its chat."));
    try {
      return v_flex().id("task-thread").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).child(this.entity);
    } catch {
      this.cur = want;
      this.swapError = "Chat could not be displayed.";
      cx.timer.after(0, () => taskChatFailed(want, "Chat could not be displayed."));
      return status(this.swapError, () => showTaskMode(want, "chat"));
    }
  }

  // The worker's report (herdr-task status) or a provider retry's line, under the title (as its
  // Tasks row): the words give way first, so the minutes never get cut off. While it waits on the
  // person it's frozen, its % at the end instead.
  reportLine(st, t) {
    const r = this.rec, addr = this.cur?.terminal;
    if (!r || r.state !== "running") return null;
    let text = null, end = null, paused = false;
    if (r.retry && r.retry.address === addr && !r.retry.over && st !== "blocked") {
      text = r.retry.due ? `${r.retry.reason} · Retry in ${Math.max(1, Math.ceil((r.retry.due - Date.now()) / 60000))}m` : `${r.retry.reason} · Retrying`;
    } else if (r.progress?.text) {
      const p = r.progress;
      text = p.text;
      paused = st !== "working";
      if (paused) end = typeof p.done === "number" ? `${p.done}%` : null;
      else if (estimated(p)) {
        const rem = Math.max(0, p.left - ((p.paused_at ?? Date.now()) - (p.at ?? Date.now())));
        const n = rem < 60000 ? 0 : Math.ceil(rem / 60000);
        end = n < 1 ? "<1 min" : n < 60 ? `~${n} min` : `~${Math.round(n / 60)} h`;
      }
    }
    if (!text) return null;
    return h_flex().id("thread-report").w_full().min_w(0).gap(4).items_center().text_size(TEXT.label).text_color(paused ? t.dim : t.muted)
      .child(div().min_w(0).truncate().child(text))
      .when(Boolean(end), (el) => el.child(div().flex_none().text_color(t.dim).child(`· ${end}`)));
  }

  renderHead(cx) {
    const want = activeTaskThread();
    scheduleTaskPanelReconcile(cx);
    if (this.selectTask(want) && this.recordLane) {
      const lane = this.recordLane, selection = this.selection;
      cx.timer.after(0, (cx) => {
        if (this.taskCurrent(lane, selection)) cx.spawn(async (cx) => this.loadTask(want?.terminal, cx));
      });
    }
    // The artifact child requests a read through its one header owner. No
    // child timer or new fallback; consume a scoped request once on invalidation.
    const requested = shared("tasks.thread.artifacts.refresh");
    if (requested?.selection === this.selection && requested.nonce !== this.artsRequest && this.recordLane) {
      this.artsRequest = requested.nonce;
      const lane = this.recordLane, selection = this.selection;
      cx.timer.after(0, cx => this.refreshTask(lane, selection, cx, true));
    }
    // The task's record, again every 3 s while a worker shows (12 s on another machine).
    if (!this.polling) {
      this.polling = true;
      cx.timer.every(3000, (cx) => {
        const active = activeTaskThread();
        const addr = active?.terminal, key = active?.key;
        const remote = addr ? addr.includes("/") : Boolean(key?.machine);
        const replaced = selectionKey(active) !== this.selection;
        if (replaced || (addr || key) && (!remote || ++this.ticks % 4 === 0)) cx.spawn(async (cx) => this.loadTask(addr, cx));
        // Its minutes left count down: a redraw every 30 s while it reports some.
        if ((this.rec?.progress || this.rec?.usage) && (this.redraws = (this.redraws ?? 0) + 1) % 10 === 0) cx.notify();
      });
    }
    const t = theme();
    const addr = want?.terminal ?? null;
    const k = addr && !want?.historical ? terminals().find((x) => x.address === addr) : null;
    const st = addr && !want?.historical ? this.status(addr) : null;
    const live = !want?.historical && Boolean(want?.key && liveTaskTerminal(k, want.key, want));
    const term = terminalShown();
    // The worker ended (or none shows) while its terminal was up: back to its chat, which stays to read.
    if (term && (!live || find(layout(), TERM)?.content?.terminal !== addr || taskTerminalBinding(want) && !exactTaskTerminal(want)) && !this.busy && !shared("tasks.thread.termreq")) cx.timer.after(0, () => { if (selectionKey(activeTaskThread()) === selectionKey(want) && !shared("tasks.thread.termreq")) showWorkerChat(); });
    // The chat's own way to the terminal (requestWorkerTerminal()).
    const rq = shared("tasks.thread.termreq");
    if (rq?.identity === wantId(want) && rq.selection === want?.at && !live) cx.timer.after(0, () => { if (selectionKey(activeTaskThread()) === selectionKey(want) && sameValue(shared("tasks.thread.termreq"), rq)) showWorkerChat(); });
    const requestKey = rq && JSON.stringify([rq.nonce ?? null, rq.at]);
    if (!this.busy && rq && requestKey !== this.termReqAt && rq.identity === wantId(want) && rq.selection === want?.at && rq.terminal === addr && live) {
      this.termReqAt = requestKey;
      cx.timer.after(0, (cx) => {
        if (sameValue(shared("tasks.thread.termreq"), rq)) this.toTerminal(addr, cx);
      });
    }
    // The second row, one switcher: Chat, Terminal (dim when the worker has ended), then the task's own views.
    const shownNow = this.busy ? TERM : find(layout(), BODY)?.active ?? CHAT;
    const selection = this.selection, sameSelection = () => selectionKey(activeTaskThread()) === selection;
    const pick = child => () => { if (sameSelection()) showTaskMode(want, child.slice("tasks-thread-".length)); };
    const found = shared("tasks.thread.pr"), recordSource = this.recordLane?.good?.data.source;
    const hasPr = Boolean(this.rec?.pr) || (found?.selection === selection && sameValue(found?.recordSource, recordSource) && found?.branch === this.rec?.branch && Boolean(found.number));
    // A transient failure doesn't switch the selected PR tab away.
    if (shownNow === PR && !hasPr && this.recordLane?.phase === "ready" && this.rec)
      cx.timer.after(0, () => { if (sameSelection()) showWorkerChat(); });
    const segs = [
      { key: "chat", label: "Chat", on: shownNow === CHAT, fn: () => { if (sameSelection()) showWorkerChat(); } },
      { key: "term", label: "Terminal", on: shownNow === TERM, dead: !live, fn: () => { if (sameSelection()) showTaskMode(want, "terminal"); } },
      // No Files or Changes (SHEP-143): the space's side panels show those; a task's changes are its pull request's.
      ...(hasPr || shownNow === PR ? [{ key: "pr", label: "Pull request", on: shownNow === PR, fn: pick(PR) }] : []),
      // What its agent made (mods/task-artifacts): always there, counted once it has some.
      ...(find(layout(), ARTIFACTS) && addonOn("artifacts") ? [{ key: "artifacts", label: this.artsLabel(want), on: shownNow === ARTIFACTS, fn: pick(ARTIFACTS) }] : []),
      // The task's own browser, watched live (mods/task-browser), when the layout has it.
      ...(find(layout(), BROWSER) && addonOn("browser") ? [{ key: "browser", label: "Browser", on: shownNow === BROWSER, fn: pick(BROWSER) }] : []),
    ];
    // Three rows on one left edge (EDGE): a slim bar (‹ Tasks; base, Accept), the task (its
    // dot, id and title, and under them what its agent is doing), then the switcher.
    // Their height is the "tasks-thread-head" block's size in layouts/shepherdr.json (127): keep them in step.
    return v_flex().id("thread-head-rows").size_full().pt(8).pb(12).gap(12).bg(t.background).border_b(1).border_color(t.border)
      .child(v_flex().flex_none().gap(8)
        .child(this.barRow(t, st, addr))
        .child(this.taskBlock(t, { want, st, addr })))
      .child(h_flex().id("thread-views").flex_none().px(EDGE).overflow_x_scroll()
        .child(this.switcher(t, segs)));
  }

  // "Artifacts", with how many once the shown task has some ("Artifacts 3").
  artsLabel(want) {
    const a = shared("tasks.thread.artifacts");
    const n = a && want && a.selection === selectionKey(want) ? a.list?.length ?? 0 : 0;
    return n ? `Artifacts ${n}` : "Artifacts";
  }

  // The slim bar: ‹ Tasks back to the list on the left (its chevron on the shared edge, its hover
  // reaching past it), and on the right the task's base and Accept
  // (no Pin: the task's row menu pins it, SHEP-62).
  barRow(t, st, addr) {
    const usage = this.taskUsage();
    const lane = this.recordLane, selection = this.selection, token = lane?.authority(), evidence = lane?.good?.data;
    const ready = this.acceptable(st, addr), document = planningRow(this.rec);
    const documentAction = planningActionLabel(document, ready);
    const viewDocument = documentAction && token && evidence?.stamp && !this.cur?.folderCollision;
    return h_flex().id("thread-bar").h(24).flex_none().pl(EDGE - 6).pr(EDGE).gap(4).items_center()
      .child(h_flex().id("thread-back").h(24).pl(2).pr(8).gap(2).flex_none().items_center().rounded(RADIUS.control).cursor_pointer()
        .text_size(TEXT.label).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); if (selectionKey(activeTaskThread()) === selection) backToTasks(); })
        .child(svg("mods/workspace-chrome/chevron-left.svg").size(14).flex_none())
        .child("Tasks"))
      .child(div().flex_1())
      .when(Boolean(usage), (el) => el.child(div().id("thread-usage").flex_shrink_1().min_w(0).truncate().text_size(TEXT.label).text_color(t.dim).child(usage)))
      // A task's own base (herdr-task add --base), where it merges into; the folder's default isn't shown.
      .when(Boolean(this.rec?.base_set && this.rec?.base), (el) => el.child(div().id("thread-base").flex_shrink(1000).min_w(0).max_w(160).truncate().pr(4)
        .text_size(TEXT.label).text_color(t.muted).child(`→ ${this.rec.base}`)))
      .when(Boolean(lane), el => el.child(refreshButton("thread-refresh", "Refresh task record", t,
        (_e, cx) => this.refreshTask(lane, selection, cx), (e, cx) => {
          if (["enter", "space"].includes(e.keystroke)) { cx.stop_propagation(); this.refreshTask(lane, selection, cx); }
        })))
      // Review: the header's one primary button, opens the Accept card (its Accept merges first when there's something to merge).
      .when(ready || viewDocument, (el) => el.child(button("thread-accept",
        this.accepting ? "Accepting…" : documentAction ?? "Review",
        { kind: ready ? "primary" : "plain", disabled: this.accepting, onClick: (_e, cx) => this.accept(cx, lane, selection, token, evidence, Boolean(documentAction)) })))
      .when(Boolean(token && evidence?.closeStamp && !this.cur?.folderCollision), (el) => el.child(button("thread-close", "Close task…",
        { kind: "plain", onClick: (_e, cx) => this.closeTask(cx, lane, selection, token, evidence) })));
  }

  taskUsage() {
    const r = this.rec;
    // Use the list's status rules, not the selected worker alone (another worker/helper may be busy).
    const ts = r ? terminals().filter(k => liveTaskTerminal(k, { machine: r.machine, slug: r.slug, id: r.id }, r)) : [];
    const shown = new Map(agents().map((a) => [a.address, a]));
    const liveInfo = (k) => ({ address: k.address, status: shown.get(k.address)?.status ?? (typeof k.status === "string" ? k.status : null),
      role: k.labels?.["herdr.role"] ?? "worker", turn: k.turn, since: k.status_ms, created: k.created_ms });
    const isHelper = (k) => ["reviewer", "helper"].includes(k.labels?.["herdr.role"]) && !!k.parent;
    const live = ts.filter((k) => !isHelper(k)).map(liveInfo);
    const machine = r?.machine ?? null;
    const layout = machines().find(x => (x.name ?? null) === machine)?.layout;
    const available = machine == null || (layout != null && !["loading", "unavailable"].includes(layout));
    const helpers = r ? taskHelpers(terminals(), { machine, slug: r.slug, id: r.id }, r, live, { shown, available }) : [];
    const section = r ? place({ machine: r.machine }, r, { live, helpers }).section : null;
    return usageLabel(usageOf(r?.usage, section, live));
  }

  // The task: its status dot (as its Tasks row, Needs you with its halo) beside the title line,
  // the id (the list's monospace) and title; under them what its agent says it's doing, with the
  // minutes left ("Fixing the two failing tests · ~6 min"), on the title's left edge. No agent
  // logo or name: the chat input's model button says which agent it is. Both lines always keep
  // their height, so nothing jumps as reports come and go.
  taskBlock(t, { want, st, addr }) {
    const lane = this.recordLane;
    const detail = lane && refreshDetail("thread-refresh-detail", [{ key: "record", ...lane.status }], t);
    const report = detail ? detail.h(16).max_h(16).mx(0).my(0).p(0).border_color(t.background).bg(t.background)
      : lane?.good && !this.rec ? div().text_size(TEXT.label).text_color(t.dim).child("Task record no longer exists.")
      : want?.folderCollision ? div().text_size(TEXT.label).text_color(t.dim).child("Multiple task lists — task actions unavailable.") : this.reportLine(st, t);
    const title = this.rec?.title ?? want?.title ?? "";
    return h_flex().id("thread-task").flex_none().px(EDGE).gap(8).items_start().text_color(t.foreground)
      .child(h_flex().w(16).h(22).flex_none().items_center().justify_center().child(this.dot(st, addr)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().h(22).min_w(0).gap(8).items_center()
          .when(Boolean(want?.task), (el) => el.child(div().flex_none().font_family(ID_FONT).text_size(TEXT.label).text_color(t.dim).child(want.task)))
          .child(div().id("thread-title").flex_1().min_w(0).truncate().text_size(TEXT.title).font_medium().child(title)))
        .child(h_flex().h(16).min_w(0).items_center()
          .child(div().flex_1().min_w(0).when(Boolean(report), (el) => el.child(report)))));
  }
}
