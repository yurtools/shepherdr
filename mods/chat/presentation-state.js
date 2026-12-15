// A pane presentation is a host receipt, not focus or a visibility clock.
// Ordinary old hosts keep their exact existing behavior. An explicitly mounted
// alternate never becomes an ordinary Chat when its receipt is unavailable.
/** @param {{id:string, record:any} | null} companion */
export function chatPresentation(mount, inventory, address, companion = null) {
  const alternate = mount?.alternate === true;
  const explicit = mount != null && Object.hasOwn(mount, "alternate");
  const legacy = { supported: false, active: !explicit, token: null };
  if (explicit && typeof mount.alternate !== "boolean") return legacy;
  if (mount?.kind !== "pane" || typeof mount.pane !== "string" || typeof mount.tab !== "string") return legacy;
  const matches = inventory.filter(p => p.pane === mount.pane && p.tab === mount.tab);
  if (matches.length !== 1) return alternate ? { ...legacy, active: false } : legacy;
  const pane = matches[0], p = pane.presentation;
  if (p?.version !== 1) return legacy;
  const valid = Number.isSafeInteger(p.epoch) && p.epoch >= 0 && typeof p.source === "string" && p.source.length > 0 &&
    typeof p.visible === "boolean" && (p.key === null || typeof p.key === "string" && p.key.length > 0);
  const token = JSON.stringify([mount.pane, mount.tab, alternate ? mount.key : null, p.source, p.epoch]);
  if (!valid) return { supported: true, active: false, token };
  if (alternate) {
    // Companion Terminal panes retain a display shell. Their exact record
    // names the projected owner; the native source fingerprint pins the shell.
    const record=companion?.record;
    const owner=companion
      ? typeof companion.id === "string" && companion.id.length > 0 && record?.pane === mount.pane && record.tab === mount.tab &&
        record.mode === "terminal" && record.terminal === address && typeof pane.terminal === "string" && pane.terminal !== address
      : pane.terminal === address;
    return { supported: true, token, active: typeof mount.key === "string" && mount.key.length > 0 &&
      p.key === mount.key && p.mod === "chat" && p.terminal === null && p.visible && owner };
  }
  if (pane.mod !== "chat") return { supported: true, active: false, token };
  if (p.key === null) return { supported: true, token, active: !p.visible && p.terminal === null && p.mod === null };
  return { supported: true, token, active: p.terminal === address && p.mod === null && !p.visible };
}
