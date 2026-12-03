import { expect, test } from 'bun:test';
import { ChatReader, KEEP } from './chat-reader.js';
import { FIND_LIMITS } from './chat-find.js';
import { LOG } from './chat-log.js';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const record=text=>JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text}]}})+'\n';
const run=args=>{const r=Bun.spawnSync(['sh','-c',LOG,...args]);return{code:r.exitCode,stdout:r.stdout.toString()};};
test('explicit earlier page remains retained when the next streamed record arrives',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'shep-earlier-')),path=join(dir,'fixture.jsonl');
  try{
    writeFileSync(path,record('Earlier retained needle')+Array.from({length:KEEP},(_,i)=>record('Message '+i+' '+'.'.repeat(400))).join(''));
    const reader=new ChatReader({sh:async(_script,args)=>run(args)},'synthetic').fixed(path,'codex');
    expect(await reader.pull(true)).toBe(true);expect(reader.start).toBeGreaterThan(0);
    const historyKey=reader.historyKey;
    expect(await reader.earlier(true)).toBe(true);expect(reader.records).toHaveLength(KEEP+1);expect(reader.start).toBe(0);
    appendFileSync(path,record('New streamed needle'));
    expect(await reader.pull(true)).toBe(true);expect(reader.records).toHaveLength(KEEP+2);expect(reader.start).toBe(0);
    expect(reader.conv.items.some(i=>i.text==='Earlier retained needle')).toBe(true);expect(reader.historyKey).toBe(historyKey);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('earlier reads have a hard record cap and cannot publish into a replacement session',async()=>{
  let resolve,called=0;
  const reader=new ChatReader({sh:async()=>{called++;return await new Promise(r=>{resolve=r;});}},'synthetic').fixed('/synthetic','codex');
  reader.start=100;reader.end=200;reader.byteReceipt={start:100,end:200};reader.records=Array.from({length:FIND_LIMITS.pageRecords},(_,off)=>({off}));
  expect(await reader.earlier()).toBe(false);expect(called).toBe(0);
  reader.records=[];const before=reader.historyKey,pending=reader.earlier();
  await Promise.resolve();reader.fixed('/replacement','claude');reader.start=100;reader.end=200;
  resolve({code:0,stdout:'missing\n'});
  expect(await pending).toBe(false);expect(reader.records).toEqual([]);expect(reader.historyKey).not.toBe(before);
});
