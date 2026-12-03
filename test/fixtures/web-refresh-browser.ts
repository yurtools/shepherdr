// Inert HTTP/WebSocket fixture for the built web app. All paths, messages,
// tasks and artifacts are synthetic. No live core/API or write action.
import { join } from "node:path";
import { validWorktree } from "../../web/shared/worktree-read.ts";
const [dist,portArg] = process.argv.slice(2);
const port=Number(portArg??19615);
let fail="",malformed="",delay=60,version=0,taskError="",artifactError="",chatError="",connections=0,actions=0,frames=0;
const actionTypes:Record<string,number>={};
let reads:Record<string,number>={},active:Record<string,number>={},peak:Record<string,number>={};
const sockets=new Set<any>(), watches=new WeakMap<any,string[]>();
const machines=[{id:"m:fixture",machine:"fixture",name:"This computer",here:true,status:"idle"}];
const places=["alpha","beta"].map(id=>({id,name:id==="alpha"?"Refresh fixture":"Other folder",machine:"fixture",level:2,status:"idle",mode:"regular",chat:`p:${id}`,where:`/fixture/${id}`,worktreeScope:`${id}-scope`,reviewScope:{kind:"space",space:id,folder:`/fixture/${id}`,machine:null,name:id},assistantTab:{id:`${id}-tab`,name:"Assistant",state:"idle",live:true,cli:"claude"}}));
const tasks=()=>Array.from({length:120},(_,i)=>({id:`DEMO-${i+1}`,name:i===0?(version?"Genuine new task update":"Fixture task one"):`Fixture task ${i+1}`,status:i===0?"ready":"todo",state:i===0?"ready":"todo",place:"alpha",reviewMachine:null,reviewSpace:"alpha",taskFolder:"/fixture/alpha",on:"fixture",age:"",created:"",readRevision:`fixture-${i}-${!!taskError}`,...(taskError?{readError:taskError}:{}),worktreeScope:`task-${i}`,branch:"fixture",pr:{number:1,url:"https://example.test/fixture/repo/pull/1"},artifacts:i===0?["fixture-report"]:[],...(i===0?{agent:{chat:"DEMO-1/worker",role:"worker",cli:"claude",status:"idle",running:true,age:"",note:""}}:{})}));
const artifact={id:"fixture-report",title:"Fixture proof report",kind:"recipe",v:1,at:Date.now(),place:"alpha",folder:"/fixture/alpha",task:"DEMO-1",versions:[{n:1,kind:"recipe",at:Date.now()}]};
const snapshot=()=>({name:"Fixture",host:"fixture",user:"You",places,machines,tasks:tasks(),needs:[],asks:{},artifacts:[artifact],settings:[],sections:[],panels:["files","changes"],
  taskReads:[{machine:null,hasGood:true,...(taskError?{error:taskError}:{})}],artifactReads:[{machine:null,hasGood:true,...(artifactError?{error:artifactError}:{})}],last:{},read:{}});
