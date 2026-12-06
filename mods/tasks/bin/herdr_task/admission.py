"""Owner-local managed admission, independently of resource/queue settings.

The journal lock is *never* held across a task/catalog/tick lock, subprocess,
or controller call. A durable claim spans the operation instead. The hold
linearizes at the journal write, so a prior admitted operation may complete
but is visible until its receipt is settled. No lease or timeout clears a
claim; controller death is not proof that a dispatch didn't occur.
"""
import contextlib
import contextvars
import errno
import fcntl
import functools
import json
import os
import re
import secrets
import subprocess
import tempfile
import time
from pathlib import Path

from . import base

VERSION = 1  # external owner protocol
CONTROL_JOURNAL_VERSION = 2  # old helpers must refuse, not expose/replay private control history
STARTUP_JOURNAL_VERSION = 3  # old helpers must not dispatch/settle a startup-invalidated claim
LANES = ('scheduler', 'native', 'first-send', 'advice', 'recovery', 'news', 'autopilot')
# Same-core rearm is explicit; verified new-core startup can retire disarms.
# Old pending delivery/recovery is never replayed.
REARMABLE = LANES
DENIED = 'This machine is preparing for reboot. Managed starts are held.'
DISARMED = 'Automatic managed work needs deliberate rearming after preparation.'
BUSY = 'Another managed operation is unresolved on this owner. Inspect admission status before retrying.'
SCHEDULER_PASSES = ('task-tick', 'scheduler-pass')
TASK_HANDOFF = ('task-add', 'task-start', 'task-merge', 'task-accept')
# Owner task calls have a 30 s outer window budget (linked actions also
# have a pending-job receipt). Allow a normal scheduler round to finish,
# not an unbounded wait on a slow provider or an unresolved journal.
HANDOFF_WAIT = 20
_current = contextvars.ContextVar('managed_admission', default=None)
_expected = contextvars.ContextVar('managed_expected_owner', default=None)


class Refused(base.Fail):
    pass


def busy_message(d):
    """Attribute an unresolved effect without exposing commands or account paths."""
    c = d.get('claim') or {}
    if c.get('kind') == 'role-restart' and re.fullmatch(r'[0-9a-f]{12}', str(c.get('operation', ''))):
        old = c.get('old')
        target = f' for {old}' if isinstance(old, str) and re.fullmatch(r't[0-9a-z]+', old) else ''
        return (f"Agent restart{target} needs recovery ({c['operation']}, {c.get('phase', 'unknown')}). "
                "Open Restart recovery in managed agent controls to inspect this attempt.")
    if c:
        return BUSY + f" Pending effect: {c.get('kind', 'unknown')} ({c.get('phase', 'unknown')})."
    return BUSY


def directory():
    # This is new state with no legacy predecessor. Use the stable state root
    # even before layout migration; a migration must never move an active lock.
    if os.environ.get('HERDR_TASK_STORE') and os.path.realpath(str(Path.home())) != os.path.realpath(base.real_home()):
        return Path(os.environ['HERDR_TASK_STORE']) / '.reboot-admission'
    return Path(base.layout.Where().reboot_admission())


def initial():
    return dict(version=VERSION, owner=None, hold=None, revision=0, epoch=0, claim=None,
                lanes={lane: 0 for lane in LANES}, last=None, recent=[])


def managed(k):
    labels = (k or {}).get("labels") or {}
    return bool(labels.get("herdr.task") or labels.get("herdr.feature") or labels.get("herdr.coordinator.space") or labels.get("herdr.role") in ("coordinator","feature","worker") or (k or {}).get("template") in ("assistant","coordinator"))


def identifier(value):
    return isinstance(value, str) and bool(re.fullmatch(r'[a-zA-Z0-9_.:-]{1,128}', value))


def valid(d):
    return (isinstance(d, dict) and type(d.get('version')) is int and d['version'] in (VERSION, CONTROL_JOURNAL_VERSION, STARTUP_JOURNAL_VERSION)
            and type(d.get('revision')) is int and d['revision'] >= 0
            and type(d.get('epoch')) is int and d['epoch'] >= 0
            and (d.get('owner') is None or identifier(d['owner']))
            and isinstance(d.get('recent'), list) and len(d['recent']) <= 32
            and ('last' in d and (d['last'] is None or isinstance(d['last'],dict) and identifier(d['last'].get('operation')) and type(d['last'].get('releasedAt')) is int))
            and 'hold' in d and 'claim' in d and 'owner' in d
            and isinstance(d.get('lanes'), dict) and set(d['lanes']) == set(LANES)
            and all(v is None or type(v) is int and v >= 0 for v in d['lanes'].values())
            and (d.get('hold') is None or isinstance(d['hold'], dict)
                 and identifier(d['hold'].get('operation')) and type(d['hold'].get('at')) is int
                 and type(d['hold'].get('cancelled')) is bool)
            and (d.get('claim') is None or isinstance(d['claim'], dict)
                 and identifier(d['claim'].get('token')) and identifier(d['claim'].get('kind'))
                 and d['claim'].get('lane') in (*LANES, None)
                 and d['claim'].get('phase') in ('admitted', 'dispatching', 'receipted', 'uncertain')
                 and type(d['claim'].get('at')) is int and type(d['claim'].get('epoch')) is int))


