import { describe, expect, test } from "bun:test";
import { RefreshLane } from "./pane-refresh.js";

const good = (data: any, contentKey = JSON.stringify(data), authorityKey = contentKey) => ({ ok: true, data, contentKey, authorityKey });
const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

function fixture() {
  let now = 100;
  const lane = new RefreshLane("source", { now: () => now });
  const changes: any[] = [];
  const change = (delta: any) => changes.push({ ...delta, phase: lane.phase, manual: lane.manual, error: lane.error });
  return { lane, changes, change, read: (value: any, manual = false) => lane.request(async () => value, change, { manual }),
    step: () => { now += 10; return now; } };
}

describe("scoped pane refresh", () => {
  test("first load, 100 equal healthy reads, actual change and separately tracked checked time", async () => {
    const f = fixture(), { lane } = f;
    expect(lane.phase).toBe("pending");
    const rows = [{ id: 1 }]; await f.read(good(rows));
    expect(lane.phase).toBe("ready"); expect(lane.checkedAt).toBe(100);
    const token = lane.authority(), revision = lane.contentRevision;
    f.changes.length = 0;
    for (let i = 0; i < 100; i++) { f.step(); await f.read(good([{ id: 1 }])); }
    expect(lane.checkedAt).toBe(1100);
    expect(lane.good?.data).toBe(rows);
    expect(lane.contentRevision).toBe(revision);
    expect(lane.permits(token)).toBe(true);
    expect(f.changes).toEqual([]);
    await f.read(good([{ id: 2 }]));
    expect(f.changes.map(x => [x.content, x.status, x.authority])).toEqual([[true, false, true]]);
    expect(lane.permits(token)).toBe(false);
  });

  test("transient errors/partial/malformed results retain good data; equal recovery never revives old authority", async () => {
    const f = fixture(), { lane } = f;
    const rows: any[] = []; await f.read(good(rows)); // legitimate empty
    const old = lane.authority(), revision = lane.contentRevision;
    f.changes.length = 0;
    await lane.request(async () => { throw Error("offline"); }, f.change);
    expect(lane.phase).toBe("stale");
    expect(lane.good?.data).toBe(rows);
    f.step(); await f.read({ ok: false, error: "offline" });
    expect(f.changes.length).toBe(1); // repeated failure, no churn
    expect(lane.checkedAt).toBe(100);
    await f.read({ ...good(["untrusted"]), partial: true });
    await f.read({ ok: true, data: ["untrusted"] });
    expect(lane.good?.data).toBe(rows);
    expect(lane.contentRevision).toBe(revision);
    expect(lane.permits(old)).toBe(false);
    const checked = f.step(); await f.read(good([]));
    expect(lane.phase).toBe("ready"); expect(lane.error).toBeNull();
    expect(lane.checkedAt).toBe(checked);
    expect(lane.good?.data).toBe(rows);
    expect(f.changes.at(-1)).toMatchObject({ content: false, status: true, authority: true });
    expect(lane.permits(old)).toBe(false);
    expect(lane.permits(lane.authority())).toBe(true);
  });

  test("failed first load is not an empty snapshot; valid empty can recover", async () => {
    const { lane, read } = fixture();
    await read({ ok: false, error: "partial" });
    expect(lane.phase).toBe("error"); expect(lane.good).toBeNull();
    expect(lane.authority()).toBeNull(); expect(lane.checkedAt).toBeNull();
    await read(good([]));
    expect(lane.phase).toBe("ready"); expect(lane.good?.data).toEqual([]);
  });

  test("authority-only revision without a content/status invalidation", async () => {
    const f = fixture(); await f.read(good({ rows: ["same"], receipt: 1 }, "same", "receipt1"));
    const old = f.lane.authority();
    f.changes.length = 0;
    await f.read(good({ rows: ["same"], receipt: 2 }, "same", "receipt2"));
    expect(f.changes).toHaveLength(1);
    expect(f.changes[0]).toMatchObject({ content: false, status: false, authority: true });
    expect(f.lane.good?.data.receipt).toBe(2);
    expect(f.lane.permits(old)).toBe(false);
  });

  test("single flight, one trailing dirty read, manual clicks coalesce with no intermediate ready flicker", async () => {
    const f = fixture(), { lane } = f;
    await f.read(good(["row"]));
    f.changes.length = 0;
    const first = deferred<any>(), second = deferred<any>();
    let reads = 0;
    const read = () => ++reads === 1 ? first.promise : second.promise;
    const running = lane.request(read, f.change);
    expect(lane.phase).toBe("ready");
    for (let i = 0; i < 10; i++) await lane.request(read, f.change, { manual: true });
    expect(reads).toBe(1); expect(lane.phase).toBe("refreshing");
    first.resolve(good(["row"])); await settle();
    expect(reads).toBe(2); expect(lane.phase).toBe("refreshing");
    second.resolve(good(["row"])); await running;
    expect(f.changes.map(c => [c.phase, c.content])).toEqual([["refreshing", false], ["ready", false]]);
    expect(lane.flight).toBeNull();
  });

  test("scope rebase removes other scope immediately, and only current ticket can rebase", async () => {
    const f = fixture(); await f.read(good(["old"]));
    const old = f.lane.authority();
    let ticket: any;
    await f.lane.request(async (t: any) => {
      ticket = t;
      expect(f.lane.rebase(t, "new source", f.change)).toBe(true);
      expect(f.lane.good).toBeNull();
      return { ok: false, error: "partial" };
    }, f.change);
    expect(f.lane.phase).toBe("error"); expect(f.lane.scope).toBe("new source");
    expect(f.lane.permits(old)).toBe(false);
    expect(f.lane.rebase(ticket, "old source", f.change)).toBe(false);
    await f.read(good(["new"]));
    expect(f.lane.good?.data).toEqual(["new"]);
  });

  test("external unavailable fences late success; queued recovery in same scope validates again", async () => {
    const f = fixture(); await f.read(good(["last good"]));
    const a = deferred<any>(), b = deferred<any>(); let n = 0;
    const read = () => ++n === 1 ? a.promise : b.promise;
    const running = f.lane.request(read, f.change);
    f.lane.unavailable("disconnected", f.change);
    await f.lane.request(read, f.change);
    a.resolve(good(["late"])); await settle();
    expect(n).toBe(2); expect(f.lane.good?.data).toEqual(["last good"]);
    expect(f.lane.phase).toBe("stale");
    b.resolve(good(["last good"])); await running;
    expect(f.lane.phase).toBe("ready");
    expect(f.lane.contentRevision).toBe(1);
  });

  test("retired scope/disposal ignores a late completion or callback even if new scope has equal data", async () => {
    const f = fixture(); await f.read(good(["old"]));
    const old = f.lane.authority(), d = deferred<any>();
    const pending = f.lane.request(() => d.promise, f.change);
    await f.lane.request(() => d.promise, f.change, { manual: true });
    f.lane.dispose();
    const newLane = new RefreshLane("source");
    await newLane.request(async () => good(["old"]), () => {});
    const before = f.changes.length;
    d.resolve(good(["late"])); await pending;
    expect(f.changes.length).toBe(before);
    expect(f.lane.good).toBeNull();
    expect(f.lane.permits(old)).toBe(false);
    expect(newLane.permits(old)).toBe(false);
  });
});
