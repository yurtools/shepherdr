import { expect, test } from 'bun:test';
import { taskSnapshot } from './task-snapshot.js';
const valid = JSON.stringify({version:1,store:['/fictional','1','2'],complete:true,files:[]});
const result = (stdout:string) => ({code:0,stdout,stderr:'PRIVATE stderr'});

test('invalid JSON reports only finite original-catch metadata, not request or error bodies',()=>{
 const bad = '{"PRIVATE_REQUEST":"PRIVATE_TOKEN"'; const seen:any[]=[];
 expect(taskSnapshot(result(bad),null,v=>seen.push(v))).toEqual({ok:false,error:'Task list output is malformed or incomplete.',store:null});
 expect(seen).toEqual([{code:0,stdoutType:'string',stdoutChars:bad.length,startsObject:true,endsObject:false,startsArray:false,endsArray:false,errorName:'SyntaxError',parseCategory:'syntax'}]);
 expect(JSON.stringify(seen)).not.toContain('PRIVATE');
});

test('original native interruption stays rejected and is distinguished without reparsing',()=>{
 const parse=JSON.parse, seen:any[]=[];let parses=0;
 JSON.parse=()=>{parses++;const e=new Error('interrupted PRIVATE_CONTEXT');e.name='InternalError';throw e;};
 let rejected:any;
 try{rejected=taskSnapshot(result(valid),null,v=>seen.push(v));}finally{JSON.parse=parse;}
 expect(rejected.ok).toBe(false);expect(parses).toBe(1);
 expect(seen[0]).toMatchObject({errorName:'InternalError',parseCategory:'interrupted',startsObject:true,endsObject:true});
 expect(JSON.stringify(seen)).not.toContain('PRIVATE');
});

test('callback failure cannot replace parse rejection or grant cached authority',()=>{
 const cached:any=taskSnapshot(result(valid));expect(cached.ok).toBe(true);
 expect(()=>taskSnapshot(result('{PRIVATE'),cached,()=>{throw Error('PRIVATE callback failure');})).not.toThrow();
 const rejected=taskSnapshot(result('{PRIVATE'),cached,()=>{throw Error('PRIVATE callback failure');});
 expect(rejected).toEqual({ok:false,error:'Task list output is malformed or incomplete.',store:null});
});

test('healthy, exact cached, nonzero and schema-invalid responses do not invoke diagnostic callback',()=>{
 let calls=0;const callback=()=>calls++;
 const first:any=taskSnapshot(result(valid),null,callback);
 expect(taskSnapshot(result(valid),first,callback)).toBe(first);
 expect(taskSnapshot({...result(valid),code:1},first,callback).ok).toBe(false);
 expect(taskSnapshot(result('{}'),first,callback).ok).toBe(false);
 expect(calls).toBe(0);
});

test('arbitrary thrown names are normalized and long whitespace never scans or copies a full body',()=>{
 const parse=JSON.parse, seen:any[]=[];const body=' '.repeat(1000000)+'PRIVATE';
 JSON.parse=()=>{const e=new Error('PRIVATE_MESSAGE');e.name='PRIVATE_NAME';throw e;};
 try{taskSnapshot(result(body),null,v=>seen.push(v));}finally{JSON.parse=parse;}
 expect(seen[0]).toMatchObject({stdoutChars:body.length,errorName:'other',parseCategory:'other',startsObject:false,endsObject:false});
 expect(JSON.stringify(seen)).not.toContain('PRIVATE');
});
