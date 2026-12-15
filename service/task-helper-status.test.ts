import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { Model } from "./model.ts";
import { Hub } from "./hub.ts";
import * as T from "../core/tasks.js";
import * as Owner from "../core/task-owner.js";
import * as CV from "../core/chat-view.js";
// Before-check archives do not yet contain the shared classifier.
const Helpers = await import("../core/task-helpers.js").catch(() => ({}));
const TaskObservation = (await import("./task-observation.ts").catch(() => null))?.TaskObservation;

const fixture = JSON.parse(readFileSync(new URL("../test/fixtures/task-helper-status.json", import.meta.url), "utf8"));
const key = "demo#7";
const now = fixture.now;
const task = { id: 7, title: "Fixture", state: "running", started: now - 600_000 };
const list = { slug: "demo", prefix: "DEMO", name: "Fixture", folder: "/fixture/repo", machine: null, tasks: [task] };
const worker = { address: "t1", state: "live", status: { state: "idle" }, foreground: { name: "claude" }, labels: { "herdr.task": key, "herdr.role": "worker" }, created_ms: now - 600_000, pid: 10, status_ms: now - 500_000 };
const record = (c: any) => ({ address: c.address ?? "t2", state: c.state ?? "live", parent: c.parent ?? "t1", status: { state: c.status }, foreground: c.foreground,
  agent: "codex", labels: { "herdr.task": c.task ?? key, "herdr.role": "reviewer", "herdr.agent": "codex" }, created_ms: now - 600_000, pid: "pid" in c ? c.pid : 20, status_ms: now - 500_000, finished_ms: now - 1000 });

// Run the actual Tasks methods in an inert fixture; no native window, init or I/O.
const source = readFileSync(new URL("../mods/tasks/main.js", import.meta.url), "utf8");
const start = source.includes("  machineList()") ? "  machineList()" : "  live(list, task)";
const methods = source.slice(source.indexOf(start), source.indexOf("  // Why a queued task waits"));
const taskKeySource = source.match(/^const terminalTaskKey = .*;$/m)?.[0] ?? "";
const terminalTaskKey = await import("../mods/tasks/task-plan.js").then(m => m.terminalKey, () => null);
function native(terms: any[], observed: any = {}) {
  const rows = terms.map(k => ({ ...k, status: k.status?.state ?? null }));
  const deps = { ...T, ...Owner, ...CV, ...Helpers, ...(taskKeySource ? {} : { terminalTaskKey }), helper: CV.isHelper,
    terminals: () => rows, agents: () => rows.map(k => ({ address: k.address, status: k.status })),
    panes: () => [], chatPane: () => null, machines: () => [{ name: null, layout: "loaded" }, { name: "peer", layout: "loaded" }], ...observed };
  return new (new Function(...Object.keys(deps), `${taskKeySource} return class { ${methods} }`)(...Object.values(deps)))();
}
function web(terms: any[]) {
  const hub = new Hub("no-live-hc");
  hub.up = true;
  hub.terminals = new Map(terms.map(k => [k.address, k]));
  const puts: Record<string, any> = {};
  const model: any = new Model(hub, { put: (k: string, v: any) => { puts[k] = v; } } as any);

  return { hub, model, puts };
}
function section(view: any, l: any, t: any, native = false) {
  if (!native && TaskObservation) {
    const observed = new TaskObservation(view.hub.terminals.values());
    const key = { machine: l.machine ?? null, slug: l.slug, id: t.id };
    const live = observed.agents(key, t);
    const available = view.hub.up !== false && (key.machine == null || view.machines.includes(key.machine));
    return (T.place as any)(l, t, { live, helpers: observed.helpers(key, t, live, available), now }).section;
  }
  // Accepted before-check archives used the same classifiers through Model.
  const live = native ? view.live(l, t) : view.agentsOf(l, t);
  const helpers = native ? view.helpers(l, t, live) : view.helpersOf(l, t, live);
  return T.place(l, t, { live, helpers, now }).section;
}
for (const c of fixture.cases) test(`native/web helper activity: ${c.name}`, () => {
  const terms = [worker, record(c)];
  const n = native(terms), { model } = web(terms);
  for (const state of ["running", "ready"]) {
    const t = { ...task, state };
    const expected = state === "ready" && c.section === "needs" ? "ready" : c.section;
    expect([section(n, list, t, true), section(model, list, t)]).toEqual([expected, expected]);
  }
});

