// Questions, permissions and plans an agent asks through Claude Code's PermissionRequest hook (mods/chat/ask-hook.sh):
// each request waits in data/chat-asks/req/<id>.json until an answer lands in ans/<id>.json, from the window's card or
// from here. The words and the answers are the shared core's (core/asks.js), so a card says and does the same on both;
// whichever answers first wins (the hook reads one answer, then the card closes everywhere). Another machine's agents
// (the web served from a machine other than theirs) ask in that machine's data/chat-asks: read and answered through
// herdr-core's link.
import { watch, readdirSync, readFileSync, writeFileSync, renameSync, existsSync, statSync, linkSync, unlinkSync, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { DATA, appHome, writable } from "./paths.ts";
import * as A from "../core/asks.js";
import { claudeQuestionRows, normalizeQuestionRequest, legacyQuestionAnswer, legacyAnswerText } from "../core/questions.js";
import { permissionKey, permissionLane } from "../core/permission-presentation.js";
import { RefreshLane } from "../core/pane-refresh.js";
import type { Hub } from "./hub.ts";
import { note as noteUsage } from "./usage.ts";

const { words, permissionStatus, requestHash, allow, deny, answers, annotationsOf, howAnswered, release, chatAbout, dismiss } = A as any;
const dir = () => join(appHome(), "data", "chat-asks");
const ID = /^[\w.-]+$/;
const MACHINE = /^[\w.-]+$/;
// Read-only, framed inventory. Unlike a glob/line stream, a failed list,
// vanished row, truncated output or missing receipt slot cannot look empty.
// Keep the hook's existing req/ans/end formats on both machines.
const THERE = 'd="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/chat-asks"';
const INVENTORY = String.raw`
import json, os, re, sys
root, *ended = sys.argv[1:]
def optional(path):
    try:
        if not os.path.isfile(path):
            os.stat(path)
            raise ValueError("Not a regular file")
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return None
def stamp(path):
    s = os.stat(path)
    return [s.st_dev, s.st_ino]
def sample():
    req = os.path.join(root, "req")
    ans = os.path.join(root, "ans")
    end = os.path.join(root, "end")
    scope = [stamp(p) for p in (req, ans, end)]
    names = sorted(n for n in os.listdir(req) if n.endswith(".json"))
    answered = set(os.listdir(ans))
    os.listdir(end)
    rows = []
    for name in names:
        ident = name[:-5]
        if not re.fullmatch(r"[\w.-]+", ident):
            raise ValueError("Invalid request identity")
        base = os.path.join(req, ident)
        if not os.path.isfile(base + ".json"):
            raise ValueError("Invalid request record")
        with open(base + ".json", encoding="utf-8") as f:
            st = os.fstat(f.fileno())
            at = st.st_mtime * 1000
            receipt = [str(x) for x in (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)]
            text = f.read()
        if name in answered and not os.path.isfile(os.path.join(ans, name)):
            raise ValueError("Invalid answer record")
        rows.append([ident, text, at, name in answered, optional(base + ".status"), optional(base + ".advice"), receipt])
    receipts = []
    for ident in ended:
        if not re.fullmatch(r"[\w.-]+", ident):
            raise ValueError("Invalid receipt identity")
        try:
            path = os.path.join(end, ident)
            if not os.path.isfile(path):
                os.stat(path)
                raise ValueError("Invalid end record")
            with open(path, encoding="utf-8") as f:
                receipts.append([ident, f.readline().strip(), os.fstat(f.fileno()).st_mtime * 1000])
        except FileNotFoundError:
            receipts.append([ident, None, None])
    return [scope, names, rows, receipts]
before = sample()
if before != sample():
    raise ValueError("Requests changed during read")
print(json.dumps({"complete": True, "names": before[1], "rows": before[2], "ends": before[3]}))
`;
const LIST = `${THERE}; script=$1; shift; exec python3 -c "$script" "$d" "$@"`;
const UNAVAILABLE = "Current requests could not be verified.";
const UNKNOWN_END = "No longer waiting";
const LATE_MS = 120_000;
const LIMIT = 200;
// A very new request can appear before its request-bound status sidecar.
// Only a verified finite operation contributes an expiry deadline.
type Receipt = { how: string; at: number };
const utf8 = new TextDecoder("utf-8", {fatal:true});
const readText = (path:string) => utf8.decode(readFileSync(path));
const fileReceipt = (path:string) => {
  const st=statSync(path,{bigint:true});
  if(!st.isFile())throw Error(UNAVAILABLE);
  return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].map(String);
};
type Sample = { source?: string; rows: Ask[]; answered: Set<string>; receipts: Map<string, Receipt> };
const optional = (path: string) => {
  try { if(!statSync(path).isFile())throw Error(UNAVAILABLE); return readText(path); }
  catch (e: any) { if (e?.code === 'ENOENT') return null; throw e; }
};
function localSample(ended: string[]) {
  const root = dir(), req = join(root,"req"), ans = join(root,"ans"), end = join(root,"end");
  const sample = () => {
    const scope = [req,ans,end].map(p => { const st=statSync(p); if (!st.isDirectory()) throw Error(UNAVAILABLE); return [st.dev,st.ino]; });
    const names = readdirSync(req).filter(n=>n.endsWith('.json')).sort();
    const answered = new Set(readdirSync(ans));
    readdirSync(end);
    const rows = names.map(n => {
      const id=n.slice(0,-5), base=join(req,id), path=join(req,n);
      const st=statSync(path);
      if (!st.isFile() || answered.has(n) && !statSync(join(ans,n)).isFile()) throw Error(UNAVAILABLE);
      return [id,readText(path),st.mtimeMs,answered.has(n),optional(base+'.status'),optional(base+'.advice'),fileReceipt(path)];
    });
    const ends = ended.map(id => {
      const path=join(end,id), text=optional(path);
      return text===null?[id,null,null]:[id,text.split('\n')[0].trim(),statSync(path).mtimeMs];
    });
    return {scope,names,rows,ends};
  };
  const first=sample();
  if(JSON.stringify(first)!==JSON.stringify(sample())) throw Error(UNAVAILABLE);
  return {complete:true,names:first.names,rows:first.rows,ends:first.ends};
}
function decodeSample(value: any, ended: string[], machine?: string, source?: string, settle=true): Sample {
  if(value?.complete!==true || !Array.isArray(value.names) || !Array.isArray(value.rows) || !Array.isArray(value.ends)) throw Error(UNAVAILABLE);
  const names=new Set<string>();
  for(const name of value.names){
    if(typeof name!=='string'||!name.endsWith('.json')||!ID.test(name.slice(0,-5))||names.has(name))throw Error(UNAVAILABLE);
    names.add(name);
  }
  const rows: Ask[]=[], answered=new Set<string>(), ids=new Set<string>(), receipts=new Map<string,Receipt>(), slots=new Set<string>();
  for(const row of value.rows) {
    if(!Array.isArray(row)||row.length!==7)throw Error(UNAVAILABLE);
    const [local,text,fileAt,closed,status,advice,receipt]=row;
    if(typeof local!=='string'||!ID.test(local)||!names.has(local+'.json')||ids.has(local)||typeof text!=='string'||!Number.isFinite(fileAt)||typeof closed!=='boolean'||
       [status,advice].some(x=>x!==null&&typeof x!=='string')||!Array.isArray(receipt)||receipt.length!==5||receipt.some(x=>typeof x!=='string'||!/^\d+$/.test(x)))throw Error(UNAVAILABLE);
    const req=JSON.parse(text);
    if(!req||typeof req!=='object'||Array.isArray(req)||typeof req.tool_name!=='string'||!req.tool_name.trim())throw Error(UNAVAILABLE);
    const w=words(req);
    if(w.kind==='questions'&&!w.terminalOnly&&!w.questions?.length)throw Error(UNAVAILABLE);
    ids.add(local);
    const id=machine?`${machine}/${local}`:local;
    if(closed)answered.add(id);
    const approval=permissionStatus(req,status??undefined,advice??undefined,local);
    const terminal=machine?`${machine}/${local.split('.')[0]}`:local.split('.')[0];
    const owner=JSON.stringify([source??"local",terminal]),session=typeof req.session_id==="string"&&req.session_id?req.session_id:`legacy:${id}`;
    const questionRevision=w.kind==="questions"?requestHash({owner,session,id,receipt,hash:requestHash(req)}):undefined;
    const normalized=questionRevision&&!w.terminalOnly?normalizeQuestionRequest({owner,session,requestId:id,revision:questionRevision,mode:"blocking",rows:claudeQuestionRows(req.tool_input)}):null;
    const projected=questionRevision&&!normalized&&!w.terminalOnly?{kind:"questions",title:"Answer in Terminal",detail:"This question cannot be safely represented in Chat.",questions:[],cut:false,terminalOnly:true}:w;
    rows.push({id,terminal,at:machine?askAt(local):fileAt,fileAt,req,words:projected,approval,source,
      ...(questionRevision?{questionRevision,question:normalized,fileReceipt:receipt}:{}),
      ...(settle&&approval?.attention===false&&Number.isFinite(approval.expires)?{settlingUntil:approval.expires*1000}:{}),...(machine?{machine,local}:{})});
  }
  if(ids.size!==names.size)throw Error(UNAVAILABLE);
  for(const row of value.ends) {
    if(!Array.isArray(row)||row.length!==3)throw Error(UNAVAILABLE);
    const [id,how,at]=row;
    if(!ended.includes(id)||slots.has(id)||!(how===null&&at===null||typeof how==='string'&&Number.isFinite(at)))throw Error(UNAVAILABLE);
    slots.add(id);
    if(how?.trim())receipts.set(machine?`${machine}/${id}`:id,{how:how.trim(),at});
  }
  if(slots.size!==new Set(ended).size)throw Error(UNAVAILABLE);
  return {source,rows,answered,receipts};
}
function sampleKey(s: Sample) {return JSON.stringify([s.source,s.rows,[...s.answered],[...s.receipts]]);}
// An answer there, as answer() writes one here: how it went (end/<id>), then the answer (stdin) in place at once.
const ANSWER = `${THERE}; mkdir -p "$d/ans" "$d/end"; [ -f "$d/req/$1.json" ] || exit 3
python3 -c 'import json,os,sys
p=sys.argv[1]
with open(p) as f:
 s=os.fstat(f.fileno()); receipt=[str(x) for x in (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)]
 valid=json.load(f)==json.loads(sys.argv[2]) and (not sys.argv[3] or receipt==json.loads(sys.argv[3]))
sys.exit(0 if valid else 3)' "$d/req/$1.json" "$3" "$4" || exit 3
tmp="$d/ans/$1.$$.tmp"; cat > "$tmp" || exit 1
python3 -c 'import json,os,sys
p=sys.argv[1]
s=os.stat(p); receipt=[str(x) for x in (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)]
sys.exit(0 if not sys.argv[2] or receipt==json.loads(sys.argv[2]) else 3)' "$d/req/$1.json" "$4" || { rm -f "$tmp"; exit 3; }
ln "$tmp" "$d/ans/$1.json"; result=$?; rm -f "$tmp"; [ "$result" = 0 ] || exit 3
[ -z "$2" ] || printf '%s\\n' "$2" > "$d/end/$1"`;

