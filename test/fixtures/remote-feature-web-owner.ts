// Synthetic owner transport: every non-fixture command refuses. No machine,
// real provider or native app process is involved.
import {Compat} from '../../service/compat';
import {WebFeatures} from '../../service/web-features';
import {FeatureCatalog} from '../../core/feature-catalog.js';
import {RemoteFeatureLaunch} from '../../core/feature-launch.js';
import {bindingOf,terminalStamp} from '../../core/remote-session.js';
import {featureRoute} from '../../web/shared/feature-route';
export const a={machine:'alpha',owner:'core-alpha',space:'sp1'}, b={machine:'beta',owner:'core-beta',space:'sp1'};
export const folder='/same/project', session='12345678-1234-4321-1234-123456789abc', path=`/account/sessions/rollout-2026-01-01-${session}.jsonl`;
export const id='f1', request='request-1', newId='11111111-1111-4111-8111-111111111111', newRequest='22222222-2222-4222-8222-222222222222';
export const key=featureRoute({...a,id}), betaKey=featureRoute({...b,id});
const ok=(v:any)=>({code:0,stdout:JSON.stringify(v),stderr:''});
const err=(code:string,message:string)=>({code:1,stdout:JSON.stringify({version:1,error:{code,message}}),stderr:''});
export const reply={id:'chosen',kind:'agent',text:'Chosen objective'};
export function fixture() {
 const spaces=[{id:'sp1',machine:null,name:'Local twin',folder,tabs:[]},{id:'alpha/sp1',machine:'alpha',name:'Alpha',folder,tabs:[],assistant:'alpha/t0'},{id:'beta/sp1',machine:'beta',name:'Beta',folder,tabs:[],assistant:'beta/t0'}];
 const links=[{name:'alpha',state:'connected',id:a.owner},{name:'beta',state:'connected',id:b.owner}];
 const terms=new Map<string,any>(), catalogs=new Map([[a.machine,new Map<string,any>()],[b.machine,new Map<string,any>()]]);
 const calls:any[]=[], launches:any[]=[], sends:any[]=[], recoveries:any[]=[];
 let capability=true, refused='', delayed:Promise<void>|null=null, lostCreate=false,lostStart=false,layoutAvailable=true,replyDelay:Promise<void>|null=null;
 function make(scope:typeof a, row:any, addr='t1') {
  const term:any={address:`${scope.machine}/${addr}`,state:'live',created_ms:42,pid:10,cwd:folder,keep:true,cols:80,rows:24,foreground:{name:'codex',pid:11,cwd:folder},status:{app:'codex',state:'idle'},labels:{'herdr.role':'feature','herdr.feature':row.id,'herdr.feature.start':row.launchIntent??request,'herdr.resume.remote':scope.owner,'herdr.coordinator.space':'sp1','herdr.chat.slot':`feature-${row.id}`,'herdr.chat.origin':`slot:feature-${row.id}`}};
  const {binding,...stamp}=terminalStamp(term), identity={...stamp,address:addr}, argv=['env','CODEX_HOME=/account','codex'];
  Object.assign(row,{started:true,terminal:addr,kind:'codex',home:'/account',session,log:path,argv,sessionOwner:identity,launch:{version:1,request:row.launchIntent??request,state:'running',kind:'codex',home:'/account',folder,receipt:identity}});
  term.labels['herdr.resume']=JSON.stringify({core:scope.owner,owner:Object.fromEntries(Object.entries(bindingOf(term)).slice(0,8)),created:42,pid:10,agent_pid:11,cwd:folder,kind:'codex',session,log:path,argv});
  terms.set(term.address,term);
  catalogs.get(scope.machine)!.set(row.id,row);
  return term;
 }
 const alphaRow={id,space:'sp1',name:'Alpha feature',folder,settings:{agent:'codex',profile:'named'},creation:'digest-alpha',status:'active',viewPending:'host-token',viewPhase:'dispatched'};
 const betaRow={id,space:'sp1',name:'Beta feature',folder,settings:{agent:'codex',profile:'different'},creation:'digest-beta',status:'active'};
 const alphaTerm=make(a,alphaRow),betaTerm=make(b,betaRow);
 const assistant={...alphaTerm,address:'alpha/t0',labels:{'herdr.role':'coordinator','herdr.coordinator.space':'sp1'},foreground:{...alphaTerm.foreground,pid:20}};
 terms.set(assistant.address,assistant);
 const hc=async(args:string[])=>{
  if(args[0]==='machine')return ok({machines:links});
  if(args[0]==='get')return ok(terms.get(args[1]));
  throw Error('Unexpected core command '+args[0]);
 };
 const catalog=new FeatureCatalog(async(argv:string[],on:string|null)=>{
  const w=JSON.parse(argv.at(-1)!);calls.push({on,w});
  if(!on||!catalogs.has(on)||links.find(l=>l.name===on)?.id!==w.owner)return err('owner-mismatch','Wrong owner');
  if(w.space!=='sp1'||!layoutAvailable&&['list','create-native'].includes(w.op))return err('space-not-found','The owner has no saved space layout.');
  const data=catalogs.get(on)!, row=data.get(w.id), scope=on==='alpha'?a:b;
  const wrap=(v:any)=>ok({version:1,owner:w.owner,space:w.space,...v});
  if(w.op==='capabilities')return wrap({capabilities:{catalog:1,nativeFreshStart:1,nativeSession:1,nativeTasks:1,webIntent:capability?1:undefined,remoteLaunch:false,featureTemplatePresent:true,approvalHelperPresent:true}});
  if(w.op==='list'){const result=wrap({features:[...data.values()]});if(delayed)await delayed;return result;}
  if(w.op==='create-native'){
   if(row)return err('already-exists','Existing row');
   const r={id:w.id,launchIntent:w.request,space:w.space,name:w.name||'New feature',folder,settings:{agent:'codex',profile:'named'},creation:'digest-'+w.id,status:'active',started:false,source:w.source,context:w.context};data.set(w.id,r);
   if(lostCreate){lostCreate=false;throw Error('lost create result');}return wrap({feature:r});
  }
  if(!row)return err('not-found','Missing Feature');
  if(w.op==='fresh-start'){
   if(row.launchIntent!==w.request)return err('claim-mismatch','Wrong intent');
   if(!row.launch){if(refused)return err('unsupported',refused);launches.push(row.id);make(scope,row,`t${launches.length+1}`);}
   if(lostStart){lostStart=false;throw Error('lost start result');}return wrap({feature:row});
  }
  if(w.op==='session-check'||w.op==='session-sync'){
   const t=terms.get(`${on}/${row.terminal}`), stamp=terminalStamp(t);
   if(!stamp.kind||JSON.stringify({...stamp,address:row.terminal})!==JSON.stringify(w.stamp)||w.request!==row.launch.request)return err('retained-unknown','No exact session');
   return wrap({feature:row});
  }
  if(w.op==='get'||w.op==='observe-start')return wrap({feature:row});
  if(w.op==='rename'){row.name=w.name;return wrap({feature:row});}
  if(w.op==='status'){row.status=w.status;return wrap({feature:row});}
  throw Error('Unexpected owner operation '+w.op); // Especially any view operation.
 });
 const controller=new RemoteFeatureLaunch({hc,catalog,exec:async(on:string,args:string[])=>{
  if(on==='alpha'&&args[0]==='herdr-task'&&args[1]==='reboot-admission')return ok({version:1,owner:a.owner,hold:null,claim:null,epoch:0});
  if(on!=='alpha'||args[0]!=='herdr-task'||args[1]!=='_remote-session')throw Error('Unexpected recovery transport');
  const req=JSON.parse(args[2]);recoveries.push(req);
  if(req.core!==a.owner||req.terminal!=='t1'||alphaTerm.foreground.name!=='bash'||req.captureOnly)return err('retained-unknown','Cannot restore this session');
  const row:any=alphaRow;
  alphaTerm.foreground={name:'codex',pid:31,cwd:folder};alphaTerm.status={app:'codex',state:'idle'};
  const {binding,...stamp}=terminalStamp(alphaTerm);row.sessionOwner={...stamp,address:'t1'};
  const previous=JSON.parse(alphaTerm.labels['herdr.resume']);alphaTerm.labels['herdr.resume']=JSON.stringify({...previous,agent_pid:31,pid:alphaTerm.pid});
  return ok({kind:'codex',session,pid:31,cwd:folder});
 },sessionPath:async()=>{if(replyDelay)await replyDelay;return path;}});
 const compat=new Compat(), features=new WebFeatures(compat,()=>controller,()=>{});compat.features=features;
 const reader={path,kind:'codex',machine:'alpha',start:0,pid:20,historyKey:'h1',conv:{items:[{id:'before',kind:'user',text:'Earlier context'},reply,{id:'later',kind:'agent',text:'Not selected'}]}};
 compat.reader=addr=>addr===assistant.address?reader:null;
 const taskRows=[...['alpha','beta',null].map(machine=>({id:1,slug:'project',key:'project#1',ref:'SAME-1',title:`${machine} task`,folder,space:'sp1',machine,feature:'f1',featureOwner:{owner:machine==='alpha'?a.owner:machine==='beta'?b.owner:'local',space:'sp1',feature:'f1',creation:machine==='alpha'?'digest-alpha':machine==='beta'?'digest-beta':'local',request,session},section:'ready'})),{id:2,slug:'project',key:'project#2',ref:'SAME-2',title:'Sibling',folder,space:'sp1',machine:'alpha',feature:'f2',section:'ready'}];
 (compat as any).terminalsOf=(addr:string)=>terms.get(addr);
 (compat as any).terminalsAll=()=>[...terms.values()];
 const snap=()=>compat.snapshot({host:'local',user:'Person',spaces,machines:links.map(l=>({...l,coreId:l.id,here:false})).concat([{name:'local',state:'connected',id:'core-local',coreId:'core-local',here:true}]),sections:[],rows:taskRows});
 const hub:any={connected:true,connectionEpoch:1,terminals:terms,call:async(method:string,params:any)=>{if(method==='machine.list')return {machines:links};if(method==='terminal.get')return terms.get(params.terminal);throw Error(method);},send:async(...v:any[])=>{sends.push(v);return ok({});}};
 snap();
 return {compat,features,controller,snap,taskRows,links,terms,alphaTerm,betaTerm,alphaRow,calls,launches,reader,hub,sends,recoveries,delayReply:(v:Promise<void>)=>replyDelay=v,setLayout:(v:boolean)=>layoutAvailable=v,setCap:(v:boolean)=>capability=v,setRefused:(v:string)=>refused=v,delay:(v:Promise<void>|null)=>delayed=v,loseCreate:()=>lostCreate=true,loseStart:()=>lostStart=true};
}
