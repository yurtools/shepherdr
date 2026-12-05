import { expect, test } from 'bun:test';
import { observeCore } from './core-observation.js';
const unavailable={code:5,stdout:'',stderr:JSON.stringify({error:{kind:'unavailable'}})};
const good={code:0,stdout:'{"verified":true}',stderr:''};

test('one unavailable read can recover; persistent and obsolete observations stop',async()=>{
  for(const args of [['get','fixture','--json'],['machine','ls','--json'],['ls','--label','fixture=1','--json']]){
    const calls=[];let checks=0;
    const result=await observeCore(async a=>{calls.push([...a]);return calls.length===1?unavailable:good;},args,()=>{checks++;return true;});
    expect(result).toBe(good);expect(calls).toEqual([args,args]);expect(checks).toBe(1);
  }
  let calls=0;
  expect(await observeCore(async()=>{calls++;return unavailable;},['get','fixture','--json'],()=>true)).toBe(unavailable);
  expect(calls).toBe(2);calls=0;
  expect(await observeCore(async()=>{calls++;return unavailable;},['get','fixture','--json'],()=>false)).toBe(unavailable);
  expect(calls).toBe(1);
});

test('other refusals, malformed diagnostics and mutation requests never retry',async()=>{
  for(const result of [{...unavailable,code:3},{...unavailable,stderr:'malformed'},{...unavailable,stderr:'{"error":{"kind":"not_found"}}'},good]){
    let calls=0;
    expect(await observeCore(async()=>{calls++;return result;},['get','fixture','--json'],()=>true)).toBe(result);
    expect(calls).toBe(1);
  }
  for(const args of [['keep','fixture'],['label','fixture','key=value'],['run','codex'],['get','--help','--json'],['machine','login','fixture']]){
    let calls=0;
    await expect(observeCore(async()=>{calls++;return good;},args,()=>true)).rejects.toThrow('guarded metadata');
    expect(calls).toBe(0);
  }
});
