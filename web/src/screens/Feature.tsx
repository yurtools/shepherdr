import { useState, useSyncExternalStore } from 'react'
import { act, getState, setUI } from '../kernel.ts'
import { Dialog } from '../rowmenu.tsx'
import { field, Primary } from '../ui.tsx'
import { featureRoute, type FeatureTarget } from '@shared/feature-route.ts'
import type { Place, Message } from '@shared/types.ts'

type Source = { chat:string; history:string; message:string; text:string }
type Intent = { target:FeatureTarget; id:string; request:string; name:string; source?:Source; reconcileOnly?:boolean }
let dialog: {place:Place; source?:Source; retry?:Intent;selected:string|null} | null = null
const listeners = new Set<()=>void>()
function show(next:typeof dialog) { dialog=next; for(const f of listeners)f() }
const storageKey = (target:FeatureTarget) => `shepherdr.feature-intent:${featureRoute({...target,id:'pending'})}`
function pending(target:FeatureTarget):Intent|undefined { try { return JSON.parse(localStorage.getItem(storageKey(target))??'null')??undefined } catch { return undefined } }
export function hasPendingFeature(place:Place) { return !!place.featureCatalog && !!pending(place.featureCatalog.target) }
export function openFeature(place:Place,source?:Source) {
  if(!place.featureCatalog)return
  const retry=pending(place.featureCatalog.target)
  show({place,source,retry,selected:getState().ui.term})
}
export function featureFromReply(chat:string,msg:Message) {
  const state=getState(), place=state.snap?.places.find(p=>p.chat===chat||p.tabs?.some(t=>t.term===chat)), history=state.chats[chat]?.historyKey
  if(!place?.featureCatalog||!history||!msg.featureReply||!msg.text)return
  openFeature(place,{chat,history,message:msg.id,text:msg.text})
}
export function FeatureDialog() {
  const opening=useSyncExternalStore(f=>{listeners.add(f);return()=>{listeners.delete(f)}},()=>dialog)
  if(!opening)return null
  return <Create key={featureRoute({...opening.place.featureCatalog!.target,id:'dialog'})} opening={opening}/>
}
function Create({opening}:{opening:NonNullable<typeof dialog>}) {
  const target=opening.place.featureCatalog!.target
  const [intent,setIntent]=useState<Intent|undefined>(opening.retry)
  const [name,setName]=useState(opening.retry?.name??'')
  const [busy,setBusy]=useState(false), [error,setError]=useState('')
  const chosen=opening.source
  const go=async()=>{
    if(busy||(!intent&&!chosen&&!name.trim()))return
    const req=intent??{target,id:crypto.randomUUID(),request:crypto.randomUUID(),name:name.trim(),source:chosen}
    // Persist request identity before dispatch. Only source references, not a
    // transcript, survive a reload. A missing prepared/owner receipt refuses.
    try { localStorage.setItem(storageKey(target),JSON.stringify({...req,source:undefined,reconcileOnly:!!req.source||req.reconcileOnly})) } catch { setError('Cannot retain this create request on this device.');return }
    setIntent(req);setBusy(true);setError('')
    try {
      const r=await act({type:'feature-create',...req} as never)
      if(r.error)throw new Error(r.error)
      localStorage.removeItem(storageKey(target))
      // Switching spaces while creation was in flight must not steal focus.
      if(dialog===opening&&getState().ui.place===opening.place.id&&getState().ui.term===opening.selected) {
        const key=featureRoute({...target,id:req.id})
        setUI(u=>({term:key,tabView:{...u.tabView,[key]:'chat'},menu:false,plus:null,arts:null}))
      }
      if(dialog===opening)show(null)
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <Dialog title={intent?'Reconcile Feature creation':'New Feature Assistant'} onCancel={()=>show(null)} buttons={<Primary disabled={busy||(!intent&&!chosen&&!name.trim())} onClick={()=>void go()}>{busy?'Checking owner…':intent?'Reconcile request':'Create Feature'}</Primary>}>
    <p className="text-fg2">On <strong>{opening.place.machine}</strong> · {opening.place.name}. Uses this machine’s configured Feature agent and account.</p>
    {intent?<p className="mt-2 text-sm text-fg2">This is the original request. It will not start a replacement conversation.</p>:null}
    {chosen?<div className="mt-3 rounded-box bg-bubble p-3 text-sm"><div className="mb-1 font-medium">Chosen reply</div><p className="line-clamp-4 whitespace-pre-wrap text-fg2">{chosen.text}</p></div>:null}
    <label htmlFor="feature-name" className="mt-3 mb-1 block text-xs text-fg3">Name{chosen?' (optional)':''}</label>
    <input id="feature-name" autoFocus disabled={!!intent||busy} maxLength={80} value={name} placeholder={chosen?'Automatically named':'Feature name'} onChange={e=>setName(e.target.value)} onKeyDown={e=>e.key==='Enter'&&void go()} className={`${field} h-10 w-full rounded-full bg-bg px-3.5`}/>
    <p className="mt-2 text-xs text-fg3">Opens a web view of the owner’s kept conversation. No native tab is created.</p>
    {error?<p role="alert" className="mt-3 text-sm text-need-fg">{error}</p>:null}
  </Dialog>
}
