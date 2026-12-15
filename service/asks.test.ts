import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestHash } from "../core/asks.js";

// a throwaway app home: never the real data/chat-asks
const home = mkdtempSync(join(tmpdir(), "shep-asks-"));
process.env.HERDR_APP_HOME = home;
const dir = join(home, "data", "chat-asks");
for (const d of ["req", "ans", "end", "open"]) mkdirSync(join(dir, d), { recursive: true });
const { Asks } = await import("./asks.ts");
const { Compat } = await import("./compat.ts");

const put = (id: string, req: unknown) => writeFileSync(join(dir, "req", `${id}.json`), JSON.stringify(req));

test("an already visible permission learns who is reviewing it, then why it needs the person", async () => {
  const id = "status.1700000000.1", req = { tool_input: { command: "git status" }, tool_name: "Bash" };
  put(id, req);
  const asks = new Asks(), compat = new Compat();
  let changes = 0; asks.on(() => changes++);
  const status = (state: string, reason = "", reviewer = "") => writeFileSync(join(dir, "req", `${id}.status`), JSON.stringify({
    version: 1, request_hash: requestHash(req), state, reason, reviewer, ...(state==="checking"?{expires:Date.now()/1000+15}:state==="assistant"?{expires:Date.now()/1000+300,delivery:"sent"}:{}),
  }));
  status("checking"); await (asks as any).read();
  expect((compat.question(asks.of("status")[0], "test") as any).approval?.text).toBe("Checking saved rules…");
  status("assistant", "", "feature"); await (asks as any).read();
  expect((compat.question(asks.of("status")[0], "test") as any).approval?.text).toBe("Waiting for Feature Assistant review");
  status("person", "assistant-asked"); await (asks as any).read();
  expect((compat.question(asks.of("status")[0], "test") as any).approval).toMatchObject({ text: "Waiting for your decision", detail: "Assistant asked you to decide." });
  expect(changes).toBe(3);
  writeFileSync(join(dir, "ans", `${id}.json`), "{}"); await (asks as any).read();
  expect(asks.of("status")).toEqual([]);
});

test("a permission becomes a card, and Allow answers the hook as the window's card does", async () => {
  put("t5.100.1", { tool_name: "Bash", tool_input: { command: "npm test", description: "Run the tests" }, cwd: "/x" });
  const asks = new Asks();
  await (asks as any).read();
  expect(asks.of("t5").length).toBe(1);
  const q = new Compat().question(asks.of("t5")[0], "p:sp1");
  expect(q).toMatchObject({ title: "Run: npm test", kind: "Question", choices: [{ label: "Allow" }, { label: "Deny" }] });
  await asks.answer("t5.100.1", { choice: 0 });
  expect(JSON.parse(readFileSync(join(dir, "ans", "t5.100.1.json"), "utf8")).hookSpecificOutput.decision.behavior).toBe("allow");
  expect(readFileSync(join(dir, "end", "t5.100.1"), "utf8")).toBe("Allowed on the web\n");
  expect(asks.of("t5").length).toBe(0);
});

