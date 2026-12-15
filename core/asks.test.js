import { expect, test } from "bun:test";
import { codexChoice, codexQuestions, codexOnScreen, codexSteps, words, howAnswered, allow, dismiss, permissionStatus, permissionActivity, requestHash } from "./asks.js";

// request_user_input's arguments as Codex 0.163 logs them (a made-up question)
const ARGS = JSON.stringify({ questions: [
  { header: "Color", id: "color", question: "Which color?", options: [{ label: "Red", description: "Choose red." }, { label: "Blue", description: "Choose blue." }] },
  { header: "Size", id: "size", question: "Which size?", options: [{ label: "Small" }, { label: "Large" }] },
] });
// Codex's picker on its screen, as `hc read` shows it
const SCREEN = [
  "› Ask me two things",
  "",
  "  Question 1/2 (2 unanswered)",
  "  Which color?",
  "",
  "  › 1. Red                Choose red.",
  "    2. Blue               Choose blue.",
  "    3. None of the above  Optionally, add details in notes (tab)",
  "",
  "  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt",
].join("\n");

test("Codex's questions: each with its header and choices", () => {
  const qs = codexQuestions(ARGS);
  expect(qs).toEqual([
    { text: "Which color?", header: "Color", choices: [{ label: "Red", description: "Choose red." }, { label: "Blue", description: "Choose blue." }] },
    { text: "Which size?", header: "Size", choices: [{ label: "Small" }, { label: "Large" }] },
  ]);
  expect(codexQuestions("not json")).toEqual([]);
});

test("its screen counts only at the first question, none answered, with every choice shown", () => {
  const qs = codexQuestions(ARGS);
  expect(codexOnScreen(SCREEN, qs)).toBe(true);
  expect(codexOnScreen(SCREEN.replace("Question 1/2 (2 unanswered)", "Question 2/2 (1 unanswered)"), qs)).toBe(false);
  expect(codexOnScreen(SCREEN.replace("Which color?", "Which colour?"), qs)).toBe(false);
  expect(codexOnScreen("› Ask Codex to do anything", qs)).toBe(false);
});

test("a pick is its number key; words of one's own go in None of the above's notes", () => {
  const qs = codexQuestions(ARGS);
  expect(codexSteps(qs, ["Blue", "Small"])).toEqual([{ keys: ["2"] }, { keys: ["1"] }]);
  expect(codexSteps(qs, ["Red", "Medium, please"])).toEqual([{ keys: ["1"] }, { keys: ["down", "down", "tab"] }, { paste: "Medium, please" }]);
  expect(codexSteps(qs, ["Red"])).toBeNull();
  // the card shows "SQLite (Recommended)" as "SQLite" with its tag: either is that choice
  const rec = [{ text: "Which?", header: "", choices: [{ label: "SQLite (Recommended)" }, { label: "Postgres" }] }];
  expect(codexSteps(rec, ["SQLite"])).toEqual([{ keys: ["1"] }]);
  expect(codexChoice(rec[0].choices[0])).toEqual({ label: "SQLite", recommended: true });
  expect(codexSteps(qs, ["Red", " "])).toBeNull();
  // a tenth choice has no number key: down to it and Enter
  const many = [{ text: "Which?", header: "", choices: Array.from({ length: 11 }, (_, i) => ({ label: `C${i}` })) }];
  expect(codexSteps(many, ["C10"])).toEqual([{ keys: [...Array(10).fill("down"), "enter"] }]);
});

