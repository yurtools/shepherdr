// Exercise the actual browser reconciliation loop without mounting the app
// or reaching its transport. The only stubbed action is an observation.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { permissionJournal, permissionPending, permissionFeedback } from '../../../core/permission-presentation.js';

test('immediate feedback is neutral, and a delayed pre-receipt observation queues one fresh post-receipt read',async()=>{
 const source=readFileSync(new URL('./permission-progress.ts',import.meta.url),'utf8');
 const start=source.indexOf('const probing ='),end=source.indexOf('type PermissionAction',start);
 expect(start).toBeGreaterThanOrEqual(0);expect(end).toBeGreaterThan(start);
 const body=new Bun.Transpiler({loader:'ts'}).transformSync(source.slice(start,end));
 let data:any={},now=10;
 const journal=permissionJournal(()=>data,(value:any)=>{data=value;},()=>now);
 const key='fixture',q={id:'fixture.1700000000.12',requestHash:'a'.repeat(64)};
 let probes=0,unblock:()=>void=()=>{};
 const gate=new Promise<void>(resolve=>{unblock=resolve;});
 let second:()=>void=()=>{};
 const secondRead=new Promise<void>(resolve=>{second=resolve;});
 const act=async(action:any)=>{
   expect(action).toEqual({type:'permission-state',question:q.id,hash:q.requestHash});
   probes++;
   if(probes===1){await gate;return {state:'closed'};}
   second();return {state:'closed'};
 };
 const reconcile=new Function('journal','permissionPending','act',body+'\nreturn reconcile;')(journal,permissionPending,act);
 const attempt=journal.begin(key,'deny',{state:'person',attention:true});
 expect(attempt).not.toBeNull();
 expect(permissionFeedback(journal.get(key),'decision')).toBe('Sending Deny…');
 const first=reconcile(key,q);expect(probes).toBe(1);
 now++;
 journal.finish(attempt!,'delivered');
 expect(permissionFeedback(journal.get(key),'decision')).toContain('checking request');
 expect(journal.get(key).closed).toBeUndefined();
 // The receipt arrived while a pre-receipt read was in flight. Several
 // mounted copies may nudge it; only one fresh read is necessary.
 await reconcile(key,q,true);await reconcile(key,q,true);
 expect(probes).toBe(1);
 const begin=performance.now();unblock();
 await first;await secondRead;await Promise.resolve();
 expect(probes).toBe(2);
 expect(journal.get(key).closed).toBe(true);
 expect(permissionFeedback(journal.get(key),'decision')).toBe('Request no longer waiting.');
 expect(performance.now()-begin).toBeLessThan(1000);
});

test('a delayed receipt never closes from an unknown observation or replays delivery',async()=>{
 const source=readFileSync(new URL('./permission-progress.ts',import.meta.url),'utf8');
 const body=new Bun.Transpiler({loader:'ts'}).transformSync(source.slice(source.indexOf('const probing ='),source.indexOf('type PermissionAction')));
 let data:any={};
 const journal=permissionJournal(()=>data,(value:any)=>{data=value;});
 const key='unknown-fixture',q={id:'fixture.1700000000.13',requestHash:'b'.repeat(64)};
 const attempt=journal.begin(key,'allow',{state:'person'});journal.finish(attempt!,'delivered');
 const calls:string[]=[];
 const reconcile=new Function('journal','permissionPending','act',body+'\nreturn reconcile;')(journal,permissionPending,async(action:any)=>{calls.push(action.type);return {state:'unknown'};});
 await reconcile(key,q,true);
 expect(calls).toEqual(['permission-state']);
 expect(journal.get(key).closed).toBeUndefined();
 expect(permissionFeedback(journal.get(key),'decision')).toContain('checking request');
});
