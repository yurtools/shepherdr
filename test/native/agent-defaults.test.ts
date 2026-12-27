import {fixtureCatalog,fixtureResolve} from "../fixtures/agent-catalog";
import { soleGeometry } from "../fixtures/native-switch-geometry";
import {beforeEach,expect,mock,test} from 'bun:test';
import {taskProjection} from '../fixtures/task-projection';
import {fakeHerdr} from '../../service/fake-herdr';
import {fakeGpuiKit,fakeGpuiBase,byId,handler,built} from '../../service/fake-gpui';
let state:Map<string,any>,ps:any[],ts:any[],ss:any[],core:Map<string,any>,calls:any[],files:string[],cfg:any,focus:any,tree:any;
let props:any,holdRun:any,runRelease:any,failKeep=false,sent=false,runTimeout=false,serial=0;
let getResults:Map<string,any>,screen:string,lookups:any[],featureRows:any[],unavailableHomes:Set<string>;
let featureKeep: ""|"pending"|"pending-with-tab"|"lost"|"wrong-space"|"wrong-owner"|"changed-owner"|"never-mount", pendingMount: (()=>void)|null, mountAfter:number, failFeatureLabel:boolean;
const ok=(value:any={})=>({code:0,stdout:typeof value==='string'?value:JSON.stringify(value),stderr:''});
const savedSession='00000000-0000-0000-0000-000000000001';
const savedLog=`/account-two/sessions/rollout-${savedSession}.jsonl`;
function appArgs(args:string[]) {
 if(args[2]?.startsWith('{'))return JSON.parse(args[2]);
 return Object.fromEntries(Array.from({length:(args.length-2)/2},(_,i)=>[args[i*2+2].slice(2),args[i*2+3]]));
}
async function fakeHc(args:string[]){
  calls.push(['hc',args]);
  if(args[0]==='run'){
   const address=`t${++serial}`,labels=Object.fromEntries(args.flatMap((a,i)=>a==='--label'?[args[i+1].split(/=(.*)/s).slice(0,2)]:[]));
   core.set(address,{address,state:'live',created_ms:10+serial,pid:20+serial,keep:true,labels,status:{app:'codex',state:'blocked'},turn:0,foreground:{pid:100+serial,name:'codex',argv:['codex','--no-daemon']}});
   if(holdRun)await holdRun;
   return runTimeout?{code:1,stdout:"",stderr:"trust timeout"}:ok({address,first_message:{sent}});
  }
  if(args[0]==='get')return getResults.get(args[1])??ok(core.get(args[1])??ts.find(t=>t.address===args[1])??{state:'done'});
  if(args[0]==='read')return ok(screen);
  if(args[0]==='ls'){const [key,value]=args[args.indexOf('--label')+1]?.split('=')??[];return ok({terminals:[...core.values()].filter(t=>(args.includes('--all')||t.state==='live')&&(!args.includes('--label')||t.labels?.[key]===value))});}
  if(args[0]==='keep'&&switchFixture)core.get(args[1]).keep=true;
  if(args[0]==='label'){const t=core.get(args[1]);if(t&&!failFeatureLabel)for(const label of args.slice(2)){const at=label.indexOf('=');t.labels[label.slice(0,at)]=label.slice(at+1);}}
  return ok();
 }