/** machine and local: another machine's ask, by that machine's name and its own id there (its id here: <machine>/<local>) */
export type Ask = { id: string; terminal: string; at: number; req: any; words: any; approval?: any; machine?: string; local?: string;
  fileAt?: number; source?: string; questionRevision?:string; question?:any; fileReceipt?:string[]; stale?: boolean; inventoryRevision?: string; settlingUntil?: number };

/** Creation order and observed closure are different clocks. The latter
 * bounds late receipt reads even for a request that waited half an hour. */
export type AskEnd = { id: string; terminal: string; title: string; how: string; at: number; kind: string;
  endedAt?: number; requestHash?: string; questionRevision?:string; fileAt?: number; source?: string; ambiguous?: boolean };
const ENDS = join(DATA, "ask-ends.json");
const askAt = (id: string) => { const p = id.split("."); const s = Number(p[p.length - 2]); return Number.isFinite(s) && s > 1e9 ? s * 1000 + 999 : Date.now(); };
const identity = (a: Ask, e: AskEnd) => e.id===a.id && e.requestHash===requestHash(a.req) && e.source===a.source &&
  (!a.questionRevision||e.questionRevision===a.questionRevision);
const sameAsk=(a:Ask,b:Ask)=>requestHash(a.req)===requestHash(b.req)&&a.source===b.source&&a.questionRevision===b.questionRevision;