test("a Codex approval reads as Claude's: its command, allowed or dismissed in the chat", () => {
  // Codex's PermissionRequest hook input (0.163): Bash with the command and Codex's reason
  const w = words({ tool_name: "Bash", tool_input: { command: "touch made.txt", description: "Allow creating made.txt?" }, cwd: "/tmp/x", turn_id: "t1" });
  expect(w).toMatchObject({ kind: "permission", title: "Run: touch made.txt", detail: "Allow creating made.txt?\ntouch made.txt" });
  expect(howAnswered({ words: w }, allow(), "on the web")).toBe("Allowed on the web");
  expect(howAnswered({ words: w }, dismiss("permission"), "on the web")).toBe("Dismissed on the web");
  // Codex refuses an answer that rewrites its input: a permission's allow has none
  expect(JSON.parse(allow()).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
});

test('permission statuses require exact request binding and never expose arbitrary metadata', () => {
  const req = {tool_name:'Bash',tool_input:{command:'git status'}}, metadata = {version:1,request_hash:requestHash(req),state:'assistant',reviewer:'feature',delivery:'sent',expires:Date.now()/1000+300,token:'private-ticket',reason:'private payload'};
  expect(permissionStatus(req,metadata)).toEqual({state:'assistant',text:'Waiting for Feature Assistant review',detail:'Review request sent; Assistant acknowledgment not confirmed. You can decide here.',attention:false,expires:metadata.expires});
  expect(permissionStatus({...req,tool_input:{command:'git push'}},metadata).state).toBe('unknown');
  for (const v of [undefined,'{bad', {...metadata,version:2}, {...metadata,state:'made-up'}]) expect(permissionStatus(req,v).state).toBe('unknown');
  expect(permissionStatus(req,{...metadata,state:'person',reason:'review-expired'})).toMatchObject({attention:true,detail:'Assistant review expired. You can decide or ask again.'});
  expect(permissionStatus(req,{...metadata,state:'person',reason:'pipeline-stage',stage:1}).detail).toBe('Command 2 needs an allow rule. Every component command must be allowed, including conditional branches.');
  expect(permissionStatus(req,{...metadata,state:'person',reason:'pipeline-stage',stage:'private'}).detail).toBe('You can decide here.');
  for (const tool_name of ['AskUserQuestion','ExitPlanMode','request_user_input']) {
    expect(permissionStatus({...req,tool_name},metadata)).toBeUndefined();
  }
});

test('request-bound checking has a finite display lifetime and never asserts a decision', () => {
  const req={tool_name:'FictionalRead',tool_input:{label:'sample'}}, base={version:1,request_hash:requestHash(req),state:'checking'};
  const active={...base,expires:Date.now()/1000+15};
  expect(permissionStatus(req,active)).toMatchObject({state:'checking',attention:false});
  for(const invalid of [{...active,expires:1},{...active,expires:'later'},{...active,expires:Date.now()/1000+60},{...active,request_hash:'wrong'}])
    expect(permissionStatus(req,invalid)).toMatchObject({state:'unknown',attention:true});
  expect(permissionStatus({...req,session_id:'different'},active)).toMatchObject({state:'unknown',attention:true});
  expect(permissionStatus(req,{...active,state:'person',reason:'manual'})).toMatchObject({state:'person',attention:true});
  // Legacy markers without a verified deadline never suppress attention.
  expect(permissionStatus(req,base)).toMatchObject({state:'unknown',attention:true});
});

test('native JS and Python bind nested Unicode and numeric request values identically', () => {
  const req = {session_id:'test',tool_name:'mcp__test__action',tool_input:{z:[1,1.0,-0,1e-7,1e21,true,null,'é 🧪'], '10':'ten', '2':'two'}};
  const out = Bun.spawnSync(['python3','-c', 'import sys,json;sys.path.insert(0,"mods/tasks/bin");from herdr_task.approvals import status_key;print(status_key(json.loads(sys.stdin.read())))'],{stdin:Buffer.from(JSON.stringify(req))});
  expect(out.exitCode).toBe(0); expect(requestHash(req)).toBe(out.stdout.toString().trim());
});

test('only a bounded request-bound Assistant ask rationale reaches permission details', () => {
 const req={tool_name:'Bash',tool_input:{command:'git status'}},v={version:1,request_hash:requestHash(req),state:'person',reason:'assistant-asked',review_reason:'The destination is outside the project. Please choose.'};
 expect(permissionStatus(req,v)).toMatchObject({attention:true,detail:'Assistant asks you: '+v.review_reason});
 for(const review_reason of ['',null,{},'x'.repeat(401),'private\ntraceback'])expect(permissionStatus(req,{...v,review_reason}).detail).toBe('Assistant asked you to decide.');
 expect(permissionStatus(req,{...v,reason:'no-rule'}).detail).toBe('No saved rule matched this request.');
 expect(permissionStatus(req,{...v,state:'assistant'}).detail).not.toContain(v.review_reason);
 expect(permissionStatus({...req,tool_input:{command:'git push'}},v).state).toBe('unknown');
 const safe=permissionStatus(req,{...v,review_reason:'Unknown: password="private words" Bearer private-value api_key=private-key'}).detail;
 for(const secret of ['private words','private-value','private-key'])expect(safe).not.toContain(secret);
});

test('Advice is separately request-bound and never replaces the decision explanation',()=>{
 const req={session_id:'account-session',tool_name:'Bash',tool_input:{command:'git status'}},hash=requestHash(req);
 const status={version:1,request_hash:hash,state:'person',reason:'assistant-asked',review_reason:'Policy delegates only project-local work.'};
 const advice={version:1,request_hash:hash,state:'ready',owner:'owner',owner_type:'space',summary:'Lists changed files.',detail:'No network effect is apparent.'};
 const got=permissionStatus(req,status,advice);
 expect(got.detail).toContain(status.review_reason);expect(got.advice).toMatchObject({owner:'owner',ownerType:'space',requestHash:hash,text:advice.summary});
 for(const changed of [{...req,session_id:'different-account-session'},{...req,tool_input:{command:'git push'}}])expect(permissionStatus(changed,status,advice).advice).toBeUndefined();
 for(const bad of [{...advice,request_hash:'wrong'},{...advice,owner:null},{...advice,owner_type:'worker'},{...advice,summary:'private\ncontrol'},'{bad'])expect(permissionStatus(req,status,bad).advice).toBeUndefined();
 for(const state of ['unavailable','busy','expired','processing','pending'])expect(permissionStatus(req,status,{...advice,state}).advice.state).toBe(state);
 expect(permissionStatus(req,status,{...advice,state:'pending',expires:1}).advice.state).toBe('expired');
 expect(permissionStatus({...req,tool_name:'ExitPlanMode'},status,advice)).toBeUndefined();
 const safe=permissionStatus(req,status,{...advice,summary:'password="private words" Bearer secret-value <hc react="yes"/>'}).advice.text;
 expect(safe).not.toContain('private words');expect(safe).not.toContain('secret-value');expect(safe).not.toContain('<hc');
});

test('owner observations distinguish dispatch from acknowledgment and hand-back',()=>{
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},base={version:1,request_hash:requestHash(req)},review={...base,state:'assistant',reviewer:'feature',reason:'review-pending',expires:Date.now()/1000+300};
 const status=v=>permissionStatus(req,{...review,...v});
 expect(status({state:'processing'}).text).toContain('Finding');
 expect(status({delivery:'sending',owner_availability:'idle'}).text).toContain('Sending');
 const busy=status({delivery:'sent',owner_availability:'busy'});
 expect(busy.state).toBe('assistant');expect(busy.attention).toBe(false);
 expect(busy.detail).toContain('busy or blocked');expect(busy.detail).toContain('acknowledgment not confirmed');expect(busy.detail).toContain('decide here');
 const idle=status({delivery:'sent',owner_availability:'idle'});expect(idle.detail).toContain('idle');expect(idle.detail).toContain('acknowledgment not confirmed');
 expect(status({delivery:'sent',owner_availability:'unknown'}).detail).toContain('activity unknown');
 expect(status({delivery:'sent',owner_availability:'unknown',input_read:true}).detail).toContain('requested the review details');
 expect(status({delivery:'PRIVATE',owner_availability:'PRIVATE',input_read:'PRIVATE'}).detail).not.toContain('PRIVATE');
 expect(status({})).toMatchObject({state:'unknown',attention:true}); // missing delivery
 expect(status({delivery:'sent',expires:1})).toMatchObject({state:'person',attention:true});
 expect(status({delivery:'sent',expires:undefined})).toMatchObject({state:'unknown',attention:true});
 expect(status({delivery:'failed'})).toMatchObject({state:'unknown',attention:true});
 for(const [reason,delivery,part] of [['review-unavailable','not-sent','No other compatible'],['review-unavailable','failed','delivery'],['review-unavailable','sent','unavailable'],['review-expired','sent','expired'],['assistant-asked','sent','Assistant asks you:']]){
  const v=status({state:'person',reason,delivery,review_reason:'The target is unknown.'});
  expect(v.state).toBe('person');expect(v.attention).toBe(true);expect(v.detail).toContain(part);
 }
});

