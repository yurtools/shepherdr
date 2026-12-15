// Hidden, eager native materialization only. No Chat.init(), live request,
// helper process, terminal, key handoff, or live shared state.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { AskCards } from "./cards.js";
import { words,requestHash,permissionStatus } from "./core/asks.js";
import { COLUMN_PAD, permissionLayout } from "./permission-layout.js";
import { unavailablePermissionStrip,presentPermissionStrip } from "./permission-interaction.js";
import { permissionJournal,permissionKey } from "./core/permission-presentation.js";
import { strip } from "./strips.js";

const t = {accent:"#f59e0b", background:"#18181b", foreground:"#f4f4f5",
  muted:"#d4d4d8", dim:"#a1a1aa", raised:"#27272a", surface:"#202024",
  border:"#3f3f46", input:"#52525b", hover:"#3f3f46", blocked:"#fb7185",
  solid:"#f4f4f5", solid_foreground:"#18181b"};

function example(width, column, stale, action=null, result=null, ownerState=null) {
  const inert = () => { throw Error("Fixture must never deliver a permission"); };
  const owner = new AskCards({terminal:()=> "synthetic", reply:inert, toTerminal:inert, chatAbout:inert}, {focus:inert});
  const req = {tool_name:"Read", tool_input:{file_path:"synthetic.txt"}, session_id:"synthetic-session"};
  const ask = {id:"synthetic.1.1", req,
    words:{...words(req), detail:"Synthetic detail.\n".repeat(18)},
    approval:{state:"person", text:"Waiting for your decision", attention:true}};
  if(ownerState){
    const base={version:1,request_hash:requestHash(req)};
    ask.approval=permissionStatus(req,{...base,expires:Date.now()/1000+15,...ownerState.review},{...base,...ownerState.advice},ask.id);
  }
  let data={};const journal=permissionJournal(()=>data,v=>{data=v;});
  const key=permissionKey(ask.id,requestHash(req));
  if(action){const attempt=journal.begin(key,action,ask.approval);if(result)journal.finish(attempt,result);}
  const rows = permissionLayout(owner.strips(ask,{who:"Synthetic"}),width,column).map(s=>
    // The real styling and layout are exercised; *every* action callback,
    // even Advice or Create rule, is replaced with an inert tripwire.
    s.ctls?{...s,ctls:s.ctls.map(c=>({...c,fn:c.fn?inert:null}))}:s);
  const visible = stale ? rows.map(s=>unavailablePermissionStrip(s,true)) : rows.map(s=>presentPermissionStrip(s,journal.get(key)));
  const controls = visible.flatMap(s=>s.ctls??[]);
  const checking=ownerState?.review?.state==='checking';
  if(checking?controls.length!==0:!controls.length||stale&&!controls.every(c=>c.disabled))throw Error("Unexpected fixture control state");
  return {visible,width,column,stale,label:ownerState?.label??(action?`${action} · ${result??"sending"}`:"Ready")};
}

export default class Fixture extends View {
  init(){this.examples=[example(640,604,false),example(300,264,false,"advice"),example(640,604,false,"allow","delivered"),example(300,264,false,"deny","uncertain"),example(640,604,true),example(300,264,true),
    example(640,604,false,null,null,{label:"Verified rule check",review:{state:"checking"}}),
    example(300,264,false,null,null,{label:"Verified rule check",review:{state:"checking"}}),
    example(640,604,false,null,null,{label:'Distinct busy owner',review:{state:'assistant',reviewer:'feature',delivery:'sent',owner_availability:'busy'},advice:{state:'busy',delivery:'not-sent',owner_availability:'busy'}}),
    example(640,604,false,null,null,{label:'Independent review admitted',review:{state:'processing',reviewer:'independent',delivery:'not-sent',reason:'review-requested'}}),
    example(300,264,false,null,null,{label:'Independent reviewer started',review:{state:'assistant',reviewer:'independent',delivery:'sent',reason:'review-pending'}}),
    example(640,604,false,null,null,{label:'Independent reviewer hand-back',review:{state:'person',reviewer:'independent',reason:'assistant-asked',review_reason:'Synthetic target omitted.'}}),
    example(300,264,false,null,null,{label:'Independent review failed',review:{state:'person',reviewer:'independent',reason:'review-invalid-result'}}),
    example(300,264,false,null,null,{label:'Delivery failed',review:{state:'person',reason:'review-unavailable',delivery:'failed'},advice:{state:'unavailable',delivery:'failed'}}),
    example(640,604,false,null,null,{label:'Advice worker pending',review:{state:'person',reason:'manual'},advice:{source:'worker',request_id:'synthetic.1.1',attempt:'1'.repeat(32),state:'pending',expires:Date.now()/1000+14}}),
    example(300,264,false,null,null,{label:'Advice worker returned',review:{state:'person',reason:'manual'},advice:{source:'worker',request_id:'synthetic.1.1',attempt:'1'.repeat(32),state:'ready',summary:'Normally reads a file; target withheld.',detail:'Risks: Unknown data. Unknowns: Path and contents. Recommendation: Check the original request.'}}),
    example(300,264,false,null,null,{label:'Advice worker unavailable',review:{state:'person',reason:'manual'},advice:{source:'worker',request_id:'synthetic.1.1',attempt:'1'.repeat(32),state:'unavailable'}}),
    ...[null,'delivered','failed'].map(result=>example(300,264,false,'cancel-advice',result,{label:'Shared cancel '+(result??'sending'),review:{state:'person',reason:'manual'},advice:{source:'worker',request_id:'synthetic.1.1',attempt:'2'.repeat(32),state:'pending',stage:'waiting',expires:Date.now()/1000+180}})),
    ...['processing','failed','expired','cancelled'].map(state=>example(300,264,false,null,null,{label:`Worker advice ${state}`,review:{state:'person',reason:'manual'},advice:{source:'worker',request_id:'synthetic.1.1',attempt:'1'.repeat(32),state,expires:Date.now()/1000+180}}))
    ];}
  render(){
    return v_flex().gap(12).children(this.examples.map(({visible,width,column,stale,label},i)=>{
      const rows = visible.map((s,j)=>h_flex().w_full().justify_center().child(div().w_full().max_w(column+2*COLUMN_PAD).px(COLUMN_PAD)
        .child(strip(t,s,j===0,j===visible.length-1,`fixture-${i}-`))));
      return div().w(width).child(v_flex().child(stale?"Retained / unavailable":`Synthetic: ${label}`).children(rows));
    }));
  }
}
