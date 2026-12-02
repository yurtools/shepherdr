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
import { shared, setShared, run, theme, exec, appHome, home, readTextFile, writeTextFile, notify, layout, openOverlay, machines } from "herdr";
import { terminals, agents } from "./live.js";
import { taskDot, ownProgress, estimated } from "./dot.js";
import { busyAgain, onIt, readyWait, place, usageOf, usageLabel, USAGE_FILE } from "./core/tasks.js";
import { button, segmented, TEXT, RADIUS, toast, plainError } from "./ui.js";
import { on as addonOn } from "./addons.js";
import { artifactCli } from "./artview.js";
import { GREP, publishedIds, taskArtifacts } from "./core/task-artifacts.js";
import { SH } from "./core/paths.js";
import { dirs } from "./dirs.js";
import { openWorkerView, showTaskMode, reconcileTaskPanel, checkedTaskCore } from './task-view.js';
import { activeTaskThread, threadIdentity, updateTaskThread } from './task-thread-state.js';
import { liveTaskTerminal, taskOwner, sameFeatureBinding } from './core/task-owner.js';
import { taskHelpers } from './core/task-helpers.js';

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
async function pointTerm(addr, cx) {
  const path = `${appHome()}/layouts/${shared("layout")}.json`;
  for (let i = 0; ; i++) {
    const text = await readTextFile(path);
    const tree = JSON.parse(text ?? "null"), body = find(tree, BODY);
    if (!body) throw new Error("This layout has no task terminal.");
    const node = { id: TERM, type: "block", content: { terminal: addr } };
    const at = body.children.findIndex((c) => c.id === TERM);
    if (at < 0) body.children.push(node); else body.children[at] = node;
    try { await writeTextFile(path, JSON.stringify(tree, null, 2), text); break; }
    catch (e) { if (i >= 2) throw e; }
  }
  for (let i = 0; i < 30 && find(layout(), TERM)?.content?.terminal !== addr; i++) await new Promise((r) => cx.timer.after(100, () => r()));
  if (find(layout(), TERM)?.content?.terminal !== addr) throw new Error("Herdr didn't load the layout with this terminal.");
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
    this.swapping = false;
    this.rec = null;       // the shown worker's task record (its list file's entry), or null
    this.accepting = false;
    this.ticks = 0;
  }

  // Reads its task's record again (cheap: one small file; another machine's less often).
  async loadTask(addr, cx) {
    const cur = this.cur;
    // A terminal gone from the core has no labels left: the task's key, as the list sent it.
    const k = cur?.key || null;
    let rec = null;
    if (k) {
      if(cur.featureOwner) {
        try{await checkedTaskCore(k.machine,cur.featureOwner);}
        catch{
          if(this.cur===cur&&wantId(activeTaskThread())===wantId(cur)){
            this.rec=null;if(this.head)inner.task=null;run("layout.select",{stack:BODY,child:CHAT});cx.notify();
          }
          return;
        }
      }
      let text, sample;
      if (k.machine) {
        // Same existing remote read, with the host's small aggregate cache appended.
        const script = SH + 'cat "$SHEP_TASKS/$1.json"' + (this.head ? `; printf '\n@@usage@@\n'; cat "$SHEP_TASKS/${USAGE_FILE}" 2>/dev/null || true` : "");
        const result = await exec("sh", ["-c", script, "sh", k.slug], { on: k.machine }).catch(() => null);
        if (!result || result.code !== 0) { if (this.cur === cur) { if (this.head) inner.task = null; cx.notify(); } return; }
        [text, sample] = (result?.stdout ?? "").split("\n@@usage@@\n", 2);
      } else {
        [text, sample] = await Promise.all([
          readTextFile(`${dirs().tasks}/${k.slug}.json`).catch(() => null),
          this.head ? readTextFile(`${dirs().tasks}/${USAGE_FILE}`).catch(() => null) : null,
        ]);
      }
      try {
        const d = JSON.parse(text || "null");
        const t = d?.tasks?.find((x) => x.id === k.id);
        rec = t && d.folder === k.folder && taskOwner([{ id: cur.space, machine: k.machine }], k.machine, t.space) && (t.feature ?? null) === (cur.feature ?? null) && sameFeatureBinding(t.featureOwner,cur.featureOwner) ? { ...t, slug: k.slug, folder: d.folder, machine: k.machine, ref: cur.task } : null;
      } catch {}
      if(rec?.featureOwner)try{await checkedTaskCore(k.machine,rec.featureOwner);}catch{rec=null;}
      if (rec && this.head) {
        try { rec.usage = JSON.parse(sample || "null")?.[`${k.slug}#${k.id}`] ?? null; } catch { rec.usage = null; }
      }
    }
    if (this.cur !== cur || wantId(activeTaskThread()) !== wantId(cur)) return;
    // Where the task's side views look (taskwhere.js): its worktree, else its list's folder.
    if (this.head) {
      inner.task = rec ? { record: rec, terminal: addr, key: k } : null;
      const w = rec ? { identity: wantId(cur), terminal: addr, ref: rec.ref, folder: rec.worktree || rec.folder || null, machine: rec.machine ?? null,
        branch: rec.branch ?? null, base: rec.base ?? null, start: rec.start ?? null, pr: rec.pr ?? null } : null;
      if (JSON.stringify(w) !== JSON.stringify(shared("tasks.thread.where") ?? null)) setShared("tasks.thread.where", w);
    }
    if (JSON.stringify(rec) !== JSON.stringify(this.rec)) { this.rec = rec; cx.notify(); }
    if (this.head && rec && find(layout(), ARTIFACTS) && addonOn("artifacts")) this.loadArts(rec, addr, cx);
  }

  // Its artifacts (core/task-artifacts.js, as the web's Artifacts tab finds them): its folder's list (herdr-artifact,
  // on its machine), and what its agents' chat logs say they published (grep there), for shared
  // "tasks.thread.artifacts" = { terminal, ref, machine, list: [{ id, title, v, at, proof }] }: the header counts
  // them, mods/task-artifacts lists them. Again every ARTS_EVERY while the task shows; at once for another task.
  async loadArts(rec, addr, cx) {
    const cur = this.cur;
    const key = `${rec.machine ?? ""}|${rec.folder}|${rec.ref}`;
    if (this.artsBusy || (this.artsKey === key && Date.now() - this.artsAt < ARTS_EVERY)) return;
    this.artsBusy = true;
    try {
      const on = rec.machine ?? null;
      const out = await artifactCli(on, ["list", "--folder", rec.folder]).catch(() => null);
      const arts = Array.isArray(out?.artifacts) ? out.artifacts : [];
      const logs = (Array.isArray(rec.agents) ? rec.agents : []).map((a) => a.log).filter((x) => typeof x === "string");
      const said = logs.length ? await exec("grep", ["-ohE", GREP, ...logs], on ? { on } : {}).catch(() => null) : null;
      const ids = taskArtifacts(arts, { ref: rec.ref, folder: rec.folder, machine: null, agents: rec.agents, proof: rec.proof?.id ?? null }, publishedIds(said?.stdout));
      const list = ids.map((id) => arts.find((a) => a.id === id)).map((a) => ({ id: a.id, title: a.title, v: a.version, at: a.at, proof: a.id === rec.proof?.id }));
      const v = { identity: wantId(cur), terminal: addr ?? null, ref: rec.ref, machine: on, key: cur?.key ?? null, folder: rec.folder, space: rec.space ?? null, list };
      if (this.cur === cur && wantId(activeTaskThread()) === wantId(cur) && this.rec?.ref === rec.ref && this.rec?.folder === rec.folder && (this.rec?.machine ?? null) === on && JSON.stringify(v) !== JSON.stringify(shared("tasks.thread.artifacts") ?? null)) setShared("tasks.thread.artifacts", v);
      this.artsKey = key;
      this.artsAt = Date.now();
    } finally {
      this.artsBusy = false;
    }
    cx.notify();
  }

  // Ready and nothing in the way (as the list's Ready group): not asking, no problem, not already merging, not
  // back at work.
  acceptable(st, addr) {
    const r = this.rec;
    return Boolean(r && r.state === "ready" && !r.attention && st !== "blocked" && !readyWait(r, this.cur?.historical ? [] : [addr]))
      && !this.again(st, addr);
  }

  // Its worker took up work again since it said ready (core/tasks.js busyAgain()): Working, no Accept.
  again(st, addr) {
    const r = this.rec, k = addr && !this.cur?.historical ? terminals().find((x) => x.address === addr) : null;
    return Boolean(r && k) && busyAgain(r, [{ address: addr, status: st, turn: k.turn, role: k.labels?.["herdr.role"] ?? "worker" }]);
  }

  // Accept shows what you approve first: the Accept card (mods/accept-card) runs herdr-task
  // accept from its own Accept; the header reads the task again on its timer.
  accept(_cx) {
    const r = this.rec;
    if (!r || wantId(this.cur) !== wantId(activeTaskThread())) return;
    openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 640, height: 640,
      props: { ref: r.ref, folder: r.folder, machine: r.machine ?? null, title: r.title, featureOwner:r.featureOwner, key:`${r.slug}#${r.id}`, feature:r.feature,space:r.space } });
  }

  // Another worker asked for: the old chat is closed and released, a new one made for it.
  async swap(want, cx) {
    const old = this.entity, oldChat = inner.chat;
    this.entity = null;
    inner.chat = null;
    if (old) {
      try { await oldChat?.close(cx); } catch {}
      old.release();
    }
    if (wantId(activeTaskThread()) !== wantId(want)) { this.cur = null; this.swapping = false; cx.notify(); return; }
    this.cur = want;
    this.rec = null;
    this.loadTask(want?.terminal, cx);
    if (want?.terminal) this.entity = cx.new(this.Chat, { inner: true, thread: true, terminal: want.terminal, task: want.task, title: want.title,
      log: want.log ?? null, key: want.key ?? null, historical: want.historical, feature: want.feature, taskView: want });
    this.swapping = false;
    cx.notify();
  }

  async close(cx) {
    if (!this.head) await inner.chat?.close(cx);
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
    const want = activeTaskThread();
    if (this.busy || !want || want.historical || want.terminal !== addr) return;
    updateTaskThread(want, { mode: "terminal" });
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (find(layout(), TERM)?.content?.terminal !== addr) await pointTerm(addr, cx);
        if (wantId(activeTaskThread()) === wantId(want) && activeTaskThread()?.mode === "terminal") {
          setShared("tasks.thread.termreq", null);
          updateTaskThread(want, { mode: 'terminal' });
          run("layout.select", { stack: BODY, child: TERM });
          run("pane.focus", { terminal: addr });
        }
      } catch (e) {
        toast({ title: "Terminal didn't open", body: plainError(e), level: "error" });
      }
      this.busy = false;
      cx.notify();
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
    if (wantId(want) !== wantId(this.cur) && !this.swapping) {
      this.swapping = true;
      cx.timer.after(0, (cx) => cx.spawn(async (cx) => this.swap(want, cx)));
    }
    // The model picker's Restart (shared "chat.restartreq"): a nested view isn't drawn again
    // when shared state changes, so the chat is asked to; it checks whether it's for it.
    const rr = shared("chat.restartreq");
    if (this.entity && rr?.at && rr.at !== this.restartReqAt) {
      this.restartReqAt = rr.at;
      const e = this.entity;
      cx.timer.after(0, (cx) => cx.notify(e));
    }
    const t = theme();
    return this.entity && wantId(want) === wantId(this.cur)
      ? v_flex().id("task-thread").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).child(this.entity)
      : v_flex().id("task-thread").size_full().items_center().justify_center().px(18).bg(t.background).text_size(TEXT.label).text_color(t.dim)
        .child(want?.note ?? (want ? "Opening…" : "Pick a task to see its chat."));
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
    if (shared("tasks.thread.displayed") !== wantId(want) || (!shared("tasks.thread.bySpace") && shared("tasks.thread")?.key)) cx.timer.after(0, () => reconcileTaskPanel());
    if (wantId(want) !== wantId(this.cur)) {
      this.cur = want;
      this.rec = null;
      inner.task = null;
      cx.timer.after(0, (cx) => cx.spawn(async (cx) => this.loadTask(want?.terminal, cx)));
    }
    // The task's record, again every 3 s while a worker shows (12 s on another machine).
    if (!this.polling) {
      this.polling = true;
      cx.timer.every(3000, (cx) => {
        const addr = this.cur?.terminal, key = this.cur?.key;
        const remote = addr ? addr.includes("/") : Boolean(key?.machine);
        if ((addr || key) && (!remote || ++this.ticks % 4 === 0)) cx.spawn(async (cx) => this.loadTask(addr, cx));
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
    if (term && (!live || find(layout(), TERM)?.content?.terminal !== addr) && !this.busy && !shared("tasks.thread.termreq")) cx.timer.after(0, () => { if (wantId(activeTaskThread()) === wantId(want)) showWorkerChat(); });
    // The chat's own way to the terminal (requestWorkerTerminal()).
    const rq = shared("tasks.thread.termreq");
    if (rq?.identity === wantId(want) && !live) cx.timer.after(0, () => { if (wantId(activeTaskThread()) === wantId(want) && shared("tasks.thread.termreq")?.at === rq.at) showWorkerChat(); });
    if (!this.busy && rq && rq.at !== this.termReqAt && rq.identity === wantId(want) && rq.terminal === addr && live) {
      this.termReqAt = rq.at;
      cx.timer.after(0, (cx) => this.toTerminal(addr, cx));
    }
    // The second row, one switcher: Chat, Terminal (dim when the worker has ended), then the task's own views.
    const shownNow = this.busy ? TERM : find(layout(), BODY)?.active ?? CHAT;
    const pick = (child) => () => showTaskMode(want, child.slice("tasks-thread-".length));
    const hasPr = Boolean(this.rec?.pr) || (addr && shared("tasks.thread.pr")?.identity === wantId(want));
    // Pull request only once the task has one; shown while it lost it, back to its chat.
    if (shownNow === PR && !hasPr && this.rec) cx.timer.after(0, () => showWorkerChat());
    const segs = [
      { key: "chat", label: "Chat", on: shownNow === CHAT, fn: () => showWorkerChat() },
      { key: "term", label: "Terminal", on: shownNow === TERM, dead: !live, fn: (cx) => this.toTerminal(addr, cx) },
      // No Files or Changes (SHEP-143): the space's side panels show those; a task's changes are its pull request's.
      ...(hasPr ? [{ key: "pr", label: "Pull request", on: shownNow === PR, fn: pick(PR) }] : []),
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
    const n = a && want && a.identity === wantId(want) ? a.list.length : 0;
    return n ? `Artifacts ${n}` : "Artifacts";
  }

  // The slim bar: ‹ Tasks back to the list on the left (its chevron on the shared edge, its hover
  // reaching past it), and on the right the task's base and Accept
  // (no Pin: the task's row menu pins it, SHEP-62).
  barRow(t, st, addr) {
    const usage = this.taskUsage();
    return h_flex().id("thread-bar").h(24).flex_none().pl(EDGE - 6).pr(EDGE).gap(4).items_center()
      .child(h_flex().id("thread-back").h(24).pl(2).pr(8).gap(2).flex_none().items_center().rounded(RADIUS.control).cursor_pointer()
        .text_size(TEXT.label).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); backToTasks(); })
        .child(svg("mods/workspace-chrome/chevron-left.svg").size(14).flex_none())
        .child("Tasks"))
      .child(div().flex_1())
      .when(Boolean(usage), (el) => el.child(div().id("thread-usage").flex_shrink_1().min_w(0).truncate().text_size(TEXT.label).text_color(t.dim).child(usage)))
      // A task's own base (herdr-task add --base), where it merges into; the folder's default isn't shown.
      .when(Boolean(this.rec?.base_set && this.rec?.base), (el) => el.child(div().id("thread-base").flex_shrink(1000).min_w(0).max_w(160).truncate().pr(4)
        .text_size(TEXT.label).text_color(t.muted).child(`→ ${this.rec.base}`)))
      // Review: the header's one primary button, opens the Accept card (its Accept merges first when there's something to merge).
      .when(this.acceptable(st, addr), (el) => el.child(button("thread-accept", this.accepting ? "Accepting…" : "Review",
        { kind: "primary", disabled: this.accepting, onClick: (_e, cx) => this.accept(cx) })));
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
    const report = this.reportLine(st, t);
    const title = want?.title ?? this.rec?.title ?? "";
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
