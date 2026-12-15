// Pure registry stand-in, no host discovery or executable invocation.
export const caps=(agent:string)=>({managed:true,chat:true,permissionHooks:true,independentReviewer:true,nativeReview:agent==='codex'});
export function fixtureCatalog(known:any[],accounts:any[],missing=new Set<string>()){
 const installations=['codex','claude'].map(agent=>({id:'builtin-'+agent,agent,name:agent,executable:agent,enabled:true,available:known.some(x=>x.key===agent&&x.installed),capabilities:caps(agent)}));
 const profiles=[...installations.map(i=>({id:i.id+'-default',name:i.agent+' default',agent:i.agent,home:'/fixture/'+i.agent,installation:i.id,enabled:true,available:i.available,capabilities:i.capabilities})),...accounts.map(p=>({...p,installation:p.installation??'builtin-'+p.agent,enabled:p.enabled!==false,available:!missing.has(p.home)&&installations.some(i=>i.id===(p.installation??'builtin-'+p.agent)&&i.available),capabilities:caps(p.agent)}))];
 return {version:2,installations,profiles};
}
export function fixtureResolve(catalog:any,pick:any){
 const p=catalog.profiles.find((x:any)=>x.id===(pick.profile||'builtin-'+pick.agent+'-default')&&x.agent===pick.agent&&(!pick.installation||x.installation===pick.installation));
 const install=catalog.installations.find((i:any)=>i.id===p?.installation);
 if(!p?.available||!p.enabled||!install?.available||!install.enabled)return null;
 return {agent:p.agent,profile:p.id,installation:install.id,home:p.home,executable:'/fixture/bin/'+install.executable,prefix:['env',`${p.agent==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR'}=${p.home}`,`SHEPHERDR_AGENT_INSTALLATION=${install.id}`,`SHEPHERDR_AGENT_PROFILE=${p.id}`,'/fixture/bin/'+install.executable],capabilities:p.capabilities};
}
