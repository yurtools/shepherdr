// Real strict reader -> Model -> Compat -> built web app, with synthetic
// task lists only. All writes and core/provider calls are unavailable.
import "../preload.ts";
import { join } from "node:path";
import { Model } from "../../service/model.ts";
import { Compat } from "../../service/compat.ts";
import { READ_TASK_SNAPSHOT } from "../../core/task-snapshot.js";
import { Conversation } from "../../core/chat-log.js";

const [dist,portArg]=process.argv.slice(2), port=Number(portArg??19689);
const folder="/synthetic/project", other="/synthetic/other", now=Date.now()-60_000;
const list=(slug:string,prefix:string,title:string,path:string,space:string)=>({folder:path,slug,prefix,name:space,tasks:[
  {id:1,title,state:"ready",space,created:now-60000,ready_at:now,agents:[{address:`worker-${slug}`,agent:"codex",log:`/synthetic/${slug}.jsonl`,ended:now}]}]});
const files=[["current.json",list("current","NEW","Current list task",folder,"project")],
  ["moved.json",list("moved","OLD","Moved list task",folder,"project")],
  ["other.json",list("other","OTHER","Unrelated task",other,"other")]];
const hub:any={up:true,connectionEpoch:1,terminals:new Map(),async call(method:string,p:any){
  if(method!=="machine.exec"||!p.argv.includes(READ_TASK_SNAPSHOT))throw Error("Inert fixture refuses host call");
  return {code:0,stdout:Buffer.from(JSON.stringify({version:1,store:["/synthetic/store","1","2"],complete:true,files})).toString("base64"),stderr:""};
}};
const model:any=new Model(hub,{put(){}} as any);
model.soon=()=>{};model.readGit=async()=>{};model.taskSources.sync([]);
model.doc=()=>({spaces:[{id:"project",name:"Same folder",folder},{id:"other",name:"Other folder",folder:other}]});
await model.readLists(null);
const compat=new Compat();let snapshot:any;
model.onBuild=(b:any)=>{snapshot=compat.snapshot({host:"fixture",user:"You",machines:[{name:"fixture",here:true,state:"connected"}],
  spaces:b.spaces,rows:b.rows,sections:b.sections,artifacts:[],taskReads:model.taskReadStatus()})};
model.build();
if(snapshot.tasks.length!==3)throw Error("Synthetic list rows did not survive");
Bun.serve({hostname:"127.0.0.1",port,async fetch(req,server){
  const p=new URL(req.url).pathname;
  if(p==="/api/ws")return server.upgrade(req)?undefined:new Response("Upgrade refused",{status:400});
  if(p==="/api/me")return Response.json({off:[]});
  if(p==="/fixture/state")return Response.json(snapshot.tasks.map((t:any)=>({id:t.id,taskKey:t.taskKey,ref:t.ref,actionError:t.actionError??null})));
  if(p.startsWith("/api/"))return new Response("Inert fixture: no actions", {status:404});
  const file=Bun.file(join(dist,p==="/"?"index.html":p));
  return await file.exists()?new Response(file):new Response(Bun.file(join(dist,"index.html")));
},websocket:{open(ws){ws.send(JSON.stringify({type:"snapshot",snapshot}))},message(ws,raw){
  const m=JSON.parse(String(raw));if(m.type==="ping")ws.send(JSON.stringify({type:"pong"}));
  if(m.type==="watch")for(const key of m.chats??[]){
    const task=compat.taskOf(key.endsWith("/worker")?key.slice(0,-7):"");
    const conv=new Conversation("codex"),text=task?`Synthetic recorded reply from ${task.key}.`:"Synthetic Feature Chat.";
    conv.codex({timestamp:new Date(now).toISOString(),type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text}]}},10);
    const chat=compat.chat(key,{conv,machine:null,kind:"codex",start:0,historyKey:key},null);
    ws.send(JSON.stringify({type:"chat",chat}));
  }
},close(){}}});
console.log(`Inert alias fixture on 127.0.0.1:${port}`);
