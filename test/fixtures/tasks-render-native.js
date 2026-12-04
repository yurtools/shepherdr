// Scratch-only full native Tasks draw. The benchmark replaces all herdr
// imports with its inert host; real GPUI builders, no Tasks.init or live data.
import { View, div } from "gpui-kit";
import { InputState, ScrollHandle, v_flex } from "gpui-base";
import { fixture, reads, terminals } from "./fixture-host.js";
import Tasks, * as tasksModule from "./tasks.js";
import { reportReason } from "./core/needs.js";
import { count, mode, long } from "./bench-config.js";

export default class Fixture extends View {
  init(_props, cx) {
    const host = this.host = Object.create(Tasks.prototype);
    const lists = fixture(count, mode, long);
    Object.assign(host, {
      lists, sources: new Map(), closed: false, filters: [], here: false,
      shutKeys: new Set(), allDone: new Set(), asks: new Map(), reading: new Set(),
      prefixes: new Map(), shownAt: 0, filterAt: 0, searchAt: 0,
      query: InputState.new({ placeholder: "Filter tasks" }),
      listFocus: cx.focus_handle(), listScroll: ScrollHandle.new(), width: 480, archivedOpen: mode === "archive",
      refreshClick() {}, refreshKey() {},
    });
    for (const list of lists) {
      const source = host.source(list.machine);
      source.lane.good = { data: [list], contentKey: "fixture", authorityKey: "fixture" };
    }
    const prepareStart = performance.now();
    host.merge(); // exact published-list preparation, outside render
    this.prepareMs = performance.now() - prepareStart;
    if (mode === "blocked-ready") {
      // A previously completed exact report cache. The guarded controller
      // test exercises the cooperative completion/supersession separately.
      const parsed = new Map();
      host.reportReasons = new Map(terminals().map(k => {
        const msg = k.report.msg;
        if (!parsed.has(msg)) parsed.set(msg, reportReason(msg));
        return [k.address, { msg, reason: parsed.get(msg) }];
      }));
    }
    if (mode === "search") host.query.set_value("synthetic");
    if (mode === "tail-search") host.query.set_value("needle-at-tail");
    if (mode.startsWith("archive-search")) host.query.set_value("4999");
    if (mode === "archive-search-ready" && host.archiveTicket) {
      const ticket = host.archiveTicket(host.archiveIndex, "4999");
      const search = tasksModule.archiveMatches(ticket);
      let result;
      do { result = search.next(); } while (!result.done);
      host.archiveWanted = ticket;
      host.archiveResult = { ticket, rows: result.value };
    }
    this.rows = 0;
    for (const method of ["row", "needRow", "autoRow"]) {
      const original = host[method];
      host[method] = (...args) => { this.rows++; return original.apply(host, args); };
    }
  }
  render(cx) {
    for (const key of Object.keys(reads)) delete reads[key];
    this.rows = 0;
    const start = performance.now();
    const view = this.host.render(cx);
    const ms = performance.now() - start;
    return v_flex().size_full().child(div().child("TASKS_BENCH " + JSON.stringify({
      count, mode, long, rows: this.rows, ms, prepareMs: this.prepareMs, reads,
    }))).child(view);
  }
}
