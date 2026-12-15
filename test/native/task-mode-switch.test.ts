// Actual retained Task mode and PanelHost pointer controller; an inert host
// applies layout selections and CAS reloads. No task store, provider or app IO.
import { beforeEach, expect, mock, test } from "bun:test";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiBase, fakeGpuiKit, element } from "../../service/fake-gpui";
const clone=<T>(v:T):T=>structuredClone(v);
const BODY="tasks-thread-body", CHAT="tasks-thread-chat", TERM="tasks-thread-term";
const view=(id:number,space="space",address=`worker-${id}`,pid=40+id)=>({
  key:{machine:null,slug:"fixture",folder:"/fixture",id},space,terminal:address,task:`FIX-${id}`,
  feature:null,historical:false,open:true,at:id,mode:"chat",workerStamp:{created_ms:20+id,pid},
});
const core=(v:any)=>({address:v.terminal,state:"live",created_ms:v.workerStamp.created_ms,pid:v.workerStamp.pid,
  program:{key:"codex"},foreground:{name:"codex",pid:v.workerStamp.pid+100},
  labels:{"herdr.task":`fixture#${v.key.id}`,"herdr.task.space":v.space,"herdr.role":"worker"}});
const tree=(address="worker-1")=>({id:BODY,type:"stack",active:CHAT,children:[
  {id:CHAT,type:"block",content:{mod:"chat"}}, {id:TERM,type:"block",content:{terminal:address},size:{weight:1}},
  {id:"tasks-thread-artifacts",type:"block",content:{mod:"task-artifacts"}},
]});
let h:any;
function setup() {
  const first=view(1), second=view(2,"space-b");
  h={first,second,spaces:[{id:"space",machine:null,active:true},{id:"space-b",machine:null,active:false}],terms:[core(first),core(second)],
    state:new Map([["layout","fixture"],["tasks.thread.bySpace",{[JSON.stringify([null,"space"])]:first,[JSON.stringify([null,"space-b"])]:second}]] as any),
    layout:tree(),file:tree(),pending:null,trace:[],jobs:[],clock:0,readGate:null,writeGate:null,getGate:null,reloadDelay:0,notify:0,refuse:false,casFailures:0};
  h.cx={notify(){h.notify++},spawn(fn:any){const p=Promise.resolve(fn(h.cx));h.jobs.push(p);return p;},timer:{after(ms:number,fn:any){h.clock+=ms;if(h.pending&&h.clock>=h.reloadAt){h.layout=clone(h.pending);h.pending=null;}fn(h.cx);}}};
}
mock.module("gpui-kit",()=>fakeGpuiKit());
mock.module("gpui-base",()=>fakeGpuiBase());
mock.module("herdr",()=>fakeHerdr({
  spaces:()=>clone(h?.spaces??[]), terminals:()=>clone(h?.terms??[]), layout:()=>clone(h?.layout), agents:()=>[],
  appHome:()=>"/fixture",home:()=>"/fixture",theme:()=>new Proxy({},{get:()=>"#777777"}),
  shared:(k:string)=>clone(h?.state.get(k)),setShared:(k:string,v:any)=>{h.trace.push(["shared",k]);h.state.set(k,clone(v));},
  run:(name:string,p:any)=>{h.trace.push([name,p]);if(name==="layout.select"&&p.stack===BODY)h.layout.active=p.child;
    else if(name!=="pane.focus")throw Error("Unexpected host mutation");},
  hc:async (args:string[])=>{expect(args[0]).toBe("get");h.trace.push(["get",args[1]]);await h.getGate?.();return {code:0,stdout:JSON.stringify(h.terms.find((t:any)=>t.address===args[1]))};},
  exec:async()=>{throw Error("No shell/task/agent command")},notify:(x:any)=>h.trace.push(["toast",x.title]),
  readTextFile:async (path:string)=>{expect(path).toBe("/fixture/layouts/fixture.json");h.trace.push(["read"]);const sample=JSON.stringify(h.file);await h.readGate?.();return sample;},
  writeTextFile:async (path:string,next:string,old:string)=>{
    expect(path).toBe("/fixture/layouts/fixture.json");expect(h.layout.active).not.toBe(TERM);
    h.trace.push(["write"]);await h.writeGate?.();if(h.refuse||h.casFailures-->0||old!==JSON.stringify(h.file))throw Error("CAS refused");
    h.file=JSON.parse(next);const updated=clone(h.file);updated.active=h.layout.active;
    if(h.reloadDelay){h.pending=updated;h.reloadAt=h.clock+h.reloadDelay;}else h.layout=updated;
  },
}));
const { showTaskMode }=await import("../../mods/chat/task-view.js");
const { activeTaskThread, threadIdentity }=await import("../../mods/chat/task-thread-state.js");
const { PanelHost, inner }=await import("../../mods/chat/panel.js");
const count=(op:string)=>h.trace.filter((x:any)=>x[0]===op).length;
const drain=async()=>{await Promise.all(h.jobs.splice(0));};
const select=(v:any)=>{const views=h.state.get("tasks.thread.bySpace");h.state.set("tasks.thread.bySpace",{...views,[JSON.stringify([null,v.space])]:v});h.spaces.forEach((s:any)=>s.active=s.id===v.space);};
const terminal=async(head:any)=>{showTaskMode(activeTaskThread(),"terminal");head.toTerminal(activeTaskThread().terminal,h.cx);await drain();};
beforeEach(()=>{setup();inner.chat=null;});
test("one retained Task stack change each direction; exact pointer never rewritten; repeated mode is quiet",async()=>{
  const head=new PanelHost(null,true), body:any=new PanelHost(null,false), chat={taskView:h.first, pinned:false, scrollTop:42,draft:{text:"Synthetic unsent draft"}};
  body.cur=h.first;body.entity=element("retained entity");inner.chat=chat;const entity=body.entity,draft=chat.draft;
  await terminal(head);
  expect(h.layout.active).toBe(TERM);expect(count("layout.select")).toBe(1);expect(count("pane.focus")).toBe(1);expect(count("write")).toBe(0);expect(count("get")).toBe(1);
  h.trace=[];await terminal(head);expect(h.trace).toEqual([]);
  h.trace=[];showTaskMode(activeTaskThread(),"chat");expect(h.layout.active).toBe(CHAT);expect(count("layout.select")).toBe(1);expect(count("pane.focus")).toBe(0);
  expect(body.renderBody(h.cx).kids[0]).toBe(entity);expect(chat.draft).toBe(draft);expect(chat.pinned).toBe(false);expect(chat.scrollTop).toBe(42);
  h.trace=[];showTaskMode(activeTaskThread(),"chat");expect(h.trace).toEqual([]);
  h.trace=[];await terminal(head);expect(count("layout.select")).toBe(1);expect(count("write")).toBe(0);
});
test("different worker/space hides raw pointer, one CAS and exact post-reload core verification",async()=>{
  const head=new PanelHost(null,true);await terminal(head);select(h.second);h.trace=[];h.reloadDelay=250;
  showTaskMode(activeTaskThread(),"terminal");expect(h.layout.active).toBe(CHAT);
  head.toTerminal(h.second.terminal,h.cx);await drain();
  expect(h.layout.active).toBe(TERM);expect(h.layout.children[1].content.terminal).toBe(h.second.terminal);
  expect(h.layout.children[1].size).toEqual({weight:1});expect(count("write")).toBe(1);expect(count("get")).toBe(2);
  expect(h.trace.filter((x:any)=>x[0]==="layout.select").map((x:any)=>x[1].child)).toEqual([CHAT,TERM]);
  expect(h.trace.filter((x:any)=>x[0]==="pane.focus")).toEqual([["pane.focus",{terminal:h.second.terminal}]]);
});
test("stale read, rejected CAS, stale header and replaced worker never reveal another terminal",async()=>{
  const head=new PanelHost(null,true);await terminal(head);select(h.second);h.trace=[];let release!:()=>void;
  h.readGate=()=>new Promise<void>(r=>release=r);showTaskMode(activeTaskThread(),"terminal");head.toTerminal(h.second.terminal,h.cx);
  for(let i=0;i<50&&!release;i++)await Promise.resolve();expect(release).toBeDefined();
  showTaskMode(activeTaskThread(),"chat");release();await drain();expect(count("write")).toBe(0);expect(h.layout.active).toBe(CHAT);
  h.readGate=null;h.refuse=true;await terminal(head);expect(count("write")).toBe(3);expect(h.layout.active).toBe(CHAT);expect(count("pane.focus")).toBe(0);
  h.refuse=false;h.trace=[];h.writeGate=async()=>{h.terms[1].pid++};await terminal(head);expect(count("write")).toBe(1);expect(h.layout.active).toBe(CHAT);expect(count("pane.focus")).toBe(0);
});
test("same address reused by a new worker lifetime must reverify; no old nested entity",async()=>{
  const head=new PanelHost(null,true);await terminal(head);
  const other={...h.first,at:10,workerStamp:{created_ms:90,pid:91},mode:"terminal"};h.terms[0]=core(other);select(other);h.trace=[];
  showTaskMode(activeTaskThread(),"terminal");expect(h.layout.active).toBe(CHAT);head.toTerminal(other.terminal,h.cx);await drain();
  expect(h.layout.active).toBe(TERM);expect(count("write")).toBe(0);expect(count("get")).toBe(1);
  const body:any=new PanelHost(null,false);body.cur=h.first;body.entity=element("old");inner.chat={taskView:h.first};
  showTaskMode(activeTaskThread(),"chat");let scheduled=0;const desc=body.renderBody({timer:{after(){scheduled++}}});
  expect(desc.kids).not.toContain(body.entity);expect(scheduled).toBe(1);
});
test("a previous Worker exit can remove the reserved slot; the next Terminal request restores it with verified ownership",async()=>{
  const head=new PanelHost(null,true);
  for(const t of [h.layout,h.file]) {
    t.children=t.children.filter((n:any)=>n.id!==TERM);
    t.children.find((n:any)=>n.id===CHAT).content.props={panel:true};
  }
  const otherChildren=clone(h.file.children);
  await terminal(head);
  expect(h.layout.active).toBe(TERM);
  expect(h.file.children.find((n:any)=>n.id===TERM)).toEqual({id:TERM,type:"block",content:{terminal:h.first.terminal}});
  expect(h.file.children.filter((n:any)=>n.id!==TERM)).toEqual(otherChildren);
  expect(count("write")).toBe(1);expect(count("get")).toBe(2);expect(count("pane.focus")).toBe(1);
  expect(h.state.get("tasks.thread.termreq")).toBeNull();
});
test("missing-slot recovery refuses an unrecognized Chat, a repurposed slot or a slot elsewhere in the layout",async()=>{
  for(const kind of ["unrecognized","repurposed","elsewhere"]) {
    setup();const head=new PanelHost(null,true);
    h.layout.children=h.layout.children.filter((n:any)=>n.id!==TERM);
    h.file.children=h.file.children.filter((n:any)=>n.id!==TERM);
    if(kind!=="unrecognized")h.file.children.find((n:any)=>n.id===CHAT).content.props={panel:true};
    if(kind==="repurposed")h.file.children.push({id:TERM,type:"block",content:{mod:"custom"}});
    if(kind==="elsewhere")h.file.children.push({id:"custom",type:"column",children:[{id:TERM,type:"block",content:{agent:"focused"}}]});
    const before=clone(h.file);await terminal(head);
    expect(h.file).toEqual(before);expect(count("write")).toBe(0);expect(count("pane.focus")).toBe(0);
    expect(h.layout.active).toBe(CHAT);
  }
});
test("Task model trace: 20 round trips each load, one transition per direction",async()=>{
  const results:any[]=[];
  for(const busy of [false,true]){
    const virtual:number[]=[],wall:number[]=[],selects:number[]=[],writes:number[]=[],focus:number[]=[],sharedWrites:number[]=[],gets:number[]=[],notifies:number[]=[];
    let failures=0;
    for(let i=0;i<20;i++){
      setup();const head=new PanelHost(null,true);await terminal(head);showTaskMode(activeTaskThread(),"chat");h.trace=[];h.notify=0;
      if(busy)h.getGate=async()=>{h.clock+=20+i;for(let n=0;n<50;n++)await Promise.resolve();};
      const t0=performance.now();for(let n=0;n<(busy?12:1);n++)showTaskMode(activeTaskThread(),"terminal");head.toTerminal(h.first.terminal,h.cx);await drain();
      showTaskMode(activeTaskThread(),"chat");wall.push(performance.now()-t0);virtual.push(h.clock);selects.push(count("layout.select"));writes.push(count("write"));focus.push(count("pane.focus"));sharedWrites.push(count("shared"));gets.push(count("get"));notifies.push(h.notify);
      if(h.layout.active!==CHAT||count("toast"))failures++;
    }
    const metric=(a:number[])=>{a.sort((a,b)=>a-b);return [a[9],a[18],a[19]].map(n=>+n.toFixed(3));};
    console.log("TASK_SWITCH_METRIC "+JSON.stringify({load:busy?"delay/burst":"idle",n:20,virtualMs:metric(virtual),bunWallMs:metric(wall),stack:metric(selects),pointerWrites:metric(writes),focus:metric(focus),sharedWrites:metric(sharedWrites),gets:metric(gets),notify:metric(notifies),failures}));
    results.push({failures,selects:metric(selects),writes:metric(writes)});
  }
  for(const r of results){expect(r.failures).toBe(0);expect(r.selects).toEqual([2,2,2]);expect(r.writes).toEqual([0,0,0]);}
});

