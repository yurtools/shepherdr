// Machine-owned Feature catalog; shared by native and service. The caller
// supplies the expected core ID from its trusted link/space observation, not
// from the catalog reply itself. Routes are client context only, never row data.
export const FEATURE_CATALOG_VERSION = 1;
const bare = value => typeof value === 'string' && value !== '.' && value !== '..' && value.length >= 1 && value.length <= 128 && !/[^a-zA-Z0-9_.-]/.test(value);
const MAX_REQUEST = 96_000;
const BOOT = `f="$HOME/.local/bin/herdr-task"; if [ ! -x "$f" ]; then printf '%s\\n' '{"version":1,"error":{"code":"unsupported","message":"The owner has no Feature catalog helper."}}'; exit 44; fi; exec "$f" feature-catalog "$1"`;

export class FeatureCatalogError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const invalid = message => new FeatureCatalogError('error', 'invalid-scope', message);
function unwrap(value, machine, field) {
  if (bare(value)) return value;
  if (typeof value === 'string' && machine && value.startsWith(machine + '/') && bare(value.slice(machine.length + 1))) {
    return value.slice(machine.length + 1);
  }
  throw invalid(`Invalid ${field} ID for this owner machine.`);
}
export function featureId(scope, value, field = 'Feature') {
  return unwrap(value, featureScope(scope).machine, field);
}
export function qualifiedFeatureId(scope, value, field = 'Feature') {
  const {machine} = featureScope(scope), id = unwrap(value, machine, field);
  return machine ? `${machine}/${id}` : id;
}
export function featureScope(target) {
  const { machine = null, owner, space } = target;
  if (!bare(owner) || (machine !== null && (typeof machine !== 'string' ||
      !machine.split('>').every(bare)))) throw invalid('Choose a known owner core and trusted machine route.');
  return { machine, owner, space: unwrap(space, machine, 'space') };
}
// Each hop is an existing hc link, just as the reach map uses. No helper
// install, discovery, SSH, alias persistence or fallback to the controller.
export function featureRequestArgs(scope, payload) {
  const { machine, owner, space } = featureScope(scope);
  if (['version', 'owner', 'machine', 'space'].some(k => k in payload)) throw invalid('Operation fields cannot override their owner or space.');
  const wire = { ...payload, ...(['create','create-native','fresh-start'].includes(payload.op)?{admission:1}:{}), version: FEATURE_CATALOG_VERSION, owner, space };
  if ('id' in wire) wire.id = unwrap(wire.id, machine, 'Feature');
  for (const field of ['tab', 'pane', 'terminal']) {
    if (wire[field] != null) wire[field] = unwrap(wire[field], machine, field);
  }
  const text = JSON.stringify(wire);
  // UTF-8 byte count without requiring a Node/Bun API in the native mod.
  if (encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, 'x').length > MAX_REQUEST)
    throw new FeatureCatalogError('error', 'invalid-request', 'Feature request is too large.');
  const hops = machine?.split('>') ?? [];
  let argv = ['sh', '-c', BOOT, 'feature-catalog', text];
  for (const hop of hops.slice(1).reverse()) argv = ['hc', 'exec', '--on', hop, '--timeout', '20', '--', ...argv];
  return { on: hops[0] ?? null, argv };
}

function unavailable(value) {
  return value?.kind === 'unavailable' || /lost the line|unreachable|link (?:is )?down|not connected|hc: unavailable|connection (?:closed|lost|refused)|machine (?:is )?unavailable/i.test(String(value?.message ?? value));
}
function failure(r) {
  let err;
  for (const txt of [r?.stderr, r?.stdout]) {
    try { err = JSON.parse(txt)?.error; } catch {}
    if (err?.kind === 'unavailable') return true;
  }
  return unavailable(r?.stderr) || unavailable(r?.stdout);
}
function recordInScope(row, scope, id = null) {
  return row && bare(row.id) && row.space === scope.space && (!id || id === row.id) && !row.misplaced &&
    !('machine' in row) && !('owner' in row);
}

/** invoke(argv, on): returns {code, stdout, stderr}; native exec and service
 *  machine.exec adapters supply exactly this. No implicit remote sync.
 */
