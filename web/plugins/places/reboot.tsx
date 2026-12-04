import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import clsx from 'clsx'
import { Dialog } from '@client/rowmenu.tsx'
import { PowerIcon } from '@heroicons/react/24/outline'
import { preparationScreen } from '@core/reboot-ui.js'
import type { Machine, RebootRequest, RebootScopeEntry, RebootView, RebootPresentation, RebootPresentationAction } from '@shared/types.ts'


let scope: RebootScopeEntry[] | null = null
let recorded = false
const changed = new Set<() => void>()
function notify() { for (const f of changed) f() }
function subscribe(f: () => void) { changed.add(f); return () => { changed.delete(f) } }
export function rebootScope(machines: Machine[]): RebootScopeEntry[] {
  return machines.map(m => ({ machine: m.here ? null : m.machine, name: m.name, coreId: m.coreId }))
}
function show(machines: Machine[]) { scope = rebootScope(machines); if (!scope.length) scope = [{ machine: null, name: 'This computer' }]; notify() }
export function RebootButton({ machines, top = false }: { machines: Machine[]; top?: boolean }) {
  const active = useSyncExternalStore(subscribe, () => recorded)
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
  return <button type="button" aria-label={`Managed agent controls for ${name}${active && top ? ", recorded preparation; open to verify" : ""}`} aria-haspopup="dialog"
    className={clsx('hit relative z-1 flex shrink-0 items-center justify-center rounded-md text-fg3 hover:bg-sel hover:text-fg',top?'h-6 gap-1 px-2 phone:h-8':'size-6 phone:size-8')}
    onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); show(machines) }}>
    <PowerIcon className="size-3.5 phone:size-4" aria-hidden />{top ? <span>{active ? "Preparation" : "Reboot"}</span> : null}
    {active && top ? <span className="absolute right-0 top-0 grid size-2 place-items-center rounded-full bg-amber-500" aria-label="Recorded preparation" /> : null}
  </button>
}
async function request(body: RebootRequest): Promise<RebootView> {
  const r = await fetch('api/reboot-control', { method: 'POST', headers: { 'content-type': 'application/json', 'x-shepherdr': '1' }, body: JSON.stringify(body) })
  if (!r.ok) throw Error((await r.text()).slice(0,300) || 'The owner preparation controls are unavailable.')
  return r.json()
}
export function RebootOverlay() {
  const selected = useSyncExternalStore(subscribe, () => scope)
  return selected ? <Preparation scope={selected} /> : null
}
function Preparation({ scope: selected }: { scope: RebootScopeEntry[] }) {
  const [view, setView] = useState<RebootView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const closed = useRef(false)
  const go = async (body: RebootRequest) => {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError('')
    try {
      const next = await request(body)
      if (closed.current) return
      setView(next); recorded = !!next.state && next.state.phase !== 'preview' && next.state.phase !== 'released'; notify()
    } catch (e) {
      if (!closed.current) { setError(String((e as Error).message)); setView(null) }
    } finally { inFlight.current = false; if (!closed.current) setBusy(false) }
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
    buttons={<span className="text-xs text-fg3 self-center">{busy ? 'Checking owner receipts…' : 'Closing never releases a hold.'}</span>}>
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
