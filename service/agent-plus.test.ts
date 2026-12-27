import { expect,test } from 'bun:test'
import { mkdtempSync,writeFileSync,readFileSync,existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { act } from './actions.ts'

const caps={managed:true,chat:true,permissionHooks:true,independentReviewer:true,nativeReview:false}
const native={id:'work',name:'Codex Work',agent:'codex',installation:'verified',profile:'work',home:'/fixture/account',enabled:true,builtin:false,available:true,executable:'/fixture/bin/codex',resolvedExecutable:'/fixture/bin/codex',args:['--image','a file.png'],adapter:'codex-native',capabilities:caps}
const term={id:'my-terminal',name:'Private CLI',adapter:'terminal',home:null,executable:'/fixture/proprietary',resolvedExecutable:'/fixture/proprietary',args:['--name','one two'],enabled:true,builtin:false,available:true,capabilities:{managed:false,chat:false,permissionHooks:false,independentReviewer:false,nativeReview:false}}
const acp={...term,id:'goose-local',name:'Goose ACP',adapter:'acp',executable:'/fixture/goose',args:['acp'],available:false}
const disabled={...term,id:'disabled',name:'Disabled CLI',enabled:false,available:false}
const missing=(i:number)=>({...term,id:'missing-'+i,name:'Missing '+i,available:false})
const encode=(v:any)=>({code:0,stdout:Buffer.from(JSON.stringify(v)).toString('base64'),stderr:''})

async function fixture(testCase:(f:any)=>Promise<void>){
 const home=mkdtempSync(join(tmpdir(),'registered-plus-')),app=join(home,'app'),log=join(home,'log')
 // This is the only command "tab.new" can reach: record the exact arguments;
 // never launch an actual agent or touch a live space.
 writeFileSync(app,`#!/usr/bin/python3\nimport json,sys\nwith open(${JSON.stringify(log)},'a') as f:f.write(json.dumps(sys.argv[1:])+'\\n')\n`,{mode:0o700})
 const previous=process.env.SHEPHERDR_HERDR_APP;process.env.SHEPHERDR_HERDR_APP=app
 const f:any={profiles:[native,term,acp,disabled,...Array.from({length:4},(_,i)=>missing(i))],lookups:[],mode:'flat',folder:'/fixture',machine:null,machineSession:'one',onResolve:null}
 f.hub={terminals:new Map(),connected:true,connectionEpoch:1,call:async(method:string,p:any)=>{
  if(method==='machine.list')return {machines:[{name:f.machine,state:'connected',id:'fixture-owner',session:f.machineSession}]}
  expect(method).toBe('machine.exec');expect(p.on??null).toBe(f.machine)
  f.lookups.push(p.argv)
  expect(p.argv.slice(0,2)).toEqual(['herdr-task','agent-catalog'])
  if(p.argv[2]==='profile-list'){
   if(f.mode==='failed')throw Error('fixture registry unavailable')
   return encode(f.mode==='old'?{version:2,profiles:[native],installations:[]}:{version:3,profiles:f.profiles,legacyKeys:['old-kimi','custom-unregistered']})
  }
  if(p.argv[2]==='profile-resolve'){
   const {id}=JSON.parse(p.argv[3]),r=f.profiles.find((x:any)=>x.id===id)
   if(!r?.enabled||!r?.available)throw Error('profile gone')
   const prefix=r.adapter==='codex-native'?['env','CODEX_HOME='+r.home,'SHEPHERDR_AGENT_PROFILE='+r.id,'SHEPHERDR_AGENT_INSTALLATION='+r.installation,r.resolvedExecutable]:[r.resolvedExecutable,...r.args]
   f.onResolve?.()
   return encode({...r,prefix})
  }
  throw Error('unexpected lookup: '+p.argv[2])
 }}
 f.compat={spaceOf:(id:string)=>id==='space'?{id,folder:f.folder,machine:f.machine}:null,
  shared:{value:()=>({[f.machine??'']:{agents:[{key:'codex',name:'Discovered Codex',run:['codex']},{key:'kimi',name:'Discovered Kimi',run:['kimi']},{key:'custom-unregistered',name:'Cached custom',run:['wrong']},{key:'old-kimi',name:'Old shortcut',run:['kimi']},{key:'duplicate',name:'Same binary not a profile',run:[term.executable,...term.args]}],others:[{key:'goose',name:'Detected Goose'}]}})}}
 f.act=(b:any)=>act(f.hub,{place:'space',...b},f.compat)
 f.rows=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x)):[]
 try{await testCase(f)}finally{if(previous===undefined)delete process.env.SHEPHERDR_HERDR_APP;else process.env.SHEPHERDR_HERDR_APP=previous}
}

