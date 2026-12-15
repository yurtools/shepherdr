import {expect,test} from 'bun:test';
import { InFlightReads } from '../core/in-flight-read.js';
import {readFileSync} from 'node:fs';
import * as links from '../core/chat-links.js';
import * as find from '../core/chat-find.js';
import * as findMarkdown from '../core/chat-find-markdown.js';
import {literal,initialOf,clock,imagesLine,WORDS} from '../core/chat-view.js';
import * as mentions from '../core/mentions.js';
import { equal } from '../core/chat-preparation.js';
import { taskTimelineInputs } from '../mods/chat/task-timeline.js';
import {element,built} from './fake-gpui';
import {model} from '../test/fixtures/chat-presentation';
import {nativeLiveBridge} from '../test/fixtures/native-live-bridge';

// Exercise the actual window methods without Chat.init(), live APIs or a window.
const source=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
function method(name:string){
 let start=source.indexOf(`  ${name}(`);
 if(start<0)start=source.indexOf(`  async ${name}(`);
 return start<0?'':source.slice(start,source.indexOf('\n  }',start)+4);
}
const theme={accent:'#0088ff',raised:'#222222',foreground:'#eeeeee',dim:'#888888',muted:'#aaaaaa',hover:'#333333'};
const md=(id='one',text='[doc](/repo/a.md)',kind='agent'):any=>({id,text,kind});
function host(native: Record<string, any> = {}){
 const stats={chars:0,scans:0,collects:0,notifies:0,reads:0,reconciled:0,cleanup:0};
 const div=()=>element('div');
 let reload:any=[];const execs:any[]=[];
 const dependencies:any={machines:()=>[],spaceTaskReads:new InFlightReads(),exec:async(...args:any[])=>{execs.push(args);return {stdout:JSON.stringify(reload)};},...links,...find,...findMarkdown,literal,initialOf,clock,imagesLine,WORDS,mentions,equal,taskTimelineInputs,div,h_flex:div,v_flex:div,svg:div,
  LINE_H:21,QUIET_PY:1,BgJobs:class {},LinkedMarkdown:class {},zoomOf:()=>v.zoom,
  taskRef:(x:any)=>x?.ref??String(x?.id),TextView:{markdown:(id:string,text:string)=>{const el=element('markdown');el.id(id).child(text);return el;},html:(id:string,text:string)=>{const el=element('html');el.id(id).child(text);return el;}},
  scanChatLink:(scan:any,limit:number)=>{stats.scans++;const n=links.scanChatLink(scan,limit);stats.chars+=n;return n;},
  inRender:(fn:Function)=>fn(),...native,
 };
 const helpers=source.slice(source.indexOf('const wrapLines ='),source.indexOf('const ICONS ='))+'\n'+source.match(/^const typed = .*$/m)![0];
 const methods=['loadTasks','loadSpaceTasks','assistant','historyTaskInputs','taskSig','key','projectFind', 'findData','findFor','findActive','findColors','mentionsIn','mentionableTasks','rowBare','clearHistory','reset','close','linkedMarkdownStamp','linkedMarkdownInputs','linkedMarkdownCurrent','retireLinkedMarkdown','drainLinkedMarkdown','disposeLinkedMarkdown','reconcileLinkedMarkdown','clearLinkedMarkdown','prepareLinkedMarkdown','scheduleLinkedMarkdown','stepLinkedMarkdown','linkedMarkdownView','presentationAbsent'].map(method).join('\n');
 const C=new Function(...Object.keys(dependencies),`${helpers};return class {${methods}}`)(...Object.values(dependencies));
 const v:any=new C();
 Object.assign(v,{measureGen:1,width:1200,zoom:1,columnWidth:1000,opened:new Set(),unfolded:new Set(),rowRevisions:new Map(),results:new Map(),views:{},query:'',route:'pane',end:0,pending:[],replied:[]});
 v.column=()=>v.columnWidth;v.pickKey=()=>v.route;v.areaKey=()=> 'area';v.findQuery=()=>v.query;
 let reconciling=false;
 for(const [name,counter] of [['reconcileLinkedMarkdown','reconciled'],['drainLinkedMarkdown','cleanup']]){const fn=v[name];if(fn)v[name]=(...a:any[])=>{reconciling=name==='reconcileLinkedMarkdown';try{const n=fn.apply(v,a);(stats as any)[counter]+=n;return n;}finally{reconciling=false;}};}
 v.clipped=(_bg:any,_h:any,el:any)=>el;v.sender=()=> 'Another agent';
 const bare=v.rowBare.bind(v);
 v.rowBare=(...args:any[])=>{if(v.collectMarkdown)stats.collects++;return bare(...args);};
 const jobs:any[]=[],views:any[]=[],steps:any[]=[];
 let duringCreate:(()=>void)|undefined;
 const cx:any={sleep:async()=>{},timer:{after:(_ms:number,fn:any)=>{const job={fn,cancelled:false,cancel(){this.cancelled=true;}};jobs.push(job);return job;}},
  notify(){stats.notifies++;},new:(_C:any,p:any)=>{const view=element('retained');let released=0;
   const entity=new Proxy(view,{get(target,key){if(key==='release')return ()=>{released++;};if(key==='released')return released;if(key==='props')return p;return target[key];}});
   views.push(entity);duringCreate?.();return entity;
  }};
 function one(){
  const job=jobs.shift();if(!job||job.cancelled)return;
  const before={...stats},released=views.reduce((n,p)=>n+p.released,0);
  const work=v.linkMarkdownWork;let visits=0;
  const pending=work?.pending,del=pending?.delete;
  if(pending)pending.delete=function(e:any){if(!reconciling)visits++;return del.call(this,e);};
  try{job.fn(cx);}finally{if(pending)pending.delete=del;}
  const step={reconciled:stats.reconciled-before.reconciled,cleanup:stats.cleanup-before.cleanup,chars:stats.chars-before.chars,collects:stats.collects-before.collects,visits,releases:views.reduce((n,p)=>n+p.released,0)-released};
  steps.push(step);expect(step.chars).toBeLessThanOrEqual(4096);expect(step.collects).toBeLessThanOrEqual(1);expect(step.visits+step.reconciled+step.cleanup).toBeLessThanOrEqual(32);expect(step.reconciled).toBeLessThanOrEqual(8);expect(step.cleanup).toBeLessThanOrEqual(8);
  built.length=0;
 }
 function drain(){let n=0;while(jobs.length){if(++n>10000)throw Error('planner did not settle');one();}}
 function prepare(rows:any[],keys=true){if(v.query)rows.forEach(r=>{r.find=v.findData(r,v.query);});if(keys)rows.forEach(r=>v.key(r));v.prepareLinkedMarkdown(rows,theme,cx,new Map(rows.map(r=>[r.id,r])));}
 const entry=(id='one')=>v.linkMarkdownWork.rows.get(id);
 const lookup=(row:any)=>{const p=entry(row.id)?.views?.values().next().value;return p?v.linkedMarkdownView(row,p.id,p.text,p.format):null;};
 return {execs,reload(value:any){reload=value;},v,stats,jobs,views,steps,cx,one,drain,prepare,entry,lookup,onCreate(fn:()=>void){duringCreate=fn;}};
}

