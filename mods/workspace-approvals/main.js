import { View, div } from 'gpui-kit';
import { v_flex, h_flex, Input, InputState } from 'gpui-base';
import { props, theme, appHome, closeOverlay } from 'herdr';
import { approvalCall } from './approval.js';
import { nativePermission,startNativePermission,pollNativePermission } from './permission-progress.js';
import { permissionBlocked,permissionFeedback } from './core/permission-presentation.js';
import { button, segmented, plainError } from './ui.js';
import { keepKeys, dropKeys } from './keyholder.js';
import { approvalOrigin, approvalDecision, RULE_SCOPES, RULE_LIFETIMES, approvalToolName, approvalRuleTitle, approvalRuleScope, approvalRuleLifetime } from './core/approval-history.js';
import { RefreshLane } from './core/pane-refresh.js';
import { refreshButton, refreshDetail } from './pane-refresh-view.js';

// The manager is a local, explicitly scoped observation, not a policy reader.
// Keep entire validated records (including context), never just the visible text.
const key = value => JSON.stringify(value, (_k,v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
const same = (a,b) => key(a)===key(b);
const text = v => typeof v==='string';
const nonempty = v => text(v)&&v.length>0;
const record = v => !!v&&typeof v==='object'&&!Array.isArray(v);
const stringArray = v => Array.isArray(v)&&v.every(text);
const boolArray = v => Array.isArray(v)&&v.every(x=>typeof x==='boolean');
const optionalStrings = (row, fields) => fields.every(k=>row[k]==null||text(row[k]));
const listMode = mode => mode==='rules'||mode==='history';
const reason = e => plainError(e)||'Approval observation failed. Refresh to try again.';
function validRow(row,mode){
 if(!record(row)||!nonempty(row.id))return false;
 if(mode==='history')return Number.isFinite(row.at)&&nonempty(row.key)&&text(row.command)&&
  optionalStrings(row,['source','decision','account','space','task','terminal','reason'])&&
  (row.rule_seed==null||record(row.rule_seed)&&record(row.rule_seed.context)&&nonempty(row.rule_seed.context.account)&&
   nonempty(row.rule_seed.context.cwd)&&nonempty(row.rule_seed.tool)&&nonempty(row.rule_seed.action_key));
 return ['task','space','account','global'].includes(row.scope)&&['exact','prefix','tool','request'].includes(row.match)&&
  ['allow','deny'].includes(row.decision)&&nonempty(row.tool)&&Number.isFinite(row.expires)&&
  (!row.expires||Math.abs(row.expires*1000)<=8640000000000000)&&typeof row.inherited==='boolean'&&
  ((row.match==='tool'||row.match==='request')&&row.pattern==null||stringArray(row.pattern)&&(row.match==='tool'||row.match==='request'||row.pattern.length>0))&&
  optionalStrings(row,['account','cwd','space','task','session','action_key'])&&
  (row.scope==='global'||nonempty(row.account)&&nonempty(row.cwd))&&(row.match!=='request'||nonempty(row.action_key));
}
function validInfo(info){
 return record(info)&&record(info.context)&&nonempty(info.context.account)&&nonempty(info.context.cwd)&&
  nonempty(info.tool)&&text(info.command)&&optionalStrings(info.context,['terminal','space','task','session','request_key'])&&
  (info.stages==null||Array.isArray(info.stages)&&info.stages.every(stringArray))&&
  (info.words==null||stringArray(info.words))&&
  (info.stage==null||Number.isInteger(info.stage)&&info.stage>=0&&info.stage<Math.max(1,info.stages?.length??0))&&
  ['stage_commands','stage_prefixes','operators'].every(k=>info[k]==null||stringArray(info[k]))&&
  ['stage_exact','stage_prefix_available'].every(k=>info[k]==null||boolArray(info[k]))&&
  ['prefix_available','tool_wide','future_only'].every(k=>info[k]==null||typeof info[k]==='boolean')&&
  optionalStrings(info,['suggested_prefix','boundary','request_hash']);
}
async function readList(mode,space,id=null){
 const out=await approvalCall(`observe-${mode}`,[...(space?['--space',space]:[]),...(id?['--id',id]:[])]);
 if(!record(out)||out.complete!==true||out.partial||out.kind!==mode||out.space!==space||
    !(out.store===null||Array.isArray(out.store)&&out.store.length===3&&out.store.every(nonempty))||
    !Array.isArray(out.rows)||out.rows.length>500||!Number.isInteger(out.expired)||out.expired<0||
    (mode==='history'?(out.expired!==0||!text(out.revision)||!/^[a-f0-9]{64}$/.test(out.revision)):out.revision!==null)||
    !out.rows.every(r=>validRow(r,mode)&&(!space||mode==='rules'&&r.scope==='global'||!r.space||r.space===space))||
    new Set(out.rows.map(r=>r.id)).size!==out.rows.length||out.store===null&&(out.rows.length||out.expired)||
    id&&(!out.rows.some(r=>r.id===id)||!(validInfo(out.info)&&!out.info_error||!out.info&&nonempty(out.info_error))))throw Error('Incomplete or invalid approval snapshot.');
 return {rows:out.rows.slice().reverse(),store:out.store,expired:out.expired,revision:out.revision,info:out.info,infoError:out.info_error};
}

export default class Approvals extends View {
 init(_props,cx){
  this.rows=[];this.mode=props()?.mode??'rules';this.scope='task';this.match='exact';this.hours=1;this.decision='allow';this.error=null;
  this.origin=this.originKey();this.formVersion=0;this.originRetired=false;
  this.holder=`dialog:approvals:${props()?.overlay??'manager'}`;keepKeys(this.holder);cx.timer.every(1500,()=>keepKeys(this.holder));
  this.handle=cx.focus_handle();this.handle.focus();this.prefix=InputState.new({placeholder:'Command prefix, for example git status'});this.prefix.on('change',(_e,cx)=>this.queuePreview(cx));
  this.load(cx);
  // Reconciliation is the existing presentation journal operation, NOT Refresh.
  // It already notifies on meaningful transitions; healthy equal ticks don't.
  if(this.mode==='grant'&&props()?.requestHash)cx.timer.every(3000,cx=>{const ask=this.liveAsk();if(!this.closed&&!this.originRetired&&this.origin===this.originKey()&&ask)pollNativePermission(ask,null,`${appHome()}/data/chat-asks`,cx);});
 }
 originKey(){const p=props()??{};return key([appHome(),p.overlay??'',p.mode??'rules',p.space??'',p.id??'',p.terminal??'',p.requestHash??'']);}
 args(){const p=props()??{};return['--request',`${appHome()}/data/chat-asks/req/${p.id}.json`,...(p.terminal?['--terminal',p.terminal]:[]),...(p.requestHash?['--hash',p.requestHash]:[])];}
 liveAsk(){const p=props();return p?.id&&p.requestHash?{id:p.id,requestHash:p.requestHash,terminal:p.terminal}:null;}
 progress(){const ask=this.liveAsk();return ask?nativePermission(ask,null):null;}
 listCurrent(lane,mode,origin){return !this.closed&&!this.originRetired&&this.lane===lane&&this.mode===mode&&this.origin===origin&&this.originKey()===origin;}
 listChanged(lane,cx,delta){
  if(this.closed||this.lane!==lane)return;
  if(delta.content)this.rows=lane.good?.data.rows??[];
  if(delta.content||delta.status||delta.authority)cx.notify();
 }
 refreshList(cx,manual=false){
  if(this.closed)return;
  const origin=this.originKey(),p=props()??{};
  if(origin!==this.origin||this.originRetired){
   // A replacement overlay/scope never sees the former list or editor. A
   // retained list Refresh must not enter the request/grant setup path.
   if(!listMode(p.mode??'rules'))return;
   this.lane?.dispose();this.lane=null;this.rows=[];this.info=null;this.historySelection=null;
   this.origin=origin;this.originRetired=false;this.mode=p.mode??'rules';this.invalidatePreview();this.formVerified=false;
   this.error=null;this.notice=null;cx.notify();
  }
  if(!listMode(this.mode))return;
  const mode=this.mode,space=p.space??'';
  if(!this.lane||this.listMode!==mode){this.lane?.dispose();this.lane=new RefreshLane(key([origin,mode]));this.listMode=mode;this.rows=[];}
  const lane=this.lane,current=()=>this.listCurrent(lane,mode,origin),changed=delta=>{if(current())this.listChanged(lane,cx,delta);};
  cx.spawn(async cx=>{
   await lane.request(async ticket=>{
    if(!current())return {ok:false,error:'Approval scope changed.'};
    const data=await readList(mode,space);
    if(!current()||!lane.current(ticket))return {ok:false,error:'Approval scope changed.'};
    lane.rebase(ticket,key([origin,mode,data.store]),changed);
    const contentKey=key([data.rows,data.expired]);
    if(this.error){this.error=null;cx.notify();}
    return {ok:true,data,contentKey,authorityKey:key([contentKey,data.revision])};
   },changed,{manual});
  });
 }
 load(cx){
  if(this.mode!=='grant')return this.refreshList(cx);
  if(this.closed||this.originRetired||this.originKey()!==this.origin)return;
  // Existing rule-editor setup/partial-save continuation. Its inspector may
  // maintain policy and context; it is deliberately not wired to Refresh.
  const origin=this.origin,version=this.invalidatePreview(),args=this.args();this.loading=true;this.formVerified=false;
  const current=()=>!this.closed&&!this.originRetired&&this.mode==='grant'&&this.originKey()===origin&&version===this.previewVersion;
  cx.spawn(async cx=>{try{
   if(!current())return;
   const info=await approvalCall('inspect',args);
   if(!current())return;
   if(!validInfo(info)||!nonempty(info.request_hash)||info.request_hash!==this.liveAsk()?.requestHash)throw Error('The original request is not verified.');
   this.info=info;this.stage=info.stage??0;this.formVerified=true;this.error=null;
   this.prefix.set_value(info.suggested_prefix??'');await this.refreshPreview(cx,this.previewVersion);
  }catch(e){if(current())this.error=reason(e);}finally{if(!this.closed&&!this.originRetired&&this.originKey()===origin){this.loading=false;cx.notify();}}});
 }
 listLease(){const lane=this.lane;return {lane,token:lane?.authority(),mode:this.mode,origin:this.origin,space:props()?.space??''};}
 permitsList(lease){return !!lease&&this.listCurrent(lease.lane,lease.mode,lease.origin)&&lease.lane?.permits(lease.token);}
 refuseList(lease,cx,error){
  if(!this.permitsList(lease))return;
  if(error.storeChanged){lease.lane.dispose();this.lane=new RefreshLane(key([lease.origin,lease.mode,error.store]));this.rows=[];}
  const lane=this.lane;lane.unavailable(reason(error),d=>this.listChanged(lane,cx,d));
 }
 obsoleteList(lease,cx){if(lease&&this.listCurrent(lease.lane,lease.mode,lease.origin)){this.error='The displayed action is no longer verified. Refresh or use the current list.';cx.notify();}}
 async verifyList(lease,row=null,inspect=false){
  if(!this.permitsList(lease))throw Error('Approval list is no longer verified. Refresh before acting.');
  const good=lease.lane.good.data;
  if(row&&!good.rows.some(r=>same(r,row)))throw Error('The displayed row is no longer verified.');
  const fresh=await readList(lease.mode,lease.space,inspect?row.id:null);
  if(!this.permitsList(lease))throw Error('Approval list changed. Refresh before acting.');
  if(!same(fresh.store,good.store)){const error=Error('Approval store changed. Refresh before acting.');error.storeChanged=true;error.store=fresh.store;throw error;}
  if(row?!fresh.rows.some(r=>same(r,row)):fresh.revision!==good.revision||!same(fresh.rows,good.rows))throw Error('Approval list changed. Refresh before acting.');
  return fresh;
 }
 chooseHistory(row,cx,lease){
  if(this.busy)return;
  if(!this.permitsList(lease)){this.obsoleteList(lease,cx);return;}
  this.busy=true;cx.notify();cx.spawn(async cx=>{try{
   const fresh=await this.verifyList(lease,row,true);
   if(!this.permitsList(lease))return;
   if(fresh.infoError){this.error=fresh.infoError;return;}
   const info=fresh.info;
   if(['account','space','task','terminal'].some(k=>row[k]&&row[k]!==info.context[k])){this.error='The original history context could not be verified.';return;}
   // A return to the same history list requires new authority, even when
   // the rows have not changed. A retained pre-editor button stays obsolete.
   lease.lane.unavailable('History verification required when returning.',d=>this.listChanged(lease.lane,cx,d));
   this.historySelection={origin:lease.origin,space:lease.space,store:fresh.store,row,infoKey:key(info)};
   this.info=info;this.historyId=row.id;this.mode='history-grant';this.formVerified=true;this.invalidatePreview();
   this.scope='task';this.match='exact';this.hours=1;this.stage=info.stage??0;this.decision=['allow','deny'].includes(row.decision)?row.decision:'allow';
   this.prefix.set_value(info.suggested_prefix??'');this.error=null;await this.refreshPreview(cx,this.previewVersion);
  }catch(e){this.refuseList(lease,cx,e);}finally{this.busy=false;if(!this.closed)cx.notify();}});
 }
 backToHistory(cx){if(this.closed||this.originRetired||this.originKey()!==this.origin||this.mode!=='history-grant')return;this.invalidatePreview();this.mode='history';this.info=null;this.historySelection=null;this.formVerified=false;this.error=null;this.refreshList(cx);}
 listAction(command,row,lease,cx){
  if(this.busy)return;
  if(!this.permitsList(lease)){this.obsoleteList(lease,cx);return;}
  if(!(command==='revoke'&&lease.mode==='rules'&&row||command==='clear-history'&&lease.mode==='history'&&!row))return;
  this.busy=true;cx.notify();cx.spawn(async cx=>{try{
   await this.verifyList(lease,row);
   if(!this.permitsList(lease))return;
   // An action attempt retires all old row/clear handlers, even if the next
   // read happens to be equal. No mutation is retried by the read lane.
   lease.lane.unavailable('List verification required after action.',d=>this.listChanged(lease.lane,cx,d));
   const out=await approvalCall(command,row?['--id',row.id]:[]);
   if(!this.listCurrent(lease.lane,lease.mode,lease.origin))return;
   this.notice=out.reason??'';this.error=null;this.refreshList(cx);
  }catch(e){if(this.listCurrent(lease.lane,lease.mode,lease.origin)&&lease.lane.error==='List verification required after action.')this.error=reason(e);else this.refuseList(lease,cx,e);}finally{this.busy=false;if(!this.closed)cx.notify();}});
 }

 formArgs(){const history=this.mode==='history-grant';return [...(history?['--id',this.historyId]:this.args()),'--scope',this.scope,'--match',this.match,'--prefix',this.prefix.value(),'--hours',String(this.hours),'--decision',this.decision,...(this.info.stages?.length>1?['--stage',String(this.stage)]:[]),...(history?[]:['--respond','--hash',this.info.request_hash])];}
 formLease(){return {origin:this.origin,mode:this.mode,version:this.formVersion,previewVersion:this.previewVersion,info:this.info,selection:this.historySelection,requestArgs:this.mode==='grant'?this.args():null,args:this.formArgs()};}
 currentForm(lease){return !this.closed&&!this.originRetired&&this.originKey()===lease.origin&&this.origin===lease.origin&&this.mode===lease.mode&&this.info===lease.info&&this.historySelection===lease.selection&&this.formVersion===lease.version&&this.previewVersion===lease.previewVersion&&same(this.formArgs(),lease.args);}
 canSave(lease){return this.currentForm(lease)&&this.formVerified&&!this.previewing&&this.preview?.valid===true;}
 saveForm(lease,cx){
  if(this.busy)return;
  if(!this.canSave(lease)||lease.mode==='grant'&&permissionBlocked(this.progress(),'grant')){
   if(!this.closed&&this.originKey()===lease.origin&&this.mode===lease.mode){this.error='The displayed rule editor is no longer verified for saving.';cx.notify();}return;
  }
  this.busy=true;cx.notify();cx.spawn(async cx=>{
   let handed=false;
   try{
    if(!this.canSave(lease))return;
    if(lease.mode==='history-grant'){
     const sel=lease.selection;if(!sel)throw Error('History is no longer verified. Return to history and Refresh.');
     const fresh=await readList('history',sel.space,sel.row.id);
     if(!same(fresh.store,sel.store)||!fresh.rows.some(r=>same(r,sel.row))||key(fresh.info)!==sel.infoKey)throw Error('Historical rule context changed. Return to history and Refresh.');
    }else{
     const verified=await approvalCall('observe-request',lease.requestArgs);
     if(verified?.complete!==true||verified.partial||verified.request_hash!==lease.info.request_hash||!same(verified.context,lease.info.context))throw Error('The original request or context changed. Reopen the rule editor.');
    }
    if(!this.canSave(lease))return;
    const command=lease.mode==='history-grant'?'history-grant':'grant';
    if(command==='grant'){
     const ask=this.liveAsk();if(!ask||permissionBlocked(this.progress(),'grant'))return;
     handed=startNativePermission(ask,null,'grant',cx,async cx=>{
      try{
       if(!this.canSave(lease))throw Error('The rule editor changed before saving.');
       this.formVerified=false;
       const out=await approvalCall(command,lease.args);
       if(!this.closed&&!this.originRetired&&this.originKey()===lease.origin){this.notice=out.reason??'';this.error=null;if(out.pending_stages)this.load(cx);}
       return ['wait','saved'].includes(out.action)?'saved':'delivered';
      }catch(e){if(!this.closed&&!this.originRetired&&this.originKey()===lease.origin)this.error=reason(e);throw e;}
      finally{this.busy=false;}
     });
    }else{
     this.formVerified=false;
     await approvalCall(command,lease.args);
     if(this.currentForm(lease)){this.notice='Rule saved for future matching requests.';this.backToHistory(cx);}
    }
   }catch(e){if(this.currentForm(lease)){this.formVerified=false;this.error=reason(e);}}
   finally{if(!handed){this.busy=false;if(!this.closed)cx.notify();}}
  });
 }
 invalidatePreview(){this.previewVersion=(this.previewVersion??0)+1;this.previewing=true;this.preview=null;return this.previewVersion;}
 queuePreview(cx){if(this.closed||this.originRetired||this.origin!==this.originKey()||!this.info)return;const version=this.invalidatePreview();cx.notify();cx.spawn(async cx=>this.refreshPreview(cx,version));}
 async refreshPreview(cx,version=this.invalidatePreview()){
  const origin=this.origin,mode=this.mode;
  const current=()=>!this.closed&&!this.originRetired&&origin===this.originKey()&&mode===this.mode&&version===this.previewVersion;
  if(!current()||!this.info)return;
  const history=mode==='history-grant';
  try{const out=await approvalCall(history?'history-preview':'preview',[...(history?['--id',this.historyId]:this.args()),'--match',this.match,'--prefix',this.prefix.value(),...(this.info.stages?.length>1?['--stage',String(this.stage)]:[]),...(!history&&this.info.request_hash?['--hash',this.info.request_hash]:[])]);if(current()){if(!record(out)||typeof out.valid!=='boolean'||out.partial||out.valid&&!text(out.coverage))throw Error('Incomplete rule coverage preview.');this.preview=out;this.previewReadError=false;}}
  catch(e){if(current()){this.preview={valid:false,error:reason(e)};this.previewReadError=true;}}
  if(current()){this.previewing=false;cx.notify();}
 }
 chooseStage(stage,cx){this.stage=stage;this.info.words=this.info.stages[stage];this.info.prefix_available=this.info.stage_prefix_available?.[stage]??Boolean(this.info.words);if(this.match==='prefix'&&!this.info.prefix_available)this.match='exact';this.prefix.set_value(this.info.stage_prefixes?.[stage]??'');if(this.match==='exact'&&!this.info.stage_exact?.[stage])this.scope='task';this.queuePreview(cx);}

 render(cx){const p=props()??{},t=theme(),origin=this.originKey();
  // If the host gives a retained copy different overlay props, retire its
  // authority even if the scope changes back before a Refresh is pressed.
  if(this.origin!==origin&&!this.originRetired){
   this.originRetired=true;this.lane?.dispose();this.lane=null;this.rows=[];this.info=null;this.historySelection=null;
   this.formVerified=false;this.loading=false;this.invalidatePreview();
  }
  const current=this.origin===origin&&!this.originRetired;
  const mode=current?this.mode:p.mode??'rules',isList=listMode(mode),lane=current&&this.listMode===mode?this.lane:null;
  const lease=isList&&lane?this.listLease():null,enabled=this.permitsList(lease)&&!this.busy,rows=lane?this.rows:[];
  const status=lane?.status??{phase:'pending',hasGood:false,manual:false};
  const detail=isList?refreshDetail('approval-list-read',[{key:mode,label:mode==='history'?'History':'Rules',...status}],t):null;
  const refresh=(_e,cx)=>{cx.stop_propagation();if(this.originKey()===origin)this.refreshList(cx,true);};
  return v_flex().id('approval-manager').track_focus(this.handle).size_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground)
  .on_key_down(e=>{if(e.key==='escape'&&this.originKey()===origin)closeOverlay(p.overlay);})
  .child(h_flex().items_center().gap(10).child(div().flex_1().font_semibold().text_size(17).child(mode==='history-grant'?'Create rule from history':mode==='grant'?'Remember this approval':mode==='history'?'Approval history':'Execution rules'))
    .child(button('approval-close','×',{kind:'plain',onClick:()=>{if(this.originKey()===origin)closeOverlay(p.overlay);}})))
  .when(!isList&&current&&this.loading,el=>el.child(div().text_color(t.dim).child('Loading…')))
  .when(mode==='grant'&&current&&!!this.liveAsk(),el=>el.child(div().text_size(12).text_color(t.muted).child(permissionFeedback(this.progress(),'decision'))))
  .when(current&&Boolean(this.error),el=>el.child(div().p(8).text_size(12).text_color(t.blocked).child(this.error)))
  .when(current&&Boolean(this.notice),el=>el.child(div().text_size(12).text_color(t.muted).child(this.notice)))
  .when(!isList&&current&&Boolean(this.info),el=>el.child(this.grantForm(t,cx)))
  .when(!isList&&!current,el=>el.child(div().text_color(t.dim).child('Approval context changed. Reopen the editor.')))
  .when(isList,el=>el
   .child(h_flex().gap(8).child(refreshButton('approval-refresh',mode==='history'?'Refresh approval history':'Refresh execution rules',t,refresh,(e,cx)=>{if(e.key==='enter'||e.key==='space'||e.key===' '){cx.stop_propagation();refresh(e,cx);}}))
    .when(mode==='history',el=>el.child(button('approval-clear-history','Clear history',{kind:'plain',disabled:!enabled,onClick:(_e,cx)=>this.listAction('clear-history',null,lease,cx)}))))
   .when(!!detail,el=>el.child(detail))
   .when(mode==='history',el=>el.child(div().text_size(11).text_color(t.dim).child('Past decisions · saving a future rule does not answer the original request.')))
   .when(mode==='rules'&&!!lane?.good?.data.expired,el=>el.child(div().text_size(11).text_color(t.dim).child(`${lane.good.data.expired} expired ${lane.good.data.expired===1?'rule':'rules'} omitted; stored rules unchanged by refresh.`)))
   .child(v_flex().id('approval-rows').flex_1().min_h(0).overflow_y_scroll().gap(8)
    .children(rows.map((row,i)=>v_flex().id(`approval-row-${row.id}`).p(10).gap(5).rounded(7).border_1().border_color(t.border)
     .child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).text_size(12).child(mode==='history'?`${approvalDecision(row)} · ${row.command}`:approvalRuleTitle(row)))
      .when(mode==='history',el=>el.child(button(`history-rule-${i}`,'Create rule…',{kind:'plain',disabled:!enabled,onClick:(_e,cx)=>this.chooseHistory(row,cx,lease)})))
      .when(mode==='rules',el=>el.child(button(`revoke-${i}`,row.scope==='global'?'Revoke everywhere':'Revoke',{kind:'plain',disabled:!enabled,onClick:(_e,cx)=>this.listAction('revoke',row,lease,cx)}))))
     .child(div().text_size(11).text_color(t.dim).child(mode==='history'?`${row.account??''} · ${row.task||row.space||'Account'}`:approvalRuleScope(row)))
     .child(div().text_size(11).text_color(t.dim).child(mode==='history'?`${approvalOrigin(row)} · ${row.reason??''}`:`${row.expires&&row.expires<=Date.now()/1000?'Expired · ':''}${approvalRuleLifetime(row)} · ${row.tool} · ${row.match}`))))
    .when(lane?.phase==='ready'&&!rows.length,el=>el.child(div().p(10).text_color(t.dim).child(mode==='history'?'No approval decisions recorded yet.':'No saved execution rules. Use Create rule… on a permission card.')))));}
 grantForm(t,cx){const lease=this.formLease(), edit=()=>this.currentForm(lease)&&!this.busy;const pipeline=this.info.stages?.length>1,exactStage=this.info.stage_exact?.[this.stage]??Boolean(this.info.words),wide=this.match==='prefix'&&Boolean(this.info.words)||this.match==='exact'&&exactStage||this.match==='tool',future=this.match==='prefix'&&this.info.future_only;return v_flex().id('approval-grant-form').flex_1().min_h(0).overflow_y_scroll().gap(12)
   .when(this.mode==='history-grant',el=>el.child(button('approval-history-back','‹ History',{kind:'plain',onClick:(_e,cx)=>{if(this.currentForm(lease))this.backToHistory(cx);}})))
   .when(!this.formVerified||this.previewReadError||this.mode==='grant'&&this.progress()?.closed,el=>el.child(div().text_size(12).text_color(t.blocked).child('Last inspected context · not verified for saving. Reopen the editor to try again.')))
   .child(div().text_size(12).text_color(t.dim).child(this.info?.context.account??''))
   .child(div().text_size(12).child(this.info?.command??''))
   .child(div().text_size(12).child(`Tool: ${approvalToolName(this.info.tool)}`))
   .when(Boolean(this.info.tool?.startsWith('mcp__')),el=>el.child(div().text_size(11).text_color(t.dim).child(this.info.tool)))
   .child(div().text_size(11).text_color(t.dim).child(`Folder: ${this.info?.context.cwd??''}`))
   .when(Boolean(this.info.boundary),el=>el.child(div().text_size(12).text_color(t.muted).child(this.info.boundary)))
   .when(pipeline,el=>el.child(v_flex().gap(6)
    .child(div().text_size(12).child('Choose a component command. Every command needs an allow rule, including conditional branches. Any matching deny wins.'))
    .children(this.info.stages.map((words,i)=>button(`approval-stage-${i}`,`${i===this.stage?'Selected · ':''}Command ${i+1}: ${this.info.stage_commands?.[i]??words.join(' ')}`,{kind:i===this.stage?'primary':'secondary',onClick:(_e,cx)=>{if(edit())this.chooseStage(i,cx);}})))))
   .when(Boolean(this.info.operators?.length),el=>el.child(div().text_size(11).text_color(t.dim).child(`Chain operators: ${this.info.operators.map(op=>op==='\n'?'newline':op).join(' → ')}`)))
   .child(segmented('approval-match',this.info.words?[['exact',exactStage?'Exact command':'Exact payload for this task'],...(this.info.prefix_available!==false?[['prefix','Starting with…']]:[])]:[['exact','Exact payload for this task'],...(this.info.tool_wide?[['tool','This tool · any arguments']]:[])],this.match,(v,_e,cx)=>{if(!edit())return;this.match=v;if(v==='exact'&&!exactStage)this.scope='task';this.queuePreview(cx);}))
   .when(this.match==='prefix',el=>el.child(Input.new(this.prefix).w_full()))
   .child(div().id('approval-coverage').text_size(12).text_color(this.preview?.valid===false?t.blocked:t.muted).child(this.previewing?'Checking rule coverage…':this.preview?.error??this.preview?.coverage??'Choose a match to preview coverage.'))
   .when(future,el=>el.child(div().text_size(12).child('Save this literal prefix for future matching requests. Other actions in the current request still need approval; any matching deny wins.')))

   .child(segmented('approval-scope',wide?RULE_SCOPES:RULE_SCOPES.slice(0,1),this.scope,(v,_e,cx)=>{if(!edit())return;this.scope=v;this.formVersion++;cx.notify();}))
   .child(segmented('approval-expiry',RULE_LIFETIMES,this.hours,(v,_e,cx)=>{if(!edit())return;this.hours=v;this.formVersion++;cx.notify();}))
   .child(segmented('approval-rule-decision',[['allow','Allow matching requests'],['deny','Deny matching requests']],this.decision,(v,_e,cx)=>{if(!edit())return;this.decision=v;this.formVersion++;cx.notify();}))
   .child(div().text_size(11).text_color(t.dim).child(this.scope==='global'?'Global / Everywhere applies across accounts, spaces and folders on this computer. Scoped denies still win. Sandbox and managed restrictions still apply.':'This rule keeps the original account and folder boundary, plus the selected task/session or space.'))
   .when(this.match==='tool',el=>el.child(div().text_size(12).child('Any arguments allows or denies all input variants of this exact tool identity. Other names and namespaces do not match.')))
   .child(div().text_size(11).text_color(t.dim).child('In inherited Ask me mode, saving activates Approved rules for this task/session for at most one day, or the rule’s shorter lifetime. Configured Assistant and Codex review modes and explicit task/session choices are kept. Forever keeps the rule, not the activation. Global, space and role defaults stay unchanged.'))
   .when(this.mode==='history-grant',el=>el.child(div().text_size(12).text_color(t.muted).child('Applies to future matching requests. Saving does not rerun or answer the original action.')))
   .child(button('approval-save-rule',this.busy?'Saving…':this.mode==='history-grant'||future?'Save rule for future requests':pipeline?'Save command rule and check chain':'Save rule and check this request',{kind:'primary',disabled:this.busy||!this.canSave(lease)||(this.mode==='grant'&&permissionBlocked(this.progress(),'grant')),onClick:(_e,cx)=>this.saveForm(lease,cx)}));}
 close(){this.closed=true;this.lane?.dispose();this.invalidatePreview();this.prefix?.release();dropKeys(this.holder);}
}
