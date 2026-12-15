// Native counterpart of the web Spaces sheet. The shared controller and
// presentation are also used by the service; no Assistant is involved.
import { div, svg } from 'gpui-kit';
import { v_flex, h_flex } from 'gpui-base';
import { theme, props, openOverlay, closeOverlay, hc, exec } from 'herdr';
import { button, red, amber, TEXT, RADIUS } from './ui.js';
import { rebootUiAction, preparationScreen, cleanupHeading, cleanupScreen } from './core/reboot-ui.js';

export const rebootScope = (machines, look, links=[]) => machines.map(m=>({machine:m??null,name:look(m).name,coreId:links.find(x=>x.name===m)?.id||undefined}));
export function openReboot(scope) {
  openOverlay({mod:'spaces-chat',kind:'dialog',frame:'none',width:600,height:690,props:{view:'reboot',scope}});
}
function keyActivate(el, action) {
  return el.tab_index(0).on_key_down((e,cx)=>{
    if(e.key==='enter'||e.key==='space'||e.key===' '){cx.stop_propagation();action(cx);cx.notify();}
  });
}
export function rebootButton(id, scope, t, collapsed=false, top=false) {
  const action=()=>openReboot(scope);
  const recorded=top&&localStorage.getItem('reboot.recorded')==='yes';
  return keyActivate(div().id(id).h(collapsed?18:22).w(top&&!collapsed?64:collapsed?18:22).flex_none().rounded(RADIUS.control).flex().items_center().justify_center()
    .accessibility_label('Managed agent controls for '+(top?'Spaces':scope[0]?.name??'This computer'))
    .text_color(t.muted).cursor_pointer().hover(s=>s.bg(t.hover))
    .on_mouse_down('left',(_e,cx)=>cx.stop_propagation())
    .on_click((_e,cx)=>{cx.stop_propagation();action();})
    .child(top&&!collapsed?(recorded?'⏻ Prep':'⏻ Reboot'):'⏻')
    .when(recorded,el=>el.text_color(amber()).accessibility_label('Managed agent controls for Spaces, recorded preparation; open to verify')),action);
}
export function cleanupButton(id, scope, t, view, collapsed=false, top=false, words=false) {
  const status=cleanupHeading(view,scope), unknown=['mixed','unknown'].includes(status.kind);
  const label='Release reboot hold for '+(top?'Spaces':scope[0]?.name??'This computer')+' · '+status.label;
  const action=()=>openOverlay({mod:'spaces-chat',kind:'dialog',frame:'none',width:550,height:550,props:{view:'reboot-cleanup',scope}});
  const el=div().id(id).relative().h(collapsed?18:22).w(words?60:collapsed?18:22).flex_none().rounded(RADIUS.control).flex().items_center().justify_center()
    .accessibility_label(label).text_color(status.enabled?amber():t.dim)
    .on_mouse_down('left',(_e,cx)=>cx.stop_propagation())
    .gap(3).child(svg('mods/spaces-chat/release-hold.svg').size(collapsed?12:14))
    .when(words,e=>e.child('Release'))
    .when(unknown,e=>e.child(div().absolute().right(0).top(0).text_size(9).font_semibold().text_color(amber()).child('?')))
    .when(status.kind==='loading',e=>e.opacity(0.45))
    .on_click((_e,cx)=>{cx.stop_propagation();if(status.enabled)action();});
  return status.enabled?keyActivate(el.cursor_pointer().hover(s=>s.bg(t.hover)),action):el;
}
export const readCleanup = scope => rebootUiAction(nativeIo,{op:'cleanup-status',scope});
export const cleanupChange = () => localStorage.getItem('reboot.cleanup.changed')??'';
const noteCleanupChange = () => localStorage.setItem('reboot.cleanup.changed',String(Date.now())+'-'+Math.random());

// Native herdr.exec takes milliseconds; match the service adapter’s 45-second
// per-helper deadline, not a deadline for the whole multi-owner action.
const nativeIo={hc,invoke:(argv,on)=>exec(argv[0],argv.slice(1),{on,timeout:45_000})};

