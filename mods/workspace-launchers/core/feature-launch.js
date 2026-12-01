// Stage 2: callable native Feature machinery, deliberately not an enabled
// remote lifecycle. Stage 3 must attach verified session recovery and task
// ownership before opening this gate. No UI action supplies a bypass.
import { FeatureCatalogError, featureScope, featureId, qualifiedFeatureId } from './feature-catalog.js';
import { sessionOf } from './agents.js';
import { remoteConnection, remoteTerminal, foregroundKind, terminalStamp, expectedStamp, sameSession } from './remote-session.js';

export const REMOTE_FEATURES_ENABLED = false;
export const REMOTE_FEATURES_GATED = 'Feature Assistants currently run in local spaces only. Linked conversations are unchanged.';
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
export function newFeatureIntent(fields={}, uuid=()=>globalThis.crypto.randomUUID()) {
  // Generate once on the new user action; keep this object through timeouts.
  const id=uuid(), request=uuid();
  if(!id||!request||id===request)fail('Could not allocate a Feature request identity.');
  const {name,context,source,autoName}=fields;
  return Object.freeze({id,request,name,context,source:source&&Object.freeze({...source}),autoName});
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
  const l = row.launch, labels=t.labels??{}, slot=`feature-${row.id}`;
  const stamp = launchIdentity(s,t);
  return l?.version===1 && l.request===request && l.state==='running' && l.initialSent!==false &&
    l.receipt && l.receipt.address===row.terminal && Object.keys(stamp).every(k=>stamp[k]===l.receipt[k]) &&
    Boolean(stamp.created&&stamp.pid&&stamp.foreground&&stamp.cwd) &&
    foregroundKind(t)===l.kind && stamp.cwd===row.folder && stamp.folder===row.folder && l.folder===row.folder &&
    typeof l.home==='string' && l.home.startsWith('/') &&
    labels['herdr.feature.start']===request && labels['herdr.resume.remote']===s.owner &&
    labels['herdr.role']==='feature' && labels['herdr.feature']===row.id && !labels['herdr.task'] &&
    labels['herdr.coordinator.space']===s.space && (!labels['herdr.space']||labels['herdr.space']===s.space) &&
    !labels['herdr.task.space'] && labels['herdr.chat.slot']===slot &&
    labels['herdr.chat.origin']===`slot:${slot}`;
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
  async create(scope,intent) {
    // No path, settings, template, auth or argv from the controller.
    const {id,name,context,source,autoName}=intent;
    const capability=await this.call(scope,'capabilities');
    if(capability.nativeFreshStart!==1) throw new FeatureCatalogError('unsupported','unsupported','This owner has no compatible native Feature launch helper.');
    return this.call(scope,'create-native',{id,name,context,source,autoName});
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
    return handoff;
  }
  async createFromReply(scope,id,source) {
    return this.create(scope,{id,...await this.replyHandoff(scope,source)});
  }
  async list(scope) { return this.io.catalog.list(scope); }
  cached(scope) { return this.io.catalog.cached(scope); }
  async get(scope,id) { return this.call(scope,'get',{id}); }
  async inspect(scope,id,request,op='observe-start') {
    const s=featureScope(scope);
    const r=await this.call(s,op,{id,request});
    if(r.launch?.request!==request||!['running','starting','failed','stopped','retained-unknown'].includes(r.launch.state))
      fail('The owner returned a different or invalid launch request.');
    if(r.launch.state!=='running') return {record:r,state:r.launch.state,address:null};
    const address=scopeAddress(s,r.terminal,'terminal');
    const remote=await remoteTerminal(this.io.hc,address);
    if(remote.link.id!==s.owner||!receiptMatches(s,remote.t,r,request)) fail('The original Feature process is not verified.');
    return {record:r,state:'running',address};
  }
  async start(scope,id,request) { return this.inspect(scope,id,request,'fresh-start'); }
  async rename(scope,id,name) { return this.call(scope,'rename',{id,name}); }
  async status(scope,id,status) { return this.call(scope,'status',{id,status}); }
  async primary(scope,id,request) {
    const r=await this.call(scope,'view-find',{id,request,route:featureScope(scope).machine});
    if(r.launch?.request!==request) fail('The owner returned a different view request.');
    const current=await remoteTerminal(this.io.hc,scopeAddress(scope,r.terminal,'terminal'));
    if(current.link.id!==scope.owner||!receiptMatches(featureScope(scope),current.t,r,request)) fail('The original Feature process changed.');
    const view=primaryFeatureView(scope,r,r.observedView,this.io.snapshot());
    if(r.observedView&&!view) fail('The owner view is not present in this layout yet.');
    return {record:r,view};
  }
  async bind(scope,record,view) {
    // Validate exact qualified IDs before the owner CAS; allow only verified
    // primary views. Owner checks layout independently, labels bare IDs.
    const r=await this.call(scope,'view-bind',{id:record.id,request:record.launch.request,
      revision:record.viewRevision??0,tab:view.tab,pane:view.pane,view:view.view,route:featureScope(scope).machine});
    const next=await this.primary(scope,r.id,r.launch.request);
    if (!next.view || next.view.tab!==view.tab || next.view.pane!==view.pane || next.view.view!==view.view)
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
  async openPrimary(scope,id,request,token,mode=null) {
    let current=await this.primary(scope,id,request);
    mode=mode??current.record.view??'terminal';
    if(!['terminal','chat'].includes(mode))fail('Unknown Feature view.');
    if(!current.view) {
      const r=await this.call(scope,'view-reserve',{id,request,token,revision:current.record.viewRevision??0,route:featureScope(scope).machine});
      if(r.viewGranted!==true||r.viewPending!==token)fail('The primary Feature view is already opening. Reconcile it; do not create another.');
      // The app adapter creates only a view of the exact kept terminal.
      // A lost result stays reserved until the owner layout can be observed.
      const receipt=await this.inspect(scope,id,request);
      if(receipt.state!=='running')fail('The Feature process changed before opening its view.');
      await this.io.open(scope,receipt.record,mode,featureViewProps(scope,receipt.record));
      current=await this.primary(scope,id,request);
      if(!current.view)fail('Wait for the owner layout to show the new Feature view.');
    }
    current=await this.bind(scope,current.record,current.view);
    // Resolve again immediately before name/focus. Never use stale view IDs
    // from the persisted record as targets of app commands.
    await this.io.rename(current.view,current.record.name,scope,current.record);
    const final=await this.primary(scope,id,request);
    if(!final.view||!same(final.view,current.view))fail('The Feature view changed before focus.');
    await this.io.focus(final.view,scope,final.record);
    return final.view;
  }
  async swap(scope,id,request,mode) {
    const current=await this.primary(scope,id,request);
    if(!current.view||!['terminal','chat'].includes(mode))fail('No verified primary Feature view.');
    if(current.view.view===mode)return current.view;
    await this.io.swap(current.view,mode,featureViewProps(scope,current.record),scope,current.record);
    const next=await this.primary(scope,id,request);
    if(!next.view||next.view.tab!==current.view.tab||next.view.view!==mode||next.view.address!==current.view.address)
      fail('The replacement Feature view could not be verified.');
    return (await this.bind(scope,next.record,next.view)).view;
  }
  async beside(scope,id,request,destination) {
    const verified=await this.inspect(scope,id,request);
    if(verified.state!=='running')fail('The Feature Assistant is not verified.');
    // Beside is a companion view of the exact process, never a primary bind.
    return this.io.beside(verified.address,destination,featureKey(scope,id),scope,verified.record);
  }
  async closePrimary(scope,id,request) {
    const current=await this.primary(scope,id,request);
    if(!current.view)return;
    // The adapter must park/keep, never kill the agent or its workers.
    await this.io.close(current.view,scope,current.record);
    const closed=await this.primary(scope,id,request);
    if(closed.view)fail('The owner layout still contains a Feature view.');
    await this.call(scope,'view-detach',{id,request,revision:closed.record.viewRevision??0,route:featureScope(scope).machine});
  }
}

// Adapter for Herdr's existing native view commands. Built with injected
// app/hc/snapshot functions; callers serialize structural work with the
// existing withRoleView lock. It never launches or sends a message.
export function nativeFeatureViews({app,hc,snapshot,registerCompanion}) {
  const owned = (v, mode=v.view) => {
    const snap=snapshot(), p=snap.panes.find(p=>p.pane===v.pane&&p.tab===v.tab);
    if(!p||Object.values(snap.companions??{}).some(c=>c.pane===v.pane)||
      (mode==='terminal'?p.terminal!==v.address:p.mod!=='chat'))fail('The Feature pane changed.');
    if(mode==='chat'&&snap.terminals.some(t=>t.state==='live'&&t.address!==v.address&&
       t.address?.split('/')[0]===v.address.split('/')[0]&&
       t.labels?.['herdr.chat']===v.pane.split('/').pop()))fail('Another agent owns this pane.');
    return snap;
  };
  const notLast = v => {
    const state=owned(v), space=state.spaces.find(s=>s.tabs.some(t=>t.id===v.tab));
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
  const unchanged = async (before,allowView=false) => {
    const now=await checked(before.t.address);
    const stable=stamp=>{const {binding,...process}=stamp;return {...process,binding:Object.fromEntries(
      Object.entries(binding).filter(([k])=>!allowView||!['herdr.chat','herdr.coordinator.tab','herdr.tab'].includes(k)))};};
    if(!same(now.link,before.link)||!same(stable(now.stamp),stable(before.stamp))||
       now.t.labels?.['herdr.feature.start']!==before.t.labels?.['herdr.feature.start'])fail('The Feature process changed.');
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
    async open(scope,row,mode,props) {
      const space=scopeAddress(scope,scope.space,'space'), address=props.terminal;
      const before=await checkedReceipt(scope,row,address);
      if(!snapshot().spaces.some(s=>s.id===space&&s.machine===scope.machine))fail('The owner layout is unavailable.');
      if(mode==='chat') {
        await keep(before);
        await app('tab.new',{space,name:row.name,mod:'chat',props});
      } else {
        await app('space.select',{id:space});
        if(!snapshot().spaces.some(s=>s.id===space&&s.active))fail('The selected space changed.');
        await unchanged(before);
        await app('terminal.keep',{terminal:address,place:'tab'});
      }
      await keep(before);
    },
    async rename(view,name,scope,row) { await checkedReceipt(scope,row,view.address);owned(view);await app('tab.rename',{id:view.tab,name}); },
    async focus(view,scope,row) { const before=await checkedReceipt(scope,row,view.address);owned(view);await app('tab.select',{id:view.tab});await unchanged(before);owned(view);await app('pane.focus',{pane:view.pane}); },
    async swap(view,mode,props,scope,row) {
      const before=await checkedReceipt(scope,row,view.address);
      owned(view);
      if(mode==='chat') {
        const out=await app('pane.split',{pane:view.pane,direction:'right',mod:'chat',props});
        const pane=out.pane;
        if(!snapshot().panes.some(p=>p.pane===pane&&p.tab===view.tab&&p.mod==='chat'))fail('The replacement Chat did not open.');
        owned(view);await unchanged(before,true);
        await app('terminal.park',{terminal:view.address});
        await keep(before);
      } else {
        await app('pane.focus',{pane:view.pane});owned(view);await unchanged(before,true);
        const out=await app('terminal.keep',{terminal:view.address,place:'right'});
        if(!snapshot().panes.some(p=>p.pane===out.pane&&p.tab===view.tab&&p.terminal===view.address))fail('The replacement Terminal did not open.');
        owned(view);await keep(before);
        await app('pane.close',{pane:view.pane});
      }
    },
    async beside(address,destination,key,target,row) {
      const before=await checkedReceipt(target,row,address), state=snapshot();
      const pane=state.panes.find(p=>p.pane===destination);
      const scope=state.spaces.find(s=>s.tabs.some(t=>t.id===pane?.tab));
      if(!pane||scope?.machine!==before.link.machine||
         scope.id!==`${before.link.machine}/${before.t.labels['herdr.coordinator.space']}`)fail('Choose a pane in the exact Feature space.');
      const out=await app('pane.split',{pane:destination,direction:'right'});
      if(!snapshot().panes.some(p=>p.pane===out.pane&&p.tab===pane.tab))fail('The companion pane did not open.');
      await unchanged(before,true);
      registerCompanion({pane:out.pane,tab:pane.tab,terminal:address,featureKey:key,mode:'terminal'});
      await app('terminal.show',{pane:out.pane,terminal:address});
      return out.pane;
    },
    async close(view,scope,row) {
      const before=await checkedReceipt(scope,row,view.address);
      notLast(view);await keep(before);notLast(view);
      if(view.view==='terminal')await app('terminal.park',{terminal:view.address});
      else await app('pane.close',{pane:view.pane});
      await keep(before);
    },
  };
}
