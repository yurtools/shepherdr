import { expect, test } from "bun:test";
import { Model } from "./model.ts";
import { TaskObservation } from "./task-observation.ts";
import { READ_DETAIL } from "../core/detail-snapshot.js";

const binding = { owner: "core", space: "sp", feature: "f", creation: "c", request: "r", session: "s" };
const task = { id: 1, state: "running", space: "sp", feature: "f", featureOwner: binding, agents: [{ address: "t1" }, { address: "t2" }] };
const key = { machine: "peer", slug: "demo", id: 1 };
function terminal(address: string, extra: any = {}) {
  return { address, state: "live", pid: 10, created_ms: 1000, foreground: { name: "codex", pid: 11 }, status: { state: "working" },
    labels: { "herdr.task": "demo#1", "herdr.task.space": "sp", "herdr.feature": "f", "herdr.feature.binding": JSON.stringify(binding), "herdr.role": "worker" }, ...extra };
}

test("observation buckets narrow candidates without weakening Feature, shell or helper ownership", () => {
  const first = terminal("peer/t1"), second = terminal("peer/t2");
  const helper = terminal("peer/h", { parent: "t1", labels: { "herdr.task": "demo#1", "herdr.role": "reviewer" } });
  const terms = [first, terminal("t1"), terminal("other/t1"), terminal("peer/unrecorded"),
    terminal("peer/old", { labels: { ...first.labels, "herdr.feature.binding": JSON.stringify({ ...binding, session: "old" }) } }),
    terminal("peer/shell", { foreground: { name: "bash", argv: ["bash", "-i"] } }), second, helper,
    terminal("peer/foreign-helper", { ...helper, address: "peer/foreign-helper", parent: "other/t1" }),
    terminal("peer/different-task", { labels: { "herdr.task": "demo#2" } })];
  const observation = new TaskObservation(terms);
  const live = observation.agents(key, task);
  expect(live.map(a => a.address)).toEqual(["peer/t1", "peer/t2"]); // retain inventory order, including multiple owners
  expect(observation.helpers(key, task, live, true)).toEqual([{ address: "peer/h", status: "working" }]);
  expect(observation.helperTerminals(key, live)).toEqual([helper]);
  expect(observation.helpers(key, task, live, false)).toEqual([{ address: "peer/h", status: null }]);
  expect(observation.agents({ ...key, machine: null }, task).map(a => a.address)).toEqual(["t1"]);
});

test("a new observation sees terminal replacement and command shells retain the prior status rules", () => {
  const plain = { id: 1 };
  const shell = terminal("t1", { labels: { "herdr.task": "demo#1" }, foreground: { name: "fish", argv: ["fish", "-ic", "codex"] } });
  const k = { ...key, machine: null };
  expect(new TaskObservation([shell]).agents(k, plain).map(a => a.address)).toEqual(["t1"]);
  expect(new TaskObservation([{ ...shell, foreground: { name: "fish", argv: ["fish", "-i"] } }]).agents(k, plain)).toEqual([]);
  expect(new TaskObservation([{ ...shell, status: "working" }]).agents(k, plain)).toEqual([]);
  expect(new TaskObservation([{ ...shell, address: "t2", created_ms: 2000 }]).agents(k, plain)).toMatchObject([{ address: "t2", created: 2000 }]);
});

