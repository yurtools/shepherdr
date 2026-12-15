// Shared Spaces controller. The caller supplies only the displayed direct
// scope and deliberate UI actions. Owner journals, not client data, authorize
// every effect. Cooperative handoff requests accompany explicit preparation; no retry, upgrade, or linked discovery.
import { admissionCall } from './managed-admission.js';
import { CHECKPOINT, STOP_NOW, STOP_WARNING, freezeOwners, frozenPreparation, stopConfirmation, verifyStopConfirmation, preparationState, rebootControlCall, confirmStopScope, stopConfirmedTarget } from './reboot-control.js';

export { CHECKPOINT, STOP_NOW, STOP_WARNING };
export const EXCLUSIONS = 'Only managed Assistants, Feature Assistants and task Workers. Ordinary tabs and shells, helpers, reviewers, services, cores, the OS, detached/background programs and unlinked machines are not targets. Neither action reboots a computer.';
export const MANUAL_GUIDANCE = 'Preparation asks each supported verified agent to reach a safe stopping point, save progress and handoff context, and start no new work. Delivery, a reported handoff and confirmed process exit are separate. Unsupported or uncertain delivery needs inspection in the conversation; never send into a shell.';
export const RED_GUIDANCE = STOP_WARNING + ' Dependent or ambiguous targets are unavailable. New jobs or children can appear in the remaining race; collateral is possible and detached programs may survive.';
export const LANES = ['scheduler','native','first-send','advice','recovery','news','autopilot'];
const BOOT = 'exec "$HOME/.local/bin/herdr-task" reboot-ui-state "$1"';
const INVENTORY = 'exec "$HOME/.local/bin/herdr-task" reboot-inventory --protocol 1 --owner "$1" --json';
const bare = v => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(v) && !['.','..','__proto__','constructor','prototype'].includes(v);
const must = (condition, words) => { if (!condition) throw Error(words); };
const short = v => String(v ?? '').slice(0,240);
const clone = v => structuredClone(v);
const msg = e => short(e?.message ?? e);
const roles = ['assistant','feature','worker'];
const validCounts = c => c && [...roles,'uncertain','excluded'].every(k => Number.isInteger(c[k]) && c[k]>=0);
const count = c => validCounts(c) ? roles.reduce((n,k)=>n+c[k],0) : null;
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const label = (s) => s.mode===STOP_NOW ? 'Stop now · best effort' : 'Prepare for reboot';
export const modeLabel = label;

async function jsonResult(p) {
  const r = await p;
  let v; try { v=JSON.parse(r.stdout); } catch {}
  must(r.code===0&&v&&!v.error, typeof v?.error==='string'?short(v.error):'The compatible installed owner helper is unavailable.');
  return v;
}
async function localId(io) {
  const v=await jsonResult(io.hc(['server','status','--json']));
  must(bare(v.core?.id), 'This computer’s owner identity is unavailable.');
  return v.core.id;
}
async function links(io) {
  const v=await jsonResult(io.hc(['machine','ls','--json']));
  must(Array.isArray(v.machines), 'The direct machine links are unavailable.');
  return v.machines.filter(m=>!m.temporary);
}

// The selected display keys are not authority. Current trusted direct links
// supply identity and session; stale space-only rows stay unknown/unavailable.
async function scopeOf(io, selected) {
  must(Array.isArray(selected)&&selected.length>0&&selected.length<=32, 'Select up to 32 displayed direct machine routes.');
  const here=await localId(io), list=selected.some(s=>s?.machine!==null)?await links(io):[], missing=[], entries=[];
  const seen=new Set();
  for (const item of selected) {
    must(item && (item.machine===null||bare(item.machine)) && typeof item.name==='string' && item.name.length<=160 && !seen.has(item.machine), 'Invalid or duplicate displayed machine selection.');
    seen.add(item.machine);
    const m=item.machine===null?{id:here,state:'connected',session:null}:list.find(x=>x.name===item.machine);
    if(!m || (item.machine!==null&&list.filter(x=>x.name===item.machine).length!==1) || !bare(m.id) || item.coreId && item.coreId!==m.id) {
      missing.push({machine:item.machine,name:item.name,issue:'Unverified direct owner — unavailable',count:null}); continue;
    }
    entries.push({owner:m.id,machine:item.machine,session:m.session??null, reachable:m.state==='connected'&&[null,'default',undefined].includes(m.session), temporary:false,unavailable:m.state!=='connected'?'Unreachable owner':![null,'default',undefined].includes(m.session)?'Unsupported owner session':null});
  }
  let owners;
  try { owners=entries.length?freezeOwners(entries):[]; }
  catch { return {owners:[],missing:selected.map(s=>({machine:s.machine,name:s.name,issue:'Ambiguous owner routes — unavailable',count:null}))}; }
  return {owners:owners.map(o=>({...o,names:o.aliases.map(a=>selected.find(s=>s.machine===a).name),unavailable:entries.find(e=>e.machine===o.machine)?.unavailable??null})),missing,reachableRoutes:entries.filter(e=>e.reachable).map(e=>e.machine)};
}