const noteRecorded = view => localStorage.setItem('reboot.recorded',view.state&&!['preview','released'].includes(view.state.phase)?'yes':'no');
let recordedRead=null;
export async function readRecordedPreparation(){
  if(!recordedRead)recordedRead=(async()=>{try{noteRecorded(await rebootUiAction(nativeIo,{op:'open'}));}catch{}})().finally(()=>{recordedRead=null;});
  return recordedRead;
}
export class RebootDialog {
  init(cx) {
    this.p=props()??{};
    this.scope=this.p.scope??[];
    this.view=null;this.busy=false;this.error='';
    this.go({op:'open'},cx);
  }
  go(req,cx) {
    if(this.busy)return;
    this.busy=true;this.error='';if(req.op!=='open')noteCleanupChange();cx.notify();
    cx.spawn(async cx=>{
      try{
        const view=this.view=await rebootUiAction(nativeIo,req);noteRecorded(view);
        if(view.state?.ready)cx.timer.after(15000,cx=>{if(this.view===view){this.view={...view,state:{...view.state,ready:false}};cx.notify();}});
      }
      catch(e){this.error=String(e?.message??e).slice(0,300);this.view=null;}
      finally{this.busy=false;if(req.op!=='open')noteCleanupChange();cx.notify();}
    });
  }
  closeDialog(){if(!this.busy)closeOverlay(this.p.overlay);}
  // This pure materialization path is used by an inert native fixture.
  render(cx) {
    const t=theme();
    const screen=this.view?preparationScreen(this.view,this.scope):null;
    const para=(s, color=t.muted)=>div().w_full().text_size(TEXT.body).text_color(color).child(s);
    let n=0;
    const action=(a)=>{
      const go=cx=>this.go(a.request,cx);
      const el=button('reboot-action-'+n++,a.label,{size:'sm',disabled:this.busy,onClick:(_e,cx)=>go(cx)})
        .accessibility_label(a.label)
        .when(a.tone==='yellow',el=>el.border_color(amber()).text_color(amber()))
        .when(a.tone==='red',el=>el.border_color(red()).text_color(red()));
      return this.busy?el:keyActivate(el,go);
    };
    const block=g=>v_flex().gap(5).p(9).rounded(7).border_1().border_color(t.border).w_full()
      .child(div().text_size(TEXT.body).font_semibold().text_color(t.foreground).child(g.name))
      .child(para(g.status,t.foreground)).child(para(g.counts,t.dim))
      .when(!!g.detail,el=>el.child(para(g.detail)))
      .children(g.uncertain.map(u=>para('Unavailable: '+u,amber())))
      .children(g.targets.map(tt=>v_flex().gap(3).border_t(1).border_color(t.border).pt(6)
        .child(para(tt.name,t.foreground)).child(para(tt.stage))
        .when(!!tt.detail,el=>el.child(para(tt.detail,t.dim)))
        .child(para('Identity: '+tt.identity,t.dim))
        .children(tt.actions.map(action))))
      .children(g.actions.map(action));
    const closer=button('reboot-close','Close',{disabled:this.busy,onClick:()=>this.closeDialog()}).accessibility_label('Close managed agent controls');
    return v_flex().id('reboot-dialog').size_full().min_h(0).gap(10).p(18).bg(t.popover).rounded(10).border_1().border_color(t.border)
      .on_key_down(e=>{if(e.key==='escape')this.closeDialog();})
      .child(div().font_semibold().text_size(TEXT.title).text_color(t.foreground).child(screen?.title??'Managed agent controls'))
      .child(v_flex().flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .when(!!this.error,el=>el.child(para(this.error,red())).child(action({label:'Reopen',tone:'plain',request:{op:'open'}})))
        .when(!screen&&!this.error,el=>el.child(para('Reading saved preparation…')))
        .when(!!screen,el=>el.children(screen.lines.map((line,i)=>para(line,i<2?t.foreground:t.muted)))
          .children(screen.groups.map(block)).children(screen.actions.map(action))))
      .child(h_flex().items_center().justify_between().gap(6)
        .child(button('reboot-restart-recovery', 'Restart recovery', { disabled: this.busy, onClick: () => {
          openOverlay({ mod: 'workspace-restarts', kind: 'dialog', width: 640, height: 560 });
        } }))
        .child(para(this.busy?'Checking owner receipts…':'Closing leaves preparation unchanged. Cancel preparation restores scheduling.',t.dim).flex_1())
        .child(this.busy?closer:keyActivate(closer,()=>this.closeDialog())));
  }
}