let admissionActive=false, switchFixture=false;
const privateCli={id:'private-registered',name:'Private CLI',adapter:'terminal',home:null,args:['--name','one two'],executable:'/fixture/private',resolvedExecutable:'/fixture/private',enabled:true,available:true,builtin:false,capabilities:{managed:false,chat:false,permissionHooks:false,independentReviewer:false,nativeReview:false}};
let plusProfiles:any[], plusCatalogUnavailable:boolean;
function fixtureFlat(catalog:any){
 return [...catalog.profiles.map((p:any)=>{
  const i=catalog.installations.find((row:any)=>row.id===p.installation);
  return {...p,adapter:p.agent+'-native',profile:p.id,executable:i.executable,resolvedExecutable:'/fixture/bin/'+i.executable,args:[],builtin:p.id.endsWith('-default')};
 }),...plusProfiles];
}
let historicalCount=0,historyHold:any=null,releaseHistory:any=null;
mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase());
mock.module('herdr',()=>fakeHerdr({
 appHome:()=>'/app',home:()=>'/person',shared:(k:string)=>state?.get(k),setShared:(k:string,v:any)=>state.set(k,v),
 spaces:()=>switchFixture?ss.map(s=>({...s,tabs:s.tabs.map((t:any)=>({...t,panes:ps.filter(p=>p.tab===t.id).length}))})):ss,panes:()=>ps,terminals:()=>ts,machines:()=>[{name:null,layout:'ready'},{name:'remote',layout:'ready'}],
 focused:()=>({...focus}),props:()=>props,layout:()=>tree,theme:()=>new Proxy({},{get:()=> '#444444'}),settings:()=>({zoom:1}),keys:()=>[],window:()=>({platform:'linux'}),
 knownAgents:async()=>[{key:'codex',name:'Codex',installed:true,run:['codex']}],
 readTextFile:async(path:string)=>path.endsWith('/task-fixture.json')?JSON.stringify({folder:'/project',prefix:'T',tasks:[{id:1,title:'One',space:'space',state:'running'},{id:2,title:'Two',space:'space',state:'running'}]}):path.endsWith('workspace-folders.json')?'{}':JSON.stringify(cfg),
 run:(name:string,data:any)=>{calls.push([name,data]);if(name==='space.select')focus.space=data.id;if(name==='pane.focus')focus.pane=data.pane;if(name==='tab.select')activate(data.id);},
 hc:fakeHc,
 exec:async(bin:string,args:string[])=>{
  if(bin==='herdr-task'&&args[0]==='instructions'&&args.includes('--tooling-only')){
   calls.push(['tooling',args]);
   const role=args[args.indexOf('--role')+1];
   return ok(`## Tooling\n\nShepherdr guide is available to ${role} at /person/.config/herdr-core/tooling/shepherdr/SKILL.md`);
  }
  if(bin==='herdr-task'&&args[0]==='agent-catalog'){
   const catalog=fixtureCatalog([{key:'codex',installed:true}],[{id:'account-two',name:'Second',agent:'codex',home:'/account-two'}],unavailableHomes);
   if(args[1]==='list')return ok(catalog);
   if(args[1]==='profile-list')return plusCatalogUnavailable?{code:1,stdout:'{}',stderr:'unavailable'}:ok({version:3,profiles:fixtureFlat(catalog),legacyKeys:['unregistered-cli']});
   if(args[1]==='profile-resolve'){
    const row=fixtureFlat(catalog).find(r=>r.id===JSON.parse(args[2]).id);
    if(!row?.enabled||!row.available||row.adapter==='acp')return {code:1,stdout:'{}',stderr:'unavailable'};
    const prefix=row.adapter==='terminal'?[row.resolvedExecutable,...row.args]:fixtureResolve(catalog,{agent:row.agent,profile:row.id,installation:row.installation})?.prefix;
    return prefix?ok({...row,prefix}):{code:1,stdout:'{}',stderr:'unavailable'};
   }
   const result=fixtureResolve(catalog,JSON.parse(args[2]));
   return result?ok(result):{code:1,stdout:'{"error":"The assigned agent/account is unavailable."}',stderr:''};
  }

  if(bin==='sleep'){if(pendingMount&&--mountAfter<=0){const mount=pendingMount;pendingMount=null;mount();}await Bun.sleep(1);return ok();}
  if(bin==='sh'&&args[2]==='managed-admission'){
   const req=JSON.parse(args[3]),owner='fixture-owner';
   if(req.op==='claim'){admissionActive=true;return ok({version:1,admissionMode:"scoped",owner,epoch:0,token:'fixture'});}
   if(req.op==='dispatch'){const result=await fakeHc(req.argv);return result.code?{code:1,stdout:JSON.stringify({version:1,admissionMode:'scoped',error:'The owner launch receipt is uncertain.'}),stderr:''}:ok({version:1,admissionMode:"scoped",owner,result});}
   if(req.op==='finish'){if(req.outcome==='settled')admissionActive=false;return ok({version:1,admissionMode:"scoped",owner,epoch:0});}
   return ok({version:1,admissionMode:"scoped",owner,epoch:0});
  }
  if(bin==='test')return unavailableHomes.has(args[1])?{code:1,stdout:'',stderr:''}:ok();
  if(bin==='sh'){
   if(args[2]==='history-view')return ok({result:{value:tree}});
   if(args[2]==='task-list'){
    return ok(taskProjection([{slug:'task-fixture',folder:'/project',prefix:'T',tasks:[{id:1,title:'One',space:'space',state:'running'},{id:2,title:'Two',space:'space',state:'running'}]}],args[4],args[5],JSON.parse(args[6])));
   }
   if(args[1].includes('agent-profiles.json'))return ok({profiles:[{id:'account-two',name:'Second',agent:'codex',home:'/account-two'}]});
   if(args[1].includes('cat "$dir/$1.md"'))return ok('---\ncommand: codex --no-daemon\n---\nGlobal '+args[3]+' instructions.');
   if(args[1].includes('printf "%s" "$2"')){files.push(args[4]);return ok();}
   if(args[2]==='defaults'){lookups.push(['defaults',args[3],args[5]]);return ok('home\t/account-two\n');}
   if(args[2]==='chat'){lookups.push(['chat',...args.slice(3)]);return ok(args[5]==='receipt'?[Number(args[4]),'fixture-generation',args[3],'/account-two',savedSession,savedLog,'1:2',Number(args[4]),'fixture-generation']:savedLog);}
   return ok();
  }
  if(bin==='python3'){
   if(args[0].endsWith('/feature-history')){
    const p=JSON.parse(args[1]);calls.push(['feature-history',p]);
    if(historyHold)await historyHold;
    return unavailableHomes.has(p.home)?{code:1,stdout:'{}',stderr:''}:ok({kind:p.kind,home:p.home,session:p.session,path:savedLog,identity:'1:2'});
   }
   if(args[1]==='launch'){calls.push(['approval',args]);return ok({argv:JSON.parse(args[args.indexOf('--argv')+1])});}
   calls.push(['workspace',args]);
   if(args[1]==='chat-shortcuts'){calls.push(['browser-shortcuts',args[1]]);return ok({chats:[]});}
   if(args[1]==='catalog'){calls.push(['browser-shortcuts',args[1]]);return ok({chats:[],hidden_agents:['codex'],agents:[{key:'unregistered-cli',name:'Unregistered shortcut',installed:true,run:['not-registered']}]});}
   if(args[1]==='features')return ok({features:featureRows});
   if(args[1]==='feature-create'){
    const payload=JSON.parse(args[2]);
    const r={...payload,id:'created-feature',created:123,status:'active',started:false,name:payload.name??'New feature'};
    featureRows.push(r);return ok(r);
   }
   if(args[1]==='feature-get')return ok(featureRows.find(r=>r.id===JSON.parse(args[2]).id));
   if(args[1]==='feature-update'){const update=JSON.parse(args[2]);featureRows=featureRows.map(r=>r.id===update.id?{...r,...update}:r);if(switchFixture)return ok(featureRows.find(r=>r.id===update.id));}
   return ok();
  }
  if(bin==='git')return ok('/project');
  if(bin!=='herdr-app')return ok();
  if(args[0]==='ls')return ok({spaces:ss});
  const name=args[1],data=appArgs(args);calls.push([name,data]);
  if(name==='space.select')focus.space=data.id;
  if(name==='pane.focus')focus.pane=data.pane;
  if(name==='terminal.keep'){
   if(failKeep)return {code:1,stdout:'{}',stderr:'fixture refusal'};
   if(featureKeep){
    const owner=core.get(data.terminal);
    pendingMount=()=>{
     const space=featureKeep==='wrong-space'?ss[1]:ss[0];
     space.tabs.push({id:'role-tab',name:'Codex',panes:1});
     ps.push({pane:'role-pane',tab:'role-tab',terminal:featureKeep==='wrong-owner'?'unrelated':data.terminal});
     if(featureKeep==='changed-owner')owner.foreground.pid++;
     ts.push(owner);
     focus={space:space.id,pane:'role-pane',tab:'role-tab'};
    };
    if(featureKeep==='never-mount')mountAfter=1000;
    if(featureKeep==='lost')return {code:1,stdout:'',stderr:'lost receipt'};
    return ok({pane:'role-pane',pending:true,...(featureKeep==='pending-with-tab'?{tab:'role-tab'}:{})});
   }
   if(switchFixture){ps.push({pane:'role-pane',tab:focus.tab,terminal:data.terminal});focus.pane='role-pane';core.get(data.terminal).keep=true;}
   return ok({tab:'role-tab',pane:'role-pane',terminal:data.terminal});
  }
  if(name==='tab.new'&&data.props?.historical){
   const tab='history-tab-'+ ++historicalCount,pane='history-pane-'+historicalCount;
   for(const t of ss[0].tabs)t.active=false;
   ss[0].tabs.push({id:tab,name:data.name,active:true});ps.push({pane,tab,mod:'chat'});
   tree={spaces:[{id:'space',tabs:ss[0].tabs.map(t=>({id:t.id,root:{id:ps.find(p=>p.tab===t.id)?.pane,content:{mod:'chat',props:t.id===tab?data.props:null}}}))}]};
   return ok({tab,pane});
  }
  if(name==='tab.select')activate(data.id);
  if(name==='tab.new'&&data.mod==='chat')return ok({tab:'role-tab',pane:'role-pane'});
  if(name==='tab.rename'&&featureKeep&&!ps.some(p=>p.pane==='role-pane'&&p.tab===data.id))
   return {code:1,stdout:JSON.stringify({error:'The fixture tab is not mounted yet.'}),stderr:''};
  if(name==='space.new')return ok({space:'new-space'});
  if(name==='pane.split'){if(switchFixture){ps.push({pane:'extra-pane',tab:focus.tab,mod:data.mod});focus.pane='extra-pane';}return ok({pane:'extra-pane'});}
  if(switchFixture&&name==='terminal.park'){ps=ps.filter(p=>p.terminal!==data.terminal);core.get(data.terminal).keep=false;}
  if(switchFixture&&name==='pane.close')ps=ps.filter(p=>p.pane!==data.pane);
  return ok();
 }
}));
const C=await import('../../mods/tabs-tasks/coordinator.js');
const R=await import('../../mods/tabs-tasks/role-launch.js').catch(()=>null) as any;
const OtherR=await import('../../mods/chat/role-launch.js').catch(()=>null) as any;
const {default:Chat}=await import('../../mods/chat/main.js');
const F=await import('../../mods/tabs-tasks/features.js');
const {default:NewMenu}=await import('../../mods/new-menu-tasks/main.js');
const B=await import('../../mods/pane-chat/companions.js');
const {default:Pane}=await import('../../mods/pane-chat/main.js');
const S=await import('../../mods/tabs-tasks/native-switch-controller.js');
const {workspaceCall}=await import('../../mods/tabs-tasks/workspace-store.js');
const {openTaskThread}=await import('../../mods/chat/panel.js');
const spec=()=>({slot:'slot',space:ss[0],folder:'/project',role:'coordinator',template:'assistant',settings:cfg.everywhere.coordinator});
const launches=()=>calls.filter(c=>c[0]==='hc'&&c[1][0]==='run');
beforeEach(()=>{
 historicalCount=0;historyHold=null;releaseHistory=null;admissionActive=false;switchFixture=false;serial=0;state=new Map();ps=[];ts=[];core=new Map();calls=[];files=[];props={};holdRun=null;runRelease=null;sent=true;failKeep=false;runTimeout=false;featureKeep="";pendingMount=null;mountAfter=2;failFeatureLabel=false;
 getResults=new Map();screen='';lookups=[];featureRows=[];unavailableHomes=new Set();plusProfiles=[privateCli];plusCatalogUnavailable=false;
 ss=[{id:'space',folder:'/project',machine:null,active:true,tabs:[]}];focus={space:'original-space',pane:'original-pane'};
 tree={id:'tasks-thread-body',active:'tasks-thread-chat'};
 cfg={everywhere:{coordinator:{agent:'codex',profile:'account-two',model:'chosen-model',effort:'high',perm:'auto'}},spaces:{space:{instructions:{coordinator:'Only this space.',feature:'Only this feature.'}}}};
 built.length=0;
});
test('new and automatically discovered spaces open their Assistant in Terminal with the resolved role and account',async()=>{
 await C.createSpace('/project',cfg.everywhere.coordinator);
 expect(launches()).toHaveLength(1);expect(launches()[0][1]).toContain('herdr.role=coordinator');
 expect(calls).toContainEqual(['terminal.keep',{terminal:'t1',place:'tab'}]);expect(files[0]).toContain('CODEX_HOME=/account-two');expect(files[0]).toContain('chosen-model');
 expect(calls.some(c=>c[0]==='tab.new'&&c[1].mod==='chat')).toBe(false);
});
test('space-specific and global instructions remain in the same role template with the same approval launch',async()=>{
 await C.openCoordinator(ss[0]);
 expect(files[0]).toContain('Global assistant instructions.');expect(files[0]).toContain('Only this space.');
 expect(files[0]).toContain('## Tooling\n\nShepherdr guide is available to coordinator');
 expect(calls).toContainEqual(['tooling',['instructions','--role','coordinator','--tooling-only','--space','space']]);
 expect(calls.find(c=>c[0]==='approval')[1]).toContain('coordinator');expect(calls.find(c=>c[0]==='approval')[1]).toContain('/project');
 expect(launches()[0][1]).toContain('--no-parent');expect(launches()[0][1]).toContain('herdr.coordinator.space=space');
});
test('an already-running Assistant is adopted without a second launch',async()=>{
 ts=[{address:'existing',state:'live',labels:{'herdr.role':'coordinator','herdr.coordinator.space':'space'}}];
 await C.openCoordinator(ss[0]);expect(launches()).toEqual([]);expect(calls).toContainEqual(['terminal.keep',{terminal:'existing',place:'tab'}]);
});
test('focusing an existing lazy Chat Assistant preserves Chat and does not launch',async()=>{
 ss[0].tabs=[{id:'existing-tab'}];ps=[{pane:'existing-pane',tab:'existing-tab',mod:'chat'}];
 state.set('coordinator.slots',{legacy:{space:'space',tab:'existing-tab',pane:'existing-pane'}});
 await C.openCoordinator(ss[0]);expect(launches()).toEqual([]);expect(calls).toEqual([['space.select',{id:'space'}],['tab.select',{id:'existing-tab'}]]);
});
test('hidden Assistant creation restores both space and pane, including a failed keep',async()=>{
 for(const fail of [false,true]){
  state.clear();core.clear();calls=[];failKeep=fail;focus={space:'original-space',pane:'original-pane'};
  await C.openCoordinator(ss[0],false);
  expect(focus).toEqual({space:'original-space',pane:'original-pane'});
  expect(calls.slice(-2)).toEqual([['space.select',{id:'original-space'}],['pane.focus',{pane:'original-pane'}]]);
 }
});
test('a second Assistant open during delayed terminal and layout snapshots never starts twice',async()=>{
 await C.openCoordinator(ss[0],false);expect(ts).toEqual([]);expect(ps).toEqual([]);
 await C.openCoordinator(ss[0],false);expect(launches()).toHaveLength(1);expect(focus.space).toBe('original-space');
});
test('different module copies share an in-flight slot and its resolved receipt before native lists catch up',async()=>{
 holdRun=new Promise(resolve=>{runRelease=resolve;});
 const first=R.startRole(spec());while(!launches().length)await Bun.sleep(1);
 const second=OtherR.startRole(spec());runRelease();
 expect(await first).toBe('t1');expect(await second).toBe('t1');
 expect(await OtherR.startRole(spec())).toBe('t1');expect(launches()).toHaveLength(1);expect(ts).toEqual([]);
});
test('legacy lazy Chat and the tab owner cannot race to launch the same slot',async()=>{
 ps=[{pane:'legacy-pane',tab:'legacy-tab',mod:'chat'}];state.set('coordinator.slots',{slot:{space:'space',tab:'legacy-tab',pane:'legacy-pane',folder:'/project'}});
 holdRun=new Promise(resolve=>{runRelease=resolve;});const native=R.startRole(spec());while(!launches().length)await Bun.sleep(1);
 const work:Promise<any>[]=[],cx:any={notify(){},spawn:(fn:any)=>{const p=Promise.resolve(fn(cx));work.push(p);return p;}};
 const chat:any=Object.create(Chat.prototype);Object.assign(chat,{slot:'slot',role:'coordinator',phase:'fresh',pending:[],queue:[],featureRecord:null,choice:{sel:cfg.everywhere.coordinator},
  flag:async()=>{},follow:async()=>{},watchAsks:async()=>{},reset(){}});
 props={space:'space',folder:'/project'};chat.startAgent(null,cx);runRelease();await native;await Promise.all(work);
 expect(launches()).toHaveLength(1);expect(chat.addr).toBe('t1');expect(ts).toEqual([]);
});
test('folder trust keeps instructions pending across view disposal and sends them once after idle',async()=>{
 sent=false;await R.startRole(spec());await R.deliverRoleInstructions();expect(calls.filter(c=>c[0]==='hc'&&c[1][0]==='send')).toEqual([]);
 core.get('t1').status.state='idle';await OtherR.deliverRoleInstructions();await R.deliverRoleInstructions();
 const sends=calls.filter(c=>c[0]==='hc'&&c[1][0]==='send');expect(sends).toHaveLength(1);expect(sends[0][1][2]).toContain('Only this space.');
});
test('a retained shell never receives the pending Assistant prompt, and explicit re-open starts fresh',async()=>{
 sent=false;await R.startRole(spec());
 const stopped=core.get('t1');
 stopped.foreground={name:'bash',pid:stopped.pid};stopped.status.state='idle';
 await R.deliverRoleInstructions();
 expect(calls.filter(c=>c[0]==='hc'&&c[1][0]==='send')).toEqual([]);
 const nextSpec={...spec(),stopped};
 await OtherR.startRole(nextSpec);
 expect(launches()).toHaveLength(2);
 expect(launches().at(-1)[1]).not.toContain('resume');
});
test('a Feature start retains feature, slot, account, instructions and bounded parent context',async()=>{
 const record={id:'feature-one',name:'Feature one',space:'space',context:'Parent handoff',autoName:true,started:false};
 await R.startRole({...spec(),role:'feature',template:'feature',slot:'feature-feature-one',featureRecord:record});
 const args=launches()[0][1];expect(args).toContain('herdr.feature=feature-one');expect(args).toContain('herdr.chat.slot=feature-feature-one');
 expect(args.at(-1)).toContain('Parent handoff');expect(args.at(-1)).toContain('feature-name');expect(files[0]).toContain('Only this feature.');
});
test('opening a lazy Feature beside starts its exact slot and keeps the original Chat owner',async()=>{
 ss[0].tabs=[{id:'source-tab'},{id:'feature-tab'}];ps=[{pane:'source-pane',tab:'source-tab',terminal:'ordinary'},{pane:'feature-pane',tab:'feature-tab',mod:'chat'}];
 featureRows=[{id:'feature-one',space:'space',folder:'/project',name:'One',settings:cfg.everywhere.coordinator,started:false}];state.set('workspace.features',featureRows);
 state.set('coordinator.slots',{'feature-feature-one':{space:'space',tab:'feature-tab',pane:'feature-pane',feature:'feature-one',folder:'/project'}});
 const choice=B.besideChoices('source-pane')[0];await B.openBeside('source-pane',choice);
 expect(launches()[0][1]).toContain('herdr.feature=feature-one');expect(core.get('t1').labels['herdr.chat']).toBe('feature-pane');
 expect(B.companionFor('extra-pane')?.mode).toBe('terminal');B.closeCompanion('extra-pane');expect(calls.some(c=>c[0]==='terminal.kill')).toBe(false);
});
const taskWorkers = () => ts = ['worker-one','worker-two'].map((address,i)=>({address,state:'live',program:{key:'codex'},labels:{'herdr.task':'task-fixture#'+(i+1),'herdr.task.space':'space'}}));
test('task opening selects Terminal through its header and focusing preserves an explicit Chat selection',async()=>{
 taskWorkers(); await openTaskThread('worker-one','T-1',null);expect(state.get('tasks.thread.termreq').terminal).toBe('worker-one');
 calls=[];state.delete('tasks.thread.termreq');await openTaskThread('worker-one','T-1',null);
 expect(state.has('tasks.thread.termreq')).toBe(false);expect(calls.some(c=>c[1]?.stack==='tasks-thread-body')).toBe(false);
 await openTaskThread('worker-two','T-2',null);expect(state.get('tasks.thread.termreq').terminal).toBe('worker-two');
});
async function loadPlusMenu(){
 const menu:any=Object.create(NewMenu.prototype),work:Promise<any>[]=[];
 const cx:any={focus_handle:()=>({focus(){}}),spawn:(f:any)=>work.push(f(cx)),notify(){}};
 menu.init({},cx);await Promise.all(work);return menu;
}
test('native + opens only registered profiles in the current space, independent of roles',async()=>{
 plusProfiles.push({...privateCli,id:'disabled-cli',enabled:false},...Array.from({length:4},(_,i)=>({...privateCli,id:'missing-'+i,available:false})),{...privateCli,id:'acp-cli',adapter:'acp',available:false});
 const menu=await loadPlusMenu();
 expect(calls.filter(c=>c[0]==='browser-shortcuts')).toEqual([['browser-shortcuts','chat-shortcuts']]);
 expect(menu.agents.map((a:any)=>a.key)).toEqual(['profile:builtin-codex-default','profile:builtin-claude-default','profile:account-two','profile:private-registered','profile:disabled-cli','profile:missing-0','profile:missing-1','profile:missing-2','profile:missing-3','profile:acp-cli']);
 menu.draw();expect(byId('unregistered-cli')).toBeUndefined();expect(byId('codex')).toBeUndefined();
 for(const row of menu.agents)expect(byId(row.key)).toBeDefined();
 const starts:Promise<any>[]=[],start=menu.startAgent.bind(menu);
 menu.startAgent=(...args:any[])=>{const work=start(...args);starts.push(work);return work;};
 handler(byId('profile:private-registered')!,'on_click')!();
 handler(byId('profile:disabled-cli')!,'on_click')!();handler(byId('profile:acp-cli')!,'on_click')!();
 await Promise.all(starts);
 expect(calls.filter(c=>c[0]==='tab.new').map(c=>c[1])).toEqual([{name:'Private CLI',space:'space',folder:'/project',argv:['/fixture/private','--name','one two']}]);
});
test('native + shows no discovered agents when registry lookup fails',async()=>{
 plusCatalogUnavailable=true;
 const menu=await loadPlusMenu();menu.draw();
 expect(menu.agents).toEqual([]);expect(menu.registryFailed).toBe(true);expect(byId('unregistered-cli')).toBeUndefined();
 expect(byId('codex')).toBeUndefined();
 handler(byId('terminal')!,'on_click')!();
 expect(calls.filter(c=>c[0]==='tab.new').map(c=>c[1])).toEqual([{space:'space'}]);
});