// Exercise the real body swap, including cleanup and fresh entity creation.
function chatFactory() {
  let creates=0, closes=0, releases=0;
  h.cx.new=(_type:any,p:any)=>{
    creates++;
    inner.chat={taskView:p.taskView,draft:{text:`draft-${p.task}`},scrollTop:42,pinned:false,
      async close(){closes++;}};
    return {release(){releases++;}};
  };
  return {counts:()=>({creates,closes,releases})};
}
test("Task Chat survives an empty space and a second space's task without reconstructing",async()=>{
  const f=chatFactory(),body:any=new PanelHost(null,false);
  await body.swap(h.first,h.cx);const first=body.entity,chat=inner.chat,draft=chat.draft;
  h.spaces[0].active=false;h.spaces[1].active=true;
  h.state.set("tasks.thread.bySpace",{[JSON.stringify([null,"space"])]:h.first});
  await body.swap(null,h.cx);expect(body.entity).toBeNull();
  select(h.first);await body.swap(h.first,h.cx);
  expect(body.entity).toBe(first);expect(inner.chat).toBe(chat);expect(chat.draft).toBe(draft);
  select(h.second);await body.swap(h.second,h.cx);const second=body.entity;
  select(h.first);await body.swap(h.first,h.cx);
  expect(body.entity).toBe(first);expect(chat.scrollTop).toBe(42);expect(chat.pinned).toBe(false);
  select(h.second);await body.swap(h.second,h.cx);expect(body.entity).toBe(second);
  expect(f.counts()).toEqual({creates:2,closes:0,releases:0});
  await body.close(h.cx);expect(f.counts()).toEqual({creates:2,closes:2,releases:2});
});
test("retained chats retire when their task closes or the worker lifetime changes",async()=>{
  const f=chatFactory(),body:any=new PanelHost(null,false);
  await body.swap(h.first,h.cx);const first=body.entity;
  select(h.second);await body.swap(h.second,h.cx);
  const replaced={...h.first,workerStamp:{created_ms:777,pid:778},at:99};
  select(replaced);await body.swap(replaced,h.cx);
  expect(body.entity).not.toBe(first);expect(f.counts().closes).toBe(1);
  select({...h.second,open:false});await body.swap(null,h.cx);
  expect(f.counts().closes).toBe(2);
  await body.close(h.cx);expect(f.counts()).toEqual({creates:3,closes:3,releases:3});
});
test("space retention is bounded and explicit Chat retry constructs a fresh view",async()=>{
  const f=chatFactory(),body:any=new PanelHost(null,false);
  for(let id=1;id<=6;id++){
    const v=view(id,`space-${id}`);h.spaces.push({id:v.space,machine:null,active:false});
    select(v);await body.swap(v,h.cx);
    expect(body.retained.size).toBeLessThanOrEqual(3);
  }
  expect(f.counts()).toEqual({creates:6,closes:2,releases:2});
  const current=activeTaskThread(),entity=body.entity;
  select({...current,chatAttempt:1});await body.swap(activeTaskThread(),h.cx);
  expect(body.entity).not.toBe(entity);expect(f.counts().creates).toBe(7);
  await body.close(h.cx);expect(f.counts()).toEqual({creates:7,closes:7,releases:7});
});
test("a deleted space cannot retain its Chat",async()=>{
  const f=chatFactory(),body:any=new PanelHost(null,false);
  await body.swap(h.first,h.cx);select(h.second);await body.swap(h.second,h.cx);
  h.spaces=h.spaces.filter((s:any)=>s.id!==h.first.space);
  await body.swap(h.second,h.cx);expect(f.counts().closes).toBe(1);
  await body.close(h.cx);expect(f.counts()).toEqual({creates:2,closes:2,releases:2});
});
test("closing the host during old Chat cleanup cannot create a replacement",async()=>{
  const f=chatFactory(),body:any=new PanelHost(null,false);
  await body.swap(h.first,h.cx);
  let release!:()=>void,started=false;
  body.chat.close=async()=>{started=true;await new Promise<void>(r=>release=r);};
  const replacement={...h.first,workerStamp:{created_ms:100,pid:101}};select(replacement);
  const pending=body.swap(replacement,h.cx);
  expect(started).toBe(true);await body.close(h.cx);release();await pending;
  expect(body.entity).toBeNull();expect(body.retained.size).toBe(0);
  expect(f.counts().creates).toBe(1);expect(f.counts().releases).toBe(1);
});
