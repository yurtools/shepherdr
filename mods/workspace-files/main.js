import { projectFolder, saveProjectFolder } from "./project-folder.js";
// Derived from Herdr files (Apache-2.0; LICENSE-herdr). This clone keeps the tree visible and opens a separate document pane.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { spaces, hc, machines, watchFolder, theme, run, shared, setShared, appHome, pickFolder, openOverlay } from "herdr";
import * as fs from "fs/promises";
import { fileLocation } from "./core/documents.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { remoteConnection } from "./core/remote-session.js";
import { refreshButton } from "./pane-refresh-view.js";
import { fileTab, openWorkspaceFile } from "./workspace-file-open.js";
import { directory, explorerGit, FILE_GIT_LABELS, folderSnapshot, readMarks, TOTAL } from "./tree-read.js";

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
const FILE_GIT_ICONS = {
  modified: "●", staged: "+", untracked: "?", conflict: "!", ahead: "↑", pushed: "✓", different: "↔", tracked: "○",
};
const behindLabel = repo => repo?.behind ? `${repo.behind} ${repo.behind === 1 ? "commit" : "commits"} behind upstream` : "";
const branchTitle = branch => branch.detached ? `Detached · ${branch.branch}` : branch.branch;

function branchBadge(t, branch, stale = false) {
  const title = branchTitle(branch), behind = behindLabel(branch);
  return h_flex().h(22).min_w(0).max_w("60%").gap(5).items_center().px(6).rounded(5).bg(t.raised)
    .tooltip([title, behind, branch.top].filter(Boolean).join("\n"))
    .when(!!behind, el => el.child(div().flex_none().text_size(12).font_semibold().text_color(t.accent).child(`↓${branch.behind}`)))
    .child(svg("mods/workspace-chrome-shepherdr/git-branch.svg").size(13).flex_none().text_color(t.muted))
    .child(div().min_w(0).truncate().text_ellipsis_middle().text_size(14).font_semibold()
      .text_color(stale ? t.dim : t.foreground).child(title));
}
const emptyProjection = () => ({ entries: new Map(), rows: Object.freeze([]), byPath: new Map(), limited: false });
const REFUSAL = "File selection is no longer verified. Refresh and try again.";
const failed = error => ({ ok: false, error });
const verified = data => ({ ok: true, data, contentKey: JSON.stringify(data) });

export default class Files extends View {
  init(_props, cx) {
    try { this.saved = new Map(JSON.parse(localStorage.getItem("tree-state") ?? "[]")); } catch { this.saved = new Map(); }
    this.folders = new Set(); this.marks = {};
    this.scroll = ScrollHandle.new();
    this.treeFocus = cx.focus_handle?.();
    this.filter = InputState.new({ placeholder: "Filter by name" });
    this.filter.on("change", (_e, cx) => this.setFilter(this.filter.value(), cx));
    this.filter.on("submit", (_e, cx) => { this.treeFocus?.focus(); cx.notify(); });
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
    context.gitDetails.dispose();
    this.watching?.cancel(); this.watching = null; this.watched = null;
  }

