import { expect, test } from "bun:test";
import { worktree } from "./worktree.ts";
import type { Hub } from "./hub.ts";

const where = { machine: null, folder: "/fixture", branch: "fixture" };
const read = (what: string, answer: (args: string[]) => [number, string, string?], path?: string) => worktree({
  call: async (_: string, p: { argv: string[] }) => {
    const [code, stdout, stderr = ""] = answer(p.argv);
    return { code, stdout: Buffer.from(stdout).toString("base64"), stderr: Buffer.from(stderr).toString("base64") };
  },
} as unknown as Hub, where, what, path);

test("nonzero selected patch is not a good diff", async () => {
  const r = await read("patch", a => a.includes("--show-toplevel") ? [0, "/fixture\n"] :
    a.includes("rev-parse") ? [0, "abc\n"] : [128, "partial patch", "read failed"], "x");
  expect(r).toHaveProperty("error");
});
test("malformed directory records cannot become a fresh empty directory", async () => {
  expect(await read("dir", () => [0, "d\0incomplete"])).toHaveProperty("error");
});
test("failed marks read cannot become fresh empty marks", async () => {
  expect(await read("marks", a => a.includes("--show-prefix") ? [0, "\n"] : [1, ""])).toHaveProperty("error");
});
test("partial file output cannot become fresh text", async () => {
  expect(await read("file", () => [0, "25\nshort"], "x")).toHaveProperty("error");
});
test("partial PR cannot become a fresh record", async () => {
  expect(await read("pr", () => [0, "{}"])).toHaveProperty("error");
});
test("explicit empty directory and file are valid", async () => {
  expect(await read("dir", () => [0, ""])).toEqual({ root: "/fixture", entries: [] });
  expect(await read("file", () => [0, "0\n"], "x")).toEqual({ path: "x", size: 0, text: "" });
});

test("complete observations of real scratch git worktree retain existing limits and distinguish valid empty",async()=>{
  const {mkdtempSync,writeFileSync,mkdirSync,renameSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");const {join}=await import("node:path");
  const {checkedWorktree}=await import("./worktree.ts");
  const root=mkdtempSync(join(tmpdir(),"shep-worktree-refresh-")),folder=join(root,"repo");
  mkdirSync(folder);
  const run=(argv:string[],cwd=folder)=>{
    const r=Bun.spawnSync(argv,{cwd,env:{PATH:process.env.PATH!,HOME:root,GIT_CONFIG_NOSYSTEM:"1"}});
    return {code:r.exitCode,stdout:r.stdout.toString("base64"),stderr:r.stderr.toString("base64")};
  };
  const git=(...args:string[])=>expect(run(["git",...args]).code).toBe(0);
  const hub={connectionEpoch:1,call:async(method:string,p:any)=>{expect(method).toBe("machine.exec");return run(p.argv,p.cwd??folder)}} as unknown as Hub;
  try{
    git("init","-q");writeFileSync(join(folder,"selected.txt"),"one\n");git("add","selected.txt");git("-c","user.name=Fixture","-c","user.email=fixture@example.test","commit","-qm","Fixture");
    const w={folder,machine:null};
    const clean:any=await checkedWorktree(hub,w,"diff");expect(clean.files).toEqual([]);expect(clean.readSource).toBeTruthy();
    expect(await checkedWorktree(hub,w,"patch","selected.txt")).toMatchObject({path:"selected.txt",text:""});
    writeFileSync(join(folder,"selected.txt"),"one\ntwo\n");writeFileSync(join(folder,"new.txt"),"new\n");
    const changed:any=await checkedWorktree(hub,w,"diff");expect(changed.files.map((f:any)=>f.path)).toEqual(["new.txt","selected.txt"]);
    expect(await checkedWorktree(hub,w,"patch","new.txt")).toMatchObject({path:"new.txt",text:expect.stringContaining("+new")});
    const seen:any=await checkedWorktree(hub,w,"file","selected.txt");
    expect(seen.text).toBe("one\ntwo\n");
    renameSync(join(folder,"selected.txt"),join(folder,"old.txt"));writeFileSync(join(folder,"selected.txt"),"replacement\n");
    const replacement:any=await checkedWorktree(hub,w,"file","selected.txt");
    expect(replacement.readSource).not.toBe(seen.readSource);
    expect(replacement.text).toBe("replacement\n");
  }finally{rmSync(root,{recursive:true,force:true})}
});
