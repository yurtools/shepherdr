// Isolated native command/document fixture. No window, core, linked host, or real folder is written.
// Like herdr-app, closing the last tab with confirmation removes its space from that machine's document.
import { beforeEach, expect, mock, test } from 'bun:test';
import { fakeHerdr } from '../../service/fake-herdr';
import { fakeGpuiBase, fakeGpuiKit } from '../../service/fake-gpui';
import { spacesFromDoc } from '../../core/spaces.js';

const remote = 'linked';
const home = '/fixture/home';
const tab = (id: string, terminal: string) => ({ id, name: 'Terminal', root: { type: 'block', id: `p-${id}`, content: { type: 'terminal', terminal } } });
const space = (id: string, folder: string, tabs: ReturnType<typeof tab>[]) => ({ id, name: folder.split('/').pop(), folder, tabs });
let docs: Map<string | null, { spaces: ReturnType<typeof space>[] }>;
let state: Map<string, any>, calls: any[], notices: any[];
let connected: boolean, missingTemplate: boolean, failKeep: boolean, misplaced: boolean, vanishBeforeClose: boolean, usedShell: boolean, disconnectAfterCreate: boolean;
let selected: string, serial: number;
const ok = (value: any = {}) => ({ code: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '' });
const no = (error: string) => ({ code: 1, stdout: JSON.stringify({ error }), stderr: error });
const local = (id: string) => id.split('/').pop()!;
const qualify = (id: string, machine: string | null) => machine ? `${machine}/${id}` : id;
const machineOf = (id: string) => id.includes('/') ? id.split('/')[0] : null;
const document = (machine: string | null) => docs.get(machine)!;
const nativeSpaces = () => [null, ...(connected ? [remote] : [])].flatMap(m => spacesFromDoc(document(m), m as any).map(s => ({
  ...s, named: true, active: s.id === selected, tabs: s.tabs.map(t => ({ ...t, terminals: t.terminals.map(terminal => ({ terminal })) })),
})));
function target(id: string) { return document(machineOf(id)).spaces.find(s => s.id === local(id)); }
function argsOf(args: string[]) { return Object.fromEntries(Array.from({ length: (args.length - 2) / 2 }, (_, i) => [args[i * 2 + 2].slice(2), args[i * 2 + 3]])); }
const machineRows = () => [{ name: null, layout: 'ready' }, { name: remote, layout: connected ? 'ready' : 'unavailable' }];
const theme = new Proxy({}, { get: () => '#444444' });
mock.module('gpui-kit', () => fakeGpuiKit());
mock.module('gpui-base', () => fakeGpuiBase());
mock.module('herdr', () => fakeHerdr({
  appHome: () => '/fixture/app', home: () => home, shared: (k: string) => state?.get(k), setShared: (k: string, v: any) => state.set(k, v),
  spaces: nativeSpaces, panes: () => [], terminals: () => [], agents: () => [], machines: machineRows,
  focused: () => ({ space: selected }), layout: () => ({ id: 'root' }), theme: () => theme, window: () => ({ platform: 'linux' }),
  notify: (n: any) => notices.push(n), readTextFile: async () => '{}',
  run: (name: string, data: any) => { if (name === 'space.select') selected = data.id; },
  hc: async (args: string[]) => {
    calls.push(['hc', args]);
    if(args[0]==='machine')return ok({machines:[{name:remote,id:'fixture-core',state:connected?'connected':'offline'}]});
    if(args[0]==='get'){
      const launch=calls.filter(c=>c[0]==='hc'&&c[1][0]==='run').at(-1)?.[1];
      if(!launch)return no('missing terminal');
      const labels=Object.fromEntries(launch.flatMap((a:string,i:number)=>a==='--label'?[launch[i+1].split('=')]:[]));
      const cwd=launch[launch.indexOf('--cwd')+1];
      return ok({address:args[1],state:'live',created_ms:1,pid:11,cwd,foreground:{name:'codex',pid:12,cwd},status:{app:'codex',state:'idle'},labels});
    }
    if (args[0] === 'run') return ok({ address: 'assistant', first_message: { sent: true } });
    return ok();
  },
  exec: async (bin: string, args: string[], opts?: { on?: string }) => {
    if (bin === 'sh') {
      if(args[2]==='managed-admission'){const req=JSON.parse(args[3]),owner=opts?.on?'fixture-core':'fixture-local';if(req.op==='claim')return ok({version:1,admissionMode:"scoped",owner,epoch:0,token:'fixture'});if(req.op==='dispatch'){calls.push(['hc',req.argv]);return ok({version:1,admissionMode:"scoped",owner,epoch:0,result:ok({address:'assistant',first_message:{sent:true}})});}return ok({version:1,admissionMode:"scoped",owner,epoch:0});}
      if (args[1] === 'printf %s "$HOME"') return ok(`${home}/${opts?.on ?? 'local'}`);
      if (args[1].includes('cat "$dir/$1.md"')) return missingTemplate && opts?.on === remote
        ? { code: 1, stdout: '', stderr: 'No such file' } : ok('---\ncommand: codex\n---\nAssistant instructions.');
      return ok();
    }
    if (bin === 'git') return { code: 1, stdout: '', stderr: '' };
    if (bin === 'hc') {
      if (args[0] === 'ls') return ok({terminals:[]});
      if (args[0] === 'get') return ok({ state: 'live', foreground: { argv: ['bash'] } });
      if (args[0] === 'read') return ok(usedShell ? '$ echo work\nwork\n$\n$' : '$');
    }
    if (bin !== 'herdr-app') return ok();
    if (args[0] === 'ls') return ok({ spaces: nativeSpaces() });
    const name = args[1], data = argsOf(args); calls.push([name, data]);
    if (name === 'space.new') {
      const machine = data.machine || null, id = `sp${++serial}`, tid = `tab${serial}`, terminal = `shell${serial}`;
      document(machine).spaces.push({ ...space(id, data.folder, [tab(tid, terminal)]), name: data.name || 'Home' });
      selected = qualify(id, machine);
      if (disconnectAfterCreate && machine === remote) connected = false;
      return ok({ space: selected, tab: qualify(tid, machine), terminal: qualify(terminal, machine) });
    }
    if (name === 'space.select') { selected = data.id; return ok(); }
    if (name === 'terminal.keep') {
      if (failKeep) return no('Could not attach Assistant');
      // A stale/incorrect keep receipt must not authorize removal in the new space.
      const dest = misplaced ? qualify('sp1', machineOf(selected)) : selected;
      target(dest)!.tabs.push(tab('assistant-tab', local(data.terminal)));
      return ok({ tab: qualify('assistant-tab', machineOf(dest)), pane: qualify('assistant-pane', machineOf(dest)) });
    }
    if (name === 'tab.close') {
      const machine = machineOf(data.id), doc = document(machine), s = doc.spaces.find(s => s.tabs.some(t => t.id === local(data.id)))!;
      if (vanishBeforeClose) s.tabs = s.tabs.filter(t => t.id !== 'assistant-tab');
      if (s.tabs.length === 1 && data.confirmed !== 'true') return no('space.close ends its terminals: pass confirmed: true');
      s.tabs = s.tabs.filter(t => t.id !== local(data.id));
      if (!s.tabs.length) doc.spaces = doc.spaces.filter(p => p !== s);
      return ok();
    }
    return ok();
  },
}));
(globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
const C = await import('../../mods/tabs-tasks/coordinator.js');
const { default: Sidebar } = await import('../../mods/spaces-chat/main.js');
const { Model } = await import('../../service/model.ts');
const cx: any = { timer: { every() {}, after() {} }, spawn() {}, notify() {} };
const grouped = (sidebar: any) => sidebar.grouped(theme, false).map((row: any) => row.calls.find(([name]: any) => name === 'id')?.[1][0]);
const newSidebar = () => { const s: any = new Sidebar(); s.init({}, cx); s.links.machines = [{ name: remote, state: connected ? 'connected' : 'unreachable' }]; s.links.read = true; return s; };
const closeCalls = () => calls.filter(c => c[0] === 'tab.close');
const existingLocal = () => structuredClone(document(null));

beforeEach(() => {
  docs = new Map([[null, { spaces: [space('sp1', '/fixture/local/project', [tab('tb1', 'shell1')])] }],
    [remote, { spaces: [space('sp1', '/fixture/linked/project', [tab('tb1', 'shell1')])] }]]);
  state = new Map(); calls = []; notices = []; connected = true; missingTemplate = true;
  failKeep = misplaced = vanishBeforeClose = usedShell = disconnectAfterCreate = false; selected = 'sp1'; serial = 1;
});

test('missing remote Assistant template must not delete the newly created space (even with sync disabled)', async () => {
  const original = existingLocal(), sidebar = newSidebar();
  state.set('addons.off', ['machines']);
  expect(grouped(sidebar)).toEqual(['machine-local', 'space-sp1', 'machine-linked', 'space-linked/sp1']);
  const id = await C.createSpace('/fixture/linked/new', {}, remote, '🌱');
  expect(id).toBe('linked/sp2');
  expect(notices.some(n => n.title === "Assistant didn't open" && n.body.includes('template has no launch command or instructions'))).toBe(true);
  expect(target(id)?.tabs.map(t => t.id)).toEqual(['tab2']);
  expect(closeCalls()).toEqual([]);
  expect(state.get('spaces-chat').icons[id]).toBe('🌱');
  expect(document(null)).toEqual(original);
  // Existing and new rows share the linked header, not the local header (same raw space id).
  sidebar.born[id] = Date.now() - 1600;
  expect(grouped(sidebar)).toEqual(['machine-local', 'space-sp1', 'machine-linked', 'space-linked/sp1', 'space-linked/sp2']);
  // Fresh model and native sidebar read the saved documents, not an optimistic row.
  const snapshot: any = {};
  const hub: any = { terminals: new Map(), call: async (method: string, p: any) => {
    if (method === 'machine.list') return {machines:[{name:remote,id:'linked-core',state:connected?'connected':'off'}]};
    if (method === 'doc.get') return { value: structuredClone(document(p.on ?? null)), version: 1 };
    throw new Error(method);
  } };
  const model = new Model(hub, { put: (key: string, value: any) => { snapshot[key] = value; } } as any);
  const refresh = async (machines: string[]) => { (model as any).machines = machines; (model as any).known=[{name:remote,coreId:'linked-core',state:connected?'connected':'off'}]; await (model as any).readDocs(); (model as any).build(); };
  await refresh([remote]);
  expect(snapshot.spaces.spaces.map((s: any) => s.id)).toEqual(['sp1', 'linked/sp1', id]);
  expect(snapshot.spaces.spaces.find((s: any) => s.id === id).tabs[0].terminals).toEqual(['linked/shell2']);
  connected = false;
  await refresh([]);
  // Web retains the exact registered owner's stale rows so an open task
  // does not jump to a different space on loss of transport. Native still
  // shows its connection placeholder; no new launch or layout write.
  expect(snapshot.spaces.spaces.map((s: any) => s.id)).toEqual(['sp1','linked/sp1',id]);
  expect(snapshot.spaces.spaces.filter((s:any)=>s.machine===remote).every((s:any)=>!!s.readError)).toBe(true);
  expect(grouped(newSidebar())).toEqual(['machine-local', 'space-sp1', 'machine-linked', 'machine-connection-linked']);
  expect(document(remote).spaces.find(s => s.id === local(id))?.tabs.map(t => t.id)).toEqual(['tab2']);
  connected = true;
  await refresh([remote]); await refresh([remote]);
  expect(snapshot.spaces.spaces.map((s: any) => s.id)).toEqual(['sp1', 'linked/sp1', id]);
  expect(grouped(newSidebar())).toEqual(['machine-local', 'space-sp1', 'machine-linked', 'space-linked/sp1', 'space-linked/sp2']);
  expect(document(null)).toEqual(original);
});

test('a failed keep and a misplaced replacement both leave the initial shell', async () => {
  missingTemplate = false; failKeep = true;
  const first = await C.createSpace('/fixture/linked/first', {}, remote);
  expect(target(first)?.tabs.map(t => t.id)).toEqual(['tab2']);
  failKeep = false; misplaced = true;
  const second = await C.createSpace('/fixture/linked/second', {}, remote);
  expect(target(second)?.tabs.map(t => t.id)).toEqual(['tab3']);
  expect(closeCalls()).toEqual([]);
});

test('home space creation retains its only shell on Assistant failure and restores focus', async () => {
  const id = await C.makeHomeSpace(remote);
  expect(target(id)?.tabs.map(t => t.id)).toEqual(['tab2']);
  expect(selected).toBe('sp1'); expect(closeCalls()).toEqual([]);
  expect(await C.makeHomeSpace(remote)).toBe(id);
  expect(document(remote).spaces.map(s => s.id)).toEqual(['sp1', 'sp2']);
});

test('a disconnected Assistant start keeps its pending request and the saved terminal across reconnect', async () => {
  disconnectAfterCreate = true;
  const id = await C.createSpace('/fixture/linked/pending', {}, remote);
  expect(target(id)?.tabs.map(t => t.id)).toEqual(['tab2']);
  expect(state.get('coordinator.pending')[id].settings).toEqual({});
  expect(closeCalls()).toEqual([]);
  connected = true;
  expect(grouped(newSidebar())).toEqual(['machine-local', 'space-sp1', 'machine-linked', 'space-linked/sp1', 'space-linked/sp2']);
  // Explicitly choosing no Assistant continues to make an ordinary terminal space.
  disconnectAfterCreate = false;
  const shellOnly = await C.createSpace('/fixture/linked/terminal-only', null, remote);
  expect(target(shellOnly)?.tabs.map(t => t.id)).toEqual(['tab3']);
  expect(closeCalls()).toEqual([]);
});

test('successful local and remote starts replace a fresh shell only in the new space', async () => {
  missingTemplate = false;
  for (const machine of [null, remote]) {
    const id = await C.createSpace(`/fixture/${machine ?? 'local'}/new`, {}, machine);
    expect(target(id)?.tabs.map(t => t.id)).toEqual(['assistant-tab']);
    expect(document(machine).spaces[0].tabs.map(t => t.id)).toEqual(['tb1']);
  }
  expect(closeCalls().map(c => c[1].id)).toEqual(['tab2', 'linked/tab3']);
  expect(closeCalls().every(c => c[1].confirmed !== 'true')).toBe(true);
});

test('a shell in use is never discarded; a last-tab race cannot close the space', async () => {
  missingTemplate = false; usedShell = true;
  const first = await C.createSpace('/fixture/linked/used', {}, remote);
  expect(target(first)?.tabs.map(t => t.id)).toEqual(['tab2', 'assistant-tab']);
  usedShell = false; vanishBeforeClose = true;
  const second = await C.createSpace('/fixture/linked/race', {}, remote);
  expect(target(second)?.tabs.map(t => t.id)).toEqual(['tab3']);
});
