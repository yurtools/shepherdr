// Settings › Agents, as 3.0's: each role's model button ("Opus 5.5 · 1M · High ⌄") opening the window's model menu
// (mods/chat-models, settings mode: Model, Reasoning, Fast, Permissions; every change saved at once at the page's
// level), and the instructions every agent of a role is told first, edited in a sheet.
import clsx from 'clsx'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AgentPick, ModelMenus, SettingRow } from '@shared/types.ts'
import { act, useSnap } from '../kernel.ts'
import { ModelList } from '../restart.tsx'
import { CheckIcon, DownIcon, Ghost, ic, Menu, MenuItem, MenuLabel, MenuSeparator, MenuSwitch, ModeIcon, NextIcon, Primary, SpeedIcon, Tab, Tabs, TextBox } from '../ui.tsx'
import * as AG from '@core/agents.js'
import * as ST from '@core/settings.js'

const { levelName, NAMES } = AG as unknown as { levelName: (e: string | null) => string | null; NAMES: Record<string, string> }
const { MODEL_MENU, chooseModel, modelLabel } = ST as unknown as {
  MODEL_MENU: { reasoning: string; fast: string; permissions: string }
  chooseModel: (menus: ModelMenus['menus'], permDefault: ModelMenus['permDefault'], sel: AgentPick, agent: string, id: string) => AgentPick
  modelLabel: (menus: ModelMenus['menus'] | undefined, sel: AgentPick | null | undefined) => string
}

type FileTarget = { kind: 'file'; role: string; title: string; file: string }
  | { kind: 'guide'; page: string; title: string }
type Open = FileTarget | null
let open: Open = null
const listeners = new Set<() => void>()
const tell = () => { for (const f of listeners) f() }
export const openRole = (o: NonNullable<Open>) => { open = o; tell() }
const close = () => { open = null; tell() }

export function RoleSheet() {
  const o = useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f) }, () => open)
  if (!o) return null
  return <FileSheet key={o.kind === 'guide' ? o.page : o.role} o={o} />
}

/** the agents on offer here (read once, as the window's settings read them when they open) */
type RoleCatalog=ModelMenus & { readOnly?:boolean; profiles:{id:string;name:string;agent:string;installation:string;available:boolean;menu:ModelMenus['menus'][string]|null}[]; catalog?:{installations:{id:string;name:string;agent:string;available:boolean}[]}; defaults?:AgentPick|null; picks?:{pinned:string[];recent:string[]} }
/** a model typed by id joins its agent's list, so the menu's levels and label know it */
const withTyped = (menus: ModelMenus['menus'], x: { agent: string; id: string; typed?: boolean }) =>
  x.typed && !menus[x.agent]?.models.some((m) => m.id === x.id) ? { ...menus, [x.agent]: { ...menus[x.agent], models: [x as never, ...menus[x.agent].models] } } : menus

/** a role's model button, as the window's (lib/settings.js modelButton): its words and ⌄, quiet, opening the model menu
 *  over or under it */
