import { test,expect } from 'bun:test';
import { catalogSelection,catalogIssue,catalogCapabilities,catalogPick,validateCatalogResolution } from './agent-catalog.js';
import { argvFor,resumeArgv,forkArgv,parseDefaults,DEFAULTS } from './agents.js';
import { fixtureCatalog,fixtureResolve,caps } from '../test/fixtures/agent-catalog.ts';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {FIND,foundLog} from './session-find.js';

const catalog=fixtureCatalog([{key:'codex',installed:true},{key:'claude',installed:true}],[{id:'work',agent:'claude',home:'/named/claude',name:'Work'}]);
test('catalog selection is exact: wrong provider/install or disabled account never chooses default',()=>{
 const pick={agent:'claude',profile:'work',installation:'builtin-claude'};
 expect(catalogSelection(catalog,pick)?.profile.home).toBe('/named/claude');
 expect(catalogCapabilities(catalog,pick).nativeReview).toBe(false);
 expect(catalogIssue(catalog,{...pick,installation:'builtin-codex'})).toContain('unavailable');
 expect(catalogIssue(catalog,{...pick,agent:'codex'})).toContain('unavailable');
 const disabled=structuredClone(catalog);disabled.profiles.find(p=>p.id==='work').enabled=false;
 expect(catalogIssue(disabled,pick)).toContain('unavailable');
 expect(catalogCapabilities(disabled,pick)).toEqual({});
 expect(catalogPick(catalogSelection(catalog,{agent:'codex'}).profile)).toEqual({agent:'codex',profile:'builtin-codex-default',installation:'builtin-codex'});
});
test('explicit Claude account launch and exact same-account resume preserve provider and account prefix',()=>{
 const pick={agent:'claude',profile:'work',installation:'builtin-claude'};
 const resolved=validateCatalogResolution(pick,fixtureResolve(catalog,pick));
 const selected={...pick,home:resolved.home,launch:resolved.prefix,model:'sonnet',perm:'manual'};
 const fresh=argvFor(selected,{agent:null});
 expect(fresh.argv).toContain('CLAUDE_CONFIG_DIR=/named/claude');expect(fresh.resume).toBe(false);
 const resumed=argvFor(selected,{agent:'claude',home:resolved.home,argv:fresh.argv,session:'old'});
 expect(resumed.resume).toBe(true);expect(resumed.argv).toContain('old');
 const other=argvFor(selected,{agent:'claude',home:'/other',argv:fresh.argv,session:'old'});
 expect(other.resume).toBe(false);expect(other.argv).not.toContain('old');
 for(const argv of [resumeArgv('claude',fresh.argv,'old'),forkArgv('claude',fresh.argv,'old')]){
  expect(argv).toContain('CLAUDE_CONFIG_DIR=/named/claude');expect(argv).toContain('SHEPHERDR_AGENT_PROFILE=work');
 }
 expect(()=>validateCatalogResolution(pick,{...resolved,profile:'wrong'})).toThrow('unavailable');
 expect(()=>argvFor({agent:'claude',installation:'unknown'},{agent:null})).toThrow('destination');
});
test('Claude defaults and finder honor the named config directory in a synthetic process',async()=>{
 const root=mkdtempSync(join(tmpdir(),'agent-catalog-claude-')),home=join(root,'named'),id='00000000-0000-0000-0000-000000000001';
 const env={PATH:process.env.PATH,HOME:root,CLAUDE_CONFIG_DIR:home};
 const proc=Bun.spawn(['sleep','60'],{env,stdout:'ignore',stderr:'ignore'});
 try{
  mkdirSync(join(home,'sessions'),{recursive:true});mkdirSync(join(home,'projects','one'),{recursive:true});
  writeFileSync(join(home,'sessions',proc.pid+'.json'),JSON.stringify({pid:proc.pid,sessionId:id}));
  const path=join(home,'projects','one',id+'.jsonl');writeFileSync(path,'{}\n');
  const r=Bun.spawnSync(['sh','-c',DEFAULTS,'defaults','claude',home,''],{env:{PATH:process.env.PATH,HOME:root}});
  expect(parseDefaults('claude',r.stdout.toString()).home).toBe(home);
  const finder=Bun.spawnSync(['sh','-c',FIND,'chat','claude',String(proc.pid),'receipt'],{env:{PATH:process.env.PATH,HOME:root}});
  expect(foundLog({code:finder.exitCode,stdout:finder.stdout.toString()})[3]).toBe(home);
  const pathResult=Bun.spawnSync(['sh','-c',FIND,'chat','claude',String(proc.pid)],{env:{PATH:process.env.PATH,HOME:root}});
  expect(pathResult.stdout.toString().trim()).toBe(path);
 }finally{proc.kill();await proc.exited;rmSync(root,{recursive:true,force:true});}
});