test('one retained-Markdown preparation callback shares host inventories across its freshness checks',()=>{
 const counts:Record<string,number>={};const bridge=nativeLiveBridge(name=>{counts[name]=(counts[name]??0)+1;return [];});
 const h=host({inRender:bridge.inRender});
 h.v.pickKey=()=>{bridge.terminals();bridge.panes();return 'pane';};
 h.prepare(Array.from({length:20},(_,i)=>md('row-'+i)));
 counts.terminals=counts.panes=0;h.one();
 expect(counts.terminals).toBe(1);expect(counts.panes).toBe(1);
 bridge.terminals();bridge.panes();expect(counts.terminals).toBe(2);expect(counts.panes).toBe(2);
 h.drain();expect(h.views.length).toBe(20);
});

test('visible history catch-up retains linked children and drains cleanup before resuming reconciliation',()=>{
 const h=host(),fixed=md('fixed'),removed=md('removed'),next=md('next');
 h.prepare([fixed,removed]);h.drain();const kept=h.lookup(fixed),retired=h.lookup(removed);
 h.v.history={busy:true};h.v.conv={items:[]};h.prepare([fixed,next]);
 h.v.retireLinkedMarkdown(h.v.linkMarkdownWork,h.entry('removed'));
 const scans=h.stats.scans,collects=h.stats.collects,reconciled=h.stats.reconciled;
 h.drain();
 expect(h.stats.scans).toBe(scans);expect(h.stats.collects).toBe(collects);expect(h.stats.reconciled).toBe(reconciled);
 expect(retired.released).toBe(1);expect(kept.released).toBe(0);expect(h.lookup(fixed)).toBe(kept);
 h.v.history.busy=false;h.prepare([fixed,next]);h.drain();
 expect(h.lookup(fixed)).toBe(kept);expect(h.lookup(next)).toBeTruthy();expect(kept.released).toBe(0);
});

