// Loopback-only fixture. Real task page, Chat error boundary and terminal
// viewer, but only synthetic snapshots, messages and terminal frames.
import "../preload.ts";
import { join } from "node:path";
import { Compat } from "../../service/compat.ts";
import { Conversation } from "../../core/chat-log.js";
const [dist, portArg] = process.argv.slice(2);
const port = Number(portArg ?? 19644), space = "fixture", worker = "fixture-worker", folder = "/fixture";
const term = { address:worker, state:"live", status:{app:"codex",state:"idle"}, labels:{"herdr.task":"demo#1","herdr.task.space":space,"herdr.role":"worker"} };
const compat:any = new Compat();
compat.terminalsOf = (addr:string) => addr === worker ? term : null;
compat.terminalsAll = () => [term];
compat.firstTask = () => null;
const snapshot = compat.snapshot({host:"fixture",user:"You",machines:[{name:"fixture",here:true,state:"connected"}],
  spaces:[{id:space,name:"Task opening fixture",folder,machine:null}],
  rows:[{key:"demo#1",id:1,slug:"demo",ref:"DEMO-1",title:"Task Chat recovery",folder,space,machine:null,section:"working",state:"running",
    worker,live:[{address:worker,role:"worker",status:"idle"}],agents:[{address:worker,agent:"codex"}],started:Date.now()-6000}],sections:[],artifacts:[]});
const task = snapshot.tasks[0], key=task.agent?.chat;
if(!key||!task.agent?.running) throw Error("Fixture must have one live task terminal");
const conv = new Conversation("codex");
conv.codex({type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"The synthetic Chat is available again."}]}},100);
let mode="read", watched:string[] = [], terms:string[] = [], terminalOpened:string[] = [];
const sockets=new Set<any>();
const send = (ws:any,obj:any)=>ws.send(JSON.stringify(obj));
function chat(who:string) {
  const base=compat.chat(who,{conv,machine:null,start:0,addr:worker,kind:"codex",historyKey:who},term);
  if(who!==key)return {...base,messages:[]};
  if(mode==="read")return {...base,readError:"Could not verify recorded messages. Try Refresh.",messages:[]};
  if(mode==="render")return {...base,messages:[{id:"broken",who:"agent",text:{invalid:"synthetic malformed message"}}]};
  return base;
}
const screen={type:"terminal",chat:key,ansi:"FIXTURE ONLY\r\nExisting worker terminal\r\nDEMO-1 · verified synthetic owner\r\n$ ",cols:65,rows:5};
const state=()=>({mode,key,task:task.id,watched,terms,terminalOpened});
Bun.serve({hostname:"127.0.0.1",port,async fetch(req,server){
  const url=new URL(req.url), p=url.pathname;
  if(p==="/api/ws"||p==="/api/terminal"&&url.searchParams.get("chat")===key)
    return server.upgrade(req,{data:{terminal:p==="/api/terminal"}})?undefined:new Response("upgrade failed",{status:400});
  if(p==="/fixture/state")return Response.json(state());
  if(p==="/fixture/mode"&&req.method==="POST"){
    mode=String((await req.json() as any).mode);
    for(const ws of sockets)send(ws,{type:"chat",chat:chat(key)});
    return Response.json(state());
  }
  if(p==="/api/refresh/chat"&&req.method==="POST"){
    mode="normal";for(const ws of sockets)send(ws,{type:"chat",chat:chat(key)});
    return Response.json({ok:true});
  }
  if(p.startsWith("/api/"))return new Response("Inert fixture; no action executed",{status:404});
  const file=Bun.file(join(dist,p==="/"? "index.html":p));
  return await file.exists()?new Response(file):new Response(Bun.file(join(dist,"index.html")));
},websocket:{
  open(ws){if(!(ws.data as any).terminal){sockets.add(ws);send(ws,{type:"snapshot",snapshot});}},
  message(ws,raw){
    const m=JSON.parse(String(raw));
    if((ws.data as any).terminal){
      // Only the exact synthetic chat key can connect. No input is sent
      // anywhere. This is the actual browser's binary terminal protocol.
      if(m.type==="open"){
        terminalOpened.push(key);
        send(ws,{type:"ack",id:m.id});send(ws,{type:"size",cols:screen.cols,rows:screen.rows});
        ws.send(Buffer.from(screen.ansi));
      }
      return;
    }
    if(m.type==="ping")send(ws,{type:"pong"});
    if(m.type==="watch"){
      watched=m.chats??[];terms=m.term?[m.term]:[];
      for(const who of watched)send(ws,{type:"chat",chat:chat(who)});
      if(terms.includes(key))send(ws,screen);
    }
  },
  close(ws){sockets.delete(ws)}
}});
console.log("Synthetic task opening fixture on 127.0.0.1:"+port,JSON.stringify(state()));
