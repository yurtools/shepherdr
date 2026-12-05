import { describe, expect, test } from "bun:test";
import { MachineLinks } from "../mods/spaces-chat/machine-links.js";

const link = (name: string, state = "needs_login", id = `core-${name}`) => ({ name, state, id });
const response = (data: any, code = 0) => ({ code, stdout: JSON.stringify(data), stderr: "" });
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };

function fixture(...machines: ReturnType<typeof link>[]) {
  const f = {
    machines, terms: [] as any[], commands: [] as string[][], peeks: [] as string[],
    launchGate: null as ReturnType<typeof deferred> | null, failLaunch: false, failList: false, failTerms: false, loseLaunchReply: false,
    peekFails: false,
    async hc(args: string[]) {
      f.commands.push(args);
      if (args[0] === "machine" && args[1] === "ls") return response({ machines: f.machines }, f.failList ? 1 : 0);
      if (args[0] === "ls" && args[2] === "shepherdr.machine-login=1") return response({ terminals: f.terms }, f.failTerms ? 1 : 0);
      if (args[0] !== "run") throw Error("Unexpected command (never contact the remote)");
      await f.launchGate?.promise;
      if (f.failLaunch) return response({ error: "synthetic failure" }, 1);
      const name = args[args.indexOf("--name") + 1];
      if (f.terms.some(t => t.name === name)) return response({ error: "already running" }, 1);
      const labels = Object.fromEntries(args.flatMap((x, i) => x === "--label" ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : []));
      const address = `t${f.commands.length}`;
      f.terms.push({ name, address, state: "live", labels });
      return response({ address }, f.loseLaunchReply ? 1 : 0);
    },
    peek(address: string) { if (f.peekFails) throw Error("Synthetic failure"); f.peeks.push(address); },
    launches: () => f.commands.filter(a => a[0] === "run"),
  };
  return f;
}
const host = (f: ReturnType<typeof fixture>) => new MachineLinks(f.hc, f.peek);
const status = (s: MachineLinks, name: string) => {
  const m = s.machines.find(m => m.name === name);
  return s.status(m, m?.state ?? "unreachable");
};

