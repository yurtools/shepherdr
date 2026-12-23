// Actual native header/controller with inert inventories and IO. No live app,
// agent, task, permission or filesystem operation is reachable from this fixture.
import {beforeEach,expect,mock,test} from 'bun:test';
import {fakeHerdr} from '../../service/fake-herdr';
import {fakeGpuiKit,fakeGpuiBase,built,byId,handler} from '../../service/fake-gpui';
let summaryOmitted=false,allowRun=false;
let toasts:any[]=[];
let ps:any[],ts:any[],state:Map<string,any>,focus:any,commands:any[],next:string[];
const copy=(v:any)=>structuredClone(v);
mock.module('gpui-kit',()=>fakeGpuiKit());
mock.module('gpui-base',()=>fakeGpuiBase());
mock.module('herdr',()=>fakeHerdr({
  panes:()=>copy(ps),terminals:()=>ts.map(t=>{const out=copy(t);if(summaryOmitted){delete out.foreground;delete out.report;delete out.argv;}return out;}),spaces:()=>[{id:'space',name:'Fixture',machine:null,tabs:[{id:'tab',active:true}],active:true}],
  machines:()=>[{name:null,layout:'ready'}],focused:()=>copy(focus),props:()=>({pane:'pane'}),home:()=>'/fixture',
  theme:()=>new Proxy({},{get:()=>'#555555'}),
  shared:(k:string)=>copy(state.get(k)),setShared:(k:string,v:any)=>state.set(k,copy(v)),
  nextCommand:()=>next.length?Promise.resolve(next.shift()):new Promise(()=>{}),
  run:(...args:any[])=>{if(!allowRun)throw Error('TRIPWIRE live operation '+args[0]);commands.push(['run',...copy(args)]);},
  exec:(bin:string,args:string[])=>{if(bin==='sh'&&args[1]?.includes('SHEPHERDR_HOME'))return Promise.resolve({code:0,stdout:'{}'});throw Error('TRIPWIRE exec');},hc:()=>{throw Error('TRIPWIRE core');},
  notify:(value:any)=>toasts.push(copy(value)),agents:()=>[],
}));
const {default:Header}=await import('../../mods/pane-chat/main.js');
const {switchSource,requestNativeSwitch,switchState}=await import('../../mods/tabs-tasks/native-switch.js');
const {executePaneViewSwitch}=await import('../../mods/tabs-tasks/pane-view-controller.js');
const empty=()=>({version:1,source:'fixture-source',epoch:1,key:null,visible:false,terminal:null,mod:null});
const cx:any={notify(){},stop_propagation(){},spawn(fn:any){return fn(cx);},timer:{every(){},after(){}}};
beforeEach(()=>{
  summaryOmitted=false;allowRun=false;toasts=[];state=new Map([['addons.off',['autopilot']]]);commands=[];next=[];built.length=0;
  focus={space:'space',tab:'tab',pane:'pane'};
  ts=[{address:'agent',created_ms:10,pid:20,state:'live',foreground:{pid:21,name:'codex'},program:{key:'codex',agent:true,name:'Codex'},labels:{'herdr.chat':'pane'},report:{session_id:'session'}}];
  ps=[{pane:'pane',tab:'tab',mod:'chat',focused:true,presentation:empty()}];
});
function knownTerminal(companion=false){
  const p=ps[0];p.presentation={...empty(),key:'fixture-key',visible:true,terminal:'agent',epoch:2};
  if(companion){ts[0].labels['herdr.chat']='primary';state.set('workspace.companions',{extra:{pane:'pane',tab:'tab',terminal:'agent',mode:'chat'}});}
  switchState.rememberPresentation({pane:'pane',tab:'tab',key:'fixture-key',source:p.presentation.source,owner:switchState.stamp(ts[0])});
}
function admitted(mode:string){
  const source=switchSource('pane');expect(source).toBeTruthy();requestNativeSwitch(source,mode);
  const r=copy(state.get('workspace.native-switches').agent);r.phase='running';switchState.write(r);return r;
}
const read=async()=>({code:0,stdout:JSON.stringify(ts[0])});
const command=async(name:string,args:any)=>{
  commands.push([name,copy(args)]);const p=ps[0],v=p.presentation;
  expect(name).toBe('pane.view');expect(args.expectedEpoch).toBe(v.epoch);
  const content=args.content??{terminal:v.terminal,mod:v.mod};
  p.presentation={...v,key:args.key,epoch:v.epoch+1,visible:args.visible,terminal:content.terminal??null,mod:content.mod??null};
  return {ok:true,presentation:copy(p.presentation)};
};
function clickChat(){
  const h=Object.create(Header.prototype);h.draw(cx);
  const button=byId('ph-mode-pane-chat');expect(button).toBeTruthy();
  const click=handler(button,'on_click');expect(click).toBeFunction();click!({},cx);
  return h;
}
function featureHeader(mode:string) {
  const labels={'herdr.role':'feature','herdr.feature':'fixture-feature','herdr.coordinator.space':'space'};
  ts[0].labels=mode==='chat'?{...labels,'herdr.chat':'pane'}:labels;
  state.set('workspace.features',[{id:'fixture-feature',name:'Fixture Feature',space:'space',terminal:'agent',settings:{}}]);
  ps[0]={pane:'pane',tab:'tab',focused:false,presentation:empty(),...(mode==='chat'?{mod:'chat'}:{terminal:'agent'})};
}
function clickMode(mode:string) {
  Object.create(Header.prototype).draw(cx);
  const click=handler(byId(`ph-mode-pane-${mode}`),'on_click');
  expect(click).toBeFunction();
  click!({},cx);
}
for(const mode of ['chat','terminal'])test(`unfocused Feature header switches to ${mode} on the first click`,async()=>{
  featureHeader(mode==='chat'?'terminal':'chat');
  // Herdr can show a tab while a layout block owns keyboard focus.
  focus={space:'space',tab:'tab',pane:null};
  clickMode(mode);
  const queued=copy(state.get('workspace.native-switches')?.agent);
  expect(queued?.modeTo).toBe(mode);
  const r={...queued,phase:'running'};switchState.write(r);
  await executePaneViewSwitch(r,{read,command});
  expect(commands).toHaveLength(1);
  expect(commands[0][1]).toMatchObject({pane:'pane',focus:true,visible:true});
  expect(ps[0].pane).toBe('pane');
  expect(ps[0].presentation[mode==='chat'?'mod':'terminal']).toBe(mode==='chat'?'chat':'agent');
});
test('a Feature click may gain focus while its exact owner is verified',async()=>{
  featureHeader('terminal');
  // The tab is still visible, but there is no focused pane/window report yet.
  focus=null;
  clickMode('chat');
  const queued=copy(state.get('workspace.native-switches')?.agent);
  expect(queued?.modeTo).toBe('chat');
  const r={...queued,phase:'running'};switchState.write(r);
  await executePaneViewSwitch(r,{read:async()=>{
    focus={space:'space',tab:'tab',pane:'pane'};
    return read();
  },command});
  expect(commands).toHaveLength(1);
});
test('a different tab and an unfocused shortcut cannot admit a Feature switch',()=>{
  featureHeader('terminal');
  focus={space:'space',tab:'other',pane:'sibling'};
  clickMode('chat');
  expect(state.has('workspace.native-switches')).toBe(false);
  focus={space:'space',tab:'tab',pane:null};
  expect(()=>requestNativeSwitch(switchSource('pane'),'chat',{key:true})).toThrow();
  expect(state.has('workspace.native-switches')).toBe(false);
});
test('focus moving to another pane after the click refuses a pending Feature switch',async()=>{
  featureHeader('terminal');
  focus={space:'space',tab:'tab',pane:null};
  clickMode('chat');
  const r={...copy(state.get('workspace.native-switches')?.agent),phase:'running'};switchState.write(r);
  await expect(executePaneViewSwitch(r,{read:async()=>{
    focus={space:'space',tab:'tab',pane:'sibling'};
    return read();
  },command})).rejects.toThrow('Selection changed');
  expect(commands).toHaveLength(0);
});
test('covered Chat-base header exposes working return action and owner status',async()=>{
  knownTerminal();ts[0].status='working';clickChat();
  expect(built.some(el=>el.calls.some(([name,args]:any)=>name==='child'&&args[0]==='Working…'))).toBe(true);
  const r=copy(state.get('workspace.native-switches').agent);expect(r.modeTo).toBe('chat');r.phase='running';switchState.write(r);
  await executePaneViewSwitch(r,{read,command});
  expect(commands).toHaveLength(1);expect(ps[0].presentation.visible).toBe(false);expect(ps[0].mod).toBe('chat');
});
test('covered Chat-base keyboard toggle admits Chat return',async()=>{
  knownTerminal();next=['toggle'];const h=Object.create(Header.prototype);h.init({},cx);
  await Promise.resolve();await Promise.resolve();
  expect(state.get('workspace.native-switches').agent.modeTo).toBe('chat');
});
test('Chat-base companion returns through its existing pane without a shell',async()=>{
  knownTerminal(true);clickChat();
  const r=copy(state.get('workspace.native-switches').agent);expect(r.baseMode).toBe('chat');expect(r.shell).toBeNull();r.phase='running';switchState.write(r);
  await executePaneViewSwitch(r,{read,command});
  expect(ps[0].presentation.visible).toBe(false);expect(commands).toHaveLength(1);
  expect(state.get('workspace.companions').extra).toEqual({pane:'pane',tab:'tab',terminal:'agent',mode:'chat'});
});
test('exact Chat label changed during owner observation refuses before command',async()=>{
  const r=admitted('terminal');let observed=false;
  await expect(executePaneViewSwitch(r,{read:async()=>{observed=true;const out=await read();ts[0].labels['herdr.chat']='another-pane';return out;},command})).rejects.toThrow('Chat owner');
  expect(observed).toBe(true);expect(commands).toHaveLength(0);
});
test('a second live Chat owner appearing during observation refuses',async()=>{
  const r=admitted('terminal');
  await expect(executePaneViewSwitch(r,{read:async()=>{const out=await read();ts.push({...copy(ts[0]),address:'other',created_ms:30,pid:40});return out;},command})).rejects.toThrow('Chat owner');
  expect(commands).toHaveLength(0);
});
test('unknown retained key is not adopted or overwritten',()=>{
  knownTerminal();ps[0].presentation.key='foreign-key';expect(switchSource('pane')).toBeNull();
  clickChat();expect(state.has('workspace.native-switches')).toBe(false);expect(commands).toHaveLength(0);
});
test('ordinary shell header retains direct close action and has no Chat switch',()=>{
  ps[0]={pane:'pane',tab:'tab',terminal:'agent'};ts[0].program={key:'bash',shell:true,name:'Bash'};ts[0].labels={};
  const h=Object.create(Header.prototype);h.hovered=true;const closed:string[]=[];h.closePane=(pane:string)=>closed.push(pane);h.draw(cx);
  expect(byId('ph-mode-pane-chat')).toBeUndefined();
  handler(byId('ph-x-pane'),'on_click')!({},cx);expect(closed).toEqual(['pane']);expect(h.ending).not.toBe(true);
});

