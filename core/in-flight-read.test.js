import { expect, test } from "bun:test";
import { InFlightReads } from "./in-flight-read.js";
const deferred = () => { let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve}; };
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
test('same-source consumers share only the currently running observation, never completed data',async()=>{
 const owner=new InFlightReads(),wait=deferred();let calls=0;
 const read=()=>{calls++;return wait.promise;};
 const a=owner.read('local-read-only',read),b=owner.read('local-read-only',read);await flush();expect(calls).toBe(1);
 wait.resolve({stdout:'[]'});expect(await a).toBe(await b);expect(owner.flights.size).toBe(0);
 await owner.read('local-read-only',()=>{calls++;return {stdout:'[]'};});expect(calls).toBe(2);
});
test('connection/query changes separate flights and a disposed consumer cannot publish',async()=>{
 const owner=new InFlightReads(),a=deferred(),b=deferred();let live=true;
 const old=owner.read('core-a',()=>a.promise,{current:()=>live});
 const next=owner.read('core-b',()=>b.promise);expect(owner.flights.size).toBe(2);
 live=false;a.resolve('old');b.resolve('current');expect(await old).toBeNull();expect(await next).toBe('current');
 const pending=deferred(),flight=owner.read('core-c',()=>pending.promise);owner.dispose();pending.resolve('late');expect(await flight).toBeNull();expect(owner.flights.size).toBe(0);
});
test('bounded scopes and failed observations release ownership and allow retry',async()=>{
 const owner=new InFlightReads(1),wait=deferred();let calls=0;
 const a=owner.read('a',()=>wait.promise),b=owner.read('b',()=>{calls++;return 'b';});expect(owner.flights.size).toBe(1);expect(await b).toBe('b');
 wait.resolve('a');expect(await a).toBe('a');await expect(owner.read('a',()=>{throw Error('offline');})).rejects.toThrow('offline');
 expect(owner.flights.size).toBe(0);expect(await owner.read('a',()=>{calls++;return 'recovered';})).toBe('recovered');expect(calls).toBe(2);
});
