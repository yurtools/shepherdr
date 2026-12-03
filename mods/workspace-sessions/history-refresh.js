// Shared by the history sidebar and dialog, not the launch/restore watcher.
import { historyRead, historyKey, historyScope, currentHistoryScope, historyRowKey, previewKey } from "./session-history.js";

export function sameHistoryScope(scope, space = null) {
  try { return !!scope && historyKey(currentHistoryScope(space)) === historyKey(scope); }
  catch { return false; }
}
export function sameRenderedScope(scope, space) {
  try { return !!scope && historyKey(historyScope(space)) === historyKey(scope); }
  catch { return false; }
}
export async function readHistoryList(lane, ticket, scope, space = null) {
  const result = await historyRead("list", scope);
  if (!lane.current(ticket) || !sameHistoryScope(scope, space))
    return { ok: false, error: "The session space or folder changed." };
  return { ok: true, data: result.sessions, contentKey: JSON.stringify(result.sessions),
    authorityKey: JSON.stringify(result.sessions.map(historyRowKey)) };
}
export async function readHistoryPreview(lane, ticket, scope, row, current) {
  const result = await historyRead("preview", scope, row.key);
  if (!lane.current(ticket) || !current() || previewKey(result.session) !== previewKey(row))
    return { ok: false, error: "The selected conversation changed." };
  return { ok: true, data: result.messages, contentKey: JSON.stringify(result.messages) };
}
export const readStatus = (lane, label, error = null) => ({
  key: label, label, ...(lane?.status ?? { phase: error ? "error" : "pending", error, hasGood: false, manual: false })
});
export function refreshKey(onRefresh) {
  return (e, cx) => {
    if (["enter", "space", " "].includes(e.key)) { cx.stop_propagation(); onRefresh(e, cx); }
  };
}
