// Structured Codex question codec for a future owner-scoped App Server
// transport. It is NOT a session manager or a permission decision channel.
// The caller must independently prove that the server request represents a
// human question, not an approval-backed connector form, and own its thread.
import {normalizeQuestionRequest,validateQuestionAnswer} from './questions.js';
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const str=x=>typeof x==='string'&&x.length>0&&x.length<=8192&&!/[\0\r\n]/.test(x);
const wireId=x=>str(x)||(typeof x==='number'&&Number.isSafeInteger(x));

export function codexAppServerQuestion(message,scope,revision){
  if(!obj(message)||message.jsonrpc!=='2.0'||message.method!=='item/tool/requestUserInput'||!wireId(message.id)||
    !obj(scope)||scope.kind!=='human-question'||!str(scope.owner)||!str(scope.threadId)||!str(scope.turnId)||!str(scope.itemId)||!str(revision))return null;
  const p=message.params;
  if(!obj(p)||p.threadId!==scope.threadId||p.turnId!==scope.turnId||p.itemId!==scope.itemId||
    typeof p.isBlocking!=='boolean'||!Array.isArray(p.questions)||p.questions.length<1||p.questions.length>32)return null;
  const ids=new Set(),rows=[];
  for(const q of p.questions){
    if(!obj(q)||!str(q.id)||ids.has(q.id)||typeof q.header!=='string'||typeof q.question!=='string'||
      q.isOther!==undefined&&typeof q.isOther!=='boolean'||q.isSecret!==undefined&&typeof q.isSecret!=='boolean'||
      q.isSecret===true||q.options!=null&&!Array.isArray(q.options))return null;
    ids.add(q.id);
    const options=(q.options??[]).map((o,i)=>({id:'o'+i,label:o?.label,description:o?.description}));
    if(new Set(options.map(o=>o.label)).size!==options.length)return null;
    rows.push({id:q.id,text:q.question,header:q.header,selection:options.length?'single':'text',
      allowCustom:options.length===0||q.isOther===true,secret:false,options});
  }
  const request=normalizeQuestionRequest({owner:scope.owner,session:scope.threadId,
    requestId:JSON.stringify([p.threadId,p.turnId,p.itemId,message.id]),revision,mode:p.isBlocking?'blocking':'background',rows});
  return request?{request,rpcId:message.id,turnId:p.turnId,itemId:p.itemId}:null;
}

// The owner transport must independently check freshness and one-answer
// delivery. No reply is emitted, persisted or sent by this pure codec.
export function codexAppServerReply(binding,answer){
  if(!binding||!wireId(binding.rpcId))return null;
  const validated=validateQuestionAnswer(binding.request,answer);
  if(!validated)return null;
  const answers=Object.fromEntries(validated.answers.map(a=>{
    const row=binding.request.rows.find(q=>q.id===a.rowId);
    return [a.rowId,{answers:a.text!==undefined?[a.text]:a.optionIds.map(id=>row.options.find(o=>o.id===id).label)}];
  }));
  return {jsonrpc:'2.0',id:binding.rpcId,result:{answers}};
}
