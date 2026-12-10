/** Read-only owner-local catalog projection; capabilities are verified by the owner helper. */
export type AgentAdapter = 'codex' | 'claude'
export type AgentCapabilities = { managed:boolean; chat:boolean; permissionHooks:boolean; independentReviewer:boolean; nativeReview:boolean }
export type Installation = {id:string;name:string;agent:AgentAdapter;executable:string;enabled:boolean;available:boolean;capabilities:AgentCapabilities;version?:string|null;probe?:{fresh:boolean;version?:string};executableAvailable?:boolean}
export type Account = {id:string;name:string;agent:AgentAdapter;home:string;installation:string;enabled:boolean;available:boolean;capabilities:AgentCapabilities}
export type AgentCatalog = {version:number;installations:Installation[];profiles:Account[]}
export type CatalogPick = {agent?:string;profile?:string|null;installation?:string|null}
export type Resolution = {agent:AgentAdapter;profile:string;installation:string;home:string;executable:string;prefix:string[];capabilities:AgentCapabilities}
