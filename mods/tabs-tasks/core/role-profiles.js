// A Settings profile configures the space roles. A role's `profile`
// still identifies the machine-local account in the agent registry.
const EXISTING_ROLES = ['coordinator', 'feature', 'worker', 'reviewer'];
export const PROFILE_ROLES = [...EXISTING_ROLES, 'planner'];
export const PROFILE_APPROVALS = ['mode', ...EXISTING_ROLES, 'policy'];

const object = value => value != null && typeof value === 'object' && !Array.isArray(value);
const mode = ['manual', 'rules', 'assistant', 'codex-review'];
export const profileNameKey = name => String(name ?? '').trim().normalize('NFKC').toLowerCase();

export function roleProfileId(cfg, scope) {
  return (scope && !scope.startsWith('m:') ? cfg?.spaces?.[scope]?.roleProfile : null)
    ?? cfg?.everywhere?.roleProfile ?? null;
}

export function selectedRoleProfile(cfg, scope) {
  const id = roleProfileId(cfg, scope);
  if (id == null) return null;
  const row = object(cfg.roleProfiles) && Object.hasOwn(cfg.roleProfiles, id) ? cfg.roleProfiles[id] : null;
  if (typeof id !== 'string' || !object(row) || typeof row.name !== 'string' || !row.name.trim() || !object(row.roles) || !object(row.approvals) ||
      !EXISTING_ROLES.every(role => Object.hasOwn(row.roles, role) && (row.roles[role] === null || object(row.roles[role]))) ||
      (Object.hasOwn(row.roles, 'planner') && row.roles.planner !== null && !object(row.roles.planner)) ||
      !Object.entries(row.approvals).every(([key, value]) => PROFILE_APPROVALS.includes(key) &&
        (key === 'policy' ? typeof value === 'string' : mode.includes(value) || key !== 'mode' && value === 'inherit'))) {
    throw new Error('The assigned Agent Profile is missing or invalid. Choose an available profile in Settings.');
  }
  return row;
}

function legacyProfile(cfg, scope) {
  const machine = scope ? cfg.machines?.[scope.includes('/') ? scope.split('/')[0] : 'local'] : null;
  const space = scope ? cfg.spaces?.[scope] : null;
  const layers = [space, machine, cfg.everywhere];
  const roles = Object.fromEntries(PROFILE_ROLES.map(role => [role, layers.find(l => object(l?.[role]))?.[role] ?? null]));
  // Existing approval execution skips old machine overrides. Keep the same
  // policy and mode when converting a space.
  const approval = { ...cfg.everywhere?.approvals, ...space?.approvals };
  const approvals = Object.fromEntries(PROFILE_APPROVALS.flatMap(key => {
    const v = approval[key];
    if (PROFILE_ROLES.includes(key) && v && v !== 'inherit' && !mode.includes(v)) return [[key, 'manual']];
    return (key === 'policy' ? typeof v === 'string' : mode.includes(v) || key !== 'mode' && v === 'inherit') ? [[key, v]] : [];
  }));
  return { roles, approvals };
}

function canonical(value) {
  return object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
    : Array.isArray(value) ? value.map(canonical) : value;
}

// Called only on an explicit migration action, inside the existing settings
// transaction. Leave original fields available to older readers and rollback.
export function migrateRoleProfiles(cfg, spaces, makeId) {
  if (cfg.everywhere?.roleProfile != null) return;
  const base = legacyProfile(cfg, null);
  const scopes = new Map(Object.keys(cfg.spaces ?? {}).map(id => [id, { id }]));
  for (const space of spaces) scopes.set(space.id, space);
  const profiles = cfg.roleProfiles ??= {};
  const seen = new Map();
  const named = new Set(Object.values(profiles).map(row => profileNameKey(row?.name)));

  const profileFor = (record, label) => {
    const key = JSON.stringify(canonical(record));
    if (seen.has(key)) return seen.get(key);
    let name = (String(label ?? '').trim() || 'Space settings').slice(0, 64), suffix = 1;
    const baseName = name;
    while (named.has(profileNameKey(name))) name = `${baseName.slice(0, 56)} (${++suffix})`;
    named.add(profileNameKey(name));
    const id = makeId();
    profiles[id] = JSON.parse(JSON.stringify({ name, ...record }));
    seen.set(key, id);
    return id;
  };

  const defaultId = profileFor(base, 'Default');
  for (const [id, space] of scopes) {
    if (cfg.spaces?.[id]?.roleProfile != null) continue;
    const profile = profileFor(legacyProfile(cfg, id), cfg.spaces?.[id]?.name ?? space.name);
    if (profile === defaultId) continue;
    const layer = ((cfg.spaces ??= {})[id] ??= {});
    if (space.folder && !layer.folder) layer.folder = space.folder;
    if (space.name && !layer.name) layer.name = space.name;
    if (space.machine && !layer.machine) layer.machine = space.machine;
    layer.roleProfile = profile;
  }
  (cfg.everywhere ??= {}).roleProfile = defaultId;
}
