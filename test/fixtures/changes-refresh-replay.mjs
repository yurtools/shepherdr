// SHEP-107 Changes controller schedule, unchanged event timestamps,
// 30/750ms read and 16/250ms coalesced frame. Actual mod methods;
// synthetic transport and frame proxy, no GPUI drawing or mutations.
// Use a clean git archive of the accepted base as the optional argument.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { RefreshLane } from '../../core/pane-refresh.js';
import { DiffPreparation, EMPTY_DIFF } from '../../core/changes-diff.js';
const root=process.argv[2] ?? fileURLToPath(new URL('../../',import.meta.url));
const source=fs.readFileSync(root+'/mods/workspace-changes/main.js','utf8').replace(/^import[^\n]+\n/gm,'').replace('export default class WorkspaceChanges','class WorkspaceChanges')+'\nreturn WorkspaceChanges;';
class Clock {
 constructor(delay=0){this.t=0;this.q=[];this.delay=delay;this.notifications=0;this.frames=0;this.pending=false;this.pendingWork=[];}
 after(ms, fn){let job={at:this.t+ms,fn};this.q.push(job);return{cancel:()=>{job.fn=null}}}
 notify(){this.notifications++;if(!this.pending){this.pending=true;this.after(this.delay||16,()=>{this.pending=false;this.frames++;this.onframe?.()})}}
 cx(){return {notify:()=>this.notify(),spawn:f=>{const p=Promise.resolve(f(this.cx()));this.pendingWork.push(p);return p},timer:{after:(ms,fn)=>this.after(ms,()=>fn(this.cx())),every:()=>{}},focus_handle:()=>({}),sleep:ms=>new Promise(r=>this.after(ms,r))}}
 read(ms,val){return new Promise((res,rej)=>this.after(ms,()=>val instanceof Error?rej(val):res(val)))}
 async run(to){let steps=0;for(;;){for(let i=0;i<25;i++)await Promise.resolve();this.q.sort((a,b)=>a.at-b.at);const j=this.q[0];if(!j||j.at>to)break;assert(++steps<10000);this.q.shift();this.t=j.at;j.fn?.()}this.t=to;for(let i=0;i<25;i++)await Promise.resolve()}
}
const results=[];
for(const lag of [false,true]){
 const g=new Clock(lag?250:16),gc=g.cx(),wait=lag?750:30;
 let lines=['+old'],failDiff=false,snapshots=0,diffs=0,value='draft',diffPrepares=0,listPrepares=0,visibleDiff=[];
 const stamp=p=>[p,'1','1'];
 const repo={root:'/synthetic',name:'Synthetic',branch:'main',count:1,files:[{path:'a.txt',status:'M',add:1,del:1,fresh:false}],
   identity:[stamp('/synthetic'),stamp('/synthetic/.git')],head:'a'.repeat(40),hasHead:true,receipt:'b'.repeat(64)};
 const deps={View:class{},RefreshLane,DiffPreparation,EMPTY_DIFF,spaces:()=>[{active:true,id:'s',folder:'/synthetic'}],shared:()=>({}),
   projectFolder:async()=>'/synthetic',localStorage:{getItem:()=>null,setItem(){}},Date:class extends Date{static now(){return 100000+g.t}},
   InputState:{new:()=>({set_value:x=>value=x,value:()=>value, on(){},release(){}})},Input:{},Scrollbar:{},v_virtual_list:()=>{}};
 const G=new Function(...Object.keys(deps),source)(...Object.values(deps));
 const gv=Object.assign(new G,{repos:[],roots:[],warnings:[],drafts:{},filter:'',collapsed:new Set(),request:0,previewRequest:0,
   input:{set_value:x=>value=x,value:()=>value,release(){}},backend:(ctx,what,file)=>{
     if(what==='snapshot'){snapshots++;return g.read(wait,{repos:[structuredClone(repo)],roots:[repo.root],warnings:[],discoveryWarnings:[],partial:false,folderIdentity:stamp('/synthetic')})}
     assert.equal(what,'diff');diffs++;return g.read(wait,failDiff?Error('synthetic diff failure'):{lines:[...lines],partial:false,root:file.root,path:file.path,identity:repo.identity,head:repo.head,receipt:'c'.repeat(64),folderIdentity:stamp('/synthetic')})
   }});
 // The accepted version has a setter; the chunked version publishes its
 // immutable presentation in the diff lane. Count actual changed rows.
 if(gv.setLines){gv.rows=[];const setLines=gv.setLines;gv.setLines=function(lines){diffPrepares++;return setLines.call(this,lines)}}
 let lastRows=gv.rows;
 if(gv.prepareList){const prep=gv.prepareList;gv.prepareList=function(){listPrepares++;return prep.call(this)}}
 else {const prep=gv.listRows;gv.listRows=function(){listPrepares++;return prep.call(this)}}
 g.onframe=()=>{if(!gv.setLines&&gv.rows!==lastRows){lastRows=gv.rows;diffPrepares++}gv.listRows();visibleDiff.push([g.t,gv.rows.map(x=>x.text).join(','),!!gv.loading,gv.context?.diff?.phase??null]);};
 g.after(0,()=>gv.refresh(gc,true));g.after(1800,()=>{gv.filter=repo.root;value='draft to retain';gv.pick(repo.root,'a.txt',gc)});
 g.after(3000,()=>gv.refresh(gc));g.after(4800,()=>{lines=['+new'];gv.refresh(gc)});
 g.after(6800,()=>{failDiff=true;gv.refresh(gc)});g.after(8500,()=>{failDiff=false;gv.refresh(gc)});
 await g.run(11000);
 assert(visibleDiff.some(x=>x[1]==='new'));
 const result={mode:lag?'delayed':'idle',snapshots,diffs,notifications:g.notifications,frames:g.frames,diffPrepares,listPrepares,
   newDiffLatencyMs:visibleDiff.find(x=>x[1]==='new')[0]-4800,
   diffReplacedByError:visibleDiff.some(x=>x[1].includes('synthetic diff failure')),
   retainedOnError:visibleDiff.some(x=>x[1]==='new'&&x[3]==='stale'),
   recovered:gv.context?.diff?.phase==='ready',draftRetained:value==='draft to retain',timeline:visibleDiff};
 results.push(result);console.log(JSON.stringify(result));
}
if(process.argv.includes('--assert-resilient')){
 for(const r of results){
  assert.equal(r.snapshots+r.diffs,10);assert(r.notifications<16&&r.frames<11);assert.equal(r.diffReplacedByError,false);
  assert(r.retainedOnError&&r.recovered&&r.draftRetained);assert.equal(r.newDiffLatencyMs,r.mode==='idle'?76:1750);
 }
}
