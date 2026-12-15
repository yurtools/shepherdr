import { BoundedWait, TIMEOUT, DISPOSED } from "./bounded-wait.js";
// Artifacts: recipes agents write to show the person something (a report, a board, a form; rarely
// a custom panel). Each folder's list is ~/.herdr/artifacts/<slug>.json on the machine the folder is on,
// changed only through the herdr-artifact CLI (bin/herdr-artifact), which agents use. This panel
// only shows them: a click opens one inside this sidebar (drill in, ‹ Artifacts back; see
// sidebar.js); a layout without that view opens it full window (artview.js), as chat cards and
// Ctrl+K do. Those are the only two ways. An artifact on another machine is pulled into this app
// (art-<machine>-<id>) as it opens. With All, every folder's show, each with its folder.
//
// The same mod is also the header over an artifact in the sidebar (props.head), that view's
// placeholder before one is picked (props.blank), and the title bar of an artifact window kept
// from before windows were cut (props.bar), so it can still be closed.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, readTextFile, watchFolder, home, theme, closeOverlay, openOverlay, props, shared, setShared } from "herdr";
import { note } from "./usage.js";
import { showInSidebar, backToList } from "./sidebar.js";
import { artifactCli as cli, showViewer, openViewer } from "./artview.js";
import { toast, plainError, TEXT, RADIUS } from "./ui.js";
import { dirs } from "./dirs.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { readDetail, observeDetail, sameValue } from "./detail-read.js";
import { rowPage } from "./core/recipe.js";
import { artifactOwnerIndex, spaceKey } from "./core/artifact-owner.js";
import { documentBadge, planningActionLabel } from "./core/accept.js";

const ICON = "mods/artifacts/artifacts.svg";
const OWNER_POLL = 30000;
const modOf = (machine, id) => (machine ? `art-${machine.replace(/[^A-Za-z0-9_-]+/g, "-")}-${id}` : `art-${id}`);

// The selected workspace, never the focused agent's folder. Two spaces may
// share a folder and one space may publish from several worktrees.
function where() {
  const space = spaces().find((s) => s.active);
  return space ? { space: space.id, machine: space.machine ?? null } : null;
}

export default class Artifacts extends View {
  init(_props, cx) {
    if (props()?.bar || props()?.head || props()?.blank) return;
    this.ctx = null;      // { space, machine }
    this.unassigned = 0;
    this.items = [];
    this.lane = null;
    this.closed = false;
    this.all = true;      // All folders on this machine, or This workspace only
    this.opening = null;
    // The search field (Shepherdr's "Filter artifacts"): by title or the task that made them, as
    // you type. Esc clears it; F gets to it while the list holds the keyboard.
    this.query = InputState.new({ placeholder: "Filter artifacts" });
    this.query.on("change", (_e, cx) => cx.notify());
    this.query.on("focus", (_e, cx) => { this.searching = true; cx.notify(); });
    this.query.on("blur", (_e, cx) => { this.searching = false; cx.notify(); });
    this.listFocus = cx.focus_handle();
    this.listScroll = ScrollHandle.new();
    this.page = 0;
    this.pageScope = null;
    if (!bound) {
      bound = true;
      try { cx.bind_keys([{ keystroke: "escape", action: "art_search_clear", context: "art_search > Input" }]); } catch {}
    }
    cx.timer.every(4000, (cx) => {
      const changed = this.scope();
      if (changed) cx.notify();
      // Local artifact changes already have a folder watch. Ownership changes
      // in task records need an occasional read too, not a full scan every 4s.
      if (this.lane && (changed || this.ctx.machine || this.all || this.scopedReadAt == null || Date.now() - this.scopedReadAt >= OWNER_POLL))
        cx.spawn(async (cx) => this.load(cx));
    });
    // "2h ago" moves on by the minute.
    cx.timer.every(60000, (cx) => cx.notify());
  }

