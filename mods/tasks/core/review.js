import { taskOwner, scopedTask } from "./task-owner.js";
import { canAcceptEvidence, planningNeedsReview } from "./accept.js";
// Attention is independent of the workflow state: a deferred task is still Ready.
export const deferred = (t) => t?.state === 'ready' && t.deferred_ready_at != null && t.deferred_ready_at === (t.ready_at ?? 0);
const machine = (x) => x?.machine ?? null;
// A saved space identity wins over folder fallback; two spaces may share one repository.
export function inReviewScope(scope, t) {
  if (!scope || machine(scope) !== machine(t)) return false;
  const sameSpace = t.space ? !!taskOwner([{ id: scope.space, machine: machine(scope) }], machine(t), t.space) : scope.kind === "space" && !!scope.folder && t.folder === scope.folder;
  if (!sameSpace) return false;
  return scope.kind === 'feature' ? scopedTask(scope, t) : scope.kind === 'space';
}
export const reviewKey = (t) => JSON.stringify([machine(t), t.folder, t.ref, t.taskKey ?? t.key ?? null]);
export const reviewLabel = (items) => {
  if (!items.length) return "Choose tasks";
  const plans = items.filter(x => x.evidence?.planning?.kind === "plan").length;
  const merges = items.filter(x => x.evidence?.merges).length, completes = items.length - merges - plans;
  if (plans) {
    const actions = [`Accept ${plans} ${plans === 1 ? 'plan' : 'plans'}`];
    if (merges) actions.push(`Merge ${merges} ${merges === 1 ? 'task' : 'tasks'}`);
    if (completes) actions.push(`Complete ${completes} ${completes === 1 ? 'task' : 'tasks'}`);
    return actions.join(" · ");
  }
  return merges && completes ? `Merge ${merges} and complete ${completes}` : merges ? `Merge ${merges} ${merges === 1 ? 'task' : 'tasks'}` : `Complete ${completes} ${completes === 1 ? 'task' : 'tasks'}`;
};

function documentReviewProblem(item) {
  const evidence = item.evidence;
  const current = item.planning;
  const document = [evidence?.planning, current].find(planningNeedsReview);
  if (!document) return null;
  if (document.kind === "spec" || current?.kind === "spec") return "Open the spec to review and accept its revision.";
  if (!canAcceptEvidence(evidence, document) || (current && (current.kind !== document.kind || current.revision !== document.revision))) {
    return "Refresh to read the exact submitted plan revision.";
  }
  return evidence.decision_error ?? null;
}

// Freeze exactly the inspected identities and evidence, then check/accept each through the protected command.
// Results stay visible and a refusal never prevents the remaining selected items being inspected.
/** @param {any[]} selected @param {(item: any, preceding: string[]) => Promise<any>} accept @param {(results: any[]) => void} report */
export async function reviewBatch(selected, accept, report = (_results) => {}) {
  const results = [];
  const snapshot = selected.map(x => ({
    ...x,
    planning: x.planning && { ...x.planning },
    evidence: { ...x.evidence, planning: x.evidence?.planning && { ...x.evidence.planning } },
  }));
  for (const item of snapshot) {
    let result;
    try {
      const problem = documentReviewProblem(item);
      if (problem) throw new Error(problem);
      if (!item.evidence?.decision_token) throw new Error('Refresh and review this task first.');
      const out = await accept(item, results.filter(r => r.state === "success").map(r => r.out?.accept_receipt?.token).filter(Boolean));
      const done = out.state === 'done';
      const accepted = item.evidence.planning?.kind === 'plan' ? 'Plan approved' : 'Completed';
      result = { key: reviewKey(item), ref: item.ref, state: done ? 'success' : 'waiting', text: done ? accepted : 'Accepted; waiting for merge', out };
    } catch (e) { result = { key: reviewKey(item), ref: item.ref, state: 'refused', text: String(e?.message ?? e) }; }
    results.push(result); report([...results]);
  }
  return results;
}

// Both clients offer the same checked selections; deferred rows are never selected by Select all.
export const reviewEligible = (x) => ['ready', 'deferred'].includes(x.status) && !x.error && !!x.evidence?.decision_token
  && !x.evidence.decision_error && !['failed', 'unknown'].includes(x.evidence?.checks?.state) && !documentReviewProblem(x);
export const activeReviewSelection = (items) => new Set(items.filter(x => !x.deferred && reviewEligible(x)).map(reviewKey));

export const reviewResultsLine = (results) => [
  ["success", "completed"], ["waiting", "waiting"], ["refused", "refused"],
].map(([state, word]) => `${results.filter(r => r.state === state).length} ${word}`).join(" · ");
export const retryableReview = (items, results) => items.filter(x => !results.some(r => r.key === reviewKey(x) && r.state !== "refused"));
