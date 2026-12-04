// Eager native materialization only. Copy spaces-chat into scratch, add the
// generated fixture-view.js from the fake owner controller, use this as
// main.js. Neither the sidebar nor the dialog init runs; no helper/owner call
// or pointer/keyboard event can occur.
import { View, div } from 'gpui-kit';
import { v_flex, h_flex } from 'gpui-base';
import { theme } from 'herdr';
import { RebootDialog, rebootButton, CleanupDialog, cleanupButton } from './reboot.js';
import { view, scope, cleanup } from './fixture-view.js';

export default class Fixture extends View {
  init() {
    const h=this.dialog=Object.create(RebootDialog.prototype);
    Object.assign(h,{view,scope,busy:false,error:''});
    const c=this.cleanup=Object.create(CleanupDialog.prototype);
    Object.assign(c,{view:cleanup,scope,busy:false,error:'',completed:false});
    c.go=()=>{throw Error('Inert native fixture');};
    c.closeDialog=()=>{throw Error('Inert native fixture');};
    h.go=()=>{throw Error('Inert native fixture');};
    h.closeDialog=()=>{throw Error('Inert native fixture');};
  }
  render(cx) {
    const t=theme();
    return v_flex().size_full().gap(8)
      .child(h_flex().gap(8).items_center().child(div().child('Spaces')).child(rebootButton('example-all',scope,t,false,true)).child(cleanupButton('example-cleanup-all',scope,t,cleanup,false,true,true)))
      .child(h_flex().gap(8).items_center().child(div().child('This computer')).child(rebootButton('example-local',[scope[0]],t)).child(cleanupButton('example-cleanup-local',[scope[0]],t,cleanup)))
      .child(v_flex().items_center().gap(2).child(rebootButton('example-rail',[scope[0]],t,true)).child(cleanupButton('example-cleanup-rail',[scope[0]],t,cleanup,true)))
      .child(this.cleanup.render(cx))
      .child(this.dialog.render(cx));
  }
}
