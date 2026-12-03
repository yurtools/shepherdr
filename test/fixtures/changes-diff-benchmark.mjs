// Sequential, bounded synthetic preparation measurements. No live mod init,
// Git reads/writes, Herdr state or private input. Pass an archived accepted
// base's main.js; the original untab/diffRows/setLines bodies are extracted
// verbatim, not a rewritten baseline. Native checks use the real interpreter,
// but run only synchronous slices; Node uses actual timer continuations.
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DiffPreparation} from '../../core/changes-diff.js';

const [basePath, engine = 'native', count = '20'] = process.argv.slice(2);
if (!basePath || !['native','node'].includes(engine) || !(+count >= 1 && +count <= 20)) {
  throw Error('Usage: node changes-diff-benchmark.mjs BASE/main.js native|node [1..20]');
}
const base = readFileSync(basePath, 'utf8'), start = base.indexOf('const untab ='), end = base.indexOf('const same ='),
  setter = base.indexOf('  setLines(lines)'), setterEnd = base.indexOf('  diffScope', setter);
if ([start,end,setter,setterEnd].some(n=>n<0)) throw Error('Use the exact pre-change Changes main.js');
const legacy = base.slice(start,end) + '\nclass Legacy {\n' + base.slice(setter,setterEnd) +
  '}\nexport function prepare(lines){const view=new Legacy();view.setLines(lines);return {rows:view.rows,width:view.diffWidth};}\n';

