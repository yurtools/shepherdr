import { expect, mock, test } from "bun:test";
import { built, fakeGpuiBase, fakeGpuiKit, type Call } from "./fake-gpui";
import { fakeHerdr } from "./fake-herdr";

type Context = { notify(): void };
class TestInput {
  private content = "";
  private handlers = new Map<string, (event: null, cx: Context) => void>();
  static new() { return new TestInput(); }
  value() { return this.content; }
  set_value(value: string) { this.content = value; }
  on(name: string, handler: (event: null, cx: Context) => void) { this.handlers.set(name, handler); }
  emit(name: string, cx: Context) { this.handlers.get(name)?.(null, cx); }
}

const scope = "project-space";
const theme = new Proxy({}, { get: () => "#000000" });
let saved = "{}";
mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase({ InputState: TestInput }));
mock.module("herdr", () => fakeHerdr({
  home: () => "/nonexistent-home", spaces: () => [{ id: scope, name: "Project", folder: "/project" }], machines: () => [],
  theme: () => theme, readTextFile: async () => saved,
  exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  writeTextFile: async (_path: string, value: string) => { saved = value; },
}));

const { default: Settings } = await import("../mods/shepherdr-settings/main.js");
const { storageInit, storageSection } = await import("../mods/shepherdr-settings/storage-section.js");

test("native Temporary folder edits use the active scope and clearing restores inheritance", async () => {
  const settings = new Settings();
  settings.scope = null;
  settings.folders = {};
  settings.kept = {};
  await settings.load();
  settings.storage = storageInit(settings);
  const input = settings.storage.input as TestInput;
  const render = () => {
    built.length = 0;
    storageSection(settings, theme, "Storage");
  };
  const edit = async (value: string) => {
    const work: Promise<unknown>[] = [];
    const cx = { notify() {}, spawn: (run: (context: Context) => Promise<unknown>) => { work.push(run({ notify() {} })); } };
    input.set_value(value);
    input.emit("submit", cx);
    await Promise.all(work);
  };
  render();
  expect(built.some((element) => element.calls.some(([method, values]: Call) => method === "accessibility_label" && values[0] === "Temporary folder"))).toBe(true);
  await edit("relative");
  expect(settings.storage.error).toBe("Enter an absolute path or a path starting with ~/.");
  expect(JSON.parse(saved)).toEqual({});
  await edit("/shared scratch");
  expect(JSON.parse(saved).everywhere.storage.temp_folder).toBe("/shared scratch");
  settings.scope = scope;
  render();
  expect(input.value()).toBe("/shared scratch");
  await edit("~/space scratch");
  expect(JSON.parse(saved).spaces[scope].storage.temp_folder).toBe("~/space scratch");
  await edit("");
  expect(input.value()).toBe("/shared scratch");
  expect(JSON.parse(saved).spaces[scope]).not.toHaveProperty("storage");
});
