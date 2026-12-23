import { expect, mock, test } from "bun:test";
import { built, byId, dispatch, fakeGpuiBase, fakeGpuiKit } from "./fake-gpui";
import { fakeHerdr } from "./fake-herdr";

const space = { id: "project-space", name: "Project", folder: "/project" };
const theme = new Proxy({}, { get: () => "#000000" });
let saved = "{}";
const overlays: unknown[] = [];
let nativeExec: (...args: any[]) => Promise<any> = async () => ({ code: 1, stdout: "", stderr: "" });

mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase({
  InputState: { new: () => {
    let value = "";
    return { on() {}, value: () => value, set_value: (next: string) => { value = next; } };
  } },
}));
mock.module("herdr", () => fakeHerdr({
  home: () => "/nonexistent-home",
  spaces: () => [space],
  machines: () => [],
  exec: (...args: any[]) => nativeExec(...args),
  theme: () => theme,
  openOverlay: (overlay: unknown) => { overlays.push(overlay); },
  readTextFile: async () => saved,
  writeTextFile: async (_path: string, contents: string) => { saved = contents; },
}));

const { default: Settings } = await import("../mods/shepherdr-settings/main.js");
const { toolingSection } = await import("../mods/shepherdr-settings/tooling-section.js");

test("Tooling saves skills at both levels and protects the built-in and inherited rows", async () => {
  saved = "{}";
  const view = Object.assign(new Settings(), { scope: null as string | null, folders: {}, kept: {}, tooling: {} as any });
  await view.load();
  const render = () => {
    built.length = 0;
    toolingSection(view, theme);
  };
  const click = async (id: string) => {
    render();
    const target = byId(id);
    expect(target).toBeDefined();
    const work: Promise<unknown>[] = [];
    expect(dispatch(target, "on_click", {
      spawn: (run: (context: unknown) => Promise<unknown>) => { work.push(run({ notify() {} })); },
    })).toEqual([target]);
    await Promise.all(work);
  };
  expect(view.shows("tooling")).toBe(true);
  render();
  expect(byId("tooling-remove-0")).toBeUndefined();
  await click("tooling-guide-SKILL.md");
  expect(overlays.at(-1)).toMatchObject({ mod: "coordinator", props: {
    view: "instructions", toolingPage: "SKILL.md", file: "/nonexistent-home/.config/herdr-core/tooling/shepherdr/SKILL.md",
  } });

  await click("tooling-add");
  view.tooling.edit.name.set_value("Build");
  view.tooling.edit.path.set_value("SKILL.md");
  await click("tooling-save");
  expect(view.tooling.error).toContain("absolute");
  expect(JSON.parse(saved)).toEqual({});
  view.tooling.edit.path.set_value("~/skills/build/SKILL.md");
  await click("tooling-save");
  expect(JSON.parse(saved).everywhere.tooling).toEqual([{ name: "Build", path: "~/skills/build/SKILL.md" }]);
  await click("tooling-edit-1");
  view.tooling.edit.description.set_value("Run the project's build checks.");
  await click("tooling-save");
  expect(JSON.parse(saved).everywhere.tooling[0].description).toBe("Run the project's build checks.");

  view.scope = space.id;
  view.tooling = {};
  expect(view.shows("tooling")).toBe(true);
  render();
  expect(byId("tooling-remove-0")).toBeUndefined();
  expect(byId("tooling-remove-1")).toBeUndefined();
  expect(byId("tooling-edit-1")).toBeUndefined();
  await click("tooling-guide-review.md");
  expect(overlays.at(-1)).toMatchObject({ props: { file: "/nonexistent-home/.config/herdr-core/tooling/shepherdr/review.md" } });
  await click("tooling-add");
  view.tooling.edit.name.set_value("Review");
  view.tooling.edit.path.set_value("/project/skills/review/SKILL.md");
  for (const role of ["coordinator", "feature", "planner", "worker"]) {
    await click(`tooling-role-${role}`);
  }
  await click("tooling-save");
  expect(JSON.parse(saved).spaces[space.id].tooling).toEqual([
    { name: "Review", path: "/project/skills/review/SKILL.md", roles: ["reviewer"] },
  ]);
  await click("tooling-remove-2");
  expect(JSON.parse(saved).spaces[space.id]).not.toHaveProperty("tooling");
  expect(JSON.parse(saved).everywhere.tooling).toHaveLength(1);
});

test('Tooling preview retains the selected role and reports an unavailable helper', async () => {
  const view = Object.assign(new Settings(), { scope: null, folders: {}, kept: {}, tooling: {} as any });
  await view.load();
  const render = () => { built.length = 0; toolingSection(view, theme); };
  const click = async (id: string) => {
    render(); const target = byId(id); expect(target).toBeDefined();
    const work: Promise<unknown>[] = [];
    dispatch(target, 'on_click', { notify() {}, spawn: (fn: any) => { work.push(fn({ notify() {} })); } });
    await Promise.all(work);
  };
  await click('preview-role-reviewer');
  await click('tooling-preview');
  expect(view.tooling.previewRole).toBe('reviewer');
  expect(view.tooling.previewError).toContain('unavailable');
  render();
  expect(byId('tooling-add')).toBeDefined();
});


test('switching roles discards an earlier native preview response', async () => {
  let resolve!: (value: any) => void;
  nativeExec = () => new Promise(done => { resolve = done; });
  const view = Object.assign(new Settings(), { scope: null, folders: {}, kept: {}, tooling: {} as any });
  await view.load();
  const render = () => { built.length = 0; toolingSection(view, theme); };
  const work: Promise<unknown>[] = [];
  const click = (id: string) => { render(); dispatch(byId(id)!, 'on_click', { notify() {}, spawn: (fn: any) => { work.push(fn({ notify() {} })); } }); };
  try {
    click('tooling-preview');
    click('preview-role-reviewer');
    resolve({ code: 0, stdout: JSON.stringify({ version: 1, rows: [], toolingChars: 123 }) });
    await Promise.all(work);
    expect(view.tooling.previewRole).toBe('reviewer');
    expect(view.tooling.previewResult).toBeNull();
  } finally { nativeExec = async () => ({ code: 1, stdout: '', stderr: '' }); }
});
