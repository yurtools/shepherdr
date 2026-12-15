import {fixtureCatalog,fixtureResolve} from "../fixtures/agent-catalog";
import { beforeEach, expect, mock, test } from 'bun:test';
import { fakeHerdr } from '../../service/fake-herdr';
import { fakeGpuiKit, fakeGpuiBase, built, byId, handler } from '../../service/fake-gpui';

// Stand-in machine identities and account directories, with the same shape as
// the Manager receipt: a valid remote Codex but a local-only named account.
const manager = {id:'remote-a/space', machine:'remote-a', folder:'/manager', tabs:[]};
const other = {id:'remote-b/space', machine:'remote-b', folder:'/other', tabs:[]};
const local = {id:'space', machine:null, folder:'/local', tabs:[]};
const row = (key:string, installed=true) => ({key, name:key, run:[key], installed});
const primary = {agent:'codex',model:'remote-model',effort:'high',perm:'auto',fast:false,profile:null};
const missing = {...primary,model:'remote-override',profile:'local-account'};
const account = (id:string,home:string) => ({id,agent:'codex',name:id,home});
const okay = (value:any='') => ({code:0,stdout:typeof value==='string'?value:JSON.stringify(value),stderr:''});
let cfg:any, p:any, links:any[], catalogs:Map<any,any[]>, profiles:Map<any,any[]>, calls:any[], overlays:any[], state:Map<string,any>;
let hold:Map<any,Promise<any>>, failures:Set<any>, written:any[], runs:any[],firstSent:boolean;
mock.module('gpui-kit',()=>fakeGpuiKit());
mock.module('gpui-base',()=>fakeGpuiBase());
mock.module('herdr',()=>fakeHerdr({
 appHome:()=>'/fixture',home:()=>'/fixture-home',props:()=>p,spaces:()=>[local,manager,other],machines:()=>links,
 panes:()=>[],terminals:()=>[],shared:(k:string)=>state.get(k),setShared:(k:string,v:any)=>state.set(k,v),
 theme:()=>new Proxy({},{get:()=> '#404040'}),openOverlay:(v:any)=>overlays.push(v),settings:()=>({zoom:1}),window:()=>({platform:'linux'}),
 readTextFile:async (path:string)=>path.endsWith('settings.json')||path.endsWith('shepherdr.json')?JSON.stringify(cfg):'{}',
 knownAgents:async (opts:any)=>{const m=opts?.on??null;if(failures.has(m))throw Error('disconnected');return catalogs.get(m)??[];},
 exec:async (bin:string,args:string[],opts:any)=>{
  const m=opts?.on??null;
  if(bin==='herdr-task'&&args[0]==='backup-status'){calls.push(['backup-status',m,args[2]]);return okay({used:state.get('fixture.backup-used')??null});}
  if(bin==='herdr-task'&&args[0]==='agent-catalog'){
   if(args[1]==='terminal-list')return okay({version:1,agents:[]});
   if(args[1]==='profile-discover'){calls.push(['discovery',m]);await hold.get(m);
    return okay({version:1,suggestions:[{key:'kimi',name:'Kimi',adapter:'terminal',executable:'/fixture/bin/kimi',home:null,args:[]}]});
   }
   calls.push([args[1]==='list'?'catalog':args[1]==='profile-list'?'profile-list':'resolve',m]);await hold.get(m);
   if(failures.has(m))return {code:1,stdout:'{"error":"Could not check agents on this machine"}',stderr:''};
   const catalog=fixtureCatalog(catalogs.get(m)??[],profiles.get(m)??[]);
   if(args[1]==='list')return okay(catalog);
   if(args[1].startsWith('profile-')){
    const flat={version:3,profiles:catalog.profiles.map(p=>({...p,adapter:p.agent==='codex'?'codex-native':'claude-native',executable:catalog.installations.find(i=>i.id===p.installation)?.executable??p.agent,args:[],builtin:p.id.startsWith('builtin-'),profile:p.id}))};
    if(args[1]!=='profile-list')calls.push(['mutation',m,args[1],JSON.parse(args[2])]);
    return okay(flat);
   }
   if(args[1]!=='resolve'){calls.push(['mutation',m,args[1],JSON.parse(args[2])]);return okay(catalog);}
   const result=fixtureResolve(catalog,JSON.parse(args[2]));
   return result?okay(result):{code:1,stdout:'{"error":"Assigned agent/account unavailable"}',stderr:''};
  }

  if(bin==='sh'&&args[2]==='managed-admission'){
   const req=JSON.parse(args[3]),owner=m?'core-'+m:'fixture-local';
   calls.push(['admission',m,req.op]);
   if(req.op==='claim')return okay({version:1,admissionMode:"scoped",owner,epoch:0,token:'fixture'});
   if(req.op==='dispatch'){runs.push(req.argv);return okay({version:1,admissionMode:"scoped",owner,epoch:0,result:okay({address:'t1',first_message:{sent:firstSent}})});}
   return okay({version:1,admissionMode:"scoped",owner,epoch:0});
  }
  if(bin==='sh'&&args[1].includes('agent-profiles.json')){calls.push(['profiles',m]);return okay({profiles:profiles.get(m)??[]});}
  if(bin==='sh'&&args[2]==='defaults'){
   calls.push(['defaults',m,args[3],args[4]]);
   const model=m?'remote-model':'local-model';
   const models=[model,...(m?['remote-override']:[])].map(slug=>({slug,display_name:slug,supported_reasoning_levels:[{effort:'high'}]}));
   return okay('model\t'+model+'\nhome\t/fixture\nmodel_reasoning_effort\thigh\nmodels\t'+JSON.stringify({models})+'\n');
  }
  if(bin==='sh'&&args[1].includes('cat "$dir/$1.md"'))return okay('---\ncommand: claude\n---\nAssistant instructions.');
  if(bin==='sh'&&args[1].includes('printf "%s" "$2"')){written.push([m,args[4]]);return okay();}
  if(bin==='python3'&&args[0].endsWith('/approval-policy.py')&&args[1]==='launch')return okay({argv:JSON.parse(args[args.indexOf('--argv')+1])});
  if(bin==='sh'&&args[2]==='approval-launch'){
   calls.push(['approval',m,args.slice(3)]);
   return okay({argv:JSON.parse(args[args.indexOf('--argv')+1])});
  }
  if(bin==='hc'&&args[0]==='ls')return okay({terminals:[]});
  if(bin==='git')return okay('/manager');
  if(bin==='herdr-app'){
   calls.push(['app',args]);
   return okay(args[1]==='terminal.keep'?{tab:'remote-a/tab',pane:'remote-a/pane'}:{});
  }
  return okay();
 },
 hc:async (args:string[])=>{
  if(args[0]==='machine')return okay({machines:links.filter(x=>x.name).map(x=>({name:x.name,id:`core-${x.name}`,state:x.layout==='ready'?'connected':'offline'}))});
  if(args[0]==='run'){runs.push(args);return okay({address:'t1',first_message:{sent:firstSent}});}
  if(args[0]==='get'&&runs.length){const call=runs.at(-1);const labels=Object.fromEntries(call.flatMap((a:string,i:number)=>a==='--label'?[call[i+1].split('=')]:[]));const cwd=call[call.indexOf('--cwd')+1];return okay({address:args[1],state:'live',pid:101,created_ms:1,cwd,foreground:{name:'codex',pid:102,cwd},status:{app:'codex',state:'idle'},labels});}
  return okay({terminals:[]});
 }
}));
const {default:Settings}=await import('../../mods/shepherdr-settings/main.js');
const S=await import('../../mods/shepherdr-settings/settings.js');
const R=await import('../../mods/tabs-tasks/role-launch.js');
const C=await import('../../mods/tabs-tasks/coordinator.js');
const {default:ModelMenu}=await import('../../mods/chat-models/main.js');
function context(){
 const work:Promise<any>[]=[], ticks:any[]=[], after:any[]=[];
 const cx:any={notify(){},stop_propagation(){},focus_handle:()=>({focus(){}}),spawn:(fn:any)=>{const job=Promise.resolve(fn(cx));work.push(job);return job;},timer:{every:(_n:any,fn:any)=>ticks.push(fn),after:(_n:any,fn:any)=>after.push(fn)}};
 const settle=async()=>{while(work.length)await Promise.all(work.splice(0));};
 return {cx,settle,ticks,after};
}
function begin(scope:string|null=manager.id){
 p={space:scope};
 const f=context(), view:any=Object.create(Settings.prototype);
 Object.assign(view,{load:async()=>{view.cfg=structuredClone(cfg);},resetNotes(){},flushNotes:async()=>{},folderOf:async()=>{},pushRemotes:async()=>{},apply:async (edit:any)=>{edit(cfg);view.cfg=structuredClone(cfg);return true;}});
 view.init({},f.cx);
 return {...f,view};
}
beforeEach(()=>{
 cfg={everywhere:{coordinator:primary},spaces:{[manager.id]:{coordinator:missing}}};
 p={};links=[{name:null,layout:'ready'},{name:'remote-a',layout:'ready'},{name:'remote-b',layout:'ready'}];
 catalogs=new Map([[null,[row('claude'),row('codex'),row('local-tool')]],[manager.machine,[row('claude',false),row('codex')]],[other.machine,[row('claude'),row('codex',false)]]]);
 profiles=new Map([[null,[account('local-account','/local-account')]],[manager.machine,[]],[other.machine,[]]]);
 calls=[];overlays=[];state=new Map();hold=new Map();failures=new Set();written=[];runs=[];firstSent=true;built.length=0;
});
test('linked Manager settings show remote Codex, not local Claude or the local-only account',async()=>{
 const {view,settle}=begin();await settle();
 expect(calls.filter(c=>c[0]==='catalog')).toEqual([['catalog','remote-a']]);
 expect(Object.keys(view.data.menus)).toEqual(['codex']);
 expect(view.data.profiles.filter((p:any)=>p.available).map((p:any)=>p.id)).toEqual(["builtin-codex-default"]);
 expect(view.roles.coordinator.sel).toEqual(missing); // never silently change a saved account
});
test('switching from local to linked space reloads its own catalog instead of reusing local choices',async()=>{
 const {view,settle,cx}=begin(local.id);await settle();
 expect(Object.keys(view.data.menus)).toEqual(['claude','codex']);
 view.pickScope(manager.id,cx);await settle();
 expect(Object.keys(view.data.menus)).toEqual(['codex']);
 expect(view.data.profiles.filter((p:any)=>p.available).map((p:any)=>p.id)).toEqual(["builtin-codex-default"]);
});
const t:any=new Proxy({},{get:()=> '#404040'});
function texts(e:any):string[]{return typeof e==='string'?[e]:e?.kids?.flatMap(texts)??[];}
const request=(settings:any,space=manager)=>({slot:'assistant-'+space.machine,space,folder:space.folder,role:'coordinator',template:'assistant',settings});

