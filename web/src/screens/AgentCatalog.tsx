import { useEffect, useRef, useState } from 'react'
import type { Account, AgentAdapter, AgentCatalog, Installation } from '@shared/agent-catalog.ts'
import { act } from '../kernel.ts'

type InstallDraft={id:string;name:string;agent:AgentAdapter;executable:string;enabled:boolean}
type AccountDraft={id:string;name:string;agent:AgentAdapter;installation:string;home:string;enabled:boolean}
const installDraft=(x?:Installation):InstallDraft=>x?{id:x.id,name:x.name,agent:x.agent,executable:x.executable,enabled:x.enabled}:{id:'',name:'',agent:'codex',executable:'codex',enabled:true}
const accountDraft=(x?:Account,i?:Installation):AccountDraft=>x?{id:x.id,name:x.name,agent:x.agent,installation:x.installation,home:x.home,enabled:x.enabled}:{id:'',name:'',agent:i?.agent??'codex',installation:i?.id??'',home:'',enabled:true}
const provider=(a:string)=>a==='codex'?'Codex':a==='claude'?'Claude Code':a
const input='w-full min-w-0 rounded-row border border-line bg-bg px-2 py-1.5 text-sm'
const button='press-dim rounded-row border border-line px-2 py-1.5 text-sm hover:bg-hover disabled:opacity-40'
const state=(x:{available:boolean;enabled:boolean})=>!x.enabled?'Disabled':x.available?'Available':'Unavailable'
const capText=(x:Installation)=>[x.capabilities.managed?'Managed Chat':'Not verified for managed use',x.capabilities.nativeReview?'Native Auto-review':'No verified Native Auto-review',(x.probe?.fresh?x.probe.version:x.version)].filter(Boolean).join(' · ')