const messages=Array.from({length:45},(_,i)=>({id:`msg-${i}`,who:i%2?"agent":"you",text:`Synthetic recorded message ${i+1}. Keep this timeline still while reading or composing.`}));
const chat=(key:string)=>({key,historyKey:`history-${key}`,cli:"claude",messages:[...messages,{id:"fixture-question",who:"agent",question:{id:"synthetic-request",kind:"Permission",title:"Synthetic permission card (no live decision)",to:key,requestHash:"a".repeat(64),permissionLocal:true,choices:[{label:"Allow"},{label:"Deny"}]}},...(version?[{id:"real-new",who:"agent",text:"Genuine streamed fixture message"}]:[])],top:true,working:false,...(chatError?{readError:chatError}:{})});
const send=(ws:any,value:unknown)=>{frames++;ws.send(JSON.stringify(value))};
const push=()=>{for(const ws of sockets){send(ws,{type:"snapshot",snapshot:snapshot()});for(const key of watches.get(ws)??[])send(ws,{type:"chat",chat:chat(key)})}};
const metrics=()=>({reads,peak,connections,actions,actionTypes,frames,fail,malformed,delay,version,taskError,artifactError,chatError});
const work=(what:string,path:string,scope:string,v:number)=>{
  const root=`/fixture/${scope}`,readSource=`fixture:${scope}`;
  if(what==="dir")return {root,readSource,entries:path?[{name:"nested.txt",dir:false}]:[{name:"src",dir:true},{name:"selected.txt",dir:false},...Array.from({length:497},(_,i)=>({name:`row-${String(i).padStart(3,"0")}.txt`,dir:false})),{name:v?"new-entry.txt":"old-entry.txt",dir:false}]};
  if(what==="marks")return {marks:{"selected.txt":"M"},readSource};
  if(what==="file"){const text=Array.from({length:170},(_,n)=>`Line ${n+1}: ${path} · ${scope} · synthetic needle ${v?"new":"original"}\n`).join("");return {path,text,size:Buffer.byteLength(text),readSource}}
  if(what==="diff"){const files=Array.from({length:120},(_,i)=>({path:i===0?"selected.txt":`src/fixture-${i}.ts`,status:"modified",add:v&&i===0?2:1,del:1}));return {files,base:"its last commit",against:null,add:files.reduce((n,f)=>n+f.add,0),del:120,readSource}}
  if(what==="patch")return {path,text:`@@ -1,1 +1,${v?2:1} @@\n-original content\n+${v?"updated":"verified"} fixture content\n`,readSource}
  if(what==="pr")return {pr:{number:1,title:"Fixture pull request",url:"https://example.test/fixture/repo/pull/1",state:"open",head:"fixture",base:"main",add:20,del:10,files:120,checks:Array.from({length:120},(_,i)=>({name:`Fixture check ${i+1}`,state:v?"pass":"pending"}))},readSource};
  return {error:"Unknown fixture read"}
};
Bun.serve({hostname:"127.0.0.1",port,async fetch(req,server){
  const u=new URL(req.url),p=u.pathname;
  if(p==="/api/ws")return server.upgrade(req)?undefined:new Response("upgrade failed",{status:400});
  if(p==="/fixture/state")return Response.json(metrics());
  if(p==="/fixture/control"&&req.method==="POST"){
    const b=await req.json() as any;
    if("fail" in b)fail=b.fail;
    if("malformed" in b)malformed=b.malformed;
    if("delay" in b)delay=b.delay;
    if("version" in b)version=b.version;
    if("taskError" in b)taskError=b.taskError;
    if("artifactError" in b)artifactError=b.artifactError;
    if("chatError" in b)chatError=b.chatError;
    if(b.disconnect)for(const ws of sockets)ws.close(1012,"fixture reconnect");
    if(b.push)push();
    return Response.json(metrics());
  }
  if(p==="/api/me")return Response.json({off:[]});
  if(p==="/api/action"){
    const b=await req.json().catch(()=>({})) as any;
    const type=String(b?.type??"unknown");
    actionTypes[type]=(actionTypes[type]??0)+1;
    // Existing read-mark/usage bookkeeping is recorded separately. No
    // task, agent, repository or permission action is allowed.
    if(type==="read"||type==="usage")return Response.json({ok:true});
    actions++;return Response.json({error:"No actions in fixture"},{status:403})
  }
  if(p==="/api/worktree"){
    const what=u.searchParams.get("what")??"",path=u.searchParams.get("path")??"",scope=u.searchParams.get("space")??u.searchParams.get("task")??"alpha";
    const key=`${scope}:${what}:${path}`;reads[key]=(reads[key]??0)+1;active[key]=(active[key]??0)+1;peak[key]=Math.max(peak[key]??0,active[key]);
    const v=version,bad=fail===what,partial=malformed===what,wait=delay;
    await Bun.sleep(wait);active[key]--;
    if(bad)return Response.json({error:"Fixture network read failed."},{status:503});
    if(partial)return Response.json({partial:true});
    const data=work(what,path,scope,v);
    if(!validWorktree(what,data,path||undefined))return Response.json({error:"Invalid fixture data"},{status:500});
    return Response.json(data);
  }
  if(p.startsWith("/api/refresh/")&&req.method==="POST"){
    const key=p.slice(13);reads[key]=(reads[key]??0)+1;await Bun.sleep(delay);
    if(key==="tasks"||key==="task-artifacts")taskError="";
    if(key==="artifacts"||key==="task-artifacts")artifactError="";
    if(key==="chat")chatError="";
    push();return Response.json({ok:true})
  }
  if(p==="/api/artifacts/fixture-report/recipe")return Response.json({recipe:1,blocks:[{type:"text",md:"Synthetic fixture artifact."}]});
  if(p.startsWith("/api/"))return Response.json({error:"Inert fixture"},{status:404});
  const file=Bun.file(join(dist,p==="/"?"index.html":p));
  return await file.exists()?new Response(file):new Response(Bun.file(join(dist,"index.html")));
},websocket:{open(ws){sockets.add(ws);connections++;send(ws,{type:"snapshot",snapshot:snapshot()})},message(ws,raw){
  const m=JSON.parse(String(raw));if(m.type==="ping")send(ws,{type:"pong"});
  if(m.type==="watch"){watches.set(ws,m.chats??[]);for(const key of m.chats??[])send(ws,{type:"chat",chat:chat(key)})}
},close(ws){sockets.delete(ws)}}});
console.log(`Inert refresh fixture on 127.0.0.1:${port}`);
