// Inert materialization of the actual task Chat problem/placeholder view.
// Copy Chat mod into scratch and replace only its main.js. No live Chat.init,
// task read, layout change, terminal focus, host window, or pointer event.
import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { PanelHost, taskChatProblem } from "./panel.js";
const t = { background:"#18181b", foreground:"#f4f4f5", dim:"#a1a1aa",
  muted:"#d4d4d8", border:"#3f3f46", hover:"#333333", accent:"#f59e0b", surface:"#27272a" };
export default class Fixture extends View {
  render() {
    // Actual header title builder, with verified synthetic record data;
    // neither the header's loaders nor the real terminal are initialized.
    const want = {task:"FIX-1", title:"Fixture task"};
    const header = PanelHost.prototype.taskBlock.call({
      rec:{title:"Fixture task"}, recordLane:null,
      dot:()=>div().size(8).rounded(4).bg(t.accent),
      reportLine:()=>div().child("Synthetic record ready"),
    }, t, {want, st:null, addr:null});
    return v_flex().gap(12).w(420).h(340)
      .child(header)
      .child(taskChatProblem(t, "Opening Terminal…"))
      .child(taskChatProblem(t, "Task Chat unavailable: The task source or selected record exceeds its read budget.", () => {}))
      .child(taskChatProblem(t, "Chat could not be prepared.", () => {}));
  }
}
