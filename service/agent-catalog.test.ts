import { expect,test } from 'bun:test';
import type { AgentCatalog,Resolution } from '../web/shared/agent-catalog.ts';
import { readAgentCatalog, resolveAgentCatalog, catalogCommand } from './agent-catalog.ts';
const caps={managed:true,chat:true,permissionHooks:true,independentReviewer:true,nativeReview:false};
const catalog:AgentCatalog={version:2,installations:[{id:'second-claude',name:'Second Claude',agent:'claude',executable:'/fixture/bin/claude',enabled:true,available:true,capabilities:caps}],profiles:[{id:'work',name:'Work',agent:'claude',home:'/fixture/work',installation:'second-claude',enabled:true,available:true,capabilities:caps}]};
const resolution:Resolution={agent:'claude',profile:'work',installation:'second-claude',home:'/fixture/work',executable:'/fixture/bin/claude',prefix:['env','-u','ANTHROPIC_API_KEY','CLAUDE_CONFIG_DIR=/fixture/work','SHEPHERDR_AGENT_INSTALLATION=second-claude','SHEPHERDR_AGENT_PROFILE=work','/fixture/bin/claude'],capabilities:caps};
function fixture(value:any,code=0){const calls:any[]=[];return {calls,hub:{call:async(method:string,p:any)=>{expect(method).toBe('machine.exec');calls.push(p);return {code,stdout:Buffer.from(JSON.stringify(value)).toString('base64'),stderr:''}}} as any}}
test('registry read is owner-local through the existing link, not --on installer or shell',async()=>{
  const f=fixture(catalog);expect(await readAgentCatalog(f.hub,'owner')).toEqual(catalog);expect(f.calls[0].argv).toEqual(['herdr-task','agent-catalog','list']);expect(f.calls[0].on).toBe('owner');
});
test('resolution binds the selected provider/account/installation and refuses mismatched receipts',async()=>{
  const pick={agent:'claude',profile:'work',installation:'second-claude'},f=fixture(resolution);
  expect(await resolveAgentCatalog(f.hub,'owner',pick)).toEqual(resolution);
  expect(JSON.parse(f.calls[0].argv[3])).toEqual(pick);
  for(const changed of [{...resolution,profile:'other'},{...resolution,installation:'other'},{...resolution,agent:'codex'},{...resolution,prefix:['claude']},{...resolution,prefix:['env',resolution.executable]},{...resolution,home:'/fixture/other'},{...resolution,capabilities:{...caps,managed:false}}]){
    await expect(resolveAgentCatalog(fixture(changed).hub,'owner',pick)).rejects.toThrow('exact selected account');
  }
});
test('missing helper and malformed catalog cannot produce a default account',async()=>{
  await expect(readAgentCatalog(fixture({},1).hub,'owner')).rejects.toThrow('unavailable');
  await expect(readAgentCatalog(fixture({...catalog,profiles:[...catalog.profiles,...catalog.profiles]}).hub,null)).rejects.toThrow('Invalid agent catalog');
  await expect(catalogCommand(fixture({}).hub,null,'unknown',{})).rejects.toThrow('Unknown');
});

test('registration discovery is a distinct owner metadata lookup, not a launch or catalog write',async()=>{
  const receipt={version:1,suggestions:[{key:'goose',name:'Goose',adapter:'terminal',executable:'/fixture/goose',home:null,args:[]}]};
  const f=fixture(receipt);
  expect(await catalogCommand(f.hub,'owner','profile-discover')).toEqual(receipt);
  expect(f.calls[0].argv).toEqual(['herdr-task','agent-catalog','profile-discover']);
  expect(f.calls[0].on).toBe('owner');
});
