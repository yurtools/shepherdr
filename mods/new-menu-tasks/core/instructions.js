// Role templates are composed with common instructions and space additions at launch.
export const INSTRUCTION_ROLES=['coordinator','feature','planner','worker','reviewer'];
export function spaceInstructions(cfg,space,role) {
 role=role==='assistant'?'coordinator':role;
 if(!space||!INSTRUCTION_ROLES.includes(role))return '';
 const value=cfg?.spaces?.[space]?.instructions?.[role];
 return typeof value==='string'?value.trim():'';
}
function appendSection(body, title, extra) {
  if (typeof extra !== 'string' || !extra.trim()) return body;
  const prefix = String(body ?? '').trimEnd();
  return `${prefix ? prefix + '\n\n' : ''}## ${title}\n\n${extra.trim()}\n`;
}

export function appendInstructions(body, extra) {
  return appendSection(body, 'Space-specific instructions', extra);
}

// Resolve shared instructions and Tooling on the agent's machine. An older
// linked helper still supplies its Tooling list using the previous command.
/** @param {string} body
 * @param {(argv: string[]) => Promise<{code: number, stdout: string}>} invoke
 * @param {string} role
 * @param {string | null} [space]
 * @param {string} [extra]
 */
export async function appendTooling(body, invoke, role, space = null, extra = '') {
  const id = typeof space === 'string' ? space.split('/').at(-1) : null;
  const read = mode => invoke(['herdr-task', 'instructions', '--role', role, ...mode,
    ...(id ? ['--space', id] : [])]).catch(() => null);
  const result = await read(['--launch-context', '--json']);
  let context;
  if (result?.code === 0) {
    try { context = JSON.parse(result.stdout); } catch {}
  }
  const valid = typeof context?.common === 'string' && typeof context.spaceCommon === 'string' &&
    typeof context.tooling === 'string';
  if (valid) {
    body = appendSection(body, 'Common instructions', context.common);
    body = appendSection(body, 'Common instructions for this space', context.spaceCommon);
  } else {
    const legacy = await read(['--tooling-only']);
    context = { tooling: legacy?.code === 0 && typeof legacy.stdout === 'string' ? legacy.stdout : '' };
  }
  body = appendInstructions(body, extra);
  return context.tooling.trim() ? `${body.trimEnd()}\n\n${context.tooling.trim()}\n` : body;
}

// Preview is deliberately separate from the legacy launch fallback: an older
// helper cannot explain which rows it skipped or validate paths.
export async function previewTooling(invoke, role, space = null) {
  if (!INSTRUCTION_ROLES.includes(role)) throw Error('Choose a role to preview.');
  const id = typeof space === 'string' ? space.split('/').at(-1) : null;
  let result;
  try { result = await invoke(['herdr-task', 'instructions', '--role', role, '--tooling-preview', '--json', ...(id ? ['--space', id] : [])]); }
  catch { throw Error('Execution host unavailable. Try again when it is connected.'); }
  if (!result || result.code !== 0) {
    if (result?.code === 2) throw Error('Preview is unsupported by this host’s helper.');
    throw Error('Preview unavailable on the execution host.');
  }
  let data;
  try { data = JSON.parse(result.stdout); } catch {}
  if (data?.version !== 1 || !Array.isArray(data.rows) || !Number.isInteger(data.toolingChars))
    throw Error('Preview is unsupported by this host’s helper.');
  return data;
}
