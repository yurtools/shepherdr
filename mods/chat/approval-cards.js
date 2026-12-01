import { appHome } from 'herdr';
import { approvalCall, approvalDialog } from './approval.js';
import { requestHash } from './core/asks.js';
import { toast } from './ui.js';
const args=ask=>['--request',`${appHome()}/data/chat-asks/req/${ask.id}.json`,...(ask.terminal?['--terminal',ask.terminal]:[])];
export function adviceControl(ask,host){
 const bound={...ask,requestHash:ask.requestHash??requestHash(ask.req ?? null),terminal:ask.terminal??host.terminal?.(),machine:ask.machine??host.machine?.()};
 return {id:`ask-advice-${ask.id}`,label:'Advice',permissionAction:'advice',look:'secondary',disabled:Boolean(bound.machine)||['processing','pending','ready'].includes(ask.approval?.advice?.state),fn:cx=>host.startPermission(ask,'advice',cx,()=>approvalCall('advice',[...args(bound),'--hash',requestHash(ask.req)]).then(()=> 'delivered'))};
}
// Cancellation binds the *attempt* as well as the exact original request.
const cancelling = new Set();
export function cancelAdviceControl(ask,host){
 const advice=ask.approval?.advice, attempt=advice?.attempt;
 const bound={...ask,terminal:ask.terminal??host.terminal?.(),machine:ask.machine??host.machine?.()};
 const independent=['worker','independent'].includes(advice?.source);
 const legacy=advice && !independent;
 const disabled=Boolean(bound.machine)||!independent||!['processing','pending'].includes(advice?.state);
 return {id:`ask-stop-advice-${ask.id}`,label:legacy?'Stop advice wait':'Cancel advice',look:'link',
  permissionAction:'stopAdvice',independent:!legacy,disabled,fn:cx=>{
   if(legacy){host.stopAdvice?.(ask);cx.notify();return;}
   if(disabled||cancelling.has(attempt))return;
   cancelling.add(attempt);
   return cx.spawn(async cx=>{
    try{await approvalCall('cancel-advice',[...args(bound),'--hash',requestHash(ask.req),'--attempt',attempt]);}
    catch{toast({title:'Advice cancellation not confirmed',body:'Refresh the request or try cancelling again.',level:'alert'});}
    finally{cancelling.delete(attempt);cx.notify();}
   });
  }};
}
export function rememberedControls(ask,host){
 if(ask.words?.kind!=='permission'||ask.words?.unread)return[];
 const bound={...ask,requestHash:ask.requestHash??requestHash(ask.req ?? null),terminal:ask.terminal??host.terminal?.(),machine:ask.machine??host.machine?.()};
 const action=(command,extra,cx)=>host.startPermission(ask,command,cx,async()=>{
  const out=await approvalCall(command,[...args(bound),'--hash',requestHash(ask.req),...extra]);
  return command==='grant'&&['wait','saved'].includes(out.action)?'saved':'delivered';
 });
 return [
  {id:`ask-task-${ask.id}`,label:'Allow for this task',permissionAction:'grant',look:'secondary',disabled:Boolean(bound.machine),fn:cx=>action('grant',['--task-grant','--respond'],cx)},
  // The authoritative inspector chooses shell stages, exact payload, or an
  // explicitly named tool. Never infer Bash from an arbitrary input.command.
  {id:`ask-rule-${ask.id}`,label:'Create rule…',permissionAction:'grant',look:'secondary',disabled:Boolean(bound.machine),fn:()=>approvalDialog('grant',bound)},
  {id:`ask-review-${ask.id}`,label:'Ask Assistant',permissionAction:'review',look:'secondary',disabled:Boolean(bound.machine)||['processing','assistant'].includes(ask.approval?.state),fn:cx=>action('review',[],cx)},
 ];
}
export function recordPermission(ask,text,host,cx){
 if(ask.words?.kind!=='permission'||ask.machine)return;
 let decision;try{decision=JSON.parse(text).hookSpecificOutput?.decision?.behavior;}catch{return;}
 if(!['allow','deny'].includes(decision))return;
 const bound={...ask,requestHash:ask.requestHash??requestHash(ask.req ?? null),terminal:ask.terminal??host.terminal?.()};
 cx.spawn(async()=>{try{await approvalCall('record',[...args(bound),'--decision',decision,'--reason','Decided by the person in Chat']);}catch{}});
}
