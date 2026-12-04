import { expect, test, spyOn } from 'bun:test';
import { Compat, newsKey } from './compat.ts';
import { Live } from './live.ts';
import type { Watcher } from './chats.ts';

const now = 1_700_000_000_000;
function setup() {
  const compat: any = new Compat();
  const keys = ['p:fixture', 't:t2', 'DEMO-1/worker'];
  const ts = ['t1','t2','t3'].map((address,i)=>({address, state:'live', status:{state:'working',msg:'Checking'}, foreground:{pid:i+1,argv:['codex','-m','gpt-5.4']}, labels:{'herdr.role':['coordinator','feature','worker'][i], 'herdr.coordinator.space':'fixture', ...(i===1?{'herdr.feature':'f'}:i===2?{'herdr.task':'DEMO-1'}:{})}}));
  const terminals = new Map(ts.map(t=>[t.address,t]));
  const readers = new Map(ts.map(t=>[t.address, {addr:t.address,machine:null,kind:'codex',state:'ready',start:0,historyKey:t.address,conv:{items:[{id:'u',kind:'user',at:now,text:'Sample request'},{id:'a',kind:'agent',at:now+200,text:'Sample reply'}],meta:{model:'gpt-5.4',at:now}}}]));
  const row = (id:number,o:object={})=>({id,key:`demo#${id}`,ref:`DEMO-${id}`,title:`Task ${id}`,space:'fixture',folder:'/fixture',machine:null,feature:'f',section:'working',...o});
  let rows = [row(1,{worker:'t3'}),row(2,{feature:'other',section:'ready',ready_at:now+100,summary:'Old result'}),row(3,{space:'elsewhere',folder:'/elsewhere'})];
  compat.firstTask=()=>null;compat.terminalsOf=(a:string)=>terminals.get(a);
  const spaces=[{id:'fixture',name:'Fixture',folder:'/fixture',assistant:'t1',tabs:[{id:'t2b',terminals:['t2']}]},{id:'elsewhere',name:'Elsewhere',folder:'/elsewhere'}];
  const h:any={terminals,on(){}};
  const watched = new Map<string,Set<Watcher>>();
  const publish=(a:string)=>{for(const w of watched.get(a)??[]) w(readers.get(a) as any,terminals.get(a))};
  const live=new Live(h,{on(){},load:async()=>({})} as any,()=>null,'fixture');
  live.compat=compat;
  live.chats={watch(a:string,w:Watcher){const s=watched.get(a)??new Set();s.add(w);watched.set(a,s);w(readers.get(a) as any,terminals.get(a))},unwatch(a:string,w:Watcher){watched.get(a)?.delete(w)}} as any;
  let priorNews:string|undefined;
  const snap=()=>{live.setSnapshot(compat.snapshot({host:'fixture',user:'You',machines:[{name:'fixture',here:true,state:'connected'}],spaces,rows,sections:[]}));
    // Match the pre-phase-2 main.ts global news refresh in the before replay.
    const next=newsKey(rows);if(!compat.taskChatKey&&priorNews!==undefined&&next!==priorNews)for(const a of watched.keys())publish(a);priorNews=next;
  };
  const connect=()=>{const events:any[]=[];const ws:any={data:{who:'fixture'},readyState:1,getBufferedAmount:()=>0,send:(msg:string)=>events.push(JSON.parse(msg))};live.join(ws);live.message(ws,JSON.stringify({type:'watch',chats:keys}));return {ws,events,chats:()=>events.filter(e=>e.type==='chat').map(e=>e.chat)}};
  const prep=spyOn(compat,'chat');snap();const client=connect();
  const change=(id:number,o:object)=>{rows=rows.map(r=>r.id===id?{...r,...o}:r);snap()};
  return {compat,live,prep,change,client,connect,publish,readers,terminals,snap};
}

