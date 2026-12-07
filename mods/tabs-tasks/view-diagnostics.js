// Bounded observations of failed/cold reads and explicit switches. Healthy
// follower ticks do not publish shared state. No command, payload or log path.
import { shared, setShared } from 'herdr';
export const VIEW_DIAGNOSTICS = 'workspace.view-diagnostics';
export function diagnosticError(error) {
  return String(error?.message ?? error ?? '').trim().split('\n').filter(Boolean).pop()?.
    replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]').
    replace(/((?:token|password|secret|api[_-]?key|authorization|cookie|credential)["']?\s*[=:\s]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[redacted]').slice(0, 500) ?? '';
}
export function viewTrace(kind, owner = {}, now = Date.now, at = now()) {
  const steps = [], operations = new Map(); let finished = false;
  const mark = stage => { if (!finished) { const step = { stage, ms: Math.max(0, now() - at) }; if (steps.length < 20) steps.push(step); else steps[19] = step; } };
  return { mark, async measure(operation, work) {
    const start=now();
    try { return await work(); }
    finally {
      if(!finished&&(operations.has(operation)||operations.size<16)){
        const ms=Math.max(0,now()-start),row=operations.get(operation)??{operation,count:0,ms:0,maxMs:0};
        row.count++;row.ms+=ms;row.maxMs=Math.max(row.maxMs,ms);operations.set(operation,row);
      }
    }
  },
  /** @param {string} outcome
   * @param {unknown} [error] */
  finish(outcome, error = null) {
    if (finished) return; finished = true;
    // Diagnostics must never decide whether a view operation succeeds.
    try {
      const who = typeof owner === 'function' ? owner() : owner;
      const identity = Object.fromEntries(['terminal','created','pid','epoch','mode','attempt'].filter(k => who[k] != null).map(k => [k, who[k]]));
      const row = { kind, at, ...identity, outcome, ms: Math.max(0, now() - at), steps, ...(operations.size?{operations:[...operations.values()]}:{}), ...(error ? { error: diagnosticError(error) } : {}) };
      const rows = shared(VIEW_DIAGNOSTICS), old = Array.isArray(rows) ? rows : [], last = old.at(-1);
      // Repeated identical failures retain their original evidence without
      // redrawing the whole window at the follower's polling cadence.
      if (outcome === 'error' && last?.kind === kind && last.terminal === row.terminal && last.created === row.created &&
          last.pid === row.pid && last.epoch === row.epoch && last.error === row.error && at - last.at < 60000) return;
      setShared(VIEW_DIAGNOSTICS, [...old.slice(-31), row]);
    } catch {}
  }};
}
