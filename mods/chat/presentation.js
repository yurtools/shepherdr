// Host visibility is not focus. These are *structural* candidates from the
// published chrome and model snapshots, not a last-draw or activity clock.
// The host does not pass a pane/slot id to a pane's ordinary mod props. Bind
// once, in the actual top-level render, ONLY when there is one possible
// location for that copy. In particular, two Chat panes in a shown split are
// ambiguous (pane props are opaque). Never guess from terminal labels.
const UNKNOWN = "unknown", SHOWN = "shown", ABSENT = "absent";
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const unique = xs => xs.length === 1 ? xs[0] : null;
const id = x => typeof x === "string" && x.length > 0;
const flag = x => typeof x === "boolean";
const bodyProps = p => object(p) && p.panel === true && Object.keys(p).length === 1;
const chat = p => p?.mod === "chat";

// Props are the host's values, not a component name guessed from a label.
// A clone with the same props is another possible root, regardless of name.
function sameProps(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameProps(v, b[i]));
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameProps(a[k], b[k]));
}

function chrome(tree) {
  const blocks = [], headers = [], ids = new Set();
  let context = false, valid = true;
  function walk(n, shown) {
    if (!object(n) || !id(n.id) || ids.has(n.id) || n.hidden !== undefined && !flag(n.hidden)) { valid = false; return; }
    ids.add(n.id);
    // Stack headers use their given props. Pane headers and floats receive
    // host-stamped pane/float props and are excluded at the binder below.
    if (shown && id(n.header?.content?.mod)) headers.push(n.header.content);
    if (n.type === "block") {
      if (!object(n.content)) { valid = false; return; }
      if (id(n.content.mod)) blocks.push({ node: n, shown });
      if (shown && n.content.tab === "active") context = true;
      return;
    }
    if (!["row", "column", "stack"].includes(n.type) || !Array.isArray(n.children) || n.children.some(c => !object(c)) ||
        n.type === "stack" && n.active != null && !id(n.active)) { valid = false; return; }
    // Exactly Node::active_child: a missing/hidden selected child falls back
    // to the first non-hidden child. Do not treat an unknown selection as hide.
    const children = n.children.filter(c => !c.hidden);
    const active = n.type === "stack" ? children.find(c => c.id === n.active) ?? children[0] : null;
    for (const c of n.children) walk(c, shown && !c.hidden && (n.type !== "stack" || c === active));
  }
  // render_node receives the root itself; only its children are hide-filtered.
  walk(tree, true);
  return valid ? { blocks, headers, context } : null;
}

function owners(spaces) {
  if (!Array.isArray(spaces) || spaces.some(s => !object(s) || !id(s.id) || !flag(s.active) || !Array.isArray(s.tabs))) return null;
  const active = unique(spaces.filter(s => s.active));
  if (!active || new Set(spaces.map(s => s.id)).size !== spaces.length) return null;
  const tabs = spaces.flatMap(space => space.tabs.map(tab => ({ space, tab })));
  if (tabs.some(({tab}) => !object(tab) || !id(tab.id) || !flag(tab.active)) || new Set(tabs.map(({tab}) => tab.id)).size !== tabs.length) return null;
  return { active, tabs };
}

function tabPanes(owner, panes) {
  const { space, tab } = owner;
  if (!Array.isArray(panes) || space.tabs.filter(t => t.active).length !== 1 || !flag(tab.zoomed)) return null;
  const rows = panes.filter(p => p?.tab === tab.id);
  if (rows.length !== tab.panes || rows.some(p => !id(p.pane) || !flag(p.zoomed)) || new Set(rows.map(p => p.pane)).size !== rows.length) return null;
  const zoom = rows.filter(p => p.zoomed);
  if (zoom.length !== Number(tab.zoomed)) return null;
  return { rows, shown: tab.zoomed ? zoom : rows };
}

// Used only during real root draw, never later to guess a copy's identity.
// `panel` means PanelHost's body, not a nested Chat or the task header.
export function bindChatMount(props, tree, spaces, panes, panel = false) {
  if (!object(props) || props.overlay != null || props.float != null || props.pane != null) return null;
  const l = chrome(tree), model = owners(spaces);
  if (!l || !model) return null;
  const active = unique(model.tabs.filter(o => o.space === model.active && o.tab.active));
  const current = active && tabPanes(active, panes);
  if (!current) return null;
  // All shown mod panes have opaque props (including custom mod clones).
  // Treat them as possible roots instead of assuming another mod name is safe.
  const rivals = l.context ? current.shown.filter(p => p.terminal == null || id(p.mod)) : [];
  const chromeRivals = l.blocks.filter(b => b.shown && sameProps(b.node.content.props, props));
  if (l.headers.some(h => sameProps(h.props, props))) return null;
  if (panel) {
    // Only the bundled body slot, and no other possible body root in the
    // chrome or active model tab. Overlay/float copies have host-stamped props.
    if (!bodyProps(props) || rivals.length) return null;
    const match = unique(chromeRivals);
    if (match?.node.id !== "tasks-thread-chat" || !chat(match.node.content)) return null;
    return { kind: "layout", slot: match.node.id };
  }
  if (props.panel === true || !l.context || chromeRivals.length) return null;
  const pane = unique(rivals);
  if (!chat(pane) || panes.filter(p => p?.pane === pane.pane).length !== 1) return null;
  return { kind: "pane", pane: pane.pane, tab: active.tab.id };
}

// Visible work should not deserialize both large host lists for every
// preparation slice. While the original tab is active and unzoomed it is
// possibly mounted; that is sufficient to keep working. The tab hint is
// NEVER evidence of absence (the pane might have moved). Check the exact
// current pane only when the tab/space/zoom could exclude it.
export function paneMayBeAbsent(mount, spaces) {
  const model = owners(spaces);
  if (mount?.kind !== "pane" || !model) return false;
  const hint = model.tabs.find(o => o.tab.id === mount.tab);
  return !hint || !hint.space.active || !hint.tab.active || hint.tab.zoomed === true;
}

// A binding belongs to this copy for its entire lifetime. A changed or missing
// inventory is unknown, including inconsistent zoom/selection and relinks.
// Active panes remain eligible even if unfocused, covered or clipped.
export function paneMount(mount, spaces, panes) {
  const model = owners(spaces);
  if (mount?.kind !== "pane" || !model || !Array.isArray(panes)) return UNKNOWN;
  const pane = unique(panes.filter(p => p?.pane === mount.pane));
  if (!chat(pane)) return UNKNOWN;
  const owner = unique(model.tabs.filter(o => o.tab.id === pane.tab));
  const current = owner && tabPanes(owner, panes);
  if (!current) return UNKNOWN;
  if (!owner.space.active || !owner.tab.active || !current.shown.includes(pane)) return ABSENT;
  return SHOWN;
}

export function layoutMount(mount, tree) {
  if (mount?.kind !== "layout") return UNKNOWN;
  const l = chrome(tree);
  const match = l && unique(l.blocks.filter(b => b.node.id === mount.slot && chat(b.node.content) && bodyProps(b.node.content.props)));
  return match ? match.shown ? SHOWN : ABSENT : UNKNOWN;
}
