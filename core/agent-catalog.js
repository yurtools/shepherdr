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
    result.capabilities?.managed!==true)throw new Error('The assigned agent/account is unavailable on this machine.');
  return result;
}
