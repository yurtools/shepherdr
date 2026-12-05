// Actual geometry publisher, inert rows and metadata. No Chat.init, agent or
// policy actions. check --print-spec exercises QuickJS, not physical input.
import {View,div} from 'gpui-kit';
import Chat from './chat.js';
export default class Fixture extends View {
 init(){
  const chat=Object.create(Chat.prototype),pending=new Map();let checks=0,writes=0,notifies=0;
  const prepared={measure(){writes++;}};
  for(let i=0;i<130;i++)pending.set(`row-${i}`,{key:`row-${i}`,row:{id:`row-${i}`,kind:'news'},height:20,prepared,generation:0,revision:0});
  Object.assign(chat,{width:800,column:()=>800,measurementPending:pending,measureGen:0,heights:new Map(),measuredAt:new Map(),history:{snapshot:prepared},
   historyCurrent:()=>{checks++;return true;},scheduleMeasurements(){}});
  const cx={notify(){notifies++;}};
  chat.flushMeasurements(cx);if(writes!==64||pending.size!==66||checks!==1||notifies!==1)throw Error('first batch failed');
  chat.flushMeasurements(cx);chat.flushMeasurements(cx);
  if(writes!==130||pending.size||checks!==3||notifies!==3)throw Error('bounded drain failed');
  this.result=`Published ${writes} synthetic measurements in ${checks} guarded batches`;
 }
 render(){return div().w(680).child(this.result);}
}
