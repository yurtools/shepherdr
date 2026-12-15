// Versioned owner admission for existing managed role launch adapters. A
// controller must never treat a missing/old helper as permission to launch.
// Attempts are independent and only reserve an explicitly named target.
import { remoteConnection } from './remote-session.js';

export const ADMISSION_VERSION = 1;
export const ADMISSION_MODE = 'scoped';
export const ADMISSION_UNAVAILABLE = 'The owner has no compatible managed admission helper. No agent was started.';
// The owner already supplies the machine identity. A space Assistant has one
// identity even before the native controller allocates its random view slot.
export const roleAdmissionScope = (space,slot,role='coordinator') => `role:${String(space??'').split('/').pop()}:${role==='coordinator'?'coordinator':slot}`;
const BOOT = 'exec "$HOME/.local/bin/herdr-task" reboot-admission "$1"';

/** @param {(argv:string[],on:string|null)=>Promise<any>} invoke */
export async function admissionCall(invoke, machine, owner, fields) {
  const r = await invoke(['sh','-c',BOOT,'managed-admission',JSON.stringify({version:ADMISSION_VERSION,admissionMode:ADMISSION_MODE,...(owner?{owner}:{}),...fields})],machine??null);
  let out;
  try { out=JSON.parse(r.stdout); } catch {}
  if(out?.version!==ADMISSION_VERSION||out.admissionMode!==ADMISSION_MODE)throw new Error(ADMISSION_UNAVAILABLE);
  if(r.code||out.error)throw new Error(typeof out.error==='string'?out.error:ADMISSION_UNAVAILABLE);
  if(typeof out.owner!=='string'||!out.owner||owner&&out.owner!==owner)throw new Error(ADMISSION_UNAVAILABLE);
  return out;
}

/** Claim before any mutation; the final launch is executed on that same
 * owner, not sent through a possibly changed machine route. Never replay an
 * ambiguous request. A controller crash retains only this attempt.
 * @param {{hc:Function,invoke:(argv:string[],on:string|null)=>Promise<any>}} io
 * @param {{machine?:string|null,kind:string,lane?:string|null,born?:number,pending?:boolean,epoch?:number,terminal?:string,created?:number,scope?:string}} spec
 * @param {(permit:any)=>Promise<any>} work
 */
export async function withOwnerAdmission(io,spec,work) {
  const machine=spec.machine??null;
  const link=machine?await remoteConnection(io.hc,`${machine}/t0`):null;
  const call=async(fields,owner=link?.id??null)=>{
    if(link && JSON.stringify(await remoteConnection(io.hc,`${machine}/t0`))!==JSON.stringify(link))
      throw new Error(ADMISSION_UNAVAILABLE);
    return admissionCall(io.invoke,machine,owner,fields);
  };
  let state=await call({op:'status'});
  // Only the local owner may reconcile startup. A linked caller never
  // requests a gate change on its peer, even when the peer is offline/held.
  // The owner independently verifies its existing core generation.
  if(!machine&&(state.hold||spec.lane&&state.automaticPending?.length))
    state=await call({op:'startup'},state.owner);
  if(!Number.isInteger(state.epoch)||state.epoch<0)throw new Error(ADMISSION_UNAVAILABLE);
  if(state.hold)throw new Error('This machine is preparing for reboot. Managed starts are held.');
  if(spec.epoch!==undefined&&spec.epoch!==state.epoch)throw new Error('This pending managed intent predates preparation. Retry it deliberately.');
  const fields={op:'claim',kind:spec.kind,epoch:state.epoch,...(spec.scope?{scope:spec.scope}:{}),...(spec.pending?{pending:true}:{}),...(spec.lane?{lane:spec.lane}:{}),...(spec.born!==undefined?{born:spec.born}:{}),...(spec.terminal!==undefined?{terminal:spec.terminal,created:spec.created}:{})};
  const claim=await call(fields,state.owner);
  if(typeof claim.token!=='string'||!claim.token)throw new Error(ADMISSION_UNAVAILABLE);
  let invoked=false, received=false, failed=false;
  const request=fields=>call({...fields,token:claim.token},claim.owner);
  const permit={
    owner:claim.owner, epoch:state.epoch,
    run:async argv=>{
      if(invoked)throw new Error('This managed dispatch was already attempted.');
      invoked=true;
      const out=await request({op:'dispatch',argv});
      if(!out.result||typeof out.result.code!=='number')throw new Error(ADMISSION_UNAVAILABLE);
      received=true;
      return out.result;
    },
    // Existing local delayed first-send, not a new delivery/stop API.
    effect:async fn=>{
      if(invoked)throw new Error('This managed dispatch was already attempted.');
      invoked=true;
      await request({op:'first-effect',phase:'dispatching'});
      const r=await fn();
      if(!r||r.code!==0)throw new Error('The first message could not be confirmed. Inspect the conversation before retrying.');
      await request({op:'first-effect',phase:'receipted'});
      received=true;
      return r;
    }
  };
  try {return await work(permit);}
  catch(e){failed=true;throw e;}
  finally{
    try{await request({op:'finish',outcome:invoked&&(!received||failed)?'uncertain':'settled'});}
    catch(e){if(!failed)throw e;} // lost finish is unknown, never a retry
  }
}
