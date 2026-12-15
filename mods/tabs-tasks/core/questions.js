// Provider-neutral human question contract. This is not a permission,
// approval, plan or execution adapter. Normalization is pure and never
// submits, persists or interprets an answer as authorization.
const MAX_ROWS=32, MAX_OPTIONS=32, MAX_TEXT=8192, MAX_ANSWER=65536;
const record=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const str=(x,max,empty=false)=>typeof x==="string"&&x.length<=max&&
  (empty||!!x.trim())&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(x);
const id=x=>{if(!str(x,8192)||/[\r\n\t]/.test(x))return false;try{encodeURIComponent(x);return true;}catch{return false;}};
const fields=(x,allowed)=>record(x)&&Object.keys(x).every(k=>allowed.includes(k));
const exactIdentity=(a,b)=>["owner","session","requestId","revision"].every(k=>a?.[k]===b?.[k]);

export function normalizeQuestionRows(rows) {
  if(!Array.isArray(rows)||!rows.length||rows.length>MAX_ROWS)return null;
  const out=[],seen=new Set();
  for(const q of rows){
    if(!fields(q,["id","text","header","selection","allowCustom","secret","options"])||
       !id(q.id)||seen.has(q.id)||!str(q.text,MAX_TEXT)||!str(q.header,1024,true)||
       !["single","multiple","text"].includes(q.selection)||typeof q.allowCustom!=="boolean"||typeof q.secret!=="boolean"||
       !Array.isArray(q.options)||q.options.length>MAX_OPTIONS||
       (q.selection==="text"?(q.options.length!==0||!q.allowCustom):q.options.length===0))return null;
    const options=[],ids=new Set();seen.add(q.id);
    for(const o of q.options){
      if(!fields(o,["id","label","description"])||!id(o.id)||ids.has(o.id)||
         !str(o.label,4096)||o.description!==undefined&&!str(o.description,MAX_TEXT,true))return null;
      ids.add(o.id);options.push({id:o.id,label:o.label,...(o.description!==undefined?{description:o.description}:{})});
    }
    out.push({id:q.id,text:q.text,header:q.header,selection:q.selection,allowCustom:q.allowCustom,secret:q.secret,options});
  }
  return out;
}

export function normalizeQuestionRequest(input) {
  if(!fields(input,["kind","owner","session","requestId","revision","mode","rows"])||
     input.kind!==undefined&&input.kind!=="question"||
     !["owner","session","requestId","revision"].every(k=>id(input[k]))||
     !["blocking","background"].includes(input.mode))return null;
  const rows=normalizeQuestionRows(input.rows);
  return rows?{kind:"question",owner:input.owner,session:input.session,requestId:input.requestId,
    revision:input.revision,mode:input.mode,rows}:null;
}

/** Exact complete answer. Secret forms have no general-purpose answer
 * transport here: do not accept their values even into a draft/store. */
export function validateQuestionAnswer(request,input) {
  const q=normalizeQuestionRequest(request);
  if(!q||!fields(input,["owner","session","requestId","revision","answers"])||
     !exactIdentity(q,input)||q.rows.some(r=>r.secret)||!Array.isArray(input.answers)||
     input.answers.length!==q.rows.length)return null;
  const rows=new Map(q.rows.map(r=>[r.id,r])),seen=new Set(),answers=[];
  for(const a of input.answers){
    if(!fields(a,["rowId","optionIds","text"])||!rows.has(a.rowId)||seen.has(a.rowId)||
       !Array.isArray(a.optionIds)||a.optionIds.length>MAX_OPTIONS||new Set(a.optionIds).size!==a.optionIds.length)return null;
    const row=rows.get(a.rowId),custom=a.text!==undefined;
    if(custom){
      if(!row.allowCustom||a.optionIds.length||!str(a.text,MAX_ANSWER))return null;
    }else if(row.selection==="text"||!a.optionIds.length||row.selection==="single"&&a.optionIds.length!==1||
      a.optionIds.some(v=>!row.options.some(o=>o.id===v)))return null;
    seen.add(a.rowId);
    answers.push({rowId:a.rowId,optionIds:[...a.optionIds],...(custom?{text:a.text}:{})});
  }
  const byRow=new Map(answers.map(a=>[a.rowId,a]));
  return {owner:q.owner,session:q.session,requestId:q.requestId,revision:q.revision,answers:q.rows.map(r=>byRow.get(r.id))};
}

export const questionIdentity=q=>({owner:q.owner,session:q.session,requestId:q.requestId,revision:q.revision});
export const displayedOption=o=>o.label.replace(/\s*\(recommended\)\s*$/i,"");

