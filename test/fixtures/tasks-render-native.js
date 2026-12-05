// Scratch-only full native Tasks draw. The benchmark replaces all herdr
// imports with its inert host; real GPUI builders, no Tasks.init or live data.
import { View, div } from "gpui-kit";
import { InputState, ScrollHandle, v_flex } from "gpui-base";
import { fixture, reads, terminals } from "./fixture-host.js";
import Tasks, * as tasksModule from "./tasks.js";
import { reportReason } from "./core/needs.js";
import { count, mode, long, budget, busy, pending } from "./bench-config.js";
import { buildIndex, preparePlan } from "./task-plan.js";
import { inboxSnapshot } from "./native-requests.js";
import { shared } from "./fixture-host.js";
const steps = (work, times) => {
  let step;do {const at=performance.now();step=work.next();times.push(performance.now()-at);}while(!step.done);
  return step.value;
};

export default class Fixture extends View {
  init(_props, cx) {
    const host = this.host = Object.create(Tasks.prototype);
    const lists = fixture(count, mode, long, budget,busy);
    Object.assign(host, {
      lists, sources: new Map(), closed: false, filters: [], here: false,
      shutKeys: new Set(mode === "folded" ? ["todo"] : []), allDone: new Set(mode === "expanded" ? ["done"] : []), asks: new Map(), reading: new Set(),
      prefixes: new Map(), shownAt: 0, filterAt: 0, searchAt: 0,
      query: InputState.new({ placeholder: "Filter tasks" }),
      listFocus: cx.focus_handle(), listScroll: ScrollHandle.new(), width: 480, archivedOpen: mode === "archive",
      refreshClick() {}, refreshKey() {},
    });
    for (const list of lists) {
      const source = host.source(list.machine);
      source.lane.good = { data: [list], contentKey: "fixture", authorityKey: "fixture" };
    }
    this.indexSlices=[];this.planSlices=[];
    const prepareStart = performance.now();
    // Keep the before controller untouched. The after fixture drains actual
    // pure generator steps in init (not a demonstration of native scheduling).
    if (host.planInputs) {
      host.merge({spawn(){}});
      this.indexSlices.push(performance.now()-prepareStart);
      if (host.archiveIndex?.lists!==host.lists && !pending) host.archiveIndex=steps(buildIndex(host.lists),this.indexSlices);
      host.indexReading=false;
    } else host.merge();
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
    if (host.planInputs && !pending) {
      host.frame={};
      const inert={spawn(){},timer:{after(){throw Error("Unexpected prune in fixture")}}};
      const {input,key}=host.planInputs(host.lists,null,inboxSnapshot(shared),true,inert);
      const staticInput=host.staticInputs(input);
      const ticket={input:staticInput,key};host.planWanted=ticket;
      host.planResult={ticket,plan:steps(preparePlan(staticInput),this.planSlices)};
      host.frame=null;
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
    // Fixed finite adjacent work, not live stress or another window.
    if(busy){let a=0;for(let i=0;i<20000;i++)a=(a+i)%173;this.busyValue=a;}
    const start = performance.now();
    const view = this.host.render(cx);
    const ms = performance.now() - start;
    return v_flex().size_full().child(div().child("TASKS_BENCH " + JSON.stringify({
      count, mode, long, budget,busy,pending,rows: this.rows, ms, prepareMs: this.prepareMs, indexSlices:this.indexSlices,planSlices:this.planSlices,cacheHit: this.host.planInputs?Boolean(this.host.planResult&&this.host.planResult.ticket===this.host.planWanted):null,reads,
    }))).child(view);
  }
}