describe("Native machine reconnect lifecycle (synthetic core, no credential or remote action)", () => {
  test("needs login is actionable; disconnected, connecting, healthy, missing, and incompatible states are honest", async () => {
    const f = fixture(link("login"), link("away", "unreachable"), link("disconnected", "disconnected"), link("waiting", "connecting"), link("healthy", "connected"), link("old", "incompatible"));
    f.machines.push({ ...link("rebuilt", "unreachable"), why: 'a different core answers there ("fixture")' } as any);
    const s = host(f); await s.refresh();
    expect(status(s, "login")).toMatchObject({ label: "Needs login", action: "login", reason: "The link needs SSH login again." });
    for (const n of ["away", "disconnected"]) expect(status(s, n)).toMatchObject({ label: "Disconnected", action: "refresh" });
    expect(status(s, "waiting")).toEqual({ label: "Connecting…", reason: "The core is connecting. Wait for it to finish." });
    expect(status(s, "healthy")).toBeNull();
    expect(status(s, "old")).toMatchObject({ label: "Incompatible core", action: "refresh" });
    expect(status(s, "rebuilt")).toMatchObject({ label: "Core changed", action: "refresh" });
    expect(status(s, "missing")).toEqual({ label: "Offline", reason: "This machine is not in the current core link list." });
    expect(s.status(null, null)).toBeNull();
    expect(f.launches()).toEqual([]);
  });

  test("one exact linked machine starts one local interactive terminal; repeat clicks and reload reuse it", async () => {
    const a = link("remote-a"), b = link("remote-b");
    const f = fixture(a, b); const s = host(f); await s.refresh();
    f.launchGate = deferred();
    const first = s.act(a, "login");
    expect(status(s, a.name)?.action).toBe("wait");
    await s.act(a, "login");
    f.launchGate.resolve(); await first;
    expect(f.launches()).toHaveLength(1);
    const argv = f.launches()[0];
    expect(argv.slice(argv.indexOf("--") + 1)).toEqual(["hc", "machine", "login", "--", a.name]);
    expect(argv).toContain("--no-parent"); expect(argv).not.toContain("--on"); expect(argv).not.toContain("--keep");
    const address = f.peeks[0];
    expect(status(s, a.name)?.action).toBe("continue");
    expect(status(s, b.name)?.action).toBe("login");
    const reloaded = host(f); await reloaded.refresh();
    await reloaded.act(a, "continue"); await reloaded.act(a, "login");
    expect(f.launches()).toHaveLength(1); expect(f.peeks).toEqual([address, address, address]);
    await reloaded.act(b, "login");
    expect(f.launches()).toHaveLength(2); expect(f.peeks[3]).not.toBe(address);
  });

  test("cancel or failure releases the pending state, successful recovery removes the control", async () => {
    const a = link("remote"); const f = fixture(a); const s = host(f);
    await s.act(a, "login");
    const address = f.peeks[0];
    f.machines = [{ ...a, state: "connecting" }]; await s.refresh();
    expect(status(s, a.name)?.action).toBe("continue");
    f.terms = []; f.machines = [a]; await s.refresh();
    expect(status(s, a.name)).toMatchObject({ action: "login", feedback: expect.stringContaining("ended without reconnecting") });
    // A stale Continue press must never start a new login.
    await s.act(a, "continue"); expect(f.launches()).toHaveLength(1);
    await s.act(a, "login"); expect(f.peeks[1]).not.toBe(address);
    f.machines = [{ ...a, state: "connected" }]; f.terms = []; await s.refresh();
    expect(status(s, a.name)).toBeNull(); expect(s.pending).toBe(false);
    await s.act(a, "login"); expect(f.launches()).toHaveLength(2);
  });

  test("Refresh is read-only even when the link now needs login; changed identity and missing link never start", async () => {
    const a = link("remote", "unreachable"); const f = fixture(a); const s = host(f);
    await s.refresh(); f.machines = [link(a.name)]; await s.act(a, "refresh");
    expect(f.launches()).toHaveLength(0); expect(status(s, a.name)?.action).toBe("login");
    f.machines = [link(a.name, "needs_login", "replacement")]; await s.act(a, "login");
    f.machines = []; await s.act(a, "login");
    expect(f.launches()).toHaveLength(0);
  });

  test("failed launch and failed reads do not invent success; an uncertain launch attaches rather than duplicating", async () => {
    const a = link("remote"); const f = fixture(a); const s = host(f); await s.refresh();
    f.failList = true; await s.act(a, "login");
    expect(f.launches()).toHaveLength(0); expect(status(s, a.name)?.feedback).toContain("Could not check");
    f.failList = false; f.failTerms = true; await s.act(a, "login"); expect(f.launches()).toHaveLength(0);
    f.failTerms = false; f.failLaunch = true; await s.act(a, "login");
    expect(status(s, a.name)?.feedback).toContain("Could not open"); expect(f.peeks).toEqual([]);
    f.failLaunch = false; f.loseLaunchReply = true; await s.act(a, "login");
    expect(status(s, a.name)?.action).toBe("continue"); expect(f.peeks).toHaveLength(1);
    await s.act(a, "continue"); expect(f.launches()).toHaveLength(2); expect(f.peeks).toEqual([f.peeks[0], f.peeks[0]]);
  });

  test("a malformed login inventory is stale, not an empty or new connection observation", async () => {
    const a=link("remote"),f=fixture(a),s=host(f);
    await s.refresh();const good=s.machines;
    f.machines=[link("remote","connected","replacement")];
    f.terms=[{address:"duplicate",state:"live",name:"one",labels:{}},{address:"duplicate",state:"live",name:"two",labels:{}}];
    expect(await s.refresh()).toBe(false);
    expect(s.machines).toBe(good);
    expect(s.lane.phase).toBe("stale");
    await s.act(a,"login");expect(f.launches()).toEqual([]);
    f.machines=[a];f.terms=[];
    expect(await s.refresh()).toBe(true);
    expect(s.machines).toBe(good);
    expect(s.lane.phase).toBe("ready");
  });

  test("a dialog error can reopen the same terminal; unrelated or remote terminals are ignored", async () => {
    const a = link("remote"); const f = fixture(a); const s = host(f); f.peekFails = true;
    await s.act(a, "login"); expect(status(s, a.name)).toMatchObject({ action: "continue", feedback: expect.stringContaining("Could not show") });
    f.peekFails = false; await s.act(a, "continue"); expect(f.launches()).toHaveLength(1);
    const original = f.terms[0]; f.terms = [{ ...original, address: `other/${original.address}` }, { ...original, name: "different" }, { ...original, address: "unrelated", labels: { ...original.labels, "shepherdr.machine-link": "other" } }];
    await s.refresh(); expect(status(s, a.name)?.action).toBe("login");
  });
});

test('unavailable registry/login reads retry once without launching or exposing a false failure',async()=>{
  const f=fixture(link('fixture')),hc=f.hc;const failed=new Set<string>();
  f.hc=async args=>{
    const key=args[0];
    if(!failed.has(key)){failed.add(key);return{code:5,stdout:'',stderr:JSON.stringify({error:{kind:'unavailable'}})};}
    return hc(args);
  };
  const s=host(f);expect(await s.refresh()).toBe(true);
  expect(s.lane.phase).toBe('ready');expect(s.machines).toHaveLength(1);
  expect([...failed]).toEqual(['machine','ls']);expect(f.launches()).toEqual([]);
});
