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
    wire([["one.json", list], ["two.json", list]]),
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