test("a question's pick goes back as its answer; a plan sent back says why", async () => {
  put("t6.100.1", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which color?", header: "Color", options: [{ label: "Red (Recommended)" }, { label: "Blue" }] }] } });
  put("t7.100.1", { tool_name: "ExitPlanMode", tool_input: { plan: "1. Do it" } });
  const asks = new Asks();
  await (asks as any).read();
  const q = new Compat().question(asks.of("t6")[0], "x/worker");
  expect(q.choices.map((c) => c.label)).toEqual(["Red", "Blue"]);
  await asks.answer("t6.100.1", { revision:asks.open.get("t6.100.1")?.questionRevision, choice: 1 });
  const a = JSON.parse(readFileSync(join(dir, "ans", "t6.100.1.json"), "utf8"));
  expect(a.hookSpecificOutput.decision.updatedInput.answers).toEqual({ "Which color?": "Blue" });
  await asks.answer("t7.100.1", { choice: 1 });
  const p = JSON.parse(readFileSync(join(dir, "ans", "t7.100.1.json"), "utf8"));
  expect(p.hookSpecificOutput.decision).toMatchObject({ behavior: "deny" });
  await expect(asks.answer("t7.100.1", { choice: 0 })).rejects.toThrow();
  expect(existsSync(join(dir, "end", "t7.100.1"))).toBe(true);
});

test("a same-payload replacement question has a distinct revision and no old answer authority",async()=>{
 const id="question-replaced.1700000000.2",req={tool_name:"AskUserQuestion",session_id:"fixture",tool_input:{questions:[{question:"Which?",options:["One","Two"]}]}};
 put(id,req);const asks=new Asks();await (asks as any).read();
 const old=asks.open.get(id)!;
 expect(old.question?.revision).toBe(old.questionRevision);
 renameSync(join(dir,"req",id+".json"),join(dir,"req",id+".old"));put(id,req);
 await expect(asks.answer(id,{revision:old.questionRevision,choice:0})).rejects.toThrow("changed");
 await (asks as any).read();const current=asks.open.get(id)!;
 expect(current.questionRevision).not.toBe(old.questionRevision);
 await expect(asks.answer(id,{revision:old.questionRevision,choice:0})).rejects.toThrow("changed");
 await expect(asks.answer(id,{revision:current.questionRevision,choices:[0,1]})).rejects.toThrow("valid");
 expect(existsSync(join(dir,"ans",id+".json"))).toBe(false);
 await asks.answer(id,{revision:current.questionRevision,choice:0});
 expect(JSON.parse(readFileSync(join(dir,"ans",id+".json"),"utf8")).hookSpecificOutput.decision.updatedInput.answers).toEqual({"Which?":"One"});
});
test("secret question projects only Terminal and cannot persist any supplied answer",async()=>{
 const id="secret-question.1700000000.1";put(id,{tool_name:"AskUserQuestion",tool_input:{questions:[{question:"Synthetic secret prompt",isSecret:true}]}});
 const asks=new Asks();await (asks as any).read();const a=asks.open.get(id)!;
 const q=new Compat().question(a,"fixture");
 expect(q).toMatchObject({terminalOnly:true,choices:[]});expect(JSON.stringify(q)).not.toContain("Synthetic secret prompt");
 await expect(asks.answer(id,{revision:a.questionRevision,other:"fictional-answer"})).rejects.toThrow("Terminal");
 expect(existsSync(join(dir,"ans",id+".json"))).toBe(false);
 await asks.answer(id,{revision:a.questionRevision,terminal:true});
 expect(readFileSync(join(dir,"ans",id+".json"),"utf8")).toBe("");
});

test("several questions: one card with a part for each, answered all at once in order", async () => {
  put("t9.100.1", { tool_name: "AskUserQuestion", tool_input: { questions: [
    { question: "Which color?", header: "Color", options: [{ label: "Red (Recommended)" }, { label: "Blue" }] },
    { question: "Which sizes?", header: "Size", multiSelect: true, options: [{ label: "S" }, { label: "M" }] }] } });
  const asks = new Asks();
  await (asks as any).read();
  const q = new Compat().question(asks.of("t9")[0], "p:sp1");
  expect(q).toMatchObject({ title: "2 questions", parts: [{ title: "Which color?", header: "Color", choices: [{ label: "Red", recommended: true }, { label: "Blue" }] }, { title: "Which sizes?", multi: true }] });
  await expect(asks.answer("t9.100.1", { revision:asks.open.get("t9.100.1")?.questionRevision, answers: ["Red"] })).rejects.toThrow();
  await asks.answer("t9.100.1", { revision:asks.open.get("t9.100.1")?.questionRevision, answers: ["Red", "S, M"] });
  const out = JSON.parse(readFileSync(join(dir, "ans", "t9.100.1.json"), "utf8")).hookSpecificOutput.decision;
  expect(out.updatedInput.answers).toEqual({ "Which color?": "Red", "Which sizes?": "S, M" });
});

// GitHub #573: a card closed without an answer, as Esc in Claude's prompt; Claude hears it was declined and goes on.
test("Dismiss closes a question, a permission or a plan without an answer, and says so", async () => {
  put("t40.100.1", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Rerun CI?", header: "CI", options: [{ label: "Yes" }, { label: "No" }] }] } });
  put("t41.100.1", { tool_name: "Bash", tool_input: { command: "rm -rf build" } });
  put("t42.100.1", { tool_name: "ExitPlanMode", tool_input: { plan: "1. Do it" } });
  const asks = new Asks();
  await (asks as any).read();
  const said: Record<string, string> = {};
  for (const id of ["t40.100.1", "t41.100.1", "t42.100.1"]) {
    await asks.answer(id, { revision:asks.open.get(id)?.questionRevision,dismiss: true });
    const d = JSON.parse(readFileSync(join(dir, "ans", `${id}.json`), "utf8")).hookSpecificOutput.decision;
    expect(d.behavior).toBe("deny");
    expect(d.updatedInput).toBeUndefined();
    expect(d.interrupt).toBeUndefined();
    said[id] = d.message;
    expect(readFileSync(join(dir, "end", id), "utf8")).toBe("Dismissed on the web\n");
  }
  expect(said["t40.100.1"]).toMatch(/dismissed.*carry on/i);
  expect(said["t41.100.1"]).toMatch(/dismissed.*don't do it/i);
  expect(said["t42.100.1"]).toMatch(/dismissed.*plan isn't approved/i);
  for (const t of ["t40", "t41", "t42"]) expect(asks.of(t).length).toBe(0);
  expect(asks.endsOf("t41").at(-1)?.how).toBe("Dismissed on the web");
});

// The web served from another machine than the agent's: its asks wait in its own machine's data/chat-asks, read and
// answered through herdr-core's link (machine.exec there; here a sh on a second throwaway home).
test("another machine's ask: a card here, answered there", async () => {
  const there = mkdtempSync(join(tmpdir(), "shep-asks-m3-"));
  const td = join(there, "data", "chat-asks");
  for (const d of ["req", "ans", "end"]) mkdirSync(join(td, d), { recursive: true });
  writeFileSync(join(td, "req", "t12.1700000000.7.json"), JSON.stringify({ tool_name: "Bash", tool_input: { command: "npm\ttest", description: "Run\nthe tests" } }));
  utimesSync(join(td,"req","t12.1700000000.7.json"),1700000000,1700000000);
  const calls: any[] = [];
  const hub: any = {
    async call(method: string, p: any) {
      calls.push({ method, ...p });
      if(method==="machine.list")return {machines:[{name:"m3",id:"fixture-m3",state:"connected",session:"fixture"}]};
      const r = Bun.spawnSync(p.argv, { env: { ...process.env, HERDR_APP_HOME: there }, stdin: p.input ? Buffer.from(p.input, "base64") : "ignore" });
      return { code: r.exitCode, stdout: Buffer.from(r.stdout).toString("base64") };
    },
  };
  const asks = new Asks();
  Object.assign(asks,{hub,watched:()=>["m3/t12"]});
  await (asks as any).poll();
  const [a] = asks.of("m3/t12");
  expect(a).toMatchObject({ id: "m3/t12.1700000000.7", machine: "m3", local: "t12.1700000000.7" });
  expect(a.req.tool_input.command).toBe("npm\ttest");
  expect(a.approval.state).toBe('unknown');
  let updates=0;asks.on(()=>updates++);
  writeFileSync(join(td,'req','t12.1700000000.7.status'),JSON.stringify({version:1,request_hash:requestHash(a.req),state:'assistant',reviewer:'space',expires:Date.now()/1000+300,delivery:'sent',token:'must-not-travel'}));
  await (asks as any).poll();expect(asks.of('m3/t12')[0].approval.text).toBe('Waiting for Space Assistant review');expect(updates).toBe(1);
  expect(JSON.stringify(new Compat().question(asks.of('m3/t12')[0],'remote'))).not.toContain('must-not-travel');
  expect(calls.find(c=>c.method==="machine.exec")).toMatchObject({ method: "machine.exec", on: "m3" });
  // what is open here stays across a read of this machine's own
  await (asks as any).read();
  expect(asks.of("m3/t12").length).toBe(1);
  await asks.answer(a.id, { choice: 0 });
  expect(JSON.parse(readFileSync(join(td, "ans", "t12.1700000000.7.json"), "utf8")).hookSpecificOutput.decision.behavior).toBe("allow");
  expect(readFileSync(join(td, "end", "t12.1700000000.7"), "utf8")).toBe("Allowed on the web\n");
  expect(asks.of("m3/t12").length).toBe(0);
  expect(asks.endsOf("m3/t12")[0]).toMatchObject({ how: "Allowed on the web" });
});

test('a stale or answered permission cannot overwrite another decision',async()=>{
 const id='race.1700000000.1',req={tool_name:'Bash',tool_input:{command:'git status'}};put(id,req);
 const asks=new Asks();await (asks as any).read();put(id,{...req,tool_input:{command:'git push'}});
 await expect(asks.answer(id,{choice:0})).rejects.toThrow('changed or closed');expect(existsSync(join(dir,'ans',id+'.json'))).toBe(false);
 put(id,req);await (asks as any).read();writeFileSync(join(dir,'ans',id+'.json'),JSON.stringify({hookSpecificOutput:{decision:{behavior:'deny'}}}));
 await expect(asks.answer(id,{choice:0})).rejects.toThrow();expect(JSON.parse(readFileSync(join(dir,'ans',id+'.json'),'utf8')).hookSpecificOutput.decision.behavior).toBe('deny');
});

test('web Advice dispatch preserves a pending card and rejects changed remote and closed requests',async()=>{
 const id='advice.1700000000.1',req={tool_name:'Bash',tool_input:{command:'git status'}};put(id,req);
 const asks=new Asks();await (asks as any).read();const calls:string[][]=[];
 const run=async(argv:string[])=>{calls.push(argv);return{code:0}};
 await asks.information(id,requestHash(req),'advice',run);
 expect(calls[0]).toEqual(['python3',join(home,'mods/chat/approval-policy.py'),'advice','--request',join(dir,'req',id+'.json'),'--terminal','advice','--hash',requestHash(req)]);
 expect(asks.of('advice')).toHaveLength(1);expect(existsSync(join(dir,'ans',id+'.json'))).toBe(false);
 await expect(asks.information(id,'stale','advice',run)).rejects.toThrow('changed or closed');
 put(id,{...req,tool_input:{command:'git push'}});await expect(asks.information(id,requestHash(req),'advice',run)).rejects.toThrow('changed or closed');
 asks.open.get(id)!.machine='other';await expect(asks.information(id,requestHash(req),'advice',run)).rejects.toThrow('local');
 delete asks.open.get(id)!.machine;put(id,req);writeFileSync(join(dir,'ans',id+'.json'),'{}');
 await expect(asks.information(id,requestHash(req),'advice',run)).rejects.toThrow('changed or closed');expect(calls).toHaveLength(1);
});

test("another machine's ask answered there first: it closes here with how", async () => {
  const there = mkdtempSync(join(tmpdir(), "shep-asks-m4-"));
  const td = join(there, "data", "chat-asks");
  for (const d of ["req", "ans", "end"]) mkdirSync(join(td, d), { recursive: true });
  writeFileSync(join(td, "req", "t13.1700000000.8.json"), JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } }));
  const hub: any = { async call(_m: string, p: any) {
    if(_m==="machine.list")return {machines:[{name:"m4",id:"fixture-m4",state:"connected",session:"fixture"}]};
    const r = Bun.spawnSync(p.argv, { env: { ...process.env, HERDR_APP_HOME: there }, stdin: "ignore" });
    return { code: r.exitCode, stdout: Buffer.from(r.stdout).toString("base64") };
  } };
  const asks = new Asks();
  Object.assign(asks,{hub,watched:()=>["m4/t13"]});
  await (asks as any).poll();
  expect(asks.of("m4/t13").length).toBe(1);
  writeFileSync(join(td, "end", "t13.1700000000.8"), "Answered in the terminal\n");
  rmSync(join(td, "req", "t13.1700000000.8.json"));
  await (asks as any).poll();
  expect(asks.of("m4/t13").length).toBe(0);
  expect(asks.endsOf("m4/t13")[0]).toMatchObject({ how: "Answered in the terminal" });
  // once answered there, a card here says so
  writeFileSync(join(td, "req", "t13.1700000001.9.json"), JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } }));
  await (asks as any).poll();
  rmSync(join(td, "req", "t13.1700000001.9.json"));
  await expect(asks.answer("m4/t13.1700000001.9", { choice: 0 })).rejects.toThrow("answered already");
});

