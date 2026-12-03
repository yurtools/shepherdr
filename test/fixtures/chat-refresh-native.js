// Materialize actual Refresh/status builders on a synthetic Chat. No Chat
// init, live agent, shared state writes, pointer events, or permission action.
import { View, div } from 'gpui-kit';
import { v_flex } from 'gpui-base';
import { theme } from 'herdr';
import Chat from './chat.js';
import { RefreshLane } from './core/pane-refresh.js';
function toolbar(key, {good=true,error=null,manual=false,prepare=null,asks=null}={}) {
  const chat=Object.create(Chat.prototype),lane=new RefreshLane(key);
  if(good)lane.good={data:[],contentKey:'fixture',authorityKey:'fixture'};
  lane.error=error;lane.manual=manual;
  Object.assign(chat,{addr:key,chatRead:lane,preparationError:prepare,askRead:asks,
    history:good?{snapshot:{rows:[{id:'fixture'}]}}:null,refreshChat(){}});
  return v_flex().id(key).gap(4)
    .child(div().text_color(theme().foreground).child(key))
    .child(chat.refreshBar(theme()))
    .when(good,e=>e.child(div().px(8).child('Retained synthetic transcript')));
}
export default class Fixture extends View {
  render() {
    return div().w(340).child(v_flex().gap(8)
      .child(toolbar('Ready'))
      .child(toolbar('Manual working',{manual:true}))
      .child(toolbar('Stale and retrying',{error:'Cannot read the recorded conversation. Try again.',manual:true}))
      .child(toolbar('Preparation failure',{prepare:{error:'Synthetic row preparation failed'}}))
      .child(toolbar('No verified log',{good:false,error:'Recorded conversation is incomplete. Try again.'})));
  }
}
