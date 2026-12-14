import { SH } from './paths.js';

// A linked machine with an independent settings file keeps ownership of it.
export const PUSH = `${SH}f="$SHEP_SETTINGS"; mkdir -p "$(dirname "$f")" || exit 1
if [ -f "$f" ] && ! grep -q '"pushed_from"' "$f"; then echo own; exit 0; fi
if [ -f "$f" ] && [ "$(cat "$f")" = "$1" ]; then exit 0; fi
umask 077; printf '%s\\n' "$1" > "$f.tmp" && mv "$f.tmp" "$f"`;

export function pushBody(cfg, machine) {
  const prefix = `${machine}/`;
  const spaces = Object.fromEntries(Object.entries(cfg.spaces ?? {})
    .filter(([id]) => id.startsWith(prefix)).map(([id, row]) => [id.slice(prefix.length), row]));
  const hidden = Object.fromEntries(Object.entries(cfg.hiddenClosedSpaces ?? {})
    .filter(([id]) => id.startsWith(prefix)).map(([id, row]) => [id.slice(prefix.length), row]));
  return JSON.stringify({ version: 1, pushed_from: 'herdr-app', here: machine, everywhere: cfg.everywhere ?? {},
    machines: cfg.machines?.[machine] ? { [machine]: cfg.machines[machine] } : {}, spaces,
    ...(Object.keys(hidden).length ? { hiddenClosedSpaces: hidden } : {}),
    ...(cfg.roleProfiles ? { roleProfiles: cfg.roleProfiles } : {}) }, null, 2);
}
