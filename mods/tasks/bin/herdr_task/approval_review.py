"""Trusted lifecycle for independent permission reviews.

The reviewer supplies only a bounded judgment. It never receives the approval
store, a decision capability or the original hook's private ticket. Only this
broker can turn a verified result into an exclusive answer to that exact hook.
"""
import contextlib
import re
import secrets
import threading
import time
from pathlib import Path

from . import admission, approval_advice as D, approvals as A, review_worker as W

SLOTS = 2
EXPIRY = 180
ATTACH_GRACE = 15
OBSERVATION_INTERVAL = 1
ACTIVE = ('processing', 'pending')
REASONS = {
    'review-unavailable': 'Independent review is unavailable. You can decide here.',
    'review-capacity': 'Independent review is at capacity. You can decide here.',
    'review-expired': 'Independent review expired. You can decide here or retry.',
    'review-worker-blocked': 'The independent reviewer was blocked. You can decide here.',
    'review-worker-ended': 'The independent reviewer ended before a decision. You can decide here.',
    'review-invalid-result': 'No valid independent review decision was available. You can decide here.',
    'review-observation-unavailable': 'Independent review could not be observed. You can decide here.',
    'policy-changed': 'The approval policy changed during review. You can decide or retry.',
    'policy-error': 'Approval policy could not be read. You can decide here.',
    'rule-denied': 'A saved deny rule blocks independent review approval. You can decide here.',
    'deny-uncertain': 'A saved deny rule may apply. You can decide here.',
}


def folder():
    return A.store() / 'review'


def ticket_path(ident):
    if not re.fullmatch(r'[\w.-]+', ident):
        raise ValueError('Invalid independent review request.')
    return folder() / (ident + '.json')


def job_path(attempt):
    if not re.fullmatch(r'[a-f0-9]{32}', attempt):
        raise ValueError('Invalid independent review attempt.')
    return folder() / 'jobs' / (attempt + '.json')


def jobs():
    # Include cleanup receipts in the admission budget, even after a hook closes.
    return sorted(p for p in (folder() / 'jobs').glob('*.json') if re.fullmatch(r'[a-f0-9]{32}', p.stem))


@contextlib.contextmanager
def state_lock():
    # Use Advice's bounded OS-lock primitive but separate lock names. Neither
    # this nor the pass lock holds the rule/policy lock over provider work.
    with D.lock('.permission-review-state', wait=.5) as acquired:
        if not acquired:
            raise ValueError('Independent review is busy. Try again.')
        yield


def same(ticket, path, req, ctx, identity):
    return (isinstance(ticket, dict) and ticket.get('request') == str(path)
            and ticket.get('key') == A.request_key(req) and ticket.get('context') == ctx
            and ticket.get('identity') == identity)


def original(path, req, ctx):
    path = D.local_request(path).resolve()
    actual, current = A.request_context(path, ctx.get('terminal'))
    identity = D.stamp(path)
    if not A.is_permission(req) or actual != req or current != ctx or ctx.get('terminal') != path.stem.split('.')[0]:
        raise ValueError('The original execution permission request changed.')
    D.pending(path, req, identity, ctx)
    return path, identity


def discard(path, ticket):
    # The hook may have closed independently. Never delete a successor receipt.
    for file in (ticket_path(path.stem), path.with_suffix('.status')):
        if (A.read(file) or {}).get('attempt') == ticket['attempt']:
            file.unlink(missing_ok=True)


