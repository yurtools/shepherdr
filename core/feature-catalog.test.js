import { expect, test } from 'bun:test';
import { FeatureCatalog, featureScope, featureRequestArgs } from './feature-catalog.js';
import { assistantOf } from './spaces.js';
const local = { machine: null, owner: 'core-here', space: 'sp1' };
const alpha = { machine: 'alpha', owner: 'core-alpha', space: 'alpha/sp1' };
const beta = { machine: 'alpha>beta', owner: 'core-beta', space: 'alpha>beta/sp1' };
const row = name => ({ id: 'feature', space: 'sp1', name, status: 'active' });
const reply = (scope, fields) => ({
  code: 0, stderr: '', stdout: JSON.stringify({ version: 1, owner: scope.owner, space: 'sp1', ...fields })
});
const err = (code, stderr = '') => ({ code, stderr, stdout: '' });

test('machine-qualified space, Feature and view IDs are unwrapped once at the client boundary', () => {
  const { on, argv } = featureRequestArgs(beta, { op: 'session', id: 'alpha>beta/feature', terminal: 'alpha>beta/t1',
    pane: 'alpha>beta/p1', tab: 'tab1', session: 'logical-id' });
  expect(on).toBe('alpha');
  expect(argv.slice(0, 7)).toEqual(['hc', 'exec', '--on', 'beta', '--timeout', '20', '--']);
  expect(argv.slice(7, 9)).toEqual(['sh', '-c']);
  expect(JSON.parse(argv.at(-1))).toEqual({ version: 1, owner: 'core-beta', space: 'sp1', op: 'session', id: 'feature',
    terminal: 't1', pane: 'p1', tab: 'tab1', session: 'logical-id' });
  expect(featureRequestArgs(alpha, { op: 'list' }).on).toBe('alpha');
  expect(featureRequestArgs(local, { op: 'list' }).on).toBeNull();
  for (const space of ['beta/sp1', 'alpha/alpha/sp1', 'alpha/sp1/extra', 'sp1\n', '..'])
    expect(() => featureScope({ ...alpha, space })).toThrow();
  for (const id of ['beta/feature', 'alpha/alpha/feature', 'feature\n', '../feature'])
    expect(() => featureRequestArgs(alpha, { op: 'get', id })).toThrow();
  expect(() => featureRequestArgs(alpha, { op: 'get', id: 'feature', owner: 'other' })).toThrow();
  expect(() => featureRequestArgs(alpha, { op: 'session', id: 'feature', pane: 'beta/p1' })).toThrow();
  expect(() => featureScope({ ...alpha, machine: 'alpha>>beta' })).toThrow();
  expect(() => featureRequestArgs(alpha, { op: 'create', id: 'new', context: 'é'.repeat(48_000) })).toThrow('too large');
});

test('list caches stay with machine, expected core and bare space; offline is never an empty success', async () => {
  let replies = new Map([[null, reply(local, { features: [row('Local')] })],
    ['alpha', reply(alpha, { features: [row('Alpha')] })]]);
  const catalog = new FeatureCatalog(async (_argv, on) => replies.get(on));
  expect((await catalog.list(local)).features).toEqual([row('Local')]);
  expect((await catalog.list(alpha)).features).toEqual([row('Alpha')]);
  replies.set('alpha', err(5, '{"error":{"kind":"unavailable","message":"lost the line"}}'));
  const offline = await catalog.list(alpha);
  expect(offline).toMatchObject({ status: 'offline', stale: true, features: [row('Alpha')] });
  expect(offline.fetchedAt).toBeNumber();
  expect(catalog.cached(local)).toMatchObject({ status: 'ok', stale: false, features: [row('Local')] });
  expect(catalog.cached(beta)).toMatchObject({ status: 'unknown', features: null });
  expect(catalog.cached({ ...alpha, owner: 'new-owner' }).features).toBeNull();
  expect(catalog.cached({ ...alpha, space: 'alpha/sp2' }).features).toBeNull();
  replies.set('alpha', err(5, 'hc: unavailable: connection closed'));
  expect(await catalog.list(alpha)).toMatchObject({ status: 'offline', stale: true, features: [row('Alpha')] });
  replies.set('alpha', err(1, 'failed to read store'));
  expect(await catalog.list(alpha)).toMatchObject({ status: 'error', stale: true, features: [row('Alpha')] });
  replies.set('alpha', err(44));
  expect(await catalog.list(alpha)).toMatchObject({ status: 'unsupported', stale: true, features: [row('Alpha')] });
  replies.set('alpha', reply(alpha, { features: [] }));
  expect(await catalog.list(alpha)).toMatchObject({ status: 'ok', stale: false, features: [] });
  expect(catalog.cached(local).features).toEqual([row('Local')]);
});

test('missing, old, malformed and wrong-owner helpers fail explicitly, never route locally', async () => {
  let result = err(44);
  const calls = [];
  const catalog = new FeatureCatalog(async (argv, on) => { calls.push({ argv, on }); return result; });
  for (const bad of [err(44), err(2, 'invalid choice: feature-catalog'), err(1, 'unknown subcommand feature-catalog'), { code: 0, stdout: '{"version":2}', stderr: '' }]) {
    result = bad;
    expect(await catalog.list(beta)).toMatchObject({ status: 'unsupported', features: null, stale: false });
  }
  result = reply(alpha, { features: [] }); // same first hop, wrong core
  expect(await catalog.list(beta)).toMatchObject({ status: 'error', code: 'scope-mismatch', features: null });
  result = { code: 0, stdout: 'not JSON', stderr: '' };
  expect(await catalog.list(beta)).toMatchObject({ status: 'error', code: 'invalid-reply', features: null });
  expect(calls.every(c => c.on === 'alpha' && c.argv.slice(0, 4).join(' ') === 'hc exec --on beta')).toBe(true);
});

