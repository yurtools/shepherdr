// Actual native controllers, synthetic reads and fake description builders.
// Copy this test to a clean accepted f453a90a tree for the same before-check.
// No real herdr commands, agent processes, mutations, file reads or windows.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { fakeHerdr } from "../../service/fake-herdr";
import { fakeGpuiBase, fakeGpuiKit, built, byId, handler, element } from "../../service/fake-gpui";

class Clock {
  t = 0; jobs: any[] = []; intervals: {ms: number, fn: Function}[] = [];
  notifications = 0; frames = 0; writes = 0; errors: any[] = []; pendingFrame = false;
  onframe = () => {};
  constructor(public frameDelay = 16) {}
  after(ms: number, fn: Function) { this.jobs.push({at: this.t + ms, fn}); }
  read(ms: number, value: any) { return new Promise(resolve => this.after(ms, () => resolve(value))); }
  frame() {
    if (!this.pendingFrame) {
      this.pendingFrame = true;
      this.after(this.frameDelay, () => { this.pendingFrame = false; this.frames++; this.onframe(); });
    }
  }
  cx: any = {
    notify: () => { this.notifications++; this.frame(); }, stop_propagation() {},
    spawn: (fn: Function) => Promise.resolve(fn(this.cx)).catch(e => this.errors.push(e)),
    timer: {every: (ms: number, fn: Function) => this.intervals.push({ms,fn}), after: (ms: number, fn: Function) => this.after(ms, () => fn(this.cx))},
    focus_handle: () => ({focus() {}}),
  };
  async run(to: number) {
    for (let i=0;;i++) {
      for(let j=0;j<60;j++) await Promise.resolve();
      this.jobs.sort((a,b)=>a.at-b.at);
      const job=this.jobs[0];
      if(!job||job.at>to)break;
      if(i>25000)throw Error("fixture runaway");
      this.jobs.shift();this.t=job.at;job.fn();
    }
    this.t=to;
    for(let j=0;j<60;j++)await Promise.resolve();
    if(this.errors.length)throw this.errors[0];
  }
  tick(ms: number) { this.intervals.find(x=>x.ms===ms)!.fn(this.cx); }
  metrics() { return { reads: reads.length, preparations, notifications: this.notifications, sharedWrites: this.writes, frames: this.frames, rows: rowBuilds }; }
}