test('a Terminal-only Feature saves the exact process log and owning account without opening Chat',async()=>{
 const record={id:'feature-one',space:'space',name:'One',started:false};
 await R.startRole({...spec(),role:'feature',template:'feature',slot:'feature-feature-one',featureRecord:record});
 await F.captureFeatureSession(record,'t1');
 const update=calls.find(c=>c[0]==='workspace'&&c[1][1]==='feature-update');
 expect(JSON.parse(update[1][2])).toMatchObject({id:'feature-one',kind:'codex',home:'/account-two',session:'00000000-0000-0000-0000-000000000001',terminal:'t1'});
 expect(JSON.parse(update[1][2]).argv).toContain('CODEX_HOME=/account-two');
 expect(calls.some(c=>c[0]==='tab.new'||c[0]==='terminal.park')).toBe(false);
});

test('opening a restored Feature Chat replaces a shell-only receipt with the saved conversation',async()=>{
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',kind:'codex',session:'saved-session',home:'/account-two',argv:['env','CODEX_HOME=/account-two','codex','--no-daemon'],terminal:'old'};
 const labels={'herdr.feature':record.id,'herdr.role':'feature','herdr.coordinator.space':'space','herdr.chat.slot':'feature-feature-one','herdr.chat.origin':'slot:feature-feature-one','herdr.chat':'old-chat'};
 const shell={address:'old',state:'live',argv:['bash'],foreground:{name:'bash',pid:90,argv:['bash']},labels};
 core.set('old',shell);ts=[shell];ps=[{pane:'old-chat',mod:'chat',tab:'old-tab'}];ss[0].tabs=[{id:'old-tab',name:'One',named:true}];
 state.set('workspace.role.starts',{':feature-feature-one':{token:'before-reboot',address:'old',at:1}});
 await F.openFeature(record);
 expect(launches()).toHaveLength(1);expect(launches()[0][1]).toContain('saved-session');expect(launches()[0][1]).toContain('CODEX_HOME=/account-two');
 expect(core.get('t1').labels['herdr.chat']).toBe('old-chat');expect(core.get('t1').labels['herdr.feature']).toBe(record.id);
 expect(state.get('coordinator.slots')['feature-feature-one']).toMatchObject({feature:record.id,pane:'old-chat',tab:'old-tab'});
 expect(state.get('workspace.feature.resume')).toMatchObject({address:'t1',pane:'old-chat'});
 expect(shell.labels['herdr.chat']).toBe('');expect(calls.some(c=>c[0]==='terminal.keep')).toBe(false);
 expect(calls.some(c=>c[0]==='hc'&&['kill','rm','send'].includes(c[1][0]))).toBe(false);
 await F.openFeature(record);expect(launches()).toHaveLength(1);
});