test('flat-profile launch receipt requires the exact resolved executable, not just a PATH alias',async()=>{
 const {validateFlatResolution}=await import('./agent-catalog.js');
 const row={id:'terminal-demo',adapter:'terminal',name:'Demo',executable:'demo',resolvedExecutable:'/fixture/one/demo',home:null,args:['--name','test'],enabled:true,available:true,capabilities:{}};
 expect(validateFlatResolution(row,{...row,prefix:['/fixture/one/demo','--name','test']})).toBeTruthy();
 expect(()=>validateFlatResolution(row,{...row,resolvedExecutable:'/fixture/two/demo',prefix:['/fixture/two/demo','--name','test']})).toThrow('profile changed');
 expect(()=>validateFlatResolution(row,{...row,prefix:['/fixture/two/demo','--name','test']})).toThrow('receipt');
});

test('profile status separates executable verification, availability, and missing account or binary',async()=>{
 const {profileStatus,profileAgentChoice}=await import('./agent-catalog.js');
 const stock={id:'stock',name:'Stock',adapter:'codex-native',available:true,enabled:true,homeAvailable:true,executableAvailable:true,installationEnabled:true};
 expect(profileStatus(stock)).toBe('Available · Unverified');
 expect(profileStatus({...stock,probe:{fresh:false}})).toBe('Available · Unverified');
 expect(profileStatus({...stock,probe:{fresh:true}})).toBe('Available · Verified');
 const custom={...stock,available:false,probe:{fresh:false}};
 expect(profileStatus(custom)).toBe('Unverified · Verify to launch');
 expect(profileAgentChoice(custom)).toEqual({kind:'profile:stock',name:'Stock',installed:false,unavailableHint:'Unverified'});
 expect(profileAgentChoice(stock).installed).toBe(true);
 expect(profileStatus({...custom,enabled:false})).toBe('Disabled');
 expect(profileStatus({...custom,installationEnabled:false})).toBe('Installation disabled');
 expect(profileStatus({...custom,homeAvailable:false})).toBe('Account unavailable');
 expect(profileStatus({...custom,executableAvailable:false})).toBe('Executable unavailable');
 expect(profileStatus({...custom,adapter:'acp'})).toBe('Unverified · ACP transport pending');
 expect(profileStatus({...custom,adapter:'acp',probe:{protocolVerified:true}})).toBe('Handshake verified · managed transport pending');
 expect(profileStatus({...stock,adapter:'terminal',probe:{fresh:true}})).toBe('Available · Verified');
});

test('discovered executables are editable suggestion drafts, never catalog entries',async()=>{
 const {validateProfileDiscovery,validateProfileCatalog,suggestedProfileDraft}=await import('./agent-catalog.js');
 const s={key:'kimi',name:'Kimi',adapter:'terminal',executable:'/fixture/kimi',home:null,args:[]};
 const result={version:1,suggestions:[s]};
 expect(validateProfileDiscovery(result)).toEqual(result);
 expect(()=>validateProfileCatalog(result)).toThrow('Invalid agent profile catalog');
 expect(()=>validateProfileDiscovery({...result,suggestions:[s,s]})).toThrow('Invalid agent discovery');
 expect(()=>validateProfileDiscovery({...result,suggestions:[{...s,executable:'./kimi'}]})).toThrow('Invalid agent discovery');
 const d=suggestedProfileDraft(s,[{id:'kimi',name:'Kimi'}]);
 expect(d).toEqual({id:'kimi-2',name:'Kimi 2',adapter:'terminal',executable:'/fixture/kimi',home:null,args:[],enabled:true});
 d.executable='/custom/launcher';d.args.push('--custom');
 expect(s).toEqual({key:'kimi',name:'Kimi',adapter:'terminal',executable:'/fixture/kimi',home:null,args:[]});
});