const wall=1780000000000, realNow=Date.now;
const root="/fixture/project", first="fixture", second="other";
const theme=new Proxy({}, {get:()=>"#555555"});
const row=(i: number, space=first, folder=root)=>({
  key:`key-${i}`, kind:"codex", identity:`1:${i+1}`, space, folder, cwd:folder, home:`/fixture/account-${i%2}`, path:`/fixture/account-${i%2}/rollout-${i}.jsonl`,
  account:`Account ${i%2}`, profile:`profile-${i%2}`, session:`00000000-0000-0000-0000-${String(i).padStart(12,"0")}`,
  title:`Conversation ${i}`, updated:wall-i, argv:[], terminal:null,
});
const feature=(i: number)=>({id:`f${i}`,space:first,folder:root,name:`Feature ${i}`,created:wall-i,status:"active"});
const reply=(value: any, code=0)=>({code,stdout:JSON.stringify(value),stderr:""});
let c:Clock, lag:number, historyRows:any[], messages:Map<string,any[]>, features:any[], links:any[], terms:any[];
let spaces:any[], props:any, state:Map<string,any>, storage:Map<string,string>;
let failures:Map<string,string>, reads:any[], actions:any[], preparations:number, rowBuilds:number;
const input=()=>({text:"",focuses:0,on(){},value(){return this.text;},set_value(v:string){this.text=v;},focus(){this.focuses++;},release(){}});
const measured=(kind:string, data:any)=>{
  reads.push({kind,at:c.t});
  const f=failures.get(kind);
  if(f==="nonzero")data={...data,code:1};
  if(f==="malformed")data={code:0,stdout:"{"};
  return c.read(lag, data);
};
mock.module("gpui-kit",()=>fakeGpuiKit());
mock.module("gpui-base",()=>fakeGpuiBase({InputState:{new:input},TextView:{markdown:()=>element("markdown")}}));
mock.module("herdr",()=>fakeHerdr({
  appHome:()=>"/fixture/app",home:()=>"/fixture",theme:()=>theme,props:()=>props,
  spaces:()=>spaces,terminals:()=>terms,panes:()=>[],agents:()=>[],machines:()=>[],
  focused:()=>({pane:"fixture-pane"}),nextCommand:()=>new Promise(()=>{}),
  openOverlay:(v:any)=>actions.push(["overlay",v]),closeOverlay:()=>actions.push(["close"]),
  run:(...args:any[])=>actions.push(["run",...args]),notify:(v:any)=>actions.push(["toast",v]),
  shared:(k:string)=>state.get(k),setShared:(k:string,v:any)=>{
    if(JSON.stringify(state.get(k))!==JSON.stringify(v)){c.writes++;c.frame();}
    state.set(k,v);
  },
  exec:async(bin:string,args:string[])=>{
    if(bin==="python3"&&args[0].endsWith("/herdr-sessions")){
      const command=args[1], space=args[args.indexOf("--space")+1],folder=args[args.indexOf("--folder")+1],key=args[args.indexOf("--key")+1];
      const rows=historyRows.map(r=>({...r,space,folder,cwd:folder}));
      const envelope={folder,truncated:false,liveVerified:true};
      const f=failures.get(command);
      if(command==="list")return measured(command,reply(f==="partial"?{...envelope,sessions:[],truncated:true}:
        f==="schema"?{...envelope,sessions:[{}]}:f==="unverified"?{...envelope,sessions:[],liveVerified:false}:
        f==="foreign"?{...envelope,folder:"/wrong",sessions:rows}:{...envelope,sessions:rows}));
      const session=rows.find(r=>r.key===key);
      if(command==="get"||command==="preview")return measured(command, reply({...envelope,session,messages:f==="schema"?[] as any : messages.get(key)??[]}));
    }
    if(bin==="python3"&&args[0].endsWith("/workspace-state")){
      if(args[1]==="features")return measured("features",reply(failures.get("features")==="schema"?{features:[{}]}:{features}));
      if(args[1]==="feature-get")return measured("feature-get",reply(features.find(r=>r.id===JSON.parse(args[2]).id)));
      // The existing status operation is inert here. Unexpected decisions are counted, not executed.
      if(args[1]==="feature-update"){actions.push(["feature-update",JSON.parse(args[2])]);return reply({});}
    }
    actions.push(["unexpected exec",bin,...args]);throw Error("Unexpected fixture exec");
  },
  hc:async(args:string[])=>{
    if(args[0]==="machine"&&args[1]==="ls")return measured("machines",reply({machines:links}));
    if(args[0]==="ls"&&args[2]==="shepherdr.machine-login=1")return measured("login-list",reply(failures.get("login-list")==="schema"?{}:{terminals:[]}));
    actions.push(["unexpected hc",args]);throw Error("Unexpected fixture hc");
  },
}));
(globalThis as any).localStorage={getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)};
const {default:Sidebar}=await import("../../mods/workspace-sessions/sidebar.js");
const {default:Sessions}=await import("../../mods/workspace-sessions/main.js");
const {watchFeatures}=await import("../../mods/tabs-tasks/features.js");
const {default:Spaces}=await import("../../mods/spaces-chat/main.js");
const {MachineLinks}=await import("../../mods/spaces-chat/machine-links.js");
const H=await import("../../mods/tabs-tasks/session-history.js");
const baseline=typeof Sidebar.prototype.sync==="function"&&!Sidebar.prototype.sync.toString().includes("lane.request");
beforeEach(()=>{
  c=new Clock();lag=30;historyRows=Array.from({length:120},(_,i)=>row(i));messages=new Map();features=Array.from({length:120},(_,i)=>feature(i));
  spaces=[{id:first,name:"Fixture",active:true,folder:root,tabs:[]},{id:second,name:"Other",active:false,folder:"/fixture/other",tabs:[]}];
  props={space:first,overlay:"fixture-dialog",pane:"fixture-pane"};terms=[];links=[{id:"core-1",name:"fixture-link",state:"connected"}];
  state=new Map();storage=new Map([["history-section","sessions"]]);failures=new Map();reads=[];actions=[];preparations=0;rowBuilds=0;
  Date.now=()=>wall+c.t;
});
afterEach(()=>{Date.now=realNow;built.length=0;});
const words=(e:any):string=>typeof e==="string"?e:(e?.kids??[]).map(words).join(" ");
const retained=(id:string)=>handler(byId(id),"on_click")!;
const click=(id:string)=>retained(id)({},c.cx);
const diff=(a:any,b:any)=>Object.fromEntries(Object.keys(b).map(k=>[k,b[k]-a[k]]));
const status=(v:any)=>v.lane?.phase??(v.error?"stale":v.loading?"pending":"ready");
function sidebar(){
  const v:any=new Sidebar();v.init(c.cx);
  let prior=v.rows;
  c.onframe=()=>{if(prior!==v.rows){preparations++;prior=v.rows;}draw(v);};
  return v;
}
function draw(v:any){
  built.length=0;const result=v.draw(c.cx);
  rowBuilds+=built.filter(e=>e.calls.some(([name,args]:any)=>name==="id"&&
    (/^sidebar-session-key-|^session-key-|^feature-f\d+$/.test(String(args[0]))))).length;
  return result;
}
const report=(name:string,v:any)=>console.log(name,JSON.stringify({revision:baseline?"before":"after",...v}));