// Payload sizes match the audit's ASCII rows (prefix + payload); the legal
// 4000-unit line cap includes the diff prefix, not only the payload.
const workloads = [
  ['plain-10x1000',10,1000,'plain',false],
  ['tab-150x1000',150,1000,'tab',true],
  ['tab-1500x80',1500,80,'tab',true],
  ['tab-1500x1000',1500,1000,'tab',true],
  ['plain-1500x3999',1500,3999,'plain',true],
  ['one-max-tab-line',1,3999,'all-tabs',false],
];
function makeLines(n,length,style,hunk) {
  const text = (style==='plain'?'x':style==='tab'?'abc\t':'\t').repeat(length).slice(0,length);
  const lines=Array.from({length:n},(_,i)=>(hunk && i%3===0?'-':hunk && i%3===1?' ':'+')+text);
  return hunk?['@@ -1,1500 +1,1500 @@',...lines]:lines;
}
function smallJob() {
  // Modest fixed-size competing work. Exactly 12 jobs per busy trial, no
  // spinning until wall-clock deadlines and no unbounded background load.
  let value=1;
  for(let i=0;i<2000;i++)value=Math.imul(value+1,17);
  return value;
}
function nativeTrial(lines, version, busy, prepare, DiffPreparation) {
  const slices=[], t=performance.now();let result, left=busy?12:0, servedBeforeComplete=0, checksum=0;
  if(version==='base'){
    const s=performance.now();result=prepare(lines);slices.push(performance.now()-s);
  } else {
    const p=new DiffPreparation(lines);
    for (;;) {
      const s=performance.now(),done=p.step();slices.push(performance.now()-s);
      if(done){result=p.result;break}
      // A deterministic scheduler proxy only. Herdr check doesn't wait for
      // asynchronous lifecycle/timers; these are interpreter slice timings.
      if(left){left--;checksum+=smallJob();servedBeforeComplete++}
    }
  }
  const complete=performance.now()-t;
  while(left>0){left--;checksum+=smallJob()}
  return {slices,complete,wall:performance.now()-t,servedBeforeComplete,checksum,rows:result.rows.length,width:result.width};
}
const quantile=(ns,p)=>ns.length?ns.slice().sort((a,b)=>a-b)[Math.ceil(ns.length*p)-1]:null;
const triple=ns=>[quantile(ns,.5),quantile(ns,.95),quantile(ns,1)].map(n=>n===null?null:+n.toFixed(3));
function summarize(samples, failures) {
  const slices=samples.flatMap(x=>x.slices);
  return {n:samples.length,failures,workMs:triple(samples.map(x=>x.slices.reduce((a,b)=>a+b,0))),
    sliceMs:triple(slices),slices:slices.length,wallMs:triple(samples.map(x=>x.complete)),
    busyJobsBeforeCompletion:triple(samples.map(x=>x.servedBeforeComplete)),
    ...(engine==='node'?{timerGapMs:triple(samples.flatMap(x=>x.timerGaps))}:{})};
}
async function nodeTrial(lines, version, busy, prepare) {
  let result,servedBeforeComplete=0,checksum=0,done=false;
  const slices=[],timerGaps=[];
  // The busy schedule represents 12 finite 1ms-spaced jobs on the same JS
  // loop, not an additional CPU burner. Both versions get identical jobs.
  let last=performance.now(), left=busy?12:0;
  const job=()=>new Promise(resolve=>setTimeout(()=>{
    timerGaps.push(performance.now()-last);last=performance.now();
    checksum+=smallJob();if(!done)servedBeforeComplete++;resolve();
  },1));
  const competition=(async()=>{while(left--)await job()})();
  const t=performance.now();
  if(version==='base'){
    const s=performance.now();result=prepare(lines);slices.push(performance.now()-s);
  }else{
    const p=new DiffPreparation(lines);
    for(;;){
      const s=performance.now(),finished=p.step();slices.push(performance.now()-s);
      if(finished){result=p.result;break}
      await new Promise(r=>setTimeout(r,0));
    }
  }
  done=true;const complete=performance.now()-t;
  await competition;
  return {slices,complete,wall:performance.now()-t,timerGaps,servedBeforeComplete,checksum,rows:result.rows.length,width:result.width};
}
const scratch=mkdtempSync(join(tmpdir(),'changes-diff-bench-'));
try {
  writeFileSync(join(scratch,'legacy.mjs'),legacy);
  writeFileSync(join(scratch,'legacy.js'),legacy);
  writeFileSync(join(scratch,'changes-diff.js'),readFileSync(new URL('../../core/changes-diff.js',import.meta.url)));
  const {prepare}=await import(pathToFileURL(join(scratch,'legacy.mjs')));
  for(const [name,n,length,style,hunk] of workloads){
    for(const version of ['base','changed'])for(const warm of [false,true])for(const busy of [false,true]){
      const samples=[],failures=[];
      // The unsliced 6 MB all-plain baseline is already interrupted by the
      // real host. Do not run that quadratic case unbounded in Node.
      if(engine==='node' && version==='base' && name==='plain-1500x3999'){
        console.log(JSON.stringify({engine,name,version,temperature:warm?'warm':'unprimed',load:busy?'busy':'idle',
          skipped:'uncapped quadratic baseline; see bounded native interruption'}));continue;
      }
      for(let i=0;i<+count;i++){
        if(engine==='native'){
          // Each sample in its own scratch check. Warm trials run the same
          // workload once before the timed operation. Failures are censored.
          const source=`import { View, div } from 'gpui-kit';
import {prepare} from './legacy.js';
import {DiffPreparation} from './changes-diff.js';
${makeLines.toString()}
${smallJob.toString()}
${nativeTrial.toString()}
export default class Fixture extends View {
 init(){
 const input=()=>makeLines(${n},${length},${JSON.stringify(style)},${hunk});
 ${warm?`nativeTrial(input(),${JSON.stringify(version)},false,prepare,DiffPreparation);`:''}
 const result=nativeTrial(input(),${JSON.stringify(version)},${busy},prepare,DiffPreparation);
 this.result=JSON.stringify(result);
 }
 render(){return div().child(this.result)}
}`;
          writeFileSync(join(scratch,'main.js'),source);
          const r=spawnSync('herdr-app',['check',scratch,'--print-spec'],{encoding:'utf8',timeout:15000,maxBuffer:1024*1024});
          if(r.status!==0){
            const output=(r.stdout||'')+'\n'+(r.stderr||'');
            if(!/interrupt|budget/i.test(output))throw Error(output||String(r.error));
            failures.push('interrupted');
            if(failures.length>=3 && !samples.length)break; // do not stress an already reproduced failure
            continue;
          }
          const line=r.stdout.split('\n').find(s=>s.trimStart().startsWith('text '));
          if(!line)throw Error('Missing synthetic result in check output');
          samples.push(JSON.parse(JSON.parse(line.trim().slice(5))));
        }else{
          if(warm)await nodeTrial(makeLines(n,length,style,hunk),version,false,prepare);
          samples.push(await nodeTrial(makeLines(n,length,style,hunk),version,busy,prepare));
        }
      }
      const expectedRows=n+Number(hunk),expectedWidth=Math.max(300,((style==='all-tabs'?length*4:length)+1)*7+50);
      if(!samples.every(s=>s.rows===expectedRows&&s.width===expectedWidth))throw Error('Fixture output mismatch '+name);
      console.log(JSON.stringify({engine,name,version,temperature:warm?'warm':engine==='native'?'cold':'unprimed',load:busy?'busy':'idle',
        ...summarize(samples,failures.length),failureReasons:failures,
        samples}));
    }
  }
}finally{rmSync(scratch,{recursive:true,force:true})}
