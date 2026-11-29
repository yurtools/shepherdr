import { appHome } from 'herdr';
import { approvalCall, approvalDialog } from './approval.js';
import { requestHash } from './core/asks.js';
const args=ask=>['--request',`${appHome()}/data/chat-asks/req/${ask.id}.json`,...(ask.terminal?['--terminal',ask.terminal]:[])];
export function adviceControl(ask,host){
 const bound={...ask,requestHash:ask.requestHash??requestHash(ask.req ?? null),terminal:ask.terminal??host.terminal?.(),machine:ask.machine??host.machine?.()};
 return {id:`ask-advice-${ask.id}`,label:'Advice',permissionAction:'advice',look:'secondary',disabled:Boolean(bound.machine)||['processing','pending','ready'].includes(ask.approval?.advice?.state),fn:cx=>host.startPermission(ask,'advice',cx,()=>approvalCall('advice',[...args(bound),'--hash',requestHash(ask.req)]).then(()=> 'delivered'))};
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
