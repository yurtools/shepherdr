// Experimental native-host fixture, NOT a production switch implementation.
// Copy installed mods/chat beside this file as chat.js in a private sandbox mod.
// Uses only an explicitly supplied inert terminal; no start/send/stop actions.
import { div } from 'gpui-kit';
import { Button, h_flex } from 'gpui-base';
import { appHome, checking, closeOverlay, focused, openOverlay, props, readTextFile,
  setShared, shared, theme, panes, terminals } from 'herdr';
import Chat from './chat.js';
import { Conversation } from './core/chat-log.js';

const COMMAND = () => `${appHome()}/data/performance-overlay-command.json`;
const STATE = 'performance.overlay';
const stamp = k => k ? [k.address, k.created_ms, k.pid] : null;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function record(patch) { setShared(STATE, {...(shared(STATE)??{}),...patch}); }

export default class OverlayProbe extends Chat {
  init(p, cx) {
    this.probe = props();
    this.instance = `${Date.now()}-${Math.random()}`;
    if (this.probe.bar) {
      this.handle = cx.focus_handle();
      this.size = null;
      record({barInstance:this.instance,barInitAt:Date.now()});
      return;
    }
    super.init(p,cx);
    if (this.probe.chatOverlay) return;
    this.lastCommand = null;
    this.overlay = null;
    this.source = null;
    this.guarded = false;
    this.viewport = null;
    record({controllerInstance:this.instance,controllerInitAt:Date.now()});
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        try {
          const command = JSON.parse(await readTextFile(COMMAND()) ?? 'null');
          if (command && command.id !== this.lastCommand) {
            this.lastCommand=command.id;
            await this.applyProbe(command,cx);
          }
          if (this.overlay && this.guarded && this.source) {
            const f=focused(), k=terminals().find(k=>k.address===this.source.terminal);
            if (f?.space!==this.source.space || f?.tab!==this.source.tab ||
                !panes().some(p=>p.pane===this.source.pane&&p.tab===this.source.tab) ||
                !same(stamp(k),this.source.identity)) this.closeProbe('source-changed');
          }
        } catch(e) { record({probeError:String(e),command:this.lastCommand}); }
        await cx.sleep(50);
      }
    });
  }

  // The inert process has no provider. Retain the real Chat renderer, textarea,
  // preparation and scroll objects, supplying a synthetic reader boundary.
  async follow(cx) {
    this.t=terminals().find(k=>k.address===this.addr)??null;
    this.kind='codex'; this.conv=new Conversation('codex');
    this.conv.items=[{id:'synthetic-u',kind:'user',at:1796583600000,text:'Keep this conversation intact while switching views.'},
      {id:'synthetic-a',kind:'agent',at:1796583601000,text:'Synthetic Chat is ready. This uses the real Chat renderer with an inert reader.'}];
    this.start=0;this.end=3;this.logUnverified=false;this.phase='ready';
    cx.notify();
  }

  enter() { throw new Error('The overlay experiment never sends a provider message.'); }

  closeProbe(reason) {
    if(this.overlay) closeOverlay(this.overlay);
    this.overlay=null;
    record({overlay:null,closedReason:reason,closedAt:Date.now()});
  }

  async applyProbe(c,cx) {
    if(c.action==='close') this.closeProbe('explicit');
    else if(c.action==='draft') {
      this.box.set_value(c.text); this.box.set_selected_range({start:3,end:8});
      this.box.focus(); cx.notify();
    } else if(c.action==='inspect') { /* observe the retained actual Chat */ }
    else if(c.action==='open') {
      if(this.overlay) this.closeProbe('replaced');
      const f=focused(), k=terminals().find(k=>k.address===c.terminal);
      if(!f?.pane || !k || k.state!=='live' || !c.area || c.area.width<100 || c.area.height<100)
        throw new Error('Explicit live synthetic source and measured area required.');
      this.source={space:f.space,tab:f.tab,pane:f.pane,terminal:c.terminal,identity:stamp(k)};
      this.guarded=!!c.guarded;
      const content=c.mode==='terminal'?{terminal:c.terminal}:{mod:'performance-overlay',props:{terminal:c.terminal,thread:true,chatOverlay:true}};
      const started=Date.now();
      this.overlay=openOverlay({kind:c.kind??'popup',frame:'none',at:{x:c.area.x,y:c.area.y},
        width:c.area.width,height:c.area.height,layout:{type:'column',background:'background',children:[
          {type:'block',size:{px:40},content:{mod:'performance-overlay',props:{bar:true,mode:c.mode,started}}},
          {type:'block',content},
        ]}});
      record({overlay:this.overlay,mode:c.mode,source:this.source,area:c.area,openedAt:started,
        openReturnedAt:Date.now(),guarded:this.guarded,probeError:null});
    } else throw new Error('Unknown probe action.');
    record({ack:c.id,observedAt:Date.now(),draft:this.box.value(),selection:this.box.selected_range(),
      draftFocused:this.box.is_focused?.()??this.focused,controllerInstance:this.instance,
      chatWidth:this.width,chatHeight:this.height,phase:this.phase,viewport:globalThis.window?.viewport_size?.(),
      focused:focused(),panes:panes(),terminal:terminals().find(k=>k.address===c.terminal)??null});
  }

  async close(cx) {
    if(this.probe?.bar) {this.handle?.release();record({barClosedAt:Date.now()});return;}
    if(!this.probe.chatOverlay) this.closeProbe('controller-disposed');
    return super.close(cx);
  }

  render(cx) {
    if(!this.probe?.bar) return super.render(cx);
    const t=theme();
    return h_flex().id('overlay-probe-bar').size_full().items_center().px(12).gap(10)
      .bg(t.raised).text_color(t.foreground)
      .on_size_change(size=>{if(!same(size,this.size)){this.size=size;record({barSize:size,barMeasuredAt:Date.now(),barDelayMs:Date.now()-this.probe.started});}})
      .child(div().flex_1().min_w(0).truncate().child(`Sandbox ${this.probe.mode} — same pane`))
      .child(Button.new('overlay-return').px(10).h(28).on_click((_e,cx)=>{
        cx.stop_propagation(); closeOverlay(props().overlay);
      }).child('Return'));
  }
}
