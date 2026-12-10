// Read-only lifecycle and stage timings against an archived main or this tree.
// Every request/status/answer/end is a synthetic file in a disposable root.
// No provider, core, command, policy or permission delivery is called.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const root=process.argv[2], home=mkdtempSync(join(tmpdir(),'shep-ask-replay-'));
assert(root,'usage: bun test/fixtures/ask-inventory-replay.ts <source root> [--assert-resilient]');
process.env.SHEPHERDR_TEST='1';
process.env.SHEPHERDR_DATA=join(home,'service');
process.env.HERDR_APP_HOME=home;
mkdirSync(process.env.SHEPHERDR_DATA,{recursive:true});
const dir=join(home,'data/chat-asks');
for(const d of ['req','ans','end'])mkdirSync(join(dir,d),{recursive:true});
const load=(path:string)=>import(pathToFileURL(join(root,path)).href);
const {Asks}=await load('service/asks.ts');
const {requestHash}=await load('core/asks.js');
const {followSwitch,logLines}=await load('service/usage.ts');
followSwitch(()=>true);
const req={tool_name:'Read',tool_input:{file_path:'sample.txt'},session_id:'fixture'};
const id='fixture.1700000000.12', path=join(dir,'req',id+'.json'), status=join(dir,'req',id+'.status');
const put=()=>{writeFileSync(path,JSON.stringify(req));utimesSync(path,1700000000,1700000000);};
put();writeFileSync(status,JSON.stringify({version:1,request_hash:requestHash(req),state:'person'}));
const asks=new Asks(), results:any[]=[];
const snap=async(label:string,a=asks)=>{
 const t=performance.now();await a.read();
 const result={stage:label,open:a.of('fixture').map((x:any)=>({id:x.id,stale:x.stale??false,status:x.approval?.state})),
   ends:a.endsOf('fixture').map((x:any)=>({how:x.how,at:x.at,endedAt:x.endedAt})),usage:logLines().length,readMs:+(performance.now()-t).toFixed(2)};
 results.push(result);console.log(JSON.stringify(result));
};
try {
 await snap('present');
 renameSync(join(dir,'req'),join(dir,'away'));await snap('unavailable');
 renameSync(join(dir,'away'),join(dir,'req'));await snap('same recovery');
 writeFileSync(path,'{');await snap('corrupt');put();await snap('same recovery again');
 mkdirSync(join(dir,'req','partial.1700000000.7.json'));await snap('partial');
 rmSync(join(dir,'req','partial.1700000000.7.json'),{recursive:true});await snap('same recovery after partial');
 rmSync(path);await snap('verified empty');
 const restarted=new Asks();await snap('restart before delayed receipt',restarted);
 writeFileSync(join(dir,'end',id),'Answered in the terminal\n');await snap('late receipt',restarted);
 const twice=new Asks();await snap('restart after delayed receipt',twice);
 // Watcher latency: an answer publication (fake receipt file only) does
 // not touch req/. Measure to closure notification, including polling fallback.
 const timingID='timing.1700000000.13';
 const timingPath=join(dir,'req',timingID+'.json');
 writeFileSync(timingPath,JSON.stringify(req));
 writeFileSync(join(dir,'req',timingID+'.status'),JSON.stringify({version:1,request_hash:requestHash(req),state:'person'}));
 const timing=new Asks();await timing.start();
 assert.equal(timing.of('timing').length,1);
 const begin=performance.now();
 const closed=new Promise<number>((resolve,reject)=>{
  const timeout=setTimeout(()=>reject(Error('fixture did not observe closure')),5500);
  timing.on(()=>{if(!timing.of('timing').length){clearTimeout(timeout);resolve(performance.now()-begin);}});
 });
 writeFileSync(join(dir,'ans',timingID+'.json'),'{}');
 const closeMs=+(await closed).toFixed(2);
 console.log(JSON.stringify({stage:'answer-file-to-observed-close',ms:closeMs,source:'inert filesystem watch/fallback'}));
 // Observe initial status publication independently from policy execution.
 const autoId='auto.1700000000.14',autoPath=join(dir,'req',autoId+'.json');
 const stage=async(label:string,terminal:string,write:()=>void,accept:(a:any)=>boolean)=>{
   const begin=performance.now();let observed:any;
   const result=new Promise<any>((resolve,reject)=>{
     const timer=setTimeout(()=>{off();reject(Error('No observation: '+label));},5500);
     const off=timing.on(()=>{
       const a=timing.of(terminal)[0];
       if(!accept(a))return;
       clearTimeout(timer);off();observed=a;
       resolve({stage:label,ms:+(performance.now()-begin).toFixed(2),status:a?.approval?.state??'closed',attention:a?.approval?.attention??false});
     });
   });
   write();const value=await result;console.log(JSON.stringify(value));return value;
 };
 const first=await stage('new-request-first-status','auto',()=>writeFileSync(autoPath,JSON.stringify(req)),a=>!!a);
 const checked=await stage('verified-checking','auto',()=>writeFileSync(join(dir,'req',autoId+'.status'),JSON.stringify({version:1,request_hash:requestHash(req),state:'checking',expires:Date.now()/1000+15})),a=>a?.approval?.text==='Checking saved rules…');
 // A synthetic automatic receipt is written after verified checking.
 const autoClosed=await stage('checking-to-auto-close','auto',()=>{writeFileSync(join(dir,'end',autoId),'Recorded by fixture rule\n');writeFileSync(join(dir,'ans',autoId+'.json'),'{}');},a=>!a);
 const manualId='manual.1700000000.15',manualPath=join(dir,'req',manualId+'.json');
 await stage('manual-initial-checking','manual',()=>{writeFileSync(manualPath,JSON.stringify(req));writeFileSync(join(dir,'req',manualId+'.status'),JSON.stringify({version:1,request_hash:requestHash(req),state:'checking',expires:Date.now()/1000+15}));},a=>a?.approval?.state==='checking');
 const manual=await stage('manual-status-to-attention','manual',()=>writeFileSync(join(dir,'req',manualId+'.status'),JSON.stringify({version:1,request_hash:requestHash(req),state:'person'})),a=>a?.approval?.attention===true);
 const unknownId='unknown.1700000000.16';
 const unknown=await stage('missing-status-to-unknown-attention','unknown',()=>writeFileSync(join(dir,'req',unknownId+'.json'),JSON.stringify(req)),a=>a?.approval?.state==='unknown'&&a?.approval?.attention===true);
 timing.stop?.();
 if(process.argv.includes('--assert-resilient')){
  for(const name of ['unavailable','corrupt','partial']){
    const x=results.find(r=>r.stage===name);assert.equal(x.open.length,1);assert.equal(x.open[0].stale,true);assert.equal(x.ends.length,0);assert.equal(x.usage,0);
  }
  for(const x of results.filter(r=>r.stage.startsWith('same recovery'))){assert.equal(x.open.length,1);assert.equal(x.open[0].stale,false);assert.equal(x.ends.length,0);}
  const empty=results.find(r=>r.stage==='verified empty');assert.equal(empty.open.length,0);assert.equal(empty.ends.length,1);assert.equal(empty.usage,1);assert.equal(empty.ends[0].how,'No longer waiting');
  for(const x of results.slice(-2)){assert.equal(x.ends[0].how,'Answered in the terminal');assert.equal(x.ends[0].at,empty.ends[0].at);assert.equal(x.ends[0].endedAt,empty.ends[0].endedAt);assert.equal(x.usage,1);}
  assert(closeMs<1500,'answer watcher should not wait for the four-second fallback');
  assert.equal(first.status,'checking');assert.equal(first.attention,false);
  assert.equal(checked.attention,false);assert.equal(autoClosed.status,'closed');
  assert.equal(manual.status,'person');assert.equal(manual.attention,true);
  assert.equal(unknown.status,'unknown');assert(unknown.ms<1500);
  console.log('PASS: verified inventory, restart-safe exact late receipt and answer observation');
 }
} finally {
 rmSync(home,{recursive:true,force:true});
 // Accepted main's Asks.start has no stop/disposal; this script is its only process.
}
process.exit(0);
