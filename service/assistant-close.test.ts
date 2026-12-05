import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../lib/coordinator.js',import.meta.url),'utf8');
function fn(name:string){const a=source.indexOf(`export function ${name}(`);if(a<0)throw Error(name);return source.slice(a,source.indexOf('\n}',a)+2).replace('export ','');}
function fixture(){
 let assistant=true,coord:any=null,workers:any[]=[],ps:any[]=[{pane:'assistant-pane',tab:'assistant'}];
 const calls:any[]=[];let ss:any[]=[{id:'space',tabs:[{id:'assistant'}]}];
 const api=new Function('nativeFeatureTab','queueNativeFeature','toast','coordinatorIn','workersOf','openOverlay','isCoordinatorTab','hideAssistant','allSpaces','closeSpace','run','panes','terminals','chatPane',fn('closeTab')+'\n'+fn('closeAssistantPane')+'\nreturn {closeTab,closeAssistantPane};')(
  ()=>null,()=>{throw Error('feature dispatch');},()=>{},()=>coord,()=>workers,(o:any)=>calls.push(['dialog',o.props]),()=>assistant,(...args:any[])=>calls.push(['assistant',...args]),()=>ss,(id:string)=>calls.push(['space',id]),(...args:any[])=>calls.push(['run',...args]),()=>ps,()=>[],()=>null);
 return{api,calls,setCoord(c:any){coord=c;},setWorkers(w:any[]){workers=w;},setPanes(p:any[]){ps=p;},ordinary(){assistant=false;},sibling(){ss[0].tabs.push({id:'other'});}};
}
test('lazy and live last Assistant tab both use space-preserving closure',()=>{
 for(const coord of [null,{address:'agent'}]){const h=fixture();h.setCoord(coord);h.api.closeTab('assistant');expect(h.calls).toEqual([['assistant','assistant',coord]]);}
});
test('hiding preserves live workers; explicit ordinary space close is unchanged',()=>{
 const h=fixture();h.setCoord({address:'agent'});h.setWorkers([{}]);h.api.closeTab('assistant');expect(h.calls).toEqual([['assistant','assistant',{address:'agent'}]]);
 const other=fixture();other.ordinary();other.api.closeTab('assistant');expect(other.calls).toEqual([['space','space']]);
});
test('only the last Assistant pane redirects; split-pane and ordinary-pane closure keep their scope',()=>{
 const h=fixture();expect(h.api.closeAssistantPane('assistant-pane')).toBe(true);expect(h.calls[0][0]).toBe('assistant');
 h.setPanes([{pane:'assistant-pane',tab:'assistant'},{pane:'extra',tab:'assistant'}]);expect(h.api.closeAssistantPane('assistant-pane')).toBe(false);
 expect(h.api.closeAssistantPane('gone')).toBe(false);h.ordinary();h.setPanes([{pane:'assistant-pane',tab:'assistant'}]);expect(h.api.closeAssistantPane('assistant-pane')).toBe(false);
});
test('native and web Assistant close entry points retain the space-preserving policy',()=>{
 const pane=readFileSync(new URL('../mods/pane-chat/main.js',import.meta.url),'utf8');
 const menu=readFileSync(new URL('../mods/menu-tasks/main.js',import.meta.url),'utf8');
 const keys=JSON.parse(readFileSync(new URL('../keys.json',import.meta.url),'utf8'));
 expect(keys.global['alt-escape']).toBe('pane-chat.close');
 expect(pane).toContain('if (closeAssistantPane(chat)) return;');expect(pane).toContain('if (!closeAssistantPane(pane))');expect(menu).toContain('!closeAssistantPane(it[2].pane)');
 const web=readFileSync(new URL('../web/plugins/coordinators/client.tsx',import.meta.url),'utf8');expect(web).toContain('if (!many && !tab.assistant) return openCloseSpace(place)');
});

test('web close dispatches hide for the live Assistant and keeps last lazy Assistant space',async()=>{
 const web=readFileSync(new URL('../web/plugins/coordinators/client.tsx',import.meta.url),'utf8');
 const a=web.indexOf('async function closeTab('),body=new Bun.Transpiler({loader:'tsx'}).transformSync(web.slice(a,web.indexOf('\n}',a)+2));
 const calls:any[]=[];
 const close=new Function('act','getState','setUI','barTabs','assistantOpen','openCloseSpace','failed',body+'\nreturn closeTab;')(
  async(b:any)=>{calls.push(b);return{}},()=>({ui:{}}),()=>{},()=>[{assistant:true}],()=>true,()=>calls.push('space-close'),()=>()=>{});
 await close({}, {id:'space',assistantTab:{live:true}}, {assistant:true,id:'assistant'});
 expect(calls).toEqual([{type:'assistant-hide',place:'space'}]);calls.length=0;
 await close({}, {id:'space',assistantTab:{live:false}}, {assistant:true,id:'lazy'});
 expect(calls).toEqual([{type:'tab-close',tab:'lazy'}]);
});

test('service hide uses qualified owner tab and never passes worker-end modes as a pane',async()=>{
 const service=readFileSync(new URL('../service/actions.ts',import.meta.url),'utf8');
 const a=service.indexOf('  if ((b?.type === "assistant-close"');
 const block=service.slice(a,service.indexOf('  if (b?.type === "held-now"',a));
 // Match the next branch independent of its grouped condition.
 const end=service.indexOf('  if ((b?.type === "held-now"',a);
 const js=new Bun.Transpiler({loader:'ts'}).transformSync(`async function go(){${end>a?service.slice(a,end):block}}`);
 const calls:any[]=[];const terminal={labels:{'herdr.coordinator.tab':'tab'}};
 const go=new Function('b','hub','compat','join','appHome','existsSync','run',js+'\nreturn go;')(
  {type:'assistant-hide',place:'peer/space'},{terminals:new Map([['peer/agent',terminal]])},{addrOf:()=> 'peer/agent'},(...p:string[])=>p.join('/'),()=>'/app',()=>true,async(args:any)=>{calls.push(args);return{code:0}});
 expect(await go()).toEqual({ok:true});expect(calls).toEqual([['bash','/app/mods/coordinator/hide.sh','peer/tab','peer/agent']]);
});
