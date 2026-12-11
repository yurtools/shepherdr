// Execute native card/controller methods with inert Inputs and a fake local
// question service. No provider, core socket, task store, or native window.
import {expect,test} from "bun:test";
import {readFileSync} from "node:fs";
import * as asks from "../../core/asks.js";
const main=readFileSync(new URL("../../mods/chat/main.js",import.meta.url),"utf8");
const cardSource=readFileSync(new URL("../../mods/chat/cards.js",import.meta.url),"utf8");
const method=(name:string)=>{
 const found=main.match(new RegExp(`\\n  (?:async )?${name}\\([^\\n]*\\) \\{\\n[\\s\\S]*?\\n  \\}`));
 if(!found)throw Error("Missing real Chat method "+name);return found[0];
};
const input=()=>{
 const handlers=new Map<string,Function>();let text="";
 return {on(name:string,fn:Function){handlers.set(name,fn);},value:()=>text,
  set_value(s:string){text=s;},focus(){handlers.get("focus")?.({},cx);},
  blur(){handlers.get("blur")?.({},cx);},release(){handlers.clear();}};
};
const Cards=new Function("InputState",...Object.keys(asks),cardSource.replace(/^import .*\n/gm,"").replace(/^export /gm,"")+"\nreturn AskCards;")({new:input},...Object.values(asks));
let navigations:any[]=[],jobs:Promise<unknown>[]=[];
const cx:any={notify(){},timer:{after(_ms:number,fn:Function){fn(cx);}},spawn(fn:Function){jobs.push(Promise.resolve().then(()=>fn(cx)));}};
const flush=async()=>{while(jobs.length)await Promise.all(jobs.splice(0));};
const methods=["codexCard","asyncQuestionRows","asyncQuestionInScope","asyncQuestionBinding","asyncCodexAsks","asyncQuestionCurrent","refreshAsyncCodex","navigateAsyncCodex","answerAsyncCodex","asyncCodexCard"].map(method).join("\n");
const Controller=new Function("words","linkCtl","openTaskThread",`return class {${methods}}`)(asks.words,(id:string,label:string,fn:Function)=>({id,label,fn}),(...a:any[])=>navigations.push(a));
const row=(id="q-a",address="worker-a",state="open")=>({id,address,questionItemId:"call-a:0",questionRevision:"fixture-revision",question:{text:"Which mode?",header:"Mode",choices:[{label:"Keep"},{label:"Change"}]},at:1000,state,
 owner:"owner-a",task:{ref:"TEST-1",title:"One task",space:"space-a",feature:"feature-a",slug:"test",id:1}});
function host(own=false){
 jobs=[];navigations=[];
 const a:any=Object.assign(new Controller(),{addr:own?"worker-a":"owner-a",kind:"codex",scope:"a",workerTasks:()=>new Map([["worker-a",{ref:"TEST-1",space:"space-a",feature:"feature-a"}]]),
  copiedAskScope(){return this.scope;},asyncQuestionSnapshot:{ready:true,revision:1,rows:[row()]},asyncQuestionRefreshedAt:Date.now(),
  asyncQuestionCache:new Map(),asyncQuestionBusy:new Set(),asyncQuestionErrors:new Map(),
  toTerminal(){navigations.push(["own-terminal"]);},box:{focus(){navigations.push(["own-chat"]);}}});
 a.asyncCards=new Cards({retainDraft:true,reply:(ask:any,text:string,cx:any)=>a.answerAsyncCodex(ask,text,cx),
  navigateTerminal:(ask:any)=>a.navigateAsyncCodex(ask,"terminal"),navigateChat:(ask:any)=>a.navigateAsyncCodex(ask,"chat")},{focus(){},is_focused:()=>false});
 a.codexQuestions={snapshot:()=>a.asyncQuestionSnapshot,refresh:async()=>{},answer:async()=>{},dismiss:async()=>{}};
 return a;
}

