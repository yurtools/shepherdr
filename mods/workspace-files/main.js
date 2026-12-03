import { projectFolder, saveProjectFolder } from "./project-folder.js";
// Derived from Herdr files (Apache-2.0; LICENSE-herdr). This clone keeps the tree visible and opens a separate document pane.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, focused, exec, hc, machines, watchFolder, theme, run, shared, setShared, appHome, pickFolder, openOverlay } from "herdr";
import * as fs from "fs/promises";
import { fileLocation } from "./core/documents.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { remoteConnection } from "./core/remote-session.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { directory, folderSnapshot, readMarks, TOTAL } from "./tree-read.js";

function location() {
  return fileLocation(spaces().find(s => s.active), shared("workspace.roots") ?? {});
}
const key = () => JSON.stringify(location());
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const nameOf = path => path.slice(path.lastIndexOf("/") + 1);
const fullPath = (root, path) => path ? root.replace(/\/$/, "") + "/" + path : root;
const windowsRoot = root => /^(?:[A-Za-z]:|\\\\)/.test(root);
const markPath = (root, path) => fullPath(windowsRoot(root) ? root.replace(/\\/g, "/") : root, path);
const relativePath = (path, root) => typeof path === "string" && !!path &&
  path.split("/").every(part => part && part !== "." && part !== ".." && !part.includes("\0") &&
    (!windowsRoot(root) || !/[\\:]/.test(part)));
