// Request presentation only. Neither a transport receipt nor this state can
// answer a hook, change a rule, or establish that a command ran successfully.
// Store only the exact request key, attempt id, action and UI phase. Views of
// the same request share this journal; no payloads or error bodies are saved.
import { requestHash, permissionStatus } from "./asks.js";

const ACTIVE = ['sending', 'delivered', 'uncertain'];
export const DELIVERY_LIMIT = 30_000; // longer than the bounded helper/remote calls
const CONFIRM_LIMIT = 8_000;
const RETAIN = 24 * 60 * 60_000;
const CANCEL_RETAIN = 180_000; // at least the broker's maximum attempt lifetime
let observationOrder = 0;
export const permissionKey = (id, hash, machine = null) => id && hash ? JSON.stringify([machine ? `${machine}/${id}` : id, hash]) : null;
export const permissionLane = action => action === 'cancel-advice' ? 'cancel' : action === 'advice' ? 'advice' : 'decision';
const LANES = ['decision','advice','cancel'];
const activeAdvice = advice => ['worker','independent'].includes(advice?.source) &&
  typeof advice?.attempt === 'string' && /^[a-f0-9]{32}$/.test(advice.attempt) && ['processing','pending'].includes(advice?.state);
const matchingCancel = (entry, advice) => entry?.cancel?.target === advice?.attempt ? entry?.cancel : undefined;
// A delivery error is not permission to resend the same cancellation. The
// helper can have received it. A different broker attempt is independent.
export const cancelAdviceBlocked = (entry, advice) => {
  const c = matchingCancel(entry,advice);
  return !!entry?.closed || !activeAdvice(advice) || !!c && c.phase !== 'not-sent';
};
const infoWaiting = r => r?.phase === 'confirmed' && ['processing','pending','assistant','unknown'].includes(r.statusState);
export const permissionBlocked = (entry, action) => !!entry?.closed || ACTIVE.includes(entry?.[permissionLane(action)]?.phase) ||
  (action === 'advice' || action === 'review') && (infoWaiting(entry?.[permissionLane(action)]) || entry?.advice?.statusState === 'ready' && action === 'advice') ||
  action === 'grant' && !!entry?.decision?.grantUnknown;
export const permissionPending = entry => !entry?.closed && LANES.some(lane => ACTIVE.includes(entry?.[lane]?.phase) || infoWaiting(entry?.[lane]));
const proofOf = (status, action) => requestHash(action === 'advice' ? status?.advice ?? null : status ? {state: status.state, text: status.text, detail: status.detail} : null);
const infoKnown = (status, action) => action === 'advice' ? !!status?.advice : ['assistant','processing','person'].includes(status?.state);
const names = {allow:'Allow once', deny:'Deny', dismiss:'Dismiss', terminal:'Answer in terminal', grant:'Save rule', review:'Delegate decision', advice:'Advice','cancel-advice':'Cancel advice'};
const sending = {allow:'Sending Allow once…', deny:'Sending Deny…', dismiss:'Sending dismissal…', terminal:'Sending terminal handoff…', grant:'Saving approval rules…', review:'Requesting independent review…', advice:'Requesting advice…'};

