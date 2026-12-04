// Real service Asks + Compat projections, built web app, loopback-only.
// Never calls a hook, policy helper, actual action route or live core.
import '../preload.ts';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, renameSync, rmSync } from 'node:fs';
const [root,dist,portArg]=process.argv.slice(2);
const port=Number(portArg||19574),home=mkdtempSync(join(tmpdir(),'shep-ask-web-'));
process.env.HERDR_APP_HOME=home;process.env.SHEPHERDR_DATA=join(home,'service');
mkdirSync(process.env.SHEPHERDR_DATA,{recursive:true});
const dir=join(home,'data/chat-asks');
for(const d of ['req','ans','end'])mkdirSync(join(dir,d),{recursive:true});
const load=(path:string)=>import(pathToFileURL(join(root,path)).href);
const {Asks}=await load('service/asks.ts');
const {Compat}=await load('service/compat.ts');
const {requestHash}=await load('core/asks.js');
const id='fixture-worker.1700000000.12',path=join(dir,'req',id+'.json'),body={tool_name:'Read',tool_input:{file_path:'example.txt'},session_id:'synthetic-session'};
const put=()=>{writeFileSync(path,JSON.stringify(body));utimesSync(path,1700000000,1700000000);};
const status=(state:string,expires?:number)=>writeFileSync(join(dir,'req',id+'.status'),JSON.stringify({version:1,request_hash:requestHash(body),state,reason:'manual',expires}));
put();status('person');
let asks=new Asks(),stage='present',connections=0,actions=0,observations=0;
const compat=new Compat();
const worker={address:'fixture-worker',state:'live',pid:2,created_ms:1,cwd:'/fixture',foreground:{name:'codex',pid:2,cwd:'/fixture',argv:['codex']},status:{state:'blocked'},labels:{'herdr.task':'fixture#1','herdr.role':'worker'}};
const assistant={...worker,address:'fixture-assistant',pid:1,foreground:{...worker.foreground,pid:1},status:{state:'idle'},labels:{'herdr.role':'coordinator','herdr.coordinator.space':'fixture-space'}};
const terms=new Map([[worker.address,worker],[assistant.address,assistant]]);
compat.terminalsOf=(a:string)=>terms.get(a);compat.terminalsAll=()=>[...terms.values()];compat.firstTask=()=>null;
const row={section:'needs',needs:'asks',worker:worker.address,ref:'FIX-1',folder:'/fixture',slug:'fixture',id:1,space:'fixture-space',title:'Synthetic worker',sub:'Question for you',started:Date.now()-1000};
const spaces=[{id:'fixture-space',name:'Permission fixture',folder:'/fixture',assistant:assistant.address,machine:null}];
const read=async()=>{compat.asks=asks;await asks.read();};
const snap=()=>compat.snapshot({host:'fixture',user:'You',machines:[{name:'fixture',here:true,state:'connected'}],spaces,rows:[row],sections:[],artifacts:[]});
const chats=()=>['FIX-1/worker','p:fixture-space'].map(key=>{
 const addr=compat.addrOf(key);
 const reader={addr,kind:'codex',state:'ready',start:0,historyKey:'inert:'+key,conv:{items:[],meta:{}},jobs:()=>[]};
 return compat.chat(key,reader,terms.get(addr));
});
await read();let snapshot=snap();
const sockets=new Set<any>();
const push=()=>{snapshot=snap();for(const ws of sockets){ws.send(JSON.stringify({type:'snapshot',snapshot}));for(const chat of chats())ws.send(JSON.stringify({type:'chat',chat}));}};
const state=()=>({stage,connections,actions,observations,open:asks.of(worker.address).map((a:any)=>({id:a.id,stale:!!a.stale,approval:a.approval?.state})),ends:asks.endsOf(worker.address),needs:snapshot.needs,chats:chats().map(c=>({key:c.key,questions:c.messages.filter((m:any)=>m.question).map((m:any)=>m.question),ends:c.messages.filter((m:any)=>m.ended).map((m:any)=>m.ended)}))});
Bun.serve({hostname:'127.0.0.1',port,async fetch(req,server){
 const p=new URL(req.url).pathname;
 if(p==='/api/ws')return server.upgrade(req)?undefined:new Response('upgrade failed',{status:400});
 if(p==='/fixture/state')return Response.json(state());
 if(p==='/fixture/control'&&req.method==='POST'){
   const {kind}=await req.json() as any;
   if(kind==='unavailable')renameSync(join(dir,'req'),join(dir,'away'));
   else if(kind==='recover'){renameSync(join(dir,'away'),join(dir,'req'));}
   else if(kind==='corrupt')writeFileSync(path,'{');
   else if(kind==='restore')put();
   else if(kind==='partial')mkdirSync(join(dir,'req','partial.1700000000.9.json'));
   else if(kind==='complete')rmSync(join(dir,'req','partial.1700000000.9.json'),{recursive:true});
   else if(kind==='checking')status('checking');
   else if(kind==='checking-finite')status('checking',Date.now()/1000+15);
   else if(kind==='checking-expired')status('checking',Date.now()/1000-1);
   else if(kind==='manual')status('person');
   else if(kind==='unknown')rmSync(join(dir,'req',id+'.status'),{force:true});
   else if(kind==='closed'){rmSync(path);row.section='working';worker.status.state='working';}
   else if(kind==='late')writeFileSync(join(dir,'end',id),'Answered in the terminal\n');
   else if(kind==='restart')asks=new Asks();
   else if(kind==='reconnect'){for(const ws of sockets)ws.close(1012,'synthetic reconnect');return Response.json(state());}
   else return new Response('unknown fixture control',{status:400});
   stage=kind;await read();push();return Response.json(state());
 }
 if(p==='/api/action'&&req.method==='POST'){
   const x=await req.json() as any;
   if(x.type==='usage')return Response.json({ok:true});
   if(x.type==='permission-state'){observations++;return Response.json(await asks.observe(x.question,x.hash));}
   actions++;return new Response('No action sends allowed in this fixture',{status:403});
 }
 if(p.startsWith('/api/'))return new Response('synthetic fixture',{status:404});
 const file=Bun.file(join(dist,p==='/'?'index.html':p));return await file.exists()?new Response(file):new Response(Bun.file(join(dist,'index.html')));
},websocket:{
 open(ws){connections++;sockets.add(ws);ws.send(JSON.stringify({type:'snapshot',snapshot}));},
 message(ws,raw){const m=JSON.parse(String(raw));if(m.type==='watch')for(const chat of chats())ws.send(JSON.stringify({type:'chat',chat}));else if(m.type==='ping')ws.send(JSON.stringify({type:'pong'}));},
 close(ws){sockets.delete(ws);}
}});
console.log('Inert real-reader fixture on 127.0.0.1:'+port);