test('an open space can find and assign a profile saved after the first page of choices',async()=>{
 const roleProfile=(name:string)=>({name,roles:{coordinator:null,feature:null,worker:null,reviewer:null},approvals:{}});
 cfg.roleProfiles=Object.fromEntries(Array.from({length:10},(_,i)=>[`existing-${i}`,roleProfile(`Existing ${i}`)]));
 cfg.everywhere.roleProfile='existing-0';
 const {view,settle,cx,ticks}=begin(local.id);await settle();
 const draw=()=>{built.length=0;return view.profileSelector(t);};
 draw();handler(byId('role-profile-selector')!,'on_click')!({},cx);
 expect(texts(draw())).toContain('10 profiles');
 cfg.roleProfiles.new=roleProfile('New account setup');
 state.set('settings.role-profiles.changed','new profile');
 ticks.forEach(tick=>tick(cx));await settle();
 expect(texts(draw())).toContain('11 profiles');
 view.profileFind={value:()=> '  NEW account  '};
 const matching=texts(draw());
 expect(matching).toContain('1 of 11');
 expect(matching).toContain('New account setup');
 expect(matching).not.toContain('Existing 9');
 handler(byId('role-profile-use-new')!,'on_click')!({},cx);await settle();
 expect(cfg.spaces[local.id].roleProfile).toBe('new');
 expect(cfg.everywhere.roleProfile).toBe('existing-0');
 expect(calls.filter(c=>c[0]==='catalog')).toEqual([['catalog',null]]);
});