test('late responses and mutations cannot erase a newer list or bless stale rows', async () => {
  const deferred = [];
  const c = new FeatureCatalog(() => new Promise(resolve => deferred.push(resolve)));
  const first = c.list(alpha), second = c.list(alpha);
  deferred[1](reply(alpha, { features: [row('New')] }));
  expect((await second).features).toEqual([row('New')]);
  deferred[0](reply(alpha, { features: [row('Old')] }));
  expect((await first).features).toEqual([row('New')]);
  const list = c.list(alpha);
  const rename = c.call(alpha, 'rename', { id: 'alpha/feature', name: 'Renamed' });
  deferred[3](reply(alpha, { feature: row('Renamed') }));
  expect(await rename).toEqual(row('Renamed'));
  deferred[2](reply(alpha, { features: [row('Old')] }));
  expect(await list).toMatchObject({ status: 'stale', stale: true, features: [row('New')] });
});

test('validated success envelope and records cannot substitute a space, owner or Feature', async () => {
  let result;
  const catalog = new FeatureCatalog(async () => result);
  for (const fields of [
    { features: [{ ...row('Wrong'), space: 'sp2' }] },
    { features: [{ ...row('Wrong'), id: 'alpha/feature' }] },
    { features: [{ ...row('Wrong'), machine: 'alpha' }] },
    { features: [row('One'), row('Two')] },
    { features: null },
  ]) {
    result = reply(alpha, fields);
    expect(await catalog.list(alpha)).toMatchObject({ status: 'error', code: 'invalid-reply', features: null });
  }
  result = reply(alpha, { feature: { ...row('Wrong'), id: 'other' } });
  await expect(catalog.call(alpha, 'get', { id: 'feature' })).rejects.toThrow('different Feature');
  await expect(catalog.call(alpha, 'get', { id: 'feature', space: 'sp2' })).rejects.toThrow('override');
  result = reply(alpha, { capabilities: { catalog: 1, featureTemplatePresent: true, approvalHelperPresent: false, remoteLaunch: false } });
  expect(await catalog.call(alpha, 'capabilities')).toMatchObject({ catalog: 1, remoteLaunch: false });
  result = reply(alpha, { capabilities: { catalog: 1, featureTemplatePresent: true, approvalHelperPresent: true, remoteLaunch: true } });
  await expect(catalog.call(alpha, 'capabilities')).rejects.toThrow('guarded capability');
});

test('ordinary remote Assistant selection still matches its machine and role, not the Feature twin', () => {
  const ordinary = (address, role) => ({ address, state: 'live', labels: { 'herdr.role': role, 'herdr.coordinator.space': 'sp1' } });
  const terminals = [ordinary('t1', 'coordinator'), ordinary('alpha/t2', 'feature'),
    ordinary('beta/t1', 'coordinator'), ordinary('alpha/t1', 'coordinator')];
  expect(assistantOf({ id: 'alpha/sp1', machine: 'alpha' }, terminals)).toBe(terminals[3]);
  expect(assistantOf({ id: 'beta/sp1', machine: 'beta' }, terminals)).toBe(terminals[2]);
  expect(assistantOf({ id: 'sp1', machine: null }, terminals)).toBe(terminals[0]);
});

test('real bootstrap through a fake trusted hop distinguishes missing and old helpers', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'feature-route-'));
  try {
    const first = join(root, 'alpha'), target = join(root, 'beta'), bin = join(root, 'bin');
    for (const folder of [first, join(target, '.local/bin'), bin]) mkdirSync(folder, { recursive: true });
    // The only hc on PATH is this fixture. It accepts one expected existing
    // hop and cannot contact a real core. The bootstrap itself runs unchanged.
    writeFileSync(join(bin, 'hc'), '#!/bin/sh\n[ "$1 $2 $3 $4 $5 $6" = "exec --on beta --timeout 20 --" ] || exit 90\nshift 6\nHOME="$BETA_HOME" exec "$@"\n', { mode: 0o755 });
    const calls = [];
    const catalog = new FeatureCatalog(async (argv, on) => {
      calls.push(on);
      const r = Bun.spawnSync(argv, { env: { HOME: first, BETA_HOME: target, PATH: bin + ':/usr/bin:/bin' }, stdout: 'pipe', stderr: 'pipe' });
      return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
    });
    expect(await catalog.list(beta)).toMatchObject({ status: 'unsupported', features: null });
    const helper = join(target, '.local/bin/herdr-task');
    writeFileSync(helper, '#!/bin/sh\necho "invalid choice: feature-catalog" >&2\nexit 2\n', { mode: 0o755 });
    expect(await catalog.list(beta)).toMatchObject({ status: 'unsupported', features: null });
    // A protocol fixture in the selected destination receives the actual
    // argument; the real installed bundle is tested by test_machine_sync.py.
    writeFileSync(helper, '#!/bin/sh\n[ "$1" = feature-catalog ] || exit 91\nprintf "%s" "$2" > "$HOME/received"\nprintf \'%s\\n\' \'{"version":1,"owner":"core-beta","space":"sp1","features":[]}\'\n', { mode: 0o755 });
    expect(await catalog.list(beta)).toMatchObject({ status: 'ok', features: [] });
    expect(JSON.parse(readFileSync(join(target, 'received'), 'utf8'))).toEqual({
      version: 1, owner: 'core-beta', space: 'sp1', op: 'list'
    });
    expect(calls).toEqual(['alpha', 'alpha', 'alpha']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
