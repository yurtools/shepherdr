import { expect, test } from 'bun:test'
import type { Snapshot, Task } from '@shared/types.ts'
import { retainSnapshot, validSnapshot } from './snapshot-state.ts'
import { chatInventoryComplete } from './chat-state.ts'

const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const task = (id: string, extra = {}): Task => ({ id, name: id, readRevision: 'r1', ...extra } as Task)
const snapshot = (): Snapshot => ({ name:'Fixture', host:'local', user:'You', places:[{id:'p',chat:'p:p'}],
  machines:[{id:'local'}], tasks:[task('A'),task('B')], automations:{}, artifacts:[], asks:{}, needs:[], settings:[],
  taskReads:[{machine:null,hasGood:true}], spaceReads:[{machine:null,hasGood:true}] } as unknown as Snapshot)

test('equivalent reconnect retains Snapshot, and an unrelated field retains child arrays and rows', () => {
  const a = snapshot()
  expect(retainSnapshot(undefined,a)).toBe(a)
  expect(retainSnapshot(a,wire(a))).toBe(a)
  const incoming = { ...wire(a), user:'Someone' }, b = retainSnapshot(a,incoming)
  expect(b).not.toBe(a)
  expect(b).toEqual(incoming)
  for (const key of ['tasks','places','machines','settings','taskReads'] as const) expect(b[key]).toBe(a[key])
})

test('changes retain only fully equal uniquely identified rows and preserve wire order', () => {
  const a = snapshot(), incoming = wire(a)
  incoming.tasks = [incoming.tasks[1],task('C'),{...incoming.tasks[0],name:'Renamed'}]
  const b = retainSnapshot(a,incoming)
  expect(b.tasks).toEqual(incoming.tasks)
  expect(b.tasks[0]).toBe(a.tasks[1])
  expect(b.tasks[1]).toBe(incoming.tasks[1])
  expect(b.tasks[2]).not.toBe(a.tasks[0])
  expect(b.places).toBe(a.places)
})

test('matching IDs do not conceal ownership, revision, error, nested value or removed-field changes', () => {
  const a = snapshot()
  a.tasks[0] = task('A',{readError:'Old failure',featureOwner:{terminal:'old'},usage:{cpu:1}})
  for (const change of [
    (t: any) => t.readRevision='r2',
    (t: any) => t.featureOwner.terminal='new',
    (t: any) => t.usage.cpu=2,
    (t: any) => delete t.readError,
    (t: any) => t.actionError='Current owner unavailable',
  ]) {
    const incoming = wire(a); change(incoming.tasks[0])
    const b = retainSnapshot(a,incoming)
    expect(b.tasks[0]).not.toBe(a.tasks[0])
    expect(b.tasks[0]).toEqual(incoming.tasks[0])
    expect(b.tasks[1]).toBe(a.tasks[1])
  }
})

test('ambiguous IDs are never used to move old row references into a changed array', () => {
  const a = snapshot(); a.tasks = [task('A'),task('A',{name:'Other'})]
  const incoming = wire(a); incoming.tasks.reverse()
  const b = retainSnapshot(a,incoming)
  expect(b.tasks[0]).toBe(incoming.tasks[0]); expect(b.tasks[1]).toBe(incoming.tasks[1])
  const c = snapshot(), duplicate = wire(c); duplicate.tasks = [duplicate.tasks[0],wire(duplicate.tasks[0])]
  const d = retainSnapshot(c,duplicate)
  expect(d.tasks[0]).toBe(duplicate.tasks[0]); expect(d.tasks[1]).toBe(duplicate.tasks[1])
})

test('status changes remain observable and incomplete sources cannot authorize pruning', () => {
  const a = snapshot(), incoming = wire(a)
  incoming.taskReads![0] = {machine:null,hasGood:true,error:'Disconnected'}
  const b = retainSnapshot(a,incoming)
  expect(b.tasks).toBe(a.tasks)
  expect(b.taskReads).not.toBe(a.taskReads)
  expect(chatInventoryComplete(b)).toBe(false)
  expect(validSnapshot(b)).toBe(true)
  for (const bad of [null,{}, {...a,error:'Unavailable'}, {...a,partial:true}, {...a,tasks:[{id:'A'}]}, {...a,places:[{id:'p'}]}, {...a,machines:[null]}]) expect(validSnapshot(bad)).toBe(false)
})

test('deleted fields stay deleted and objects are not mutated', () => {
  const a = snapshot(); a.look = {tabs:true,worktrees:true,unread:true,red:true,green:true,filters:true,place:true,helpers:true}
  const incoming = wire(a); delete incoming.look
  const b = retainSnapshot(a,incoming)
  expect(Object.hasOwn(b,'look')).toBe(false)
  expect(a.look).toBeDefined()
  expect(b.tasks).toBe(a.tasks)
  expect(incoming.tasks).not.toBe(a.tasks)
})

test('unrelated updates no longer invalidate task/settings selectors, but changed task selectors do', () => {
  let retained = snapshot(), raw = retained
  let rawTaskChanges = 0, retainedTaskChanges = 0, retainedSettingsChanges = 0
  for (let n=1;n<=20;n++) {
    const incoming = {...wire(raw), user:`User ${n}`}
    const next = retainSnapshot(retained,incoming)
    rawTaskChanges += Number(raw.tasks[0] !== incoming.tasks[0])
    retainedTaskChanges += Number(retained.tasks[0] !== next.tasks[0])
    retainedSettingsChanges += Number(retained.settings !== next.settings)
    raw = incoming; retained = next
  }
  expect({rawTaskChanges,retainedTaskChanges,retainedSettingsChanges}).toEqual({rawTaskChanges:20,retainedTaskChanges:0,retainedSettingsChanges:0})
  const changed = wire(retained); changed.tasks[0].readRevision='r2'
  expect(retainSnapshot(retained,changed).tasks[0]).not.toBe(retained.tasks[0])
})