// Legacy providers identify options by labels or positions rather than an
// opaque ID. Reject ambiguities before projecting onto those transports.
function providerRows(input,provider) {
  let a=input;
  try{if(typeof a==="string"){if(a.length>262144)return null;a=JSON.parse(a);}}catch{return null;}
  if(!Array.isArray(a?.questions)||!a.questions.length||a.questions.length>MAX_ROWS)return null;
  const source=a.questions, rows=[];
  for(const [i,q]of source.entries()){
    if(!record(q))return null;
    const text=provider==="claude"?q.question:q.question??q.title,header=q.header??"";
    // Explicit secret flags from a provider are never downgraded to plain
    // text. Unknown/non-boolean declarations fail closed.
    for(const key of ["secret","isSecret","is_secret","multiSelect","allowCustom","isOther"])
      if(q[key]!==undefined&&typeof q[key]!=="boolean")return null;
    const secret=q.secret===true||q.isSecret===true||q.is_secret===true;
    const allowCustom=q.allowCustom!==undefined?q.allowCustom:q.isOther!==undefined?q.isOther:true;
    if(q.options!==undefined&&(!Array.isArray(q.options)||q.options.length>MAX_OPTIONS))return null;
    const options=[];
    for(const [j,o]of (q.options??[]).entries()){
      if(typeof o!=="string"&&!record(o))return null;
      const label=typeof o==="string"?o:o.label,description=typeof o==="string"?undefined:o.description;
      options.push({id:`o${j}`,label,...(description!==undefined?{description}:{})});
    }
    rows.push({id:`q${i}`,text,header,selection:options.length?(q.multiSelect===true?"multiple":"single"):"text",allowCustom,secret,options});
  }
  return normalizeQuestionRows(rows);
}
export const claudeQuestionRows=input=>providerRows(input,"claude");
export const codexQuestionRows=input=>providerRows(input,"codex");
export const projectedCodexRows=questions=>codexQuestionRows({questions:Array.isArray(questions)?questions.map(q=>({
  question:q?.text,header:q?.header??"",options:q?.choices,secret:q?.secret,allowCustom:q?.allowCustom,multiSelect:q?.multi})):null});
export function legacyQuestionCompatible(rows,provider) {
  if(!rows||rows.some(q=>q.secret||!q.allowCustom||provider==="codex"&&q.selection==="multiple"))return false;
  if(provider==="claude"&&new Set(rows.map(q=>q.text)).size!==rows.length)return false;
  return rows.every(q=>new Set(q.options.map(displayedOption)).size===q.options.length&&q.options.every(o=>displayedOption(o).trim()));
}

/** Convert a legacy UI's positional or label/text answer into exact row and
 * option identifiers. No skipped indices, coercion, duplicate choices or
 * missing rows. Multi-question legacy UI submits its displayed labels as
 * comma-joined text; an unambiguous custom answer remains its literal text. */
function legacyRow(row,value) {
  if(typeof value!=="string"||!value.trim()||value.length>MAX_ANSWER)return null;
  const text=value.trim(),matches=label=>row.options.filter(o=>o.label===label||displayedOption(o)===label);
  const exact=matches(text);
  if(exact.length===1)return {rowId:row.id,optionIds:[exact[0].id]};
  if(exact.length>1)return null;
  if(row.selection==="multiple"&&text.includes(", ")){
    const split=text.split(", ").map(matches);
    if(split.every(a=>a.length===1)){
      const optionIds=split.map(a=>a[0].id);
      if(new Set(optionIds).size!==optionIds.length)return null;
      return {rowId:row.id,optionIds};
    }
  }
  return row.allowCustom?{rowId:row.id,optionIds:[],text}:null;
}
export function legacyQuestionAnswer(request,body) {
  const q=normalizeQuestionRequest(request);
  if(!q||!record(body))return null;
  let answers;
  if(body.answers!==undefined&&!Array.isArray(body.answers))return null;
  if(Array.isArray(body.answers)){
    if(body.answers.length!==q.rows.length)return null;
    answers=q.rows.map((row,i)=>legacyRow(row,body.answers[i]));
  }else if(q.rows.length===1){
    const row=q.rows[0];
    if(typeof body.other==="string"&&body.other.trim()){
      answers=[{rowId:row.id,optionIds:[],text:body.other.trim()}];
    }else{
      const picks=body.choices!==undefined?body.choices:[body.choice];
      if(!Array.isArray(picks)||!picks.length||picks.some(i=>!Number.isInteger(i)||i<0||i>=row.options.length)||new Set(picks).size!==picks.length)return null;
      answers=[{rowId:row.id,optionIds:picks.map(i=>row.options[i].id)}];
    }
  }else return null;
  if(answers.some(a=>!a))return null;
  return validateQuestionAnswer(q,{...questionIdentity(q),answers});
}
export function legacyAnswerText(request,answer,{rawLabels=false}={}) {
  const checked=validateQuestionAnswer(request,answer);
  if(!checked)return null;
  return checked.answers.map((a,i)=>a.text??a.optionIds.map(id=>{const o=request.rows[i].options.find(o=>o.id===id);return rawLabels?o.label:displayedOption(o);}).join(", "));
}