export class Asks {
  open = new Map<string, Ask>();
  /** The last 200 verified closures, including receipt reconciliation across service restart. */
  ends: AskEnd[] = (() => { try { const rows=JSON.parse(readFileSync(ENDS, "utf8")); return Array.isArray(rows)?rows.filter(e=>e&&typeof e.id==="string"&&typeof e.terminal==="string"&&typeof e.how==="string"&&Number.isFinite(e.at)).slice(-LIMIT):[]; } catch { return []; } })();
  private listeners = new Set<() => void>();
  private hub: Hub | null = null;
  private watched: () => string[] = () => [];
  private operations = new Set<string>();
  private lanes = new Map<string, RefreshLane>();
  private publication = crypto.randomUUID();
  private owners = new Map<string,string>();
  private watches = new Map<string,{stamp:string;watcher:FSWatcher}>();
  private running = false;
  private localTimer?: ReturnType<typeof setInterval>;
  private remoteTimer?: ReturnType<typeof setInterval>;
  private unlisten?: () => void;
  private remoteEpoch=0;
  private soon: ReturnType<typeof setTimeout> | null = null;
  private due = Infinity;
  private grace = new Map<string,ReturnType<typeof setTimeout>>();

  async permissionOperation<T>(id: string, hash: string, action: string, run: () => Promise<T>) {
    const key = `${permissionKey(id,hash)}:${permissionLane(action)}`;
    if (this.operations.has(key)) throw new Error('That permission action is already being delivered.');
    this.operations.add(key);
    try { return await run(); } finally { this.operations.delete(key); }
  }

