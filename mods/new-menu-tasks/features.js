import { randomUUID, createHash } from 'crypto';
import {projectFolder} from './project-folder.js';
// Feature Assistants have durable IDs; a view, terminal address or tab is not their identity.
import { appHome, exec, hc, run, shared, setShared, openOverlay, focused, readTextFile, writeTextFile, spaces as currentSpaces, panes as currentPanes } from 'herdr';
import { spaces, panes, terminals } from './live.js';
import { readShepherdr, shepherdrFor, featureSettings } from './coordinator.js';
import { featureViews, isFeatureAssistant, featureOwner, runningFeatureAssistant, chatPane, chatLabel } from './core/spaces.js';
import { FIND } from './core/session-find.js';
import * as agent from './agent.js';
import { workspaceCall, featureCatalog } from './workspace-store.js';
import { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED, RemoteFeatureLaunch, nativeFeatureViews, linkedFeatureScope } from './core/feature-launch.js';
import { toast } from './ui.js';
import { FeatureListReader, featureListRequest, featureRowCurrent, verifyFeatureRow } from './feature-list-refresh.js';
import { linkedFeatureListing, queueNativeFeature, selectionStamp } from './native-feature-routing.js';
export { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED, linkedFeatureScope };
import { startRole, stoppedRoleShell, waitForRoleForeground, withRoleView } from './role-launch.js';
import { foregroundKind } from './core/remote-session.js';
export { workspaceCall } from './workspace-store.js';
export { featureSettings } from './coordinator.js';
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
export function featureRequest(id, space = null, expected = null, mode = 'view') {
 if(!['view','start','resume'].includes(mode))throw new Error('Unknown Feature action.');
 if (space?.includes('/')) {
  try {const listing=linkedFeatureListing(space),row=listing?.features?.find(r=>r.id===id),pending=shared('workspace.feature.intents')?.[id];
   if(mode==='view'&&row?.launch?.state!=='running')throw new Error('Read-only history for linked Features is available on the owner machine only.');
   if(!row?.launch&&pending&&JSON.stringify(pending.scope)===JSON.stringify(listing?.scope))queueNativeFeature(pending);
   else queueNativeFeature({type:'open',scope:listing?.scope,id,request:row?.launch?.request,...(mode==='view'?{readOnly:true}:{})});}
  catch(e){toast({title:String(e.message??e),level:'info'});}return;
 }
 setShared('workspace.feature.request', { id, mode, ...(space?{space}:{}), ...(expected?{expected}:{}), at: Date.now(), nonce: Math.random() }); }
