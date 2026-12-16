// Actual Chat methods with inert host/transport boundaries. No Chat.init,
// provider process, hook decision, or live pane command runs in this suite.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chatPresentation } from "../mods/chat/presentation-state.js";
import { codexOnScreen, codexQuestions, codexSteps } from "../core/asks.js";
import { terminalStamp } from "../core/remote-session.js";
import { RefreshLane } from "../core/pane-refresh.js";
import { ScreenWatch } from "../core/screens.js";
import { asPerson, sendAsPerson } from "../core/person.js";
import { remoteChatIo } from "../core/remote-session.js";

const source=readFileSync(new URL("../mods/chat/main.js",import.meta.url),"utf8");
const method=(name:string)=>{
  const match=new RegExp(`^  (?:async )?${name}\\(`,"m").exec(source)!;
  return source.slice(match.index,source.indexOf("\n  }",match.index)+4);
};
const mount={kind:"pane",pane:"fictional-pane",tab:"fictional-tab"};
const receipt=(patch:any={})=>({version:1,epoch:0,source:"fictional-source",key:null,visible:false,terminal:null,mod:null,...patch});
const pane=(presentation:any=receipt())=>({pane:mount.pane,tab:mount.tab,mod:"chat",presentation});
const alternate={...mount,key:"fictional-key",alternate:true};

test("older hosts retain ordinary Chat behavior, but cannot activate an alternate",()=>{
  expect(chatPresentation(mount,[{...pane(),presentation:undefined}],"fictional-agent")).toEqual({supported:false,active:true,token:null});
  expect(chatPresentation(alternate,[{...pane(),presentation:undefined}],"fictional-agent").active).toBe(false);
  expect(chatPresentation(null,[],"fictional-agent").active).toBe(true);
});

test("base Chat requires its exact pane and matching retained terminal presentation",()=>{
  const hidden=pane(receipt({key:"fictional-key",terminal:"fictional-agent",visible:true,epoch:1}));
  expect(chatPresentation(mount,[hidden],"fictional-agent").active).toBe(false);
  hidden.presentation.visible=false;
  expect(chatPresentation(mount,[hidden],"fictional-agent").active).toBe(true);
  hidden.presentation.terminal="different-agent";
  expect(chatPresentation(mount,[hidden],"fictional-agent").active).toBe(false);
  expect(chatPresentation(mount,[hidden,hidden],"fictional-agent").supported).toBe(false);
});

test("two explicit base Chat mounts keep independent presentation ownership in a split",()=>{
  const first={...mount,alternate:false},second={...first,pane:"fictional-second"};
  const a=pane(receipt({key:"terminal",terminal:"fictional-agent",visible:true,epoch:1}));
  const b={...pane(receipt()),pane:second.pane};
  expect(chatPresentation(first,[a,b],"fictional-agent").active).toBe(false);
  expect(chatPresentation(second,[a,b],"other-agent").active).toBe(true);
  expect(chatPresentation({...first,pane:"unknown"},[a,b],"fictional-agent").active).toBe(false);
  expect(chatPresentation({...first,alternate:"invalid"},[a,b],"fictional-agent").active).toBe(false);
});

test("alternate waits for the host commit and is fenced by key, source pane and base terminal",()=>{
  const p:any={...pane(),mod:null,terminal:"fictional-agent"};
  expect(chatPresentation(alternate,[p],"fictional-agent").active).toBe(false);
  p.presentation=receipt({key:alternate.key,mod:"chat",visible:true,epoch:1});
  expect(chatPresentation(alternate,[p],"fictional-agent").active).toBe(true);
  for(const patch of [{key:"another-key"},{source:null},{visible:false},{mod:"other"},{epoch:-1}])
    expect(chatPresentation(alternate,[{...p,presentation:{...p.presentation,...patch}}],"fictional-agent").active).toBe(false);
  expect(chatPresentation(alternate,[{...p,terminal:"different-agent"}],"fictional-agent").active).toBe(false);
  expect(chatPresentation(alternate,[{...p,tab:"different-tab"}],"fictional-agent").active).toBe(false);
});