for(const [delay,frame] of [[30,16],[750,250]]){
  test(`history idle replay ${delay}ms / ${frame}ms`,async()=>{
    lag=delay;c=new Clock(frame);const v=sidebar();
    await c.run(2*delay+frame+1);
    const initial=c.metrics(),ref=v.rows;const search=v.search;v.search.text="Conversation";v.filter="all";v.selected="key-5";
    // Actual 2 s scope checks / >=30 s reader. No extra poll.
    for(let time=2000;time<=3000000;time+=2000){await c.run(time);c.tick(2000);}
    await c.run(3000000+delay+frame+1);
    const equal=diff(initial,c.metrics()),sameRef=v.rows===ref;
    let visibleAt:number|null=null;const oldFrame=c.onframe;c.onframe=()=>{oldFrame();if(byId("sidebar-session-key-0")&&words(byId("sidebar-session-key-0")).includes("Changed"))visibleAt??=c.t;};
    for(let time=3002000;time<3030000;time+=2000){await c.run(time);c.tick(2000);}
    const event=3029990;await c.run(event);historyRows=[{...historyRows[0],title:"Changed conversation"},...historyRows.slice(1)];v.search.text="";
    await c.run(3030000);c.tick(2000);await c.run(3030000+delay+frame+1);
    report("sessions equal/change",{delay,frame,...equal,sameRef,eventToVisibleMs:visibleAt==null?null:visibleAt-event,selection:v.selected,searchRetained:v.search===search,filter:v.filter});
    expect(equal.reads).toBe(100);expect(equal.preparations).toBe(0);expect(equal.notifications).toBe(0);expect(equal.frames).toBe(0);expect(equal.rows).toBe(0);
    expect(sameRef).toBe(true);expect(visibleAt).toBe(3030000+delay+frame);expect(v.selected).toBe("key-5");expect(v.search).toBe(search);expect(v.filter).toBe("all");
    v.close();
  });
}