test("an agent asking with a card needs you once: its card, not a second need for its waiting too", async () => {
  put("t21.100.1", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Can I take the window?", header: "Go", options: [{ label: "Yes" }, { label: "No" }] }] } });
  const asks = new Asks();
  await (asks as any).read();
  const c = new Compat() as any;
  c.asks = asks;
  const row = { section: "needs", worker: "t21", ref: "SHEP-17", machine: "m3", folder: "/x", slug: "x", id: 17, title: "Reactions", sub: "Question for you" };
  const snap = c.snapshot({ host: "mini", user: "me", machines: [], spaces: [], sections: [], rows: [row, { ...row, worker: "t22", ref: "SHEP-18", id: 18 }] });
  // SHEP-17's card is its one need; SHEP-18 waits with no card
  expect(snap.needs.map((n: any) => [n.chat, n.id === "attention"])).toEqual([["m3:SHEP-18/worker", true], ["m3:SHEP-17/worker", false]]);
});

// SHEP-139: an option's preview shows on the card, and the answer carries it back (with the person's note) as Claude's
// own prompt does: updatedInput.annotations[question] = { preview, notes }.
test("a question's previews show on the card and go back with the pick and its note", async () => {
  put("t50.100.1", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which layout?", header: "Layout",
    options: [{ label: "Grid", description: "Cards", preview: "+--+--+\n|a |b |\n+--+--+" }, { label: "List", preview: "- a\n- b" }] }] } });
  const asks = new Asks();
  await (asks as any).read();
  const q = new Compat().question(asks.of("t50")[0], "x/worker");
  expect(q.choices.map((c: any) => c.preview)).toEqual(["+--+--+\n|a |b |\n+--+--+", "- a\n- b"]);
  await asks.answer("t50.100.1", { revision:asks.open.get("t50.100.1")?.questionRevision, choice: 1, note: "  keep it short " });
  const d = JSON.parse(readFileSync(join(dir, "ans", "t50.100.1.json"), "utf8")).hookSpecificOutput.decision;
  expect(d.updatedInput.answers).toEqual({ "Which layout?": "List" });
  expect(d.updatedInput.annotations).toEqual({ "Which layout?": { preview: "- a\n- b", notes: "keep it short" } });
});

