// Actual Chat loadSpaceTasks through inert helper and native machine metadata.
// No task store, core socket or persisted cross-mod task payload.
import { beforeEach, expect, mock, test } from "bun:test";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiBase, fakeGpuiKit } from "../../service/fake-gpui";
let machine:any={name:null,id:"core-a",session:"default",layout:"ready"},calls:any[]=[],reads:((value:any)=>void)[]=[];
mock.module("herdr",()=>fakeHerdr({
 home:()=>"/fixture",appHome:()=>"/fixture",machines:()=>[machine],shared:()=>null,
 setShared:()=>{throw Error("No task payload may be persisted");},
 exec:async(bin:string,args:string[])=>{
  if(bin==="sh")return {code:1,stdout:"",stderr:""}; // import-time dirs probe
  if(bin!=="herdr-task")throw Error("Unexpected helper "+bin);
  calls.push(args);return new Promise(yes=>reads.push(yes));
 },
}));
mock.module("gpui-kit",()=>fakeGpuiKit());mock.module("gpui-base",()=>fakeGpuiBase());
const {default:Chat}=await import("../../mods/chat/main.js");
const flush=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
const result=(title="One task")=>({code:0,stdout:JSON.stringify([{folder:"/repo",tasks:[{id:1,title,feature:"f-a",status:"working"},{id:2,title:"Other",feature:"f-b",status:"ready"}]}]),stderr:""});
const chat=(feature="f-a")=>Object.assign(Object.create(Chat.prototype),{addr:"agent-"+feature,machine:null,readEpoch:1,t:{foreground:{pid:42}},feature,spaceTasks:[],historyTaskInputs(){}});
beforeEach(()=>{machine={name:null,id:"core-a",session:"default",layout:"ready"};calls=[];reads=[];});

test("two simultaneous local Feature Chats share one helper and keep separate parsed task arrays",async()=>{
 const a=chat(),b=chat("f-b"),one=a.loadSpaceTasks(),two=b.loadSpaceTasks();await flush();expect(calls).toHaveLength(1);
 expect(calls[0]).toEqual(["list","--all","--read-only","--json"]);reads[0](result());await Promise.all([one,two]);
 expect(a.spaceTasks.map((t:any)=>t.id)).toEqual([1]);expect(b.spaceTasks.map((t:any)=>t.id)).toEqual([2]);expect(a.spaceTasks).not.toBe(b.spaceTasks);
 const again=a.loadSpaceTasks();await flush();expect(calls).toHaveLength(2);reads[1](result("Updated"));await again;expect(a.spaceTasks[0].title).toBe("Updated");
});
test("a replaced connection never joins the old flight or publishes its late result",async()=>{
 const a=chat(),old=a.loadSpaceTasks();await flush();machine={...machine,id:"core-b"};
 const b=chat(),next=b.loadSpaceTasks();await flush();expect(calls).toHaveLength(2);
 reads[0](result("Obsolete"));reads[1](result("Current"));await Promise.all([old,next]);
 expect(a.spaceTasks).toEqual([]);expect(b.spaceTasks[0].title).toBe("Current");
});
test("closing or replacing one consumer cannot cancel or publish into another consumer",async()=>{
 for(const change of ["close","address","foreground"]){
  const a=chat(),b=chat(),one=a.loadSpaceTasks(),two=b.loadSpaceTasks();await flush();const index=reads.length-1;
  if(change==="close")a.historyClosed=true;if(change==="address")a.addr="other-agent";if(change==="foreground")a.t.foreground.pid++;
  reads[index](result());await Promise.all([one,two]);expect(a.spaceTasks).toEqual([]);expect(b.spaceTasks[0].id).toBe(1);
 }
 expect(calls).toHaveLength(3);
});
test("a failed shared helper leaves last-good task inputs and the next refresh reads again",async()=>{
 const a=chat(),b=chat();a.spaceTasks=[{id:99}];b.spaceTasks=[{id:98}];
 const one=a.loadSpaceTasks(),two=b.loadSpaceTasks();await flush();reads[0]({code:1,stdout:"",stderr:"unavailable"});await Promise.all([one,two]);
 expect(a.spaceTasks).toEqual([{id:99}]);expect(b.spaceTasks).toEqual([{id:98}]);
 const retry=a.loadSpaceTasks();await flush();expect(calls).toHaveLength(2);reads[1](result());await retry;expect(a.spaceTasks[0].id).toBe(1);
});

test("discovery of the initial log keeps the same-process metadata read alive",async()=>{
 const a=chat(),pending=a.loadSpaceTasks();await flush();a.readEpoch++;a.path="newly-discovered-log";
 reads[0](result());await pending;expect(a.spaceTasks[0].id).toBe(1);
});