def public(path, req, ticket):
    """Publish only finite, request-bound observations, not the private job."""
    try:
        D.pending(path, req, ticket['identity'], ticket['context'])
    except (OSError, ValueError):
        discard(path, ticket)
        return {'action': 'wait', 'reason': 'The original request closed.'}
    state = ticket['status']
    reason = ticket.get('reason')
    delivery = ticket.get('delivery')
    progress = {'delivery': delivery} if delivery else None
    if state in ACTIVE and time.time() >= ticket['expires']:
        state, reason = 'person', 'review-expired'
    if state == 'processing':
        code, detail = 'review-requested', 'Requesting independent review.'
        A.status(path, req, 'processing', code, 'independent', progress=progress,
                 expires=ticket['expires'], attempt=ticket['attempt'])
    elif state == 'pending' and not reason:
        detail = 'Waiting for independent review.'
        A.status(path, req, 'assistant', 'review-pending', 'independent', progress=progress,
                 expires=ticket['expires'], attempt=ticket['attempt'])
    else:
        code = reason or 'review-unavailable'
        rationale = ticket.get('review_reason', '') if code == 'assistant-asked' else ''
        detail = ('Independent reviewer asks you: ' + rationale if rationale else REASONS.get(code, REASONS['review-unavailable']))
        A.status(path, req, 'person', code, 'independent', review_reason=rationale,
                 progress=progress, attempt=ticket['attempt'])
    try:
        D.pending(path, req, ticket['identity'], ticket['context'])
    except (ValueError, OSError):
        discard(path, ticket)
    return {'action': 'wait', 'reason': detail}


def own_request(path, req):
    # A transient reviewer cannot delegate or automatically obtain approval for
    # its own tool requests. The parent review will fail visibly if it blocks.
    return A.waiting(path, req, 'review-worker-blocked', REASONS['review-worker-blocked'], 'independent')


def legacy_status(path, req, force=False):
    """Already-issued owner tickets retain the old protocol, never mint more."""
    old = A.read(A.store() / 'pending' / (path.stem + '.json'))
    if not old or old.get('key') != A.request_key(req):
        return None
    active = old.get('status') in ('processing', 'pending') and old.get('expires', 0) > time.time()
    if active or not force:
        return A.review_status(path, req) or A.waiting(path, req, 'review-unavailable', REASONS['review-unavailable'])
    return None


def policy_guard(req, ctx, ticket):
    opts, blocked = A.review_guard(req, ctx, reviewer='independent reviewer',request_path=ticket['request'])
    if not blocked and (ticket['policy'] != (opts.get('policy') or A.DEFAULT_POLICY)
                        or not ticket['explicit'] and opts.get('mode') != 'assistant'):
        blocked = ('policy-changed', REASONS['policy-changed'])
    return blocked


def refresh_policy(path, req, file, ticket):
    """Retire stale active authority before showing it or observing a worker."""
    if ticket['status'] not in ACTIVE:
        return
    if time.time() >= ticket['expires']:
        blocked = ('review-expired', REASONS['review-expired'])
    else:
        with A.locked():
            blocked = policy_guard(req, ticket['context'], ticket)
            D.pending(path, req, ticket['identity'], ticket['context'])
    if blocked:
        ticket.update(status='person', reason=blocked[0])
        A.write(file, ticket)


