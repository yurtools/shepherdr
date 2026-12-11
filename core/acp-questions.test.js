import { expect,test } from "bun:test";
import { AcpQuestionChannel,acpInitializeRequest,acpInitializeReceipt } from "./acp-questions.js";
import { questionIdentity } from "./questions.js";

const encode=v=>new TextEncoder().encode(JSON.stringify(v)+"\n");
const scope={owner:"machine:profile:owned-transport",session:"exact-session"};
function fixture(options={}){
  const wire=[];let time=10,broken=false;
  const channel=new AcpQuestionChannel({...scope,...options,clock:()=>time,ttl:100,write:line=>{if(broken)throw Error("uncertain write");wire.push(JSON.parse(line));return true;}});
  const feed=value=>channel.feed(encode(value));
  const init=()=>{
    expect(channel.initialize()).toBe(true);
    expect(wire[0]).toEqual(acpInitializeRequest());
    expect(feed({jsonrpc:"2.0",id:wire[0].id,result:{protocolVersion:1,agentInfo:{name:"Fixture ACP",version:"1.0"},agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},fork:{}},promptCapabilities:{image:true}},authMethods:[{id:"opaque"}]}})).toBe(true);
    expect(channel.state).toBe("ready");
  };
  return {channel,wire,feed,init,advance:n=>time+=n,breakWrite:()=>broken=true};
}
function form(id,props={},fields=null){
  const properties=fields??{strategy:{type:"string",title:"Approach",oneOf:[{const:"slow",title:"Careful",description:"Review first"},{const:"quick",title:"Fast"}]},
    scope:{type:"array",title:"Areas",items:{type:"string",enum:["docs","examples"]},minItems:1,maxItems:2},note:{type:"string",title:"Note",minLength:3,maxLength:20}};
  return {jsonrpc:"2.0",id,method:"elicitation/create",params:{sessionId:scope.session,mode:"form",message:"Choose your preferences",requestedSchema:{type:"object",properties,required:Object.keys(properties)},...props}};
}
const answer=q=>({...questionIdentity(q),answers:[{rowId:"r0",optionIds:["o1"]},{rowId:"r1",optionIds:["o0","o1"]},{rowId:"r2",optionIds:[],text:"Keep examples"}]});

test("ACP initialization advertises only nonsecret form client capability; metadata is not runtime proof",()=>{
  const f=fixture();f.init();
  expect(f.wire[0].params.clientCapabilities).toEqual({elicitation:{form:{}}});
  expect(f.channel.metadata).toMatchObject({protocolVersion:1,advertised:{loadSession:true,sessionList:true,sessionFork:true,sessionResume:false,image:true},clientFormSupported:true,agentFormVerified:false,managed:false});
  expect(JSON.stringify(f.channel.metadata)).not.toContain("opaque");
  expect(acpInitializeReceipt({jsonrpc:"2.0",id:"wrong",result:{protocolVersion:1}})).toBeNull();
  expect(f.channel.initialize()).toBe(false);
});

test("split stdio frames normalize typed choices; explicit answer returns exact wire IDs and values once",()=>{
  const f=fixture();f.init();
  const bytes=encode(form(9));
  expect(f.channel.feed(bytes.slice(0,13))).toBe(true);
  expect(f.channel.pending()).toEqual([]);
  expect(f.channel.feed(bytes.slice(13))).toBe(true);
  const [q]=f.channel.pending();
  expect(q).toMatchObject({...scope,kind:"question",requestId:"n:9",mode:"blocking",rows:[
    {id:"r0",selection:"single",allowCustom:false,options:[{id:"o0",label:"Careful",description:"Review first"},{id:"o1",label:"Fast"}]},
    {id:"r1",selection:"multiple",options:[{id:"o0",label:"docs"},{id:"o1",label:"examples"}]},
    {id:"r2",selection:"text",allowCustom:true,options:[]}
  ]});
  q.rows[0].options[1].label="mutated local card"; // private state is immutable through projection
  expect(f.channel.answer(answer(q))).toBe(true);
  expect(f.wire.at(-1)).toEqual({jsonrpc:"2.0",id:9,result:{action:"accept",content:{strategy:"quick",scope:["docs","examples"],note:"Keep examples"}}});
  expect(f.channel.answer(answer(q))).toBe(false);
  expect(f.channel.pending()).toEqual([]);
  expect(f.wire.length).toBe(2);
});

test("cross-session, owner, revision, duplicate, unknown option and schema-constraint answers do not dispatch",()=>{
  const f=fixture();f.init();f.feed(form("id"));const q=f.channel.pending()[0],a=answer(q);
  const other=fixture();other.init();other.feed(form("id"));
  for(const invalid of [
    {...a,owner:"foreign"},{...a,session:"foreign"},
    {...a,revision:other.channel.pending()[0].revision},
    {...a,answers:[a.answers[0],a.answers[0],a.answers[2]]},
    {...a,answers:[{rowId:"r0",optionIds:["o2"]},...a.answers.slice(1)]},
    {...a,answers:[...a.answers.slice(0,2),{rowId:"r2",optionIds:[],text:"x"}]},
    {...a,answers:[...a.answers.slice(0,2),{rowId:"r2",optionIds:[],text:"api key"}]}
  ])expect(f.channel.answer(invalid)).toBe(false);
  expect(f.wire.length).toBe(1);
  expect(f.channel.pending()).toHaveLength(1);
  expect(f.channel.answer(a)).toBe(true);
});

