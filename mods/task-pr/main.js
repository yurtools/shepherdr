// A task's Pull request: its PR on GitHub (state, checks, a link), as gh tells it, asked on the
// task's machine. The PR herdr-task opened (the task's record), else the one for its branch.
// Read only. A child of the Tasks panel's task view (taskwhere.js); it asks GitHub only while it
// shows: on showing, then every 30 s. Shepherdr's PrView, the Herdr way.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, shared, setShared, notify } from "herdr";
import { where, shown, PR } from "./taskwhere.js";
// gh's answer in words, as the web app's Pull request reads it (core/worktree.js).
import { PR_FIELDS, prOf, checksLine } from "./core/worktree.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { detailLink, sameValue } from "./detail-read.js";
import { activeTaskThread, threadIdentity } from "./task-thread-state.js";
import { readTaskRecord } from "./task-detail-read.js";

const EVERY = 30000;

// Scope includes the verified task record's owner, generation and exact PR
// locator; changing checks/wait bookkeeping in the task is not a new PR.
function currentWhere() {
  const w = where(), task = activeTaskThread();
  return w && task && w.identity === threadIdentity(task) &&
    w.selection === JSON.stringify([threadIdentity(task), task.at ?? null]) ? w : null;
}
const keyOf = w => w && JSON.stringify([w.selection, w.recordSource, w.created, w.machine, w.folder,
  w.branch, w.pr?.number ?? null, w.pr?.repo ?? null, w.pr?.url ?? null]);
const usable = w => !!w?.recordStatus?.hasGood && !w.recordStatus.error;
const httpUrl = s => typeof s === "string" && /^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/.test(s);
const count = n => Number.isSafeInteger(n) && n >= 0;
function checkValid(c) {
  if (!c || typeof c !== "object") return false;
  if (c.__typename === "StatusContext") return typeof c.context === "string" &&
    ["SUCCESS", "PENDING", "EXPECTED", "ERROR", "FAILURE"].includes(c.state) && (!c.targetUrl || httpUrl(c.targetUrl));
  return c.__typename === "CheckRun" && typeof c.name === "string" &&
    ["COMPLETED", "IN_PROGRESS", "QUEUED", "WAITING", "REQUESTED", "PENDING"].includes(c.status) &&
    (c.status !== "COMPLETED" || typeof c.conclusion === "string" && !!c.conclusion) &&
    (!c.detailsUrl || httpUrl(c.detailsUrl));
}

function verifiedPr(d, w) {
  if (!d || !Number.isSafeInteger(d.number) || d.number <= 0 || typeof d.title !== "string" ||
      !["OPEN", "CLOSED", "MERGED"].includes(d.state) || typeof d.isDraft !== "boolean" ||
      typeof d.headRefName !== "string" || typeof d.baseRefName !== "string" ||
      !count(d.additions) || !count(d.deletions) || !count(d.changedFiles) ||
      !Array.isArray(d.statusCheckRollup) || !d.statusCheckRollup.every(checkValid) || !httpUrl(d.url)) return false;
  const match = /^https:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(d.url);
  if (!match || Number(match[3]) !== d.number) return false;
  if (w.pr?.number && w.pr?.repo) {
    const repo = w.pr.repo.toLowerCase();
    return d.number === w.pr.number && (repo === match[2].toLowerCase() || repo === `${match[1]}/${match[2]}`.toLowerCase()) &&
      (!w.pr.url || w.pr.url === d.url);
  }
  return d.headRefName === w.branch;
}

