// Machine-local registry rows, never implicit fallback for a persisted choice.
// The CLI resolver checks current path/account/capability before each fresh launch.
export const builtinInstallation = agent => `builtin-${agent}`;
export const builtinProfile = agent => `builtin-${agent}-default`;
export const catalogIdentity = pick => JSON.stringify([pick?.agent??null,pick?.profile??null,pick?.installation??null]);
export function catalogSelection(catalog,pick) {
  if (!pick || !['codex','claude'].includes(pick.agent) || catalog?.version!==2) return null;
  const profileId=pick.profile||builtinProfile(pick.agent);
  const profile=catalog.profiles?.find(p=>p.id===profileId&&p.agent===pick.agent);
  if (!profile || pick.installation&&pick.installation!==profile.installation) return null;
  const installation=catalog.installations?.find(i=>i.id===profile.installation&&i.agent===pick.agent);
  if (!installation) return null;
  return {profile,installation,available:profile.enabled===true&&profile.available===true&&installation.enabled===true&&installation.available===true,capabilities:profile.capabilities??{}};
}
export function catalogIssue(catalog,pick) {
  if(!pick?.agent)return null;
  if(!catalog)return 'Cannot check agents on this machine';
  const selected=catalogSelection(catalog,pick);
  if(!selected||!selected.available)return 'Assigned agent/account unavailable';
  if(selected.capabilities.managed!==true)return 'Assigned agent does not support managed roles';
  return null;
}
export function catalogCapabilities(catalog,pick) {
  const selected=catalogSelection(catalog,pick);
  return selected?.available?selected.capabilities:{};
}
export function catalogPick(profile) {
  return {agent:profile.agent,profile:profile.id,installation:profile.installation};
}
// A valid receipt binds the selection to the provider, account and executable.
// Do not accept a missing/mismatched response as permission to use PATH/default.
export function validateCatalogResolution(pick,result) {
  const profile=pick.profile||builtinProfile(pick.agent);
  if(result?.agent!==pick.agent||result.profile!==profile||
    pick.installation&&result.installation!==pick.installation||
    typeof result.installation!=='string'||typeof result.home!=='string'||!result.home.startsWith('/')||
    typeof result.executable!=='string'||result.executable.split('/').at(-1)!==pick.agent||!result.executable.startsWith('/')||
    !Array.isArray(result.prefix)||result.prefix[0]!=='env'||result.prefix.at(-1)!==result.executable||
    !result.prefix.includes((pick.agent==='claude'?'CLAUDE_CONFIG_DIR=':'CODEX_HOME=')+result.home)||
    !result.prefix.includes('SHEPHERDR_AGENT_INSTALLATION='+result.installation)||!result.prefix.includes('SHEPHERDR_AGENT_PROFILE='+result.profile)||
    result.capabilities?.managed!==true||
    result.args!=null&&(!Array.isArray(result.args)||result.args.some(a=>typeof a!=='string')))throw new Error('The assigned agent/account is unavailable on this machine.');
  return result;
}

