import { expect, mock, test } from 'bun:test';
import { fakeHerdr } from '../../service/fake-herdr';
import { pushBody } from '../../core/settings-mirror.js';

mock.module('herdr', () => fakeHerdr({ home: () => '/fixture', exec: async () => ({ stdout: 'null' }) }));
const { changeClosedSpace } = await import('../../mods/spaces-chat/closed-space-settings.js');

const cfg = {
  everywhere: { roleProfile: 'default' },
  spaces: { 'peer/sp-old': { folder: '/original', roleProfile: 'research', tasks: { merge: 'ask' }, backup: { arm: 'one' } },
    'peer/sp-active': { roleProfile: 'other' }, 'sp-local': { roleProfile: 'local' } },
  hiddenClosedSpaces: { 'sp-other': true },
  roleProfiles: { research: { name: 'Research' } },
};

test('removing a closed space drops only its saved settings and suppresses it for its linked machine', () => {
  const changed = changeClosedSpace(cfg, 'peer/sp-old');
  expect(changed).toEqual({ ...cfg, version: 1, spaces: { 'peer/sp-active': cfg.spaces['peer/sp-active'], 'sp-local': cfg.spaces['sp-local'] },
    hiddenClosedSpaces: { 'sp-other': true, 'peer/sp-old': true } });
  expect(JSON.parse(pushBody(changed, 'peer'))).toMatchObject({ spaces: { 'sp-active': { roleProfile: 'other' } }, hiddenClosedSpaces: { 'sp-old': true } });
  expect(JSON.parse(pushBody(changed, 'other')).hiddenClosedSpaces).toBeUndefined();
  expect(() => changeClosedSpace(changed, 'peer/sp-old')).toThrow('already removed or reopened');
});

test('reopening carries settings to the new space and retains a spent backup as Off', () => {
  const changed = changeClosedSpace(cfg, 'peer/sp-old', { id: 'peer/sp-new', machine: 'peer', name: 'Research', folder: '/moved' }, 'one');
  expect(changed.spaces['peer/sp-new']).toEqual({ name: 'Research', machine: 'peer', folder: '/moved',
    roleProfile: 'research', tasks: { merge: 'ask' }, backup: {} });
  expect(changed.spaces['peer/sp-old']).toBeUndefined();
  expect(() => changeClosedSpace(cfg, 'peer/sp-old', { id: 'peer/sp-active' })).toThrow('already has settings');
  expect(cfg.spaces['peer/sp-old'].folder).toBe('/original');
});

test('a spent inherited backup stays off when the space gets its new ID', () => {
  const current = { everywhere: { backup: { roleProfile: 'new-default', arm: 'now' } } };
  const opened = { id: 'sp-new', machine: null, name: 'Restored', folder: '/restored' };
  expect(changeClosedSpace(current, 'sp-old', opened, 'now').spaces['sp-new'].backup).toEqual({});
  expect(changeClosedSpace(current, 'sp-old', opened, 'previous').spaces['sp-new'].backup).toBeUndefined();
});
