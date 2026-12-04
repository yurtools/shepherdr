// Native counterpart of the web Spaces sheet. The shared controller and
// presentation are also used by the service; no Assistant is involved.
import { div } from 'gpui-kit';
import { v_flex, h_flex } from 'gpui-base';
import { theme, props, openOverlay, closeOverlay, hc, exec } from 'herdr';
import { button, red, amber, TEXT, RADIUS } from './ui.js';
import { rebootUiAction, preparationScreen } from './core/reboot-ui.js';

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
    this.busy=true;this.error='';cx.notify();
    cx.spawn(async cx=>{
      try{
        const view=this.view=await rebootUiAction(nativeIo,req);noteRecorded(view);
        if(view.state?.ready)cx.timer.after(15000,cx=>{if(this.view===view){this.view={...view,state:{...view.state,ready:false}};cx.notify();}});
      }
      catch(e){this.error=String(e?.message??e).slice(0,300);this.view=null;}
      finally{this.busy=false;cx.notify();}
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
        .child(para(this.busy?'Checking owner receipts…':'Closing never releases a hold.',t.dim).flex_1())
        .child(this.busy?closer:keyActivate(closer,()=>this.closeDialog())));
  }
}
