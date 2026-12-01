// Materialize the real Chat refresh toolbar in a scratch mod. No Chat init,
// live agent, shared state writes, permission decision, or native pointer test.
import { View, div } from 'gpui-kit';
import { v_flex } from 'gpui-base';
import { theme } from 'herdr';
import Chat from './chat.js';
export default class Fixture extends View {
  render() {
    const toolbar=(status,request=null)=>{
      const chat=Object.create(Chat.prototype);
      Object.assign(chat,{refreshStatus:status,refreshRequest:request,refreshChat(){}});
      return chat.refreshBar(theme());
    };
    return div().w(520).child(v_flex()
      .child('Ready').child(toolbar(''))
      .child('Busy').child(toolbar('Refreshing…',{}))
      .child('Retry').child(toolbar('Cannot read the recorded conversation. Try again.'))
      .child('Read complete').child(toolbar('Recorded messages checked')));
  }
}
