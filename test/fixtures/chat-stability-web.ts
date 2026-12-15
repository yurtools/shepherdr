// Loopback fixture: the real Compat and Live, synthetic terminals/readers only.
// No live store, core, asks, commands or actions. Run with a built web/dist.
import '../preload.ts';
import { join } from 'node:path';
import { activity, Compat, newsKey } from '../../service/compat.ts';
import { Live, legacyViewsFor } from '../../service/live.ts';
import { permissionStatus } from '../../core/asks.js';
import type { Watcher } from '../../service/chats.ts';
const [dist, portArg, messagesArg, tasksArg] = process.argv.slice(2);
const port = Number(portArg || 19585);
const messageCount = Number(messagesArg || 60), taskCount = Number(tasksArg || 3);
if (!Number.isInteger(messageCount) || messageCount < 60 || messageCount > 2000 || !Number.isInteger(taskCount) || taskCount < 3 || taskCount > 1000) throw Error("Invalid fictional fixture size.");
const start = Date.parse('2025-01-01T12:00:00Z');
const keys = ['p:fixture', 't:feature', 'DEMO-1/worker'];
const terminals = new Map(keys.map((key, i) => {
  const address = ['assistant', 'feature', 'worker'][i];
  return [address, { address, state: 'live', foreground: { pid: 100+i, argv: ['codex', '-m', 'gpt-5.4'] }, status: { state: 'working', app: 'codex', msg: 'Checking fixture' }, labels: {
    'herdr.role': ['coordinator','feature','worker'][i], 'herdr.coordinator.space': 'fixture', ...(i === 1 ? {'herdr.feature':'feature-one'} : i===2 ? {'herdr.task':'DEMO-1'} : {}) } }];
}));
const readers = new Map([...terminals].map(([addr], i) => [addr, { addr, state:'ready', machine:null, kind:'codex', start:0, historyKey:keys[i], conv: { items: [
  ...Array.from({length: messageCount}, (_, n) => ({ id:`m${n}`, kind:n%2?'agent':'user', at:start+n*1000, text:n%2?`Synthetic reply ${n}. **Keep this text selected.**\n\n\`example ${n}\``:`Synthetic request ${n}.` })),
  {id:'tool',kind:'tools',steps:[{id:'cmd1',kind:'run',line:'Run fixture check',count:1}]},
  {id:'tail',kind:'agent',at:start+(messageCount+1)*1000,text:'Synthetic reply streaming.'},
], meta:{model:'gpt-5.4',at:start}, doing:'Checking fixture' } }]));
const row = (id:number, extra={}) => ({ id, ref:`DEMO-${id}`, key:`demo#${id}`, title:`Fixture task ${id}`, space:'fixture', folder:'/fixture', machine:null, feature:'feature-one', list:'Fixture tasks', section:'working', started:start+500, worker:null, ...extra });
let rows:any[] = [row(1,{worker:'worker'}), row(2,{section:'ready',feature:'feature-two',ready_at:start+58000,summary:'Original synthetic result'}),row(3,{space:'elsewhere',folder:'/elsewhere'}),...Array.from({length:taskCount-3},(_,i)=>row(i+4))];
const spaces = [{id:'fixture',name:'Chat stability fixture',folder:'/fixture',assistant:'assistant',machine:null,tabs:[{id:'tb1',name:'Assistant',terminals:['assistant']},{id:'tb2',name:'Feature fixture',terminals:['feature']}]},{id:'elsewhere',name:'Elsewhere',folder:'/elsewhere',machine:null}];
const compat:any = new Compat();
compat.terminalsOf = (a:string) => terminals.get(a);
compat.terminalsAll = () => [...terminals.values()];
compat.firstTask = () => null;
const open = new Map<string, any>();
compat.asks = { open, of:(a:string)=>[...open.values()].filter(x=>x.terminal===a) };
let secretAddress:string|null=null;
compat.secrets = { asks:()=>secretAddress?[{address:secretAddress,name:'FIXTURE_NAME',why:'Synthetic request only'}]:[] };
const preparations:Record<string,number> = {};
const original = compat.chat.bind(compat);
compat.chat=(key:string,...args:any[])=>{preparations[key]=(preparations[key]??0)+1;return original(key,...args)};
const hub:any={terminals,on(){}};
const watchers=new Map<string,Set<Watcher>>();
const publish=(addr:string)=>{for(const w of watchers.get(addr)??[]) w(readers.get(addr) as any,terminals.get(addr))};
const fakeChats:any={watch(addr:string,w:Watcher){const s=watchers.get(addr)??new Set();s.add(w);watchers.set(addr,s);w(readers.get(addr) as any,terminals.get(addr))},unwatch(addr:string,w:Watcher){watchers.get(addr)?.delete(w)},reader:(a:string)=>readers.get(a),refreshAll(){for(const addr of watchers.keys())publish(addr)}};
const live=new Live(hub,{on(){},load:async()=>({})} as any,()=>null,'fixture');
live.compat=compat;live.chats=fakeChats;
let oldNews:string|null=null,connections=0;
const sockets=new Set<any>();
const snapshot=()=>{live.setSnapshot(compat.snapshot({host:'fixture',user:'You',machines:[{name:'fixture',here:true,state:'connected'}],spaces,rows,sections:[],artifacts:[]}));
  // The accepted main's global news refresh, until task-scoped refresh lives in Live.
  const next=newsKey(rows);if(!compat.taskChatKey&&oldNews!==null&&next!==oldNews)fakeChats.refreshAll();oldNews=next;
};
snapshot();
const state=()=>({connections,preparations,watched:live.watched()});
Bun.serve({hostname:'127.0.0.1',port,async fetch(req,server){
  const path=new URL(req.url).pathname;
  if(path==='/api/ws')return server.upgrade(req,{data:{who:'fixture',legacyViews:legacyViewsFor(new URL(req.url))}})?undefined:new Response('upgrade failed',{status:400});
  if(path==='/fixture/state')return Response.json(state());
  if(path==='/fixture/control'&&req.method==='POST'){
    const {kind,addr='assistant',n=1}=await req.json() as any;
    const r=readers.get(addr)!;const t=terminals.get(addr)!;
    if(kind==='progress'){rows=rows.map(x=>({...x,pct:n,sub:`Progress ${n}`,left:n,said:{text:`Progress ${n}`,done:n,left:n}}));snapshot()}
    else if(kind==='unrelated'){rows=rows.map(x=>x.id===3?{...x,section:n%2?'needs':'working'}:x);snapshot()}
    else if(kind==='duplicate'){publish(addr)}
    else if(kind==='doing'){r.conv.doing=`Checking fixture ${n}`;publish(addr)}
    else if(kind==='stream'){r.conv.items.find(x=>x.id==='tail')!.text=`Synthetic reply streaming ${n}.`;publish(addr)}
    else if(kind==='reply'){r.conv.items.push({id:`reply-${n}`,kind:'agent',at:start+(messageCount+2+n)*1000,text:`New synthetic reply ${n}.`} as any);publish(addr)}
    else if(kind==='tool'){(r.conv.items.find(x=>x.id==='tool') as any).steps.push({id:`cmd${n}`,kind:'run',line:`Run fixture check ${n}`,count:1});publish(addr)}
    else if(kind==='result'){(r.conv.items.find(x=>x.id==='tool') as any).steps.at(-1).out=n;publish(addr)}
    else if(kind==='permission'){const req={tool_name:'Read',tool_input:{file_path:`synthetic-${n}.txt`},session_id:'synthetic-session'};open.set(addr,{id:`fixture-ask-${addr}`,terminal:addr,at:Date.now(),req,words:{kind:'permission',title:`Read synthetic-${n}.txt`,detail:'Inert request'},approval:permissionStatus(req,undefined)});snapshot();fakeChats.refreshAll()}
    else if(kind==='close-card'){open.delete(addr);snapshot();fakeChats.refreshAll()}
    else if(kind==='secret'){secretAddress=addr;snapshot();fakeChats.refreshAll()}
    else if(kind==='close-secret'){secretAddress=null;snapshot();fakeChats.refreshAll()}
    else if(kind==='summary'){rows=rows.map(x=>x.id===2?{...x,summary:`Updated synthetic result ${n}`}:x);snapshot()}
    else if(kind==='deferred'){rows=rows.map(x=>x.id===2?{...x,section:'deferred'}:x);snapshot()}
    else if(kind==='reconnect'){for(const ws of sockets)ws.close(1012,'fixture reconnect')}
    else return new Response('unknown fixture event',{status:400});
    return Response.json(state());
  }
  if(path==='/api/reach')return Response.json({from:'fixture',spaces:[],checked:0});
  if(path==='/api/activity'){
    // Use the same validated Step shape as the real read-only endpoint. The
    // previous fixture omitted kind, so the accepted reader rejects its output.
    const query=new URL(req.url).searchParams;const a=live.compat!.addrOf(query.get('chat')!);const r=readers.get(a!);
    return Response.json(await activity({...r,results:async(steps:any[])=>new Map(steps.filter(s=>s.out!==undefined).map(s=>[s.id,`Synthetic output ${s.out}`]))},query.get('id')??''));
  }
  if(path.startsWith('/api/'))return new Response('Inert fixture: no actions',{status:404});
  const file=Bun.file(join(dist,path==='/'?'index.html':path));return await file.exists()?new Response(file):new Response(Bun.file(join(dist,'index.html')));
},websocket:{open(ws){connections++;sockets.add(ws);live.join(ws as any)},message(ws,raw){live.message(ws as any,String(raw))},close(ws){sockets.delete(ws);live.leave(ws as any)}}});
console.log(`Synthetic stability fixture on 127.0.0.1:${port}`);
