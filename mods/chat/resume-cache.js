// Hold a small number of already verified local transcripts in the mod's
// memory across native pane replacements. Drafts and authority stay with the
// view. The new view looks up the writer and validates the retained bytes.
const retained = new Map();
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SESSIONS = 2;

function key(view, source, owner) {
  if (view.machine || view.thread || view.historical || view.companion || view.savedHistory ||
      !["coordinator", "feature"].includes(view.role) || !source || !owner) return null;
  return JSON.stringify([view.role, view.feature, owner, source]);
}

export function rememberChatRead(view) {
  const id = key(view, view.sourceReceipt, view.logOwnerStamp);
  if (!id) return;
  const { byteReceipt, conv, records, start, end, logIdentity, historyMode, historyWindowed, keepHistory } = view;
  if (!conv || !byteReceipt || view.logUnverified || view.replacement || view.reconcileNeeded ||
      byteReceipt.incomplete || byteReceipt.path !== view.path || end-start > MAX_BYTES) return;
  const bytes = end-start;
  retained.delete(id);
  retained.set(id, { bytes, data: { byteReceipt, conv, records, start, end, logIdentity, historyMode, historyWindowed, keepHistory } });
  let total = [...retained.values()].reduce((sum, entry) => sum + entry.bytes, 0);
  while (total > MAX_BYTES || retained.size > MAX_SESSIONS) {
    const first = retained.keys().next().value;
    total -= retained.get(first).bytes;
    retained.delete(first);
  }
}

export function takeChatRead(view, source, owner) {
  const id = key(view, source, owner);
  const entry = retained.get(id);
  if (!entry) return null;
  retained.delete(id);
  return entry.data;
}
