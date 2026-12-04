// The 0.1.20 host halves a leaf's weight on a same-axis split; removing
// that leaf gives its weight to the previous sibling (next if first).
// A perpendicular wrapper instead retains the leaf's original slot size
// and collapses into its replacement. Compare only bounded layout metadata.
import { switchState } from "./native-switch.js";
const { same, fail } = switchState;
const axis = n => n.type === "row" || n.type === "column";
const weight = n => n.size?.weight ?? 1;
export function nativeGeometry(raw, machine = null) {
  let count = 0;
  const ids = new Set(), leaves = [];
  const visit = (n, root = false) => {
    if (++count > 512 || typeof n?.id !== "string" || ids.has(n.id) || n.hidden) fail("The destination geometry could not be verified.");
    ids.add(n.id);
    const id = machine ? `${machine}/${n.id}` : n.id;
    const size = n.size ?? null;
    if (size && !(Object.keys(size).length === 1 && [size.weight, size.px].some(v => Number.isFinite(v) && v > 0)))
      fail("The destination geometry has an unsupported size.");
    if (axis(n) && Array.isArray(n.children) && n.children.length >= (root ? 1 : 2)) {
      if (n.children.length + count > 513) fail("The destination geometry is too large to verify.");
      return { id, type: n.type, size, children: n.children.map(c => visit(c)) };
    }
    if (n.type !== "block" || n.children?.length || root) fail("The destination geometry has an unsupported arrangement.");
    leaves.push(id);
    return { id, type: "block", size };
  };
  const root = visit(raw.root, true);
  return { root, leaves };
}
function parentOf(n, id) {
  if (n.children?.some(c => c.id === id)) return n;
  for (const c of n.children ?? []) { const p = parentOf(c, id); if (p) return p; }
  return null;
}
export function replacementPlan(geometry, pane) {
  const parent = parentOf(geometry.root, pane);
  const target = parent?.children.find(c => c.id === pane);
  if (!target || target.type !== "block" || (geometry.zoomed && geometry.zoomed !== pane))
    fail("The selected pane's geometry could not be verified.");
  // For a sole leaf, same-axis replacement is safe (no previous sibling);
  // fixed pixel sizes still need a wrapper. Otherwise always nest.
  const direct = parent.children.length === 1 && (target.size == null || target.size.weight === 1);
  const type = direct ? parent.type : parent.type === "row" ? "column" : "row";
  return { ...geometry, direction: type === "row" ? "right" : "down", direct };
}
// Before closing the source, prove that collapsing the *actual* new wrapper
// leaves every other slot untouched. Check siblings' weights, order and axes,
// not just flattened leaf order. The new host-generated wrapper ID is immaterial.
export function replacementMatches(plan, observed, old, made, retired = false) {
  const replace = n => n.id === old ? { ...n, id: made } : n.children ? { ...n, children: n.children.map(replace) } : n;
  const expected = replace(plan.root);
  if (retired) {
    // The sole same-axis leaf with an implicit weight is serialized by the
    // host as weight:1 after removal. The effective slot is identical.
    const normalize = n => n.id === made && n.size == null && plan.direct ? { ...n, size: { weight: 1 } } : n.children ? { ...n, children: n.children.map(normalize) } : n;
    return same(normalize(expected), normalize(observed.root));
  }
  const collapse = n => {
    if (!n.children) return n;
    const a = n.children.findIndex(c => c.id === old), b = n.children.findIndex(c => c.id === made);
    if (a >= 0 && b === a + 1) {
      const source = n.children[a], dest = n.children[b], original = parentOf(plan.root, old)?.children.find(c => c.id === old);
      if (source.type !== "block" || dest.type !== "block" || !original) return n;
      if (plan.direct) {
        if (n.children.length !== 2 || weight(source) !== weight(original) / 2 || weight(dest) !== weight(original) / 2) return n;
        return { ...n, children: [{ ...dest, size: original.size }] };
      }
      if (n.children.length !== 2 || n.type !== (plan.direction === "right" ? "row" : "column") ||
          source.size?.px != null || dest.size?.px != null) return n;
      return { ...dest, size: n.size };
    }
    return { ...n, children: n.children.map(collapse) };
  };
  return same(expected, collapse(observed.root));
}
