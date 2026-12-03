import { projectFolder, saveProjectFolder } from "./project-folder.js";
// Derived from Herdr files (Apache-2.0; LICENSE-herdr). This clone keeps the tree visible and opens a separate document pane.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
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
// The host's virtual primary click lacks modifiers. Keep ordinary click and
// secondary-press handlers, with a bounded page of the flattened tree.
export const PAGE_ROWS = 40, PREP_CHUNK = 64;
const ROW_HEIGHT = 28, TREE_PADDING = 6;
const emptyProjection = () => ({ entries: new Map(), rows: Object.freeze([]), byPath: new Map(), limited: false });
const REFUSAL = "File selection is no longer verified. Refresh and try again.";
const failed = error => ({ ok: false, error });
const verified = data => ({ ok: true, data, contentKey: JSON.stringify(data) });

export default class Files extends View {
  init(_props, cx) {
    try { this.saved = new Map(JSON.parse(localStorage.getItem("tree-state") ?? "[]")); } catch { this.saved = new Map(); }
    this.folders = new Set(); this.marks = {};
    this.scroll = ScrollHandle.new();
    this.resetProjection();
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
    context.projectionRequest = null;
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
    const context = { ...loc, key: next, link: null, scan: new RefreshLane(next), dirs: new Map(), paths: [""], issues: new Set(), git: new RefreshLane(next + ":git") };
    this.context = context;
    this.root = loc.cwd; this.on = loc.on;
    this.resetProjection(); this.marks = {}; this.actionError = null;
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
    for (const [path, lane] of context.dirs)
      lane.unavailable(reason, delta => {
        if (lane.error) context.issues.add(path);
        changed ||= delta.status || delta.content;
      });
    context.git.unavailable(reason, delta => { changed ||= delta.status || delta.content; });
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
    context.projectionRequest = null; context.projectionError = null; context.paths = [""]; context.issues.clear(); context.limit = false;
    this.resetProjection(); this.marks = {};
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
    let results = [], omitted = [], limited = false, gitHint, paths;
    try {
      const link = await readLink();
      if (!current()) return failed("File read was replaced.");
      this.bindLink(context, ticket, link, cx);
      paths = ["", ...this.folders].sort(folderOrder);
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
        results.push([lane, result, path]);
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
      const failure = failed("Machine or file source could not be reached.");
      results = [...context.dirs].map(([path, lane]) => [lane, failure, path]);
      results.push([context.git, failure]);
      omitted = []; paths = undefined;
      limited = context.limit ?? this.limited;
    }
    if (!current()) return failed("File read was replaced.");
    let allGood = true;
    // The projection worker may be between slices. Do not publish a mixture
    // of directory revisions while the validated scan is committing its lanes.
    context.committing = true;
    try {
      for (const [path, lane, existing] of omitted) {
        if (context.dirs.get(path) !== lane || lane.disposed) continue;
        if (lane.good) { context.needsPrepare = true; context.projectionRequest = null; }
        context.needsNotify ||= existing;
        lane.dispose(); context.dirs.delete(path); context.issues.delete(path);
      }
      for (const [lane, result, path] of results) {
        if (!current()) return failed("File read was replaced.");
        if (lane.disposed) continue;
        allGood &&= result.ok;
        await lane.request(async () => result, delta => {
          if (path !== undefined && delta.status) {
            if (lane.error) context.issues.add(path); else context.issues.delete(path);
          }
          if (lane !== context.git && delta.content) {
            context.needsPrepare = true; context.projectionRequest = null;
          }
          context.needsNotify ||= delta.content || delta.status;
        });
      }
    } finally { context.committing = false; }
    if (!current()) return failed("File read was replaced.");
    if (paths) context.paths = paths; // already sorted by the read/admission order
    this.marks = context.git.good?.data ?? {};
    allGood &&= [...context.dirs.values(), context.git].every(lane => lane.phase === "ready");
    if (allGood && this.actionError === REFUSAL) {
      this.actionError = null; context.needsNotify = true;
    }
    const prepare = context.needsPrepare || (context.limit ?? false) !== limited;
    context.limit = limited;
    context.needsPrepare = false;
    if (prepare) {
      context.needsNotify = false; // publication notifies, even if no layout is mounted
      await this.prepare(context, limited, cx);
    } else if (context.needsNotify) { context.needsNotify = false; cx.notify(); }
    // Aggregate completion is the scheduling lane's only payload. Never
    // use its authority for rows; each folder/mark lane owns its data.
    return allGood ? { ok: true, data: true, contentKey: "complete" } : failed("Some file data could not be verified.");
  }