test("reconnect replaces a formerly Working helper with retained shell metadata, not another machine's task", () => {
  const helper = record(fixture.cases[0]);
  const { hub, model } = web([worker, helper]);
  expect(section(model, list, task)).toBe("working");
  const shell = { ...helper, foreground: { name: "bash", argv: ["bash", "-i"] } };
  (hub as any).event({ method: "missed", params: { terminals: [worker, shell, { ...helper, address: "peer/t2", parent: "t1" }] } });
  expect(section(model, list, task)).toBe("needs");
  expect(section(native([...hub.terminals.values()]), list, task, true)).toBe("needs");
  (hub as any).event({ method: "event", params: { type: "foreground", terminal: "t2", data: helper.foreground } });
  expect(section(model, list, task)).toBe("working");
});

test("owner observation is bounded and exact; current shell wins and reconnect cannot reuse an old generation", () => {
  const m = "peer";
  const w = { ...worker, address: `${m}/t1` };
  const helper = { ...record(fixture.cases[0]), address: `${m}/t2`, foreground: null };
  const l = { ...list, machine: m };
  const at = Date.now();
  const obs = { address: "t2", parent: "t1", created: helper.created_ms, pid: helper.pid, since: helper.status_ms,
    reported: "working", status: "working", at };
  const t = { ...task, helper_activity: [obs] };
  const { hub, model } = web([w, helper]);
  model.machines = [m];
  const read = (terms: any[], t: any, expected: string, layout = "loaded") => {
    hub.terminals = new Map(terms.map(k => [k.address, k]));
    expect(section(model, l, t)).toBe(expected);
    expect(section(native(terms, { machines: () => [{ name: m, layout }] }), l, t, true)).toBe(expected);
  };
  read([w, helper], t, "working");
  read([w, { ...helper, foreground: { name: "bash", argv: ["bash", "-i"] } }], t, "needs");
  for (const change of [{ created_ms: helper.created_ms + 1 }, { pid: 21 }, { status_ms: helper.status_ms + 1 }, { parent: "other/t1" }]) {
    read([w, { ...helper, ...change }], t, "needs");
  }
  read([w, helper], { ...t, helper_activity: [{ ...obs, at: at - 46_000 }] }, "needs");
  read([w, helper], { ...t, helper_activity: [{ ...obs, status: "done" }] }, "needs");
  hub.up = false;
  read([w, helper], t, "needs", "unavailable");
  hub.up = true;
  read([w, helper], t, "working");
});

test("verified helpers do not override the worker's question or unrelated background work", () => {
  const helper = record(fixture.cases[0]);
  for (const [st, expected] of [["blocked", "needs"], ["working", "working"]]) {
    const w = { ...worker, status: { state: st } }, terms = [w, helper];
    expect(section(native(terms), list, task, true)).toBe(expected);
    expect(section(web(terms).model, list, task)).toBe(expected);
  }
  const shell = { ...helper, foreground: { name: "bash", argv: ["bash", "-i"] } };
  const independent = { ...task, own_work: true };
  expect(section(native([worker, shell]), list, independent, true)).toBe("working");
  expect(section(web([worker, shell]).model, list, independent)).toBe("working");
});

test("web Model publishes the matching helper status, never a stale at-work badge", async () => {
  const past = Date.now() - 600_000;
  const t = { ...task, started: past };
  const w = { ...worker, created_ms: past, status_ms: past };
  for (const c of fixture.cases) {
    const h = { ...record(c), created_ms: past + 20, status_ms: past + 30, finished_ms: past + 50 };
    const { model, puts } = web([w, h]);
    model.taskSources.sync([]);
    await model.taskSources.request(null,async()=>({ok:true,store:'["/fixture/tasks","1","2"]',data:{lists:[{...list,tasks:[t]}]},contentKey:"fixture"}));
    model.build();
    const row = puts.tasks.find((r: any) => r.id === t.id);
    expect(row.section).toBe(c.section);
    expect(row.subagents[0]?.status ?? null).toBe(c.helper);
  }
});
