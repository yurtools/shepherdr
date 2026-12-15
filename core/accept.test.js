import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACCEPT, acceptLabel, words, readable, whereNow, commitsLine, filesLine, moreLine, proofTitle } from "./accept.js";
import { canAcceptEvidence, planningActionLabel, planningRow } from "./accept.js";

const root = join(import.meta.dir, "..");
const read = (p) => readFileSync(join(root, p), "utf8");

test("a long old summary keeps its first sentence; the whole goes under Details", () => {
  const long = `Fixed the login. ${"More words here. ".repeat(12)}`;
  const w = words({ summary: long });
  expect(w.summary).toBe("Fixed the login. More words here. More words here. More words here. More words here. More words here. More words here. More words here. More words here.");
  expect(w.details).toBe(long.trim());
  expect(words({ summary: "Short.", details: "x" })).toEqual({ summary: "Short.", details: "x" });
});

test("plain details become bullets, clear paths as code; markdown stays", () => {
  expect(readable("Changed web/src/App.tsx. The tests pass now; all good")).toBe("- Changed `web/src/App.tsx`\n- The tests pass now; all good");
  expect(readable("- one\n- two")).toBe("- one\n- two");
});

test("the card's words", () => {
  expect(ACCEPT.title("HERD-4")).toBe("Accept HERD-4?");
  expect(whereNow({ state: "done", accepted_at: 1 })).toBe("Already accepted.");
  expect(whereNow({ state: "done" })).toBe("Already done.");
  expect(whereNow({ state: "work", status_text: "Working" })).toBe("Not ready right now: it's in Working.");
  expect([commitsLine(1), filesLine(3), moreLine(2)]).toEqual(["1 commit", "3 files changed", "And 2 more"]);
  expect(proofTitle("HERD-4: Login works")).toBe("Login works");
});

// SHEP-225 (#1046): the button says what pressing it does
test("Accept says whether it merges", () => {
  expect(acceptLabel({ merges: true })).toBe("Accept & merge");
  expect(acceptLabel({ merges: false })).toBe("Mark done");
  expect(acceptLabel(undefined)).toBe("Mark done"); // still being read
  const mod = read("mods/accept-card/main.js"), web = read("web/src/screens/Accept.tsx");
  expect(mod).toContain("acceptLabel(e)");
  expect(web).toContain("A.acceptLabel(e)");
});

test("the window's card and the web's read their words from here, not their own", () => {
  const mod = read("mods/accept-card/main.js"), web = read("web/src/screens/Accept.tsx");
  expect(mod).toContain('from "./core/accept.js"');
  expect(web).toContain("@core/accept.js");
  for (const w of ["Reading the task", "No summary.", "No proof artifact.", "Already accepted.", "Not ready right now"]) {
    expect(mod).not.toContain(w);
    expect(web).not.toContain(w);
  }
});

test("a ready spec or plan requires the submitted document to be visible before approval", () => {
  const spec = { kind: "spec", phase: "submitted", revision: 2, body: "The exact spec text." };
  const evidence = { planning: spec };
  expect(acceptLabel(evidence)).toBe("Accept spec");
  expect(canAcceptEvidence(evidence)).toBe(true);
  expect(canAcceptEvidence({ planning: { ...spec, body: "" } })).toBe(false);
  expect(canAcceptEvidence({ planning: { ...spec, phase: "draft" } })).toBe(false);
  expect(canAcceptEvidence({ planning: { ...spec, revision: null } })).toBe(false);
  expect(acceptLabel({ planning: { ...spec, kind: "plan" } })).toBe("Accept plan");
  expect(acceptLabel({ merges: true, planning: { ...spec, kind: "work" } })).toBe("Accept & merge");
});

test("task lists project only a spec or plan reference and phase", () => {
  const task = { kind: "spec", planning: { revisions: [{ revision: 1, body: "private spec" }, { revision: 2, body: "later draft" }], submitted: 1 } };
  const submitted = planningRow(task);
  expect(submitted).toEqual({ kind: "spec", phase: "submitted", revision: 1 });
  expect(planningActionLabel(submitted, true)).toBe("Review spec");
  task.planning.approval = { revision: 1 };
  const approved = planningRow(task);
  expect(approved).toEqual({ kind: "spec", phase: "approved", revision: 1 });
  expect(planningActionLabel(approved, false)).toBe("Open spec");
  expect(planningActionLabel({ kind: "work", phase: "submitted", revision: 1 }, true)).toBeNull();
  expect(planningRow({ kind: "spec", planning: { revisions: [] } })).toBeNull();
});
