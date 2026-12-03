// Scratch-only loaded-state fixture. fixture-state.js is generated from the
// actual task-chat-loading.test.ts replay output (ended transition JSON).
// No Chat.init, real shared state, permission, agent or live window action.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";
import Chat from "./chat.js";
import { Conversation } from "./core/chat-log.js";
import { RefreshLane } from "./core/pane-refresh.js";
import captured from "./fixture-state.js";

const record = text => ({off:0,kind:"J",data:JSON.stringify({type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text}]}})});
const timer = { after(){return {cancel(){}}} };
const io = { notify(){},sleep:async()=>{},timer };
function fixture(addr, historical, saved, poisoned=false) {
  const h=Object.create(Chat.prototype);
  Object.assign(h,{addr,machine:null,role:null,thread:historical,inner:historical,historical,ended:historical,taskKey:null,
    path:null,endedLog:saved?{path:"/synthetic/worker.jsonl",kind:"codex"}:null,logUnverified:poisoned,
    readEpoch:0,phase:"finding",conv:null,start:null,end:0,records:[],pending:[],replied:[],myReacts:new Map(),
    asks:[],askEnds:[],wasks:[],sasks:[],width:340,pinned:true,gatedFeature:()=>false,refocus(){},alerts(){},myPane:()=>null,
    reviewReady:()=>null,loadAskEnds(){},closeSelf(){throw Error("No action");}});
  return h;
}
function row(host, text, theme) {
  const conv=new Conversation("codex");conv.feed([record(text)]);
  // Actual row renderer for an already verified synthetic conversation.
  Object.assign(host,{kind:"codex",conv,t:{cwd:"/synthetic"},views:{},results:new Map(),opened:new Set(),unfolded:new Set(),
    diagramSources:new Set(),findQuery:()=>"",mentionsIn:s=>s,reach:null,pills:()=>[],mentioned:()=>[]});
  const item=conv.items[0];
  return host.rowBare({kind:"agent",id:item.id,text:item.text,parts:[{type:"md",text:item.text}],top0:true,bot0:true},theme,"fixture-");
}
export default class Fixture extends View {
  init() {
    this.pending=fixture("pending-worker",true,true);
    this.ended=fixture("saved-worker",true,true,true);
    this.absent=fixture("missing-worker",true,false);
    // A native check does not run the asynchronous follower to completion.
    // Load the actual completed controller state returned by the replay;
    // the native builders, not the reader, are exercised here.
    const h=this.ended,lane=h.chatRead=new RefreshLane("synthetic");
    h.phase=captured.phase;h.logUnverified=captured.unverified;
    if(captured.readPhase==="ready"){
      h.conv=new Conversation("codex");h.conv.feed([record("Synthetic worker reply")]);
      lane.good={data:h.conv,contentKey:h.conv,authorityKey:"synthetic"};
    }else lane.error=captured.error;
    this.absent.phase="ended";
  }
  render(cx) {
    const t=theme();
    const main=v_flex().w(320).gap(6).child("Synthetic Feature Chat").child(row(fixture("feature",false,false),"Feature's own reply",t));
    const h=this.ended;
    const body=h.phase==="ready"&&h.chatRead?.phase==="ready"
      ? v_flex().child(h.refreshBar(t)).child(row(h,h.conv.items[0].text,t))
      : h.draw(io);
    return v_flex().gap(12).child(h_flex().gap(10).child(main).child(v_flex().w(340).h(250).child("Recorded task Chat").child(body)))
      .child(v_flex().w(340).h(180).child("Genuine pending read").child(this.pending.draw(io)))
      .child(v_flex().w(340).h(180).child("No recorded log").child(this.absent.draw(io)));
  }
}
