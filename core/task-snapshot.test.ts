import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { READ_TASK_SNAPSHOT, SNAPSHOT_SCRIPT, taskSnapshot } from "./task-snapshot.js";

const store = ["/fixture/tasks", "1", "2"];
const task = { id: 1, title: "A task", state: "ready", created: 1000 };
const list = { folder: "/fixture/repo", tasks: [task] };
const wire = (files: any[], rest = {}) => ({ code: 0, stdout: JSON.stringify({ version: 1, complete: true, store, files, ...rest }), stderr: "" });
const read = (files: any[], rest = {}) => taskSnapshot(wire(files, rest)) as any;

test("strict parser: hidden slug, auxiliary files, usage, empty, and exact raw cache", () => {
  const a = wire([[".hidden.json", list], [".news.json", []], [".task-usage.json", { ".hidden#1": { at: 123 } }]]);
  const got = taskSnapshot(a) as any;
  expect(got.ok).toBe(true); expect(got.lists.map((l: any) => l.slug)).toEqual([".hidden"]);
  expect(got.usage).toEqual({ ".hidden#1": { at: 123 } });
  expect(taskSnapshot(a, got)).toBe(got);
  expect(read([])).toMatchObject({ ok: true, lists: [], usage: null });
  const changedAux = read([[".hidden.json", list], [".news.json", [1]], [".task-usage.json", { ".hidden#1": { at: 123 } }]]);
  expect(changedAux.contentKey).toBe(got.contentKey);
});

test("nonzero with valid JSON, missing success marker, truncated, malformed rows, duplicate and partial all refuse", () => {
  const a = wire([["one.json", list]]);
  const cached = taskSnapshot(a) as any;
  for (const r of [
    { ...a, code: 1 }, { ...a, stdout: a.stdout.slice(0, -2) }, wire([], { complete: false }),
    wire([], { complete: null }), wire([], { store: null }), wire([["one.json", { ...list, tasks: null }]]),
    wire([["one.json", []]]), wire([["one.json", { ...list, tasks: [task, task] }]]),
    wire([["one.json", { ...list, tasks: [{ ...task, state: "unknown" }] }]]),
    wire([["one.json", { ...list, tasks: [{ ...task, agents: {} }] }]]),
    wire([["one.json", { ...list, slug: "different" }]]),
    wire([["one.json", list], ["one.json", list]]),
  ]) expect(taskSnapshot(r, cached).ok).toBe(false);
  // Actual removal, not a damaged file masquerading as auxiliary data.
  expect(taskSnapshot(wire([]), cached)).toMatchObject({ ok: true, lists: [] });
  expect(taskSnapshot(wire([["one.json", list]], { store: ["/fixture/tasks", "5", "6"] }), cached).ok).toBe(true);
});

