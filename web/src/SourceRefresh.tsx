import { useStore } from './kernel.ts'
import { readJson } from './read-lane.ts'
import { Refresh } from './Refresh.tsx'
import { useRead } from './use-read.ts'

/** A request acknowledges observation, not the freshness of the store.
 * The existing socket carries verified status/content, including equal
 * recovery. The request has no independent poll or subscription. */
export function SourceRefresh({ kind, machines, label }: {kind:'tasks'|'artifacts'|'task-artifacts'; machines:(string|null)[]; label:string}) {
  const key = JSON.stringify(['source-refresh',kind,machines])
  const {state:request,refresh} = useRead(key, () => readJson<{ok:true}>(`api/refresh/${kind}`, x => (x as any)?.ok === true, {
    method:'POST',headers:{'content-type':'application/json','x-shepherdr':'1'},body:JSON.stringify({machines})
  }),{automatic:false})
  const snapshot = useStore(s => s.snap)
  const fresh = useStore(s => s.snapshotFresh)
  const sources = (kind === 'tasks' ? snapshot?.taskReads : kind === 'artifacts' ? snapshot?.artifactReads : [...snapshot?.taskReads ?? [], ...snapshot?.artifactReads ?? []])?.filter(s => machines.includes(s.machine)) ?? []
  const failures = sources.filter(s => s.error)
  const error = !fresh ? 'Waiting for a current update from Shepherdr.' : failures.map(s => `${s.machine ?? 'This computer'}: ${s.error}`).join(' ') || request.error
  return <Refresh label={label} state={{data:sources.some(s=>s.hasGood) || !fresh && snapshot ? true : undefined,
    error,loading:sources.some(s=>s.pending),manual:request.manual || sources.some(s=>s.manual)}} refresh={refresh} />
}
