import { expect,test } from "bun:test";
import { Model } from "./model.ts";
import { Artifacts } from "./artifacts.ts";
import { ReadSources } from "./read-sources.ts";
import { READ_DETAIL } from "../core/detail-snapshot.js";

const baseStore=["/fixture/tasks","1","2"];
const task={id:1,title:"Fixture",state:"todo",created:1000,space:"alpha"};
const list={folder:"/fixture/project",name:"Fixture",prefix:"DEMO",tasks:[task]};
const out=(data:unknown,code=0)=>({code,stdout:Buffer.from(JSON.stringify(data)).toString("base64"),stderr:""});

test("actual Model list parser: equal watch skips build, failures retain exact rows, empty is distinct; decisions re-read selected list",async()=>{
  let bad="",reads=0,notifies=0,rows:any[]=[],record=task,empty=false;
  const hub:any={up:true,connectionEpoch:1,terminals:new Map(),async call(method:string,p:any){
    if(method!=="machine.exec")throw Error("unexpected "+method);
    reads++;
    const files=empty?[]:[["fixture.json",{...list,tasks:[record]}]];
    if(bad==="nonzero")return out({},1);
    if(bad==="partial")return out({version:1,store:baseStore,complete:false,files:[],error:"partial"});
    if(bad==="malformed")return out({version:1,store:baseStore,complete:true,files:[["fixture.json",{folder:"/fixture/project",tasks:"bad"}]]});
    return out({version:1,store:baseStore,complete:true,files,error:null,...(p.argv.includes(READ_DETAIL)?{folder:null}:{})});
  }};
  const model:any=new Model(hub,{put(k:string,v:any){if(k==="tasks")rows=v}} as any);
  model.soon=()=>notifies++;
  model.taskSources.sync([]);
  await model.readLists(null);model.build();
  const good=model.taskSources.good(null),revision=rows[0].readRevision,initial=notifies;
  for(let i=0;i<100;i++)await model.readLists(null);
  expect(reads).toBe(101);expect(notifies).toBe(initial);expect(model.taskSources.good(null)).toBe(good);
  for(const mode of ["nonzero","partial","malformed"]){
    bad=mode;await model.readLists(null);model.build();
    expect(rows[0].title).toBe("Fixture");expect(rows[0].readError).toBeDefined();expect(model.taskSources.good(null)).toBe(good);
    expect(await model.verifyTaskRead(rows[0])).toBe(false);
  }
  bad="";await model.readLists(null);model.build();
  expect(model.taskSources.good(null)).toBe(good);expect(rows[0].readError).toBeUndefined();
  expect(rows[0].readRevision).not.toBe(revision);
  expect(await model.verifyTaskRead(rows[0])).toBe(true);
  record={...record,created:1234};
  expect(await model.verifyTaskRead(rows[0])).toBe(false);
  empty=true;await model.readLists(null);model.build();expect(rows).toEqual([]);
});

test("remote task receipt refresh preserves current pilot and refuses a mismatched unchanged response",async()=>{
 const receipt="a".repeat(64),next="b".repeat(64),calls:any[]=[];
 let mode="initial";
 const hub:any={up:true,connectionEpoch:1,terminals:new Map(),async call(method:string,p:any){
  if(method==="machine.list")return {machines:[{name:"peer",id:"peer-core",state:"connected",session:"one"}]};
  if(method!=="machine.exec")throw Error("unexpected "+method);
  calls.push(p.argv);
  if(mode==="invalid")return out({version:1,store:baseStore,complete:true,unchanged:next});
  if(mode==="same")return out({version:1,store:baseStore,complete:true,unchanged:receipt});
  return out({version:1,store:baseStore,complete:true,receipt:mode==="changed"?next:receipt,
    files:[["fixture.json",list],[".autopilot.json",{everywhere:{enabled:mode!=="changed"}}]]});
 }};
 const model:any=new Model(hub,{put(){}} as any);model.soon=()=>{};
 model.taskSources.sync([{name:"peer",state:"connected",coreId:"peer-core"}]);
 await model.readLists("peer");
 const good=model.taskSources.good("peer");
 expect(good.pilot).toEqual({everywhere:{enabled:true}});
 mode="same";await model.readLists("peer");expect(calls.at(-1).at(-1)).toBe(receipt);
 expect(model.taskSources.good("peer")).toBe(good);
 mode="invalid";await model.readLists("peer");expect(model.taskSources.good("peer")).toBe(good);
 mode="changed";await model.readLists("peer");
 expect(model.taskSources.good("peer").pilot).toEqual({everywhere:{enabled:false}});
});

