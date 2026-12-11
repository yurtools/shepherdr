// Restricted ACP v1 session elicitation pilot. This is not a process launcher,
// task runner, prompt sender, authentication flow, or permission authority.
// The caller must already own an exact ACP connection AND verified session.
// See https://agentclientprotocol.com/protocol/v1/elicitation
// and https://agentclientprotocol.com/protocol/v1/transports.
import { normalizeQuestionRequest, validateQuestionAnswer } from "./questions.js";

const MAX_FRAME = 64 * 1024;
const MAX_REQUESTS = 256; // close instead of forgetting consumed IDs
const MAX_PENDING = 4;
const MAX_TEXT = 2048;
const DEFAULT_TTL = 120_000;
const INIT_ID = "yurherdr-init";
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (v,k) => Object.prototype.hasOwnProperty.call(v,k);
const keys = (v,allowed) => object(v) && Object.keys(v).every(k=>allowed.includes(k));
const safeString = (v,max=MAX_TEXT) => typeof v==="string" && v.length>0 && v.length<=max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
const rpcId = v => (typeof v==="number" && Number.isSafeInteger(v)) || safeString(v,120);
const idKey = id => typeof id==="number" ? `n:${id}` : `s:${id}`;
const clone = v => structuredClone(v);

// Reject known sensitive or external-interaction requests. This is a
// conservative refuse-only heuristic, not a guarantee against obfuscation.
// The UI must identify the requesting agent, permit decline/cancel and never
// solicit secrets; no raw requests, schema or answers are persisted/logged.
const sensitive = value => /(?:password|passphrase|api[\s_.-]*key|access[\s_.-]*token|refresh[\s_.-]*token|bearer[\s_.-]*token|oauth|credential|private[\s_.-]*key|secret|recovery[\s_.-]*code|payment|credit[\s_.-]*card|https?:\/\/)/i.test(value);
const promptText = (v,max=MAX_TEXT) => safeString(v,max) && !sensitive(v);
const optionalText = (v,max=MAX_TEXT) => v===undefined || promptText(v,max);
const boundedInt = (v,max) => Number.isInteger(v) && v>=0 && v<=max;

function optionRows(schema, multiple=false) {
  const variant=multiple?"anyOf":"oneOf";
  let entries;
  if(own(schema,"enum")){
    if(own(schema,variant)||!Array.isArray(schema.enum))return null;
    entries=schema.enum.map(value=>({value,label:value}));
  }else if(own(schema,variant)){
    if(!Array.isArray(schema[variant]))return null;
    entries=schema[variant].map(x=>keys(x,["const","title","description"])&&promptText(x.const,180)&&optionalText(x.title,180)&&optionalText(x.description,500)
      ?{value:x.const,label:x.title??x.const,description:x.description}:null);
  }else return null;
  if(entries.length<1||entries.length>8||entries.some(e=>!e||!promptText(e.value,180)||!promptText(e.label,180)||!optionalText(e.description,500))||
      new Set(entries.map(e=>e.value)).size!==entries.length)return null;
  return entries.map((e,i)=>({id:`o${i}`,...e}));
}