test("Model visits terminal inventory once and task candidates scale linearly, including queued counts", async () => {
  for (const count of [50, 500]) {
    let inventories = 0, labelsRead = 0, rows: any[] = [];
    const tasks = Array.from({ length: count }, (_, i) => ({ id: i + 1, title: `Task ${i + 1}`, created: i + 1, state: i % 2 ? "queued" : "running", space: "sp" }));
    const terms = tasks.flatMap(t => {
      const worker = terminal(`t${t.id}`, { labels: undefined });
      const labels = { "herdr.task": `demo#${t.id}`, "herdr.role": "worker" };
      Object.defineProperty(worker, "labels", { get() { labelsRead++; return labels; } });
      return [worker, terminal(`h${t.id}`, { parent: worker.address, labels: { "herdr.task": `demo#${t.id}`, "herdr.role": "reviewer" } }), terminal(`peer/t${t.id}`)];
    });
    class Inventory extends Map<string, any> { override values() { inventories++; return super.values(); } }
    const hub: any = { up: true, connectionEpoch: 1, terminals: new Inventory(terms.map(t => [t.address, t])) };
    const model: any = new Model(hub, { put(name: string, value: any) { if (name === "tasks") rows = value; } } as any);
    model.soon = () => {};
    model.taskSources.sync([]);
    await model.taskSources.request(null, async () => ({ ok: true, store: '["/fixture/tasks","1","2"]', contentKey: "fixture", data: { lists: [{ slug: "demo", folder: "/fixture", name: "Demo", machine: null, tasks }] } }));
    model.build();
    expect(rows).toHaveLength(count);
    expect(rows.map(r => r.worker)).toEqual(tasks.map(t => `t${t.id}`));
    expect(rows[1].sub).toBe(`Waits: ${count / 2} tasks are running here`);
    expect(inventories).toBe(1);
    expect(labelsRead).toBeLessThanOrEqual(count * 8);
    // A changed inventory is observed on the next build, never kept as an action cache.
    hub.terminals.delete("t1"); model.build();
    expect(inventories).toBe(2);
    expect(rows[0].worker).toBeNull();
  }
});

test("Model space counts keep exact machine and recorded-space qualification", async () => {
  let spaces: any[] = [];
  const model: any = new Model({ up: true, terminals: new Map(), async call() { return { machines: [{ name: "peer", id: "peer-core", state: "connected" }] }; } } as any, { put(name: string, value: any) { if (name === "spaces") spaces = value.spaces; } } as any);
  model.soon = () => {}; model.readGit = () => {};
  model.doc = () => ({ spaces: [{ id: "sp", name: "Local" }, { id: "sp", machine: "peer", name: "Peer" }] });
  model.taskSources.sync([{ name: "peer", state: "connected", coreId: "peer-core" }]);
  for (const machine of [null, "peer"]) await model.taskSources.request(machine, async () => ({ ok: true, store: '["/fixture/tasks","1","2"]', contentKey: "fixture", data: { lists: [{ slug: "demo", machine, folder: "/fixture", tasks: [
    { id: 1, state: "ready", space: "sp" }, { id: 2, state: "ready", space: "peer/sp" }, { id: 3, state: "ready", space: "other/sp" }, { id: 4, state: "ready", space: "sp", archived: true },
  ] }] } }));
  model.build();
  expect(spaces.map(s => [s.id, s.green])).toEqual([["sp", 1], ["peer/sp", 2]]);
});

test("task action verification observes workers after the selected detail read, not the build's index", async () => {
  let rows: any[] = [], changeDuringRead: (() => void) | undefined;
  const task = { id: 1, title: "Fixture", state: "running", created: 1000, space: "sp" };
  const worker = terminal("t1", { labels: { "herdr.task": "demo#1", "herdr.role": "worker" } });
  const terms = new Map([[worker.address, worker]]);
  const hub: any = { up: true, connectionEpoch: 1, terminals: terms, async call(method: string, params: any) {
    expect(method).toBe("machine.exec");
    const detail = params.argv.includes(READ_DETAIL);
    if (detail) changeDuringRead?.();
    return { code: 0, stderr: "", stdout: Buffer.from(JSON.stringify({ version: 1, store: ["/fixture/tasks", "1", "2"], complete: true, error: null,
      ...(detail ? { folder: null } : {}), files: [["demo.json", { folder: "/fixture", name: "Demo", tasks: [task] }]] })).toString("base64") };
  } };
  const model: any = new Model(hub, { put(name: string, value: any) { if (name === "tasks") rows = value; } } as any);
  model.soon = () => {}; model.taskSources.sync([]);
  await model.readLists(null); model.build();
  const shown = rows[0];
  expect(shown.section).toBe("working");
  expect(await model.verifyTaskRead(shown)).toBe(true);
  changeDuringRead = () => terms.delete("t1");
  expect(await model.verifyTaskRead(shown)).toBe(false);
  expect(rows[0]).toBe(shown); // No rebuild was needed to revoke that decision.
});
