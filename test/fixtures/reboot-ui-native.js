// Eager native materialization only. Copy spaces-chat into scratch, add the
// generated fixture-view.js from the fake owner controller, use this as
// main.js. Neither the sidebar nor the dialog init runs; no helper/owner call
// or pointer/keyboard event can occur.
import { View, div } from 'gpui-kit';
import { v_flex, h_flex } from 'gpui-base';
import { theme } from 'herdr';
import { RebootDialog, rebootButton } from './reboot.js';
import { view, scope } from './fixture-view.js';

export default class Fixture extends View {
  init() {
    const h=this.dialog=Object.create(RebootDialog.prototype);
    Object.assign(h,{view,scope,busy:false,error:''});
    h.go=()=>{throw Error('Inert native fixture');};
    h.closeDialog=()=>{throw Error('Inert native fixture');};
  }
  render(cx) {
    const t=theme();
    return v_flex().size_full().gap(8)
      .child(h_flex().gap(8).items_center().child(div().child('Spaces')).child(rebootButton('example-all',scope,t,false,true)))
      .child(h_flex().gap(8).items_center().child(div().child('This computer')).child(rebootButton('example-local',[scope[0]],t)))
      .child(this.dialog.render(cx));
  }
}
