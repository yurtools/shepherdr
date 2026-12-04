// Optional scratch-only Vite config. Instrument the actual accepted or candidate
// browser source at the three synchronous stages, plus React's layout-effect
// boundary. The normal build and benchmark do not use these marks.
import { mergeConfig } from 'vite'
import config from '../../web/vite.config.ts'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

function replace(code: string, from: string, to: string) {
  assert(code.includes(from), `Profile boundary no longer matches: ${from}`)
  return code.replace(from, to)
}
const probe = (name: string, start: string) => `performance.measure('${name}', { start: ${start}, end: performance.now() })`
const dist = process.env.CHAT_PROFILE_DIST
assert(dist, 'Set CHAT_PROFILE_DIST to a scratch output directory')
export default mergeConfig(config, {
  build: { outDir: resolve(dist), emptyOutDir: true },
  plugins: [{ name: 'chat-budget-profile', enforce: 'pre', transform(code: string, id: string) {
    if (id.endsWith('/web/src/kernel.ts')) {
      code = replace(code, 'let msg: ServerEvent', 'const parseAt = performance.now(); let msg: ServerEvent')
      code = replace(code, 'const before = state\n    if (msg.type', `if (msg.type === 'chat') ${probe('chat.parse', 'parseAt')}\n    const before = state\n    if (msg.type`)
      code = replace(code, 'const chat = retainChat(old, msg.chat)', `const retainAt = performance.now()\n      const chat = retainChat(old, msg.chat)\n      ${probe('chat.retain', 'retainAt')}`)
      return code
    }
    if (id.endsWith('/web/plugins/chat/client.tsx')) {
      code = replace(code, 'const Messages = memo(function Messages({ chat, from }: { chat: Chat; from: string }) {', 'const Messages = memo(function Messages({ chat, from }: { chat: Chat; from: string }) {\n  const renderAt = performance.now()')
      if (code.includes('const plan = useMemo(() => {')) {
        code = replace(code, 'const plan = useMemo(() => {', 'const plan = useMemo(() => {\n    const planAt = performance.now()')
        code = replace(code, 'return { rows, pics, imgLines }', `${probe('chat.plan', 'planAt')}\n    return { rows, pics, imgLines }`)
      } else {
        code = replace(code, 'useMemo(() => planMessages(chat, mine, committedPlan.current),', `useMemo(() => { const planAt = performance.now(); const result = planMessages(chat, mine, committedPlan.current); ${probe('chat.plan', 'planAt')}; return result },`)
      }
      code = replace(code, 'useArrive(list, chat.key)', `useArrive(list, chat.key)\n  useLayoutEffect(() => { ${probe('chat.renderCommit', 'renderAt')} })`)
      return code
    }
  } }],
})
