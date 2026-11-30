"""Trusted request broker for independent Advice. No decision or policy writer.

The remote model only sees advice_provider.evidence(), never a ticket or
capability. The only accepted result is four bounded text fields. Nothing
from the model is used as an argument to a command or policy operation.
"""
import contextlib
import fcntl
import os
import re
import secrets
import signal
import stat
import time
from pathlib import Path

from . import approvals as A, advice_provider as P

SLOTS = 2
ACTIVE = ('processing', 'pending')
POLL = .25
# UI helpers have a 20s limit. The provider's 14s wall-clock limit leaves time
# for initial request/context lookup and publishing. Expiry also covers a killed helper.
EXPIRY = 19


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


@contextlib.contextmanager
def slot():
    with contextlib.ExitStack() as stack:
        for i in range(SLOTS):
            if stack.enter_context(lock(f'.independent-slot-{i}')):
                yield True
                return
        yield False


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
    return (ticket and ticket.get('source') == 'independent' and ticket.get('identity') == identity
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
    value = {'version': 1, 'request_hash': A.status_key(req), 'source': 'independent',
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


class Stopped(Exception):
    pass


def current(path, file, ticket):
    if (path.is_symlink() or stamp(path) != ticket['identity'] or
            (path.parent.parent/'ans'/path.name).exists() or (path.parent.parent/'end'/path.stem).exists()):
        raise ValueError('Request closed or changed.')
    latest = A.read(file)
    if not latest or latest.get('attempt') != ticket['attempt'] or latest.get('status') not in ACTIVE:
        raise Stopped()
    if time.time() >= ticket['expires']:
        raise TimeoutError()


def bounded_call(key, evidence, check):
    """The helper is a fresh CLI process, on its main thread (Unix/macOS).
    A socket timeout alone doesn't bound DNS or a slow-drip response. A periodic
    wall-clock alarm interrupts blocking I/O and checks cancel/closed state.
    No background worker, signal to an agent, or provider-side retry.
    """
    deadline = time.monotonic() + P.LIMIT
    def poll(_signum, _frame):
        try:
            if time.monotonic() >= deadline:
                raise TimeoutError()
            check()
            signal.setitimer(signal.ITIMER_REAL, min(POLL, max(.001, deadline-time.monotonic())))
        except Exception:
            signal.setitimer(signal.ITIMER_REAL, 0)
            raise
    old = signal.signal(signal.SIGALRM, poll)
    try:
        check()
        signal.setitimer(signal.ITIMER_REAL, min(POLL, P.LIMIT))
        result = P.complete(key, evidence)
        poll(None, None)
        return result
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, old)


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


def request(path, expected_hash, terminal=None):
    path, req, ctx, identity = original(path, expected_hash, terminal)
    file = ticket_path(path.stem)
    with slot() as available:
        with state_lock():
            pending(path, req, identity, ctx)
            old = A.read(file)
            if same(old, identity, ctx, req) and (old.get('status') == 'ready' or
                    old.get('status') in ACTIVE and old.get('expires', 0) > time.time()):
                return public(path, req, old)
            ticket = {'source': 'independent', 'attempt': secrets.token_hex(16),
                      'key': A.request_key(req), 'identity': identity, 'context': ctx,
                      'expires': time.time()+EXPIRY, 'status': 'processing'}
            key = P.credential(A.app_home()/'secrets/advice-openai.key')
            if not key:
                ticket.update(status='unavailable', reason='not-configured')
            elif not available:
                ticket.update(status='busy', reason='capacity')
            else:
                ticket['status'] = 'pending'
            A.write(file, ticket)
            published = public(path, req, ticket)
        if published['state'] != 'pending':
            return published
        def check():
            current(path, file, ticket)
        try:
            result = bounded_call(key, P.evidence(req), check)
            # Treat the result as inert, untrusted text; only fixed fields reach
            # the sidecar. The API response cannot select a request or action.
            if set(result) != set(P.FIELDS):
                raise ValueError('Invalid advice')
            fields = {k: A.public_review_reason(result[k], req, {}, limit=400 if k == 'explanation' else 600) for k in P.FIELDS}
            if not all(fields.values()):
                raise ValueError('Invalid advice')
            detail = ' '.join(f'{label}: {fields[k]}' for k, label in (
                ('risks', 'Risks'), ('uncertainties', 'Unknowns'), ('recommendation', 'Recommendation')))
            return finish(path, req, file, ticket, 'ready', summary=fields['explanation'], detail=detail)
        except TimeoutError:
            return finish(path, req, file, ticket, 'expired')
        except Stopped:
            return finish(path, req, file, ticket, 'cancelled')
        except Exception:
            # Do not expose any exception details, provider errors or credentials.
            return finish(path, req, file, ticket, 'failed')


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