test('planning reads no row text and collects no Markdown on first, unchanged or edited render',()=>{
 const h=host();let text='[doc](/repo/a.md)';
 const row={id:'one',kind:'agent',get text(){h.stats.reads++;return text;}};
 h.v.key(row);h.stats.reads=0;h.prepare([row],false);
 expect(h.stats.reads).toBe(0);expect(h.stats.chars).toBe(0);expect(h.stats.collects).toBe(0);
 h.drain();const before={...h.stats};
 h.prepare([{...row}]);h.stats.reads=0;h.prepare([row],false);
 expect(h.stats.reads).toBe(0);expect(h.jobs.length).toBe(0);expect(h.stats.scans).toBe(before.scans);
 text='[doc](/repo/b.md)';h.v.key(row);h.stats.reads=0;h.prepare([row],false);
 expect(h.stats.reads).toBe(0);expect(h.stats.chars).toBe(before.chars);expect(h.stats.collects).toBe(before.collects);
 h.drain();expect(h.lookup(row).props.text).toBe(text);
});

test('fresh arrays and rebuilt Conversation objects reuse positive and negative revisions',()=>{
 const h=host(),rows=[md(),md('plain','plain words')];h.prepare(rows);h.drain();
 const before={...h.stats},view=h.lookup(rows[0]);
 for(let i=0;i<50;i++){h.v.conv={items:[]};h.prepare(rows.map(r=>({...r})));}
 expect(h.jobs.length).toBe(0);expect(h.stats).toEqual(before);expect(h.lookup(rows[0])).toBe(view);
});

test('real task status polls keep stable linked views mounted while task titles still refresh',async()=>{
 for(const loader of ['loadTasks','loadSpaceTasks']){
  const h=host(),row=md('one','[doc](/repo/a.md) [@TEST-1](task:TEST-1)');h.v.t={cwd:'/repo'};
  const payload=(title:string,status:string)=>loader==='loadTasks'?{folder:'/repo',tasks:[{ref:'TEST-1',title,status}]}:[{folder:'/repo',tasks:[{ref:'TEST-1',title,status}]}];
  h.reload(payload('Task title','working'));await h.v[loader]();h.prepare([row]);h.drain();
  const kept=h.lookup(row),before={...h.stats};expect(kept).not.toBeNull();
  h.reload(payload('Task title','ready'));await h.v[loader]();h.prepare([row]);
  expect(h.lookup(row)).toBe(kept);expect(h.jobs).toHaveLength(0);expect(h.stats).toEqual(before);
  h.reload(payload('Renamed task','ready'));await h.v[loader]();h.prepare([row]);expect(h.lookup(row)).toBeNull();h.drain();
  expect(h.lookup(row).props.text).toContain('Renamed task');expect(kept.released).toBe(1);
 }
});

test('same-length href edits and linked/plain transitions replace only the affected row',()=>{
 const h=host(),fixed=md('fixed');let row=md();h.prepare([row,fixed]);h.drain();const stable=h.lookup(fixed),old=h.lookup(row);
 row=md('one','[doc](/repo/b.md)');h.prepare([row,fixed]);expect(h.lookup(row)).toBeNull();h.drain();
 expect(h.lookup(row).props.text).toBe(row.text);expect(old.released).toBe(1);expect(h.lookup(fixed)).toBe(stable);
 row=md('one','plain words');h.prepare([row,fixed]);h.drain();expect(h.lookup(row)).toBeNull();
 row=md();h.prepare([row,fixed]);h.drain();expect(h.lookup(row)).not.toBeNull();
});