// Persisted layout + slot + exact saved session, with the core record's reason as
// reported after a restart. No Chat render or sidebar click is needed to activate it.
function restoredFeature(id:string, stateOfOwner='restart', active=false) {
 const tab=`tab-${id}`,pane=`pane-${id}`,terminal=`old-${id}`,slot=`feature-${id}`;
 const record={id,name:id,space:'space',folder:'/project',kind:'codex',session:savedSession,home:'/account-two',argv:['env','CODEX_HOME=/account-two','codex','--no-daemon'],tab,pane,terminal,started:true,view:'chat'};
 const labels={'herdr.feature':id,'herdr.role':'feature','herdr.coordinator.space':'space','herdr.chat.slot':slot,'herdr.chat':pane};
 const owner={address:terminal,labels,created_ms:1,pid:23,...(stateOfOwner==='shell'?{state:'live',foreground:{name:'bash',pid:90},status:{app:'codex'}}:stateOfOwner==='healthy'?{state:'live',foreground:{name:'codex',pid:91}}:{state:'finished',reason:stateOfOwner==='restart'?'stopped_by_restart':stateOfOwner})};
 if(stateOfOwner!=='missing'){core.set(terminal,owner);ts.push(owner);}
 else getResults.set(terminal,{code:1,stdout:'{"error":"not_found"}',stderr:''});
 featureRows.push(record);ss[0].tabs.push({id:tab,name:id,named:true,active});ps.push({pane,tab,mod:'chat'});
 state.set('coordinator.slots',{...state.get('coordinator.slots'),[slot]:{feature:id,space:'space',folder:'/project',tab,pane}});
 return {record,owner,tab,pane,terminal,slot};
}
function activate(tab:string){for(const t of ss[0].tabs)t.active=t.id===tab;}
test('explicitly opening a hidden stopped Terminal Feature resumes its saved session',async()=>{
 const {record,owner,tab}=restoredFeature('terminal-stopped','shell');
 record.view='terminal';
 ss[0].tabs=ss[0].tabs.filter(t=>t.id!==tab);ps=[];
 featureKeep='pending';
 await F.openFeatureView(record);
 expect(launches()).toHaveLength(0);
 await F.openFeatureView(record,{resumeAt:Date.now()});
 expect(launches()).toHaveLength(1);
 expect(launches()[0][1]).toContain('resume');
 expect(launches()[0][1]).toContain(savedSession);
 expect(launches()[0][1]).toContain('CODEX_HOME=/account-two');
 expect(featureRows[0]).toMatchObject({terminal:'t1',view:'terminal',session:savedSession});
 expect(owner.labels['herdr.role']).toBe('');
});
async function featureWatcher(){
 const timers=new Map<number,any>(),jobs:Promise<any>[]=[],errors:string[]=[];
 const cx:any={timer:{every:(ms:number,f:any)=>timers.set(ms,f)},notify(){},spawn(f:any){const p=Promise.resolve(f(cx));jobs.push(p);return p;}};
 F.watchFeatures(cx,e=>errors.push(String(e.message??e)));
 const settle=async()=>{for(let i=0;i<jobs.length;i++)await jobs[i];};
 await settle();
 return {errors,settle,poll(ms=150){timers.get(ms)(cx);},async tick(ms=150){timers.get(ms)(cx);await settle();}};
}
test('Feature creation from an Assistant reply binds a delayed pane-only keep receipt to the exact new tab',async()=>{
 featureKeep='pending';
 const w=await featureWatcher();
 F.startFeature(ss[0],'Context from the Assistant',{session:'parent-session',message:'reply'});
 await w.tick();
 expect(w.errors).toEqual([]);
 expect(launches()).toHaveLength(1);
 expect(launches()[0][1]).toContain('herdr.feature=created-feature');
 expect(launches()[0][1].at(-1)).toContain('Context from the Assistant');
 expect(files[0]).toContain('CODEX_HOME=/account-two');
 expect(featureRows[0]).toMatchObject({id:'created-feature',started:true,terminal:'t1',tab:'role-tab',pane:'role-pane',view:'terminal'});
 expect(core.get('t1').labels).toMatchObject({'herdr.role':'feature','herdr.feature':'created-feature','herdr.coordinator.space':'space','herdr.coordinator.tab':'role-tab'});
 expect(state.get('coordinator.slots')['feature-created-feature']).toMatchObject({pane:'role-pane',tab:'role-tab',feature:'created-feature'});
 expect(calls.filter(c=>c[0]==='terminal.keep')).toHaveLength(1);
 // Selecting it again uses the same role and mounted pane.
 state.set('workspace.feature.request',{id:'created-feature',nonce:'retry',at:Date.now()});await w.tick();
 expect(w.errors).toEqual([]);expect(launches()).toHaveLength(1);
 expect(calls.filter(c=>c[0]==='terminal.keep')).toHaveLength(1);
});
test('Feature creation waits even when keep returns both IDs before the new tab mounts',async()=>{
 featureKeep='pending-with-tab';
 const w=await featureWatcher();
 // This is exactly the request produced by the local New Feature dialog.
 const {default:Launchers}=await import('../../mods/workspace-launchers/main.js');
 props={overlay:'form'};
 const form:any=Object.create(Launchers.prototype);
 Object.assign(form,{mode:'feature',space:'space',fields:{name:{value:()=> 'Named Feature'}}});
 form.save({notify(){}});
 await w.tick();
 expect(w.errors).toEqual([]);expect(launches()).toHaveLength(1);
 expect(featureRows[0]).toMatchObject({started:true,terminal:'t1',tab:'role-tab',pane:'role-pane',view:'terminal'});
 expect(calls.filter(c=>c[0]==='terminal.keep')).toHaveLength(1);
 expect(calls).toContainEqual(['tab.rename',{id:'role-tab',name:'Named Feature'}]);
});
test('a pending or lost Feature placement is never repeated on an early reopen',async()=>{
 for(const mode of ['never-mount','lost'] as const){
  featureKeep=mode;state.clear();core.clear();ts=[];ps=[];ss[0].tabs=[];serial=0;calls=[];featureRows=[];
  const r={id:'receipt',space:'space',name:'Receipt',folder:'/project',settings:cfg.everywhere.coordinator,started:false};
  featureRows.push(r);
  await expect(F.openFeature(r)).rejects.toThrow();
  state=new Map(JSON.parse(JSON.stringify([...state]))); // saved receipt survives controller disposal
  await expect(F.openFeature(r)).rejects.toThrow();
  expect(launches()).toHaveLength(1);expect(calls.filter(c=>c[0]==='terminal.keep')).toHaveLength(1);
  expect(state.get('coordinator.slots')).toBeUndefined();
  expect(calls.filter(c=>c[0]==='hc'&&['kill','rm','label'].includes(c[1][0]))).toEqual([]);
  const mount=pendingMount!;pendingMount=null;mount();
  await F.openFeature(r);
  expect(launches()).toHaveLength(1);expect(calls.filter(c=>c[0]==='terminal.keep')).toHaveLength(1);
  expect(featureRows[0]).toMatchObject({started:true,terminal:'t1',pane:'role-pane',tab:'role-tab'});
 }
});
test('a Feature keep receipt at another space or terminal or replaced foreground is not named or bound',async()=>{
 for(const mode of ['wrong-space','wrong-owner','changed-owner'] as const){
  featureKeep=mode;state.clear();core.clear();ts=[];ps=[];ss[0].tabs=[];ss.push({id:'other',tabs:[]});serial=0;calls=[];featureRows=[];
  mountAfter=1;
  const row={id:'exact',space:'space',name:'Exact',folder:'/project',settings:cfg.everywhere.coordinator,started:false};featureRows.push(row);
  await expect(F.openFeature(row)).rejects.toThrow();
  expect(launches()).toHaveLength(1);expect(state.get('coordinator.slots')).toBeUndefined();
  expect(calls.some(c=>c[0]==='tab.rename'||c[0]==='hc'&&['label','kill'].includes(c[1][0]))).toBe(false);
  ss.pop();
 }
});
test('an unconfirmed Feature label is retryable without another view or agent',async()=>{
 featureKeep='pending';failFeatureLabel=true;
 const row={id:'label-retry',space:'space',name:'Label retry',folder:'/project',settings:cfg.everywhere.coordinator,started:false};
 featureRows.push(row);
 await expect(F.openFeature(row)).rejects.toThrow('view labels were not confirmed');
 expect(state.get('workspace.feature.placements')['label-retry']).toMatchObject({terminal:'t1',pane:'role-pane'});
 expect(core.get('t1').labels['herdr.coordinator.tab']).toBeUndefined();
 failFeatureLabel=false;
 await F.openFeature(featureRows[0]);
 expect(core.get('t1').labels['herdr.coordinator.tab']).toBe('role-tab');
 expect(state.get('workspace.feature.placements')).toEqual({});
 expect(launches()).toHaveLength(1);expect(calls.filter(c=>c[0]==='terminal.keep')).toHaveLength(1);
});
function assertRestored(f:ReturnType<typeof restoredFeature>,address='t1'){
 expect(core.get(address).labels).toMatchObject({'herdr.feature':f.record.id,'herdr.chat':f.pane,'herdr.coordinator.tab':f.tab});
 expect(state.get('coordinator.slots')[f.slot]).toMatchObject({feature:f.record.id,tab:f.tab,pane:f.pane});
 expect(state.get('workspace.feature.resume')).toMatchObject({record:{id:f.record.id,session:f.record.session,home:f.record.home},address,pane:f.pane});
 expect(featureRows.find(r=>r.id===f.record.id)).toMatchObject({...f.record,terminal:address});
 expect(calls.some(c=>['tab.new','terminal.keep','pane.close','terminal.park'].includes(c[0]))).toBe(false);
 expect(calls.some(c=>c[0]==='hc'&&['kill','rm','send'].includes(c[1][0]))).toBe(false);
}
const archives=()=>calls.filter(c=>c[0]==='tab.new'&&c[1].props?.historical);
function assertArchive(f:ReturnType<typeof restoredFeature>){
 const props=archives().find(c=>c[1].props.savedHistory.feature===f.record.id)?.[1].props;
 expect(props).toMatchObject({thread:true,historical:true,savedHistory:{feature:f.record.id,kind:'codex',home:f.record.home,session:f.record.session,path:savedLog,identity:'1:2',space:'space',folder:'/project'}});
 expect(props.terminal).toBeUndefined();expect(props.role).toBeUndefined();
 expect(launches()).toEqual([]);
 expect(calls.some(c=>c[0]==='hc'&&['kill','rm','send','label'].includes(c[1][0]))).toBe(false);
 expect(calls.some(c=>['terminal.keep','pane.close','terminal.park'].includes(c[0]))).toBe(false);
 expect(featureRows.find(r=>r.id===f.record.id)).toEqual(f.record);
}
test('restored inactive Features archive finished, retained-shell and missing owners, only upon selection',async()=>{
 const selected=restoredFeature('selected','restart',true),later=restoredFeature('later','shell'),absent=restoredFeature('absent','missing');
 const w=await featureWatcher();expect(w.errors).toEqual([]);expect(archives()).toHaveLength(1);assertArchive(selected);
 await w.tick();await w.tick(2000);expect(archives()).toHaveLength(1);
 activate(selected.tab);await w.tick();expect(archives()).toHaveLength(1);expect(calls).toContainEqual(['tab.select',{id:'history-tab-1'}]);
 activate(later.tab);await w.tick();expect(archives()).toHaveLength(2);assertArchive(later);
 activate(absent.tab);await w.tick();expect(archives()).toHaveLength(3);assertArchive(absent);expect(w.errors).toEqual([]);
});
test('sidebar viewing a completed Feature is read-only until explicit Resume',async()=>{
 const f=restoredFeature('one','restart');Object.assign(f.record,{status:'completed'});const w=await featureWatcher();
 F.featureRequest(f.record.id,f.record.space);await w.tick();assertArchive(f);
 F.featureRequest(f.record.id,f.record.space,null,'resume');await w.tick();
 expect(launches()).toHaveLength(1);expect(launches()[0][1]).toContain(savedSession);
 expect(launches()[0][1]).toContain('CODEX_HOME=/account-two');expect(w.errors).toEqual([]);
});
test('selecting an open Chat with a retained shell leaves its pane for owner recovery',async()=>{
 const f=restoredFeature('recovering-chat','shell',true);
 Object.assign(f.owner,{keep:true});
 const w=await featureWatcher();expect(w.errors).toEqual([]);
 expect(archives()).toEqual([]);expect(launches()).toEqual([]);
 expect(ps.some(p=>p.pane===f.pane&&p.mod==='chat')).toBe(true);
});
test('Resume after a recent session returns to its bound shell bypasses startup grace',async()=>{
 const f=restoredFeature('recent-shell','shell');
 state.set('workspace.role.starts',{[`:${f.slot}`]:{token:'recent-start',address:f.terminal,at:Date.now()}});
 const w=await featureWatcher();
 F.featureRequest(f.record.id,f.record.space,null,'resume');await w.tick();
 expect(w.errors).toEqual([]);
 expect(launches()).toHaveLength(1);
 expect(launches()[0][1]).toContain(savedSession);
 expect(launches()[0][1]).toContain('CODEX_HOME=/account-two');
 expect(featureRows[0]).toMatchObject({terminal:'t1',session:savedSession});
});
test('a completed Feature with a running owner preserves its live view without launching',async()=>{
 const f=restoredFeature('live','healthy',true);Object.assign(f.record,{status:'completed'});
 const w=await featureWatcher();expect(w.errors).toEqual([]);expect(launches()).toEqual([]);expect(archives()).toEqual([]);
 expect(core.get(f.terminal).foreground.pid).toBe(91);assertRestored(f,f.terminal);
});
test('core lookup failure and missing account fail visible, with no launch; activation can retry',async()=>{
 const bad=restoredFeature('retry','restart',true);ss[0].tabs.push({id:'ordinary',active:false});
 getResults.set(bad.terminal,{code:1,stdout:'',stderr:'core unavailable'});
 const w=await featureWatcher();expect(archives()).toEqual([]);expect(w.errors).toHaveLength(1);
 await w.tick();await w.tick(2000);expect(w.errors).toHaveLength(1);
 getResults.delete(bad.terminal);unavailableHomes.add('/account-two');activate('ordinary');await w.tick();activate(bad.tab);await w.tick();
 expect(w.errors).toHaveLength(2);expect(archives()).toEqual([]);
 unavailableHomes.clear();activate('ordinary');await w.tick();activate(bad.tab);await w.tick();assertArchive(bad);
});
test('switching away or closing the old pane during history observation never opens replacement or starts',async()=>{
 const f=restoredFeature('closing','restart');ss[0].tabs.push({id:'ordinary',active:true});const w=await featureWatcher();
 historyHold=new Promise(resolve=>{releaseHistory=resolve;});activate(f.tab);w.poll();
 for(let i=0;i<100&&!calls.some(c=>c[0]==='feature-history');i++)await Bun.sleep(1);
 expect(calls.some(c=>c[0]==='feature-history')).toBe(true);
 activate('ordinary');ps=[];ss[0].tabs=ss[0].tabs.filter(t=>t.id!==f.tab);w.poll();
 releaseHistory();await w.settle();await w.tick();expect(archives()).toEqual([]);expect(launches()).toEqual([]);
});
test('Beside on a retained-shell Feature opens its exact recorded Chat, not another agent',async()=>{
 const f=restoredFeature('beside','shell');ss[0].tabs.push({id:'destination',active:true});ps.push({pane:'source-pane',tab:'destination',terminal:'ordinary'});
 state.set('workspace.features',featureRows);
 const choice=B.besideChoices('source-pane').find(r=>r.slot===f.slot);
 expect(choice?.detail).toBe('Recorded conversation · read-only');
 await B.openBeside('source-pane',choice);
 expect(calls.find(c=>c[0]==='pane.split')?.[1]).toMatchObject({pane:'source-pane',mod:'chat',props:{historical:true,savedHistory:{feature:f.record.id,session:f.record.session,home:f.record.home}}});
 expect(launches()).toEqual([]);expect(calls.some(c=>c[0]==='terminal.show')).toBe(false);
});
test('missing saved identity, unknown foreground, foreign owner or duplicate current owner never starts',async()=>{
 const f=restoredFeature('bad','shell');delete (f.record as any).session;
 await expect(F.openFeatureView(f.record)).rejects.toThrow(/recorded conversation/i);
 f.record.session=savedSession;f.owner.foreground=null;
 await expect(F.openFeatureView(f.record)).rejects.toThrow(/starting/i);
 f.owner.foreground={name:'codex',pid:91};f.owner.labels['herdr.coordinator.space']='other';
 await expect(F.openFeatureView(f.record)).rejects.toThrow(/ambiguous/i);
 f.owner.labels['herdr.coordinator.space']='space';core.set('duplicate',{...f.owner,address:'duplicate'});
 await expect(F.openFeatureView(f.record)).rejects.toThrow(/more than one/i);
 expect(archives()).toEqual([]);expect(launches()).toEqual([]);
});
test('initial selection waits for restored layout; runtime stopped Features archive only on new selection',async()=>{
 const saved=restoredFeature('delayed','restart',true),extra=restoredFeature('companion','restart');const layout=ps;ps=[];
 state.set('workspace.companions',{extra:{pane:extra.pane}});
 const w=await featureWatcher();expect(archives()).toEqual([]);
 ps=layout;await w.tick();assertArchive(saved);
 activate(extra.tab);await w.tick();expect(archives()).toHaveLength(1);
 const later=restoredFeature('new-after-watch','shell');await w.tick(2000);activate(later.tab);await w.tick();
 expect(archives()).toHaveLength(2);assertArchive(later);expect(launches()).toEqual([]);expect(w.errors).toEqual([]);
});

