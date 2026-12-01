import { expect,test } from 'bun:test';
import {act} from './actions.ts';
import {Hub} from './hub.ts';
const addr='fixture/t1', text='Please describe the synthetic fixture.';
function fixture(){
 const hub=new Hub('/unused-fixture-hc'),calls:any[]=[];
 const live={address:addr,state:'live',created_ms:123,pid:10,cwd:'/fixture/project',foreground:{name:'codex',pid:12,cwd:'/fixture/project'},status:{app:'codex',state:'idle'},argv:['codex'],labels:{'herdr.role':'coordinator','herdr.coordinator.space':'s1','herdr.chat.slot':'slot'}};
 hub.terminals.set(addr,live as any);
 const f={hub,live,now:structuredClone(live),machine:{name:'fixture',id:'core-one',state:'connected'},calls};
 (hub as any).client={call:async(method:string,params:any)=>{calls.push({method,params});if(method==='terminal.get')return f.now;if(method==='machine.list')return {machines:[f.machine]};if(method==='terminal.send')return {started:true};throw new Error('Unexpected method');}};
 return f;
}
test('web Chat refuses a retained live-labelled Bash even when the service snapshot still says Codex',async()=>{
 const f=fixture();f.now.foreground={name:'bash',pid:10,cwd:f.live.cwd};
 let refused=false;try{await act(f.hub,{type:'send',addr,text},{} as any);}catch{refused=true;}
 expect(refused).toBe(true);expect(f.calls.filter(x=>x.method==='terminal.send')).toEqual([]);
});
test('web Chat sends synthetic text once to the currently verified remote CLI',async()=>{
 const f=fixture();const r:any=await act(f.hub,{type:'send',addr,text},{} as any);expect(r.ok).toBe(true);
 expect(f.calls.filter(x=>x.method==='terminal.send')).toEqual([{method:'terminal.send',params:{terminal:addr,text,if:'idle'}}]);
});
test('web Chat refuses an offline or replaced link, no prompt crosses',async()=>{
 const f=fixture();f.machine.state='offline';await expect(act(f.hub,{type:'send',addr,text},{} as any)).rejects.toThrow('not verified');expect(f.calls.filter(x=>x.method==='terminal.send')).toEqual([]);
});