  startContext(next, loc, cx) {
    if (this.context) {
      this.rememberTree();
      this.retire(this.context);
    }
    const saved = this.saved.get(next);
    const context = { ...loc, key: next, link: null, scan: new RefreshLane(next), dirs: new Map(), paths: [""],
      reads: new Map(), expanding: new Set(), issues: new Set(), head: null,
      git: new RefreshLane(next + ":git"), gitDetails: new RefreshLane(next + ":git-details") };
    this.context = context;
    this.root = loc.cwd; this.on = loc.on;
    this.resetProjection(); this.marks = {}; this.actionError = null;
    this.filterText = ""; this.filterAnchor = null; this.fullProjection = this.projection;
    cx?.spawn(() => { if (this.current(context)) this.filter?.set_value(""); });
    this.focusedPath = saved?.focusedPath ?? null; this.openAnchor = saved?.anchor ?? null;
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

  sortedFolders() { return ["", ...this.folders].sort(folderOrder); }

  async linkFor(context) {
    if (!readable(context.on)) throw Error("Machine is not available.");
    return context.on ? JSON.stringify(await remoteConnection(hc, context.on + "/files")) : null;
  }

  async readFolder(context, path, lane) {
    const active = context.reads.get(path);
    if (active?.lane === lane) return active.result;
    // A closed/reopened folder must do a new read, but still serialize with a
    // retired read of the same directory on this core.
    if (active) await active.result.catch(() => {});
    if (!this.current(context) || context.dirs.get(path) !== lane || lane.disposed)
      throw Error("Folder read was replaced.");
    if (context.reads.has(path)) return this.readFolder(context, path, lane);
    const attempt = { lane, result: directory(fullPath(context.cwd, path), context.on, !path) };
    context.reads.set(path, attempt);
    try { return await attempt.result; }
    finally { if (context.reads.get(path) === attempt) context.reads.delete(path); }
  }

  async expandFolder(path, context, lane, cx) {
    const parent = parentOf(path);
    const source = context.dirs.get(parent), authority = source?.authority();
    const scope = () => this.current(context) && this.folders.has(path) && context.dirs.get(path) === lane;
    const current = () => scope() && source === context.dirs.get(parent) && source?.permits(authority);
    if (!current()) { this.refresh(cx); return; }
    context.expanding.add(lane);
    let repaint = false, replaced = false;
    try {
      await lane.request(async ticket => {
        const verify = async () => {
          if (!context.on) return true;
          const same = await this.linkFor(context) === context.link;
          replaced ||= !same;
          return same;
        };
        if (!await verify() || !current() || !lane.current(ticket)) return failed("Folder read was replaced.");
        const value = await this.readFolder(context, path, lane);
        if (!await verify() || !current() || !lane.current(ticket)) return failed("Parent folder could not be verified.");
        return verified(folderSnapshot(value, TOTAL));
      }, delta => { repaint ||= delta.status || delta.content; });
    } finally { context.expanding.delete(lane); }
    if (!scope()) return;
    if (replaced) {
      this.startContext(context.key, location(), cx);
      cx.notify(); this.refresh(cx); return;
    }
    if (lane.error) context.issues.add(path); else context.issues.delete(path);
    if (repaint) await this.prepare(context, context.limit ?? this.limited, cx);
    return repaint;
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
          if (this.current(context) && paths?.length) this.watchedChange(context, paths, cx);
        }
      } catch {
        if (this.watched === context) this.watched = null; // next fallback retries
      } finally {
        if (this.context === context) this.watching = null;
      }
    });
  }

  watchedChange(context, paths, cx) {
    const prefix = context.cwd.replace(/\/$/, "") + "/";
    const changed = paths.map(path => typeof path === "string" && path.startsWith(prefix) ? path.slice(prefix.length) : "");
    // A root, ambiguous batch, or change to an expanded folder itself can
    // alter the tree's topology. Keep the full scan for those observations.
    const parent = parentOf(changed[0] ?? "");
    const lane = context.dirs.get(parent);
    if (!parent || context.scan.flight || lane?.flight || !lane?.authority() ||
      changed.some(path => !relativePath(path, context.cwd) || parentOf(path) !== parent || this.folders.has(path)))
      return this.refresh(cx);
    cx.spawn(async cx => {
      const prepared = await this.expandFolder(parent, context, lane, cx);
      if (this.current(context)) {
        this.refreshGit(context, context.gitHint, cx);
        if (!prepared) this.refreshGitDetails(context, cx);
      }
    });
  }

  refresh(cx, manual = false, drawing = false) {
    if (this.closed) return;
    const loc = location(), next = JSON.stringify(loc);
    const changed = this.context?.key !== next;
    const old = this.context;
    const context = changed ? this.startContext(next, loc, cx) : old;
    if (changed && old && !drawing) cx.notify();
    if (!context.cwd) return;
    if (!readable(context.on)) return this.unavailable(context, cx);
    this.watch(context, cx);
    // Batch refreshes coalesce. A folder's first read can run alongside the
    // batch, and the per-path transport serializes reads of the same folder.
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
    context.gitDetails.unavailable(reason, delta => { changed ||= delta.status || delta.content; });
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
    context.gitDetails.dispose();
    context.dirs = new Map(); this.folderLane(context, "");
    context.git = new RefreshLane(JSON.stringify([context.key, link, "git"]));
    context.gitDetails = new RefreshLane(JSON.stringify([context.key, link, "git-details"]));
    context.head = null; context.gitHint = undefined;
    context.projectionRequest = null; context.projectionError = null; context.paths = [""]; context.issues.clear(); context.limit = false;
    this.resetProjection(); this.marks = {};
    context.needsPrepare = false; context.needsNotify = false;
    if (hadState) cx.notify();
  }

  async scan(context, ticket, cx) {
    const current = () => this.current(context) && context.scan.current(ticket);
    // Capture the exact expanded folder lanes. Closing and reopening one
    // disposes its old lane; the trailing scan reads the new expansion.
    let results = [], omitted = [], limited = false, gitHint, paths;
    try {
      const link = await this.linkFor(context);
      if (!current()) return failed("File read was replaced.");
      this.bindLink(context, ticket, link, cx);
      paths = this.sortedFolders();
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
            const value = await this.readFolder(context, path, lane);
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
      const after = context.on ? await this.linkFor(context) : link;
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
        if (lane.disposed || context.expanding.has(lane)) continue;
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
    context.paths = this.sortedFolders();
    context.gitHint = gitHint;
    this.refreshGit(context, gitHint, cx);
    allGood &&= [...context.dirs.values()].every(lane => lane.phase === "ready");
    if (allGood && this.actionError === REFUSAL) {
      this.actionError = null; context.needsNotify = true;
    }
    const prepare = context.needsPrepare || (context.limit ?? false) !== limited;
    context.limit = limited;
    context.needsPrepare = false;
    if (prepare) {
      context.needsNotify = false; // publication notifies, even if no layout is mounted
      await this.prepare(context, limited, cx);
    } else {
      this.refreshGitDetails(context, cx);
      if (context.needsNotify) { context.needsNotify = false; cx.notify(); }
    }
    // Aggregate completion is the scheduling lane's only payload. Never
    // use its authority for rows; each folder/mark lane owns its data.
    return allGood ? { ok: true, data: true, contentKey: "complete" } : failed("Some file data could not be verified.");
  }

  refreshGit(context, gitHint, cx) {
    const lane = context.git, link = context.link;
    const current = () => this.current(context) && lane === context.git && link === context.link;
    if (!gitHint || context.dirs.get("")?.error) {
      lane.unavailable("Project folder could not be verified.", () => {});
      return;
    }
    cx.spawn(async cx => {
      if (!current()) return;
      let marks = this.marks, error = lane.error;
      await lane.request(async ticket => {
        const valid = () => current() && lane.current(ticket);
        const verify = async () => {
          if ((context.on && await this.linkFor(context) !== link) || !valid()) throw Error("Git source changed.");
        };
        await verify();
        const data = await readMarks(context, valid, gitHint, async head => {
          await verify();
          if (JSON.stringify(context.head ?? null) !== JSON.stringify(head)) {
            context.head = head;
            cx.notify();
          }
        });
        await verify();
        return verified(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
      }, delta => {
        if (current()) {
          this.marks = lane.good?.data ?? {};
          if (delta.content && !Object.keys(this.marks).length && !Object.keys(marks).length) marks = this.marks;
          if (error === "Project folder could not be verified." && !lane.error) error = null;
        }
      });
      if (current() && (this.marks !== marks || lane.error !== error)) cx.notify();
    });
  }

  repositoryOf(path, context) {
    for (let parent = parentOf(path); parent; parent = parentOf(parent)) {
      if (this.fullProjection?.byPath.get(parent)?.entry.repository) return parent;
    }
    return context.gitHint === "absent" ? null : "";
  }

  gitGroups(context) {
    const groups = new Map();
    if (context.gitHint === "present") groups.set("", { path: "", files: [] });
    for (const row of this.projection.rows.slice(this.pageStart, this.pageStart + PAGE_ROWS)) {
      if (row.lane.phase !== "ready" || row.lane.good !== row.good) continue;
      const { entry, path } = row;
      const root = entry.dir ? (entry.repository ? path : null) : this.repositoryOf(path, context);
      if (root === null) continue;
      if (!groups.has(root)) groups.set(root, { path: root, files: [] });
      if (!entry.dir) groups.get(root).files.push(path);
    }
    return [...groups.values()];
  }

  refreshGitDetails(context, cx) {
    if (!this.current(context) || !context.gitHint || context.gitHint === "missing" || context.dirs.get("")?.error ||
      !this.gitGroups(context).length) return;
    const lane = context.gitDetails, link = context.link;
    const current = () => this.current(context) && lane === context.gitDetails && link === context.link;
    cx.spawn(async cx => {
      if (!current()) return;
      await lane.request(async ticket => {
        const groups = this.gitGroups(context), request = JSON.stringify(groups);
        const verify = async () => {
          if ((context.on && await this.linkFor(context) !== link) || !current() || !lane.current(ticket) ||
            !context.gitHint || context.gitHint === "missing" || request !== JSON.stringify(this.gitGroups(context)))
            throw Error("File Git details source changed.");
        };
        if (!groups.length) return verified({ branches: {}, files: {} });
        await verify();
        const data = await explorerGit(context.cwd, context.on, groups);
        await verify();
        return verified(data);
      }, delta => { if (current() && (delta.content || (delta.status && lane.good))) cx.notify(); });
    });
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
        limited ||= good.data.limited || all.length > admitted.length;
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
        const reveal = context.reveal;
        context.reveal = null;
        if (reveal && this.tab(context) === reveal.tab) {
          const row = this.projection.byPath.get(reveal.path);
          if (row) this.focusRow(row, context, reveal.tab, cx);
        }
        this.refreshGitDetails(context, cx);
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
    this.fullProjection = next;
    if (this.filterText) next = this.filtered(next);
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
    if (!anchor || this.openAnchor !== null && this.openAnchor !== undefined) {
      const selectedIndex = next.byPath.get(this.openAnchor ?? this.file)?.index ?? 0;
      this.openAnchor = null;
      this.pageStart = Math.floor(selectedIndex / PAGE_ROWS) * PAGE_ROWS;
      this.scrollAnchorOffset = selectedIndex - this.pageStart;
      if (this.scrollAnchorOffset !== offset) this.scroll.scroll_to_item(this.scrollAnchorOffset);
    } else {
      this.pageStart = row ? Math.max(0, row.index - offset) : Math.min(start, Math.max(0, next.rows.length - PAGE_ROWS));
      this.scrollAnchorOffset = row ? row.index - this.pageStart : 0;
      if (this.scrollAnchorOffset !== offset) this.scroll.scroll_to_item(this.scrollAnchorOffset);
    }
  }

  filtered(projection) {
    const paths = new Set();
    for (const row of projection.rows) {
      if (!row.entry.name.toLowerCase().includes(this.filterText)) continue;
      for (let path = row.path; path && !paths.has(path); path = parentOf(path)) paths.add(path);
    }
    const rows = projection.rows.filter(row => paths.has(row.path)).map((row, index) => ({ ...row, index }));
    return { ...projection, rows, byPath: new Map(rows.map(row => [row.path, row])) };
  }

  anchorPath() {
    const offset = this.drawnPageRevision === this.pageRevision
      ? Math.max(0, Math.floor(((this.scroll.offset()?.y ?? 0) - TREE_PADDING) / ROW_HEIGHT))
      : this.scrollAnchorOffset;
    return this.projection.rows[this.pageStart + Math.min(PAGE_ROWS - 1, offset)]?.path
      ?? this.projection.rows[this.pageStart]?.path ?? null;
  }

  setFilter(value, cx) {
    if (!this.context) return;
    const query = (value ?? "").trim().toLowerCase();
    if (query === this.filterText) return;
    if (query && !this.filterText) this.filterAnchor = this.anchorPath();
    this.openAnchor = query ? "" : this.filterAnchor ?? "";
    this.filterText = query;
    if (!query) this.filterAnchor = null;
    this.publishProjection(this.fullProjection ?? this.projection);
    this.refreshGitDetails(this.context, cx);
    cx.notify();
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
      const lane = this.folderLane(context, path);
      cx.spawn(cx => this.expandFolder(path, context, lane, cx));
    }
    context.paths = this.sortedFolders();
    this.saveTree();
    cx.notify();
    cx.spawn(cx => this.prepare(context, context.limit ?? this.limited, cx));
  }

  collapseAll(context, cx) {
    if (!this.current(context) || !this.folders.size) return;
    for (const [path, lane] of context.dirs) if (path) { lane.dispose(); context.dirs.delete(path); }
    this.folders.clear();
    context.issues = new Set([...context.issues].filter(path => path === ""));
    context.paths = [""];
    context.limit = context.dirs.get("")?.good?.data.limited ?? false;
    this.saveTree();
    cx.spawn(cx => this.prepare(context, context.limit, cx));
  }

  selectedPath(context, tab) {
    const record = shared("workspace.document.active")?.[tab];
    if (record?.root === context.cwd && record?.on === context.on && record?.space === context.space) {
      const prefix = context.cwd.replace(/[\\/]$/, "") + "/";
      if (record.path?.startsWith(prefix)) {
        const path = record.path.slice(prefix.length);
        if (relativePath(path, context.cwd)) return path;
      }
    }
    return this.file;
  }

  reveal(context, tab, cx) {
    const path = this.selectedPath(context, tab);
    if (!this.current(context) || !tab || !relativePath(path, context.cwd)) return;
    this.filter?.set_value("");
    this.setFilter("", cx);
    const ancestors = [];
    for (let p = parentOf(path); p; p = parentOf(p)) ancestors.unshift(p);
    cx.spawn(async cx => {
      for (const folder of ancestors) {
        if (!this.current(context) || this.tab(context) !== tab) return;
        const source = context.dirs.get(parentOf(folder));
        if (!source?.authority() || !source.good.data.rows.some(row => row.dir && row.name === nameOf(folder)))
          return this.refuse(cx, context);
        this.folders.add(folder);
        const lane = this.folderLane(context, folder);
        context.paths = this.sortedFolders();
        if (!lane.authority() && !lane.flight) await this.expandFolder(folder, context, lane, cx);
      }
      if (!this.current(context) || this.tab(context) !== tab) return;
      const source = context.dirs.get(parentOf(path));
      if (!source?.authority() || !source.good.data.rows.some(row => !row.dir && row.name === nameOf(path)))
        return this.refuse(cx, context);
      this.file = path;
      this.selectionRevision++;
      this.focusedPath = path;
      context.reveal = { path, tab };
      await this.prepare(context, context.limit ?? this.limited, cx);
      if (this.current(context)) this.saveTree();
    });
  }

  focusRow(row, context, tab, cx) {
    this.focusedPath = row.path;
    const start = this.pageStart;
    if (row.index < start || row.index >= start + PAGE_ROWS)
      this.page(context, tab, this.pageRevision, Math.floor(row.index / PAGE_ROWS) * PAGE_ROWS, cx, row.index);
    else { this.scroll.scroll_to_item(row.index - start); cx.notify(); }
  }

  treeKey(e, context, tab, cx) {
    if (!this.current(context) || this.tab(context) !== tab || e.modifiers?.control || e.modifiers?.platform || e.modifiers?.alt) return;
    const { rows, byPath } = this.projection;
    const row = byPath.get(this.focusedPath) ?? byPath.get(this.file) ?? rows[this.pageStart];
    if (!row) return;
    let next;
    switch (e.key) {
      case "up": next = rows[row.index - 1]; break;
      case "down": next = rows[row.index + 1]; break;
      case "home": next = rows[0]; break;
      case "end": next = rows.at(-1); break;
      case "left":
        if (row.open) this.toggle(row.path, context, cx); else next = byPath.get(parentOf(row.path));
        break;
      case "right":
        if (row.entry.dir && !row.open) this.toggle(row.path, context, cx);
        else if (row.open && parentOf(rows[row.index + 1]?.path ?? "") === row.path) next = rows[row.index + 1];
        break;
      case "enter": this.rowClick(this.rowGuard(row, context, tab), row.open, e, cx); break;
      default: {
        if (e.key.length !== 1 || e.key === " ") return;
        const now = Date.now();
        const letter = e.key.toLowerCase();
        const prefix = this.typeAhead?.until > now && this.typeAhead.prefix !== letter
          ? this.typeAhead.prefix + letter : letter;
        this.typeAhead = { prefix, until: now + 700 };
        next = rows.slice(row.index + 1).find(r => r.entry.name.toLowerCase().startsWith(prefix))
          ?? rows.find(r => r.entry.name.toLowerCase().startsWith(prefix));
      }
    }
    cx.stop_propagation();
    if (next) this.focusRow(next, context, tab, cx);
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
      this.startContext(context.key, location(), cx);
      cx.notify(); this.refresh(cx);
      return false;
    }
    if (!readable(context.on)) { this.unavailable(context, cx); return false; }
    return machines().some(m => m.name === context.on && m.layout === "ready");
  }

  tab(context) {
    return fileTab(context);
  }

  rowClick(guard, open, e, cx) {
    if (!this.rowCurrent(guard, false)) return this.refuse(cx, guard.context);
    this.focusedPath = guard.path;
    this.treeFocus?.focus();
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
    try { await openWorkspaceFile(context, tab, path, another); }
    catch (e) { if (this.current(context)) this.actionError = String(e.message ?? e); }
    if (this.current(context)) cx.notify();
  }

  findFile(context, tab) {
    if (!this.current(context) || !context.cwd || !tab || this.tab(context) !== tab) return;
    openOverlay({ mod: "workspace-file-search", kind: "dialog", frame: "none", width: 680, height: 0.7,
      props: { intent: "open", space: context.space, root: context.cwd, on: context.on, tab } });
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
    this.rememberTree();
    const states = [...this.saved].map(([key, value]) => [key, { ...value, folders: [...value.folders] }]);
    localStorage.setItem("tree-state", JSON.stringify(states));
  }
  rememberTree() {
    if (this.context) this.saved.set(this.context.key, { folders: [...this.folders], file: this.file,
      anchor: this.filterText ? this.filterAnchor : this.anchorPath(), focusedPath: this.focusedPath });
  }
  close() { this.saveTree(); this.closed = true; this.retire(this.context); this.scroll.release(); this.filter?.release(); this.treeFocus?.release(); }

  rows(t, context, tab) {
    return this.projection.rows.slice(this.pageStart, this.pageStart + PAGE_ROWS).map(row => {
      const { path, entry, depth, lane } = row;
      const open = entry.dir && this.folders.has(path);
      const stale = lane.good !== row.good || lane.phase === "stale" || lane.disposed;
      const details = !stale && context.gitHint && context.gitHint !== "missing" && !context.gitDetails?.error
        ? context.gitDetails?.good?.data : null;
      const branch = entry.repository ? details?.branches[path] : null;
      const status = !entry.dir ? details?.files[path] : null;
      const owner = this.repositoryOf(path, context);
      const state = status?.repo === owner ? status?.state : null;
      const mark = !entry.repository && !owner ? this.marks[markPath(this.root, path)] : null;
      const gitLabel = state ? FILE_GIT_LABELS[state] : mark ? `Git ${mark}${context.git.error ? " · last verified" : ""}` : "";
      const branchLabel = branch ? branchTitle(branch) : "";
      const behind = behindLabel(branch);
      const guard = this.rowGuard(row, context, tab);
      const childLane = entry.dir && open ? context.dirs.get(path) : null;
      const document = !entry.dir && /\.(?:md|pdf|docx?|xlsx?|csv|txt)$/i.test(entry.name);
      const icon = document ? "mods/workspace-chrome-shepherdr/file-text.svg"
        : `mods/workspace-files/${entry.dir ? "folder" : "file"}.svg`;
      const indent = Math.min(depth, 12) * 14;
      return h_flex().id(`file-${path}`).h(ROW_HEIGHT).flex_none().pl(7).pr(8).gap(5).items_center().rounded(5)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .when(!branch, el => el.tooltip([path, gitLabel].filter(Boolean).join(" · ")))
        .accessibility_label([(entry.dir ? (open ? "Expanded folder " : "Collapsed folder ") : "File ") + path, branchLabel, behind, gitLabel].filter(Boolean).join(", "))
        .when(this.file === path && !entry.dir, el => el.bg(t.selected))
        .when((this.focusedPath ?? this.file ?? this.projection.rows[this.pageStart]?.path) === path &&
          !!this.treeFocus?.is_focused?.(), el => el.border_1().border_color(t.accent))
        .on_click((e, cx) => this.rowClick(guard, open, e, cx))
        .on_mouse_down("right", (e, cx) => this.rowMenu(guard, e, cx))
        .when(indent > 0, el => el.child(div().w(indent).h(ROW_HEIGHT - 6).flex_none().border_l(1).border_color(t.border)))
        .child(entry.dir ? svg(`mods/workspace-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .when(!entry.dir, el => el.child(div().w(17).flex_none().text_center().text_size(12)
          .text_color(state === "pushed" || state === "tracked" ? t.dim : state === "ahead" ? t.accent :
            state === "conflict" || mark === "D" || mark === "U" ? t.ansi1 : state === "staged" || mark === "A" ? t.ansi2 :
            context.git.error && !state ? t.dim : t.blocked)
          .child(state ? FILE_GIT_ICONS[state] : mark ? mark + (context.git.error ? "?" : "") : "")))
        .child(svg(icon).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_color(stale ? t.dim : t.foreground)
          .when(!!branch, el => el.tooltip(path)).child(entry.name))
        .when(!!childLane && (!childLane.good || childLane.error), el => el.child(div().text_size(11)
          .text_color(childLane.error ? t.blocked : t.dim).child(childLane.error ? (childLane.good ? "Stale" : "Not read") : "Loading…")))
        .when(!!branch, el => el.child(branchBadge(t, branch).id(`git-branch-${path}`)));
    });
  }

  page(context, tab, revision, start, cx, reveal = null) {
    if (!this.current(context) || this.tab(context) !== tab || this.pageRevision !== revision) return;
    this.pageStart = start;
    this.pageRevision++;
    this.scrollAnchorOffset = reveal === null ? 0 : reveal - start;
    this.scroll.scroll_to_item(this.scrollAnchorOffset);
    this.refreshGitDetails(context, cx);
    cx.notify();
  }

  pager(context, t, tab) {
    const count = this.projection.rows.length, start = this.pageStart, end = Math.min(start + PAGE_ROWS, count);
    const selectionRow = this.projection.byPath.get(this.file), revision = this.pageRevision, selection = this.selectionRevision;
    const selected = selectionRow && !selectionRow.entry.dir ? selectionRow : null;
    const revealPath = this.selectedPath(context, tab);
    const pages = count > PAGE_ROWS;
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
    return h_flex().id("files-pager").w_full().px(8).gap(3).flex_none().items_center().text_size(11)
      .when(pages, el => el.child(button("files-first", "«", "First file page", start > 0, cx => go(0, cx)))
        .child(button("files-prev", "‹", "Previous file page", start > 0, cx => go(Math.max(0, start - PAGE_ROWS), cx))))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted)
        .child(pages ? `${count ? start + 1 : 0}–${end} / ${count}` : `${count} ${this.filterText ? "visible" : count === 1 ? "item" : "items"}`))
      .when(pages, el => el.child(button("files-next", "›", "Next file page", end < count, cx => go(end, cx)))
        .child(button("files-last", "»", "Last file page", end < count, cx => go(last, cx))))
      .when(!!revealPath, el => el.child(button("files-reveal", "Reveal", "Reveal active file", true, cx => {
        if (this.selectionRevision !== selection || this.selectedPath(context, tab) !== revealPath) return;
        if (!selected || selected.path !== revealPath || this.filterText) return this.reveal(context, tab, cx);
        go(selected.index >= start && selected.index < end ? start : Math.floor(selected.index / PAGE_ROWS) * PAGE_ROWS,
          cx, selected.index);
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
    if (context.git.error && context.dirs.get("")?.good && !context.dirs.get("")?.error)
      statuses.push({ key: "git", label: "Git marks", ...context.git.status });
    const lines = statuses.filter(s => s.error).map(s =>
      `${s.label}: ${s.hasGood ? "Last verified data" : "Not read"} · ${s.error}`);
    if (otherIssues) lines.push(`${otherIssues} other folder ${otherIssues === 1 ? "read needs" : "reads need"} attention`);
    const issue = this.actionError ?? context.projectionError;
    if (issue) lines.unshift(issue);
    const pending = context.scan.manual ? (lines.length ? "Retrying…" : "Refreshing…") : context.preparing ? "Updating file list…" :
      !context.dirs.get("")?.good ? "Reading project files…" : "";
    const text = [...lines, pending].filter(Boolean).join(" · ");
    return text ? div().id("files-refresh-detail").flex_1().min_w(0).truncate()
      .text_color(lines.length ? t.blocked : t.dim).accessibility_label(text).tooltip(text).child(text) : null;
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
    const button = (id, label, title, enabled, action) => {
      const click = (e, cx) => { if (enabled) { cx.stop_propagation(); action(cx); } };
      return div().id(id).h(24).px(4).flex().items_center().rounded(4).text_size(11)
        .accessibility_label(title).tooltip(title).text_color(enabled ? t.muted : t.dim)
        .when(enabled, el => el.tab_stop(true).cursor_pointer().hover(s => s.bg(t.hover)))
        .on_click(click).on_key_down((e, cx) => { if (["enter", "space", " "].includes(e.key)) click(e, cx); }).child(label);
    };
    const rootDetails = context.gitDetails?.error ? null : context.gitDetails?.good?.data.branches[""];
    const branch = context.head && { ...context.head,
      behind: rootDetails?.branch === context.head.branch ? rootDetails.behind : 0 };
    const changes = (e, cx) => {
      cx.stop_propagation();
      if (this.current(context)) run("layout.select", { stack: "panel-body", child: "changes" });
    };
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.keystroke === "ctrl-p" || e.keystroke === "cmd-p") { cx.stop_propagation(); this.findFile(context, tab); }
      })
      .child(h_flex().h(36).flex_none().px(8).gap(3).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().font_semibold().child("Files"))
        .child(button("files-find", "Find file", "Find and open a file in this workspace", !!context.cwd, () => this.findFile(context, tab)))
        .child(button("files-collapse", "Collapse", "Collapse all folders", !!this.folders.size, cx => this.collapseAll(context, cx)))
        .child(button("another-document", "+ Pane", "Open selected file in a new pane", !!selected, cx =>
          this.anotherDocument(context, selected, tab, selection, guard, rootLane, rootToken, cx)))
        .child(button("project-folder", "Folder…", "Choose the project folder", !context.on, cx => this.chooseRoot(context, tab, cx)))
        .child(refreshButton("files-refresh", "Refresh files", t, context.refreshClick, context.refreshKey)))
      .child(h_flex().h(25).flex_none().px(8).gap(6).items_center().text_size(11)
        .child(div().min_w(0).truncate().text_color(t.muted).tooltip(this.root ?? "").child(this.root?.split(/[\\/]/).pop() ?? ""))
        .child(detail ?? div().flex_1())
        .when(!!branch, el => el.child(branchBadge(t, branch, !!context.git.error).id("files-root-branch").cursor_pointer()
          .accessibility_label([`Open Changes for ${branchTitle(branch)}`, behindLabel(branch)].filter(Boolean).join(", "))
          .tab_stop(true).on_click(changes)
          .on_key_down((e, cx) => { if (["enter", "space", " "].includes(e.key)) changes(e, cx); }))))
      .when(!!this.filter, el => el.child(h_flex().h(32).flex_none().px(8).items_center()
        .child(div().flex_1().h(26).px(6).rounded(4).border_1().border_color(t.border).bg(t.raised)
          .child(Input.new(this.filter).w_full()))))
      .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).p(TREE_PADDING)
        .when(!!this.treeFocus, el => el.track_focus(this.treeFocus).tab_stop(true)
          .on_key_down((e, cx) => this.treeKey(e, context, tab, cx)))
        .children(this.rows(t, context, tab))
        .when(!!this.filterText && !!rootLane?.good && !this.projection.rows.length, el => el.child(div().p(8).text_size(12)
          .text_color(t.dim).child("No matches in the tree. Use Find file to search the workspace.")))
        .when(!this.root || (rootLane?.good && this.entries.has("") && !this.entries.get("").length), el => el.child(div().p(8).text_size(12).text_color(t.dim)
          .child(!this.root ? "No folder" : rootLane.error ? "Last verified list is empty" : "No files")))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))))
      .child(h_flex().h(26).flex_none().items_center().border_t(1).border_color(t.border).child(pager));
  }
}
