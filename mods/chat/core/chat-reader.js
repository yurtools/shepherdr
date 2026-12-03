// Following an agent's conversation from its own session log, as the window's chat does (mods/chat: find the
// log, read the newest page, then what it gains; earlier pages when asked; keep at most KEEP records):
// the service uses it for the web app. io.sh(script, args, machine) -> Promise<{ code, stdout }> runs a shell
// script on the agent's machine (null: here).
// Shared core: the source is core/chat-reader.js.

import { FIND, LOG, Conversation, records, verifiedRecords, resultText } from "./chat-log.js";
import { BgJobs } from "./bg-jobs.js";
import { FIND_LIMITS } from "./chat-find.js";
import { foregroundKind } from "./remote-session.js";

export const PAGE = 200;
export const KEEP = 2000;
export const KINDS = { "claude-code": "claude", claude: "claude", codex: "codex" };

// The CLI a terminal runs, as the chat knows them ("claude", "codex"), else null.
export const kindOf = (t) => KINDS[t?.status?.app] ?? KINDS[t?.foreground?.name] ?? null;

export class ChatReader {
  constructor(io, addr) {
    this.io = io;
    this.addr = addr;
    this.machine = addr.includes("/") ? addr.split("/")[0] : null;
    this.reset();
  }

  reset() {
    this.epoch = (this.epoch ?? 0) + 1;
    this.historyKey = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    this.keep = KEEP;
    this.pinned = false;
    this.path = null;
    this.kind = null;
    this.pid = null;
    this.start = null;   // the first byte read (0: the log's very start)
    this.end = 0;
    this.records = [];
    this.conv = null;
    this.historyMode = null;
    this.logIdentity = null;
    this.logUnverified = false;
    this.bg = new BgJobs(); // what it left running in the background
    this.state = "finding"; // finding | pending (no log yet) | ready | none (not a chat agent) | missing
  }

  log(args) { return this.io.sh(LOG, ["log", ...args], this.machine); }

  // An ended agent's own log (a finished task's last agent, as the Tasks panel opens it): read as it is, never
  // looked for again. -> this reader.
  fixed(path, kind) {
    this.reset();
    this.path = path;
    this.kind = kind;
    this.pinned = true;
    return this;
  }

  // Finds the log of the agent this terminal runs now (t: its herdr-core record). -> true when it changed.
  async locate(t, force = false) {
    if (this.pinned) return false;
    const kind = this.machine ? foregroundKind(t) : kindOf(t);
    const pid = t?.foreground?.pid;
    if (force && (t?.state!=="live" || !kind || !Number.isInteger(pid) || pid<=0)) throw new Error("Cannot verify the current agent. Try again.");
    if (!kind || !pid) { const was = this.state; if (was !== "none") { this.reset(); this.state = "none"; } return was !== "none"; }
    const same = this.path && this.kind === kind && this.pid === pid;
    // Rewind, /clear and /resume can change the rollout *without* replacing
    // the CLI process. Re-resolve the live writer, as the native chat does.
    if (!force && !this.logUnverified && same && Date.now() - (this.locatedAt ?? 0) < 4000) return false;
    const epoch=this.epoch;
    const f = await this.io.sh(FIND, ["chat", kind, String(pid)], this.machine);
    if(epoch!==this.epoch){if(force)throw new Error("Conversation changed. Try again.");return false;}
    if(f.code){this.logUnverified=true;throw new Error("Cannot locate the current session log.");}
    this.locatedAt = Date.now();
    const path = String(f.stdout ?? "").trim().split("\n").pop() ?? "";
    if (path === "pending" || !path) {
      this.logUnverified=true;
      if(force)throw new Error("Cannot read the current session log yet.");
      if (same) return false; // a writer can briefly close during a native rewind
      const was = this.state;
      this.reset();
      this.kind = kind;
      this.pid = pid;
      this.state = path === "pending" ? "pending" : "none";
      if (this.state === "pending") { this.conv = new Conversation(kind); this.start = 0; }
      return was !== this.state;
    }
    this.logUnverified=false;
    if (path === this.path && kind === this.kind) { this.pid = pid; return false; }
    this.reset();
    this.path = path;
    this.kind = kind;
    this.pid = pid;
    this.locatedAt = Date.now();
    return true;
  }

  // ---- what it left running in the background (core/bg-jobs.js) ----

  run(script, args) { return this.io.sh(script, args, this.machine); }

  // A look at the agent's processes when one is due. -> true when what shows changed.
  async lookJobs() {
    if (this.pinned || !this.pid || !this.conv || !this.bg.due(this.kind, this.conv)) return false;
    return this.bg.look((s, a) => this.run(s, a), this.kind, this.pid, this.conv);
  }

  // Its shells and watchers now (none for a log read as it is).
  jobs() { return this.pinned || !this.conv ? [] : this.bg.list(this.kind, this.conv); }

  // One of them stopped. -> false when it's gone already.
  async stopJob(id) {
    const job = this.jobs().find((j) => j.id === id);
    return job ? this.bg.stop((s, a) => this.run(s, a), this.kind, this.pid, job) : false;
  }

  // What one of them printed last (Claude Code's), or null.
  async jobOutput(id) {
    const job = this.jobs().find((j) => j.id === id);
    return job ? this.bg.output((s, a) => this.run(s, a), job) : null;
  }

  rebuild() {
    this.conv = new Conversation(this.kind);
    this.conv.feed(this.records);
  }