function parseProperty(property,key,index,message) {
  if(!promptText(key,100)||["__proto__","prototype","constructor"].includes(key)||!object(property)||!optionalText(property.title,180)||!optionalText(property.description,500))return null;
  const base={id:`r${index}`,header:(property.title??key).slice(0,80),
    text:[index===0?message:null,property.description??property.title??key].filter(Boolean).join("\n\n"),secret:false};
  let options=[],selection,allowCustom=false,min=1,max=1;
  if(property.type==="string"){
    if(own(property,"enum")||own(property,"oneOf")){
      if(!keys(property,["type","title","description","enum","oneOf"]))return null;
      options=optionRows(property);if(!options)return null;
      selection="single";
    }else{
      if(!keys(property,["type","title","description","minLength","maxLength"]))return null;
      min=Math.max(1,property.minLength??1);max=property.maxLength??MAX_TEXT;
      if(property.minLength!==undefined&&!boundedInt(property.minLength,MAX_TEXT)||!boundedInt(min,MAX_TEXT)||!boundedInt(max,MAX_TEXT)||min>max)return null;
      selection="text";allowCustom=true;
    }
  }else if(property.type==="array"){
    if(!keys(property,["type","title","description","items","minItems","maxItems","uniqueItems"])||
       !keys(property.items,["type","enum","anyOf"])||property.items.type!=="string"||
       (property.uniqueItems!==undefined&&property.uniqueItems!==true))return null;
    options=optionRows(property.items,true);if(!options)return null;
    min=Math.max(1,property.minItems??1);max=property.maxItems??options.length;
    if(property.minItems!==undefined&&!boundedInt(property.minItems,options.length)||!boundedInt(min,options.length)||!boundedInt(max,options.length)||min>max)return null;
    selection="multiple";
  }else return null;
  return {key,min,max,options,row:{...base,selection,allowCustom,
    options:options.map(({value,...option})=>option.description===undefined?{id:option.id,label:option.label}:option)}};
}

function parseForm(params,scope,requestId,revision) {
  // ACP request-scoped authentication, URL mode, unknown extensions, and
  // non-flat/optional forms do not become this pilot's question cards.
  if(!keys(params,["sessionId","toolCallId","mode","message","requestedSchema"])||
     params.sessionId!==scope.session||params.mode!=="form"||
     !promptText(params.message,900)||!optionalText(params.toolCallId,160))return null;
  const schema=params.requestedSchema;
  if(!keys(schema,["type","properties","required","title","description","additionalProperties"])||
     schema.type!=="object"||!object(schema.properties)||!Array.isArray(schema.required)||
     !optionalText(schema.title,180)||!optionalText(schema.description,500)||
     (schema.additionalProperties!==undefined&&schema.additionalProperties!==false))return null;
  const entries=Object.entries(schema.properties);
  if(entries.length<1||entries.length>4||schema.required.length!==entries.length||
     new Set(schema.required).size!==entries.length||!entries.every(([k])=>schema.required.includes(k)))return null;
  const fields=entries.map(([key,property],i)=>parseProperty(property,key,i,params.message));
  if(fields.some(f=>!f))return null;
  const request=normalizeQuestionRequest({owner:scope.owner,session:scope.session,requestId,revision,mode:"blocking",rows:fields.map(f=>f.row)});
  return request?{request,fields}:null;
}

export function acpInitializeRequest(){
  // We implement v1 only; no filesystem, terminal, URL elicitation, auth or
  // external session operations are advertised.
  return {jsonrpc:"2.0",id:INIT_ID,method:"initialize",params:{
    protocolVersion:1,clientInfo:{name:"yurherdr-question-pilot",version:"0.1"},
    clientCapabilities:{elicitation:{form:{}}}
  }};
}

export function acpInitializeReceipt(message){
  if(!keys(message,["jsonrpc","id","result"])||message.jsonrpc!=="2.0"||message.id!==INIT_ID||
     !object(message.result)||message.result.protocolVersion!==1)return null;
  const {agentInfo,agentCapabilities}=message.result;
  if(!object(agentInfo)||!promptText(agentInfo.name,120)||!optionalText(agentInfo.version,120))return null;
  const caps=object(agentCapabilities)?agentCapabilities:{};
  const sessions=object(caps.sessionCapabilities)?caps.sessionCapabilities:{};
  const prompt=object(caps.promptCapabilities)?caps.promptCapabilities:{};
  // Metadata, not capability proof for actual tool/elicitation flows. Never
  // retain arbitrary auth method data or unknown extension payloads.
  return {protocolVersion:1,agent:{name:agentInfo.name,version:agentInfo.version??null},
    advertised:{loadSession:caps.loadSession===true,
      sessionList:object(sessions.list),sessionResume:object(sessions.resume),sessionFork:object(sessions.fork),
      sessionClose:object(sessions.close),image:prompt.image===true,embeddedContext:prompt.embeddedContext===true},
    clientFormSupported:true,agentFormVerified:false,managed:false};
}

