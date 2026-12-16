import {expect,test} from 'bun:test';
import {readFileSync,mkdtempSync,realpathSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {element,byId,handler,built} from './fake-gpui';
import {RefreshLane} from '../core/pane-refresh.js';
import {DiffPreparation, EMPTY_DIFF} from '../core/changes-diff.js';
import {remoteConnection} from '../core/remote-session.js';
const refreshView=readFileSync(new URL('../lib/pane-refresh-view.js',import.meta.url),'utf8').replace(/^import[^\n]+\n/gm,'').replaceAll('export function','function');
const stamp=(root:string,ino='1')=>[root,'1',ino];
const identity=(root:string,ino='1')=>[stamp(root,ino),stamp(root+'/.git',ino)];
const HEAD='a'.repeat(40);
const response=(folder:string,repos:any[],other:any={})=>({repos,roots:repos.map(r=>r.root),folderIdentity:stamp(folder),warnings:[],discoveryWarnings:[],partial:false,...other});
const preview=(p:any,lines:unknown[],other:any={})=>({root:p.root,path:p.path,identity:identity(p.root),head:HEAD,receipt:'c'.repeat(64),folderIdentity:stamp(p.folder),lines,partial:false,...other});
const wire=(body:any,code=0)=>({code,stdout:JSON.stringify(body)});

const reset=()=>{built.length=0};
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve()};
const source=readFileSync(new URL('../mods/workspace-changes/main.js',import.meta.url),'utf8')
 .replace(/^import[^\n]+\n/gm,'').replace('export default class WorkspaceChanges','class WorkspaceChanges');
