import {expect,test} from "bun:test";
import {normalizeQuestionRequest,validateQuestionAnswer,legacyQuestionAnswer,legacyAnswerText,claudeQuestionRows,legacyQuestionCompatible} from "./questions.js";
import {words,answers,codexQuestions,permissionStatus} from "./asks.js";
import {asyncQuestions} from "./codex-questions.js";

const identity={owner:"owner",session:"session",requestId:"req",revision:"r1"};
const rows=[{id:"one",text:"Which?",header:"Title",selection:"multiple",allowCustom:true,secret:false,
 options:[{id:"a",label:"Alpha"},{id:"b",label:"Beta"}]},
 {id:"two",text:"Details?",header:"",selection:"text",allowCustom:true,secret:false,options:[]}];
const request=()=>normalizeQuestionRequest({...identity,mode:"blocking",rows});
const answer={...identity,answers:[{rowId:"one",optionIds:["a","b"]},{rowId:"two",optionIds:[],text:"Details"}]};

test("common form binds every answer to owner/session/request/revision, exact row and option IDs",()=>{
 const q=request();expect(q.kind).toBe("question");
 expect(validateQuestionAnswer(q,answer)).toEqual(answer);
 for(const k of Object.keys(identity))expect(validateQuestionAnswer(q,{...answer,[k]:"changed"})).toBeNull();
 for(const bad of [[],[answer.answers[0],answer.answers[0]],[{rowId:"one",optionIds:["a","bad"]},answer.answers[1]],
  [{rowId:"one",optionIds:["a","a"]},answer.answers[1]],[{rowId:"one",optionIds:["a"],text:"mixed"},answer.answers[1]]])
  expect(validateQuestionAnswer(q,{...answer,answers:bad})).toBeNull();
 expect(normalizeQuestionRequest({...identity,mode:"permission",rows})).toBeNull();
 expect(normalizeQuestionRequest({...identity,mode:"background",rows:[rows[0],rows[0]]})).toBeNull();
});
test("legacy answers reject malformed index/card selections without losing multi/custom semantics",()=>{
 const q=normalizeQuestionRequest({...identity,mode:"blocking",rows:[rows[0]]});
 const got=legacyQuestionAnswer(q,{choices:[0,1]});
 expect(legacyAnswerText(q,got)).toEqual(["Alpha, Beta"]);
 for(const body of [{choices:[0,99]},{choices:[0,0]},{choice:1.1},{choices:[]},{other:" "}])expect(legacyQuestionAnswer(q,body)).toBeNull();
 expect(legacyAnswerText(q,legacyQuestionAnswer(q,{other:"A custom answer"}))).toEqual(["A custom answer"]);
});
test("secret rows normalize but never accept or project values; malformed questions are never permissions",()=>{
 const secret={...rows[1],secret:true},q=normalizeQuestionRequest({...identity,mode:"blocking",rows:[secret]});
 expect(q.rows[0].secret).toBe(true);
 expect(validateQuestionAnswer(q,{...identity,answers:[{rowId:"two",optionIds:[],text:"fixture-secret"}]})).toBeNull();
 const req={tool_name:"AskUserQuestion",tool_input:{questions:[{question:"Secret prompt fixture",isSecret:true}]}};
 expect(words(req)).toMatchObject({kind:"questions",terminalOnly:true,questions:[]});
 expect(JSON.stringify(words(req))).not.toContain("Secret prompt fixture");
 expect(permissionStatus(req,null)).toBeUndefined();
 expect(()=>answers(req,{"Secret prompt fixture":"private-fixture"})).toThrow();
 expect(codexQuestions({questions:[{question:"Secret",isSecret:true}]})).toEqual([]);
 expect(asyncQuestions({questions:[{title:"Secret",isSecret:true},{title:"Ordinary?"}]},"call")[0].questionItemId).toBe('["request_user_input_async","call",1]');
 expect(words({tool_name:"request_user_input",tool_input:{questions:[]}}).kind).toBe("questions");
});
test("duplicate Claude text and ambiguous legacy labels cannot produce an answerable map",()=>{
 const questions=[{question:"Same?",options:["A"]},{question:"Same?",options:["B"]}];
 expect(legacyQuestionCompatible(claudeQuestionRows({questions}),"claude")).toBe(false);
 expect(words({tool_name:"AskUserQuestion",tool_input:{questions}}).terminalOnly).toBe(true);
 expect(codexQuestions({questions:[{question:"Which?",options:["A","A (Recommended)"]}]})).toEqual([]);
});
