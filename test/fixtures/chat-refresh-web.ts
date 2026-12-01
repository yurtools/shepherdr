// Real Chats, ChatReader, Live, Compat and refresh action with a synthetic
// provider transcript and a fake core. The only allowed action is read-only.
import '../preload.ts';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compat } from '../../service/compat.ts';
import { Live } from '../../service/live.ts';
import { Chats } from '../../service/chats.ts';
import { act } from '../../service/actions.ts';
import { FIND, LOG } from '../../core/chat-log.js';

const [dist, portArg] = process.argv.slice(2);
const port=Number(portArg||19592),home=mkdtempSync(join(tmpdir(),'chat-refresh-web-'));
const pid=process.pid,session='11112222-3333-4444-5555-666677778888';
const registry=join(home,'.claude','sessions'),project=join(home,'.claude','projects','fixture');
mkdirSync(registry,{recursive:true});mkdirSync(project,{recursive:true});
const path=join(project,session+'.jsonl');
writeFileSync(join(registry,pid+'.json'),JSON.stringify({sessionId:session}));
const reply=(text:string,uuid:string)=>JSON.stringify({isSidechain:false,type:'assistant',uuid,timestamp:'2026-01-01T12:00:00Z',message:{role:'assistant',content:[{type:'text',text}]}})+'\n';
const question=(text:string,uuid:string)=>JSON.stringify({isSidechain:false,uuid,type:'user',message:{role:'user',content:text},timestamp:'2026-01-01T12:00:00Z'})+'\n';
writeFileSync(path,Array.from({length:32},(_,n)=>question('Synthetic question '+(n+1),'u'+n)+reply('Synthetic recorded reply '+(n+1)+'.\n\nThis is a fixture conversation, not a live agent.','a'+n)).join(''));
const term={address:'assistant',state:'live',pid:1,created_ms:1,cwd:'/fixture',foreground:{name:'claude',pid,cwd:'/fixture',argv:['claude']},status:{app:'claude-code',state:'idle'},labels:{'herdr.role':'coordinator','herdr.coordinator.space':'fixture'}};
const terminals=new Map([[term.address,term]]);
let denied=false,recoverOnLookup=false,connections=0,actions=0,lookups=0,reads=0;
const hub:any={terminals,connected:true,on(){},core:async()=>({attach:async()=>({close(){}})}),
  async call(method:string,p:any){
    if(method==='terminal.get'){
      if(p.terminal!==term.address)throw Error('unknown fixture terminal');
      lookups++;
      await Bun.sleep(900); // deterministic busy feedback for the fixture
      if(recoverOnLookup){denied=false;recoverOnLookup=false;}
      return term;
    }
    if(method!=='machine.exec')throw Error('inert fixture');
    const args=p.argv;
    if(args[0]!=='sh'||args[1]!=='-c'||![FIND,LOG].includes(args[2]))return{code:1,stdout:'',stderr:''};
    if(args[2]===LOG){reads++;if(denied)return{code:1,stdout:'',stderr:''}}
    const r=Bun.spawnSync(args,{env:{PATH:process.env.PATH!,HOME:home}});
    return{code:r.exitCode,stdout:r.stdout.toString('base64'),stderr:r.stderr.toString('base64')};
  }};
const compat:any=new Compat();
compat.terminalsOf=(a:string)=>terminals.get(a);
compat.terminalsAll=()=>[term];compat.firstTask=()=>null;
compat.asks={open:new Map(),of:()=>[]};
const live=new Live(hub,{on(){},load:async()=>({})} as any,()=>null,'fixture');
live.compat=compat;live.chats=new Chats(hub);
compat.reader=(a:string)=>live.chats!.reader(a);
compat.refreshChat=(a:string,key?:string)=>live.chats!.refresh(a,key);
live.setSnapshot(compat.snapshot({host:'fixture',user:'You',machines:[{name:'fixture',here:true,state:'connected'}],
  spaces:[{id:'fixture',name:'Chat refresh fixture',folder:'/fixture',assistant:'assistant',machine:null}],rows:[],sections:[],artifacts:[]}));
const sockets=new Set<any>();
const state=()=>({connections,actions,lookups,reads,denied,watched:live.watched(),items:compat.reader('assistant')?.conv?.items.length});
Bun.serve({hostname:'127.0.0.1',port,async fetch(req,server){
  const url=new URL(req.url),p=url.pathname;
  if(p==='/api/ws')return server.upgrade(req,{data:{who:'fixture'}})?undefined:new Response('upgrade failed',{status:400});
  if(p==='/fixture/state')return Response.json(state());
  if(p==='/fixture/control'&&req.method==='POST'){
    const {kind} = await req.json() as {kind:string};
    if(kind==='late'){denied=true;appendFileSync(path,reply('Latest message recorded after Terminal use.','late'));}
    else if(kind==='recover')recoverOnLookup=true;
    else if(kind==='reconnect')for(const ws of sockets)ws.close(1012,'fixture reconnect');
    else if(kind==='append')appendFileSync(path,reply('Automatically followed after reconnect.','auto'));
    else return new Response('unknown control',{status:400});
    return Response.json(state());
  }
  if(p==='/api/action'&&req.method==='POST'){
    const body=await req.json() as any;
    if(body.type!=='chat-refresh')return new Response('Only refresh is allowed in this fixture',{status:400});
    actions++;
    try{return Response.json(await act(hub,body,compat));}
    catch(e){return new Response((e as Error).message,{status:400});}
  }
  if(p==='/api/reach')return Response.json({from:'fixture',spaces:[],checked:0});
  if(p.startsWith('/api/'))return new Response('Inert fixture',{status:404});
  const file=Bun.file(join(dist,p==='/'?'index.html':p));return await file.exists()?new Response(file):new Response(Bun.file(join(dist,'index.html')));
},websocket:{open(ws){connections++;sockets.add(ws);live.join(ws as any)},message(ws,raw){live.message(ws as any,String(raw))},close(ws){sockets.delete(ws);live.leave(ws as any)}}});
console.log('Synthetic Chat refresh fixture on 127.0.0.1:'+port);