test('collapsed briefs and non-Markdown kinds skip scanning; expansion and who replan',()=>{
 const h=host(),brief={...md('one','[doc](/repo/a.md)','brief'),label:'Brief'};
 h.prepare([brief,md('code','[doc](/repo/a.md)','code')]);h.drain();expect(h.stats.chars).toBe(0);
 h.v.opened.add('one');h.prepare([brief]);h.drain();expect(h.lookup(brief)).not.toBeNull();
 const chars=h.stats.chars;h.prepare([{...brief,who:'Assistant'}]);h.drain();expect(h.stats.chars).toBe(chars);
 h.v.opened.delete('one');h.prepare([brief]);h.drain();expect(h.views.every(p=>p.released===1)).toBe(true);
 h.v.opened.add('one');h.prepare([brief]);h.drain();expect(h.stats.chars).toBe(chars);
});

test('layout, search, route and mention changes replan without rescanning unchanged text',()=>{
 const h=host(),row=md('one','[doc](/repo/a.md) #space');h.prepare([row]);h.drain();const chars=h.stats.chars;
 for(const mutate of [()=>h.v.measureGen++,()=>h.v.width--,()=>h.v.columnWidth--,()=>h.v.zoom=1.2,()=>h.v.query='doc',()=>h.v.route='other',()=>h.v.reach={spaces:[]},()=>h.v.tasks=[],()=>h.v.spaceTasks=[]]){
  mutate();h.prepare([{...row}]);expect(h.lookup(row)).toBeNull();h.drain();expect(h.lookup(row)).not.toBeNull();
 }
 expect(h.stats.chars).toBe(chars);expect(h.lookup(row).props.key).toBe('other');expect(h.lookup(row).props.text).toContain('<mark color="#0088ff55">doc</mark>');expect(h.lookup(row).props.format).toBe('html');
});

test('fold revisions, clipping and unfolding replan while preserving content classification',()=>{
 const h=host();let row={...md(),blk:'message'};h.prepare([row]);h.drain();const chars=h.stats.chars,old=h.lookup(row);
 // toggleFold bumps the native view revision, retaining the content revision.
 const previous=h.v.rowRevisions.get(row.id);h.v.rowRevisions.set(row.id,{...previous,revision:previous.revision+1});
 h.v.unfolded.add('message');row={...row,clip:42};h.prepare([row]);expect(h.lookup(row)).toBeNull();h.drain();
 expect(h.stats.chars).toBe(chars);expect(old.released).toBe(1);
});

test('one long row yields and cannot starve a small row; progress alone does not notify',()=>{
 const h=host(),rows=[md('long','['.repeat(100000)+'x'),md('small')];h.prepare(rows);h.one();
 expect(h.stats.chars).toBe(4096);expect(h.stats.notifies).toBe(0);expect(h.stats.collects).toBe(0);
 h.one();expect(h.lookup(rows[1])).not.toBeNull();h.drain();expect(h.entry('long').linked).toBe(false);
 const notified=h.stats.notifies;h.prepare([md('long','x'.repeat(12000)+'[doc](/repo/a.md)')]);h.one();expect(h.stats.notifies).toBe(notified);h.drain();
 expect(h.entry('long').linked).toBe(true);
});

test('stream revisions coalesce and leave stable rows and partial scans alone',()=>{
 const h=host(),fixed=md('fixed'),long=md('long','x'.repeat(20000));let row=md('stream','['.repeat(20000));
 for(let i=0;i<50;i++){
  row={...row,text:row.text+'x'};h.prepare([row,fixed,long]);expect(h.jobs.length).toBeLessThanOrEqual(1);h.one();
 }
 h.drain();expect(h.lookup(fixed)).not.toBeNull();expect(h.views.length).toBe(1);expect(h.entry('long').linked).toBe(false);
 expect(h.entry('stream').linked).toBe(false);expect(h.stats.collects).toBe(1);
});

