import type { Snapshot } from '@shared/types.ts'
import { sameJson, sameRefs } from './chat-state.ts'

/** Keep presentation references from the preceding observation. IDs only find
 * candidates: every field, including ownership, revisions and read errors, must
 * still match. Ambiguous IDs never match, and ordering always follows the wire. */
function retainRows(was: unknown[], next: unknown[]): unknown[] {
  const key = (row: unknown) => row && typeof row === 'object' && typeof (row as {id?: unknown}).id === 'string'
    ? (row as {id: string}).id : undefined
  const old = new Map<string, unknown>(), duplicates = new Set<string>()
  for (const row of was) {
    const id = key(row)
    if (id === undefined) continue
    if (old.has(id)) duplicates.add(id)
    old.set(id, row)
  }
  const counts = new Map<string, number>()
  for (const row of next) { const id = key(row); if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1) }
  const rows = next.map((row, index) => {
    const id = key(row)
    if (id !== undefined && (duplicates.has(id) || counts.get(id) !== 1)) return row
    const previous = id === undefined ? was[index] : old.get(id)
    return sameJson(previous, row) ? previous : row
  })
  return sameRefs(was, rows) ? was : rows
}

/** Reconcile only validated complete Snapshot envelopes. Freshness is deliberately
 * owned by the transport, not by retained object identity: an equal reconnect
 * can become current, and a failed observation can revoke actions without
 * replacing the last good presentation. */
export function retainSnapshot(was: Snapshot | null | undefined, next: Snapshot): Snapshot {
  if (!was) return next
  const retained = { ...next }
  for (const k of Object.keys(next) as (keyof Snapshot)[]) {
    const a = was[k], b = next[k]
    const value = sameJson(a, b) ? a : Array.isArray(a) && Array.isArray(b) ? retainRows(a, b) : b
    Object.assign(retained, { [k]: value })
  }
  return Object.keys(was).length === Object.keys(retained).length &&
    Object.keys(retained).every(k => Object.hasOwn(was, k) && was[k as keyof Snapshot] === retained[k as keyof Snapshot]) ? was : retained
}

/** A rejected envelope never replaces last-good content or authorizes pruning. */
export function validSnapshot(value: unknown): value is Snapshot {
  const snap = value as Snapshot & { error?: unknown; partial?: unknown } | null
  return !!snap && !snap.error && !snap.partial &&
    Array.isArray(snap.places) && snap.places.every(p => p && typeof p.id === 'string' && typeof p.chat === 'string') &&
    Array.isArray(snap.tasks) && snap.tasks.every(t => t && typeof t.id === 'string' && typeof t.name === 'string') &&
    Array.isArray(snap.machines) && snap.machines.every(m => m && typeof m.id === 'string')
}
