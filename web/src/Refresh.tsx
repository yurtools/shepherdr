import type { ReadState } from './read-lane.ts'

/** Non-modal, persistent status with an accessible retry. No busy cycle on
 * equal automatic reads. Keep the button available for one trailing request. */
export function Refresh({ state, refresh, label = 'Refresh' }: {
  state: Pick<ReadState<unknown>, 'error' | 'loading' | 'manual' | 'data'>; refresh: () => void; label?: string
}) {
  return <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1 text-xs">
    <div role="status" aria-live="polite" className={`min-w-0 flex-1 break-words ${state.error ? 'text-need-fg' : 'text-fg3'}`}>
      {state.error ? <>{state.data !== undefined ? 'Showing last verified data. ' : 'Read failed. '}{state.error}{state.manual ? ' Retrying…' : ''}</> :
        state.manual ? 'Refreshing…' : state.loading ? 'Reading…' : ''}
    </div>
    <button type="button" aria-label={label} aria-busy={state.manual} onMouseDown={e => e.preventDefault()} onClick={refresh}
      className="press-dim shrink-0 rounded-md border border-line px-2.5 py-1.5 text-fg2 hover:bg-hover phone:min-h-9">{state.error ? 'Retry' : 'Refresh'}</button>
  </div>
}
