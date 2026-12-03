import { readFileSync } from 'node:fs';
import { bindChatMount, paneMayBeAbsent, paneMount, layoutMount } from '../../mods/chat/presentation.js';

// Host-shaped inventory, not terminal labels or focus; pane props are opaque.
// This builder is also consumed by the actual planner replay below.
export const layoutTree = () => JSON.parse(readFileSync(new URL('../../layouts/shepherdr.json', import.meta.url), 'utf8'));
export const node = (tree: any, id: string): any => tree.id === id ? tree : tree.children?.map((c: any) => node(c, id)).find(Boolean);
export function model() {
  const tree = layoutTree();
  const target = { pane: 'chat-pane', tab: 'chat-tab', mod: 'chat', terminal: null, zoomed: false, focused: false };
  const other = { pane: 'other-pane', tab: 'chat-tab', terminal: 'test-terminal', zoomed: false, focused: true };
  const next = { pane: 'next-pane', tab: 'next-tab', terminal: 'another-terminal', zoomed: false, focused: false };
  const distant = { pane: 'distant-pane', tab: 'distant-tab', terminal: 'distant-terminal', zoomed: false, focused: false };
  const panes: any[] = [target, other, next, distant];
  const tab = { id: 'chat-tab', active: true, zoomed: false, panes: 2 };
  const nextTab = { id: 'next-tab', active: false, zoomed: false, panes: 1 };
  const first = { id: 'first-space', active: true, tabs: [tab, nextTab] };
  const second = { id: 'second-space', active: false, tabs: [{ id: 'distant-tab', active: true, zoomed: false, panes: 1 }] };
  const spaces = [first, second];
  let reads = { spaces: 0, panes: 0, layout: 0 };
  const props = { terminal: 'synthetic' };
  const native = { bindChatMount, paneMayBeAbsent, paneMount, layoutMount, props: () => props,
    currentSpaces: () => { reads.spaces++; return spaces; }, currentPanes: () => { reads.panes++; return panes; }, layout: () => { reads.layout++; return tree; } };
  const mount = () => bindChatMount(props, tree, spaces, panes);
  const hide = (kind: string) => {
    if (kind === 'off-tab') { tab.active = false; nextTab.active = true; }
    if (kind === 'off-space') { first.active = false; second.active = true; }
    if (kind === 'zoomed-away') { tab.zoomed = true; other.zoomed = true; }
  };
  const reveal = () => { tab.active = true; nextTab.active = false; first.active = true; second.active = false; tab.zoomed = false; other.zoomed = false; };
  return { tree, target, other, next, distant, panes, tab, nextTab, first, second, spaces, props, native, mount, hide, reveal,
    visibilityReads: () => ({ ...reads }), clearReads: () => { reads = { spaces: 0, panes: 0, layout: 0 }; } };
}

