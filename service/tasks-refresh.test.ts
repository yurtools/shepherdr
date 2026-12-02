import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("real native Tasks refresh controller and retained callbacks pass in an isolated Bun process", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const result = Bun.spawnSync([process.execPath, "test", "test/native/tasks-refresh.test.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stdout.toString() + result.stderr.toString());
  expect(result.exitCode).toBe(0);
});