test('Backup starts off, selects a saved Worker profile and can be rearmed after use', async()=>{
 cfg.roleProfiles={recovery:{name:'Recovery',roles:{coordinator:null,feature:null,worker:missing,reviewer:null},approvals:{}}};
 const {view,settle,cx,ticks}=begin(local.id);await settle();
 const draw=()=>{built.length=0;return texts(view.backupRow(t));};
 expect(draw()).toContain('Off ⌄');
 handler(byId('backup-picker')!,'on_click')!({},cx);
 expect(draw()).toContain('Recovery');
 expect(draw().join(' ')).not.toContain('Automatic');
 handler(byId('backup-profile-recovery')!,'on_click')!({},cx);await settle();
 const first=cfg.spaces[local.id].backup.arm;
 expect(cfg.spaces[local.id].backup.roleProfile).toBe('recovery');
 expect(typeof first).toBe('string');
 state.set('fixture.backup-used',first);
 view.refreshBackupStatus(cx);await settle();
 expect(calls).toContainEqual(['backup-status',null,local.id]);
 expect(view.backupStatus).toEqual({scope:local.id,used:first});
 expect(draw()).toContain('Off ⌄');
 expect(draw()).toContain('Backup was used. Choose a profile to enable it again.');
 handler(byId('backup-picker')!,'on_click')!({},cx);draw();
 handler(byId('backup-profile-recovery')!,'on_click')!({},cx);await settle();
 expect(cfg.spaces[local.id].backup.arm).not.toBe(first);
 expect(draw()).toContain('Recovery ⌄');
});

