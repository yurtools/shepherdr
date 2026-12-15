// Native recovery dialog with inert helper responses, no process or settings effects.
import { beforeEach, expect, mock, test } from 'bun:test';
import { fakeHerdr } from '../../service/fake-herdr';
import { fakeGpuiKit, fakeGpuiBase, built, byId, handler } from '../../service/fake-gpui';
let calls: any[], responses: any[];
mock.module('gpui-kit', () => fakeGpuiKit());
mock.module('gpui-base', () => fakeGpuiBase());
mock.module('herdr', () => fakeHerdr({
  theme: () => new Proxy({}, { get: () => '#444444' }), props: () => ({ overlay: 'fixture' }),
  exec: async (_cmd: string, args: string[]) => {
    calls.push(JSON.parse(args[3])); const out = responses.shift();
    if (out instanceof Promise) return await out;
    return { code: 0, stdout: JSON.stringify(out), stderr: '' };
  },
}));
const { default: Restarts } = await import('../../mods/workspace-restarts/main.js');
const op = 'a'.repeat(12);
const row = (canRecover = false) => ({ version: 1, owner: 'owner', operation: op, old: 't4', phase: 'stopped', title: 'Feature', message: 'Previous process stopped.', canRecover });
const list = { version: 1, owner: 'owner', restarts: [row()] };
beforeEach(() => { calls = []; responses = []; built.length = 0; });
function harness() {
  let work: any;
  const cx: any = { notify() {}, stop_propagation() {}, spawn: (fn: any) => { work = fn(cx); } };
  const view: any = new Restarts();
  const draw = () => { built.length = 0; view.render(); };
  const click = (id: string) => { draw(); handler(byId(id), 'on_click')!({}, cx); };
  view.init({}, cx);
  return { view, draw, click, settle: async () => await work };
}
test('opening only inspects; explicit recovery follows the same freshly verified attempt', async () => {
  responses = [list, row(true), row(false)];
  const h = harness(); await h.settle(); h.draw();
  expect(calls).toEqual([{ version: 1, op: 'list' }]);
  expect(handler(byId(`restart-recover-${op}`), 'on_click')).toBeUndefined();
  h.click(`restart-inspect-${op}`); await h.settle();
  h.click(`restart-recover-${op}`); await h.settle();
  expect(calls.slice(1)).toEqual([
    { version: 1, owner: 'owner', op: 'status', operation: op },
    { version: 1, owner: 'owner', op: 'recover', operation: op },
  ]);
});
test('closing fences a late helper response without dispatching recovery', async () => {
  let resolve: any;
  responses = [new Promise(r => { resolve = r; })];
  const h = harness(); h.view.close();
  resolve({ code: 0, stdout: JSON.stringify(list) }); await h.settle();
  expect(h.view.rows).toEqual([]); expect(calls).toHaveLength(1);
});
