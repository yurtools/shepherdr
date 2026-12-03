// Scratch-only: copy tasks mod, rename main.js to tasks.js, use this as main.js.
// No Tasks.init(), no live data, no commands, no key lease or action.
import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import Tasks from "./tasks.js";

const t = { foreground: "#f4f4f5", dim: "#a1a1aa", muted: "#d4d4d8", hover: "#27272a" };
export default class Fixture extends View {
  init() {
    this.host = Object.create(Tasks.prototype);
    this.host.shutKeys = new Set(["fixture-folded"]);
    this.host.allDone = new Set();
    this.items = Array.from({ length: 120 }, (_, i) => i + 1);
  }
  render() {
    let done = 0;
    const folded = this.host.group("fixture-folded", "To do", this.items, t, {
      renderRow: () => { throw Error("A folded row was built"); },
    });
    const capped = this.host.group("fixture-completed", "Done", this.items, t, {
      done: this.items.length, renderRow: id => { done++; return div().id(`synthetic-done-${id}`).child(`Synthetic completed task ${id}`); },
    });
    if (done !== 5) throw Error(`Expected five displayed rows, built ${done}`);
    return v_flex().w(340).gap(4).child(folded).child(capped);
  }
}
