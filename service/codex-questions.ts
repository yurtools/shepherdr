// Codex's nonblocking questions, independent of which Chat happens to be open.
// This store is deliberately separate from permission hooks and numbered modal questions.
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { sessionOf } from '../core/agents.js';
import { kindOf } from '../core/chat-reader.js';
import { terminalStamp } from '../core/remote-session.js';
import { questionReply } from '../core/codex-questions.js';
import { projectedCodexRows, legacyQuestionCompatible, normalizeQuestionRequest, legacyQuestionAnswer, legacyAnswerText } from '../core/questions.js';
import { where, writable } from './paths.ts';
import type { Hub } from './hub.ts';
import type { Chats, Watcher } from './chats.ts';

export type CodexQuestion = {
  id: string; address: string; questionItemId: string;
  questionRevision:string;
  question: {text:string;header:string;choices:{label:string;description?:string}[]}; at:number;
  state:'open'|'sending'|'sent'|'answered'|'uncertain'|'dismissed'; error?:string;
  notify:boolean; owner?:string; task?:any;
  source:{session:string;account:string;createdMs:number;pid:number;foregroundPid:number};
};
type Entry = CodexQuestion & { stamp:string; path:string; updated:number; verifiedAt:number };
type Options = { file?:string; now?:()=>number; changed?:()=>void; binding?:(t:any)=>{task?:any;owner?:string}|null };
const digest = (x:unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const MAX_ROWS=500, MAX_AGE=7*24*3600_000;
const stamp = (t:any) => JSON.stringify(terminalStamp(t));
function questionRequest(row:CodexQuestion) {
  const rows=projectedCodexRows([row.question]);
  return legacyQuestionCompatible(rows,"codex")?normalizeQuestionRequest({owner:row.address,session:row.source.session,
    requestId:row.id,revision:row.questionRevision,mode:"background",rows}):null;
}

export class CodexQuestions {
  private entries=new Map<string,Entry>();
  private follows=new Map<string,Watcher>();
  private revision=0;
  private generation=randomUUID();
  private now:()=>number;
  private started:number;
  private file:string;
  private off?:()=>void;
  private stopped=false;
  private savedAt=0;
  constructor(private hub:Hub, private chats:Chats, private options:Options={}) {
    this.now=options.now??Date.now;this.started=this.now();
    this.file=writable(options.file??join(where().roots.state,'codex-questions.json'));
    try {
      if(lstatSync(this.file).isSymbolicLink()||lstatSync(this.file).size>4*1024*1024)throw new Error('Invalid question store');
      const old=JSON.parse(readFileSync(this.file,'utf8'));
      if(old.version===1&&Array.isArray(old.rows))for(const row of old.rows.slice(-MAX_ROWS)) {
        if(!row?.id||!/^ca:[a-f0-9]{64}$/.test(row.id)||!['open','sending','sent','answered','uncertain','dismissed'].includes(row.state))continue;
        if(row.compact)Object.assign(row,{source:{session:'',account:'',createdMs:0,pid:0,foregroundPid:0},stamp:'',path:'',address:'',questionItemId:'',question:{text:'Recorded question',header:'',choices:[]},at:0});
        else if(!row.source?.session||typeof row.stamp!=='string'||typeof row.path!=='string'||!row.question?.text)continue;
        if(row.state==='sending'){row.state='uncertain';row.error='The service restarted during delivery. Check the original conversation before sending another reply.';}
        row.verifiedAt=0;this.entries.set(row.id,row);
      }
    }catch{}
  }
  start() {
    this.off=this.hub.on(()=>this.sync());this.sync();
  }
  stop() {
    this.stopped=true;this.off?.();
    for(const [a,f]of this.follows)this.chats.unwatch(a,f);
    this.follows.clear();
  }
  // Model rebuilds refresh only ownership metadata. No new scanner or polling loop.
  sync() {
    if(this.stopped)return;
    const active=new Set<string>();
    if(this.hub.connected)for(const [a,t]of this.hub.terminals) {
      if(a.includes('/')||t.state!=='live'||kindOf(t)!=='codex')continue;
      active.add(a);
      if(!this.follows.has(a)) {
        const fn:Watcher=(r,t)=>this.observe(a,r,t);
        this.follows.set(a,fn);this.chats.watch(a,fn,true);
      }
    }
    let changed=false;
    for(const [a,f]of this.follows)if(!active.has(a)){this.chats.unwatch(a,f);this.follows.delete(a);changed=true;}
    for(const row of this.entries.values()) {
      const t=this.hub.terminals.get(row.address);
      if(!this.current(row,t)){if(row.verifiedAt){row.verifiedAt=0;changed=true;}continue;}
      const b=this.options.binding?.(t)??{};
      if(JSON.stringify([row.task,row.owner])!==JSON.stringify([b.task,b.owner])) {
        row.task=b.task;row.owner=b.owner;changed=true;
      }
    }
    if(changed)this.save();
  }
  private current(row:Entry,t:any) {
    return this.hub.connected&&t?.state==='live'&&stamp(t)===row.stamp&&kindOf(t)==='codex';
  }
  private observed(row:Entry) {
    const reader=this.chats.reader(row.address);
    return this.now()-row.verifiedAt<15000&&row.verifiedAt>0&&this.current(row,this.hub.terminals.get(row.address))&&reader?.state==='ready'&&!reader.logUnverified&&
      reader.path===row.path&&reader.pid===row.source.foregroundPid;
  }
  observe(address:string,reader:any,t:any) {
    if(!this.hub.connected||!t||t.state!=='live'||reader.kind!=='codex'||reader.state!=='ready'||reader.logUnverified||
      !reader.path||!reader.pid||t.foreground?.pid!==reader.pid||!t.created_ms||!t.pid) {
      let changed=false;
      for(const row of this.entries.values())if(row.address===address&&row.verifiedAt){row.verifiedAt=0;changed=true;}
      if(changed)this.save(false);return;
    }
    const session=sessionOf('codex',reader.path);if(!session)return;
    const source={session,account:reader.path.split('/sessions/')[0],createdMs:t.created_ms,pid:t.pid,foregroundPid:reader.pid};
    const binding=this.options.binding?.(t)??{}, now=this.now();let changed=false;
    for(const item of reader.conv?.items??[]) {
      if(!item.async||item.kind!=='ask'||!item.questionItemId||item.questions?.length!==1)continue;
      const original=item.questions[0];
      const id='ca:'+digest([source.account,session,item.questionItemId]);
      const old=this.entries.get(id);
      const normalized=projectedCodexRows([original]);
      if(!legacyQuestionCompatible(normalized,"codex")){
        if(old?.verifiedAt){old.verifiedAt=0;changed=true;}
        continue; // no secret/ambiguous/unsupported question or value is persisted
      }
      const q=normalized![0],question={text:q.text,header:q.header,choices:q.options.map(o=>({label:o.label,...(o.description?{description:o.description}:{})}))};
      const questionRevision=digest([address,source,stamp(t),reader.path,reader.logIdentity??null,item.questionItemId,normalized]);
      if(!old&&this.entries.size>=MAX_ROWS) {
        const evict=[...this.entries.values()].find(row=>!['sending','sent','uncertain'].includes(row.state));
        if(!evict)continue;
        this.entries.delete(evict.id);
      }
      // A resumed CLI can display history but must not inherit an in-flight send's authority.
      const next:Entry={id,address,questionItemId:item.questionItemId,questionRevision,question,at:item.at??now,source,stamp:stamp(t),path:reader.path,
        state:item.closed==='answered'?'answered':old?.state??'open',notify:old?.notify??(!!item.at&&item.at>=this.started-5000),
        ...binding,updated:old?.updated??now,verifiedAt:now,...(old?.error?{error:old.error}:{})};
      if(old&&old.stamp!==next.stamp&&old.state==='sending'){next.state='uncertain';next.error='The agent changed during delivery. Check its conversation.';}
      if(old?.questionRevision&&old.questionRevision!==next.questionRevision&&['sending','sent','uncertain'].includes(old.state)){
        next.state='uncertain';next.error='The question or its source changed during delivery. Check its original conversation.';
      }
      if(next.state==='answered')delete next.error;
      if(!old||!old.verifiedAt||now-old.verifiedAt>=15000||JSON.stringify({...old,updated:0,verifiedAt:0})!==JSON.stringify({...next,updated:0,verifiedAt:0})) {
        next.updated=now;this.entries.set(id,next);changed=true;
      }else old.verifiedAt=now;
    }
    if(changed)this.save();
    else if(now-this.savedAt>=30000)this.save(false);
  }
  private save(changed=true) {
    const now=this.now();
    for(const [id,row]of this.entries)if(now-row.updated>MAX_AGE&&!this.current(row,this.hub.terminals.get(row.address)))this.entries.delete(id);
    if(this.entries.size>MAX_ROWS)for(const row of [...this.entries.values()].sort((a,b)=>a.updated-b.updated)) {
      if(this.entries.size<=MAX_ROWS)break;
      if(!['sending','sent','uncertain'].includes(row.state))this.entries.delete(row.id);
    }
    if(changed)this.revision++;
    this.savedAt=now;
    // Keep every delivery claim even when large model-authored question payloads
    // would exceed the read ceiling. A compact claim gains its full question
    // only after the current source is observed again; it is never actionable.
    const originals=[...this.entries.values()];
    const rows=originals.map(row=>({id:row.id,state:row.state,notify:row.notify,updated:row.updated,compact:true,
      ...(row.error?{error:row.error.slice(0,512)}:{})})) as any[];
    let bytes=Buffer.byteLength(JSON.stringify(rows))+256;
    for(const [i,row]of originals.entries()) {
      if(!this.observed(row))continue;
      const full={...row,available:true},delta=Buffer.byteLength(JSON.stringify(full))-Buffer.byteLength(JSON.stringify(rows[i]));
      if(bytes+delta>4*1024*1024-1024)continue;
      rows[i]=full;bytes+=delta;
    }
    mkdirSync(dirname(this.file),{recursive:true,mode:0o700});
    if(existsSync(this.file)&&lstatSync(this.file).isSymbolicLink())throw new Error('Question store is a symbolic link.');
    const tmp=this.file+'.'+process.pid+'.new';
    writeFileSync(tmp,JSON.stringify({version:1,updatedAt:now,revision:this.revision,rows}),{mode:0o600});chmodSync(tmp,0o600);renameSync(tmp,this.file);
    this.options.changed?.();
  }
  snapshot(address?:string) {
    return {ready:this.hub.connected,generation:this.generation,revision:this.revision,rows:[...this.entries.values()].filter(row=>this.observed(row)&&(!address||row.address===address||row.owner===address)).map(({stamp,path,updated,verifiedAt,...row})=>({...row,request:questionRequest(row)}))};
  }
  private openQuestion(id:string,revision:string|undefined) {
    const row=this.entries.get(id);
    if(!row||!this.observed(row))throw new Error('The asking Codex session is unavailable. Refresh or open its terminal.');
    if(row.state!=='open')throw new Error(row.state==='uncertain'?'Check the original conversation: a previous reply may have arrived.':'A reply was already submitted for this question.');
    if(!revision||row.questionRevision!==revision||!questionRequest(row))throw new Error('The question changed. Refresh before replying.');
    return row;
  }
  async answerChoice(id:string,body:unknown,revision?:string) {
    const row=this.openQuestion(id,revision),request=questionRequest(row)!;
    const answer=legacyQuestionAnswer(request,body),got=answer&&legacyAnswerText(request,answer,{rawLabels:true});
    if(!got)throw new Error('Choose a valid answer or enter your own words.');
    return this.deliver(row,got[0]);
  }
  async answer(id:string,answer:string,revision?:string) {
    const row=this.openQuestion(id,revision),request=questionRequest(row)!;
    const checked=legacyQuestionAnswer(request,{other:answer}),got=checked&&legacyAnswerText(request,checked,{rawLabels:true});
    if(!got)throw new Error('Enter an answer within the supported length.');
    return this.deliver(row,got[0]);
  }
  private async deliver(row:Entry,answer:string) {
    const id=row.id, revision=row.questionRevision;
    const body=questionReply(row.questionItemId,row.question.text,answer);
    if(!body)throw new Error('Enter an answer within the supported length.');
    const connection=this.hub.connectionEpoch,expected=row.stamp;
    // Claim before any await; every native/web/owner copy shares this claim.
    row.state='sending';delete row.error;row.updated=this.now();this.save();
    let attempted=false;
    try {
      const reader=this.chats.reader(row.address)!;
      await this.chats.refresh(row.address,reader.historyKey);
      const current=this.entries.get(id)!;
      const t=await this.hub.call('terminal.get',{terminal:row.address});
      const item=this.chats.reader(row.address)?.conv?.items.find((x:any)=>x.async&&x.questionItemId===row.questionItemId);
      if(connection!==this.hub.connectionEpoch||stamp(t)!==expected||!this.observed(current)||current.state==='answered'||
        current.questionRevision!==revision||!item||item.closed||
        JSON.stringify(projectedCodexRows(item.questions))!==JSON.stringify(projectedCodexRows([row.question])))
        throw new Error('The question or its Codex session changed. Refresh before replying.');
      attempted=true;
      // No Escape, force paste, permission decision, or speculative retry. The CLI recognizes this exact reply envelope.
      const result=await this.hub.send(row.address,body);
      if(result.code!==0) {
        let kind='';try{kind=JSON.parse(result.stderr).error.kind;}catch{}
        if(['blocked','typing','not_found','not_running'].includes(kind))attempted=false;
        throw new Error(result.stderr||'The reply could not be confirmed.');
      }
      const delivered=this.entries.get(id)!;
      if(delivered.questionRevision!==revision)throw new Error("The question changed during delivery.");
      if(delivered.state!=='answered')delivered.state='sent';
      delivered.updated=this.now();this.save();
      await this.chats.refresh(row.address).catch(()=>{});
      return this.snapshot();
    } catch(error) {
      const current=this.entries.get(id)!;
      if(current.state!=='answered') {
        current.state=attempted||current.questionRevision!==revision?'uncertain':'open';
        // Provider/transport errors may include input text. Store only a
        // bounded constant, never the person's answer or raw stderr.
        current.error=current.state==='uncertain'?'Delivery could not be confirmed. Check the original conversation before replying again.':'The question could not be verified or sent. Refresh before replying.';
        current.updated=this.now();this.save();
      }
      throw new Error(current.error??'The question was answered in its original conversation.');
    }
  }
  dismiss(id:string,revision?:string) {
    const row=this.openQuestion(id,revision);
    row.state='dismissed';row.updated=this.now();this.save();return this.snapshot();
  }
}
