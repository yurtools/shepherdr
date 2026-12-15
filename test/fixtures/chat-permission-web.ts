// Loopback-only UI fixture. No core, task store, policy helper, command, or
// real permission is called. The synthetic transport returns inert receipts;
// only explicit fixture controls change its authoritative observation.
import { join } from 'node:path';
import { requestHash, permissionStatus } from '../../core/asks.js';
const dist=process.argv[2],port=Number(process.argv[3]??19570),now=Date.now();
// Optional long-history regression; default fixture and inert transport are unchanged.
const historyCount=Number(process.argv[4]??0);
if(!Number.isInteger(historyCount)||historyCount<0||historyCount>600)throw Error('Expected 0–600 synthetic history rows');
const history=Array.from({length:historyCount},(_,i)=>({id:`history-${i}`,who:i%2?'agent':'you',at:now-1000000+i*1000,text:`Synthetic historic message ${i}.`}));
const origin='p:fixture-origin',copy='p:fixture-copy',id='synthetic.1.1';
const request=(generation:number)=>({tool_name:'Read',tool_input:{file_path:`synthetic-${generation}.txt`},session_id:`synthetic-session-${generation}`});
let attemptCounter=0,attempt='',generation=1,closed=false,unreachable=false,failed=false,delay=2000,startDelay=1000,cancelDelay=0,cancelFailed=false,adviceState='',reviewState='person',connections=0;
let adviceProgress:Record<string,unknown>={},reviewProgress:Record<string,unknown>={};
const activity:{type:string;command?:string;at:number}[]=[];
const req=()=>request(generation),hash=()=>requestHash(req());
const approval=()=>permissionStatus(req(),{version:1,request_hash:hash(),state:reviewState,reason:'manual',...reviewProgress},adviceState?{version:1,request_hash:hash(),state:adviceState,source:'worker',request_id:id,attempt,summary:'The operation normally reads a file. This is a synthetic explanation; nothing was read.',detail:'Risks: The target may contain private data. Unknowns: Path and contents were withheld. Recommendation: Check the original target before deciding.',expires:Date.now()/1000+600,...adviceProgress}:undefined,id);
const question=(chat:string)=>({id,title:`Read synthetic-${generation}.txt`,kind:'Question',to:chat,approval:approval(),requestHash:hash(),permissionLocal:true,plan:'Synthetic fixture — no real permission or tool execution.\n\n```text\nRead synthetic example file\n```',choices:[{label:'Allow'},{label:'Deny'}],...(chat===copy?{by:{ref:'DEMO-1',chat:origin,title:'Inert worker example'}}:{})});
const chats=()=>[origin,copy].map(key=>({key,cli:'codex',historyKey:key,top:true,working:key===origin,messages:[...history,{id:'explanation',who:'agent',at:now-1000,text:'**Synthetic permission fixture.** Transport receipts and observations are controlled by this fixture only.'},...(closed?[{id:'closed',who:'agent',at:now,text:'Fixture observation: request no longer waiting. No command was executed.'}]:[{id:`ask:${id}`,who:'agent',at:now,question:question(key)}])]}));
const snapshot={name:'Permission fixture',host:'fixture',user:'You',places:[{id:'origin-space',name:'Request origin',machine:'fixture',level:2,status:'blocked',mode:'regular',chat:origin},{id:'copy-space',name:'Copied view',machine:'fixture',level:2,status:'blocked',mode:'regular',chat:copy}],machines:[{id:'m:fixture',machine:'fixture',name:'Fixture',here:true,status:'idle'}],tasks:[],automations:{},artifacts:[],asks:{},needs:[],settings:[],sections:[]};
const sockets=new Set<any>();
const push=()=>{for(const ws of sockets)for(const chat of chats())ws.send(JSON.stringify({type:'chat',chat}));};
Bun.serve({hostname:'127.0.0.1',port,async fetch(req,server){
 const url=new URL(req.url),path=url.pathname;
 if(path==='/api/ws')return server.upgrade(req)?undefined:new Response('upgrade failed',{status:400});
 if(path==='/fixture/state')return Response.json({generation,closed,unreachable,failed,adviceState,reviewState,reviewProgress,activity,connections,attempt});
 if(path==='/fixture/control'&&req.method==='POST'){
  const x=await req.json() as any;
  if(x.replace){generation++;closed=false;attempt='';adviceState='';reviewState='person';adviceProgress={};reviewProgress={};}
  if(typeof x.closed==='boolean')closed=x.closed;
  if(typeof x.unreachable==='boolean')unreachable=x.unreachable;
  if(typeof x.failed==='boolean')failed=x.failed;
  if(typeof x.cancelDelay==='number')cancelDelay=Math.max(0,Math.min(15000,x.cancelDelay));
  if(typeof x.cancelFailed==='boolean')cancelFailed=x.cancelFailed;
  if(typeof x.delay==='number')delay=Math.max(0,Math.min(15000,x.delay));
  if(typeof x.startDelay==='number')startDelay=Math.max(0,Math.min(15000,x.startDelay));
  if(x.newAttempt)attempt=(++attemptCounter).toString(16).padStart(32,'0');
  if(typeof x.advice==='string'){adviceState=x.advice;if(!attempt)attempt=(++attemptCounter).toString(16).padStart(32,'0');}
  if(typeof x.review==='string')reviewState=x.review;
  if(x.adviceProgress&&typeof x.adviceProgress==='object')adviceProgress=x.adviceProgress;
  if(x.reviewProgress&&typeof x.reviewProgress==='object')reviewProgress={...(reviewProgress.expires&&!x.review?{expires:reviewProgress.expires}:{}),...x.reviewProgress};
  if(typeof x.review==='string'&&['checking','processing','assistant'].includes(reviewState)&&!Object.hasOwn(reviewProgress,'expires'))reviewProgress={...reviewProgress,expires:Date.now()/1000+(reviewState==='checking'?15:300)};
  if(x.disconnect)for(const ws of sockets)ws.close(1000,'Synthetic reconnect');
  else if(x.push!==false)push();return Response.json({ok:true});
 }
 if(path==='/api/action'&&req.method==='POST'){
  const x=await req.json() as any;
  if(x.type==='permission-state')return Response.json({state:unreachable?'unknown':x.question!==id||x.hash!==hash()?'replaced':closed?'closed':'open',approval:approval()});
  if(x.type==='permission-info'&&x.question===id&&x.hash===hash()&&!closed&&x.command==='advice'){
   activity.push({type:x.type,command:x.command,at:Date.now()});
   if(['processing','pending','ready'].includes(adviceState))return Response.json({ok:true});
   const sentHash=hash(), sentAttempt=attempt=(++attemptCounter).toString(16).padStart(32,'0');
   // A synthetic scheduler starts a worker after the immediate receipt.
   adviceState='processing';push();const error=failed;await Bun.sleep(startDelay);
   if(!closed&&hash()===sentHash&&attempt===sentAttempt&&adviceState==='processing'){
    adviceState='pending';push();
   }
   await Bun.sleep(delay);
   if(!closed&&hash()===sentHash&&attempt===sentAttempt&&adviceState==='pending'){adviceState=error?'failed':'ready';push();}
   return Response.json({ok:true});
  }
  if(x.type==='permission-info'&&x.question===id&&x.hash===hash()&&!closed&&x.command==='cancel-advice'){
   if(x.attempt!==attempt)return new Response('Stale advice attempt',{status:400});
   activity.push({type:x.type,command:x.command,at:Date.now()});
   const sentHash=hash(),sentAttempt=attempt,error=cancelFailed;await Bun.sleep(cancelDelay);
   if(error)return new Response('Synthetic cancellation error',{status:400});
   if(!closed&&hash()===sentHash&&attempt===sentAttempt&&['processing','pending'].includes(adviceState)){adviceState='cancelled';push();}
   return Response.json({ok:true});
  }
  if(x.type==='permission-info'&&x.question===id&&x.hash===hash()&&!closed&&x.command==='review'){
   activity.push({type:x.type,command:x.command,at:Date.now()});
   if(['processing','assistant'].includes(reviewState))return Response.json({ok:true});
   // Receipt is not a decision: the test separately supplies the verified
   // start, hand-back or failure status for this exact synthetic request.
   reviewState='processing';reviewProgress={reviewer:'independent',reason:'review-requested',delivery:'not-sent',expires:Date.now()/1000+180};push();
   return Response.json({ok:true});
  }
  if(['answer','permission-info'].includes(x.type)&&x.question===id&&x.hash===hash()&&!closed){
   activity.push({type:x.type,command:x.command,at:Date.now()});
   const error=failed;await Bun.sleep(delay);
   return error?new Response('Synthetic delivery error',{status:400}):Response.json({ok:true});
  }
  if(x.type==='usage')return Response.json({ok:true});
  return new Response('not a fixture action',{status:404});
 }
 if(path.startsWith('/api/'))return new Response('not in fixture',{status:404});
 const file=Bun.file(join(dist,path==='/'?'index.html':path));
 return await file.exists()?new Response(file):new Response(Bun.file(join(dist,'index.html')));
},websocket:{open(ws){connections++;sockets.add(ws);ws.send(JSON.stringify({type:'snapshot',snapshot}));},message(ws,raw){const m=JSON.parse(String(raw));if(m.type==='watch')for(const chat of chats())ws.send(JSON.stringify({type:'chat',chat}));if(m.type==='ping')ws.send(JSON.stringify({type:'pong'}));},close(ws){sockets.delete(ws);}}});
console.log(`Inert permission fixture listening on 127.0.0.1:${port}`);