test('changes before the next draw cannot collect or publish stale work',()=>{
 for(const mutate of [(h:any)=>h.v.query='doc',(h:any)=>h.v.width--,(h:any)=>h.v.zoom++, (h:any)=>h.v.route='other',
  (h:any)=>h.v.spaceTasks=[],(h:any)=>h.v.conv={items:[]},(h:any)=>h.v.pending.push(md('new')),
  (h:any)=>h.v.opened.add('one'),(h:any)=>h.v.unfolded.add('one'),(h:any)=>h.v.rowRevisions.set('one',{revision:99,contentRevision:99})]){
  const h=host(),row=md();h.prepare([row]);mutate(h);h.one();expect(h.stats.collects).toBe(0);expect(h.views.length).toBe(0);
  h.prepare([row]);h.drain();expect(h.lookup(row)).not.toBeNull();
 }
});

test('reset separates reused IDs and cancels scans, including reset before the first callback',()=>{
 const h=host(),row=md();h.prepare([row]);h.v.reset();h.drain();expect(h.views.length).toBe(0);
 h.prepare([row]);h.drain();const old=h.lookup(row);h.v.reset();h.drain();expect(old.released).toBe(1);
 h.prepare([row]);expect(h.lookup(row)).toBeNull();h.drain();expect(h.lookup(row)).not.toBe(old);
});

test('removed and superseded children detach immediately and release exactly once in bounded callbacks',()=>{
 const h=host(),rows=Array.from({length:100},(_,i)=>md(String(i)));h.prepare(rows);h.drain();
 h.prepare([]);expect(h.lookup(rows[0])).toBeNull();h.one();expect(h.views.filter(p=>p.released===1).length).toBeLessThanOrEqual(8);
 h.drain();expect(h.views.every(p=>p.released===1)).toBe(true);
 h.prepare(rows);h.drain();h.v.reset();h.drain();expect(h.views.every(p=>p.released===1)).toBe(true);
 h.v.clearLinkedMarkdown(true);h.drain();expect(h.views.every(p=>p.released===1)).toBe(true);
});

test('close cancels pending callbacks and releases every retained child once',async()=>{
 const h=host(),rows=[md(),md('two')];h.prepare(rows);h.one();
 h.v.box=h.v.findBox=h.v.scroll={release(){}};h.v.dict={cancel(){}};await h.v.close(h.cx);h.drain();
 expect(h.stats.collects).toBe(1);expect(h.views.every(p=>p.released===1)).toBe(true);
 h.prepare(rows);expect(h.jobs.length).toBe(0);
});

test('collection restores its state on error and rechecks context before and after child construction',()=>{
 const h=host(),row=md();h.prepare([row]);const bare=h.v.rowBare;
 h.v.rowBare=()=>{throw Error('collection failed');};expect(()=>h.one()).toThrow('collection failed');expect(h.v.collectMarkdown).toBeNull();
 for(const action of ['context','reset','close']){
  const h=host();h.prepare([row]);h.onCreate(()=>{if(action==='context')h.v.query='doc';else if(action==='reset')h.v.reset();else h.v.clearLinkedMarkdown(true);});
  h.one();h.drain();expect(h.lookup(row)).toBeNull();expect(h.views.every(p=>p.released===1)).toBe(true);
 }
 const disposed=host();disposed.prepare([row]);const beforeClose=disposed.stats.notifies,disposeBare=disposed.v.rowBare;
 disposed.v.rowBare=(...args:any[])=>{const result=disposeBare(...args);disposed.v.clearLinkedMarkdown(true);return result;};
 disposed.one();disposed.drain();expect(disposed.stats.notifies).toBe(beforeClose);expect(disposed.views.length).toBe(0);
 const c=host();c.prepare([row]);const collect=c.v.rowBare;c.v.rowBare=(...args:any[])=>{const result=collect(...args);c.v.query='doc';return result;};
 c.one();expect(c.views.length).toBe(0);expect(c.v.collectMarkdown).toBeNull();
 h.v.rowBare=bare;
});

test('a source update during collection pauses work until draw without losing unchanged pending rows',()=>{
 const h=host(),rows=[md(),md('two')];h.prepare(rows);const bare=h.v.rowBare;
 h.v.rowBare=(...args:any[])=>{const result=bare(...args);h.v.conv={items:[md('new-source')]};return result;};
 h.one();expect(h.views.length).toBe(0);expect(h.jobs.length).toBe(0);
 h.v.rowBare=bare;h.prepare(rows);h.drain();expect(h.lookup(rows[0])).not.toBeNull();expect(h.lookup(rows[1])).not.toBeNull();
});

