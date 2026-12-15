// Global template bodies remain the source of truth. Spaces store only their additions.
export const INSTRUCTION_ROLES=['coordinator','feature','planner','worker','reviewer'];
export function spaceInstructions(cfg,space,role) {
 role=role==='assistant'?'coordinator':role;
 if(!space||!INSTRUCTION_ROLES.includes(role))return '';
 const value=cfg?.spaces?.[space]?.instructions?.[role];
 return typeof value==='string'?value.trim():'';
}
export function appendInstructions(global,extra) {
 return typeof extra==='string'&&extra.trim()?`${String(global??'').trimEnd()}\n\n## Space-specific instructions\n\n${extra.trim()}\n`:global;
}

// Ask the helper on the agent's machine so linked spaces use the owner's paths
// and settings. Older helpers can still start a role with its full template.
/** @param {string} body
 * @param {(argv: string[]) => Promise<{code: number, stdout: string}>} invoke
 * @param {string} role
 * @param {string | null} [space]
 */
export async function appendTooling(body, invoke, role, space = null) {
  const id = typeof space === 'string' ? space.split('/').at(-1) : null;
  const argv = ['herdr-task', 'instructions', '--role', role, '--tooling-only', ...(id ? ['--space', id] : [])];
  const result = await invoke(argv).catch(() => null);
  const tooling = result?.code === 0 && typeof result.stdout === 'string' ? result.stdout.trim() : '';
  return tooling ? `${body.trimEnd()}\n\n${tooling}\n` : body;
}
