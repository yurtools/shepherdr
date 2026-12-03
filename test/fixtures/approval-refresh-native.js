// Inert eager materialization of the real Approvals description. Never init
// the actual mod. Copy it to scratch, rename main.js to manager.js, replace
// manager's props/appHome/closeOverlay imports with fixture-props.js, and
// replace approval.js, permission-progress.js and keyholder.js with throwing
// stubs (nativePermission returns null). No policy call, timer or action.
import { View } from 'gpui-kit';
import { v_flex, h_flex, InputState } from 'gpui-base';
import Approvals from './manager.js';
import { RefreshLane } from './core/pane-refresh.js';
import { setProps } from './fixture-props.js';

const fail=()=>{throw Error('Inert approval fixture must not load or act.');};
const rule={id:'fixture-rule',scope:'space',decision:'allow',match:'exact',expires:0,account:'/fixture/account',cwd:'/fixture/project',space:'fixture',pattern:['git','status'],tool:'Bash',inherited:false};
const past={id:'fixture-history',at:1,key:'fixture-key',decision:'deny',source:'user',account:'/fixture/account',space:'fixture',command:'git diff',reason:'Synthetic historic decision'};
function panel(cx,name,mode,rows,error,expired=0){
 const p={mode,space:'fixture',overlay:name};setProps(p);
 const v=Object.create(Approvals.prototype),origin=v.originKey();
 const lane=new RefreshLane(origin);
 if(rows!==null)lane.good={data:{rows,expired,store:['/fixture/approvals','1','2'],revision:mode==='history'?'a'.repeat(64):null},contentKey:'fixture',authorityKey:'fixture'};
 lane.error=error;
 Object.assign(v,{origin,mode,listMode:mode,lane,rows:rows??[],handle:cx.focus_handle(),load:fail,refreshList:fail,listAction:fail,chooseHistory:fail});
 return {p,v,name};
}
export default class Fixture extends View {
 init(_props,cx){
  this.panels=[panel(cx,'ready-rules','rules',[rule],null,1),panel(cx,'stale-rules','rules',[rule],'Approval settings are busy. Refresh to try again.'),panel(cx,'stale-history','history',[past],'Approval history has invalid records.'),panel(cx,'failed-history','history',null,'Approval data could not be read.'),panel(cx,'empty-history','history',[],null)];
  const p={mode:'grant',id:'fixture',terminal:'fixture',requestHash:'fixture-hash',overlay:'request-editor'};setProps(p);
  const v=Object.create(Approvals.prototype),prefix=InputState.new({placeholder:'Fixture prefix'});prefix.set_value('git status');
  Object.assign(v,{origin:v.originKey(),mode:'grant',handle:cx.focus_handle(),prefix,formVersion:1,previewVersion:1,formVerified:false,scope:'task',hours:1,stage:0,match:'prefix',decision:'allow',info:{context:{account:rule.account,cwd:rule.cwd},tool:'Bash',command:'git status',words:['git','status'],stages:[['git','status']],request_hash:'fixture-hash'},preview:{valid:true,coverage:'Only synthetic coverage.'},load:fail,saveForm:fail});
  this.panels.push({p,v,name:'request-editor'});
 }
 render(cx){return v_flex().gap(4).children([0,2,4].map(i=>h_flex().gap(4).children(this.panels.slice(i,i+2).map(({p,v,name})=>{setProps(p);return v.render(cx).id(name).w(370).h(290).flex_none();}))));}
}
