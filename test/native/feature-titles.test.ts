import { soleGeometry } from "../fixtures/native-switch-geometry";
import {beforeEach,expect,mock,test} from 'bun:test';
import {fakeHerdr} from '../../service/fake-herdr';
import {fakeGpuiKit,fakeGpuiBase,built,byId} from '../../service/fake-gpui';
let catalog:any,focusPane:string,tick:any;
let ps:any[],ts:any[],ss:any[],state:Map<string,any>,actions:any[],viewProps:any,reads:Record<string,number>,work:Promise<any>[];
mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase());
mock.module('herdr',()=>fakeHerdr({
 spaces:()=>{reads.spaces++;return ss.map(s=>({...s,tabs:s.tabs.map((t:any)=>({...t,panes:ps.filter(p=>p.tab===t.id).length}))}));},panes:()=>{reads.panes++;return ps;},terminals:()=>{reads.terminals++;return ts;},machines:()=>[{name:null,layout:"ready"}],agents:()=>[],
 shared:(k:string)=>state.get(k),setShared:(k:string,v:any)=>state.set(k,v),props:()=>viewProps,
 theme:()=>new Proxy({},{get:()=> '#444444'}),settings:()=>({zoom:1}),layout:()=>({}),window:()=>({platform:'linux'}),home:()=>'/fixture',
 focused:()=>({pane:focusPane,tab:'tab',space:'space'}),run:(...a:any[])=>actions.push(a),openOverlay:(p:any)=>actions.push(['overlay',p]),closeOverlay:()=>{},
 hc:async(args:string[])=>{actions.push(['hc',args]);if(args[0]==='get')return {code:0,stdout:JSON.stringify(ts[0])};if(args[0]==='label')for(const label of args.slice(2)){const i=label.indexOf('=');ts[0].labels[label.slice(0,i)]=label.slice(i+1);}return {code:0,stdout:'{}'};},
 exec:async(bin:string,args:string[])=>{
  if(bin==='sh')return {code:0,stdout:'{}'};
  const cmd=args[1];actions.push([cmd,args]);
  if(bin==='python3'){
   if(cmd==='feature-update')catalog={...catalog,...JSON.parse(args[2])};
   return {code:0,stdout:JSON.stringify(catalog)};
  }
  if(cmd==='pane.split'){ps.push({pane:'replacement-chat',mod:'chat',tab:'tab'});focusPane='replacement-chat';return {code:0,stdout:'{"pane":"replacement-chat"}'};}
  if(cmd==='terminal.keep'){ps.push({pane:'replacement-terminal',terminal:'fixture-agent',tab:'tab'});focusPane='replacement-terminal';return {code:0,stdout:'{"pane":"replacement-terminal"}'};}
  if(cmd==='terminal.park')ps=ps.filter(p=>!p.terminal);
  if(cmd==='pane.close')ps=ps.filter(p=>p.pane!==JSON.parse(args[2]).pane);
  return {code:0,stdout:'{}'};
 }
}));
const S=await import('../../mods/tabs-tasks/native-switch-controller.js');
const {default:Tabs}=await import('../../mods/tabs-tasks/main.js');
const {default:Pane}=await import('../../mods/pane-chat/main.js');
const {default:Prompt}=await import('../../mods/prompt-chat/main.js');
const {renameTab}=await import('../../mods/tabs-tasks/coordinator.js');
const rec={id:'fixture-feature',space:'space',name:'Feature tab title consistency',folder:'/fixture'};
beforeEach(()=>{
 ss=[{id:'space',active:true,tabs:[{id:'tab',active:true,name:'t55',named:false}]}];ps=[{pane:'chat',mod:'chat',tab:'tab'}];
 ts=[{address:'fixture-agent',state:'live',created_ms:1,pid:10,keep:true,foreground:{pid:11,name:'codex'},program:{agent:true,name:'Codex'},status:'idle',labels:{'herdr.role':'feature','herdr.feature':rec.id,'herdr.coordinator.space':'space','herdr.chat':'chat'}}];
 state=new Map<string,any>([['workspace.features',[rec]],['addons.off',['autopilot']],['counts.red',false],['counts.green',false]]);
 catalog={...rec};focusPane='chat';actions=[];viewProps={pane:'chat'};reads={spaces:0,panes:0,terminals:0};work=[];built.length=0;
});
const text=(e:any):string=>typeof e==='string'?e:(e?.kids??[]).map(text).join(' ');
function drawTabs(){built.length=0;const v:any=Object.create(Tabs.prototype);v.syncPanel=()=>{};v.render(cx);return text(byId('tab-tab'));}
const cx:any={notify(){},spawn:(f:any)=>{const p=Promise.resolve(f(cx));work.push(p);return p;},timer:{after(){},every(_ms:number,f:any){tick=()=>f(cx);}},sleep:async()=>{}};
test('the real tab and pane render methods agree through host title, status and program changes without render-time renames',()=>{
 for(const name of ['t55','Codex','tb3','Manual host drift'])for(const status of ['idle','working','blocked','done']) {
  ss[0].tabs[0].name=name;ts[0].status=status;ts[0].program.name=status==='working'?'Working CLI':'Codex';
  reads={spaces:0,panes:0,terminals:0};expect(drawTabs()).toContain(rec.name);
  expect(reads).toEqual({spaces:1,panes:1,terminals:1});
  built.length=0;const v:any=Object.create(Pane.prototype);expect(text(v.render(cx))).toContain(rec.name);
 }
 expect(actions.filter(a=>a[0]==='tab.rename'||a[0]==='feature-update')).toEqual([]);
});
test('ordinary manual names, terminal addresses and automatic program naming keep their existing meanings',()=>{
 ts[0].labels={'herdr.chat':'chat'};
 for(const [name,expected] of [['t55','t55'],['Codex','Codex'],['My shell','My shell'],['tb3','Terminal']]) {
  ss[0].tabs[0].name=name;expect(drawTabs().trim()).toBe(expected);
 }
 ts[0].labels={'herdr.chat':'chat','herdr.feature':rec.id,'herdr.task':'JOB-1'};ss[0].tabs[0].name='Worker name';expect(drawTabs()).toContain('Worker name');
});
test('Chat/Terminal swaps retain feature slot and props so a recreated chat remains resumable',async()=>{
 state.set('coordinator.slots',{[`feature-${rec.id}`]:{...rec,feature:rec.id,tab:'tab',pane:'chat'}});
 const original=structuredClone(ts[0]);state.set('pending-approval',{terminal:original.address,id:'still-open'});
 const v:any=Object.create(Pane.prototype);S.watchNativeSwitches(cx,(e:any)=>{throw e;},{tabGeometry:async()=>soleGeometry(ps.filter(p=>p.tab==="tab").map(p=>p.pane)),workspaceCall:async(cmd:string,p:any)=>{if(cmd==='feature-update')catalog={...catalog,...p};return catalog;}});v.toTerminal('chat',cx);tick();await Promise.all(work);
 expect(state.get('coordinator.slots')[`feature-${rec.id}`]).toMatchObject({pane:'replacement-terminal',tab:'tab',feature:rec.id});
 viewProps={pane:'replacement-terminal'};expect(text(v.render(cx))).toContain(rec.name);expect(drawTabs()).toContain(rec.name);
 v.toChat(ps[0],cx);tick();await Promise.all(work);
 const split=actions.find(a=>a[0]==='pane.split');const props=JSON.parse(split[1][2]).props;
 expect(props).toMatchObject({feature:rec.id,role:'feature',slot:`feature-${rec.id}`,featureRecord:rec});
 expect(state.get('coordinator.slots')[`feature-${rec.id}`]).toMatchObject({pane:'replacement-chat',tab:'tab'});
 expect(ts[0].address).toBe(original.address);expect(ts[0].labels['herdr.feature']).toBe(original.labels['herdr.feature']);
 expect(state.get('pending-approval')).toEqual({terminal:original.address,id:'still-open'});
 expect(actions.some(a=>a[0]==='terminal.kill'||(a[0]==='hc'&&a[1][0]==='run'))).toBe(false);
 ts=[];viewProps={pane:'replacement-chat'};expect(text(v.render(cx))).toContain(rec.name);expect(drawTabs()).toContain(rec.name);
});
test('Rename edits the durable feature while an ordinary tab still uses the host rename command',()=>{
 renameTab(ss[0].tabs[0]);viewProps=actions.at(-1)[1].props;expect(viewProps).toMatchObject({title:'Rename feature',feature:rec.id,value:rec.name});
 const p:any=Object.create(Prompt.prototype);p.text='New feature title';p.submit();expect(state.get('workspace.feature.request').rename).toEqual({id:rec.id,space:rec.space,name:'New feature title'});
 ts[0].labels={};state.set('coordinator.slots',{});actions=[];renameTab(ss[0].tabs[0]);viewProps=actions.at(-1)[1].props;
 expect(viewProps.title).toBe('Rename tab');p.text='Manual tab';p.submit();expect(actions.at(-1)).toEqual(['tab.rename',{id:'tab',name:'Manual tab'}]);
});

