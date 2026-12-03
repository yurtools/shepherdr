// Scratch only: copy mods/tasks, rename main.js to tasks.js, use this as
// main.js and replace herdr imports with an inert fixture module. This is
// actual strict snapshot validation and row/status building, not pixels.
import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme } from "herdr";
import Tasks from "./tasks.js";
import { taskSnapshot } from "./core/task-snapshot.js";
import { refreshDetail } from "./pane-refresh-view.js";

const row = title => ({id:1,title,state:"ready",created:1000,ready_at:Date.now()-60_000});
const files = [
  ["current.json",{folder:"/synthetic/project",slug:"current",prefix:"NEW",tasks:[row("Current list task")]}],
  ["moved.json",{folder:"/synthetic/project",slug:"moved",prefix:"OLD",tasks:[row("Moved list task")]}],
  ["other.json",{folder:"/synthetic/other",slug:"other",prefix:"OTHER",tasks:[row("Unrelated task")]}],
];
const wire = {code:0,stdout:JSON.stringify({version:1,store:["/synthetic/store","1","2"],complete:true,files})};
export default class Fixture extends View {
  init() {
    this.snapshot=taskSnapshot(wire);
    this.tasks=Object.create(Tasks.prototype);
    Object.assign(this.tasks,{frame:{agents:new Map(),terminals:[]},authority:()=>({}),guardedTarget:()=>null,pins:()=>new Set(),
      rowMenu(){throw Error("No action in fixture");},accept(){throw Error("No action in fixture");}});
  }
  render() {
    const t=theme(), s=this.snapshot;
    const root=v_flex().w(380).gap(8).bg(t.background).child(div().text_color(t.foreground).child("Synthetic Tasks"));
    if(!s.ok)return root.child(refreshDetail("fixture-refresh",[{key:"local",label:"This computer",phase:"error",error:s.error,hasGood:false}],t));
    return root.children(s.lists.flatMap(l=>{
      const list={...l,machine:null};
      return list.tasks.map(task=>this.tasks.row({list,task,live:[],section:"ready"},t,true));
    }));
  }
}
