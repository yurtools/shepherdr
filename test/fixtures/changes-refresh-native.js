// Scratch-only materialization of Changes' actual view. Copy the mod into
// scratch, rename main.js to changes.js, then use this as main.js.
// Never call Changes.init(), a reader, an action or a live storage write.
import { View } from 'gpui-kit';
import { v_flex, InputState } from 'gpui-base';
import { theme } from 'herdr';
import Changes from './changes.js';
import { RefreshLane } from './core/pane-refresh.js';
import { DiffPreparation } from './core/changes-diff.js';

function lane(scope, data, error = null) {
  const result = new RefreshLane(scope);
  if (data !== null) result.good = { data, contentKey: JSON.stringify(data), authorityKey: JSON.stringify(data) };
  result.error = error;
  return result;
}
const noop = () => {};
const repo = {
  root: '/fixture/repo', name: 'repo', branch: 'main', count: 2,
  files: [
    { path: 'example.txt', status: 'M', add: 1, del: 1 },
    { path: 'new.txt', status: 'A', add: 2, del: 0 },
  ],
};
const lines = ['@@ -1 +1 @@', '-previous text', '+retained preview'];
const preparation = new DiffPreparation(lines);
while (!preparation.step()) {} // deliberately tiny fixture only
const prepared = Object.freeze({ prepared: preparation.result, receipt: 'a'.repeat(64) });
function panel(state, cx) {
  const p = Object.create(Changes.prototype), error = state === 'error', stale = state === 'stale';
  const context = { key: state, snapshot: lane(state, error ? null : { repos: [repo] }, error ? 'Git status could not be read' : null),
    diff: error ? null : lane(state + ':diff', prepared, stale ? 'Diff could not be read' : null),
    refreshClick: noop, refreshKey: noop };
  Object.assign(p, {
    context, repos: error ? [] : [repo], open: error ? null : { root: repo.root, path: 'example.txt' },
    filter: error ? '' : repo.root, collapsed: new Set(), manualShown: error,
    input: InputState.new({ value: 'Keep this commit draft' }), handle: cx.focus_handle(),
    // Every event remains inert. Do not resolve real spaces or invoke I/O.
    valid: () => false, commit: noop, select: noop, activate: noop,
  });
  if (state === 'preparing') context.diff.manual = true;
  p.prepareList();
  return p;
}
export default class Fixture extends View {
  init(_props, cx) { this.panels = ['ready','preparing','stale','error'].map(state => panel(state, cx)); }
  render(cx) { return v_flex().w(340).gap(8).bg(theme().background)
    .children(this.panels.map(p => p.view(cx).id(p.context.key).h(310).flex_none())); }
}
