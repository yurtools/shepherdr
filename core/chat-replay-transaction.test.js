import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatReader } from "./chat-reader.js";
import { Conversation, LOG } from "./chat-log.js";

const at = "2026-01-01T12:00:00Z";
const entry = (i, type, body) => ({kind:"J",off:i*100, data:JSON.stringify({timestamp:at,type,...body})});
const response = (i,payload) => entry(i,"response_item",{payload});
const codex = (i,role,text) => response(i,{type:"message",role,content:[{type:role==="user"?"input_text":"output_text",text}]});
const user = (i,content,extra={}) => entry(i,"user",{message:{role:"user",content},...extra});
const assistant = (i,id,...content) => entry(i,"assistant",{message:{role:"assistant",model:"synthetic",id,content}});
const text = text => ({type:"text",text});
const call = (id,name,input) => ({type:"tool_use",id,name,input});
const result = (i,data) => ({kind:"R",off:i*100,data});
const replay = (kind,records) => {const c=new Conversation(kind);c.feed(records);return c;};

const fixtures = {
  codex:[
    codex(1,"user","Question for the fixture"),codex(2,"assistant","Response"),
    response(3,{type:"function_call",name:"exec_command",call_id:"run",arguments:JSON.stringify({cmd:"echo fixture"})}),
    response(4,{type:"function_call",name:"request_user_input",call_id:"ask",arguments:JSON.stringify({questions:[{question:"A fictional choice?",options:[{label:"One"},{label:"Two"}]}]})}),
    result(5,"run ask"),codex(6,"assistant",'<hc react="👍" to="Question for the fixture"/>\nResponse continued'),
    codex(7,"user",'<herdr-news task="DEMO-1" event="ready">DEMO-1 is ready: Fiction</herdr-news>'),
    entry(8,"event_msg",{payload:{type:"task_complete"}}),
    response(9,{type:"function_call",name:"exec_command",call_id:"later",arguments:JSON.stringify({cmd:"echo later"})}),
    result(10,"later"),
  ],
  claude:[
    user(1,"Question for the fixture"),
    user(2,"[Image: source: /fixture/image.png]",{isMeta:true}),
    assistant(3,"stream",text("First")),
    assistant(4,"stream",text('Second\n<hc suggest="Next"/>')),
    entry(5,"queue-operation",{operation:"enqueue",content:"Queued fictional message"}),
    assistant(6,"tools",call("run","Bash",{command:"echo fixture",run_in_background:true}),call("helper","Agent",{description:"Fictional helper"})),
    assistant(7,"ask",call("ask","AskUserQuestion",{questions:[{question:"Fictional question?"}]})),
    result(8,"ASYNC TASK=fixture run helper"),result(9,"ask"),
    entry(10,"user",{origin:{kind:"task-notification"},message:{content:"<tool-use-id>helper</tool-use-id><status>completed</status>"}}),
    user(11,"Queued fictional message"),
    assistant(12,"react",text('<hc react="👍" to="Question for the fixture"/>\nReply')),
    user(13,'<herdr-autopilot reason="scheduled" space="fixture">Wake</herdr-autopilot>'),
    assistant(14,"pilot",call("next","Bash",{command:"echo fixture"})),
    assistant(15,"pilot2",text("A fictional update")),result(16,"next"),
    user(17,'<herdr-news task="DEMO-1" event="ready">DEMO-1 is ready: Fiction</herdr-news>'),
  ]
};

