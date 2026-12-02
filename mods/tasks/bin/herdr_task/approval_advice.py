"""Trusted request broker for independent Advice. No decision or policy writer.

The regular Advice worker receives redacted evidence, never an approval
ticket or capability. The only accepted result is four bounded text fields. Nothing
from the model is used as an argument to a command or policy operation.
"""
import contextlib
import fcntl
import os
import re
import secrets
import stat
import threading
import time
from pathlib import Path

from . import admission

from . import approvals as A, advice_worker as W

SLOTS = 2
ACTIVE = ('processing', 'pending')
# A normal interactive worker may need time to start and finish its first turn.
# The scheduler watches it independently of the UI helper's delivery bound.
EXPIRY = 180


def ticket_path(ident):
    if not re.fullmatch(r'[\w.-]+', ident):
        raise ValueError('Invalid advice request ID.')
    return A.store() / 'advice' / (ident + '.json')


def stamp(path):
    s = Path(path).stat()
    return [s.st_dev, s.st_ino, s.st_mtime_ns, s.st_size]


def local_request(path):
    path = Path(path)
    if (path.parent.resolve() != (A.app_home()/'data/chat-asks/req').resolve() or
            path.suffix != '.json' or path.is_symlink() or not re.fullmatch(r'[\w.-]+', path.stem)):
        raise ValueError('Advice needs the original local permission request.')
    return path


def pending(path, req, identity=None, context=None):
    path = local_request(path)
    if (not isinstance(req, dict) or A.read(path) != req or
            (path.parent.parent/'ans'/path.name).exists() or (path.parent.parent/'end'/path.stem).exists()):
        raise ValueError('This request changed, closed or was answered.')
    if identity is not None and stamp(path) != identity:
        raise ValueError('This request was replaced.')
    if context is not None and A.read(path.with_suffix('.context')) != context:
        raise ValueError('The original request context changed.')


@contextlib.contextmanager
def lock(name, wait=0):
    """Advice-only locks. Never contend with the approval/rules writer lock."""
    folder = A.store()/'advice'
    folder.mkdir(parents=True, exist_ok=True)
    fd = os.open(folder/name, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, 'a') as file:
        if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
            raise ValueError('Advice lock unavailable.')
        until = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
                break
            except BlockingIOError:
                if time.monotonic() >= until:
                    acquired = False
                    break
                time.sleep(.01)
        try:
            yield acquired
        finally:
            if acquired:
                fcntl.flock(file, fcntl.LOCK_UN)


@contextlib.contextmanager
def state_lock():
    with lock('.independent-state', wait=.5) as acquired:
        if not acquired:
            raise ValueError('Advice is busy. Try again.')
        yield


def original(path, expected_hash, terminal):
    path = local_request(path)
    req = A.read(path)
    pending(path, req)
    identity = stamp(path)
    if not A.is_permission(req) or not expected_hash or A.status_key(req) != expected_hash:
        raise ValueError('Use the unchanged execution permission request.')
    owner = path.stem.split('.')[0]
    if terminal and terminal != owner:
        raise ValueError('This is not the original requesting terminal.')
    req, ctx = A.request_context(path, owner)
    if ctx.get('terminal') != owner or A.status_key(req) != expected_hash:
        raise ValueError('This request context changed.')
    pending(path, req, identity, ctx)
    return path, req, ctx, identity


def same(ticket, identity, ctx, req):
    return (ticket and ticket.get('source') in ('worker', 'independent') and ticket.get('identity') == identity
            and ticket.get('context') == ctx and ticket.get('key') == A.request_key(req))


def discard(path, ticket):
    # Under the advice lock: remove only this attempt, not another request's
    # metadata. The hook may have independently removed either file.
    for file in (path.with_suffix('.advice'), ticket_path(path.stem)):
        if (A.read(file) or {}).get('attempt') == ticket['attempt']:
            file.unlink(missing_ok=True)


def public(path, req, ticket):
    try:
        pending(path, req, ticket['identity'], ticket['context'])
    except (ValueError, OSError):
        discard(path, ticket)
        return {'state': 'closed'}
    value = {'version': 1, 'request_hash': A.status_key(req), 'source': ticket['source'],
             'request_id': path.stem, 'attempt': ticket['attempt'], 'state': ticket['status'], 'expires': ticket['expires']}
    for k in ('summary', 'detail', 'reason'):
        if k in ticket:
            value[k] = ticket[k]
    A.write(path.with_suffix('.advice'), value)
    try:
        pending(path, req, ticket['identity'], ticket['context'])
    except (ValueError, OSError):
        discard(path, ticket)
        return {'state': 'closed'}
    return {'state': ticket['status']}


