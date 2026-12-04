// SHEP-134: loopback-only fixture for the built standalone recipe viewers
// (measurement) and built app (interaction). Never connects to a real service.
// bun test/fixtures/artifact-table-web.ts BEFORE.html AFTER.html web/dist PORT
import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'

const [before, after, app, portArg] = process.argv.slice(2)
if (!before || !after || !app || !portArg) throw Error('Supply both built viewer files, app dist and port')
const pages = { before: readFileSync(before), after: readFileSync(after) }
const dist = resolve(app), port = Number(portArg)
const actions: unknown[] = []
const machines = [{ id: 'm:fixture', machine: 'fixture', name: 'This computer', here: true, status: 'idle' }]
const places = [{ id: 'alpha', name: 'Synthetic place', machine: 'fixture', level: 2, status: 'idle', mode: 'regular',
  chat: 'p:alpha', where: '/fixture/alpha', reviewScope: { kind: 'space', space: 'alpha', folder: '/fixture/alpha', machine: null, name: 'alpha' } }]
const artifact = { id: 'fixture-ui', title: 'Synthetic artifact · 1000 rows', kind: 'recipe', v: 2, place: 'alpha',
  folder: '/fixture/alpha', at: 1700000100000, machine: null, keeper: 'Fixture agent',
  versions: [{ n: 1, kind: 'recipe', at: 1700000000000 }, { n: 2, kind: 'recipe', at: 1700000100000 }] }
const snapshot = { name: 'Fixture', host: 'fixture', user: 'You', places, machines, tasks: [], needs: [], asks: {},
  artifacts: [artifact], settings: [], sections: [], panels: [], last: {}, read: {} }
const recipe = (n: number, version: number, ui: boolean) => ({ recipe: 1, blocks: [
  { type: 'text', id: 'intro', md: 'Fictional results for presentation timing.' },
  { type: 'table', id: 'results', title: 'Synthetic results', columns: Array.from({ length: 8 }, (_, i) => ({ label: 'Column ' + i, align: i % 2 ? 'right' : 'left' })),
    rows: Array.from({ length: n }, (_, i) => Array.from({ length: 8 }, (_, j) => 'Cell-' + i + '-' + j + (version === 2 ? '-v2' : ''))) },
  { type: 'code', id: 'code', text: 'fixture command' },
  { type: 'form', id: 'draft', fields: [{ name: 'note', label: 'Note', ...(ui ? { kind: 'textarea' } : {}) }, { name: 'ok', kind: 'checkbox', label: 'OK' }], submit: 'Send' },
  { type: 'choice', id: 'pick', question: 'Fixture choice?', options: [{ label: 'Yes' }, { label: 'No' }] },
  ...(ui ? [{ type: 'details', id: 'narrow', summary: 'Nested table fixture', blocks: [{
    type: 'columns', id: 'columns', columns: [[{ type: 'table', id: 'nested-table', columns: ['A', 'B'],
      rows: Array.from({ length: 41 }, (_, i) => ['Nested ' + i, String(i)]) }],
      ...Array.from({ length: 5 }, (_, i) => [{ type: 'text', id: 'column-' + i, md: 'Other column' }])],
  }] }] : []),
] })

Bun.serve({ hostname: '127.0.0.1', port, async fetch(req, server) {
  const u = new URL(req.url), p = u.pathname
  if (p === '/api/ws') return server.upgrade(req) ? undefined : new Response('upgrade failed', { status: 400 })
  if (p === '/before' || p === '/after') return new Response(pages[p.slice(1) as 'before' | 'after'], {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  })
  const match = /^\/api\/artifacts\/fixture-(20|100|250|1000|ui)(\/recipe)?$/.exec(p)
  if (match) {
    const ui = match[1] === 'ui', n = ui ? 1000 : Number(match[1]), v = Number(u.searchParams.get('v') || 1)
    if (!match[2]) return Response.json({ id: 'fixture-' + match[1], title: 'Synthetic artifact · ' + n + ' rows', version: 2,
      versions: [{ v: 1, at: 1700000000000 }, { v: 2, at: 1700000100000 }] })
    if (v !== 1 && v !== 2) return new Response('bad version', { status: 404 })
    return Response.json(recipe(n, v, ui))
  }
  if (p === '/fixture/actions') return Response.json(actions)
  if (p === '/api/me') return Response.json({ off: [] })
  if (p === '/api/action' && req.method === 'POST') {
    const a = await req.json() as any
    if (a.type === 'read' || a.type === 'usage') return Response.json({ ok: true })
    // The only accepted action is an artifact reply/note to the fictional
    // record. Record the exact submitted payload, never send or act on it.
    if (['artifact-send', 'artifact-note'].includes(a.type) && a.artifact === artifact.id && a.place === 'alpha'
        && a.machine === null && [1, 2].includes(a.v)) {
      actions.push(a)
      return Response.json({ ok: true })
    }
    return Response.json({ error: 'Inert fixture refuses action' }, { status: 403 })
  }
  if (p.startsWith('/api/') || req.method !== 'GET') return new Response('fixture only', { status: 404 })
  const path = resolve(dist, p === '/' ? 'index.html' : '.' + p)
  if (!path.startsWith(dist + sep)) return new Response('fixture only', { status: 404 })
  const file = Bun.file(path)
  return await file.exists() ? new Response(file) : new Response('fixture only', { status: 404 })
}, websocket: {
  open(ws) { ws.send(JSON.stringify({ type: 'snapshot', snapshot })) },
  message(ws, raw) {
    const m = JSON.parse(String(raw))
    if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }))
    if (m.type === 'watch') for (const key of m.chats ?? [])
      ws.send(JSON.stringify({ type: 'chat', chat: { key, cli: 'claude', messages: [], top: true, working: false } }))
  },
} })
console.log('Synthetic artifact fixture on loopback', port)
