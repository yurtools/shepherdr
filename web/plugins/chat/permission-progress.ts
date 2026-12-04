// All mounted copies (timeline, worker card, Needs you) read one journal.
// Reload/reconnect never repeats a request: it resumes a read-only probe.
import { useEffect, useSyncExternalStore } from 'react'
import { HttpError } from '@client/uploads.ts'
import { act, getState } from '@client/kernel.ts'
import { permissionJournal, permissionKey, permissionPending, permissionBlocked, permissionFeedback, cancelAdviceBlocked } from '@core/permission-presentation.js'
import type { Action, Question } from '@shared/types.ts'

const STORE = 'shepherdr.permission-progress'
let fallback: Record<string, unknown> = {}, memoryOnly = false
const listeners = new Set<() => void>()
const signal = () => { for (const fn of listeners) fn() }
const read = () => { if (memoryOnly) return fallback; try { return JSON.parse(localStorage.getItem(STORE) || '{}') } catch { return fallback } }
const write = (value: Record<string, unknown>) => {
  fallback = value
  try { localStorage.setItem(STORE, JSON.stringify(value)) } catch { memoryOnly = true }
  signal()
}
const journal = permissionJournal(read,write)
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
if (typeof window !== 'undefined') window.addEventListener('storage',e=>{if(e.key===STORE)signal()})

const probing = new Set<string>()
const trailing = new Set<string>()
async function reconcile(key: string, q: Question, afterReceipt = false) {
  if (!permissionPending(journal.get(key)) || !q.requestHash) return
  // A receipt that arrives during an older probe must trigger a new probe,
  // started against the new journal revision, instead of waiting for a poll.
  if (probing.has(key)) { if (afterReceipt) trailing.add(key); return }
  journal.expire(key)
  const probe = journal.observation(key)
  probing.add(key)
  try {
    const value = await act({type:'permission-state',question:q.id,hash:q.requestHash},AbortSignal.timeout(16_000))
    journal.reconcile(probe,value)
  } catch { journal.reconcile(probe,{state:'unknown'}) }
  finally { probing.delete(key); if (trailing.delete(key)) void reconcile(key,q) }
}

type PermissionAction = 'allow' | 'deny' | 'dismiss' | 'terminal' | 'review' | 'advice' | 'cancel-advice'
export function usePermissionProgress(q: Question) {
  const key = q.requestHash && q.sent === undefined && !q.closed ? permissionKey(q.id,q.requestHash) : null
  const version = useSyncExternalStore(subscribe,()=>JSON.stringify(journal.get(key) ?? null),()=> 'null')
  const entry = JSON.parse(version)
  const pending = permissionPending(entry)
  // A newly pushed stage/result is a reason to observe promptly, not itself
  // a transport acknowledgment. Coalesce it with any already-running probe.
  const statusStamp = JSON.stringify(q.approval ?? null)
  useEffect(()=>{
    if (!key || !pending) return
    void reconcile(key,q,true)
    const timer = setInterval(()=>void reconcile(key,q),3000)
    return ()=>clearInterval(timer)
  },[key,pending,statusStamp])
  const start = async (action: PermissionAction, body: Action) => {
    if (!key || q.inventoryStale || q.approval?.state === 'checking') return false
    const s=getState()
    const matches=(candidate?:Question)=>candidate?.id===q.id && candidate?.requestHash===q.requestHash &&
      candidate?.to===q.to && candidate?.inventoryRevision===q.inventoryRevision && !candidate?.inventoryStale && candidate?.approval?.state !== 'checking' && !candidate?.closed && candidate?.sent===undefined &&
      (action!=='cancel-advice' || candidate?.approval?.advice?.attempt===q.approval?.advice?.attempt && ['processing','pending'].includes(candidate?.approval?.advice?.state ?? ''))
    if(!s.snapshotFresh || !(s.snap?.needs?.some(n=>matches(n.question)) ||
        Object.entries(s.chats).some(([chat,c])=>s.chatFresh[chat] && !c.readError && c.messages.some(m=>matches(m.question))))) return false
    const attempt = journal.begin(key,action,q.approval)
    if (!attempt) return false
    try {
      const value = await act(body,AbortSignal.timeout(25_000))
      const delivered = value?.ok === true
      journal.finish(attempt,delivered?'delivered':value?.ok===false?'failed':'uncertain')
      return delivered
    } catch(e) {
      journal.finish(attempt, e instanceof Error && ['TimeoutError','AbortError'].includes(e.name) ? 'timeout' : e instanceof HttpError && e.status===400 && q.permissionLocal === true ? 'failed' : 'uncertain')
      return false
    } finally { void reconcile(key,q,true) }
  }
  return {key,entry,start,blocked:(action: PermissionAction)=>permissionBlocked(entry,action),
    decision:permissionFeedback(entry,'decision'), advice:permissionFeedback(entry,'advice',q.approval?.advice),
    cancelBlocked:cancelAdviceBlocked(entry,q.approval?.advice),
    stopAdvice:()=>journal.stopAdvice(key)}
}
export type PermissionProgress = ReturnType<typeof usePermissionProgress>
