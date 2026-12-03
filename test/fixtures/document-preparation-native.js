// Inert QuickJS/GPUI description benchmark. Copy workspace-document to scratch,
// rename main.js to document.js and use this file as main.js. config.js exports
// {kind:'csv'|'syntax', size:40|390|8|64, phase:'work'|'cold'|'page'|'controls'}.
// Never call Document.init(), a reader, an editor, any event callback or live storage.
import { View, div } from 'gpui-kit';
import { InputState, v_flex } from 'gpui-base';
import * as documents from './core/documents.js';
import * as syntax from './core/syntax.js';
import Document from './document.js';
import { highlighted } from './highlight.js';
import config from './config.js';

const palette={background:'#18181b',foreground:'#f4f4f5',dim:'#a1a1aa',raised:'#27272a',selected:'#3f3f46',hover:'#52525b',border:'#3f3f46',blocked:'#fb7185',accent:'#f59e0b',ansi1:'#ef4444',ansi2:'#22c55e',ansi3:'#fbbf24',ansi4:'#60a5fa',ansi5:'#c084fc',ansi6:'#67e8f9'};
const prepared=typeof documents.stepPreview==='function';
const row=Array.from({length:16},(_,i)=>`"synthetic ${i}, cell"`).join(',')+'\n';
const code='const value = (x) => x + 42; // synthetic\n';
function consume(work) {
 const samples=[];let next;
 do{const start=performance.now();next=documents.stepPreview(work);samples.push(performance.now()-start);}while(!next.done);
 return {data:next.value,samples};
}
const sum=values=>values.reduce((a,b)=>a+b,0);
export default class Fixture extends View {
 init(){
  const {kind,size,phase}=config, csv=kind==='csv', unit=csv?row:code;
  const input=unit.repeat(Math.floor(size*1024/unit.length));
  const doc=this.doc={path:csv?'/fixture/input.csv':'/fixture/input.ts',on:null,kind:csv?'csv':'text',text:input,saved:input,generation:1,revision:1,preview:csv,highlight:!csv,delimiter:csv?',':null,page:0,col:0};
  if(csv)doc.rowInput=InputState.new({placeholder:'Row number'});
  const view=this.view=Object.create(Document.prototype);
  view.docs=new Map([[doc.path,doc]]);view.active=doc.path;
  const key={kind:csv?'table':'highlight',text:input,generation:1,revision:1,path:doc.path,on:null,option:csv?',':'typescript'};
  const m=this.m={kind,size,phase,units:input.length,prepared};
  const display=(data,index)=>{
   if(prepared){doc.bufferDisplay={key,row:0,col:0,data,revision:1};if(csv)doc.bufferIndex={key,data:index};}
   else if(csv){doc.bufferTable=data;doc.bufferText=input;}
   else{doc.highlightText=input;doc.highlightLang='typescript';doc.highlighted=data;doc.highlightRevision=1;doc.highlightColumns=80;}
  };
  if(phase==='cold')return; // no prepared data; actual cold/pending description
  if(phase==='controls' || phase==='page'){
   const data={delimiter:',',row:0,col:0,rows:[],total:input.length/row.length,cols:16,clipped:false,limited:false,error:null};
   // Same counts, header and controls; intentionally omit eager cell builders.
   if(phase==='controls'){display(data,{});return;}
   // Baseline page miss from a retained exact first page; unlike a repeat
   // render, changing the page makes the old code rescan every record.
   doc.bufferText=input;doc.bufferTable={...data,rows:Array.from({length:40},()=>Array.from({length:16},(_,i)=>`synthetic ${i}, cell`))};doc.page=40;
   const start=performance.now();const page=view.csvData(doc);m.pageMs=performance.now()-start;m.count=page.total;return;
  }
  if(csv){
   let index,data;
   if(prepared){
    const parsed=consume(documents.csvIndexSteps(input,','));index=parsed.data;
    const first=consume(documents.csvIndexPageSteps(index));data=first.data;
    m.slices=[...parsed.samples,...first.samples];m.workMs=sum(m.slices);
    // Revisit a page using the SAME immutable index (not a second parser).
    const revisit=consume(documents.csvIndexPageSteps(index,40));m.pageMs=sum(revisit.samples);m.pageSlices=revisit.samples;
   }else{const start=performance.now();data=documents.csvPage(input,',');m.workMs=performance.now()-start;}
   display(data,index);m.count=data.total;
   m.equal=[];for(let i=0;i<21;i++){const a=performance.now();if(view.csvData(doc)!==data)throw Error('Equal render replaced page');m.equal.push(performance.now()-a);}
  }else{
   let data;
   if(prepared){const work=consume(syntax.highlightSteps(input,'typescript'));data=work.data;m.slices=work.samples;m.workMs=sum(m.slices);}
   else{const start=performance.now();data=syntax.highlightedLines(input,'typescript');m.workMs=performance.now()-start;}
   display(data);m.count=data.lines.length;
  }
 }
 render(cx){
  const {kind,phase}=config;
  if(phase==='page')return div().child(JSON.stringify(this.m));
  const start=performance.now();
  const body=kind==='csv'?this.view.preview(this.doc,palette,cx):prepared?highlighted(this.view.bufferPresentation(this.doc),palette,'fixture'):highlighted(this.doc,'typescript',palette,'fixture');
  this.m.descriptionMs=performance.now()-start;
  return v_flex().child(body).child(div().child(JSON.stringify(this.m)));
 }
}