test("partial/nonzero/malformed history, equal recovery, overlap, valid empty and retained action",async()=>{
  const v=sidebar();await c.run(100);const original=v.rows;draw(v);const old=retained("sidebar-session-key-0");
  // No fake draw during baseline malformed assignment (old controller will set rows=undefined).
  c.onframe=()=>{};
  const observations:any[]=[];
  for(const failure of ["partial","nonzero","malformed","schema","unverified","foreign"]){
    failures.set("list",failure);v.sync(c.cx,true);await c.run(c.t+100);
    observations.push({failure,kept:v.rows===original,phase:status(v)});
  }
  const beforeAction=state.get("sessions.openreq");old({},c.cx);const staleAction=state.get("sessions.openreq")!==beforeAction;
  failures.clear();v.sync(c.cx,true);await c.run(c.t+100);const equalRef=v.rows===original,ready=status(v)==="ready";
  old({},c.cx);const revived=state.get("sessions.openreq")!==beforeAction;
  const before=reads.length;lag=750;v.sync(c.cx,true);await c.run(c.t+10);v.sync(c.cx,true);v.sync(c.cx,true);await c.run(c.t+1800);
  const overlap=reads.length-before;
  historyRows=[];v.sync(c.cx,true);await c.run(c.t+1100);const empty=v.rows?.length===0&&status(v)==="ready";
  report("sessions failures/overlap",{observations,equalRef,ready,staleAction,revived,overlap,empty});
  expect(observations.every(x=>x.kept&&x.phase==="stale")).toBe(true);expect(equalRef&&ready).toBe(true);
  expect(staleAction||revived).toBe(false);expect(overlap).toBe(2);expect(empty).toBe(true);v.close();
});

test("scope change before the 2 s tick and after retirement rejects late rows and callbacks",async()=>{
  const v=sidebar();await c.run(100);draw(v);const old=retained("sidebar-session-key-0");
  lag=750;historyRows=[row(7)];v.sync(c.cx,true);await c.run(c.t+10);
  spaces[0].active=false;spaces[1].active=true;historyRows=[row(8,second,spaces[1].folder)];
  old({},c.cx);const stalePost=!!state.get("sessions.openreq");
  lag=30;v.sync(c.cx);await c.run(c.t+1000);
  const correct=v.rows[0]?.key==="key-8"&&v.rows[0]?.space===second;
  const before=v.rows;lag=750;v.sync(c.cx,true);v.close();await c.run(c.t+800);
  report("session scope",{stalePost,correct,closedKept:v.rows===before});
  expect(stalePost).toBe(false);expect(correct).toBe(true);expect(v.rows).toBe(before);
});

test("dialog refresh retains explicit account/selection/preview and fences A-B-A late results",async()=>{
  historyRows=[row(1),row(2)];messages.set("key-1",[{role:"user",text:"First"}]);messages.set("key-2",[{role:"assistant",text:"Second account"}]);
  const v:any=new Sessions();v.init({},c.cx);await c.run(400);
  v.filter="all";v.search.text="Conversation";v.select(v.rows[1],c.cx);await c.run(500);
  const selected=v.selected.key,search=v.search,msg=v.messages;v.refresh(c.cx,true);await c.run(650);
  const selectionKept=v.selected.key===selected,previewKept=v.messages===msg;
  const oldSelection=v.selected;draw(v);const oldOpen=retained("sessions-resume");
  // Same logical key can be selected again while the original preview is still winding down.
  lag=750;messages.set(oldSelection.key,[{role:"user",text:"Old late"}]);v.select(oldSelection,c.cx);
  await c.run(660);lag=30;v.select(v.rows.find((r:any)=>r.key!==oldSelection.key),c.cx);await c.run(710);
  messages.set(oldSelection.key,[{role:"user",text:"New current"}]);v.select(oldSelection,c.cx);await c.run(1500);
  const latest=v.messages?.[0]?.text;
  oldOpen({},c.cx);const staleOpen=!!state.get("sessions.openreq");
  const current=v.messages;failures.set("preview","nonzero");v.refresh(c.cx,true);await c.run(1650);
  const previewStale=v.previewLane?.phase==="stale"&&v.messages===current;
  failures.clear();v.refresh(c.cx,true);await c.run(1800);const previewRecovered=v.previewLane?.phase==="ready"&&v.messages===current;
  report("dialog selection",{selectionKept,previewKept,latest,staleOpen,previewStale,previewRecovered,searchKept:v.search===search,filter:v.filter});
  expect(selectionKept&&previewKept).toBe(true);expect(latest).toBe("New current");expect(staleOpen).toBe(false);
  expect(previewStale&&previewRecovered).toBe(true);expect(v.search).toBe(search);expect(v.filter).toBe("all");v.close();
});

