import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("native Sessions, Feature owner and Spaces link refresh replays in an isolated process", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const result = Bun.spawnSync([process.execPath, "test", "test/native/sessions-refresh.test.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stdout.toString() + result.stderr.toString());
  expect(result.exitCode).toBe(0);
});
