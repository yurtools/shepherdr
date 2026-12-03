// Replays accepted Web worktree ask() and the branch's real HTTP ReadLane.
// Run: bun test/fixtures/web-refresh-replay.ts <base worktree client.tsx>
// These are injected clock, subscriber/preparation/frame proxies, not browser
// render timings. The actual browser fixture measures visible event latency.
import { readFileSync } from "node:fs";
import { ReadLane, readJson } from "../../web/src/read-lane.ts";
import { validWorktree } from "../../web/shared/worktree-read.ts";
const base=readFileSync(process.argv[2],"utf8");
const start=base.indexOf("type Ask =");
const end=base.indexOf("/** an ask's answer",start);
if(start<0||end<0)throw Error("Accepted ask() extraction changed");
const js=new Bun.Transpiler({loader:"ts"}).transformSync(base.slice(start,end)+"\nreturn {ask,got,listeners,keyOf};");
const entries=Array.from({length:500},(_,i)=>({name:`fixture-${i}.txt`,dir:false}));

type Count={reads:number;prepare:number;notify:number;frames:number;peak:number;newLatency:number|null;retained:boolean;recovered:boolean};
async function replay(which:"before"|"after",delay:number,frame:number,overlap=false) {
  const count:Count={reads:0,prepare:0,notify:0,frames:0,peak:0,newLatency:null,retained:false,recovered:false};
  let clock=0,busy=0,version=0,failed=false,last:unknown,frameAt=-1,newAt=-1,emitter=()=>{};
  const queued:{at:number;complete:()=>void}[]=[];
  const fetcher=async()=>{
    count.reads++;count.peak=Math.max(count.peak,++busy);
    const v=version,error=failed;
    return new Promise<Response>(resolve=>queued.push({at:clock+delay,complete:()=>{
      busy--;
      resolve(error?Response.json({error:"Fixture unavailable"},{status:503}):Response.json({root:"/fixture",entries:v?[...entries.slice(0,-1),{name:"NEW.txt",dir:false}]:entries}));
    }}));
  };
  let get:()=>any,request:()=>any;
  const original=globalThis.fetch;
  try {
    globalThis.fetch=fetcher as typeof fetch;
    if(which==="before"){
      const a=new Function("fetch",js)(fetcher);
      const ask={what:"dir",path:""},id="space:fixture";
      get=()=>a.got.get(a.keyOf(id,ask));
      request=()=>a.ask(id,ask);
      a.listeners.add(()=>emitter());
    } else {
      const lane=new ReadLane("fixture",()=>readJson("fixture",x=>validWorktree("dir",x)));
      get=()=>lane.state;request=()=>lane.request();
      lane.subscribe(()=>emitter());
    }
    emitter=()=>{
      count.notify++;
      const data=get()?.data;
      if(data && data!==last){count.prepare++;last=data}
      const frameNumber=Math.ceil(clock/frame);
      if(frameAt!==frameNumber){count.frames++;frameAt=frameNumber}
      if(data?.entries?.at(-1)?.name==="NEW.txt" && count.newLatency===null)count.newLatency=clock-newAt;
    };
    const advance=async(at:number)=>{
      while(queued.some(q=>q.at<=at)){
        queued.sort((a,b)=>a.at-b.at);
        const q=queued.shift()!;clock=q.at;q.complete();
        // Promise/Response parsing can schedule microtasks but no real I/O.
        await Bun.sleep(0);
      }
      clock=at;
    };
    const poll=async()=>{void request();await advance(clock+delay+1)};
    await poll();const first=get()?.data;
    count.prepare=count.notify=count.frames=0;count.reads=0;count.peak=0;frameAt=-1;
    for(let n=0;n<100;n++){clock+=10_000;await poll()}
    const idle={...count,rows:count.prepare*500};
    count.prepare=count.notify=count.frames=count.reads=count.peak=0;frameAt=-1;
    if(overlap){
      void request();clock+=10;void request();clock+=10;void request();
      version=1;newAt=clock;clock+=10;void request();
      await advance(clock+delay*3+1);
    }else{version=1;newAt=clock;await poll()}
    failed=true;await poll();count.retained=get()?.data?.entries?.at(-1)?.name==="NEW.txt";
    const beforeRecovery=get()?.data;
    failed=false;await poll();count.recovered=!get()?.error&&get()?.data===beforeRecovery;
    return {which,delay,frame,overlap,idle,events:{...count,rows:count.prepare*500},initial:!!first}
  } finally {globalThis.fetch=original}
}
for(const [delay,frame] of [[30,16],[750,250]]){
  for(const overlap of [false,true])for(const which of ["before","after"] as const)console.log(JSON.stringify(await replay(which,delay,frame,overlap)));
}