const folderOrder = (a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const readable = on => !on || machines().some(m => m.name === on && m.layout !== "unavailable");
const REFUSAL = "File selection is no longer verified. Refresh and try again.";
const failed = error => ({ ok: false, error });
const verified = data => ({ ok: true, data, contentKey: JSON.stringify(data) });

export default class Files extends View {
  init(_props, cx) {
    try { this.saved = new Map(JSON.parse(localStorage.getItem("tree-state") ?? "[]")); } catch { this.saved = new Map(); }
    this.entries = new Map(); this.folders = new Set(); this.marks = {};
    cx.spawn(async cx => {
      try { setShared("workspace.roots", JSON.parse(await fs.readFile(`${appHome()}/data/workspace-folders.json`, "utf8"))); } catch {}
      if (!this.closed) this.refresh(cx);
    });
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  current(context) {
    return !this.closed && this.context === context && key() === context.key;
  }

  retire(context) {
    if (!context) return;
    context.scan.dispose();
    for (const lane of context.dirs.values()) lane.dispose();
    context.git.dispose();
    this.watching?.cancel(); this.watching = null; this.watched = null;
  }

  startContext(next, loc) {
    if (this.context) {
      this.saved.set(this.context.key, { folders: [...this.folders], file: this.file });
      this.retire(this.context);
    }
    const saved = this.saved.get(next);
    const context = { ...loc, key: next, link: null, scan: new RefreshLane(next), dirs: new Map(), git: new RefreshLane(next + ":git") };
    this.context = context;
    this.root = loc.cwd; this.on = loc.on;
    this.entries = new Map(); this.marks = {}; this.limited = false; this.actionError = null;
    this.folders = new Set(Array.isArray(saved?.folders) ? saved.folders.filter(path => relativePath(path, loc.cwd)).slice(0, TOTAL) : []);
    this.file = relativePath(saved?.file, loc.cwd) ? saved.file : null; this.selectionRevision = 0;
    this.folderLane(context, "");
    context.refreshClick = (_e, cx) => {
      cx.stop_propagation();
      if (this.current(context)) this.refresh(cx, true);
    };
    context.refreshKey = (e, cx) => { if (["enter", "space", " "].includes(e.key)) context.refreshClick(e, cx); };
    return context;
  }

  folderLane(context, path) {
    if (!context.dirs.has(path)) context.dirs.set(path, new RefreshLane(JSON.stringify([context.key, context.link, path])));
    return context.dirs.get(path);
  }

  // Keep the existing local watch and fallback. The watch is armed before
  // scanning so an event during a read latches a trailing scan, including
  // the first read. A closed/replaced watch can never refresh its successor.
  watch(context, cx) {
    if (context.on || this.watched === context || !this.current(context)) return;
    this.watched = context;
    cx.spawn(async cx => {
      try {
        while (this.context === context && !this.closed && this.watched === context) {
          const watching = watchFolder(context.cwd);
          this.watching = watching;
          const paths = await watching;
          if (this.current(context) && paths?.length) this.refresh(cx);
        }
      } catch {
        if (this.watched === context) this.watched = null; // next fallback retries
      } finally {
        if (this.context === context) this.watching = null;
      }
    });
  }

  refresh(cx, manual = false, drawing = false) {
    if (this.closed) return;
    const loc = location(), next = JSON.stringify(loc);
    const changed = this.context?.key !== next;
    const old = this.context;
    const context = changed ? this.startContext(next, loc) : old;
    if (changed && old && !drawing) cx.notify();
    if (!context.cwd) return;
    if (!readable(context.on)) return this.unavailable(context, cx);
    this.watch(context, cx);
    // The scheduling lane owns the entire sequential scan; the directory
    // and Git lanes below own independently validated content. No new reads
    // overlap on expansion, watch, timer or manual refresh.
    cx.spawn(async cx => {
      if (!this.current(context)) return;
      return context.scan.request(ticket => this.scan(context, ticket, cx), () => {
        if (this.current(context) && !!context.manualShown !== context.scan.manual) {
          context.manualShown = context.scan.manual; cx.notify();
        }
      }, { manual });
    });
  }

  unavailable(context, cx) {
    if (!this.current(context)) return;
    const reason = "Machine is not available.";
    let changed = false;
    context.scan.unavailable(reason, () => {
      if (context.manualShown) { context.manualShown = false; changed = true; }
    });
    for (const lane of [...context.dirs.values(), context.git])
      lane.unavailable(reason, delta => { changed ||= delta.status || delta.content; });
    if (changed) cx.notify();
  }

  // A remote name may be re-used. Don't keep another core's tree merely
  // because the path and display name still match. Disconnection alone is
  // a stale read of the same source, not evidence of a new source.
  bindLink(context, ticket, link, cx) {
    if (context.link === link) return;
    context.link = link;
    context.scan.rebase(ticket, JSON.stringify([context.key, link]), () => {});
    const hadState = [...context.dirs.values(), context.git].some(lane => lane.good || lane.error);
    for (const lane of context.dirs.values()) lane.dispose();
    context.git.dispose();
    context.dirs = new Map(); this.folderLane(context, "");
    context.git = new RefreshLane(JSON.stringify([context.key, link, "git"]));
    this.entries = new Map(); this.marks = {}; this.limited = false;
    context.needsPrepare = false; context.needsNotify = false;
    if (hadState) cx.notify();
  }

  async scan(context, ticket, cx) {
    const current = () => this.current(context) && context.scan.current(ticket);
    const readLink = async () => {
      if (!readable(context.on)) throw Error("Machine is not available.");
      return context.on ? JSON.stringify(await remoteConnection(hc, context.on + "/files")) : null;
    };
    // Capture the exact expanded folder lanes. Closing and reopening one
    // disposes its old lane; the trailing scan reads the new expansion.
    let results = [], omitted = [], limited = false, gitHint;
    try {
      const link = await readLink();
      if (!current()) return failed("File read was replaced.");
      this.bindLink(context, ticket, link, cx);
      const paths = ["", ...this.folders].sort(folderOrder);
      const existing = new Set(context.dirs.values());
      const dirs = paths.map(path => [path, this.folderLane(context, path)]);
      const seen = new Map();
      let remaining = TOTAL;
      for (const [path, lane] of dirs) {
        if (!current()) return failed("File read was replaced.");
        if (lane.disposed) continue;
        const parent = path && seen.get(parentOf(path));
        if (path && (!parent || !parent.rows.some(row => row.dir && row.name === nameOf(path)) || remaining <= 0)) {
          // A removed (or intentionally out-of-limit) directory has no
          // visible subtree. Don't resurrect its old contents if it returns.
          omitted.push([path, lane, existing.has(lane)]);
          if (remaining <= 0) limited = true;
          continue;
        }
        let result;
        if (path && parent.error) result = failed("Parent folder could not be verified.");
        else {
          try {
            const value = await directory(fullPath(context.cwd, path), context.on, !path);
            if (!path) gitHint = value.gitHint;
            result = verified(folderSnapshot(path ? value : value.entries, remaining));
          }
          catch (e) { result = failed(e.message); }
        }
        if (!current()) return failed("File read was replaced.");
        if (lane.disposed) continue;
        results.push([lane, result]);
        const data = result.ok ? result.data : lane.good?.data;
        const rows = data?.rows.slice(0, remaining) ?? [];
        seen.set(path, { rows, error: !result.ok });
        remaining -= rows.length;
        limited ||= !!data?.limited || (data?.rows.length ?? 0) > rows.length;
      }
      // A failed root cannot establish Git status. An independently failed
      // child does not turn a verified root or its siblings into stale rows.
      const git = context.git;
      let marks = failed("Project folder could not be verified.");
      if (!seen.get("")?.error) {
        try {
          const data = await readMarks(context, current, gitHint);
          marks = verified(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
        } catch (e) { marks = failed(e.message); }
      }
      if (!current()) return failed("File read was replaced.");
      results.push([git, marks]);
      const after = context.on ? await readLink() : link;
      if (!current()) return failed("File read was replaced.");
      if (after !== link) {
        this.bindLink(context, ticket, after, cx);
        throw Error("Machine connection changed during the read.");
      }
      // Only publish after the complete read and exact link check. A
      // partial scan cannot repair the freshness of a failed source.
    } catch {
      if (!current()) return failed("File read was replaced.");
      results = [...context.dirs.values(), context.git].map(lane => [lane, failed("Machine or file source could not be reached.")]);
      omitted = [];
      limited = this.limited;
    }
    if (!current()) return failed("File read was replaced.");
    let allGood = true;
    for (const [path, lane, existing] of omitted) {
      if (context.dirs.get(path) !== lane || lane.disposed) continue;
      context.needsPrepare ||= !!lane.good; context.needsNotify ||= existing;
      lane.dispose(); context.dirs.delete(path);
    }
    for (const [lane, result] of results) {
      if (!current()) return failed("File read was replaced.");
      if (lane.disposed) continue;
      allGood &&= result.ok;
      await lane.request(async () => result, delta => {
        context.needsPrepare ||= delta.content; context.needsNotify ||= delta.content || delta.status;
      });
    }
    if (!current()) return failed("File read was replaced.");
    if (context.needsPrepare || this.limited !== limited) {
      this.prepare(context, limited); context.needsPrepare = false; context.needsNotify = true;
    }
    allGood &&= [...context.dirs.values(), context.git].every(lane => lane.phase === "ready");
    if (allGood && this.actionError === REFUSAL) {
      this.actionError = null; context.needsNotify = true;
    }
    if (context.needsNotify) { context.needsNotify = false; cx.notify(); }
    // Aggregate completion is the scheduling lane's only payload. Never
    // use its authority for rows; each folder/mark lane owns its data.
    return allGood ? { ok: true, data: true, contentKey: "complete" } : failed("Some file data could not be verified.");
  }

  // Projection only on validated content/limit changes, not equal checks,
  // manual progress or equal stale recovery. Row builders stay in render.
  prepare(context, limited) {
    const entries = new Map();
    let remaining = TOTAL;
    for (const path of [...context.dirs.keys()].sort(folderOrder)) {
      const lane = context.dirs.get(path);
      if (!lane.good) continue;
      const rows = lane.good.data.rows;
      entries.set(path, rows.length > remaining ? rows.slice(0, remaining) : rows);
      remaining -= entries.get(path).length;
      limited ||= rows.length > entries.get(path).length;
    }
    this.entries = entries;
    this.marks = context.git.good?.data ?? {};
    this.limited = limited;
  }

  toggle(path, context, cx) {
    if (!this.current(context)) return;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        context.dirs.get(folder)?.dispose(); context.dirs.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      this.folderLane(context, path);
      this.refresh(cx);
    }
    this.saveTree(); cx.notify();
  }

  // Retained host handlers must refer to the exact rendered scope and row,
  // not the current mutable root/path after a failed render. Authority is
  // for file navigation/reference only; Git freshness is independent.
  rowGuard(path, entry, context, tab, token) {
    const lane = context.dirs.get(parentOf(path));
    return { context, path, entry, lane, tab, token };
  }

  rowCurrent(guard, action = true) {
    const { context, path, entry, lane, token, tab } = guard;
    if (!this.current(context) || this.tab(context) !== tab || !lane || lane !== context.dirs.get(parentOf(path)) ||
      !this.entries.get(parentOf(path))?.includes(entry)) return false;
    if (!action) return true; // collapse/expand is local view state
    if (!lane.permits(token)) return false;
    for (let parent = parentOf(path); parent; parent = parentOf(parent)) {
      if (!this.folders.has(parent) || context.dirs.get(parentOf(parent))?.phase !== "ready") return false;
    }
    return true;
  }

  refuse(cx, context) {
    if (!this.current(context) || this.actionError === REFUSAL) return;
    this.actionError = REFUSAL;
    cx.notify();
  }

  // Recheck the live machine binding immediately before dispatch. Every
  // await is fenced by the same rendered row and active space/tab.
  dispatch(guard, cx, fn, selection = null) {
    const { context, path, tab } = guard;
    const current = () => this.rowCurrent(guard) && (selection === null ||
      (this.file === path && this.selectionRevision === selection));
    if (!current()) return this.refuse(cx, context);
    cx.spawn(async cx => {
      try {
        if (!current()) return this.refuse(cx, context);
        if (context.on && !await this.verifyLink(context, current, cx)) return this.refuse(cx, context);
        if (!current() || this.tab(context) !== tab) return this.refuse(cx, context);
        if (this.actionError) { this.actionError = null; cx.notify(); }
        await fn(cx);
      } catch { this.refuse(cx, context); }
    });
  }

  async verifyLink(context, current, cx) {
    if (!machines().some(m => m.name === context.on && m.layout === "ready")) {
      if (!readable(context.on)) this.unavailable(context, cx);
      return false;
    }
    let link;
    try { link = JSON.stringify(await remoteConnection(hc, context.on + "/files")); }
    catch { if (current()) this.unavailable(context, cx); return false; }
    if (!current()) return false;
    if (link !== context.link) {
      // Known replacement is not stale data from the same root. Retire all
      // old tickets and rows, then read the newly observed source; do not
      // replay the file action.
      this.startContext(context.key, location());
      cx.notify(); this.refresh(cx);
      return false;
    }
    if (!readable(context.on)) { this.unavailable(context, cx); return false; }
    return machines().some(m => m.name === context.on && m.layout === "ready");
  }

  tab(context) {
    const space = spaces().find(s => s.active);
    if (!space || space.id !== context.space || (space.machine ?? null) !== context.on) return null;
    // Prefer the selected tab in the owner layout. Focus can still report
    // the previous tab during a structural switch.
    const active = space.tabs?.find(t => t.active);
    if (active) return active.id;
    const focus = focused();
    return focus?.space === space.id && space.tabs?.some(t => t.id === focus.tab) ? focus.tab : null;
  }

  rowClick(guard, open, e, cx) {
    if (guard.entry.dir) {
      if (this.rowCurrent(guard, false) && this.folders.has(guard.path) === open) this.toggle(guard.path, guard.context, cx);
    } else {
      const another = Boolean(e.modifiers?.shift);
      this.dispatch(guard, cx, cx => this.show(guard.path, guard.context, guard.tab, cx, another));
    }
  }

  rowMenu(guard, e, cx) {
    cx.stop_propagation();
    const { context, path } = guard, at = e.position;
    // Same existing file-actions popup, but bind to the verified space
    // instead of re-deriving it from a potentially retained live-list cache.
    this.dispatch(guard, cx, () => openOverlay({ mod: "workspace-file-actions", kind: "popup", frame: "none",
      width: 360, height: 170, at, props: { file: fullPath(context.cwd, path), root: context.cwd, on: context.on, space: context.space, targets: false } }));
  }

  // + Pane also works for a selection inside a collapsed folder. In that
  // case the user explicitly requests one read-only parent verification;
  // it is not a background scan and cannot change tree or selection.
  anotherDocument(context, path, tab, selection, guard, rootLane, token, cx) {
    if (guard) return this.dispatch(guard, cx, cx => this.show(path, context, tab, cx, true), selection);
    const current = () => this.current(context) && this.tab(context) === tab && this.file === path &&
      this.selectionRevision === selection && context.dirs.get("") === rootLane && rootLane?.permits(token);
    if (!current()) return this.refuse(cx, context);
    cx.spawn(async cx => {
      try {
        if (!current()) return this.refuse(cx, context);
        if (context.on && !await this.verifyLink(context, current, cx)) return this.refuse(cx, context);
        if (!current()) return this.refuse(cx, context);
        const entries = await directory(fullPath(context.cwd, parentOf(path)), context.on);
        if (!current() || !entries.some(e => e.name === nameOf(path) && !e.dir)) return this.refuse(cx, context);
        if (context.on && !await this.verifyLink(context, current, cx)) return this.refuse(cx, context);
        if (!current()) return this.refuse(cx, context);
        this.actionError = null;
        await this.show(path, context, tab, cx, true);
      } catch { this.refuse(cx, context); }
    });
  }

  async show(path, context, tab, cx, another = false) {
    if (!path || !this.current(context) || this.tab(context) !== tab) return;
    this.file = path; this.selectionRevision++; this.saveTree();
    const all = panes(), target = !another && all.find(p => p.tab === tab && p.mod === "workspace-document");
    if (target) {
      setShared("workspace.document.open", { pane: target.pane, file: fullPath(context.cwd, path), root: context.cwd, space: context.space, on: context.on, at: Date.now() });
      run("pane.focus", { pane: target.pane });
    } else {
      const anchor = all.find(p => p.tab === tab && p.focused) ?? all.find(p => p.tab === tab);
      const slot = `doc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const props = { file: fullPath(context.cwd, path), root: context.cwd, space: context.space, on: context.on, slot };
      const args = anchor ? { pane: anchor.pane, direction: "right", mod: "workspace-document", props }
        : { space: context.space, name: nameOf(path), mod: "workspace-document", props };
      try {
        const r = await exec("herdr-app", ["do", anchor ? "pane.split" : "tab.new", JSON.stringify(args)]);
        const out = JSON.parse(r.stdout || "{}");
        if (r.code !== 0 || !out.pane) throw new Error(out.error ?? r.stderr ?? "Document pane did not open");
        setShared("workspace.documents", { ...(shared("workspace.documents") ?? {}), [slot]: out.pane });
      } catch (e) { if (this.current(context)) this.actionError = String(e.message ?? e); }
    }
    if (this.current(context)) cx.notify();
  }

  chooseRoot(context, tab, cx) {
    const space = spaces().find(s => s.active);
    if (!space || space.machine || !this.current(context) || this.tab(context) !== tab) return;
    cx.spawn(async cx => {
      try {
        const expected = await projectFolder(space);
        if (!this.current(context) || this.tab(context) !== tab) return;
        const folder = await pickFolder({ prompt: "Project folder for this space" });
        if (!folder || !this.current(context) || this.tab(context) !== tab) return;
        await saveProjectFolder(space, folder, expected);
        if (!this.closed) this.refresh(cx);
      } catch(e) { if (this.current(context)) this.actionError = String(e.message ?? e); }
      if (this.current(context)) cx.notify();
    });
  }

  saveTree() {
    if (this.context) this.saved.set(this.context.key, { folders: [...this.folders], file: this.file });
    const states = [...this.saved].map(([key, value]) => [key, { ...value, folders: [...value.folders] }]);
    localStorage.setItem("tree-state", JSON.stringify(states));
  }
  close() { this.saveTree(); this.closed = true; this.retire(this.context); }

  rows(prefix, depth, out, t, context, tab) {
    if (out.length >= TOTAL || depth > 40) return out;
    const lane = context.dirs.get(prefix), token = lane?.authority(), stale = lane?.phase === "stale";
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[markPath(this.root, path)];
      const guard = this.rowGuard(path, entry, context, tab, token);
      const childLane = entry.dir && open ? context.dirs.get(path) : null;
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .when(this.file === path && !entry.dir, el => el.bg(t.selected))
        .on_click((e, cx) => this.rowClick(guard, open, e, cx))
        .on_mouse_down("right", (e, cx) => this.rowMenu(guard, e, cx))
        .child(entry.dir ? svg(`mods/workspace-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/workspace-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_color(stale ? t.dim : t.foreground).child(entry.name))
        .when(!!childLane?.error, el => el.child(div().text_size(11).text_color(t.blocked).child(childLane.good ? "Stale" : "Not read")))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(context.git.error ? t.dim : mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(context.git.error ? mark + "?" : mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, context, tab);
    }
    return out;
  }

  detail(context, t) {
    if (!context.cwd) return null;
    const statuses = [...context.dirs].map(([path, lane]) => ({ key: "folder-" + path, label: path || "Project files", ...lane.status }));
    statuses.push({ key: "git", label: "Git marks", ...context.git.status });
    if (context.scan.manual) {
      const affected = statuses.filter(s => s.phase !== "ready");
      if (affected.length) for (const s of affected) s.manual = true;
      else statuses.push({ key: "manual", phase: "refreshing", manual: true, hasGood: true });
    }
    return refreshDetail("files-refresh-detail", statuses, t);
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx, false, true);
    return this.view(this.context, theme(), this.tab(this.context));
  }

  view(context, t, tab) {
    const detail = this.detail(context, t), selected = this.file, selection = this.selectionRevision;
    const entry = selected && this.entries.get(parentOf(selected))?.find(e => e.name === nameOf(selected) && !e.dir);
    const guard = entry ? this.rowGuard(selected, entry, context, tab, context.dirs.get(parentOf(selected))?.authority()) : null;
    const rootLane = context.dirs.get(""), rootToken = rootLane?.authority();
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Files"))
        .when(Boolean(selected), el => el.child(div().id("another-document").px(5).text_size(11).cursor_pointer().text_color(t.muted)
          .on_click((_e, cx) => this.anotherDocument(context, selected, tab, selection, guard, rootLane, rootToken, cx)).child("+ Pane")))
        .child(div().id("project-folder").px(5).text_size(11).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.chooseRoot(context, tab, cx)).child("Folder…"))
        .child(refreshButton("files-refresh", "Refresh files", t, context.refreshClick, context.refreshKey))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? "")))
      .when(!!detail, el => el.child(detail))
      .when(!!this.actionError, el => el.child(div().px(8).py(4).text_size(12).text_color(t.blocked).child(this.actionError)))
      .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t, context, tab))
        .when(!this.root || (rootLane?.good && !this.entries.get("")?.length), el => el.child(div().p(8).text_size(12).text_color(t.dim)
          .child(!this.root ? "No folder" : rootLane.error ? "Last verified list is empty" : "No files")))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))));
  }
}