// Asks only gh pr view. A missing branch is a verified empty; a nonzero
// other than GitHub's explicit no-PR answer is not.
async function ask(w, current) {
  const fail = error => ({ ok: false, error });
  try {
    if (!usable(w) || !current()) return fail("The task record could not be verified.");
    const link = await detailLink(w.machine);
    if (!current() || !sameValue(link, w.recordSource?.[0])) return fail("The task's machine connection changed.");
    const on = w.machine ?? undefined;
    let r;
    if (w.pr?.number && w.pr?.repo) {
      r = await exec("gh", ["pr", "view", String(w.pr.number), "--repo", w.pr.repo, "--json", PR_FIELDS], { on });
    } else if (w.pr) {
      return fail("The task's pull request identity is incomplete.");
    } else if (w.branch) {
      r = await exec("gh", ["pr", "view", w.branch, "--json", PR_FIELDS], { cwd: w.folder, on });
    } else {
      return { ok: true, data: { why: "This task works in its folder, with no branch of its own, so it has no pull request." } };
    }
    if (!current() || !sameValue(await detailLink(w.machine), link) || !current())
      return fail("The task's machine connection changed.");
    if (r?.code !== 0) {
      const err = String(r?.stderr ?? "").trim();
      if (!w.pr && r?.code === 1 && !String(r.stdout ?? "").trim() && /^no pull requests? found(?: for branch[^\n]*)?\.?$/i.test(err))
        return { ok: true, data: { why: "This task has no pull request." } };
      return fail("GitHub didn't answer. Refresh to retry.");
    }
    const d = JSON.parse(r.stdout);
    if (!verifiedPr(d, w)) return fail("GitHub returned incomplete or mismatched pull request data.");
    return { ok: true, data: { pr: prOf(d) } };
  } catch { return fail("GitHub didn't answer. Refresh to retry."); }
}

export default class PullRequest extends View {
  init(_props, cx) {
    this.lane = null;
    this.key = null;
    this.at = null;
    this.closed = false;
    cx.timer.every(EVERY, (cx) => this.refresh(cx));
  }

  scope(w) {
    const key = keyOf(w);
    if (key === this.key) return false;
    this.lane?.dispose();
    this.key = key;
    this.lane = w ? new RefreshLane(key) : null;
    this.at = null;
    this.copied = null;
    return true;
  }

  current(lane, key) {
    return !this.closed && this.lane === lane && keyOf(currentWhere()) === key;
  }

  close() { this.closed = true; this.lane?.dispose(); }

  refresh(cx, force = false) {
    if (!shown(PR) || this.closed) return;
    const w = currentWhere(), replaced = this.scope(w), lane = this.lane, key = this.key;
    if (replaced) cx.notify();
    if (!lane || !force && this.at != null && Date.now() - this.at < EVERY - 1000) return;
    // Mark at entry and completion. A redraw during a flight isn't another
    // show-trigger, but a genuinely due interval or explicit refresh can join.
    cx.spawn(async (cx) => {
      const changed = ({ content, status }) => {
        if (!this.current(lane, key)) return;
        if (content && lane.good) {
          const pr = lane.good.data.pr;
          const found = pr ? { identity: w.identity, selection: w.selection, terminal: w.terminal,
            recordSource: w.recordSource, branch: w.branch, number: pr.number } : null;
          if (!sameValue(found, shared("tasks.thread.pr") ?? null)) setShared("tasks.thread.pr", found);
        }
        if (content || status) cx.notify();
      };
      await lane.request(async ticket => {
        this.at = Date.now();
        const current = () => this.current(lane, key) && lane.current(ticket) && usable(currentWhere());
        const result = await ask(currentWhere(), current);
        if (this.current(lane, key)) this.at = Date.now();
        if (!result.ok || !current()) return { ok: false, error: result.error ?? "The task record changed during the read." };
        return { ...result, contentKey: JSON.stringify(result.data) };
      }, changed, { manual: force });
    });
  }

  refreshClick(lane, key, cx) {
    if (this.current(lane, key)) this.refresh(cx, true);
  }