def finish(path, req, file, ticket, state, **extra):
    with state_lock():
        latest = A.read(file)
        if not latest or latest.get('attempt') != ticket['attempt']:
            return {'state': 'closed'}
        if latest.get('status') not in ACTIVE:
            return {'state': latest['status']}
        try:
            pending(path, req, ticket['identity'], ticket['context'])
        except (OSError, ValueError):
            discard(path, ticket)
            return {'state': 'closed'}
        if time.time() >= ticket['expires']:
            state, extra = 'expired', {}
        latest.update(status=state, **extra)
        A.write(file, latest)
        return public(path, req, latest)


def jobs_dir():
    return A.store() / 'advice' / 'jobs'


def job_path(attempt):
    if not re.fullmatch(r'[a-f0-9]{32}', attempt):
        raise ValueError('Invalid advice attempt.')
    return jobs_dir() / (attempt + '.json')


def jobs():
    # There are never more than SLOTS admitted jobs. Keep the durable cleanup
    # record even if the permission hook has already removed its ticket.
    return [p for p in jobs_dir().glob('*.json') if re.fullmatch(r'[a-f0-9]{32}', p.stem)]


def request(path, expected_hash, terminal=None):
    path, req, ctx, identity = original(path, expected_hash, terminal)
    file = ticket_path(path.stem)
    with state_lock():
        pending(path, req, identity, ctx)
        old = A.read(file)
        try:
            gate = admission.status()
            deferred = bool(gate["hold"]) or gate["lanes"]["advice"] is None
        except admission.Refused:
            gate, deferred = None, True
        if same(old, identity, ctx, req) and (old.get('status') == 'ready' or
                old.get('status') in ACTIVE and old.get('expires', 0) > time.time()):
            queued = A.read(job_path(old['attempt']))
            if not queued or queued.get('phase') != 'queued':
                return public(path, req, old)
            if deferred:
                return public(path, req, {**old, 'status':'busy', 'reason':'reboot-preparation'})
            if not gate["epoch"] or queued.get("admissionEpoch",0) == gate["epoch"]:
                return public(path, req, old)
            # The person explicitly retried an old never-dispatched job.
            # Retire only that queued attempt, not a running or unknown one.
            job_path(old['attempt']).unlink(missing_ok=True)
            old['status'] = 'cancelled'
            A.write(file, old)
        ticket = {'source': 'worker', 'attempt': secrets.token_hex(16),
                  'key': A.request_key(req), 'identity': identity, 'context': ctx,
                  'expires': time.time()+EXPIRY, 'status': 'processing'}
        if deferred:
            ticket.update(status="busy", reason="reboot-preparation")
        elif len(jobs()) >= SLOTS:
            ticket.update(status='busy', reason='capacity')
        else:
            try:
                # The queued launch intent itself is admitted, before any job
                # allocation. A hold winning this race leaves no new job.
                with admission.admitted("advice-request", "advice"):
                    A.write(job_path(ticket['attempt']), {'id': path.stem, 'attempt': ticket['attempt'],
                              'phase': 'queued', 'created': int(time.time()*1000), 'admissionEpoch': admission.epoch(), 'expires': ticket['expires']})
                    A.write(file, ticket)
                    return public(path, req, ticket)
            except admission.Refused:
                ticket.update(status='busy', reason='reboot-preparation')
        A.write(file, ticket)
        return public(path, req, ticket)


def bound(job):
    try:
        path = local_request(A.app_home()/'data/chat-asks/req'/(job['id']+'.json'))
    except ValueError:
        return None
    file = ticket_path(job['id'])
    ticket = A.read(file)
    req = A.read(path)
    if not ticket or ticket.get('attempt') != job['attempt'] or ticket.get('source') != 'worker' or ticket.get('status') not in ACTIVE:
        return None
    try:
        pending(path, req, ticket['identity'], ticket['context'])
        if A.request_key(req) != ticket['key']:
            raise ValueError('Request changed')
    except (ValueError, OSError):
        discard(path, ticket)
        return None
    return path, req, file, ticket


def cleanup(file, job):
    # A queued job never started a worker. A launched or uncertain job is
    # retained until core confirms the exact worker is gone. No name-only kill.
    if job['phase'] == 'queued':
        file.unlink(missing_ok=True)
        return
    meta = W.inspect(job)
    if meta == {}:
        # A timed-out launch might still be arriving at core. Keep checking
        # the durable attempt label for its entire original lifetime, without
        # replaying it. Known pre-launch errors use the queued cleanup path.
        if job['phase'] != 'launching' or time.time() >= job['expires']:
            file.unlink(missing_ok=True)
    elif meta is not None:
        job.update(phase='stopping', address=meta['address'])
        A.write(file, job)
        W.stop(job, meta)