const deferred=()=>{let resolve:any;const promise=new Promise<any>(r=>resolve=r);return {resolve,promise}};
const repo=(root:string,path='same.txt')=>({root,name:root.split('/').pop(),branch:'main',identity:identity(root),head:HEAD,hasHead:true,receipt:'b'.repeat(64),count:1,files:[{path,status:'M',fresh:false,add:1,del:1}]});
function harness(){
 let space:any={active:true,id:'space-a',folder:'/projects',machine:null},roots:any={},storage=new Map<string,string>(),link='machine-1',connected=true,notifications=0;
 const timers:number[]=[],virtualLists:any[]=[];
 let sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms)), sleeps=0;
 const tasks:Promise<any>[]=[];const calls:any[]=[];let backend:any=async(p:any)=>response(p.folder,[repo(p.folder+'/a'),repo(p.folder+'/b')]);
 let view:any, lastRows:any, diffPreparations=0;
 const cx:any={notify(){notifications++;if(view?.rows!==lastRows){lastRows=view?.rows;diffPreparations++}},sleep:(ms:number)=>{sleeps++;expect(ms).toBe(0);return sleep(ms)},stop_propagation(){},focus_handle:()=>({}),spawn:(f:any)=>{const p=Promise.resolve(f(cx));tasks.push(p);return p},timer:{every(ms:number){timers.push(ms)}}};
 const factory=()=>element('div');
 const Class=new Function('api',`const {View,div,v_flex,h_flex,InputState,Input,Scrollbar,v_virtual_list,spaces,shared,exec,readTextFile,appHome,theme,settings,projectFolder,localStorage,hc,RefreshLane,DiffPreparation,EMPTY_DIFF,remoteConnection}=api;const TEXT={label:12},RADIUS={control:6,card:8},red=()=> '#f00';${refreshView};${source};return WorkspaceChanges;`)({
  View:class{},div:factory,v_flex:factory,h_flex:factory,v_virtual_list:(id:any,count:any,height:any,key:any,render:any)=>{virtualLists.push({id,count,height,key,render});return factory()},Input:{new:factory},Scrollbar:{vertical:factory},
  InputState:{new:()=>{let value='',handlers:any={}; return {release(){},value:()=>value,set_value:(s:string)=>{value=s;handlers.change?.({},cx)},on:(event:string,f:any)=>{handlers[event]=f},handlers}}},
  spaces:()=>[space],shared:()=>roots,exec:async(...args:any[])=>{calls.push(args);const payload=JSON.parse(args[1][2]);const value=await backend(payload,args[2]);return value?.stdout!==undefined?value:wire(value)},
  RefreshLane,DiffPreparation,EMPTY_DIFF,remoteConnection,hc:async()=>wire({machines:[{name:space.machine,state:connected?'connected':'disconnected',id:link,session:'fixture'}]}),
  readTextFile:async()=> '# Python source',appHome:()=>'/app',theme:()=>({}),settings:()=>({}),projectFolder:async()=>roots[space.id]||space.folder,
  localStorage:{getItem:(k:string)=>storage.get(k),setItem:(k:string,v:string)=>storage.set(k,v)}});
 view=new Class();let preparations=0;lastRows=view.rows;
 if(view.prepareList){const prepare=view.prepareList;view.prepareList=()=>{preparations++;return prepare.call(view)}}
 view.init({checkout:true},cx);
 const settle=async()=>{for(let n=0;n<tasks.length;n++)await tasks[n]};
 return {view,cx,calls,settle,virtualLists,setSleep:(f:typeof sleep)=>sleep=f,get sleeps(){return sleeps},setSpace:(s:any)=>space={active:true,...s},setRoots:(r:any)=>roots=r,setBackend:(f:any)=>backend=f,type:(s:string)=>view.input.set_value(s),get value(){return view.input.value()},setLink:(s:string)=>link=s,setConnected:(b:boolean)=>connected=b,metrics:()=>({notifications,preparations,diffPreparations,reads:calls.length}),timers,storage};
}
test('the Changes panel uses space roots rather than focused terminal cwd and preserves machine in backend calls',async()=>{
 const h=harness();await h.settle();expect(h.calls[0][2].on).toBe(null);expect(JSON.parse(h.calls[0][1][2]).folder).toBe('/projects');
 h.setSpace({id:'remote/space-b',folder:'/remote-projects',machine:'remote'});h.view.refresh(h.cx);await h.settle();
 expect(h.calls.at(-1)[2].on).toBe('remote');expect(JSON.parse(h.calls.at(-1)[1][2]).folder).toBe('/remote-projects');
 expect(h.calls.at(-1)[0]).toBe('python3');expect(h.calls.at(-1)[1][0]).toBe('-c');
});
test('identical paths stay in distinct repo groups and selection and drafts survive switching spaces',async()=>{
 const h=harness();await h.settle();expect(h.view.listRows().filter((r:any)=>r.file).map((r:any)=>r.repo.root)).toEqual(['/projects/a','/projects/b']);
 h.view.select('/projects/a',h.cx);h.type('Commit A');h.view.select('/projects/b',h.cx);h.type('Commit B');
 h.view.select('/projects/a',h.cx);expect(h.value).toBe('Commit A');
 h.setSpace({id:'space-b',folder:'/projects',machine:null});h.view.refresh(h.cx);await h.settle();expect(h.view.filter).toBe('');expect(h.value).toBe('');
 h.setSpace({id:'space-a',folder:'/projects',machine:null});h.view.refresh(h.cx);await h.settle();expect(h.view.filter).toBe('/projects/a');expect(h.value).toBe('Commit A');
});
test('out of order diff replies never replace the currently selected file',async()=>{
 const h=harness();await h.settle();const a=deferred(),b=deferred();h.setBackend((p:any)=>p.root.endsWith('/a')?a.promise:b.promise);
 h.view.pick('/projects/a','same.txt',h.cx);await flush();h.view.pick('/projects/b','same.txt',h.cx);
 b.resolve(preview({root:'/projects/b',path:'same.txt',folder:'/projects'},['+new preview']));await new Promise(r=>setTimeout(r,0));a.resolve(preview({root:'/projects/a',path:'same.txt',folder:'/projects'},['+old preview']));await h.settle();
 expect(h.view.rows.map((r:any)=>r.text)).toEqual(['new preview']);
});
test('a space switch discards an old snapshot without clearing the new loading state',async()=>{
 const h=harness();await h.settle();const old=deferred(),next=deferred();h.setBackend((p:any)=>p.folder==='/projects'?old.promise:next.promise);
 h.view.refresh(h.cx,true);await flush();h.setSpace({id:'space-b',folder:'/second',machine:null});h.view.refresh(h.cx,true);
 old.resolve(response('/projects',[repo('/wrong')]));await new Promise(r=>setTimeout(r,0));expect(!!h.view.context.cycle.flight).toBe(true);
 next.resolve(response('/second',[repo('/second/right')]));await h.settle();expect(h.view.repos[0].root).toBe('/second/right');expect(!!h.view.context.cycle.flight).toBe(false);
});
test('commit is unavailable in All repositories and runs for the captured selected repo only',async()=>{
 const h=harness();await h.settle();h.type('No global commit');h.view.commit(h.cx);expect(h.calls.length).toBe(1);
 const commit=deferred();h.setBackend((p:any)=>p.command==='commit'?commit.promise:response('/projects',[repo('/projects/a')]));
 h.view.select('/projects/a',h.cx);h.type('Selected A');h.view.commit(h.cx);await flush();h.type('New draft during commit');
 commit.resolve({committed:'/projects/a'});await h.settle();
 const p=JSON.parse(h.calls.find((c:any)=>JSON.parse(c[1][2]).command==='commit')[1][2]);expect(p.root).toBe('/projects/a');expect(p.message).toBe('Selected A');expect(h.value).toBe('New draft during commit');
});
test('failed commits keep drafts and expose the backend error',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Retain me');
 h.setBackend((p:any)=>p.command==='commit'?{error:'Hook rejected commit'}:response('/projects',[repo('/projects/a')]));
 h.view.commit(h.cx);await h.settle();expect(h.value).toBe('Retain me');expect(h.view.note).toContain('Hook rejected');
});
test('a persisted folder change between editing and committing cancels the old commit',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Keep my message');
 h.setRoots({'space-a':'/replacement'});h.view.commit(h.cx);await h.settle();
 expect(h.calls.some((c:any)=>JSON.parse(c[1][2]).command==='commit')).toBe(false);
});
test('a bounded first scan shows verified diffs, retains its warning on polls, and blocks commits',async()=>{
 const h=harness();
 h.setBackend((p:any)=>p.command==='diff'?preview(p,['+visible edit']):response(p.folder,[repo('/projects/a')],p.known?{}:
   {partial:true,warnings:['Discovery limited'],discoveryWarnings:['Discovery limited']}));
 await h.settle();
 expect(h.view.repos.map((r:any)=>r.root)).toEqual(['/projects/a']);
 h.view.refresh(h.cx);await h.settle();expect(JSON.parse(h.calls.at(-1)[1][2]).known).toEqual(['/projects/a']);
 h.view.select('/projects/a',h.cx);h.type('Keep draft');h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 expect(h.view.rows.map((r:any)=>r.text)).toEqual(['visible edit']);
 reset();h.view.render(h.cx);
 expect(byId('changes-discovery-note').kids).toContain('Discovery limited');
 expect(handler(byId('changes-commit'),'on_click')).toBeUndefined();
 h.view.commit(h.cx);await h.settle();
 expect(h.calls.some((c:any)=>JSON.parse(c[1][2]).command==='commit')).toBe(false);
 expect(h.value).toBe('Keep draft');
});
test('changed repositories appear before clean groups',async()=>{
 const h=harness();await h.settle();h.setBackend(()=>response('/projects',[{...repo('/projects/clean'),count:0,files:[]},repo('/projects/changed')]));
 h.view.refresh(h.cx,true);await h.settle();expect(h.view.repos.map((r:any)=>r.name)).toEqual(['changed','clean']);
});
test('render provides repository picker, grouped rows, explicit commit destination and collapse controls',async()=>{
 const h=harness();await h.settle();reset();h.view.render(h.cx);expect(byId('changes-refresh')).toBeDefined();expect(byId('changes-commit')).toBeUndefined();
 h.view.select('/projects/a',h.cx);h.type('Message');reset();h.view.render(h.cx);expect(byId('changes-commit')).toBeDefined();
 expect(built.some((e:any)=>e.calls.some(([n,a]:any)=>n==='child'&&a[0]==='Commit all changes in: /projects/a'))).toBe(true);
 h.view.picker=true;reset();h.view.render(h.cx);expect(byId('changes-all')).toBeDefined();expect(byId('repository-/projects/a')).toBeDefined();
 reset();const row={repo:repo('/projects/a')},header=h.view.listRow(row,{},h.cx);h.view.activate(h.view.rowKey(row),h.cx);
 expect(h.view.listRows().filter((r:any)=>r.file).length).toBe(0);expect(header).toBeDefined();
});
test('deferred virtual rows never register handlers, and file names cannot collide with group keys',async()=>{
 const h=harness();await h.settle();reset();const r=repo('/projects/a',':repo');
 h.view.listRow({repo:r},{},h.cx);h.view.listRow({repo:r,file:r.files[0]},{},h.cx);
 expect(built.flatMap(e=>e.calls.filter(([n]:any)=>String(n).startsWith('on_')))).toEqual([]);
 expect(h.view.rowKey({repo:r})).not.toBe(h.view.rowKey({repo:r,file:r.files[0]}));
 reset();h.view.render(h.cx);expect(built.some(e=>handler(e,'on_item_click'))).toBe(true);
});