def request(path, req, ctx, force=False):
    path, identity = original(path, req, ctx)
    if 'permission_review' in ctx:
        return own_request(path, req)
    file = ticket_path(path.stem)
    with state_lock():
        D.pending(path, req, identity, ctx)
        old = A.read(file)
        exact = same(old, path, req, ctx, identity)
        if not exact:
            old_legacy = legacy_status(path, req, force)
            if old_legacy:
                return old_legacy
        if exact:
            refresh_policy(path, req, file, old)
            # Polling never launches a replacement for an existing exact
            # request, including unavailable or expired/ask outcomes.
            if not force or old.get('status') in ACTIVE and old.get('expires', 0) > time.time():
                return public(path, req, old)
        if old and re.fullmatch(r'[a-f0-9]{32}', str(old.get('attempt', ''))) and job_path(old['attempt']).exists():
            # Do not allocate a new worker until the preceding attempt has
            # been reconciled. Its durable cleanup job cannot be hidden by an
            # overwritten pointer, even if the request was replaced.
            if same(old, path, req, ctx, identity):
                return public(path, req, old)
            return A.waiting(path, req, 'review-unavailable', REASONS['review-unavailable'], 'independent')
        with A.locked():
            opts, blocked = A.review_guard(req, ctx, reviewer='independent reviewer',request_path=path)
            D.pending(path, req, identity, ctx)
        now = time.time()
        ticket = {'id': path.stem, 'attempt': secrets.token_hex(16), 'request': str(path),
                  'key': A.request_key(req), 'identity': identity, 'context': ctx,
                  'policy': opts.get('policy') or A.DEFAULT_POLICY, 'explicit': bool(force),
                  'created': now, 'expires': now + EXPIRY, 'status': 'processing', 'delivery': 'not-sent'}
        if blocked:
            ticket.update(status='person', reason=blocked[0])
        elif not force and opts.get('mode') != 'assistant':
            ticket.update(status='person', reason='policy-changed')
        elif any(isinstance(existing,dict) and existing.get('id')==path.stem and existing.get('request')==str(path)
                 for existing in (A.read(job_file) for job_file in jobs())):
            # A missing/replaced pointer cannot erase a durable in-flight
            # launch. Retain a human-fallback ticket for this exact request;
            # only an explicit retry after cleanup can allocate another job.
            ticket.update(status='person', reason='review-unavailable')
        elif len(jobs()) >= SLOTS:
            ticket.update(status='person', reason='review-capacity')
        else:
            try:
                # The queued intention itself crosses the same Advice lane;
                # any reboot hold or unresolved admission refuses the request.
                with admission.admitted('permission-review-request', 'advice', scope='permission-review:' + ticket['attempt'], launch=True):
                    job = {**ticket, 'phase': 'queued', 'admissionEpoch': admission.epoch()}
                    A.write(job_path(ticket['attempt']), job)
                    A.write(file, ticket)
                    return public(path, req, ticket)
            except admission.Refused:
                ticket.update(status='person', reason='review-unavailable')
        A.write(file, ticket)
        return public(path, req, ticket)


def status(path, req, ctx):
    """An existing independent review can supply status after a mode change."""
    path = D.local_request(path).resolve()
    file = ticket_path(path.stem)
    with state_lock():
        ticket = A.read(file)
        if not ticket or not same(ticket, path, req, ctx, D.stamp(path)):
            return None
        refresh_policy(path, req, file, ticket)
        return public(path, req, ticket)


def bound(job):
    """Recheck the exact request and pointer. Call only under state_lock."""
    try:
        path = D.local_request(A.app_home() / 'data/chat-asks/req' / (job['id'] + '.json')).resolve()
        file = ticket_path(path.stem)
        ticket, req = A.read(file), A.read(path)
        if (not ticket or ticket.get('attempt') != job['attempt'] or ticket.get('status') not in ACTIVE
                or not same(ticket, path, req, job['context'], job['identity'])
                or any(ticket.get(k) != job.get(k) for k in ('key','policy','expires','explicit','created','request'))):
            return None
        D.pending(path, req, ticket['identity'], ticket['context'])
        return path, req, file, ticket
    except (OSError, ValueError, TypeError, KeyError):
        return None


def update(job, state, **extra):
    with state_lock():
        active = bound(job)
        if not active:
            return False
        path, req, file, ticket = active
        if time.time() >= job['expires']:
            state, extra = 'person', {'reason': 'review-expired'}
        ticket.update(status=state, **extra)
        A.write(file, ticket)
        public(path, req, ticket)
        return state in ACTIVE


def settle_launch(job):
    # A unique positive worker observation can settle only that exact launch
    # attempt in the admission journal. Missing/ambiguous core is not proof.
    with contextlib.suppress(admission.Refused, OSError, ValueError):
        admission.observed('permission-review-launch:' + job['attempt'])


def finish_job(file, job):
    try:
        removed = W.cleanup_scratch(job)
    except Exception:
        removed = False
    if not removed:
        # Worker is gone but the private directory is nonempty or its identity
        # cannot be proved. Preserve a bounded exact receipt, not an active slot.
        scratch = job.get('scratchPath') or str(W.scratch(job['attempt']))
        A.write(folder() / 'retained-scratch' / file.name, {'attempt':job['attempt'], 'phase':'retained-scratch',
                'workspace':str(scratch), 'ownership_receipt':str(scratch)+'.owned', 'at':time.time()})
    file.unlink(missing_ok=True)


