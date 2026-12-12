import { useEffect, useRef, useState } from 'react'
import type { AgentCatalog } from '@shared/agent-catalog.ts'
import type { AgentPick } from '@shared/types.ts'
import { catalogCapabilities } from '@core/agent-catalog.js'
import { act, useSnap } from '../kernel.ts'

const ROLES=[['coordinator','Assistant'],['feature','Features'],['worker','Workers'],['reviewer','Reviewer']] as const
const MODES=[['manual','Ask me'],['rules','Approved rules'],['assistant','Independent review'],['codex-review','Native Auto-review']] as const
type State={catalog:AgentCatalog;readOnly:boolean;approvals:{values:Record<string,string>;own:Record<string,boolean>;policy:string;roles:Record<string,AgentPick|null>;profileName?:string|null};defaults?:AgentPick|null}
export function ApprovalSettings({level,roleKey}:{level:string;roleKey:string}){
  const snap=useSnap(),place=snap?.places.find(p=>p.id===level),machine=place&&place.machine!==snap?.host?place.machine:null
  const owner=machine?snap?.machines.find(m=>m.machine===machine)?.coreId:undefined
  const [data,setData]=useState<State|null>(null),[policy,setPolicy]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const generation=useRef(0), pending=useRef(false), policyDirty=useRef(false), scopeStamp=useRef('')
  const read=async(g:number)=>{
    const r=await act({type:'role-info',level,owner} as never) as any
    if(g!==generation.current)return
    if(!r?.ok||r.level!==level||(machine&&r.owner!==owner)||!r.approvals)throw new Error(r?.error??'The selected approval scope changed.')
    setData(r);if(!policyDirty.current)setPolicy(r.approvals.policy)
  }
  useEffect(()=>{
    const g=++generation.current,scope=JSON.stringify([level,owner,machine]);
    if(scopeStamp.current!==scope){scopeStamp.current=scope;policyDirty.current=false;}
    pending.current=false;setBusy(false);setData(null);setError('');
    if(machine&&!owner){setError('The selected machine is offline.');return;}
    const refresh=()=>{if(!pending.current)void read(g).catch(e=>{if(g===generation.current)setError(e.message)})};
    refresh();window.addEventListener('shep-agent-catalog-changed',refresh);
    return()=>{generation.current++;window.removeEventListener('shep-agent-catalog-changed',refresh)};
  },[level,owner,machine,roleKey])
  const save=async(field:string,value:string|null)=>{
    if(!data||data.readOnly||data.approvals.profileName||pending.current)return
    pending.current=true;setBusy(true);setError('')
    const g=generation.current
    try{
      const r=await act({type:'setting',key:'approvals.'+field,value,place:level,owner} as never) as any
      if(g!==generation.current)return
      if(!r?.ok)throw new Error(r?.error??'Approval settings were not saved.')
      if(field==='policy')policyDirty.current=false;await read(g)
    }catch(e){if(g===generation.current)setError((e as Error).message)}
    finally{if(g===generation.current){pending.current=false;setBusy(false)}}
  }
  const capable=(role:string)=>catalogCapabilities(data?.catalog,data?.approvals.roles[role]??(role==='reviewer'?null:data?.defaults)).nativeReview===true
  const value=(role:string)=>data?.approvals.values[role]??(role==='mode'?'manual':'inherit')
  const unsupported=ROLES.filter(([r])=>(value(r)==='inherit'?value('mode'):value(r))==='codex-review'&&!capable(r))
  return <section className="flex flex-col gap-3 rounded-row border border-line p-3">
    <h3 className="font-semibold">Approval modes</h3>
    <p className="text-xs text-fg3">Separate from execution Permissions. Native Auto-review is available only on a verified installation; unsupported roles use saved rules, then ask you. Independent review uses the space’s configured Reviewer.</p>
    {error?<p role="alert" className="text-sm text-need-fg">{error}</p>:null}
    {!data?<p className="text-xs text-fg3">Approval capabilities not verified.</p>:data.readOnly?<p className="text-xs text-fg3">This owner keeps its own approval settings. View or edit those settings on that machine.</p>:data.approvals.profileName?<p className="text-xs text-fg3">Configured by {data.approvals.profileName}. Edit its approval modes in Herdr under Agents → Profiles.</p>:<>
      {[['mode','Default'],...ROLES].map(([role,label])=><div key={role} className="flex items-center gap-2">
        <label className="flex-1 text-sm">{label}</label>
        <select aria-label={label+' approval mode'} disabled={busy||data.readOnly} className="min-w-0 rounded-row border border-line bg-bg px-2 py-1 text-sm" value={value(role)} onChange={e=>void save(role,e.target.value)}>
          {role!=='mode'?<option value="inherit">Inherit default</option>:null}
          {MODES.map(([id,label])=><option key={id} value={id} disabled={id==='codex-review'&&!(role==='mode'?ROLES.some(([r])=>capable(r)):capable(role))}>{label}</option>)}
        </select>
        {level!=='all'&&data.approvals.own[role]?<button type="button" className="text-xs text-accent" disabled={busy||data.readOnly} onClick={()=>void save(role,null)}>Reset</button>:null}
      </div>)}
      {unsupported.length?<p className="text-xs text-fg3">Native Auto-review unavailable for {unsupported.map(([,label])=>label).join(', ')}. Unmatched requests return to you.</p>:null}
      <label className="text-sm">Independent review policy<textarea className="mt-1 min-h-24 w-full rounded-row border border-line bg-bg p-2 text-sm" value={policy} disabled={busy||data.readOnly} onChange={e=>{policyDirty.current=true;setPolicy(e.target.value)}} /></label>
      <button type="button" className="self-start rounded-row border border-line px-3 py-1.5 text-sm disabled:opacity-40" disabled={busy||data.readOnly||policy===data.approvals.policy} onClick={()=>void save('policy',policy.trim()||null)}>Save policy</button>
    </>}
  </section>
}