// Parse a bounded JSON-RPC frame with duplicate-member rejection. This scanner
// only finds object member keys; JSON.parse supplies the complete JSON syntax.
// A duplicate wire ID or session key cannot be interpreted two different ways.
function uniqueJson(text){
  const value=JSON.parse(text);
  let at=0;
  function white(){while(/[ \t\r\n]/.test(text[at]??""))at++;}
  function string(){
    const start=at++;
    while(at<text.length){const c=text[at++];if(c==="\\"){at++;continue;}if(c==='"')return JSON.parse(text.slice(start,at));}
    throw Error("incomplete string");
  }
  function scan(depth){
    if(depth>24)throw Error("frame nesting limit");
    white();
    if(text[at]==="{"){
      at++;white();const seen=new Set();
      if(text[at]==="}"){at++;return;}
      for(;;){
        white();const k=string();if(seen.has(k))throw Error("duplicate member");seen.add(k);
        white();at++;scan(depth+1);white();if(text[at++]==="}")return;
      }
    }else if(text[at]==="["){
      at++;white();if(text[at]==="]"){at++;return;}
      for(;;){scan(depth+1);white();if(text[at++]==="]")return;}
    }else if(text[at]==='"')string();
    else while(at<text.length&&!/[\s,}\]]/.test(text[at]))at++;
  }
  scan(0);
  return value;
}