async function route(io, o, verifyAliases=true) {
  const aliases=verifyAliases?(o.aliases??[o.machine]):[o.machine];
  if(aliases.includes(null))must(await localId(io)===o.owner,'The local owner changed.');
  if(aliases.some(a=>a!==null)){
    const list=await links(io);
    for(const alias of aliases.filter(a=>a!==null)){
      const matches=list.filter(m=>m.name===alias),m=matches[0];
      // An offline alias can still identify the same reachable owner. A
      // removed/reassigned alias cannot silently remain in a confirmed scope.
      must(matches.length===1&&m.id===o.owner&&(m.session??'default')===(o.session??'default')&&
        (alias!==o.machine||m.state==='connected'&&(m.session??null)===o.session),
        'The frozen direct owner route or alias changed or is unreachable.');
    }
  }
}
function guarded(io, o, before=async()=>{},verifyAliases=true) {
  return {
    // Filter temporary links even for the stage-3 remoteConnection fence.
    hc: async args => args[0]==='machine' ? {code:0,stdout:JSON.stringify({machines:await links(io)})} : io.hc(args),
    invoke: async (argv,machine) => {
      must(machine===o.machine,'Attempted to change the frozen owner route.');
      await route(io,o,verifyAliases); await before(); const r=await io.invoke(argv,machine); await route(io,o,verifyAliases); return r;
    },
  };
}
const ownerFields = (s,o,op,extra={}) => ({operation:s.operation,plan:s.plans[o.owner],op,...extra});
const ctrl = async (io,s,o,op,extra,before) => {
  const r=await rebootControlCall(guarded(io,o,before),o,ownerFields(s,o,op,extra));
  must(r.plan?.plan===s.plans[o.owner]&&r.plan.operation===s.operation&&r.plan.mode===s.mode&&r.plan.owner?.core===o.owner&&Array.isArray(r.plan.targets),'The owner returned a different preparation plan.');
  return r;
};
const adm = (io,o,fields,before,verifyAliases=true) => admissionCall(guarded(io,o,before,verifyAliases).invoke,o.machine,o.owner,fields);

// Keep only redacted, necessary fields in the controller. Private resume
// evidence stays owner-local. Counts never fall back to zero.
function inventory(v,o) {
  must(v.version===1&&v.owner?.core===o.owner&&validCounts(v.counts)&&Array.isArray(v.rows),'Owner inventory counts are unknown.');
  return {counts:v.counts, owner:v.owner, complete:v.complete===true, rows:v.rows.filter(r=>r.state!=='excluded').map(r=>({address:r.address,role:r.role,state:r.state,reasons:r.reasons,space:r.space,task:r.task,feature:r.feature})), capability:v.capability};
}
function summary(r) {
  return {version:r.version,owner:r.owner,epoch:r.epoch,hold:r.hold,claim:r.claim,attempts:Object.values(r.attempts??{}).map(c=>({token:c.token,kind:c.kind,phase:c.phase})),admissionDrained:r.admissionDrained,pendingRestarts:r.pendingRestarts??[],ready:r.ready===true,
    priorUnknown:r.priorUnknown,priorUncertain:r.priorUncertain,observation:r.observation&&{owner:r.observation.owner,complete:r.observation.complete,counts:r.observation.counts},
    plan:{...r.plan,targets:r.plan.targets.map(t=>({identity:t.identity,info:{address:t.info.address,role:t.info.role,space:t.info.space,task:t.info.task,feature:t.info.feature,kind:t.info.kind,session:t.info.session,account:t.info.account},agentStatus:t.agentStatus,state:t.state,dispatch:t.dispatch,checkpoint:t.checkpoint,handoff:t.handoff,resume:t.resume}))}};
}

const newDetail = () => ({admission:null,inventory:null,reply:null,issue:null});
async function inspectOwner(io,o,d,mode) {
  if(!o.reachable) {d.issue=o.unavailable??'Unreachable owner';return;}
  try {
    d.admission=await adm(io,o,{op:'status'});
    const v=await jsonResult(guarded(io,o).invoke(['sh','-c',INVENTORY,'inventory',o.owner],o.machine));
    d.inventory=inventory(v,o);
    // A known incompatible version is not worth holding merely to discover
    // the same refusal. Only the actual owner freeze can prove the reviewed
    // best-effort terminal.kill schema; this hint never enables red.
    d.unsupported=mode===STOP_NOW&&(v.owner.coreVersion!=='0.1.21'||v.owner.protocolGeneration!==1||v.capability?.code!=='no-verified-exact-instance-contract');
    d.issue=d.admission.hold?'Managed starts are already held on this owner.':d.unsupported?'Unsupported core for best-effort terminal stop':null;
  } catch(e) {d.inventory=null;d.issue=msg(e);}
}
function stateView(record) {
  const s=record.value;
  if(!s)return {revision:record.revision,state:null};
  const ready=!!s.plan&&!s.pending&&!s.missing.length&&s.phase==='prepared'&&!s.plan.invalidated &&
    preparationState(s.plan,Object.fromEntries(s.owners.map(o=>[o.owner,s.details[o.owner].fresh?s.details[o.owner].reply:null]))).ready;
  return {revision:record.revision,state:{...s,ready}};
}

async function getStore(io,owner) {
  const result=await jsonResult(io.invoke(['sh','-c',BOOT,'controller',JSON.stringify({version:1,owner,op:'get'})],null));
  must(result.version===1&&result.owner===owner&&Number.isSafeInteger(result.revision)&&'value' in result,'Local preparation controller unavailable.');
  return result;
}
async function putStore(io,record,value) {
  const payload=JSON.stringify({version:1,owner:record.owner,op:'put',revision:record.revision,value});
  // Bound the entire argv below Linux's per-argument ceiling. No truncation
  // of identity sets or silent loss of an unavailable owner.
  must(payload.length<48000,'The selected preparation is too large. Use a smaller machine scope.');
  const result=await jsonResult(io.invoke(['sh','-c',BOOT,'controller',payload],null));
  must(result.version===1&&result.owner===record.owner&&result.revision===record.revision+1,'Local preparation controller receipt unavailable. Reopen and inspect.');
  return result;
}
const drained = d => d.admission?.admissionDrained===true;
const canFreeze = (d,s) => s.mode===CHECKPOINT||drained(d);
const activeHold = (d,s) => d.admission?.hold?.operation===s.operation;
const recovered = (d,s) => d.admission?.startupRecovery?.operation===s.operation;
const scopedAttemptDetails = a => {const rows=Object.values(a?.attempts??{});return rows.length?'Target attempts: '+rows.slice(0,8).map(c=>c.kind+' / '+c.phase+' ('+String(c.token).slice(0,12)+')').join('; ')+(rows.length>8?' · '+(rows.length-8)+' more':'')+'. These records affect their exact targets only. Inspect owner admission status for the complete receipt.':null;};
const startupClaim = (d,s) => d.admission?.claim?.startupInvalidated===s.operation;
const released = (d,s) => !d.admission?.hold && d.admission?.last?.operation===s.operation;
const frozen = (s,o) => s.plan?.owners.find(x=>x.owner===o.owner)?.frozen;
const invalidate = s => { if(s.plan)s.plan.invalidated=true; s.confirmation=null; };
function resetFresh(s) {for(const d of Object.values(s.details))d.fresh=false;}
function refreshPhase(s) {
  if(s.phase==='preview')return;
  const held=s.owners.filter(o=>activeHold(s.details[o.owner],s));
  if(held.length && held.every(o=>s.details[o.owner].admission.hold.cancelled)) s.phase='cancelled';
  else if(s.owners.filter(o=>s.details[o.owner].holdAttempted).every(o=>released(s.details[o.owner],s))) s.phase='released';
}
function scopedIo(io,s,before) {
  return {hc:async args=>args[0]==='machine'?{code:0,stdout:JSON.stringify({machines:await links(io)})}:io.hc(args),
    invoke:async(argv,machine)=>{
      const o=s.owners.find(x=>x.machine===machine);
      must(o,'Unknown frozen route.');return guarded(io,o,before).invoke(argv,machine);
    }};
}