def valid_cleanup_receipt(d):
    last = d['last']
    if not last or 'cleanup' not in last:
        return True
    r = last['cleanup']
    return (isinstance(r, dict) and set(r) == {'operation', 'revision', 'held', 'lanes'}
            and r['operation'] == last['operation']
            and type(r['revision']) is int and 0 <= r['revision'] < d['revision']
            and type(r['held']) is bool and isinstance(r['lanes'], list)
            and r['lanes'] == [lane for lane in LANES if lane in r['lanes']]
            and bool(r['held'] or r['lanes']))


def valid_plans(d):
    # New fields are optional for accepted stage-2 journals. Do not treat a
    # malformed stage-3 record as an empty history or permit start/release.
    if (d['version'] == STARTUP_JOURNAL_VERSION) != ('startupRecoveries' in d):
        return False
    if 'rebootPlans' not in d:
        return d['version'] in (VERSION, STARTUP_JOURNAL_VERSION) and 'rebootPlan' not in d
    if d['version'] not in (CONTROL_JOURNAL_VERSION, STARTUP_JOURNAL_VERSION):
        return False
    from .reboot_control import valid_history
    return valid_history(d)


def read(root):
    try:
        with (root / 'journal.json').open() as f:
            d = json.load(f)
    except FileNotFoundError:
        return initial()
    except (OSError, ValueError) as e:
        raise Refused('The owner admission journal cannot be read safely.') from e
    from .reboot_startup import valid_receipts
    if not valid(d) or not valid_cleanup_receipt(d) or not valid_plans(d) or not valid_receipts(d):
        raise Refused('The owner admission journal is invalid or from an unsupported version.')
    return d


def settle(d, outcome):
    claim = d['claim']
    d['recent'] = (d.get('recent', []) + [{**claim, 'outcome': outcome, 'settledAt': base.now()}])[-32:]
    d['claim'] = None