test("companion alternate Chat binds the projected owner through its exact display-shell record",()=>{
  const p:any={...pane(receipt({key:alternate.key,mod:"chat",visible:true,epoch:1})),mod:null,terminal:"fictional-shell"};
  const record={pane:mount.pane,tab:mount.tab,mode:"terminal",terminal:"fictional-agent"},context={id:"fictional-companion",record};
  expect(chatPresentation(alternate,[p],"fictional-agent",context).active).toBe(true);
  expect(chatPresentation(alternate,[p],"fictional-agent").active).toBe(false);
  for(const patch of [{pane:"other"},{tab:"other"},{terminal:"other"},{mode:"chat"}])
    expect(chatPresentation(alternate,[p],"fictional-agent",{...context,record:{...record,...patch}}).active).toBe(false);
});

function fixture(extra:string[]=[]) {
  let inventory:any[]=[pane()]; const values=new Map<string,any>(), jobs:any[]=[],timers:any[]=[],events:string[]=[];
  const C=new Function("chatPresentation","currentPanes","shared","setShared","KEY_HOLDER","dialogHolds","keysElsewhere","liveHolder","codexOnScreen","codexSteps","terminalStamp","toast","RefreshLane","viewTrace","note","focused","plainError",`return class {${[
    "presentationState","presentationBlocked","presentationCurrent","presentationVerified","syncPresentation","notePresentationVoice",...extra,
  ].map(method).join("\n")}}`)(chatPresentation,()=>inventory,(key:string)=>values.get(key),(key:string,v:any)=>values.set(key,v),"keyboard.holder",()=>false,()=>false,(v:any)=>v,codexOnScreen,codexSteps,terminalStamp,()=>{},RefreshLane,()=>({mark(){},finish(){}}),()=>{},()=>({pane:mount.pane}),String);
  const chat:any=new C(); Object.assign(chat,{addr:"fictional-agent",presentationMount:mount,phase:"ready",historyClosed:false,
    box:{focus(){events.push("composer-focus");}},findBox:{focus(){events.push("find-focus");}},areaKey:()=>mount.pane,
    dict:{state:"idle",cancel(){events.push("cancel-dictation");}},history:{suspend(){events.push("suspend-history");}},
    readLatest:async()=>events.push("read-log"),readRequests:async()=>events.push("read-requests"),
    hangup:async()=>{chat.call=null;events.push("hangup");},
  });
  const cx:any={notify(){},spawn(fn:any){jobs.push(Promise.resolve().then(()=>fn(cx)));},sleep:async()=>{},timer:{after(_ms:number,fn:any){timers.push(fn);return{cancel(){}};}}};
  const show=(visible:boolean)=>{inventory[0]={...inventory[0],presentation:receipt({key:"fictional-key",terminal:chat.addr,visible,epoch:inventory[0].presentation.epoch+1})};};
  return {chat,cx,events,jobs,timers,values,get inventory(){return inventory;},set inventory(v:any[]){inventory=v;},show,
    ready(){chat.presentationRead=chat.presentationState().token;},drain(){for(const fn of timers.splice(0))fn(cx);}};
}