async function refresh(io,s,before, journalOnly=false) {
  for(const o of s.owners){
    const d=s.details[o.owner];d.fresh=false;
    if(!o.reachable)continue;
    let admissionObserved=false;
    try{
      d.admission=await adm(io,o,{op:'status'},undefined,false);admissionObserved=true;
      d.issue=d.unsupported?'Unsupported core for best-effort terminal stop':null;
      if(activeHold(d,s)||released(d,s))d.holdUncertain=false;
      if(d.holdUncertain&&!activeHold(d,s)&&!released(d,s))d.issue='Hold outcome unknown. Inspect again before choosing another scope.';
      if(s.plans[o.owner]&&d.holdAttempted){
        const r=await ctrl(io,s,o,journalOnly||!activeHold(d,s)?'status':'reconcile',{},before);
        d.reply=summary(r);d.fresh=!journalOnly&&!!r.observation;
        if(r.plan.drift||!activeHold(d,s)||r.hold?.cancelled||s.confirmation&&!equal(s.confirmation,r.plan.confirmation))invalidate(s);
        if(!frozen(s,o)&&s.plan)invalidate(s);
      }
      else if(s.phase==='preview')await inspectOwner(io,o,d,s.mode);
    }catch(e){d.issue=msg(e);if(!admissionObserved)d.admission=null;d.fresh=false;if(frozen(s,o))invalidate(s);}
  }
  refreshPhase(s);
}

// A cleanup preview is a fresh admission observation, independent of the
// frozen stop plan. It neither creates a hold nor adopts another controller's
// confirmation or target set. Old helpers lack the additive cleanup capability.
function cleanupFact(a) {
  const c=a?.cleanup;
  must(c&&Number.isSafeInteger(a.revision)&&a.revision>=0&&typeof c.held==='boolean'&&typeof c.cancelled==='boolean'&&
    Array.isArray(c.lanes)&&equal(c.lanes,LANES.filter(lane=>c.lanes.includes(lane)))&&equal(c.lanes,a.automaticPending)&&
    c.held===!!a.hold&&c.cancelled===!!a.hold?.cancelled&&(c.blocked===null||typeof c.blocked==='string'),
    'Compatible reboot cleanup status is unavailable.');
  const pending=c.held||c.lanes.length>0;
  must(!pending&&c.operation===null||pending&&typeof c.operation==='string'&&c.operation===(a.hold??a.last)?.operation,
    'The exact reboot hold or release receipt is unavailable.');
  return pending?{operation:c.operation,revision:a.revision,held:c.held,cancelled:c.cancelled,lanes:c.lanes}:null;
}
const controllerBlock = s => s?.pending?'An earlier controller action is in flight or unknown. Open managed agent controls to inspect it.':
  s?.previousPending?'A previous controller receipt is unknown. Inspect it in managed agent controls.':
  s?.error?'An earlier controller action was refused or its outcome is unknown. Refresh managed agent controls before cleanup.':
  s?.owners?.some(o=>s.details[o.owner]?.holdUncertain)?'An earlier hold receipt is unknown. Inspect it in managed agent controls.':null;