test('missing account is visible, cancellation makes no write, explicit primary selection repairs only this role',async()=>{
 const {view,settle,cx,after}=begin();await settle();
 const c=view.roles.coordinator;
 expect(texts(S.modelButton(t,c,{},cx))).toContain('Assigned account unavailable');
 const profile=byId('profile-'+c.key)!;
 handler(profile,'on_click')!({},cx);
 expect(overlays.at(-1).props.options).toEqual([{id:'builtin-codex-default',label:'Codex · codex default'}]);
 // Merely opening and dismissing the popup is not a new assignment.
 view.saveRoles(cx);await settle();expect(cfg.spaces[manager.id].coordinator).toEqual(missing);
 state.set('newspace.pick',{key:c.key,field:'profile',value:'local-account',at:1});
 S.modelButton(t,c,{},cx);after.splice(0).forEach(f=>f(cx));view.saveRoles(cx);await settle();
 expect(cfg.spaces[manager.id].coordinator).toEqual(missing); // stale/unknown ID is never primary
 state.set('newspace.pick',{key:c.key,field:'profile',value:'builtin-codex-default',at:2});
 S.modelButton(t,c,{},cx);after.splice(0).forEach(f=>f(cx));view.saveRoles(cx);await settle();
 const selected=cfg.spaces[manager.id]?.coordinator??cfg.everywhere.coordinator;
 expect(selected).toEqual({...missing,profile:'builtin-codex-default',installation:null});
 expect(cfg.everywhere.coordinator).toEqual(primary);
 expect(await C.openCoordinator(manager,true)).toBe('remote-a/tab');
 expect(runs).toHaveLength(1);
 expect(runs[0]).not.toContain('--on');expect(calls).toContainEqual(['admission','remote-a','dispatch']);expect(runs[0].slice(runs[0].indexOf('--cwd'),runs[0].indexOf('--cwd')+2)).toEqual(['--cwd','/manager']);
 expect(runs[0]).toContain('herdr.coordinator.space=space');
 expect(written).toHaveLength(1);expect(written[0][0]).toBe('remote-a');
 expect(written[0][1]).toContain('codex --no-daemon -m remote-override');
 expect(written[0][1]).not.toContain('CODEX_HOME=/local-account');
 expect(calls.find(c=>c[0]==='approval')?.[1]).toBe('remote-a');
 expect(calls.find(c=>c[0]==='approval')?.[2]).toContain('/manager');
 expect(calls.find(c=>c[0]==='app'&&c[1][1]==='terminal.keep')?.[1]).toContain('remote-a/t1');
});

