import { expect, test } from "bun:test";
import { BackgroundObservation } from "../../mods/chat/background-observation.js";
import { BgJobs } from "../../core/bg-jobs.js";
const deferred = () => { let resolve!: (x?: any) => void; const promise = new Promise<any>(yes => resolve = yes); return { promise, resolve }; };
const flush = async () => { for (let i=0;i<8;i++) await Promise.resolve(); };

test("background observation coalesces repeated requests into one latest trailing inspection", async () => {
  const owner = new BackgroundObservation(), wait = deferred(), seen: string[] = [];
  let active=0, peak=0;
  const first = owner.request("agent",async current => { active++;peak=Math.max(peak,active);seen.push("first");await wait.promise;expect(current()).toBe(true);active--; });
  await flush();
  for(let i=0;i<100;i++) owner.request("agent",async () => { active++;peak=Math.max(peak,active);seen.push("last-"+i);active--; });
  expect(seen).toEqual(["first"]);wait.resolve();await first;
  expect(seen).toEqual(["first","last-99"]);expect(peak).toBe(1);expect(owner.flight).toBeNull();
});
test("replacement, reset and close invalidate a delayed generation before it can publish",async()=>{
  for(const action of ["replace","reset","close"]){
    const owner=new BackgroundObservation(),wait=deferred(),published:string[]=[];
    const first=owner.request("old",async current=>{await wait.promise;if(current())published.push("old");});await flush();
    if(action==="replace") owner.request("new",async current=>{if(current())published.push("new");});
    if(action==="reset") owner.invalidate();if(action==="close") owner.dispose();
    wait.resolve();await first;expect(published).toEqual(action==="replace"?["new"]:[]);
    if(action==="close"){await owner.request("never",async()=>{published.push("never");});expect(published).toEqual([]);}
  }
});
test("failed background inspection releases its flight for the next request",async()=>{
  const owner=new BackgroundObservation();await expect(owner.request("agent",async()=>{throw Error("offline");})).rejects.toThrow("offline");
  let completed=false;await owner.request("agent",async()=>{completed=true;});expect(completed).toBe(true);
});
test("an obsolete process observation cannot replace the accepted BgJobs state",async()=>{
  const jobs=new BgJobs(),wait=deferred();jobs.read("codex",11,"ok\n11 1 codex\n22 11 sh -c old\n",1000);
  const seen=jobs.seen;let current=true;
  const flight=jobs.look(async()=>{await wait.promise;return {stdout:"ok\n11 1 codex\n33 11 sh -c foreign\n"};},"codex",11,{}, {current:()=>current});
  current=false;wait.resolve();expect(await flight).toBe(false);expect(jobs.seen).toBe(seen);expect(jobs.first.has("33")).toBe(false);expect(jobs.busy).toBe(false);
});