test('500 rows and selected diff keep references, draft, selection, native keys and zero repeated automatic invalidations',async()=>{
 const h=harness();await h.settle();
 const files=Array.from({length:500},(_,i)=>({...repo('/projects/a').files[0],path:'file-'+i+'.txt'}));
 const a={...repo('/projects/a'),count:files.length,files};
 h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[a,repo('/projects/b')]):preview(p,['@@ -1 +1 @@','-before','+after']));
 h.view.refresh(h.cx,true);await h.settle();
 h.view.select(a.root,h.cx);h.type('Draft 500');h.view.pick(a.root,files[2].path,h.cx);await h.settle();
 const list=h.view.listRows(),diff=h.view.rows,input=h.view.input,focus=h.view.handle,open=h.view.open,authority=h.view.context.snapshot.authority();
 const start=h.metrics(); const checked=h.view.context.snapshot.checkedAt;
 for(let i=0;i<100;i++){h.view.refresh(h.cx);await h.settle()}
 expect(h.metrics()).toEqual({...start,reads:start.reads+200});
 const equal=h.metrics();
 console.log('500-file equal automatic polls',JSON.stringify({polls:100,reads:equal.reads-start.reads,notifications:equal.notifications-start.notifications,
  listPrepares:equal.preparations-start.preparations,diffPrepares:equal.diffPreparations-start.diffPreparations}));
 expect(h.view.context.snapshot.checkedAt).toBeGreaterThanOrEqual(checked);
 expect(h.view.context.snapshot.permits(authority)).toBe(true);
 expect(h.view.listRows()).toBe(list);expect(h.view.rows).toBe(diff);expect(h.view.input).toBe(input);
 expect(h.view.open).toBe(open);expect(h.view.handle).toBe(focus);expect(h.value).toBe('Draft 500');
 expect(h.timers).toEqual([10000]);
 reset();h.view.render(h.cx);
 expect(byId('changes-repo-diff-x')).toBeDefined();
 const lists=built.flatMap(e=>e.calls.filter(([n]:any)=>n==='on_item_click'));
 expect(lists).toHaveLength(1);
 // Incremental edit retains existing keys/input but prepares only changed data.
 const key=h.view.rowKey(list[3]);
 h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[{...a,files:files.map((f,i)=>i===2?{...f,add:2}:f)},repo('/projects/b')]):preview(p,['+new line']));
 h.view.refresh(h.cx);await h.settle();
 expect(h.view.rowKey(h.view.listRows()[3])).toBe(key);
 expect(h.view.rows.map((r:any)=>r.text)).toEqual(['new line']);expect(h.view.input).toBe(input);expect(h.value).toBe('Draft 500');
});

test('nonzero, malformed, incomplete snapshots retain rows and selected diff; equal success clears errors without preparing',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Keep me');
 const good=(p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):preview(p,['+retained']);
 h.setBackend(good);h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const list=h.view.listRows(),rows=h.view.rows,token=h.view.context.snapshot.authority(),start=h.metrics();
 const invalid=[
   (p:any)=>wire(good(p),1),
   (p:any)=>wire({repos:[],roots:[]}),
   (p:any)=>response(p.folder,[repo('/projects/a')],{roots:['/projects/a','/projects/b']}),
   (p:any)=>response(p.folder,[repo('/projects/a')],{partial:true,warnings:['Refresh time limit reached']}),
   (p:any)=>response(p.folder,[{...repo('/projects/a'),count:3}],{folderIdentity:stamp('/wrong','2')}),
   (p:any)=>response(p.folder,[{...repo('/projects/a'),files:[{path:'same.txt'}]}]),
   (p:any)=>response(p.folder,[{root:'/projects/a',error:'Git read failed',files:[],count:0}],{partial:true}),
 ];
 for(const bad of invalid){
   h.setBackend(bad);h.view.refresh(h.cx);await h.settle();
   expect(h.view.context.snapshot.phase).toBe('stale');expect(h.view.context.diff.phase).toBe('stale');
   expect(h.view.listRows()).toBe(list);expect(h.view.rows).toBe(rows);expect(h.value).toBe('Keep me');
 }
 h.setBackend(good);h.view.refresh(h.cx);await h.settle();
 expect(h.view.context.snapshot.phase).toBe('ready');expect(h.view.context.diff.phase).toBe('ready');
 expect(h.view.context.snapshot.permits(token)).toBe(false);expect(h.view.listRows()).toBe(list);expect(h.view.rows).toBe(rows);
 expect(h.metrics().preparations).toBe(start.preparations);expect(h.metrics().diffPreparations).toBe(start.diffPreparations);
});

test('diff errors do not replace text, repeated failure is quiet, equal recovery keeps rows, valid empty is distinct',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Draft');
 const good=(p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):preview(p,['+verified']);
 h.setBackend(good);h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const rows=h.view.rows,checked=h.view.context.diff.checkedAt,guard=h.view.commitGuard(),start=h.metrics();
 for(const bad of [
  (p:any)=>wire(preview(p,['+untrusted']),7), (p:any)=>({lines:['+missing identity']}),
  (p:any)=>preview(p,['+partial'],{partial:true}), (p:any)=>preview(p,[null],{folderIdentity:stamp('/wrong','2')}),
  (p:any)=>preview(p,['+wrong'],{root:'/projects/b'}), (p:any)=>{throw Error('offline')}
 ]){
  h.setBackend((p:any)=>p.command==='snapshot'?good(p):bad(p));h.view.refresh(h.cx);await h.settle();
  expect(h.view.context.diff.phase).toBe('stale');expect(h.view.context.diff.checkedAt).toBe(checked);
  expect(h.view.rows).toBe(rows);expect(h.value).toBe('Draft');
  expect(h.view.permitsCommit(guard)).toBe(false);
 }
 const failed=h.metrics();h.view.refresh(h.cx);await h.settle();expect(h.metrics().notifications).toBe(failed.notifications);
 reset();h.view.render(h.cx);expect(built.some(e=>e.calls.some(([n,a]:any)=>n==='child'&&String(a[0]).includes('Last verified data')))).toBe(true);
 h.setBackend(good);h.view.refresh(h.cx);await h.settle();expect(h.view.context.diff.phase).toBe('ready');expect(h.view.rows).toBe(rows);
 expect(h.metrics().diffPreparations).toBe(start.diffPreparations);expect(h.view.permitsCommit(guard)).toBe(false);
 h.setBackend((p:any)=>p.command==='snapshot'?good(p):preview(p,[]));h.view.refresh(h.cx);await h.settle();
 expect(h.view.context.diff.phase).toBe('ready');expect(h.view.rows).toEqual([]);
 h.setBackend((p:any)=>response(p.folder,[]));h.view.refresh(h.cx);await h.settle();
 expect(h.view.context.snapshot.phase).toBe('ready');expect(h.view.open).toBeNull();expect(h.view.listRows()).toEqual([]);
 expect(h.view.drafts['/projects/a']).toBe('Draft');
});

