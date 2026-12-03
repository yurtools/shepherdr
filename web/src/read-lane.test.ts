import { expect, test } from 'bun:test'
import { ReadLane, readJson, ReadFailure } from './read-lane.ts'
import { validWorktree } from '@shared/worktree-read.ts'

const deferred = <T>() => {
  let resolve!: (value:T)=>void
  const promise=new Promise<T>(r=>resolve=r)
  return {promise,resolve}
}
test('100 equal observations keep 500 directory rows and presentation references, including equal recovery',async()=>{
  const data={root:'/fixture',entries:Array.from({length:500},(_,i)=>({name:'file-'+i,dir:false}))}
  let fail=false,reads=0,notifications=0
  const lane=new ReadLane('directory',async()=>{reads++;if(fail)throw new Error('HTTP 503');return structuredClone(data)})
  lane.subscribe(()=>notifications++)
  await lane.request()
  const initial=lane.state.data
  const authority=lane.lane.authority()
  expect(notifications).toBe(1)
  for(let i=0;i<100;i++)await lane.request()
  expect([reads,notifications]).toEqual([101,1])
  expect(lane.state.data).toBe(initial)
  fail=true;await lane.request()
  expect(lane.state.data).toBe(initial);expect(lane.state.error).toBe('HTTP 503')
  expect(lane.lane.permits(authority)).toBe(false)
  fail=false;await lane.request()
  expect(lane.state.error).toBeUndefined();expect(lane.state.data).toBe(initial)
  expect(lane.lane.permits(authority)).toBe(false)
  expect(notifications).toBe(3)
})

test('many clicks and a poll during a sample latch one trailing read; no intermediate ready state',async()=>{
  const pending=[deferred<string>(),deferred<string>()]
  let reads=0
  const lane=new ReadLane('scope',()=>pending[reads++].promise)
  const manual:boolean[]=[]
  lane.subscribe(()=>manual.push(lane.state.manual))
  const first=lane.request()
  await Promise.all([lane.request(),lane.request(true),lane.request(true)])
  expect(reads).toBe(1)
  pending[0].resolve('old');await Bun.sleep(0)
  expect(reads).toBe(2);expect(lane.state.manual).toBe(true)
  pending[1].resolve('new');await first
  expect(lane.state.data).toBe('new')
  expect(manual).toEqual([true,true,false])
})

test('retired A cannot publish into reopened A; verified physical replacement drops other source data',async()=>{
  const old=deferred<any>()
  const a=new ReadLane('A',()=>old.promise)
  let calls=0;a.subscribe(()=>calls++)
  const first=a.request();a.dispose()
  const b=new ReadLane('A',async()=>({readSource:'new',text:'current'}))
  await b.request()
  old.resolve({readSource:'old',text:'late'});await first
  expect(calls).toBe(0);expect(b.state.data?.text).toBe('current')
  let next=false
  const c=new ReadLane('file',async()=>{if(next)throw new ReadFailure('Read failed','replaced');return {readSource:'original',text:'verified'}})
  await c.request();next=true;await c.request()
  expect(c.state.data).toBeUndefined();expect(c.state.error).toBe('Read failed')
})

test('HTTP, malformed and partial bodies are not successful empty data',async()=>{
  const real=globalThis.fetch
  try {
    for(const [status,body] of [[503,'{"root":"/fixture","entries":[]}'],[200,'{}'],[200,'{"root":"/fixture","entries":[],"partial":true}'],[200,'{"root":"/fixture","entries":[],"error":"failed"}'],[200,'invalid']] as const){
      globalThis.fetch=(async()=>new Response(body,{status})) as unknown as typeof fetch
      await expect(readJson('/fixture',x=>validWorktree('dir',x))).rejects.toThrow()
    }
    globalThis.fetch=(async()=>Response.json({root:'/fixture',entries:[]})) as unknown as typeof fetch
    expect(await readJson('/fixture',x=>validWorktree('dir',x))).toEqual({root:'/fixture',entries:[]})
  }finally{globalThis.fetch=real}
})

test('a malformed/partial response cannot falsely identify a replacement source',async()=>{
  const original=globalThis.fetch
  try {
    let body:any={root:'/fixture',entries:[{name:'kept',dir:false}],readSource:'old'}
    globalThis.fetch=(async()=>Response.json(body)) as unknown as typeof fetch
    const lane=new ReadLane('dir',()=>readJson('/fixture',x=>validWorktree('dir',x)))
    await lane.request();const good=lane.state.data
    body={error:'partial',partial:true,sourceVerified:true,readSource:'bogus'}
    await lane.request();expect(lane.state.data).toBe(good)
    body={error:'invalid',readSource:'unverified'}
    await lane.request();expect(lane.state.data).toBe(good)
    body={error:'New verified folder read failed',sourceVerified:true,readSource:'new'}
    await lane.request();expect(lane.state.data).toBeUndefined()
  } finally {globalThis.fetch=original}
})
