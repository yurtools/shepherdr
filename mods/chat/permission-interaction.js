import { permissionBlocked, permissionFeedback, cancelAdviceBlocked } from "./core/permission-presentation.js";
import { requestHash } from "./core/asks.js";

const status = value => JSON.stringify(value ?? null);
export const permissionTaskKey = task => task ? JSON.stringify([
  task.id, task.ref, task.folder, task.space ?? task.queue?.space, task.feature ?? null,
]) : null;

// Captured along with the strips, not when a click arrives. In particular,
// workerAsks() updates the displayed ask's approval property in place.
export function permissionBinding(ask, owner, terminal, machine, task = null) {
  return {
    ask, owner, terminal, machine: machine ?? null, id: ask.id, req: ask.req,
    hash: ask.requestHash ?? requestHash(ask.req ?? null),
    status: status(ask.approval), revision: owner.revision,
    ref: ask.ref, inboxRevision:ask.inboxRevision, inboxIdentity:ask.inboxIdentity, sourceAddress: ask.sourceAddress, sourceEpoch: ask.sourceEpoch, task: permissionTaskKey(task),
  };
}

// Only a still-current UI binding may act. This is a presentation check,
// not a decision or a substitute for the helper's request/answer checks.
export function matchesPermission(binding, ask, owner, terminal, machine) {
  return !!binding && !!ask && binding.ask === ask && binding.owner === owner
    && binding.id === ask.id && binding.req === ask.req && ask.words?.kind === "permission"
    && binding.hash === (ask.requestHash ?? binding.hash)
    && binding.terminal === terminal && binding.machine === (machine ?? null)
    && binding.ref === ask.ref && binding.inboxRevision===ask.inboxRevision && binding.inboxIdentity===ask.inboxIdentity && binding.sourceAddress === ask.sourceAddress && binding.sourceEpoch === ask.sourceEpoch
    && binding.status === status(ask.approval) && binding.revision === owner.revision;
}

export function matchesInbox(binding, listed) {
  return !!listed && listed.id === binding.id && listed.terminal === binding.terminal
    && (binding.req ? listed.requestHash === binding.hash : !listed.requestHash)
    && binding.status === status(listed.approval);
}

// Re-hash only on an actual activation (not a paint of every strip). Request
// readers replace payload objects, but this also fails closed on mutation.
export const exactPayload = binding => requestHash(binding.ask.req ?? null) === binding.hash;

export function unavailablePermissionStrip(s, stale=false) {
  if (s.kind === "head") return {...s, updating: true, ...(stale?{unavailable:true}:{})};
  if (s.kind === "status" && stale) return {...s,text:"Request unavailable · refresh",attention:false};
  if (s.kind === "permission-controls") return {...s, ctls: s.ctls.map(c => ({...c, disabled: true, fn: null}))};
  return s;
}

// The geometry and callbacks are still the committed card's. Only the
// presentation is drawn from the synchronous request journal, so feedback
// need not wait for a fresh timeline preparation pass.
export function presentPermissionStrip(s, entry) {
  if (!entry) return s;
  if (s.kind === 'permission-feedback') return {...s,text:permissionFeedback(entry,s.lane,s.advice)};
  if (s.kind !== 'permission-controls') return s;
  let changed = false;
  const ctls = s.ctls.map(c => {
    if (c.permissionAction === 'stopAdvice') {
      if (c.independent) {
        const disabled = c.disabled || cancelAdviceBlocked(entry,c.advice);
        if (disabled === c.disabled) return c;
        changed = true; return {...c,disabled};
      }
      const disabled = !entry.advice || entry.advice.stopped || !permissionBlocked(entry,'advice') || entry.advice.statusState === 'ready' || entry.closed;
      if (disabled === c.disabled) return c;
      changed = true; return {...c,disabled};
    }
    if (c.permissionAction && permissionBlocked(entry,c.permissionAction) && !c.disabled) {
      changed = true; return {...c,disabled:true};
    }
    return c;
  });
  return changed ? {...s,ctls} : s;
}