def cleanup(file, job):
    if job['phase'] == 'queued':
        finish_job(file, job)
        return
    meta = W.inspect(job)
    if meta == {}:
        if job['phase'] != 'launching' or time.time() >= job['expires']:
            finish_job(file, job)
    elif meta is not None:
        settle_launch(job)
        job.update(phase='stopping', address=meta['address'])
        A.write(file, job)
        W.stop(job, meta)


def commit(job, result):
    """The model cannot answer a hook; this is the sole decision boundary."""
    if (not isinstance(result, dict) or set(result) != {'decision','reason'}
            or result['decision'] not in ('allow','deny','ask')
            or not isinstance(result['reason'], str) or not 0 < len(result['reason']) <= 1000):
        raise ValueError('Invalid independent review decision.')
    with state_lock():
        active = bound(job)
        if not active:
            return
        path, req, file, ticket = active
        reason = A.public_review_reason(result['reason'], req, {}, limit=400)
        if not reason:
            raise ValueError('A meaningful rationale is required.')
        decision = result['decision']
        with A.locked():
            blocked = policy_guard(req, ticket['context'], ticket)
            if time.time() >= ticket['expires']:
                blocked = ('review-expired', REASONS['review-expired'])
            D.pending(path, req, ticket['identity'], ticket['context'])
            if blocked:
                ticket.update(status='person', reason=blocked[0])
                A.write(file, ticket)
                public(path, req, ticket)
                return
            if decision == 'ask':
                ticket.update(status='person', reason='assistant-asked', review_reason=reason)
                A.write(file, ticket)
                public(path, req, ticket)
            else:
                answer = path.parent.parent / 'ans' / path.name
                # Atomically claim one answer. A simultaneous human decision
                # wins unchanged if its exclusive claim happened first.
                A.answer_once(answer, A.response(decision, reason, 'independent-review')['response'])
                ticket.update(status='answered', decision=decision)
                # The hook may remove a closed ticket; never recreate it.
                if path.exists() and A.read(file) is not None:
                    A.write(file, ticket)
                end = answer.parent.parent / 'end' / path.stem
                end.parent.mkdir(parents=True, exist_ok=True)
                end.write_text(('Allowed' if decision == 'allow' else 'Denied') + ' by independent reviewer · ' + reason + '\n')
            # Audit in the same rule writer lock, after the winning claim. A
            # failed history write cannot replay or undo an accepted answer.
            A.audit_locked(req, ticket['context'], decision, reason, 'independent-review')


