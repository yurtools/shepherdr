// The chats web pages have open: each followed from the agent's own log with the shared core's ChatReader (the
// same reading as the window's chat), dropped a minute after the last page leaves. Read again the moment its terminal
// draws something (a watch-only stream: the CLI took a message, wrote a reply, moved on; on another machine too, where
// no file can be watched from here) or its status changes, and every second anyway. A page is told when it opens a
// chat and on each change (it sends what it shows: compat.ts).
import type { Hub } from "./hub.ts";
import { sh, exec } from "./model.ts";
import { foregroundKind, reopenRemote, terminalStamp } from "../core/remote-session.js";
import { ChatReader } from "../core/chat-reader.js";
import { reportMsg, subagentsOf } from "../core/chat-view.js";

/** A page following a chat: told the reader (and the terminal now) each time the conversation changes. */
export type Watcher = (reader: ChatReader, terminal: any, force?: boolean) => void;

type Publication = {
  force: boolean; t: any; watchEpoch: number; connection: number; stamp: string; link?: string;
  history: ChatReader["historyKey"]; path: ChatReader["path"]; source: unknown; records: unknown; conv: unknown; receipt: unknown; revision: ChatReader["resultRevision"];
};

type Followed = { reader: ChatReader; pages: Set<Watcher>; background?: Set<Watcher>; reading?: Promise<void>; refresh?: Promise<void>; refreshSampling?: boolean; refreshAgain?: boolean; earlier?: Promise<void>; idleSince: number | null; ready: boolean; watchEpoch: number;
  publishing?: Promise<void>; pendingPublication?: Publication; publishingView?: Publication;
  /** a change came while it was being read: read once more after */
  again?: boolean;
  /** its terminal's watch-only stream, and a read it asked for soon */
  stream?: { close(): void } | null; soon?: ReturnType<typeof setTimeout> | null; last?: number;
  /** what its CLI said it does when last told (the working line's words while no call is open in its log) */
  said?: string;
  /** its subagents as last told (SHEP-54): one starting, changing state or ending is news for its chat */
  kids?: string; link?: string; recoverySaved?: string; recoveryAttempt?:number };

/** a screen that keeps drawing (a spinner) asks for a read at most this often */
const NUDGE = 200;

/** "log:<machine>|<kind>|<path>": an ended agent's own log (compat.ts names a finished task's chat so). */
function readerFor(io: any, addr: string) {
  if (!addr.startsWith("log:")) return new ChatReader(io, addr);
  const [m, kind, ...path] = addr.slice(4).split("|");
  return new ChatReader(io, m ? `${m}/log` : "log").fixed(path.join("|"), kind || "claude");
}

/** A terminal as the live list has it may lack its foreground program (the log is found by its pid): another
 *  machine's always, and this machine's too on some herdr-core versions (#748). hc get has it, asked at most every
 *  10 s per terminal. */
