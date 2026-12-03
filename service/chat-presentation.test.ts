import { expect, test } from 'bun:test';
import { bindChatMount, paneMayBeAbsent, paneMount, layoutMount } from '../mods/chat/presentation.js';
import { model, node } from '../test/fixtures/chat-presentation';

test('only the sole possible drawn Chat root binds; tab, space and zoom exclusion use the exact pane', () => {
  const h = model();
  const mount = h.mount(); expect(mount).toEqual({ kind: 'pane', pane: h.target.pane, tab: h.tab.id });
  expect(paneMount(mount, h.spaces, h.panes)).toBe('shown');
  expect(paneMayBeAbsent(mount, h.spaces)).toBe(false);
  for (const kind of ['off-tab', 'off-space', 'zoomed-away']) {
    h.hide(kind); expect(paneMayBeAbsent(mount, h.spaces)).toBe(true); expect(paneMount(mount, h.spaces, h.panes)).toBe('absent');
    h.reveal(); expect(paneMount(mount, h.spaces, h.panes)).toBe('shown');
  }
  // Split companions and unfocused panes remain eligible, including when the
  // earlier exact copy becomes one of two Chat panes. No gate uses focus.
  Object.assign(h.other, { mod: 'chat', terminal: null });
  expect(h.mount()).toBeNull(); expect(paneMount(mount, h.spaces, h.panes)).toBe('shown');
  (h.other as any).mod = 'chat-clone'; expect(h.mount()).toBeNull(); // opaque model props, even a different mod name
  h.tab.zoomed = true; h.target.zoomed = true;
  expect(h.mount()).toEqual(mount); expect(paneMount(mount, h.spaces, h.panes)).toBe('shown');
});

test('ambiguous, replaced or contradictory snapshots and overlays/floats are unknown', () => {
  const h = model(), mount = h.mount();
  expect(bindChatMount({ ...h.props, overlay: 'popup' }, h.tree, h.spaces, h.panes)).toBeNull();
  expect(bindChatMount({ ...h.props, float: 'peek' }, h.tree, h.spaces, h.panes)).toBeNull();
  expect(bindChatMount(h.props, null, h.spaces, h.panes)).toBeNull();
  h.hide('off-tab');
  expect(paneMount(mount, h.spaces, h.panes.filter(p => p !== h.target))).toBe('unknown');
  expect(paneMount(mount, h.spaces, [...h.panes, { ...h.target }])).toBe('unknown');
  h.tab.panes++; expect(paneMount(mount, h.spaces, h.panes)).toBe('unknown'); h.tab.panes--;
  h.tab.active = true; expect(paneMount(mount, h.spaces, h.panes)).toBe('unknown'); h.tab.active = false;
  // Pane moves: the same exact pane now belongs to a shown tab. Never use its
  // original tab or the agent's owning pane to suppress a visible companion.
  h.target.tab = h.nextTab.id; h.tab.panes--; h.nextTab.panes++;
  expect(paneMount(mount, h.spaces, h.panes)).toBe('shown');
  h.target.mod = 'other'; expect(paneMount(mount, h.spaces, h.panes)).toBe('unknown');
  h.target.mod = 'chat'; h.second.active = true; expect(paneMount(mount, h.spaces, h.panes)).toBe('unknown');
  h.second.active = false;
  h.tree.children.push({ id: 'other-chat', type: 'block', content: { mod: 'chat-clone', props: h.props } });
  expect(h.mount()).toBeNull();
});

test('the bundled thread body binds only when its location is unambiguous, then follows real stack/hidden ancestry', () => {
  const h = model(), { tree } = h;
  node(tree, 'panel-body').active = 'tasks'; node(tree, 'tasks').active = 'tasks-thread'; node(tree, 'tasks-thread-body').active = 'tasks-thread-chat';
  const bind = () => bindChatMount({ panel: true }, tree, h.spaces, h.panes, true);
  // A model Chat pane could have the same opaque props. No guess.
  expect(bind()).toBeNull(); h.target.mod = undefined as any; (h.target as any).terminal = "terminal";
  const mount = bind(); expect(mount).toEqual({ kind: 'layout', slot: 'tasks-thread-chat' });
  expect(layoutMount(mount, tree)).toBe('shown');
  for (const [id, active] of [['panel-body', 'files'], ['tasks', 'tasks-list'], ['tasks-thread-body', 'tasks-thread-pr']]) {
    const n = node(tree, id), old = n.active; n.active = active;
    expect(layoutMount(mount, tree)).toBe('absent'); n.active = old;
  }
  node(tree, 'panel').hidden = true; expect(layoutMount(mount, tree)).toBe('absent'); node(tree, 'panel').hidden = false;
  // The Rust active_child falls back to the first *non-hidden* child.
  node(tree, 'tasks-thread-body').active = 'missing'; expect(layoutMount(mount, tree)).toBe('shown');
  node(tree, 'tasks-thread-chat').hidden = true; expect(layoutMount(mount, tree)).toBe('absent');
  node(tree, 'tasks-thread-chat').hidden = false;
  node(tree, 'tasks-thread-chat').content.props = { panel: true, head: true }; expect(layoutMount(mount, tree)).toBe('unknown');
});
