import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, rmSync, renameSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { READ_DETAIL, DETAIL_SCRIPT, detailEnvelope, artifactSnapshot, artifactOwnerSnapshot } from "./detail-snapshot.js";
import { GREP } from "./task-artifacts.js";
import { artifactOwner } from "./artifact-owner.js";

const a = (folder: string, id = "fixture-1234") => ({ id, title: "Fixture", folder, version: 1, created: 100, at: 100,
  versions: [{ v: 1, at: 100, publisher: "worker" }] });
const list = (folder: string, artifacts = [a(folder)]) => ({ folder, artifacts });
const store = ["/fixture/artifacts", "1", "2"];
const wire = (files: any[], rest = {}) => ({ code: 0, stdout: JSON.stringify({ version: 1, store, folder: null, complete: true, files, ...rest }) });

test("strict artifact envelope, schema, exact folder, duplicate and real empty", () => {
  const valid = detailEnvelope(wire([["a.json", list("/a")]])) as any;
  expect(artifactSnapshot(valid.envelope, "all", "")).toMatchObject({ ok: true, items: [a("/a")] });
  expect(artifactSnapshot((detailEnvelope(wire([], { folder: "/a" })) as any).envelope, "folder", "/a")).toMatchObject({ ok: true, items: [] });
  for (const r of [{ ...wire([]), code: 1 }, { code: 0, stdout: "{" }, wire([], { complete: false }), wire([], { store: null })])
    expect(detailEnvelope(r).ok).toBe(false);
  for (const files of [
    [["a.json", {}]], [["a.json", { folder: "/a", artifacts: null }]], [["a.json", list("/a", [{ ...a("/a"), version: 2 }])]],
    [["a.json", list("/a", [a("/b")])]], [["a.json", list("/a", [a("/a"), a("/a")])]],
    [["a.json", list("/a")], ["b.json", list("/b")]], [["a.json", list("/a")], ["b.json", list("/a", [a("/a", "other-1234")])]],
  ]) expect(artifactSnapshot((detailEnvelope(wire(files)) as any).envelope, "all", "").ok).toBe(false);
  expect(artifactSnapshot(valid.envelope, "task-artifacts", "/b").ok).toBe(false);
});