/** @param {{source?:string,state?:string,attempt?:string}|null} [advice] */
export function permissionFeedback(entry, lane, advice = null) {
  if (entry?.closed) return lane === 'decision' ? 'Request no longer waiting.' : '';
  if (lane === 'advice' && activeAdvice(advice)) {
    const c = matchingCancel(entry,advice);
    if (c?.phase === 'sending') return 'Cancelling advice…';
    if (c?.phase === 'delivered') return 'Cancellation receipt received; checking advice status…';
    if (c?.phase === 'uncertain') return 'Cancellation not confirmed; checking advice status…';
    if (c?.phase === 'unconfirmed') return 'Cancellation not confirmed; advice may still arrive.';
    if (c?.phase === 'confirmed') return 'Cancellation confirmed; refreshing card…';
    if (c?.phase === 'not-sent') return 'Cancellation not sent. Refresh the request to try again.';
  }
  const r = entry?.[lane];
  if (!r) return lane === 'decision' ? 'No decision sent from this card.' : 'Advice does not decide permission.';
  if (r.stopped && (ACTIVE.includes(r.phase) || infoWaiting(r))) return 'Stopped waiting for advice; it may still arrive.';
  if (r.phase === 'sending') return sending[r.action];
  if (r.phase === 'delivered') return r.action === 'advice' || r.action === 'review' ? 'Helper replied; checking request status…' : r.action === 'terminal' ? 'Handoff delivered; checking request…' : r.action === 'grant' ? 'Rule response received; checking request…' : `${r.action === 'dismiss' ? 'Dismissal recorded' : `Decision recorded: ${names[r.action]}`}; checking request…`;
  if (r.phase === 'uncertain') return r.failed ? `${names[r.action]} returned an error; checking…` : r.timedOut ? `${names[r.action]} timed out; checking status…` : `${names[r.action]} delivery unconfirmed; checking…`;
  if (r.phase === 'saved') return 'Rules saved; this request still needs a decision.';
  if (r.phase === 'grant-unknown') return 'Rule outcome unknown. Check saved rules.';
  if (r.phase === 'retry') return r.action === 'advice' || r.action === 'review' ? `${names[r.action]} not confirmed; check the request status.` : `${names[r.action]} not confirmed. Still waiting; you can retry.`;
  if (r.phase === 'confirmed' && r.statusState === 'unknown') return `${names[r.action]} status unavailable; checking…`;
  if (r.phase === 'confirmed') {
    // The authoritative card above can have changed since this local attempt
    // was confirmed (e.g. someone retried in another view). Don't repeat a
    // remembered busy/result state as if it were the present owner status.
    return r.action === 'advice' ? 'Advice status received; no decision sent.' : 'Review status received; see card.';
  }
  return '';
}