// The explicit confirmation is built from a fresh owner read, not the header
// cache. Closing (including Escape) has no owner effect.
export class CleanupDialog {
  init(cx){
    this.p=props()??{};this.scope=this.p.scope??[];this.view=null;this.error='';this.busy=false;this.completed=false;
    this.go(false,cx);
  }
  go(confirm,cx){
    if(this.busy||confirm&&(!cleanupScreen(this.view).confirm||this.error||this.completed))return;
    this.busy=true;this.error='';this.completed=false;cx.notify();
    if(confirm)noteCleanupChange();
    cx.spawn(async cx=>{
      try{
        const next=await rebootUiAction(nativeIo,confirm?{op:'cleanup',scope:this.scope,confirmation:this.view}:{op:'cleanup-status',scope:this.scope});
        this.view=next;this.error=next.error??'';this.completed=confirm&&!this.error;
        if(confirm)await readRecordedPreparation();
      }catch(e){this.error=String(e?.message??e).slice(0,300);this.view=null;}
      finally{this.busy=false;if(confirm)noteCleanupChange();cx.notify();}
    });
  }
  closeDialog(){if(!this.busy)closeOverlay(this.p.overlay);}
  inspect(){if(!this.busy){this.closeDialog();openReboot(this.scope);}}
  render(cx){
    const t=theme(), screen=cleanupScreen(this.view);
    const para=(s,color=t.muted)=>div().w_full().text_size(TEXT.body).text_color(color).child(s);
    const action=(id,label,fn,disabled=false,kind='secondary')=>{
      const el=button(id,label,{kind,disabled,onClick:(_e,cx)=>fn(cx)}).accessibility_label(label);
      return disabled?el:keyActivate(el,fn);
    };
    return v_flex().id('reboot-cleanup-dialog').size_full().min_h(0).gap(10).p(18).bg(t.popover).rounded(10).border_1().border_color(t.border)
      .on_key_down(e=>{if(e.key==='escape')this.closeDialog();})
      .child(div().font_semibold().text_size(TEXT.title).text_color(t.foreground).child('Release reboot hold'))
      .child(para('Cancel and release only the holds listed below. Restore only reboot-disarmed automatic lanes, subject to your existing settings. No agent is stopped, resumed or replayed.'))
      .child(v_flex().flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .when(this.busy,e=>e.child(para('Checking exact owner receipts…')))
        .when(!!this.error,e=>e.child(para(this.error,red())))
        .when(this.completed,e=>e.child(para('Cleanup receipt received. Fresh status below.',t.foreground)))
        .children(screen.lines.map(line=>para(line,t.foreground))))
      .child(h_flex().gap(6).items_center()
        .child(action('cleanup-inspect','Inspect managed controls',()=>this.inspect(),this.busy))
        .child(action('cleanup-refresh','Refresh status',cx=>this.go(false,cx),this.busy)))
      .child(h_flex().justify_between().items_center().gap(6)
        .child(action('cleanup-cancel',this.completed?'Close':'Cancel',()=>this.closeDialog(),this.busy))
        .child(action('cleanup-confirm','Release reboot hold',cx=>this.go(true,cx),this.busy||!screen.confirm||!!this.error||this.completed,'primary')));
  }
}
