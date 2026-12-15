// Execute the actual restart function with inert boundaries. Policy resolution
// is an awaited prerequisite; a retained Chat must revalidate before admission.
import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../lib/agent.js',import.meta.url),'utf8');
const start=source.indexOf('export async function restart('), end=source.indexOf('// Registry metadata is machine-local',start);
const fn=source.slice(start,end).replace('export async function restart','async function restart');
const create=new Function('approvalArgv','exec','hc','managedCodexResume','restartRole','chatLabel','terminalStamp','appHome',`${fn};return restart;`);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
test('policy awaiting cannot admit any restart after presentation invalidation',async()=>{
  for(const mode of ['task','managed','shell']){
    let active=true,resolve:any;const writes:any[]=[];
    const restart=create(()=>new Promise(r=>resolve=r),async(...a:any[])=>{writes.push(a);return {code:0,stdout:'new'};},()=>{},()=>mode==='managed',()=>{writes.push('managed');},(v:any)=>v,()=>({}),()=>'/fixture');
    const pending=restart({labels:mode==='task'?{'herdr.task':'TASK-1'}:{},cwd:'/repo'},{argv:['codex'],base:['codex']},'pane',{current:()=>active});
    await tick();active=false;resolve(['codex']);
    await expect(pending).rejects.toMatchObject({notStarted:true,definitive:true});expect(writes).toHaveLength(0);
  }
});
test('a stale admission does not begin policy resolution',async()=>{
  let reads=0;const restart=create(()=>{reads++;},()=>{},()=>{},()=>false,()=>{},(v:any)=>v,()=>({}),()=>'/fixture');
  await expect(restart({labels:{}},{argv:[]},'pane',{current:()=>false})).rejects.toMatchObject({notStarted:true});expect(reads).toBe(0);
});
test('an admitted task restart completes its existing label and park integration',async()=>{
  let active=true,finish:any;const writes:any[]=[];
  const restart=create(async(a:any)=>a,async(cmd:string,args:any[])=>{writes.push([cmd,args]);if(cmd==='herdr-task')return await new Promise(r=>finish=r);return {code:0,stdout:''};},async(a:any)=>{writes.push(['hc',a]);return {code:0};},()=>false,()=>{},(v:any)=>v,()=>({}),()=>'/fixture');
  const p=restart({address:'old',labels:{'herdr.task':'TASK-1'},cwd:'/repo'},{argv:['codex'],base:['codex']},'pane',{current:()=>active});
  await tick();active=false;finish({code:0,stdout:JSON.stringify({terminal:'new'})});
  expect(await p).toBe('new');expect(writes.map(w=>w[0])).toEqual(['herdr-task','hc','herdr-app']);
});
