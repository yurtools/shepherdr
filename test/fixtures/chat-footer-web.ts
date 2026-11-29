// Loopback web parity fixture: real Conversation, service adapter and React
// Chat. No terminal, log file, real request or action endpoint.
import '../preload.ts';
import { join } from 'node:path';
import { Conversation } from '../../core/chat-log.js';
import { Compat } from '../../service/compat.ts';

const dist = process.argv[2], port = Number(process.argv[3] ?? 19574);
const compat: any = new Compat(), space = 'fixture', key = 'p:fixture';
const terminal = { state: 'live', address: 'fixture-assistant', status: { app: 'codex', state: 'idle' }, labels: { 'herdr.role': 'coordinator', 'herdr.coordinator.space': space } };
compat.terminalsOf = () => terminal;
compat.firstTask = () => null;
const now = Math.floor(Date.now() / 60000) * 60000;
const conv = new Conversation('codex');
function record(off: number, payload: any) {
  conv.codex({ timestamp: new Date(now).toISOString(), type: 'response_item', payload }, off);
}
function reply(off: number, text: string) { record(off, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }); }
reply(100, 'All sample checks passed.');
reply(200, 'All sample checks passed.');
reply(300, '<hc no-reply/>');
record(400, { type: 'function_call', name: 'exec_command', call_id: 'fixture-call', arguments: '{"cmd":"pwd"}' });
record(500, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<herdr-news task="DEMO-1" event="started">DEMO-1 started: Sample task</herdr-news>' }] });
reply(600, 'A separate reply after task activity.');
const snapshot = compat.snapshot({ host: 'fixture', user: 'You', machines: [{ name: 'fixture', here: true, state: 'connected' }],
  spaces: [{ id: space, name: 'Footer fixture', folder: '/fixture', assistant: terminal.address, machine: null,
    tabs: [{ id: 'main-tab', name: 'Assistant', terminals: [terminal.address] }] }], rows: [], sections: [], artifacts: [] });
const chat = () => compat.chat(key, { conv, machine: null, start: 0, addr: terminal.address, kind: 'codex', historyKey: key }, terminal);
const sockets = new Set<any>();
const sendChat = (ws: any) => ws.send(JSON.stringify({ type: 'chat', chat: chat() }));
Bun.serve({ hostname: '127.0.0.1', port, async fetch(req, server) {
  const path = new URL(req.url).pathname;
  if (path === '/api/ws') return server.upgrade(req) ? undefined : new Response('upgrade failed', { status: 400 });
  if (path === '/fixture/stream' && req.method === 'POST') {
    terminal.status.state = 'working'; reply(700, 'A new streamed reply.');
    for (const ws of sockets) sendChat(ws);
    return new Response('streamed');
  }
  if (path === '/fixture/settle' && req.method === 'POST') {
    terminal.status.state = 'idle'; for (const ws of sockets) sendChat(ws);
    return new Response('settled');
  }
  if (path.startsWith('/api/')) return new Response('not in fixture', { status: 404 });
  const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
  return await file.exists() ? new Response(file) : new Response(Bun.file(join(dist, 'index.html')));
}, websocket: {
  open(ws) { sockets.add(ws); ws.send(JSON.stringify({ type: 'snapshot', snapshot })); },
  message(ws, raw) { const m = JSON.parse(String(raw)); if (m.type === 'watch') sendChat(ws); if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' })); },
  close(ws) { sockets.delete(ws); },
} });
console.log(`Synthetic footer fixture listening on 127.0.0.1:${port}`);