test('failed first read is error, real empty recovers; manual clicks during a read coalesce and force trailing discovery',async()=>{
 const h=harness();h.setBackend(()=>wire({error:'offline'},1));await h.settle();
 expect(h.view.context.snapshot.phase).toBe('error');expect(h.view.context.snapshot.good).toBeNull();
 h.setBackend((p:any)=>response(p.folder,[]));h.view.refresh(h.cx);await h.settle();expect(h.view.context.snapshot.phase).toBe('ready');
 const leading=deferred(),trailing=deferred();let requests=0;
 h.setBackend(()=>++requests===1?leading.promise:trailing.promise);
 h.view.refresh(h.cx);await flush();const at=h.calls.length;
 reset();h.view.render(h.cx);const button=byId('changes-refresh');
 expect(button.calls.some(([n,a]:any)=>n==='accessibility_label'&&a[0]==='Refresh changes')).toBe(true);
 handler(button,'on_key_down')!({key:'enter'},h.cx);
 for(let i=0;i<8;i++)handler(button,'on_click')!({},h.cx);
 await flush();expect(h.calls).toHaveLength(at);expect(h.view.manualShown).toBe(true);
 leading.resolve(response('/projects',[]));await flush();
 expect(requests).toBe(2);expect(h.view.manualShown).toBe(true);
 expect(JSON.parse(h.calls.at(-1)[1][2]).known).toBeUndefined();
 trailing.resolve(response('/projects',[]));await h.settle();expect(h.view.manualShown).toBe(false);expect(requests).toBe(2);
});

test('manual refresh while selected diff is in flight queues one cycle; late root/file and closed lanes never publish',async()=>{
 const h=harness();await h.settle();const first=deferred(),second=deferred();
 let n=0;h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):++n===1?first.promise:second.promise);
 h.view.pick('/projects/a','same.txt',h.cx);await flush();
 for(let i=0;i<10;i++)h.view.pick('/projects/a','same.txt',h.cx);
 await flush();expect(n).toBe(1);
 first.resolve(preview({root:'/projects/a',path:'same.txt',folder:'/projects'},['+a']));await flush();expect(n).toBe(2);
 const old=h.view.context;h.setRoots({'space-a':'/new-root'});h.view.refresh(h.cx);await flush();
 expect(old.diff.disposed).toBe(true);expect(h.view.rows).toEqual([]);
 second.resolve(preview({root:'/projects/a',path:'same.txt',folder:'/projects'},['+late']));await h.settle();
 expect(h.view.rows).toEqual([]);expect(h.view.context.snapshot.phase).toBe('ready');
 const next=h.view.context;h.view.close();expect(next.cycle.disposed).toBe(true);expect(next.snapshot.disposed).toBe(true);
});

test('repo/worktree and linked core replacement clear different-identity diff; stale callbacks cannot commit a replacement',async()=>{
 const h=harness();await h.settle();h.setSpace({id:'remote/s',machine:'remote',folder:'/projects'});h.view.refresh(h.cx);await h.settle();
 h.view.select('/projects/a',h.cx);h.type('Draft');h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):preview(p,['+old']));
 h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 reset();h.view.render(h.cx);const oldClick=handler(byId('changes-commit'),'on_click')!,oldKey=handler(byId('changes-commit-input'),'on_key_down')!,old=h.view.context.diff;
 h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[{...repo('/projects/a'),identity:identity('/projects/a','2')},repo('/projects/b')]):preview(p,['+new'],{identity:identity('/projects/a','2')}));
 h.view.refresh(h.cx);await h.settle();expect(old.disposed).toBe(true);expect(h.view.open.path).toBe('same.txt');
 expect(h.view.rows.map((r:any)=>r.text)).toEqual(['new']);expect(h.value).toBe('Draft');
 oldClick({},h.cx);await h.settle();expect(h.calls.some(c=>JSON.parse(c[1][2]).command==='commit')).toBe(false);
 h.setConnected(false);h.view.refresh(h.cx);await h.settle();expect(h.view.context.snapshot.phase).toBe('stale');expect(h.view.rows[0].text).toBe('new');
 h.setConnected(true);h.setLink('machine-2');h.view.refresh(h.cx);await h.settle();
 expect(h.view.open).toBeNull();expect(h.view.rows).toEqual([]);expect(h.view.filter).toBe('');
 oldKey({key:'enter'},h.cx);oldClick({},h.cx);await h.settle();
 expect(h.calls.some(c=>JSON.parse(c[1][2]).command==='commit')).toBe(false);
});

test('retained actions cannot implicitly target a changed selection, draft or equal-recovered scope',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('A');
 reset();h.view.render(h.cx);const click=handler(byId('changes-commit'),'on_click')!,key=handler(byId('changes-commit-input'),'on_key_down')!;
 h.view.select('/projects/b',h.cx);h.type('B');click({},h.cx);key({key:'enter'},h.cx);
 h.view.select('/projects/a',h.cx);click({},h.cx);
 reset();h.view.render(h.cx);const next=handler(byId('changes-commit'),'on_click')!;
 h.type('Changed');next({},h.cx);
 reset();h.view.render(h.cx);const stale=handler(byId('changes-commit'),'on_click')!,staleKey=handler(byId('changes-commit-input'),'on_key_down')!;
 h.setBackend(()=>wire({},1));h.view.refresh(h.cx);await h.settle();
 h.setBackend((p:any)=>response(p.folder,[repo('/projects/a'),repo('/projects/b')]));h.view.refresh(h.cx);await h.settle();
 stale({},h.cx);staleKey({key:'enter'},h.cx);await h.settle();
 expect(h.calls.some(c=>JSON.parse(c[1][2]).command==='commit')).toBe(false);
});