test('unavailable explicit named account is refused before writing a template or starting anything',async()=>{
 await expect(R.startRole(request(missing))).rejects.toThrow('Assigned agent/account unavailable');
 expect(written).toEqual([]);expect(runs).toEqual([]);
 expect(calls.filter(c=>c[0]==='resolve')).toEqual([['resolve','remote-a']]);
});

test('a matching named account resolves its home only on the target machine',async()=>{
 profiles.set('remote-a',[account('local-account','/different-remote-home')]);
 const {view,settle}=begin();await settle();
 expect(view.data.profiles.filter((x:any)=>x.id==='local-account').map((x:any)=>x.home)).toEqual(['/different-remote-home']);
 expect(S.choiceIssue(view.data,view.roles.coordinator.sel)).toBeNull();
 expect(await R.startRole(request(missing))).toBe('remote-a/t1');
 expect(written[0][1]).toContain('CODEX_HOME=/different-remote-home');
 expect(written[0][1]).not.toContain('CODEX_HOME=/local-account');
 expect(written[0][1]).toContain('model_reasoning_effort="high"');
});

test('a saved unavailable CLI remains visible, but the model menu opens on the sole available CLI',async()=>{
 cfg.spaces[manager.id].coordinator={agent:'claude',model:'opus',effort:'high',perm:'auto'};
 const {view,settle,cx}=begin();await settle();
 const c=view.roles.coordinator;
 expect(texts(S.modelButton(t,c,{},cx))).toContain('Claude Code unavailable');
 handler(byId('ns-model-'+c.key)!,'on_click')!({},cx);
 p=overlays.at(-1).props;
 expect(Object.keys(p.menus)).toEqual(['codex']);
 const menu:any=Object.create(ModelMenu.prototype);menu.init({},cx);
 expect(menu.tab).toBe('codex');expect(menu.models().length).toBeGreaterThan(0);
 expect(menu.sel.agent).toBe('claude'); // a popup open is not consent to change agents
 await expect(R.startRole(request(c.sel))).rejects.toThrow('assigned agent is not installed');
 expect(runs).toEqual([]);
});

test('unsupported-only and empty catalogs show absence, never invented Claude or primary account',async()=>{
 for(const known of [[row('other-agent')],[]]){
  catalogs.set('remote-a',known);calls=[];
  const {view,settle,cx}=begin();await settle();
  expect(view.data.menus).toEqual({});expect(view.data.defaults).toBeNull();
  expect(view.roleChoicesStatus()).toBe('No supported agents installed');
  const c=view.roles.coordinator;
  expect(texts(S.modelButton(t,c,{},cx))).toContain('No supported agents installed');
  expect(handler(byId('ns-model-'+c.key)!,'on_click')).toBeUndefined();
  expect(calls.filter(c=>['profiles','defaults'].includes(c[0]))).toEqual([]);
 }
 await expect(R.startRole(request(primary))).rejects.toThrow('assigned agent is not installed');
 expect(written).toEqual([]);expect(runs).toEqual([]);
});