async function cleanupObservation(io, owner, scope) {
  const record=await getStore(io,owner);
  const {owners,missing,reachableRoutes=[]}=await scopeOf(io,scope);
  const reports=new Map(), blocked=controllerBlock(record.value);
  const rows=await Promise.all(owners.map(async o=>{
    const row={owner:o.owner,name:namesOf(o),machine:o.machine,aliases:o.aliases,reachableAliases:o.aliases.filter(a=>reachableRoutes.includes(a)),session:o.session};
    if(!o.reachable)return {...row,state:'unknown',candidate:null,reason:o.unavailable??'Unreachable owner'};
    try {
      const a=await adm(io,o,{op:'status'}), candidate=cleanupFact(a);
      reports.set(o.owner,a);
      return {...row,state:candidate?'pending':blocked||a.cleanup.blocked?'unknown':'clean',candidate,reason:blocked??a.cleanup.blocked};
    } catch(e){return {...row,state:'unknown',candidate:null,reason:msg(e)};}
  }));
  for(const m of missing)rows.push({owner:null,name:m.name,machine:m.machine,aliases:[m.machine],reachableAliases:[],session:null,state:'unknown',candidate:null,reason:m.issue});
  return {record,owners,missing,reports,view:{revision:record.revision,rows}};
}
export function cleanupHeading(view, scope) {
  if(!view)return {enabled:false,kind:'loading',label:'Checking reboot holds'};
  const rows=scope.length===1?view.rows.filter(r=>r.aliases.includes(scope[0].machine)).map(r=>
    r.reachableAliases.includes(scope[0].machine)&&(!scope[0].coreId||scope[0].coreId===r.owner)?r:{...r,state:'unknown',candidate:null}):view.rows;
  const pending=rows.some(r=>r.state==='pending'), unknown=!rows.length||rows.some(r=>r.state==='unknown');
  return {enabled:pending,kind:pending?(unknown?'mixed':'pending'):unknown?'unknown':'clean',
    label:pending?(unknown?'Reboot cleanup available; some owners unknown':'Reboot cleanup available'):unknown?'Reboot hold status unknown':'No reboot hold or disarms'};
}
export function cleanupScreen(view) {
  if(!view)return {lines:[],confirm:false};
  const pending=view.rows.filter(r=>r.candidate);
  const confirm=pending.length>0&&!pending.some(r=>r.reason);
  return {confirm,lines:view.rows.map(r=>{
    const c=r.candidate;
    return r.name+(r.owner?' ('+r.owner+')':'')+': '+(c?
      (c.held?(c.cancelled?'Cancelled hold ':'Hold '):'Released preparation ')+c.operation+' · '+(c.lanes.length?'Restore '+c.lanes.join(', '):'No disarmed lanes')+(r.reason?' · Blocked: '+r.reason:''):
      r.state==='clean'?'No hold or disarms':'Unknown — not included. '+(r.reason??'Unavailable'));
  })};
}
const cleanupReceipt = c => ({operation:c.operation,revision:c.revision,held:c.held,lanes:c.lanes});
const hasCleanupReceipt = (a,c) => {
  const r=a?.last?.cleanup;
  return r&&a.last.operation===c.operation&&Number.isSafeInteger(a.revision)&&a.revision>c.revision&&r.operation===c.operation&&r.revision===c.revision&&r.held===c.held&&equal(r.lanes,c.lanes);
};
function mergeCleanup(s,o,a) {
  const d=s.details[o.owner];
  if(!d)return; // a different recorded scope, never adopt this owner
  d.admission=a;d.fresh=false;d.holdUncertain=false;d.issue=null;
  invalidate(s);refreshPhase(s);
}
async function inspectCleanup(io,record) {
  const s=clone(record.value), p=s.pending;
  try{
    const a=await adm(io,p.route,{op:'status'});
    must(hasCleanupReceipt(a,p.candidate),'No exact cleanup receipt is verified. Inspect the owner journal; never replay the action.');
    mergeCleanup(s,p.route,a);s.pending=null;s.error=null;
    return stateView(await putStore(io,record,p.temporary?null:s));
  }catch(e){s.error=msg(e);return stateView({...record,value:s});}
}
async function runCleanup(io,owner,request) {
  const obs=await cleanupObservation(io,owner,request.scope);
  const {view}=obs;
  must(equal(request.confirmation,view),'The selected owners, holds or disarms changed. Refresh and confirm again.');
  must(cleanupScreen(view).confirm,'Cleanup is blocked. Inspect the exact owner or controller receipt in managed agent controls.');
  let record=obs.record, s=record.value;
  const temporary=!s;
  if(temporary){
    // A durable pending record also covers a hold with no local controller.
    // This is an inspection-only preview, not an adopted frozen plan.
    s={version:1,operation:'cleanup-'+record.nonce,mode:CHECKPOINT,owners:obs.owners,missing:obs.missing,
      details:Object.fromEntries(obs.owners.map(o=>[o.owner,{...newDetail(),admission:obs.reports.get(o.owner)??null}])),
      plans:{},plan:null,confirmation:null,phase:'preview',pending:null};
  }else s=clone(s);
  let error=null;
  for(const row of view.rows.filter(r=>r.candidate)){
    const o=obs.owners.find(o=>o.owner===row.owner), c=row.candidate;
    // Persist one exact owner request before dispatch. No later owner is
    // touched after refusal, supersession or uncertain transport.
    resetFresh(s);invalidate(s);
    s.pending={op:'cleanup',route:o,candidate:c,temporary};
    record=await putStore(io,record,s);
    const before=async()=>must((await getStore(io,owner)).revision===record.revision,'Another view superseded cleanup. Inspect its outcome.');
    let invoked=false;
    try{
      const a=await adm({...io,invoke:(argv,machine)=>{invoked=true;return io.invoke(argv,machine);}},o,{op:'cleanup',...cleanupReceipt(c)},before);
      if(typeof a.cleanupRefused==='string'&&a.cleanupRefused)error=short(a.cleanupRefused);
      else{
        must(hasCleanupReceipt(a,c),'The exact owner cleanup receipt is unavailable. Inspect it; never replay.');
        mergeCleanup(s,o,a);
      }
    }catch(e){
      // Never discard a pending receipt merely because the response failed.
      if(invoked)throw Error(msg(e)+' · Cleanup outcome unknown. Open managed agent controls to inspect; never replay.');
      // A verified pre-invocation route/CAS refusal did not reach the owner.
      error=msg(e);
    }
    s.pending=null;s.error=error;
    try{record=await putStore(io,record,temporary?null:s);}
    catch(e){throw Error(msg(e)+' · Controller cleanup receipt unavailable. Open managed agent controls to inspect.');}
    if(error)break;
  }
  return {...(await cleanupObservation(io,owner,request.scope)).view,error};
}