test('fresh rendered Enter dispatches exactly one guarded commit and never retries',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Current draft');
 h.setBackend((p:any)=>p.command==='commit'?{error:'Synthetic refusal'}:response(p.folder,[repo('/projects/a'),repo('/projects/b')]));
 reset();h.view.render(h.cx);const key=handler(byId('changes-commit-input'),'on_key_down')!;
 key({key:'enter'},h.cx);key({key:'enter'},h.cx);await h.settle();
 const commits=h.calls.map(c=>JSON.parse(c[1][2])).filter(p=>p.command==='commit');
 expect(commits).toHaveLength(1);expect(commits[0].expected.repoReceipt).toBe(repo('/projects/a').receipt);expect(commits[0].expected.folderIdentity).toEqual(stamp('/projects'));
 expect(commits[0].message).toBe('Current draft');expect(h.value).toBe('Current draft');
});

test('real read-only Git collector: 500-file incremental edit reaches actual controller state',async()=>{
 const scratch=realpathSync(mkdtempSync(join(tmpdir(),'changes-git-')));
 try {
  const root=join(scratch,'repo'),home=join(scratch,'home');mkdirSync(root);mkdirSync(home);
  const env={HOME:home,PATH:process.env.PATH,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1'};
  const init=Bun.spawnSync(['git','init','-b','main'],{cwd:root,env});expect(init.exitCode).toBe(0);
  for(let i=0;i<500;i++)writeFileSync(join(root,'f'+i+'.txt'),'before\n');
  const h=harness();await h.settle();
  const helper=fileURLToPath(new URL('../mods/workspace-changes/repositories.py',import.meta.url));
  h.setBackend((p:any)=>{
    if(p.command==='commit')throw Error('No real mutation');
    const r=Bun.spawnSync(['python3',helper,JSON.stringify(p)],{env,stdout:'pipe',stderr:'pipe'});
    return {code:r.exitCode,stdout:r.stdout.toString(),stderr:r.stderr.toString()};
  });
  h.setSpace({id:'scratch',folder:root,machine:null});h.view.refresh(h.cx,true);await h.settle();
  expect(h.view.repos[0].count).toBe(500);h.view.select(root,h.cx);h.type('Draft');
  h.view.pick(root,'f0.txt',h.cx);await h.settle();
  const rows=h.view.listRows(),input=h.view.input;expect(h.view.rows.some((r:any)=>r.text==='before')).toBe(true);
  writeFileSync(join(root,'f0.txt'),'after\n');
  const t=performance.now();h.view.refresh(h.cx);await h.settle();
  const elapsed=performance.now()-t;
  expect(h.view.rows.some((r:any)=>r.text==='after')).toBe(true);expect(h.view.listRows()).toBe(rows);
  expect(h.view.input).toBe(input);expect(h.value).toBe('Draft');
  expect(h.view.context.diff.phase).toBe('ready');
  console.log('real scratch Git event-to-controller-state (not GPUI paint)',JSON.stringify({files:500,elapsedMs:Math.round(elapsed),reads:2,actions:0}));
 } finally {rmSync(scratch,{recursive:true,force:true})}
});

test('SHEP-107 Changes schedule replays without additional reads or proxy-visible latency',()=>{
 const fixture=fileURLToPath(new URL('../test/fixtures/changes-refresh-replay.mjs',import.meta.url));
 const root=fileURLToPath(new URL('../',import.meta.url));
 const r=Bun.spawnSync([process.execPath,fixture,root,'--assert-resilient'],{stdout:'pipe',stderr:'pipe'});
 if(r.exitCode!==0)throw Error(r.stdout.toString()+r.stderr.toString());
 expect(r.exitCode).toBe(0);
});

test('hidden host model keeps background updates; unfocused, covered and split are not throttled',async()=>{
 for(const variant of ['off-tab','visible-unfocused','covered','split']){
  const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Keep draft');
  let lines=['+initial'];
  h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):preview(p,lines));
  h.view.pick('/projects/a','same.txt',h.cx);await h.settle();reset();h.view.render(h.cx);
  const retainedClick=handler(byId('changes-commit'),'on_click')!,input=h.view.input,list=h.view.listRows(),start=h.metrics();
  // The host model omits draw calls only for the absent root; the controller
  // continues its original read schedule and all scopes retain their state.
  let frames=0;lines=['+latest'];h.view.refresh(h.cx);await h.settle();
  if(variant!=='off-tab'){reset();h.view.render(h.cx);frames++}
  expect(h.metrics().reads-start.reads).toBe(2);expect(h.view.rows[0].text).toBe('latest');
  expect(h.view.listRows()).toBe(list);expect(h.view.input).toBe(input);expect(h.value).toBe('Keep draft');
  retainedClick({},h.cx);await h.settle();expect(h.calls.some(c=>JSON.parse(c[1][2]).command==='commit')).toBe(false);
  if(variant==='off-tab'){expect(frames).toBe(0);reset();h.view.render(h.cx);frames++}
  expect(frames).toBe(1);expect(h.view.rows[0].text).toBe('latest');
 }
});

test('manual requests during a periodic diff queue one forced snapshot-and-diff cycle',async()=>{
 const h=harness();await h.settle();
 const good=(p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):preview(p,['+original']);
 h.setBackend(good);h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const pending=deferred();let diffs=0;
 h.setBackend((p:any)=>p.command==='snapshot'?good(p):++diffs===1?pending.promise:good(p));
 const start=h.calls.length;h.view.refresh(h.cx);await flush();expect(diffs).toBe(1);
 for(let i=0;i<10;i++)h.view.refresh(h.cx,true);
 await flush();expect(h.calls.length-start).toBe(2);expect(h.view.manualShown).toBe(true);
 pending.resolve(preview({root:'/projects/a',path:'same.txt',folder:'/projects'},['+original']));await h.settle();
 expect(h.calls.length-start).toBe(4);expect(diffs).toBe(2);expect(h.view.manualShown).toBe(false);
 expect(JSON.parse(h.calls[start+2][1][2]).known).toBeUndefined();
});