test("unknown, side-effect, wrong-session, URL, secret and unsupported form requests never create a question",()=>{
  const f=fixture();f.init();
  const requests=[
    form(1,{sessionId:"other"}),
    form(2,{mode:"url",url:"https://example.test"}),
    form(3,{}, {password:{type:"string"}}),
    form(4,{}, {key:{type:"string",format:"password"}}),
    form(5,{}, {nested:{type:"object",properties:{x:{type:"string"}}}}),
    form(6,{}, {number:{type:"number"}}),
    form(7,{}, {pattern:{type:"string",pattern:"(a+)+"}}),
    form(8,{requestId:1}),
    form(9,{}, {optional:{type:"string",default:"auto"}}),
    {jsonrpc:"2.0",id:10,method:"session/request_permission",params:{sessionId:scope.session,options:[{optionId:"allow",kind:"allow_once"}]}},
    {jsonrpc:"2.0",id:11,method:"fs/read_text_file",params:{path:"/fake/credential"}},
    {jsonrpc:"2.0",id:12,method:"terminal/create",params:{command:"inert"}},
    {jsonrpc:"2.0",id:13,method:"_unknown",params:{}}
  ];
  for(const message of requests)expect(f.feed(message)).toBe(true);
  expect(f.channel.pending()).toEqual([]);
  expect(f.wire.slice(1,10).every(r=>r.error?.code===-32602)).toBe(true);
  expect(f.wire[10]).toEqual({jsonrpc:"2.0",id:10,result:{outcome:{outcome:"cancelled"}}});
  expect(f.wire.slice(11).every(r=>r.error?.code===-32601)).toBe(true);
  expect(JSON.stringify(f.wire)).not.toContain("/fake/credential");
});

test("numeric and string RPC IDs remain distinct; explicit decline/cancel and peer cancellation consume exact request",()=>{
  const f=fixture();f.init();
  f.feed(form(3));f.feed(form("3"));
  const [numeric,string]=f.channel.pending();
  expect(f.channel.decline(questionIdentity(string))).toBe(true);
  expect(f.wire.at(-1)).toEqual({jsonrpc:"2.0",id:"3",result:{action:"decline"}});
  f.feed({jsonrpc:"2.0",method:"$/cancel_request",params:{requestId:3}});
  expect(f.wire.at(-1)).toEqual({jsonrpc:"2.0",id:3,error:{code:-32800,message:"Request cancelled"}});
  expect(f.channel.answer(answer(numeric))).toBe(false);
  f.feed(form(4));const q=f.channel.pending()[0];
  expect(f.channel.cancel(questionIdentity(q))).toBe(true);
  expect(f.wire.at(-1)).toEqual({jsonrpc:"2.0",id:4,result:{action:"cancel"}});
});

test("expiry, disconnect, id replay and uncertain writes never permit a second reply",()=>{
  const f=fixture();f.init();f.feed(form(1));const first=f.channel.pending()[0];
  f.advance(100);
  expect(f.channel.pending()).toEqual([]);expect(f.wire.at(-1).error.code).toBe(-32800);
  expect(f.channel.answer(answer(first))).toBe(false);
  expect(f.feed(form(1))).toBe(false);expect(f.channel.state).toBe("closed"); // ID reuse closes without sending an ambiguous duplicate
  const disconnected=fixture();disconnected.init();disconnected.feed(form(1));const q=disconnected.channel.pending()[0];
  disconnected.channel.disconnect();expect(disconnected.channel.pending()).toEqual([]);expect(disconnected.channel.answer(answer(q))).toBe(false);
  const uncertain=fixture();uncertain.init();uncertain.feed(form(1));const p=uncertain.channel.pending()[0];uncertain.breakWrite();
  expect(uncertain.channel.answer(answer(p))).toBe(false);expect(uncertain.channel.state).toBe("closed");expect(uncertain.channel.answer(answer(p))).toBe(false);
});

test("duplicate JSON members, malformed UTF-8, oversized/incomplete frames and unsupported negotiation fail closed",()=>{
  for(const frame of [
    new TextEncoder().encode('{"jsonrpc":"2.0","id":1,"id":2,"method":"elicitation/create","params":{}}\n'),
    Uint8Array.of(0xff,10),new Uint8Array(65537).fill(65),
    new TextEncoder().encode('{bad}\n')
  ]){
    const f=fixture();f.init();f.feed(form(3));
    expect(f.channel.feed(frame)).toBe(false);expect(f.channel.state).toBe("closed");expect(f.channel.pending()).toEqual([]);
  }
  const unsupported=fixture();unsupported.channel.initialize();
  expect(unsupported.feed({jsonrpc:"2.0",id:unsupported.wire[0].id,result:{protocolVersion:2,agentInfo:{name:"Fixture"}}})).toBe(false);
  expect(unsupported.channel.state).toBe("closed");
});

test("bounded outstanding requests and total request IDs refuse rather than silently evict authority",()=>{
  const f=fixture();f.init();
  for(let i=1;i<=5;i++)f.feed(form(i));
  expect(f.channel.pending()).toHaveLength(4);
  expect(f.wire.at(-1).error.code).toBe(-32602);
  for(let i=6;i<=256;i++)expect(f.feed({jsonrpc:"2.0",id:i,method:"_unknown"})).toBe(true);
  expect(f.feed({jsonrpc:"2.0",id:257,method:"_unknown"})).toBe(false);
  expect(f.channel.pending()).toEqual([]);
});