for(const [delay,frame] of [[30,16],[750,250]]){
  test(`Feature owner equal and change ${delay} / ${frame}`,async()=>{
    lag=delay;c=new Clock(frame);storage.set("history-section","features");
    const v=sidebar(),close=watchFeatures(c.cx,e=>{throw e;});
    await c.run(2*delay+frame+1);
    let prior=state.get("workspace.features"),visibleAt:number|null=null;
    c.onframe=()=>{
      const next=state.get("workspace.features");if(next!==prior){preparations++;prior=next;}
      draw(v);if(words(byId("feature-f0")).includes("Changed feature"))visibleAt??=c.t;
    };
    draw(v);const before=c.metrics(),input=v.search;v.filter="all";
    const tick=()=>c.intervals.filter(x=>x.ms===2000).at(-1)!.fn(c.cx);
    for(let i=1;i<=100;i++){await c.run(i*2000);tick();}
    await c.run(200000+delay+frame+1);const equal=diff(before,c.metrics());
    const event=201990;await c.run(event);features=[{...features[0],name:"Changed feature"},...features.slice(1)];
    await c.run(202000);tick();await c.run(202000+delay+frame+1);
    report("feature equal/change",{delay,frame,...equal,eventToVisibleMs:visibleAt==null?null:visibleAt-event,searchKept:v.search===input,filter:v.filter});
    expect(equal.reads).toBe(100);expect(equal.preparations).toBe(0);expect(equal.sharedWrites).toBe(0);expect(equal.frames).toBe(0);expect(equal.rows).toBe(0);
    expect(visibleAt).toBe(202000+delay+frame);expect(v.search).toBe(input);expect(v.filter).toBe("all");expect(actions).toEqual([]);
    close?.();v.close();
  });
}

