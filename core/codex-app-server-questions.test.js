import {expect,test} from 'bun:test';
import {codexAppServerQuestion,codexAppServerReply} from './codex-app-server-questions.js';
import {questionIdentity} from './questions.js';
const scope={kind:'human-question',owner:'private-owner',threadId:'thread',turnId:'turn',itemId:'item'};
const req={jsonrpc:'2.0',id:4,method:'item/tool/requestUserInput',params:{threadId:'thread',turnId:'turn',itemId:'item',isBlocking:true,
 questions:[{id:'framework',header:'Choice',question:'Which color?',isOther:true,options:[{label:'Blue',description:'Cool'},{label:'Green',description:'Calm'}]},{id:'name',header:'Name',question:'What label?',options:null}]}};
test('structured Codex uses provider IDs, explicit custom values and exact request identity',()=>{
 const binding=codexAppServerQuestion(req,scope,'rev');expect(binding.request.rows.map(x=>x.id)).toEqual(['framework','name']);
 const answer={...questionIdentity(binding.request),answers:[{rowId:'framework',optionIds:['o1']},{rowId:'name',optionIds:[],text:'Sample'}]};
 expect(codexAppServerReply(binding,answer)).toEqual({jsonrpc:'2.0',id:4,result:{answers:{framework:{answers:['Green']},name:{answers:['Sample']}}}});
 expect(codexAppServerReply(binding,{...answer,revision:'stale'})).toBeNull();
 expect(codexAppServerReply(binding,{...answer,answers:[{rowId:'framework',optionIds:['o0','o1']},{rowId:'name',optionIds:[],text:'Sample'}]})).toBeNull();
});
test('no implicit approval classification, secret input or cross-thread request',()=>{
 expect(codexAppServerQuestion(req,{...scope,kind:'approval'},'rev')).toBeNull();
 expect(codexAppServerQuestion(req,{...scope,threadId:'other'},'rev')).toBeNull();
 expect(codexAppServerQuestion({...req,params:{...req.params,questions:[{...req.params.questions[0],isSecret:true}]}},scope,'rev')).toBeNull();
 expect(codexAppServerQuestion({...req,params:{...req.params,isBlocking:false}},scope,'rev').request.mode).toBe('background');
});
