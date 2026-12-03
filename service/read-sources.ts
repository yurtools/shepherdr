import { RefreshLane } from "../core/pane-refresh.js";
import type { Hub } from "./hub.ts";

export type SourceStatus = { machine: string | null; error?: string; pending?: boolean; manual?: boolean; hasGood: boolean };
type Machine = { name: string; state: string; coreId?: string };
type Source = { machine: string | null; owner: string | null; available: boolean; lane: any; serial:number; lastScope:string; failed:boolean };

/** Same accepted lane for each independently observed machine store. A
 * disconnection is a failure of that exact source, not a deletion. A known
 * replacement/removed machine retires it. No timer or task helper here. */
export class ReadSources<T> {
  private sources = new Map<string | null, Source>();
  private sequence=0;
  constructor(private hub: Hub, private changed: () => void) {}
  private add(machine: string | null, owner: string | null, available: boolean) {
    const scope=JSON.stringify([machine,owner,null]);
    const s = { machine, owner, available, lane: new RefreshLane(scope),serial:++this.sequence,lastScope:scope,failed:false };
    this.sources.set(machine, s);
    return s;
  }
  sync(known: Machine[], localAvailable = this.hub.up !== false) {
    const want = new Map<string | null, { owner: string | null; available: boolean }>([[null, { owner: null, available: localAvailable }]]);
    for (const m of known) want.set(m.name, { owner: m.coreId ?? null, available: localAvailable && m.state === "connected" && !!m.coreId });
    let changed = false;
    for (const [m, s] of this.sources) {
      const now = want.get(m);
      if (!now || now.owner && s.owner !== now.owner) { s.lane.dispose(); this.sources.delete(m); changed = true; }
    }
    for (const [m, now] of want) {
      let s = this.sources.get(m);
      if (!s) { s = this.add(m, now.owner, now.available); changed = true; }
      s.available = now.available;
      if (!s.available) s.lane.unavailable("Machine is not available.", (d:{content:boolean;status:boolean})=>this.notify(s,d));
    }
    if (changed) this.changed();
  }
  machines() { return [...this.sources.keys()]; }
  good(machine: string | null) { return this.sources.get(machine)?.lane.good?.data as T | undefined; }
  scope(machine: string | null) { return this.sources.get(machine)?.lane.scope as string | undefined; }
  revision(machine:string|null) { return this.sources.get(machine)?.serial; }
  private notify(s:Source,d:{content:boolean;status:boolean}) {
    const failed=!!s.lane.error,scope=s.lane.scope;
    if (failed!==s.failed || scope!==s.lastScope) {
      s.serial=++this.sequence;s.failed=failed;s.lastScope=scope;
    }
    if (d.content || d.status) this.changed();
  }
  status(): SourceStatus[] {
    return [...this.sources.values()].map(s => ({ machine: s.machine, hasGood: !!s.lane.good,
      ...(s.lane.error ? {error: s.lane.error} : {}), ...(!s.lane.good && !s.lane.error ? {pending:true} : {}),
      ...(s.lane.manual ? {manual:true} : {}) }));
  }
  // Recheck the connection independently of the cached registry, around
  // the entire read. This does not add a polling schedule.
  private async link(s: Source) {
    if (!s.machine) return null;
    const r = await this.hub.call<{machines: any[]}>("machine.list", {});
    const rows = r.machines.filter(m => m.name === s.machine);
    if (rows.length !== 1 || rows[0].state !== "connected" || !rows[0].id) throw new Error("Machine is not available.");
    return JSON.stringify([rows[0].id, rows[0].session ?? null]);
  }
  async verify(machine: string | null, check: (data:T, scope:string) => Promise<boolean>) {
    const s = this.sources.get(machine);
    if (!s?.available || !s.lane.good) return false;
    const lane = s.lane, token = lane.authority(), epoch = this.hub.connectionEpoch;
    if (!token) return false;
    try {
      const link = await this.link(s);
      if (!lane.permits(token) || epoch !== this.hub.connectionEpoch || JSON.parse(lane.scope)[1] !== link) return false;
      const ok = await check(lane.good.data,lane.scope);
      return ok && link === await this.link(s) && s.available && lane.permits(token) && epoch === this.hub.connectionEpoch;
    } catch { return false; }
  }
  async request(machine: string | null, read: (cached?: T) => Promise<{ok: boolean; error?: string; store?: string | null; data?: T; contentKey?: string; authorityKey?: string}>, manual = false) {
    const s = this.sources.get(machine);
    if (!s) return;
    if (!s.available) { s.lane.unavailable("Machine is not available.", (d:{content:boolean;status:boolean})=>this.notify(s,d)); return; }
    const lane = s.lane;
    const notify = (d:{content:boolean;status:boolean}) => this.notify(s,d);
    await lane.request(async (ticket: any) => {
      const epoch = this.hub.connectionEpoch;
      const current = () => lane.current(ticket) && s.available && epoch === this.hub.connectionEpoch;
      const link = await this.link(s);
      if (!current()) return {ok:false,error:"Source changed during the read."};
      if (link && JSON.parse(link)[0] !== s.owner) {
        // Do not follow the replacement until the registry has observed it.
        lane.rebase(ticket, JSON.stringify([machine, link, null]), notify);
        return {ok:false,error:"Machine connection changed."};
      }
      const existing = JSON.parse(lane.scope);
      if (existing[1] !== link) lane.rebase(ticket, JSON.stringify([machine, link, null]), notify);
      const result = await read(lane.good?.data);
      const after = await this.link(s);
      if (!current()) return {ok:false,error:"Source changed during the read."};
      if (after !== link) {
        lane.rebase(ticket, JSON.stringify([machine, after, null]), notify);
        return {ok:false,error:"Machine connection changed during the read."};
      }
      if (result.store) lane.rebase(ticket, JSON.stringify([machine, link, result.store]), notify);
      return result;
    }, notify, {manual});
  }
}
