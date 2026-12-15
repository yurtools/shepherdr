// Permission cards in the virtual timeline have no child event handlers.
// Give each action an explicit, painted slot instead of guessing text widths
// until the off-screen measurer reports. The native list supplies the row key
// (including after scrolling); only the horizontal slot needs a hit test.
export const CARD_PAD = 12, COLUMN_PAD = 18;
export const PERMISSION_HEIGHT = 24, PERMISSION_GAP = 6;

export function columnEdges(width, column) {
  const outer = Math.min(width, column + 2 * COLUMN_PAD);
  const left = (width - outer) / 2 + COLUMN_PAD;
  return { left, right: left + outer - 2 * COLUMN_PAD };
}

export const innerOf = ({left, right}) => ({left: left + 1 + CARD_PAD, right: right - 1 - CARD_PAD});

// This is a *layout* allowance for the words plus padding, not a measurement
// used in isolation by a click. The renderer sets these exact widths.
const slotWidth = c => Math.max(64, Math.ceil(String(c.label).length * 7.5) + 24);

export function permissionLayout(strips, width, column) {
  const {left, right} = innerOf(columnEdges(width, column));
  const available = Math.floor(right - left) - 2; // room for fractional pane sizes
  const all = strips.flatMap(s => s.kind === "head" ? s.links ?? [] : s.kind === "controls" ? s.ctls : []);
  const narrow = all.some(c => slotWidth(c) > available);
  const out = [];
  const space = key => out.push({key, kind: "permission-space", gap: 0, height: 4});
  const run = (key, controls) => {
    if (!controls.length || narrow) return;
    space(`${key}:space`);
    let ctls = [], used = 0, part = 0;
    const flush = () => {
      if (!ctls.length) return;
      if (part) space(`${key}:space:${part}`);
      out.push({key: part ? `${key}:${part}` : key, kind: "permission-controls", gap: 0, ctls});
      part++; ctls = []; used = 0;
    };
    for (const c of controls) {
      const w = slotWidth(c);
      if (ctls.length && used + PERMISSION_GAP + w > available) flush();
      used += (ctls.length ? PERMISSION_GAP : 0) + w;
      ctls.push({...c, width: w});
    }
    flush();
  };
  for (const s of strips) {
    if (s.kind === "head") {
      out.push({...s, links: []});
      run("head-actions", s.links ?? []);
      if (narrow) out.push({key: "permission-narrow", kind: "text", text: "Widen Chat to use the permission controls."});
    } else if (s.kind === "controls") run(s.key, s.ctls);
    else if (s.kind === "permission-feedback") out.push({...s,height:available>420?36:54,gap:2});
    else out.push(s);
  }
  // The last row owns the bottom padding. Keep this outside the action hit
  // rows, just like their vertical spaces above.
  if (out.at(-1)?.kind === "permission-controls") out.push({key: "permission-foot", kind: "permission-space", gap: 0, height: 0});
  return strips[0]?.quiet ? out.map(s=>({...s,quiet:true})) : out;
}

export function permissionHit(s, x, inner) {
  if (s.kind !== "permission-controls" || !Number.isFinite(x) || x < inner.left || x >= inner.right) return null;
  let left = inner.left;
  for (const c of s.ctls) {
    const right = left + c.width;
    if (x >= left && x < right) return !c.disabled && c.fn ? c : null;
    left = right + PERMISSION_GAP;
  }
  return null;
}

export function permissionHeight(s) {
  return s.kind === "permission-controls" ? PERMISSION_HEIGHT : s.kind === "permission-space" ? s.height : s.kind === "permission-feedback" ? s.height ?? 54 : null;
}