test('a restored slot with no session cannot silently start a different conversation',async()=>{
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',terminal:'old',settings:cfg.everywhere.coordinator};
 await expect(R.startRole({...spec(),role:'feature',template:'feature',slot:'feature-feature-one',featureRecord:record})).rejects.toThrow(/session/i);
 expect(launches()).toEqual([]);
});

test('a failed recovery cannot forget a previous launch and start a fresh Feature on retry',async()=>{
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',settings:cfg.everywhere.coordinator,started:false};
 const request={...spec(),role:'feature',template:'feature',slot:'feature-feature-one',featureRecord:record};
 state.set('workspace.role.starts',{':feature-feature-one':{token:'before-reboot',address:'gone',at:1}});
 for(let i=0;i<2;i++)await expect(R.startRole(request)).rejects.toThrow(/session/i);
 expect(launches()).toEqual([]);
});

test('a legacy Feature record missing all session associations is not mistaken for a newly created feature',async()=>{
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',context:'Old feature context',settings:cfg.everywhere.coordinator};
 await expect(F.openFeature(record)).rejects.toThrow(/saved session/i);
 expect(launches()).toEqual([]);
});

test('a disappeared Feature Chat is restored as Chat, not a shell or an unrelated pane',async()=>{
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',kind:'codex',session:'saved-session',home:'/account-two',argv:['env','CODEX_HOME=/account-two','codex'],terminal:'old',pane:'missing-chat',tab:'missing-tab'};
 const shell={address:'old',state:'live',argv:['bash'],foreground:{name:'bash',pid:90,argv:['bash']},labels:{'herdr.feature':record.id,'herdr.role':'feature','herdr.coordinator.space':'space','herdr.chat':'missing-chat'}};
 core.set('old',shell);ts=[shell];
 await F.openFeature(record);
 expect(launches()).toHaveLength(1);
 const view=calls.find(c=>c[0]==='tab.new')[1];expect(view).toMatchObject({mod:'chat',props:{terminal:'t1',feature:record.id,slot:'feature-feature-one'}});
 expect(core.get('t1').labels['herdr.chat']).toBe('role-pane');
 const update=calls.find(c=>c[0]==='workspace'&&c[1][1]==='feature-update');
 expect(JSON.parse(update[1][2])).toMatchObject({id:record.id,terminal:'t1',view:'chat',pane:'role-pane'});
});

