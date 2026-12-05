import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

// Host module mocks are process-local. Keep the native row/Chat tests in
// isolated processes, using the root's test preload. Includes real owner-side
// routing/header projections and paged large-log replay.
for (const name of ["task-open-limit","task-routing","task-chat-loading","task-mode-switch"]) {
  test(`native ${name} replay passes`, () => {
    const root = fileURLToPath(new URL("../", import.meta.url));
    const result = Bun.spawnSync([process.execPath, "test", "test/native/" + name + ".test.ts"], {cwd:root,stdout:"pipe",stderr:"pipe"});
    if (result.exitCode !== 0) throw new Error(result.stdout.toString() + result.stderr.toString());
    expect(result.exitCode).toBe(0);
  }, 30000);
}
