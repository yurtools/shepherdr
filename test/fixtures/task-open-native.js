// Inert materialization of the actual task Chat problem/placeholder view.
// Copy Chat mod into scratch and replace only its main.js. No live Chat.init,
// task read, layout change, terminal focus, host window, or pointer event.
import { View } from "gpui-kit";
import { v_flex } from "gpui-base";
import { taskChatProblem } from "./panel.js";
const t = { background:"#18181b", foreground:"#f4f4f5", dim:"#a1a1aa",
  muted:"#d4d4d8", border:"#3f3f46", hover:"#333333", accent:"#f59e0b", surface:"#27272a" };
export default class Fixture extends View {
  render() {
    return v_flex().gap(12).w(420).h(340)
      .child(taskChatProblem(t, "Opening Terminal…"))
      .child(taskChatProblem(t, "Task Chat unavailable: The task list exceeds 10 MiB.", () => {}))
      .child(taskChatProblem(t, "Chat could not be prepared.", () => {}));
  }
}