export function ModelButton({ row, level }: { row: SettingRow; level: string }) {
  const [open, setOpen] = useState(false)
  const [up, setUp] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const sel = row.agent?.sel ?? null
  const snap=useSnap(), place=snap?.places.find(p=>p.id===level), machine=place&&place.machine!==snap?.host?place.machine:null
  const owner=machine?snap?.machines.find(m=>m.machine===machine)?.coreId:undefined
  useEffect(()=>setOpen(false),[level,owner])
  const toggle = () => {
    const r = ref.current?.getBoundingClientRect()
    const below = r ? innerHeight - r.bottom : 999
    setUp(!!r && below < 440 && r.top > below)
    setOpen(!open)
  }
  return (
    <span ref={ref} className="relative max-w-full">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${row.label}: ${row.value}`}
        disabled={!!machine&&!owner}
        onClick={toggle}
        className="press-dim relative inline-flex h-7 max-w-full items-center gap-1 rounded-row pr-1.5 pl-2 text-[0.8125rem] font-medium whitespace-nowrap text-fg2 after:absolute after:-inset-y-1.5 after:inset-x-0 enabled:hover:bg-hover enabled:hover:text-fg disabled:opacity-60 aria-expanded:bg-hover coarse:h-9 phone:h-9 phone:text-[0.875rem]"
      >
        <span className="truncate">{row.value}</span>
        <DownIcon className={clsx(ic, 'size-3.5')} />
      </button>
      {open ? <ModelMenu key={`${level}:${owner??''}`} start={sel} levelKey={level} owner={owner} up={up} onClose={() => setOpen(false)} save={(next) => act({ type: 'setting', key: row.key, value: JSON.stringify(next), place: level, owner } as never)} /> : null}
    </span>
  )
}

/** the window's model menu in settings mode: the model list as the chat's (restart.tsx ModelList: agent tabs,
 *  search, pinned and recent; picking another CLI's switches agent), Reasoning (that model's levels), Fast (where the model has it), Permissions (a small list); no Restart, each change
 *  saved as it is made */
function ModelMenu({ start, levelKey,owner,up, onClose, save }: { start: AgentPick|null; levelKey:string;owner?:string;up: boolean; onClose: () => void; save: (sel: AgentPick) => Promise<any> }) {
  const [data,setData]=useState<RoleCatalog|null>(null)
  const [sel, setSel] = useState<AgentPick>(start??{agent:''})
  const [perms, setPerms] = useState(false)
  const [error, setError] = useState('')
  const [saving,setSaving]=useState(false)
  const alive=useRef(true), pending=useRef(false)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  const [picks, setPicks] = useState<{ pinned: string[]; recent: string[] } | undefined>()
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  useEffect(()=>{let current=true;void act({type:'role-info',level:levelKey,owner} as never).then((m:any)=>{
    if(!current)return;if(!m.ok||m.level!==levelKey||(owner&&m.owner!==owner)){setError(m.error??'The selected machine changed.');return}
    setData(m);setPicks(m.picks);if(!start&&m.defaults)setSel(m.defaults)
  },e=>{if(current)setError(e.message)});return()=>{current=false}},[levelKey,owner])
  const change = (next: AgentPick) => {
    if(data?.readOnly||pending.current)return
    pending.current=true;setSaving(true);setError('')
    void save(next).then((r:any)=>{if(!alive.current)return;if(r?.ok===false)setError(r.error??'It did not save.');else setSel(next)},(e:Error)=>{if(alive.current)setError(e.message)}).finally(()=>{pending.current=false;if(alive.current)setSaving(false)})
  }
  const profile=data?.profiles.find(p=>p.id===sel.profile&&p.agent===sel.agent&&(!sel.installation||p.installation===sel.installation))
  const menus=profile?.menu?{...data!.menus,[profile.agent]:profile.menu}:data?.menus
  const unavailable=!!sel.profile&&(!profile||!profile.available||!profile.menu)
  const missingCli=!!sel.agent&&!!data&&!data.menus[sel.agent]
  const menu = menus?.[sel.agent]
  const model = menu?.models.find((m) => m.id === sel.model)
  const level = sel.effort ?? model?.defaultEffort ?? null
  const fast = !!model?.fast
  const perm = menu?.perms.find((p) => p.id === sel.perm)
  return (
    <Menu label={modelLabel(data?.menus, sel)} tabs onClose={onClose}
      className={clsx('absolute right-0 z-20 w-[340px] max-w-[calc(100vw-2rem)]', up ? 'bottom-full mb-1 origin-bottom-right' : 'top-full mt-1 origin-top-right')}>
      {!data ? <p className={clsx('px-3 py-2 text-fg3', error && 'text-need-fg')}>{error || ST.LOADING_AGENTS}</p> : (
        <>
          {data.readOnly?<p className="px-3 py-2 text-xs text-fg2">This owner keeps its own settings. Edit roles on that machine; choices shown here are read-only.</p>:null}
          {!Object.keys(data.menus).length?<p className="p-3 text-fg3">No supported agents installed on this machine.</p>:null}
          {sel.agent?<label className="flex items-center gap-2 px-3 py-2 text-sm">Profile<select disabled={data.readOnly||saving} aria-label="Agent profile" value={sel.profile??''} className="min-w-0 flex-1 rounded-row bg-bubble p-2" onChange={e=>{
            const id=e.target.value,p=data.profiles.find(x=>x.id===id);
            if(!id)return;
            if(!p?.available||!p.menu)return;
            const m=p.menu;
            change({...sel,agent:p.agent,profile:p.id,installation:null,model:p.agent===sel.agent&&m.models.some(x=>x.id===sel.model)?sel.model:m.models[0]?.id??null,effort:null,perm:p.agent===sel.agent?sel.perm:data.permDefault[p.agent]??null});
          }}>{!sel.profile?<option value="" disabled>Existing legacy default (choose a profile)</option>:null}{unavailable?<option value={sel.profile!} disabled>Assigned account unavailable ({sel.profile})</option>:null}
            {data.profiles.filter(p=>!(unavailable&&p.id===sel.profile)).map(p=><option key={p.id} value={p.id} disabled={!p.available||!p.menu}>{NAMES[p.agent]??p.agent} · {p.name}</option>)}</select></label>:null}
          {missingCli?<p className="px-3 py-2 text-need-fg text-xs">{NAMES[sel.agent]??sel.agent} is unavailable on this machine. Choose an installed agent or repair its installation.</p>:null}
          {unavailable?<p className="px-3 py-2 text-need-fg text-xs">Assigned account unavailable ({sel.profile}). {missingCli?'It has not been replaced.':'Choose a profile explicitly.'}</p>:null}
          {Object.keys(data.menus).length ? <ModelList disabled={data.readOnly||saving} key={sel.agent} menus={menus as never} agent={menus?.[sel.agent]?sel.agent:Object.keys(data.menus)[0]} picks={picks} chosen={{ agent: sel.agent, model: sel.model ?? null }} autoFocus={!coarse}
            onPick={(x) => {
              if (x.agent === sel.agent && x.id === sel.model) return;
              if(unavailable&&x.agent===sel.agent)return;
              const chosenMenus=withTyped(menus??data.menus,x);
              if(chosenMenus!==menus&&!profile)setData({...data,menus:chosenMenus});
              const next=chooseModel(chosenMenus,data.permDefault,sel,x.agent,x.id);
              if(x.agent===sel.agent&&sel.profile){change({...next,profile:sel.profile,installation:sel.installation});return;}
              const primary=data.profiles.find(p=>p.id===`builtin-${x.agent}-default`&&p.available&&p.menu);
              if(primary){change({...next,profile:primary.id,installation:null});return;}
              setError('Choose a profile for this provider before selecting its model.');
            }}
            onPin={(agent, id) => void act({ type: 'model-pin', agent, model: id } as never).then((r: any) => r?.picks && setPicks(r.picks), () => undefined)} /> : null}
          <MenuSeparator />
          <MenuLabel>{MODEL_MENU.reasoning}</MenuLabel>
          <div className="px-2 pb-1 phone:px-3">
            <Tabs label={MODEL_MENU.reasoning} className="flex! w-full">
              {(model?.efforts ?? []).map((e) => (
                <Tab key={e} fill on={level === e} onClick={() => !unavailable && level !== e && change({ ...sel, effort: e })}>{levelName(e)}</Tab>
              ))}
            </Tabs>
          </div>
          {fast ? <MenuSwitch name={MODEL_MENU.fast} icon={<SpeedIcon className={ic} />} on={!!sel.fast} onClick={() => !unavailable && change({ ...sel, fast: !sel.fast })} /> : null}
          {menu?.perms.length ? (
            <>
              <MenuItem icon={<ModeIcon className={ic} />} aria-expanded={perms} onClick={() => setPerms(!perms)}
                hint={<span className="inline-flex items-center gap-1">{perm?.label ?? ''}<NextIcon className={clsx('size-3 transition-transform', perms && 'rotate-90')} /></span>}>
                {MODEL_MENU.permissions}
              </MenuItem>
              {perms ? menu.perms.map((p) => (
                <MenuItem key={p.id} role="menuitemradio" aria-checked={p.id === sel.perm} className="pl-8 phone:pl-10" icon={p.id === sel.perm ? <CheckIcon className={ic} /> : null}
                  onClick={() => { setPerms(false); if (!unavailable && p.id !== sel.perm) change({ ...sel, perm: p.id }) }}>
                  {p.label}
                </MenuItem>
              )) : null}
            </>
          ) : null}
          {saving?<p role="status" className="px-3 pb-2 text-xs text-fg3">Saving to this scope…</p>:null}
          {error ? <p role="alert" className="px-3 pt-1 pb-2 text-[0.75rem] text-need-fg">{error}</p> : null}
        </>
      )}
    </Menu>
  )
}

/** the instructions editor over Settings, as the window's (mods/coordinator's instructions view): its title and Done,
 *  the text saved shortly after typing stops (and on Done), and the role's note under it with "Saved." */
function FileSheet({ o }: { o: FileTarget }) {
  const [saved, setSaved] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const later = useRef<ReturnType<typeof setTimeout>>(undefined)
  const shade = useRef<HTMLDivElement>(null)
  const guide = o.kind === 'guide'
  const target = o.kind === 'guide' ? { type: 'tooling-guide', page: o.page } : { type: 'template', role: o.role }
  const W = ST.INSTRUCTIONS as { title: string; done: string; saved: string; notSaved: (why: string) => string; notes: Record<string, string> }
  useEffect(() => {
    let active = true
    act(target as never).then((r: any) => {
      if (!active) return
      if (r.ok === false) setError(r.error)
      else { setSaved(r.text ?? ''); setText(r.text ?? '') }
    }, (e: Error) => { if (active) setError(e.message) })
    return () => { active = false; clearTimeout(later.current) }
  }, [o])
  const save = async (t: string) => {
    clearTimeout(later.current)
    if (saved === null || t === saved) return true
    if (guide && inFlight.current) return false
    if (guide) { inFlight.current = true; setSaving(true) }
    const r: any = await act({ ...target, text: t, ...(guide ? { expected: saved } : {}) } as never).catch((e: Error) => ({ ok: false, error: e.message }))
    if (guide) { inFlight.current = false; setSaving(false) }
    if (r?.ok === false) { setError(W.notSaved(r.error ?? 'it did not save')); return false }
    setSaved(t)
    setError(null)
    setStatus(W.saved)
    return true
  }
  const done = () => { void save(text).then((ok) => { if (ok || !guide) close() }) }
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done() } }
    addEventListener('keydown', on, true)
    return () => removeEventListener('keydown', on, true)
  })
  return (
    <div ref={shade} className="absolute inset-0 z-30 flex items-start justify-center bg-black/35 px-6 py-12 phone:items-end phone:p-3 phone:pb-[max(env(safe-area-inset-bottom),--spacing(3))]" onClick={(e) => e.target === e.currentTarget && done()}>
      <div role="dialog" aria-modal="true" aria-label={o.title} className="flex max-h-full w-full max-w-[760px] flex-col overflow-hidden rounded-box bg-bg shadow-dialog">
        <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line pr-2 pl-4 phone:h-12">
          <h2 className="min-w-0 flex-1 truncate font-semibold">{o.title || W.title}</h2>
          {guide && saved !== null && text !== saved ? <Ghost disabled={saving} onClick={close}>Cancel</Ghost> : null}
          <Primary className="h-7! px-3! text-[0.8125rem] phone:h-9!" disabled={saving} onClick={done}>{saving ? 'Saving…' : W.done}</Primary>
        </div>
        {saved === null ? <p className={clsx('px-4 py-3', error ? 'text-need-fg' : 'text-fg3')}>{error ?? 'Reading…'}</p> : (
          <div className="h-[60dvh] min-h-0 overflow-y-auto overscroll-contain">
            <TextBox label={o.title} value={text} spellCheck={false} autoFocus readOnly={saving}
              onChange={(t) => { setText(t); setStatus(''); if (!guide) { clearTimeout(later.current); later.current = setTimeout(() => void save(t), 600) } }}
              className="block min-h-full w-full resize-none bg-transparent px-4 py-3 font-mono text-[0.8125rem]/5 outline-none phone:text-[0.875rem]/[1.375rem]" />
          </div>
        )}
        <div className="flex shrink-0 items-start gap-3 border-t border-line px-3 py-2 text-[0.75rem] phone:text-[0.8125rem]">
          <p className="min-w-0 flex-1 text-pretty text-fg3">{o.kind === 'guide'
            ? o.page === 'SKILL.md' ? ST.TOOLING.overviewNote : ST.TOOLING.editNote
            : W.notes[o.role] ?? W.notes.coordinator}</p>
          {error || status ? <p role="status" className={clsx('shrink-0', error ? 'text-need-fg' : 'text-fg3')}>{error ?? status}</p> : null}
        </div>
      </div>
    </div>
  )
}