  resetProjection() {
    this.projection = emptyProjection();
    this.entries = this.projection.entries;
    this.limited = false;
    this.pageStart = 0; this.scrollAnchorOffset = 0;
    this.pageRevision = (this.pageRevision ?? 0) + 1;
  }

  // A data-only generator: no GPUI elements, handlers or retained Context.
  // Admission order is the scan's existing depth/name order; presentation is
  // the original directory-first DFS of the admitted entries. Count both
  // empty folders and stack pops against the slice budget.
  *project(context, limited) {
    const entries = new Map(), sources = new Map(), rows = [], byPath = new Map();
    let remaining = TOTAL, work = 0;
    for (const path of context.paths) {
      const lane = context.dirs.get(path), good = lane?.good;
      if (good) {
        const all = good.data.rows, admitted = all.length > remaining ? all.slice(0, remaining) : all;
        entries.set(path, admitted); sources.set(path, { lane, good });
        remaining -= admitted.length;
        limited ||= all.length > admitted.length;
      }
      if (++work === PREP_CHUNK) { work = 0; yield; }
    }
    const stack = [{ prefix: "", depth: 0, index: 0, entries: entries.get("") ?? [] }];
    while (stack.length && rows.length < TOTAL) {
      const frame = stack[stack.length - 1];
      if (frame.index === frame.entries.length) stack.pop();
      else {
        const entry = frame.entries[frame.index++], { prefix, depth } = frame;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        const open = entry.dir && this.folders.has(path);
        const row = Object.freeze({ path, depth, entry, open, index: rows.length, ...sources.get(prefix) });
        rows.push(row); byPath.set(path, row);
        if (open && depth < 40 && entries.has(path))
          stack.push({ prefix: path, depth: depth + 1, index: 0, entries: entries.get(path) });
      }
      if (++work === PREP_CHUNK) { work = 0; yield; }
    }
    return { entries, rows: Object.freeze(rows), byPath, limited };
  }

  // Only actual expansion, accepted tree revisions and admission-limit
  // changes request work. One cooperative worker per scope, one latest
  // request; superseded work is never published. sleep(0) yields to GPUI's
  // foreground executor (a resolved Promise alone would not).
  async prepare(context, limited, cx) {
    context.projectionRequest = { limited };
    if (context.preparing) return;
    context.preparing = true;
    let announced = false;
    try {
      while (this.current(context) && context.projectionRequest) {
        if (context.committing) { await cx.sleep(0); continue; }
        const request = context.projectionRequest;
        const builder = this.project(context, request.limited);
        let step = builder.next();
        while (!step.done || context.committing) {
          if (!announced) { announced = true; cx.notify(); }
          await cx.sleep(0);
          if (!this.current(context) || context.projectionRequest !== request) break;
          if (!context.committing && !step.done) step = builder.next();
        }
        if (!this.current(context)) return;
        if (context.projectionRequest !== request) continue;
        this.publishProjection(step.value);
        context.projectionRequest = null; context.projectionError = null;
        context.preparing = false;
        cx.notify();
        return;
      }
    } catch {
      if (this.current(context)) {
        // Never replace a complete description with partial work. A later
        // verified (even equal) read may retry this failed projection.
        context.projectionRequest = null; context.needsPrepare = true;
        context.projectionError = "File list could not be prepared. Refresh to retry.";
        cx.notify();
      }
    } finally { context.preparing = false; }
  }

  // Keep the top visible path (and its offset within the page) when a
  // sibling is inserted, removed or expanded. If it disappeared, prefer
  // its nearest visible ancestor, then a surviving row from the old page.
  // The scroll handle retains native in-page scrolling; page changes reset
  // it explicitly, without inventing a pixel offset or a virtual click.
  publishProjection(next) {
    const previous = this.projection, start = this.pageStart;
    // A page turn/reveal can precede the next native layout. Until its
    // description has been drawn, the handle still reports the old page.
    const offset = this.drawnPageRevision === this.pageRevision
      ? Math.max(0, Math.min(PAGE_ROWS - 1, Math.floor(((this.scroll.offset()?.y ?? 0) - TREE_PADDING) / ROW_HEIGHT)))
      : this.scrollAnchorOffset;
    const anchor = previous.rows[start + offset] ?? previous.rows[start];
    let at = anchor?.path;
    while (at && !next.byPath.has(at)) at = parentOf(at);
    let row = at ? next.byPath.get(at) : null;
    if (!row && anchor) {
      for (let distance = 1; distance < PAGE_ROWS && !row; distance++) {
        for (const index of [offset + distance, offset - distance]) {
          if (index < 0 || index >= PAGE_ROWS) continue;
          row = next.byPath.get(previous.rows[start + index]?.path);
          if (row) break;
        }
      }
    }
    this.projection = next; this.entries = next.entries; this.limited = next.limited;
    this.pageRevision++;
    if (!anchor) {
      const selectedIndex = next.byPath.get(this.file)?.index ?? 0;
      this.pageStart = Math.floor(selectedIndex / PAGE_ROWS) * PAGE_ROWS;
      this.scrollAnchorOffset = selectedIndex - this.pageStart;
      this.scroll.scroll_to_item(this.scrollAnchorOffset);
    } else {
      this.pageStart = row ? Math.max(0, row.index - offset) : Math.min(start, Math.max(0, next.rows.length - PAGE_ROWS));
      this.scrollAnchorOffset = row ? row.index - this.pageStart : 0;
      this.scroll.scroll_to_item(this.scrollAnchorOffset);
    }
  }