test("compact workspace ownership projection reads exact task/proof identities, no task body, and refuses invalid sources", () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-owners-")), data = join(root, "data"), tasks = join(data,"tasks"), repo = join(root,"repo");
  const env = { ...process.env, HOME: root, SHEPHERDR_HOME: root };
  const read = (machine: string | null = null) => {
    const r = Bun.spawnSync(["sh", "-c", READ_DETAIL, "sh", DETAIL_SCRIPT, "artifact-owners", "", "null"], { env, stdout:"pipe",stderr:"pipe" });
    const raw = r.stdout.toString(), envelope = detailEnvelope({code:r.exitCode,stdout:raw}) as any;
    expect(raw).not.toContain("PRIVATE TASK BODY");
    return envelope.ok ? artifactOwnerSnapshot(envelope.envelope, machine) as any : envelope;
  };
  try {
    mkdirSync(tasks,{recursive:true});writeFileSync(join(data,"LAYOUT"),"2\n");
    const list=(slug:string, space:string, proof:string)=>({slug,folder:repo,prefix:"FIX",tasks:[{id:1,title:"Private title",state:"done",space,proof:{id:proof},prompt:"PRIVATE TASK BODY"}]});
    writeFileSync(join(tasks,"one.json"),JSON.stringify(list("one","A","proof-a")));
    writeFileSync(join(tasks,"two.json"),JSON.stringify(list("two","B","proof-b")));
    writeFileSync(join(tasks,".task-usage.json"),"{not ownership}");
    const ok=read();expect(ok.ok).toBe(true);expect(ok.owners).toEqual([
      {key:"one#1",ref:"FIX-1",folder:repo,space:"A",proof:"proof-a",machine:null},
      {key:"two#1",ref:"FIX-1",folder:repo,space:"B",proof:"proof-b",machine:null}]);
    expect(artifactOwner({id:"proof-a",folder:repo},ok.owners)).toBe("A");
    expect(artifactOwner({id:"artifact",folder:repo,taskKey:"two#1"},ok.owners)).toBe("B");
    expect(artifactOwner({id:"artifact",folder:repo,task:"FIX-1"},ok.owners)).toBeNull();
    expect(artifactOwner({id:"artifact",folder:repo},ok.owners)).toBeNull();
    expect(artifactOwner({id:"proof-b",folder:repo,machine:"vm"},read("vm").owners)).toBe("vm/B");
    const duplicate=list("two","B","proof-b");duplicate.tasks.push(duplicate.tasks[0]);writeFileSync(join(tasks,"two.json"),JSON.stringify(duplicate));
    expect(read().ok).toBe(false);
    writeFileSync(join(tasks,"two.json"),"{broken");expect(read().ok).toBe(false);
    const malformed={folder:null,files:[["other.json",{slug:"one",folder:repo,tasks:[]}]]};expect(artifactOwnerSnapshot(malformed).ok).toBe(false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test("published specs and plans are projected independently of current settings and a proof attachment", () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-documents-")), tasks = join(root, "data", "tasks");
  const env = { ...process.env, HOME: root, SHEPHERDR_HOME: root };
  const digest = "a".repeat(64);
  const document = (id: number, kind: "spec" | "plan") => ({
    id, kind, title: kind, space: "A", state: "done", created: id,
    planning: { approval: { revision: 1, digest }, revisions: [{ revision: 1, digest, at: id + 10, body: "PRIVATE TASK BODY" }] },
  });
  const retiredPlan = { ...document(4, "plan"), archived: 40, planning: {
    spec_superseded_by: { ref: "FIX-1" }, revisions: [{ revision: 2, digest, at: 14, body: "PRIVATE TASK BODY" }],
  } };
  try {
    mkdirSync(tasks, { recursive: true }); writeFileSync(join(root, "data", "LAYOUT"), "2\n");
    for (const specs of [false, true]) for (const plans of [false, true]) {
      writeFileSync(join(tasks, "work.json"), JSON.stringify({
        slug: "work", folder: "/work", prefix: "FIX", config: { planning: { enable_spec: specs, require_plan: plans } },
        tasks: [document(1, "spec"), { ...document(2, "plan"), proof: { id: "evidence-1" } },
          { id: 3, title: "Small task", state: "done" }, retiredPlan],
      }));
      const r = Bun.spawnSync(["sh", "-c", READ_DETAIL, "sh", DETAIL_SCRIPT, "all", "", '"documents"'], { env });
      const stdout = r.stdout.toString(), parsed = detailEnvelope({ code: r.exitCode, stdout });
      expect(stdout).not.toContain("PRIVATE TASK BODY");
      if (!("envelope" in parsed)) throw new Error(parsed.error);
      expect(artifactOwnerSnapshot({ folder: null, files: parsed.envelope.documents })).toMatchObject({
        ok: true, documents: [
          { ref: "FIX-1", proof: null, planning: { kind: "spec", phase: "approved", revision: 1, digest } },
          { ref: "FIX-2", proof: "evidence-1", planning: { kind: "plan", phase: "approved", revision: 1, digest } },
          { ref: "FIX-4", proof: null, planning: { kind: "plan", phase: "superseded", revision: 2, digest } },
        ],
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("real scoped collector: no writes, canonical worktree and slug collision, malformed all, exact task file, log failure and empty", () => {
  const root = mkdtempSync(join(tmpdir(), "detail-snapshot-"));
  const data = join(root, "data"), dir = join(data, "artifacts"), tasks = join(data, "tasks");
  const env = { ...process.env, HOME: root, SHEPHERDR_HOME: root };
  const read = (mode: string, arg = "", extra: any = null) => {
    const r = Bun.spawnSync(["sh", "-c", READ_DETAIL, "sh", DETAIL_SCRIPT, mode, arg, JSON.stringify(extra)], { env, stdout: "pipe", stderr: "pipe" });
    return detailEnvelope({ code: r.exitCode, stdout: r.stdout.toString() }) as any;
  };
  const art = (mode: string, folder = "", extra: any = null) => {
    const r = read(mode, folder, extra);
    return r.ok ? { ...artifactSnapshot(r.envelope, mode, folder), source: r.source, said: r.envelope.said } : r;
  };
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { env, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  try {
    expect(art("all")).toMatchObject({ ok: true, items: [] });
    expect(readdirSync(root)).toEqual([]);
    mkdirSync(dir, { recursive: true }); mkdirSync(tasks);
    writeFileSync(join(data, "LAYOUT"), "2\n");
    const repo = join(root, "repo"), tree = join(root, "tree");
    mkdirSync(repo); git("-C", repo, "init", "-q");
    git("-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "initial");
    git("-C", repo, "worktree", "add", "-qb", "fixture", tree);
    writeFileSync(join(dir, "repo.json"), JSON.stringify(list(repo)));
    expect(art("folder", tree)).toMatchObject({ ok: true, items: [a(repo)], folder: repo });
    const firstSource = art("all").source;
    writeFileSync(join(dir, "unrelated.json"), "{ truncated");
    expect(art("all").ok).toBe(false);
    expect(art("folder", repo)).toMatchObject({ ok: true, items: [a(repo)] });
    rmSync(join(dir, "unrelated.json"));
    // Slug collision: "a b" and "a-b" spell the same base key.
    const one = join(root, "a b"), two = join(root, "a-b"); mkdirSync(one); mkdirSync(two);
    writeFileSync(join(dir, "a-b.json"), JSON.stringify(list(one, [a(one, "one-1234")])));
    const suffix = new Bun.CryptoHasher("sha1").update(two).digest("hex").slice(0, 6);
    writeFileSync(join(dir, "a-b-" + suffix + ".json"), JSON.stringify(list(two, [a(two, "two-1234")])));
    expect(art("folder", two)).toMatchObject({ ok: true, items: [a(two, "two-1234")] });
    // A verified canonical-folder replacement must retire the old source
    // even though this particular transaction cannot publish new rows.
    const alias = join(root, "alias"), fakeBin = join(root, "bin");
    symlinkSync(one, alias); mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, "git"),
      '#!/bin/sh\nif [ "$3" = "$HOME/a b" ]; then ln -sfn "$HOME/a-b" "$HOME/alias"; fi\necho "not a git repository" >&2\nexit 128\n', { mode: 0o755 });
    const switched = Bun.spawnSync(["sh", "-c", READ_DETAIL, "sh", DETAIL_SCRIPT, "folder", alias, "null"],
      { env: { ...env, PATH: fakeBin + ":" + (process.env.PATH ?? "") }, stdout: "pipe", stderr: "pipe" });
    const changed = detailEnvelope({ code: switched.exitCode, stdout: switched.stdout.toString() }) as any;
    expect(changed).toMatchObject({ ok: false, error: "Source changed during the read.", source: [expect.any(Array), two] });
    // Task detail only reads the requested list and optional usage, not an unrelated broken list.
    writeFileSync(join(tasks, "fixture.json"), JSON.stringify({ folder: repo, tasks: [] }));
    writeFileSync(join(tasks, "other.json"), "{ broken");
    expect(read("task", "fixture").envelope.files).toEqual([["fixture.json", { folder: repo, tasks: [] }]]);
    expect(read("task", "../fixture").ok).toBe(false);
    writeFileSync(join(tasks, ".task-usage.json"), "{ broken");
    expect(read("task", "fixture").ok).toBe(false);
    const log = join(root, "fixture.log"); writeFileSync(log, "no matches\n");
    expect(art("task-artifacts", repo, [[log], GREP])).toMatchObject({ ok: true, said: "" });
    writeFileSync(log, "Published fixture-1234 v1\n");
    expect(art("task-artifacts", repo, [[log], GREP])).toMatchObject({ ok: true, said: "Published fixture-1234 v1\n" });
    expect(art("task-artifacts", repo, [[log, join(root, "missing.log")], GREP]).ok).toBe(false);
    renameSync(dir, dir + "-old"); mkdirSync(dir);
    expect(art("all")).toMatchObject({ ok: true, items: [] });
    expect(art("all").source).not.toEqual(firstSource);
    expect(readdirSync(dir)).toEqual([]);
    expect(readdirSync(tasks).sort()).toEqual([".task-usage.json", "fixture.json", "other.json"]);
    rmSync(join(data, "LAYOUT")); mkdirSync(join(data, "LAYOUT"));
    expect(art("all").ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
