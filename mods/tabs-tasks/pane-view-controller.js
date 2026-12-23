// The persistent controller changes only native presentation. No core writes,
// structural pane operations, ownership labels or Feature catalogue changes.
import { panes, terminals, spaces, machines, focused, shared, exec, hc } from 'herdr';
import { switchState } from './native-switch.js';
import { panePresentation } from './pane-presentation.js';
import { observeCore } from './core/core-observation.js';
import { chatPane } from './core/spaces.js';
import { foregroundKind, remoteConnection } from './core/remote-session.js';
const {same,fail,journal,agrees,lifetime,stamp,shape,featureStamp,featureFor,extraStamp,companionRows,write,rememberPresentation,extraOwner,slotStamp,selection,presentationSelection} = switchState;

export async function executePaneViewSwitch(initial,{alive=()=>true,trace=null,command=null,read=null,connection=remoteConnection,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
  let r=initial, expectedSelection=r.selection;
  const patch=fields=>{current();r={...r,...fields};write(r);};
  const current=()=>{
    const j=journal()[r.owner.address];
    if(!alive()||j?.nonce!==r.nonce||j.attempt!==r.attempt||j.phase!=='running')fail('The view controller changed.');
  };
  const model=(changed=false,invalidated=false)=>{
    current();
    const ps=panes(),p=ps.find(p=>p.pane===r.pane), s=spaces().find(s=>s.id===r.space),t=terminals().find(t=>t.address===r.owner.address&&t.state==='live');
    const machine=r.owner.address.includes('/')?r.owner.address.split('/')[0]:null;
    if(!p||!same(shape(p),r.source)||!s||!s.tabs.some(t=>t.id===r.tab)||p.tab!==r.tab||
      (s.machine??null)!==machine||!machines().some(m=>(m.name??null)===machine&&m.layout==='ready'))fail('The original view is unavailable.');
    if(!t||!agrees(r.owner,stamp(t)))fail('The agent identity changed.');
    if(!r.extra&&(chatPane(t)!==r.chat||(p.mod==='chat'&&terminals().some(k=>k.state==='live'&&k.address!==t.address&&chatPane(k)===r.pane))))fail('The Chat owner changed.');
    const v=panePresentation(p);
    if(!v||!v.source||(!invalidated&&v.source!==r.presentation.source))fail('The original pane lifetime changed.');
    if(!changed&&!same(v,r.presentation))fail('The view presentation changed. Retry from its current switch.');
    if(r.extra){const row=companionRows()[r.extra.id];if(!row||!same(extraStamp({id:r.extra.id,...row}),r.extra)||extraOwner(row,terminals())?.address!==r.owner.address)fail('The companion owner changed.');}
    if(r.feature&&(!same(featureStamp(featureFor(t,r.space,shared('workspace.features')??[])),r.feature)||!same(slotStamp(shared('coordinator.slots')?.[`feature-${r.feature[0]}`]),r.slot)))fail('The Feature owner changed.');
    const f=focused();
    const selected=r.pointer?presentationSelection(f):selection(f);
    if(!selected||selected[0]!==r.space||selected[1]!==r.tab||
      !(same(selected,expectedSelection)||((changed||r.pointer)&&selected[2]===r.pane)))fail('Selection changed. Retry from the original view.');
    if(r.pointer&&selected[2]===r.pane)expectedSelection=selected;
    return {p,t,v};
  };
  const verify=async(changed=false,invalidated=false)=>{
    model(changed,invalidated);
    let link=null;
    if(r.owner.address.includes('/')){link=await connection(hc,r.owner.address);model(changed,invalidated);}
    const result=read?await read(r.owner.address):await observeCore(hc,['get',r.owner.address,'--json'],()=>{model(changed,invalidated);return true;});
    model(changed,invalidated);
    let t;try{t=JSON.parse(result.stdout);}catch{fail('The exact agent could not be verified.');}
    const now=t&&stamp(t);
    if(result.code!==0||t?.state!=='live'||t.address!==r.owner.address||!foregroundKind(t)||!lifetime(now)||
      !agrees(r.owner,now)||(r.observed&&!agrees(r.observed,now))||(r.presentationOwner&&!agrees(r.presentationOwner,now))||(r.full&&!same(r.full,now)))fail('The foreground agent changed.');
    if(link){const after=await connection(hc,r.owner.address);model(changed,invalidated);if(!same(link,after))fail('The connection changed.');}
    if(!r.full)patch({full:now});
    return t;
  };
  const matches=v=>v?.source===r.presentation.source&&v.key===r.presentationKey&&
    v.visible===(r.modeTo!==r.baseMode)&&
    (r.baseMode==='chat'?v.terminal===r.owner.address&&v.mod==null:v.mod==='chat'&&v.terminal==null);
  // Once issued, an unknown reply is observation-only. Exact completion may
  // be acknowledged on explicit retry, but the old operation is never replayed.
  if(r.placement){
    if(!r.full)fail("The original view owner receipt is missing. No command was sent.");
    await verify(true,true);
    const now=model(true,true).v;
    if(matches(now))return {reconciled:true};
    // A fresh UI generation or a verified clear invalidates the old CAS.
    // Retire only on explicit retry, with the unchanged base/full owner and
    // an empty current presentation; never replay or take over another key.
    if(r.retry===true&&r.full&&now.key===null&&!now.visible&&now.terminal===null&&now.mod===null&&
        (now.source!==r.presentation.source||now.epoch>r.presentation.epoch))return {reconciled:true};
    fail('The previous view change is not confirmed. No second command was sent.');
  }
  const terminal=await verify();
  const {p,v}=model();
  if(r.mode==='chat'){
    const voice=shared('chat.presentation.voice')?.[r.pane];
    if(shared('chat.calls')?.[r.pane] || voice?.busy&&voice.source===v.source&&voice.epoch===v.epoch&&voice.key===v.key)
      fail('Stop the voice call or dictation before switching views.');
  }
  const key=v.key??`chat-terminal:${r.nonce}`;
  const visible=r.modeTo!==r.baseMode;
  const feature=r.feature&&featureFor(terminal,r.space,shared('workspace.features')??[]);
  const labels=terminal.labels??{};
  const slot=feature?`feature-${feature.id}`:labels['herdr.chat.slot'];
  const role=feature?'feature':labels['herdr.role'];
  const props={terminal:r.owner.address,...(r.extra?{companion:r.extra.id}:{}),
    ...(role?{role,template:role==='coordinator'?'assistant':role}:{}),
    ...(slot?{slot}:{}),space:r.space,
    ...(feature?{feature:feature.id,folder:feature.folder,settings:feature.settings,featureRecord:feature}:{}),
    presentationMount:{kind:'pane',pane:r.pane,tab:r.tab,key,alternate:true}};
  const args={pane:r.pane,key,source:v.source,expectedEpoch:v.epoch,visible,focus:true,
    ...(!v.key?{content:p.mod==='chat'?{terminal:r.owner.address}:{mod:'chat',props}}:{})};
  // Commit the exact receipt before dispatch. A lost acknowledgement cannot
  // authorize another create after a controller reload.
  rememberPresentation({pane:r.pane,tab:r.tab,key,source:v.source,owner:r.owner,verified:r.full});
  patch({placement:'issued',presentationKey:key});
  model();
  trace?.mark('pane-view-dispatch');
  const out=command?await command('pane.view',args):await exec('herdr-app',['do','pane.view',JSON.stringify(args)]);
  current();
  let answer;try{answer=typeof out.stdout==='string'?JSON.parse(out.stdout):out;}catch{}
  if(answer?.ok===false&&typeof answer.error==='string'&&same(answer.presentation,r.presentation)){
    // Native version 1 attests a refused pre-commit transition with its exact
    // unchanged receipt. Only this known refusal can permit a fresh attempt.
    model();patch({placement:null});
    fail(`The native view was refused: ${answer.error.slice(0,240)}`);
  }
  if(out.code>0||answer?.error||answer?.ok!==true||!matches(answer?.presentation))fail('The native view change was not confirmed. Retry to observe its receipt.');
  for(let i=0;i<30&&!matches(model(true).v);i++)await sleep(100);
  await verify(true);
  if(!matches(model(true).v))fail('The native view has not published its exact receipt. Retry to observe it.');
  trace?.mark('pane-view-confirmed');
  return true;
}
