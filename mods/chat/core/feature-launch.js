// Stage 2: callable native Feature machinery, deliberately not an enabled
// remote lifecycle. Stage 3 must attach verified session recovery and task
// ownership before opening this gate. No UI action supplies a bypass.
import { FeatureCatalogError, featureScope, featureId, qualifiedFeatureId } from './feature-catalog.js';
import { sessionOf } from './agents.js';
import { remoteConnection, remoteTerminal, foregroundKind, terminalStamp, expectedStamp, sameSession, reopenRemote, bindingOf } from './remote-session.js';

export { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED, newFeatureIntent } from './feature-gate.js';
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const fail = message => { throw new Error(message); };
const bytes = text => encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, 'x').length;
const bounded = (text, limit, tail = false) => {
  // At most limit UTF-16 units can contribute to limit UTF-8 bytes.
  // Include a possible surrogate partner at the truncation boundary.
  if(text.length > limit) {
    text=tail?text.slice(-limit-1):text.slice(0,limit+1);
    if(tail&&/^[\uDC00-\uDFFF]/.test(text))text=text.slice(1);
    if(!tail&&/[\uD800-\uDBFF]$/.test(text))text=text.slice(0,-1);
  }
  if (bytes(text) <= limit) return text;
  const chars = Array.from(text);
  let used = 0, n = 0;
  while (n < chars.length) {
    const size = bytes(chars[tail ? chars.length-n-1 : n]);
    if (used+size > limit) break;
    used += size; n++;
  }
  return (tail ? chars.slice(chars.length-n) : chars.slice(0,n)).join('');
};

// The rendered action is only a reference to the chosen reply. Resolve its
// exact current row; when the conversation changed DO NOT use the later tail.
// Bound the objective and supporting rows together, excluding the objective
// from supporting rows, tool calls and hidden thinking.
export function featureReply(items, row, session) {
  const id = row?.of ?? row?.id;
  if (!id || !session || row.side !== 'agent' || !Array.isArray(items)) fail('The selected reply is no longer available.');
  const matches = items.filter(x => x.id === id);
  if (matches.length !== 1 || matches[0].kind !== 'agent' || typeof matches[0].text !== 'string' ||
      !matches[0].text.trim() || matches[0].text !== row.text) fail('The selected reply changed. Choose it again.');
  const at = items.indexOf(matches[0]);
  const history = items.slice(0,at).filter(x=>['user','agent'].includes(x.kind)&&typeof x.text==='string'&&x.text.trim())
    .slice(-20).map(x=>`${x.kind}: ${bounded(x.text,40000,true)}`).join('\n\n');
  const context = `Feature objective from the chosen message:\n${bounded(matches[0].text,18000)}\n\nSupporting context before that message:\n${bounded(history,40000,true)}`;
  return { context, source: { session, message: id }, autoName: true };
}

