// Actual built app and dedicated service adapter, entirely inert fake owners.
// POST only the preparation endpoint; fixture controls mutate fake memory.
import '../preload.ts'
import { join } from 'node:path'
import { fakeOwners, fixtureMachines } from './reboot-ui-owners.ts'
import { rebootAction } from '../../service/reboot-ui.ts'
import { Compat } from '../../service/compat.ts'
import { Conversation } from '../../core/chat-log.js'

const [dist, portArg] = process.argv.slice(2), port=Number(portArg??19586)
let f=fakeOwners(), onlyLocal=false, requests:any[]=[]
const compat:any=new Compat(), key='p:fixture', space='fixture'
const term={state:'live',address:'fixture-assistant',status:{app:'codex',state:'idle'},labels:{'herdr.role':'coordinator','herdr.coordinator.space':space}}
compat.terminalsOf=()=>term;compat.firstTask=()=>null
const conv=new Conversation('codex')
conv.codex({timestamp:'2026-12-01T16:00:00Z',type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'Isolated demonstration. These are synthetic owner records; no live agent can be stopped.'}]}},100)
const snapshot=()=>{
  const snap=compat.snapshot({host:'fixture',user:'You',machines:[{name:'fixture',here:true,state:'connected',coreId:'core-local'}],
    spaces:[{id:space,name:'Reboot control fixture',folder:'/fixture',assistant:term.address,machine:null}],rows:[],sections:[],artifacts:[]})
  return {...snap,machines:onlyLocal?fixtureMachines.slice(0,1):fixtureMachines}
}
const chat=()=>compat.chat(key,{conv,machine:null,start:0,addr:term.address,kind:'codex',historyKey:key},term)
const sockets=new Set<any>()
let connections=0
const send=(ws:any,obj:any)=>ws.send(JSON.stringify(obj))
const state=()=>({connections,requests,calls:f.calls,controller:f.stored(),owners:Object.fromEntries(Object.entries(f.state).map(([id,o]:any)=>[id,{hold:o.hold,claim:o.claim,lanes:o.lanes,targets:o.targets.map((t:any)=>({identity:t.identity,state:t.state}))}]))})
Bun.serve({hostname:'127.0.0.1',port,async fetch(req,server){
  const path=new URL(req.url).pathname
  if(path==='/api/ws')return server.upgrade(req)?undefined:new Response('upgrade failed',{status:400})
  if(path==='/api/reboot-control'&&req.method==='POST'){
    const b:any=await req.json();requests.push({op:b.op,revision:b.revision,owner:b.owner,target:b.target})
    try{return Response.json(await rebootAction(f.hub,b))}
    catch(e){return new Response((e as Error).message,{status:409})}
  }
  if(path==='/fixture/state')return Response.json(state())
  if(path==='/fixture/control'&&req.method==='POST'){
    const {kind}=await req.json() as {kind:string}
    if(kind==='disconnect'){for(const ws of sockets)ws.close()}
    else if(kind==='drift')f.drift()
    else if(kind==='startup')f.recoveredLocal()
    else if(kind==='startup-uncertain')f.recoveredLocal(true)
    else if(kind==='stale'){
      const get=JSON.parse((await f.io.invoke(['sh','-c','exec "$HOME/.local/bin/herdr-task" reboot-ui-state "$1"','state',JSON.stringify({version:1,owner:'core-local',op:'get'})],null)).stdout)
      await f.io.invoke(['sh','-c','exec "$HOME/.local/bin/herdr-task" reboot-ui-state "$1"','state',JSON.stringify({version:1,owner:'core-local',op:'put',revision:get.revision,value:get.value})],null)
    }
    else if(['released','held','blocked','released-local'].includes(kind)){
      onlyLocal=kind==='released-local';f=fakeOwners();requests=[]
      const owner=f.state['core-local']
      owner.revision=2;owner.epoch=1
      owner.hold=['held','blocked'].includes(kind)?{operation:'fixture-same-core',cancelled:false}:null
      owner.last=owner.hold?null:{operation:'fixture-same-core'}
      owner.lanes=Object.fromEntries(Object.keys(owner.lanes).map(l=>[l,null]))
      if(kind==='blocked')owner.claim={kind:'reboot-stop',phase:'uncertain',token:'fixture-claim'}
      for(const ws of sockets)send(ws,{type:'snapshot',snapshot:snapshot()})
    }
    else if(kind==='handoff-uncertain'||kind==='handoff-lost'){onlyLocal=true;f=fakeOwners();requests=[];const o=f.state['core-local'];o.handoffAvailable=true;if(kind==='handoff-lost')o.loseHandoff=true;else{o.claim={kind:'role-start',phase:'uncertain',token:'legacy-other-target',legacyUnscoped:true};o.pendingRestarts=[{operation:'bbbbbbbbbbbb',old:'other-terminal',phase:'unknown'}];}for(const ws of sockets)send(ws,{type:'snapshot',snapshot:snapshot()})}
    else if(kind==='local'||kind==='reset'){onlyLocal=kind==='local';f=fakeOwners();requests=[];for(const ws of sockets)send(ws,{type:'snapshot',snapshot:snapshot()})}
    else return new Response('Unknown fixture control',{status:400})
    return Response.json(state())
  }
  if(path.startsWith('/api/'))return new Response('Inert fixture: only preparation is accepted',{status:404})
  const file=Bun.file(join(dist,path==='/'?'index.html':path));return await file.exists()?new Response(file):new Response(Bun.file(join(dist,'index.html')))
},websocket:{
  open(ws){connections++;sockets.add(ws);send(ws,{type:'snapshot',snapshot:snapshot()})},
  message(ws,raw){const m=JSON.parse(String(raw));if(m.type==='watch')send(ws,{type:'chat',chat:chat()});if(m.type==='ping')send(ws,{type:'pong'})},
  close(ws){sockets.delete(ws)},
}})
console.log('Inert preparation fixture on 127.0.0.1:'+port)
