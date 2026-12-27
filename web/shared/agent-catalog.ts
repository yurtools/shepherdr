/** Read-only owner-local catalog projection; capabilities are verified by the owner helper. */
export type AgentAdapter = 'codex' | 'claude'
export type AgentCapabilities = { managed:boolean; chat:boolean; permissionHooks:boolean; independentReviewer:boolean; nativeReview:boolean }
export type Installation = {id:string;name:string;agent:AgentAdapter;builtin?:boolean;executable:string;enabled:boolean;available:boolean;capabilities:AgentCapabilities;version?:string|null;probe?:{fresh:boolean;version?:string};executableAvailable?:boolean}
export type Account = {id:string;name:string;agent:AgentAdapter;builtin?:boolean;home:string;installation:string;enabled:boolean;available:boolean;capabilities:AgentCapabilities}
export type AgentCatalog = {version:number;installations:Installation[];profiles:Account[]}
export type CatalogPick = {agent?:string;profile?:string|null;installation?:string|null}
export type Resolution = {agent:AgentAdapter;profile:string;installation:string;home:string;executable:string;prefix:string[];args?:string[];capabilities:AgentCapabilities}

export type ProfileAdapter = 'codex-native' | 'claude-native' | 'acp' | 'terminal'
export type ProfileSuggestion = {key:string;name:string;adapter:ProfileAdapter;executable:string;home:string|null;args:string[]}
export type AgentProfile = {id:string;name:string;adapter:ProfileAdapter;executable:string;home:string|null;args:string[];enabled:boolean;builtin:boolean;available:boolean;capabilities:AgentCapabilities & Record<string,boolean>;features?:Record<string,unknown>;agent?:AgentAdapter;profile?:string;installation?:string;probe?:{fresh:boolean;version?:string;fileVerified?:boolean;protocolVerified?:boolean;protocol?:{agentInfo?:{name:string;version:string};protocolVersion:number}};reason?:string;resolvedExecutable?:string;executableAvailable?:boolean;homeAvailable?:boolean;installationEnabled?:boolean}
export type ProfileCatalog = {version:3;profiles:AgentProfile[];legacyKeys?:string[]}
