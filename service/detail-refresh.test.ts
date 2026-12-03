import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("native detail refresh controllers, replay and retained callbacks in an isolated Bun process", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const result = Bun.spawnSync([process.execPath, "test", "test/native/detail-refresh.test.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stdout.toString() + result.stderr.toString());
  expect(result.exitCode).toBe(0);
});
