import { expect, test } from "bun:test";
import { Live, legacyViewsFor } from "./live.ts";
import { Compat } from "./compat.ts";

function fixture() {
  const listeners: Function[] = [];
  let state: any = { version: 1 }, stateListener!: (value: any) => void, reads = 0, scans = 0, loads = 0;
  const terminals = new Map([["t1", { address: "t1", state: "live", status: { state: "working" } }]]);
  const hub: any = { on(fn: Function) { listeners.push(fn); }, terminals: { values() { scans++; return terminals.values(); } }, async call(method: string) { expect(method).toBe("machine.list"); reads++; return { machines: [{ name: "peer", state: "connected" }] }; } };
  const store: any = { on(fn: typeof stateListener) { stateListener = fn; }, async load() { loads++; return state; } };
  const live = new Live(hub, store, () => ({ host: "fixture" }) as any, "v1", () => "/fixture");
  function page(legacyViews?: boolean) {
    const events: any[] = [];
    const ws: any = { data: { who: "person", ...(legacyViews === undefined ? {} : { legacyViews }) }, readyState: 1, send(text: string) { events.push(JSON.parse(text)); }, getBufferedAmount: () => 0, close() { ws.readyState = 3; } };
    live.join(ws);
    return { ws, events, views: () => events.filter(e => e.type === "view") };
  }
  return { live, hub, page, terminals, event: (e: any) => listeners.forEach(f => f(e)), state(value: any) { state = value; stateListener(value); }, counts: () => ({ reads, scans, loads }) };
}

test("only exact snapshot-v1 negotiation opts out; old and unknown protocols retain legacy views", () => {
  for (const search of ["", "?protocol=unknown", "?protocol=snapshot-v2", "?protocol=SNAPSHOT-v1"]) expect(legacyViewsFor(new URL(`http://fixture/api/ws${search}`))).toBe(true);
  expect(legacyViewsFor(new URL("http://fixture/api/ws?protocol=snapshot-v1"))).toBe(false);
});

test("snapshot-only pages avoid legacy serialization, aggregate scans, state loads and machine reads", async () => {
  const f = fixture();
  let serializations = 0;
  const data = { toJSON() { serializations++; return { current: true }; } };
  f.live.put("tasks", data);
  const p = f.page(false);
  f.state(data); f.live.put("spaces", data);
  f.event({ type: "reset" }); f.event({ type: "status", terminal: "t1" });
  f.live.setSnapshot({ tasks: [] });
  f.live.message(p.ws, JSON.stringify({ type: "ping", at: 42 }));
  f.live.message(p.ws, JSON.stringify({ type: "watch", chats: [], push: "device", visible: true }));
  expect(f.live.show("fixture-artifact")).toBe(true);
  await Bun.sleep(70);
  expect(serializations).toBe(0);
  expect(f.counts()).toEqual({ reads: 0, scans: 0, loads: 0 });
  expect(p.events.map(e => e.type)).toEqual(["snapshot", "pong", "show"]);
  f.live.leave(p.ws);
});

test("legacy joins and reconnects get current views after snapshot-only periods; mixed clients stay separate", async () => {
  const f = fixture(), modern = f.page(false);
  f.state({ version: 2 }); f.live.put("tasks", [{ title: "new" }]); f.live.put("spaces", { spaces: ["sp"] });
  const old = f.page();
  await Bun.sleep(70);
  expect(old.events[0]).toEqual({ type: "hello", version: "v1", login: "person", machine: "fixture", link: "/fixture" });
  expect(new Map(old.views().map(e => [e.name, e.value]))).toEqual(new Map([
    ["state", { version: 2 }], ["tasks", [{ title: "new" }]], ["spaces", { spaces: ["sp"] }],
    ["agents", { "": { working: 1, blocked: 0, done: 0, idle: 0 } }],
    ["machines", [{ name: "fixture", here: true, state: "connected" }, { name: "peer", here: false, state: "connected", version: null }]],
  ]));
  expect(modern.views()).toEqual([]);
  f.state({ version: 3 }); f.live.put("tasks", []);
  f.terminals.set("t1", { address: "t1", state: "live", status: { state: "blocked" } }); f.event({ type: "status", terminal: "t1" });
  await Bun.sleep(70);
  expect(old.views().findLast(e => e.name === "state")?.value).toEqual({ version: 3 });
  expect(old.views().findLast(e => e.name === "agents")?.value[""].blocked).toBe(1);
  expect(modern.views()).toEqual([]);
  f.live.leave(old.ws);
  const before = f.counts();
  f.state({ version: 4 }); f.live.put("tasks", [{ title: "latest" }]); f.event({ type: "reset" });
  expect(f.counts()).toEqual(before);
  expect((f.live as any).machineTimer).toBeNull();
  const restored = f.page(true); await Bun.sleep(70);
  expect(restored.views().find(e => e.name === "state")?.value).toEqual({ version: 4 });
  expect(restored.views().find(e => e.name === "tasks")?.value).toEqual([{ title: "latest" }]);
  expect(restored.views().find(e => e.name === "agents")?.value[""].blocked).toBe(1);
  expect(f.counts().loads).toBe(0);
  f.live.leave(restored.ws); f.live.leave(modern.ws);
});

test("legacy first join loads missing state and leaving the last legacy page discards pending work", async () => {
  const f = fixture(), old = f.page();
  await Bun.sleep(0);
  expect(f.counts().loads).toBe(1);
  f.live.leave(old.ws);
  expect((f.live as any).pending.size).toBe(0);
  expect((f.live as any).timer).toBeNull();
  const restored = f.page(); await Bun.sleep(70);
  expect(restored.views().find(e => e.name === "state")?.value).toEqual({ version: 1 });
  expect(f.counts().loads).toBe(1);
  f.live.leave(restored.ws);
});

test("an old machine response cannot overwrite the fresh legacy subscription after reconnect", async () => {
  const f = fixture(), replies: ((value: any) => void)[] = [];
  f.hub.call = () => new Promise(resolve => replies.push(resolve));
  const old = f.page();
  f.live.leave(old.ws);
  const restored = f.page();
  expect(replies).toHaveLength(2);
  replies[1]({ machines: [{ name: "current", state: "connected" }] });
  await Bun.sleep(70);
  replies[0]({ machines: [{ name: "stale", state: "connected" }] });
  await Bun.sleep(70);
  expect(restored.views().filter(e => e.name === "machines").map(e => e.value.map((m: any) => m.name))).toEqual([["fixture", "current"]]);
  f.live.leave(restored.ws);
});

test("Snapshot task decoration cannot change the deferred legacy task payload", async () => {
  const f = fixture(), modern = f.page(false), compat = new Compat();
  const rows: any[] = [{ id: 1, ref: "DEMO-1", key: "demo#1", slug: "demo", title: "Fixture", folder: "/fixture", machine: null, space: "sp", section: "queued", folderCollision: false }];
  const before = JSON.parse(JSON.stringify(rows));
  f.live.put("tasks", rows);
  f.live.setSnapshot(compat.snapshot({ host: "fixture", user: "Person", machines: [], sections: [], spaces: [], rows }));
  expect(rows).toEqual(before);
  const old = f.page();
  await Bun.sleep(70);
  expect(old.views().find(e => e.name === "tasks")?.value).toEqual(before);
  expect(compat.taskRow("DEMO-1")).toMatchObject({ duplicate: false, folderCollision: false });
  f.live.leave(old.ws); f.live.leave(modern.ws);
});
