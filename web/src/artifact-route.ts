import { parseFeatureRoute } from "@shared/feature-route.ts"
import type { Artifact, Snapshot } from '@shared/types.ts'
import { artifactKey, findArtifact } from '@core/artifact-owner.js'

/** Resolve before navigating. A missing owner never borrows the screen's current place. */
export function artifactRoute(snap: Snapshot, id: string, machine?: string | null, origin?: string): { artifact?: string; place?: string; origin?: string; error?: string } {
  if (origin) {
    const source = snap.machines.find((m) => m.coreId === origin)
    if (!source) return { error: 'The artifact’s original machine is unavailable.' }
    machine = source.here ? null : source.machine
    id = id.split('/').pop()!
  }
  const a = findArtifact(snap.artifacts, id, machine)
  if (!a) return { error: 'This artifact is unavailable or its machine is ambiguous.' }
  if (!a.place || !snap.places.some((p) => p.id === a.place && p.id !== 'all' && p.id !== 'needs' && !p.id.startsWith('m:')))
    return { error: 'The artifact’s owning space is unavailable or was not recorded.' }
  const source = snap.machines?.find((m) => a.machine ? m.machine === a.machine : m.here)
  return { artifact: artifactKey(a), place: a.place, ...(source?.coreId ? { origin: source.coreId } : {}) }
}

/** Machine identity from the message's own chat, never the selected space. */
export function artifactChatMachine(snap: Snapshot, key: string): string | null | undefined {
  const feature=parseFeatureRoute(key);if(feature)return feature.machine
  if (key.startsWith('t:')) return key.slice(2).includes('/') ? key.slice(2).split('/')[0] : null
  const task = snap.tasks.find((t) => key === t.agent?.chat || key.startsWith(`${t.id}/`))
  if (task) return task.reviewMachine ?? (task.on === snap.host ? null : task.on)
  const place = snap.places.find((p) => p.chat === key)
  if (place) return place.reviewScope?.machine ?? (place.machine === snap.host ? null : place.machine)
  return undefined
}

/** A remembered sidebar selection is visible only inside its actual owner. */
export function artifactInPlace(snap: Snapshot | null, id: string | undefined, place: string) {
  const art = id ? findArtifact(snap?.artifacts, id) : null
  return art?.place === place && snap?.places.some((p) => p.id === place) ? art : null
}

// Exact projected owner plus machine; a common repository/store is not an
// ownership observation. Special lists and missing places are not workspaces.
const workspace = (snap: Snapshot | null, place: string) => snap?.places.find(p => p.id === place && p.id !== 'all' && p.id !== 'needs' && !p.id.startsWith('m:'))
export function artifactWorkspace(snap: Snapshot | null, place: string) {
  const here = workspace(snap, place)
  const machine = here && snap ? (here.machine === snap.host ? null : here.machine) : null
  const items: Artifact[] = []
  const known = new Set(here && snap ? snap.places.filter(p=>p.machine === here.machine && p.id !== 'all' && p.id !== 'needs' && !p.id.startsWith('m:')).map(p=>p.id) : [])
  let unassigned = 0
  if (here && snap) for (const a of snap.artifacts ?? []) {
    if ((a.machine ?? null) !== machine) continue
    if (a.place === here.id) items.push(a)
    else if (!known.has(a.place)) unassigned++
  }
  // Task ownership can be recovered from proof/task IDs. If that source is
  // stale/pending, don't pretend the old owner's projection is actionable.
  const verified = !!here && !!snap && ![...(snap.taskReads ?? []), ...(snap.spaceReads ?? []), ...(snap.artifactReads ?? [])]
    .some(r => r.machine === machine && (!r.hasGood || r.error || r.pending))
  return { items, unassigned, verified, available: !!here }
}

/** Recheck the exact rendered filter context at activation, not merely the
 * artifact's ID after another workspace has become active. */
export function artifactListCurrent(snap: Snapshot | null, place: string, all: boolean, expectedPlace: string, expectedAll: boolean, art: Artifact) {
  if (!snap || place !== expectedPlace || all !== expectedAll) return false
  if (all) return true // retain the existing All-folders viewer routing
  const scope = artifactWorkspace(snap, place)
  return scope.verified && scope.items.some(a => artifactKey(a) === artifactKey(art))
}
