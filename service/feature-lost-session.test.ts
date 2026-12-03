import {test,expect} from 'bun:test';
import {AgentWatch} from './watch';

const native={'herdr.role':'feature','herdr.feature':'same-id','herdr.feature.start':'request'};
test('generic web lost-session watcher cannot start a Feature, even on its owner machine',async()=>{
 const calls:string[][]=[];
 const shell={address:'t1',state:'live',status:null,argv:['codex','resume','old'],pid:100,created_ms:10,labels:native};
 const watch:any=new AgentWatch({terminals:new Map()} as any,async(args)=>{calls.push(args);return {code:0,stdout:JSON.stringify(shell)}},
  {watched:()=>[],windowCards:()=>({}),windowLost:()=>({}),changed:()=>{}});
 expect(watch.lostCandidate(shell)).toBe(false);
 expect(watch.lostCandidate({...shell,labels:{'herdr.role':'feature'}})).toBe(false);
 expect(watch.lostCandidate({...shell,labels:{}})).toBe(true);
 // The snapshot may have looked ordinary, but the exact lookup is Feature.
 await watch.checkLost({addr:'t1'});
 expect(calls).toEqual([['get','t1','--json']]);
 expect(watch.notes.size).toBe(0);
});