test("cover retains draft, Find, scroll and history, revokes reads, and refreshes on reveal",async()=>{
  const f=fixture(),c=f.chat; f.ready();c.syncPresentation(f.cx);
  const retained={draft:{words:"keep this"},scroll:{at:42},findSelected:{id:"old"},history:c.history};Object.assign(c,retained);
  c.chatRead={dispose(){f.events.push("dispose-log");}};c.askRead={dispose(){f.events.push("dispose-requests");}};
  c.jobObservation={invalidate(){f.events.push("invalidate-jobs");}};c.call={};
  const before=c.presentationState().token;f.show(true);c.syncPresentation(f.cx);await Promise.all(f.jobs);
  expect(c.presentationCurrent(before)).toBe(false);expect(c.presentationBlocked()).toBe(true);
  expect(f.events).toEqual(["dispose-log","dispose-requests","invalidate-jobs","suspend-history","cancel-dictation","hangup"]);
  for(const key of Object.keys(retained))expect(c[key]).toBe((retained as any)[key]);
  f.show(false);c.syncPresentation(f.cx);await Promise.all(f.jobs);
  expect(c.presentationVerified()).toBe(false);expect(c.presentationCurrent(before)).toBe(false);
  expect(f.events.slice(-2)).toEqual(["read-log","read-requests"]);f.ready();expect(c.presentationVerified()).toBe(true);
});

for(const find of [false,true])test(`delayed ${find?"Find":"composer"} focus cannot cross cover and reveal`,()=>{
  const f=fixture(["refocus"]);f.chat.finding=find;f.chat.refocus(true,true,f.cx);
  f.show(true);f.show(false);f.drain();expect(f.events).toEqual([]);
  f.chat.refocus(true,true,f.cx);f.drain();expect(f.events.length).toBe(find?1:2);
});

for(const boundary of ["read","keys","sleep"])test(`native Codex answer stops across cover/reveal during ${boundary}`,async()=>{
  const f=fixture(["answerCodex"]),c=f.chat,qs=codexQuestions({questions:[{question:"Fixture one?",options:["A","B"]},{question:"Fixture two?",options:["C","D"]}]});
  const item={id:"q0",text:"Fixture one?",questions:qs},ask={item},sent:string[][]=[];
  Object.assign(c,{kind:"codex",path:"/fictional/session",readEpoch:1,t:{address:c.addr,created_ms:1,pid:10,foreground:{pid:11}},codexCard:()=>ask,
    sendIo:()=>({hc:async(args:string[])=>{sent.push(args);if(args[0]===boundary){f.show(true);f.show(false);}return{code:0,stdout:"Question 1/2 (2 unanswered) Fixture one? 1. A 2. B"};}})});
  f.cx.sleep=async()=>{if(boundary==="sleep"){f.show(true);f.show(false);}};f.ready();
  c.answerCodex(ask,JSON.stringify({hookSpecificOutput:{decision:{updatedInput:{answers:{"Fixture one?":"A","Fixture two?":"D"}}}}}),f.cx);
  await Promise.all(f.jobs);expect(sent.map(a=>a[0])).toEqual(boundary==="read"?["read"]:["read","keys"]);expect(c.codexAnswerBusy).toBeNull();
});

test("covered Chat cannot read, start, send, drain, focus or mutate queue/draft",async()=>{
  const f=fixture(["readLatest","readRequests","send","deliver","enter","drainQueue","startAgent","adoptSlot","stopJob","refocus"]),c=f.chat;
  c.readLatest=Object.getPrototypeOf(c).readLatest;c.readRequests=Object.getPrototypeOf(c).readRequests;
  c.box={value(){throw Error("hidden draft accessed");}};c.queue=[{text:"held"}];c.askScope=()=>"fictional";
  f.show(true);
  expect(await c.readLatest(f.cx,true)).toBe(false);expect(await c.readRequests(f.cx)).toBeUndefined();
  for(const run of [()=>c.send(f.cx),()=>c.enter(f.cx),()=>c.deliver({text:"hidden"},f.cx),()=>c.startAgent(null,f.cx),()=>c.adoptSlot(f.cx),()=>c.drainQueue(f.cx),()=>c.stopJob({},f.cx),()=>c.refocus(true,true,f.cx)])expect(run).not.toThrow();
  expect(c.queue).toEqual([{text:"held"}]);expect(f.jobs).toEqual([]);expect(f.timers).toEqual([]);
});