let localFeatureOpen=Promise.resolve();
const localFeatureOpens=new Map();
export async function openLocalFeatureRequest(nonce) {
 if(!/^[0-9a-f]{32}$/.test(nonce))throw new Error('Invalid local Feature request.');
 const path=`${appHome()}/data/feature-open-requests/${nonce}.json`,text=await readTextFile(path);
 let request;try{if(typeof text!=='string'||text.length>4096)throw 0;request=JSON.parse(text);if(!request||typeof request!=='object')throw 0;}catch{throw new Error('The local Feature request could not be read.');}
 if(request.phase!=='queued')return; // A repeated host command never replays a settled request.
 let current=text;
 const finish=fields=>writeTextFile(path,JSON.stringify({...request,...fields}),current);
 try{
  const bare=value=>typeof value==='string'&&/^[a-zA-Z0-9_.-]{1,128}$/.test(value)&&!['.','..'].includes(value);
  if(request.version!==1||request.nonce!==nonce||!bare(request.id)||!bare(request.space)||!bare(request.owner)||
     !Number.isInteger(request.at)||Date.now()-request.at<0||Date.now()-request.at>30000||
     ('name' in request&&(request.id!==nonce||request.created!==null||typeof request.name!=='string'||
      !request.name.trim()||[...request.name.trim()].length>80||request.name.includes('\0'))))
   throw new Error('The local Feature request is invalid or expired. Reopen the Feature deliberately.');
  const claimed=JSON.stringify({...request,phase:'processing'});
  await writeTextFile(path,claimed,current);current=claimed;
  const key=JSON.stringify([request.owner,request.space,request.id,request.created??null]);
  // Distinct concurrent nonces for one Feature share the actual open, even
  // when the native pane snapshot still lags its completed placement receipt.
  let work=localFeatureOpens.get(key),owned=false;
  if(!work){
   owned=true;
   work=localFeatureOpen.catch(()=>{}).then(()=>openRequestedLocalFeature(request));
   localFeatureOpen=work;localFeatureOpens.set(key,work);
  }
  try{await finish({phase:'opened',terminal:await work});}
  finally{if(owned&&localFeatureOpens.get(key)===work)localFeatureOpens.delete(key);}
 }catch(error){
  try{await finish({phase:'error',error:String(error.message??error)});}catch{}
  throw error;
 }
}
async function openRequestedLocalFeature(request) {
  if(Date.now()-request.at<0||Date.now()-request.at>30000)
   throw new Error('The queued local Feature request expired. Reopen the Feature deliberately.');
  const verifyOwner=async()=>{
   const result=await hc(['server','status','--json']);let status;try{status=JSON.parse(result.stdout);}catch{}
   if(result.code||status?.core?.id!==request.owner)throw new Error('The Feature owner changed. No agent was started by this request on the replacement owner.');
  };
  await verifyOwner();
  const record='name' in request
   ? await createRequestedLocalFeature(request,verifyOwner)
   : await workspaceCall('feature-get',{id:request.id,space:request.space});
  if(record?.id!==request.id||record.space!==request.space||
     ('name' in request?!Number.isInteger(record.created):(record.created??null)!==(request.created??null)))
   throw new Error('The Feature record changed. No agent was started.');
  await verifyOwner();
  await openFeature(record,null,'name' in request?request.at:null,request.owner);
  const opened=await workspaceCall('feature-get',{id:request.id,space:request.space});
  if(opened?.id!==request.id||opened.space!==request.space||(opened.created??null)!==(record.created??null)||!opened.terminal)
   throw new Error('The Feature has no verified opened agent yet. Inspect the Feature before retrying.');
  const owner=await hc(['get',opened.terminal,'--json']);let terminal;try{terminal=JSON.parse(owner.stdout);}catch{}
  if(owner.code||!runningFeatureAssistant({...terminal,address:opened.terminal},opened))
   throw new Error('The opened Feature Assistant could not be verified. Inspect its current state.');
  await verifyOwner();
  return opened.terminal;
}
async function createRequestedLocalFeature(request,verifyOwner) {
 const space=spaces().find(s=>s.id===request.space&&!s.machine);
 if(!space)throw new Error('The local space is unavailable.');
 const settings=featureSettings(shepherdrFor(await readShepherdr(),space.id));
 const folder=await projectFolder(space);
 await verifyOwner();
 return workspaceCall('feature-create-request',{nonce:request.nonce,folder,settings});
}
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
// App 0.1.20 acknowledges terminal.keep before its new tab is mounted and
// may return only the pane. Keep the admission even when completion is lost:
// reopening the Feature must observe the original keep, not issue another.
const PLACEMENTS='workspace.feature.placements';
const placement=id=>shared(PLACEMENTS)?.[id];
const digest=value=>typeof value==='string'&&value?createHash('sha256').update(value).digest('hex'):null;
function savePlacement(r) {
 setShared(PLACEMENTS,{...(shared(PLACEMENTS)??{}),[r.id]:r});
 const saved=placement(r.id);
 if(saved?.nonce!==r.nonce||saved?.pane!==r.pane||saved?.tab!==r.tab)
  throw new Error('The Feature view request changed.');
}
function clearPlacement(r) {
 const all=shared(PLACEMENTS)??{};
 if(all[r.id]?.nonce!==r.nonce)return;
 const next={...all};delete next[r.id];setShared(PLACEMENTS,next);
}
async function placementOwner(record,address,view=null) {
 const result=await hc(['get',address,'--json']);let owner;
 try{owner=JSON.parse(result.stdout);}catch{}
 const labels=owner?.labels??{},slot=labels['herdr.chat.slot'];
 if(result.code||owner?.address!==address||!featureOwner(owner,record)||
    labels['herdr.coordinator.space']!==record.space||(slot&&slot!==`feature-${record.id}`)||
    (labels['herdr.space']&&labels['herdr.space']!==record.space)||
    !Number.isInteger(owner.created_ms)||owner.created_ms<=0||!Number.isInteger(owner.pid)||owner.pid<=0)
  throw new Error('The exact Feature Assistant is unavailable. Its view was not changed.');
 if(terminals().some(t=>t.address!==address&&runningFeatureAssistant(t,record)))
  throw new Error('More than one agent owns this Feature. Its view was not changed.');
 if(view&&(slot!==`feature-${record.id}`||labels['herdr.coordinator.tab']!==view.tab||chatPane(owner)))
  throw new Error('The Feature view labels were not confirmed. Reopen this feature to check it.');
 // A fresh launch can still be entering its CLI, but never follow a changed
 // known foreground, account or session while waiting for the view.
 const kind=foregroundKind(owner);
 const account=(Array.isArray(owner.argv)?owner.argv:[]).find(a=>typeof a==='string'&&/^(CODEX_HOME|CLAUDE_CONFIG_DIR)=/.test(a));
 return {created:owner.created_ms,pid:owner.pid,foreground:kind?owner.foreground.pid:null,kind,
  account:digest(account),session:owner.status?.session_id??owner.report?.session_id??labels['herdr.session']??null};
}
// A pane ID by itself (and certainly an implicit focus) is not a view
// receipt. Verify the new tab in the intended space, with the exact owner as
// its single leaf. An unknown receipt may only be recovered from that same
// terminal lifetime's unique mounted view, never by a second placement.
async function finishPlacement(record,r,candidates) {
 const verify=async(view=null)=>{
  if(placement(r.id)?.nonce!==r.nonce||r.id!==record.id||r.space!==record.space)
   throw new Error('The Feature view request changed.');
  const owner=await placementOwner(record,r.terminal,view);
  if(placement(r.id)?.nonce!==r.nonce||
     ['created','pid','foreground','kind','account','session'].some(k=>r[k]!=null&&r[k]!==owner[k]))
   throw new Error('The Feature Assistant changed. Its view was not changed.');
 };
 const currentRecord=async()=>{
  const row=await workspaceCall('feature-get',{id:r.id,space:r.space});
  if(row?.id!==r.id||row.space!==r.space||row.creation||row.misplaced||
     (row.created??null)!==r.recordCreated||
     ![r.previousTerminal,r.terminal].includes(row.terminal??null)||
     (!(r.fresh && row.terminal===r.terminal) && ((r.savedSession&&row.session!==r.savedSession)||(r.savedHome&&digest(row.home)!==r.savedHome))))
   throw new Error('The Feature record changed. Its view was not changed.');
  return row;
 };
 const mounted=()=>{
  const all=panes(),owners=all.filter(p=>p.terminal===r.terminal);
  const received=r.pane?all.filter(p=>p.pane===r.pane):owners;
  if(owners.length>1||received.length>1||
     (owners.length&&r.pane&&owners[0].pane!==r.pane)||
     (received.length&&(received[0].terminal!==r.terminal||received[0].mod)))
   throw new Error('Herdr placed the Feature Assistant in a different view. Nothing was changed.');
  if(!received.length)return null;
  const p=received[0],ss=spaces(),locations=ss.filter(s=>s.tabs.some(t=>t.id===p.tab));
  if(!locations.length)return null; // independent native lists may arrive in either order
  const space=locations[0],tab=space.tabs.find(t=>t.id===p.tab);
  if(locations.length!==1||space.id!==r.space||space.machine||r.beforeTabs.includes(p.tab)||
     (r.tab&&r.tab!==p.tab)||all.filter(x=>x.tab===p.tab).length!==1||
     tab.panes>1)
   throw new Error('Herdr placed the Feature Assistant in a different tab. Nothing was changed.');
  if(tab.panes!==1)return null;
  return {pane:p.pane,tab:p.tab};
 };
 await verify();
 for(let i=0;i<=30;i++){
  const view=mounted();
  if(view){
   const row=await currentRecord();
   await verify();
   const ready=mounted();
   if(!ready||ready.pane!==view.pane||ready.tab!==view.tab)
    throw new Error('The Feature Assistant view changed. Reopen the feature to check it.');
   await app('tab.rename',{id:view.tab,name:row.name});
   const binding=await currentRecord();
   await verify();
   const renamed=mounted();
   if(!renamed||renamed.pane!==view.pane||renamed.tab!==view.tab)
    throw new Error('The Feature Assistant view changed. Reopen the feature to check it.');
   await bindFeature(binding,r.terminal,`feature-${record.id}`,view,false,candidates,r.fresh);
   const saved=await currentRecord();
   const slot=shared('coordinator.slots')?.[`feature-${record.id}`];
   if(saved.started!==true||saved.terminal!==r.terminal||saved.pane!==view.pane||saved.tab!==view.tab||saved.view!=='terminal'||
      slot?.feature!==r.id||slot.space!==r.space||slot.pane!==view.pane||slot.tab!==view.tab)
    throw new Error('The Feature view binding was not confirmed. Reopen this feature to check it.');
   await verify(view);
   const bound=mounted();
   if(!bound||bound.pane!==view.pane||bound.tab!==view.tab)
    throw new Error('The Feature Assistant view changed. Reopen the feature to check it.');
   clearPlacement(r);
   return true;
  }
  if(i<30)await exec('sleep',['0.1']);
 }
 throw new Error('Herdr has not confirmed the Feature Assistant view. Reopen this feature to check the same placement.');
}
async function placeFeatureTerminal(record,terminal,candidates,fresh=false) {
 const owner=await placementOwner(record,terminal);
 const space=spaces().find(s=>s.id===record.space&&!s.machine);
 if(!space||focused()?.space!==record.space||panes().some(p=>p.terminal===terminal))
  throw new Error('The Feature Assistant placement changed. Reopen the feature to check its view.');
 if(Object.keys(shared(PLACEMENTS)??{}).length>=16)
  throw new Error('Too many unresolved Feature views. Reopen an existing feature first.');
 const beforeTabs=space.tabs.map(t=>t.id);
 if(beforeTabs.length>512)throw new Error('The Feature destination is too large to verify.');
 let r={id:record.id,space:record.space,terminal,...owner,beforeTabs,nonce:randomUUID(),
  recordCreated:record.created??null,previousTerminal:record.terminal??null,savedSession:record.session??null,savedHome:digest(record.home),fresh};
 savePlacement(r); // before dispatch, including a lost receipt or controller disposal
 const result=await exec('herdr-app',['do','terminal.keep',JSON.stringify({terminal,place:'tab'})]);
 let out;try{out=JSON.parse(result.stdout);}catch{}
 if(out?.error&&!out.pending&&!out.pane&&!out.tab){
  clearPlacement(r);throw new Error('Herdr refused the Feature Assistant view. Reopen the feature to try again.');
 }
 if(placement(r.id)?.nonce!==r.nonce)throw new Error('The Feature view request changed.');
 r={...r,...(typeof out?.pane==='string'&&out.pane?{pane:out.pane}:{}),
  ...(typeof out?.tab==='string'&&out.tab?{tab:out.tab}:{})};
 savePlacement(r);
 if(result.code||out?.error||!r.pane)
  throw new Error('The Feature Assistant placement receipt is uncertain. Reopen this feature to check its view.');
 return finishPlacement(record,r,candidates);
}
// Observation only: the feature's saved address is not a live owner proof.
// A fresh label-indexed inventory plus exact core records distinguishes a
// running assistant from retained shell/worker/foreign claims. No repair,
// start receipt, session resume, terminal label or catalog write is allowed.
const ownerStamp = owner => JSON.stringify([owner.address,owner.created_ms,owner.pid,owner.foreground?.pid,owner.foreground?.name]);
export async function observeFeatureOwner(record, includeStopped=false) {
 if(!record?.id||!record?.space||record.creation||record.misplaced||record.space.includes('/'))throw new Error(REMOTE_FEATURES_GATED);
 const slot=`feature-${record.id}`,addresses=new Set();
 for(const label of [`herdr.feature=${record.id}`,`herdr.chat.slot=${slot}`]){
  const r=await hc(['ls','--json','--all','--label',label]);let rows;
  try{rows=JSON.parse(r.stdout).terminals;}catch{}
  if(r.code||!Array.isArray(rows))throw new Error('Cannot verify the original Feature Assistant. No agent was started.');
  for(const row of rows){
   if(typeof row?.address!=='string'||!row.address||row.address.includes('/'))throw new Error('The original Feature owner inventory is ambiguous.');
   addresses.add(row.address);
  }
 }
 const running=[];let stopped=null;
 for(const address of addresses){
  const r=await hc(['get',address,'--json']);let owner;
  try{owner=JSON.parse(r.stdout);}catch{}
  if(r.code||owner?.address!==address||!['live','finished'].includes(owner.state)||!owner.labels||typeof owner.labels!=='object')
   throw new Error('The Feature Assistant inventory changed. Refresh and try again.');
  const labels=owner.labels;
  if(labels['herdr.task']&&labels['herdr.feature']===record.id&&labels['herdr.chat.slot']!==slot)continue;
  if(!featureOwner({...owner,state:'live'},record)||labels['herdr.chat.slot']&&labels['herdr.chat.slot']!==slot)
   throw new Error('The original Feature ownership is ambiguous. No agent was started.');
  if(owner.state==='finished')continue;
  if(!owner.foreground?.name)throw new Error('The Feature Assistant may still be starting. Try again.');
  if(runningFeatureAssistant(owner,record)){
   if(![owner.pid,owner.created_ms,owner.foreground.pid].every(n=>Number.isInteger(n)&&n>0))
    throw new Error('The running Feature Assistant identity is unavailable.');
   running.push(owner);
  } else if(includeStopped&&owner.address===record.terminal&&stoppedRoleShell(owner))stopped=owner;
 }
 if(running.length>1)throw new Error('More than one agent owns this Feature. No agent was started.');
 return running[0]??stopped;
}
function featureIdentity(record) {
 return JSON.stringify([record?.id,record?.space,record?.created??null,record?.kind,record?.session,record?.home,record?.folder,record?.creation,record?.misplaced]);
}
async function sameFeature(record) {
 const current=await workspaceCall('feature-get',{id:record.id,space:record.space});
 if(!current||featureIdentity(current)!==featureIdentity(record))throw new Error('The original Feature record changed. Refresh and try again.');
 return current;
}
async function activeFeatureOwner(record, expected) {
 const owner=await observeFeatureOwner(record);
 if(!owner||ownerStamp(owner)!==ownerStamp(expected))throw new Error('The original Feature Assistant changed. No agent was started.');
 return owner.address;
}
// Shared mount/read verifier for a historical Feature pane. Resolve only the
// record's own account + logical session; the Python resolver disambiguates
// physical generations and the conversation reader validates lineage bytes.
export async function resolveFeatureHistory(scope, featureId, expected=null) {
 const {currentHistoryScope,historyKey}=await import('./session-history.js');
 const fence=()=>{if(historyKey(currentHistoryScope(scope.space))!==historyKey(scope))throw new Error('The Feature’s original space changed.');};
 fence();
 const record=await workspaceCall('feature-get',{id:featureId,space:scope.space});
 if(!record||record.id!==featureId||record.space!==scope.space||record.creation||record.misplaced||
    (expected&&featureIdentity(record)!==featureIdentity(expected)))throw new Error('The Feature’s original recorded session changed.');
 if(await observeFeatureOwner(record))throw new Error('The Feature Assistant is running. Open its existing view instead.');
 if(!['codex','claude'].includes(record.kind)||!record.home?.startsWith('/')||!record.folder?.startsWith('/')||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(record.session??''))
   throw new Error('This Feature has no verified recorded conversation. Use its explicit Start or Resume action if intended.');
 const input={kind:record.kind,home:record.home,session:record.session,folder:record.folder};
 const read=await exec('python3',[`${appHome()}/mods/workspace-sessions/bin/feature-history`,JSON.stringify(input)],{timeout:20000});let row;
 try{row=JSON.parse(read.stdout);}catch{}
 if(read.code||!row||row.kind!==input.kind||row.home!==input.home||row.session!==input.session||
    !row.path?.startsWith('/')||!/^\d+:\d+$/.test(row.identity??''))throw new Error('The Feature’s exact recorded conversation could not be verified. No agent was started.');
 let current=await sameFeature(record);fence();
 if(await observeFeatureOwner(current))throw new Error('The Feature Assistant became active. No agent was started.');
 current=await sameFeature(current);fence();
 return {...row,title:current.name,feature:record.id};
}
// Ordinary sidebar/history selection never calls a lifecycle operation for
// an inactive Feature. Active owners use the same native view placement with
// an exact existing-owner fence, so a process disappearing mid-open cannot
// accidentally turn an observation into a resume.
export async function openFeatureView(record, {restore=null,beside=null,check=()=>{},restartStopped=false}={}) {
 const {currentHistoryScope,openHistoricalChat}=await import('./session-history.js');
 const fence=(selected=true)=>{
  check(selected);
  const space=currentSpaces().find(s=>s.id===record.space);
  if(!space||space.machine||record.creation||record.misplaced||space.id.includes('/'))throw new Error(REMOTE_FEATURES_GATED);
  if(restore&&(selected&&(!space.active||!space.tabs.some(t=>t.id===restore.tab&&t.active))||
    !currentPanes().some(p=>p.pane===restore.pane&&p.tab===restore.tab&&p.mod==='chat')))
   throw new Error('The original inactive Feature pane changed.');
 };
 fence();
 const current=await sameFeature(record);fence();
 const owner=await observeFeatureOwner(current,Boolean(restore)||restartStopped&&!beside&&current.view==='terminal'&&current.status!=='completed');fence();
 if(restore&&stoppedRoleShell(owner)){
  // The owner tick resumes a retained shell in place. Keep the saved Chat
  // attached while it reconnects instead of replacing it with the archive.
  let saved;try{saved=JSON.parse(owner.labels?.['herdr.resume']??'null');}catch{}
  if(owner.keep===true&&saved?.session===current.session&&saved.created===owner.created_ms&&
     (saved.pid!==owner.pid||saved.how==='local-exact-resume'))return false;
 }
 if(!restore&&stoppedRoleShell(owner))return openFeature(current,null,null,null,null,fence,owner);
 if(owner&&!stoppedRoleShell(owner)){
  if(beside){
   const {openBeside}=await import('./companions.js');
   await activeFeatureOwner(current,owner);fence();
   return openBeside(beside,{terminal:owner.address,id:owner.address,label:current.name,origin:owner.labels?.['herdr.chat.origin']||owner.address});
  }
  return openFeature(current,restore,null,null,owner,fence);
 }
 const scope=currentHistoryScope(current.space),row=await resolveFeatureHistory(scope,current.id,current);fence();
 return openHistoricalChat(scope,row,beside,fence);
}
// Explicit lifecycle only (creation, deliberate Start/Resume and the task
// helper's verified start/bind request). An ordinary view uses openFeatureView.
export async function openFeature(record, restore = null, born = null, expectedOwner = null, existingOwner = null, viewCheck = ()=>{}, stopped = null) {
 const space=spaces().find(s=>s.id===record.space);
 if(!space)throw new Error('The feature’s space is not open.');
 if(space.machine||record.creation||record.misplaced||record.space.includes('/'))throw new Error(REMOTE_FEATURES_GATED);
 const snapshot=featureViewState([...featureRecords().filter(r=>r.id!==record.id),record]);
 if(existingOwner){await activeFeatureOwner(record,existingOwner);viewCheck();snapshot.terminals=[...snapshot.terminals.filter(t=>t.address!==existingOwner.address),existingOwner];}
 const candidates=snapshot.terminals.filter(k=>featureOwner(k,record));
 const pending=placement(record.id);
 if(pending){
  if(existingOwner)throw new Error('The original Feature view placement is unconfirmed. Try again.');
  if(restore)return false; // only deliberate reopen reconciles an uncertain placement
  return withRoleView(()=>finishPlacement(record,pending,candidates));
 }
 const live=existingOwner??candidates.find(k=>runningFeatureAssistant(k,record));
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
 const launchRecord=stopped?{...record,session:null,autoName:false}:record;
 const settings=stopped?featureSettings(shepherdrFor(await readShepherdr(),space.id)):record.settings;
 if(stopped){await sameFeature(record);viewCheck();}
 const resuming = born !== null && !restore && Boolean(launchRecord.session);
 if(resuming)viewCheck();
 const spec={role:'feature',template:'feature',space,folder:record.folder,slot,settings,featureRecord:launchRecord,...(stopped?{stopped}:{}),...(restore?{restore:true}:{}) ,...(born!==null?{born}: {}),...(expectedOwner?{expectedOwner}:{})};
 const terminal=existingOwner?await activeFeatureOwner(record,existingOwner):await startRole({...spec,...(existing?.mod==='chat'?{pane:existing.pane,tab:existing.tab}:{})});
 if(!terminal)return true; // An explicitly ended agent stays stopped until Resume.
 if(expectedOwner){
  const current=await hc(['server','status','--json']);let identity;try{identity=JSON.parse(current.stdout);}catch{}
  if(current.code||identity?.core?.id!==expectedOwner)throw new Error('The Feature owner changed before view binding. Reopen it deliberately.');
 }
 if(resuming){await waitForRoleForeground(terminal,record.kind??'codex');viewCheck();}
 if(restore&&!panes().some(p=>p.mod==='chat'&&p.pane===restore.pane&&p.tab===restore.tab))return false;
 // The core may just have repaired a legacy feature slot before the native
 // list catches up. Use its verified address, not a saved pane ID.
 if(!existing){
  const owner=snapshot.terminals.find(k=>k.address===terminal);
  existing=snapshot.panes.find(p=>space.tabs.some(t=>t.id===p.tab)&&!extras.has(p.pane)&&
   (p.terminal===terminal||p.mod==='chat'&&p.pane===chatPane(owner)&&snapshot.terminals.every(k=>k.state!=='live'||chatPane(k)!==p.pane||k.address===terminal||featureOwner(k,record))));
 }
 if(existing&&(existing.mod==='chat'||existing.terminal===terminal)){
  if(existingOwner){await activeFeatureOwner(record,existingOwner);await sameFeature(record);viewCheck();}
  await bindFeature(record,terminal,slot,existing,existing.mod==='chat',candidates,!!stopped);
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
 const pending=placement(record.id);
 if(pending){if(existingOwner)return false;return finishPlacement(record,pending,candidates);}
 if(resuming)viewCheck();
 if(existingOwner){await activeFeatureOwner(record,existingOwner);await sameFeature(record);viewCheck();}
 await app('space.select',{id:space.id});
 if(existingOwner)await activeFeatureOwner(record,existingOwner);
 // Older records did not save the view mode. A retained Chat label is evidence
 // of its last view, even if the corresponding pane vanished in the reboot.
 const chat=record.view==='chat'||(!record.view&&candidates.some(k=>chatPane(k)));
 if(!chat)return placeFeatureTerminal(record,terminal,candidates,!!stopped);
 const out=await app('tab.new',{space:space.id,name:record.name,mod:'chat',props:{terminal,role:'feature',template:'feature',feature:record.id,slot,space:record.space,folder:record.folder,settings:record.settings,featureRecord:record}});
 if(!out.pane||!out.tab)throw new Error('Herdr did not return the Feature Assistant view. Reopen the feature to try again.');
 if(existingOwner)await activeFeatureOwner(record,existingOwner);
 await app('tab.rename',{id:out.tab,name:record.name});
 await bindFeature(record,terminal,slot,out,chat,candidates,!!stopped);
 });
}
async function bindFeature(record,terminal,slot,view,chat,candidates,fresh=false) {
 const origin=candidates.find(k=>k.address===terminal)?.labels?.['herdr.chat.origin']||candidates.find(k=>k.address===record.terminal)?.labels?.['herdr.chat.origin']||`slot:${slot}`;
 const result=await hc(['label',terminal,`herdr.chat=${chat?chatLabel(view.pane):''}`,`herdr.chat.slot=${slot}`,`herdr.chat.origin=${origin}`,`herdr.coordinator.tab=${view.tab}`]);
 if(result.code)throw new Error('Could not bind the Feature Assistant to its view. Reopen the feature to try again.');
 const slots=shared('coordinator.slots')??{},previous=slots[slot];
 const legacyTerminal=chat&&(previous?.pane===view.pane?previous.legacyTerminal:null) || (chat?candidates.find(k=>chatPane(k)===view.pane)?.address:null);
 setShared('coordinator.slots',{...slots,[slot]:{space:record.space,tab:view.tab,pane:view.pane,folder:record.folder,feature:record.id,...(legacyTerminal?{legacyTerminal}:{})}});
 await workspaceCall('feature-update',{id:record.id,tab:view.tab,pane:view.pane,terminal,view:chat?'chat':'terminal',started:true,
  ...(fresh&&terminal!==record.terminal?{session:null,kind:null,home:null}:{} )});
 // Leave old shells intact, but retire their obsolete ownership and view labels.
 // Recheck with core: never strip labels from an agent that started in the meantime.
 for(const old of candidates.filter(k=>k.address!==terminal&&!runningFeatureAssistant(k,record))){
  const info=await hc(['get',old.address,'--json']);let current;
  try{current=JSON.parse(info.stdout);}catch{}
  if(info.code||!featureOwner({...current,address:old.address},record)||!current.foreground?.name||runningFeatureAssistant({...current,address:old.address},record))continue;
  const cleared=await hc(['label',old.address,'herdr.chat=','herdr.chat.slot=','herdr.chat.origin=','herdr.feature=','herdr.role=','herdr.coordinator.space=','herdr.coordinator.tab=']);
  if(!cleared.code&&old.address===record.terminal&&stoppedRoleShell(current)){
   const ps=panes(),shell=ps.find(p=>p.terminal===old.address);
   const tab=shell&&spaces().find(s=>s.id===record.space)?.tabs.find(t=>t.id===shell.tab);
   if(tab&&tab.name===record.name&&ps.filter(p=>p.tab===tab.id).length===1)
    await app('tab.rename',{id:tab.id,name:'Terminal'}).catch(()=>{});
  }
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
 const raw=t.foreground.argv??t.argv??[],at=agent.agentAt(raw);
 if(at<0)return null;
 const argv=[...agent.launchPrefix(kind,t.argv??raw,dflt.home),...raw.slice(at+1)];
 await workspaceCall('feature-update',{id:record.id,kind,session,home:dflt.home,argv,terminal:address});
 if(['codex','claude'].includes(kind)){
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
  if(action.readOnly){
   // This is the verified current live view only; no restore/recovery or
   // start is admitted by an ordinary view on a linked owner.
   const current=await controller.primary(scope,id,request,true,true);
   if(!current.view)throw new Error('The linked Feature has no verified running view. Open it on its owner machine.');
   if(mayFocus())return controller.openPrimary(scope,id,request,token,null,mayFocus);
   return current;
  }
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
 let seen=shared('workspace.feature.request')?.nonce,busy=false,reading=false,loaded=false,selected=null,tried=false,awaitingLayout=false,queued=null,linkedAt=0;
 // Retain restored slot receipts for exact activation (until an old tab is gone).
 // Runtime stopped Chat slots can also be opened as archives on activation;
 // no selection ever starts or resumes a Feature.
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

  const space=spaces().find(s=>s.active),tab=space?.tabs.find(t=>t.active);
  const key=tab?`${space.id}:${tab.id}`:null;
  if(selected!==key){selected=key;tried=false;awaitingLayout=false;}
  if(awaitingLayout&&tab&&panes().some(p=>p.tab===tab.id)){tried=false;awaitingLayout=false;}
  if(busy||reading&&queued?.native)return;
  // Observe the actual selected tab, not only tab-bar clicks: startup, keyboard
  // navigation, and space changes all select tabs through the host.
  let restore=null;
  const req=queued;queued=null;
  if(!req){
   if(!loaded||tried||!tab||space.machine)return;
   // Once per actual tab activation, not each 150ms polling tick. A live
   // runtime slot is left alone; its stopped recorded session opens history.
   let saved=[...restored.values()].find(s=>s.space===space.id&&s.tab===tab.id);
   const snapshot=featureViewState(),views=featureViews(snapshot);
   if(!saved){
    const record=views.byTab.get(tab.id);
    if(!record?.session||snapshot.terminals.some(k=>runningFeatureAssistant(k,record))) {tried=true;return;}
    const slot=snapshot.slots[`feature-${record.id}`];
    if(slot?.feature===record.id&&slot.space===space.id&&slot.tab===tab.id)saved=slot;
   }
   if(!saved){tried=true;return;}
   if(!snapshot.panes.some(p=>p.tab===tab.id)){tried=true;awaitingLayout=true;return;}
   if(views.byTab.get(tab.id)?.id!==saved.feature||views.byPane.get(saved.pane)?.id!==saved.feature||
    !snapshot.panes.some(p=>p.pane===saved.pane&&p.tab===tab.id&&p.mod==='chat')||
    Object.values(snapshot.companions).some(c=>c.pane===saved.pane)){tried=true;return;}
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
   const deliberate=req?.create||req?.mode==='start'||req?.mode==='resume';
   const check=(selected=true)=>{
    if(req&&(shared('workspace.feature.request')?.nonce!==req.nonce||Date.now()-req.at>15000||
        (selected&&req.expected&&!featureRowCurrent(rec,req.expected.authority))))throw new Error('The original Feature request changed.');
   };
   await (deliberate?openFeature(rec,restore,req?.at??null,null,null,check):openFeatureView(rec,{restore,check,restartStopped:Boolean(req)}));
   await refresh();
  }catch(e){onError(e);}finally{busy=false;cx.notify();}});
 };
 cx.spawn(async cx=>{try{await refresh();poll(cx);}catch(e){onError(e);}});
 cx.timer.every(2000,cx=>{cx.spawn(async()=>{try{await refresh();}catch{};});});
 cx.timer.every(150,poll);
 return ()=>records.close();
}
