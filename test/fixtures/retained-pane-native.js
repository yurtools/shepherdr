// Isolated native fixture only. Copy mods/chat to the sandbox; rename its main
// to chat-implementation.js, then put this file at main.js. The production Chat
// renderer, inputs, presentation leases and cleanup run against synthetic logs.
// No provider message, permission, agent start or stop is performed here.
import {appHome,props,readTextFile,setShared,shared,terminals} from 'herdr';
import Chat from './chat-implementation.js';
import {Conversation} from './core/chat-log.js';
export default class RetainedProbe extends Chat {
  init(p,cx){
    this.proofId=`${Date.now()}-${Math.random()}`;
    super.init(p,cx);
    cx.timer.every(200,cx=>cx.spawn(async cx=>{
      try{
        const c=JSON.parse(await readTextFile(`${appHome()}/data/managed-proof-command.json`)??'null');
        if(c&&c.id!==this.proofCommand&&c.pane===this.presentationMount?.pane&&this.presentationState().active){
          this.proofCommand=c.id;
          if(c.action==='draft'){this.box.set_value(c.text);this.box.set_selected_range({start:3,end:8});}
          if(c.action==='find'){this.openFind(cx);this.findBox.set_value(c.text);}
          if(c.action==='scroll'){this.pinned=false;this.anchor={id:'proof-agent-4',until:Date.now()+3000};}
        }
        this.report();cx.notify();
      }catch(e){setShared('proof.error',String(e));}
    }));
  }
  async follow(cx){
    this.t=terminals().find(k=>k.address===this.addr)??null;
    this.kind='codex';this.conv=new Conversation('codex');
    this.conv.items=Array.from({length:30},(_,i)=>({id:`proof-agent-${i}`,kind:i%2?'agent':'user',at:1796583600000+i*1000,
      text:`Synthetic native retained Chat message ${i}. This is inert sandbox content. `+'Longer content for scrolling. '.repeat(8)}));
    this.start=0;this.end=30;this.logUnverified=false;this.phase='ready';this.presentationRead=this.presentationState().token;cx.notify();
  }
  async readLatest(cx){this.presentationRead=this.presentationState().token;cx.notify();return true;}
  async readRequests(){return;}
  enter(){throw new Error('Synthetic fixture cannot send messages.');}
  report(){
    const mount=this.presentationMount,state=this.presentationState();
    const all={...(shared('proof.chat.instances')??{})};
    all[this.proofId]={id:this.proofId,pane:mount?.pane,alternate:mount?.alternate??false,mount,active:state.active,token:state.token,
      draft:this.box.value(),selection:this.box.selected_range(),find:this.findBox.value(),finding:this.finding,pinned:this.pinned,
      anchor:this.anchor?.id,phase:this.phase,width:this.width,height:this.height,command:this.proofCommand??null};
    setShared('proof.chat.instances',all);
  }
  async close(cx){
    setShared('proof.closed',[...(shared('proof.closed')??[]),this.proofId]);
    return super.close(cx);
  }
}
