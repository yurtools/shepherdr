import { expect,test } from 'bun:test'
import { mkdtempSync,writeFileSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { act } from './actions.ts'
const caps={managed:true,chat:true,permissionHooks:true,independentReviewer:true,nativeReview:false}
const profile={id:'work',name:'Work',agent:'codex',installation:'verified',home:'/fixture/account',enabled:true,available:true,capabilities:caps}
const installation={id:'verified',name:'Verified',agent:'codex',executable:'/fixture/bin/codex',enabled:true,available:true,capabilities:caps}
const custom={id:'custom-private',name:'Proprietary',adapter:'terminal',executable:'/fixture/proprietary',args:['--name','one two'],available:true}
test('the + menu advertises registered accounts and custom manifests, with exact fresh resolution and no cached removed entry',async()=>{
 const home=mkdtempSync(join(tmpdir(),'agent-plus-')),app=join(home,'app'),log=join(home,'log')
 writeFileSync(app,`#!/usr/bin/python3\nimport json,sys\nwith open(${JSON.stringify(log)},'a') as f:f.write(json.dumps(sys.argv[1:])+'\\n')\n`,{mode:0o700})
 const previous=process.env.SHEPHERDR_HERDR_APP;process.env.SHEPHERDR_HERDR_APP=app
 let enabled=true,customAvailable=true,lookups:string[][]=[]
 const hub:any={terminals:new Map(),call:async(method:string,p:any)=>{
  expect(method).toBe('machine.exec');lookups.push(p.argv)
  let value:any={}
  if(p.argv[2]==='list')value={version:2,installations:[installation],profiles:[{...profile,enabled,available:enabled}]}
  else if(p.argv[2]==='terminal-list')value={version:1,agents:customAvailable?[custom]:[]}
  else if(p.argv[2]==='resolve'){
   expect(JSON.parse(p.argv[3])).toEqual({agent:'codex',profile:'work',installation:'verified'})
   value={agent:'codex',profile:'work',installation:'verified',home:profile.home,executable:installation.executable,
    prefix:['env','CODEX_HOME='+profile.home,'SHEPHERDR_AGENT_PROFILE=work','SHEPHERDR_AGENT_INSTALLATION=verified',installation.executable],capabilities:caps}
  }
  return {code:0,stdout:Buffer.from(JSON.stringify(value)).toString('base64'),stderr:''}
 }}
 const compat:any={spaceOf:(id:string)=>id==='space'?{id,folder:'/fixture',machine:null}:null,
  shared:{value:()=>({'':{agents:[{key:'codex',name:'Legacy Codex',run:['codex']},{key:'custom-private',name:'Cached',run:['wrong']}],others:[]}})}}
 try{
  const list:any=await act(hub,{type:'tab-agents',place:'space'},compat)
  expect(list.agents).toEqual([{kind:'registered:work',name:'Codex · Work',installed:true},{kind:'custom-private',name:'Proprietary',installed:true}])
  await act(hub,{type:'tab-new',place:'space',kind:'registered:work'},compat)
  await act(hub,{type:'tab-new',place:'space',kind:'custom-private'},compat)
  const rows=readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x))
  expect(JSON.parse(rows[0][rows[0].indexOf('--argv')+1])).toContain('CODEX_HOME=/fixture/account')
  expect(JSON.parse(rows[1][rows[1].indexOf('--argv')+1])).toEqual(['/fixture/proprietary','--name','one two'])
  enabled=false;customAvailable=false
  await expect(act(hub,{type:'tab-new',place:'space',kind:'registered:work'},compat)).rejects.toThrow('Not an agent')
  await expect(act(hub,{type:'tab-new',place:'space',kind:'custom-private'},compat)).rejects.toThrow('Not an agent')
  expect(readFileSync(log,'utf8').trim().split('\n')).toHaveLength(2)
 }finally{if(previous===undefined)delete process.env.SHEPHERDR_HERDR_APP;else process.env.SHEPHERDR_HERDR_APP=previous}
})

