// A page's send, once (SHEP-93): a phone that lost the answer asks again with the same id, and gets the same answer.
// What went in is kept on disk an hour (a service restart between the send and the page asking again must not send it
// twice); one that stayed in Claude Code's box is remembered so sending it again only presses its Enter; one held for
// the agent's turn that then couldn't go is told to the page (Chat.failed), never dropped quietly.
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./paths.ts";

const KEEP = 60 * 60_000;
const FILE = () => join(process.env.SHEPHERDR_DATA || DATA, "sent.json");

type Done = { at: number; result: unknown };
let done: Map<string, Done> | null = null;

function load(): Map<string, Done> {
  if (done) return done;
  done = new Map();
  try {
    if (existsSync(FILE())) for (const [k, v] of Object.entries(JSON.parse(readFileSync(FILE(), "utf8")) as Record<string, Done>)) if (Date.now() - v.at < KEEP) done.set(k, v);
  } catch {}
  return done;
}

function save(strict = false) {
  try {
    const tmp = `${FILE()}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries([...load()].filter(([, v]) => !(v.result as { waiting?: boolean })?.waiting))), { mode: 0o600 });
    renameSync(tmp, FILE());
  } catch (e) { if (strict) throw e; }
}

/** sends on their way now, by the page's id */
const going = new Map<string, Promise<unknown>>();
/** ids whose message stayed in Claude Code's box: sent again, it gets Enter (core/send.js sendTyped again) */
const stuck = new Set<string>();

/** go() once per cid: asked again while on its way, the same answer; once it went in, its answer again (kept across
 *  a restart); one that failed may go again. go(again): its last try stayed in the box */
export function once(cid: string, go: (again: boolean) => Promise<unknown>): Promise<unknown> {
  const d = load();
  for (const [k, v] of d) if (Date.now() - v.at > KEEP) d.delete(k);
  const was = d.get(cid);
  if (was) return Promise.resolve(was.result);
  const on = going.get(cid);
  if (on) return on;
  const p = go(stuck.has(cid));
  going.set(cid, p);
  p.then(
    (result) => {
      going.delete(cid);
      stuck.delete(cid);
      d.set(cid, { at: Date.now(), result });
      // one held for the agent's turn is held in memory only: after a restart it is gone, so its Retry must go again
      if (!(result as { waiting?: boolean })?.waiting) save();
    },
    (e) => {
      going.delete(cid);
      if ((e as { stuck?: boolean })?.stuck) stuck.add(cid);
    },
  );
  return p;
}

// A linked Feature send is scoped to its immutable route and page request.
// Unlike ordinary Chat retry, an attempted conditional send with no receipt
// is not evidence that input did not arrive. Persist a small claim (no text)
// immediately before input, and never expire it into permission to replay.
// This is a service-process fence, not a core compare-and-send operation.
const uncertainFeature = () => new Error("This Feature message may already have arrived. Inspect its exact conversation before composing a new message.");
const FEATURE_FILE = () => join(process.env.SHEPHERDR_DATA || DATA, "feature-sent.json");
type FeatureReceipt = { at: number; result: unknown; uncertain?: true };
const featureGoing = new Map<string, Promise<unknown>>();
// Do not let the ordinary short-lived, best-effort send cache age out or
// overwrite this ledger. Missing is new; unreadable/invalid is a refusal.
function featureReceipts(): Record<string, FeatureReceipt> {
  let data: unknown;
  try { data=JSON.parse(readFileSync(FEATURE_FILE(),"utf8")); }
  catch(e:any) { if(e?.code==="ENOENT")return {}; throw new Error("Cannot read the Feature delivery ledger."); }
  if(!data || typeof data!=="object" || Array.isArray(data) || !Object.values(data).every(v=>
    v && typeof v==="object" && Number.isFinite(v.at) && (v.uncertain===true ? v.result===null : v.result?.ok===true)))
    throw new Error("Cannot verify the Feature delivery ledger.");
  return data as Record<string,FeatureReceipt>;
}
function saveFeatureReceipt(cid:string, receipt:FeatureReceipt) {
  const data=featureReceipts(), file=FEATURE_FILE(), tmp=file+".tmp";
  data[cid]=receipt;
  writeFileSync(tmp,JSON.stringify(data),{mode:0o600});
  renameSync(tmp,file);
}
export function onceFeature(cid: string, go: (claim: () => void) => Promise<unknown>): Promise<unknown> {
  const on=featureGoing.get(cid);
  if(on)return on;
  const receipts=featureReceipts(), was=Object.hasOwn(receipts,cid)?receipts[cid]:null;
  if(was)return was.uncertain?Promise.reject(uncertainFeature()):Promise.resolve(was.result);
  let claimed=false;
  const claim=()=>{
    if(claimed || Object.hasOwn(featureReceipts(),cid))throw uncertainFeature();
    saveFeatureReceipt(cid,{at:Date.now(),result:null,uncertain:true});
    claimed=true;
  };
  const p=Promise.resolve().then(async()=>{
    try {
      const result=await go(claim);
      if(!claimed)throw new Error("No Feature delivery was dispatched.");
      saveFeatureReceipt(cid,{at:Date.now(),result});
      return result;
    } catch(e) {
      if(claimed)throw uncertainFeature();
      throw e;
    } finally { featureGoing.delete(cid); }
  });
  featureGoing.set(cid,p);
  return p;
}

/** held messages that couldn't go once the agent was free, by agent address: the page shows them failed with Retry */
const heldFailed = new Map<string, { cid: string; error: string; at: number }[]>();
export function noteFailed(addr: string, cid: string, error: string, stayed = false) {
  // it stayed in Claude Code's box: its Retry presses Enter only
  if (stayed) stuck.add(cid);
  // its Retry goes again (its answer was "held", not "in")
  if (load().delete(cid)) save();
  const list = (heldFailed.get(addr) ?? []).filter((f) => f.cid !== cid && Date.now() - f.at < KEEP);
  heldFailed.set(addr, [...list, { cid, error, at: Date.now() }]);
}
export function failedOf(addr: string | null | undefined): { cid: string; error: string }[] {
  return (heldFailed.get(addr ?? "") ?? []).filter((f) => Date.now() - f.at < KEEP).map(({ cid, error }) => ({ cid, error }));
}

/** A genuinely unsent held message was taken back. Keep its id spent so a
 * delayed HTTP retry (even after restart) cannot deliver the withdrawn text.
 * Record this before removing it from the queue, or do not claim withdrawal. */
export function noteWithdrawn(addr: string, cid: string) {
  const d = load(), was = d.get(cid);
  d.set(cid, { at: Date.now(), result: { ok: true, withdrawn: true, addr } });
  try { save(true); }
  catch (e) {
    if (was) d.set(cid, was); else d.delete(cid);
    throw e;
  }
}

export function wasWithdrawn(addr: string, cid: string) {
  const entry = load().get(cid);
  const r = entry?.result as { withdrawn?: boolean; addr?: string } | undefined;
  return !!entry && Date.now() - entry.at < KEEP && r?.withdrawn === true && r.addr === addr;
}

/** tests: a restart (what is on disk is read again) */
export function forgetAll() {
  done = null;
  going.clear();
  stuck.clear();
  heldFailed.clear();
  featureGoing.clear();
}