test('child reuse requires the exact ID, transformed text, route, epoch and current token',()=>{
 const h=host(),row=md();h.prepare([row]);h.drain();const p=h.entry().views.values().next().value;
 expect(h.v.linkedMarkdownView(row,p.id,p.text)).toBe(p.view);
 for(const [id,text] of [['wrong',p.text],[p.id,'different']])expect(h.v.linkedMarkdownView(row,id,text)).toBeNull();
 for(const field of ['epoch','token']){const value=p[field];p[field]++;expect(h.lookup(row)).toBeNull();p[field]=value;}
 h.v.route='other';expect(h.lookup(row)).toBeNull();h.v.route='pane';h.entry().ready=false;expect(h.lookup(row)).toBeNull();
});

test('pending fallback preserves text and uses the same native Markdown ID',()=>{
 const h=host(),row=md();h.prepare([row]);const id=`v1-0-chat-md-${row.id}`;
 built.length=0;h.v.rowBare(row,theme,'v1-0-');
 const fallback=built.find(el=>el.kind==='markdown');expect(fallback.kids).toContain(row.text);expect(fallback.calls).toContainEqual(['id',[id]]);
 h.drain();built.length=0;h.v.rowBare(row,theme,'v1-0-');expect(built.some(el=>el.kind==='markdown')).toBe(false);
 expect(built.some(el=>el.kids.includes(h.lookup(row)))).toBe(true);
});

test('render hands off large histories without reconciling or sweeping retained rows',()=>{
 const h=host(),rows=Array.from({length:4000},(_,i)=>md(String(i),'',i%2?'gap':'brief'));
 h.prepare(rows);h.drain();
 let visits=0;
 const retained=h.v.linkMarkdownWork.rows;
 const get=retained.get.bind(retained),iter=retained[Symbol.iterator].bind(retained);
 retained.get=(id:string)=>{visits++;return get(id);};
 retained[Symbol.iterator]=function*(){for(const pair of iter()){visits++;yield pair;}};
 for(let i=0;i<20;i++)h.prepare(rows.map(r=>({...r})));
 expect(visits).toBe(0);
 h.prepare([]);expect(visits).toBe(0);h.drain();expect(retained.size).toBe(0);
});

test('unchanged actual periodic reload preserves inputs, signature and pending progress',async()=>{
 const h=host();h.v.feature='feature';
 const payload=[{folder:'/repo',tasks:[{ref:'TASK-1',title:'A task',feature:'feature',status:'working'}]}];
 h.reload(payload);await h.v.loadSpaceTasks();
 const input=h.v.spaceTasks,signature=h.v.taskSig();
 const rows=[md('long','x'.repeat(20000)),md('linked')];h.prepare(rows);h.one();
 const scan=h.entry('long').scan;
 for(let i=0;i<5;i++){
  await h.v.loadSpaceTasks();expect(h.v.taskSig()).toBe(signature);expect(h.v.spaceTasks).toBe(input);
  h.prepare(rows.map(r=>({...r})));h.one();
 }
 h.drain();expect(h.entry('long').linked).toBe(false);expect(h.lookup(rows[1])).not.toBeNull();
 expect(h.stats.chars).toBe(rows[0].text.length+rows[1].text.length);
 expect(scan.at).toBe(rows[0].text.length);
 const before={...h.stats};
 for(let i=0;i<5;i++){await h.v.loadSpaceTasks();h.prepare(rows.map(r=>({...r})));}
 expect(h.jobs.length).toBe(0);expect(h.stats).toEqual(before);
 h.reload([{...payload[0],tasks:[{...payload[0].tasks[0],title:'New title'}]}]);await h.v.loadSpaceTasks();
 expect(h.v.spaceTasks).not.toBe(input);h.prepare(rows);h.drain();
 expect(h.stats.chars).toBe(before.chars);
});

test('retiring empty rows does not replace their empty view map',()=>{
 const h=host();h.prepare([md('empty','','gap')]);h.drain();
 const entry=h.entry('empty'),views=entry.views;
 for(let i=0;i<50;i++)h.v.retireLinkedMarkdown(h.v.linkMarkdownWork,entry);
 expect(entry.views).toBe(views);
});

