import { expect, test } from 'bun:test';
import { migrateRoleProfiles, roleProfileId, selectedRoleProfile } from './role-profiles.js';

test('migration preserves role choices and approval behavior while reusing identical bundles', () => {
  const worker = { agent: 'codex', profile: 'work', installation: 'codex-work', model: 'old', perm: 'auto' };
  const cfg = {
    everywhere: { worker, approvals: { mode: 'rules', policy: 'Limit changes to this repository' } },
    machines: { linked: { worker: { agent: 'claude', model: 'other' }, approvals: { mode: 'assistant' } } },
    spaces: {
      local: { name: 'Repo', instructions: { worker: 'Run tests' }, tasks: { proof: true } },
      custom: { name: 'Another', worker: { ...worker, model: 'custom' }, approvals: { reviewer: 'assistant' } },
      duplicate: { name: 'Same settings', worker: { model: 'custom', ...Object.fromEntries(Object.entries(worker).filter(([key])=>key!=='model')) }, approvals: { reviewer: 'assistant' } },
    },
  };
  const original = structuredClone(cfg);
  let n = 0;
  const spaces = [{ id: 'linked/repo', machine: 'linked', folder: '/repos/one' }];
  migrateRoleProfiles(cfg, spaces, () => `profile-${++n}`);
  expect(n).toBe(3);
  expect(cfg.spaces.local).toEqual(original.spaces.local);
  expect(cfg.spaces['linked/repo'].folder).toBe('/repos/one');
  expect(roleProfileId(cfg, 'local')).toBe(roleProfileId(cfg, null));
  expect(roleProfileId(cfg, 'custom')).toBe(roleProfileId(cfg, 'duplicate'));
  expect(selectedRoleProfile(cfg, 'linked/repo')).toMatchObject({
    roles: { worker: { agent: 'claude', model: 'other' } }, approvals: { mode: 'rules' },
  });
  expect(selectedRoleProfile(cfg, 'custom')).toMatchObject({
    roles: { worker: { ...worker, model: 'custom' }, feature: null }, approvals: { reviewer: 'assistant' },
  });
  cfg.roleProfiles[roleProfileId(cfg, 'custom')].roles.worker.model = 'upgraded';
  expect(selectedRoleProfile(cfg, 'duplicate').roles.worker.model).toBe('upgraded');
  expect(selectedRoleProfile(cfg, 'local').roles.worker.model).toBe('old');
  migrateRoleProfiles(cfg, spaces, () => `profile-${++n}`);
  expect(n).toBe(3);
});

test('missing or incomplete assignments cannot fall through to legacy account or approvals', () => {
  const cfg = { everywhere: { roleProfile: 'broken', worker: { agent: 'claude' } } };
  expect(() => selectedRoleProfile(cfg, 'space')).toThrow('missing or invalid');
  cfg.roleProfiles = { broken: { name: 'Incomplete', roles: { worker: null }, approvals: {} } };
  expect(() => selectedRoleProfile(cfg, null)).toThrow('missing or invalid');
});