test('a validated replacement folder retires old data even on partial read; malformed replacement does not',async()=>{
 const h=harness();await h.settle();
 const good=(p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):preview(p,['+old folder']);
 h.setBackend(good);h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const list=h.view.listRows(),rows=h.view.rows,old=h.view.context.diff;
 h.setBackend((p:any)=>response(p.folder,[{root:'/projects/a',count:1,files:[]}],{partial:true,folderIdentity:stamp(p.folder,'2')}));
 h.view.refresh(h.cx);await h.settle();
 expect(h.view.listRows()).toBe(list);expect(h.view.rows).toBe(rows);
 h.setBackend((p:any)=>response(p.folder,[],{partial:true,warnings:['Discovery incomplete'],folderIdentity:stamp(p.folder,'2')}));
 h.view.refresh(h.cx);await h.settle();
 expect(old.disposed).toBe(true);expect(h.view.rows).toEqual([]);expect(h.view.listRows()).toEqual([]);
 expect(h.view.context.snapshot.phase).toBe('error');
});

test('large verified preview sends only bounded owner receipts in the explicit commit request',async()=>{
 const h=harness();await h.settle();
 const lines=Array.from({length:200},(_,i)=>'+'+String(i).padEnd(1000,'x'));
 h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[repo('/projects/a'),repo('/projects/b')]):
  p.command==='diff'?preview(p,lines):{error:'Synthetic refusal'});
 h.view.select('/projects/a',h.cx);h.type('Large preview');h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 expect(JSON.stringify(lines).length).toBeGreaterThan(128*1024);
 h.view.commit(h.cx);await h.settle();
 const call=h.calls.find(c=>JSON.parse(c[1][2]).command==='commit');expect(call).toBeDefined();
 expect(call[1][2].length).toBeLessThan(1024);expect(JSON.parse(call[1][2]).expected.diff).toEqual({path:'same.txt',receipt:'c'.repeat(64)});
 expect(h.value).toBe('Large preview');
});

// One real pending promise per synthetic sleep, controlled by the test. After
// the pause, subsequent sleep calls use timers (not resolved microtasks).
function pausePreparation(h:ReturnType<typeof harness>){
 const gate=deferred(),entered=deferred();
 let first=true;
 h.setSleep((ms:number)=>{
  if(first){first=false;entered.resolve(true);return gate.promise}
  return new Promise<void>(r=>setTimeout(r,ms));
 });
 return {entered:entered.promise,resume:()=>gate.resolve()};
}
const dense=(label:string,count=1500,width=1000)=>Array.from({length:count},(_,i)=>'+'+label+String(i).padEnd(width-label.length-1,'\t'));
const selected=()=>({root:'/projects/a',path:'same.txt',folder:'/projects'});
const snapshot=(p:any,a=repo('/projects/a'))=>response(p.folder,[a,repo('/projects/b')]);
const commits=(h:ReturnType<typeof harness>)=>h.calls.filter(c=>JSON.parse(c[1][2]).command==='commit');

