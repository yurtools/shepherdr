import { expect, test } from 'bun:test';
import { previewTooling } from './instructions.js';

test('preview routes the role and bare Space to the host and handles older or offline helpers', async () => {
  let argv;
  const result = await previewTooling(async args => { argv = args; return { code: 0, stdout: JSON.stringify({ version: 1, rows: [], toolingChars: 12 }) }; }, 'worker', 'peer/space');
  expect(argv).toEqual(['herdr-task', 'instructions', '--role', 'worker', '--tooling-preview', '--json', '--space', 'space']);
  expect(result.toolingChars).toBe(12);
  await expect(previewTooling(async () => ({ code: 2, stdout: '' }), 'worker')).rejects.toThrow('unsupported');
  await expect(previewTooling(async () => { throw Error('offline'); }, 'reviewer')).rejects.toThrow('unavailable');
});
