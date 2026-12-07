import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import clsx from 'clsx'
import { Dialog } from '@client/rowmenu.tsx'
import { PowerIcon, LockOpenIcon } from '@heroicons/react/24/outline'
import { useStore } from '@client/kernel.ts'
import { preparationScreen, cleanupHeading, cleanupScreen } from '@core/reboot-ui.js'
import type { Machine, RebootRequest, RebootScopeEntry, RebootView, RebootPresentation, RebootPresentationAction, RebootCleanupRequest, RebootCleanupView } from '@shared/types.ts'


let scope: RebootScopeEntry[] | null = null
let recorded = false
let cleanupMode = false
let cleanupCache: { key: string; view: RebootCleanupView | null } | null = null
let refreshEpoch = 0
function refreshCleanup() { cleanupCache = null; refreshEpoch++; notify() }

const changed = new Set<() => void>()
function notify() { for (const f of changed) f() }
function subscribe(f: () => void) { changed.add(f); return () => { changed.delete(f) } }
export function rebootScope(machines: Machine[]): RebootScopeEntry[] {
  return machines.map(m => ({ machine: m.here ? null : m.machine, name: m.name, coreId: m.coreId }))
}
function show(machines: Machine[], cleanup=false) { cleanupMode=cleanup; scope = rebootScope(machines); if (!scope.length) scope = [{ machine: null, name: 'This computer' }]; notify() }
export function RebootButton({ machines, top = false }: { machines: Machine[]; top?: boolean }) {
  const active = useSyncExternalStore(subscribe, () => recorded)
  const fresh = useStore(s=>s.snapshotFresh)
  const epoch = useSyncExternalStore(subscribe, () => refreshEpoch)
  const selection = rebootScope(machines)
  const key = JSON.stringify(machines.map(m=>[m.machine,m.here,m.name,m.coreId,m.status,m.connecting]))
  useEffect(()=>{
    if(!top)return
    let live=true, reading=false
    const read=async()=>{
      if(reading||!live||!fresh)return
      reading=true;cleanupCache={key,view:null};notify()
      try{
        const view=await request({op:'cleanup-status',scope:selection.length?selection:[{machine:null,name:'This computer'}]})
        if(live){cleanupCache={key,view};notify()}
      }catch{
        if(live){cleanupCache={key,view:{revision:-1,rows:[]}};notify()}
      }finally{reading=false}
    }
    if(!fresh){cleanupCache={key,view:{revision:-1,rows:[]}};notify()}
    else void read()
    const timer=setInterval(()=>void read(),15000)
    return ()=>{live=false;clearInterval(timer)}
  },[top,fresh,key,epoch])
  const name = top ? 'Spaces' : machines[0]?.name ?? 'This computer'
  useEffect(() => {
    if (!top) return
    let live=true, reading=false
    const read=async()=>{
      if(reading||scope||!live)return
      reading=true
      try{
        const v=await request({op:'open'})
        if(live&&!scope){recorded=!!v.state&&!['preview','released'].includes(v.state.phase);notify()}
      }catch{}finally{reading=false}
    }
    void read()
    // A late owner-local startup receipt can retire a recorded hold while
    // this page is open. Read only the persisted controller, not its peers.
    const timer=setInterval(()=>{if(recorded)void read()},15000)
    return ()=>{live=false;clearInterval(timer)}
  }, [top])
  const cache = useSyncExternalStore(subscribe, () => cleanupCache)
  const status = cleanupHeading(!fresh?{rows:[]}:top&&cache?.key!==key?null:machines.length===1&&(machines[0].status==='off'||machines[0].connecting)?{rows:[]}:cache?.view,selection)
  const unknown = status.kind==='mixed'||status.kind==='unknown'
  return <span className="inline-flex shrink-0 items-center gap-0" onPointerDown={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()}><button type="button" aria-label={`Managed agent controls for ${name}${active && top ? ", recorded preparation; open to verify" : ""}`} aria-haspopup="dialog"
    className={clsx('hit relative z-1 flex shrink-0 items-center justify-center rounded-md text-fg3 hover:bg-sel hover:text-fg',top?'h-6 gap-1 px-1 phone:h-8':'size-5 phone:size-8')}
    onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); show(machines) }}>
    <PowerIcon className="size-3.5 phone:size-4" aria-hidden />{top ? <span>{active ? "Preparation" : "Reboot"}</span> : null}
    {active && top ? <span className="absolute right-0 top-0 grid size-2 place-items-center rounded-full bg-amber-500" aria-label="Recorded preparation" /> : null}
  </button>
    <button type="button" aria-label={`Release reboot hold for ${name} · ${status.label}`} aria-haspopup="dialog" disabled={!status.enabled}
      className={clsx('hit relative z-1 flex shrink-0 items-center justify-center rounded-md',top?'h-6 gap-1 px-1 phone:h-8':'size-5 phone:size-8',status.enabled?'text-amber-600 dark:text-amber-400 hover:bg-sel':'text-fg3 opacity-55',status.kind==='loading'&&'opacity-35')}
      onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();show(machines,true)}}>
      <LockOpenIcon className="size-3.5 phone:size-4" aria-hidden />{top?<span>Release hold</span>:null}
      {unknown?<span aria-hidden className="absolute top-0 right-0 text-[10px] font-bold text-amber-600 dark:text-amber-400">?</span>:null}
    </button></span>
}
function request(body: RebootRequest): Promise<RebootView>
function request(body: RebootCleanupRequest): Promise<RebootCleanupView>
async function request(body: RebootRequest | RebootCleanupRequest): Promise<RebootView | RebootCleanupView> {
  const r = await fetch('api/reboot-control', { method: 'POST', headers: { 'content-type': 'application/json', 'x-shepherdr': '1' }, body: JSON.stringify(body) })
  if (!r.ok) throw Error((await r.text()).slice(0,300) || 'The owner preparation controls are unavailable.')
  return r.json()
}
export function RebootOverlay() {
  const selected = useSyncExternalStore(subscribe, () => scope)
  return selected ? cleanupMode ? <Cleanup scope={selected} /> : <Preparation scope={selected} /> : null
}
function Preparation({ scope: selected }: { scope: RebootScopeEntry[] }) {
  const [view, setView] = useState<RebootView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const closed = useRef(false)
  const go = async (body: RebootRequest) => {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(''); if(body.op!=='open')refreshCleanup()
    try {
      const next = await request(body)
      if (closed.current) return
      setView(next); recorded = !!next.state && next.state.phase !== 'preview' && next.state.phase !== 'released'; notify()
    } catch (e) {
      if (!closed.current) { setError(String((e as Error).message)); setView(null) }
    } finally { inFlight.current = false; if(body.op!=='open')refreshCleanup(); if (!closed.current) setBusy(false) }
  }
  useEffect(() => { closed.current = false; void go({op:'open'}); return () => { closed.current = true } }, [])
  useEffect(() => {
    if(!view?.state?.ready)return
    const timer=setTimeout(()=>setView(current=>current===view?{...view,state:{...view.state!,ready:false}}:current),15000)
    return ()=>clearTimeout(timer)
  },[view])
  const close = () => { if (!inFlight.current) { scope = null; notify() } }
  const screen = view ? preparationScreen(view, selected) as unknown as RebootPresentation : null
  const button = (a: RebootPresentationAction, i: number) => <button key={a.label+i} type="button" disabled={busy}
    className={clsx('min-h-9 rounded-lg border px-3 py-2 text-left text-sm font-medium leading-snug whitespace-normal disabled:opacity-50 phone:min-h-11',
      a.tone === 'red' ? 'border-red-500/60 bg-red-500/10 text-red-700 dark:text-red-300' :
      a.tone === 'yellow' ? 'border-amber-500/65 bg-amber-500/10 text-amber-800 dark:text-amber-300' : 'border-edge bg-hover text-fg')}
    onClick={() => void go(a.request)}>{a.label}</button>
  return <Dialog title={screen?.title ?? 'Managed agent controls'} safe wide large={Boolean(view?.state)} cancel="Close" onCancel={close}
    buttons={<span className="text-xs text-fg3 self-center">{busy ? 'Checking owner receipts…' : 'Closing leaves preparation unchanged. Cancel preparation restores scheduling.'}</span>}>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 pb-2" aria-busy={busy}>
      {error ? <div role="alert" className="my-2 rounded-lg border border-red-500/40 p-3 text-need-fg">{error}<button className="ml-2 rounded border border-edge px-3 py-2 text-fg" disabled={busy} onClick={()=>void go({op:'open'})}>Reopen</button></div> : null}
      {screen ? <>
        <div className="space-y-2 py-2 text-sm leading-relaxed" aria-live="polite">
          {screen.lines.map((line,i)=><p key={i} className={clsx(i===0?'font-medium text-fg':i===1?'rounded-lg bg-hover px-3 py-2 font-medium text-fg':i===2&&view?.state?'rounded-lg border border-amber-500/35 bg-amber-500/5 px-3 py-2 text-fg2':'text-fg2')}>{line}</p>)}
        </div>
        <div className="grid gap-3 py-2 lg:grid-cols-2 lg:items-start">{screen.groups.map((g,i)=><section key={i} className="min-w-0 rounded-xl border border-edge p-3" aria-label={g.name}>
          <h3 className="font-semibold text-fg break-words">{g.name}</h3>
          <p className="mt-1 text-sm font-medium">{g.status}</p>
          <p className="mt-1 text-xs text-fg3">{g.counts}</p>
          {g.detail ? <p className="mt-1 text-sm">{g.detail}</p> : null}
          {g.uncertain.map((u,j)=><p key={j} className="mt-2 rounded bg-amber-500/10 px-2 py-1 text-xs break-words">Unavailable: {u}</p>)}
          {g.targets.map(t=><div key={t.identity} className="mt-3 border-t border-edge pt-3">
            <p className="text-sm font-medium break-words text-fg">{t.name}</p>
            <p className="text-sm">{t.stage}</p>
            <p className="text-xs text-fg3 break-words">{t.detail}</p>
            <p className="mt-1 font-mono text-[11px] text-fg3 break-all">Identity: {t.identity}</p>
            {t.actions.length ? <div className="mt-2 flex flex-wrap gap-2">{t.actions.map(button)}</div>:null}
          </div>)}
          {g.actions.length ? <div className="mt-3 flex flex-wrap gap-2">{g.actions.map(button)}</div>:null}
        </section>)}</div>
      </> : !error ? <p role="status" className="py-6">Reading saved preparation…</p> : null}
    </div>
    {screen?.actions.length ? <div className="mt-2 flex shrink-0 flex-wrap gap-2 border-t border-edge pt-3 phone:grid phone:grid-cols-2 phone:*:last:col-span-2">{screen.actions.map(button)}</div> : null}
  </Dialog>
}

