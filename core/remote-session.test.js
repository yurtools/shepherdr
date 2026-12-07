import { expect,test } from 'bun:test';
import { remoteChatIo, reopenRemote, terminalStamp, foregroundKind } from './remote-session.js';
import { sendBody } from './send.js';
import { sendAsPerson } from './person.js';
const addr='fixture/t1', text='Please describe the synthetic fixture.';
const live=()=>({address:addr,state:'live',pid:10,created_ms:123,cwd:'/fixture/project',foreground:{pid:12,name:'codex',cwd:'/fixture/project'},status:{app:'codex',state:'idle'},labels:{'herdr.role':'coordinator','herdr.coordinator.space':'s1','herdr.chat.slot':'one'}});
const shell=t=>({...t,foreground:{pid:t.pid,name:'bash',cwd:t.cwd}});
function fixture(){
  const f={t:live(),machine:{name:'fixture',id:'core-one',state:'connected',session:null},calls:[],receipt:null};
  const okay=value=>({code:0,stdout:JSON.stringify(value),stderr:''});
  f.io={hc:async args=>{if(args[0]==='machine')return okay({machines:[f.machine]});if(args[0]==='get')return okay(f.t);f.calls.push(args);return okay({});},
    send:async (...args)=>{f.calls.push(['send',...args]);return okay({started:true});},sleep:async()=>{},status:()=>f.t.status?.state,
    exec:async (machine,args)=>{if(args[1]==='reboot-admission')return okay({version:1,admissionMode:"scoped",owner:f.machine.id,hold:null,claim:null,epoch:0});f.calls.push(['exec',machine,...args]);if(f.receipt)return okay(f.receipt());return {code:1,stdout:'',stderr:''};}};
  return f;
}
test('retained Bash with stale live role/status never receives Chat words',async()=>{
  const f=fixture();const expected=terminalStamp(f.t);f.t=shell(f.t);
  expect(foregroundKind(f.t)).toBeNull();
  expect((await sendBody(remoteChatIo(f.io,addr,'codex',expected),addr,'codex',text)).code).toBe(1);
  expect(f.calls).toEqual([]);
});
test('an unwrapped remote send cannot bypass the shared guard',async()=>{
 const f=fixture();expect((await sendBody(f.io,addr,'codex',text)).code).toBe(1);expect(f.calls).toEqual([]);
});
test('live target explicitly sends once, conditionally, without replay',async()=>{
  const f=fixture();const io=remoteChatIo(f.io,addr,'codex',terminalStamp(f.t));await io.verify();expect(f.calls).toEqual([]);
  expect((await sendBody(io,addr,'codex',text)).code).toBe(0);expect(f.calls).toEqual([['send',addr,text,'idle']]);
});
for(const [kind,change] of Object.entries({machine:f=>f.machine.id='different',offline:f=>f.machine.state='offline',pid:f=>f.t.foreground.pid=99,space:f=>f.t.labels['herdr.coordinator.space']='other',role:f=>f.t.labels['herdr.role']='feature',cwd:f=>f.t.foreground.cwd='/elsewhere',binding:f=>f.t.labels['herdr.chat.slot']='other'})){
 test(`held delivery refuses a changed ${kind}`,async()=>{const f=fixture();const io=remoteChatIo(f.io,addr,'codex');await io.verify();change(f);expect((await sendBody(io,addr,'codex',text)).code).toBe(1);expect(f.calls).toEqual([]);});
}
test('explicit reopen checks the machine-local receipt against current foreground; does not send',async()=>{
 const f=fixture();f.t=shell(f.t);f.receipt=()=>{f.t=live();f.t.labels['herdr.resume']=JSON.stringify({session:'saved',kind:'codex',core:'core-one',agent_pid:12,created:123,cwd:f.t.cwd});return {session:'saved',kind:'codex',pid:12,cwd:f.t.cwd};};
 const result=await reopenRemote(f.io,addr);expect(result.foreground.name).toBe('codex');expect(f.calls.map(x=>x[0])).toEqual(['exec']);
 const request=JSON.parse(f.calls[0][4]);expect(request.core).toBe('core-one');expect(request.stamp.kind).toBeNull();
});
test('a stale receipt, wrong connection or still-shell outcome fails',async()=>{
 for(const change of [f=>{},f=>{f.t=live();f.machine.id='replacement';},f=>{f.t=live();f.t.labels['herdr.role']='feature';}]){
  const f=fixture();f.t=shell(f.t);f.receipt=()=>{change(f);return {session:'saved',kind:'codex',pid:12,cwd:f.t.cwd};};await expect(reopenRemote(f.io,addr)).rejects.toThrow('not verified');expect(f.calls.map(x=>x[0])).toEqual(['exec']);
 }
});
test('conditional person transport never retries with unguarded hc send after missing response',async()=>{
 let calls=0;const r=await sendAsPerson({exec:async()=>({code:1,stdout:''}),hc:async()=>{calls++;return {code:0};}},addr,text,'idle');expect(r.code).toBe(1);expect(calls).toBe(0);
});

test('a failed link check cannot be revived by the same in-flight delivery',async()=>{const f=fixture();const io=remoteChatIo(f.io,addr,'codex');await io.verify();f.machine.state='offline';await expect(io.verify()).rejects.toThrow('not verified');f.machine.state='connected';expect((await sendBody(io,addr,'codex',text)).code).toBe(1);expect(f.calls).toEqual([]);});