  // The newest page first; after that, what the log gained since. -> true when there's something new.
  async pull(strict = false, replace = false) {
    if (this.logUnverified) {
      if(strict)throw new Error("Cannot verify the current session log.");
      return false;
    }
    if (!this.path) {
      if(strict)throw new Error("No recorded session log is available yet.");
      return false;
    }
    const path=this.path,epoch=this.epoch,previous=this.records,end=this.end;
    const current=()=>path===this.path&&epoch===this.epoch&&previous===this.records&&end===this.end;
    const fail=(message)=>{if(strict)throw new Error(message);return false;};
    const page=this.start===null||replace;
    const r=await this.log(page?["page",path,"999999999999999",String(PAGE)]:["tail",path,String(end)]);
    if(!current())return fail("Conversation changed. Try again.");
    if(String(r.stdout).startsWith("lineage")){
      if(strict)throw new Error("Retained conversation unavailable.");
      if(this.state==="lineage")return false;
      this.conv=null;this.records=[];this.start=null;this.end=0;this.state="lineage";return true;
    }
    if(r.code)return fail("Cannot read the recorded conversation. Try again.");
    if(String(r.stdout).startsWith("missing")){
      if(strict)throw new Error("Cannot read the recorded conversation. Try again.");
      if(this.state==="missing")return false;
      // Keep the exact path and cursor so a transient missing file can recover
      // (including fixed history); never publish another log's bytes into it.
      this.state="missing";return true;
    }
    const {head,records:recs}=strict ? verifiedRecords(r,page) : records(r.stdout);
    const offsets=head.slice(1,page?3:4).map(Number);
    if(offsets.length!==(page?2:3)||offsets.some(n=>!Number.isSafeInteger(n)||n<0))return fail("Cannot read the recorded conversation. Try again.");
    if(page){
      if(head[0]!=="P"||offsets[0]>offsets[1])return fail("Cannot read the recorded conversation. Try again.");
      const conv=new Conversation(this.kind);conv.feed(recs);
      if(replace && strict && this.logIdentity && this.logIdentity!==head[4]) return fail("Conversation changed during the read.");
      if(replace && !strict){
        const {kind,pid,pinned,locatedAt}=this;
        this.reset();Object.assign(this,{path,kind,pid,pinned,locatedAt});
      }
      Object.assign(this,{start:Number(head[1]),end:Number(head[2]),records:recs,historyMode:head[3]??null,logIdentity:head[4]??null,conv,state:"ready"});
      return true;
    }
    if(head[0]!=="T"||offsets[1]>offsets[2]||offsets[2]>offsets[0])return fail("Cannot read the recorded conversation. Try again.");
    if(Number(head[2])<end||(this.logIdentity&&head[4]&&head[4]!==this.logIdentity)){
      if(strict){
        // Same rule as native: a verified new inode/shortened log retires
        // this history even if reading its first replacement page fails.
        const {kind,pid,pinned,locatedAt}=this;
        this.reset();Object.assign(this,{path,kind,pid,pinned,locatedAt,logIdentity:head[4]});
      }
      return this.pull(strict,true);
    }
    if(strict && (Number(head[2])!==end || !this.logIdentity))return fail("Conversation changed during the read.");
    const recovered=this.state!=="ready";
    if(!recs.length){this.end=Number(head[3]);this.state="ready";return recovered;}
    let all=[...previous,...recs],start=this.start;
    if(all.length>this.keep){
      all=all.slice(-Math.floor(this.keep*0.75));start=all[0].off;
    }
    // Publish data and cursor together. A decode failure cannot consume
    // unrendered bytes or mutate the currently published conversation.
    const conv=new Conversation(this.kind);conv.feed(all);
    Object.assign(this,{records:all,start,end:Number(head[3]),conv,state:"ready"});
    return true;
  }

  // What a tools row's calls printed, read from the log only when the row opens (as the window's chat
  // loadResults()): -> Map step id -> its first lines ("" when none).
  async results(steps) {
    const out = new Map();
    const want = (steps ?? []).filter((s) => s.out !== undefined);
    if (!want.length || !this.path) return out;
    const offs = [...new Set(want.map((s) => s.out))].slice(0, 40);
    const epoch=this.epoch;
    const r = await this.log(["results", this.path, ...offs.map(String)]);
    if (r.code||epoch!==this.epoch) throw new Error("Recorded activity is not available.");
    for (const part of String(r.stdout ?? "").split("\x1e").slice(1)) {
      const nl = part.indexOf("\n");
      const off = Number(part.slice(0, nl));
      const line = part.slice(nl + 1).replace(/\n$/, "");
      for (const s of want) if (s.out === off) out.set(s.id, resultText(line, s.id) ?? "");
    }
    if (want.some(s => offs.includes(s.out) && !out.has(s.id))) throw new Error("Recorded activity is incomplete.");
    return out;
  }

  // The page before what is read. -> true when there was one.
  async earlier(strict = false) {
    if (!this.start || !this.path || this.records.length >= FIND_LIMITS.pageRecords) return false;
    const path = this.path, before = this.start, epoch = this.epoch;
    const r = await this.log(["page", path, String(before), String(Math.min(PAGE,FIND_LIMITS.pageRecords-this.records.length))]);
    if (epoch !== this.epoch || path !== this.path || this.start !== before) return false;
    if (r.code && !strict) return false;
    const { head, records: recs } = strict ? verifiedRecords(r,true,before) : records(r.stdout);
    if (head[0] !== "P" || (this.logIdentity&&head[4]&&head[4]!==this.logIdentity) || this.records.length + recs.length > FIND_LIMITS.pageRecords) return false;
    const all = [...recs, ...this.records], conv = new Conversation(this.kind);
    conv.feed(all);
    // Explicitly loaded history should not vanish on the next streamed reply.
    Object.assign(this,{start:Number(head[1]),records:all,keep:FIND_LIMITS.pageRecords,conv});
    return true;
  }
}
