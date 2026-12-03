// A web view is not a native pane or terminal. Keep its identity across
// reconnects; the trusted route and immutable owner must BOTH match.
export interface FeatureTarget { machine: string; owner: string; space: string }
export interface FeatureRef extends FeatureTarget { id: string }
const bare = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]{1,128}$/.test(v) && v !== '.' && v !== '..'
export function featureTarget(v: unknown): v is FeatureTarget {
  const s = v as FeatureTarget | null
  return !!s && bare(s.owner) && bare(s.space) && typeof s.machine === 'string' && s.machine.split('>').every(bare)
}
export function featureRoute(s: FeatureRef) {
  if (!featureTarget(s) || !bare(s.id)) throw new Error('Invalid Feature identity.')
  return `f:${s.machine}:${s.owner}:${s.space}:${s.id}`
}
export function parseFeatureRoute(key: unknown): FeatureRef | null {
  if (typeof key !== 'string' || !key.startsWith('f:')) return null
  const [prefix, machine, owner, space, id, ...rest] = key.split(':')
  const s = { machine, owner, space, id }
  return prefix === 'f' && !rest.length && featureTarget(s) && bare(id) ? s : null
}
export const featureChat = (key?: string | null) => !!key?.startsWith('f:')
export const agentTabChat = (key?: string | null): key is string => !!key && (key.startsWith('t:') || featureChat(key))