  toggle(path, context, cx) {
    if (!this.current(context)) return;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        context.dirs.get(folder)?.dispose(); context.dirs.delete(folder); context.issues.delete(folder);
      }
    } else {
      this.folders.add(path);
      this.folderLane(context, path);
      this.refresh(cx);
    }
    this.saveTree();
    cx.spawn(cx => this.prepare(context, context.limit ?? this.limited, cx));
  }

  // The descriptor is stamped with the exact accepted parent lane payload.
  // A newer lane must not lend authority to an older still-displayed row
  // while the projection is being built. The page revision also fences
  // queued handlers after paging/reveal, independently of source revisions.
  rowGuard(row, context, tab) {
    const { path, entry, lane, good } = row;
    return { context, path, entry, row, lane, good, tab, pageRevision: this.pageRevision,
      token: lane?.good === good ? lane.authority() : null };
  }

  rowCurrent(guard, action = true) {
    const { context, path, row, lane, good, token, tab, pageRevision } = guard;
    if (!this.current(context) || this.tab(context) !== tab || this.pageRevision !== pageRevision ||
      this.projection.byPath.get(path) !== row || !lane || lane !== context.dirs.get(parentOf(path)) || lane.good !== good) return false;
    if (action && !lane.permits(token)) return false;
    for (let parent = parentOf(path); parent; parent = parentOf(parent)) {
      const ancestor = this.projection.byPath.get(parent), source = context.dirs.get(parentOf(parent));
      if (!this.folders.has(parent) || !ancestor || ancestor.lane !== source || ancestor.good !== source?.good ||
        (action && source.phase !== "ready")) return false;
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
    const current = () => this.current(context) && !context.preparing && this.tab(context) === tab && this.file === path &&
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
  close() { this.saveTree(); this.closed = true; this.retire(this.context); this.scroll.release(); }

  rows(t, context, tab) {
    return this.projection.rows.slice(this.pageStart, this.pageStart + PAGE_ROWS).map(row => {
      const { path, entry, depth, open, lane } = row;
      const stale = lane.good !== row.good || lane.phase === "stale" || lane.disposed;
      const mark = this.marks[markPath(this.root, path)];
      const guard = this.rowGuard(row, context, tab);
      const childLane = entry.dir && open ? context.dirs.get(path) : null;
      return h_flex().id(`file-${path}`).h(ROW_HEIGHT).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .when(this.file === path && !entry.dir, el => el.bg(t.selected))
        .on_click((e, cx) => this.rowClick(guard, open, e, cx))
        .on_mouse_down("right", (e, cx) => this.rowMenu(guard, e, cx))
        .child(entry.dir ? svg(`mods/workspace-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/workspace-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_color(stale ? t.dim : t.foreground).child(entry.name))
        .when(!!childLane?.error, el => el.child(div().text_size(11).text_color(t.blocked).child(childLane.good ? "Stale" : "Not read")))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(context.git.error ? t.dim : mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(context.git.error ? mark + "?" : mark)));
    });
  }

  page(context, tab, revision, start, cx, reveal = null) {
    if (!this.current(context) || this.tab(context) !== tab || this.pageRevision !== revision) return;
    this.pageStart = start;
    this.pageRevision++;
    this.scrollAnchorOffset = reveal === null ? 0 : reveal - start;
    this.scroll.scroll_to_item(this.scrollAnchorOffset);
    cx.notify();
  }

  pager(context, t, tab) {
    const count = this.projection.rows.length, start = this.pageStart, end = Math.min(start + PAGE_ROWS, count);
    const selectionRow = this.projection.byPath.get(this.file), revision = this.pageRevision, selection = this.selectionRevision;
    const selected = selectionRow && !selectionRow.entry.dir ? selectionRow : null;
    if (count <= PAGE_ROWS && !selected) return null;
    const last = Math.max(0, Math.floor((count - 1) / PAGE_ROWS) * PAGE_ROWS);
    const go = (to, cx, reveal = null) => this.page(context, tab, revision, to, cx, reveal);
    const button = (id, label, name, enabled, action) => {
      const click = (e, cx) => { cx.stop_propagation(); if (enabled) action(cx); };
      return div().id(id).px(4).py(3).rounded(4).text_size(12)
        .text_color(enabled ? t.foreground : t.dim).accessibility_label(name)
        .tab_stop(true).when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
        .on_click(click).on_key_down((e, cx) => {
          if (["enter", "space", " "].includes(e.key)) click(e, cx);
          else if (e.key === "home" && start > 0) { cx.stop_propagation(); go(0, cx); }
          else if (e.key === "end" && end < count) { cx.stop_propagation(); go(last, cx); }
          else if (e.key === "pageup" && start > 0) { cx.stop_propagation(); go(Math.max(0, start - PAGE_ROWS), cx); }
          else if (e.key === "pagedown" && end < count) { cx.stop_propagation(); go(end, cx); }
        }).child(label);
    };
    return h_flex().id("files-pager").px(6).gap(3).flex_none().items_center().text_size(11)
      .child(button("files-first", "«", "First file page", start > 0, cx => go(0, cx)))
      .child(button("files-prev", "‹", "Previous file page", start > 0, cx => go(Math.max(0, start - PAGE_ROWS), cx)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`${count ? start + 1 : 0}–${end} / ${count}`))
      .child(button("files-next", "›", "Next file page", end < count, cx => go(end, cx)))
      .child(button("files-last", "»", "Last file page", end < count, cx => go(last, cx)))
      .when(!!selected, el => el.child(button("files-reveal", "Reveal", "Reveal selected file", true, cx => {
        if (this.selectionRevision !== selection || this.file !== selected.path) return;
        go(selected.index >= start && selected.index < end ? start : Math.floor(selected.index / PAGE_ROWS) * PAGE_ROWS, cx, selected.index);
      })));
  }

  detail(context, t) {
    if (!context.cwd) return null;
    // Root and Git always have their own status. Other folder details follow
    // the page (including the parent of rows whose folder is on another page).
    // This prevents a many-folder error from eagerly constructing the whole
    // tree again as status lines. Each affected folder is reachable in order.
    const paths = new Set([""]);
    for (const row of this.projection.rows.slice(this.pageStart, this.pageStart + PAGE_ROWS)) {
      paths.add(parentOf(row.path));
      if (row.entry.dir && row.open) paths.add(row.path);
    }
    const statuses = [];
    let otherIssues = context.issues.size;
    for (const path of paths) {
      const lane = context.dirs.get(path);
      if (lane) statuses.push({ key: "folder-" + path, label: path || "Project files", ...lane.status });
      if (context.issues.has(path)) otherIssues--;
    }
    statuses.push({ key: "git", label: "Git marks", ...context.git.status });
    if (context.scan.manual) {
      const affected = statuses.filter(s => s.phase !== "ready");
      if (affected.length) for (const s of affected) s.manual = true;
      else statuses.push({ key: "manual", phase: "refreshing", manual: true, hasGood: true });
    }
    const detail = refreshDetail("files-refresh-detail", statuses, t);
    if (!otherIssues) return detail;
    return v_flex().flex_none()
      .when(!!detail, el => el.child(detail))
      .child(div().px(8).py(3).text_size(11).text_color(t.blocked)
        .child(`${otherIssues} other folder ${otherIssues === 1 ? "read needs" : "reads need"} attention · details on their pages`));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx, false, true);
    const element = this.view(this.context, theme(), this.tab(this.context));
    this.drawnPageRevision = this.pageRevision;
    return element;
  }

  view(context, t, tab) {
    const detail = this.detail(context, t), selected = this.file, selection = this.selectionRevision;
    const row = this.projection.byPath.get(selected);
    const guard = row && !row.entry.dir ? this.rowGuard(row, context, tab) : null;
    const pager = this.pager(context, t, tab);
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
      .when(!!context.projectionRequest && context.preparing, el => el.child(div().px(8).text_size(11).text_color(t.dim).child("Updating file list…")))
      .when(!!context.projectionError, el => el.child(div().px(8).text_size(11).text_color(t.blocked).child(context.projectionError)))
      .when(!!pager, el => el.child(pager))
      .when(!!this.actionError, el => el.child(div().px(8).py(4).text_size(12).text_color(t.blocked).child(this.actionError)))
      .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).p(TREE_PADDING).children(this.rows(t, context, tab))
        .when(!this.root || (rootLane?.good && this.entries.has("") && !this.entries.get("").length), el => el.child(div().p(8).text_size(12).text_color(t.dim)
          .child(!this.root ? "No folder" : rootLane.error ? "Last verified list is empty" : "No files")))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))));
  }
}