// The adapter supplies synchronous read/write (one application-wide storage
// document). All mutations re-read it; late results cannot replace a newer
// attempt. The retry gate uses a NEW read started after the last transition,
// not the card's possibly cached status or a reconnect's old snapshot.
export function permissionJournal(read, write, now = Date.now) {
  const get = key => key ? read()?.[key] : undefined;
  const put = (key, entry) => {
    if (!key) return;
    const at = now(), all = Object.fromEntries(Object.entries(read() ?? {}).filter(([, v]) => at - v.at < RETAIN));
    all[key] = {...entry, at};
    // Active records cannot be evicted by inactive records. Closed cards
    // are retained briefly so a delayed view cannot resurrect their buttons.
    const rows = Object.entries(all).sort(([,a],[,b]) => b.at - a.at);
    write(Object.fromEntries(rows.filter(([,v],i) => i < 200 || permissionPending(v) || v.cancel && at - v.cancel.started < CANCEL_RETAIN)));
  };
  const begin = (key, action, status) => {
    if (!key || !names[action]) return null;
    const entry = get(key) ?? {};
    if (action === 'cancel-advice' ? cancelAdviceBlocked(entry,status?.advice) : permissionBlocked(entry, action)) return null;
    if (action === 'advice' && ['processing','pending','ready'].includes(status?.advice?.state) ||
        action === 'review' && ['processing','assistant'].includes(status?.state)) return null;
    const at = now(), token = `${at}:${Math.random().toString(36).slice(2)}`, lane = permissionLane(action);
    put(key, {...entry, [lane]: {token, action, phase:'sending', revision:0, started:at, changed:at, before:proofOf(status, action),
      ...(action === 'cancel-advice' ? {target:status.advice.attempt} : {}), ...(entry[lane]?.grantUnknown ? {grantUnknown:true} : {})}});
    return {key, lane, token};
  };
  const finish = (attempt, result = 'uncertain') => {
    const entry = get(attempt.key), r = entry?.[attempt.lane];
    if (!r || entry.closed || r.token !== attempt.token || r.phase !== 'sending') return false;
    const at = now();
    // Only a locally refused pre-dispatch verification may say not-sent.
    // A helper/transport error, even a timeout, can never use this phase.
    if (attempt.lane === 'cancel' && result === 'not-sent') {
      put(attempt.key,{...entry,cancel:{...r,phase:'not-sent',revision:r.revision+1,changed:at}});
      return true;
    }
    put(attempt.key, {...entry, [attempt.lane]: {...r, phase:result === 'delivered' || result === 'saved' ? 'delivered' : 'uncertain', revision:r.revision+1, failed:result==='failed', settled:['delivered','saved','failed'].includes(result), saved: result === 'saved', timedOut: result === 'timeout', changed:at}});
    return true;
  };
  // Take the attempt versions BEFORE beginning an authoritative read. Even
  // an older read completing after a new click cannot reconcile that click.
  const version = r => r ? `${r.token}:${r.revision}` : null;
  const observation = key => ({key, at:now(), order:++observationOrder, decision:version(get(key)?.decision), advice:version(get(key)?.advice), cancel:version(get(key)?.cancel)});
  const reconcile = (probe, value) => {
    const entry = get(probe.key);
    if (!entry || entry.closed || !value) return false;
    const next = {...entry}; let changed = false, observed = false;
    for (const lane of LANES) {
      const r = entry[lane];
      if (!r || version(r) !== probe[lane] || probe.at < r.changed || probe.at < (r.seenAt ?? -1) || probe.at === r.seenAt && probe.order <= r.seenOrder || !ACTIVE.includes(r.phase) && !infoWaiting(r)) continue;
      const at = now();
      if (value.state === 'closed' || value.state === 'replaced') {
        put(probe.key, {...entry, closed:true}); return true;
      }
      if (lane === 'cancel') {
        // Only a fresh, exact attempt sidecar can confirm cancellation. A
        // missing sidecar, unknown transport, or successful helper receipt
        // cannot. An independently finished/replaced attempt is not cancelled.
        const advice = value.state === 'open' ? value.approval?.advice : null;
        const seen = {seenAt:probe.at,seenOrder:probe.order};
        next[lane] = {...r,...seen}; observed = true;
        if (advice?.attempt && (advice.attempt !== r.target || !['processing','pending'].includes(advice.state))) {
          next[lane] = {...r,...seen,phase:advice.attempt === r.target && advice.state === 'cancelled' ? 'confirmed' : 'finished',revision:r.revision+1,changed:at};
          changed = true;
        }
        continue;
      }
      if (value.state === 'unknown' && infoWaiting(r) && r.statusState !== 'unknown') {
        next[lane] = {...r,statusState:'unknown',revision:r.revision+1,changed:at}; changed = true; continue;
      }
      if (value.state !== 'open') continue;
      // Record even an unchanged newer observation: an older read finishing
      // later must not regress the status simply because the newer one was
      // a no-op. These watermarks are non-authoritative presentation data.
      const seen = {seenAt:probe.at,seenOrder:probe.order};
      next[lane] = {...r,...seen}; observed = true;
      const info = r.action === 'advice' || r.action === 'review';
      const statusState = r.action === 'advice' ? value.approval?.advice?.state : value.approval?.state;
      if (infoWaiting(r)) {
        const state = statusState ?? 'unknown';
        if (state !== r.statusState) { next[lane] = {...r,...seen,statusState:state,revision:r.revision+1,changed:at}; changed = true; }
        continue;
      }
      // A changed information sidecar/decision status is the authority, not
      // the successful HTTP response. It can arrive before delivery returns.
      let phase = info && infoKnown(value.approval,r.action) && proofOf(value.approval,r.action) !== r.before ? 'confirmed' : null;
      if (!phase && r.phase === 'delivered' && r.saved) phase = 'saved';
      if (!phase && !value.active && (r.phase === 'delivered' ? probe.at >= r.changed + CONFIRM_LIMIT : r.settled || probe.at >= r.started + DELIVERY_LIMIT)) {
        phase = r.action === 'grant' ? 'grant-unknown' : 'retry';
      }
      if (phase) { next[lane] = {...r, ...seen, phase, revision:r.revision+1, changed:at, ...(phase === 'confirmed' ? {statusState} : {}), ...(phase === 'grant-unknown' ? {grantUnknown:true} : {})}; changed = true; }
    }
    if (changed || observed) put(probe.key,next);
    return changed;
  };
  // A missing observation is NOT evidence that the request is still open or
  // closed. Timeout remains locked until a successful fresh read.
  const expire = key => {
    const entry = get(key); if (!entry || entry.closed) return false;
    const at = now(), next = {...entry}; let changed = false;
    for (const lane of LANES) {
      const r = entry[lane];
      if (lane === 'cancel') {
        if (r && ACTIVE.includes(r.phase) && (at >= r.started + DELIVERY_LIMIT || r.phase !== 'sending' && at >= r.changed + CONFIRM_LIMIT)) {
          next.cancel = {...r,phase:'unconfirmed',revision:r.revision+1,changed:at}; changed = true;
        }
        continue;
      }
      if (r?.phase === 'sending' && at >= r.started + DELIVERY_LIMIT || r?.phase === 'delivered' && at >= r.changed + CONFIRM_LIMIT) {
        next[lane] = {...r, phase:'uncertain', revision:r.revision+1, timedOut:true, changed:at}; changed = true;
      }
    }
    if (changed) put(key,next); return changed;
  };
  // This is deliberately a local presentation cancellation only. It neither
  // revokes an existing ticket nor calls any decision or delivery operation.
  const stopAdvice = key => {
    const entry = get(key), r = entry?.advice;
    if (!r || entry.closed || r.stopped || !permissionBlocked(entry,'advice') || r.statusState === 'ready') return false;
    put(key,{...entry,advice:{...r,stopped:true}}); return true;
  };
  return {get, begin, finish, observation, reconcile, expire, stopAdvice};
}

