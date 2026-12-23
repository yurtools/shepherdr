// Same-session Codex role restarts run on the owner, independently of a UI
// command's lifetime. Polling observes that attempt; it never resubmits it.
export function managedCodexResume(t, built) {
  const a = built?.argv;
  const role = t?.labels?.['herdr.role'];
  if (!built?.resume || !Array.isArray(a) || t?.address?.includes('/') ||
      !(['coordinator', 'feature'].includes(role) || ['assistant', 'coordinator'].includes(t?.template))) return false;
  let i = 0;
  if (String(a[0]).split('/').pop() === 'env') {
    i = 1;
    while (i < a.length) {
      if (['-u', '--unset'].includes(a[i])) { i += 2; continue; }
      if (a[i] === '--' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[i])) { i++; continue; }
      break;
    }
  }
  return String(a[i]).split('/').pop() === 'codex' && a.slice(i + 1).includes('resume');
}

export class RoleRestartError extends Error {
  constructor(message, status = null, old = null, definitive = false) {
    super(message);
    this.name = 'RoleRestartError';
    this.operation = status?.operation ?? null;
    this.old = old ?? status?.old ?? null;
    this.phase = status?.phase ?? null;
    this.restart = true;
    this.definitive = definitive;
  }
}

/** @param {any} invoke @param {any} fields @param {string|null} owner */
export async function roleRestartCall(invoke, fields, owner = null) {
  const payload = { version: 1, ...fields, ...(owner ? { owner } : {}) };
  const r = await invoke(['sh', '-c', 'exec "$HOME/.local/bin/herdr-task" role-restart "$1"', 'role-restart', JSON.stringify(payload)]);
  let out;
  try { out = JSON.parse(r.stdout); } catch {}
  if (!out || out.version !== 1 || owner && out.owner && out.owner !== owner)
    throw new RoleRestartError('The restart owner could not be verified. Inspect restart recovery before retrying.', null, fields.old);
  if (r.code !== 0 || out.error)
    throw new RoleRestartError(typeof out.error === 'string' ? out.error : 'The restart could not be verified.', out, fields.old, true);
  if (typeof out.owner !== 'string' || !out.owner || owner && out.owner !== owner)
    throw new RoleRestartError('The restart owner could not be verified. Inspect before retrying.', out, fields.old);
  return out;
}

/**
 * @param {any} invoke @param {any} t @param {any} built @param {string|undefined} chat
 * @param {{stamp?: any, settings?: Record<string, any>, pause?: (ms:number)=>Promise<any>, rounds?:number}} options
 */
export async function restartRole(invoke, t, built, chat, { stamp = null, settings = null, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), rounds = 24 } = {}) {
  const expected = { created: t.created_ms, pid: t.pid };
  if (!Object.values(expected).every(n => Number.isInteger(n) && n > 0))
    throw new RoleRestartError('The original agent instance is unavailable. Refresh before restarting.', null, t.address);
  let state;
  try {
    state = await roleRestartCall(invoke, { op: 'start', old: t.address, ...(settings ? { settings } : { argv: built.argv }), chat,
      resume: true, automatic: !!built.automatic, expected, ...(stamp ? { stamp } : {}) });
  } catch (error) {
    if (error?.definitive) throw error;
    // A lost response may follow a successful start. Observe by the frozen
    // original address once; absence is not authority to dispatch again.
    try { state = await roleRestartCall(invoke, { op: 'status', old: t.address }); }
    catch { throw error; }
  }
  const operation = state.operation, owner = state.owner;
  if (typeof operation !== 'string' || !/^[0-9a-f]{12}$/.test(operation))
    throw new RoleRestartError(state.message || 'The restart receipt is unavailable. Inspect before retrying.', state, t.address);
  for (let i = 0; ; i++) {
    if (state.old !== t.address || state.oldInstance?.created !== expected.created || state.oldInstance?.pid !== expected.pid)
      throw new RoleRestartError('The restart belongs to a different original agent instance. Inspect before retrying.', state, t.address);
    if (state.finished && state.phase === 'completed' && state.ownership?.verified === true &&
        typeof state.address === 'string' && /^t[0-9a-z]+$/.test(state.address)) return state.address;
    if (state.finished || state.phase === 'uncertain' || i >= rounds)
      throw new RoleRestartError(state.message || 'The restart is still pending. Open restart recovery to inspect this attempt.', state, t.address);
    await pause(500);
    try { state = await roleRestartCall(invoke, { op: 'status', operation }, owner); }
    catch (e) { throw new RoleRestartError(e.message, { operation, phase: state.phase }, t.address); }
    if (state.operation !== operation)
      throw new RoleRestartError('The restart receipt changed. Inspect before retrying.', { operation }, t.address);
  }
}