test("voice busy receipt names the exact presentation and clears on cancellation",()=>{
  const f=fixture(),c=f.chat;c.dict.state="recording";c.notePresentationVoice();
  expect(f.values.get("chat.presentation.voice")[mount.pane]).toEqual({source:"fictional-source",epoch:0,key:null,busy:true});
  c.dict.state="idle";c.notePresentationVoice();expect(f.values.get("chat.presentation.voice")).toEqual({});
  c.call={};c.notePresentationVoice();f.show(true);c.notePresentationVoice();expect(f.values.get("chat.presentation.voice")).toEqual({});
});

test("explicit base init stays inert before publication and recovers without caching an older-host fallback",()=>{
  const f=fixture(),c=f.chat;c.explicitPresentation=true;c.presentationMount={...mount,alternate:false};
  f.inventory=[];expect(c.presentationBlocked()).toBe(true);expect(c.presentationUnsupported).toBeUndefined();
  f.inventory=[pane()];expect(c.presentationBlocked()).toBe(false);expect(c.presentationUnsupported).toBeUndefined();
  c.presentationMount={...mount,alternate:"invalid"};expect(c.presentationBlocked()).toBe(true);
  c.presentationMount={...mount,pane:"",alternate:false};expect(c.presentationBlocked()).toBe(true);
});

test("a late transcript read cannot restore decision authority across unseen cover and reveal",async()=>{
  const f=fixture(["readLatest","readScope"]),c=f.chat;let finish:any;
  c.readLatest=Object.getPrototypeOf(c).readLatest;c.path="/fictional/log";c.kind="codex";c.conv={items:["retained"]};c.retryPreparation=()=>{};
  const gate=new Promise(resolve=>{finish=resolve;});
  c.pull=async(_cx:any,_manual:any,_retry:any,read:any)=>{await gate;return read.current();};
  const old=c.conv,pending=c.readLatest(f.cx,false);f.show(true);f.show(false);finish();await pending;
  expect(c.conv).toBe(old);expect(c.presentationRead).toBeUndefined();expect(c.chatRead.phase).toBe("error");
  c.pull=async()=>true;await c.readLatest(f.cx,false);
  expect(c.chatRead.phase).toBe("ready");expect(c.presentationVerified()).toBe(true);
});

test("a start-screen answer rechecks the same presentation before its terminal key write",async()=>{
  const f=fixture(["pressScreen"]),c=f.chat,saved:any[]=[];
  const text="Do you trust the files in this folder?\n\n ❯ 1. Yes, proceed\n   2. No, exit\n\nEnter to confirm · Esc to exit",sent:any[]=[];
  c.screens=new ScreenWatch({hc:async(args:any[])=>{sent.push(args);if(args[0]==="read"&&sent.length>2){f.show(true);f.show(false);}return{code:0,stdout:text};},cards:()=>saved,save:(_addr:any,rows:any[])=>saved.splice(0,saved.length,...rows)});
  const terminal={address:c.addr,state:"live",foreground:{name:"claude"},created_ms:0};
  await c.screens.tick(c.addr,terminal,100000);await c.screens.tick(c.addr,terminal,102000);c.screenBusy=new Set();c.screenErr=new Map();
  c.pressScreen(saved[0],0,f.cx);await Promise.all(f.jobs);
  expect(sent.map(a=>a[0])).toEqual(["read","read","read"]);expect(saved[0].state).toBe("open");expect(c.screenBusy.size).toBe(0);
});

test("person transport fallback cannot write after connect crossed cover/reveal, while older-host fallback remains",async()=>{
  for(const supported of [true,false]){
    let token:any=supported?"before":null,writes=0;
    const hc=async()=>{writes++;return{code:0,stdout:"{}"};},exec=async()=>{if(supported)token="after";return{code:1,stdout:""};};
    const C=new Function("personHc","asPerson","sendAsPerson","hc","exec","remoteChatIo",`return class {${method("sendIo")}}`)(asPerson({hc,exec}),asPerson,sendAsPerson,hc,exec,remoteChatIo);
    const c:any=new C();Object.assign(c,{addr:"fictional-agent",kind:"codex",machine:null,path:"/fictional/log",presentationState:()=>({token}),presentationCurrent:(t:any)=>t===token,gatedFeature:()=>false,status:()=>"idle"});
    const pending=c.sendIo({sleep:async()=>{}}).hc(["send",c.addr,"fictional words"]);
    if(supported)await expect(pending).rejects.toThrow("Chat view changed");else expect((await pending).code).toBe(0);
    expect(writes).toBe(supported?0:1);
  }
});

