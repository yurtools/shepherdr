// Lightweight native entry-point routing. The cache is a display/selection
// hint only; every posted operation must be reverified by the persistent
// Feature controller. Never route a native row through a legacy slot.
import { createHash, randomUUID } from 'crypto';
import { shared, setShared, spaces, panes, terminals } from 'herdr';
import { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED, newFeatureIntent } from './core/feature-gate.js';
export { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED };
export const linkedFeatureListing = space => shared('workspace.linked-features')?.[typeof space==='string'?space:space?.id]??null;
// Durable scope, not alias/PID/slot, with a bounded filename even at the
// catalog's maximum ID lengths. The companion suffix is per view.
export function nativeFeatureDraftKey(binding) {
 if(!binding?.owner||!binding?.space||!binding?.id)return null;
 return 'native-feature-'+createHash('sha256').update(JSON.stringify([binding.owner,binding.space,binding.id])).digest('hex');
}
export function selectionStamp(includePane=true) {
 const s=spaces().find(s=>s.active), t=s?.tabs.find(t=>t.active);
 return JSON.stringify([s?.id,t?.id,...(includePane?[panes().find(p=>p.tab===t?.id&&p.focused)?.pane]:[])]);
}
export function nativeFeatureRef(pane, address=null) {
 const p=panes().find(p=>p.pane===pane);let s=spaces().find(s=>s.tabs.some(t=>t.id===p?.tab));
 const id=address??p?.terminal;
 const holders=terminals().filter(t=>t.address===id||(!id&&t.labels?.['herdr.chat']===String(pane).split('/').pop()&&
   (t.address.includes('/')?t.address.split('/')[0]:null)===(s?.machine??null)));
 const terminal=holders.find(t=>t.labels?.['herdr.feature.start']||t.labels?.['herdr.role']==='feature'&&t.address.includes('/'));
 if(!s&&terminal?.address.includes('/')){const [machine]=terminal.address.split('/');s=spaces().find(s=>s.machine===machine&&s.id===`${machine}/${terminal.labels['herdr.coordinator.space']}`);}
 const listing=s?.machine?linkedFeatureListing(s):null;
 const row=listing?.features?.find(r=>r.creation&&(terminal?r.id===terminal.labels['herdr.feature']:
   p?.mod==='chat'&&r.pane===String(pane).split('/').pop()&&r.tab===String(p?.tab).split('/').pop()));
 const localNative=!s?.machine&&(shared('workspace.features')??[]).find(r=>r.creation&&r.space===s?.id&&
   (r.terminal===id||p?.mod==='chat'&&r.pane===pane&&r.tab===p?.tab));
 if(!terminal&&!row&&!localNative)return null;
 if(!row||!listing?.scope||!s?.machine||terminal&&terminal.labels['herdr.resume.remote']!==listing.scope.owner)return {guarded:true};
 return {scope:listing.scope,id:row.id,request:row.launch?.request,pane,tab:p?.tab,terminal:terminal?.address??`${s.machine}/${row.terminal}`,name:row.name};
}
export function nativeFeatureTab(tab) {
 const refs=panes().filter(p=>p.tab===tab).map(p=>nativeFeatureRef(p.pane)).filter(Boolean);
 return refs.length===1?refs[0]:refs.length?{guarded:true}:null;
}
export function queueNativeFeature(action) {
 if(!REMOTE_FEATURES_ENABLED)throw new Error(REMOTE_FEATURES_GATED);
 if(!action.scope?.machine||!action.scope?.owner||!action.scope?.space||action.guarded)throw new Error('The exact Feature owner is unavailable. Refresh its space first.');
 const native={...action,selection:selectionStamp(['swap','beside','companion-swap'].includes(action.type)),
   ...(action.type==='create'?{intent:action.intent??newFeatureIntent({name:action.name,...action.handoff},randomUUID)}:{}),token:action.token??randomUUID()};
 if(native.type==='create')setShared('workspace.feature.intents',{...(shared('workspace.feature.intents')??{}),[native.intent.id]:native});
 setShared('workspace.feature.request',{native,at:Date.now(),nonce:Math.random()});
}
