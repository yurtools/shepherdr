import { afterAll, expect, test, beforeAll } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failedOf, forgetAll, noteFailed, noteWithdrawn, once, onceFeature, wasWithdrawn } from "./send-once.ts";

const was = process.env.SHEPHERDR_DATA;
beforeAll(() => { process.env.SHEPHERDR_DATA = mkdtempSync(join(tmpdir(), "send-once-")); forgetAll(); });
afterAll(() => { if (was === undefined) delete process.env.SHEPHERDR_DATA; else process.env.SHEPHERDR_DATA = was; forgetAll(); });

// SHEP-93: a phone that lost the answer asks again with the same id: it never goes twice
test("a send asked again while on its way waits for it, and one that went in answers again without going", async () => {
  let went = 0;
  let finish!: () => void;
  const go = () => { went++; return new Promise((r) => { finish = () => r({ ok: true, at: 1 }); }); };
  const first = once("c-1", go);
  const again = once("c-1", go);
  finish();
  expect(await first).toEqual({ ok: true, at: 1 });
  expect(await again).toEqual({ ok: true, at: 1 });
  expect(await once("c-1", go)).toEqual({ ok: true, at: 1 });
  // the service restarted between the send and the page asking again
  forgetAll();
  expect(await once("c-1", go)).toEqual({ ok: true, at: 1 });
  expect(went).toBe(1);
});

test("one that failed may go again (Retry); one that stayed in the box goes again as only its Enter", async () => {
  const tries: boolean[] = [];
  const bad = (again: boolean) => { tries.push(again); return Promise.reject(Object.assign(new Error("It's still in the agent's message box"), { stuck: tries.length === 1 })); };
  await expect(once("c-2", bad)).rejects.toThrow("message box");
  await expect(once("c-2", bad)).rejects.toThrow("message box");
  expect(tries).toEqual([false, true]);
});

test("a held one that couldn't go is told to its page, and its Retry goes again", async () => {
  let went = 0;
  const hold = async () => { went++; return { ok: true, waiting: true, waitsFor: "turn" }; };
  await once("c-3", hold);
  noteFailed("t9", "c-3", "That agent isn't running.");
  expect(failedOf("t9")).toEqual([{ cid: "c-3", error: "That agent isn't running." }]);
  await once("c-3", hold);
  expect(went).toBe(2);
  // held, then the service restarted (the held queue is in memory only): its Retry goes again
  forgetAll();
  await once("c-3", hold);
  expect(went).toBe(3);
});

test("a confirmed withdrawal spends the send id, including after a service restart", async () => {
  let deliveries = 0;
  const hold = async () => { deliveries++; return { ok: true, waiting: true, waitsFor: "turn" }; };
  await once("c-4", hold);
  noteWithdrawn("t9", "c-4");
  expect(wasWithdrawn("t9", "c-4")).toBe(true);
  expect(wasWithdrawn("t8", "c-4")).toBe(false);
  expect(await once("c-4", hold)).toEqual({ ok: true, withdrawn: true, addr: "t9" });
  forgetAll();
  expect(wasWithdrawn("t9", "c-4")).toBe(true);
  expect(await once("c-4", hold)).toEqual({ ok: true, withdrawn: true, addr: "t9" });
  expect(deliveries).toBe(1);
});

test("a withdrawal that cannot be saved does not claim success", async () => {
  const before = process.env.SHEPHERDR_DATA;
  await once("c-5", async () => ({ ok: true, waiting: true, waitsFor: "turn" }));
  try {
    process.env.SHEPHERDR_DATA = join(before!, "missing-directory");
    expect(() => noteWithdrawn("t9", "c-5")).toThrow();
    expect(wasWithdrawn("t9", "c-5")).toBe(false);
  } finally { process.env.SHEPHERDR_DATA = before; }
  expect(await once("c-5", async () => null)).toEqual({ ok: true, waiting: true, waitsFor: "turn" });
});

test("Feature send claims before dispatch, retains unknown receipts across restart and permits a known preflight refusal", async () => {
  let sent=0;
  const refuse=async()=>{throw Error("Preflight refused");};
  await expect(onceFeature("f:alpha:core:space:id:cid",refuse)).rejects.toThrow("Preflight refused");
  const uncertain=async(claim:()=>void)=>{claim();sent++;throw Error("Lost receipt");};
  await expect(onceFeature("f:alpha:core:space:id:cid",uncertain)).rejects.toThrow("may already have arrived");
  forgetAll();
  await expect(onceFeature("f:alpha:core:space:id:cid",uncertain)).rejects.toThrow("may already have arrived");
  expect(sent).toBe(1);
  // A sibling route with a twin client ID is independent.
  const sure=async(claim:()=>void)=>{claim();sent++;return {ok:true,at:1};};
  expect(await onceFeature("f:beta:core2:space:id:cid",sure)).toEqual({ok:true,at:1});
  forgetAll();
  expect(await onceFeature("f:beta:core2:space:id:cid",sure)).toEqual({ok:true,at:1});
  expect(sent).toBe(2);
});
test("Feature send without a durable claim does not dispatch", async()=>{
  const before=process.env.SHEPHERDR_DATA;
  let sent=0;
  try{
    process.env.SHEPHERDR_DATA=join(before!,"missing-directory");
    await expect(onceFeature("f:alpha:core:space:id:no-store",async claim=>{claim();sent++;})).rejects.toThrow();
    expect(sent).toBe(0);
  }finally{process.env.SHEPHERDR_DATA=before;}
});

test("Feature delivery refuses corrupt receipt storage rather than replaying", async()=>{
  const before=process.env.SHEPHERDR_DATA, dir=mkdtempSync(join(tmpdir(),"corrupt-feature-send-"));
  let sent=0;
  try{
    process.env.SHEPHERDR_DATA=dir;
    writeFileSync(join(dir,"feature-sent.json"),"{invalid");
    await expect(async()=>onceFeature("f:alpha:core:space:id:corrupt",async claim=>{claim();sent++;})).toThrow("Cannot read");
    expect(sent).toBe(0);
  }finally{process.env.SHEPHERDR_DATA=before;}
});