test('an older restart that kept only the Feature slot is adopted after exact session and account verification',async()=>{
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',kind:'codex',session:'00000000-0000-0000-0000-000000000001',home:'/account-two',argv:['codex'],terminal:'older-address'};
 const active={address:'restored',state:'live',status:{app:'codex',state:'idle'},foreground:{name:'codex',pid:55,argv:['codex']},labels:{'herdr.chat.slot':'feature-feature-one','herdr.coordinator.space':'space','herdr.chat':'chat-pane'}};
 core.set('restored',active);ts=[active];ps=[{pane:'chat-pane',mod:'chat',tab:'old-tab'}];ss[0].tabs=[{id:'old-tab'}];
 await F.openFeature(record);
 expect(launches()).toEqual([]);expect(active.labels).toMatchObject({'herdr.role':'feature','herdr.feature':record.id});
 expect(calls).toContainEqual(['pane.focus',{pane:'chat-pane'}]);
});

test('a stale Chat adopts the exact recovered owner and follows its log, not the shell',async()=>{
 const record={id:'feature-one',space:'space',name:'One',session:'saved-session',home:'/account-two'};
 const labels={'herdr.feature':record.id,'herdr.role':'feature','herdr.coordinator.space':'space','herdr.chat.slot':'feature-feature-one'};
 ts=[{address:'old',state:'live',foreground:{name:'bash'},labels},{address:'restored',state:'live',foreground:{name:'codex'},labels}];
 state.set('coordinator.slots',{'feature-feature-one':{feature:record.id,space:'space',pane:'old-chat',tab:'old-tab'}});
 state.set('workspace.features',[record]);
 const work:Promise<any>[]=[],cx:any={notify(){},spawn:(fn:any)=>{const p=Promise.resolve(fn(cx));work.push(p);return p;}};
 const chat:any=Object.create(Chat.prototype);Object.assign(chat,{role:'feature',feature:record.id,featureRecord:record,slot:'feature-feature-one',addr:'old',phase:'unsupported',reset(){},flag:async()=>{},follow:async()=>{calls.push(['follow',chat.addr]);},watchAsks:async()=>{}});
 expect(chat.slotAgent()).toBe('restored');chat.rebindFeature({record,address:'restored',pane:'old-chat'},cx);await Promise.all(work);
 expect(chat.addr).toBe('restored');expect(chat.phase).toBe('finding');expect(calls).toContainEqual(['follow','restored']);
});