function Cleanup({scope:selected}:{scope:RebootScopeEntry[]}) {
  const [view,setView]=useState<RebootCleanupView|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [completed,setCompleted]=useState(false)
  const inFlight=useRef(false)
  const go=async(confirm:boolean)=>{
    if(inFlight.current||confirm&&(!view||!cleanupScreen(view).confirm||!!error||completed))return
    inFlight.current=true;setBusy(true);setError('');setCompleted(false)
    if(confirm)refreshCleanup()
    try{
      const next=await request(confirm?{op:'cleanup',scope:selected,confirmation:view!}:{op:'cleanup-status',scope:selected})
      setView(next);setError(next.error??'');setCompleted(confirm&&!next.error)
      if(confirm){
        // The badge is advisory; a failed badge read must not erase the
        // cleanup's separately verified receipt and fresh scoped status.
        try{
          const v=await request({op:'open'})
          recorded=!!v.state&&!['preview','released'].includes(v.state.phase);notify()
        }catch{}
      }
    }catch(e){setError(String((e as Error).message));setView(null)}
    finally{inFlight.current=false;setBusy(false);if(confirm)refreshCleanup()}
  }
  useEffect(()=>{void go(false)},[])
  const close=()=>{if(!inFlight.current){scope=null;notify()}}
  const screen=cleanupScreen(view) as {lines:string[];confirm:boolean}
  const btn='min-h-9 rounded-lg border border-edge bg-hover px-3 py-2 text-sm font-medium text-fg disabled:opacity-50 phone:min-h-11'
  return <Dialog title="Release reboot hold" safe wide large cancel={completed?'Close':'Cancel'} onCancel={close}
    buttons={<button type="button" className={clsx(btn,'border-amber-500/65 bg-amber-500/10 text-amber-800 dark:text-amber-300')} disabled={busy||!screen.confirm||!!error||completed} onClick={()=>void go(true)}>Release reboot hold</button>}>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2" aria-busy={busy}>
      <p className="mb-3 text-sm">Cancel and release only the holds listed below. Restore only reboot-disarmed automatic lanes, subject to your existing settings. No agent is stopped, resumed or replayed.</p>
      {busy?<p role="status" className="my-2">Checking exact owner receipts…</p>:null}
      {error?<p role="alert" className="my-2 rounded-lg border border-red-500/40 p-3 text-need-fg">{error}</p>:null}
      {completed?<p role="status" className="my-2 rounded-lg bg-hover p-3">Cleanup receipt received. Fresh status below.</p>:null}
      <ul className="space-y-2">{screen.lines.map((line,i)=><li key={i} className="rounded-lg border border-edge p-3 text-sm break-words">{line}</li>)}</ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={busy} onClick={()=>{cleanupMode=false;scope=[...selected];notify()}}>Inspect managed agent controls</button>
        <button type="button" className={btn} disabled={busy} onClick={()=>void go(false)}>Refresh status</button>
      </div>
    </div>
  </Dialog>
}