test('full owner verification remains usable when native summaries omit session fields',async()=>{
  summaryOmitted=true;ps[0]={pane:'pane',tab:'tab',terminal:'agent',presentation:empty()};ts[0].labels={};
  let r=admitted('chat');await executePaneViewSwitch(r,{read,command});switchState.remove(r);
  r=admitted('terminal');await executePaneViewSwitch(r,{read,command});
  expect(commands).toHaveLength(2);expect(ps[0].presentation.visible).toBe(false);
});
for(const field of ['session','foreground','account'])test(`known full ${field} survives omitted summary fields between toggles`,async()=>{
  summaryOmitted=true;ps[0]={pane:'pane',tab:'tab',terminal:'agent',presentation:empty()};ts[0].labels={};
  ts[0].argv=['env','CODEX_HOME=/fixture/profile','codex'];
  const first=admitted('chat');await executePaneViewSwitch(first,{read,command});switchState.remove(first);
  if(field==='session')ts[0].report.session_id='replacement-session';
  if(field==='foreground')ts[0].foreground.pid=99;
  if(field==='account')ts[0].argv=['env','CODEX_HOME=/fixture/other-profile','codex'];
  const second=admitted('terminal');
  await expect(executePaneViewSwitch(second,{read,command})).rejects.toThrow();
  expect(commands).toHaveLength(1);
});
test('previously absent full session metadata may become known without replacing the owner',async()=>{
  summaryOmitted=true;ps[0]={pane:'pane',tab:'tab',terminal:'agent',presentation:empty()};ts[0].labels={};delete ts[0].report;
  let r=admitted('chat');await executePaneViewSwitch(r,{read,command});switchState.remove(r);
  ts[0].report={session_id:'first-known-session'};
  r=admitted('terminal');await executePaneViewSwitch(r,{read,command});switchState.remove(r);
  expect(commands).toHaveLength(2);
  ts[0].report.session_id='changed-known-session';r=admitted('chat');
  await expect(executePaneViewSwitch(r,{read,command})).rejects.toThrow();expect(commands).toHaveLength(2);
});
test('retained header callback cannot replay after a presentation epoch changes',()=>{
  knownTerminal();const h=Object.create(Header.prototype);h.draw(cx);const click=handler(byId('ph-mode-pane-chat'),'on_click')!;
  ps[0].presentation={...ps[0].presentation,epoch:3,visible:false};click({},cx);
  expect(state.has('workspace.native-switches')).toBe(false);expect(commands).toHaveLength(0);
});
test('retained companion callback refuses a changed binding',()=>{
  knownTerminal(true);const h=Object.create(Header.prototype);h.draw(cx);const click=handler(byId('ph-mode-pane-chat'),'on_click')!;
  state.set('workspace.companions',{extra:{...state.get('workspace.companions').extra,terminal:'replacement'}});click({},cx);
  expect(state.has('workspace.native-switches')).toBe(false);expect(commands).toHaveLength(0);
});