test('streaming while reconciliation and sweeping are unfinished cannot starve stable rows or releases',()=>{
 const h=host(),old=Array.from({length:100},(_,i)=>md(`old-${i}`));h.prepare(old);h.drain();
 const released=h.views.slice(),stable=md('stable'),long=md('long','x'.repeat(100000));
 const quiet=Array.from({length:700},(_,i)=>md(`quiet-${i}`,'','gap'));
 let stream=md('stream','['.repeat(10000));
 let stableDuringCursor=false,releasedDuringCursor=false;
 for(let i=0;i<500;i++){
  stream={...stream,text:stream.text+'x'};
  h.prepare([stable,long,stream,...quiet].map(r=>({...r})));h.one();
  stableDuringCursor ||= !!h.v.linkMarkdownWork.cursor&&!!h.lookup(stable);
  releasedDuringCursor ||= !!h.v.linkMarkdownWork.cursor&&released.every(p=>p.released===1);
 }
 expect(stableDuringCursor).toBe(true);expect(releasedDuringCursor).toBe(true);
 expect(h.entry('long').linked).toBe(false);h.drain();
 expect(h.lookup(stable)).not.toBeNull();expect(released.every(p=>p.released===1)).toBe(true);
});

test('mass child retirement and reset detach without a scan and close yields between bounded drains',async()=>{
 const h=host(),row=md();h.prepare([row]);h.drain();
 const entry=h.entry(),views=entry.views;
 for(let i=0;i<1000;i++)views.set(`extra-${i}`,{view:h.cx.new(null,{})});
 let walked=0;
 const values=views.values.bind(views),entries=views.entries.bind(views);
 views.values=function*(){for(const p of values()){walked++;yield p;}};
 views.entries=function*(){for(const p of entries()){walked++;yield p;}};
 h.prepare([]);expect(walked).toBe(0);expect(h.lookup(row)).toBeNull();
 const beforeReset=walked;h.v.reset();expect(walked).toBe(beforeReset);
 let lastReleased=0,yields=0;
 h.cx.sleep=async()=>{const n=h.views.filter(p=>p.released).length;expect(n-lastReleased).toBeLessThanOrEqual(32);lastReleased=n;yields++;};
 h.v.box=h.v.findBox=h.v.scroll={release(){}};h.v.dict={cancel(){}};
 await h.v.close(h.cx);h.drain();
 expect(yields).toBeGreaterThan(1);expect(h.views.every(p=>p.released===1)).toBe(true);
});

test('resumable detector preserves hasChatLink semantics across every boundary',()=>{
 function check(text:string,limit:number){const scan=links.chatLinkScan(text);while(scan.result===null){const at=scan.at,n=links.scanChatLink(scan,limit);expect(n).toBeLessThanOrEqual(limit);expect(scan.at-at).toBe(n);}expect(scan.result).toBe(links.hasChatLink(text));}
 const alphabet='[]()\na';function walk(text:string,depth:number){check(text,2);if(depth)for(const c of alphabet)walk(text+c,depth-1);}walk('',6);
 for(const text of ['http://x','https://x','hhttp://x','htthttp://','HTTPS://x','[a](b)','[]()','[a]()','[a]())','[a\nb](c)','[x](\n)','[[]((x)','😀[x](y)'])for(let size=1;size<9;size++)check(text,size);
 let seed=183206;const chars='[]()http:/sabcXYZ\n\r \\😀';
 for(let n=0;n<12000;n++){let text='';seed=(Math.imul(seed,1664525)+1013904223)>>>0;const length=seed%257;for(let i=0;i<length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;text+=chars[seed%chars.length];}check(text,1+n%31);}
});

test('close starts the local hook handoff before waiting for SDK cleanup yields',async()=>{
 const h=host();h.prepare(Array.from({length:200},(_,i)=>md(String(i))));h.drain();
 h.v.box=h.v.findBox=h.v.scroll={release(){}};h.v.dict={cancel(){}};h.v.addr='terminal';h.v.askDir='/inert-asks';
 let resume:any;h.cx.sleep=()=>new Promise(resolve=>{resume=resolve;});
 const closing=h.v.close(h.cx);
 expect(h.execs).toContainEqual(['sh',expect.arrayContaining(['/inert-asks','terminal'])]);
 h.cx.sleep=async()=>{};resume();await closing;
 expect(h.views.every(p=>p.released===1)).toBe(true);
});

