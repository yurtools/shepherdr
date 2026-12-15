import {expect,mock,test} from 'bun:test';
import {fakeHerdr} from '../../service/fake-herdr';
const calls:any[]=[];
let results:any[]=[];
mock.module('herdr',()=>fakeHerdr({appHome:()=>'/fixture',exec:async(bin:string,args:string[])=>{calls.push([bin,args]);return results.shift()??{code:0,stdout:'{}'};}}));
const {scopedTaskCommand}=await import('../../mods/accept-card/task-command.js');
const {settle}=await import('../../core/pending.js');
const pending=(id:string)=>({code:75,stdout:JSON.stringify({local:true,pending:id,error:'Still running locally'})});
test('a local acceptance follows its receipt rather than replaying the mutation',async()=>{
 calls.length=0;results=[pending('a'.repeat(12)),pending('a'.repeat(12)),{code:0,stdout:'{"state":"done"}'}];
 const args=['accept','APP-3','--expect','review-token'];
 const out=await scopedTaskCommand({folder:'/repo',key:'project#3'},args);
 expect(JSON.parse(out.stdout)).toEqual({state:'done'});
 expect(calls[0]).toEqual(['/fixture/mods/tasks/bin/herdr-task',['_local-action',...args,'--task-key','project#3','--folder','/repo','--json']]);
 expect(calls.slice(1).map(c=>c[1])).toEqual([['_local-job','a'.repeat(12),'--json'],['_local-job','a'.repeat(12),'--json']]);
});
test('local merge detaches, reads remain direct, and missing scope never dispatches',async()=>{
 calls.length=0;results=[{code:0,stdout:'{}'},{code:0,stdout:'{}'}];
 await scopedTaskCommand({folder:'/repo',key:'project#3'},['merge','APP-3']);
 await scopedTaskCommand({folder:'/repo',key:'project#3'},['show','APP-3']);
 expect(calls[0][1][0]).toBe('_local-action');expect(calls[1][1][0]).toBe('show');
 await expect(scopedTaskCommand({folder:'/repo'},['accept','APP-3'])).rejects.toThrow('exact task');
 expect(calls).toHaveLength(2);
});
test('a pending linked action retains its existing machine route',async()=>{
 const seen:any[]=[];
 const r=await settle(async args=>{seen.push(args);return {code:0,stdout:'done'};},{code:75,stdout:JSON.stringify({machine:'peer',pending:'remote-job'})});
 expect(r.stdout).toBe('done');expect(seen).toEqual([['--on','peer','_job','remote-job','--json']]);
});