def advance(file, job):
    # This is called only by the scheduler, under its Advice pass lock. Do not
    # hold the state lock across launch, log reads, or worker cleanup; a person
    # can cancel or decide while any of those are underway.
    with state_lock():
        active = bound(job)
        if active and job['phase'] == 'queued' and time.time() < job['expires']:
            if admission.cutoff('advice') and job.get('admissionEpoch',0) != admission.epoch():
                return  # Old request stays deferred; never launch it after rearm.
            job['phase'] = 'launching'
            A.write(file, job)
            starting = True
        else:
            starting = False
    if not active:
        cleanup(file, job)
        return
    path, req, ticket_file, ticket = active
    if time.time() >= job['expires']:
        finish(path, req, ticket_file, ticket, 'expired')
        cleanup(file, job)
        return
    if starting:
        try:
            job['address'] = W.start(job, ticket['context'], req)
        except W.Unavailable:
            job['phase'] = 'queued'
            A.write(file, job)
            finish(path, req, ticket_file, ticket, 'unavailable')
            cleanup(file, job)
            return
        except Exception:
            # An ambiguous launch receipt is never replayed. The durable
            # attempt label lets a later pass reap an orphan if one appeared.
            finish(path, req, ticket_file, ticket, 'unavailable')
            cleanup(file, job)
            return
        job['phase'] = 'running'
        A.write(file, job)
        state = finish(path, req, ticket_file, ticket, 'pending')['state']
        if state != 'pending':
            cleanup(file, job)
        return
    if job['phase'] != 'running':
        # Scheduler restart after claiming launch but before receipt. No second
        # worker is started; reconcile the uncertainty and clean up that label.
        finish(path, req, ticket_file, ticket, 'failed')
        cleanup(file, job)
        return
    meta = W.inspect(job)
    if meta is None:
        return  # core unavailable; expiry and cleanup still apply
    try:
        if not meta:
            raise ValueError('Worker no longer running')
        result = W.observe(job, meta)
        if result is None:
            return
        if set(result) != set(W.FIELDS) or any(not isinstance(result[k], str) for k in W.FIELDS):
            raise ValueError('Invalid advice')
        fields = {k: A.public_review_reason(result[k], req, {}, limit=400 if k == 'explanation' else 600) for k in W.FIELDS}
        if not all(fields.values()):
            raise ValueError('Invalid advice')
        detail = ' '.join(f'{label}: {fields[k]}' for k, label in (
            ('risks', 'Risks'), ('uncertainties', 'Unknowns'), ('recommendation', 'Recommendation')))
        finish(path, req, ticket_file, ticket, 'ready', summary=fields['explanation'], detail=detail)
    except Exception:
        finish(path, req, ticket_file, ticket, 'failed')
    cleanup(file, job)


@admission.guard('advice-pass', 'advice', skip=True)
def worker_pass():
    files = jobs()
    if not files:
        return
    with lock('.worker-pass') as acquired:
        if not acquired:
            return
        for file in files[:SLOTS]:
            job = A.read(file)
            if not isinstance(job, dict) or job.get('attempt') != file.stem or not re.fullmatch(r'[\w.-]+', str(job.get('id', ''))):
                continue
            try:
                advance(file, job)
            except (OSError, ValueError, KeyError, TypeError):
                # Missing/changed requests or a busy state lock are retried on
                # the next pass. Do not disclose request or provider details.
                continue


_pass_thread = None


def schedule_worker_pass():
    """One bounded Advice pass at a time, outside the normal scheduler's
    critical path. A slow core receipt must not delay other tasks' news or
    merge checks. Durable jobs survive a scheduler re-exec.
    """
    global _pass_thread
    if not jobs() or _pass_thread is not None and _pass_thread.is_alive():
        return
    def run():
        try:
            worker_pass()
        except Exception:
            # No provider, request or account details in scheduler output.
            pass
    _pass_thread = threading.Thread(target=run, name='advice-worker-pass', daemon=True)
    _pass_thread.start()


def cancel(path, expected_hash, attempt, terminal=None):
    path, req, ctx, identity = original(path, expected_hash, terminal)
    file = ticket_path(path.stem)
    with state_lock():
        pending(path, req, identity, ctx)
        ticket = A.read(file)
        if not attempt or not same(ticket, identity, ctx, req) or ticket.get('attempt') != attempt:
            raise ValueError('This advice attempt changed. Refresh the card.')
        if ticket['status'] in ACTIVE:
            ticket['status'] = 'expired' if time.time() >= ticket['expires'] else 'cancelled'
            A.write(file, ticket)
        return public(path, req, ticket)
