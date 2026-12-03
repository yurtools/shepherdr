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