test('independent review displays queued, starting and verified running activity without inferring a decision',()=>{
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},expires=Date.now()/1000+120;
 const base={version:1,request_hash:requestHash(req),reviewer:'independent',reason:'review-pending',expires};
 for(const [state,delivery] of [['processing','not-sent'],['processing',undefined],['assistant','sending'],['assistant','sent']]){
  const metadata={...base,state,delivery,token:'private-ticket',context:'private context',owner_availability:'busy'};
  const status=permissionStatus(req,metadata);
  expect(status).toMatchObject({state:'assistant',attention:false,expires});
  expect(status.text).toBe(delivery==='sent'?'Waiting for independent review':'Preparing independent review…');
  expect(status.detail).toContain(delivery==='sent'?'start confirmed':'start is not confirmed');
  expect(JSON.stringify(status)).not.toMatch(/private|owning Assistant|Owner last/);
  expect(permissionActivity(status)).toBe(true);
  expect(permissionActivity(status,true)).toBe(false);expect(permissionActivity(status,false,true)).toBe(false);
 }
 const live={...base,state:'assistant',delivery:'sent'};
 for(const bad of [{...live,delivery:'unknown'},{...live,delivery:undefined},{...live,expires:undefined},{...live,expires:Date.now()/1000+900},{...live,request_hash:'wrong'}]){
  const status=permissionStatus(req,bad);expect(status).toMatchObject({attention:true,state:'unknown'});expect(permissionActivity(status)).toBe(false);
 }
 const expired=permissionStatus(req,{...live,expires:Date.now()/1000-1});
 expect(expired).toMatchObject({state:'person',attention:true});expect(expired.detail).toContain('Independent review expired');
 expect(permissionActivity(expired)).toBe(false);
 expect(permissionStatus({...req,tool_input:{file_path:'another.txt'}},live).state).toBe('unknown');
 for(const tool_name of ['AskUserQuestion','ExitPlanMode','request_user_input']) expect(permissionStatus({...req,tool_name},live)).toBeUndefined();
});

