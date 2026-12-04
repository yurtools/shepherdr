import { rebootUiAction } from '../core/reboot-ui.js'
import { exec } from './model.ts'
import type { Hub } from './hub.ts'
import type { RebootRequest, RebootView, RebootCleanupRequest, RebootCleanupView } from '../web/shared/types.ts'

// A dedicated, already-authenticated web endpoint, not a generic voice/tool
// Action. Read the current core and actual direct links, not snapshot counts.
export function rebootAction(hub: Hub, request: RebootRequest): Promise<RebootView>
export function rebootAction(hub: Hub, request: RebootCleanupRequest): Promise<RebootCleanupView>
export async function rebootAction(hub: Hub, request: RebootRequest | RebootCleanupRequest): Promise<RebootView | RebootCleanupView> {
  const io = {
    hc: async (args: string[]) => {
      const method = args[0] === 'server' ? 'server.status' : args[0] === 'machine' ? 'machine.list' : null
      if (!method) throw Error('Only direct owner discovery is available.')
      return { code: 0, stdout: JSON.stringify(await hub.call(method, {})), stderr: '' }
    },
    invoke: (argv: string[], on: string | null) => exec(hub, argv, on, 45),
  }
  return await rebootUiAction(io, request) as RebootView | RebootCleanupView
}