test("open Find's own timer cannot take focus after cover/reveal",()=>{
  const f=fixture(["openFind"]);f.chat.myPane=()=>mount.pane;f.chat.openFind(f.cx);f.show(true);f.show(false);f.drain();expect(f.events).toEqual([]);
});

for(const boundary of ["queued","runner","owner"])test(`background Stop refuses stale ${boundary} work`,async()=>{
  const f=fixture(["stopJob"]),c=f.chat;let release:any;
  const gate=new Promise(resolve=>release=resolve);c.t={foreground:{pid:11}};c.kind="codex";c.jobStopping=new Set();
  c.runThere=async()=>{f.events.push("stop-write");return{code:0};};
  c.bgJobs={stop:async(run:any)=>{await gate;return run("fictional stop",[]);}};
  c.stopJob({id:"fictional-job"},f.cx);
  if(boundary!=="queued")await Promise.resolve();
  if(boundary==="owner")c.t={foreground:{pid:12}};else{f.show(true);f.show(false);}
  release();await Promise.all(f.jobs);expect(f.events).toEqual([]);expect(c.jobStopping.size).toBe(0);
});

for(const kind of ["claude","codex"])test(`retained ${kind} rewind stops before follow-up keys and a stale Terminal switch`,async()=>{
  const f=fixture(["rewind"]),c=f.chat;c.kind=kind;c.path="/fictional/log";c.status=()=>"idle";c.conv={items:[{kind:"user",id:"first"},{kind:"user",id:"second"}]};
  c.toTerminal=()=>f.events.push("terminal");c.sendIo=()=>({hc:async(args:string[])=>{f.events.push(args[0]);return{code:0};}});
  f.cx.sleep=async()=>{f.show(true);f.show(false);};c.rewind({of:"first"},f.cx);await Promise.all(f.jobs);
  expect(f.events).toEqual([kind==="claude"?"send":"keys"]);
});

test("cold alternate metadata uses the existing owner without lifecycle writes and fences late account replies",async()=>{
  for(const stale of [false,true]){
    const f=fixture(),c=f.chat;let release:any;
    const gate=new Promise(resolve=>release=resolve),calls:string[]=[];
    const agent={defaults:async()=>{await gate;return{home:"/fictional/account",model:"fictional-model"};},profiles:async()=>[{home:"/fictional/account",name:"Fixture"}],launchPrefix:()=>["CODEX_HOME=/fictional/account","codex"],NAMES:{codex:"Codex"}};
    const slash={skills:async()=>["fixture-skill"],commands:async()=>["fixture-command"]};
    const load=new Function("agent","slash",`return ({${method("loadAgentMetadata")}}).loadAgentMetadata`)(agent,slash);
    Object.assign(c,{alternatePresentation:true,t:{foreground:{pid:11,cwd:"/fictional",argv:["codex","--fixture"]}},loadFirst:()=>calls.push("first"),assistant:()=>true,loadTasks:async()=>calls.push("tasks"),loadReach:async()=>calls.push("reach"),loadSpaceTasks:async()=>calls.push("space-tasks")});
    load.call(c,c.t,"codex",f.cx);if(stale){f.show(true);f.show(false);}release();await Promise.all(f.jobs);
    if(stale){expect(c.dflt).toBeUndefined();expect(c.skills).toBeUndefined();expect(c.cmds).toBeUndefined();}
    else{expect(c.dflt.home).toBe("/fictional/account");expect(c.skills).toEqual(["fixture-skill"]);expect(c.cmds).toEqual(["fixture-command"]);expect(c.profileName).toBe("Fixture");expect(c.argv).toEqual(["CODEX_HOME=/fictional/account","codex","--fixture"]);expect(calls).toEqual(["first","tasks","reach","space-tasks"]);}
  }
});

