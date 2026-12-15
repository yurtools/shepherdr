import { expect, test } from 'bun:test'
import { socketUrl } from './link.ts'

test('socket protocol opts into snapshots and preserves the serving prefix', () => {
  expect(socketUrl('http://127.0.0.1:1234/?place=fixture').href).toBe('ws://127.0.0.1:1234/api/ws?protocol=snapshot-v1')
  expect(socketUrl('https://example.invalid/shepherdr/?task=A').href).toBe('wss://example.invalid/shepherdr/api/ws?protocol=snapshot-v1')
})