test('offline, failed catalog and reconnect stay distinct; reconnect looks up the same machine',async()=>{
 links[1].layout='unavailable';
 const {view,settle,cx,ticks}=begin();await settle();
 expect(view.roleChoicesStatus()).toBe('Machine offline');expect(calls.filter(c=>c[0]==='catalog')).toEqual([]);
 links[1].layout='ready'; failures.add('remote-a');ticks.at(-1)(cx);await settle();
 expect(view.roleChoicesStatus()).toBe('Could not check agents on this machine');expect(view.data).toBeNull();
 failures.clear();view.refreshRoleChoices(cx,true);await settle();
 expect(view.roleChoicesStatus()).toBeNull();
 expect(Object.keys(view.data.menus)).toEqual(['codex']);
 expect(calls.filter(c=>c[0]==='catalog')).toEqual([['catalog','remote-a'],['catalog','remote-a']]);
 links[1].layout='unavailable';ticks.at(-1)(cx);await settle();
 expect(view.roles).toEqual({});expect(view.data).toBeNull();expect(view.roleChoicesStatus()).toBe('Machine offline');
 expect(cfg.spaces[manager.id].coordinator).toEqual(missing);
});

test('explicit unsupported, missing and failed agent checks cannot write or launch a role',async()=>{
 catalogs.set('remote-a',[row('other-agent'),row('codex')]);
 await expect(R.startRole(request({agent:'other-agent',model:'x'}))).rejects.toThrow('not supported for this role');
 await expect(R.startRole(request({agent:'claude'}))).rejects.toThrow('assigned agent is not installed');
 failures.add('remote-a');
 await expect(R.startRole(request(primary))).rejects.toThrow('Could not check agents on this machine');
 expect(written).toEqual([]);expect(runs).toEqual([]);
});

test('machine preference is inherited without substituting another machine or a local role',async()=>{
 delete cfg.spaces[manager.id].coordinator;
 cfg.machines={'remote-a':{coordinator:{...primary,model:'remote-override'}},local:{coordinator:{agent:'claude',model:'opus'}}};
 const {view,settle}=begin();await settle();
 expect(view.roles.coordinator.sel).toEqual(cfg.machines['remote-a'].coordinator);
 expect(await C.openCoordinator(manager)).toBe('remote-a/tab');
 expect(written[0][1]).toContain('codex --no-daemon -m remote-override');
});

test('a slow reply from a different remote cannot replace the current machine or its picker',async()=>{
 let release:any;hold.set('remote-a',new Promise(r=>release=r));
 const {view,cx,settle}=begin();
 for(let n=0;n<100&&!calls.some(c=>c[0]==='catalog'&&c[1]==='remote-a');n++)await Bun.sleep(1);
 view.pickScope(other.id,cx);
 for(let n=0;n<100&&!view.data;n++)await Bun.sleep(1);
 expect(Object.keys(view.data.menus)).toEqual(['claude']);
 release();await settle();
 expect(Object.keys(view.data.menus)).toEqual(['claude']);
 expect(view.scope).toBe(other.id);
 expect(view.roles.coordinator.sel).toEqual(primary);
 expect(S.choiceIssue(view.data,view.roles.coordinator.sel)).toBe('Codex unavailable');
});