test("actual artifact index parser retains good list on partial/error and clears on valid empty",async()=>{
  const store=["/fixture/artifacts","1","2"];
  const art={id:"fixture-art",title:"Fixture",version:1,folder:"/fixture/project",at:1,files:[],versions:[{v:1,at:1}]};
  let mode="good";
  const hub:any={up:true,connectionEpoch:0,call:async()=>{
    const files=mode==="empty"?[]:[["fixture.json",{folder:art.folder,artifacts:mode==="malformed"?null:[art]}]];
    return out({version:1,store,folder:null,complete:mode!=="partial",files,error:mode==="partial"?"An index or folder could not be read.":null});
  }};
  const a:any=new Artifacts();a.hub=hub;a.sources=new ReadSources(hub,()=>a.publish());a.sources.sync([]);
  await a.readSource(null);const good=a.list;
  for(const failure of ["partial","malformed"]){
    mode=failure;await a.readSource(null);expect(a.list).toBe(good);expect(a.readStatus()[0].error).toBeDefined();
  }
  mode="good";await a.readSource(null);expect(a.list).toBe(good);expect(a.readStatus()[0].error).toBeUndefined();
  mode="empty";await a.readSource(null);expect(a.list).toEqual([]);
});

test("aliased task lists preserve web rows and exact routes; only actions in the ambiguous folder are refused",async()=>{
  const {Compat}=await import("./compat.ts");
  const {act}=await import("./actions.ts");
  let rows:any[]=[], reads=0;
  const files:any[]=[
    ["a.json",{...list,slug:"a",tasks:[{...task,title:"First list"}]}],
    ["b.json",{...list,slug:"b",tasks:[{...task,title:"Second list"}]}],
    ["else.json",{...list,folder:"/fixture/other",slug:"else",prefix:"OTHER",tasks:[{...task,title:"Other folder"}]}],
  ];
  const hub:any={up:true,connectionEpoch:1,terminals:new Map(),async call(method:string,p:any){
    expect(method).toBe("machine.exec");reads++;
    const detail=p.argv.includes(READ_DETAIL);
    const selected=detail?files.filter(([name])=>p.argv.includes(name.slice(0,-5))):files;
    return out({version:1,store:baseStore,complete:true,files:selected,error:null,...(detail?{folder:null}:{})});
  }};
  const model:any=new Model(hub,{put(k:string,v:any){if(k==="tasks")rows=v}} as any);
  model.soon=()=>{}; model.taskSources.sync([]);
  await model.readLists(null);model.build();
  expect(rows.map(r=>[r.slug,r.folderCollision])).toEqual([["a",true],["b",true],["else",false]]);
  expect(new Set(rows.map(r=>r.key)).size).toBe(3);
  const c=new Compat(); c.verifyTaskRead=r=>model.verifyTaskRead(r);
  const snap=c.snapshot({host:"host",user:"Person",sections:[],machines:[],spaces:[{id:"alpha",folder:list.folder,tabs:[]}],rows});
  expect(new Set(snap.tasks.map(t=>t.id)).size).toBe(3);
  expect(snap.tasks.map(t=>[t.taskKey,!!t.actionError])).toEqual([["a#1",true],["b#1",true],["else#1",false]]);
  expect(c.taskOf("DEMO-1")).toBeNull();
  expect(c.taskByScope(null,list.folder,"DEMO-1")).toBeNull();
  for(const t of snap.tasks.slice(0,2)){
    expect(c.taskOf(t.id)?.key).toBe(t.taskKey);
    const before=reads;
    await expect(act(hub,{type:"schedule",chat:`${t.id}/worker`,in:"1h"},c)).rejects.toThrow("Multiple task lists");
    expect(reads).toBe(before);
  }
  expect(await model.verifyTaskRead(rows[2])).toBe(true);
});
