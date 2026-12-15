import { expect, test } from 'bun:test';
import { makeSpecMessage, readyForSpec, specEnabled } from './spec-action.js';

test('a space override controls the local Make a spec action', () => {
  const config = { everywhere: { planning: { enable_spec: true } }, spaces: { local: { planning: { enable_spec: false } } } };
  expect(specEnabled(config, 'local')).toBe(false);
  expect(specEnabled(config, 'another')).toBe(true);
  expect(specEnabled({}, 'another')).toBe(false);
});

test('only an idle, live local Assistant for the exact Feature may receive the spec request', () => {
  const feature = { id: 'f1', space: 'sp1' };
  const terminal = { address: 't1', state: 'live', foreground: { name: 'codex', pid: 17 }, status: { state: 'idle', app: 'codex' },
    labels: { 'herdr.role': 'feature', 'herdr.feature': 'f1', 'herdr.coordinator.space': 'sp1' } };
  expect(readyForSpec(terminal, feature)).toBe(true);
  expect(readyForSpec(terminal, { ...feature, id: 'f2' })).toBe(false);
  expect(readyForSpec({ ...terminal, address: 'vm/t1' }, feature)).toBe(false);
  expect(readyForSpec({ ...terminal, foreground: { name: 'bash', pid: 17 } }, feature)).toBe(false);
  expect(readyForSpec({ ...terminal, status: { state: 'blocked' } }, feature)).toBe(false);
  expect(readyForSpec({ ...terminal, labels: { ...terminal.labels, 'herdr.task': 'project#2' } }, feature)).toBe(false);
  expect(readyForSpec({ ...terminal, labels: { ...terminal.labels, 'herdr.feature.binding': 'gated' } }, feature)).toBe(false);
});

test('spec action carries an idempotent request and a planning-only assignment', () => {
  expect(makeSpecMessage('spec-fixture-123')).toContain('request ID spec-fixture-123');
  expect(makeSpecMessage('spec-fixture-123')).toContain('request for the spec and plan');
  expect(() => makeSpecMessage('spec\nstart every worker')).toThrow('Invalid spec request');
});
