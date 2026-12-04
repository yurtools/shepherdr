import { Component, type ReactNode } from 'react'

// Only the task's conversation is replaceable. Its owner, task header, and
// Terminal tab must remain mounted even when a Chat component throws.
export class TaskChatBoundary extends Component<{
  children: ReactNode
  terminal?: () => void
  compact?: boolean
}, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="status" className={this.props.compact ? 'flex items-center gap-1 text-xs text-fg3' : 'flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-sm text-fg2'}>
        <span>{this.props.compact ? 'Chat tools unavailable' : 'Task Chat could not be displayed.'}</span>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className="rounded-control border border-line px-3 py-1.5 text-fg hover:bg-hover" onClick={() => this.setState({failed:false})}>Retry Chat</button>
          {this.props.terminal && <button type="button" className="rounded-control border border-line px-3 py-1.5 text-fg hover:bg-hover" onClick={this.props.terminal}>Open Terminal</button>}
        </div>
      </div>
    )
  }
}
