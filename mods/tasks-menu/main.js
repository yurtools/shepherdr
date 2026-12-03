// The Tasks panel's small menus (mods/tasks), as popups at the pointer in the look of Herdr's
// own menu. props().menu:
//   "group"   the header's ⋯: group the list For you, by space or by status (shared "tasks.group",
//             kept; props().current, the panel's grouping now: core/tasks.js groupNow)
//   "filter"  the filter row's More: the statuses that don't get a chip of their own;
//             props().items = [{ key, label, count }], props().current = selected keys. Each pick
//             sends the full selection as shared "tasks.filterreq" = { keys, at }; the menu stays open.
//   "row"     a task row's right-click: Pin or Unpin (props().on) the task props().key, in shared
//             "tasks.pinned" (mods/tasks keeps the same list). A task not started yet (props().status
//             todo, queued or scheduled) also starts later (SHEP-38): herdr-task edit --in / --at on
//             props().machine, folder and ref; a scheduled one Start now and Unschedule. What herdr-task
//             refuses shows as a toast.
// ↑/↓ move, Enter picks, Esc closes.

import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared, exec, appHome, spaces } from "herdr";
import { menuRow, heading, toast, TEXT } from "./ui.js";
import { taskMenu } from "./core/menus.js";
import { normalizeFilters, toggleFilter } from "./core/task-filters.js";
import { scopedTaskCommand } from "./task-command.js";
import { settle } from "./core/pending.js";
import { verifyTaskAction, machineAvailable, ROW_LEASE } from "./task-snapshot.js";
import { taskOwner } from "./core/task-owner.js";

// Shepherdr's GROUP_WORDS (core/tasks.js GROUP_BY).
const GROUPS = [{ key: "you", label: "For you" }, { key: "space", label: "Space" }, { key: "status", label: "Status" }];

// The menu's sections, each a title (or none), its items, which is checked and what a pick does.
function sections(selected) {
  const p = props() ?? {};
  if (p.menu === "row") return rowSections(p);
  if (p.menu === "filter") return [{ title: null, items: p.items ?? [], current: selected }];
  const current = GROUPS.some((g) => g.key === p.current) ? p.current : "you";
  return [{ title: "Group by", items: GROUPS, current, pick: (key) => setShared("tasks.group", key) }];
}

// A row's menu (core/menus.js taskMenu, the web's too): its sections between the lines, a heading
// over Start later's times. Other time… is the web's (a typed time): here the Assistant does that.
const leaseCurrent = p => !!p.lease && !!p.guard && shared(ROW_LEASE)?.nonce === p.lease.nonce
  && shared(ROW_LEASE)?.expiresAt === p.lease.expiresAt && Date.now() < p.lease.expiresAt && machineAvailable(p.machine);
const isPin = it => it.id === "pin" || it.id === "unpin";

function rowSections(p) {
  const out = [];
  let cur = null;
  for (const it of taskMenu({ pinned: p.on, status: p.status ?? null })) {
    if (it.typed) continue;
    if (it.sep || it.heading || !cur) out.push(cur = { title: it.heading ? (p.status === "scheduled" && p.sub ? `${it.heading} · ${p.sub}` : it.heading) : null,
      checks: false, current: null, items: [] });
    if (it.sep || it.heading) continue;
    cur.items.push({ key: `${it.id}:${cur.items.length}`, label: it.label, at: it.at, in: it.in, id: it.id, disabled: !isPin(it) && !leaseCurrent(p),
      icon: it.icon === "play" ? "mods/tasks/play.svg" : `mods/workspace-chrome/${it.icon}.svg` });
  }
  return out.filter((s) => s.items.length);
}

async function rowPick(p, key, open, dispatch) {
  const it = rowSections(p).flatMap(s => s.items).find(x => x.key === key);
  if (!it || !open()) return;
  if (isPin(it)) {
    const v = shared("tasks.pinned");
    const rest = (Array.isArray(v) ? v : []).filter(k => k !== p.key);
    setShared("tasks.pinned", it.id === "unpin" ? rest : [...rest, p.key]);
    dispatch();
    return;
  }
  const current = () => open() && leaseCurrent(p);
  try {
    // The menu is a separate retained native view. Check the originating
    // lane's short-lived lease AND reread the exact owner-machine record.
    // No command is attempted for an expired/replaced/stale context.
    const verified = await verifyTaskAction(p.guard, current);
    if (!verified || !current()) throw new Error("The task changed or could not be verified. Refresh tasks and reopen the menu.");
    const { list, task } = verified;
    const allowed = taskMenu({ status: task.state }).some(x => x.id === it.id && x.at === it.at && x.in === it.in);
    const owner = task.queue?.space ?? task.space;
    if (!allowed || task.state !== p.status || list.machine !== (p.machine ?? null) || list.folder !== p.folder ||
        `${list.slug}#${task.id}` !== p.taskKey || `${list.prefix}-${task.id}` !== p.ref ||
        (owner && !taskOwner(spaces(), list.machine, owner)) || (it.id === "start-now" && !owner))
      throw new Error("The task action or its owner changed. Refresh tasks and reopen the menu.");
    // Consume before the first mutation. Repeated/retained menu callbacks
    // cannot dispatch twice; never retry a mutation through Refresh.
    setShared(ROW_LEASE, null);
    dispatch();
    const args = it.id === "start-now" ? ["start", p.ref, "--now"] : it.id === "unschedule" ? ["edit", p.ref, "--at", ""]
      : ["edit", p.ref, ...(it.in ? ["--in", it.in] : ["--at", it.at])];
    const cli = a => exec(`${appHome()}/mods/tasks/bin/herdr-task`, a);
    const r = task.featureOwner
      ? await scopedTaskCommand({ machine: list.machine, folder: list.folder, key: p.taskKey, featureOwner: task.featureOwner }, args)
      : await settle(cli, await cli([...(list.machine ? ["--on", list.machine] : []), ...args, "--json", "--folder", list.folder]));
    let out = null;
    try { out = JSON.parse(r.stdout || "null"); } catch {}
    if (r.code !== 0 || !out || out.error) throw new Error(out?.error || r.stderr?.trim() || "herdr-task refused it.");
  } catch (e) {
    if (open()) dispatch();
    toast({ level: "error", title: `Couldn't schedule ${p.ref}`, body: String(e?.message ?? e) });
  }
}