test("discard preparation cannot switch the returned view after its final owner check crosses cover/reveal",async()=>{
  const f=fixture(),c=f.chat,req={address:c.addr,path:"/fictional/log",pid:11,id:"turn",token:"exact"};let reads=0;
  const hc=async()=>{if(++reads===2){f.show(true);f.show(false);}return{code:0,stdout:JSON.stringify({state:"live",foreground:{pid:11},status:{state:"idle"}})};};
  const open=new Function("hc","exec","FIND","PAGE","records","discardableTurn","agent","openCard","toast","plainError",`return ({${method("openDiscard")}}).openDiscard`)(hc,async()=>({code:0,stdout:req.path}),"fictional FIND",200,()=>({head:[null,null,null,"paginated"],records:[]}),()=>({closed:true,id:req.id,token:req.token}),{sessionOf:()=>"fixture"},()=>false,()=>{},String);
  Object.assign(c,{kind:"codex",path:req.path,queue:[],pending:[],asks:[],log:async()=>({code:0,stdout:"fixture"}),toTerminal:()=>f.events.push("terminal")});
  open.call(c,req,f.cx);await Promise.all(f.jobs);expect(reads).toBe(2);expect(f.events).toEqual([]);
});

test("lost-session inspection cannot consume recovery or its shared claim after cover/reveal",async()=>{
  for(const boundary of ["get","read"]){
    const f=fixture(),c=f.chat;let recovered=0;
    const t={address:"fictional-worker",state:"live",argv:["codex"],labels:{}};
    const hc=async(args:string[])=>{if(args[0]===boundary){f.show(true);f.show(false);}return{code:0,stdout:args[0]==="get"?JSON.stringify(t):"No conversation found"};};
    const check=new Function("hc","cliOf","agent","LOST","shared","setShared",`return ({${method("checkLost")}}).checkLost`)(hc,()=>"codex",{freshArgv:()=>["codex"]},/No conversation found/,(key:string)=>f.values.get(key),(key:string,v:any)=>f.values.set(key,v));
    c.lostTried=new Set();c.lostSession=async()=>{recovered++;};
    expect(await check.call(c,t.address,f.cx,boundary==="get"?null:t)).toBe(false);
    expect(recovered).toBe(0);expect(c.lostTried.has(t.address)).toBe(false);expect(f.values.get("chat.lost")).toBeUndefined();
  }
});

test("a canceled admitted recovery preparation releases only its own unstarted claim",async()=>{
  const f=fixture(),c=f.chat,t={address:"fictional-worker",state:"live",argv:["codex"],labels:{}};
  const check=new Function("hc","cliOf","agent","LOST","shared","setShared",`return ({${method("checkLost")}}).checkLost`)(async()=>({code:0,stdout:"No conversation found"}),()=>"codex",{freshArgv:()=>["codex"]},/No conversation found/,(key:string)=>f.values.get(key),(key:string,v:any)=>f.values.set(key,v));
  c.lostTried=new Set();c.lostSession=async()=>{f.show(true);f.show(false);return false;};
  expect(await check.call(c,t.address,f.cx,t)).toBe(false);expect(c.lostTried.has(t.address)).toBe(false);expect(f.values.get("chat.lost")).toEqual({});
});