const fg = new Map<string, { at: number; foreground: any }>();
async function withForeground(addr: string, t: any) {
  if (!t || t.foreground?.pid || t.state !== "live") return t;
  let c = fg.get(addr);
  if (!c || Date.now() - c.at > 10_000) {
    let foreground = null;
    try {
      const p = Bun.spawn([process.env.SHEPHERDR_HC || "hc", "get", addr, "--json"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
      foreground = JSON.parse(await new Response(p.stdout).text())?.foreground ?? null;
    } catch {}
    fg.set(addr, (c = { at: Date.now(), foreground }));
  }
  return c.foreground ? { ...t, foreground: c.foreground } : t;
}

export class Chats {
  private followed = new Map<string, Followed>();
  private backgroundReads=0;
  private backgroundQueue=new Map<string,{run:()=>void;done:Promise<void>}>();
  private drainBackground() {
    while(this.backgroundReads<2&&this.backgroundQueue.size) {
      const [addr,next]=this.backgroundQueue.entries().next().value!;
      this.backgroundQueue.delete(addr);this.backgroundReads++;next.run();
    }
  }

  constructor(private hub: Hub) {
    const io = { sh: (script: string, args: string[], on: string | null) => sh(hub, script, args, on), yieldReplay: () => new Promise<void>(resolve => setImmediate(resolve)) };
    this.io = io;
    hub.on((e) => { if ("terminal" in e && e.terminal && this.followed.has(e.terminal)) void this.tick(e.terminal); });
    setInterval(() => { for (const a of this.followed.keys()) void this.tick(a); }, 1000);
  }
  // A zero-delay continuation lets due timers run between complete page
  // projections. It is scheduled only while a publication has more pages;
  // no new observer cadence, polling timer or timeout.
  private yieldPage = () => Bun.sleep(0);
  private io: { sh: (script: string, args: string[], on: string | null) => Promise<{ code: number; stdout: string }>; yieldReplay: () => Promise<void> };

  watch(addr: string, page: Watcher, background = false) {
    let f = this.followed.get(addr);
    if (!f) this.followed.set(addr, (f = { reader: readerFor(this.io, addr), pages: new Set(), idleSince: null, ready: false, watchEpoch: 0 }));
    if (!f.pages.size) f.watchEpoch++;
    f.pages.add(page);
    if(background)(f.background??=new Set()).add(page);
    f.idleSince = null;
    if (f.ready) page(f.reader, this.hub.terminals.get(addr));
    void this.tick(addr);
  }

  unwatch(addr: string, page: Watcher) {
    const f = this.followed.get(addr);
    if (!f) return;
    f.background?.delete(page);
    if (f.pages.delete(page) && !f.pages.size) { f.watchEpoch++; f.idleSince = Date.now(); }
  }

  /** Tells every page its chats again (what they show changed outside the logs: an ask). */
  refreshAll() { for (const [addr, f] of this.followed) if (f.ready) void this.publish(addr, f).catch(()=>{}); }

  /** The agents whose chats pages follow now (a page open on them). */
  addresses() { return [...this.followed].filter(([, f]) => f.pages.size > (f.background?.size ?? 0)).map(([a]) => a); }

  /** The reader of a chat someone follows now, else null. */
  reader(addr: string) { return this.followed.get(addr)?.reader ?? null; }

  earlier(addr: string) {
    const f=this.followed.get(addr);
    if(!f)return Promise.resolve();
    if(f.earlier)return f.earlier;
    const before=f.reading,epoch=f.reader.epoch,watchEpoch=f.watchEpoch,connection=this.hub.connectionEpoch;
    const current=()=>this.followed.get(addr)===f&&epoch===f.reader.epoch&&watchEpoch===f.watchEpoch&&connection===this.hub.connectionEpoch&&f.pages.size>0;
    const work=(async()=>{
      if(before)try{await before;}catch{}
      if(!current())return;
      try {
        const reader=f.reader, stamp=JSON.stringify(terminalStamp(this.hub.terminals.get(addr)));
        const candidate=Object.assign(Object.create(Object.getPrototypeOf(reader)),reader) as ChatReader;
        if(!await candidate.earlier(true,current))return;
        if (candidate.machine && f.link!==await this.linkOf(candidate.machine)) throw new Error("Machine changed.");
        if (!current() || stamp!==JSON.stringify(terminalStamp(this.hub.terminals.get(addr))))return;
        Object.assign(reader,candidate);
        await this.publish(addr,f);
      } catch { throw new Error("Earlier recorded messages could not be read."); }
    })();
    f.reading=f.earlier=work;
    const clear=()=>{if(f.reading===work)f.reading=undefined;if(f.earlier===work)f.earlier=undefined;};
    work.then(clear,clear);
    return work;
  }

  /** Its terminal drew something: read its log soon (at once, else NUDGE after the last read). */
  private nudge(addr: string) {
    const f = this.followed.get(addr);
    if (!f || f.soon) return;
    f.soon = setTimeout(() => { f.soon = null; void this.tick(addr); }, Math.max(0, (f.last ?? 0) + NUDGE - Date.now()));
  }

  /** A watch-only stream on a live terminal someone follows (it moves no size), opened again after a restart. */
  private async stream(addr: string, f: Followed) {
    const t: any = this.hub.terminals.get(addr);
    // (null: on its way)
    if (f.stream !== undefined) return;
    if (addr.startsWith("log:") || !t || t.state !== "live" || f.pages.size <= (f.background?.size ?? 0)) return;
    f.stream = null;
    try {
      const core = await this.hub.core();
      let s: { close(): void } | undefined;
      s = await core.attach(addr, { data: () => this.nudge(addr), close: () => { if (f.stream === s) f.stream = undefined; } }, t.cols || 80, t.rows || 24, { observe: true });
      if (this.followed.get(addr) !== f || !f.pages.size) { s.close(); f.stream = undefined; return; }
      f.stream = s;
    } catch { f.stream = undefined; }
  }

  /** An explicit refresh joins other clicks, but queues behind a read which
   *  may have sampled the file before the click. No launches or recovery. */
  refresh(addr: string, historyKey?: string) {
    const f=this.followed.get(addr);
    if(!f||!f.pages.size)throw new Error("Chat is not open. Try again.");
    if(historyKey&&historyKey!==f.reader.historyKey)throw new Error("Conversation changed. Try again.");
    if(f.refresh){if(f.refreshSampling)f.refreshAgain=true;return f.refresh;}
    const watchEpoch=f.watchEpoch;
    const work=(async()=>{
      do {
        f.refreshAgain=false;
        while(f.reading)try{await f.reading;}catch{}
        if(this.followed.get(addr)!==f||watchEpoch!==f.watchEpoch||!f.pages.size||(historyKey&&historyKey!==f.reader.historyKey))
          throw new Error("Conversation changed. Try again.");
        try{await this.tick(addr,true);}
        catch(e){if(!f.refreshAgain)throw e;}
        finally{f.refreshSampling=false;}
      }while(f.refreshAgain);
    })();
    f.refresh=work;
    const clear=()=>{if(f.refresh===work)f.refresh=undefined;};
    work.then(clear,clear);
    return work;
  }

  private tick(addr: string, force = false): Promise<void> {
    const f = this.followed.get(addr);
    if (!f) return Promise.resolve();
    if(!force&&f.background?.size===f.pages.size&&Date.now()-(f.last??0)<2000)return Promise.resolve();
    if (f.reading) { f.again = true; return force ? f.reading : f.reading.catch(()=>{}); }
    if (!f.pages.size && f.idleSince && Date.now() - f.idleSince > 60_000) {
      this.followed.delete(addr);
      if (f.soon) clearTimeout(f.soon);
      f.stream?.close();
      return Promise.resolve();
    }
    if(!force&&f.background?.size===f.pages.size) {
      const queued=this.backgroundQueue.get(addr);if(queued)return queued.done;
      let finish!:()=>void;
      const done=new Promise<void>(resolve=>{finish=resolve;});
      this.backgroundQueue.set(addr,{done,run:()=>{
        if(this.followed.get(addr)!==f||!f.pages.size){finish();this.backgroundReads--;this.drainBackground();return;}
        const work=f.reading??this.read(addr,f,false);f.reading=work;
        const clear=()=>{if(f.reading===work)f.reading=undefined;finish();this.backgroundReads--;this.drainBackground();};
        work.then(clear,clear);
      }});
      this.drainBackground();return done;
    }
    const work=this.read(addr,f,force);
    f.reading=work;
    const clear=()=>{if(f.reading===work)f.reading=undefined;};
    work.then(clear,clear);
    return work;
  }

  private async linkOf(machine:string|null) {
    if (!machine) return undefined;
    const list=await this.hub.call<{machines:any[]}>("machine.list",{});
    const rows=list.machines.filter(m=>m.name===machine && m.state==="connected" && m.id);
    if (rows.length!==1) throw new Error("Machine is not available.");
    return JSON.stringify([rows[0].id,rows[0].session??null]);
  }

  private async read(addr: string,f: Followed,force: boolean) {
    // no page on it now: its stream goes (it comes back with the next page)
    if (f.pages.size <= (f.background?.size ?? 0) && f.stream) { f.stream.close(); f.stream = undefined; }
    else void this.stream(addr, f);
    f.again = false;
    f.last = Date.now();
    const historyBefore=f.reader.historyKey;
    const epoch=this.hub.connectionEpoch,watchEpoch=f.watchEpoch;
    const current=()=>this.followed.get(addr)===f&&epoch===this.hub.connectionEpoch&&watchEpoch===f.watchEpoch;
    let candidate:ChatReader|undefined;
    try {
      const remote=addr.includes('/')&&!addr.startsWith('log:');
      const link=await this.linkOf(f.reader.machine ?? null);
      if(!current())throw new Error("Conversation changed during the read.");
      if (f.link!==undefined && link!==f.link) {
        // A verified replacement connection cannot borrow the old history.
        const next=readerFor(this.io,addr);
        Object.assign(f.reader,next);
        f.ready=false;
      }
      f.link=link;
      // Do not present a stale remote report as the current foreground.
      const t = f.reader.pinned ? null : force
        ? await this.hub.call('terminal.get',{terminal:addr}).catch(()=>null)
        : remote ? (this.hub.connected?await this.hub.call('terminal.get',{terminal:addr}).catch(()=>null):null) : await withForeground(addr, this.hub.terminals.get(addr));
      if(!f.reader.pinned && ((force || remote) && (!t || t.address!==addr) || this.hub.up === false))
        throw new Error("Cannot verify the current agent. Try again.");
      // Prepare against a candidate reader, keeping the published reader's
      // immutable conversation/cursor untouched until this scope is verified.
      candidate=Object.assign(Object.create(Object.getPrototypeOf(f.reader)),f.reader) as ChatReader;
      let changed = await candidate.locate(t,force);
      if(!current())throw new Error("Conversation changed during the read.");
      let failure:unknown;
      try { if (candidate.path && await candidate.pull(true,false,force?()=>{f.refreshSampling=true;}:null,current)) changed=true;
        else if (force && !candidate.path) throw new Error("No recorded session log is available yet.");
      } catch(e) { failure=e; }
      if (link!==await this.linkOf(candidate.machine ?? null) || !current() || !f.pages.size && force)
        throw new Error("Conversation changed during the read.");
      // When the terminal inventory knows a replacement foreground, the
      // prior candidate cannot publish for it. Status/report changes alone
      // remain independent of history.
      const latest:any=force&&!candidate.pinned?await this.hub.call('terminal.get',{terminal:addr}).catch(()=>null):this.hub.terminals.get(addr);
      if(force&&!candidate.pinned&&(!latest||latest.state!=="live"||JSON.stringify(terminalStamp(latest))!==JSON.stringify(terminalStamp(t))))
        throw new Error("Conversation changed during the read.");
      if(force&&remote&&link!==await this.linkOf(candidate.machine??null))throw new Error("Conversation changed during the read.");
      if(!current()||force&&!f.pages.size)throw new Error("Conversation changed during the read.");
      if (!candidate.pinned && latest && t && (latest.created_ms != null && latest.created_ms!==t.created_ms || latest.pid != null && latest.pid!==t.pid ||
          latest.foreground?.pid && latest.foreground.pid!==t.foreground?.pid))
        throw new Error("Conversation changed during the read.");
      if (failure) {
        if (candidate.historyKey!==historyBefore) Object.assign(f.reader,candidate);
        throw failure;
      }
      Object.assign(f.reader,candidate);
      if ((f.reader as any).refreshError) { delete (f.reader as any).refreshError; changed=true; }
      if(!force&&remote&&!t?.labels?.["herdr.feature.start"]&&!t?.labels?.["herdr.feature.binding"]&&t?.labels?.["herdr.role"]!=="feature"&&f.reader.path&&foregroundKind(t)&&f.pages.size){
        const signature=`${t.foreground.pid}|${f.reader.path}`;
        if(f.recoverySaved!==signature&&Date.now()-(f.recoveryAttempt??0)>15000){
          f.recoveryAttempt=Date.now();
          // This only captures an already verified live process; the expected
          // stamp prevents a background reader from ever launching recovery.
          const hc=async(args:string[])=>{try{return {code:0,stdout:JSON.stringify(await this.hub.call(args[0]==='machine'?'machine.list':'terminal.get',args[0]==='machine'?{}:{terminal:args[1]})),stderr:''};}catch{return {code:1,stdout:'',stderr:''};}};
          void reopenRemote({hc,exec:(machine:string,args:string[])=>exec(this.hub,args,machine,30)},addr,terminalStamp(t)).then(()=>{f.recoverySaved=signature;}).catch(()=>{});
        }
      }
      const stamp=JSON.stringify(terminalStamp(this.hub.terminals.get(addr)));
      if (!force&&await f.reader.lookJobs()) changed = true;
      if (!current()) throw new Error("Conversation changed during the read.");
      if (stamp!==JSON.stringify(terminalStamp(this.hub.terminals.get(addr)))) {
        f.again=true;
        if(force)throw new Error("Conversation changed during the read.");
        return;
      }
      // its CLI says it does something else now (a status change, no new line in its log): told too
      const said = JSON.stringify([t?.state, t?.status?.state ?? t?.status, reportMsg(t)]);
      if (said !== f.said) { f.said = said; changed = true; }
      const kids = subagentsOf([...this.hub.terminals.values()], addr).map((k: any) => `${k.address}:${k.status}:${k.ended ?? ""}`).join(" ");
      if (kids !== (f.kids ?? "")) { f.kids = kids; changed = true; }
      if(force&&(!f.pages.size||this.followed.get(addr)!==f))throw new Error("Chat is not open. Try again.");
      if(!force&&!changed&&f.ready&&!f.publishing)for(const observer of f.background??[])observer(f.reader,this.hub.terminals.get(addr));
      if (force || changed || !f.ready || f.publishing) await this.publish(addr, f, force, force ? t : this.hub.terminals.get(addr));
    } catch (err) {
      // A retired read cannot relabel/publish the current conversation.
      if (!current()) {
        if (f.pages.size) f.again=true;
        if (force) throw err;
        return;
      }
      if (!f.reader.pinned && f.reader.path) f.reader.logUnverified=true;
      if(force||candidate?.reconcileNeeded)f.reader.reconcileNeeded=true;
      const reason="Could not verify recorded messages. Try Refresh.";
      if (this.followed.get(addr) === f && ((f.reader as any).refreshError !== reason || f.reader.historyKey!==historyBefore)) {
        (f.reader as any).refreshError = reason;
        await this.publish(addr,f);
      }
      if(force)throw err;
    } finally {
      if (f.again) this.nudge(addr);
    }
  }

  private publish(addr: string, f: Followed, force = false, t: any = this.hub.terminals.get(addr)): Promise<void> {
    f.ready = true;
    if (!f.pages.size) return Promise.resolve();
    // A socket's projection consults current permission and owner state.
    // Never share its JSON with another socket. Instead let the event loop
    // run between distinct page projections; keep only one newest trailing
    // observation per reader, including an outstanding forced resend.
    const watchEpoch = f.watchEpoch, connection = this.hub.connectionEpoch;
    const inherit = (p?: Publication) => p?.watchEpoch === watchEpoch && p.connection === connection && p.force;
    f.pendingPublication = { force: force || !!inherit(f.pendingPublication) || !!inherit(f.publishingView), t,
      watchEpoch, connection, link: f.link, history: f.reader.historyKey, path: f.reader.path, source: f.reader.sourceReceipt, records: f.reader.records,
      conv: f.reader.conv, receipt: f.reader.byteReceipt, revision: f.reader.resultRevision,
      stamp: JSON.stringify(terminalStamp(this.hub.terminals.get(addr))) };
    if (f.publishing) return f.publishing;
    f.publishing = Promise.resolve().then(async () => {
      try {
        while (f.pendingPublication) {
          const p = f.publishingView = f.pendingPublication;
          f.pendingPublication = undefined;
          const current = () => this.followed.get(addr) === f && f.watchEpoch === p.watchEpoch &&
            this.hub.connectionEpoch === p.connection && f.link === p.link && f.reader.historyKey === p.history &&
            f.reader.path === p.path && f.reader.sourceReceipt === p.source &&
            f.reader.records === p.records && f.reader.conv === p.conv && f.reader.byteReceipt === p.receipt &&
            f.reader.resultRevision === p.revision && JSON.stringify(terminalStamp(this.hub.terminals.get(addr))) === p.stamp;
          let projected = false;
          for (const page of [...f.pages]) {
            // Linked reads already verified their link immediately before
            // this publication. Keep their fanout in that same observation
            // rather than introduce an async gap or additional remote IO.
            if (projected && !f.reader.machine) await this.yieldPage();
            if (f.pendingPublication) break;
            if (!current()) {
              if (p.force) throw new Error("Conversation changed during publication.");
              break;
            }
            if (!f.pages.has(page)) continue;
            page(f.reader, p.force ? p.t : this.hub.terminals.get(addr), p.force);
            projected = true;
          }
          f.publishingView = undefined;
        }
      } finally {
        f.publishing = undefined;
        f.publishingView = undefined;
      }
    });
    return f.publishing;
  }
}