// User-facing profiles use a single identity. The v2 native receipt remains an
// internal compatibility binding until every persisted session has migrated.
export const PROFILE_ADAPTERS = Object.freeze([
  {id:'codex-native',name:'Codex (native)',native:true},
  {id:'claude-native',name:'Claude Code (native)',native:true},
  {id:'acp',name:'ACP (generic)',native:false},
  {id:'terminal',name:'Terminal',native:false},
]);
export const adapterName=id=>PROFILE_ADAPTERS.find(a=>a.id===id)?.name??id;
// Executable verification is not login or launch availability. A stock
// provider can retain baseline support while its optional proof is stale.
export function profileStatus(p) {
  if (!p.enabled) return "Disabled";
  if (p.installationEnabled === false) return "Installation disabled";
  if (p.executableAvailable === false) return "Executable unavailable";
  if (p.homeAvailable === false) return "Account unavailable";
  if (p.adapter === "acp") return p.probe?.protocolVerified ? "Handshake verified · managed transport pending" : "Unverified · ACP transport pending";
  if (p.available) return p.probe?.fresh === true ? "Available · Verified" : "Available · Unverified";
  if (p.executableAvailable === true && p.homeAvailable === true && p.installationEnabled === true && p.probe?.fresh !== true)
    return "Unverified · Verify to launch";
  return "Unavailable";
}
export function profileAgentChoice(p) {
  const installed=p.enabled===true&&p.available===true&&p.adapter!=="acp";
  const status=profileStatus(p);
  return {kind:"profile:"+p.id,name:p.name,installed,...(!installed?{unavailableHint:
    status==="Unverified · Verify to launch"?"Unverified":
    p.enabled&&p.adapter==="acp"&&p.executableAvailable!==false?"ACP not ready":status}:{})};
}
// A discovery receipt is only an editable draft source, never a profile or
// executable/capability authorization. Keep it separate from profile-list.
export function validateProfileDiscovery(value) {
  const validPath=x=>typeof x==='string'&&x.startsWith('/')&&x.length<=4096&&!/[\x00-\x1f\x7f]/.test(x);
  if(value?.version!==1||!Array.isArray(value.suggestions)||value.suggestions.length>32||
    new Set(value.suggestions.map(p=>p?.key)).size!==value.suggestions.length||
    value.suggestions.some(p=>!p||typeof p.key!=='string'||!/^[-\w.]+$/.test(p.key)||typeof p.name!=='string'||!p.name||
      !PROFILE_ADAPTERS.some(a=>a.id===p.adapter)||!validPath(p.executable)||!(p.home===null||validPath(p.home))||
      !Array.isArray(p.args)||p.args.some(a=>typeof a!=='string')))throw new Error('Invalid agent discovery result.');
  return value;
}
// Suggestions populate only a new editable draft; choose a convenient unique
// label and ID but let the registry enforce historical IDs and duplicate tuples.
export function suggestedProfileDraft(suggestion, profiles=[]) {
  const keys=new Set(profiles.map(p=>p.id)),names=new Set(profiles.map(p=>p.name.toLowerCase()));
  let id=suggestion.key,name=suggestion.name,i=2;
  while(keys.has(id))id=suggestion.key+'-'+i++;
  i=2;while(names.has(name.toLowerCase()))name=suggestion.name+' '+i++;
  return {id,name,adapter:suggestion.adapter,executable:suggestion.executable,home:suggestion.home,args:[...suggestion.args],enabled:true};
}
export function profileManifest(row){
  return {id:row.id,name:row.name,adapter:row.adapter,executable:row.executable,home:row.home??null,args:[...(row.args??[])],
    enabled:row.enabled!==false,...(row.features?{features:row.features}:{})};
}
export function validateProfileCatalog(value){
  if(value?.version!==3||!Array.isArray(value.profiles)||value.profiles.length>512||
    new Set(value.profiles.map(p=>p?.id)).size!==value.profiles.length||
    value.profiles.some(p=>!p||typeof p.id!=='string'||!p.id||typeof p.name!=='string'||!PROFILE_ADAPTERS.some(a=>a.id===p.adapter)||
      typeof p.executable!=='string'||!(p.home===null||typeof p.home==='string')||!Array.isArray(p.args)||p.args.some(a=>typeof a!=='string')||
      typeof p.enabled!=='boolean'||typeof p.available!=='boolean'||!p.capabilities))throw new Error('Invalid agent profile catalog.');
  return value;
}
export function validateFlatResolution(expected,result){
  if(!result||result.id!==expected.id||result.adapter!==expected.adapter||result.enabled!==true||result.available!==true||
    result.executable!==expected.executable||result.home!==expected.home||JSON.stringify(result.args)!==JSON.stringify(expected.args)||
    typeof expected.resolvedExecutable!=='string'||!expected.resolvedExecutable.startsWith('/')||result.resolvedExecutable!==expected.resolvedExecutable||
    !Array.isArray(result.prefix)||!result.prefix.length||!result.prefix.every(a=>typeof a==='string'))throw new Error('The selected profile changed or is unavailable.');
  if(result.adapter==='acp')throw new Error('ACP sessions need the verified ACP integration; they cannot be launched as raw terminal input.');
  if(result.adapter==='codex-native'||result.adapter==='claude-native'){
    const agent=result.adapter==='codex-native'?'codex':'claude';
    validateCatalogResolution({agent,profile:expected.profile??expected.id,installation:expected.installation},{...result,executable:result.resolvedExecutable});
  }else if(result.adapter==='terminal'){
    if(!result.prefix[0].startsWith('/')||result.resolvedExecutable!==result.prefix[0]||JSON.stringify(result.prefix.slice(1))!==JSON.stringify(expected.args))throw new Error('The terminal launch receipt is invalid.');
  }else throw new Error('Unsupported agent profile adapter.');
  return result;
}