/** Explicit user-authored catalog edits only; never runs a provider task or reads/login credentials. */
export function AgentCatalogPanel(){
  const [catalog,setCatalog]=useState<AgentCatalog|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [installation,setInstallation]=useState<InstallDraft|null>(null),[account,setAccount]=useState<AccountDraft|null>(null)
  const [editInstall,setEditInstall]=useState(false),[editAccount,setEditAccount]=useState(false)
  const alive=useRef(false),pending=useRef(false)
  const call=async(operation:string,payload?:unknown)=>{
    if(pending.current)return false
    pending.current=true;setBusy(true);setError('')
    try{
      const r=await act({type:'agent-catalog',operation,payload} as never) as {ok:boolean;catalog?:AgentCatalog;error?:string}
      if(!alive.current)return false
      if(!r.ok||!r.catalog){setError(r.error??'The machine-local catalog could not be read.');return false}
      setCatalog(r.catalog);if(operation!=='list')window.dispatchEvent(new Event('shep-agent-catalog-changed'));return true
    }catch(e){if(alive.current)setError((e as Error).message);return false}
    finally{pending.current=false;if(alive.current)setBusy(false)}
  }
  useEffect(()=>{alive.current=true;void call('list');return()=>{alive.current=false}},[])
  return <section className="flex flex-col gap-3 rounded-row border border-line p-3">
    <div className="flex items-center gap-2"><h3 className="flex-1 font-semibold">Managed agent installations and accounts</h3><button type="button" className={button} disabled={busy} onClick={()=>void call('list')}>Refresh</button></div>
    <p className="text-xs text-fg3">Machine-local catalog. Executable metadata is verified only when you request it. Account directories and credentials stay on this machine; editing or disabling an entry never restarts an existing session.</p>
    {error?<p role="alert" className="text-sm text-need-fg">{error}</p>:null}
    {!catalog?<p role="status" className="text-sm text-fg3">{busy?'Loading…':'Catalog unavailable'}</p>:<>
      <h4 className="font-medium">Installations</h4>
      {catalog.installations.map(i=><div key={i.id} className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
        <div className="min-w-48 flex-1"><div className="font-medium">{i.name} · {provider(i.agent)}</div><div className="break-all text-xs text-fg3">{i.executable} · {state(i)} · {capText(i)}</div></div>
        <button type="button" className={button} disabled={busy||!i.enabled} onClick={()=>void call('probe',{id:i.id})}>Verify</button>
        <button type="button" className={button} disabled={busy} onClick={()=>{setEditInstall(true);setInstallation(installDraft(i));setAccount(null)}}>Edit</button>
        <button type="button" className={button} disabled={busy||!i.enabled} onClick={()=>void call('disable-installation',{id:i.id})}>Disable</button>
      </div>)}
      <button type="button" className={button+' self-start'} disabled={busy} onClick={()=>{setEditInstall(false);setInstallation(installDraft());setAccount(null)}}>Add installation</button>
      {installation?<form className="grid gap-2 rounded-row bg-well p-3" onSubmit={async e=>{e.preventDefault();if(!editInstall&&catalog.installations.some(i=>i.id===installation.id)){setError('That installation ID already exists. Edit it explicitly.');return;}if(await call('save-installation',installation))setInstallation(null)}}>
        <label className="text-xs">ID<input className={input} required disabled={editInstall} value={installation.id} onChange={e=>setInstallation({...installation,id:e.target.value})} /></label>
        <label className="text-xs">Name<input className={input} required value={installation.name} onChange={e=>setInstallation({...installation,name:e.target.value})} /></label>
        <label className="text-xs">Provider<select className={input} disabled={editInstall} value={installation.agent} onChange={e=>setInstallation({...installation,agent:e.target.value as AgentAdapter,executable:e.target.value})}><option value="codex">Codex</option><option value="claude">Claude Code</option></select></label>
        <label className="text-xs">Executable<input className={input} required value={installation.executable} onChange={e=>setInstallation({...installation,executable:e.target.value})} /></label>
        <label className="text-xs"><input type="checkbox" checked={installation.enabled} onChange={e=>setInstallation({...installation,enabled:e.target.checked})}/> Enabled</label>
        <div className="flex gap-2"><button type="submit" className={button} disabled={busy}>Save installation</button><button type="button" className={button} onClick={()=>setInstallation(null)}>Cancel</button></div>
      </form>:null}
      <h4 className="font-medium">Accounts</h4>
      {catalog.profiles.map(p=><div key={p.id} className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
        <div className="min-w-48 flex-1"><div className="font-medium">{p.name} · {provider(p.agent)}</div><div className="break-all text-xs text-fg3">{catalog.installations.find(i=>i.id===p.installation)?.name??p.installation} · {state(p)} · {p.home}</div></div>
        <button type="button" className={button} disabled={busy} onClick={()=>{setEditAccount(true);setAccount(accountDraft(p));setInstallation(null)}}>Edit</button>
        <button type="button" className={button} disabled={busy||!p.enabled} onClick={()=>void call('disable-account',{id:p.id})}>Disable</button>
      </div>)}
      <button type="button" className={button+' self-start'} disabled={busy||!catalog.installations.some(i=>i.enabled)} onClick={()=>{setEditAccount(false);setAccount(accountDraft(undefined,catalog.installations.find(i=>i.enabled)));setInstallation(null)}}>Add account</button>
      {account?<form className="grid gap-2 rounded-row bg-well p-3" onSubmit={async e=>{e.preventDefault();if(!editAccount&&catalog.profiles.some(p=>p.id===account.id)){setError('That account ID already exists. Edit it explicitly.');return;}if(await call('save-account',account))setAccount(null)}}>
        <label className="text-xs">ID<input className={input} required disabled={editAccount} value={account.id} onChange={e=>setAccount({...account,id:e.target.value})} /></label>
        <label className="text-xs">Name<input className={input} required value={account.name} onChange={e=>setAccount({...account,name:e.target.value})} /></label>
        <label className="text-xs">Installation<select className={input} required value={account.installation} onChange={e=>{const i=catalog.installations.find(x=>x.id===e.target.value);if(i)setAccount({...account,installation:i.id,agent:i.agent})}}>{catalog.installations.map(i=><option key={i.id} value={i.id} disabled={!i.enabled}>{i.name} · {provider(i.agent)}</option>)}</select></label>
        <label className="text-xs">Existing provider configuration directory<input className={input} required placeholder="/absolute/path/to/account" value={account.home} onChange={e=>setAccount({...account,home:e.target.value})} /></label>
        <label className="text-xs"><input type="checkbox" checked={account.enabled} onChange={e=>setAccount({...account,enabled:e.target.checked})}/> Enabled</label>
        <p className="text-xs text-fg3">Sign in using the provider's CLI in that account directory. No credential fields are stored here.</p>
        <div className="flex gap-2"><button type="submit" className={button} disabled={busy}>Save account</button><button type="button" className={button} onClick={()=>setAccount(null)}>Cancel</button></div>
      </form>:null}
    </>}
  </section>
}