for (const [kind,records] of Object.entries(fixtures)) test(kind+" incremental replay matches complete replay at every cut without mutating old state",async()=>{
  // All timestamps are fixed; missing timestamps' observed-at fallback is
  // intentionally retained in an unchanged prefix rather than redated.
  const reader=new ChatReader({sh:()=>{throw Error("No transport")},yieldReplay:async()=>{}},"synthetic");
  reader.kind=kind;
  for(let cut=1;cut<records.length;cut++){
    reader.records=records.slice(0,cut);
    const previous=reader.conv=replay(kind,reader.records);
    const frozen=structuredClone(previous);
    const next=await reader.prepareConversation(records);
    expect(next).toEqual(replay(kind,records));
    expect({...previous}).toEqual(frozen);
    // A subsequent append must still remap aliases, not mutate either parent.
    const nextRecords=[...records,kind==="codex"?codex(50,"assistant","Later"):assistant(50,"later",text("Later"))];
    reader.records=records;reader.conv=next;
    expect(await reader.prepareConversation(nextRecords)).toEqual(replay(kind,nextRecords));
    expect(next).toEqual(replay(kind,records));
    if(cut>2)expect(next.items[0]).toBe(previous.items[0]);
  }
});

test("changed and truncated prefixes rebuild, never inherit old tool offsets or discarded messages",async()=>{
  const r=new ChatReader({sh:()=>{throw Error("no transport")},yieldReplay:async()=>{}},"synthetic");
  r.kind="codex";r.records=fixtures.codex;r.conv=replay(r.kind,r.records);
  const before=r.conv;
  const replaced=[...r.records.slice(0,2),codex(3,"assistant","Replacement at same offset")];
  expect(await r.prepareConversation(replaced)).toEqual(replay(r.kind,replaced));
  expect(await r.prepareConversation(r.records.slice(0,2))).toEqual(replay(r.kind,r.records.slice(0,2)));
  expect(r.conv).toBe(before);expect(before).toEqual(replay(r.kind,fixtures.codex));
});

test("actual receipt reader retains cursor and pages if a cooperative replay is cancelled or rechecked bytes change",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"shep-replay-"));
  const path=join(dir,"fictional.jsonl");
  let admit=true, mode="normal", yields=0;
  const record=i=>JSON.stringify({timestamp:at,type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"Fictional "+i+" "+ "word ".repeat(90)}]}})+"\n";
  const run=args=>{
    const r=Bun.spawnSync(["sh","-c",LOG,...args],{env:{PATH:process.env.PATH,HOME:dir}});
    return {code:r.exitCode,stdout:r.stdout.toString()};
  };
  try{
    writeFileSync(path,Array.from({length:2400},(_,i)=>record(i)).join(""));
    const reader=new ChatReader({sh:async(_,args)=>run(args),yieldReplay:async()=>{
      yields++;
      if(mode==="cancel")admit=false;
      if(mode==="rewrite"){mode="normal";writeFileSync(path,record(9876).repeat(2400));}
    }},"synthetic").fixed(path,"codex");
    await reader.pull(true);expect(reader.start).toBeGreaterThan(0);expect(yields).toBeGreaterThan(0);
    const prior=reader.conv,refs=reader.records,before=reader.start,end=reader.end,receipt=reader.byteReceipt;
    mode="cancel";
    // Earlier pages are reconstructed independently; closing cannot move the
    // cursor or expose an intermediate projection.
    await expect(reader.earlier(true,()=>admit)).rejects.toThrow("changed");
    expect(reader.conv).toBe(prior);expect(reader.records).toBe(refs);expect(reader.start).toBe(before);expect(reader.end).toBe(end);expect(reader.byteReceipt).toBe(receipt);
    admit=true;mode="normal";
    while(reader.start)expect(await reader.earlier(true)).toBe(true);
    expect(reader.records).toHaveLength(2400);
    const full=reader.conv;const oldItems=full.items.slice();
    appendFileSync(path,record(2400));expect(await reader.pull(true)).toBe(true);
    expect(reader.conv.items).toHaveLength(2401);expect(reader.conv.items[10]).toBe(oldItems[10]);expect(full.items).toEqual(oldItems);
    const last=reader.conv, cursor=reader.end, records=reader.records;
    // Rewrite all retained bytes; make a second change during replay and
    // insist on the actual receipt check, not merely the original offset.
    writeFileSync(path,record(7654).repeat(2400));reader.reconcileNeeded=true;mode="rewrite";
    await expect(reader.pull(true)).rejects.toThrow();
    expect(reader.conv).toBe(last);expect(reader.end).toBe(cursor);expect(reader.records).toBe(records);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