  // All folders and This workspace are different scopes, as is another machine/space.
  // Reconcile on events as well as render; hidden copies may keep reading.
  scope() {
    if (this.closed) return false;
    const w = where(), key = JSON.stringify([w, this.all]);
    if (key === this.whereKey) return false;
    this.whereKey = key;
    this.lane?.dispose();
    this.ctx = w;
    this.lane = w ? new RefreshLane(key) : null;
    this.unassigned = 0;
    this.items = [];
    this.opening = null;
    this.page = 0;
    this.pageScope = null;
    this.scopedReadAt = null;
    return true;
  }

  current(lane, key) {
    return !this.closed && this.lane === lane && JSON.stringify([where(), this.all]) === key;
  }

  // One watch for the panel's life. A rejection marks the source stale and
  // backs off on the existing bounded wait cadence, not an unbounded loop.
  watch(cx) {
    if (this.watching || this.closed) return;
    this.watching = true;
    cx.spawn(async (cx) => {
      const wait = this.artifactWait = new BoundedWait();
      try {
        for (;;) {
          const failed = Symbol("watch failed");
          const path = dirs().artifacts;
          const open = () => {
            try { return watchFolder(path); } catch (e) { return Promise.reject(e); }
          };
          const got = await wait.next(cx, path, open, 5000, () => failed);
          if (got === DISPOSED) return;
          if (got === TIMEOUT) continue;
          if (got.value === failed) {
            if (!this.ctx?.machine && this.lane && this.current(this.lane, this.whereKey))
              this.lane.unavailable("Artifact folder watch stopped. Retrying.", this.changed(this.lane, this.whereKey, cx));
            const retry = await wait.next(cx, "watch retry", () => new Promise(() => {}), 5000);
            if (retry === DISPOSED) return;
            wait.clear();
            // Subscribe before the recovery read so changes during it aren't lost.
            wait.prepare(path, open);
          }
          if (!this.ctx?.machine) await this.load(cx);
        }
      } finally { wait.dispose(); this.watching = false; }
    });
  }

  close() { this.closed = true; this.artifactWait?.dispose(); this.lane?.dispose(); this.listScroll?.release(); }

  changed(lane, key, cx) {
    return ({ content, status, authority }) => {
      if (!this.current(lane, key)) return;
      if (content) {
        const data = lane.good?.data;
        this.items = data?.items ?? [];
        this.unassigned = data?.unassigned ?? 0;
        // Pane titles are updated only on actual content changes.
        const titles = { ...(shared("artifacts.titles") ?? {}) };
        let changed = false;
        for (const a of this.items) {
          if (a.document) continue;
          const m = modOf(this.ctx.machine, a.id), v = `${a.title} · v${a.version}`;
          if (titles[m] !== v) { titles[m] = v; changed = true; }
        }
        if (changed) setShared("artifacts.titles", titles);
      }
      if (content || status || authority) cx.notify();
    };
  }

  async readIndex(w, all, current, observe = () => {}) {
    const result = await readDetail(w.machine, "all", "", current, observe, all ? "documents" : null);
    if (!current() || !result.ok) return result;
    // Ownership proof is read independently from the artifact list. A task
    // may authoritatively own an older proof or a publication from a worktree.
    // Incomplete/unavailable task ownership is not permission to guess.
    const owner = all ? result : await readDetail(w.machine, "artifact-owners", "", current);
    if (!current()) return { ok: false, error: "Read replaced." };
    if (!owner.ok || !sameValue(result.link, owner.link)) {
      return { ok: false, error: "Artifact workspace ownership could not be verified. Refresh to retry." };
    }
    const known = new Set(spaces().filter(s => (s.machine ?? null) === w.machine).map(s => s.id));
    const items = [], ownerOf = all ? null : artifactOwnerIndex(owner.owners);
    const documents = (owner.documents ?? []).filter(doc => all || spaceKey(doc.space, w.machine) === w.space);
    const claims = new Map();
    for (const doc of documents) if (doc.proof) claims.set(doc.proof, claims.has(doc.proof) ? null : doc);
    let unassigned = 0;
    for (const a of result.items) {
      const owned = all ? null : ownerOf({ ...a, machine: w.machine });
      if (!all && !known.has(owned)) unassigned++;
      const doc = claims.get(a.id);
      if (doc && doc.folder === a.folder && (!a.taskKey || doc.key === a.taskKey)) continue;
      if (all || owned === w.space) items.push(a);
    }
    for (const doc of documents) items.push({ ...doc, id: `document:${doc.key}`, task: doc.ref, document: true });
    if (documents.length) items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    return { ...result, items, unassigned, ownerSource: all ? null : [owner.link, owner.source] };
  }

