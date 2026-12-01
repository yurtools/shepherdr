// Real built web UI with the stage-4 controller and synthetic owner transport.
// No live service, hc, native window, settings, agent or task helper.
import { fixture, a, b, path } from './remote-feature-web-owner';
import { parseFeatureRoute } from '../../web/shared/feature-route';
import { join } from 'node:path';
const [dist,portArg]=process.argv.slice(2),port=Number(portArg||19696),f=fixture();
const sockets=new Set<any>();
const actions:any[]=[];
let connections=0;
await Promise.all([f.features.refresh(a),f.features.refresh(b)]);
const snapshot=()=>f.snap();
function chat(k:string) {
 const ref=parseFeatureRoute(k);
 if(ref) {
  const e=f.features.entry(k),live=e?.live;
  if(!live)return f.features.unavailable(k);
  const reader={path,kind:'codex',machine:ref.machine,pid:live.stamp.foreground,historyKey:`history-${ref.owner}-${ref.id}`,start:0,conv:{items:[{id:'hello',kind:'agent',text:`I’m ${e.row.name}. This conversation belongs to ${ref.machine}. I’ll coordinate the work here.`,at:Date.now()-30000}]}};
  return f.compat.chat(k,reader,live.terminal);
 }
 if(k==='p:alpha:sp1')return f.compat.chat(k,f.reader,f.terms.get('alpha/t0'));
 return {key:k,cli:'codex',messages:[{id:'ordinary',who:'agent',text:'Ordinary space Assistant — separate from the named Features.',at:Date.now()-10000}],top:true,working:false};
}
function publish(ws:any) {ws.send(JSON.stringify({type:'snapshot',snapshot:snapshot()}));for(const k of ws.data.keys??[])ws.send(JSON.stringify({type:'chat',chat:chat(k)}));}
function broadcast(){for(const ws of sockets)publish(ws)}
Bun.serve({hostname:'127.0.0.1',port,async fetch(req,server){
 const p=new URL(req.url).pathname;
 if(p==='/api/ws')return server.upgrade(req,{data:{keys:[]}})?undefined:new Response('Upgrade refused',{status:400});
 if(p==='/api/terminal') {
  const key=new URL(req.url).searchParams.get('chat');
  if(!key||!f.features.addr(key))return new Response('Not verified',{status:409});
  return server.upgrade(req,{data:{terminal:key}})?undefined:new Response('Upgrade refused',{status:400});
 }
 if(p==='/fixture/state')return Response.json({connections,actions,launches:f.launches,requests:f.calls.map(({on,w})=>({on,op:w.op,id:w.id})),alpha:f.features.tabs('alpha/sp1'),beta:f.features.tabs('beta/sp1')});
 if(p==='/fixture/control'&&req.method==='POST'){
  const {kind}=await req.json() as any;
  if(kind==='offline'){f.links[0].state='offline';snapshot();}
  else if(kind==='online'){f.links[0].state='connected';snapshot();await f.features.refresh(a);}
  else if(kind==='reconnect'){for(const ws of sockets)ws.close(1012,'fixture reconnect');}
  else return new Response('Unknown fixture control',{status:400});
  broadcast();return Response.json({ok:true});
 }
 if(p==='/api/action'&&req.method==='POST') {
  const body=await req.json() as any;
  actions.push({type:body.type,key:body.key,place:body.place,id:body.id,source:body.source?.message,task:body.task});
  try{
   if(body.type.startsWith('feature-')){const result=await f.features.action(body);broadcast();return Response.json(result);}
   if(body.type==='remote-reopen'){const result=await f.features.action({type:'feature-reopen',key:body.chat});broadcast();return Response.json(result);}
   if(body.type==='tab-agents')return Response.json({agents:[{kind:'codex',name:'Codex',installed:true}]});
   if(body.type==='chat-refresh'||body.type==='read')return Response.json({ok:true});
   if(body.type==='evidence')throw Error('Synthetic evidence only; no task helper is connected.');
   return new Response('This fixture does not send prompts or change settings.',{status:400});
  }catch(e){broadcast();return new Response((e as Error).message,{status:400});}
 }
 if(p==='/api/reach')return Response.json({from:'fixture',spaces:[],checked:0});
 if(p.startsWith('/api/'))return new Response('Inert fixture',{status:404});
 const file=Bun.file(join(dist,p==='/'?'index.html':p));return await file.exists()?new Response(file):new Response(Bun.file(join(dist,'index.html')));
},websocket:{open(ws:any){if(ws.data.terminal)return;connections++;sockets.add(ws);publish(ws);},message(ws:any,raw){const m=JSON.parse(String(raw));if(ws.data.terminal){if(m.type==='open'){ws.send(JSON.stringify({type:'size',cols:80,rows:24}));ws.send(new TextEncoder().encode(`\x1b[2J\x1b[HFixture terminal · ${ws.data.terminal}\r\nExact owner view, not a live CLI.\r\n`));ws.send(JSON.stringify({type:'ack',id:m.id}));}return;}if(m.type==='watch'){ws.data.keys=m.chats;publish(ws);}else if(m.type==='ping')ws.send(JSON.stringify({type:'pong',at:m.at}));},close(ws){sockets.delete(ws)}}});
console.log('Remote Feature fixture on 127.0.0.1:'+port);
