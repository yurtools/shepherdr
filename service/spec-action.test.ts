import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from './actions.ts';

test('Make a spec uses the exact idle local Feature, honors its setting, and delivers the request once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shep-spec-action-'));
  const names = ['HERDR_TASK_SETTINGS', 'SHEPHERDR_HC', 'SHEPHERDR_DATA'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    const settings = process.env.HERDR_TASK_SETTINGS = join(root, 'settings.json');
    const hc = process.env.SHEPHERDR_HC = join(root, 'hc');
    process.env.SHEPHERDR_DATA = root;
    const terminal = { address: 't1', state: 'live', foreground: { name: 'codex', pid: 17 }, status: { state: 'idle', app: 'codex' },
      labels: { 'herdr.role': 'feature', 'herdr.feature': 'f1', 'herdr.coordinator.space': 's1' } };
    writeFileSync(hc, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(terminal)}'\n`, {mode: 0o700});
    writeFileSync(settings, JSON.stringify({ everywhere: { planning: { enable_spec: true } } }));
    const sent: unknown[][] = [];
    const hub: any = { async send(...args: unknown[]) { sent.push(args); return { code: 0 }; } };
    const compat: any = { addrOf: (id: string) => id === 't:t1' ? 't1' : null,
      spaceOf: (id: string) => id === 's1' ? { id, machine: null } : null };
    const action = { type: 'make-feature-spec', chat: 't:t1', space: 's1', feature: 'f1', request: 'spec-fixture-1412' };
    await expect(act(hub, { ...action, feature: 'sibling' }, compat)).rejects.toThrow('owning Feature Assistant');
    expect(await act(hub, action, compat)).toEqual({ ok: true });
    expect(await act(hub, action, compat)).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(['t1', expect.stringContaining('request ID spec-fixture-1412'), 'idle']);
    writeFileSync(settings, JSON.stringify({ everywhere: { planning: { enable_spec: true } }, spaces: { s1: { planning: { enable_spec: false } } } }));
    await expect(act(hub, { ...action, request: 'spec-fixture-disabled' }, compat)).rejects.toThrow('unavailable');
    expect(sent).toHaveLength(1);
  } finally {
    for (const name of names) {
      const value = previous[name];
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