test('a reply from an earlier scope and delayed save cannot change the newly selected space',async()=>{
 const {view,settle,cx,after}=begin();await settle();
 const c=view.roles.coordinator;S.modelButton(t,c,{},cx);
 state.set('newspace.pick',{key:c.key,value:'builtin-codex-default',field:'profile',at:1});
 S.modelButton(t,c,{},cx); // defer reply to after the scope changes
 view.pickScope(other.id,cx);await settle();
 after.splice(0).forEach(f=>f(cx));view.saveRoles(cx);await settle();
 expect(cfg.spaces[manager.id].coordinator).toEqual(missing);
 expect(cfg.spaces[other.id]).toBeUndefined();
 // A write already initiated in the old scope must keep that scope.
 const delayed:any[]=[];const slowCx={...cx,spawn:(f:any)=>delayed.push(f)};
 view.set('coordinator',null,{agent:'claude',model:'opus'},slowCx);
 view.pickScope(manager.id,cx);await settle();
 await delayed[0](cx);
 expect(cfg.spaces[other.id].coordinator).toEqual({agent:'claude',model:'opus'});
 expect(cfg.spaces[manager.id].coordinator).toEqual(missing);
});

test('a verified remote role receipt is reused, but an old or replaced-core receipt cannot authorize another launch',async()=>{
  const spec=request(primary);
  expect(await R.startRole(spec)).toBe('remote-a/t1');
  expect(await R.startRole(spec)).toBe('remote-a/t1');
  expect(runs).toHaveLength(1);
  const receipts=state.get('workspace.role.starts');
  const key=Object.keys(receipts)[0];
  receipts[key].core='old-core';
  await expect(R.startRole(spec)).rejects.toThrow('not verified');
  expect(runs).toHaveLength(1);
});

test('local initial instructions keep their existing deferred delivery receipt',async()=>{
  firstSent=false;const spec={...request(null,local as any),task:'Synthetic local task'};
  expect(await R.startRole(spec)).toBe('t1');
  expect(R.roleStart(spec)?.task).toBe(spec.task);
  expect(state.get('workspace.role.first')?.t1.text).toContain(spec.task);
});


test('flat profile management is machine-scoped, copy/import use explicit metadata-only operations',async()=>{
 p={registryOnly:true};const f=context(),view:any=Object.create(Settings.prototype);view.init({},f.cx);await f.settle();
 const {cx,settle}=f;
 view.registryMachine='remote-a';view.refreshRoleChoices(cx,true);await settle();
 const {agentRegistrySection,agentRegistryDialog}=await import('../../mods/shepherdr-settings/agent-registry-section.js');
 built.length=0;agentRegistrySection(view,t,cx);
 handler(byId('registry-probe-builtin-codex-default')!,'on_click')!({},cx);await settle();
 expect(calls).toContainEqual(['mutation','remote-a','profile-verify',{id:'builtin-codex-default'}]);
 built.length=0;agentRegistrySection(view,t,cx);
 const oldAdd=handler(byId('registry-add')!,'on_click')!;
 view.registryMachine='remote-b';view.refreshRoleChoices(cx,true);await settle();oldAdd({},cx);
 expect(view.registryEdit).toBeFalsy();
 built.length=0;agentRegistrySection(view,t,cx);handler(byId('registry-add')!,'on_click')!({},cx);
 const values={id:'work',name:'Claude work',home:'/fake/claude',executable:'/fake/claude-bin/claude',args:'[]'};
 for(const [key,value] of Object.entries(values))view.registryEdit.fields[key]={value:()=>value,set_value(){}};
 built.length=0;agentRegistrySection(view,t,cx);expect(byId('registry-save')).toBeUndefined();agentRegistryDialog(view,t,cx);
 handler(byId('profile-adapter-dropdown')!,'on_click')!({},cx);
 built.length=0;agentRegistryDialog(view,t,cx);handler(byId('profile-adapter-claude-native')!,'on_click')!({},cx);
 built.length=0;agentRegistryDialog(view,t,cx);handler(byId('registry-save')!,'on_click')!({},cx);await settle();
 expect(calls).toContainEqual(['mutation','remote-b','profile-add',{id:'work',name:'Claude work',adapter:'claude-native',enabled:true,home:'/fake/claude',executable:'/fake/claude-bin/claude',args:[]}]);
 expect(runs).toEqual([]);
});

