// Hidden, eager native materialization only. No Chat.init(), live request,
// helper process, terminal, key handoff, or live shared state.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { AskCards } from "./cards.js";
import { words } from "./core/asks.js";
import { COLUMN_PAD, permissionLayout } from "./permission-layout.js";
import { unavailablePermissionStrip } from "./permission-interaction.js";
import { strip } from "./strips.js";

const t = {accent:"#f59e0b", background:"#18181b", foreground:"#f4f4f5",
  muted:"#d4d4d8", dim:"#a1a1aa", raised:"#27272a", surface:"#202024",
  border:"#3f3f46", input:"#52525b", hover:"#3f3f46", blocked:"#fb7185",
  solid:"#f4f4f5", solid_foreground:"#18181b"};

function example(width, column, stale) {
  const inert = () => { throw Error("Fixture must never deliver a permission"); };
  const owner = new AskCards({terminal:()=> "synthetic", reply:inert, toTerminal:inert, chatAbout:inert}, {focus:inert});
  const req = {tool_name:"Read", tool_input:{file_path:"synthetic.txt"}, session_id:"synthetic-session"};
  const ask = {id:"synthetic.1.1", req,
    words:{...words(req), detail:"Synthetic detail.\n".repeat(18)},
    approval:{state:"person", text:"Waiting for your decision", attention:true}};
  const rows = permissionLayout(owner.strips(ask,{who:"Synthetic"}),width,column).map(s=>
    // The real styling and layout are exercised; *every* action callback,
    // even Advice or Create rule, is replaced with an inert tripwire.
    s.ctls?{...s,ctls:s.ctls.map(c=>({...c,fn:c.fn?inert:null}))}:s);
  const visible = stale ? rows.map(unavailablePermissionStrip) : rows;
  const controls = visible.flatMap(s=>s.ctls??[]);
  if(!controls.length || controls.every(c=>c.disabled)!==stale)throw Error("Unexpected fixture control state");
  return {visible,width,column,stale};
}

export default class Fixture extends View {
  init(){this.examples=[example(640,604,false),example(300,264,false),example(640,604,true)];}
  render(){
    return v_flex().gap(12).children(this.examples.map(({visible,width,column,stale},i)=>{
      const rows = visible.map((s,j)=>h_flex().w_full().justify_center().child(div().w_full().max_w(column+2*COLUMN_PAD).px(COLUMN_PAD)
        .child(strip(t,s,j===0,j===visible.length-1,`fixture-${i}-`))));
      return div().w(width).child(v_flex().child(stale?"Retained / updating":"Current / synthetic").children(rows));
    }));
  }
}