  /** A fresh exact read, independent of the projected card. Never interpret
   * a transport failure, invalid inventory or changed link as closure. */
  async observe(id: string, hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) return {state:'unknown'};
    const [machine,local,...rest] = id.includes('/') ? id.split('/') : ['',id];
    if (rest.length || !ID.test(local) || machine && !MACHINE.test(machine)) return {state:'unknown'};
    const key = permissionKey(id,hash), active = this.operations.has(`${key}:decision`) || this.operations.has(`${key}:advice`);
    try {
      const sample = machine ? await this.remoteSample(machine,[],false,this.owners.get(machine)) : decodeSample(localSample([]),[],undefined,undefined,false);
      const a=sample.rows.find(a=>a.id===id);
      const state=!a?'closed':requestHash(a.req)!==hash?'replaced':sample.answered.has(id)?'closed':'open';
      // A confirmed closure from this independent read warrants a new
      // inventory observation now, not a four/three-second timer wait.
      if(state!=='open') {
        if(machine)void this.pollMachine(machine);else void this.read();
        return {state};
      }
      return {state:'open',approval:a?.approval,active};
    } catch { return {state:'unknown'}; }
  }

  of(terminal: string) { return [...this.open.values()].filter(a=>a.terminal===terminal); }

  endsOf(terminal: string) {
    const machine=terminal.includes('/')?terminal.split('/')[0]:null;
    return this.ends.filter(e=>e.terminal===terminal && (!machine || !e.source || this.owners.get(machine)===e.source));
  }

  private changed() { for(const fn of this.listeners)fn(); }
  private saveEnds() {
    try {writeFileSync(writable(`${ENDS}.tmp`),JSON.stringify(this.ends));renameSync(writable(`${ENDS}.tmp`),writable(ENDS));}catch{}
  }
  private recent(e: AskEnd) {
    return e.how===UNKNOWN_END && !e.ambiguous && !!e.requestHash && Number.isFinite(e.endedAt) &&
      Date.now()-e.endedAt!>=0 && Date.now()-e.endedAt!<LATE_MS;
  }
  private receiptIds(machine: string) {
    return [...new Set([...this.open.values()].filter(a=>(a.machine??'')===machine).map(a=>a.local??a.id)
      .concat(this.ends.filter(e=>this.recent(e)&&(machine?e.id.startsWith(machine+'/') : !e.id.includes('/'))).map(e=>machine?e.id.slice(machine.length+1):e.id)))].filter(id=>ID.test(id));
  }
  private receiptFor(a: {fileAt?:number}, receipt?: Receipt) {
    // The original hook publishes the end at the original unique ID.
    // Do not adopt a receipt older than the sampled creation file.
    return receipt && a.fileAt!==undefined && receipt.at>=a.fileAt ? receipt.how : undefined;
  }
  private ended(a: Ask, known?: string, ambiguous=false) {
    if (this.ends.some(e=>identity(a,e))) return false;
    const how=known||UNKNOWN_END, endedAt=Date.now();
    this.ends=[...this.ends,{id:a.id,terminal:a.terminal,title:a.words?.title??"",kind:a.words?.kind??"",how,at:a.at,endedAt,
      requestHash:requestHash(a.req),...(a.questionRevision?{questionRevision:a.questionRevision}:{}),fileAt:a.fileAt,source:a.source,...(ambiguous?{ambiguous:true}:{})}].slice(-LIMIT);
    this.saveEnds();
    noteUsage("ask",{type:a.words?.kind||undefined,ms:Math.max(0,endedAt-a.at),...(/terminal/i.test(how)?{from:"terminal"}:{})});
    return true;
  }

  on(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // Watch all three hook surfaces: ending via an answer or a late receipt
  // need not change req/ immediately. Periodic double reads recover missed
  // watches and re-arm replaced/missing directories without inventing ends.
  start() {
    this.running=true;
    this.localTimer??=setInterval(()=>void this.read(),4000);
    return this.read();
  }
  private ensureWatches() {
    if(!this.running)return;
    for(const path of [dir(),join(dir(),'req'),join(dir(),'ans'),join(dir(),'end')]) {
      let stamp='';
      try{const st=statSync(path);if(st.isDirectory())stamp=`${st.dev}:${st.ino}`;}catch{}
      const old=this.watches.get(path);
      if(old?.stamp===stamp)continue;
      old?.watcher.close();this.watches.delete(path);
      if(!stamp)continue;
      try {
        const watcher=watch(path,()=>this.scheduleLocal(20));
        watcher.on('error',()=>{watcher.close();if(this.watches.get(path)?.watcher===watcher)this.watches.delete(path);this.scheduleLocal(20);});
        this.watches.set(path,{stamp,watcher});
      }catch{}
    }
  }
  private scheduleLocal(delay: number) {
    if(!this.running)return;
    const due=Date.now()+delay;
    if(this.soon&&this.due<=due)return;
    if(this.soon)clearTimeout(this.soon);
    this.due=due;
    this.soon=setTimeout(()=>{this.soon=null;this.due=Infinity;void this.read();},delay);
  }

  remote(hub: Hub, watched: () => string[]) {
    this.hub=hub;this.watched=watched;
    this.unlisten=hub.on?.(e=>{
      if(e.type!=='reset')return;
      this.remoteEpoch++;
      for(const [m,lane] of this.lanes)if(m)lane.unavailable(UNAVAILABLE,()=>this.publish(m,lane));
      if(hub.up)void this.poll();
    });
    this.remoteTimer=setInterval(()=>void this.poll(),3000);
  }

  /** Retire read lanes/watches (also used by inert fixtures). */
  stop() {
    this.running=false;
    if(this.localTimer)clearInterval(this.localTimer);
    if(this.remoteTimer)clearInterval(this.remoteTimer);
    if(this.soon)clearTimeout(this.soon);
    this.unlisten?.();
    for(const {watcher} of this.watches.values())watcher.close();
    this.watches.clear();
    for(const timer of this.grace.values())clearTimeout(timer);
    this.grace.clear();
    for(const lane of this.lanes.values())lane.dispose();
    this.lanes.clear();
    this.owners.clear();
    this.localTimer=this.remoteTimer=undefined;this.soon=null;this.due=Infinity;
    this.remoteEpoch++;
  }

  private async ownerOf(machine: string) {
    if(!this.hub||this.hub.up===false)throw Error(UNAVAILABLE);
    const list=await this.hub.call<{machines:any[]}>('machine.list',{},5000);
    const matches=list.machines.filter(m=>m.name===machine&&m.state==='connected'&&m.id);
    if(matches.length!==1)throw Error(UNAVAILABLE);
    return JSON.stringify([matches[0].id,matches[0].session??null]);
  }
  private async remoteSample(machine: string, ended: string[], settle=true, expectedOwner?: string) {
    if(!this.hub||!MACHINE.test(machine))throw Error(UNAVAILABLE);
    const epoch=this.hub.connectionEpoch, generation=this.remoteEpoch, source=await this.ownerOf(machine);
    // A retained row/receipt is bound to the machine owner, not just its
    // displayed link name. No absence from a replacement link closes it.
    if(expectedOwner!==undefined&&expectedOwner!==source)throw Error(UNAVAILABLE);
    const r=await this.hub.call<{code:number;stdout:string}>('machine.exec',{on:machine,argv:['sh','-c',LIST,'inventory',INVENTORY,...ended],timeout:10},15_000);
    if(r?.code!==0||typeof r.stdout!=='string'||source!==await this.ownerOf(machine)||epoch!==this.hub.connectionEpoch||generation!==this.remoteEpoch)throw Error(UNAVAILABLE);
    const sample=decodeSample(JSON.parse(utf8.decode(Buffer.from(r.stdout,'base64'))),ended,machine,source,settle);
    return sample;
  }
  private lane(machine: string) {
    let lane=this.lanes.get(machine);
    if(!lane)this.lanes.set(machine,lane=new RefreshLane(machine||dir()));
    return lane;
  }
  private async poll() {
    const machines=new Set(this.watched().filter(a=>a.includes('/')).map(a=>a.split('/')[0]));
    for(const a of this.open.values())if(a.machine)machines.add(a.machine);
    for(const e of this.ends)if(this.recent(e)&&e.id.includes('/'))machines.add(e.id.split('/')[0]);
    for(const [m,lane] of this.lanes)if(m&&!machines.has(m)){lane.dispose();this.lanes.delete(m);this.owners.delete(m);}
    await Promise.all([...machines].filter(m=>MACHINE.test(m)).map(m=>this.pollMachine(m)));
  }
  private async pollMachine(machine: string) {
    const lane=this.lane(machine);
    await lane.request(async (ticket: {valid:boolean})=>{
      const sample=await this.remoteSample(machine,this.receiptIds(machine));
      if(!lane.current(ticket))return {ok:false,error:UNAVAILABLE};
      const source=sample.source;
      if(source) {
        // A verified new owner retires the old scope, not its requests.
        // Never turn a source replacement into a closure/history event.
        lane.rebase(ticket,JSON.stringify([machine,source]),()=>{});
      }
      return {ok:true,data:sample,contentKey:sampleKey(sample),authorityKey:JSON.stringify([sample.source,sample.rows,[...sample.answered]])};
    },()=>this.publish(machine,lane));
  }

  /** An explicit Chat refresh only observes its existing request sources.
   * A copied worker uses the same machine inventory as its original Chat.
   * No delivery, rule helper, or provider command is reachable here. */
  async refreshFor(addresses: string[]) {
    const machines=new Set(addresses.filter(a=>!a.startsWith('log:')).map(a=>a.includes('/')?a.split('/')[0]:''));
    await Promise.all([...machines].filter(m=>!m||MACHINE.test(m)).map(m=>m?this.pollMachine(m):this.read()));
  }

  private async read() {
    this.ensureWatches();
    const lane=this.lane('');
    await lane.request(async()=>{
      const ended=this.receiptIds('');
      const sample=decodeSample(localSample(ended),ended);
      return {ok:true,data:sample,contentKey:sampleKey(sample),authorityKey:JSON.stringify([sample.source,sample.rows,[...sample.answered]])};
    },()=>this.publish('',lane));
  }

  private publish(machine: string, lane: RefreshLane) {
    if(this.lanes.get(machine)!==lane)return;
    const inventoryRevision=`${this.publication}:${lane.epoch}:${lane.authorityRevision}`;
    const previous=[...this.open.values()].filter(a=>(a.machine??'')===machine);
    if(lane.phase!=='ready'||!lane.good) {
      let changed=false;
      for(const a of previous)if(!a.stale){this.open.set(a.id,{...a,stale:true,inventoryRevision});changed=true;}
      if(changed)this.changed();
      return;
    }
    const sample=lane.good.data as Sample;
    const kept=new Map<string,Ask>();
    let changed=!!machine&&this.owners.get(machine)!==sample.source&&this.ends.some(e=>e.id.startsWith(machine+'/')),journalChanged=false;
    if(machine&&sample.source)this.owners.set(machine,sample.source);
    const rows=new Map(sample.rows.map(a=>[a.id,a]));
    // A reused ID with a different request hash invalidates late receipt
    // attribution for both generations. Never let the filename alone
    // attach a receipt to a different request/account/session.
    for(const e of this.ends) {
      const a=rows.get(e.id);
      if(a&&e.source===a.source&&e.requestHash&&(e.requestHash!==requestHash(a.req)||!!a.questionRevision&&e.questionRevision!==a.questionRevision)&&!e.ambiguous){e.ambiguous=true;journalChanged=true;}
    }
    for(const a of sample.rows) {
      if(sample.answered.has(a.id)||this.ends.some(e=>identity(a,e)))continue;
      const old=this.open.get(a.id);
      kept.set(a.id,old&&sameAsk(old,a)?{...a,at:old.at,fileAt:old.fileAt,inventoryRevision}:{...a,inventoryRevision});
    }
    for(const a of previous) {
      if(machine&&a.source!==sample.source) {
        this.open.delete(a.id);changed=true;continue;
      }
      const candidate=rows.get(a.id), next=kept.get(a.id);
      if(next&&sameAsk(a,next))continue;
      const ambiguous=!!candidate&&!sameAsk(candidate,a)||this.ends.some(e=>e.id===a.id&&e.source===a.source&&e.requestHash&&e.requestHash!==requestHash(a.req));
      this.ended(a,ambiguous?undefined:this.receiptFor(a,sample.receipts.get(a.id)),ambiguous);
      this.open.delete(a.id);changed=true;
    }
    for(const e of this.ends) {
      if(!this.recent(e)||(machine? !e.id.startsWith(machine+'/') : e.id.includes('/')))continue;
      // A remote receipt must come from the exact recorded machine owner,
      // including after a service restart (not merely the same link name).
      if(machine && (!e.source||e.source!==this.owners.get(machine)))continue;
      if(kept.has(e.id))continue;
      const how=this.receiptFor(e,sample.receipts.get(e.id));
      if(how){e.how=how;changed=journalChanged=true;}
    }
    if(journalChanged)this.saveEnds();
    for(const [id,a] of kept) {
      if(JSON.stringify(this.open.get(id))!==JSON.stringify(a)){this.open.set(id,a);changed=true;}
    }
    if(changed)this.changed();
    const deadline=Math.min(...[...kept.values()].map(a=>a.settlingUntil??Infinity));
    if(Number.isFinite(deadline)){
      const delay=Math.max(1,deadline-Date.now()+1);
      if(!machine)this.scheduleLocal(delay);
      else if(!this.grace.has(machine))this.grace.set(machine,setTimeout(()=>{this.grace.delete(machine);void this.pollMachine(machine);},delay));
    }
  }
  /** Informational requests never go through answer(), nor remove a pending card. */
  async information(id: string, hash: string, command: 'advice' | 'review' | 'cancel-advice', run: (argv: string[]) => Promise<{code: number}>, attempt?: string) {
    const ask = this.open.get(id);
    if (!ask || ask.machine || ask.words?.kind !== 'permission') throw new Error('Use the original local execution permission card.');
    if(ask.stale)throw new Error('Current requests could not be verified. Refresh the card.');
    const path = join(dir(), 'req', `${id}.json`);
    let fresh; try { fresh = JSON.parse(readFileSync(path, 'utf8')); } catch {}
    if (!fresh || hash !== requestHash(ask.req) || hash !== requestHash(fresh) || existsSync(join(dir(), 'ans', `${id}.json`))) throw new Error('That request changed or closed. Refresh the card.');
    if (command === 'cancel-advice' && (!attempt || !/^[a-f0-9]{32}$/.test(attempt))) throw new Error('Refresh the advice attempt before cancelling.');
    const result = await run(['python3', join(appHome(), 'mods/chat/approval-policy.py'), command, '--request', path, '--terminal', ask.terminal, '--hash', hash,
      ...(command === 'cancel-advice' ? ['--attempt',attempt!] : [])]);
    await this.read();
    if (result.code !== 0) throw new Error('The information request could not be confirmed. Refresh the card and try again.');
  }

  /** Answers it as the window's card would: a permission or plan allowed or declined, a question's pick. */
  async answer(id: string, a: { revision?:string; choice?: number; choices?: number[]; note?: string; other?: string; answers?: string[]; terminal?: boolean; talk?: boolean; dismiss?: boolean; hash?: string }) {
    const ask = this.open.get(id);
    if (!ask) throw new Error("That question was answered already.");
    if(ask.stale)throw new Error("Current requests could not be verified. Refresh the card.");
    const w = ask.words;
    if (w.kind === "permission" && a.hash !== undefined && a.hash !== requestHash(ask.req)) throw new Error("That request changed. Refresh before deciding.");
    if(w.kind==="questions"&&(!ask.questionRevision||a.revision!==ask.questionRevision))
      throw new Error("That question changed. Refresh before answering.");
    if(w.terminalOnly&&a.terminal!==true)throw new Error("Answer this question in Terminal.");
    let out: string;
    // the window's card links: "Answer in terminal" (no decision: the CLI asks in its terminal) and a questions card's
    // "Chat about this" (Claude hears the person wants to talk it over first)
    if (a.terminal) out = release();
    // "Dismiss" (or Esc): closed without an answer; the agent hears it was declined and carries on
    else if (a.dismiss) out = dismiss(w.kind);
    else if (a.talk && w.kind === "questions") out = chatAbout();
    else if (w.kind === "questions") {
      const checked=ask.question&&legacyQuestionAnswer(ask.question,a);
      const got=checked&&legacyAnswerText(ask.question,checked);
      if(!got)throw new Error(w.questions.length>1?"Answer every question first.":"Pick a valid answer first.");
      const map=Object.fromEntries(ask.question.rows.map((q:any,i:number)=>[q.text,got[i]]));
      out=answers(ask.req,map,annotationsOf(w,map,a.note));
    } else if (a.choice === 0) {
      // never allowed unseen: a request too long for the card is answered where it shows whole, the terminal
      if (w.cut) throw new Error("Too long to show here in full: answer it in the terminal.");
      out = allow();
    }
    else out = deny(a.note?.trim() || (w.kind === "plan" ? "The person didn't approve this plan yet. Ask them what to change." : undefined));
    // As the window's answerAsk(): first how it went (end/<id>, for every other copy of the card), then the answer.
    const how = howAnswered(ask, out, "on the web");
    if (ask.machine) {
      const epoch=this.hub?.connectionEpoch;
      if(ask.questionRevision&&(!ask.source||ask.source!==await this.ownerOf(ask.machine)||epoch!==this.hub?.connectionEpoch||
        !this.open.get(id)||!sameAsk(this.open.get(id)!,ask)||this.open.get(id)!.stale))
        throw new Error("The original question owner changed. Refresh the card.");
      const r = await this.hub?.call<{ code: number }>("machine.exec", { on: ask.machine, argv: ["sh", "-c", ANSWER, "sh", ask.local!, how ?? "", JSON.stringify(ask.req),ask.fileReceipt?JSON.stringify(ask.fileReceipt):""], input: Buffer.from(out).toString("base64"), timeout: 10 }, 15_000).catch(() => null);
      if (r?.code === 3) throw new Error("That request may have changed or been answered already. Refresh before deciding.");
      if (r?.code !== 0) throw new Error(`Delivery to ${ask.machine} was not confirmed.`);
      if(ask.questionRevision&&(epoch!==this.hub?.connectionEpoch||ask.source!==await this.ownerOf(ask.machine)))
        throw new Error("Question delivery could not be confirmed on the original owner. Refresh before trying again.");
      const current = this.open.get(id);
      if (current && sameAsk(current,ask)) {
        this.open.delete(id); this.ended(ask, how || (a.terminal ? "Handed back to the terminal · final result not reported" : undefined));
        for (const fn of this.listeners) fn();
      }
      return;
    }
    let fresh; try { fresh = JSON.parse(readFileSync(join(dir(), "req", `${id}.json`), "utf8")); } catch {}
    const path=join(dir(),"req",`${id}.json`);
    const receiptCurrent=()=>!ask.fileReceipt||JSON.stringify(fileReceipt(path))===JSON.stringify(ask.fileReceipt);
    if (!fresh || requestHash(fresh) !== requestHash(ask.req) || !receiptCurrent()) throw new Error("That request changed or closed. Refresh it before deciding.");
    const file = writable(join(dir(), "ans", `${id}.json`));
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try { writeFileSync(tmp, out,{mode:0o600}); if(!receiptCurrent())throw new Error("That question changed. Refresh before answering."); linkSync(tmp, file); }
    finally { if (existsSync(tmp)) unlinkSync(tmp); }
    if (how) writeFileSync(writable(join(dir(), "end", id)), `${how}\n`);
    this.open.delete(id);
    this.ended(ask,how || (a.terminal ? "Handed back to the terminal · final result not reported" : undefined));
    for (const fn of this.listeners) fn();
  }
}