for(const role of ['feature','worker'])test(`visible retained Chat cannot close its ${role} Feature terminal through either header path`,()=>{
  ts[0].labels={'herdr.role':role,'herdr.feature':'fixture-feature'};
  ps[0]={pane:'pane',tab:'tab',terminal:'agent',presentation:{...empty(),key:'fixture-key',visible:true,mod:'chat'}};
  const h=Object.create(Header.prototype),owner=copy(ts[0]);
  h.closeChat('pane');h.closePane('pane');
  expect(commands).toEqual([]);expect(ts[0]).toEqual(owner);expect(ps).toHaveLength(1);
  expect(toasts).toHaveLength(2);expect(toasts.every(t=>t.title==='Open Terminal before closing this pane')).toBe(true);
});
test('ordinary Feature Terminal close keeps its existing source-pane behavior',()=>{
  allowRun=true;ts[0].labels={'herdr.role':'feature','herdr.feature':'fixture-feature'};
  ps[0]={pane:'pane',tab:'tab',terminal:'agent',presentation:empty()};
  Object.create(Header.prototype).closePane('pane');
  expect(commands).toEqual([['run','pane.close',{pane:'pane'}]]);expect(toasts).toEqual([]);
});
test('retained Chat companion closes only its shell view and keeps the Feature owner',()=>{
  allowRun=true;ts[0].labels={'herdr.role':'feature','herdr.feature':'fixture-feature'};
  ps[0]={pane:'pane',tab:'tab',terminal:'display-shell',presentation:{...empty(),key:'fixture-key',visible:true,mod:'chat'}};
  state.set('workspace.companions',{extra:{pane:'pane',tab:'tab',terminal:'agent',mode:'terminal'}});
  const owner=copy(ts[0]);Object.create(Header.prototype).closeChat('pane');
  expect(commands).toEqual([['run','pane.close',{pane:'pane'}]]);expect(ts[0]).toEqual(owner);
  expect(state.get('workspace.companions')).toEqual({});expect(toasts).toEqual([]);
});
async function interruptedView(){
  const r=admitted(ps[0].mod==='chat'?'terminal':'chat');
  await expect(executePaneViewSwitch(r,{read,command:async()=>({code:1,stdout:''})})).rejects.toThrow();
  const pending={...copy(state.get('workspace.native-switches').agent),retry:true};switchState.write(pending);return pending;
}
for(const base of ['chat','terminal'])test(`explicit retry retires only an invalidated empty ${base} receipt, then a second click may switch`,async()=>{
  if(base==='terminal'){ps[0]={pane:'pane',tab:'tab',terminal:'agent',presentation:empty()};ts[0].labels={};}
  const old=await interruptedView(),before=copy({ps,ts});
  switchState.write({...old,phase:'uncertain',retry:false});
  ps[0].presentation={...empty(),source:'new-ui-generation'};
  expect(requestNativeSwitch(switchSource('pane'),base==='chat'?'terminal':'chat')).toBe(true);
  const r=copy(state.get('workspace.native-switches').agent);expect(r.nonce).toBe(old.nonce);expect(r.retry).toBe(true);expect(r.presentation.source).toBe(old.presentation.source);
  r.phase='running';switchState.write(r);
  expect(await executePaneViewSwitch(r,{read,command})).toEqual({reconciled:true});
  expect(commands).toHaveLength(0);expect(ts).toEqual(before.ts);expect(ps[0].mod).toBe(before.ps[0].mod);expect(ps[0].terminal).toBe(before.ps[0].terminal);
  switchState.remove(r);const fresh=admitted(base==='chat'?'terminal':'chat');await executePaneViewSwitch(fresh,{read,command});
  expect(commands).toHaveLength(1);expect(commands[0][1].source).toBe('new-ui-generation');
});
test('same-source advanced empty epoch invalidates an old expectedEpoch without replay',async()=>{
  const r=await interruptedView();ps[0].presentation={...empty(),epoch:r.presentation.epoch+2};
  expect(await executePaneViewSwitch(r,{read,command})).toEqual({reconciled:true});expect(commands).toHaveLength(0);
});
for(const invalid of ['same-receipt','lower-epoch','missing-source','foreign-key','visible-empty','residual-terminal','residual-mod'])test(`explicit retry refuses ${invalid} as proof of dead native CAS`,async()=>{
  const r=await interruptedView();ps[0].presentation={...empty(),source:'new-ui-generation'};
  if(invalid==='same-receipt')ps[0].presentation=copy(r.presentation);
  if(invalid==='lower-epoch')ps[0].presentation={...empty(),epoch:r.presentation.epoch-1};
  if(invalid==='missing-source')ps[0].presentation.source=null;
  if(invalid==='foreign-key')Object.assign(ps[0].presentation,{key:'foreign',terminal:'agent',visible:true});
  if(invalid==='visible-empty')ps[0].presentation.visible=true;
  if(invalid==='residual-terminal')ps[0].presentation.terminal='agent';
  if(invalid==='residual-mod')ps[0].presentation.mod='chat';
  await expect(executePaneViewSwitch(r,{read,command})).rejects.toThrow();expect(commands).toHaveLength(0);
});
for(const missing of ['retry','full'])test(`invalidated empty receipt cannot retire without original ${missing} authority`,async()=>{
  const r=await interruptedView();delete r[missing];switchState.write(r);ps[0].presentation={...empty(),source:'new-ui-generation'};
  let reads=0;
  await expect(executePaneViewSwitch(r,{read:async()=>{reads++;return read();},command})).rejects.toThrow();
  expect(commands).toHaveLength(0);if(missing==='full')expect(reads).toBe(0);
});
for(const change of ['creation','foreground','session','chat-link','base','selection'])test(`fresh UI receipt cannot retire if ${change} changes during owner verification`,async()=>{
  const r=await interruptedView();ps[0].presentation={...empty(),source:'new-ui-generation'};
  await expect(executePaneViewSwitch(r,{read:async()=>{
    const observed=await read();
    if(change==='creation')ts[0].created_ms++;
    if(change==='foreground')ts[0].foreground.pid++;
    if(change==='session')ts[0].report.session_id='other-session';
    if(change==='chat-link')ts[0].labels['herdr.chat']='other-pane';
    if(change==='base')ps[0].mod='other-mod';
    if(change==='selection')focus.tab='another-tab';
    return observed;
  },command})).rejects.toThrow();expect(commands).toHaveLength(0);
});
test('fresh UI receipt cannot retire an issued Feature intent after its slot changes',async()=>{
  ts[0].labels={'herdr.chat':'pane','herdr.role':'feature','herdr.feature':'fixture-feature','herdr.coordinator.space':'space'};
  state.set('workspace.features',[{id:'fixture-feature',space:'space',terminal:'agent',settings:{}}]);
  state.set('coordinator.slots',{'feature-fixture-feature':{feature:'fixture-feature',space:'space',pane:'pane',tab:'tab',folder:'/fixture'}});
  const r=await interruptedView();ps[0].presentation={...empty(),source:'new-ui-generation'};
  await expect(executePaneViewSwitch(r,{read:async()=>{const out=await read();state.get('coordinator.slots')['feature-fixture-feature'].pane='different-pane';return out;},command})).rejects.toThrow();
  expect(commands).toHaveLength(0);
});
test('retained Chat header and switch use the base owner before an unrelated stale Chat label',()=>{
  ts[0].labels={};ts[0].status='working';
  ps[0]={pane:'pane',tab:'tab',terminal:'agent',presentation:{...empty(),key:'fixture-key',visible:true,mod:'chat'}};
  switchState.rememberPresentation({pane:'pane',tab:'tab',key:'fixture-key',source:ps[0].presentation.source,owner:switchState.stamp(ts[0]),verified:switchState.stamp(ts[0])});
  ts.unshift({...copy(ts[0]),address:'stale-agent',created_ms:30,pid:40,status:'blocked',labels:{'herdr.chat':'pane'}});
  const h=Object.create(Header.prototype);h.draw(cx);
  const hasText=(text:string)=>built.some(el=>el.calls.some(([name,args]:any)=>name==='child'&&args[0]===text));
  expect(hasText('Working…')).toBe(true);expect(hasText('Needs you')).toBe(false);
  const terminal=byId('ph-mode-pane-terminal');expect(terminal).toBeTruthy();handler(terminal,'on_click')!({},cx);
  expect(state.get('workspace.native-switches').agent.owner.address).toBe('agent');
  expect(state.get('workspace.native-switches')['stale-agent']).toBeUndefined();expect(commands).toHaveLength(0);
});
