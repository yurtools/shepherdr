import {expect,mock,test,beforeEach} from 'bun:test';
import {fakeHerdr} from '../../service/fake-herdr';
import {fakeGpuiKit,fakeGpuiBase} from '../../service/fake-gpui';
const addr='fixture/t1',cwd='/fixture/project',text='Please describe the synthetic fixture.';
const live=()=>({address:addr,state:'live',created_ms:1,pid:10,cwd,foreground:{name:'codex',pid:12,cwd},status:{app:'codex',state:'idle'},labels:{'herdr.role':'coordinator','herdr.coordinator.space':'s1','herdr.chat.slot':'slot'}});
let current:any, sent:any[], appCalls:any[], notices:any[], work:Promise<any>[];
const pane={pane:'fixture/p1',terminal:addr,tab:'fixture/tab1',focused:true};
const ok=(x:any={})=>({code:0,stdout:JSON.stringify(x),stderr:''});
mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase());
mock.module('herdr',()=>fakeHerdr({
  appHome:()=>'/fixture',home:()=>'/fixture',shared:()=>null,setShared:()=>{},
  panes:()=>[pane],terminals:()=>[current],spaces:()=>[],agents:()=>[],props:()=>({pane:pane.pane,terminal:addr}),
  machines:()=>[{name:'fixture',layout:'ready'}],notify:(n:any)=>notices.push(n),
  hc:async(args:string[])=>{if(args[0]==='machine')return ok({machines:[{name:'fixture',id:'core-one',state:'connected'}]});if(args[0]==='get')return ok(current);if(args[0]==='send')sent.push(args);return ok();},
  exec:async(bin:string,args:string[])=>{
    if(bin==='herdr-app'){appCalls.push(args);return ok(args[1]==='pane.split'?{pane:'fixture/p2'}:{});}
    if(bin==='herdr-task')return {code:1,stdout:JSON.stringify({error:'Missing saved session'}),stderr:''};
    if(bin==='sh'&&args[1].includes('hc connect')){sent.push(JSON.parse(args[3]));return {code:0,stdout:JSON.stringify({id:1,result:{started:true}}),stderr:''};}
    return ok();
  }
}));
const {default:Chat}=await import('../../mods/chat/main.js');
const {default:Pane}=await import('../../mods/pane-chat/main.js');
const cx:any={notify(){},sleep:async()=>{},spawn(fn:any){const p=Promise.resolve(fn(cx));work.push(p);return p;},timer:{after(){},every(){}}};
async function settle(){while(work.length)await Promise.all(work.splice(0));}
beforeEach(()=>{current=live();sent=[];appCalls=[];notices=[];work=[];});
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
 const p:any=Object.create(Pane.prototype);p.toChat(pane,cx);await settle();
 expect(appCalls).toEqual([]);expect(sent).toEqual([]);expect(notices.some(n=>n.title==="Chat didn't open")).toBe(true);
});
test('Terminal to Chat reuses a verified live remote agent and never sends text or starts a second agent',async()=>{
 const p:any=Object.create(Pane.prototype);p.toChat(pane,cx);await settle();
 expect(appCalls.map(a=>a[1])).toEqual(['pane.split','terminal.park']);expect(sent).toEqual([]);
});
