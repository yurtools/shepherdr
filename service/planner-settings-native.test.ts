import { expect, mock, test } from "bun:test";
import { built, byId, dispatch, fakeGpuiBase, fakeGpuiKit } from "./fake-gpui";
import { fakeHerdr } from "./fake-herdr";

const space = { id: "project-space", name: "Project", folder: "/project" };
const theme = new Proxy({}, { get: () => "#000000" });
let saved = "{}";

mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase());
mock.module("herdr", () => fakeHerdr({
  home: () => "/nonexistent-home",
  spaces: () => [space],
  machines: () => [],
  exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  theme: () => theme,
  readTextFile: async () => saved,
  writeTextFile: async (_path: string, contents: string) => { saved = contents; },
}));

const { default: Settings } = await import("../mods/shepherdr-settings/main.js");

test("Require Assistant saves and updates the checkbox at Everywhere and space scope", async () => {
  saved = "{}";
  const settings = new Settings();
  settings.scope = null;
  settings.folders = {};
  settings.kept = {};
  await settings.load();

  const checkbox = () => {
    built.length = 0;
    settings.planner(theme);
    return byId("planning-require_plan");
  };
  const click = async () => {
    const work: Promise<unknown>[] = [];
    const cx = { spawn: (run: (context: unknown) => Promise<unknown>) => { work.push(run({ notify() {} })); } };
    const box = checkbox();
    expect(dispatch(box, "on_click", cx)).toEqual([box]);
    await Promise.all(work);
    await settings.load();
  };

  expect(checkbox().kids).toEqual([""]);
  await click();
  expect(JSON.parse(saved).everywhere.planning.require_plan).toBe(true);
  expect(checkbox().kids).toEqual(["✓"]);

  settings.scope = space.id;
  expect(checkbox().kids).toEqual(["✓"]);
  await click();
  expect(JSON.parse(saved).spaces[space.id].planning.require_plan).toBe(false);
  expect(checkbox().kids).toEqual([""]);
  await click();
  expect(JSON.parse(saved).spaces[space.id]).not.toHaveProperty("planning");
  expect(checkbox().kids).toEqual(["✓"]);
  settings.scope = null;
  expect(JSON.parse(saved).everywhere.planning.require_plan).toBe(true);
  await click();
  expect(JSON.parse(saved).everywhere).not.toHaveProperty("planning");
  expect(checkbox().kids).toEqual([""]);
});