test("local Feature owner list: equality, live worker, failed snapshot, retry and exact status action",async()=>{
  storage.set("history-section","features");historyRows=[];const v=sidebar();
  const close=watchFeatures(c.cx,e=>{throw e;});await c.run(200);
  let initial=v.rows,recordRef=state.get("workspace.features");c.onframe=()=>{
    const ref=state.get("workspace.features");if(ref!==recordRef){preparations++;recordRef=ref;}draw(v);
  };
  draw(v);const oldOpen=retained("feature-f0"),oldStatus=retained("feature-complete-f0");
  const before=c.metrics();
  for(let i=1;i<=100;i++){await c.run(i*2000);c.tick(2000+0); // sidebar owns the first 2 s callback
    c.intervals.filter(x=>x.ms===2000).at(-1)!.fn(c.cx);}
  await c.run(200100);
  const idle=diff(before,c.metrics());
  terms=[{address:"fixture-worker",state:"live",status:"working",labels:{"herdr.feature":"f0","herdr.task":"FIX-1","herdr.task.space":first}}];
  c.frame();await c.run(200150);const working=words(byId("feature-f0")).includes("Working");
  failures.set("features","schema");c.intervals.filter(x=>x.ms===2000).at(-1)!.fn(c.cx);await c.run(200250);
  const stale=state.get("workspace.features.refresh")?.phase,kept=state.get("workspace.features")?.[0]?.name==="Feature 0";
  oldOpen({},c.cx);oldStatus({},c.cx);await c.run(200350);
  const oldActions=actions.filter(a=>a[0]==="feature-update").length,queued=!!state.get("workspace.feature.request");
  // Do not let a baseline stale queued request actually enter the launch path.
  state.delete("workspace.feature.request");
  failures.clear();draw(v);click("features-refresh");c.tick(150);await c.run(200450);
  const recovered=state.get("workspace.features.refresh")?.phase;
  oldOpen({},c.cx);const revived=!!state.get("workspace.feature.request");
  // Fresh rendered toggle is checked against the actual owner row again; changed status refused.
  draw(v);const freshToggle=retained("feature-complete-f0");
  features=[{...features[0],status:"completed"},...features.slice(1)];freshToggle({},c.cx);await c.run(200550);
  const refused=actions.filter(a=>a[0]==="feature-update").length===oldActions;
  c.intervals.filter(x=>x.ms===2000).at(-1)!.fn(c.cx);await c.run(200650);
  const changed=state.get("workspace.features")?.[0]?.status==="completed";
  report("feature owner",{idle,working,stale,kept,oldActions,queued,recovered,revived,refused,changed,historyRetained:v.rows===initial});
  // Sidebar history retains its original 30 s cadence; isolate Feature no-op counts in fixture below.
  expect(idle.reads).toBe(106);expect(idle.preparations).toBe(0);expect(idle.frames).toBe(0);
  expect(working).toBe(true);expect(stale).toBe("stale");expect(kept).toBe(true);expect(oldActions).toBe(0);expect(queued).toBe(false);
  expect(recovered).toBe("ready");expect(revived).toBe(false);expect(refused).toBe(true);expect(changed).toBe(true);
  expect(actions.every(a=>a[0]==="feature-update"||a[0]==="toast")).toBe(true);close?.();v.close();
});

for(const [delay,frame] of [[30,16],[750,250]]){
  test(`machine link idle and delayed read ${delay} / ${frame}`,async()=>{
    lag=delay;c=new Clock(frame);
    const v:any=Object.create(Spaces.prototype);
    v.links=new MachineLinks((args:any)=>measured(args[0]==="machine"?"machines":"login-list",reply(args[0]==="machine"?{machines:links}:{terminals:[]})),()=>{throw Error("No login")});
    let prior=v.links.machines,visibleAt:number|null=null;
    c.onframe=()=>{if(prior!==v.links.machines){preparations++;prior=v.links.machines;}if(v.links.machines[0]?.state==="needs_login")visibleAt??=c.t;};
    v.refreshMachines(c.cx);await c.run(2*delay+frame+1);const before=c.metrics();
    // Existing 15 s schedule, no pending login. Count both underlying read calls.
    for(let i=1;i<=100;i++){await c.run(i*15000);v.refreshMachines(c.cx);}
    await c.run(1500000+2*delay+frame+1);const equal=diff(before,c.metrics());
    const event=1514990;await c.run(event);links=[{...links[0],state:"needs_login"}];
    await c.run(1515000);v.refreshMachines(c.cx);await c.run(1515000+2*delay+frame+1);
    const good=v.links.machines;
    links=[{...links[0],id:"replacement"}];failures.set("login-list","nonzero");v.refreshMachines(c.cx);await c.run(c.t+2*delay+frame+1);
    const retainedGood=v.links.machines===good,stale=v.links.lane?.phase;
    links=good;failures.clear();v.refreshMachines(c.cx);await c.run(c.t+2*delay+frame+1);
    const recovered=v.links.lane?.phase,kept=v.links.machines===good;
    const n=reads.length;v.refreshMachines(c.cx);v.refreshMachines(c.cx);v.refreshMachines(c.cx);await c.run(c.t+4*delay+frame+1);
    report("machine links",{delay,frame,...equal,eventToVisibleMs:visibleAt==null?null:visibleAt-event,retainedGood,stale,recovered,kept,overlapReads:reads.length-n});
    expect(equal.reads).toBe(200);expect(equal.preparations).toBe(0);expect(equal.notifications).toBe(0);expect(equal.frames).toBe(0);
    expect(visibleAt).toBe(1515000+2*delay+frame);expect(retainedGood).toBe(true);expect(stale).toBe("stale");expect(recovered).toBe("ready");expect(kept).toBe(true);
    expect(reads.length-n).toBe(4);expect(actions).toEqual([]);v.links.close?.();
  });
}

