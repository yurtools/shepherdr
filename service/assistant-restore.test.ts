import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../lib/coordinator.js',import.meta.url),'utf8');
function method(name:string){const rx=new RegExp(`export (?:async )?function ${name}\\(`),m=rx.exec(source);if(!m)throw Error(name);return source.slice(m.index,source.indexOf('\n}',m.index)+2).replace('export ','');}
function fixture(){
 const space:any={id:'space',machine:null,active:true,tabs:[{id:'other'}]},stores:any={},calls:any[]=[];
 let ps:any[]=[],owners:any[]=[{address:'original',pid:1,created_ms:2,state:'live',labels:{'herdr.role':'coordinator','herdr.coordinator.space':'space','shepherdr.assistant.hidden':'space','herdr.chat.slot':'original-slot','herdr.chat.origin':'original-origin'}}];
 let failKeep=false,changed=false;
 const deps:any={panes:()=>ps,terminals:()=>owners,split:(s:string)=>s.includes('/')?s.split('/'):['',s],isCoordinator:(t:any)=>t.state==='live'&&t.labels?.['herdr.role']==='coordinator',chatPane:()=>null,
  coordinatorTab:()=>space.tabs.find((tab:any)=>ps.some(p=>p.tab===tab.id&&p.terminal==='original'))??null,
  coordinatorIn:()=>owners[0],isCoordinatorTab:()=>true,machineReady:()=>true,shared:(k:string)=>stores[k],setShared:(k:string,v:any)=>stores[k]=v,loadProjectRoots:async()=>{},folderOf:()=>'/fixture',readShepherdr:async()=>({}),shepherdrFor:()=>({coordinator:{}}),
  readRoleTerminal:async()=>owners[0],stoppedRoleShell:(t:any)=>t.foreground?.name==='bash',retireStoppedRole:async(t:any)=>calls.push(['retired',t.address]),
  startRole:async(spec:any)=>{calls.push(['start',spec]);if(spec.stopped===owners[0])return 'new-agent';throw Error('Must not start another agent');},
  waitForRoleForeground:async(address:string)=>calls.push(['foreground',address]),withRoleView:async(f:any)=>f(),focused:()=>null,allSpaces:()=>[space],liveSlots:()=>({}),
  hc:async(args:any[])=>{calls.push(['hc',...args]);return{code:0,stdout:JSON.stringify({...owners[0],pid:changed?99:1})}},
  app:async(name:string,args:any)=>{calls.push([name,args]);if(name==='terminal.keep'){if(failKeep)throw Error('Lost receipt');ps.push({pane:'restored-pane',tab:'restored-tab',terminal:args.terminal});space.tabs.push({id:'restored-tab'});return{pane:'restored-pane',tab:'restored-tab'};}return{};},
  run:(...args:any[])=>calls.push(['run',...args]),exec:async()=>{},toast:(x:any)=>calls.push(['toast',x]),plainError:(e:any)=>e.message,remoteTerminal:()=>{throw Error('local');},foregroundKind:()=>true,reopenRemote:()=>{throw Error('local');}};
 const C=new Function(...Object.keys(deps),[method('runningAssistant'),method('openCoordinator'),'return {runningAssistant,openCoordinator};'].join('\n'))(...Object.values(deps));
 return{...C,space,calls,stores,setOwners:(x:any[])=>owners=x,attach(){space.tabs.push({id:'old-tab',name:'Assistant'});ps.push({pane:'old-pane',tab:'old-tab',terminal:'original'});},fail(){failKeep=true},change(){changed=true}};
}
test('Show Assistant reattaches the exact hidden agent and preserves its conversation slot',async()=>{
 const h=fixture();expect(await h.openCoordinator(h.space)).toBe('restored-tab');
 expect(h.calls.filter((c:any)=>c[0]==='terminal.keep')).toEqual([['terminal.keep',{terminal:'original',place:'tab'}]]);
 expect(h.calls.some((c:any)=>c[0]==='start')).toBe(false);
 const labels=h.calls.find((c:any)=>c[0]==='hc'&&c[1]==='label');
 expect(labels).toContain('herdr.chat.slot=original-slot');expect(labels).toContain('herdr.chat.origin=original-origin');expect(labels).toContain('shepherdr.assistant.hidden=');
 expect(h.stores['coordinator.restoring']).toEqual({});
});
test('an uncertain attachment is never replayed and retains protection',async()=>{
 const h=fixture();h.fail();expect(await h.openCoordinator(h.space)).toBeNull();expect(await h.openCoordinator(h.space)).toBeNull();
 expect(h.calls.filter((c:any)=>c[0]==='terminal.keep')).toHaveLength(1);
 expect(h.calls.some((c:any)=>c[0]==='hc'&&c[1]==='label')).toBe(false);
 expect(h.stores['coordinator.restoring'].original).toBeDefined();
});
test('reopening a hidden Assistant whose foreground is a shell starts and mounts a fresh session',async()=>{
 const h=fixture();
 const stopped={address:'original',pid:1,created_ms:2,state:'live',foreground:{name:'bash',pid:1},labels:{'herdr.role':'coordinator',
  'herdr.coordinator.space':'space','shepherdr.assistant.hidden':'space','herdr.chat.slot':'original-slot'}};
 h.setOwners([stopped]);
 expect(await h.openCoordinator(h.space)).toBe('restored-tab');
 expect(h.calls.find((c:any)=>c[0]==='start')[1]).toMatchObject({stopped,role:'coordinator',slot:'original-slot'});
 expect(h.calls.filter((c:any)=>c[0]==='terminal.keep')).toEqual([['terminal.keep',{terminal:'new-agent',place:'tab'}]]);
 expect(h.calls).toContainEqual(['retired','original']);
});
test('explicitly selecting an old Assistant tab replaces its shell, while passive restore leaves it untouched',async()=>{
 const h=fixture();h.attach();
 const shell={address:'original',pid:1,created_ms:2,state:'live',foreground:{name:'bash',pid:1},labels:{'herdr.role':'coordinator',
  'herdr.coordinator.space':'space','herdr.chat.slot':'original-slot'}};
 h.setOwners([shell]);
 expect(await h.openCoordinator(h.space,false)).toBe('old-tab');
 expect(h.calls).toEqual([]);
 expect(await h.openCoordinator(h.space,true,null,null,false,'old-tab')).toBe('restored-tab');
 expect(h.calls).toContainEqual(['foreground','new-agent']);
 expect(h.calls).toContainEqual(['tab.rename',{id:'old-tab',name:'Terminal'}]);
 expect(h.calls).toContainEqual(['retired','original']);
});
test('a changed hidden agent refuses before attachment or a fresh agent launch',async()=>{
 const h=fixture();h.change();expect(await h.openCoordinator(h.space)).toBeNull();
 expect(h.calls.some((c:any)=>c[0]==='terminal.keep'||c[0]==='start')).toBe(false);
});
test('ambiguous local ownership refuses without choosing an arbitrary Assistant',()=>{
 const h=fixture();h.setOwners(['one','two'].map(address=>({address,state:'live',labels:{'herdr.role':'coordinator','herdr.coordinator.space':'space'}})));
 expect(()=>h.runningAssistant(h.space)).toThrow('More than one Assistant');
});