// One read-only observation of the exact hook request. No policy/helper call,
// no new decision contract. The caller checks the hash and uses the status
// reader already used by cards. The second request read fences a replacement
// during the observation; unavailable transport is never an open observation.
export const PERMISSION_OBSERVE = `d=$1; n=$2; f="$d/req/$n.json"
[ -d "$d/req" ] && [ -r "$d/req" ] || exit 4
if [ -f "$d/ans/$n.json" ] || [ ! -f "$f" ]; then printf 'closed\\n'; exit 0; fi
before=$(cat "$f") || exit 4
printf 'req\\t%s\\n' "$before" | tr '\\n' ' '; printf '\\n'
for kind in status advice; do if [ -f "$d/req/$n.$kind" ]; then printf '%s\\t' "$kind"; tr '\\n\\t' '  ' < "$d/req/$n.$kind" || exit 4; printf '\\n'; fi; done
if [ -f "$d/ans/$n.json" ] || [ ! -f "$f" ]; then printf 'closed\\n'; exit 0; fi
[ "$(cat "$f")" = "$before" ] || exit 4`;

/** @param {string} [id] Original local hook ID. */
export function permissionObservation(body, hash, id) {
  const lines = String(body ?? '').split('\n');
  if (lines.includes('closed')) return {state:'closed'};
  const fields = Object.fromEntries(lines.filter(line => line.includes('\t')).map(line => [line.slice(0,line.indexOf('\t')),line.slice(line.indexOf('\t')+1)]));
  try {
    const req = JSON.parse(fields.req);
    if (requestHash(req) !== hash) return {state:'replaced'};
    return {state:'open',approval:permissionStatus(req,fields.status,fields.advice,id)};
  } catch { return {state:'unknown'}; }
}