def advance(file, job):
    # Only this pass owns a launch claim. Never hold state/policy locks across
    # provider work, transcript reads or exact worker cleanup.
    starting = False
    with state_lock():
        active = bound(job)
        if active:
            path, req, ticket_file, ticket = active
            refresh_policy(path, req, ticket_file, ticket)
            if ticket['status'] not in ACTIVE:
                public(path, req, ticket)
                active = None
        if active and job['phase'] == 'queued':
            cutoff = admission.cutoff('advice')
            if cutoff is None or cutoff and job.get('admissionEpoch', 0) != admission.epoch():
                ticket.update(status='person', reason='review-unavailable')
                A.write(ticket_file, ticket)
                public(path, req, ticket)
                active = None
            else:
                job.update(phase='launching', scratchPath=str(W.scratch(job['attempt'])))
                A.write(file, job)  # durable claim and exact workspace before external start
                ticket.update(status='pending', reason=None, delivery='sending')
                A.write(ticket_file, ticket)
                public(path, req, ticket)
                starting = True
    if not active:
        cleanup(file, job)
        return
    if time.time() >= job['expires']:
        update(job, 'person', reason='review-expired')
        cleanup(file, job)
        return
    path, req, _, ticket = active
    if starting:
        try:
            D.pending(path, req, ticket['identity'], ticket['context'])
        except (OSError, ValueError):
            job['phase'] = 'queued'  # external start was never attempted
            A.write(file, job)
            cleanup(file, job)
            return
        try:
            address = W.start(job, ticket['context'], req)
            if not isinstance(address, str) or not re.fullmatch(r'[\w.-]+', address):
                raise ValueError('Unconfirmed review launch')
            job.update(phase='running', address=address)
            A.write(file, job)
        except W.Unavailable:
            job['phase'] = 'queued'  # known pre-launch refusal: no worker
            A.write(file, job)
            update(job, 'person', reason='review-unavailable', delivery='not-sent')
            cleanup(file, job)
            return
        except Exception:
            A.write(file, job)  # retain any exact private directory receipt
            # Unconfirmed launch: return the decision to the person and
            # retain only the exact cleanup attempt; never use a late reply.
            update(job, 'person', reason='review-unavailable', delivery='unknown')
            cleanup(file, job)
            return
        if not update(job, 'pending', reason=None, delivery='sent'):
            cleanup(file, job)
        return
    if job['phase'] == 'launching':
        # Scheduler restart between claim and receipt also hands back.
        update(job, 'person', reason='review-unavailable', delivery='unknown')
        cleanup(file, job)
        return
    if job['phase'] == 'running':
        meta = W.inspect(job)
    else:
        update(job, 'person', reason='review-unavailable')
        cleanup(file, job)
        return
    if meta is None:
        update(job, 'person', reason='review-observation-unavailable', delivery='sent')
        cleanup(file, job)
        return
    if not meta:
        update(job, 'person', reason='review-worker-ended', delivery='sent')
        cleanup(file, job)
        return
    try:
        result = W.observe(job, meta)
        if result is None:
            state = meta.get('status')
            state = state.get('state') if isinstance(state, dict) else state
            now = time.time()
            since = ticket.get('attachingAt') if state in ('idle','done') and meta.get('turn') == 1 else None
            if state in ('idle','done') and meta.get('turn') == 1:
                if not isinstance(since, (int,float)) or not 0 <= since <= now:
                    since = now
                if now - since >= ATTACH_GRACE:
                    update(job, 'person', reason='review-invalid-result', delivery='sent')
                    cleanup(file, job)
                    return
            update(job, 'pending', reason=None, delivery='sent', attachingAt=since)
            return
        commit(job, result)
    except W.ObservationFailure as error:
        code = 'review-' + str(error.reason)
        update(job, 'person', reason=code if code in REASONS else 'review-invalid-result', delivery='sent')
    except (ValueError, OSError, TypeError, KeyError):
        update(job, 'person', reason='review-invalid-result', delivery='sent')
    except Exception:
        update(job, 'person', reason='review-observation-unavailable', delivery='sent')
    cleanup(file, job)


def worker_pass():
    files = jobs()
    if not files:
        return
    with D.lock('.permission-review-pass') as acquired:
        if not acquired:
            return
        for file in files[:SLOTS]:
            job = A.read(file)
            if not isinstance(job, dict) or job.get('attempt') != file.stem or not re.fullmatch(r'[\w.-]+', str(job.get('id',''))):
                continue
            try:
                with admission.admitted('permission-review-pass', 'advice'):
                    advance(file, job)
            except Exception:
                # A failed cleanup or unavailable core for this attempt
                # must not prevent another independently admitted slot.
                continue


_thread = None
_ordinary_round = threading.Event()


@contextlib.contextmanager
def ordinary_round():
    _ordinary_round.set()
    try:
        yield
    finally:
        _ordinary_round.clear()


def schedule_worker_pass(continuous=False, wait=time.sleep):
    """A single fast observer outside the ordinary task scheduler's lock."""
    global _thread
    if _thread is not None and _thread.is_alive() or not continuous and not jobs():
        return
    def run():
        while True:
            try:
                if (not continuous or not _ordinary_round.is_set()) and jobs():
                    worker_pass()
            except Exception:
                pass  # never log private request/evidence into scheduler output
            if not continuous or wait(OBSERVATION_INTERVAL):
                return
    _thread = threading.Thread(target=run, name='permission-review-pass', daemon=True)
    _thread.start()
