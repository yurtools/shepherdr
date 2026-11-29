import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

// Native mock modules and their per-window caches stay in a separate Bun process.
test('native space creation retains the fallback terminal and machine-owned layout', () => {
  const result = Bun.spawnSync([process.execPath, 'test', fileURLToPath(new URL('../test/native/new-space-retention.test.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdout: 'pipe', stderr: 'pipe',
  });
  if (result.exitCode) throw new Error(new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr));
  expect(result.exitCode).toBe(0);
});