test('independent reviewer hand-back and bounded failure reasons restore attention and never expose private details',()=>{
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},base={version:1,request_hash:requestHash(req),state:'person',reviewer:'independent'};
 const status=v=>permissionStatus(req,{...base,...v});
 const asked=status({reason:'assistant-asked',review_reason:'The target is unknown. password=private-value'});
 expect(asked).toMatchObject({state:'person',attention:true});expect(asked.detail).toContain('Independent reviewer asks you: The target is unknown.');expect(asked.detail).not.toContain('private-value');
 for(const [reason,part] of [['assistant-asked','asked you to decide'],['review-expired','Independent review expired'],['review-unavailable','Reviewer settings'],['review-capacity','capacity'],['review-worker-blocked','became blocked'],['review-worker-ended','ended without'],['review-invalid-result','could not be verified'],['review-observation-unavailable','could not be verified'],['policy-changed','policy changed'],['rule-denied','saved deny'],['policy-error','could not be read']]){
  const fallback=status({reason,delivery:'not-sent',review_reason:'x'.repeat(401),detail:'private-error'});
  expect(fallback).toMatchObject({state:'person',attention:true});expect(fallback.detail).toContain(part);expect(JSON.stringify(fallback)).not.toMatch(/private-error|owning Assistant/);expect(permissionActivity(fallback)).toBe(false);
 }
 expect(status({reason:'private-error'}).detail).toBe('You can decide here.');
 const legacy=status({reviewer:'space',reason:'review-unavailable',delivery:'not-sent'});
 expect(legacy.detail).toContain('owning Assistant');
});

test('Advice exposes busy, unavailable, delivery failure, waiting and actual result independently',()=>{
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},base={version:1,request_hash:requestHash(req)},review={...base,state:'person',reason:'manual'};
 const status=v=>permissionStatus(req,review,{...base,owner_type:'feature',owner:'fixture',...v});
 const cases=[
  [{state:'processing'},'Finding'],[{state:'pending',delivery:'sending'},'Sending'],
  [{state:'pending',delivery:'sent'},'acknowledgment not confirmed'],[{state:'pending',delivery:'sent',input_read:true},'requested the advice details'],
  [{state:'busy',delivery:'not-sent',owner_availability:'busy'},'not sent'],[{state:'unavailable',delivery:'not-sent',owner_availability:'unknown'},'activity unknown'],
  [{state:'unavailable',delivery:'not-sent',owner_availability:'unavailable'},'No other compatible'],[{state:'unavailable',delivery:'failed'},'delivery'],
  [{state:'pending',delivery:'sent',expires:1},'timed out'],[{state:'ready',summary:'Reads a file.'},'Reads a file.'],
  [{state:'pending'},'not confirmed'],
 ];
 for(const [v,part] of cases){const got=status(v);expect(got.advice.text).toContain(part);expect(got.state).toBe('person');expect(got.detail).toBe('Ask me mode is on.');expect(got.advice.note).toContain('Advice only');}
 expect(status({state:'unavailable',delivery:'failed'}).advice.state).toBe('failed');
 expect(status({state:'pending',delivery:'PRIVATE',owner_availability:'PRIVATE',input_read:'PRIVATE'}).advice.text).not.toContain('PRIVATE');
});