test('permission reconciliation reads current exact data rather than a stale open card',async()=>{
 const id='probe.1700000000.1',req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},hash=requestHash(req);
 put(id,req);const asks=new Asks();await (asks as any).read();
 expect(await asks.observe(id,hash)).toMatchObject({state:'open',approval:{state:'unknown'}});
 writeFileSync(join(dir,'req',`${id}.advice`),JSON.stringify({version:1,request_hash:hash,state:'busy'}));
 expect(await asks.observe(id,hash)).toMatchObject({state:'open',approval:{advice:{state:'busy'}}});
 put(id,{...req,session_id:'replacement'});
 expect(await asks.observe(id,hash)).toMatchObject({state:'replaced'});
 await expect(asks.answer(id,{choice:0,hash})).rejects.toThrow('changed');
 expect(existsSync(join(dir,'ans',`${id}.json`))).toBe(false);
 rmSync(join(dir,'req',`${id}.json`));expect(await asks.observe(id,hash)).toEqual({state:'closed'});
 expect(await asks.observe('../invalid',hash)).toEqual({state:'unknown'});
});

test('concurrent copied web submissions have one in-flight operation, while advice and decisions remain separate',async()=>{
 const asks=new Asks(),id='copy.1700000000.1',req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},hash=requestHash(req);put(id,req);
 let release!:()=>void, dispatches=0;const gate=new Promise<void>(resolve=>{release=resolve});
 const work=()=>{dispatches++;return gate;};
 const first=asks.permissionOperation(id,hash,'deny',work);
 await expect(asks.permissionOperation(id,hash,'allow',work)).rejects.toThrow('already being delivered');
 expect(await asks.observe(id,hash)).toMatchObject({state:'open',active:true});
 const advice=asks.permissionOperation(id,hash,'advice',work);expect(dispatches).toBe(2);
 release();await Promise.all([first,advice]);expect(await asks.observe(id,hash)).toMatchObject({active:false});
 rmSync(join(dir,'req',`${id}.json`));
});

test('cancel independent advice accepts only a bound local request and attempt',async()=>{
 const id='cancel.1700000000.1',req={tool_name:'Bash',tool_input:{command:'git status'}},hash=requestHash(req),attempt='1'.repeat(32);
 put(id,req);const asks=new Asks();await (asks as any).read();
 const calls:string[][]=[];const run=async(argv:string[])=>{calls.push(argv);return{code:0}};
 await asks.information(id,hash,'cancel-advice',run,attempt);
 expect(calls[0]).toEqual(['python3',join(home,'mods/chat/approval-policy.py'),'cancel-advice','--request',join(dir,'req',id+'.json'),'--terminal','cancel','--hash',hash,'--attempt',attempt]);
 await expect(asks.information(id,hash,'cancel-advice',run,'bad')).rejects.toThrow('attempt');
 await expect(asks.information(id,'wrong','cancel-advice',run,attempt)).rejects.toThrow('changed or closed');
 expect(calls).toHaveLength(1);expect(existsSync(join(dir,'ans',id+'.json'))).toBe(false);
});
