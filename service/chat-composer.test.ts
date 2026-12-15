import { expect, mock, test } from "bun:test";
import { fakeHerdr } from "./fake-herdr";
import { built, byId, element, fakeGpuiKit, fakeGpuiBase } from "./fake-gpui";

mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({home:()=>"/fictional",appHome:()=>"/fictional",exec:async()=>({code:0,stdout:"{}",stderr:""})}));
const { default: Chat } = await import("../mods/chat/main.js");

function harness(initial = "") {
  let value = initial, notifies = 0, saves = 0, selection: number | null = null;
  const picker: any[] = [], files: any[] = [], jobs: Function[] = [];
  const chat = Object.assign(Object.create(Chat.prototype), {
    box: {value:()=>value, selected_range:()=>({end:selection??value.length}),set_value:(v:string)=>{value=v;}},
    lastValue:initial, recall:-1, slashSel:0, openProjectFile:(_cx:any,t:any)=>picker.push(t),
    addFiles:(f:any[])=>files.push(...f), saveSoon:()=>saves++,
  });
  const cx = {notify:()=>notifies++,spawn:(fn:Function)=>jobs.push(fn)};
  return {chat, picker, files, jobs, value:()=>value, notifies:()=>notifies, saves:()=>saves,
    edit(v:string, end:number|null=null) {value=v;selection=end;chat.composerChanged(cx);}};
}

test("normal typing and repeated Backspace do not invalidate the Chat description",()=>{
  const x=harness();
  x.edit("x");
  for(let i=2;i<=100;i++)x.edit("x".repeat(i));
  for(let i=99;i>=1;i--)x.edit("x".repeat(i));
  expect(x.notifies()).toBe(1); // Send and key context changed only once.
  expect(x.saves()).toBe(199); // latest edit always goes through debounce
  x.edit("");
  expect(x.notifies()).toBe(2); // Send and stop/recall key context return.
  expect(x.saves()).toBe(200);
});

test("composer leaves the placeholder to the retained textarea and shows reply context outside it", () => {
  const x = harness();
  Object.assign(x.chat, {
    kind: "codex", phase: "ready", files: [], asks: [], cards: {}, dict: {state:"idle"},
    column: () => 600, slashList: () => null, tiles: () => null,
    round: () => element(), button: () => element(),
  });
  const draw = (status: string) => {
    built.length = 0;
    x.chat.composer({} as any, status);
    expect(byId("chat-entry")!.kids.map((child: any) => child.kind)).toEqual(["Textarea"]);
    return byId("chat-reply-hint")?.kids;
  };
  expect(x.chat.placeholder()).toBe("Type a message");
  expect(draw("idle")).toBeUndefined();
  x.edit("a");
  expect(draw("idle")).toBeUndefined();
  expect(draw("blocked")).toEqual(["Reply instead…"]);
  x.chat.asks = [{}];
  x.chat.cards.compactPermission = () => true;
  expect(draw("blocked")).toEqual(["Approval in progress"]);
  x.chat.role = "feature";
  expect(x.chat.placeholder()).toBe("Message the Assistant");
  x.chat.role = "worker";
  x.chat.thread = true;
  x.chat.taskRef = "APP-12";
  expect(x.chat.placeholder()).toBe("Message APP-12");
});

test("whitespace, suggestions, skill, mention and recall transitions invalidate controls",()=>{
  const x=harness(" ");
  x.edit("x");x.edit("  ");x.edit(""); // trim-empty and raw-empty are distinct key contexts.
  expect(x.notifies()).toBe(3);
  for(const value of ["/","/model","/model ","$","$skill","$skill ","hello #","hello #dev","hello #dev ","hello @","hello @task","hello @task "]) {
    const n=x.notifies();x.edit(value);expect(x.notifies()).toBeGreaterThan(n);
  }
  x.chat.recall=1;x.chat.recalled="hello @task ";
  const n=x.notifies();x.edit("hello task");
  expect(x.chat.recall).toBe(-1);expect(x.notifies()).toBe(n+1);
});

test("file-picker selection and pasted file links retain their old routing",()=>{
  const x=harness("choose file");
  x.edit("choose @file",8);
  expect(x.picker).toEqual([{text:"choose @file",start:7,end:8}]);
  x.edit("message\nfile:///fixture/path.txt");
  expect(x.files.map(f=>f.path)).toEqual(["/fixture/path.txt"]);
  expect(x.value()).toBe("message");
  expect(x.notifies()).toBeGreaterThan(0);
});

test("large pasted text still leaves the original draft and queues the attachment job",()=>{
  const x=harness("before");
  x.edit("before"+"x".repeat(8193));
  expect(x.value()).toBe("before");expect(x.jobs).toHaveLength(1);
  // No filesystem mutation: the deferred attachment job is intentionally inert.
});
