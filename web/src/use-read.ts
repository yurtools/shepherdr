import { useEffect, useState, useSyncExternalStore } from 'react'
import { pendingRead, ReadLane, type ReadState } from './read-lane.ts'

const idle = () => {}
type Entry = { lane: ReadLane<any>; count: number }
const entries = new Map<string, Entry>()

/** The scope is the immutable read target (including selection/history).
 * Multiple mounted readers share a lane. StrictMode cleanup and selection
 * changes retire the last subscriber's generation, not a future visit. */
export function useRead<T>(key: string, read: () => Promise<T>, { automatic = true, every = 0, revision = '' } = {}) {
  const [entry,setEntry] = useState<Entry>()
  const active = entry?.lane.key === key ? entry : undefined
  useEffect(() => {
    let e = entries.get(key)
    if (!e) { e = {lane:new ReadLane(key,read),count:0}; entries.set(key,e) }
    e.count++
    setEntry(e)
    if (automatic && e.count === 1) void e.lane.request()
    const timer = every ? setInterval(() => void e.lane.request(),every) : undefined
    return () => {
      clearInterval(timer)
      if (!--e.count) { e.lane.dispose(); entries.delete(key) }
    }
  },[key,every,automatic])
  useEffect(() => {
    if (revision && active) void active.lane.request()
  },[revision]) // genuine revision only; initial read is owned by the first effect
  const state = useSyncExternalStore(active?.lane.subscribe ?? (()=>idle),active?.lane.snapshot ?? (()=>pendingRead)) as ReadState<T>
  return {state,refresh:()=>void active?.lane.request(true)}
}
