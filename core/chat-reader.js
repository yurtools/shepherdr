// Following an agent's conversation from its own session log, as the window's chat does (mods/chat: find the
// log, read the newest page, then what it gains; earlier pages when asked; keep at most KEEP records):
// the service uses it for the web app. io.sh(script, args, machine) -> Promise<{ code, stdout }> runs a shell
// script on the agent's machine (null: here).
// Shared core: the source is core/chat-reader.js.

import { FIND, LOG, Conversation, foundLog, logOwner, sameLogThread, recordedSample, recordedCheck, recordedOutput, resultText } from "./chat-log.js";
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
    this.byteReceipt = null;this.sourceReceipt=null;this.logOwnerStamp=null;this.resultRevision=0;
    this.reconcileNeeded=false;this.replacement=false;this.retainStart=null;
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
    if (force) this.reconcileNeeded=true;
    if (this.pinned) return false;
    const kind = this.machine ? foregroundKind(t) : kindOf(t);
    const pid = t?.foreground?.pid, owner=logOwner(t);
    if (force && (t?.state!=="live" || !kind || !Number.isInteger(pid) || pid<=0)) throw new Error("Cannot verify the current agent. Try again.");
    if (!kind || !pid) { const was = this.state; if (was !== "none") { this.reset(); this.state = "none"; } return was !== "none"; }
    const same = this.path && this.kind === kind && this.pid === pid && this.logOwnerStamp===owner;
    // Rewind, /clear and /resume can change the rollout without replacing the
    // CLI. No age/last-file guessing; the next existing locate verifies it.
    if (!force && !this.logUnverified && same && Date.now() - (this.locatedAt ?? 0) < 4000) return false;
    const epoch=this.epoch;
    const f = await this.io.sh(FIND, ["chat", kind, String(pid), "receipt"], this.machine);
    if(epoch!==this.epoch){if(force)throw new Error("Conversation changed. Try again.");return false;}
    this.locatedAt = Date.now();
    if (f.code===0&&["null",'"pending"'].includes(String(f.stdout).trim())) {
      this.logUnverified=true;
      if(force)throw new Error("Cannot read the current session log yet.");
      if(same)return false;
      const was=this.state;
      this.reset();this.kind=kind;this.pid=pid;this.state="pending";this.logUnverified=true;
      this.conv=new Conversation(kind);this.start=0;
      return was!==this.state;
    }
    let source;
    try{source=foundLog(f);}catch(e){this.logUnverified=true;throw e;}
    if(source[0]!==pid||source[2]!==kind){this.logUnverified=true;throw Error("Cannot verify the current session log.");}
    const previous=this.sourceReceipt,path=source[5];
    if (path===this.path&&kind===this.kind&&same&&JSON.stringify(previous)===JSON.stringify(source)){
      this.logUnverified=false;return false;
    }
    const retain=!!this.conv&&this.logOwnerStamp===owner&&sameLogThread(previous,source);
    if(retain){
      // Retire the physical authority but keep the last good projection
      // until a bounded page of the verified new lineage is assembled.
      this.epoch++;
      this.historyKey=`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      this.replacement=true;this.retainStart=this.start;this.bg=new BgJobs();
    }else this.reset();
    Object.assign(this,{path,kind,pid,sourceReceipt:source,logOwnerStamp:owner,locatedAt:Date.now(),logUnverified:false,reconcileNeeded:force});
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
  /** @param {boolean} [strict] @param {boolean} [replace] @param {(() => void)|null} [onSample] */
  async pull(strict = false, replace = false, onSample = null) {
    const fail=message=>{if(strict)throw Error(message);return false;};
    if(this.logUnverified)return fail("Cannot verify the current session log.");
    if(!this.path)return fail("No recorded session log is available yet.");
    const path=this.path,epoch=this.epoch,previous=this.records,end=this.end,source=this.sourceReceipt,receipt=this.byteReceipt;
    const current=()=>path===this.path&&epoch===this.epoch&&previous===this.records&&end===this.end&&source===this.sourceReceipt&&receipt===this.byteReceipt;
    let sample;
    try{
      onSample?.();
      sample=await recordedSample(args=>this.log(args),this,{manual:this.reconcileNeeded,replace:replace||this.replacement,keep:this.keep,want:PAGE});
      if(!current())return fail("Conversation changed. Try again.");
      if(sample.retire){
        if(source&&source[6]!==sample.retire){this.logUnverified=true;return fail("Cannot verify the current session log.");}
        if(this.conv&&(source||sample.retire===this.logIdentity)){
          this.epoch++;this.historyKey=`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
          this.replacement=true;this.retainStart=this.start;
        }else{
          const {kind,pid,pinned,locatedAt,logOwnerStamp}=this;
          this.reset();Object.assign(this,{path,kind,pid,pinned,locatedAt,sourceReceipt:source,logOwnerStamp,logIdentity:sample.retire});
        }
        return this.pull(strict,true,onSample);
      }
      const conv=sample.changed?new Conversation(this.kind):this.conv;
      if(sample.changed)conv.feed(sample.records);
      if(this.reconcileNeeded||sample.rewritten||this.replacement){
        await recordedCheck(args=>this.log(args),this,sample);
        if(!current())return fail("Conversation changed. Try again.");
      }
      if(replace&&!this.replacement&&this.logIdentity&&this.logIdentity!==sample.logIdentity)return fail("Recording changed during the read.");
      const changed=sample.changed||sample.rewritten||this.replacement||this.state!=="ready";
      if(sample.rewritten||this.replacement)this.resultRevision++;
      Object.assign(this,{records:sample.records,start:sample.start,end:sample.end,byteReceipt:sample.byteReceipt,
        logIdentity:sample.logIdentity,historyMode:sample.historyMode,conv,state:"ready",reconcileNeeded:false,replacement:false,retainStart:null});
      return changed;
    }catch(e){
      if(current()&&(this.reconcileNeeded||sample?.rewritten||this.replacement||e?.reconcile))this.reconcileNeeded=true;
      if(strict)throw e;
      return false;
    }
  }

  // What a tools row's calls printed, read from the log only when the row opens (as the window's chat
  // loadResults()): -> Map step id -> its first lines ("" when none).
  async results(steps) {
    const out = new Map();
    const want = (steps ?? []).filter((s) => s.out !== undefined);
    if (!want.length || !this.path) return out;
    const offs = [...new Set(want.map((s) => s.out))].slice(0, 40);
    const epoch=this.epoch,revision=this.resultRevision;
    const output=await recordedOutput(args=>this.log(args),this,offs);
    if (epoch!==this.epoch||revision!==this.resultRevision) throw new Error("Recorded activity is not available.");
    for (const part of output.split("\x1e").slice(1)) {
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
    if(!this.start||!this.path||!this.byteReceipt||this.records.length>=FIND_LIMITS.pageRecords)return false;
    const path=this.path,before=this.start,epoch=this.epoch,previous=this.records,receipt=this.byteReceipt;
    const current=()=>epoch===this.epoch&&path===this.path&&this.start===before&&previous===this.records&&receipt===this.byteReceipt;
    try{
      const sample=await recordedSample(args=>this.log(args),this,{earlier:true,want:Math.min(PAGE,FIND_LIMITS.pageRecords-this.records.length)});
      if(!current())return false;
      const conv=new Conversation(this.kind);conv.feed(sample.records);
      await recordedCheck(args=>this.log(args),this,sample,true);
      if(!current())return false;
      Object.assign(this,{start:sample.start,records:sample.records,byteReceipt:sample.byteReceipt,keep:FIND_LIMITS.pageRecords,conv});
      return true;
    }catch(e){if(strict)throw e;return false;}
  }
}
