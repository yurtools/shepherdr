import {beforeEach,expect,mock,test} from 'bun:test';
import {fakeHerdr} from '../../service/fake-herdr';
import {paneMode,paneTerminal,chatForTerminal} from '../../lib/pane-presentation.js';
let ps:any[],ts:any[],state:Map<string,any>,focus:any,commands:any[];
const copy=(v:any)=>structuredClone(v);
mock.module('herdr',()=>fakeHerdr({panes:()=>copy(ps),terminals:()=>copy(ts),spaces:()=>[{id:'space',machine:null,tabs:[{id:'tab'}]}],machines:()=>[{name:null,layout:'ready'}],focused:()=>copy(focus),shared:(k:string)=>copy(state.get(k)),setShared:(k:string,v:any)=>state.set(k,copy(v))}));
const {switchSource,requestNativeSwitch,switchState}=await import('../../mods/tabs-tasks/native-switch.js');
const {executePaneViewSwitch}=await import('../../mods/tabs-tasks/pane-view-controller.js');
const empty=()=>({version:1,source:'exact-source',epoch:1,key:null,visible:false,terminal:null,mod:null});
beforeEach(()=>{
  state=new Map();commands=[];focus={space:'space',tab:'tab',pane:'pane'};
  ts=[{address:'agent',created_ms:10,pid:20,state:'live',foreground:{pid:21,name:'codex'},program:{key:'codex'},labels:{},report:{session_id:'session'}}];
  ps=[{pane:'pane',tab:'tab',terminal:'agent',presentation:empty()}];
});
const read=async()=>({code:0,stdout:JSON.stringify(ts[0])});
const admit=(mode:string)=>{const source=switchSource('pane');expect(source).toBeTruthy();requestNativeSwitch(source,mode);const r=copy(state.get('workspace.native-switches').agent);r.phase='running';switchState.write(r);return r;};
const command=async(name:string,args:any)=>{
  commands.push([name,copy(args)]);const p=ps[0],v=p.presentation;
  expect(name).toBe('pane.view');expect(args.expectedEpoch).toBe(v.epoch);expect(args.source).toBe(v.source);
  const content=args.content??{terminal:v.terminal,mod:v.mod};
  p.presentation={...v,key:args.key,epoch:v.epoch+1,visible:args.visible,terminal:content.terminal??null,mod:content.mod??null};
  return {ok:true,presentation:copy(p.presentation)};
};
test('effective display leaves base identity untouched in both directions',()=>{
  ps[0].presentation={...empty(),key:'k',visible:true,mod:'chat'};
  expect(paneMode(ps[0])).toBe('chat');expect(paneTerminal(ps[0])).toBeNull();
  expect(chatForTerminal(ps,'agent')).toHaveLength(1);expect(ps[0].terminal).toBe('agent');
  ps[0]={pane:'pane',tab:'tab',mod:'chat',presentation:{...empty(),key:'k',visible:true,terminal:'agent'}};
  expect(paneMode(ps[0])).toBe('terminal');expect(paneTerminal(ps[0])).toBe('agent');
  expect(chatForTerminal(ps,'agent','pane')).toHaveLength(0);
});
test('retained round trip uses exactly pane.view, no structural/core write',async()=>{
  let r=admit('chat');await executePaneViewSwitch(r,{read,command});switchState.remove(r);
  expect(paneMode(ps[0])).toBe('chat');expect(commands[0][1].content.props.presentationMount).toEqual({kind:'pane',pane:'pane',tab:'tab',key:ps[0].presentation.key,alternate:true});
  r=admit('terminal');await executePaneViewSwitch(r,{read,command});switchState.remove(r);
  expect(commands).toHaveLength(2);expect(commands[1][1].content).toBeUndefined();expect(ps).toHaveLength(1);expect(paneMode(ps[0])).toBe('terminal');expect(ts[0].labels).toEqual({});
});
test('Chat base retains label and returns by hiding alternate Terminal',async()=>{
  ps[0]={pane:'pane',tab:'tab',mod:'chat',presentation:empty()};ts[0].labels={'herdr.chat':'pane'};
  let r=admit('terminal');await executePaneViewSwitch(r,{read,command});switchState.remove(r);
  expect(commands[0][1].content).toEqual({terminal:'agent'});
  r=admit('chat');await executePaneViewSwitch(r,{read,command});
  expect(ps[0].mod).toBe('chat');expect(ts[0].labels['herdr.chat']).toBe('pane');expect(ps[0].presentation.visible).toBe(false);
});
test('known source, session, selection and foreground changes refuse before native command',async()=>{
  for(const change of [()=>ps[0].presentation.source='reused',()=>ts[0].report.session_id='new',()=>focus.tab='other',()=>ts[0].foreground.name='bash']){
    const old=copy({ps,ts,focus});const r=admit('chat');change();
    await expect(executePaneViewSwitch(r,{read,command})).rejects.toThrow();expect(commands).toHaveLength(0);
    ps=old.ps;ts=old.ts;focus=old.focus;state.clear();
  }
});
test('lost acknowledgement is reconciled by receipt and never dispatched twice',async()=>{
  const r=admit('chat');await expect(executePaneViewSwitch(r,{read,command:async(n,a)=>{await command(n,a);return {code:1,stdout:''};}})).rejects.toThrow();
  const pending=copy(state.get('workspace.native-switches').agent);
  await executePaneViewSwitch(pending,{read,command});expect(commands).toHaveLength(1);
});
test('unknown completion without exact receipt never replays',async()=>{
  const r=admit('chat');await expect(executePaneViewSwitch(r,{read,command:async()=>({code:1,stdout:''})})).rejects.toThrow();
  const pending=copy(state.get('workspace.native-switches').agent);
  await expect(executePaneViewSwitch(pending,{read,command})).rejects.toThrow();expect(commands).toHaveLength(0);
});
test('coordinator and Worker keep verified role/slot rather than Feature ancestry',async()=>{
  for(const role of ['coordinator','worker']){
    ps[0].presentation=empty();ts[0].labels={'herdr.role':role,'herdr.chat.slot':'slot','herdr.feature':'parent-feature'};state.clear();
    const r=admit('chat');await executePaneViewSwitch(r,{read,command});const props=commands.at(-1)[1].content.props;
    expect(props.role).toBe(role);expect(props.slot).toBe('slot');expect(props.thread).toBeUndefined();expect(props.featureRecord).toBeUndefined();
  }
});
test('unsupported host uses legacy source and malformed supported receipt refuses',()=>{
  delete ps[0].presentation;expect(switchSource('pane').presentation).toBeUndefined();
  ps[0].presentation={...empty(),epoch:'bad'};expect(switchSource('pane')).toBeNull();
});