for(const boundary of ["template","tooling","admission"])test(`lost-session restart cannot launch after ${boundary} preparation crosses cover/reveal`,async()=>{
  const f=fixture(),c=f.chat;let writes=0;
  const lost=new Function("assistant","readTextFile","home","lostMessage","INSTRUCTION_ROLES","appendLaunchContext","nativeAdmission","hc","shellWord","refusal","WORDS","sessionStarted","sessionFailed",`return ({${method("lostSession")}}).lostSession`)(
    ()=>true,async()=>{if(boundary==="template"){f.show(true);f.show(false);}return"fictional template";},()=>"/fictional",()=>"fictional handoff",
    ["coordinator"],async(_body: string, _invoke: unknown, role: string, space: string)=>{
      expect([role,space]).toEqual(["coordinator","fictional-space"]);
      f.show(true);f.show(false);
      return "fictional handoff with tooling";
    },
    async(_request:any,run:any)=>{if(boundary==="admission"){f.show(true);f.show(false);}return run({effect:(fn:any)=>fn()});},async()=>{writes++;return{code:0};},String,String,{sessionGone:"gone"},"started",String);
  c.workerTasks=()=>new Map();
  const labels=boundary==="tooling"?{"herdr.role":"coordinator","herdr.coordinator.space":"fictional-space"}:{};
  const result=await lost.call(c,{address:c.addr,state:"live",created_ms:1,labels},"codex",["codex"],f.cx);
  expect(result).toBe(false);expect(writes).toBe(0);
});

test("a successful ended-owner recovery publishes and expires its new-scope notice without renewing the old action lease",async()=>{
  const f=fixture(),c=f.chat;c.readEpoch=1;
  const lost=new Function("assistant","lostMessage","agent","WORDS","sessionStarted","sessionFailed",`return ({${method("lostSession")}}).lostSession`)(()=>false,()=>"fictional handoff",{restart:async()=>"fictional-next"},{sessionGone:"gone"},"started",String);
  c.workerTasks=()=>new Map();c.myPane=()=>mount.pane;c.follow_to=(address:string)=>{c.addr=address;c.readEpoch++;};
  const original=c.presentationState().token;
  expect(await lost.call(c,{address:c.addr,state:"finished",created_ms:1,labels:{}},"codex",["codex"],f.cx)).toBe(true);
  expect(c.addr).toBe("fictional-next");expect(c.note.text).toBe("started");expect(f.timers).toHaveLength(1);
  f.drain();expect(c.note).toBeNull();expect(c.readEpoch).toBe(2);
  // The presentation token is unchanged for a plain base; owner/read epoch
  // fencing, not a weakened action check, is what allows the notice cleanup.
  expect(c.presentationState().token).toBe(original);
});

test("alternate Chat explains change and restart controls without silently accepting them",()=>{
  const messages:any[]=[];
  const C=new Function("toast",`return class {${["applyPick","restartAssistant"].map(method).join("\n")}}`)((v:any)=>messages.push(v));
  const c:any=new C();c.alternatePresentation=true;c.presentationBlocked=()=>false;
  c.applyPick({},{});c.restartAssistant({});expect(messages).toHaveLength(2);
  expect(messages.every(m=>m.body==="Open Terminal to change or restart this agent.")).toBe(true);
});

for(const action of ["applyPick","restartAssistant"])test(`base ${action} cannot start a restart after its owner lookup crosses cover/reveal`,async()=>{
  const f=fixture(),c=f.chat;let restarts=0;
  const agent={restart:async()=>{restarts++;},defaults:async()=>({home:"fixture"})};
  const C=new Function("hc","agent","toast","plainError",`return class {${method(action)}}`)(async()=>{f.show(true);f.show(false);return{code:0,stdout:JSON.stringify({foreground:{pid:11}})};},agent,()=>{},String);
  Object.assign(c,{myPane:()=>mount.pane,gatedFeature:()=>false,t:{foreground:{pid:11}},kind:"codex",follow_to:()=>f.events.push("follow"),follow:()=>{}});
  if(action==="applyPick")C.prototype[action].call(c,{},f.cx);else C.prototype[action].call(c,f.cx);
  await Promise.all(f.jobs);expect(restarts).toBe(0);expect(c.restarting).toBe(false);expect(f.events).toEqual([]);
});
