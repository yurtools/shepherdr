import {expect,mock,test,beforeEach} from 'bun:test';
import {fakeHerdr} from '../../service/fake-herdr';
import {fakeGpuiKit,fakeGpuiBase} from '../../service/fake-gpui';
const addr='fixture/t1',cwd='/fixture/project',text='Please describe the synthetic fixture.';
const live=()=>({address:addr,state:'live',created_ms:1,pid:10,keep:true,cwd,foreground:{name:'codex',pid:12,cwd},status:{app:'codex',state:'idle'},labels:{'herdr.role':'coordinator','herdr.coordinator.space':'s1','herdr.chat.slot':'slot'}});
let current:any, sent:any[], appCalls:any[], notices:any[], work:Promise<any>[], ps:any[], focus:string, tick:any, state:Map<string,any>;
const pane={pane:'fixture/p1',terminal:addr,tab:'fixture/tab1',focused:true};
const ok=(x:any={})=>({code:0,stdout:JSON.stringify(x),stderr:''});
mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase());
mock.module('herdr',()=>fakeHerdr({
  appHome:()=>'/fixture',home:()=>'/fixture',shared:(k:string)=>state?.get(k),setShared:(k:string,v:any)=>state.set(k,v),
  panes:()=>ps,terminals:()=>[current],spaces:()=>[{id:'fixture/s1',machine:'fixture',tabs:[{id:'fixture/tab1',panes:ps.length}]}],focused:()=>({space:'fixture/s1',tab:'fixture/tab1',pane:focus}),agents:()=>[],props:()=>({pane:pane.pane,terminal:addr}),
  machines:()=>[{name:'fixture',layout:'ready'}],notify:(n:any)=>notices.push(n),
  hc:async(args:string[])=>{if(args[0]==='machine')return ok({machines:[{name:'fixture',id:'core-one',state:'connected'}]});if(args[0]==='get')return ok(current);if(args[0]==='send')sent.push(args);if(args[0]==='label')current.labels['herdr.chat']=args[2].split('=')[1];if(args[0]==='keep')current.keep=true;return ok();},
  exec:async(bin:string,args:string[])=>{
    if(bin==='herdr-app'){
      appCalls.push(args);
      if(args[1]==='pane.split'){ps.push({pane:'fixture/p2',mod:'chat',tab:'fixture/tab1'});focus='fixture/p2';return ok({pane:'fixture/p2'});}
      if(args[1]==='terminal.park'){ps=ps.filter(p=>p.pane!==pane.pane);current.keep=false;return ok({pending:true});}
      throw Error('unexpected structural command');
    }
    if(bin==='herdr-task')throw Error('switch must not reopen or launch');
    if(bin==='sh'&&args[1].includes('hc connect')){
      const request=JSON.parse(args[3]);
      if(request.method==='doc.get')return ok({result:{value:{spaces:[{id:'s1',tabs:[{id:'tab1',root:{id:'tab1',type:'row',children:ps.map(p=>({id:p.pane.split('/').pop(),type:'block',size:{weight:1/ps.length}}))}}]}]}}});
      sent.push(request);return {code:0,stdout:JSON.stringify({id:1,result:{started:true}}),stderr:''};
    }
    return ok();
  }
}));
const {default:Chat}=await import('../../mods/chat/main.js');
const {default:Pane}=await import('../../mods/pane-chat/main.js');
const {watchNativeSwitches}=await import('../../mods/tabs-tasks/native-switch-controller.js');
const cx:any={notify(){},sleep:async()=>{},spawn(fn:any){const p=Promise.resolve(fn(cx));work.push(p);return p;},timer:{after(){},every(_ms:number,f:any){tick=()=>f(cx);}}};
async function settle(){while(work.length)await Promise.all(work.splice(0));}
beforeEach(()=>{current=live();ps=[pane];focus=pane.pane;state=new Map();sent=[];appCalls=[];notices=[];work=[];watchNativeSwitches(cx,(e:any)=>notices.push({title:"View didn't switch",body:String(e)}));});
test('native Chat refusal preserves a pending draft and deliberate retry sends it only to the verified agent',async()=>{
 const c:any=Object.create(Chat.prototype);Object.assign(c,{addr,machine:'fixture',kind:'codex',t:live(),phase:'ready',queue:[],pending:[],asks:[],taskTags:()=>'',saveSoon:()=>{},status:()=> 'idle'});
 current={...current,foreground:{name:'bash',pid:10,cwd}};
 const msg={id:'fixture-message',text,files:[],quote:null};c.deliver(msg,cx);await settle();
 expect(sent).toEqual([]);expect(c.pending).toHaveLength(1);expect(c.pending[0].msg.text).toBe(text);expect(c.pending[0].failed).toContain('not verified');
 current=live();c.t=current;c.retry(c.pending[0],cx);await settle();
 expect(sent).toEqual([{jsonrpc:'2.0',id:1,method:'terminal.send',params:{terminal:addr,text,if:'idle'}}]);
 expect(c.pending[0].delivered).toBe(true);
});
test('Terminal to Chat refuses to park a retained shell with no exact saved session',async()=>{
 current={...current,foreground:{name:'bash',pid:10,cwd}};
 const p:any=Object.create(Pane.prototype);p.toChat(pane,cx);tick();await settle();
 expect(appCalls).toEqual([]);expect(sent).toEqual([]);expect(notices.some(n=>n.title==="View didn't switch")).toBe(true);
});
test('Terminal to Chat reuses a verified live remote agent and never sends text or starts a second agent',async()=>{
 const p:any=Object.create(Pane.prototype);p.toChat(pane,cx);tick();await settle();
 expect(appCalls.map(a=>a[1])).toEqual(['pane.split','terminal.park']);expect(sent).toEqual([]);expect(ps).toEqual([{pane:'fixture/p2',mod:'chat',tab:'fixture/tab1'}]);expect(current.keep).toBe(true);expect(current.foreground.pid).toBe(12);expect(current.labels['herdr.chat']).toBe('p2');
});