export class FeatureCatalog {
  constructor(invoke) {
    this.invoke = invoke;
    this.cache = new Map();
    this.generation = new Map();
  }
  key(scope) {
    const { machine, owner, space } = featureScope(scope);
    return JSON.stringify([machine, owner, space]);
  }
  cached(scope) {
    return this.cache.get(this.key(scope)) ?? { status: 'unknown', stale: false, features: null, fetchedAt: null };
  }
  async call(target, op, fields = {}) {
    const scope = featureScope(target);
    if (!['capabilities', 'list', 'create', 'get', 'rename', 'status', 'session', 'create-native', 'fresh-start', 'observe-start', 'view-find', 'view-bind', 'view-reserve', 'view-detach', 'view-dispatch', 'view-cancel', 'session-sync', 'session-check'].includes(op))
      throw new FeatureCatalogError('error', 'invalid-request', 'Unknown Feature catalog operation.');
    const mutates = ['create', 'rename', 'status', 'session', 'create-native', 'fresh-start', 'observe-start', 'view-bind', 'view-reserve', 'view-detach', 'view-dispatch', 'view-cancel', 'session-sync'].includes(op) || op==='view-find'&&fields.checkOnly!==true;
    try { return await this.request(scope, op, fields); }
    finally {
      // A mutation may have reached the owner even if its reply was lost.
      // Never manufacture a new list from a single mutation reply.
      if (mutates) {
        const key = this.key(scope);
        this.generation.set(key, (this.generation.get(key) ?? 0) + 1);
        const old = this.cache.get(key);
        if (old?.features != null) this.cache.set(key, { status: 'stale', stale: true, features: old.features, fetchedAt: old.fetchedAt });
      }
    }
  }
  async request(scope, op, fields) {
    if (['version', 'owner', 'machine', 'space', 'op'].some(k => k in fields))
      throw invalid('Feature operation fields cannot override their owner or space.');
    const { argv, on } = featureRequestArgs(scope, { ...fields, op });
    const id = ['capabilities', 'list'].includes(op) ? null : unwrap(fields.id, scope.machine, 'Feature');
    let r;
    try { r = await this.invoke(argv, on); }
    catch (e) {
      throw new FeatureCatalogError(unavailable(e) ? 'offline' : 'error', 'transport', String(e?.message ?? e));
    }
    if (!r || typeof r.code !== 'number')
      throw new FeatureCatalogError('error', 'invalid-reply', 'The owner did not return a command result.');
    let out;
    try { out = JSON.parse(r.stdout); } catch {}
    if (out?.version !== FEATURE_CATALOG_VERSION) {
      if (failure(r)) throw new FeatureCatalogError('offline', 'transport', 'The owner machine is offline.');
      // 44 is the bootstrap's explicit missing helper; argparse's 2 is the
      // older installed herdr-task rejecting an unknown subcommand.
      if (r.code === 44 || r.code === 2 || out?.version != null ||
          /(?:invalid choice|unknown (?:command|subcommand)).*feature-catalog/i.test(r.stderr ?? ''))
        throw new FeatureCatalogError('unsupported', 'unsupported', 'This machine has no compatible Feature catalog helper.');
      throw new FeatureCatalogError('error', 'invalid-reply', 'The owner did not return a Feature catalog answer.');
    }
    if (r.code !== 0 || out.error) {
      if (['create-native','fresh-start','observe-start','view-find','view-bind','view-reserve','view-detach','view-dispatch','view-cancel','session-sync','session-check'].includes(op) &&
          out.error?.code==='invalid-request' && out.error.message==='Unknown Feature catalog operation.')
        throw new FeatureCatalogError('unsupported','unsupported','This owner has no compatible native Feature launch helper.');
      throw new FeatureCatalogError(out.error?.code === 'unsupported' ? 'unsupported' : 'error', out.error?.code ?? 'error',
        out.error?.message ?? 'Feature operation failed.');
    }
    if (out.owner !== scope.owner || out.space !== scope.space)
      throw new FeatureCatalogError('error', 'scope-mismatch', 'The owner returned a different catalog scope.');
    if (op === 'capabilities') {
      if (out.capabilities?.catalog !== FEATURE_CATALOG_VERSION || out.capabilities.remoteLaunch !== false ||
          typeof out.capabilities.featureTemplatePresent !== 'boolean' || typeof out.capabilities.approvalHelperPresent !== 'boolean')
        throw new FeatureCatalogError('unsupported', 'unsupported', 'The owner did not report a compatible guarded capability.');
      return out.capabilities;
    }
    if (op === 'list') {
      if (!Array.isArray(out.features) || !out.features.every(r => recordInScope(r, scope)) ||
          new Set(out.features.map(r => r.id)).size !== out.features.length)
        throw new FeatureCatalogError('error', 'invalid-reply', 'Invalid or foreign Feature catalog records.');
      return out.features;
    }
    if (!recordInScope(out.feature, scope, id))
      throw new FeatureCatalogError('error', 'invalid-reply', 'The owner returned a different Feature record.');
    return out.feature;
  }
  // Last successful rows are retained separately for every (route, core,
  // space). A late older refresh cannot replace a newer answer.
  async list(scope, guard = null) {
    const key = this.key(scope);
    const seq = (this.generation.get(key) ?? 0) + 1;
    this.generation.set(key, seq);
    let next;
    try {
      const before = guard ? await guard() : null;
      const features = await this.call(scope, 'list');
      if(guard&&JSON.stringify(before)!==JSON.stringify(await guard())) throw new FeatureCatalogError('offline','owner-changed','The linked owner changed during refresh.');
      next = { status: 'ok', stale: false, features, fetchedAt: Date.now() };
    } catch (e) {
      const old = this.cached(scope);
      next = { status: e.status ?? 'error', stale: old.features !== null,
        features: old.features, fetchedAt: old.fetchedAt, code: e.code ?? 'error', error: String(e.message ?? e) };
    }
    if (this.generation.get(key) === seq) this.cache.set(key, next);
    return this.cached(scope);
  }
}