// Each explicit effect reserves the controller revision DURABLY before any
// owner call. A crashed controller is never replayed. Cancel can supersede
// an in-flight step; owner-side cancellation cannot undo admitted effects.
// The stale controller cannot proceed to later owners after supersession.
export async function rebootUiAction(io,request) {
  must(request && typeof request.op==='string','Invalid preparation action.');
  const owner=await localId(io);
  if(request.op==='cleanup-status')return (await cleanupObservation(io,owner,request.scope)).view;
  if(request.op==='cleanup')return runCleanup(io,owner,request);
  let record=await getStore(io,owner), s=record.value;
  if(request.op==='open'){
    // Cached readiness is never current evidence, including reopening a
    // dialog from another machine header. Refresh explicitly to verify.
    if(s){s=clone(s);resetFresh(s);return stateView({...record,value:s});}
    return stateView(record);
  }
  if(request.op==='preview'){
    must(!s,'An existing preparation is recorded. Open it before selecting another scope.');
    must(request.revision===record.revision&&[CHECKPOINT,STOP_NOW].includes(request.mode),'The preview changed. Reopen before selecting a scope.');
    const {owners,missing}=await scopeOf(io,request.scope);
    const details=Object.fromEntries(owners.map(o=>[o.owner,newDetail()]));
    s={version:1,operation:'prep-'+record.nonce,mode:request.mode,owners,missing,details,plans:{},plan:null,confirmation:null,phase:'preview',pending:null};
    await Promise.all(owners.map(o=>inspectOwner(io,o,details[o.owner],s.mode)));
    must(sumTargets(s)<=128,'Too many managed targets for one preview. Choose a smaller scope.');
    return stateView(await putStore(io,record,s));
  }
  must(s && request.revision===record.revision,'The preparation changed. Reopen before acting.');
  const op=request.op;
  if(s.pending?.op==='cleanup'){
    must(op==='refresh','Inspect the exact cleanup receipt before any other preparation action.');
    return inspectCleanup(io,record);
  }
  if(op==='discard'){
    must(!s.pending&&['preview','released'].includes(s.phase),'Cancel the preparation before closing.');
    return stateView(await putStore(io,record,null));
  }
  must(['hold','freeze','refresh','confirm','stop','checkpoint','request-handoff','cancel','release','resume','resume-reconcile','abandon','resume-abandon','cancel-existing','release-existing'].includes(op),'Unknown preparation action.');
  // Reopen a lost/in-flight receipt as unknown. Only cancel or read-only
  // inspection may supersede it; there is no automatic action replay.
  if(s.pending&&op==='refresh'){
    s=clone(s);resetFresh(s);invalidate(s);
    await refresh(io,s,async()=>{},true);
    return stateView({...record,value:s});
  }
  must(!s.pending||op==='cancel','An earlier action has an unknown outcome. Inspect it and cancel before further actions.');
  const selected=s.owners.find(o=>o.owner===request.owner);
  const d=selected&&s.details[selected.owner];
  const t=d?.reply?.plan.targets.find(t=>t.identity===request.target);
  if(['cancel-existing','release-existing'].includes(op)){
    must(s.phase==='preview'&&selected&&d.admission?.hold?.operation===request.operation&&request.operation!==s.operation,'The existing owner hold changed. Refresh before acting.');
  }
  if(op==='hold')must(s.phase==='preview'&&s.owners.some(o=>canHold(s.details[o.owner])),'No verified owner is available to hold.');
  if(op==='freeze')must(['holding','prepared'].includes(s.phase)&&s.owners.some(o=>activeHold(s.details[o.owner],s)&&canFreeze(s.details[o.owner],s)&&!s.details[o.owner].admission.hold.cancelled),'Pause new starts on at least one verified owner first; force-stop also requires launches to settle.');
  if(op==='confirm'){
    must(s.phase==='prepared'&&s.plan&&s.plan.owners.some(o=>o.frozen)&&s.mode===STOP_NOW&&!s.missing.length&&!s.confirmation,'No confirmable red scope.');
    verifyStopConfirmation(s.plan,request.confirmation);
  }
  if(op==='stop'){
    must(s.phase==='prepared'&&s.plan&&s.confirmation&&selected&&t&&t.state==='requested'&&t.dispatch==='none','This exact target is not available to stop.');
    verifyStopConfirmation(s.plan,request.confirmation);
    must(equal(request.confirmation,s.confirmation),'Confirm the exact frozen stop scope first.');
  }
  if(op==='request-handoff')must(s.mode===CHECKPOINT&&s.phase==='prepared'&&s.plan&&!s.plan.invalidated&&t&&activeHold(d,s)&&d.reply?.plan.handoffCapability?.available===true&&(!t.handoff||t.handoff.state==='not-dispatched'),'No verified handoff target is available.');
  if(op==='checkpoint')must(s.mode===CHECKPOINT&&s.phase==='prepared'&&s.plan&&!s.plan.invalidated&&t&&activeHold(d,s)&&['checkpointing','acknowledged','exiting'].includes(request.stage),'No verified manual checkpoint target.');
  if(['release','resume','resume-reconcile','abandon','resume-abandon'].includes(op))must(selected&&d&&d.holdAttempted,'Select an owner in this preparation.');
  if(op==='release')must(activeHold(d,s),'The exact owner hold is not active.');
  if(op==='resume')must(released(d,s)&&t?.state==='verified-stopped'&&t.resume==='pending','Only a verified stopped session can be deliberately resumed.');
  if(op==='resume-reconcile'||op==='resume-abandon')must(t&&typeof t.resume==='object'&&['dispatching','unknown'].includes(t.resume.state),'No unresolved resume to inspect.');
  if(op==='abandon')must(t&&(released(d,s)||d.admission?.hold?.cancelled||recovered(d,s))&&d.admission.claim?.kind==='reboot-stop'&&d.admission.claim.token===t.identity&&d.admission.claim.phase==='uncertain'&&request.inspected===true,'Cancel or verify startup retirement, then inspect the exact unresolved stop.');
  if(op==='resume-abandon')must(request.inspected===true,'Inspect the exact unresolved resume first.');
  if(op==='cancel')must(s.phase!=='preview'&&s.phase!=='released'||s.pending,'There is no preparation to cancel.');
  // Preallocate all plan IDs and hold attempts before mutation. A lost freeze
  // receipt remains inspectable using that plan ID, not silently re-created.
  if(op==='hold'){
    s.phase='holding';
    for(const o of s.owners)if(canHold(s.details[o.owner]))s.details[o.owner].holdAttempted=true;
  }
  if(op==='freeze'){
    invalidate(s);s.plan=null;
    for(const o of s.owners)if(activeHold(s.details[o.owner],s)&&canFreeze(s.details[o.owner],s)&&!s.details[o.owner].admission.hold.cancelled)s.plans[o.owner]='plan-'+record.nonce+'-'+s.owners.indexOf(o);
  }
  const supersedingHold=s.pending?.op==='hold';
  if(op==='cancel'){invalidate(s);s.phase='cancelled';}
  resetFresh(s);s.pending={op,owner:request.owner??null,target:request.target??null};
  record=await putStore(io,record,s);
  const before=async()=>must((await getStore(io,owner)).revision===record.revision,'Another view superseded this action. Observe the outcome.');
  let failure=null;
  try{
    if(op==='hold'){
      for(const o of s.owners){const d=s.details[o.owner];if(!d.holdAttempted)continue;
        let received=false;
        try{
          d.admission=await admissionCall(async(argv,machine)=>{const r=await guarded(io,o,before).invoke(argv,machine);received=true;return r;},o.machine,o.owner,{op:'hold',operation:s.operation,revision:d.admission.revision});
          d.issue=null;d.holdUncertain=false;
        }catch(e){d.admission=null;d.issue=msg(e);d.holdUncertain=!received;}
      }
    }else if(op==='freeze'){
      const reports={};
      for(const o of s.owners){const d=s.details[o.owner];d.reply=null;
        if(!s.plans[o.owner]||!activeHold(d,s)||!canFreeze(d,s)||d.admission.hold.cancelled)continue;
        try{const r=await ctrl(io,s,o,'freeze',{mode:s.mode},before);d.reply=summary(r);d.issue=null;reports[o.owner]=r;}
        catch(e){d.issue=(s.mode===STOP_NOW?'Best-effort stop unavailable / freeze refused: ':'Freeze refused: ')+msg(e);}
      }
      s.plan=frozenPreparation(s.operation,s.mode,s.owners.flatMap(o=>o.aliases.map(machine=>({...o,machine,reachable:machine===o.machine&&o.reachable}))),reports);s.phase='prepared';
      must(s.plan.verifiedCount<=128,'Too many frozen targets. Cancel and release; use a smaller scope.');
      if(s.mode===CHECKPOINT){
        // Explicit preparation requests cooperation once per exact target.
        // The owner persists each attempt before delivery; an ambiguous reply
        // is displayed and never resent by refresh or reopening this dialog.
        for(const o of s.owners){const d=s.details[o.owner];
          if(!frozen(s,o)||d.reply?.plan.handoffCapability?.available!==true)continue;
          for(const target of [...d.reply.plan.targets]){
            if(target.handoff&&target.handoff.state!=='not-dispatched')continue;
            try{d.reply=summary(await ctrl(io,s,o,'request-handoff',{target:target.identity},before));}
            catch(e){const t=d.reply.plan.targets.find(t=>t.identity===target.identity);if(t)t.handoff={state:'unknown',reason:msg(e)};}
          }
        }
      }
    }else if(op==='refresh')await refresh(io,s,before);
    else if(op==='confirm'){
      await refresh(io,s,before);
      must(!s.plan.invalidated,'The frozen scope changed. Freeze and confirm again.');
      const reports=await confirmStopScope(scopedIo(io,s,before),s.plan,request.confirmation);
      for(const [id,r] of Object.entries(reports))s.details[id].reply=summary(r);
      s.confirmation=clone(request.confirmation);
    }else if(op==='stop'){
      const r=await stopConfirmedTarget(scopedIo(io,s,before),s.plan,s.confirmation,selected.owner,t.identity);
      d.reply=summary(r);if(s.plan.invalidated)invalidate(s);
      d.admission=await adm(io,selected,{op:'status'},before);
    }else if(op==='cancel'){
      // Read the exact hold independently of a lost receipt. Never create a
      // hold while cancelling, and never act on another operation.
      for(const o of s.owners){const d=s.details[o.owner];if(!d.holdAttempted)continue;
        try{d.admission=await adm(io,o,{op:'status'},before,false);
          if(activeHold(d,s)){d.admission=await adm(io,o,{op:'cancel',operation:s.operation},before,false);d.holdUncertain=false;}
          else if(released(d,s))d.holdUncertain=false;
          else if(supersedingHold)d.holdUncertain=true;
          else if(!d.holdUncertain&&!d.admission.hold)d.holdAttempted=false;
          d.issue=d.holdUncertain?'A hold call may still arrive. Inspect or cancel again.':null;
        }catch(e){d.issue=msg(e);d.admission=null;}
      }
      refreshPhase(s);
    }else if(op==='cancel-existing'||op==='release-existing'){
      const current=await adm(io,selected,{op:'status'},before);
      must(current.hold?.operation===request.operation,'The existing hold changed. Refresh before acting.');
      d.admission=await adm(io,selected,{op:op==='cancel-existing'?'cancel':'release',operation:request.operation},before);
      d.issue=d.admission.hold?'Managed starts are already held on this owner.':d.unsupported?'Unsupported core for best-effort terminal stop':null;
    }else if(op==='release'){
      d.admission=await adm(io,selected,{op,operation:s.operation},before,false);
      d.issue=null;invalidate(s);refreshPhase(s);
    }else{
      const extra={target:t.identity,...(op==='checkpoint'?{stage:request.stage}:{}),...(['abandon','resume-abandon'].includes(op)?{inspected:true}:{})};
      const r=await ctrl(io,s,selected,op,extra,before);d.reply=summary(r);d.issue=null;
      d.admission=await adm(io,selected,{op:'status'},before);
    }
  }catch(e){invalidate(s);failure=msg(e);}
  s.pending=null;s.error=failure;
  return stateView(await putStore(io,record,s));
}