test('a stale linked Feature Chat cannot follow or focus a local twin of its bare slot',()=>{
 const record={id:'feature-one',space:'space',name:'Local twin'};
 ts=[{address:'local-owner',state:'live',foreground:{name:'codex'},labels:{'herdr.feature':record.id,
  'herdr.role':'feature','herdr.coordinator.space':'space','herdr.chat.slot':'feature-feature-one'}}];
 state.set('coordinator.slots',{'feature-feature-one':{feature:record.id,space:'space',pane:'old-chat',tab:'old-tab'}});
 state.set('workspace.features',[record]);
 const chat:any=Object.create(Chat.prototype);Object.assign(chat,{role:'feature',feature:record.id,slot:'feature-feature-one',
  addr:'peer/t1',machine:'peer',lastPane:'peer/pane',phase:'unsupported'});
 expect(chat.currentFeature()).toBeNull();expect(chat.slotAgent()).toBeNull();
 expect(chat.slotRec()).toBeNull();expect(chat.slotPane()).toBeNull();
 chat.rebindFeature({record,address:'local-owner',pane:'old-chat'},{spawn(){throw Error('No rebind');}});
 expect(chat.addr).toBe('peer/t1');
});

function switchOwner(record:any,owner:any,pane:string){
 switchFixture=true;Object.assign(owner,{created_ms:101,pid:51,keep:true});featureRows=[record];
 focus={space:'space',tab:'actual-tab',pane};
 let tick:any,work:Promise<any>[]=[];
 const cx:any={notify(){},timer:{every(_ms:number,f:any){tick=()=>f(cx);}},sleep:async()=>{},spawn:(fn:any)=>{const job=Promise.resolve(fn(cx));work.push(job);return job;}};
 S.watchNativeSwitches(cx,(e:any)=>{throw e;},{workspaceCall,tabGeometry:async()=>soleGeometry(ps.filter(p=>p.tab===focus.tab).map(p=>p.pane))});
 return {cx,drain:async()=>{tick();await Promise.all(work.splice(0));}};
}

test('switching a running Feature with a stale saved pane keeps the same owner and saves both views',async()=>{
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',kind:'codex',session:'saved-session',home:'/account-two',terminal:'owner'};
 const owner={address:'owner',state:'live',status:{app:'codex',state:'done'},foreground:{name:'codex',pid:52},labels:{'herdr.role':'feature','herdr.feature':record.id,'herdr.coordinator.space':'space','herdr.chat.slot':'feature-feature-one'}};
 const worker={address:'worker',state:'live',labels:{'herdr.role':'worker','herdr.feature':record.id,'herdr.task':'TASK-1','herdr.task.space':'space'}};
 core.set('owner',owner);core.set('worker',worker);ts=[owner,worker];
 const terminal={pane:'actual-pane',tab:'actual-tab',terminal:'owner',app:'codex'};
 ss[0].tabs=[{id:'actual-tab',name:'One',named:true}];ps=[terminal];
 state.set('workspace.features',[record]);state.set('coordinator.slots',{'feature-feature-one':{feature:record.id,space:'space',pane:'stale-pane',tab:'stale-tab'}});
 const header:any=Object.create(Pane.prototype),{cx,drain}=switchOwner(record,owner,'actual-pane');
 header.toChat(terminal,cx);await drain();
 const split=calls.find(c=>c[0]==='pane.split')?.[1];expect(split).toMatchObject({pane:'actual-pane',mod:'chat'});
 expect(split.props).toMatchObject({terminal:'owner',feature:record.id,featureRecord:{session:record.session,home:record.home}});
 expect(core.get('owner').labels['herdr.chat']).toBe('extra-pane');expect(core.get('worker').labels['herdr.chat']).toBeUndefined();
 expect(state.get('coordinator.slots')['feature-feature-one']).toMatchObject({tab:'actual-tab',pane:'extra-pane'});
 expect(calls.filter(c=>c[0]==='workspace'&&c[1][1]==='feature-update').map(c=>JSON.parse(c[1][2]))).toEqual([{id:record.id,space:record.space,pane:'extra-pane',tab:'actual-tab',view:'chat'}]);
 expect(calls).toContainEqual(['terminal.park',{terminal:'owner'}]);
 ps=[{pane:'extra-pane',tab:'actual-tab',mod:'chat'}];header.toTerminal('extra-pane',cx);await drain();
 expect(calls).toContainEqual(['terminal.keep',{terminal:'owner',place:'right'}]);
 expect(core.get('owner').labels['herdr.chat']).toBe('');expect(launches()).toEqual([]);
 expect(state.get('coordinator.slots')['feature-feature-one']).toMatchObject({tab:'actual-tab',pane:'role-pane'});
 expect(calls.filter(c=>c[0]==='workspace'&&c[1][1]==='feature-update').map(c=>JSON.parse(c[1][2])).at(-1)).toEqual({id:record.id,space:record.space,pane:'role-pane',tab:'actual-tab',view:'terminal'});
});

// SHEP-42: the actual YUR-011 hc get succeeded with state=live, status.app=codex,
// status.state=done and foreground.name=codex. Its original launch prompt contained
// "no terminal" in both argv and foreground.argv. Use stand-in IDs/account paths,
// but keep the response shape and matching words that caused the false stop.
function featureLocator() {
 const record={id:'feature-one',space:'space',folder:'/project',name:'One',kind:'codex',session:savedSession,home:'/account-two',terminal:'owner'};
 const argv=['codex','--no-daemon','Original context: no terminal has opened yet.'];
 const owner:any={address:'owner',state:'live',keep:false,status:{app:'codex',state:'done'},argv,
  foreground:{name:'codex',pid:52,argv,cwd:'/project'},
  labels:{'herdr.role':'feature','herdr.feature':record.id,'herdr.coordinator.space':record.space,'herdr.chat.slot':'feature-feature-one','herdr.chat.origin':'slot:feature-feature-one','herdr.chat':'extra-pane'}};
 core.set(owner.address,owner);ts=[owner];ss[0].tabs=[{id:'actual-tab',name:'One'}];ps=[{pane:'extra-pane',tab:'actual-tab',mod:'chat'}];
 state.set('workspace.features',[record]);
 state.set('coordinator.slots',{'feature-feature-one':{feature:record.id,space:record.space,pane:'extra-pane',tab:'actual-tab'}});
 const work:Promise<any>[]=[],cx:any={notify(){},spawn:(fn:any)=>{const job=Promise.resolve(fn(cx));work.push(job);return job;}};
 const chat:any=Object.create(Chat.prototype);
 Object.assign(chat,{role:'feature',feature:record.id,featureRecord:record,slot:'feature-feature-one',addr:owner.address,
  originKey:'slot:feature-feature-one',phase:'finding',path:null,lostTried:new Set(),myPane:()=> 'extra-pane',
  reset(){},flag:async()=>{},loadFirst(){},loadTasks:async()=>{},loadReach:async()=>{},loadSpaceTasks:async()=>{},
  lostSession:async()=>{throw new Error('The Feature must not start a replacement session.');}});
 const locate=async()=>{await chat.locate(cx);await Promise.all(work.splice(0));};
 const noReplacement=()=>expect(calls.filter(c=>c[0]==='hc'&&['run','send','keys','kill','rm'].includes(c[1][0]))).toEqual([]);
 return {record,owner,chat,locate,noReplacement};
}

