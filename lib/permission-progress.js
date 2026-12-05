// One presentation journal for all native Chat instances, including a worker's
// card in its Assistant. No request payloads, policy, or answers are stored here.
import { shared, setShared, exec } from 'herdr';
import { requestHash } from './core/asks.js';
import { permissionKey, permissionJournal, permissionPending, PERMISSION_OBSERVE, permissionObservation } from './core/permission-presentation.js';

const STORE = 'chat.permission-progress';
const journal = permissionJournal(() => shared(STORE), value => setShared(STORE,value));
const keyOf = (ask, machine) => permissionKey(ask.id, ask.requestHash ?? (ask.req ? requestHash(ask.req) : null), ask.machine ?? machine);
export const nativePermission = (ask, machine) => journal.get(keyOf(ask,machine));
export const stopNativeAdvice = (ask, machine) => journal.stopAdvice(keyOf(ask,machine));

export function startNativePermission(ask, machine, action, cx, run, dir = null) {
  const attempt = journal.begin(keyOf(ask,machine), action, ask.approval);
  if (!attempt) return false;
  // This happens in the click callback, before any helper is awaited or even
  // scheduled. The retained strips can paint directly from the journal.
  cx.notify();
  cx.spawn(async cx => {
    try { journal.finish(attempt, (await run(cx)) ?? 'delivered'); }
    catch(e) { journal.finish(attempt, /timed? ?out|timeout/i.test(String(e?.message ?? '')) ? 'timeout' : (ask.machine ?? machine) ? 'uncertain' : 'failed'); }
    cx.notify();
    if (dir && ['review','advice','cancel-advice'].includes(action)) pollNativePermission(ask,machine,dir,cx,true);
  });
  return true;
}

const probing = new Map();
const trailing = new Set();
// Called by the Chat's existing clock, even when a different copy initiated
// the action. An unmounted view doesn't need to keep a job alive; the next
// copy reads the journal and resumes reconciliation instead of replaying.
export function pollNativePermission(ask, machine, dir, cx, afterReceipt = false) {
  const key = keyOf(ask,machine), entry = journal.get(key);
  if (!permissionPending(entry) || !/^[\w.-]+$/.test(ask.id)) return;
  if (journal.expire(key)) cx.notify();
  if (Date.now() - (probing.get(key) ?? 0) < 20_000) { if (afterReceipt) trailing.add(key); return; }
  const probe = journal.observation(key), hash = ask.requestHash ?? requestHash(ask.req);
  const started = Date.now(); probing.set(key,started);
  cx.spawn(async cx => {
    try {
      const on = ask.machine ?? machine;
      const r = on ? await exec('hc',['exec','--on',on,'sh','-c',`d="\${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/chat-asks"; set -- "$d" "$1"\n${PERMISSION_OBSERVE}`, 'observe',ask.id],{timeout:15000})
        : await exec('sh',['-c',PERMISSION_OBSERVE,'observe',dir,ask.id],{timeout:10000});
      if (journal.reconcile(probe,r.code === 0 ? permissionObservation(r.stdout,hash,ask.id) : {state:'unknown'})) cx.notify();
    } catch { if (journal.reconcile(probe,{state:'unknown'})) cx.notify(); }
    finally {
      if (probing.get(key) === started) {
        probing.delete(key);
        if (trailing.delete(key)) pollNativePermission(ask,machine,dir,cx);
      }
    }
  });
}
