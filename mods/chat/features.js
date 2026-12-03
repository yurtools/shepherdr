import { randomUUID } from 'crypto';
import {projectFolder} from './project-folder.js';
// Feature Assistants have durable IDs; a view, terminal address or tab is not their identity.
import { appHome, exec, hc, run, shared, setShared, openOverlay } from 'herdr';
import { spaces, panes, terminals } from './live.js';
import { readShepherdr, shepherdrFor } from './coordinator.js';
import { featureViews, isFeatureAssistant, featureOwner, runningFeatureAssistant, chatPane, chatLabel } from './core/spaces.js';
import { FIND } from './core/session-find.js';
import * as agent from './agent.js';
import { workspaceCall, featureCatalog } from './workspace-store.js';
import { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED, RemoteFeatureLaunch, nativeFeatureViews, linkedFeatureScope } from './core/feature-launch.js';
import { toast } from './ui.js';
import { FeatureListReader, featureListRequest, featureRowCurrent, verifyFeatureRow } from './feature-list-refresh.js';
import { linkedFeatureListing, queueNativeFeature, selectionStamp } from './native-feature-routing.js';
export { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED, linkedFeatureScope };
import { startRole, withRoleView } from './role-launch.js';
export { workspaceCall } from './workspace-store.js';
export function featureSettings(cfg) {
 const base=cfg.coordinator??{}, role=cfg.feature;
 const pick={...base,...(role??{})};
 // An explicit primary-account choice has no profile key; do not inherit Account 2.
 if(role&&!Object.prototype.hasOwnProperty.call(role,'profile'))delete pick.profile;
 return pick;
}
export const featureRecords = () => (shared('workspace.features') ?? []).filter(r=>!r.creation&&!r.misplaced&&!r.space?.includes('/'));
export const misplacedFeatures = () => (shared('workspace.features') ?? []).filter(r=>r.misplaced||r.space?.includes('/'));
export const featureList = scope => featureCatalog.list(scope);
// Stage 3a supplies verified capture/recovery. Stage 3b/4 and acceptance
// must finish before enabling the native controller. No caller can opt into live launch today.
export function nativeRemoteFeatures(io = null) {
 if (io) return new RemoteFeatureLaunch(io); // isolated fixtures/integration contract
 if (!REMOTE_FEATURES_ENABLED) throw new Error(REMOTE_FEATURES_GATED);
 const snapshot=()=>featureViewState([]);
 const views=nativeFeatureViews({app,hc,snapshot,attestView:async(scope,row,view,transition)=>{
  const result=await featureCatalog.call(scope,'view-find',{id:row.id,request:row.launch.request,generation:row.sessionOwner,route:scope.machine});
  const candidates=transition?result.observedViews??[result.observedView]:[result.observedView];
  if(result.session!==row.session||JSON.stringify(result.sessionOwner)!==JSON.stringify(row.sessionOwner)||!candidates.some(v=>v&&`${scope.machine}/${v.pane}`===view.pane&&`${scope.machine}/${v.tab}`===view.tab&&v.view===view.view))throw new Error('The owner layout or session changed.');
 },registerCompanion:row=>{
  setShared('workspace.companions',{...(shared('workspace.companions')??{}),[row.id??row.pane]:row});
 },removeCompanion:id=>{const rows={...(shared('workspace.companions')??{})};delete rows[id];setShared('workspace.companions',rows);}});
 return new RemoteFeatureLaunch({hc,exec:(on,args)=>exec(args[0],args.slice(1),{on,timeout:30000}),catalog:featureCatalog,...views,
  open:(...args)=>withRoleView(()=>views.open(...args)),swap:(...args)=>withRoleView(()=>views.swap(...args)),
  companion:(...args)=>withRoleView(()=>views.companion(...args)),finishSwap:(...args)=>withRoleView(()=>views.finishSwap(...args)),close:(...args)=>withRoleView(()=>views.close(...args)),beside:(...args)=>withRoleView(()=>views.beside(...args)),
  sessionPath:async(t,link)=>{
   const kind=t.foreground.name==='codex'?'codex':'claude';
   const r=await exec('sh',['-c',FIND,'chat',kind,String(t.foreground.pid)],{on:link.machine});
   if(r.code)throw new Error('The original reply session is unavailable.');
   return r.stdout.trim().split('\n').pop();
  }});
}
export function featureViewState(features = featureRecords()) {
 return {features,spaces:spaces(),panes:panes(),terminals:terminals(),slots:shared('coordinator.slots')??{},companions:shared('workspace.companions')??{}};
}
function reconcileNames(snapshot, attempted = new Map(), only = null) {
 const names=featureViews(snapshot).byTab, tabs=new Map(snapshot.spaces.flatMap(s=>s.tabs.map(t=>[t.id,t])));
 for(const id of attempted.keys())if(!names.has(id))attempted.delete(id);
 for(const [id,rec] of names){
  if(only&&rec.id!==only)continue;
  const tab=tabs.get(id);
  if(tab.name===rec.name&&tab.named){attempted.delete(id);continue;}
  // A delayed host update must not generate a rename on every poll.
  const key=JSON.stringify([rec.id,rec.name,tab.name,tab.named]);
  if(attempted.get(id)===key)continue;
  run('tab.rename',{id,name:rec.name});attempted.set(id,key);
 }
}
export function featureRequest(id, space = null, expected = null) {
 if (space?.includes('/')) {
  try {const listing=linkedFeatureListing(space),row=listing?.features?.find(r=>r.id===id),pending=shared('workspace.feature.intents')?.[id];
   if(!row?.launch&&pending&&JSON.stringify(pending.scope)===JSON.stringify(listing?.scope))queueNativeFeature(pending);
   else queueNativeFeature({type:'open',scope:listing?.scope,id,request:row?.launch?.request});}
  catch(e){toast({title:String(e.message??e),level:'info'});}return;
 }
 setShared('workspace.feature.request', { id, ...(space?{space}:{}), ...(expected?{expected}:{}), at: Date.now(), nonce: Math.random() }); }
