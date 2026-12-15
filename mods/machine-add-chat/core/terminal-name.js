// Herdr-core accepts unique live names of 1–32 lowercase ASCII characters.
// Preserve existing valid generated names. A long name gets a deterministic
// suffix rather than colliding with every name sharing its first 32 letters.
// Full owner/attempt identity remains in the relevant label or receipt.
export function boundedTerminalName(value) {
  const raw = String(value);
  const clean = raw.toLowerCase().replace(/[^a-z0-9_-]/g, "-") || "terminal";
  if (clean.length <= 32) return clean;
  let hash = 2166136261;
  for (const c of raw) hash = Math.imul(hash ^ c.codePointAt(0), 16777619);
  const suffix = (hash >>> 0).toString(16).padStart(8, "0");
  return `${clean.slice(0, 23).replace(/[-_]+$/, "") || "terminal"}-${suffix}`;
}