  async load(cx, manual = false) {
    const scopeChanged = this.scope(), lane = this.lane, key = this.whereKey, w = this.ctx;
    if (scopeChanged) cx.notify();
    if (!lane || !w) return;
    if (!w.machine) this.watch(cx);
    const all = this.all;
    if (!all && !w.machine) this.scopedReadAt = Date.now();
    const changed = this.changed(lane, key, cx);
    await lane.request(async ticket => {
      const current = () => this.current(lane, key) && lane.current(ticket);
      const result = await this.readIndex(w, all, current,
        (link, source) => observeDetail(lane, ticket, key, changed, link, source));
      if (!current() || !result.ok) return result;
      const data = { items: result.items, unassigned: result.unassigned ?? 0, ownerSource: result.ownerSource ?? null };
      const contentKey = JSON.stringify([data.items, data.unassigned]);
      return { ok: true, data, contentKey, authorityKey: JSON.stringify([contentKey, data.ownerSource]) };
    }, changed, { manual });
  }

  refresh(lane, key, cx) {
    if (this.current(lane, key)) cx.spawn(async (cx) => this.load(cx, true));
  }

  // Opening a list entry is an explicit navigation, not refresh. Check the
  // exact indexed row again, and fence the async viewer pull against switches.
  open(a, machine, cx, lane, key, token) {
    const current = () => this.current(lane, key) && lane?.permits(token);
    if (!current() || this.opening) return;
    const all = this.all, w = this.ctx, ownerSource = lane.good?.data?.ownerSource;
    if ((machine ?? null) !== w.machine || !this.items.includes(a)) return;
    const verify = async () => {
      if (!current()) return false;
      const r = await this.readIndex(w, all, current);
      return current() && r.ok && sameValue(r.items.find(row => row.id === a.id), a) &&
        (a.document || sameValue(lane.detailSource, [r.link, r.source]) && sameValue(r.ownerSource ?? null, ownerSource ?? null));
    };
    const opening = this.opening = { id: a.id, lane };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (!await verify() || !current()) {
          toast({ title: "Artifact changed", body: "Refresh the list and open it again.", level: "error" }); return;
        }
        if (a.document) {
          openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 700, height: 670,
            props: { ...a, readDocument: true } });
          return;
        }
        note("view", { view: "artifact", artifact: a.id });
        await openViewer({ ...a, machine }, null, async (view, stillCurrent) => {
          if (!await showInSidebar(view, stillCurrent) && stillCurrent()) await showViewer(view, stillCurrent);
        }, { current, verify, matches: record => record.id === a.id && record.folder === a.folder &&
          record.version === a.version && (record.created ?? null) === (a.created ?? null) && record.title === a.title &&
          (all || spaceKey(record.space, machine) === w.space) });
      } finally {
        if (this.opening === opening) { this.opening = null; cx.notify(); }
      }
    });
  }

  render(cx) {
    const bar = props()?.bar;
    if (bar) return this.titleBar(bar);
    if (props()?.head) return this.viewHead(cx);
    if (props()?.blank) return this.blankView();
    if (this.scope() && this.lane) cx.spawn(async (cx) => this.load(cx));
    const t = theme(), lane = this.lane, key = this.whereKey, token = lane?.authority();
    const detail = lane && refreshDetail("art-refresh-detail", [{ key: "list", ...lane.status }], t);
    const empty = lane?.good && !this.items.length;
    const q = this.query.value().trim();
    // Read the host lists once per draw, not once per row on a large list.
    const machine = this.ctx?.machine ?? null;
    const people = new Map(agents().map(a => [a.address, a.program?.name]));
    const space = spaces().find(s => s.active), tabs = new Set(space?.tabs.map(x => x.id) ?? []);
    const openMods = new Set(panes().filter(p => tabs.has(p.tab)).map(p => p.mod));
    const view = { machine, people, openMods, shown: shared("artifacts.view")?.mod, lane, key, token, homePath: home() };
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = words.length ? this.items.filter(a => this.found(a, words, view)) : this.items;
    const scope = JSON.stringify([key, q]);
    if (this.pageScope !== scope) { this.pageScope = scope; this.page = 0; this.listScroll?.scroll_to_item(0); }
    const page = rowPage(shown, this.page);
    if (page.page !== this.page) { this.page = page.page; this.listScroll?.scroll_to_item(0); }
    return v_flex().id("artifacts").size_full().min_h(0).rounded(RADIUS.card).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(TEXT.body)
      .child(h_flex().h(42).flex_none().pl(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Artifacts"))
        .child(div().flex_1().min_w(0).truncate().text_size(TEXT.label).text_color(t.dim).child(this.all ? "All folders" : "This workspace"))
        .when(Boolean(lane), el => el.child(refreshButton("art-refresh", "Refresh artifacts", t,
          (_e, cx) => this.refresh(lane, key, cx), (e, cx) => {
            if (["enter", "space"].includes(e.keystroke)) { cx.stop_propagation(); this.refresh(lane, key, cx); }
          })))
        .child(this.toggle("art-all", "All", this.all, t, (cx) => {
          if (!this.current(lane, key)) return;
          this.all = !this.all; this.scope(); cx.spawn(async (cx) => this.load(cx));
        })))
      .child(this.searchField(t))
      .when(Boolean(detail), el => el.child(detail))
      .when(!this.all && this.unassigned > 0, el => el.child(div().px(14).pt(8).text_size(TEXT.label).text_color(t.dim)
        .child(`${this.unassigned} artifact${this.unassigned === 1 ? "" : "s"} without a verified workspace: shown only in All folders.`)))
      .when(page.pages > 1, el => el.child(this.pager(page, q, scope, t, view)))
      // A press in the list gives it the keyboard: F then goes to the search field.
      .child(v_flex().id("art-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(2)
        .track_focus(this.listFocus)
        .when(!!this.listScroll, el => el.track_scroll(this.listScroll))
        .on_mouse_down("left", () => this.listFocus.focus())
        .on_key_down((e, cx) => { if (e.keystroke === "f" && !this.searching) { cx.stop_propagation(); this.query.focus(); cx.notify(); } })
        .when(!lane, (el) => el.child(div().px(18).py(28).text_center().text_size(TEXT.label).text_color(t.dim).child("Pick a space to see its artifacts.")))
        .when(empty, (el) => el.child(this.emptyView(t)))
        .when(Boolean(lane?.good && q) && !empty && !shown.length, (el) => el.child(div().px(18).py(28).text_center().text_size(TEXT.label).text_color(t.dim)
          .child(`No artifacts match “${q}”.`)))
        .children(page.rows.map(a => this.row(a, t, view))));
  }

  // Read-only navigation remains available on stale last-good data. Actual
  // artifact opening still requires the original, verified lane token.
  pager(page, q, scope, t, { lane, key }) {
    const { start, end, total, pages } = page, items = this.items;
    const button = (id, label, name, to) => {
      const enabled = to !== page.page;
      const go = (_e, cx) => {
        if (!this.current(lane, key) || this.items !== items || this.pageScope !== scope || this.page !== page.page || this.query.value().trim() !== q) return;
        cx.stop_propagation(); this.page = to; this.listScroll?.scroll_to_item(0); cx.notify();
      };
      return h_flex().id(`art-page-${id}`).h(24).px(8).flex_none().items_center().rounded(RADIUS.control)
        .text_color(enabled ? t.foreground : t.dim).accessibility_label(`${name} artifacts page`)
        .when(enabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)).tab_stop(true).on_click(go)
          .on_key_down((e, cx) => { if (["enter", "space"].includes(e.keystroke)) go(e, cx); })).child(label);
    };
    return h_flex().id("art-pager").flex_none().px(6).gap(2).items_center().text_size(TEXT.label)
      .child(button("first", "«", "First", 0))
      .child(button("prev", "‹", "Previous", Math.max(0, page.page - 1)))
      .child(div().flex_1().min_w(0).text_center().text_color(t.dim).child(`Items ${start + 1}–${end} of ${total}`))
      .child(button("next", "›", "Next", Math.min(pages - 1, page.page + 1)))
      .child(button("last", "»", "Last", pages - 1));
  }

  // An artifact the search finds: by its title, the task that made it, who made it, or (with
  // All) its folder.
  found(a, words, { machine: m, people, homePath }) {
    const who = a.publisher && people.get(m ? `${m}/${a.publisher}` : a.publisher);
    // Each filter word can match any field. The folder's final component is
    // already included in its full path; only the home alias adds new text.
    const folder = this.all ? a.folder : "";
    const text = `${a.title} ${a.task ?? ""} ${who ?? ""} ${folder}${folder === homePath && this.all ? " ~" : ""}`.toLowerCase();
    return words.every(word => text.includes(word));
  }

  // The search field, as the Tasks panel's: a magnifier, the box, and at its end F (its key)
  // while empty, or an X that clears it.
  searchField(t) {
    const q = this.query.value();
    return div().flex_none().px(6).pt(6)
      .child(h_flex().id("art-search").h(30).pl(9).pr(4).gap(7).items_center().rounded(8).border_1()
        .border_color(this.searching ? t.accent : t.input).bg(t.background)
        .key_context("art_search")
        .on_action("art_search_clear", (_e, cx) => {
          // Esc: clears it; with nothing in it, the keyboard goes back to the list.
          cx.stop_propagation();
          if (this.query.value()) this.query.set_value(""); else this.listFocus.focus();
          cx.notify();
        })
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.query).flex_1().min_w(0).text_size(13).text_color(t.foreground))
        .when(Boolean(q), (el) => el.child(h_flex().id("art-search-x").size(22).flex_none().items_center().justify_center().rounded(6)
          .cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.query.set_value(""); cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(13).flex_none())))
        .when(!q && !this.searching, (el) => el.child(h_flex().h(18).px(5).mr(3).flex_none().items_center().rounded(4).border_1()
          .border_color(t.border).font_family("JetBrains Mono").text_size(TEXT.id).text_color(t.dim).child("F"))));
  }

  emptyView(t) {
    return v_flex().px(18).py(28).gap(6).items_center()
      .child(svg(ICON).size(16).flex_none().text_color(t.dim))
      .child(div().pt(4).font_medium().child("No artifacts."))
      .child(div().max_w(250).text_center().text_size(TEXT.label).text_color(t.muted)
        .child(this.all ? "Reports, boards and forms agents make show here."
          : "Reports, boards and forms assigned to this workspace show here. Unassigned artifacts remain in All folders."));
  }

  toggle(id, label, on, t, fn) {
    return h_flex().id(id).h(24).px(8).flex_none().items_center().rounded(RADIUS.control).cursor_pointer().text_size(TEXT.label).font_medium()
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { fn(cx); cx.notify(); })
      .child(label);
  }

  // Which version, who made it and when: "v3 · Claude Code · 2h ago".
  detail(a, { machine: m, people }) {
    const who = a.publisher && people.get(m ? `${m}/${a.publisher}` : a.publisher);
    return [`v${a.version}`, who, a.at ? ago(a.at) : null].filter(Boolean).join(" · ");
  }

  row(a, t, view) {
    const { machine, lane, key, token } = view;
    const mod = modOf(machine, a.id);
    const open = view.openMods.has(mod), shown = view.shown === mod;
    const busy = this.opening?.id === a.id && this.opening.lane === lane;
    const go = (_e, cx) => this.open(a, machine, cx, lane, key, token);
    return h_flex().id(`art-${a.id}`).flex_none().px(8).py(7).gap(10).items_start().rounded(RADIUS.card)
      .when(shown, (el) => el.bg(t.selected))
      .when(Boolean(token), el => el.cursor_pointer().hover(s => s.bg(shown ? t.selected : t.hover))
        .on_click(go).tab_stop(true)
        .on_key_down((e, cx) => { if (["enter", "space", " "].includes(e.key)) { cx.stop_propagation(); go(e, cx); } }))
      .child(h_flex().h(18).flex_none().items_center()
        .child(svg(ICON).size(14).flex_none().text_color(shown || open ? t.accent : t.dim)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().min_w(0).truncate().child(a.document ? `${a.ref} · ${a.title}` : a.title))
        .child(h_flex().min_w(0).gap(8).text_size(TEXT.label).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(busy ? "Opening…" : a.document ? documentBadge(a.planning) : open ? `Open · ${this.detail(a, view)}` : this.detail(a, view)))
          // With All: its folder, dimmed, at the right (as task rows show where they ran).
          .when(this.all && Boolean(a.folder), (el) => el.child(div().flex_none().max_w(140).truncate().child(folderName(a.folder, view.homePath))))))
      .when(Boolean(a.document), el => el.child(div().flex_none().text_size(TEXT.label).child(planningActionLabel(a.planning, false))));
  }

  // Over an artifact in the sidebar: ‹ Artifacts back to the list, its title, which version with
  // the version stepper (‹ v3 of 5 ›, then "· Latest ›" when an older one shows), and Mark up
  // (markup.js lays its layer over the artifact while shared "artifacts.markup" names it). The
  // full-screen viewer has the same (mods/chat-image/artifact-bar.js; keep the two in step).
  viewHead(cx) {
    const ownerView = shared("artifacts.view");
    const inOwner = v => Boolean(v && spaces().some(s => s.active && s.id === v.space && (s.machine ?? null) === (v.machine ?? null)));
    const shownNow = v => Boolean(v && !this.closed && inOwner(v) && sameValue(shared("artifacts.view"), v));
    if (ownerView && !inOwner(ownerView)) {
      // The sidebar is shared by spaces; a remembered proof must not follow a later selection.
      cx.spawn(async () => { if (sameValue(shared("artifacts.view"), ownerView) && !inOwner(ownerView)) await backToList(); });
      return h_flex().size_full().child("Artifacts");
    }
    const t = theme();
    const v = shared("artifacts.view") ?? null;
    const titles = shared("artifacts.titles") ?? {};
    const base = v?.base ?? v?.mod;
    const title = v ? (titles[base] ?? v.title ?? "").split(" · ")[0] : "";
    const hv = (this.hv ??= { key: null, versions: [], busy: false });
    const key = v ? `${v.machine ?? ""}/${v.id}` : null;
    if (key && key !== hv.key) {
      hv.key = key;
      hv.versions = [];
      cx.spawn(async (cx) => {
        try { const vs = (await cli(v.machine, ["show", v.id])).versions ?? []; if (hv.key === key && shownNow(v)) hv.versions = vs; } catch {}
        cx.notify();
      });
    }
    const kept = hv.versions.map((x) => x.v);
    const fromTitles = Number(/· v(\d+)$/.exec(titles[base] ?? "")?.[1]);
    const latest = Math.max(...[fromTitles, kept[kept.length - 1], v?.latest, v?.version].filter((n) => Number.isFinite(n)));
    const shown = v?.version ?? latest;
    const older = shown < latest;
    const prev = kept.filter((n) => n < shown).pop() ?? null;
    const next = kept.find((n) => n > shown) ?? null;
    const me = hv.versions.find((x) => x.v === shown);
    const mk = shared("artifacts.markup");
    const marking = Boolean(v) && mk?.mod === v.mod && mk?.where === "panel";
    const step = (n, cx) => {
      if (hv.busy || !shownNow(v)) return;
      hv.busy = true;
      cx.spawn(async (cx) => {
        try {
          const out = await cli(null, ["pull", v.id, ...(v.machine ? ["--from", v.machine] : []), ...(n ? ["--version", String(n)] : [])]);
          if (!shownNow(v)) return;
          if (marking) setShared("artifacts.markup", null);
          await showInSidebar({ mod: out.mod, base, id: v.id, title: v.title, version: n ?? latest, latest, machine: v.machine, space: v.space }, () => shownNow(v));
        } catch (e) {
          toast({ title: "That version didn't open", body: plainError(e), level: "error" });
        }
        hv.busy = false;
        cx.notify();
      });
      cx.notify();
    };
    const arrow = (id, icon, n) => div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(n && !hv.busy ? t.muted : t.border)
      .when(Boolean(n) && !hv.busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); step(n === latest ? null : n, cx); }))
      .child(svg(icon).size(14));
    return h_flex().id("art-head").size_full().pl(6).pr(8).gap(6).items_center().border_b(1).border_color(t.border).bg(t.background)
      .text_color(t.foreground).text_size(13)
      .child(h_flex().id("art-back").h(24).pl(4).pr(8).gap(2).flex_none().items_center().rounded(6).cursor_pointer()
        .text_size(TEXT.label).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); if (v && !shownNow(v)) return; if (marking) setShared("artifacts.markup", null); backToList(); })
        .child(svg("mods/workspace-chrome/chevron-left.svg").size(14).flex_none())
        .child("Artifacts"))
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(title))
      .when(Boolean(v), (el) => el.child(h_flex().flex_none().items_center()
        .when(kept.length > 1 || older, (row) => row.child(arrow("art-v-prev", "mods/workspace-chrome/chevron-left.svg", prev)))
        .child(div().id("art-v").px(2).flex_none().text_size(TEXT.label).text_color(older ? t.foreground : t.dim)
          .child(hv.busy ? "Opening…" : kept.length > 1 || older ? `v${shown} of ${latest}` : `v${shown}`))
        .when(kept.length > 1 || older, (row) => row.child(arrow("art-v-next", "mods/workspace-chrome/chevron-right.svg", next)))
        // An older one: "v2 of 5 · Latest ›".
        .when(older && !hv.busy, (row) => row.child(div().px(4).text_size(TEXT.label).text_color(t.dim).child("·"))
          .child(h_flex().id("art-latest").h(24).px(6).flex_none().items_center().rounded(RADIUS.control).cursor_pointer()
            .text_size(TEXT.label).font_medium().text_color(t.accent).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); step(null, cx); })
            .child("Latest ›")))))
      // Mark up / Done, as the viewer's bar (chat-image/artifact-bar.js) and the web's: a pointer clicking a spot; while
      // marking, Done with a tick, tinted the accent of the frame round what you mark (square-cornered, as the window's other bar buttons)
      .when(Boolean(v), (el) => el.child(h_flex().id("art-markup").h(24).pl(5).pr(8).gap(5).flex_none().items_center().rounded(RADIUS.control).cursor_pointer()
        .text_size(TEXT.label).font_medium().text_color(marking ? t.foreground : t.muted).when(marking, (b) => b.bg(`${t.accent}24`))
        .hover((s) => s.bg(marking ? `${t.accent}33` : t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); if (!shownNow(v)) return; setShared("artifacts.markup", marking ? null : { mod: v.mod, where: "panel", at: Date.now() }); cx.notify(); })
        .child(marking ? svg("mods/artifacts/check.svg").size(14).flex_none().text_color(t.accent) : svg("mods/artifacts/markup.svg").size(14).flex_none())
        .child(marking ? "Done" : "Mark up")));
  }

  blankView() {
    const t = theme();
    return v_flex().size_full().items_center().justify_center().px(18).bg(t.background).text_size(TEXT.label).text_color(t.dim)
      .child("Pick an artifact to see it here.");
  }

  // A window's title bar: its title, and a close button. Pressing elsewhere drags the window.
  titleBar(bar) {
    const t = theme();
    const titles = shared("artifacts.titles") ?? {};
    return h_flex().id("art-bar").size_full().px(12).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border).text_size(12.5)
      .child(svg(ICON).size(14).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().font_medium().child(titles[bar.mod] ?? `${bar.title} · v${bar.version}`))
      .child(div().id("art-close").p(4).flex_none().rounded(5).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => closeOverlay(props().overlay))
        .child(svg("mods/workspace-chrome/x.svg").size(14)));
  }
}

// A folder by its last part ("~" at home), as the sidebar names spaces.
function folderName(folder, h = home()) {
  if (!folder) return "";
  return folder === h ? "~" : String(folder).split("/").filter(Boolean).pop() ?? folder;
}

// Esc in the search field clears it (bound once: the art_search_clear action).
let bound = false;

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}