test("owner cards require the current verified worker scope; own questions do not require blocked status",()=>{
 const a=host();a.asyncQuestionSnapshot.rows.push({...row("foreign-owner"),owner:"other"},{...row("foreign-feature"),task:{...row().task,feature:"other"}},row("foreign-worker","worker-b"));
 expect(a.asyncCodexAsks().map((x:any)=>x.questionId)).toEqual(["q-a"]);
 expect(host(true).asyncCodexAsks()).toHaveLength(1);
 a.machine="remote";expect(a.asyncCodexAsks()).toEqual([]);
});

test("equivalent service refreshes retain drafts; a changed payload cannot inherit one",()=>{
 const a=host(),first=a.asyncCodexAsks()[0];a.asyncCards.pick(first,0,0);
 a.asyncQuestionSnapshot=JSON.parse(JSON.stringify(a.asyncQuestionSnapshot));
 expect(a.asyncCodexAsks()[0]).toBe(first);
 expect(a.asyncCards.answerOf(first,a.asyncCards.state(first),0)).toBe("Keep");
 a.asyncQuestionSnapshot.rows[0].question.text="Different question?";
 const changed=a.asyncCodexAsks()[0];expect(changed).not.toBe(first);
 expect(a.asyncCards.answerOf(changed,a.asyncCards.state(changed),0)).toBe("");
 expect(a.asyncQuestionCurrent(first)).toBe(false);
});

test("transient source absence preserves an unavailable draft; explicit closure retires it",()=>{
 const a=host(),ask=a.asyncCodexAsks()[0];a.asyncCards.pick(ask,0,1);
 a.asyncQuestionSnapshot.rows=[];expect(a.asyncCodexAsks()[0]).toBe(ask);
 expect(a.asyncQuestionCurrent(ask)).toBe(false);
 expect(a.asyncCodexCard(ask).strips.some((s:any)=>s.key==="submit")).toBe(false);
 a.asyncQuestionSnapshot.rows=[row()];expect(a.asyncCodexAsks()[0]).toBe(ask);
 expect(a.asyncCards.answerOf(ask,a.asyncCards.state(ask),0)).toBe("Change");
 a.asyncQuestionSnapshot.rows[0].state="answered";expect(a.asyncCodexAsks()).toEqual([]);
 expect(a.asyncCards.states.size).toBe(0);
});

test("one in-flight answer wins locally, failure keeps the draft and explicit retry remains possible",async()=>{
 const a=host(),ask=a.asyncCodexAsks()[0];let sends=0;
 a.codexQuestions.answer=async(id:string,answer:string)=>{sends++;expect(id).toBe("q-a");expect(answer).toBe("Keep");throw Error("offline");};
 a.asyncCards.pick(ask,0,0);a.asyncCards.submit(ask,cx);a.asyncCards.submit(ask,cx);
 await flush();expect(sends).toBe(1);expect(a.asyncQuestionErrors.get("q-a")).toBe("offline");
 expect(a.asyncCards.answerOf(ask,a.asyncCards.state(ask),0)).toBe("Keep");
 a.asyncCards.submit(ask,cx);await flush();expect(sends).toBe(2);
});

test("unavailable, stale, replaced, hidden and closed presentations cannot send",async()=>{
 for(const invalidate of [(a:any)=>a.asyncQuestionSnapshot.ready=false,(a:any)=>a.asyncQuestionRefreshedAt=0,
  (a:any)=>a.scope="b",(a:any)=>a.taskPanelHidden=true,(a:any)=>a.chatClosed=true]){
  const a=host(),ask=a.asyncCodexAsks()[0];let sends=0;a.codexQuestions.answer=async()=>{sends++;};
  invalidate(a);a.answerAsyncCodex(ask,asks.answers(ask.req,{"Which mode?":"Keep"}),cx);await flush();expect(sends).toBe(0);
 }
 const a=host(),ask=a.asyncCodexAsks()[0];let sends=0;a.codexQuestions.answer=async()=>{sends++;};
 a.answerAsyncCodex(ask,asks.answers(ask.req,{"Which mode?":"Keep"}),cx);a.scope="replaced-before-dispatch";await flush();expect(sends).toBe(0);
});