export const canHold = d => !!d?.admission&&!d.admission.hold&&!!d.inventory&&!d.unsupported;
export const sumTargets = s => Object.values(s.details).reduce((n,d)=>n+(count(d.inventory?.counts)??0),0);
export const countsOf = d => d.issue&&!d.admission?null:d.reply?.plan.counts??d.inventory?.counts??null;
const scopeName=(name,machine)=>machine===null&&name!=='This computer'?name+' (this computer)':machine&&machine!==name?name+' ('+machine+')':name;
export const namesOf = o => o.names.map((name,i)=>scopeName(name,o.aliases[i])).join(' / ');
export const roleName = r => ({assistant:'Assistant',feature:'Feature Assistant',worker:'Task Worker'}[r]??'Uncertain');
export const targetName = t => [roleName(t.info.role),t.info.address,t.info.task||t.info.feature||t.info.space].filter(Boolean).join(' · ');
export const stageName = s => ({requested:'Requested',checkpointing:'Checkpointing (manual report)',acknowledged:'Acknowledged (manual report)',exiting:'Exiting (manual report)', 'verified-stopped':'Confirmed stopped',unknown:'Unknown / not confirmed',failed:'Failed'}[s]??'Unknown');
export const nextStage = t => ({requested:'checkpointing',checkpointing:'acknowledged',acknowledged:'exiting'}[t.state]??null);
export function ownerState(s,o){
  const d=s.details[o.owner];
  if(d.issue)return d.issue;
  if(recovered(d,s)&&released(d,s))return startupClaim(d,s)?'Reboot hold cleared · outstanding claim needs inspection':'Reboot hold cleared · automatic lanes restored';
  if(released(d,s))return 'Preparation ended · scheduling restored';
  if(d.admission?.restartRecoveryError)return 'Restart recovery evidence unavailable · readiness unknown';
  if(d.admission?.pendingRestarts?.length)return 'Restart recovery pending · reboot readiness blocked';
  if(d.admission?.hold?.cancelled)return 'Cancellation pending · starts still paused';
  if(activeHold(d,s)&&!drained(d))return 'Waiting for launches already underway';
  if(activeHold(d,s))return d.reply?.plan.drift?'Held · changed, reconfirm':d.fresh&&d.reply?.ready?'Held · verified stopped':'Held · not yet verified';
  if(d.admission?.hold)return 'Held by another preparation';
  return d.inventory?'Available for preview':'Unavailable / unknown';
}
export const isHeld = activeHold;
export const isReleased = released;

