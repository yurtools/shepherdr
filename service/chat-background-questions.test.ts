import {expect,test} from 'bun:test';
import {Chats} from './chats.ts';

test('a queued question observer joins an intervening forced Chat read',async()=>{
 const hub:any={on:()=>()=>{},terminals:new Map(),connectionEpoch:1};
 const chats:any=new Chats(hub),releases=new Map<string,()=>void>(),counts=new Map<string,number>();
 chats.read=async(addr:string)=>{counts.set(addr,(counts.get(addr)??0)+1);await new Promise<void>(resolve=>releases.set(addr,resolve));};
 const observer=()=>{};
 chats.watch('t1',observer,true);chats.watch('t2',observer,true);chats.watch('t3',observer,true);
 expect(counts.get('t3')).toBeUndefined();
 const forced=chats.refresh('t3');await Promise.resolve();await Promise.resolve();
 expect(counts.get('t3')).toBe(1);
 releases.get('t1')!();await Promise.resolve();await Promise.resolve();
 expect(counts.get('t3')).toBe(1);
 releases.get('t2')!();releases.get('t3')!();await forced;
 for(const a of ['t1','t2','t3'])chats.unwatch(a,observer);
});