test('SHEP-42: switched YUR-011 follows the live process even when successful argv says no terminal',async()=>{
 const {record,owner,chat,locate,noReplacement}=featureLocator();
 // Follow the same terminal selected by the ordinary native Chat switch, not a saved pane.
 delete owner.labels['herdr.chat'];owner.keep=true;
 const terminal={pane:'actual-pane',tab:'actual-tab',terminal:owner.address,app:'codex'};
 ps=[terminal];state.set('coordinator.slots',{'feature-feature-one':{feature:record.id,space:record.space,pane:'stale-pane',tab:'stale-tab'}});
 const header:any=Object.create(Pane.prototype),{cx,drain}=switchOwner(record,owner,'actual-pane');
 header.toChat(terminal,cx);await drain();
 const split=calls.find(c=>c[0]==='pane.split')[1].props;
 expect(split).toMatchObject({terminal:owner.address,feature:record.id,featureRecord:{session:record.session,home:record.home}});
 ps=[{pane:'extra-pane',tab:'actual-tab',mod:'chat'}];owner.keep=false;
 await locate();
 expect(chat.phase).toBe('finding');expect(chat.path).toBe(savedLog);
 expect(chat.addr).toBe(split.terminal);expect(chat.kind).toBe('codex');
 expect(lookups).toContainEqual(['chat','codex','52','receipt']);
 expect(lookups).toContainEqual(['defaults','codex','52']);
 expect(calls).toContainEqual(['hc',['keep',owner.address]]);
 await locate(); // the process account has now resolved; capture the same session.
 const updates=calls.filter(c=>c[0]==='workspace'&&c[1][1]==='feature-update').map(c=>JSON.parse(c[1][2]));
 expect(updates.at(-1)).toMatchObject({id:record.id,terminal:owner.address,session:record.session,home:record.home,kind:'codex'});
 expect(updates.at(-1).argv).toContain('CODEX_HOME=/account-two');
 expect(chat.resumeMissing).toBeUndefined();noReplacement();
});

test('SHEP-42: a live lookup recovers a previously false stopped Chat',async()=>{
 const {chat,locate,noReplacement}=featureLocator();
 chat.phase='unsupported';await locate();
 expect(chat.phase).toBe('finding');expect(chat.path).toBe(savedLog);noReplacement();
});

test('SHEP-42: a kept shell, exited terminal and missing terminal are still stopped',async()=>{
 const {owner,chat,locate,noReplacement}=featureLocator();
 owner.foreground={name:'bash',pid:52,argv:['bash'],cwd:'/project'};
 // Even stale Codex status and launch arguments cannot make Bash an Assistant.
 await locate();expect(chat.phase).toBe('unsupported');expect(chat.path).toBeNull();
 chat.phase='finding';owner.state='finished';owner.foreground={name:'codex',pid:52,argv:owner.argv,cwd:'/project'};
 await locate();expect(chat.phase).toBe('unsupported');
 chat.phase='finding';
 getResults.set(owner.address,{code:3,stdout:'',stderr:JSON.stringify({error:{kind:'not_found',message:'no terminal "owner"'}})});
 await locate();expect(chat.phase).toBe('unsupported');
 chat.phase='finding';
 getResults.set(owner.address,{code:1,stdout:JSON.stringify({error:{kind:'not_found',message:'no terminal "owner"'}}),stderr:''});
 await locate();expect(chat.phase).toBe('unsupported');
 expect(lookups).toEqual([]);noReplacement();
});

test('SHEP-42: a missing saved Feature session is not replaced',async()=>{
 const {record,owner,chat,locate,noReplacement}=featureLocator();
 owner.argv=['env','CODEX_HOME=/account-two','codex','resume',record.session];
 owner.foreground={name:'bash',pid:52,argv:['bash'],cwd:'/project'};
 screen='No conversation found with id '+record.session;
 await locate();expect(chat.phase).toBe('unsupported');expect(chat.resumeMissing).toBe(true);
 expect(lookups).toEqual([]);noReplacement();
});

test('SHEP-42: a stale address follows only the running owner of this Feature and space',async()=>{
 const {owner,chat,locate,noReplacement}=featureLocator();
 const restored={...owner,address:'restored'},wrong={...owner,address:'wrong',labels:{...owner.labels,'herdr.coordinator.space':'other-space'}};
 const worker={...owner,address:'worker',labels:{...owner.labels,'herdr.task':'TASK-1'}};
 getResults.set(owner.address,{code:3,stdout:'',stderr:JSON.stringify({error:{kind:'not_found',message:'no terminal "owner"'}})});
 ts=[wrong,worker];await locate();expect(chat.phase).toBe('unsupported');expect(chat.addr).toBe(owner.address);
 ts.push(restored);core.set(restored.address,restored);await locate();
 expect(chat.addr).toBe(restored.address);expect(chat.phase).toBe('finding');
 await locate();expect(chat.path).toBe(savedLog);noReplacement();
});

test('SHEP-42: unreachable or malformed lookups do not mark the Feature stopped',async()=>{
 const {owner,chat,locate,noReplacement}=featureLocator();
 chat.phase='ready';chat.path=savedLog;
 for(const result of [{code:1,stdout:'',stderr:'connection timed out'},{code:0,stdout:'',stderr:''},
  {code:1,stdout:JSON.stringify(owner),stderr:'connection interrupted'},
  {code:1,stdout:'',stderr:'Host not found'},
  {code:1,stdout:JSON.stringify({error:{kind:'not_found',message:'No machine available'}}),stderr:''},
  {code:0,stdout:JSON.stringify({...owner,state:'unknown'}),stderr:''},
  {code:0,stdout:JSON.stringify({...owner,foreground:null}),stderr:''}]){
  getResults.set(owner.address,result);await locate();
  expect(chat.phase).toBe('ready');expect(chat.path).toBe(savedLog);
 }
 expect(lookups).toEqual([]);noReplacement();
});

test('simultaneous hidden openings in different spaces restore the original focus',async()=>{
 const other={id:'other-space',folder:'/other',tabs:[]};ss.push(other);
 await Promise.all([C.openCoordinator(ss[0],false),C.openCoordinator(other,false)]);
 expect(launches()).toHaveLength(2);expect(focus).toEqual({space:'original-space',pane:'original-pane'});
});

test('an uncertain owner launch retains its claim and never replays its first message',async()=>{
 runTimeout=true;await expect(R.startRole(spec())).rejects.toThrow('uncertain');
 expect(launches()).toHaveLength(1);expect(admissionActive).toBe(true);expect(state.get('workspace.role.first')).toBeUndefined();
});

test('lazy Chat can win the shared start while the native owner waits on the same slot',async()=>{
 ps=[{pane:'legacy-pane',tab:'legacy-tab',mod:'chat'}];state.set('coordinator.slots',{slot:{space:'space',tab:'legacy-tab',pane:'legacy-pane',folder:'/project'}});
 holdRun=new Promise(resolve=>{runRelease=resolve;});
 const work:Promise<any>[]=[],cx:any={notify(){},spawn:(fn:any)=>{const p=Promise.resolve(fn(cx));work.push(p);return p;}};
 const chat:any=Object.create(Chat.prototype);Object.assign(chat,{slot:'slot',role:'coordinator',phase:'fresh',pending:[],queue:[],featureRecord:null,choice:{sel:cfg.everywhere.coordinator},
  flag:async()=>{},follow:async()=>{},watchAsks:async()=>{},reset(){}});
 props={space:'space',folder:'/project'};chat.startAgent(null,cx);while(!launches().length)await Bun.sleep(1);
 const native=R.startRole(spec());runRelease();expect(await native).toBe('t1');await Promise.all(work);expect(launches()).toHaveLength(1);
});

test('a configured unavailable account is refused without any fallback launch',async()=>{
 await expect(R.startRole({...spec(),settings:{agent:'codex',profile:'missing'}})).rejects.toThrow();expect(launches()).toHaveLength(0);
});

test('focusing the current task in Terminal preserves its selection and pending approvals',async()=>{
 taskWorkers(); await openTaskThread('worker-one','T-1',null); calls=[];
 tree.active='tasks-thread-term';state.set('approval',{id:'pending',terminal:'worker-one'});
 await openTaskThread('worker-one','T-1',null);expect(calls.some(c=>c[1]?.stack==='tasks-thread-body')).toBe(false);
 expect(state.get('approval')).toEqual({id:'pending',terminal:'worker-one'});
});

test('registered + resolves exact account and rejects removed, forged, or relocated choices',async()=>{
 const menu=await loadPlusMenu();
 const account=menu.agents.find((a:any)=>a.key==='profile:account-two');
 await menu.startAgent(account,ss[0]);
 const start=calls.find(c=>c[0]==='tab.new');
 expect(start?.[1].argv).toContain('CODEX_HOME=/account-two');
 expect(start?.[1].argv).toContain('SHEPHERDR_AGENT_PROFILE=account-two');
 const custom=menu.agents.find((a:any)=>a.key==='profile:private-registered');
 plusProfiles=[];calls=[];await menu.startAgent(custom,ss[0]);await menu.startAgent({name:'Unknown',run:['not-registered']},ss[0]);
 ss[0].folder='/different';await menu.startAgent(account,ss[0]);
 expect(calls.some(c=>c[0]==='tab.new')).toBe(false);
});