test('the + menu contains every profile and only profiles, regardless of role, executable discovery, or legacy shortcuts',()=>fixture(async f=>{
 const {agents}=await f.act({type:'tab-agents'})
 expect(agents.map(({selectionStamp,...a}:any)=>a)).toEqual([
  {kind:'profile:work',name:'Codex Work',installed:true},
  {kind:'profile:my-terminal',name:'Private CLI',installed:true},
  {kind:'profile:goose-local',name:'Goose ACP',installed:false,unavailableHint:'ACP not ready'},
  {kind:'profile:disabled',name:'Disabled CLI',installed:false,unavailableHint:'Disabled'},
  ...Array.from({length:4},(_,i)=>({kind:'profile:missing-'+i,name:'Missing '+i,installed:false,unavailableHint:'Unavailable'})),
 ])
 expect(f.lookups.map((a:any)=>a[2])).toEqual(['profile-list'])
 const stamp=(kind:string)=>agents.find((a:any)=>a.kind===kind)?.selectionStamp
 await expect(f.act({type:'tab-new',kind:'profile:work',selectionStamp:'stale'})).rejects.toThrow('profile changed')
 for(const kind of ['codex','kimi','old-kimi','custom-unregistered','duplicate','profile:goose-local','profile:disabled','profile:missing-3'])
  await expect(f.act({type:'tab-new',kind,selectionStamp:stamp(kind)})).rejects.toThrow('Not a registered available agent')
 expect(f.rows()).toEqual([])
 await f.act({type:'tab-new',kind:'profile:work',selectionStamp:stamp('profile:work')})
 await f.act({type:'tab-new',kind:'profile:my-terminal',selectionStamp:stamp('profile:my-terminal')})
 const rows=f.rows()
 expect(rows.length).toBe(2)
 expect(JSON.parse(rows[0][rows[0].indexOf('--argv')+1])).toContain('CODEX_HOME=/fixture/account')
 expect(JSON.parse(rows[0][rows[0].indexOf('--argv')+1]).slice(-3)).toEqual(['--image','a file.png','--no-daemon'])
 expect(JSON.parse(rows[1][rows[1].indexOf('--argv')+1])).toEqual(['/fixture/proprietary','--name','one two'])
 for(const r of rows){expect(r[r.indexOf('--space')+1]).toBe('space');expect(r[r.indexOf('--folder')+1]).toBe('/fixture')}
 f.profiles=f.profiles.filter((p:any)=>p.id!==term.id)
 await expect(f.act({type:'tab-new',kind:'profile:my-terminal',selectionStamp:stamp('profile:my-terminal')})).rejects.toThrow('Not a registered available agent')
 expect(f.rows().length).toBe(2)
}))

test('failed and old owner catalogs never fall back; a plain Terminal still opens',()=>fixture(async f=>{
 for(const mode of ['failed','old']){
  f.mode=mode
  await expect(f.act({type:'tab-agents'})).rejects.toThrow()
  await expect(f.act({type:'tab-new',kind:'kimi'})).rejects.toThrow()
  expect(f.rows()).toEqual([])
 }
 expect(f.lookups.every((a:any)=>a[2]==='profile-list')).toBe(true)
 const before=f.lookups.length
 await f.act({type:'tab-new'})
 expect(f.lookups.length).toBe(before)
 expect(f.rows()[0]).not.toContain('--argv')
 f.mode='flat';f.profiles=[]
 expect((await f.act({type:'tab-agents'})).agents).toEqual([])
}))

test('stale profile edits or owner changes are refused rather than launching into a different account or space',()=>fixture(async f=>{
 f.machine='fixture-remote'
 const list=await f.act({type:'tab-agents'})
 const old=list.agents.find((a:any)=>a.kind==='profile:my-terminal').selectionStamp
 f.profiles=f.profiles.map((p:any)=>p.id===term.id?{...p,args:['changed']}:p)
 await expect(f.act({type:'tab-new',kind:'profile:my-terminal',selectionStamp:old})).rejects.toThrow('profile changed')
 const fresh=(await f.act({type:'tab-agents'})).agents.find((a:any)=>a.kind==='profile:my-terminal').selectionStamp
 f.machineSession='two'
 await expect(f.act({type:'tab-new',kind:'profile:my-terminal',selectionStamp:fresh})).rejects.toThrow('profile changed')
 const newer=(await f.act({type:'tab-agents'})).agents.find((a:any)=>a.kind==='profile:my-terminal').selectionStamp
 f.onResolve=()=>{f.folder='/changed'}
 await expect(f.act({type:'tab-new',kind:'profile:my-terminal',selectionStamp:newer})).rejects.toThrow('workspace changed')
 expect(f.rows()).toEqual([])
}))

test('the legacy switch list is distinct from independent registered starts',()=>fixture(async f=>{
 const list=await f.act({type:'tab-switch-agents'})
 expect(list.agents.flatMap((a:any)=>a.kind)).toContain('kimi')
 const registered=await f.act({type:'tab-agents'})
 expect(registered.agents.some((a:any)=>a.kind==='kimi')).toBe(false)
 await expect(f.act({type:'tab-new',kind:'kimi'})).rejects.toThrow('Not a registered available agent')
 expect(f.rows()).toEqual([])
}))