test('watched timeline preparations are scoped to actual news and exact routes, not progress or other spaces',()=>{
  const f=setup();expect(f.client.chats().length).toBe(3);f.prep.mockClear();f.client.events.length=0;
  for(let i=0;i<5;i++){f.change(1,{pct:i,sub:`Working ${i}`,left:i,said:{text:`Working ${i}`,done:i}});f.change(3,{section:i%2?'needs':'working'});}
  expect(f.prep.mock.calls.length).toBe(0);expect(f.client.chats()).toEqual([]);
  f.change(2,{summary:'New result'});
  expect(f.prep.mock.calls.map(c=>c[0])).toEqual(['p:fixture']);
  const c=f.client.chats().at(-1);expect(c.messages.find((m:any)=>m.news?.mark==='ready').news).toMatchObject({text:'New result',accept:true});
  f.prep.mockClear();f.change(2,{section:'deferred'});
  expect(f.prep.mock.calls.map(c=>c[0])).toEqual(['p:fixture']);expect(f.client.chats().at(-1).messages.find((m:any)=>m.news?.mark==='ready').news.accept).toBeUndefined();
  f.prep.mockClear();f.change(1,{section:'ready',ready_at:now+500,summary:'Feature result'});
  expect(f.prep.mock.calls.map(c=>c[0])).toEqual(['p:fixture','t:t2']);
});

test('duplicate publications and reconnect retain exact payload; real streams, tool results and footer text publish',()=>{
  const f=setup();const first=f.client.chats()[0];f.client.events.length=0;
  // Advance wall clock: a model observation must not be re-dated by projection.
  const time=spyOn(Date,'now').mockReturnValue(Date.now()+5000);
  try {f.publish('t1');expect(f.client.chats()).toEqual([])}finally{time.mockRestore()}
  const r:any=f.readers.get('t1');r.conv.items[1].text='Stream grew';f.publish('t1');expect(f.client.chats().at(-1).messages.at(-1).text).toBe('Stream grew');
  r.conv.items.push({id:'tool',kind:'tools',steps:[{id:'cmd',kind:'run',line:'Run an inert check'}]});f.publish('t1');
  const step=r.conv.items.at(-1).steps[0];step.out=123;f.publish('t1');expect(f.client.chats().at(-1).messages.at(-1).activity.rows[0].result).toBe(true);
  f.terminals.get('t1')!.status.msg='Reading results';f.publish('t1');expect(f.client.chats().at(-1).doing).toBe('Reading results');
  expect(f.client.chats().at(-1).agent.runtime.at).toBe(first.agent.runtime.at);
  const final=f.client.chats().at(-1);f.live.leave(f.client.ws);const fresh=f.connect();expect(fresh.chats()[0]).toEqual(final);
});

test('secret card first-observed time is stable across own/copied chat and snapshot; removing it refreshes both',()=>{
  const f=setup();let pending=true;f.compat.secrets={asks:()=>pending?[{address:'t3',name:'FIXTURE_NAME',why:'Synthetic request'}]:[]};
  f.snap();const card=(key:string)=>f.client.chats().findLast(c=>c.key===key).messages.find((m:any)=>m.secret);
  const a=card('p:fixture');expect(a.secret.name).toBe('FIXTURE_NAME');expect(card('t:t2').at).toBe(a.at);expect(card('DEMO-1/worker').at).toBe(a.at);
  f.client.events.length=0;const time=spyOn(Date,'now').mockReturnValue(Date.now()+5000);
  try{f.snap();f.publish('t3');f.publish('t1');expect(f.client.chats()).toEqual([])}finally{time.mockRestore()}
  pending=false;f.snap();expect(card('p:fixture')).toBeUndefined();expect(card('t:t2')).toBeUndefined();expect(card('DEMO-1/worker')).toBeUndefined();
});

test("slow page is detached before projection; another page and reconnect receive complete current state",()=>{
  const f=setup(), fresh=f.connect();
  const slow=f.client.ws;
  let closed=0;
  slow.close=(code:number)=>{expect(code).toBe(1013);closed++;slow.readyState=3;};
  slow.getBufferedAmount=()=>1<<20;
  f.prep.mockClear();fresh.events.length=0;f.client.events.length=0;
  const r:any=f.readers.get("t1");r.conv.items.push({id:"tail",kind:"agent",at:now+1000,text:"A fictional update"});
  f.publish("t1");
  expect(closed).toBe(1);expect(f.client.chats()).toEqual([]);
  expect(f.prep.mock.calls.map(c=>c[0])).toEqual(["p:fixture"]);
  expect(f.live.watched().sort()).toEqual(["t1","t2","t3"]);
  expect(fresh.chats().at(-1).messages.at(-1).text).toBe("A fictional update");
  expect(slow.data.chats.size).toBe(0);
  const restored=f.connect();expect(restored.chats()[0]).toEqual(fresh.chats().at(-1));
  f.live.leave(fresh.ws);f.live.leave(restored.ws);
  expect(f.live.watched()).toEqual([]);
});