test("real read-only shell collector on a throwaway task store: absence, complete, malformed, path failure", () => {
  const root = mkdtempSync(join(tmpdir(), "task-snapshot-"));
  const env = { ...process.env, HOME: root, SHEPHERDR_HOME: root };
  const actual = () => {
    const r = Bun.spawnSync(["sh", "-c", READ_TASK_SNAPSHOT, "sh", SNAPSHOT_SCRIPT], { env, stdout: "pipe", stderr: "pipe" });
    return taskSnapshot({ code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }) as any;
  };
  try {
    expect(actual()).toMatchObject({ ok: true, lists: [] });
    expect(readdirSync(root)).toEqual([]); // no store or lock created by the read
    const data = join(root, "data"), dir = join(data, "tasks");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(data, "LAYOUT"), "2\n");
    writeFileSync(join(dir, ".hidden.json"), JSON.stringify(list));
    writeFileSync(join(dir, ".news.json"), "[]");
    // A tracker can be interrupted mid-write; its non-JSON journal is never scanned.
    writeFileSync(join(dir, ".worker-tracking.log"), "[truncated");
    expect(actual()).toMatchObject({ ok: true, lists: [{ slug: ".hidden" }] });
    writeFileSync(join(dir, "bad.json"), "{ truncated");
    expect(actual()).toMatchObject({ ok: false, error: "A task store file contains invalid JSON." });
    rmSync(join(dir, "bad.json")); mkdirSync(join(dir, "bad.json"));
    expect(actual()).toMatchObject({ ok: false, error: "A task store file or directory could not be read." });
    // The resolver cannot mistake an unreadable/wrong-kind layout marker for empty legacy data.
    rmSync(join(data, "LAYOUT")); mkdirSync(join(data, "LAYOUT"));
    expect(actual().ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test("real collector keeps auxiliary file identity without invalidating the task cache on irrelevant updates", () => {
  const root=mkdtempSync(join(tmpdir(),"task-snapshot-sidecars-")),data=join(root,"data"),dir=join(data,"tasks");
  const env={...process.env,HOME:root,SHEPHERDR_HOME:root};
  const raw=(receipt?:string)=>{const r=Bun.spawnSync(["sh","-c",READ_TASK_SNAPSHOT,"sh",SNAPSHOT_SCRIPT,...(receipt?[receipt]:[])],{env});return {code:r.exitCode,stdout:r.stdout.toString(),stderr:r.stderr.toString()};};
  try{
    mkdirSync(dir,{recursive:true});writeFileSync(join(data,"LAYOUT"),"2\n");
    writeFileSync(join(dir,".hidden.json"),JSON.stringify(list));
    writeFileSync(join(dir,".news.json"),JSON.stringify({large:"AUXILIARY ONLY ".repeat(10000)}));
    writeFileSync(join(dir,".task-usage.json"),JSON.stringify({"fixture#1":{at:1}}));
    writeFileSync(join(dir,".autopilot.json"),JSON.stringify({everywhere:{enabled:true}}));
    const first=raw(),cached=taskSnapshot(first) as any;
    expect(cached.ok).toBe(true);expect(first.stdout).not.toContain("AUXILIARY ONLY");
    expect(JSON.parse(first.stdout).files).toContainEqual([".news.json",null]);
    writeFileSync(join(dir,".news.json"),JSON.stringify({different:"CHANGED ".repeat(10000)}));
    const same=raw();expect(same.stdout).toBe(first.stdout);expect(taskSnapshot(same,cached)).toBe(cached);
    expect(cached.pilot).toEqual({everywhere:{enabled:true}});
    const compact=raw(cached.receipt);
    expect(compact.stdout.length).toBeLessThan(160+cached.store.length); // path length varies by private test root
    expect(JSON.parse(compact.stdout).unchanged).toBe(cached.receipt);
    expect(taskSnapshot(compact,cached)).toBe(cached);
    expect(taskSnapshot(compact,null).ok).toBe(false);
    expect(taskSnapshot(compact,{...cached,receipt:"a".repeat(64)}).ok).toBe(false);
    expect(taskSnapshot(compact,{...cached,store:'different'}).ok).toBe(false);
    // A remote autopilot change affects its service presentation, not task authorization.
    writeFileSync(join(dir,".autopilot.json"),JSON.stringify({everywhere:{enabled:false}}));
    const pilot=taskSnapshot(raw(cached.receipt),cached) as any;
    expect(pilot.receipt).not.toBe(cached.receipt);expect(pilot.authorityKey).toBe(cached.authorityKey);
    expect(pilot.pilot).toEqual({everywhere:{enabled:false}});
    writeFileSync(join(dir,".task-usage.json"),JSON.stringify({"fixture#1":{at:2}}));
    const usage=taskSnapshot(raw(pilot.receipt),cached) as any;expect(usage.ok).toBe(true);
    expect(usage.authorityKey).toBe(cached.authorityKey);expect(usage.contentKey).not.toBe(cached.contentKey);
    writeFileSync(join(dir,".hidden.json"),"{}");
    expect(taskSnapshot(raw(),cached).ok).toBe(false);
    writeFileSync(join(dir,".hidden.json"),JSON.stringify(list));
    for(const invalid of ["{","[NaN]","[1e309]"]){
      writeFileSync(join(dir,".news.json"),invalid);expect(taskSnapshot(raw(cached.receipt),cached).ok).toBe(false);
    }
    writeFileSync(join(dir,".news.json"),"{}");
    writeFileSync(join(dir,".hidden.json"),JSON.stringify({...list,tasks:[]}));
    const changed=taskSnapshot(raw(),cached) as any;
    expect(changed.ok).toBe(true);expect(changed.authorityKey).not.toBe(cached.authorityKey);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test("moved-list aliases keep separate slugs, prefixes and overlapping task IDs; unrelated rows survive", () => {
  const got = read([["old-location.json", { ...list, slug: "old-location", prefix: "OLD" }],
    ["current-location.json", { ...list, slug: "current-location", prefix: "NEW", tasks: [{ ...task, title: "Other task" }] }],
    ["unrelated.json", { folder: "/fixture/elsewhere", prefix: "ELSE", tasks: [task] }]]);
  expect(got.ok).toBe(true);
  expect(got.lists.map((l: any) => [l.slug, l.prefix, l.tasks[0].id, Boolean(l.folderCollision)]))
    .toEqual([["current-location", "NEW", 1, true], ["old-location", "OLD", 1, true], ["unrelated", "ELSE", 1, false]]);
  expect(read([["one.json", { ...list, folderCollision: true }]]).lists[0].folderCollision).toBeUndefined();
  expect(read([["one.json", list], ["two.json", { ...list, slug: "one" }]]).ok).toBe(false);
  expect(read([["one.json", list], ["two.json", { ...list, tasks: [task, task] }]]).ok).toBe(false);
});

test("the selected detail reads only its exact slug despite aliases in the same store", async () => {
  const {READ_DETAIL, DETAIL_SCRIPT, detailEnvelope} = await import("./detail-snapshot.js");
  const root=mkdtempSync(join(tmpdir(),"task-alias-detail-")), data=join(root,"data"), dir=join(data,"tasks");
  try {
    mkdirSync(dir,{recursive:true});writeFileSync(join(data,"LAYOUT"),"2\n");
    const rows=[["first",{...list,slug:"first",prefix:"FIRST",tasks:[{...task,title:"First recorded task"}]}],
      ["second",{...list,slug:"second",prefix:"SECOND",tasks:[{...task,title:"Second recorded task"}]}]] as const;
    for(const [slug,d] of rows)writeFileSync(join(dir,slug+".json"),JSON.stringify(d));
    const env={...process.env,HOME:root,SHEPHERDR_HOME:root};
    for(const [slug,d] of rows){
      const r=Bun.spawnSync(["sh","-c",READ_DETAIL,"task",DETAIL_SCRIPT,"task",slug,""],{env});
      const envelope:any=detailEnvelope({code:r.exitCode,stdout:r.stdout.toString()});
      expect(envelope.ok).toBe(true);
      expect(envelope.envelope.files.map((p:any)=>p[0])).toEqual([slug+".json"]);
      const selected=taskSnapshot({code:0,stdout:JSON.stringify(envelope.envelope)}) as any;
      expect(selected.ok).toBe(true);
      expect(selected.lists[0]).toEqual(d);
    }
    const all=Bun.spawnSync(["sh","-c",READ_TASK_SNAPSHOT,"sh",SNAPSHOT_SCRIPT],{env});
    const snapshot=taskSnapshot({code:all.exitCode,stdout:all.stdout.toString()}) as any;
    console.log("same-folder complete store:",JSON.stringify({ok:snapshot.ok,lists:snapshot.lists?.length??0,error:snapshot.error??null}));
    expect(snapshot.ok).toBe(true);
    expect(snapshot.lists).toHaveLength(2);
    expect(readdirSync(dir).sort()).toEqual(["first.json","second.json"]);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
