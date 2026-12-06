import { expect, test } from 'bun:test';
import { managedCodexResume, roleRestartCall, restartRole } from '../core/role-restart.js';

const t = { address: 't4', created_ms: 21, pid: 41, labels: { 'herdr.role': 'feature' } };
const built = { resume: true, argv: ['env', '-u', 'CODEX_API_KEY', 'CODEX_HOME=/private/account', '/opt/bin/codex', '--no-daemon', 'resume', 'session-id'] };
const op = 'a'.repeat(12);
const status = (extra = {}) => ({ version: 1, owner: 'owner', operation: op, old: 't4', oldInstance: { created: 21, pid: 41 }, phase: 'launching', finished: false, ...extra });
const done = status({ phase: 'completed', finished: true, address: 't5', ownership: { verified: true } });
const reply = (out: any, code = 0) => ({ code, stdout: JSON.stringify(out), stderr: '' });
function fixture(responses: any[]) {
  const calls: any[] = [];
  return { calls, invoke: async (argv: string[]) => {
    calls.push(JSON.parse(argv[4]));
    const r = responses.shift(); if (r instanceof Error) throw r;
    if (!r) throw Error('unexpected extra helper call');
    return r;
  } };
}
const options = { pause: async () => {}, rounds: 2 };

test('only local managed Codex exact-session restarts select the owner workflow', () => {
  expect(managedCodexResume(t, built)).toBe(true);
  expect(managedCodexResume({ ...t, address: 'peer/t4' }, built)).toBe(false);
  expect(managedCodexResume({ ...t, labels: { 'herdr.role': 'worker' } }, built)).toBe(false);
  expect(managedCodexResume(t, { ...built, resume: false })).toBe(false);
  expect(managedCodexResume(t, { ...built, argv: ['codex', 'fresh prompt mentioning resume'] })).toBe(false);
  expect(managedCodexResume(t, { ...built, argv: ['claude', '--resume', 'session-id'] })).toBe(false);
});

test('normal client starts once and polls the exact owner attempt to verified completion', async () => {
  const f = fixture([reply(status()), reply(status({ phase: 'binding' })), reply(done)]);
  expect(await restartRole(f.invoke, t, built, 'pane', options)).toBe('t5');
  expect(f.calls.map(c => c.op)).toEqual(['start', 'status', 'status']);
  expect(f.calls[0]).toMatchObject({ old: 't4', expected: { created: 21, pid: 41 }, argv: built.argv, chat: 'pane', resume: true });
  expect(f.calls.slice(1)).toEqual(Array(2).fill({ version: 1, owner: 'owner', op: 'status', operation: op }));
});

test('a lost start response observes the original and never starts another action', async () => {
  const f = fixture([Error('transport lost'), reply(status()), reply(done)]);
  expect(await restartRole(f.invoke, t, built, 'pane', options)).toBe('t5');
  expect(f.calls.map(c => c.op)).toEqual(['start', 'status', 'status']);
  expect(f.calls[1]).toEqual({ version: 1, op: 'status', old: 't4' });
});

test('a definite refusal is preserved and does not adopt an older receipt', async () => {
  const f = fixture([reply({ version: 1, error: 'The requested agent process instance changed.' }, 1), reply(done)]);
  await expect(restartRole(f.invoke, t, built, 'pane', options)).rejects.toThrow('process instance changed');
  expect(f.calls).toHaveLength(1);
});

test('polling is bounded and preserves the attempt for recovery without another start', async () => {
  const f = fixture([reply(status()), reply(status()), reply(status())]);
  try { await restartRole(f.invoke, t, built, 'pane', options); throw Error('should not finish'); }
  catch (e: any) { expect(e.operation).toBe(op); expect(e.restart).toBe(true); }
  expect(f.calls.filter(c => c.op === 'start')).toHaveLength(1);
  expect(f.calls).toHaveLength(3);
});

test('failed, unverified, changed-attempt or foreign-owner results cannot become success', async () => {
  for (const invalid of [
    { ...done, phase: 'failed', message: 'Original agent preserved.' },
    { ...done, ownership: { verified: false } },
    { ...done, operation: 'b'.repeat(12) },
    { ...done, owner: 'foreign' },
    { ...done, oldInstance: { created: 22, pid: 41 } },
  ]) {
    const f = fixture([reply(status()), reply(invalid)]);
    await expect(restartRole(f.invoke, t, built, 'pane', options)).rejects.toThrow();
    expect(f.calls.filter(c => c.op === 'start')).toHaveLength(1);
  }
});

test('a lost start reply cannot adopt a receipt for another original instance', async () => {
  const f = fixture([Error('lost reply'), reply({ ...done, oldInstance: { created: 20, pid: 40 } })]);
  await expect(restartRole(f.invoke, t, built, 'pane', options)).rejects.toThrow('different original agent instance');
  expect(f.calls.map(c => c.op)).toEqual(['start', 'status']);
});

test('owner errors retain their actionable reason and no command text is manufactured', async () => {
  const f = fixture([reply({ version: 1, owner: 'owner', error: 'Saved session is unavailable.' }, 1)]);
  await expect(roleRestartCall(f.invoke, { op: 'status', operation: op }, 'owner')).rejects.toThrow('Saved session is unavailable');
  expect(f.calls[0]).toEqual({ version: 1, owner: 'owner', op: 'status', operation: op });
});
