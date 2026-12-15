import { catalogCapabilities } from "./core/agent-catalog.js";
import { div } from 'gpui-kit';
import { v_flex, h_flex, TextareaState, Textarea } from 'gpui-base';
import { segmented, button } from './ui.js';
import { APPROVAL_MODES, approvalDialog } from './approval.js';
const DEFAULT='Approve only reversible local work inside the stated project that is necessary for the user’s task. Ask me about publishing, deployment, financial actions, credential access, destructive data changes, changes outside the project, or unclear intent.';
const value=(view,key,fallback)=>view.chain('approvals',key).find(x=>x.value!==undefined&&x.value!==null)?.value??fallback;
export function approvalsInit(view,cx){
 view.approvalBox=TextareaState.new({placeholder:DEFAULT});view.approvalBox.set_auto_grow(3,8);view.approvalGeneration=0;
 view.approvalBox.on('change',(_e,cx)=>{if(view.approvalBoxScope!==(view.scope??'everywhere'))return;if(view.approvalBox.value().trim()===String(value(view,'policy','')).trim())return;const gen=++view.approvalGeneration,scope=view.scope;cx.timer.after(600,cx=>{if(gen!==view.approvalGeneration||scope!==view.scope)return;view.set('approvals','policy',view.approvalBox.value().trim()||null,cx);});});
}
export function approvalsSection(view,t,cx,profiled=false){
 const key=view.scope??'everywhere',rawPolicy=value(view,'policy',''),policy=typeof rawPolicy==='string'?rawPolicy:'';
 if(view.approvalScope!==key){view.approvalScope=key;view.approvalGeneration++;cx.timer.after(0,cx=>{if((view.scope??'everywhere')!==key)return;view.approvalBox.set_value(policy);view.approvalBoxScope=key;cx.notify();});}
 const capable=field=>catalogCapabilities(view.data?.catalog,view.roles?.[field]?.sel).nativeReview===true;
 const roles=['coordinator','feature','worker','reviewer'];
 const choices=(field,inherit=false)=>segmented(`approval-mode-${field}`,[...(inherit?[['inherit','Default']]:[]),...APPROVAL_MODES.map(([id,label])=>[id,label,{disabled:id==='codex-review'&&(field==='mode'?!roles.some(capable):!capable(field))}])],value(view,field,inherit?'inherit':'manual'),(mode,_e,cx)=>view.set('approvals',field,mode,cx));
 const effective=field=>value(view,field,'inherit')==='inherit'?value(view,'mode','manual'):value(view,field,'inherit');
 const unsupported=roles.filter(field=>effective(field)==='codex-review'&&!capable(field));
 return v_flex().gap(4)
  .child(div().pt(18).pb(6).text_size(15).font_semibold().child('Approvals'))
  .when(!profiled,el=>el
    .child(view.row(t,'Default approval mode','Separate from execution Permissions. Ask me pauses saved rules; choosing Allow for this task activates its grants only.',choices('mode'),view.scoped('approvals','mode')))
    .children([['coordinator','Assistant'],['feature','Features'],['worker','Workers'],['reviewer','Reviewer']].map(([field,label])=>view.row(t,`${label} approvals`,'Inherit the default or choose how this role’s permission requests are resolved.',choices(field,true),view.scoped('approvals',field))))
    .when(unsupported.length>0,v=>v.child(div().text_size(11).text_color(t.dim).child(`Native Auto-review is unavailable for: ${unsupported.join(', ')}. Saved rules still apply; unmatched requests need your decision.`)))
    .child(view.row(t,'Review policy','What the independent reviewer is allowed to approve. Unknown or unclear actions should reach you.',null,view.scoped('approvals','policy'),Textarea.new(view.approvalBox).w_full())))
  .child(h_flex().gap(8).py(10)
    .child(button('approval-rules','Manage rules…',{onClick:()=>approvalDialog('rules',null,view.scope)}))
    .child(button('approval-history','Approval history…',{onClick:()=>approvalDialog('history',null,view.scope)})))
  .child(div().text_size(11).text_color(t.dim).child('Rules and history are local to this computer. Global / Everywhere rules cross accounts and folders; other scopes keep those boundaries. Independent review starts a separate Reviewer using this space’s Reviewer settings, not an existing Assistant. If review cannot decide, the request returns to you. Native Auto-review uses the selected installation’s verified capability on new or restarted agents. Unsupported agents use saved rules, then ask you; no other account is chosen. Autopilot is independent.'));
}

export function approvalsFlush(view){
 if(!view.approvalBox||view.approvalBoxScope!==(view.scope??'everywhere'))return Promise.resolve();
 const text=view.approvalBox.value().trim(),scope=view.scope,current=String(value(view,'policy','')).trim();
 if(text===current)return Promise.resolve();
 view.approvalGeneration++;
 return view.apply(next=>{const target=view.target(next,scope);if(text)target.approvals={...(target.approvals??{}),policy:text};else view.drop(target,'approvals','policy');});
}