test('large same-scope preparation retains the whole old diff and draft; one newest trailing read wins atomically',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Keep draft');
 let lines=['+before'],digest='c'.repeat(64),reads=0;
 h.setBackend((p:any)=>p.command==='snapshot'?snapshot(p):p.command==='diff'?(reads++,preview(p,lines,{receipt:digest})):{error:'No write expected'});
 h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const old=h.view.rows,width=h.view.diffWidth,open=h.view.open,input=h.view.input,guard=h.view.commitGuard();
 const lane=h.view.context.diff,rev=lane.contentRevision;
 const first=pausePreparation(h);lines=dense('not latest');digest='d'.repeat(64);
 h.view.pick('/projects/a','same.txt',h.cx);await first.entered;
 expect(h.view.rows).toBe(old);expect(h.view.diffWidth).toBe(width);expect(lane.contentRevision).toBe(rev);
 expect(lane.good.data.receipt).toBe('c'.repeat(64));expect(lane.phase).toBe('refreshing');expect(h.view.permitsCommit(guard)).toBe(false);
 reset();h.view.render(h.cx);expect(byId('changes-repo-diff-x')).toBeDefined();
 expect(built.some(e=>e.calls.some(([n,a]:any)=>n==='child'&&String(a[0]).includes('Refreshing')))).toBe(true);
 const oldVirtual=h.virtualLists.filter(l=>l.id==='changes-repo-diff').at(-1);
 expect(oldVirtual.count).toBe(1);expect(oldVirtual.key(0)).toBe('0');
 h.type('New draft during preparation');h.view.commit(h.cx,guard);
 for(let i=0;i<10;i++)h.view.pick('/projects/a','same.txt',h.cx);
 await flush();expect(reads).toBe(2);expect(lane.dirty).toBe(true);
 lines=dense('latest',1500);digest='e'.repeat(64);
 first.resume();await h.settle();
 expect(reads).toBe(3);expect(lane.contentRevision).toBe(rev+1);expect(lane.good.data.receipt).toBe(digest);
 expect(h.view.rows).toHaveLength(1500);expect(h.view.rows.every((r:any)=>r.text.startsWith('latest'))).toBe(true);
 expect(h.view.diffWidth).toBe(lane.good.data.prepared.width);expect(h.view.diffWidth).toBeGreaterThan(width);
 expect(h.view.open).toBe(open);expect(h.view.input).toBe(input);expect(h.value).toBe('New draft during preparation');
 expect(lane.phase).toBe('ready');expect(commits(h)).toHaveLength(0);expect(h.view.permitsCommit(guard)).toBe(false);
 // A deferred old range still owns its original text; new ranges have the
 // same index keys, heights and scroll IDs. No eager handler registration.
 reset();oldVirtual.render({start:0,end:1});
 expect(built.some(e=>e.calls.some(([n,a]:any)=>n==='child'&&a[0]==='before'))).toBe(true);
 expect(built.flatMap(e=>e.calls.filter(([n]:any)=>String(n).startsWith('on_')))).toEqual([]);
 reset();h.view.render(h.cx);
 const nextVirtual=h.virtualLists.filter(l=>l.id==='changes-repo-diff').at(-1);
 expect(nextVirtual.height).toBe(oldVirtual.height);expect(nextVirtual.key(0)).toBe(oldVirtual.key(0));expect(nextVirtual.count).toBe(1500);
 reset();nextVirtual.render({start:1499,end:1500});
 expect(built.some(e=>e.calls.some(([n,a]:any)=>n==='child'&&a[0]===h.view.rows[1499].text))).toBe(true);
 expect(h.sleeps).toBeGreaterThan(20);
 // Authority-only change reuses rows/width but revokes the old receipt.
 const rows=h.view.rows,guard2=h.view.commitGuard(),prepared=lane.good.data.prepared;
 digest='f'.repeat(64);h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 expect(h.view.rows).toBe(rows);expect(lane.good.data.prepared).toBe(prepared);expect(lane.contentRevision).toBe(rev+1);
 expect(lane.good.data.receipt).toBe(digest);expect(h.view.permitsCommit(guard2)).toBe(false);
});
test('superseded preparation followed by failure retains last verified rows and equal recovery reuses them',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Retain draft');
 let lines:any[]=['+verified'],failure=false;
 h.setBackend((p:any)=>p.command==='snapshot'?snapshot(p):failure?{error:'Synthetic read failed'}:preview(p,lines));
 h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const old=h.view.rows,width=h.view.diffWidth,guard=h.view.commitGuard(),lane=h.view.context.diff,checked=lane.checkedAt;
 lines=dense('superseded',128);const gate=pausePreparation(h);
 h.view.pick('/projects/a','same.txt',h.cx);await gate.entered;
 failure=true;h.view.pick('/projects/a','same.txt',h.cx);await flush();gate.resume();await h.settle();
 expect(lane.phase).toBe('stale');expect(lane.checkedAt).toBe(checked);
 expect(h.view.rows).toBe(old);expect(h.view.diffWidth).toBe(width);expect(h.value).toBe('Retain draft');expect(h.view.permitsCommit(guard)).toBe(false);
 failure=false;lines=['+verified'];h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 expect(h.view.rows).toBe(old);expect(lane.phase).toBe('ready');expect(h.view.permitsCommit(guard)).toBe(false);
 lines=[...dense('valid prefix',128),null];h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 expect(lane.phase).toBe('stale');expect(h.view.rows).toBe(old);
 lines=[...dense('valid prefix',128),'+'+'x'.repeat(4000)];h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 expect(lane.phase).toBe('stale');expect(h.view.rows).toBe(old);
});
test('selected repository receipt change during preparation retires its attempt, then recaptures current authority',async()=>{
 const h=harness();await h.settle();h.view.select('/projects/a',h.cx);h.type('Keep draft');
 let lines=['+old'],a=repo('/projects/a'),diffReceipt='c'.repeat(64);let reads=0;
 h.setBackend((p:any)=>p.command==='snapshot'?snapshot(p,a):(reads++,preview(p,lines,{receipt:diffReceipt})));
 h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const old=h.view.rows,guard=h.view.commitGuard(),lane=h.view.context.diff;
 const gate=pausePreparation(h);lines=dense('old receipt',200);diffReceipt='d'.repeat(64);
 h.view.pick('/projects/a','same.txt',h.cx);await gate.entered;
 a={...a,receipt:'e'.repeat(64)};lines=['+new receipt'];diffReceipt='f'.repeat(64);h.view.refresh(h.cx);
 await flush();expect(lane.phase).toBe('stale');expect(lane.dirty).toBe(true);expect(h.view.rows).toBe(old);
 gate.resume();await h.settle();
 expect(reads).toBe(3);expect(h.view.rows.map((r:any)=>r.text)).toEqual(['new receipt']);
 expect(lane.good.data.receipt).toBe(diffReceipt);expect(h.view.permitsCommit(guard)).toBe(false);expect(h.value).toBe('Keep draft');
});
test('file, space root, repository HEAD, disconnect, link and close retire pending preparation without stale overwrite',async()=>{
 for(const variant of ['file','root','head','disconnect','link','close']){
  const h=harness();await h.settle();
  if(variant==='link'||variant==='disconnect'){h.setSpace({id:'remote/s',machine:'remote',folder:'/projects'});h.view.refresh(h.cx);await h.settle()}
  let a=repo('/projects/a'),lines=['+old'],head=HEAD;
  h.setBackend((p:any)=>p.command==='snapshot'?snapshot(p,a):preview(p,lines,{head:p.root.endsWith('/a')?head:HEAD}));
  h.view.select('/projects/a',h.cx);h.type('Draft');h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
  const old=h.view.context.diff,rows=h.view.rows,revision=old.contentRevision;
  lines=dense('discard me',128);const gate=pausePreparation(h);h.view.pick('/projects/a','same.txt',h.cx);await gate.entered;
  lines=['+replacement'];
  if(variant==='file'){h.view.pick('/projects/b','same.txt',h.cx)}
  if(variant==='root'){h.setRoots({'space-a':'/new-root'});h.setBackend((p:any)=>p.command==='snapshot'?response(p.folder,[]):preview(p,lines));h.view.refresh(h.cx)}
  if(variant==='head'){head='1'.repeat(40);a={...a,head};h.view.refresh(h.cx)}
  if(variant==='disconnect'){h.setConnected(false);h.view.refresh(h.cx)}
  if(variant==='link'){h.setLink('machine-2');h.view.refresh(h.cx)}
  if(variant==='close')h.view.close();
  await flush();gate.resume();await h.settle();
  expect(old.contentRevision).toBe(revision);
  if(variant==='disconnect'){expect(old.disposed).toBe(false);expect(old.phase).toBe('stale');expect(h.view.rows).toBe(rows)}
  else {
   expect(old.disposed).toBe(true);
   expect(h.view.rows.map((r:any)=>r.text)).toEqual(['file','head'].includes(variant)?['replacement']:[]);
  }
  expect(commits(h)).toHaveLength(0);
 }
});
test('a linked connection changed only during slicing cannot publish its earlier read',async()=>{
 const h=harness();await h.settle();h.setSpace({id:'remote/s',machine:'remote',folder:'/projects'});h.view.refresh(h.cx);await h.settle();
 let lines=['+old'];
 h.setBackend((p:any)=>p.command==='snapshot'?snapshot(p):preview(p,lines));
 h.view.pick('/projects/a','same.txt',h.cx);await h.settle();const old=h.view.context.diff;
 lines=dense('old link',128);const gate=pausePreparation(h);h.view.pick('/projects/a','same.txt',h.cx);await gate.entered;
 h.setLink('replacement-link');gate.resume();await h.settle();
 expect(old.disposed).toBe(true);expect(h.view.rows).toEqual([]);expect(h.view.open).toBeNull();expect(h.view.context.snapshot.phase).toBe('error');
});

