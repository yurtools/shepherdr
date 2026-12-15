/** Owner-local managed agent catalog. No --on installer, shell command or fallback account. */
import type { Hub } from './hub.ts'
import { exec } from './model.ts'
import { validateCatalogResolution, validateProfileCatalog, validateFlatResolution } from '../core/agent-catalog.js'
import type { AgentAdapter, AgentCapabilities, AgentCatalog, AgentProfile, ProfileCatalog, CatalogPick, Resolution } from '../web/shared/agent-catalog.ts'
const id=(v:unknown):v is string=>typeof v==='string'&&/^[\w-]{1,128}$/.test(v)
const text=(v:unknown):v is string=>typeof v==='string'&&!!v&&v.length<=4096&&!/[\0\r\n]/.test(v)
const provider=(v:unknown):v is AgentAdapter=>v==='codex'||v==='claude'
const caps=(v:any):v is AgentCapabilities=>!!v&&['managed','chat','permissionHooks','independentReviewer','nativeReview'].every(k=>typeof v[k]==='boolean')
const common=(v:any)=>v&&id(v.id)&&text(v.name)&&provider(v.agent)&&typeof v.enabled==='boolean'&&typeof v.available==='boolean'&&caps(v.capabilities)
function validCatalog(v:any):v is AgentCatalog {
  return v?.version===2&&Array.isArray(v.installations)&&Array.isArray(v.profiles)&&v.installations.length<=512&&v.profiles.length<=2048&&
    v.installations.every((x:any)=>common(x)&&text(x.executable))&&v.profiles.every((x:any)=>common(x)&&id(x.installation)&&text(x.home)&&x.home.startsWith('/'))&&
    new Set(v.installations.map((x:any)=>x.id)).size===v.installations.length&&new Set(v.profiles.map((x:any)=>x.id)).size===v.profiles.length
}
const operations=new Set(['list','resolve','add-installation','add-account','save-installation','save-account','disable-installation','disable-account','remove-installation','remove-account','terminal-list','terminal-add','terminal-edit','terminal-remove','profile-list','profile-discover','profile-add','profile-edit','profile-verify','profile-disable','profile-remove','profile-resolve','probe','approval-argv'])
export async function catalogCommand(hub:Hub,machine:string|null,operation:string,payload?:unknown):Promise<any>{
  if(!operations.has(operation))throw new Error('Unknown agent catalog operation.')
  const arg=payload===undefined?undefined:JSON.stringify(payload)
  if(arg!==undefined&&(!arg||arg.length>16384))throw new Error('Agent catalog request is too large.')
  const result=await exec(hub,['herdr-task','agent-catalog',operation,...(arg===undefined?[]:[arg])],machine,operation==='probe'?30:15)
  let value:any
  if(typeof result.stdout==='string'&&result.stdout.length<=2*1024*1024){try{value=JSON.parse(result.stdout)}catch{}}
  if(result.code!==0||!value||value.error)throw new Error(typeof value?.error==='string'?value.error:'The installed agent catalog is unavailable on this machine.')
  return value
}
export async function readAgentCatalog(hub:Hub,machine:string|null):Promise<AgentCatalog>{
  const v=await catalogCommand(hub,machine,'list')
  if(!validCatalog(v))throw new Error('Invalid agent catalog from the selected machine.')
  return v
}
export async function resolveAgentCatalog(hub:Hub,machine:string|null,pick:CatalogPick):Promise<Resolution>{
  if(!provider(pick.agent)||pick.profile!=null&&!id(pick.profile)||pick.installation!=null&&!id(pick.installation))throw new Error('Invalid managed agent/account.')
  const v=await catalogCommand(hub,machine,'resolve',{agent:pick.agent, ...(pick.profile?{profile:pick.profile}:{}),...(pick.installation?{installation:pick.installation}:{})})
  if(v.agent!==pick.agent||!id(v.profile)||!id(v.installation)||pick.profile&&v.profile!==pick.profile||pick.installation&&v.installation!==pick.installation||
    !text(v.home)||!v.home.startsWith('/')||!text(v.executable)||!v.executable.startsWith('/')||!Array.isArray(v.prefix)||!v.prefix.length||v.prefix.length>80||
    !v.prefix.every(text)||v.prefix.at(-1)!==v.executable||!caps(v.capabilities)||!v.capabilities.managed)throw new Error('The exact selected account could not be verified.')
  try{return validateCatalogResolution(pick,v) as Resolution}catch{throw new Error('The exact selected account could not be verified.')}
}

export async function readAgentProfiles(hub:Hub,machine:string|null):Promise<ProfileCatalog>{
  return validateProfileCatalog(await catalogCommand(hub,machine,'profile-list')) as ProfileCatalog
}
export async function resolveAgentProfile(hub:Hub,machine:string|null,row:AgentProfile):Promise<AgentProfile & {prefix:string[]}>{
  return validateFlatResolution(row,await catalogCommand(hub,machine,'profile-resolve',{id:row.id})) as AgentProfile & {prefix:string[]}
}
