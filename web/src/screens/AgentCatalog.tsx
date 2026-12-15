import { useEffect,useRef,useState,type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentProfile,ProfileCatalog,ProfileAdapter,ProfileSuggestion } from '@shared/agent-catalog.ts'
import { PROFILE_ADAPTERS,adapterName,profileManifest,validateProfileCatalog,profileStatus,validateProfileDiscovery,suggestedProfileDraft } from '@core/agent-catalog.js'
import { act } from '../kernel.ts'

type Draft={id:string;name:string;adapter:ProfileAdapter;executable:string;home:string|null;args:string[];enabled:boolean;features?:Record<string,unknown>}
type Editor={mode:'add'|'edit'|'copy';draft:Draft;args:string;builtin:boolean}|{mode:'import';json:string}|{mode:'remove';row:AgentProfile}
const blank:Draft={id:'',name:'',adapter:'codex-native',executable:'codex',home:null,args:[],enabled:true}
const input='w-full min-w-0 rounded-row border border-line bg-bg px-2 py-1.5 text-sm'
const button='press-dim rounded-row border border-line px-2 py-1.5 text-sm hover:bg-hover disabled:opacity-40'
const features:Record<string,string>={managed:'Managed roles',chat:'Chat',questions:'Questions',permissionHooks:'Permission requests',independentReviewer:'Independent review',nativeReview:'Native Auto-review',resume:'Resume',fork:'Fork',models:'Models'}
const capText=(p:AgentProfile)=>Object.entries(features).filter(([k])=>p.capabilities[k]===true).map(([,label])=>label).join(' · ')||'No verified managed features'
function Popup({title,busy,onClose,children}:{title:string;busy:boolean;onClose:()=>void;children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const d=dialog.current;d?.showModal();return()=>d?.close()},[])
  return createPortal(<dialog ref={dialog} onCancel={e=>{e.preventDefault();if(!busy)onClose()}} aria-label={title}
    className="m-auto max-h-[90dvh] w-[min(540px,94vw)] overflow-auto rounded-box border border-line bg-bg p-5 text-fg shadow-dialog backdrop:bg-black/40">
    <h3 className="mb-3 text-base font-semibold">{title}</h3>{children}
  </dialog>,document.body)
}
export function AgentCatalogPanel(){
  const [catalog,setCatalog]=useState<ProfileCatalog|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[edit,setEdit]=useState<Editor|null>(null)
  const alive=useRef(false),pending=useRef(false),scan=useRef(0)
  const [discovery,setDiscovery]=useState<{loading:boolean;failed?:boolean;suggestions:ProfileSuggestion[]}>({loading:false,suggestions:[]})
  const discover=async(epoch:number)=>{
    try{
      const r=await act({type:'agent-catalog',operation:'profile-discover'} as never) as any
      if(!r.ok)throw Error('Discovery unavailable')
      const found=validateProfileDiscovery(r.catalog)
      if(alive.current&&scan.current===epoch)setDiscovery({loading:false,suggestions:found.suggestions})
    }catch{if(alive.current&&scan.current===epoch)setDiscovery({loading:false,failed:true,suggestions:[]})}
  }
  const call=async(operation:string,payload?:unknown)=>{
    if(pending.current)return false
    pending.current=true;setBusy(true);setError('')
    try{
      const r=await act({type:'agent-catalog',operation,payload} as never) as any
      if(!alive.current)return false
      if(!r.ok)throw Error(r.error??'Could not read agent profiles.')
      setCatalog(validateProfileCatalog(r.catalog) as ProfileCatalog)
      if(operation!=='profile-list')window.dispatchEvent(new Event('shep-agent-catalog-changed'))
      return true
    }catch(e){if(alive.current)setError((e as Error).message);return false}
    finally{pending.current=false;if(alive.current)setBusy(false)}
  }
  useEffect(()=>{alive.current=true;void call('profile-list');return()=>{alive.current=false}},[])
  const open=(mode:'add'|'edit'|'copy',row?:AgentProfile)=>{
    const draft=row?profileManifest(row) as Draft:{...blank}
    if(mode==='copy'){draft.id='';draft.name+=' copy';draft.enabled=true}
    setError('');setEdit({mode,draft,args:JSON.stringify(draft.args),builtin:mode==='edit'&&row?.builtin===true})
    const epoch=++scan.current
    setDiscovery({loading:mode==='add',suggestions:[]})
    if(mode==='add')void discover(epoch)
  }
  const close=()=>{if(!busy){scan.current++;setEdit(null);setError('')}}
  const save=async()=>{
    if(!edit)return
    let op:string,payload:unknown
    try{
      if(edit.mode==='remove'){op='profile-remove';payload={id:edit.row.id}}
      else if(edit.mode==='import'){op='profile-add';payload=JSON.parse(edit.json)}
      else{
        const args=JSON.parse(edit.args||'[]')
        if(!Array.isArray(args)||args.some(a=>typeof a!=='string'))throw Error('Arguments must be a JSON array of strings.')
        op=edit.mode==='edit'?'profile-edit':'profile-add';payload={...edit.draft,args}
      }
    }catch(e){setError((e as Error).message);return}
    if(await call(op,payload)){scan.current++;setEdit(null)}
  }
  const copyJSON=async(row:AgentProfile)=>{try{await navigator.clipboard.writeText(JSON.stringify(profileManifest(row),null,2))}catch{setError('Clipboard unavailable. Use Export JSON instead.')}}
  const exportJSON=(row:AgentProfile)=>{const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(profileManifest(row),null,2)+'\n'],{type:'application/json'}));a.href=url;a.download=row.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
  return <section className="flex flex-col gap-3 rounded-row border border-line p-3">
    <div className="flex flex-wrap items-center gap-2"><h3 className="flex-1 font-semibold">Agent profiles</h3>
      <button className={button} disabled={busy} onClick={()=>void call('profile-list')}>Refresh</button>
      <button className={button} disabled={busy||!catalog} onClick={()=>open('add')}>Add profile…</button>
      <button className={button} disabled={busy||!catalog} onClick={()=>{setError('');setEdit({mode:'import',json:JSON.stringify({id:'',name:'',adapter:'acp',executable:'',home:null,args:['acp'],enabled:true},null,2)})}}>Import JSON…</button>
    </div>
    <p className="text-xs text-fg3">A profile combines an executable, configuration folder and adapter. Verify checks local executable identity and capability metadata, not account login. Stock profiles can start while optional capabilities are unverified. Editing or removing a profile never restarts an existing agent.</p>
    {error&&!edit?<p role="alert" className="text-sm text-need-fg">{error}</p>:null}
    {!catalog?<p role="status" className="text-sm text-fg3">{busy?'Loading…':'Profile catalog unavailable'}</p>:catalog.profiles.map(p=><div key={p.id} className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
      <div className="min-w-48 flex-1"><div className="font-medium">{p.name}</div><div className="break-all text-xs text-fg3">{adapterName(p.adapter)} · {p.executable} · {profileStatus(p)}{p.probe?.version?' · '+p.probe.version:''}</div>{p.home?<div className="break-all text-xs text-fg3">{p.home}</div>:null}<p className="text-xs text-fg3">{capText(p)}</p>{p.reason?<p className="text-xs text-fg3">{p.reason}</p>:null}</div>
      <button className={button} disabled={busy||!p.enabled} onClick={()=>void call('profile-verify',{id:p.id})}>Verify</button>
      <button className={button} disabled={busy} onClick={()=>open('edit',p)}>Edit</button>
      <button className={button} disabled={busy} onClick={()=>open('copy',p)}>Copy…</button>
      <button className={button} disabled={busy} onClick={()=>void copyJSON(p)}>Copy JSON</button>
      <button className={button} disabled={busy} onClick={()=>exportJSON(p)}>Export JSON</button>
      <button className={button} disabled={busy||!p.enabled} onClick={()=>void call('profile-disable',{id:p.id})}>Disable</button>
      {!p.builtin?<button className={button} disabled={busy} onClick={()=>{setError('');setEdit({mode:'remove',row:p})}}>Remove</button>:null}
    </div>)}
    {edit?<Popup title={edit.mode==='remove'?'Remove '+edit.row.name+'?':edit.mode==='import'?'Import profile JSON':edit.mode==='copy'?'Copy agent profile':edit.mode==='edit'?'Edit agent profile':'Add agent profile'} busy={busy} onClose={close}>
      <form className="grid gap-3" onSubmit={e=>{e.preventDefault();void save()}}>
      {edit.mode==='remove'?<p className="text-sm">Only the profile metadata is removed. Executables, account files and running conversations remain. Assigned roles may become unavailable.</p>:edit.mode==='import'?<>
        <label className="text-xs">Profile manifest<textarea required className={input+' min-h-48 font-mono'} value={edit.json} onChange={e=>setEdit({...edit,json:e.target.value})}/></label><p className="text-xs text-fg3">Choose a supported adapter. No credentials or arbitrary capability assertions.</p>
      </>:<>
        {edit.mode==='add'?<div className="grid gap-1.5">
          <p className="text-xs text-fg3">{discovery.loading?'Looking for familiar executables…':discovery.failed?'Executable suggestions unavailable. Enter your own values.':'Detected executables (optional) — choose one to fill editable fields.'}</p>
          {!discovery.loading&&!discovery.failed&&!discovery.suggestions.length?<p className="text-xs text-fg3">None detected. Enter any executable manually.</p>:null}
          {discovery.suggestions.map(s=><button type="button" key={s.key} className={button+' text-left break-all'} disabled={busy} onClick={()=>{
            const draft=suggestedProfileDraft(s,catalog?.profiles??[]) as Draft
            setEdit(current=>current?.mode==='add'?{...current,draft,args:JSON.stringify(draft.args)}:current)
          }}>{s.name} · {s.executable}</button>)}
        </div>:null}
        <label className="text-xs">ID<input className={input} required disabled={edit.mode==='edit'} value={edit.draft.id} onChange={e=>setEdit({...edit,draft:{...edit.draft,id:e.target.value}})}/></label>
        <label className="text-xs">Name<input className={input} required value={edit.draft.name} onChange={e=>setEdit({...edit,draft:{...edit.draft,name:e.target.value}})}/></label>
        <label className="text-xs">Adapter<select className={input} disabled={edit.mode==='edit'} value={edit.draft.adapter} onChange={e=>{
          const adapter=e.target.value as ProfileAdapter,old=edit.draft.executable,prior=edit.draft.adapter
          const exe=(!old||old==='codex'&&prior==='codex-native'||old==='claude'&&prior==='claude-native')?(adapter==='codex-native'?'codex':adapter==='claude-native'?'claude':''):old
          setEdit({...edit,args:adapter==='acp'?'["acp"]':'[]',draft:{...edit.draft,adapter,executable:exe,home:adapter==='terminal'?null:edit.draft.home,features:undefined}})
        }}>{PROFILE_ADAPTERS.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-xs">Executable<input className={input} required disabled={edit.builtin} value={edit.draft.executable} onChange={e=>setEdit({...edit,draft:{...edit.draft,executable:e.target.value}})}/></label>
        {edit.draft.adapter!=='terminal'?<label className="text-xs">Existing configuration folder<input className={input} disabled={edit.builtin} value={edit.draft.home??''} required={edit.draft.adapter!=='acp'} onChange={e=>setEdit({...edit,draft:{...edit.draft,home:e.target.value||null}})}/></label>:null}
        {['terminal','acp'].includes(edit.draft.adapter)?<label className="text-xs">Arguments (JSON array)<input className={input} value={edit.args} onChange={e=>setEdit({...edit,args:e.target.value})}/></label>:null}
        <label className="text-xs"><input type="checkbox" checked={edit.draft.enabled} onChange={e=>setEdit({...edit,draft:{...edit.draft,enabled:e.target.checked}})}/> Enabled</label>
        <p className="text-xs text-fg3">{edit.draft.adapter==='acp'?'ACP profiles require verified protocol integration before managed launch.':'Adapter capabilities are verified separately. Sign in through your provider, not this form.'}</p>
      </>}
      {error?<p role="alert" className="text-sm text-need-fg">{error}</p>:null}
      <div className="flex justify-end gap-2"><button type="button" className={button} disabled={busy} onClick={close}>Cancel</button><button type="submit" className={button+' font-semibold'} disabled={busy}>{edit.mode==='remove'?'Remove':'Save'}</button></div>
      </form>
    </Popup>:null}
  </section>
}