test('first legal capped preview stays pending, then publishes every row and width together',async()=>{
 const h=harness();await h.settle();
 const lines=['@@ -1,1500 +1,1500 @@',...Array.from({length:1500},(_,i)=>'+'+String(i).padEnd(3999,'x'))];
 h.setBackend((p:any)=>p.command==='snapshot'?snapshot(p):preview(p,lines));
 const gate=pausePreparation(h);h.view.pick('/projects/a','same.txt',h.cx);await gate.entered;
 const lane=h.view.context.diff;expect(lane.phase).toBe('pending');expect(lane.good).toBeNull();
 expect(h.view.rows).toBe(EMPTY_DIFF.rows);expect(h.view.diffWidth).toBe(300);
 reset();h.view.render(h.cx);expect(built.some(e=>e.calls.some(([n,a]:any)=>n==='child'&&a[0]==='Diff: Reading…'))).toBe(true);
 gate.resume();await h.settle();expect(lane.phase).toBe('ready');expect(h.view.rows).toHaveLength(1501);
 expect(h.view.diffWidth).toBe(28050);expect(h.view.rows[1500].text).toBe(lines[1500].slice(1));
});
test('the synchronous publication fence rejects a scope replaced after the reader finished',async()=>{
 const h=harness();await h.settle();let lines=['+old'];
 h.setBackend((p:any)=>p.command==='snapshot'?snapshot(p):preview(p,lines));
 h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 const lane=h.view.context.diff,old=h.view.rows,rev=lane.contentRevision,change=lane.change;
 let changes=0;
 // Interpose exactly at the lane's final change transaction, after the
 // async reader's own last check. No actual host or Git access.
 lane.change=function(onChange:any,update:any){
  if(++changes===2)h.setRoots({'space-a':'/new-root'});
  return change.call(this,onChange,update);
 };
 lines=['+never publish'];h.view.pick('/projects/a','same.txt',h.cx);await h.settle();
 expect(changes).toBe(2);expect(lane.contentRevision).toBe(rev);expect(h.view.rows).toBe(old);
 h.setBackend((p:any)=>response(p.folder,[]));h.view.refresh(h.cx);await h.settle();
 expect(lane.disposed).toBe(true);expect(h.view.rows).toEqual([]);
});

test('Feature Changes groups files, shows full paths, and filters task contributions with history', async () => {
  const factory = () => element('div');
  const lists = new Map<string, any>();
  const v_virtual_list = (id: string, length: number, _height: number, key: any, rows: any) => {
    const list = element('v_virtual_list');
    lists.set(id, { list, key, materialize: () => rows({ start: 0, end: length }) });
    return list;
  };
  const path = 'services/app/very/long/parent/path/config.ts';
  const task = (id: number, root: string, status: string) => ({
    task: [root, id], created: id, ref: `TASK-${id}`, title: `Task ${id}`, feature: 'feature',
    root, base: 'integration', branch: `task/${id}`, files: [{ path, committed: true, working: false }], status,
    start: 'a'.repeat(40), head: 'b'.repeat(40),
  });
  const tasks = [task(1, '/fixture/backend', 'Merged'), task(2, '/fixture/backend', 'In progress'),
    task(3, '/fixture/ui', 'Ready')].map(t => ({ ...t, task: [t.root.split('/').pop(), t.created] }));
  const code = readFileSync(new URL('../mods/workspace-changes/feature-panel.js', import.meta.url), 'utf8')
    .replace(/^import[^\n]+\n/gm, '').replaceAll('export ', '');
  const { FeatureChanges } = new Function('api', `
    const {div,h_flex,v_flex,v_virtual_list,shared,theme,RefreshLane,DiffPreparation}=api;
    const TEXT={label:12},RADIUS={control:6,card:8},red=()=>"#f00";
    ${refreshView}
    ${code}
    return {FeatureChanges};
  `)({
    div: factory, h_flex: factory, v_flex: factory, v_virtual_list, RefreshLane, DiffPreparation, theme: () => ({}),
    shared: () => [{ id: 'feature', name: 'Roll out config', space: 'space' }],
  });
  const current = () => ({ key: 'space', space: { id: 'space' } });
  const view = new FeatureChanges(current);
  const pending: Promise<unknown>[] = [];
  const cx = { notify() {}, spawn: (fn: any) => pending.push(fn(cx)), sleep: () => Promise.resolve() };
  const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  view.read = async (command: string, scope: any) => command === 'feature-summary' ? { tasks, partial: false } :
    { task: scope.task, path: scope.path, basis: 'Working changes', commits: [['b'.repeat(40), 'Update config']],
      committed: ['+new config'], working: [], partial: false };
  const words = (rows: any[]): string[] => rows.flatMap(row => typeof row === 'string' ? [row] : words(row.kids));
  const render = () => { reset(); return view.render(cx, () => {}, factory); };
  render(); await settle(); render();
  const overview = lists.get('feature-changes-features');
  expect(words(overview.materialize())).toEqual(['Roll out config', '2 changed files · 2 repos']);
  handler(overview.list, 'on_item_click')!(overview.key(0), cx);
  await settle(); render();
  let files = lists.get('feature-changes-files');
  const rows = files.materialize();
  expect(words(rows)).toContain('task/1, task/2 → integration');
  expect(words(rows).filter(word => word === 'config.ts')).toHaveLength(2);
  expect(rows[1].calls).toContainEqual(['tooltip', [path]]);
  handler(byId('feature-changes-task-picker'), 'on_click')!({}, cx);
  render();
  handler(byId('feature-task-filter-["backend",2]'), 'on_click')!({}, cx);
  render();
  files = lists.get('feature-changes-files');
  expect(words(files.materialize())).toEqual(['backend · 1 changed file', 'task/2 → integration', 'config.ts',
    'services/app/very/long/parent/path', 'In progress']);
  handler(files.list, 'on_item_click')!(files.key(1), cx);
  await settle(); render();
  handler(byId('feature-file-history'), 'on_click')!({}, cx);
  expect(words([render()])).toContain('bbbbbbbb  Update config');
  expect(words([render()])).toContain('TASK-2 · task/2 · In progress');
});