// Only use an existing connected route and its independently observed core
// identity. The selected space must be the exact layout for that route.
export async function linkedFeatureScope(hc, selected) {
  if (!selected?.machine || selected.id !== `${selected.machine}/${String(selected.id).split('/').pop()}`)
    fail('Choose a linked space on its owner machine.');
  const link = await remoteConnection(hc,`${selected.machine}/t0`);
  return featureScope({machine:selected.machine, owner:link.id, space:selected.id});
}
export const featureKey = (target,id) => {
  const {machine,owner,space} = featureScope(target);
  return JSON.stringify([machine,owner,space,featureId(target,id)]);
};
const scopeAddress = (s,id,field) => qualifiedFeatureId(s,id,field);
function launchIdentity(s,t) {
  const stamp = terminalStamp(t);
  return {address:featureId(s,stamp.address,'terminal'), created:stamp.created,pid:stamp.pid,
    foreground:stamp.foreground,kind:stamp.kind,cwd:stamp.cwd,folder:stamp.folder};
}
function receiptMatches(s,t,row,request) {
  const l=row.launch, current=row.sessionOwner, stamp=launchIdentity(s,t), receipt=currentFeatureReceipt(row);
  return retainedMatches(s,t,row,request)&&current&&l.state==='running'&&
    current.created===receipt?.created&&current.address===receipt?.address&&Object.keys(stamp).every(k=>stamp[k]===current[k])&&
    [stamp.created,stamp.pid,stamp.foreground].every(n=>Number.isInteger(n)&&n>0)&&
    stamp.kind===l.kind&&stamp.cwd===row.folder&&stamp.folder===row.folder&&providerMatches(s,t,row);
}
// The catalog's current generation and the accepted machine-local resume
// label must agree. Neither the original run receipt nor a role label is
// sufficient evidence after a core recovery.
export function providerMatches(scope,t,row) {
  const s=featureScope(scope), p=row.sessionOwner;
  let rec;try{rec=JSON.parse(t.labels?.['herdr.resume']??'null');}catch{return false;}
  const owner=Object.fromEntries(Object.entries(bindingOf(t)).slice(0,8));
  return Boolean(p&&row.session&&row.log&&sessionOf(row.kind,row.log)===row.session&&row.home===row.launch?.home&&row.kind===row.launch?.kind&&
    rec&&!rec.how&&rec.core===s.owner&&same(rec.owner,owner)&&rec.created===p.created&&rec.pid===p.pid&&
    rec.agent_pid===p.foreground&&rec.cwd===row.folder&&rec.kind===row.kind&&rec.session===row.session&&
    rec.log===row.log&&sameSession(row.kind,row.log,rec.log)&&same(rec.argv,row.argv));
}
// A stopped Feature can deliberately resume its same provider session in a
// new terminal. The initial creation receipt remains immutable; only the
// owner-published successor chain may identify a new generation.
function currentFeatureReceipt(row) {
  const valid=p=>p&&typeof p.address==='string'&&[p.created,p.pid,p.foreground].every(n=>Number.isInteger(n)&&n>0)&&
    p.kind===row.launch?.kind&&p.cwd===row.folder&&p.folder===row.folder;
  let receipt=row.launch?.receipt;
  if(!valid(receipt))return null;
  const history=[receipt], successors=row.rebootSuccessors??[];
  if(!Array.isArray(successors)||successors.length>1000)return null;
  for(const s of successors){
    if(!valid(s?.from)||!valid(s?.receipt)||s.from.address!==receipt.address||s.from.created!==receipt.created||
       history.some(p=>p.address===s.receipt.address&&p.created===s.receipt.created)||!row.session||s.session!==row.session||
       !s.plan||!s.target||!['exited','killed'].includes(s.stopped?.reason))return null;
    receipt=s.receipt;history.push(receipt);
  }
  return receipt;
}
function retainedMatches(s,t,row,request) {
  const l=row.launch, p=currentFeatureReceipt(row), labels=t.labels??{};
  return l?.version===1&&l.request===request&&p&&p.address===row.terminal&&t.address===scopeAddress(s,row.terminal,'terminal')&&
    t.created_ms===p.created&&t.cwd===row.folder&&l.folder===row.folder&&(t.keep===true||!!foregroundKind(t))&&l.initialSent!==false&&!l.invalidReceipt&&
    (!l.reportedTerminal||l.reportedTerminal===l.receipt.address)&&labels['herdr.feature.start']===request&&
    labels['herdr.resume.remote']===s.owner&&labels['herdr.role']==='feature'&&labels['herdr.feature']===row.id&&
    !labels['herdr.task']&&!labels['herdr.task.space']&&labels['herdr.coordinator.space']===s.space&&
    (!labels['herdr.space']||labels['herdr.space']===s.space)&&labels['herdr.chat.slot']===`feature-${row.id}`&&
    labels['herdr.chat.origin']===`slot:feature-${row.id}`;
}
export function featureViewProps(scope,row) {
  const s=featureScope(scope);
  return {terminal:scopeAddress(s,row.terminal,'terminal'), role:'feature', template:'feature', feature:row.id,
    space:scopeAddress(s,row.space,'space'), slot:`feature-${row.id}`, folder:row.folder, settings:row.settings,
    featureBinding:{owner:s.owner,space:s.space,id:row.id,request:row.launch.request,terminal:row.terminal}};
}

// Snapshot proof is independent of saved tab/pane IDs and loading order. The
// owner must also attest the exact layout content (view-find / view-bind).
export function primaryFeatureView(scope,row,view,snapshot) {
  if (!view) return null;
  const s=featureScope(scope), tab=scopeAddress(s,view.tab,'tab'), pane=scopeAddress(s,view.pane,'pane');
  const space=scopeAddress(s,s.space,'space'), address=scopeAddress(s,row.terminal,'terminal');
  const location=snapshot.spaces.find(x=>x.id===space&&x.machine===s.machine);
  const p=snapshot.panes.find(x=>x.pane===pane&&x.tab===tab);
  if(!location?.tabs.some(x=>x.id===tab)||!p||Object.values(snapshot.companions??{}).some(x=>x.pane===pane)) return null;
  if(view.view==='terminal' ? p.terminal!==address : view.view!=='chat'||p.mod!=='chat'||p.terminal) return null;
  // A stale Chat label must not name/focus another attached live agent.
  const attached=snapshot.terminals.filter(t=>t.state==='live' && (t.address===p.terminal ||
    (view.view==='chat' && t.address?.startsWith(s.machine+'/') && t.labels?.['herdr.chat']===view.pane)));
  if (attached.some(t=>t.address!==address)) return null;
  return {tab,pane,view:view.view,address};
}