test('v3 profiles drive + without exposing hidden installs or launching an unavailable ACP adapter',async()=>{
 const home=mkdtempSync(join(tmpdir(),'flat-plus-')),app=join(home,'app'),log=join(home,'log')
 writeFileSync(app,`#!/usr/bin/python3\nimport json,sys\nwith open(${JSON.stringify(log)},'a') as f:f.write(json.dumps(sys.argv[1:])+'\\n')\n`,{mode:0o700})
 const previous=process.env.SHEPHERDR_HERDR_APP;process.env.SHEPHERDR_HERDR_APP=app
 const native={...profile,adapter:'codex-native',args:[],builtin:false,executable:installation.executable,resolvedExecutable:installation.executable,profile:'work'}
 const term={id:'my-terminal',name:'My CLI',adapter:'terminal',home:null,executable:'/fixture/proprietary',resolvedExecutable:'/fixture/proprietary',args:['--name','one two'],enabled:true,builtin:false,available:true,capabilities:{managed:false,chat:false,permissionHooks:false,independentReviewer:false,nativeReview:false}}
 const acp={...term,id:'goose-local',name:'Goose Local',adapter:'acp',executable:'/fixture/goose',args:['acp'],available:false}
 const hub:any={terminals:new Map(),call:async(method:string,p:any)=>{
  expect(method).toBe('machine.exec')
  let value:any={}
  switch(p.argv[2]){
   case 'list':value={version:2,installations:[installation],profiles:[profile]};break
   case 'terminal-list':value={version:1,agents:[]};break
   case 'profile-list':value={version:3,profiles:[native,term,acp]};break
   case 'profile-resolve':{
    const {id}=JSON.parse(p.argv[3]);value=id==='work'?{...native,prefix:['env','CODEX_HOME='+native.home,'SHEPHERDR_AGENT_PROFILE=work','SHEPHERDR_AGENT_INSTALLATION=verified',native.executable]}:id===term.id?{...term,prefix:[term.executable,...term.args]}:acp;break
   }
  }
  return {code:0,stdout:Buffer.from(JSON.stringify(value)).toString('base64'),stderr:''}
 }}
 const compat:any={spaceOf:(id:string)=>({id,folder:'/fixture',machine:null}),shared:{value:()=>({'':{agents:[{key:'codex',name:'Legacy',run:['codex']}],others:[]}})}}
 try{
  const list:any=await act(hub,{type:'tab-agents',place:'space'},compat)
  expect(list.agents.map(({selectionStamp,...a}:any)=>a)).toEqual([{kind:'profile:work',name:'Work',installed:true},{kind:'profile:my-terminal',name:'My CLI',installed:true},{kind:'profile:goose-local',name:'Goose Local',installed:false}])
  const stamp=(kind:string)=>list.agents.find((a:any)=>a.kind===kind)?.selectionStamp
  await expect(act(hub,{type:'tab-new',place:'space',kind:'profile:work',selectionStamp:'stale'},compat)).rejects.toThrow('profile changed')
  await act(hub,{type:'tab-new',place:'space',kind:'profile:work',selectionStamp:stamp('profile:work')},compat)
  await act(hub,{type:'tab-new',place:'space',kind:'profile:my-terminal',selectionStamp:stamp('profile:my-terminal')},compat)
  await expect(act(hub,{type:'tab-new',place:'space',kind:'profile:goose-local'},compat)).rejects.toThrow('Not an agent')
  const rows=readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x))
  expect(rows.length).toBe(2)
  expect(JSON.parse(rows[0][rows[0].indexOf('--argv')+1])).toContain('CODEX_HOME=/fixture/account')
  expect(JSON.parse(rows[1][rows[1].indexOf('--argv')+1])).toEqual(['/fixture/proprietary','--name','one two'])
 }finally{if(previous===undefined)delete process.env.SHEPHERDR_HERDR_APP;else process.env.SHEPHERDR_HERDR_APP=previous}
})