test('native + and direct dialog refuse linked creation; local owner-native rows cannot enter legacy launch',async()=>{
 const {startFeature,openFeature,nativeRemoteFeatures}=await import('../../mods/workspace-launchers/features.js');
 const {queueNativeFeature}=await import('../../mods/workspace-launchers/native-feature-routing.js');
 const {default:Launchers}=await import('../../mods/workspace-launchers/main.js');
 const linked={id:'alpha/space',machine:'alpha',name:'Peer twin',folder:rec.folder,tabs:[],active:true};
 ss.push(linked);ss[0].active=false;
 startFeature(linked);
 const dialog:any=Object.create(Launchers.prototype);dialog.mode='feature';dialog.space=linked.id;dialog.fields={name:{value:()=>rec.name}};
 dialog.save(cx);
 expect(dialog.error).toContain('local spaces only');
 expect(()=>queueNativeFeature({type:'create',scope:{machine:'alpha',owner:'core-alpha',space:'space'},name:'No launch'})).toThrow('local spaces only');
 expect(()=>nativeRemoteFeatures()).toThrow('local spaces only');
 await expect(openFeature({...rec,creation:'owner-native-digest'})).rejects.toThrow('local spaces only');
 expect(state.get('workspace.feature.request')).toBeUndefined();
 expect(actions).toEqual([]);
 // A local legacy Feature + still opens its own dialog.
 startFeature(ss[0]);
 expect(actions.at(-1)).toMatchObject(['overlay',{props:{mode:'feature',space:rec.space}}]);
});