test("modeled absent root keeps its current background cadence and catches up on reveal",async()=>{
  historyRows=[row(0)];const v=sidebar();await c.run(100);
  const input=v.search;input.text="Conversation";v.selected="key-0";v.filter="all";
  let mounted=false,hiddenDraws=0,draws=0;
  c.onframe=()=>{if(mounted){draw(v);draws++;}else hiddenDraws++;}; // audit host proxy: skip description building when root absent
  const before=reads.length;
  historyRows=[{...historyRows[0],title:"Conversation changed while absent"}];
  for(let time=2000;time<=30000;time+=2000){await c.run(time);c.tick(2000);}
  await c.run(30100);
  expect(v.rows[0].title).toContain("changed while absent");expect(draws).toBe(0);
  mounted=true;c.frame();await c.run(30200);
  const visible=words(byId("sidebar-session-key-0")).includes("changed while absent");
  report("modeled hidden",{backgroundReads:reads.length-before,hiddenFrameRequests:hiddenDraws,hiddenDraws:0,revealDraws:draws,visible,selection:v.selected,filter:v.filter,searchKept:v.search===input});
  expect(reads.length-before).toBe(1);expect(visible).toBe(true);expect(v.selected).toBe("key-0");expect(v.filter).toBe("all");
  expect(v.search).toBe(input);expect(draws).toBe(1);v.close();
});

test("manual Feature read joins the active owner flight with one trailing read even with repeated clicks",async()=>{
  storage.set("history-section","features");historyRows=[];
  const v=sidebar(),close=watchFeatures(c.cx,e=>{throw e;});await c.run(200);draw(v);
  lag=750;const tick=()=>c.intervals.filter(x=>x.ms===2000).at(-1)!.fn(c.cx);
  const n=reads.filter(r=>r.kind==="features").length;
  tick();for(let i=0;i<5;i++){await c.run(c.t+10);click("features-refresh");c.tick(150);}
  await c.run(1800);
  const count=reads.filter(r=>r.kind==="features").length-n;
  report("feature overlap",{reads:count,actions:actions.length,status:state.get("workspace.features.refresh")?.phase});
  expect(count).toBe(2);expect(actions).toEqual([]);expect(state.get("workspace.features.refresh")?.phase).toBe("ready");
  close?.();v.close();
});

test.skipIf(baseline)("a replaced or closed Feature list owner cannot publish late or leave authority live",async()=>{
  // This additional assertion tests the new observer seam only; the same
  // baseline replay's preceding cases run without importing the new module.
  const {FeatureListReader}=await import("../../mods/tabs-tasks/feature-list-refresh.js");
  const old=new FeatureListReader();lag=750;features=[feature(1)];
  const late=old.read();
  lag=30;features=[feature(2)];
  const replacement=new FeatureListReader();const now=replacement.read();
  await c.run(100);expect(await now).toEqual(features);
  const value=state.get("workspace.features"),authority=state.get("workspace.features.refresh").authority;
  await c.run(800);expect(await late).toBeNull();
  expect(state.get("workspace.features")).toBe(value);
  expect(state.get("workspace.features.refresh").authority).toBe(authority);
  old.close();expect(state.get("workspace.features.refresh").authority).toBe(authority);
  replacement.close();expect(state.get("workspace.features.refresh")).toMatchObject({phase:"stale",hasGood:true});
  expect(state.get("workspace.features")).toBe(value);
});