  // A retained link doesn't borrow a replacement PR, or a result from a
  // known stale task. Verify the exact fresh PR/link on click, not by time.
  follow(lane, key, token, recordAuthority, pr, url, copy, cx) {
    const current = () => this.current(lane, key) && shown(PR) && lane.permits(token) &&
      currentWhere()?.recordStatus?.phase === "ready" && sameValue(currentWhere()?.recordAuthority, recordAuthority);
    if (!current()) return;
    const w = currentWhere(), want = activeTaskThread();
    cx.spawn(async (cx) => {
      const verifyRecord = async () => {
        if (!current()) return false;
        const record = await readTaskRecord(want, current), r = record.record;
        return current() && record.ok && !!r && sameValue(record.source, w.recordSource) &&
          keyOf({ ...w, created: r.created ?? null, folder: r.worktree || r.folder, branch: r.branch ?? null, pr: r.pr ?? null }) === key;
      };
      if (!await verifyRecord() || !current()) {
        if (current()) notify({ title: "Pull request changed", body: "Refresh the task and try again.", level: "error" });
        return;
      }
      const fresh = await ask(w, current);
      if (!current() || !fresh.ok || !sameValue(fresh.data.pr, pr) || !await verifyRecord() || !current()) {
        if (current()) notify({ title: "Pull request changed", body: "Refresh it and try again.", level: "error" });
        return;
      }
      if (!copy) return cx.open_url(url);
      cx.write_to_clipboard(url);
      this.copied = url;
      cx.timer.after(1500, cx => { if (this.current(lane, key) && this.copied === url) { this.copied = null; cx.notify(); } });
      cx.notify();
    });
  }

  // A secondary button: the line's colour, a thin outline, its icon then its words.
  button(id, icon, label, t, fn, enabled = true) {
    return h_flex().id(id).h(28).pl(8).pr(10).gap(6).flex_none().items_center().rounded(7)
      .border_1().border_color(t.border).text_size(12.5).text_color(t.muted)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
      .when(!enabled, el => el.opacity(0.6))
      .child(svg(icon).size(14).flex_none())
      .child(label);
  }

  note(text, t, error) {
    return v_flex().flex_1().items_center().justify_center().px(24).gap(8)
      .child(svg("mods/task-pr/git-pull-request.svg").size(18).flex_none().text_color(t.dim))
      .child(div().max_w(300).text_center().text_size(12.5).text_color(error ? t.ansi1 : t.dim).child(text));
  }