test('unresolved deny and partial-rule explanations remain request-bound and preserve hand-back advice',()=>{
 const req={tool_name:'Bash',tool_input:{command:'tail "$FILE"'}},hash=requestHash(req);
 const status={version:1,request_hash:hash,state:'person',reason:'assistant-asked',review_reason:'The target is outside this project.'};
 const result=permissionStatus(req,{...status,rule_note:'deny-uncertain'});
 expect(result.detail).toContain('Assistant asks you: The target is outside this project.');
 expect(result.detail).toContain('may match a saved deny');
 expect(permissionStatus(req,{...status,rule_note:'arbitrary input'}).detail).not.toContain('arbitrary input');
 expect(permissionStatus(req,{...status,reason:'rule-partial',review_reason:''}).detail).toContain('future matches');
 expect(permissionStatus({...req,session_id:'changed'},status).state).toBe('unknown');
});

test('independent advice is exact-id and payload bound, has explicit failure and leaves the decision separate',()=>{
 const req={tool_name:'Bash',tool_input:{command:'git status --short'},session_id:'fixture'};
 const id='fixture.1.2', hash=requestHash(req), status={version:1,request_hash:hash,state:'person',reason:'assistant-asked',review_reason:'The target needs your choice.'};
 const base={version:1,request_hash:hash,request_id:id,source:'worker',attempt:'a'.repeat(32),expires:Date.now()/1000+14};
 const result={...base,state:'ready',summary:'Lists changed files.',detail:'Risks: Unknown executable. Unknowns: Operands omitted. Recommendation: Check the card.'};
 const got=permissionStatus(req,status,result,id);
 expect(got.advice).toMatchObject({state:'ready',source:'worker',attempt:base.attempt,requestHash:hash,text:result.summary,detail:result.detail});
 expect(got.advice.owner).toBeUndefined();
 expect(got.detail).toContain(status.review_reason);
 expect(got.advice.note).toContain('redacted');
 for(const invalid of [{...result,request_id:'other'}, {...result,request_hash:'other'}, {...result,attempt:'not-an-attempt'}, {...result,detail:''}])
  expect(permissionStatus(req,status,invalid,id).advice).toBeUndefined();
 expect(permissionStatus(req,status,result,'other').advice).toBeUndefined();
 expect(permissionStatus({...req,session_id:'replacement'},status,result,id).advice).toBeUndefined();
 for(const [state,text] of [['pending','Advice worker'],['busy','busy'],['unavailable','Could not start'],['cancelled','cancelled'],['failed','usable explanation'],['expired','timed out']]){
  const v=permissionStatus(req,status,{...base,state},id);
  expect(v.advice.text).toContain(text);expect(v.state).toBe('person');
 }
 expect(permissionStatus(req,status,{...base,state:'pending',expires:1},id).advice.state).toBe('expired');
 // Older attempt metadata stays readable without pretending it launched a worker.
 const legacy=permissionStatus(req,status,{...base,source:'independent',state:'pending'},id).advice;
 expect(legacy.source).toBe('independent');expect(legacy.text).not.toContain('worker');
});

test('Advice stage and failure presentation uses only finite exact-request metadata',()=>{
 const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},id='synthetic.1.1',base={version:1,request_hash:requestHash(req)},review={...base,state:'person',reason:'manual'};
 const advice={...base,source:'worker',request_id:id,attempt:'a'.repeat(32),expires:Date.now()/1000+180};
 const cases=[
  ['processing',{stage:'queued'},'admitted'],['processing',{stage:'starting'},'Starting'],
  ['pending',{stage:'waiting'},'start confirmed'],['pending',{stage:'attaching'},'verified reply'],['pending',{stage:'observation-unavailable'},'status unavailable'],
  ['busy',{reason:'admission-busy'},'not admitted'],['busy',{reason:'admission-unavailable'},'could not be verified'],['busy',{reason:'capacity'},'slots'],
  ['unavailable',{reason:'worker-setup'},'setup unavailable'],['unavailable',{reason:'launch-unconfirmed'},'start not confirmed'],
  ['failed',{reason:'worker-blocked'},'blocked'],['failed',{reason:'worker-ended'},'ended'],['failed',{reason:'invalid-result'},'could not be verified'],
  ['cancelled',{},'cleanup may still be pending'],['expired',{},'timed out'],
 ];
 for(const [state,extra,part] of cases){const got=permissionStatus(req,review,{...advice,state,...extra},id);expect(got.advice.text).toContain(part);expect(got.state).toBe('person');}
 const unknown=permissionStatus(req,review,{...advice,state:'pending',stage:'PRIVATE',reason:'PRIVATE'},id);
 expect(unknown.advice.text).not.toContain('PRIVATE');
 expect(permissionStatus(req,review,{...advice,state:'pending',request_id:'replaced'},id).advice).toBeUndefined();
});
