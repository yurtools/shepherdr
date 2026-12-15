"""Ordinary worker-owned interactive review receipts (not Advice or legacy task reviewers).

One durable claim per task; only the recorded worker may dispatch or collect.
Missing/failed transport is not evidence of no allocation. Never replay a
possibly dispatched launch or stop. No scheduler/Assistant waits or sweep of
reviewer-labelled terminals.
"""
import copy
import hashlib
import json
import os
import re
import secrets
import shlex
import subprocess

from . import base, features, feature_tasks as FT, planning, settings, admission, task_scratch
from .agents import agent_running, status_word
from .output import say
from .space_instructions import role_instructions
from .store import open_store

LABEL = 'herdr.review.attempt'
FIELD = 'review_attempts'
TIMEOUT = 8
LOCK_TIMEOUT = 2
SCREEN_LIMIT = 65536
PROMPT_LIMIT = 96 * 1024
INLINE_DOCUMENT_LIMIT = 8 * 1024
UNKNOWN = 'unknown; inspect the exact attempt, do not launch or stop another helper'


def positive(n):
    return type(n) is int and n > 0


def bare(address):
    return isinstance(address, str) and bool(re.fullmatch(r'[\w.-]+', address))


def require(ok, message):
    if not ok:
        raise base.Fail(message)


