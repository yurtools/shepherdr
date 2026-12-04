// Loopback-only frontend benchmark: actual Compat/Live, synthetic history and
// task rows. No APIs can execute an action, contact a provider or operate a task.
import '../preload.ts'
import { join } from 'node:path'
import { Compat } from '../../service/compat.ts'
import { Live } from '../../service/live.ts'
import type { Watcher } from '../../service/chats.ts'

const [dist, portArg = '19586'] = process.argv.slice(2)
const port = Number(portArg)
const picture = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAU0lEQVR4nO3PQQ3AIADAQMAa1nCGsYngcVnSU9DOfe74s6UDXjWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaB9nx4B6p+qxisAAAAASUVORK5CYII='), c => c.charCodeAt(0))
const pictures = ['one', 'two', 'three', 'four'].map(n => `/fixture/${n}.png`)
const start = Date.parse('2025-01-01T12:00:00Z')
const terminal = { address: 'assistant', state: 'live', foreground: { pid: 100, argv: ['codex'] }, status: { state: 'working', app: 'codex', msg: 'Checking fixture' }, labels: { 'herdr.role': 'coordinator', 'herdr.coordinator.space': 'fixture' } }
const reader = { addr: 'assistant', state: 'ready', machine: null, kind: 'codex', start: 0, historyKey: 'fixture', conv: { items: [] as any[], meta: { model: 'gpt-5.4', at: start }, doing: 'Checking fixture' } }
const spaces = [{ id: 'fixture', name: 'Chat history budget', folder: '/fixture', assistant: 'assistant', machine: null }, { id: 'elsewhere', name: 'Elsewhere', folder: '/elsewhere', machine: null }]
const compat: any = new Compat()
compat.terminalsOf = (a: string) => a === 'assistant' ? terminal : null
compat.terminalsAll = () => [terminal]
compat.firstTask = () => null
compat.asks = { open: new Map(), of: () => [] }
compat.secrets = { asks: () => [] }
const watchers = new Set<Watcher>()
const fakeChats: any = { watch(_a: string, w: Watcher) { watchers.add(w); w(reader as any, terminal) }, unwatch(_a: string, w: Watcher) { watchers.delete(w) }, reader: () => reader }
const live = new Live({ terminals: new Map([['assistant', terminal]]), on() {} } as any, { on() {}, load: async () => ({}) } as any, () => null, 'fixture')
live.compat = compat; live.chats = fakeChats
let rows: any[] = []
const snapshot = () => live.setSnapshot(compat.snapshot({ host: 'fixture', user: 'You', machines: [{ name: 'fixture', here: true, state: 'connected' }], spaces, rows, sections: [], artifacts: [] }))
const publish = () => { for (const w of watchers) w(reader as any, terminal) }
let expected: string[] = []
const reset = (messages: number, tasks: number) => {
  reader.conv.items = Array.from({ length: messages }, (_, n) => ({ id: `m${n}`, kind: n % 2 ? 'agent' : 'user', at: start + n * 1000, text: n % 2 ? `Synthetic reply ${n}. **Keep this text selected.**\n\n\`example ${n}\`` : `Synthetic request ${n}.` }))
  reader.conv.items.push({ id: 'tail', kind: 'agent', at: start + messages * 1000, text: 'Synthetic reply streaming 0.' })
  // Ninety percent of tasks contribute start and done news to this history.
  // Interleave them with messages, leaving their progress outside the timeline.
  rows = Array.from({ length: tasks }, (_, n) => {
    const here = n < tasks * .9, at = start + Math.floor(n / tasks * messages * 900)
    return { id: n + 1, ref: `DEMO-${n + 1}`, key: `demo#${n + 1}`, title: `Fixture task ${n + 1}`, space: here ? 'fixture' : 'elsewhere', folder: here ? '/fixture' : '/elsewhere', machine: null, list: 'Fixture tasks', section: here ? 'done' : 'working', started: at, ...(here ? { done_at: at + 500, summary: `Synthetic result ${n + 1}` } : {}) }
  })
  snapshot(); publish()
  expected = compat.chat('p:fixture', reader, terminal).messages.map((m: any) => m.id)
}
reset(60, 50)
Bun.serve({ hostname: '127.0.0.1', port, async fetch(req, server) {
  const url = new URL(req.url), path = url.pathname
  if (path === '/api/ws') return server.upgrade(req, { data: { who: 'fixture' } }) ? undefined : new Response('upgrade failed', { status: 400 })
  if (path === '/fixture/control' && req.method === 'POST') {
    const { kind, n, messages, tasks } = await req.json() as any
    const began = performance.now()
    if (kind === 'reset' && [60, 600].includes(messages) && [50, 500].includes(tasks)) reset(messages, tasks)
    else if (kind === 'stream' && Number.isInteger(n)) { reader.conv.items.at(-1).text = `Synthetic reply streaming ${n}.`; publish() }
    else if (kind === 'earlier' && n === 1 && !reader.conv.items.some(m => m.id === 'earlier')) { reader.conv.items.unshift({ id: 'earlier', kind: 'agent', at: start - 1000, text: 'Earlier synthetic reply.' }); publish() }
    else if (kind === 'reply' && n === 1 && !reader.conv.items.some(m => m.id === 'reply')) { reader.conv.items.push({ id: 'reply', kind: 'agent', at: start + 1000000, text: 'New synthetic reply.' }); publish() }
    else if (kind === 'progress' && Number.isInteger(n)) { rows = rows.map(r => ({ ...r, pct: n, sub: `Progress ${n}`, left: n, said: { text: `Progress ${n}`, done: n, left: n } })); snapshot() }
    else if (kind === 'media' && n === 1 && !reader.conv.items.some(m => m.id === 'media')) {
      reader.conv.items.push({ id: 'media', kind: 'user', at: start + 1001000, text: 'Synthetic attached pictures.', paths: pictures.slice(0, 2), replyTo: 'Synthetic reply 51. Keep this text selected.' },
        { id: 'album', kind: 'user', at: start + 1002000, paths: pictures.slice(2) }); publish()
    }
    else return new Response('unknown event', { status: 400 })
    return Response.json({ ...(kind === 'reset' ? { expected } : {}), handlerMs: performance.now() - began })
  }
  if (path === '/api/reach') return Response.json({ from: 'fixture', spaces: [], checked: 0 })
  if (path === '/api/file' && url.searchParams.get('chat') === 'p:fixture' && pictures.includes(url.searchParams.get('path') ?? '')) return new Response(picture, { headers: { 'Content-Type': 'image/png' } })
  if (path.startsWith('/api/')) return new Response('Inert benchmark: no actions', { status: 404 })
  const file = Bun.file(join(dist, path === '/' ? 'index.html' : path))
  return await file.exists() ? new Response(file) : new Response(Bun.file(join(dist, 'index.html')))
}, websocket: { open(ws) { live.join(ws as any) }, message(ws, raw) { live.message(ws as any, String(raw)) }, close(ws) { live.leave(ws as any) } } })
console.log(`Synthetic history fixture on 127.0.0.1:${port}`)
