// Pure CPU, fictional inputs; no server, agents, shell commands, or live data.
// Run against an accepted archive and candidate: bun test/fixtures/bun-chat-benchmark.ts ROOT MODE
import "../preload.ts";
import { resolve } from "node:path";
const root = resolve(process.argv[2] ?? ".");
const mode = process.argv[3] ?? "projection";
const { Compat } = await import(root + "/service/compat.ts");
const { Conversation } = await import(root + "/core/chat-log.js");
const { ChatReader } = await import(root + "/core/chat-reader.js");
const { Model } = await import(root + "/service/model.ts");
const n = 25, start = 1700000000000;
const stats = (v:number[]) => {
  const a = [...v].sort((a,b)=>a-b);
  const round = (x:number) => Math.round(x*1000)/1000;
  return { n:a.length, p50:round(a[Math.floor((a.length-1)/2)]), p95:round(a[Math.ceil(a.length*.95)-1]), max:round(a.at(-1)!) };
};
const sleep = (ms:number) => new Promise<void>(r=>setTimeout(r,ms));
async function measure(label:string, job:()=>unknown, busy:boolean, cadence=30) {
  const lag:number[]=[], times:number[]=[];
  let last=performance.now();
  const timer=setInterval(()=>{const now=performance.now();lag.push(Math.max(0,now-last-5));last=now;},5);
  const rss0=process.memoryUsage().rss;
  let rss=rss0, sink=0, cpu=process.cpuUsage();
  for(let i=0;i<n;i++){
    await sleep(cadence);
    if(busy){const until=performance.now()+1;while(performance.now()<until)sink++;}
    const t=performance.now();await job();times.push(performance.now()-t);
    rss=Math.max(rss,process.memoryUsage().rss);
  }
  await sleep(30);clearInterval(timer);
  const used=process.cpuUsage(cpu);
  console.log(JSON.stringify({label,busy,job:stats(times),delay:stats(lag),cpuMs:(used.user+used.system)/1000,rssStartMiB:rss0/1048576,rssMaxMiB:rss/1048576}));
}
const terminal={address:"assistant",state:"live",status:{state:"working",app:"codex"},foreground:{name:"codex",pid:1,argv:["codex"]},labels:{"herdr.role":"coordinator","herdr.coordinator.space":"fixture"}};
const spaces=[{id:"fixture",name:"Fixture",folder:"/fixture",machine:null,assistant:"assistant",tabs:[]}];
const rows=(count:number)=>Array.from({length:count},(_,i)=>({id:i+1,slug:"demo",key:"demo#"+(i+1),ref:"DEMO-"+(i+1),title:"Fictional task "+(i+1),list:"Fixture",space:"fixture",folder:"/fixture",machine:null,section:"working",started:start+500,worker:null}));
if(mode==="projection"){
  for(const [messages,tasks] of [[60,50],[600,50],[600,500],[60,500]]){
    const c:any=new Compat();
    c.firstTask=()=>null;c.terminalsOf=()=>terminal;
    const input={host:"fixture",user:"You",machines:[{name:"fixture",here:true,state:"connected"}],spaces,rows:rows(tasks),sections:[],artifacts:[]};
    c.snapshot(input);
    const items=Array.from({length:messages},(_,i)=>({id:"m"+i,kind:i%2?"agent":"user",at:start+i*1000,text:i%2?"Synthetic reply "+i+". **Keep this text selected.**\n\n\x60example\x60":"Synthetic request "+i+". See DEMO-"+(i%tasks+1)}));
    const reader={addr:"assistant",state:"ready",machine:null,kind:"codex",start:0,historyKey:"fixture",conv:{items,meta:{at:start}}};
    for(const busy of [false,true]){
      await measure(`Compat.chat ${messages}+${tasks}`,()=>{const result=c.chat("p:fixture",reader,terminal);if(result.messages.length<messages)throw Error("Lost messages");},busy);
      if(messages===600&&tasks===500){
        await measure("taskChatKey 600+500",()=>c.taskChatKey("p:fixture",reader,terminal),busy);
        await measure("Compat.snapshot 500",()=>c.snapshot(input),busy);
      }
    }
  }
}else if(mode==="fanout" || mode==="idle"){
  const { Live } = await import(root + "/service/live.ts");
  const { Chats } = await import(root + "/service/chats.ts");
  const c:any=new Compat(), hub={on(){},connectionEpoch:1,terminals:new Map([["assistant",terminal]])};
  c.firstTask=()=>null;c.terminalsOf=()=>terminal;
  const input={host:"fixture",user:"You",machines:[{name:"fixture",here:true,state:"connected"}],spaces,rows:rows(500),sections:[]};
  const items=Array.from({length:600},(_,i)=>({id:"m"+i,kind:i%2?"agent":"user",at:start+i*1000,text:i%2?"Synthetic reply "+i:"Synthetic request "+i+". See DEMO-"+(i%500+1)}));
  const reader={addr:"assistant",state:"ready",machine:null,kind:"codex",start:0,historyKey:"fixture",conv:{items,meta:{at:start}}};
  const live:any=new Live(hub,{on(){},load:async()=>({})},()=>null,"fixture");
  const watchers=new Set<Function>();
  const chats:any=new Chats(hub), followed={reader,pages:watchers,watchEpoch:1,ready:true,last:Date.now()};
  // No real read or interval tick: the private publication is fed the same
  // inert followed reader the service normally has after verified replay.
  chats.tick=()=>Promise.resolve();
  chats.followed.set("assistant",followed);
  live.compat=c;live.chats={watch(_a:string,w:Function){watchers.add(w);w(reader,terminal);},unwatch(_a:string,w:Function){watchers.delete(w);}};
  live.setSnapshot(c.snapshot(input));
  const sockets:any[]=[];
  let publication=0;
  for(let i=0;i<3;i++){
    const ws={data:{who:"fixture"},readyState:1,getBufferedAmount:()=>0,send(text:string){if(text.startsWith('{"type":"chat"'))publication++;}};
    live.join(ws);live.message(ws,JSON.stringify({type:"watch",chats:["p:fixture"]}));sockets.push(ws);
  }
  Bun.gc(true);await sleep(250);
  await measure("Live 3 pages idle",()=>{},false,250);
  let seq=0;
  for(const busy of mode==="idle"?[]:[false,true]){
    await measure("Live 3 equivalent pages / tail",async()=>{
      const before=publication;items[items.length-1]={...items.at(-1)!,text:"Fictional tail "+ ++seq};
      await chats.publish("assistant",followed);
      if(publication!==before+3)throw Error("Missing current page");
    },busy);
    await measure("Live 3 pages / equal snapshot",()=>live.setSnapshot(c.snapshot(input)),busy);
  }
  for(const ws of sockets)live.leave(ws);
  if(watchers.size)throw Error("Leaked watch");
  chats.followed.clear();
  process.exit(0);
}else if(mode==="replay"){
  const record=(i:number)=>({kind:"J",off:i*500,data:JSON.stringify({type:"response_item",timestamp:"2025-01-01T12:00:00Z",payload:{type:"message",role:i%2?"assistant":"user",content:[{type:i%2?"output_text":"input_text",text:`Synthetic ${i} `+"word ".repeat(45)}]}})});
  for(const busy of [false,true])await measure("idle control",()=>{},busy);
  for(const len of [200,1000,2000]){
    const records=Array.from({length:len},(_,i)=>record(i));
    const reader:any=new ChatReader({sh:()=>{throw Error("No transport");},yieldReplay:()=>new Promise<void>(r=>setImmediate(r))},"fixture");
    reader.kind="codex";reader.records=records;reader.conv=new Conversation("codex");reader.conv.feed(records);
    const append=[...records,record(len),record(len+1)];
    const truncate=records.slice(0,len-5);
    const rebuild=(next:any[])=>{
      // Accepted reader rebuilds all retained records; the candidate's pure
      // transaction prepares against the very same prefix and immutable DTOs.
      if(reader.prepareConversation)return reader.prepareConversation(next);
      const conv=new Conversation("codex");conv.feed(next);return conv;
    };
    for(const busy of [false,true]){
      await measure(`append ${len}+2`,async()=>{const c=await rebuild(append);if(c.items.length!==len+2)throw Error("Lost append");},busy);
      await measure(`truncate ${len}-5`,async()=>{const c=await rebuild(truncate);if(c.items.length!==len-5)throw Error("Lost prefix");},busy);
    }
  }
}else if(mode==="model"){
  const files=[["fixture.json",{folder:"/fixture",name:"Fixture",prefix:"DEMO",tasks:rows(500).map(r=>({id:r.id,title:r.title,state:"todo",created:start,space:"fixture"}))}]];
  const envelope=(f:any)=>({code:0,stdout:Buffer.from(JSON.stringify({version:1,store:["/fixture/tasks","1","2"],complete:true,files:f,error:null})).toString("base64"),stderr:""});
  let reply=envelope(files);
  const changed=Array.from({length:2*n},(_,i)=>{const next=structuredClone(files);(next[0][1] as any).tasks[0].title="Fictional revision "+i;return envelope(next)});
  let rev=0;
  const hub={up:true,connectionEpoch:1,terminals:new Map([["assistant",terminal]]),call:async(method:string)=>{if(method!=="machine.exec")throw Error("No transport");return reply;}};
  const model:any=new Model(hub,{put(){}});
  model.soon=()=>{};model.readGit=async()=>{};model.doc=()=>({spaces});
  model.taskSources.sync([]);await model.readLists(null);
  for(const busy of [false,true]){
    await measure("Model.readLists equal 500",()=>model.readLists(null),busy);
    await measure("Model.readLists changed 500",()=>{reply=changed[rev++];return model.readLists(null);},busy);
    await measure("Model.build 500",()=>model.build(),busy);
  }
}else throw Error("Unknown mode");