test('voice busy refuses cover before native dispatch and stale receipt does not block',async()=>{
  ps[0]={pane:'pane',tab:'tab',mod:'chat',presentation:empty()};ts[0].labels={'herdr.chat':'pane'};
  state.set('chat.presentation.voice',{pane:{...empty(),busy:true}});
  const r=admit('terminal');await expect(executePaneViewSwitch(r,{read,command})).rejects.toThrow('voice');expect(commands).toHaveLength(0);
  state.set('chat.presentation.voice',{pane:{...empty(),source:'old',busy:true}});
  await executePaneViewSwitch(r,{read,command});expect(commands).toHaveLength(1);
});

test('visible companion Chat prevents native hand-back even over its display shell',()=>{
  ps[0].terminal='display-shell';ps[0].presentation={...empty(),key:'k',visible:true,mod:'chat'};
  expect(chatForTerminal(ps,'agent',null,true,{c:{pane:'pane',tab:'tab',mode:'terminal',terminal:'agent'}})).toHaveLength(1);
  expect(chatForTerminal(ps,'other',null,true,{c:{pane:'pane',tab:'tab',mode:'terminal',terminal:'agent'}})).toHaveLength(0);
});

test('known native refusal settles only an exact unchanged receipt',async()=>{
  const r=admit('chat');
  await expect(executePaneViewSwitch(r,{read,command:async()=>({ok:false,error:'mod failed to load',presentation:copy(ps[0].presentation)})})).rejects.toThrow('refused');
  expect(state.get('workspace.native-switches').agent.placement).toBeNull();expect(commands).toHaveLength(0);
  await expect(executePaneViewSwitch(r,{read,command:async()=>({ok:false,error:'mod failed',presentation:{...copy(ps[0].presentation),epoch:99}})})).rejects.toThrow();
  expect(state.get('workspace.native-switches').agent.placement).toBe('issued');
});

test('explicit observation can retire a prior UI generation but never replay it',async()=>{
  const r=admit('chat');await expect(executePaneViewSwitch(r,{read,command:async()=>({code:1,stdout:''})})).rejects.toThrow();
  const pending={...copy(state.get('workspace.native-switches').agent),retry:true};ps[0].presentation={...empty(),source:'fresh-ui-generation'};
  expect(await executePaneViewSwitch(pending,{read,command})).toEqual({reconciled:true});expect(commands).toHaveLength(0);
  ps[0].presentation={...empty(),source:null};await expect(executePaneViewSwitch(pending,{read,command})).rejects.toThrow();
  ps[0].presentation={...empty(),source:'fresh-ui-generation',key:'foreign',mod:'chat',visible:true};
  await expect(executePaneViewSwitch(pending,{read,command})).rejects.toThrow();expect(commands).toHaveLength(0);
});
