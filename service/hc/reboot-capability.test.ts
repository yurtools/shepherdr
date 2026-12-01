import { test, expect } from 'bun:test'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CoreClient } from './client.ts'
import { FrameReader, encodeFrame, FRAME, rebootCapability, type CoreHello } from './protocol.ts'

const methods = ['terminal.run', 'terminal.list', 'terminal.get', 'terminal.label', 'terminal.attach', 'terminal.send', 'terminal.wait', 'terminal.read', 'terminal.keys', 'terminal.interrupt', 'terminal.kill', 'events.subscribe', 'doc.get', 'doc.set', 'file.read', 'file.write', 'machine.exec', 'machine.list', 'server.status']
const hello: CoreHello = { version: '0.1.21', generation: 1, core: { id: 'fixture-core', name: 'fixture' }, framed: true, methods, features: ['framed', 'status'] }
const schema = { info: { version: hello.version }, methods: methods.map(name => ({ name })) }

test('exact control has no supported v1 contract; ordinary send/kill/status and even self-asserted features are insufficient', () => {
  const cap = rebootCapability(hello, schema)
  expect(cap).toEqual({ version: 1, available: false, code: 'no-verified-exact-instance-contract', reason: 'No verified core contract for exact-instance delivery, stop, exit evidence and no collateral.' })
  expect(rebootCapability({ ...hello, version: '0.1.99', features: ['exact-instance-stop'] }, { ...schema, info: { version: '0.1.99' } })).toEqual(cap)
  expect(rebootCapability({ ...hello, generation: 2 }, schema).code).toBe('core-schema-unverified')
  expect(rebootCapability(hello, { ...schema, info: { version: '0.1.20' } }).code).toBe('core-schema-unverified')
  expect(rebootCapability(hello, { ...schema, methods: [] }).code).toBe('core-schema-unverified')
})

test('negotiates without requiring stop capability; observation is tied to this connection and discarded on close', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shep-cap-')), path = join(dir, 'rpc.sock')
  const calls: string[] = []
  const server = createServer(socket => {
    let plain = Buffer.alloc(0), framed = false
    const frameReader = new FrameReader()
    const frames = (bytes: Buffer) => frameReader.push(bytes, (_channel, _kind, payload) => {
      const r = JSON.parse(payload.toString())
      calls.push(r.method)
      socket.write(encodeFrame(0, FRAME.data, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: r.id, result: schema }))))
    })
    socket.on('data', data => {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
      if (framed) return frames(bytes)
      plain = Buffer.concat([plain, bytes])
      const end = plain.indexOf(10)
      if (end < 0) return
      const r = JSON.parse(plain.subarray(0, end).toString()); calls.push(r.method)
      socket.write(JSON.stringify({ jsonrpc: '2.0', id: r.id, result: hello }) + '\n')
      framed = true
      if (plain.length > end + 1) frames(plain.subarray(end + 1))
    })
  })
  let client: CoreClient | undefined
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve) })
    client = await CoreClient.open(path)
    expect(client.rebootCapability).toEqual(rebootCapability(hello, schema))
    expect(calls).toEqual(['hello', 'rpc.discover'])
    client.close()
    expect(client.rebootCapability).toBeNull()
  } finally {
    client?.close()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})