test('Native Auto-review controls use exact role capability and show inherited unsupported status',async()=>{
 const {view,settle,cx}=begin(local.id);await settle();
 const {approvalsSection}=await import('../../mods/shepherdr-settings/approval-section.js');
 view.cfg.everywhere.approvals={mode:'codex-review'};
 view.roles.coordinator.sel={agent:'codex',profile:'builtin-codex-default',installation:'builtin-codex'};
 view.roles.worker.sel={agent:'claude',profile:'builtin-claude-default',installation:'builtin-claude'};
 view.roles.feature.sel={agent:'codex',profile:'missing',installation:'builtin-codex'};
 built.length=0;
 const section=approvalsSection(view,t,cx);
 expect(handler(byId('approval-mode-coordinator-codex-review')!,'on_click')).toBeFunction();
 expect(handler(byId('approval-mode-worker-codex-review')!,'on_click')).toBeUndefined();
 expect(handler(byId('approval-mode-feature-codex-review')!,'on_click')).toBeUndefined();
 expect(texts(section).some(text=>text.includes('Native Auto-review is unavailable for:')&&text.includes('worker')&&text.includes('feature'))).toBe(true);
});

test('the dedicated Agents manager is machine-local and renders popup forms separately from the list',async()=>{
 p={registryOnly:true};const f=context(),view:any=Object.create(Settings.prototype);view.init({},f.cx);await f.settle();
 expect(view.scope).toBeNull();expect(view.registryOnly).toBe(true);expect(calls).toContainEqual(['profile-list',null]);
 const {agentRegistrySection,agentRegistryDialog}=await import('../../mods/shepherdr-settings/agent-registry-section.js');
 built.length=0;agentRegistrySection(view,t,f.cx);handler(byId('registry-add')!,'on_click')!({},f.cx);
 built.length=0;agentRegistrySection(view,t,f.cx);expect(byId('registry-save')).toBeUndefined();
 agentRegistryDialog(view,t,f.cx);expect(byId('registry-popup')).toBeDefined();expect(byId('registry-save')).toBeDefined();
 expect(runs).toEqual([]);
});

test('Add suggests executables on the selected owner but only an explicit edited draft is saved',async()=>{
 p={registryOnly:true};const f=context(),view:any=Object.create(Settings.prototype);view.init({},f.cx);await f.settle();
 const {agentRegistrySection,agentRegistryDialog}=await import('../../mods/shepherdr-settings/agent-registry-section.js');
 expect(calls.some(c=>c[0]==='discovery')).toBe(false);
 built.length=0;agentRegistrySection(view,t,f.cx);handler(byId('registry-add')!,'on_click')!({},f.cx);
 const fields:any={};for(const k of ['id','name','executable','home','args']){let v=k==='name'?'Typed before scan':'';fields[k]={value:()=>v,set_value:(n:string)=>{v=n}}}
 view.registryEdit.fields=fields;await f.settle();
 expect(fields.name.value()).toBe('Typed before scan');
 expect(calls).toContainEqual(['discovery',null]);
 expect(calls.some(c=>c[0]==='mutation')).toBe(false);
 built.length=0;agentRegistryDialog(view,t,f.cx);handler(byId('registry-suggestion-kimi')!,'on_click')!({},f.cx);
 expect(fields.executable.value()).toBe('/fixture/bin/kimi');expect(view.registryEdit.adapter).toBe('terminal');
 fields.id.set_value('private-cli');fields.name.set_value('Private CLI');fields.executable.set_value('/custom/proprietary');fields.args.set_value('["--custom","two words"]');
 built.length=0;agentRegistryDialog(view,t,f.cx);handler(byId('registry-save')!,'on_click')!({},f.cx);await f.settle();
 expect(calls).toContainEqual(['mutation',null,'profile-add',{id:'private-cli',name:'Private CLI',adapter:'terminal',executable:'/custom/proprietary',home:null,args:['--custom','two words'],enabled:true}]);
 expect(runs).toEqual([]);
});
