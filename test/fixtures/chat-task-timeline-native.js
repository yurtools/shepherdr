// Eager native materialization of the actual task/news history preparation
// and row renderer. Copy mods/chat to scratch as chat.js and this as main.js.
// No Chat.init(), reads of a live conversation, secret or permission request,
// task helper, user-visible window or native scroll/pointer event.
import { View, div } from 'gpui-kit';
import { v_flex } from 'gpui-base';
import Chat from './chat.js';
import { Preparation } from './core/chat-preparation.js';

const t = { accent:'#f59e0b', background:'#18181b', foreground:'#f4f4f5', muted:'#d4d4d8',
  dim:'#a1a1aa', raised:'#27272a', surface:'#202024', border:'#3f3f46', hover:'#3f3f46', blocked:'#fb7185', input:'#3f3f46' };
const at = 1772946000000;
function run(role) {
  const host=Object.create(Chat.prototype), feature=role==='feature'?'feature-a':null;
  const task={id:1,key:'repo#1',ref:'DEMO-1',title:'Synthetic task',folder:'/fixture',space:'synthetic-space',feature,
    started:at+500,ready_at:at+1500,status:'ready',summary:'Checks passed',live:[{address:'synthetic-worker',status:'idle'}]};
  const items=[{id:'u',kind:'user',text:'Check the sample',at}, {id:'a',kind:'agent',text:'The sample is ready.',at:at+1000}];
  Object.assign(host,{addr:'synthetic-chat',path:'synthetic-log',role,feature,kind:'codex',t:{cwd:'/fixture',labels:{'herdr.role':role,'herdr.space':'synthetic-space'}},
    conv:{items},start:0,end:1,width:640,column:()=>604,findQuery:()=>'',status:()=> 'idle',pickKey:()=> 'synthetic-pane',
    tasks:[task],spaceTasks:role==='worker'?undefined:[task],asks:[],wasks:[],sasks:[],accepting:new Set(),pending:[],replied:[],askEnds:[],
    opened:new Set(),unfolded:new Set(),results:new Map(),views:{},heights:new Map(),measuredAt:new Map(),rowRevisions:new Map(),measureGen:1,
    *resolveArtsPlan(){return new Map();},*timelinePlan(){return [];}, loadAskEnds(){},
    brief:()=>null,pills:()=>[],mentioned:()=>[],mentionsIn:text=>text,history:new Preparation()});
  let keys=0;
  host.key=function(row){keys++;return Chat.prototype.key.call(this,row);};
  const prepare=()=>{
    const work=host.history;work.request(host.historyContext(),host.historyStamp(),()=>host.historyPlan(),host.historyIdentity());
    while(work.busy){const r=work.step(32);if(r.error)throw r.error;}
    const p=work.snapshot;host.rowRevisions=p.revisions;host.linkRowsRevision=p.linkRevision;return p;
  };
  const before=prepare(), k0=keys;
  const changed={...task,report:{text:'Synthetic update',left:3},live:[{...task.live[0],status:'working'}]};
  host.tasks=[changed];if(role!=='worker')host.spaceTasks=[changed];
  const quiet=prepare(), k1=keys;
  host.end=2; // the reader's byte cursor, with no new Conversation
  const cursor=prepare(), k2=keys;
  host.spaceTasks=role==='worker'?undefined:[{...changed,status:'deferred'}];
  const after=prepare();
  return {role,host,before,quiet,after,metrics:`${role}: quiet snapshot retained=${quiet===before}; quiet keys=${k1-k0}; cursor retained=${cursor===quiet}; cursor keys=${k2-k1}; ready-change keys=${keys-k2}; generation=${after.generation}`};
}
export default class Fixture extends View {
  init(){this.cases=['coordinator','feature','worker'].map(run);}
  render(){
    return v_flex().gap(12).children(this.cases.map(({role,host,before,after,metrics})=>
      div().id(`fixture-${role}`).w(640).bg(t.background).text_color(t.foreground).child(v_flex()
        .child(metrics).children([['Before',before],['After',after]].map(([label,p])=>
          v_flex().child(`${role} ${label}`).children(p.rows.filter(r=>['user','agent','tasknews'].includes(r.kind)).map(r=>
            host.rowBare(r,t,`${role}-${label}-`))))))));
  }
}