  render(cx) {
    const t = theme(), w = currentWhere(), replaced = this.scope(w);
    const lane = this.lane, key = this.key;
    if (shown(PR) && lane && !lane.flight && this.kick !== lane && (replaced || this.at == null || Date.now() - this.at >= EVERY)) {
      this.kick = lane;
      cx.timer.after(0, cx => {
        if (this.kick === lane) this.kick = null;
        if (this.current(lane, key)) this.refresh(cx);
      });
    }
    const res = lane?.good?.data;
    const root = v_flex().id("task-pr").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13);
    if (!w) {
      const task = activeTaskThread();
      if (!task) return root.child(this.note("No task open.", t));
      const record = shared("tasks.thread.recordStatus"), selection = JSON.stringify([threadIdentity(task), task.at ?? null]);
      const status = record?.selection === selection ? record : { phase: "pending", hasGood: false };
      const detail = refreshDetail("task-pr-record-detail", [{ key: "task", label: "Task", ...status }], t);
      if (detail) root.child(detail);
      return status.missing ? root.child(this.note("The task record no longer exists.", t))
        : root.child(this.note("Asking GitHub…", t));
    }
    const statuses = [{ key: "pr", ...lane.status }];
    if (!usable(w)) statuses.push({ key: "task", label: "Task", ...w.recordStatus });
    const detail = refreshDetail("task-pr-refresh-detail", statuses, t);
    const token = w.recordStatus?.phase === "ready" ? lane.authority() : null;
    root.child(h_flex().h(34).flex_none().px(8).items_center().gap(6).border_b(1).border_color(t.border)
      .child(div().flex_1().text_size(12).text_color(t.muted).child("Pull request"))
      .child(refreshButton("task-pr-refresh", "Refresh pull request", t, (_e, cx) => this.refreshClick(lane, key, cx), (e, cx) => {
        if (["enter", "space"].includes(e.keystroke)) { cx.stop_propagation(); this.refreshClick(lane, key, cx); }
      })));
    if (detail) root.child(detail);
    if (!res) return root;
    if (!res.pr) return root.child(this.note(res.why, t));
    const pr = res.pr;
    const checkKeys = new Map();
    // A state is a soft tint with its word in the colour (red is for what needs you, so Closed is grey).
    const tone = { open: ["Open", t.ansi2], draft: ["Draft", t.muted], merged: ["Merged", t.ansi5], closed: ["Closed", t.muted] }[pr.state];
    // Each state's word stays beside its mark: the web's checks say it (core/worktree.js CHECK_WORDS).
    const icon = { pass: ["mods/workspace-chrome/circle-check.svg", t.ansi2, "Passed"], fail: ["mods/task-pr/circle-x.svg", t.ansi1, "Failed"],
      pending: ["mods/workspace-chrome/clock.svg", t.working, "Running"], skip: ["mods/task-pr/circle-minus.svg", t.dim, "Skipped"] };
    return root
      // The bar the other views have: its state and number, the size of the change.
      .child(h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().h(20).px(8).flex().flex_none().items_center().rounded(10).bg(tone[1] + "24").text_color(tone[1]).font_medium().child(tone[0]))
        .child(div().flex_none().text_color(t.muted).child(`#${pr.number}`))
        .child(div().flex_1())
        .child(div().flex_none().text_color(t.dim).child(`${pr.files} ${pr.files === 1 ? "file" : "files"}`))
        .when(pr.add > 0, (e) => e.child(div().flex_none().text_color(t.ansi2).child(`+${pr.add.toLocaleString()}`)))
        .when(pr.del > 0, (e) => e.child(div().flex_none().text_color(t.ansi1).child(`−${pr.del.toLocaleString()}`))))
      .child(v_flex().id("task-pr-body").flex_1().min_h(0).overflow_y_scrollbar().p(16).gap(16)
        .child(v_flex().gap(8)
          .child(div().text_size(14).font_semibold().child(pr.title))
          .child(h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
            .child(svg("mods/workspace-chrome/git-branch.svg").size(12).flex_none())
            .child(div().min_w(0).truncate().child(`${pr.head} → ${pr.base}`)))
          .child(h_flex().gap(6).pt(4)
            .child(this.button("task-pr-open", "mods/chat-image/external-link.svg", "Open on GitHub", t, cx => this.follow(lane, key, token, w.recordAuthority, pr, pr.url, false, cx), !!token))
            .child(this.button("task-pr-copy", "mods/chat-image/copy.svg", this.copied === pr.url ? "Copied" : "Copy link", t,
              cx => this.follow(lane, key, token, w.recordAuthority, pr, pr.url, true, cx), !!token))))
        .child(v_flex().gap(4)
          .child(h_flex().gap(8).items_center().justify_between().text_size(12)
            .child(div().font_medium().text_color(t.muted).child("Checks"))
            .when(pr.checks.length > 0, (e) => e.child(div().min_w(0).truncate().text_color(t.dim).child(checksLine(pr.checks)))))
          .when(!pr.checks.length, (e) => e.child(div().text_size(12).text_color(t.dim).child("No checks on it.")))
          .children(pr.checks.map(c => {
            const [ic, color] = icon[c.state];
            const k = JSON.stringify([c.workflow ?? null, c.name, c.url]);
            const n = (checkKeys.get(k) ?? 0) + 1;
            checkKeys.set(k, n);
            return h_flex().id(`task-pr-check-${k}-${n}`).h(30).mx(-8).px(8).gap(8).items_center().rounded(7)
              .when(Boolean(c.url && token), (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.follow(lane, key, token, w.recordAuthority, pr, c.url, false, cx)))
              .child(svg(ic).size(14).flex_none().text_color(color))
              .child(div().flex_1().min_w(0).truncate().child(c.name))
              .when(Boolean(c.url), (e) => e.child(svg("mods/chat-image/external-link.svg").size(12).flex_none().text_color(t.dim)));
          }))));
  }
}
