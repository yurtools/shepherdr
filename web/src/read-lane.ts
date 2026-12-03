import { RefreshLane } from '@core/pane-refresh.js'

export type ReadState<T> = {
  data?: T
  error?: string
  loading: boolean
  manual: boolean
}
export class ReadFailure extends Error {
  constructor(message:string,readonly source?:string) { super(message) }
}
export const pendingRead: ReadState<never> = { loading: true, manual: false }

/** React-neutral adapter to the accepted transaction. A reader is immutable
 * for the lifetime of an entry; retirement fences even uncancellable fetches. */
export class ReadLane<T> {
  readonly lane: any
  state: ReadState<T> = pendingRead
  private listeners = new Set<() => void>()
  constructor(readonly key: string, private read: () => Promise<T>) {
    this.lane = new RefreshLane(key)
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.state
  private changed = (delta: {content:boolean;status:boolean;authority:boolean}) => {
    if (!delta.content && !delta.status) return
    this.state = { data: this.lane.good?.data, error: this.lane.error ?? undefined,
      loading: !this.lane.good && !this.lane.error, manual: this.lane.manual }
    for (const fn of this.listeners) fn()
  }
  request = (manual = false) => this.lane.request(async (ticket:any) => {
    try {
      const data = await this.read()
      const source = (data as any)?.readSource
      if (typeof source==='string') this.lane.rebase(ticket,JSON.stringify([this.key,source]),this.changed)
      return { ok: true, data, contentKey: JSON.stringify(data) }
    } catch (e) {
      if (e instanceof ReadFailure && e.source) this.lane.rebase(ticket,JSON.stringify([this.key,e.source]),this.changed)
      throw e
    }
  }, this.changed, { manual })
  unavailable = (reason: string) => this.lane.unavailable(reason, this.changed)
  dispose = () => this.lane.dispose()
}

/** Validate both transport and payload, not just a successful-looking JSON
 * body. Never cache a proxy error or an absent JSON body as a read. */
export async function readJson<T>(url: string, validate: (x: unknown) => boolean, init?: RequestInit): Promise<T> {
  let response: Response
  try { response = await fetch(url, { cache: 'no-store', ...init }) }
  catch { throw new Error('Cannot reach Shepherdr right now.') }
  let data: any
  try { data = await response.json() } catch { throw new Error(response.ok ? 'Incomplete read.' : `Read failed (HTTP ${response.status}).`) }
  if (!response.ok || data?.error != null || data?.partial === true || data?.complete === false || !validate(data)) throw new ReadFailure(typeof data?.error === 'string' && data.error || (response.ok ? 'Incomplete read.' : `Read failed (HTTP ${response.status}).`), response.ok && typeof data?.readSource==='string' ? data.readSource : undefined)
  return data
}