// One channel per exact, internally verified owner/session connection. Do not
// construct this object from browser-supplied identities or reuse it after a
// restart: the host must hold and verify the transport/session receipt.
export class AcpQuestionChannel {
  #scope;#write;#clock;#ttl;#state="new";#receipt=null;
  #pending=new Map();#seen=new Set();#bytes=[];#connection=crypto.randomUUID();#counter=0;
  constructor({owner,session,write,clock=()=>performance.now(),ttl=DEFAULT_TTL}){
    if(!safeString(owner,180)||!safeString(session,180)||typeof write!=="function"||
       typeof clock!=="function"||!Number.isInteger(ttl)||ttl<1||ttl>DEFAULT_TTL)throw Error("Invalid ACP question connection");
    this.#scope=Object.freeze({owner,session});this.#write=write;this.#clock=clock;this.#ttl=ttl;
  }
  get state(){return this.#state;}
  get metadata(){return this.#receipt?clone(this.#receipt):null;}
  #send(message){
    if(this.#state==="closed")return false;
    // The transport must synchronously accept the entire framed reply.
    // A partial/uncertain enqueue is never acknowledged or retried.
    try{if(this.#write(JSON.stringify(message)+"\n")!==true){this.disconnect();return false;}return true;}
    catch{this.disconnect();return false;}
  }
  initialize(){
    if(this.#state!=="new")return false;
    this.#state="initializing";return this.#send(acpInitializeRequest());
  }
  // The transport forwards owned stdout bytes only. No logging, proxying or
  // arbitrary outbound method exists. Malformed/oversized input closes this
  // question channel and invalidates all human answer receipts.
  feed(bytes){
    if(this.#state==="closed")return false;
    if(!(bytes instanceof Uint8Array)||bytes.length>MAX_FRAME*4){this.disconnect();return false;}
    for(const byte of bytes){
      if(byte===10){
        if(!this.#bytes.length){this.disconnect();return false;}
        try{
          const line=new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(this.#bytes));
          this.#bytes=[];this.#receive(uniqueJson(line));
        }catch{this.disconnect();return false;}
        if(this.#state==="closed")return false;
      }else{
        if(this.#bytes.length>=MAX_FRAME){this.disconnect();return false;}
        this.#bytes.push(byte);
      }
    }
    return true;
  }
  #error(id,code,message){return this.#send({jsonrpc:"2.0",id,error:{code,message}});}
  #result(id,result){return this.#send({jsonrpc:"2.0",id,result});}
  #receive(message){
    if(this.#state==="initializing"){
      const receipt=acpInitializeReceipt(message);
      if(!receipt){this.disconnect();return;}
      this.#receipt=receipt;this.#state="ready";return;
    }
    if(this.#state!=="ready"||!object(message)||message.jsonrpc!=="2.0"||!safeString(message.method,120)){
      this.disconnect();return;
    }
    this.sweep();
    if(this.#state==="closed")return;
    if(!own(message,"id")){
      if(message.method==="$/cancel_request"&&keys(message.params,["requestId"])&&rpcId(message.params.requestId)){
        const key=idKey(message.params.requestId),found=this.#pending.get(key);
        if(found){this.#pending.delete(key);this.#error(found.wireId,-32800,"Request cancelled");}
      }
      // Other notifications (including terminal/update) are outside this pilot.
      return;
    }
    if(!rpcId(message.id)||!keys(message,["jsonrpc","id","method","params"])){this.disconnect();return;}
    const key=idKey(message.id);
    if(this.#seen.has(key)||this.#seen.size>=MAX_REQUESTS){this.disconnect();return;}
    this.#seen.add(key);
    if(message.method==="session/request_permission"){
      // No option selection, approval or tool authorization is supported.
      this.#result(message.id,{outcome:{outcome:"cancelled"}});return;
    }
    if(message.method!=="elicitation/create"){
      this.#error(message.id,-32601,"Unsupported ACP method");return;
    }
    if(this.#pending.size>=MAX_PENDING){this.#error(message.id,-32602,"Question capacity reached");return;}
    const revision=`${this.#connection}:${++this.#counter}`;
    const parsed=parseForm(message.params,this.#scope,key,revision);
    if(!parsed){this.#error(message.id,-32602,"Unsupported or unbound elicitation");return;}
    this.#pending.set(key,{...parsed,wireId:message.id,expires:this.#clock()+this.#ttl});
  }
  pending(){
    this.sweep();
    return [...this.#pending.values()].map(p=>clone(p.request));
  }
  #current(identity){
    this.sweep();
    if(this.#state!=="ready"||!object(identity)||identity.owner!==this.#scope.owner||identity.session!==this.#scope.session)return null;
    const p=this.#pending.get(identity.requestId);
    return p&&p.request.revision===identity.revision?p:null;
  }
  answer(answer){
    const p=this.#current(answer);if(!p)return false;
    const valid=validateQuestionAnswer(p.request,answer);
    if(!valid)return false;
    const content=Object.create(null);
    for(const field of p.fields){
      const a=valid.answers.find(x=>x.rowId===field.row.id);
      if(!a)return false;
      if(field.row.selection==="text"){
        if(typeof a.text!=="string"||a.text.length<field.min||a.text.length>field.max||sensitive(a.text)||/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:sk-|ghp_|gho_|AKIA)[a-zA-Z0-9_-]{16,}/.test(a.text))return false;
        content[field.key]=a.text;
      }else{
        if(a.optionIds.length<field.min||a.optionIds.length>field.max)return false;
        const values=a.optionIds.map(id=>field.options.find(o=>o.id===id)?.value);
        if(values.some(v=>v===undefined))return false;
        content[field.key]=field.row.selection==="multiple"?values:values[0];
      }
    }
    // Consume before the transport side effect: no replay on uncertain write.
    this.#pending.delete(p.request.requestId);
    return this.#result(p.wireId,{action:"accept",content});
  }
  decline(identity){return this.#finish(identity,"decline");}
  cancel(identity){return this.#finish(identity,"cancel");}
  #finish(identity,action){
    const p=this.#current(identity);if(!p)return false;
    this.#pending.delete(p.request.requestId);return this.#result(p.wireId,{action});
  }
  sweep(){
    if(this.#state!=="ready")return;
    for(const [key,p] of this.#pending)if(this.#clock()>=p.expires){
      this.#pending.delete(key);
      if(!this.#error(p.wireId,-32800,"Question expired"))break;
    }
  }
  disconnect(){
    this.#state="closed";this.#pending.clear();this.#seen.clear();this.#bytes=[];this.#receipt=null;
  }
}
