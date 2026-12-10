import { expect, test } from 'bun:test'
import { artifactRoute, artifactInPlace, artifactWorkspace, artifactListCurrent } from './artifact-route.ts'
import { decide, screenOfUrl, stepsTo, urlOf } from './nav.ts'
import type { Artifact, Snapshot } from '@shared/types.ts'
const a = { id: 'proof-1234', place: 'A', machine: undefined }
const snap = { places: [{ id: 'A', cwd: '/a' }, { id: 'B', cwd: '/b' }, { id: 'vm/A', cwd: '/a' }], artifacts: [a] } as unknown as Snapshot

test('proof from A resolves A while B is selected; a missing owner never falls back', () => {
  expect(artifactRoute(snap, a.id)).toEqual({ artifact: '/proof-1234', place: 'A' })
  expect(artifactRoute({ ...snap, places: snap.places.filter((p) => p.id !== 'A') }, a.id).error).toContain('owning space')
  expect(artifactRoute({ ...snap, artifacts: [{ ...a, place: '' } as any] }, a.id).error).toContain('owning space')
})
test('identical remote and local IDs retain the requested machine', () => {
  const s = { ...snap, artifacts: [a, { ...a, machine: 'vm', place: 'vm/A' }] } as Snapshot
  expect(artifactRoute(s, a.id).error).toContain('ambiguous')
  expect(artifactRoute(s, a.id, 'vm')).toEqual({ artifact: 'vm/proof-1234', place: 'vm/A' })
  expect(artifactRoute(s, a.id, null)).toEqual({ artifact: '/proof-1234', place: 'A' })
})
test('artifact history retains machine and explicit version; close/back have coherent places', () => {
  const b = screenOfUrl('?place=B', false, () => 'chat') as any
  const opened = { ...b, place: 'vm/A', viewer: { artifact: 'vm/proof-1234', v: 2 } }
  const url = urlOf(opened, true, '/')
  expect(screenOfUrl(url.slice(url.indexOf('?')), false, () => 'chat').viewer).toEqual(opened.viewer)
  expect(stepsTo(opened).map((s) => [s.place, s.viewer?.artifact])).toEqual([['vm/A', undefined], ['vm/A', 'vm/proof-1234']])
  expect(decide({ shep: 1, key: '', prev: null, screen: b }, opened)).toBe('push')
  expect(decide({ shep: 1, key: '', prev: null, screen: opened }, { ...opened, viewer: null })).toBe('replace')
})

test('a CLI link identifies its original core even when machine aliases or serving host change', () => {
  const s = { ...snap, machines: [{ machine: 'renamed-vm', coreId: 'core-remote' }],
    artifacts: [a, { ...a, machine: 'renamed-vm', place: 'vm/A' }] } as Snapshot
  expect(artifactRoute(s, 'old-name/proof-1234', undefined, 'core-remote')).toEqual({ artifact: 'renamed-vm/proof-1234', place: 'vm/A', origin: 'core-remote' })
  expect(artifactRoute(s, a.id, undefined, 'deleted-core').error).toContain('original machine')
  expect(artifactRoute({ ...s, machines: [{ coreId: 'core-local', here: true }] as any }, a.id, undefined, 'core-local').artifact).toBe('/proof-1234')
});

test('a cached sidebar proof cannot follow a later selection of B or a deleted owner', () => {
 expect(artifactInPlace(snap, '/proof-1234', 'A')).toBe(a as any)
 expect(artifactInPlace(snap, '/proof-1234', 'B')).toBeNull()
 expect(artifactInPlace(snap, undefined, 'A')).toBeNull()
 expect(artifactInPlace({ ...snap, places: [] }, '/proof-1234', 'A')).toBeNull()
});


test('workspace artifacts use exact owner and machine, not the shared repository; stale actions are fenced', () => {
 const artifact=(id:string,place:string,folder='/repo',machine?:string):Artifact=>({id,place,folder,machine,store:`${machine??''}|${folder}`,title:id,v:1,at:1,when:'now',by:'',keeper:'',versions:[]});
 const local=artifact('one','A'), sibling=artifact('two','B');
 const legacy=artifact('legacy',''), worktree=artifact('tree','A','/other');
 const remote=artifact('one','vm/A','/repo','vm');
 const scoped={host:'local',places:[{id:'A',machine:'local',store:{key:'|/repo'}},{id:'B',machine:'local',store:{key:'|/repo'}},{id:'vm/A',machine:'vm'}],artifacts:[local,sibling,legacy,worktree,remote]} as unknown as Snapshot;
 expect(artifactWorkspace(scoped,'A')).toMatchObject({items:[local,worktree],unassigned:1,verified:true,available:true});
 expect(artifactWorkspace(scoped,'B').items).toEqual([sibling]);expect(artifactWorkspace(scoped,'vm/A').items).toEqual([remote]);
 expect(artifactWorkspace(scoped,'missing')).toMatchObject({items:[],verified:false,available:false});
 expect(artifactListCurrent(scoped,'A',false,'A',false,local as any)).toBe(true);
 expect(artifactListCurrent(scoped,'B',false,'A',false,local as any)).toBe(false);
 expect(artifactListCurrent(scoped,'A',true,'A',false,local as any)).toBe(false);
 expect(artifactListCurrent(scoped,'A',false,'A',false,sibling as any)).toBe(false);
 const degraded={...scoped,taskReads:[{machine:null,hasGood:true,error:'source unavailable'}]};
 expect(artifactWorkspace(degraded,'A').verified).toBe(false);
 expect(artifactListCurrent(degraded,'A',false,'A',false,local as any)).toBe(false);
 expect(artifactListCurrent(degraded,'A',true,'A',true,local as any)).toBe(true); // All retains its independent artifact source
 const moved={...scoped,artifacts:scoped.artifacts.map(a=>a.id==='one'&&!a.machine?{...a,place:'B'}:a)};
 expect(artifactListCurrent(moved,'A',false,'A',false,local as any)).toBe(false);
});
