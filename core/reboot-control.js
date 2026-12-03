// Shared stage-3 protocol for the later native/web controls. No UI, generic
// shell command, route fallback, auto-retry, or automatic yellow escalation.
import { remoteConnection } from './remote-session.js';

export const REBOOT_CONTROL_VERSION = 1;
export const STOP_NOW = 'best-effort-terminal-stop';
export const CHECKPOINT = 'manual-checkpoint';
export const STOP_RISK = 'abrupt-work-loss-and-non-atomic-terminal-stop';
export const STOP_WARNING = 'Stop now can abruptly lose unsaved work and affect the terminal foreground job. A replacement can race the final check; this is not an atomic exact-agent stop.';
const BOOT = 'exec "$HOME/.local/bin/herdr-task" reboot-control "$1"';
const canonical = value => JSON.stringify(value, (_, v) => v && typeof v==='object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
const same = (a,b) => canonical(a)===canonical(b);
const bare = v => typeof v==='string'&&/^[a-zA-Z0-9_.-]{1,128}$/.test(v)&&!['.','..'].includes(v);
const operationId = v => typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
const targetId = v => typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const require = (ok, message) => { if(!ok)throw new Error(message); };

// Input is the already selected direct owner scope, not a discovery API.
// Dedup aliases by verified owner/session, freeze the selected route and
// retain offline owners as unknown. Alias reassignment never picks a successor.
export function freezeOwners(entries) {
  require(Array.isArray(entries)&&entries.length>0&&entries.length<=1000,'Select a bounded owner scope.');
  const owners=new Map();
  for(const e of entries){
    require(bare(e?.owner)&&(!e.machine||bare(e.machine))&&e.temporary!==true&&typeof e.reachable==='boolean', 'An owner in the scope is not verified.');
    const item={owner:e.owner,machine:e.machine??null,session:e.session??null,reachable:e.reachable,aliases:[e.machine??null]};
    const prior=owners.get(e.owner);
    if(prior){
      require((prior.session??'default')===(item.session??'default'),'The same core ID has inconsistent owner sessions.');
      if(!prior.aliases.includes(item.machine))prior.aliases.push(item.machine);
      // Prefer the local or first verified reachable route at freeze time.
      if((!prior.reachable&&item.reachable)||(item.machine===null&&item.reachable)){
        prior.machine=item.machine;prior.session=item.session;prior.reachable=item.reachable;
      }
    }else owners.set(e.owner,item);
  }
  // A single route cannot identify two distinct owners in a scope.
  const routes=[...owners.values()].flatMap(o=>o.aliases);
  require(new Set(routes).size===routes.length,'An owner route identifies more than one selected core.');
  return [...owners.values()].sort((a,b)=>a.owner.localeCompare(b.owner));
}

function frozenReply(owner, operation, mode, reply) {
  const p=reply?.plan, rows=p?.targets;
  const ids=Array.isArray(rows)?rows.map(t=>t.identity):null;
  require(reply?.version===1&&reply.owner===owner.owner&&p?.owner?.core===owner.owner&&p.operation===operation&&bare(p.plan)&&p.mode===mode&&
    reply.hold?.operation===operation&&!reply.hold.cancelled&&!reply.claim&&p.epoch===reply.epoch&&
    ids&&ids.every(targetId)&&new Set(ids).size===ids.length&&rows.every(t=>bare(t.info?.address)&&t.state==='requested')&&
    new Set(rows.map(t=>t.info.address)).size===ids.length&&
    ['assistant','feature','worker'].every(r=>Number.isInteger(p.counts?.[r])&&p.counts[r]>=0)&&
    p.counts.assistant+p.counts.feature+p.counts.worker===ids.length&&
    (mode!==STOP_NOW||p.capability?.available===true&&p.capability.atomic===false), 'The owner did not freeze the exact managed identities.');
  return {plan:p.plan, owner:structuredClone(p.owner), epoch:p.epoch, targets:ids.sort(), count:ids.length, uncertain:p.counts.uncertain};
}

// Reports are freshly returned owner freeze receipts (or null for an
// unreachable/unsupported owner). No unavailable count is converted to zero.
export function frozenPreparation(operation, mode, scope, reports) {
  require(operationId(operation)&&[STOP_NOW,CHECKPOINT].includes(mode),'Invalid preparation operation.');
  const owners=freezeOwners(scope);
  const frozen=owners.map(o=>({...o, frozen:o.reachable&&reports[o.owner]?frozenReply(o,operation,mode,reports[o.owner]):null}));
  const allTargets=frozen.flatMap(o=>o.frozen?.targets??[]);
  require(new Set(allTargets).size===allTargets.length,'A target identity is duplicated across verified owners.');
  const verifiedCount=allTargets.length;
  // Persist this controller state together with the frozen receipts in a
  // consuming UI. A known route/outcome failure invalidates the confirmation.
  return {operation,mode,owners:frozen,verifiedCount,unknownOwners:frozen.filter(o=>!o.frozen).map(o=>o.owner),invalidated:false};
}

// This is a *preview* for the human to confirm, not permission to act. The
// explicit confirmation must be made from the complete frozen scope/IDs.
export function stopConfirmation(plan) {
  require(plan.mode===STOP_NOW,'Yellow cannot escalate into Stop now.');
  return {operation:plan.operation,scope:plan.owners.map(o=>({owner:o.owner,plan:o.frozen?.plan??null,targets:o.frozen?[...o.frozen.targets]:null})),
    count:plan.verifiedCount,risk:STOP_RISK};
}

export function verifyStopConfirmation(plan, confirmed) {
  require(!plan.invalidated,'The frozen scope changed. Create and confirm a new plan before dispatch.');
  require(same(stopConfirmation(plan),confirmed),'Confirm the frozen machines, full target identity set, count and abrupt/non-atomic stop risk.');
  return confirmed;
}

function matching(plan, o, reply) {
  const p=reply?.plan;
  return !!(o.frozen&&reply.version===1&&reply.owner===o.owner&&p?.plan===o.frozen.plan&&p.operation===plan.operation&&p.mode===plan.mode&&
    same(p.owner,o.frozen.owner)&&p.epoch===o.frozen.epoch&&reply.epoch===o.frozen.epoch&&Array.isArray(p.targets)&&same(p.targets.map(t=>t.identity).sort(),o.frozen.targets));
}

// A disconnected/unavailable owner is always unknown; a journal-only status
// (or an ack, or a cached list with zero entries) cannot establish readiness.
export function preparationState(plan, reports) {
  const owners=plan.owners.map(o=>{
    const reply=reports[o.owner];
    if(!reply||!matching(plan,o,reply))return {owner:o.owner,machine:o.machine,count:null,frozenCount:o.frozen?.count??null,state:'unknown',targets:null,ready:false};
    const p=reply.plan, observation=reply.observation;
    const ready=reply.ready===true&&reply.hold?.operation===plan.operation&&!reply.hold.cancelled&&!reply.claim&&!p.drift&&
      same(observation?.owner,o.frozen.owner)&&observation?.complete===true&&
      ['assistant','feature','worker','uncertain'].every(k=>observation.counts?.[k]===0)&&p.targets.every(t=>t.state==='verified-stopped');
    return {owner:o.owner,machine:o.machine,count:o.frozen.count,state:ready?'verified-stopped':p.drift?'changed':reply.claim?'reconciling':'held',targets:p.targets,ready};
  });
  return {operation:plan.operation,verifiedCount:plan.verifiedCount,owners,ready:!plan.invalidated&&owners.every(o=>o.ready)};
}

// Existing verified owner route, installed helper only. Each call fences the
// link before AND after; a lost response is uncertain and is never retried.
export async function rebootControlCall(io, owner, fields) {
  const check=async()=>{
    if(!owner.machine)return;
    const expected={machine:owner.machine,id:owner.owner,session:owner.session??null};
    require(same(await remoteConnection(io.hc,`${owner.machine}/t0`),expected),'The frozen owner route changed. Reconfirm the machine scope.');
  };
  await check();
  const r=await io.invoke(['sh','-c',BOOT,'reboot-control',JSON.stringify({...fields,version:1,owner:owner.owner})],owner.machine);
  await check();
  let reply;try{reply=JSON.parse(r.stdout);}catch{}
  require(r.code===0&&reply?.version===1&&reply.owner===owner.owner&&!reply.error,'The owner preparation response is unavailable. Observe, never retry an uncertain action.');
  return reply;
}

// The caller must supply the person's explicit confirmation. Confirm every
// reachable owner before any dispatch. No action for unknown owners.
export async function confirmStopScope(io, plan, confirmed) {
  verifyStopConfirmation(plan,confirmed);
  const replies={};
  try {
    for(const o of plan.owners){
      if(!o.frozen)continue;
      const r=await rebootControlCall(io,o,{op:'confirm',operation:plan.operation,plan:o.frozen.plan,confirmation:confirmed});
      require(matching(plan,o,r)&&same(r.plan.confirmation,confirmed)&&r.hold?.operation===plan.operation&&!r.hold.cancelled&&!r.plan.drift&&!r.claim,'The owner confirmation changed. Do not dispatch.');
      replies[o.owner]=r;
    }
    return replies;
  }catch(e){plan.invalidated=true;throw e;}
}

// One deliberate step; no automatic loop or retry. A previously reachable
// owner becoming unavailable or reporting drift blocks all later steps. The
// owner helper also performs its fresh full local check immediately before
// the one supported stop invocation. Cross-owner reads cannot be atomic.
export async function stopConfirmedTarget(io, plan, confirmed, ownerId, identity) {
  verifyStopConfirmation(plan,confirmed);
  const selected=plan.owners.find(o=>o.owner===ownerId);
  require(selected?.frozen?.targets.includes(identity),'This target is outside the frozen scope.');
  let selectedReply;
  try {
    for(const o of plan.owners){
      if(!o.frozen)continue;
      const r=await rebootControlCall(io,o,{op:'reconcile',operation:plan.operation,plan:o.frozen.plan});
      require(matching(plan,o,r)&&same(r.plan.confirmation,confirmed)&&r.hold?.operation===plan.operation&&!r.hold.cancelled&&!r.claim&&!r.plan.drift&&
        same(r.observation?.owner,o.frozen.owner)&&r.observation?.counts!==null,'An owner changed or has an unresolved outcome. Reconfirm before further stop dispatch.');
      if(o===selected)selectedReply=r;
    }
    const t=selectedReply?.plan.targets.find(t=>t.identity===identity);
    if(t?.state==='verified-stopped')return selectedReply;
    require(t?.state==='requested'&&t.dispatch==='none','The target is no longer dispatchable. Observe; never replay.');
    const result=await rebootControlCall(io,selected,{op:'stop',operation:plan.operation,plan:selected.frozen.plan,target:identity,confirmation:confirmed});
    if(!matching(plan,selected,result)||result.plan.drift||result.claim)plan.invalidated=true;
    return result;
  }catch(e){plan.invalidated=true;throw e;}
}