// Shared presentation: identical warnings, counts, progress and action
// availability on the native dialog and phone/desktop sheet.
export function preparationScreen(view, scope) {
  const s=view?.state, revision=view?.revision;
  const make=(op,label,extra={},tone='plain')=>({label,tone,request:{op,revision,...extra}});
  if(!s)return {
    title:'Managed agent controls',
    lines:['Scope: '+scope.map(m=>scopeName(m.name,m.machine)).join(' / '),'Only this computer and selected displayed direct links; aliases are checked and counted once.',EXCLUSIONS],
    groups:[],actions:[
      make('preview','Prepare for reboot',{scope,mode:CHECKPOINT},'yellow'),
      make('preview','Stop now · best effort',{scope,mode:STOP_NOW},'red')],
  };
  const groups=s.owners.map(o=>{
    const d=s.details[o.owner],c=countsOf(d),reply=d.reply,plan=reply?.plan;
    const owner=o.owner, actions=[],targets=[];
    const available=!s.pending&&!d.issue;
    const verifiedFrozen=frozen(s,o);
    const existing=s.phase==='preview'&&d.admission?.hold&&d.admission.hold.operation!==s.operation?d.admission.hold:null;
    if(!s.pending&&existing){
      if(!existing.cancelled)actions.push(make('cancel-existing','Cancel existing owner hold',{owner,operation:existing.operation}));
      actions.push(make('release-existing','Release existing owner hold',{owner,operation:existing.operation}));
    }
    if(!s.pending&&activeHold(d,s))actions.push(make('release','Release hold',{owner}));
    for(const t of plan?.targets??[]){
      const a=[],target=t.identity,extra={owner,target};
      if(available&&s.phase==='prepared'&&s.plan&&!s.plan.invalidated&&verifiedFrozen?.targets.includes(target)&&activeHold(d,s)&&canFreeze(d,s)&&!d.admission.hold.cancelled){
        if(s.mode===CHECKPOINT&&plan.handoffCapability?.available===true&&(!t.handoff||t.handoff.state==='not-dispatched'))a.push(make('request-handoff','Request handoff',extra,'yellow'));
        if(s.mode===CHECKPOINT&&nextStage(t))a.push(make('checkpoint','Report '+nextStage(t),{...extra,stage:nextStage(t)},'yellow'));
        if(s.mode===STOP_NOW&&s.confirmation&&t.state==='requested'&&t.dispatch==='none')a.push(make('stop','Stop '+roleName(t.info.role)+' '+t.info.address+' · best effort',{...extra,confirmation:s.confirmation},'red'));
      }
      if(available&&released(d,s)&&t.state==='verified-stopped'&&t.resume==='pending')a.push(make('resume','Resume saved session',extra));
      if(available&&typeof t.resume==='object'&&['dispatching','unknown'].includes(t.resume.state)){
        a.push(make('resume-reconcile','Inspect resume outcome',extra));
        a.push(make('resume-abandon','Mark inspected resume unknown',{...extra,inspected:true},'yellow'));
      }
      if(available&&(released(d,s)||d.admission?.hold?.cancelled||recovered(d,s))&&d.admission.claim?.kind==='reboot-stop'&&d.admission.claim.token===target&&d.admission.claim.phase==='uncertain')
        a.push(make('abandon','Mark inspected stop unknown',{...extra,inspected:true},'yellow'));
      targets.push({name:targetName(t),identity:t.identity,stage:stageName(t.state),detail:[
        t.handoff?'Handoff request: '+t.handoff.state+(t.handoff.reason?' · '+t.handoff.reason:''):null,
        t.agentStatus?'At freeze: '+t.agentStatus:null,
        t.dispatch!=='none'?'Dispatch: '+t.dispatch:null,
        t.info.session?'Saved session: '+t.info.session:null,
        typeof t.resume==='object'?'Resume: '+t.resume.state:null,
      ].filter(Boolean).join(' · '),actions:a});
    }
    const uncertain=plan?.uncertain??d.inventory?.rows.filter(r=>r.state==='uncertain')??[];
    return {name:namesOf(o),status:ownerState(s,o),counts:c?((recovered(d,s)&&plan)?'At old freeze: ':(s.plan&&!verifiedFrozen||d.unsupported||d.issue)?'Eligible count unknown · observed: ':'')+roles.map(r=>roleName(r)+': '+c[r]).join(' · ')+' · Uncertain: '+c.uncertain+' · Excluded: '+c.excluded:'Agent count unknown',
      detail:[scopedAttemptDetails(d.admission),d.admission?.restartRecoveryError,d.admission?.pendingRestarts?.length?'Pending restart attempts: '+d.admission.pendingRestarts.map(r=>r.operation+' / '+r.phase).join(', ')+'. Open Restart recovery.':null,existing?'Existing hold '+existing.operation+'. Recovery affects this owner only; no other controller plan is adopted.':null,o.aliases.length>1?'Aliases deduplicated by verified owner ID.':null,plan?.reason,reply?.priorUnknown?.length?'Earlier stop outcomes unknown: '+reply.priorUnknown.length:null,reply?.priorUncertain?.length?'Earlier uncertain candidates: '+reply.priorUncertain.length:null, d.admission?.claim?'Scoped attempt requiring inspection: '+d.admission.claim.kind+' / '+d.admission.claim.phase+(d.admission.claim.startupInvalidated?' · predates this core; inspect its exact outcome, never replay.':''):null,plan?.capability?.available===false&&s.mode===STOP_NOW?'Compatible best-effort stop unavailable.':null,plan?.handoffCapability?.available===false&&s.mode===CHECKPOINT?'Automatic handoff request unavailable: '+(plan.handoffCapability.reason??'Ask the agent directly in its conversation.'):null].filter(Boolean).join(' '),
      targets,uncertain:[...uncertain,...(plan?.excluded??[])].map(r=>[r.address,roleName(r.role),(r.reasons??[]).map(x=>typeof x==='string'?x:x.reason??x.message??x.code??'uncertain').join('; ')].filter(Boolean).join(' · ')),
      actions};
  });
  for(const o of s.missing)groups.push({name:o.name,status:o.issue,counts:'Agent count unknown',detail:'No action can be routed to this owner.',targets:[],uncertain:[],actions:[]});
  const actions=[];
  if(s.phase==='preview'&&!s.pending){
    if(s.owners.some(o=>canHold(s.details[o.owner])))actions.push(make('hold','Hold managed starts',{},'yellow'));
    actions.push(make('refresh','Refresh preview'));
    actions.push(make('discard','Cancel preview'));
  }
  if(s.phase!=='preview'||s.pending){
    actions.push(make('refresh',s.pending?'Inspect unknown action':'Refresh verification'));
    if(s.pending?.op!=='cleanup'&&(s.phase!=='released'||s.pending))actions.push(make('cancel','Cancel preparation'));
    if(!s.pending&&['holding','prepared'].includes(s.phase)&&(!s.plan||s.plan.invalidated)&&s.owners.some(o=>activeHold(s.details[o.owner],s)&&canFreeze(s.details[o.owner],s)&&!s.details[o.owner].admission.hold.cancelled))
      actions.push(make('freeze',s.plan?'Freeze changed scope again':'Freeze exact target preview',{},'yellow'));
    if(!s.pending&&s.phase==='prepared'&&s.mode===STOP_NOW&&s.plan&&!s.plan.invalidated&&!s.confirmation&&!s.missing.length&&s.plan.owners.some(o=>o.frozen))
      actions.push(make('confirm','Confirm '+s.plan.verifiedCount+' verified target'+(s.plan.verifiedCount===1?'':'s')+' · best effort',{confirmation:stopConfirmation(s.plan)},'red'));
    if(!s.pending&&s.phase==='released')actions.push(make('discard','Finish / choose new scope'));
  }
  const unknown=(s.plan?s.owners.filter(o=>!frozen(s,o)||!s.details[o.owner].admission||s.details[o.owner].issue).length:s.owners.filter(o=>!s.details[o.owner].inventory).length)+s.missing.length;
  const currentCount=s.plan?s.plan.verifiedCount:sumTargets(s);
  const retired=s.phase==='released'&&!!(s.startupRecovery||s.owners.some(o=>recovered(s.details[o.owner],s)));
  const lines=[
    (retired?'Previous preparation: ':'Frozen scope: ')+[...s.owners.map(namesOf),...s.missing.map(o=>o.name)].join(' · '),
    retired?'Obsolete reboot hold cleared after verifying the new owner core. No operation was replayed.':currentCount+' '+(s.plan?'frozen verified target(s)':'observed managed agent(s)')+' · '+unknown+' owner(s) with unknown counts. '+(unknown?'Unknown is not zero. ':'')+'Aliases are counted once.',
    retired?'Automatic lanes follow your existing settings. This is not evidence of a stopped agent or a delivered message.':s.mode===STOP_NOW?RED_GUIDANCE:MANUAL_GUIDANCE,
    retired?'The old preparation is kept for inspection. Uncertain outcomes remain attached to their targets and do not block unrelated work.':EXCLUSIONS,
    retired?null:s.ready?'At this verification, all selected managed agents were confirmed stopped and admission held. Refresh before rebooting. This is not whole-computer readiness.':s.phase==='released'?'Holds released. Nothing was replayed by release.':'Not all selected owners are verified stopped and held.',
    s.phase==='preview'?'Pause new starts before freezing the target set. Cancel or release restores scheduling automatically.':null,
    s.mode===STOP_NOW&&s.phase==='prepared'&&!s.confirmation?'Review the full frozen identity set below. Confirming does not stop anything; each subsequent stop is a separate deliberate step.':null,
    s.confirmation?'Scope confirmed. Each per-terminal Stop action can abruptly end work. Observed drift requires a new freeze and confirmation.':null,
    s.previousPending?'Previous controller action outcome remains unknown: '+s.previousPending.op+'. Inspect the owner receipt; never replay it.':null,
    s.pending?.op==='cleanup'?'Cleanup may still be in flight or its outcome may be unknown. Inspect the exact owner receipt. Never replay it.':s.pending?'An action may still be in flight or have an unknown outcome. Never replay it. Inspect or cancel; cancellation cannot undo an admitted call.':null,
    s.plan?.invalidated?(s.phase==='released'?'The old frozen plan is no longer a preparation. Its target history is retained.':'Confirmation is invalidated. Observe and freeze again before any further stop.'):null,
    s.error?'Action refused or outcome unknown: '+s.error:null,
    s.phase!=='preview'&&s.phase!=='released'?'Closing this dialog leaves preparation active. Cancel removes the launch pause and restores scheduling; delivered requests and completed stops cannot be undone.':null,
  ].filter(Boolean);
  return {title:retired?'Reboot recovery':modeLabel(s),lines,groups,actions};
}