// Injectable controller. The owner helper is the authoritative writer;
// request/Feature UUIDs are allocated once by the caller before an await.
// No client-side start receipt or retry timer authorizes a new launch.
export class RemoteFeatureLaunch {
  constructor(io) { this.io = io; }
  async connection(scope) {
    const s=featureScope(scope);
    if(!s.machine) fail('A linked Feature requires an exact owner route.');
    let link;
    try { link=await remoteConnection(this.io.hc,`${s.machine}/t0`); }
    catch { throw new FeatureCatalogError('offline','owner-unavailable','The linked owner is offline or not verified.'); }
    if(link.id!==s.owner)throw new FeatureCatalogError('error','owner-mismatch','The linked owner changed. Select the space again.');
    return link;
  }
  async call(scope,op,fields) {
    const before=await this.connection(scope);
    const result=await this.io.catalog.call(scope,op,fields);
    if(!same(before,await this.connection(scope))) fail('The linked owner changed during the Feature request.');
    return result;
  }
  async requireCapability(scope, integrated=false) {
    const capability=await this.call(scope,'capabilities');
    if(capability.nativeFreshStart!==1 || capability.nativeSession!==1) throw new FeatureCatalogError('unsupported','unsupported','This owner has no compatible native Feature session helper.');
    if(integrated && (capability.webIntent!==1 || capability.nativeTasks!==1)) throw new FeatureCatalogError('unsupported','unsupported','This owner needs a compatible integrated Feature helper (durable create intent and scoped tasks).');
    return capability;
  }
  async create(scope,intent) {
    // No path, settings, template, auth or argv from the controller.
    const {id,request,name,context,source,autoName}=intent;
    if(!request || id===request)fail('No distinct original Feature create request.');
    await this.requireCapability(scope,true);
    const row=await this.call(scope,'create-native',{id,request,name,context,source,autoName});
    if(row.launchIntent!==request)fail('The owner did not retain the create intent.');
    return row;
  }
  async replyHandoff(scope,{address,path,kind,items,row,pane}) {
    const s=featureScope(scope), handoff=featureReply(items,row,sessionOf(kind,path));
    const before=await remoteTerminal(this.io.hc,address);
    const labels=before.t.labels??{};
    const bindings=[labels['herdr.task.space'],labels['herdr.coordinator.space'],labels['herdr.space']].filter(Boolean);
    const sourceView=()=>{
      if(!pane)return false;
      const snap=this.io.snapshot(), p=snap.panes.find(x=>x.pane===pane),
        space=snap.spaces.find(x=>x.id===scopeAddress(s,s.space,'space')&&x.machine===s.machine);
      return !!p&&space?.tabs.some(t=>t.id===p.tab)&&
        (p.terminal===address||p.mod==='chat'&&(labels['herdr.chat']===featureId(s,pane,'pane')||
          Object.values(snap.companions??{}).some(c=>c.pane===pane&&c.terminal===address)));
    };
    if(before.link.id!==s.owner||before.link.machine!==s.machine||foregroundKind(before.t)!==kind||
       bindings.some(id=>id!==s.space)||(!bindings.length&&!sourceView())||(pane&&!sourceView()))
      fail('The selected reply is not from this owner space.');
    const actual=await this.io.sessionPath(before.t,before.link);
    if(!sameSession(kind,path,actual)) fail('The selected reply belongs to another conversation.');
    const after=await remoteTerminal(this.io.hc,address);
    if(!same(before.link,after.link)||!same(expectedStamp(before.t),after.stamp)||(pane&&!sourceView())) fail('The original conversation changed.');
    if(!sameSession(kind,actual,await this.io.sessionPath(after.t,after.link)))fail('The original conversation changed.');
    const latest=await remoteTerminal(this.io.hc,address);
    if(!same(after.link,latest.link)||!same(after.stamp,latest.stamp)||(pane&&!sourceView()))fail('The original conversation changed.');
    return handoff;
  }
  async createFromReply(scope,intent,source) {
    return this.create(scope,{...intent,...await this.replyHandoff(scope,source)});
  }
  async list(scope) { return this.io.catalog.list(scope,()=>this.connection(scope)); }
  cached(scope) { return this.io.catalog.cached(scope); }
  async get(scope,id) { return this.call(scope,'get',{id}); }
  // Read-only consumers (including stage 3b/4) call this before following
  // or sending to an owner. Capture is machine-local; never inspect local
  // accounts/logs, nor use a saved pane/slot as authority.
  async verifiedOwner(scope,id,request,record=null,readOnly=false) {
    const s=featureScope(scope), row=record??await this.get(s,id);
    if(row.id!==featureId(s,id)||row.space!==s.space||!row.creation||!row.launch||!request||row.launch.request!==request||!row.launch.receipt)fail('No exact Feature launch receipt.');
    const address=scopeAddress(s,row.terminal,'terminal');
    const before=await remoteTerminal(this.io.hc,address);
    if(before.link.id!==s.owner||!retainedMatches(s,before.t,row,request)||!before.stamp.kind)fail('The Feature owner is not verified.');
    const stamp={...before.stamp,address:featureId(s,address,'terminal')};
    const current=await this.call(s,readOnly?'session-check':'session-sync',{id,request,stamp});
    const after=await remoteTerminal(this.io.hc,address);
    if(!same(before.link,after.link)||!same(before.stamp,after.stamp)||!current.sessionOwner||
       row.creation!==current.creation||!same(row.launch.receipt,current.launch?.receipt)||!same(row.rebootSuccessors??[],current.rebootSuccessors??[])||!receiptMatches(s,after.t,current,request)||
       (row.session&&row.session!==current.session))fail('The Feature session changed during verification.');
    return {record:current,state:'running',address,terminal:after.t,stamp:after.stamp};
  }
  // Only explicit reopening can ask the accepted machine-local engine to
  // resume. A reconnect observation never launches, sends or focuses.
  async restore(scope,id,request,{resume=true}={}) {
    const s=featureScope(scope);
    let row=await this.get(s,id);
    if(row.id!==featureId(s,id)||row.space!==s.space||!row.creation||!row.launch||!request||row.launch.request!==request)fail('No exact Feature launch claim.');
    if(!row.launch.receipt)row=await this.call(s,'observe-start',{id,request});
    if(!row.launch.receipt)fail('The Feature start is unresolved. No conversation was replaced.');
    const address=scopeAddress(s,row.terminal,'terminal');
    const before=await remoteTerminal(this.io.hc,address);
    if(before.link.id!==s.owner||!retainedMatches(s,before.t,row,request))fail('The kept Feature owner changed.');
    if(!before.stamp.kind) {
      if(!resume||!row.sessionOwner||!row.session||row.status!=='active'||before.t.state!=='live')fail('The saved Feature conversation is not ready.');
      // A downgrade between capture and recovery must not route this native
      // row through an older generic _remote-session helper.
      await this.requireCapability(s);
      if(!same(before.link,await this.connection(s)))fail('The linked owner changed during reopen.');
      await reopenRemote(this.io,address,before.stamp);
    }
    const verified=await this.verifiedOwner(s,id,request,row);
    if(!same(before.link,await this.connection(s)))fail('The linked owner changed during reopen.');
    if(verified.terminal.keep!==true&&this.io.ensureKept)await this.io.ensureKept(s,verified.record,verified.address);
    return verified;
  }
  async reconcile(scope,id,request) {
    const live=await this.inspect(scope,id,request);
    if(live.state!=='running')return {...live,view:null};
    if(live.terminal.keep!==true&&this.io.ensureKept)await this.io.ensureKept(scope,live.record,live.address);
    const current=await this.primary(scope,id,request);
    if(current.view) {
      const bound=await this.bind(scope,current.record,current.view);
      await this.reconcileName(scope,id,request);
      return {...live,...bound};
    }
    // An unsubmitted reservation can be revoked by exact CAS. Once a
    // native call was dispatched, absence alone is not an execution fence.
    const r=current.record;
    if(r.viewPending&&r.viewPhase==='reserved') {
      const record=await this.call(scope,'view-cancel',{id,request,token:r.viewPending,revision:r.viewRevision??0,generation:r.sessionOwner,route:featureScope(scope).machine});
      return {...live,record,view:null};
    }
    if(!r.viewPending&&(r.tab||r.pane))await this.call(scope,'view-detach',{id,request,revision:r.viewRevision??0,generation:r.sessionOwner,route:featureScope(scope).machine});
    return {...live,view:null,uncertainView:!!r.viewPending};
  }
  async inspect(scope,id,request,op='observe-start',epoch=undefined) {
    const s=featureScope(scope);
    if(op==='fresh-start')await this.requireCapability(s,true);
    const r=await this.call(s,op,{id,request,...(epoch!==undefined?{admissionEpoch:epoch}:{})});
    if(r.launch?.request!==request||!['running','starting','failed','stopped','retained-unknown'].includes(r.launch.state))
      fail('The owner returned a different or invalid launch request.');
    if(r.launch.state!=='running') return {record:r,state:r.launch.state,address:null};
    return this.verifiedOwner(s,id,request,r);
  }
  async start(scope,id,request,epoch=undefined) { return this.inspect(scope,id,request,'fresh-start',epoch); }
  async rename(scope,id,name) { return this.call(scope,'rename',{id,name}); }
  async status(scope,id,status) { return this.call(scope,'status',{id,status}); }
  async primary(scope,id,request,allowTransition=false,readOnly=false) {
    const live=await this.verifiedOwner(scope,id,request,null,readOnly);
    const r=await this.call(scope,'view-find',{id,request,generation:live.record.sessionOwner,route:featureScope(scope).machine,...(readOnly?{checkOnly:true}:{})});
    if(r.launch?.request!==request||!same(r.sessionOwner,live.record.sessionOwner)||r.session!==live.record.session) fail('The owner returned a different view request or process.');
    const current=await remoteTerminal(this.io.hc,scopeAddress(scope,r.terminal,'terminal'));
    if(current.link.id!==scope.owner||!receiptMatches(featureScope(scope),current.t,r,request)) fail('The original Feature process changed.');
    if(r.observedViews){
      const views=r.observedViews.map(v=>primaryFeatureView(scope,r,v,this.io.snapshot()));
      if(!allowTransition||views.length!==2||views.some(v=>!v)||views[0].tab!==views[1].tab||new Set(views.map(v=>v.view)).size!==2)fail('The Feature view replacement is interrupted. Choose its mode again.');
      return {record:r,view:null,transition:views};
    }
    const view=primaryFeatureView(scope,r,r.observedView,this.io.snapshot());
    if(r.observedView&&!view) fail('The owner view is not present in this layout yet.');
    return {record:r,view};
  }
  async bind(scope,record,view) {
    // Validate exact qualified IDs before the owner CAS; allow only verified
    // primary views. Owner checks layout independently, labels bare IDs.
    const r=await this.call(scope,'view-bind',{id:record.id,request:record.launch.request,
      revision:record.viewRevision??0,generation:record.sessionOwner,tab:view.tab,pane:view.pane,view:view.view,route:featureScope(scope).machine});
    const next=await this.primary(scope,r.id,r.launch.request);
    if (!same(next.record.sessionOwner,record.sessionOwner)||!next.view || next.view.tab!==view.tab || next.view.pane!==view.pane || next.view.view!==view.view)
      fail('The primary Feature view changed.');
    return next;
  }
  async reconcileName(scope,id,request) {
    const current=await this.primary(scope,id,request);
    if(!current.view)return null;
    const tab=this.io.snapshot().spaces.flatMap(s=>s.tabs).find(t=>t.id===current.view.tab);
    if(tab?.name!==current.record.name||!tab.named)
      await this.io.rename(current.view,current.record.name,scope,current.record);
    return current.view;
  }
  async openPrimary(scope,id,request,token,mode=null,mayFocus=()=>true) {
    let current=await this.primary(scope,id,request);
    mode=mode??current.record.view??'terminal';
    if(!['terminal','chat'].includes(mode))fail('Unknown Feature view.');
    if(!current.view) {
      if(!mayFocus())fail('The selected space changed before opening.');
      const r=await this.call(scope,'view-reserve',{id,request,token,claim:1,revision:current.record.viewRevision??0,generation:current.record.sessionOwner,route:featureScope(scope).machine});
      if(r.viewGranted!==true||r.viewPending!==token)fail('The primary Feature view is already opening. Reconcile it; do not create another.');
      // The app adapter creates only a view of the exact kept terminal.
      // A lost result stays reserved until the owner layout can be observed.
      const receipt=await this.inspect(scope,id,request);
      if(receipt.state!=='running'||!same(receipt.record.sessionOwner,r.sessionOwner))fail('The Feature process changed before opening its view.');
      if(!mayFocus())fail('The selected view changed. Reconcile the unused reservation.');
      await this.call(scope,'view-dispatch',{id,request,token,revision:r.viewRevision??0,generation:r.sessionOwner,route:featureScope(scope).machine});
      if(!mayFocus())fail('The view request may be in flight. Reconcile it; do not replay.');
      await this.io.open(scope,receipt.record,mode,featureViewProps(scope,receipt.record),mayFocus);
      current=await this.primary(scope,id,request);
      if(!current.view||!same(current.record.sessionOwner,receipt.record.sessionOwner))fail('Wait for the owner layout to show the new Feature view.');
    }
    current=await this.bind(scope,current.record,current.view);
    // Resolve again immediately before name/focus. Never use stale view IDs
    // from the persisted record as targets of app commands.
    await this.io.rename(current.view,current.record.name,scope,current.record);
    const final=await this.primary(scope,id,request);
    if(!same(final.record.sessionOwner,current.record.sessionOwner)||!final.view||!same(final.view,current.view))fail('The Feature view changed before focus.');
    if(mayFocus())await this.io.focus(final.view,scope,final.record,mayFocus);
    return final.view;
  }
  async swap(scope,id,request,mode,expected=null,mayFocus=()=>true) {
    const current=await this.primary(scope,id,request,true);
    if(current.transition){
      if(!current.transition.some(v=>same(v,expected))||!['terminal','chat'].includes(mode))fail('Choose an exact interrupted Feature view.');
      const target=current.transition.find(v=>v.view===mode),old=current.transition.find(v=>v.view!==mode);
      if(!mayFocus())fail('The selected Feature view changed.');
      await this.io.finishSwap(old,target,scope,current.record);
      const next=await this.primary(scope,id,request);
      if(!same(next.record.sessionOwner,current.record.sessionOwner)||!same(next.view,target))fail('The interrupted view changed.');
      return (await this.bind(scope,next.record,next.view)).view;
    }
    if(expected&&!same(current.view,expected))fail('The Feature view changed.');
    if(!current.view||!['terminal','chat'].includes(mode))fail('No verified primary Feature view.');
    if(current.view.view===mode)return current.view;
    await this.io.swap(current.view,mode,featureViewProps(scope,current.record),scope,current.record,mayFocus);
    const next=await this.primary(scope,id,request);
    if(!same(next.record.sessionOwner,current.record.sessionOwner)||!next.view||next.view.tab!==current.view.tab||next.view.view!==mode||next.view.address!==current.view.address)
      fail('The replacement Feature view could not be verified.');
    return (await this.bind(scope,next.record,next.view)).view;
  }
  async beside(scope,id,request,destination,mayFocus=()=>true,expectedAddress=null) {
    const verified=await this.inspect(scope,id,request);
    if(verified.state!=='running'||expectedAddress&&expectedAddress!==verified.address)fail('The Feature Assistant is not verified.');
    // Beside is a companion view of the exact process, never a primary bind.
    return this.io.beside(verified.address,destination,featureKey(scope,id),scope,verified.record,mayFocus);
  }
  async companion(scope,id,request,action) {
    const live=await this.verifiedOwner(scope,id,request);
    return this.io.companion(scope,live.record,action);
  }
  async closePrimary(scope,id,request,expected=null) {
    const current=await this.primary(scope,id,request);
    if(expected&&!same(current.view,expected))fail('The Feature view changed.');
    if(!current.view)return;
    // The adapter must park/keep, never kill the agent or its workers.
    await this.io.close(current.view,scope,current.record);
    const closed=await this.primary(scope,id,request);
    if(!same(closed.record.sessionOwner,current.record.sessionOwner)||closed.view)fail('The owner layout still contains a Feature view or its process changed.');
    await this.call(scope,'view-detach',{id,request,revision:closed.record.viewRevision??0,generation:closed.record.sessionOwner,route:featureScope(scope).machine});
  }
}