// Every item in order, with its section: ↑/↓ run through all of them.
const flat = (selected) => sections(selected).flatMap((s) => s.items.map((x) => ({ ...x, s })));

export default class TasksMenu extends View {
  init(_props, cx) {
    this.closed = false;
    this.choosing = false;
    this.selected = props()?.menu === "filter" ? normalizeFilters(props()?.current) : null;
    const s0 = sections(this.selected)[0];
    this.at = Math.max(0, flat(this.selected).findIndex((x) => x.s.title === s0?.title && (this.selected ? this.selected.includes(x.key) : x.key === s0?.current)));
    this.keyed = false; // the ↑/↓ highlight shows only once a key moved it: opening lights no row
    // The filter row draws More as open while this names an open More menu.
    if (props()?.menu === "filter") setShared("tasks.menuopen", props()?.overlay ?? true);
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  async close() {
    this.closed = true;
    const p = props();
    if (p?.lease && shared(ROW_LEASE)?.nonce === p.lease.nonce) setShared(ROW_LEASE, null);
    if (shared("tasks.menuopen") === props()?.overlay) setShared("tasks.menuopen", null);
  }

  choose(i) {
    if (this.closed || this.choosing) return;
    const x = flat(this.selected)[i];
    const p = props() ?? {};
    if (p.menu === "row") {
      if (!x) return;
      if (x.disabled) {
        toast({ level: "error", title: "Task action unavailable", body: "Refresh tasks and reopen the menu." });
        return;
      }
      this.choosing = true;
      const dismiss = () => { this.closed = true; closeOverlay(p.overlay); };
      void rowPick(p, x.key, () => !this.closed, dismiss);
      return;
    }
    if (this.selected && x) {
      this.selected = toggleFilter(this.selected, x.key);
      // Absolute selection, not a stream of toggle events: multiple clicks before a panel render
      // still arrive intact. A strictly newer timestamp also handles two picks in one millisecond.
      const at = Math.max(Date.now(), (shared("tasks.filterreq")?.at ?? 0) + 1);
      setShared("tasks.filterreq", { keys: this.selected, at });
      return;
    }
    if (x) x.s.pick(x.key);
    closeOverlay(props()?.overlay);
  }

  render(cx) {
    const t = theme();
    const n = flat(this.selected).length;
    let i = 0;
    return v_flex().id("tasks-menu").track_focus(this.handle).w_full().min_h(0).p(4).bg(t.popover).text_size(TEXT.body)
      .on_key_down((e, cx) => {
        if (e.key === "down" && n) this.at = (this.at + 1) % n;
        else if (e.key === "up" && n) this.at = (this.at + n - 1) % n;
        else if (e.key === "enter" || (this.selected && (e.key === "space" || e.key === " "))) this.choose(this.at);
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.stop_propagation();
        this.keyed = true;
        cx.notify();
      })
      .children(sections(this.selected).map((s, si) => v_flex().flex_none().when(si > 0, (el) => el.mt(4))
        .when(Boolean(s.title), (el) => el.child(div().px(8).child(heading(s.title))))
        .children(s.items.map((x) => this.item(x, s, i++, t)))));
  }

  // A 32 row (ui.js menuRow): its icon, the label, its count as the hint, a check on the current
  // pick (none in an action menu: checks false).
  item(x, s, i, t) {
    return menuRow(`tm-${x.key}`, x.label, { icon: x.icon ?? null, hint: x.count > 0 ? String(x.count) : null,
      check: s.checks === false ? null : this.selected ? this.selected.includes(x.key) : x.key === s.current,
      disabled: x.disabled, onClick: () => this.choose(i) })
      .when(this.keyed && i === this.at, (el) => el.bg(t.hover));
  }
}