test("terminal and Chat links only navigate to the asking worker and keep its draft",()=>{
 const a=host(),ask=a.asyncCodexAsks()[0];a.asyncCards.pick(ask,0,1);
 const parts=a.asyncCards.strips(ask,{who:"TEST-1"});
 parts[0].links.find((x:any)=>x.id===`ask-terminal-${ask.id}`).fn(cx);
 parts.find((x:any)=>x.key==="q0-chat").fn(cx);
 expect(navigations).toEqual([["worker-a","TEST-1","One task","terminal"],["worker-a","TEST-1","One task","chat"]]);
 expect(a.asyncCards.answerOf(ask,a.asyncCards.state(ask),0)).toBe("Change");expect(jobs).toHaveLength(0);
 const own=host(true),ownAsk=own.asyncCodexAsks()[0];own.navigateAsyncCodex(ownAsk,"terminal");own.navigateAsyncCodex(ownAsk,"chat");
 expect(navigations).toEqual([["own-terminal"],["own-chat"]]);
});

test("dismiss is a service-only action and sending/receipt never claims answered",async()=>{
 const a=host(),ask=a.asyncCodexAsks()[0];let dismisses=0,answers=0;
 a.codexQuestions.dismiss=async()=>{dismisses++;};a.codexQuestions.answer=async()=>{answers++;};
 a.asyncCards.dismiss(ask,cx);await flush();expect(dismisses).toBe(1);expect(answers).toBe(0);expect(navigations).toEqual([]);
 for(const state of ["sending","sent","uncertain"]){
  a.asyncQuestionSnapshot.rows[0].state=state;const card=a.asyncCodexCard(a.asyncCodexAsks()[0]);
  expect(card.strips.some((s:any)=>s.key==="submit")).toBe(false);
  expect(card.strips.find((s:any)=>s.key==="status").text).not.toContain("answered");
 }
});

test("question Other focus survives redraw, clears on blur/removal; legacy submits retain their old lifetime",()=>{
 const a=host(),ask=a.asyncCodexAsks()[0];a.asyncCards.openOther(ask,0,cx);
 const q=a.asyncCards.state(ask);expect(a.asyncCards.hasFocus()).toBe(true);
 q.boxes[0].blur();expect(a.asyncCards.hasFocus()).toBe(false);
 q.boxes[0].focus();expect(a.asyncCards.hasFocus(()=>false)).toBe(false);
 a.asyncCards.keep([]);expect(a.asyncCards.hasFocus()).toBe(false);
 let replies=0;const legacy=new Cards({reply(){replies++;}},{focus(){}});
 legacy.pick(ask,0,0);legacy.submit(ask,cx);expect(replies).toBe(1);expect(legacy.states.size).toBe(0);
});

test("failed refresh disables last-good cards and late refresh cannot publish across a scope change",async()=>{
 const a=host(),ask=a.asyncCodexAsks()[0];a.codexQuestions.refresh=async()=>{throw Error("offline");};
 await a.refreshAsyncCodex(cx);expect(a.asyncQuestionSnapshot.ready).toBe(false);expect(a.asyncQuestionCurrent(ask)).toBe(false);
 const b=host();let release:any;b.codexQuestions.refresh=()=>new Promise(yes=>release=yes);
 const before=b.asyncQuestionSnapshot,pending=b.refreshAsyncCodex(cx);b.scope="other";release();await pending;
 expect(b.asyncQuestionSnapshot).toBe(before);expect(b.asyncQuestionRefreshedAt).toBeGreaterThan(0);
});

test("async questions never enter the legacy numbered-screen card",()=>{
 const a=host(true);a.status=()=>"blocked";
 const legacy={kind:"ask",id:"blocking",at:1,questions:[{text:"Blocking?",header:"Mode",choices:[{label:"Keep"}]}]};
 a.conv={items:[legacy,{...legacy,id:"async",async:true}]};
 expect(a.codexCard().item).toBe(legacy);
 a.conv.items=[{...legacy,id:"async",async:true}];expect(a.codexCard()).toBeNull();
});
