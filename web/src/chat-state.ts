import type { Chat, Message, SourceReadStatus, Snapshot } from '@shared/types.ts'

/** Values on the wire are JSON. Compare all fields, including nested request
 * hashes/choices, reaction state, history and tool progress, not just text or
 * timestamps. Property insertion order isn't part of the presentation. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]))
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  const keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every(k => Object.hasOwn(y, k) && sameJson(x[k], y[k]))
}

export function sameRefs<T>(a: readonly T[], b: readonly T[]) {
  return a === b || (a.length === b.length && a.every((x, i) => x === b[i]))
}

/** Reconnect and a full chat update use the same reconciliation. Rows are
 * retained only within the same history, including when earlier pages move
 * their indices. Ambiguous duplicate IDs aren't used for matching. */
export function retainChat(was: Chat | undefined, next: Chat): Chat {
  if (!was || was.key !== next.key || was.historyKey !== next.historyKey) return next
  const byId = new Map<string, Message | null>()
  for (const m of was.messages) byId.set(m.id, byId.has(m.id) ? null : m)
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const m of next.messages) {
    if (seen.has(m.id)) duplicates.add(m.id)
    seen.add(m.id)
  }
  const messages = next.messages.map(m => {
    const old = byId.get(m.id)
    byId.delete(m.id)
    return old && !duplicates.has(m.id) && sameJson(old, m) ? old : m
  })
  const retained = { ...next, messages: sameRefs(was.messages, messages) ? was.messages : messages }
  // Retain independent footer/job/model fields too; an activity change need
  // not make all of the subscribers for its siblings see new objects.
  for (const k of Object.keys(retained) as (keyof Chat)[]) {
    if (k !== 'messages' && sameJson(was[k], retained[k])) Object.assign(retained, { [k]: was[k] })
  }
  return Object.keys(was).length === Object.keys(retained).length && Object.keys(retained).every(k => Object.hasOwn(was,k) && was[k as keyof Chat] === retained[k as keyof Chat]) ? was : retained
}

/** No absent row is proof of deletion until all applicable sources were
 * successfully observed. Old/demo wire formats without status retain their
 * existing behavior. In particular this fences saved navigation and
 * outbox pruning on the first, potentially incomplete, socket snapshot. */
export const readsComplete = (sources?:SourceReadStatus[]) => sources === undefined || sources.length > 0 && !sources.some(s=>!s.hasGood || !!s.error || s.pending)
export const chatInventoryComplete = (snap:Snapshot) => readsComplete(snap.taskReads) && readsComplete(snap.spaceReads)