test('same-size replacement by a previously removed ID still reconciles membership',()=>{
 const h=host(),a=md('a'),b=md('b'),c=md('c');h.prepare([a,c]);h.drain();
 h.prepare([a,b]);h.drain();expect(h.lookup(b)).not.toBeNull();
 h.prepare([b,c]);expect(h.lookup(a)).toBeNull();h.drain();
 expect(h.lookup(c)).not.toBeNull();expect(h.v.linkMarkdownWork.rows.has('a')).toBe(false);
});

 test('bookkeeping-only tail offsets do not pause an in-flight linked-Markdown collection',()=>{
  const h=host(),row=md();h.prepare([row]);const bare=h.v.rowBare;
  h.v.rowBare=(...args:any[])=>{const result=bare(...args);h.v.end++;return result;};
  h.drain();expect(h.lookup(row)).not.toBeNull();const view=h.lookup(row),stats={...h.stats};
  h.v.end++;h.prepare([row],false);h.drain();expect(h.lookup(row)).toBe(view);expect(h.stats).toEqual(stats);
 });


test('proven absent Chat defers linked Markdown preparation; cleanup and latest reveal remain bounded',()=>{
 const env=model(),h=host(env.native);h.v.presentationMount=env.mount();
 const fixed=md('fixed'),first=md('edited','[first](/repo/first.md)');
 h.prepare([fixed,first]);h.drain();const retained=h.lookup(fixed),old=h.lookup(first);
 const intermediate=[fixed,md('edited','[intermediate](/repo/intermediate.md)'),...Array.from({length:120},(_,i)=>md(`m${i}`,`[file](/repo/intermediate-${i}.md)`))];
 h.v.conv={items:intermediate};h.prepare(intermediate);h.one();
 const start={...h.stats};env.hide('off-tab');
 // Even without another source change, the queued scanner must not finish
 // obsolete presentation offscreen. On the old controller it builds all of
 // these linked children while the root is absent.
 h.drain();
 console.log('linked offscreen work',JSON.stringify({scans:h.stats.scans-start.scans,collects:h.stats.collects-start.collects,
   reconciled:h.stats.reconciled-start.reconciled,notifies:h.stats.notifies-start.notifies}));
 expect(h.stats.scans).toBe(start.scans);expect(h.stats.collects).toBe(start.collects);expect(h.stats.reconciled).toBe(start.reconciled);
 expect(h.jobs).toHaveLength(0);expect(h.stats.notifies-start.notifies).toBe(1);
 // A genuine newer source while absent still supersedes the old children.
 const latest=[fixed,md('edited','[latest](/repo/latest.md)'),...intermediate.slice(2).map((x:any)=>({...x,text:'[latest file](/repo/latest.md)'}))];
 h.v.conv={items:latest};expect(h.lookup(intermediate[1])).toBeNull();
 const paused={...h.stats};env.reveal();h.v.history={busy:true};h.prepare(intermediate);h.drain();expect(h.stats).toEqual(paused);
 h.v.history.busy=false;h.prepare(latest);h.drain();
 expect(h.lookup(fixed)).toBe(retained);expect(h.lookup(latest[1]).props.text).toBe(latest[1].text);
 expect(old.released).toBe(1);expect(h.lookup(latest.at(-1)).props.text).toBe(latest.at(-1).text);
 console.log('linked hidden replay',JSON.stringify({hiddenScans:paused.scans-start.scans,hiddenCollects:paused.collects-start.collects,
   hiddenReconciled:paused.reconciled-start.reconciled,hiddenNotifies:paused.notifies-start.notifies,latestRows:latest.length,
   catchUpCollects:h.stats.collects-paused.collects,retainedLink:retained===h.lookup(fixed),oldReleased:old.released}));
 // Retiring a scope while hidden still releases every old retained child.
 env.hide('off-space');h.v.clearLinkedMarkdown(false,h.cx);const collects=h.stats.collects;h.drain();
 expect(h.stats.collects).toBe(collects);expect(h.views.every(v=>v.released===1)).toBe(true);
});