def write(root, d):
    if 'startupRecoveries' in d:
        d['version'] = STARTUP_JOURNAL_VERSION
    elif 'rebootPlans' in d:
        d['version'] = CONTROL_JOURNAL_VERSION
    d['revision'] += 1
    fd, temp = tempfile.mkstemp(dir=root, prefix='.journal-')
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(d, f, separators=(',', ':'))
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, root / 'journal.json')
        parent = os.open(root, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def journal_directory():
    root = directory()
    missing = []
    p = root
    while not p.exists():
        missing.append(p)
        p = p.parent
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    for p in reversed(missing):
        fd = os.open(p.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    return root


@contextlib.contextmanager
def transaction(owner=None):
    try:
        if base.layout.Where().layout() > base.layout.LAYOUT:
            raise Refused("The owner data layout is newer than this admission helper.")
        root = journal_directory()
        with (root / 'lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            d = read(root)
            if d['owner'] is not None or owner is not None:
                from .features import owner_id, CatalogError
                try:
                    here = owner_id()
                except CatalogError as e:
                    raise Refused('The owner core identity is unavailable.') from e
                if (owner is not None and owner != here) or (d['owner'] is not None and d['owner'] != here):
                    raise Refused('The owner core identity changed. No admission was granted.')
                d['owner'] = here
            yield root, d
    except OSError as e:
        raise Refused('The owner admission journal is unavailable.') from e


EXACT_RESUME = 'This agent was part of a reboot stop. Use its deliberate saved-session resume; no fresh fallback.'


def retained_stop(t):
    return t['state'] == 'verified-stopped' or t['dispatch'] in ('attempted', 'receipted', 'uncertain')


def prepared_terminal(k, d=None):
    """Never revive the original stopped/uncertain terminal, even after
    rearm. A proof is target-specific, not a general ban on other work."""
    from . import role_restarts
    if role_restarts.blocked_terminal(k):
        return True
    if d is None:
        with transaction() as (_, journal):
            return prepared_terminal(k,journal)
    return any(retained_stop(t) and (t['info']['address'] == k.get('address') and
               k.get('created_ms') in (None,t['info']['observation']['createdMs']) or
               isinstance(t['resume'],dict) and t['resume']['state'] != 'verified' and
               (k.get('labels') or {}).get('herdr.reboot.resume') == t['identity'])
               for p in d.get('rebootPlans',{}).values() for t in p['targets'].values())


def prepared_worker(key, prev):
    from . import role_restarts
    if role_restarts.blocked_worker(key, prev):
        return True
    if not prev:
        return False
    with transaction() as (_, d):
        return any(retained_stop(t) and t['info'].get('task') == key and
                   (t['proof']['claim']['agent']['address'] == prev.get('address') and
                   t['proof']['claim']['agent']['at'] == prev.get('at') or
                   isinstance(t['resume'],dict) and t['resume']['state'] != 'verified' and prev.get('rebootResume') == t['identity'])
                   for p in d.get('rebootPlans',{}).values() for t in p['targets'].values())


def pinned_task(key, task):
    """A stop is not permission to merge, complete, tidy or archive a task.
    Keep its automatic maintenance parked until its exact successor is
    verified or the person subsequently accepts/completes the task. A prior
    accepted external merge is not revoked; its local cleanup waits.
    """
    agents = task.get('agents') or []
    if not agents:
        return False
    decided = max(task.get('accepted_at') or 0, task.get('done_at') or 0)
    with transaction() as (_,d):
        for p in d.get('rebootPlans',{}).values():
            for t in p['targets'].values():
                if (t['info'].get('task') != key or not retained_stop(t) or
                        isinstance(t['resume'],dict) and t['resume']['state']=='verified'):
                    continue
                at = max(p['at'],t.get('dispatchedAt') or 0,(t.get('stopped') or {}).get('at') or 0)
                old = t['proof']['claim']['agent']
                if decided <= at and any(a.get('address')==old['address'] and a.get('at')==old['at'] for a in agents):
                    return True
    return False


def prepared_role(argv, d):
    from . import role_restarts
    if role_restarts.blocked_role_argv(argv):
        return True
    # Existing role launch adapters are not a fresh-session fallback for a
    # deliberately stopped Assistant/Feature. New unrelated roles still use
    # ordinary admission after release.
    pending = [t for p in d.get('rebootPlans',{}).values() for t in p['targets'].values()
               if retained_stop(t) and t['info']['role'] in ('assistant','feature') and
               not (isinstance(t['resume'],dict) and t['resume']['state']=='verified')]
    if not pending:
        return False
    prefix = argv[:argv.index('--')] if '--' in argv else argv
    labels = {}
    for i, a in enumerate(prefix[:-1]):
        if a == '--label' and '=' in prefix[i+1]:
            key,value = prefix[i+1].split('=',1)
            if key in labels and labels[key] != value:
                return True  # ambiguous role scope
            labels[key] = value
    spaces = {labels[k] for k in ('herdr.space','herdr.coordinator.space') if labels.get(k)}
    if len(spaces) != 1:
        return True
    space = next(iter(spaces))
    role = labels.get('herdr.role')
    return any(t['info']['space']==space and (role=='coordinator' and t['info']['role']=='assistant' or
                role=='feature' and t['info']['role']=='feature' and t['info']['feature']==labels.get('herdr.feature'))
               for t in pending)


def status(owner=None):
    # Absence is a valid unopened journal, not a stale or unreadable one.
    with transaction(owner) as (_, d):
        return report(d)


def cleanup_candidate(d):
    """Only disarms made by the exact reboot barrier, never settings."""
    hold = d['hold']
    lanes = [lane for lane in LANES if d['lanes'][lane] is None]
    operation = (hold or d['last'] or {}).get('operation')
    blocked = None
    if hold or lanes:
        if not operation:
            blocked = 'The reboot disarms have no exact release receipt.'
        elif d['claim']:
            c = d['claim']
            blocked = f"Outstanding {c['kind']} claim ({c['phase']}). Inspect its exact outcome."
        else:
            # Do not reinterpret any uncertain stop/resume as settled. The
            # manual inspection/recovery dialog remains available.
            for p in d.get('rebootPlans', {}).values():
                if p['operation'] != operation:
                    continue
                for t in p['targets'].values():
                    resume = t['resume']
                    if (t['dispatch'] in ('attempted', 'receipted', 'uncertain') and t['state'] != 'verified-stopped'
                            or isinstance(resume, dict) and resume['state'] in ('dispatching', 'unknown')):
                        blocked = 'Unverified stop or resume receipt. Inspect the exact target in managed agent controls.'
                        break
                if blocked:
                    break
    elif d['claim'] and d['claim'].get('startupInvalidated'):
        blocked = 'An outstanding claim predates this core. Inspect its exact outcome.'
    return dict(operation=operation if hold or lanes else None, held=bool(hold),
                cancelled=bool(hold and hold['cancelled']), lanes=lanes, blocked=blocked)


def pending_restarts(owner):
    from . import role_restarts
    try:
        return role_restarts.pending(owner)
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        raise Refused('Restart recovery receipts are unavailable. Inspect them before preparing for reboot.') from exc


def report(d):
    pending = pending_restarts(d['owner'])
    return {**{k: v for k, v in d.items() if k not in ('version','rebootPlans','startupRecoveries')}, 'version': VERSION, 'state': ('draining' if d['claim'] or pending else 'held') if d['hold'] else 'released',
            'admissionDrained': d['claim'] is None and not pending, 'pendingRestarts': pending,
            'automaticPending': [k for k,v in d['lanes'].items() if v is None],
            'startupRecovery': (d.get('startupRecoveries', {}).get((d['last'] or {}).get('operation'))),
            'cleanup': cleanup_candidate(d),
            'ready': False}  # inventory and verified exits are a different stage


def apply_control(d, action, operation, lane=None, revision=None, fact=None):
    """Existing exact admission transitions, inside the caller's journal lock."""
    from .reboot_startup import stamp_fields
    hold = d['hold']
    if action == 'hold':
        if hold:
            if hold['operation'] != operation:
                raise Refused('A different preparation operation already holds this owner.')
            return False
        if type(revision) is not int or revision != d['revision']:
            raise Refused('The owner admission state changed. Refresh before preparing.')
        # Do not reuse an ended operation ID (late controller retry).
        if (operation in d.get('startupRecoveries', {}) or d['last'] and d['last']['operation'] == operation or
                any(p['operation'] == operation for p in d.get('rebootPlans', {}).values())):
            raise Refused('This preparation operation already ended.')
        d['epoch'] += 1
        at = base.now()
        d['hold'] = dict(operation=operation, at=at, cancelled=False, **stamp_fields(fact, at))
        d['lanes'] = dict.fromkeys(LANES)
    elif action in ('cancel', 'release'):
        if action == 'release' and not hold and d['last'] and d['last']['operation'] == operation:
            return False
        if not hold or hold['operation'] != operation:
            raise Refused('The exact preparation operation no longer holds this owner.')
        if action == 'cancel':
            if hold['cancelled']:
                return False
            hold['cancelled'] = True
        else:
            if d['claim']:
                raise Refused(BUSY)
            at = base.now()
            released = stamp_fields(fact, at)
            d['last'] = dict(operation=operation, releasedAt=at, preparedAt=hold['at'],
                             releaseGeneration=released['generation'], releaseBootAt=released.get('bootAt'))
            for key in ('generation', 'bootAt'):
                if key in hold:
                    d['last'][key] = hold[key]
            d['hold'] = None
    elif action == 'rearm':
        if hold or d['claim'] or not d['last'] or d['last']['operation'] != operation:
            raise Refused('Release the exact preparation operation and settle its claims first.')
        if lane not in REARMABLE:
            raise Refused('This lane requires deliberate individual recovery, not bulk rearming.')
        if d['lanes'][lane] is not None:
            return False
        d['lanes'][lane] = base.now()
    else:
        raise Refused('Unknown preparation operation.')
    return True


def control(action, operation, owner=None, lane=None, revision=None):
    if not identifier(operation):
        raise Refused('Supply an exact preparation operation ID.')
    # Capture generation outside the short journal transaction. If absent,
    # a newly created hold cannot be auto-cleared on timestamp alone.
    from .reboot_startup import stamp
    fact = stamp(owner) if action in ('hold', 'release') else None
    with transaction(owner) as (root, d):
        if apply_control(d, action, operation, lane, revision, fact):
            write(root, d)
        return report(d)


def cleanup(owner, payload):
    """One explicit cancel/release/rearm transaction. No managed effects.
    A known refusal is receipted separately from a lost/uncertain write.
    """
    operation, revision, lanes, held = (payload.get(k) for k in ('operation', 'revision', 'lanes', 'held'))
    def refuse(reason):
        return dict(owner=owner, cleanupRefused=reason)
    if (not identifier(operation) or type(revision) is not int or type(held) is not bool
            or not isinstance(lanes, list) or lanes != [lane for lane in LANES if lane in lanes]
            or not (held or lanes)):
        return refuse('Supply the exact observed hold, revision and reboot-disarmed lanes.')
    from .reboot_startup import stamp
    fact = stamp(owner) if held else None
    with contextlib.ExitStack() as stack:
        try:
            stack.enter_context(executing())
        except Refused:
            return refuse(BUSY)
        with transaction(owner) as (root, d):
            candidate = cleanup_candidate(d)
            if (revision != d['revision'] or operation != candidate['operation']
                    or held != candidate['held'] or lanes != candidate['lanes']):
                return refuse('The exact owner hold or automatic lanes changed. Refresh and confirm again.')
            if candidate['blocked']:
                return refuse(candidate['blocked'])
            if held:
                apply_control(d, 'cancel', operation)
                apply_control(d, 'release', operation, fact=fact)
            for lane in lanes:
                apply_control(d, 'rearm', operation, lane=lane)
            # Keep the owner receipt beside the exact release. No new plan,
            # no changes to task settings, receipts or saved sessions.
            d['last']['cleanup'] = dict(operation=operation, revision=revision, held=held, lanes=lanes)
            write(root, d)
            return report(d)


def expected_scope(owner, epoch):
    expected = _expected.get()
    if expected:
        if owner is not None and owner != expected[0] or epoch is not None and epoch != expected[1]:
            raise Refused('The pending managed request belongs to a different owner or preparation epoch.')
        owner, epoch = expected
    return owner, epoch


def check_intent(d, lane=None, born=None, epoch=None, pending=False):
    if d['hold']:
        raise Refused(DENIED)
    if epoch is not None and (type(epoch) is not int or epoch != d['epoch']):
        raise Refused('This pending managed intent predates preparation. Retry it deliberately.')
    if pending and d['epoch']:
        raise Refused('The disconnected owner intent needs deliberate retry after preparation.')
    if born is not None and d['last'] and born < d['last']['releasedAt']:
        raise Refused('This pending managed intent predates release. Retry it deliberately.')
    if lane is not None:
        cutoff = d['lanes'][lane]
        if cutoff is None or born is not None and born < cutoff:
            raise Refused(DISARMED)


def acquire(kind, lane=None, owner=None, born=None, epoch=None, pending=False):
    owner, epoch = expected_scope(owner, epoch)
    if not identifier(kind) or lane not in (*LANES, None):
        raise Refused('Invalid managed admission request.')
    with transaction(owner) as (root, d):
        check_intent(d, lane, born, epoch, pending)
        if d['claim']:
            raise Refused(busy_message(d))
        token = secrets.token_hex(24)
        d['claim'] = dict(token=token, kind=kind, lane=lane, at=base.now(), epoch=d['epoch'], phase='admitted')
        write(root, d)
        return token, d['owner'], dict(d['lanes']), d['epoch']


def transition(token, phase, owner=None, once=False, receipt=None):
    with transaction(owner) as (root, d):
        claim = d['claim']
        if not claim or claim['token'] != token or claim.get('startupInvalidated') or claim['kind'] in ('reboot-stop', 'reboot-resume'):
            raise Refused('The managed admission claim no longer matches.')
        if phase == 'dispatching':
            if claim['phase'] not in (('admitted',) if once else ('admitted', 'receipted')):
                raise Refused('This managed dispatch was already attempted.')
            claim['phase'] = phase
            claim.pop('receipt', None)
        elif phase == 'receipted':
            if claim['phase'] != 'dispatching':
                raise Refused('No matching dispatched operation.')
            claim['phase'] = phase
            if receipt is not None: claim['receipt'] = receipt
        elif phase == 'uncertain':
            claim['phase'] = phase
        elif phase == 'settled':
            if claim['phase'] in ('uncertain', 'dispatching'):
                raise Refused('An uncertain dispatch needs owner reconciliation, not a retry.')
            settle(d, 'settled')
        else:
            raise Refused('Invalid managed claim transition.')
        write(root, d)


@contextlib.contextmanager
def owner_lock(name, wait=0):
    root = journal_directory()
    with (root / name).open('a') as lock:
        until = time.monotonic()+wait
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as e:
                # Only an actual flock conflict is evidence of contention.
                # I/O or unsupported-lock errors are not a waitable pass.
                if e.errno not in (errno.EAGAIN, errno.EWOULDBLOCK, errno.EACCES):
                    raise
                if time.monotonic() >= until:
                    raise Refused(BUSY) from e
                time.sleep(0.025)
        yield


def executing(wait=0):
    """An owner-local operation cannot be abandoned while its process lives."""
    return owner_lock('execution.lock', wait)


def scheduler_settled(d, token):
    return any(isinstance(r, dict) and r.get('token') == token and
               r.get('outcome') == 'settled' for r in d['recent'])


def task_execution(stack, owner, epoch):
    """Wait before admission, never around a task callback or dispatch.

    The handoff gate excludes new scheduler passes until we either acquire
    or give up. The existing pass still owns execution and settles itself.
    Pin its exact claim and require its own normal settlement, not just a
    free execution lock (a crashed process also releases its OS lock).
    """
    until = time.monotonic() + HANDOFF_WAIT
    token = None
    while True:
        try:
            stack.enter_context(executing())
            break
        except Refused:
            with transaction(owner) as (_, d):
                check_intent(d, epoch=epoch)
                c = d['claim']
                if c:
                    if (c['kind'] not in SCHEDULER_PASSES or c['lane'] != 'scheduler'
                            or c['phase'] != 'admitted' or c['epoch'] != epoch
                            or token is not None and c['token'] != token):
                        raise Refused(BUSY)
                    token = c['token']
                elif token is not None and not scheduler_settled(d, token):
                    raise Refused(BUSY)
            if c is None and token is None:
                # The pass may have settled between the lock refusal and
                # journal read. Try the lock once, without polling an
                # unidentified operation or assuming any claim is cleared.
                stack.enter_context(executing())
                break
            if time.monotonic() >= until:
                raise Refused('The scheduler is still busy on this owner. No task operation was started.')
            time.sleep(0.1)
    if token is not None:
        with transaction(owner) as (_, d):
            check_intent(d, epoch=epoch)
            if d['claim'] or not scheduler_settled(d, token):
                raise Refused(BUSY)


@contextlib.contextmanager
def enter_admission(kind, lane, owner, born, wait):
    with contextlib.ExitStack() as stack:
        if kind in TASK_HANDOFF and lane is None:
            # Capture the intent before waiting, including for owner-local
            # CLI calls: a hold/release in the gap must invalidate it.
            owner, epoch = expected_scope(owner, None)
            with transaction(owner) as (_, d):
                check_intent(d, epoch=epoch)
                owner, epoch = d['owner'], d['epoch']
            # A scheduler uses this gate only for its short admission step.
            # Another manual waiter need not queue behind this one.
            with owner_lock('task-handoff.lock', wait=0.25):
                task_execution(stack, owner, epoch)
                grant = acquire(kind, lane, owner, born, epoch=epoch)
        elif kind in SCHEDULER_PASSES and lane == 'scheduler':
            with owner_lock('task-handoff.lock'):
                stack.enter_context(executing(wait))
                grant = acquire(kind, lane, owner, born)
        else:
            stack.enter_context(executing(wait))
            grant = acquire(kind, lane, owner, born)
        # No gate held over work. All durable claim/settlement semantics
        # remain the same; hold can enter while either side is waiting.
        yield grant


@contextlib.contextmanager
def admitted(kind, lane=None, owner=None, born=None, wait=0):
    active = _current.get()
    if active:
        if lane is not None and (active['lanes'][lane] is None or born is not None and born < active['lanes'][lane]):
            raise Refused(DISARMED)
        if active['uncertain'] or active['dispatching']:
            raise Refused(BUSY)
        yield active
        return
    if lane is not None and _expected.get() is None:
        from .reboot_startup import reconcile
        reconcile(owner)
    with enter_admission(kind, lane, owner, born, wait) as grant:
        token, owner, lanes, admitted_epoch = grant
        claim = dict(token=token, owner=owner, lanes=lanes, epoch=admitted_epoch, uncertain=False, dispatching=False, invoked=False)
        reset = _current.set(claim)
        try:
            yield claim
        except BaseException:
            # Even a receipt without its enclosing durable task record may
            # be uncertain. A crash leaves the claim without running finally.
            if claim['invoked']:
                uncertain()
            raise
        finally:
            if claim['dispatching']:
                uncertain()
            _current.reset(reset)
            if not claim['uncertain']:
                transition(token, 'settled', owner)


def dispatching():
    """Record the final invocation before the call; nested passes share the claim."""
    claim = _current.get()
    if claim is None:
        raise Refused('Managed dispatch has no owner admission.')
    if claim['uncertain'] or claim['dispatching']:
        raise Refused(BUSY)
    transition(claim['token'], 'dispatching', claim['owner'])
    claim['dispatching'] = claim['invoked'] = True


def uncertain():
    claim = _current.get()
    if claim and not claim['uncertain']:
        claim['uncertain'] = True
        transition(claim['token'], 'uncertain', claim['owner'])


def received(address=None):
    # Keep the durable claim until the enclosing command/pass saves records.
    # Multiple successful launches in one admitted scheduler pass are allowed.
    claim = _current.get()
    if claim and claim['dispatching']:
        transition(claim['token'], 'receipted', claim['owner'], receipt={'address':address} if address else None)
        claim['dispatching'] = False


def observed(kind):
    # Only the accepted Feature reconciliation supplies its exact durable
    # request/receipt. Never infer completion from a timer or missing core.
    try:
        with executing(), transaction() as (root, d):
            if d['claim'] and d['claim']['kind'] == kind and d['claim']['phase'] in ('uncertain','dispatching'):
                settle(d, 'owner-observed')
                write(root, d)
    except Refused:
        pass  # the original owner operation is still executing


def active():
    return _current.get() is not None


def epoch():
    # The claim was already granted; the hold may have started since then.
    # Use its admitted epoch, not the later preparation epoch.
    active = _current.get()
    return active["epoch"] if active else None


def cutoff(lane):
    active = _current.get()
    return active['lanes'][lane] if active else 0


@contextlib.contextmanager
def expect(owner, epoch):
    if not identifier(owner) or type(epoch) is not int or epoch < 0:
        raise Refused('Invalid managed owner admission epoch.')
    reset = _expected.set((owner, epoch))
    try:
        yield
    finally:
        _expected.reset(reset)


def guard(kind, lane=None, skip=False, wait=0):
    """Early admission before any mutation; a nested final edge reuses it."""
    def decorate(fn):
        @functools.wraps(fn)
        def wrapped(*args, **kwargs):
            try:
                with admitted(kind, lane, wait=wait):
                    return fn(*args, **kwargs)
            except Refused:
                if not skip:
                    raise
                return None
        return wrapped
    return decorate


def owner_call(payload, owner):
    """Versioned bounded helper. No install, migration, remote target or stop."""
    if not isinstance(payload, dict) or type(payload.get('version')) is not int or payload['version'] != VERSION:
        raise Refused('Unsupported owner admission protocol.')
    if payload.get('owner') is not None and payload['owner'] != owner:
        raise Refused('The owner differs from the expected admission owner.')
    action = payload.get('op')
    fields = {'status': (), 'startup': (), 'hold': ('operation', 'revision'), 'cancel': ('operation',),
              'release': ('operation',), 'rearm': ('operation', 'lane'),
              'cleanup': ('operation', 'revision', 'held', 'lanes'),
              'claim': ('kind', 'lane', 'born', 'epoch', 'pending', 'terminal', 'created'), 'finish': ('token', 'outcome'),
              'dispatch': ('token', 'argv'), 'first-effect': ('token', 'phase'), 'restart': ('old', 'argv', 'chat', 'resume', 'automatic'), 'check-restart': ('token',), 'resolve': ('token', 'revision', 'inspected')}
    if action not in fields or set(payload) - {'version', 'owner', 'op', *fields[action]}:
        raise Refused('Invalid owner admission request.')
    if action == 'status':
        return status(owner)
    if action == 'startup':
        from .reboot_startup import reconcile
        return reconcile(owner)
    if action == 'cleanup':
        return cleanup(owner, payload)
    if action in ('hold', 'cancel', 'release', 'rearm'):
        return control(action, payload.get('operation'), owner, payload.get('lane'), payload.get('revision'))
    if action == 'claim':
        if payload.get('kind') in ('reboot-stop','reboot-resume'):
            raise Refused('Use the exact owner preparation control for this claim.')
        if payload.get('kind') == 'lost-session':
            with transaction(owner) as (_, d):
                check = bool(d.get('rebootPlans'))
                if check and (not re.fullmatch(r't[0-9a-z]+',str(payload.get('terminal',''))) or
                    type(payload.get('created')) is not int or prepared_terminal({'address':payload.get('terminal'),'created_ms':payload.get('created')},d)):
                    raise Refused(EXACT_RESUME)
            if check:
                # The restored snapshot is not authority to make an old
                # stopped shell eligible by supplying a different timestamp.
                from . import reboot as B
                try:
                    with B.OwnerCore(B.default_socket()) as core:
                        hello = core.call('hello', {'generation':B.GENERATION,'framed':False})
                        k = B.get(core,payload['terminal'])
                        if hello['core']['id'] != owner or k.get('created_ms') != payload['created'] or prepared_terminal(k):
                            raise Refused(EXACT_RESUME)
                except (B.Unknown,OSError,ValueError,KeyError,TypeError) as e:
                    raise Refused(EXACT_RESUME) from e
        born = payload.get('born')
        if born is not None and (type(born) is not int or born < 0):
            raise Refused('Invalid admission intent time.')
        if type(payload.get('pending',False)) is not bool:
            raise Refused('Invalid pending intent flag.')
        token, here, _, _ = acquire(payload.get('kind'), payload.get('lane'), owner, born, payload.get('epoch'),payload.get('pending',False))
        return dict(token=token, owner=here)
    if action == 'restart':
        return restart_role(payload, owner)
    token = payload.get('token')
    if not identifier(token):
        raise Refused('Invalid managed admission claim.')
    if action == 'resolve':
        # Explicit human reconciliation only. No elapsed-time recovery. A
        # still-executing owner operation cannot be resolved by a controller.
        with executing(), transaction(owner) as (root, d):
            # A startup release preserves claims as a separate blocker.
            # Explicit inspection may still settle the exact old claim,
            # never a claim from a later preparation or a live execution.
            recovery = d.get('startupRecoveries', {}).get((d['last'] or {}).get('operation'))
            old_claim = recovery and d['claim'] and d['claim'].get('startupInvalidated') == recovery['operation']
            if not (d['hold'] or old_claim) or not d['claim'] or d['claim']['token'] != token or payload.get('revision') != d['revision'] or payload.get('inspected') is not True:
                raise Refused('Inspect the exact unresolved operation and current revision before resolving it.')
            if d['claim']['kind'] in ('reboot-stop','reboot-resume'):
                raise Refused('Reconcile the exact preparation target through owner control.')
            if d['claim']['phase'] == 'dispatching' and d['claim']['lane'] in ('first-send','recovery') and d['claim']['kind'] in ('role-first','web-first','lost-session'):
                raise Refused('This in-flight delivery has no verified completion. Do not release or replay it.')
            settle(d, 'inspected')
            write(root, d)
            return report(d)
    if action == 'check-restart':
        with transaction(owner) as (_, d):
            c = d['claim']
            if not c or c['token'] != token or c.get('startupInvalidated') or c['kind'] != 'role-restart' or c['phase'] != 'dispatching':
                raise Refused('No matching managed restart admission.')
        return {'owner': owner, 'authorized': True}
    if action == 'first-effect':
        phase = payload.get('phase')
        with transaction(owner) as (root, d):
            c = d['claim']
            if not c or c['token'] != token or c.get('startupInvalidated') or c['lane'] not in ('first-send', 'recovery') or phase not in ('dispatching', 'receipted') or c['phase'] != ('admitted' if phase == 'dispatching' else 'dispatching'):
                raise Refused('No matching first-message admission.')
            c['phase'] = phase
            write(root, d)
        return {'owner': owner}
    if action == 'finish':
        outcome = payload.get('outcome')
        if outcome not in ('settled', 'uncertain'):
            raise Refused('Invalid managed admission outcome.')
        transition(token, outcome, owner)
        return {'owner': owner, 'settled': outcome == 'settled'}
    argv = payload.get('argv')
    # Existing native/web launch adapter, not a generic owner command proxy.
    if (not isinstance(argv, list) or not all(isinstance(a, str) and '\0' not in a for a in argv)
            or argv[:1] != ['run'] or not {'--bg', '--json', '--no-parent'} <= set(argv)
            or any(a in ('--on', '--parent') or a.startswith('--on=') for a in argv)
            or not any(a in ('herdr.role=coordinator', 'herdr.role=feature') and i > 0 and argv[i-1] == '--label'
                       for i,a in enumerate(argv))):
        raise Refused('Only the existing owner-local managed role launch is supported.')
    with executing():
        with transaction(owner) as (root,d):
            c=d['claim']
            if c and c['token']==token and c.get('startupInvalidated'):
                raise Refused('This managed claim predates the verified new owner core. Inspect its outcome; never replay it.')
            if c and c['token']==token and c['phase']=='admitted' and prepared_role(argv,d):
                settle(d,'not-dispatched')
                write(root,d)
                raise Refused(EXACT_RESUME)
        transition(token, 'dispatching', owner, once=True)
        try:
            r = base.run(['hc', *argv])
            out = json.loads(r.stdout)
            if r.returncode or not isinstance(out, dict) or not re.fullmatch(r't[0-9a-z]+', str(out.get('address', ''))):
                raise ValueError()
        except (OSError, ValueError, base.Fail):
            transition(token, 'uncertain', owner)
            raise Refused('The owner launch receipt is uncertain. Inspect it before retrying.')
        first = out.get('first_message')
        first_sent = first.get('sent') if isinstance(first,dict) and type(first.get('sent')) is bool else None
        transition(token, 'receipted', owner, receipt={'address':out['address'], 'firstSent':first_sent})
        return {'owner': owner, 'result': {'code': r.returncode, 'stdout': r.stdout, 'stderr': r.stderr}}



def restart_role(payload, owner):
    old, argv = payload.get('old'), payload.get('argv')
    chat, resume, auto = payload.get('chat', ''), payload.get('resume', False), payload.get('automatic', False)
    if (not isinstance(old,str) or not re.fullmatch(r't[0-9a-z]+',old) or not isinstance(argv,str)
            or not isinstance(chat,str) or type(resume) is not bool or type(auto) is not bool):
        raise Refused('Invalid owner role restart request.')
    if argv and (not isinstance(json.loads(argv),list) or not all(isinstance(a,str) for a in json.loads(argv))):
        raise Refused('Invalid restart arguments.')
    from . import role_restarts as RR
    if RR.supports(payload):
        # Old restart.sh clients still expect one address. Their wait observes
        # the detached owner attempt; it never owns its process or repeats it.
        from . import reboot as B, reboot_control as C, features as F
        with C.StopCore(B.default_socket()) as core:
            result = RR.owner_call(core, owner, F.app_home(), {**payload, 'op': 'start'})
            operation = result['operation']
            for _ in range(20):
                if result.get('address') and result.get('finished'):
                    return {'owner': owner, 'address': result['address']}
                if result.get('finished') or result.get('canRecover'):
                    break
                time.sleep(.25)
                result = RR.owner_call(core, owner, F.app_home(), {
                    'version': 1, 'op': 'status', 'owner': owner, 'operation': operation})
        raise Refused(f"{result.get('message', 'Restart pending')} Inspect restart {operation} in Restart recovery before retrying.")
    script = next((p for p in (Path(base.APP_HOME)/'mods/coordinator/restart.sh',
                   Path(base.WHERE.roots['data'])/'mods/coordinator/restart.sh',
                   Path(__file__).resolve().parents[3]/'coordinator/restart.sh') if p.is_file()),None)
    if not script:
        raise Refused('The owner has no compatible installed restart helper.')
    old_meta = base.hc_json('get',old) or {'address':old}
    if prepared_terminal(old_meta):
        raise Refused(EXACT_RESUME)
    born = (old_meta.get('created_ms') or 0) if auto else None
    with admitted('role-restart', 'recovery' if auto else None, owner, born) as claim:
        env = {**os.environ, 'HERDR_RESTART_ADMISSION':claim['token'], 'HERDR_RESTART_OWNER':owner,
               'HERDR_RESTART_CHAT':chat, 'HERDR_RESTART_RESUME':'1' if resume else ''}
        dispatching()
        r = subprocess.run(['bash', str(script), old, argv], env=env, capture_output=True, text=True)
        next_addr = r.stdout.strip().splitlines()[-1] if r.stdout.strip() else ''
        if r.returncode or not re.fullmatch(r't[0-9a-z]+',next_addr):
            uncertain()
            raise Refused('The restart did not return a confirmed receipt; inspect the owner before retrying.')
        received(next_addr)
        return {'owner':owner,'address':next_addr}


def cli(argv):
    from .features import owner_id, CatalogError
    try:
        if len(argv) != 1 or len(argv[0].encode()) > 1024 * 1024:
            raise Refused('Supply one bounded owner admission JSON argument.')
        if base.not_real() or base.WHERE.layout() > base.layout.LAYOUT:
            raise Refused('Only the supported default owner environment is allowed.')
        p = json.loads(argv[0])
        if not isinstance(p, dict):
            raise Refused('Invalid owner admission request.')
        owner = owner_id()
        if p.get('owner') is not None and p['owner'] != owner:
            raise Refused('This is not the expected owner core.')
        result = owner_call(p, owner)
        print(json.dumps({'version': VERSION, **result}))
        return 0
    except (Refused, CatalogError, ValueError, TypeError, OSError) as e:
        print(json.dumps({'version': VERSION, 'error': str(e)}))
        return 1