def hc(*args, timeout=TIMEOUT, json_output=True):
    """Return (state, result); only an exec failure proves no invocation."""
    args = list(args)
    if json_output:
        # hc run's program argv follows --; never add a core option to it.
        args.insert(args.index('--') if '--' in args else len(args), '--json')
    call = ['hc', *args]
    base.guard(call)
    try:
        proc = subprocess.Popen(call, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors='replace')
    except OSError:
        return 'not-invoked', None
    try:
        out, _ = proc.communicate(timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        # Only the local hc client, never an inferred reviewer PID. Killing
        # the client is NOT evidence that the core didn't receive its call.
        try:
            proc.kill()
            proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            pass
        return 'unknown', None
    finally:
        proc.stdout.close()
        proc.stderr.close()
    if proc.returncode:
        # A nonzero/denied/busy reply can also be a lost reply after dispatch.
        return 'unknown', None
    try:
        return 'ok', json.loads(out) if json_output else out
    except ValueError:
        return 'unknown', None


def info(*args):
    state, data = hc(*args)
    return data if state == 'ok' and isinstance(data, dict) else {}


def core():
    try:
        k = info('server', 'status')
        owner = features.owner_id()
        require(k.get('core', {}).get('id') == owner and positive(k.get('pid')),
                'Cannot verify the owner core for ordinary review.')
        return dict(owner=owner, pid=k['pid'], version=k.get('version'))
    except (features.CatalogError, AttributeError, TypeError):
        raise base.Fail('Cannot verify the owner core for ordinary review.')


def terminal(address):
    k = info('get', address)
    return k if k.get('address') == address else {}


def instance(k):
    if bare(k.get('address')) and positive(k.get('created_ms')) and positive(k.get('pid')):
        return dict(address=k['address'], created=k['created_ms'], pid=k['pid'])
    return None


def caller():
    address = os.environ.get('HC_TERMINAL_ID')
    require(bare(address), 'Ordinary review requires the calling owner-local task worker.')
    owner = core()
    k = terminal(address)
    require(instance(k) and k.get('state') == 'live' and positive((k.get('foreground') or {}).get('pid'))
            and agent_running(k), 'Cannot verify the live calling worker.')
    require(core() == owner, 'The calling core changed.')
    return owner, k


def worker(s, t, observed):
    """Exact current task record, caller terminal, owner core and Feature scope.
    Do not require its Assistant to be live or even check its conversation."""
    owner, k = observed
    labels = k.get('labels') or {}
    a = (t.get('agents') or [{}])[-1]
    key = s.key(t)
    folder = t.get('worktree') if t.get('mode') == 'worktree' else s.loc['folder']
    scope = t.get(FT.BINDING)
    roles = ('worker', 'planner') if t.get('kind') == 'plan' else ('worker',)
    if t.get('kind') == 'plan' and not t.get('agents'):
        require(planning.author(s, t) == 'assistant', 'Only the authoring Assistant may review this plan.')
        require(not t.get('archived') and (not scope or scope.get('owner') == owner['owner']),
                'The plan does not belong to the calling owner.')
        return dict(task=key, owner=owner, worker=instance(k), worker_at=k['created_ms'],
                    worker_foreground=k['foreground']['pid'], started=t.get('created'), folder=folder,
                    space=t.get('space'), feature=t.get('feature'), feature_owner=scope)
    require(t.get('state') in ('running', 'ready') and not t.get('archived')
            and os.environ.get('HERDR_BROWSER_TASK') == key
            and k.get('address') == a.get('address') and labels.get('herdr.task') == key
            and labels.get('herdr.role') in roles and labels.get('herdr.task.space') == t.get('space')
            and labels.get('herdr.agent') == a.get('agent') and labels.get('herdr.owner', '') == (a.get('parent') or '')
            and (k.get('parent') or None) == (a.get('parent') or None)
            and positive(t.get('started')) and positive(a.get('at')) and k['created_ms'] <= a['at']
            and folder and k.get('cwd') == folder and FT.task_worker(k, t, key)
            and (not scope or scope.get('owner') == owner['owner']),
            'The caller is not the exact recorded worker for this task on its owner machine.')
    return dict(task=key, owner=owner, worker=instance(k), worker_at=a['at'],
                worker_foreground=k['foreground']['pid'],
                started=t.get('started'), folder=folder, space=t.get('space'),
                feature=t.get('feature'), feature_owner=scope)


def claims(t):
    return t.get(FIELD) or []


def pending(t):
    return next((r for r in claims(t) if not r.get('closed')), None)


def claim(s, t, observed, attempt=None):
    binding = worker(s, t, observed)
    rows = claims(t)
    require(sum(not r.get('closed') for r in rows) <= 1, 'Multiple open review claims; no action can be verified.')
    exact = [r for r in rows if r['attempt'] == attempt] if attempt else []
    require(len(exact) <= 1, 'Ambiguous review attempt ID.')
    r = (exact[0] if exact else None) if attempt else pending(t)
    if not r and not attempt:
        r = rows[-1] if rows else None
    require(r and r['binding'] == binding, 'No matching ordinary review attempt for this worker.')
    return r


def save(s):
    s.dirty = True
    s.save(durable=True)


def result(args, r, state, message, report=False):
    data = dict(attempt=r['attempt'], round=r['round'], head=r['head'], state=state,
                helper_name=r['name'], address=r.get('address'),
                recorded=bool(r.get('recorded')), closed=bool(r.get('closed')), message=message)
    if report and r.get('collection'):
        data['report'] = r['collection']['report']
        message += '\n\n' + data['report']
    say(args, data, f"Review {r['attempt']} (round {r['round']}, helper {r['name']}): {message}")


def labels(r):
    b = r['binding']
    return {LABEL: r['attempt'], 'herdr.task': b['task'], 'herdr.role': 'reviewer',
            'herdr.agent': r['agent']}


def listing(*args):
    d = info('ls', *args)
    rows = d.get('terminals')
    return rows if isinstance(rows, list) and all(isinstance(x, dict) for x in rows) else None


def matches(r, k):
    b = r['binding']
    lb = k.get('labels') or {}
    return (bare(k.get('address')) and positive(k.get('created_ms')) and k['created_ms'] >= r['at']
            and k.get('name') == r['name'] and k.get('parent') == b['worker']['address']
            and k.get('cwd') == b['folder'] and k.get('die_with_parent') is True and k.get('keep') is not True
            and all(lb.get(key) == value for key, value in labels(r).items())
            and (not r.get('address') or r['address'] == k['address'])
            and (not r.get('helper') or (r['helper']['address'] == k['address']
                 and r['helper']['created'] == k['created_ms']
                 and (k.get('pid') == r['helper']['pid'] or
                      k.get('state') == 'finished' and k.get('pid') is None))))


def observe(r):
    """A successful unique label search is not sufficient to release an
    uncertain dispatch: a late launch or removed history can look empty."""
    if core() != r['binding']['owner']:
        return {}
    rows = listing('--all', '--label', f"{LABEL}={r['attempt']}")
    if rows is None or len(rows) != 1 or not bare(rows[0].get('address')):
        return {}
    k = terminal(rows[0]['address'])
    if not matches(r, k) or core() != r['binding']['owner']:
        return {}
    # Listing and get must describe the same instance.
    if rows[0].get('created_ms') != k.get('created_ms'):
        return {}
    if k.get('state') == 'live' and instance(k):
        return k
    if (k.get('state') == 'finished' and k.get('reason') in ('exited', 'killed')
            and (type(k.get('exit_code')) is int or positive(k.get('signal')))
            and not k.get('foreground')):
        return k
    return {}


def completion(r, k):
    """Current foreground and a post-launch completed turn, not startup idle
    or a retained status from a shell. Recheck after collection and before stop."""
    fg = k.get('foreground') or {}
    kind = {'codex': 'codex', 'claude': 'claude', 'claude-code': 'claude'}.get(fg.get('name'))
    app = (k.get('status') or {}).get('app') if isinstance(k.get('status'), dict) else None
    if (k.get('state') == 'live' and kind == r['agent'] and positive(fg.get('pid'))
            and (not app or {'codex': 'codex', 'claude': 'claude', 'claude-code': 'claude'}.get(app) == kind)
            and (not r.get('helper_foreground') or r['helper_foreground'] == fg['pid'])
            and status_word(k) in ('idle', 'done') and positive(k.get('turn'))
            and positive(k.get('status_ms')) and k['status_ms'] >= k['created_ms']):
        return dict(turn=k['turn'], status_at=k['status_ms'], foreground=fg['pid'])


def bind_helper(r, k):
    if k:
        r['address'] = k['address']
        if k['state'] == 'live':
            r['helper'] = instance(k)
            fg = k.get('foreground') or {}
            if (not r.get('helper_foreground') and positive(fg.get('pid'))
                    and {'codex': 'codex', 'claude': 'claude', 'claude-code': 'claude'}.get(fg.get('name')) == r['agent']):
                r['helper_foreground'] = fg['pid']
        if k['state'] == 'finished':
            r['closed'] = k['reason']
            r['closed_at'] = base.now()
            r['termination'] = dict(address=k['address'], created=k['created_ms'],
                                    reason=k['reason'], exit_code=k.get('exit_code'), signal=k.get('signal'))


def snapshot(args, observed, attempt=None):
    with open_store(args, lock_timeout=LOCK_TIMEOUT) as s:
        return copy.deepcopy(claim(s, s.find(args.id), observed, attempt))


def current(s, args, observed, r):
    t = s.find(args.id)
    fresh = claim(s, t, observed, r['attempt'])
    require(fresh == r, 'The attempt changed while it was observed. Check it again; nothing was repeated.')
    return t, fresh


def document_context(title, digest, body):
    identity = f"{title} (SHA-256 {digest})"
    if len(body.encode()) <= INLINE_DOCUMENT_LIMIT:
        return f"{identity}:\n{body}"
    return f"{identity}. Read the exact document at {json.dumps(os.fspath(planning.doc_path(digest)))}."


def reviewer_prompt(s, task, head, subject, focus):
    from .templates import instructions
    role = role_instructions(instructions("reviewer"), "reviewer", task.get("space"), s)
    assignment = (task.get("prompt") or task.get("title") or "").encode()[:8192].decode(errors="ignore")
    if subject:
        revision = subject["revision"]
        scope = (
            f"Review mode: plan. Review planning task {s.ref(task)}, revision {revision}. Read only. "
            "Assess requirement coverage, assumptions, dependencies, scope and verification. "
            "Use the plan and its agreed scope as evidence. The role's instructions about Git diffs, "
            "implementation checks and merging apply to implementation reviews."
        )
        target = document_context(f"Plan revision {revision}", head, subject["body"])
        spec = task["planning"].get("spec")
        if spec:
            target += "\n\n" + document_context(
                f"Approved spec {spec['ref']}, revision {spec['revision']}",
                spec["digest"], planning.read_body(spec["digest"]),
            )
        else:
            target += "\n\nUse the assignment as the agreed scope for this plan."
    else:
        scope = f"Review mode: implementation. Review task {s.ref(task)}. Read only."
        target = f"Review the task at commit {head}." if head else "Review the task's changes in the supplied folder."
    text = "\n\n".join((role, scope, target, f"Assignment:\n{assignment}", f"Review focus:\n{focus}"))
    require(len(text.encode()) <= PROMPT_LIMIT,
            "The assembled review prompt is too long. Shorten the focus or the Reviewer instructions.")
    return text


def cmd_start(args):
    from .commands import back_to_work, rounds_used, review_head
    observed = caller()
    prompt = str(args.prompt or '').strip()
    require(prompt and not prompt.startswith('-') and len(prompt.encode()) <= SCREEN_LIMIT, 'Give the reviewer a bounded plain prompt.')
    # Claim and fsync before the first external launch, without holding the
    # store across any core call. Other requests see the claim even on a crash.
    with open_store(args, lock_timeout=LOCK_TIMEOUT) as s:
        t = s.find(args.id)
        binding = worker(s, t, observed)
        is_plan = t.get('kind') == 'plan'
        subject = None
        if is_plan:
            require(len(prompt.encode()) <= 8192, 'Keep the plan review focus within 8192 bytes.')
            planning.check_source(s, t)
            subject = planning.review_subject(t)
        on, rounds = planning.review_limits(t) if is_plan else settings.review_limits(s, t)
        used = len(planning.reviews_for(t['planning'])) if is_plan else rounds_used(t)
        require(on and used < rounds and args.round == used + 1,
                'Review is off, all rounds are used, or this is not the next round.')
        head = subject['digest'] if subject else review_head(s, t)
        require(os.path.isdir(binding['folder']) and
                (s.loc['kind'] != 'repo' or bool(re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}', head or ''))),
                'The exact review folder or commit is unavailable.')
        if old := pending(t):
            require(old['binding'] == binding and old['round'] == args.round and old['head'] == head,
                    'An unresolved ordinary review already exists. No new launch.')
            result(args, old, 'pending', 'Existing claim; use review-check, not another launch.')
            return
        previous = [r for r in claims(t) if r['round'] == args.round and not r.get('recorded')]
        require((not previous and not args.retry) or (previous and args.retry == previous[-1]['attempt']
                and previous[-1].get('closed')), 'A stopped unrecorded attempt needs its exact --retry ID.')
        agents = t.get('agents') or []
        rv = agents[-1].get('brief_reviewer') if agents else None
        if is_plan and not rv:
            rv = t.get('planning_reviewer')
            if rv is None:
                rv = next((row['value'] for row in settings.task_settings(s, t, live=True)
                           if row['label'] == 'Reviewer'), None)
                t['planning_reviewer'] = rv
        rv = rv or {}
        argv = shlex.split(rv.get('command') or '')
        agent = rv.get('agent')
        require(agent in ('claude', 'codex') and argv and settings.agent_key(argv) == agent,
                'No ordinary reviewer command was recorded in this worker’s brief.')
        settings.validate_account(argv)
        scratch = task_scratch.existing(t)
        review_prompt = reviewer_prompt(s, t, head, subject, prompt)
        # Refuse a known reboot pause before changing review/task records.
        # The final dispatch still registers atomically against a later pause.
        with admission.transaction(observed[0]['owner']) as (_, journal):
            admission.check_intent(journal)
            admission_epoch = journal['epoch']
        attempt = secrets.token_hex(14)
        r = dict(attempt=attempt, name=base.terminal_name('rev-' + attempt), at=base.now(), binding=binding,
                 round=args.round, head=head, agent=agent, launch='dispatching',
                 reviewer_command_sha256=hashlib.sha256(rv['command'].encode()).hexdigest())
        if subject:
            r['revision'] = subject['revision']
        # A new review after Ready is deliberate further work, not an idle
        # turn that tick's settle_back may return to Ready while we reconcile.
        if not is_plan:
            back_to_work(s, t, "its worker started another ordinary review", said="Reviewing again")
        t.setdefault(FIELD, []).append(r)
        save(s)
    with admission.expect(observed[0]['owner'], admission_epoch), admission.admitted('review-launch:' + r['attempt']):
        # Do not touch another review that predates this protocol. If an inventory
        # is unavailable before invocation, release only this known uninvoked claim.
        state, data = 'not-invoked', None
        why = 'The caller or owner changed before launch.'
        try:
            rows = listing('--label', f"herdr.task={binding['task']}")
            other = rows is None
            if other:
                why = 'The owner inventory is unavailable.'
            for row in rows or []:
                if not bare(row.get('address')) or row.get('parent') != binding['worker']['address']:
                    continue
                k = terminal(row['address'])
                if not k or (k.get('labels') or {}).get('herdr.role') in (None, 'reviewer'):
                    other = True
                    why = 'An existing reviewer or unverified child belongs to this worker.'
            latest = caller()
            if not other and latest[0] == observed[0] and instance(latest[1]) == binding['worker']:
                # A task switch/transfer while preparing the command must not
                # begin a review on the old worker's behalf.
                require(snapshot(args, latest, r['attempt']) == r, 'Review claim changed before launch.')
                opts = [x for key, value in labels(r).items() for x in ('--label', f'{key}={value}')]
                # Same interactive read-only CLI, no keep/outlive-parent, no shell,
                # never choose an account or options from the supplied prompt.
                command = task_scratch.command(argv, task_scratch.review_dir(scratch))
                admission.dispatching(scope='task:' + binding['task'])
                state, data = hc('run', '--bg', '--name', r['name'], '--parent', binding['worker']['address'],
                                 '--cwd', binding['folder'], *opts, '--', *command,
                                 review_prompt)
                if state == 'ok' and isinstance(data, dict) and bare(data.get('address')):
                    admission.received(data['address'])
                elif state == 'not-invoked':
                    admission.received()  # definitive local failure before allocation
                else:
                    admission.uncertain()
                why = 'The core command could not be started.'
        except base.Fail as error:
            if isinstance(error, admission.Refused):
                why = str(error)
            # Failure of preflight, before hc run. If an invocation was attempted
            # its receipt remains dispatching/unknown rather than being released.
            pass
        pinned = copy.deepcopy(r)
        if state == 'ok' and isinstance(data, dict) and bare(data.get('address')):
            pinned.update(launch='received', address=data['address'])
        elif state == 'not-invoked':
            pinned.update(launch=state, closed=state, closed_at=base.now())
        else:
            pinned['launch'] = 'unknown'
        if state != 'not-invoked':
            # Bind the first instance as soon as possible, even when the launch
            # reply was lost. A failure here cannot undo a possible allocation.
            try:
                bind_helper(pinned, observe(pinned))
            except base.Fail:
                pass
        with open_store(args, lock_timeout=LOCK_TIMEOUT) as s:
            _, fresh = current(s, args, observed, r)
            fresh.update(pinned)
            save(s)
            message = (why + ' No launch was invoked; retry deliberately with this ID.' if state == 'not-invoked'
                       else 'Launch reply received. Check this exact attempt.' if fresh['launch'] == 'received'
                       else 'Launch outcome unknown. Use review-check, not another launch.')
            result(args, fresh, fresh['launch'], message)


def cmd_check(args):
    observed = caller()
    r = snapshot(args, observed, args.attempt)
    if r.get('closed'):
        admission.observed('review-launch:' + r['attempt'])
        result(args, r, 'closed', 'Exact attempt is closed.', report=True)
        return
    # Freeze the first exact instance even if the wait/read fails or a
    # replacement appears. Never adopt the replacement on a later check.
    pinned = copy.deepcopy(r)
    k = observe(pinned)
    bind_helper(pinned, k)
    if k.get('state') == 'live' and not completion(pinned, k) and args.wait and not r.get('recorded'):
        # A wait is advisory: timeout, startup idle, denial, message or
        # exit are not collection/termination receipts. No store is held.
        hc('wait', r['name'], '--timeout', str(args.wait), timeout=args.wait + TIMEOUT)
        k = observe(pinned)
        bind_helper(pinned, k)
    stamp = completion(pinned, k) if k else None
    report = None
    if stamp and not r.get('recorded') and not r.get('collection'):
        status, screen = hc('read', r['name'], '--lines', '400', json_output=False)
        after = observe(pinned)
        if (status == 'ok' and isinstance(screen, str) and screen.strip() and instance(k) == instance(after)
                and completion(pinned, after) == stamp):
            report = screen[-SCREEN_LIMIT:]
        else:
            k = {}  # do not collect a changed/ambiguous turn
    observed = caller()
    with open_store(args, lock_timeout=LOCK_TIMEOUT) as s:
        _, fresh = current(s, args, observed, r)
        fresh.update(pinned)
        if report is not None:
            fresh['collection'] = dict(stamp=stamp, report=report)
        if fresh != r:
            save(s)
        if fresh.get('closed'):
            state, message = 'closed', 'Exact helper finished; no round counted unless recorded.'
        elif fresh.get('recorded'):
            state, message = 'pending', 'Round recorded; termination ' + UNKNOWN
        elif fresh.get('collection') and stamp == fresh['collection']['stamp'] and k:
            state, message = 'collected', 'Read the report, then use review-finish to record and retire this helper.'
        elif k and status_word(k) in ('working', 'blocked'):
            state, message = 'busy', 'Reviewer is still working or blocked. No round counted.'
        else:
            state, message = 'unknown', UNKNOWN
        result(args, fresh, state, message, report=state in ('closed', 'collected'))

    if fresh.get('helper') or fresh.get('closed'):
        admission.observed('review-launch:' + r['attempt'])


def cmd_finish(args):
    from .commands import rounds_used, review_head, record_review
    observed = caller()
    r = snapshot(args, observed, args.attempt)
    if r.get('recorded'):
        result(args, r, 'closed' if r.get('closed') else 'pending',
               'Round already recorded; use review-check for any outstanding termination.')
        return
    require(r.get('collection') and str(args.report or '').strip(), 'Collect the review report before recording the round.')
    k = observe(r) if not r.get('closed') else {}
    require(r.get('closed') or k and (k['state'] == 'finished' or completion(r, k) == r['collection']['stamp']),
            'The collected helper changed or is unavailable. No round recorded or stop issued.')
    observed = caller()
    with open_store(args, lock_timeout=LOCK_TIMEOUT) as s:
        t, fresh = current(s, args, observed, r)
        require(fresh is claims(t)[-1], 'This attempt was superseded. No round recorded or stop issued.')
        if 'revision' in r:
            require(getattr(args, 'decision', None) in ('proceed', 'revise'),
                    'A plan review needs --decision proceed or revise.')
            require(len(planning.reviews_for(t['planning'])) + 1 == r['round'], 'The plan review round changed.')
            planning.record_review(s, t, r['revision'], args.decision, args.report, source='reviewer', digest=r['head'])
        else:
            on, rounds = settings.review_limits(s, t)
            used = rounds_used(t)
            require(on and used < rounds and used + 1 == r['round'], 'The review round changed; no round was recorded.')
            require(review_head(s, t, r['head']) == r['head'], 'The reviewed commit no longer matches the task.')
            record_review(s, t, used, r['head'], args.report, attempt=r['attempt'])
        fresh['recorded'] = True
        bind_helper(fresh, k)
        if not fresh.get('closed'):
            fresh['stop'] = 'dispatching'
        save(s)  # report/round and stop claim are durable BEFORE killing
        r = copy.deepcopy(fresh)
    if r.get('closed'):
        result(args, r, 'closed', 'Round recorded; helper already finished.')
        return
    # This is the existing worker-owned hc kill of its uniquely named child,
    # not an exact-instance atomic core API. Refuse all observed changes,
    # nested children, core drift and ambiguous answers; never replay a stop.
    status = 'not-invoked'
    try:
        final = observe(r)
        rows = listing()
        latest = caller()
        if (final and instance(final) == r['helper'] and completion(r, final) == r['collection']['stamp']
                and rows is not None and not any(x.get('parent') == final['address'] for x in rows)
                and [x.get('address') for x in rows if x.get('name') == r['name']] == [final['address']]
                and latest[0] == r['binding']['owner'] and instance(latest[1]) == r['binding']['worker']
                and snapshot(args, latest, r['attempt']) == r
                and completion(r, observe(r)) == r['collection']['stamp']):
            status, _ = hc('kill', r['name'])
    except base.Fail:
        pass
    try:
        after = observe(r)
    except base.Fail:
        after = {}
    with open_store(args, lock_timeout=LOCK_TIMEOUT) as s:
        _, fresh = current(s, args, observed, r)
        fresh['stop'] = 'receipted' if status == 'ok' else status
        bind_helper(fresh, after)
        save(s)
        result(args, fresh, 'closed' if fresh.get('closed') else 'pending',
               'Round recorded and exact reviewer finished.' if fresh.get('closed')
               else 'Round recorded; termination ' + UNKNOWN)
