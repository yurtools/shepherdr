// Inert QuickJS/description materialization only. Copy as main.js into a
// scratch tabs-tasks mod; never initialize the ordinary tabs-tasks mod.
import { View, div } from "gpui-kit";
import { nativeGeometry, replacementPlan, replacementMatches } from "./native-switch-geometry.js";
const leaf = (id, weight) => ({ id, type: "block", ...(weight == null ? {} : { size: { weight } }) });
const root = children => ({ id: "fixture-tab", type: "row", children });
export default class GeometryFixture extends View {
  render() {
    const old = nativeGeometry({ root: root([leaf("left", 2), leaf("source", 3), leaf("right", 4)]) });
    const plan = replacementPlan(old, "source");
    const mounted = nativeGeometry({ root: root([leaf("left", 2),
      { id: "wrapper", type: "column", size: { weight: 3 }, children: [leaf("source"), leaf("replacement")] }, leaf("right", 4)]) });
    const retired = nativeGeometry({ root: root([leaf("left", 2), leaf("replacement", 3), leaf("right", 4)]) });
    if (plan.direction !== "down" || !replacementMatches(plan, mounted, "source", "replacement") ||
        !replacementMatches(plan, retired, "source", "replacement", true)) throw Error("Fixture geometry mismatch");
    return div().child("Synthetic geometry: verified perpendicular wrapper; unchanged slot weights 2, 3, 4");
  }
}