/** @param {any} space @param {string} context @param {{session:string,message:string|number}|null} source */
export function startFeature(space = spaces().find(s=>s.active), context = '', source = null) {
 if(!space) return;
 if(space.machine||space.id.includes('/')) {
  if(!REMOTE_FEATURES_ENABLED||context){toast({title:REMOTE_FEATURES_GATED,level:'info'});return;}
  openOverlay({mod:'workspace-launchers',kind:'dialog',frame:'none',width:460,height:240,props:{mode:'feature',space:space.id}});return;
 }
 if(context) setShared('workspace.feature.request',{create:{space:space.id,folder:shared('workspace.roots')?.[space.id]??space.folder,context,source,autoName:true},at:Date.now(),nonce:Math.random()});
 else openOverlay({mod:'workspace-launchers',kind:'dialog',frame:'none',width:460,height:240,props:{mode:'feature',space:space.id}});
}
async function app(command,args) {
 const r=await exec('herdr-app',['do',command,JSON.stringify(args)]);let out;try{out=JSON.parse(r.stdout);}catch{throw new Error(r.stderr||'Herdr did not answer.');}
 if(r.code||out.error)throw new Error(out.error||r.stderr);return out;
}
export async function openFeature(record, restore = null, born = null) {
 const space=spaces().find(s=>s.id===record.space);
 if(!space)throw new Error('The feature’s space is not open.');
 if(space.machine||record.creation||record.misplaced||record.space.includes('/'))throw new Error(REMOTE_FEATURES_GATED);
 const snapshot=featureViewState([...featureRecords().filter(r=>r.id!==record.id),record]);
 const candidates=snapshot.terminals.filter(k=>featureOwner(k,record));
 const live=candidates.find(k=>runningFeatureAssistant(k,record));
 const views=featureViews(snapshot);
 const extras=new Set(Object.values(snapshot.companions).map(r=>r.pane));
 const owned=snapshot.panes.filter(p=>views.byPane.get(p.pane)?.id===record.id&&!extras.has(p.pane));
 let existing=owned.find(p=>live&&(p.terminal===live.address||p.pane===chatPane(live)))??owned.find(p=>p.mod==='chat');
 // Activation is only a request to reconcile this persisted dialog, never to
 // open another tab or bring a tab back after the person has switched away.
 if(restore){
  if(!space.active||!space.tabs.some(t=>t.id===restore.tab&&t.active)||views.byTab.get(restore.tab)?.id!==record.id)return false;
  existing=owned.find(p=>p.mod==='chat'&&p.pane===restore.pane&&p.tab===restore.tab);
  if(!existing)return false;
 }
 reconcileNames(snapshot,new Map(),record.id);
 const slot=`feature-${record.id}`;
 const spec={role:'feature',template:'feature',space,folder:record.folder,slot,settings:record.settings,featureRecord:record,...(restore?{restore:true}:{}) ,...(born!==null?{born}: {})};
 const terminal=await startRole({...spec,...(existing?.mod==='chat'?{pane:existing.pane,tab:existing.tab}:{})});
 if(!terminal)return true; // An explicitly ended agent stays stopped until Resume.
 if(restore&&!panes().some(p=>p.mod==='chat'&&p.pane===restore.pane&&p.tab===restore.tab))return false;
 // The core may just have repaired a legacy feature slot before the native
 // list catches up. Use its verified address, not a saved pane ID.
 if(!existing){
  const owner=snapshot.terminals.find(k=>k.address===terminal);
  existing=snapshot.panes.find(p=>space.tabs.some(t=>t.id===p.tab)&&!extras.has(p.pane)&&
   (p.terminal===terminal||p.mod==='chat'&&p.pane===chatPane(owner)&&snapshot.terminals.every(k=>k.state!=='live'||chatPane(k)!==p.pane||k.address===terminal||featureOwner(k,record))));
 }
 if(existing&&(existing.mod==='chat'||existing.terminal===terminal)){
  await bindFeature(record,terminal,slot,existing,existing.mod==='chat',candidates);
  if(existing.mod==='chat'){
   // Restore the original Chat, even when the slot receipt and its props still
   // name the shell that the core recovered. StartRole resumes the exact session.
   setShared('workspace.feature.resume',{record:{...record,terminal},address:terminal,pane:existing.pane,at:Date.now(),nonce:Math.random()});
  }
  if(!restore){run('space.select',{id:space.id});run('tab.select',{id:existing.tab});run('pane.focus',{pane:existing.pane});}
  return true;
 }
 if(restore)return false;
 await withRoleView(async()=>{
 await app('space.select',{id:space.id});
 // Older records did not save the view mode. A retained Chat label is evidence
 // of its last view, even if the corresponding pane vanished in the reboot.
 const chat=record.view==='chat'||(!record.view&&candidates.some(k=>chatPane(k)));
 const out=chat?await app('tab.new',{space:space.id,name:record.name,mod:'chat',props:{terminal,role:'feature',template:'feature',feature:record.id,slot,space:record.space,folder:record.folder,settings:record.settings,featureRecord:record}})
  :await app('terminal.keep',{terminal,place:'tab'});
 if(!out.pane||!out.tab)throw new Error('Herdr did not return the Feature Assistant view. Reopen the feature to try again.');
 await app('tab.rename',{id:out.tab,name:record.name});
 await bindFeature(record,terminal,slot,out,chat,candidates);
 });
}
async function bindFeature(record,terminal,slot,view,chat,candidates) {
 const origin=candidates.find(k=>k.address===terminal)?.labels?.['herdr.chat.origin']||candidates.find(k=>k.address===record.terminal)?.labels?.['herdr.chat.origin']||`slot:${slot}`;
 const result=await hc(['label',terminal,`herdr.chat=${chat?chatLabel(view.pane):''}`,`herdr.chat.slot=${slot}`,`herdr.chat.origin=${origin}`,`herdr.coordinator.tab=${view.tab}`]);
 if(result.code)throw new Error('Could not bind the Feature Assistant to its view. Reopen the feature to try again.');
 const slots=shared('coordinator.slots')??{},previous=slots[slot];
 const legacyTerminal=chat&&(previous?.pane===view.pane?previous.legacyTerminal:null) || (chat?candidates.find(k=>chatPane(k)===view.pane)?.address:null);
 setShared('coordinator.slots',{...slots,[slot]:{space:record.space,tab:view.tab,pane:view.pane,folder:record.folder,feature:record.id,...(legacyTerminal?{legacyTerminal}:{})}});
 await workspaceCall('feature-update',{id:record.id,tab:view.tab,pane:view.pane,terminal,view:chat?'chat':'terminal',started:true});
 // Leave old shells intact, but retire their obsolete ownership and view labels.
 // Recheck with core: never strip labels from an agent that started in the meantime.
 for(const old of candidates.filter(k=>k.address!==terminal&&!runningFeatureAssistant(k,record))){
  const info=await hc(['get',old.address,'--json']);let current;
  try{current=JSON.parse(info.stdout);}catch{}
  if(info.code||!featureOwner({...current,address:old.address},record)||!current.foreground?.name||runningFeatureAssistant({...current,address:old.address},record))continue;
  await hc(['label',old.address,'herdr.chat=','herdr.chat.slot=','herdr.chat.origin=','herdr.feature=','herdr.role=','herdr.coordinator.space=','herdr.coordinator.tab=']);
 }
}
// Terminal-first Features must be resumable even if Chat has never been opened. Read the
// exact running process's log and account, just as Chat does; no transcript is copied.
export async function captureFeatureSession(record, address) {
 if(address.includes('/')||record.creation||record.space.includes('/')||record.misplaced)return null; // stage 3 owns remote capture
 const result=await hc(['get',address,'--json']);if(result.code)return null;
 const t=JSON.parse(result.stdout);if(!featureOwner({...t,address},record))return null;
 const kind=({'claude-code':'claude',claude:'claude',codex:'codex'})[t.status?.app??t.foreground?.name];
 if(t.state!=='live'||!kind||!t.foreground?.pid)return null;
 const found=await exec('sh',['-c',FIND,'chat',kind,String(t.foreground.pid)]);
 const path=found.stdout.trim().split('\n').pop(),session=agent.sessionOf(kind,path);
 if(!session)return null;
 const dflt=await agent.defaults(kind,null,{pid:t.foreground.pid});
 const raw=t.foreground.argv??t.argv??[],at=raw.findIndex(a=>/^(codex|claude)$/.test(String(a).split('/').pop()));
 if(at<0)return null;
 const argv=[...agent.launchPrefix(kind,t.argv??raw,dflt.home),...raw.slice(at+1)];
 await workspaceCall('feature-update',{id:record.id,kind,session,home:dflt.home,argv,terminal:address});
 if(kind==='codex'){
  const row={feature:record.id,kind,home:dflt.home,session,space:record.space,title:record.name,argv:agent.resumeArgv(kind,argv,session)};
  const saved=await exec('python3',[`${appHome()}/mods/workspace-sessions/bin/herdr-sessions`,'capture',JSON.stringify(row)]);
  if(saved.code)throw new Error(saved.stderr||'Could not remember the feature session.');
 }
 return t.foreground.pid;
}
// Explicit operations use the immutable route/core/space and the view at
// the user's action. Refresh/reconnect is observation-only and never focuses.
export async function executeNativeFeature(action, controller=nativeRemoteFeatures(), selected=selectionStamp) {
 const {scope,id,request,token}=action;
 const mayFocus=()=>selected(['swap','beside','companion-swap'].includes(action.type))===action.selection;
 if(action.type==='create') {
  if(!mayFocus())throw new Error('The selected Feature space changed.');
  const intent=action.intent;
  const row=await controller.create(scope,intent);
  const started=await controller.start(scope,row.id,intent.request,row.admissionEpoch);
  if(started.state!=='running')throw new Error('The Feature start is unresolved; its record is kept.');
  const saved={...(shared('workspace.feature.intents')??{})};delete saved[intent.id];setShared('workspace.feature.intents',saved);
  if(mayFocus())return controller.openPrimary(scope,row.id,intent.request,token,null,mayFocus);
  return started;
 }
 if(action.type==='status')return controller.status(scope,id,action.status);
 if(action.type==='rename'&&!action.pane)return controller.rename(scope,id,action.name);
 if(action.type==='open') {
  await controller.restore(scope,id,request);
  const current=await controller.reconcile(scope,id,request);
  if(mayFocus())return controller.openPrimary(scope,id,request,token,null,mayFocus);
  return current;
 }
 if(action.type==='beside')return controller.beside(scope,id,request,action.destination,mayFocus,action.terminal);
 if(action.type==='companion-swap'||action.type==='companion-close')return controller.companion(scope,id,request,action);
 if(!action.pane||!action.tab)throw new Error('The original Feature view is unavailable.');
 // Swapping and closing require the exact selected original view. Do not
 // retarget a stale request to the new pane or to another owner's twin.
 await controller.restore(scope,id,request,{resume:action.type==='swap'});
 const current=await controller.primary(scope,id,request,action.type==='swap');
 const view=(current.transition??[current.view]).find(v=>v?.pane===action.pane&&v?.tab===action.tab&&v?.address===action.terminal);
 if(!view)
  throw new Error('The original Feature view changed.');
 if(action.type==='swap')return controller.swap(scope,id,request,action.mode,view,mayFocus);
 if(action.type==='close')return controller.closePrimary(scope,id,request,view);
 if(action.type==='rename'){await controller.rename(scope,id,action.name);return controller.reconcileName(scope,id,request);}
 throw new Error('Unknown native Feature action.');
}
export async function refreshLinkedFeatures(space, controller=nativeRemoteFeatures(), io=hc) {
 const old=linkedFeatureListing(space),token=randomUUID();
 setShared('workspace.linked-feature-refresh',{...(shared('workspace.linked-feature-refresh')??{}),[space.id]:token});
 let scope,listing;
 try {
  scope=await linkedFeatureScope(io,space);
  listing=await controller.list(scope);
 } catch(e) {
  // A link loss never turns the last owner's list into an empty result.
  scope=old?.scope;
  listing={status:'offline',stale:old?.features!=null,features:old?.features??null,fetchedAt:old?.fetchedAt??null,error:String(e.message??e)};
 }
 // Only a bounded display/selection summary crosses native mods via shared
 // state. Full owner provider metadata remains in FeatureCatalog's scoped
 // in-memory observation and in the authoritative owner row.
 const features=listing.features?.map(r=>({id:r.id,space:r.space,name:r.name,status:r.status,creation:r.creation,terminal:r.terminal,tab:r.tab,pane:r.pane,view:r.view,
  ...(r.launch?{launch:{request:r.launch.request,state:r.launch.state}}:{})}))??null;
 const value={...listing,features,scope};
 if(shared('workspace.linked-feature-refresh')?.[space.id]!==token)return linkedFeatureListing(space)??value;
 setShared('workspace.linked-features',{...(shared('workspace.linked-features')??{}),[space.id]:value});
 return value;
}
export function watchFeatures(cx,onError) {
 let seen=shared('workspace.feature.request')?.nonce,busy=false,reading=false,loaded=false,selected=null,tried=false,queued=null,linkedAt=0;
 // Slots were restored with the window. Freeze this set: Features opened during
 // this window's lifetime should not automatically restart after an explicit stop.
 const restored=new Map(Object.entries(shared('coordinator.slots')??{}).filter(([slot,s])=>s?.feature&&slot===`feature-${s.feature}`&&s.tab&&s.pane).map(([,s])=>[s.feature,s]));
 const attempted=new Map(),captured=new Map();
 const records=new FeatureListReader();
 let listSeen=featureListRequest()?.nonce;
 const refresh=async()=>{if(reading)return;reading=true;try{
 if(!busy&&REMOTE_FEATURES_ENABLED&&Date.now()-linkedAt>8000){
  linkedAt=Date.now();const space=spaces().find(s=>s.active&&s.machine);
  if(space){const controller=nativeRemoteFeatures(),listing=await refreshLinkedFeatures(space,controller);
   if(listing.status==='ok'&&!listing.stale){
    for(const row of listing.features.filter(r=>r.creation&&r.launch)){if(spaces().find(s=>s.active)?.id!==space.id)break;try{await controller.reconcile(listing.scope,row.id,row.launch.request);}catch{}}
    await refreshLinkedFeatures(space,controller);
   }
  }
 }
 const features=await records.read();
 if(!features)return;
 reconcileNames(featureViewState(features.filter(r=>!r.creation&&!r.misplaced&&!r.space?.includes('/'))),attempted);loaded=true;
 for(const k of terminals().filter(k=>isFeatureAssistant(k)&&!k.address.includes('/')&&panes().some(p=>p.terminal===k.address))){
  if(captured.has(k.address)&&(!k.foreground?.pid||captured.get(k.address)===k.foreground.pid))continue;
  const record=features.find(r=>r.id===k.labels['herdr.feature']);if(!record)continue;
  const pid=await captureFeatureSession(record,k.address);if(pid)captured.set(k.address,pid);
 }
 }finally{reading=false;}};
 const poll=cx=>{
  const listReq=featureListRequest();
  if(listReq&&listReq.nonce!==listSeen){
   listSeen=listReq.nonce;
   if(Date.now()-listReq.at<=15000)cx.spawn(async()=>{await records.read(listReq.manual===true);});
  }
  const request=shared('workspace.feature.request');
  if(request&&request.nonce!==seen){seen=request.nonce;if(request.native||Date.now()-request.at<=15000)queued=request;}
  if(!restored.size&&!queued)return;
  const space=spaces().find(s=>s.active),tab=space?.tabs.find(t=>t.active);
  const key=tab?`${space.id}:${tab.id}`:null;
  if(selected!==key){selected=key;tried=false;}
  if(busy||reading&&queued?.native)return;
  // Observe the actual selected tab, not only tab-bar clicks: startup, keyboard
  // navigation, and space changes all select tabs through the host.
  let restore=null;
  const req=queued;queued=null;
  if(!req){
   if(!loaded||tried||!tab||space.machine)return;
   const saved=[...restored.values()].find(s=>s.space===space.id&&s.tab===tab.id);
   if(!saved)return;
   const snapshot=featureViewState(),views=featureViews(snapshot);
   if(views.byTab.get(tab.id)?.id!==saved.feature||views.byPane.get(saved.pane)?.id!==saved.feature||
    !snapshot.panes.some(p=>p.pane===saved.pane&&p.tab===tab.id&&p.mod==='chat')||
    Object.values(snapshot.companions).some(c=>c.pane===saved.pane))return;
   restore=saved;tried=true;
  }
  busy=true;
  cx.spawn(async cx=>{try{
   let rec;
   if(req?.native){
    if(!REMOTE_FEATURES_ENABLED)throw new Error(REMOTE_FEATURES_GATED);
    try{await executeNativeFeature(req.native);}finally{const s=spaces().find(s=>s.id===`${req.native.scope.machine}/${req.native.scope.space}`);if(s)await refreshLinkedFeatures(s);}
    return;
   }else if(req?.rename){
    const name=req.rename.name?.trim();if(!name)throw new Error('Enter a feature name.');
    await workspaceCall('feature-update',{id:req.rename.id,...(req.rename.space?{space:req.rename.space}:{}),name});await refresh();return;
   }else if(req?.create){
    const cfg=shepherdrFor(await readShepherdr(),req.create.space),pick=featureSettings(cfg);
    const space=spaces().find(s=>s.id===req.create.space);
    if(!space)throw new Error('The feature’s space is no longer available.');
    if(space.machine||space.id.includes('/'))throw new Error(REMOTE_FEATURES_GATED);
    const folder=await projectFolder(space);
    rec=await workspaceCall('feature-create',{...req.create,folder,settings:pick});
   }else if(req?.expected){
    rec=await verifyFeatureRow(req.expected.row,req.expected.authority);
    if(shared('workspace.feature.request')?.nonce!==req.nonce||Date.now()-req.at>15000||!featureRowCurrent(rec,req.expected.authority)||rec.id!==req.id||rec.space!==req.space)
     throw new Error('The original Feature request changed.');
   }else rec=await workspaceCall('feature-get',{id:restore?.feature??req.id,...(restore?.space||req?.space?{space:restore?.space??req.space}:{})});
   if(await openFeature(rec,restore,req?.at??null)!==false)restored.delete(rec.id);
   await refresh();
  }catch(e){onError(e);}finally{busy=false;cx.notify();}});
 };
 cx.spawn(async cx=>{try{await refresh();poll(cx);}catch(e){onError(e);}});
 cx.timer.every(2000,cx=>{cx.spawn(async()=>{try{await refresh();}catch{};});});
 cx.timer.every(150,poll);
 return ()=>records.close();
}
