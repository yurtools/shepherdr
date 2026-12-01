// Both native and web remote Feature entry points remain disabled until the
// final integrated Stage 5 acceptance. Only isolated injected IO is exercised.
export const REMOTE_FEATURES_ENABLED = false;
export const REMOTE_FEATURES_GATED = 'Feature Assistants currently run in local spaces only. Linked conversations are unchanged.';
export function nativeFeatureCandidate(k) {
  const l=k?.labels??{}, id=l['herdr.feature'];
  return k?.state==='live'&&l['herdr.role']==='feature'&&!l['herdr.task']&&!!id&&
    !!l['herdr.coordinator.space']&&!!l['herdr.feature.start']&&!!l['herdr.resume.remote']&&
    l['herdr.chat.slot']===`feature-${id}`&&l['herdr.chat.origin']===`slot:feature-${id}`;
}
export function newFeatureIntent(fields={}, uuid=()=>globalThis.crypto.randomUUID()) {
  const id=uuid(), request=uuid();
  if(!id||!request||id===request)throw new Error('Could not allocate a Feature request identity.');
  const {name,context,source,autoName}=fields;
  return Object.freeze({id,request,name,context,source:source&&Object.freeze({...source}),autoName});
}