// Adapter for Herdr's existing native view commands. Built with injected
// app/hc/snapshot functions; callers serialize structural work with the
// existing withRoleView lock. It never launches or sends a message.
export function nativeFeatureViews({app,hc,snapshot,registerCompanion,removeCompanion=()=>{},attestView=null}) {
  const owned = (v, mode=v.view, scope=null) => {
    const snap=snapshot(), p=snap.panes.find(p=>p.pane===v.pane&&p.tab===v.tab);
    if(scope&&!snap.spaces.some(s=>s.id===scopeAddress(scope,scope.space,'space')&&s.machine===scope.machine&&s.tabs.some(t=>t.id===v.tab)))fail('The Feature tab changed spaces.');
    if(!p||Object.values(snap.companions??{}).some(c=>c.pane===v.pane)||
      (mode==='terminal'?p.terminal!==v.address:p.mod!=='chat'))fail('The Feature pane changed.');
    if(mode==='chat'&&snap.terminals.some(t=>t.state==='live'&&t.address!==v.address&&
       t.address?.split('/')[0]===v.address.split('/')[0]&&
       t.labels?.['herdr.chat']===v.pane.split('/').pop()))fail('Another agent owns this pane.');
    return snap;
  };
  const notLast = (v,scope) => {
    const state=owned(v,v.view,scope), space=state.spaces.find(s=>s.tabs.some(t=>t.id===v.tab));
    if(!space||space.tabs.length===1&&state.panes.filter(p=>p.tab===v.tab).length===1)
      fail('Keep another tab in this space before closing the Feature view.');
  };
  const checked = async address => {
    const result=await remoteTerminal(hc,address);
    if(!result.stamp.kind||result.t.labels?.['herdr.role']!=='feature'||result.t.labels?.['herdr.task'])
      fail('The Feature process is not verified.');
    return result;
  };
  const checkedReceipt = async (scope,row,address) => {
    const current=await checked(address);
    if(current.link.id!==scope.owner||!receiptMatches(featureScope(scope),current.t,row,row.launch.request))
      fail('The original Feature process changed.');
    return current;
  };
  const checkedView = async (view,scope,row,transition=false) => {
    if(attestView)await attestView(scope,row,view,transition);
    const before=await checkedReceipt(scope,row,view.address);
    owned(view,view.view,scope);
    return before;
  };
  const unchanged = async (before,allowView=false) => {
    const now=await checked(before.t.address);
    const stable=stamp=>{const {binding,...process}=stamp;return {...process,binding:Object.fromEntries(
      Object.entries(binding).filter(([k])=>!allowView||!['herdr.chat','herdr.coordinator.tab','herdr.tab'].includes(k)))};};
    if(!same(now.link,before.link)||!same(stable(now.stamp),stable(before.stamp))||
       now.t.labels?.['herdr.feature.start']!==before.t.labels?.['herdr.feature.start'] ||
       now.t.labels?.['herdr.resume']!==before.t.labels?.['herdr.resume'])fail('The Feature process changed.');
    return now;
  };
  const keep = async before => {
    const now=await unchanged(before,true);
    if(now.t.keep!==true) {
      const r=await hc(['keep',now.t.address]);
      if(r.code)fail('Could not keep the Feature Assistant.');
    }
    if((await unchanged(before,true)).t.keep!==true)fail('The Feature Assistant is not kept.');
  };
  return {
    snapshot,
    async ensureKept(scope,row,address){await keep(await checkedReceipt(scope,row,address));},
    async finishSwap(old,target,scope,row){
      const before=await checkedView(old,scope,row,true);
      if(attestView)await attestView(scope,row,target,true);
      owned(old,old.view,scope);owned(target,target.view,scope);
      await keep(before);if(attestView){await attestView(scope,row,old,true);await attestView(scope,row,target,true);}
      await unchanged(before,true);owned(old,old.view,scope);owned(target,target.view,scope);
      if(old.view==='terminal')await app('terminal.park',{terminal:old.address});
      else await app('pane.close',{pane:old.pane});
      await keep(before);
    },
    async open(scope,row,mode,props,mayFocus=()=>true) {
      const space=scopeAddress(scope,scope.space,'space'), address=props.terminal;
      const before=await checkedReceipt(scope,row,address);
      if(!snapshot().spaces.some(s=>s.id===space&&s.machine===scope.machine))fail('The owner layout is unavailable.');
      if(mode==='chat') {
        await keep(before);
        if(!mayFocus()||!snapshot().spaces.some(s=>s.id===space&&s.active))fail('The selected space changed.');
        await app('tab.new',{space,name:row.name,mod:'chat',props});
      } else {
        if(!mayFocus()||!snapshot().spaces.some(s=>s.id===space&&s.active))fail('The selected space changed.');
        await unchanged(before);
        if(!mayFocus()||!snapshot().spaces.some(s=>s.id===space&&s.active))fail('The selected space changed.');
        await app('terminal.keep',{terminal:address,place:'tab'});
      }
      await keep(before);
    },
    async rename(view,name,scope,row) { await checkedView(view,scope,row);await app('tab.rename',{id:view.tab,name}); },
    async focus(view,scope,row,mayFocus=()=>true) { const before=await checkedView(view,scope,row);if(!mayFocus())return;await app('tab.select',{id:view.tab});await unchanged(before);owned(view,view.view,scope);if(snapshot().spaces.some(s=>s.active&&s.tabs.some(t=>t.id===view.tab&&t.active)))await app('pane.focus',{pane:view.pane}); },
    async swap(view,mode,props,scope,row,mayFocus=()=>true) {
      const before=await checkedView(view,scope,row);
      if(!mayFocus())fail('The selected Feature view changed.');
      if(mode==='chat') {
        const out=await app('pane.split',{pane:view.pane,direction:'right',mod:'chat',props});
        const pane=out.pane;
        if(!snapshot().panes.some(p=>p.pane===pane&&p.tab===view.tab&&p.mod==='chat'))fail('The replacement Chat did not open.');
        if(attestView){await attestView(scope,row,view,true);await attestView(scope,row,{tab:view.tab,pane,view:'chat',address:view.address},true);}
        await unchanged(before,true);owned(view,view.view,scope);
        if(!snapshot().panes.some(p=>p.pane===pane&&p.tab===view.tab&&p.mod==='chat'))fail('The replacement Chat changed.');
        await app('terminal.park',{terminal:view.address});
        await keep(before);
      } else {
        if(!snapshot().spaces.some(s=>s.active&&s.tabs.some(t=>t.id===view.tab&&t.active)))fail('The selected Feature tab changed.');
        await app('pane.focus',{pane:view.pane});owned(view,view.view,scope);await unchanged(before,true);
        if(!snapshot().panes.some(p=>p.pane===view.pane&&p.tab===view.tab&&p.focused!==false))fail('The selected Feature pane changed.');
        const out=await app('terminal.keep',{terminal:view.address,place:'right'});
        if(!snapshot().panes.some(p=>p.pane===out.pane&&p.tab===view.tab&&p.terminal===view.address))fail('The replacement Terminal did not open.');
        await keep(before);if(attestView){await attestView(scope,row,view,true);await attestView(scope,row,{tab:view.tab,pane:out.pane,view:'terminal',address:view.address},true);}
        await unchanged(before,true);owned(view,view.view,scope);
        if(!snapshot().panes.some(p=>p.pane===out.pane&&p.tab===view.tab&&p.terminal===view.address))fail('The replacement Terminal changed.');
        await app('pane.close',{pane:view.pane});
      }
    },
    async beside(address,destination,key,target,row,mayFocus=()=>true) {
      const before=await checkedReceipt(target,row,address), state=snapshot();
      const pane=state.panes.find(p=>p.pane===destination);
      const scope=state.spaces.find(s=>s.tabs.some(t=>t.id===pane?.tab));
      if(!pane||scope?.machine!==before.link.machine||
         scope.id!==`${before.link.machine}/${before.t.labels['herdr.coordinator.space']}`)fail('Choose a pane in the exact Feature space.');
      const existing=Object.values(state.companions??{}).find(c=>c.tab===pane.tab&&c.featureKey===key&&c.terminal===address&&state.panes.some(p=>p.pane===c.pane&&p.tab===c.tab));
      if(existing)return existing.pane;
      if(!mayFocus())fail('The destination view changed.');
      const out=await app('pane.split',{pane:destination,direction:'right'});
      if(!snapshot().panes.some(p=>p.pane===out.pane&&p.tab===pane.tab))fail('The companion pane did not open.');
      await unchanged(before,true);
      if(!snapshot().panes.some(p=>p.pane===out.pane&&p.tab===pane.tab&&p.terminal&&p.terminal!==address))fail('The companion pane changed.');
      const marker=featureViewProps(target,row).featureBinding;
      registerCompanion({id:out.pane,pane:out.pane,tab:pane.tab,terminal:address,featureKey:key,featureBinding:marker,scope:featureScope(target),mode:'terminal'});
      await app('terminal.show',{pane:out.pane,terminal:address});
      return out.pane;
    },
    async companion(scope,row,action) {
      const address=scopeAddress(scope,row.terminal,'terminal'),before=await checkedReceipt(scope,row,address);
      const key=featureKey(scope,row.id), id=action.companion;
      const exact=()=>{
        const snap=snapshot(),rec=snap.companions?.[id],p=snap.panes.find(p=>p.pane===action.pane&&p.tab===action.tab),
          space=snap.spaces.find(s=>s.id===scopeAddress(scope,scope.space,'space')&&s.machine===scope.machine&&s.tabs.some(t=>t.id===action.tab));
        if(!rec||rec.pane!==action.pane||rec.tab!==action.tab||rec.featureKey!==key||rec.terminal!==address||action.terminal!==address||!p||!space||
          (rec.mode==='chat'?p.mod!=='chat':!p.terminal||p.terminal===address))fail('The original companion view changed.');
        return {snap,rec,p,space};
      };
      let {rec,p,space,snap}=exact();
      if(space.tabs.length===1&&snap.panes.filter(x=>x.tab===p.tab).length===1)fail('Keep another tab in this space before closing the companion.');
      if(action.type==='companion-close') {await unchanged(before);exact();await app('pane.close',{pane:p.pane});removeCompanion(id);return;}
      const mode=action.mode;if(!['chat','terminal'].includes(mode))fail('Unknown Feature companion mode.');
      if(rec.mode===mode)return rec.pane;
      const out=await app('pane.split',{pane:p.pane,direction:'right',...(mode==='chat'?{mod:'chat',props:{...featureViewProps(scope,row),companion:id}}:{})});
      await unchanged(before);exact();
      if(!snapshot().panes.some(x=>x.pane===out.pane&&x.tab===p.tab&&(mode==='chat'?x.mod==='chat':!!x.terminal&&x.terminal!==address)))fail('The companion replacement did not open.');
      if(mode==='terminal')await app('terminal.show',{pane:out.pane,terminal:address});
      await unchanged(before);exact();
      registerCompanion({...rec,id,pane:out.pane,mode});
      await app('pane.close',{pane:p.pane});return out.pane;
    },
    async close(view,scope,row) {
      const before=await checkedView(view,scope,row);
      notLast(view,scope);await keep(before);
      if(attestView)await attestView(scope,row,view,false);
      await unchanged(before,true);notLast(view,scope);
      if(view.view==='terminal')await app('terminal.park',{terminal:view.address});
      else await app('pane.close',{pane:view.pane});
      await keep(before);
    },
  };
}
