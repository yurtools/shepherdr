"""Durable owner-local role replacement, using the existing core/action adapters.

The frontend only records intent and starts a detached local action. Every
managed stop/launch has its own persisted one-shot edge; neither observation,
client death nor an ambiguous acknowledgement authorizes repeating that edge.
Core terminal.kill is the reviewed non-atomic terminal operation. We fence its
target immediately before invocation and require retained exit AND process
instance evidence before another writer may open the saved conversation.
"""
import contextlib
import fcntl
import json
import os
import re
import secrets
import subprocess
import time

from . import admission as A, base, features as F, feature_launch as L
from . import launch as W, link, reboot as B, reboot_control as C
from . import reboot_resume as RR, revive as R

VERSION = 1
MARK = 'herdr.role.restart'
FINAL = ('completed', 'failed')
FAIL = (A.Refused, B.Unknown, base.Fail, F.CatalogError, OSError, ValueError,
        TypeError, KeyError, AttributeError, subprocess.SubprocessError)
MESSAGE = {
    'prepared': 'Restart recorded. Waiting for its owner-local action.',
    'queued': 'Restart action requested. Its outcome is being observed.',
    'stopping': 'The stop was requested once. Inspecting the exact previous process; it will not be repeated.',
    'stopped': 'The previous agent is verified stopped. Recovery can continue its saved restart.',
    'launching': 'Replacement was requested once. Its conversation is unverified; inspect this attempt without starting another.',
    'binding': 'The replacement conversation is verified. Recording its ownership.',
    'completed': 'The replacement owns this conversation.',
    'failed': 'The restart ended without verified conversation ownership. Inspect this exact attempt.',
}


def require(condition, message):
    if not condition:
        raise A.Refused(message)


def safe_error(exc):
    """Keep actionable owner validation text, never arbitrary RPC/provider output."""
    if isinstance(exc, A.Refused):
        message = str(exc)
        # These are helper-authored validation messages. Still refuse any
        # unexpected path, assignment or multiline payload rather than
        # trying to scrub an arbitrary provider's command/error text.
        if (len(message) <= 512 and '\n' not in message and '\r' not in message
                and not re.search(r'(?:^|\s)[/~]|(?:HOME|KEY|TOKEN|SECRET|PASSWORD)\s*=', message, re.I)):
            return message
    if isinstance(exc, B.Unknown):
        return B.REASONS.get(exc.code, 'The owner core observation is unavailable.')
    if isinstance(exc, subprocess.TimeoutExpired):
        return 'The owner request timed out. Its effect must be observed before recovery.'
    if isinstance(exc, F.CatalogError):
        return 'The durable Feature owner record could not be verified.'
    if isinstance(exc, base.Fail):
        return 'The saved provider session or account could not be verified.'
    return 'The owner transport or restart observation is unavailable. Inspect this exact attempt.'


def directory():
    # Mirror admission's guarded test-store convention; no legacy migration.
    return A.directory().parent / 'role-restarts'


def private_root():
    root = directory()
    existed = root.exists()
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not root.is_symlink() and root.stat().st_uid == os.getuid()
            and root.stat().st_mode & 0o077 == 0, 'The restart receipt directory is not private.')
    if not existed:
        fd = os.open(root.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    return root


@contextlib.contextmanager
def lock(name, blocking=True):
    root = private_root()
    path = root / name
    fd = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    with os.fdopen(fd, 'a') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        except BlockingIOError as exc:
            raise A.Refused('This restart action is still executing.') from exc
        yield root


def operation(value):
    require(isinstance(value, str) and re.fullmatch(r'[0-9a-f]{12}', value), 'Supply the exact restart operation.')
    return value


def read(root, op):
    path = root / (operation(op) + '.json')
    require(not path.is_symlink(), 'The restart receipt is unavailable.')
    try:
        value = F.parse_payload(path.read_text())
    except (OSError, ValueError) as exc:
        raise A.Refused('The restart receipt is unavailable.') from exc
    require(isinstance(value, dict) and value.get('version') == VERSION and value.get('operation') == op
            and F.bare(value.get('owner')) and value.get('phase') in MESSAGE
            and isinstance(value.get('target'), dict) and isinstance(value.get('arguments'), list)
            and type(value.get('epoch')) is int and value['epoch'] >= 0,
            'The restart receipt is invalid. It was retained for inspection.')
    try:
        target = value['target']
        require(C.digest([value['ownerProof'],target['info'],target['proof']]) == target['identity'],
                'The frozen restart target receipt changed. No action is authorized.')
    except (KeyError,TypeError,ValueError) as exc:
        raise A.Refused('The frozen restart target receipt cannot be read safely.') from exc
    return value


def save(root, attempt, phase=None):
    if phase:
        attempt['phase'] = phase
    attempt['updatedAt'] = base.now()
    F.atomic(root / (attempt['operation'] + '.json'), attempt, durable=True)


def receipts(root):
    # Never prune unresolved receipts by age. Malformed files fail closed.
    # pathlib glob can suppress unreadable-directory errors as an empty
    # inventory. A fence must distinguish that from no pending attempts.
    with os.scandir(root) as entries:
        paths = sorted(root / entry.name for entry in entries if entry.name.endswith('.json'))
    require(len(paths) <= 10000, 'The owner restart inventory needs inspection.')
    return [read(root, p.stem) for p in paths]


def unresolved():
    """All private fences, without the inspector's bounded projection."""
    root = directory()
    require(not root.is_symlink(), 'The restart receipt directory is not private.')
    if not root.exists():
        return []
    require(root.is_dir() and root.stat().st_uid == os.getuid() and root.stat().st_mode & 0o077 == 0,
            'The restart receipt directory is not private.')
    try:
        active = [a for a in receipts(root) if a['phase'] not in FINAL]
        for a in active:
            t = a['target']
            info, proof = t['info'], t['proof']
            obs = info['observation']
            require(info['role'] in ('assistant','feature','worker') and F.bare(info['space'])
                    and isinstance(info['address'],str) and re.fullmatch(r't[0-9a-z]+',info['address'])
                    and all(B.positive(obs[key]) for key in ('createdMs','rootPid','foregroundPid'))
                    and isinstance(proof['labels'],dict) and isinstance(proof['claim'],dict)
                    and isinstance(a['at'],int), 'The unresolved restart fence is invalid.')
            require(info['role'] != 'feature' or F.bare(info.get('feature')), 'The unresolved Feature fence is invalid.')
            require(info['role'] != 'worker' or isinstance(info.get('task'),str), 'The unresolved Worker fence is invalid.')
            intent = t.get('resume')
            if isinstance(intent,dict):
                require(isinstance(intent.get('labels'),dict), 'The unresolved restart binding is invalid.')
        return active
    except (KeyError, TypeError, AttributeError, ValueError, OSError) as exc:
        raise A.Refused('The unresolved restart fence cannot be read safely.') from exc


def blocked_terminal(k):
    """Fence only the saved old generation or this attempt's replacement."""
    address, created = (k or {}).get('address'), (k or {}).get('created_ms')
    marker = ((k or {}).get('labels') or {}).get(MARK)
    for a in unresolved():
        t = a['target']
        if address == t['info']['address'] and created in (None,t['info']['observation']['createdMs']):
            return True
        if marker == a['operation']:
            return True
        for receipt in (a.get('launchReceipt'), a.get('coreInvocation')):
            if isinstance(receipt,dict) and address == receipt.get('address') and created in (None,receipt.get('created')):
                return True
    return False


def blocked_worker(key, prev):
    if not prev:
        return False
    for a in unresolved():
        t = a['target']
        if t['info']['role'] != 'worker' or t['info'].get('task') != key:
            continue
        old = t['proof']['claim'].get('agent')
        require(isinstance(old,dict), 'The unresolved Worker fence is invalid.')
        if old.get('address') == prev.get('address') and old.get('at') == prev.get('at'):
            return True
        if prev.get('rebootResume') == t.get('identity') or prev.get('roleRestart') == a['operation']:
            return True
        if any(isinstance(r,dict) and r.get('address') == prev.get('address')
               for r in (a.get('launchReceipt'),a.get('coreInvocation'))):
            return True
    return False


def blocked_role(space, role, slot=None, feature=None, task=None):
    """Use the same role uniqueness as owner inventory; no machine-wide ban.

    Assistants are unique per space in the existing owner contract. A slot
    cannot authorize a second Assistant there. Feature and Worker identities
    remain independent inside that space.
    """
    role = 'assistant' if role in ('coordinator','assistant') else role
    return any(a['target']['info']['space'] == space and a['target']['info']['role'] == role
               and (role == 'assistant' or role == 'feature' and a['target']['info'].get('feature') == feature
                    or role == 'worker' and a['target']['info'].get('task') == task) for a in unresolved())


def blocked_role_argv(argv):
    active = unresolved()
    if not active:
        return False
    prefix = argv[:argv.index('--')] if '--' in argv else argv
    labels = {}
    for i, word in enumerate(prefix[:-1]):
        if word == '--label' and '=' in prefix[i+1]:
            key, value = prefix[i+1].split('=',1)
            if key in labels and labels[key] != value:
                return True
            labels[key] = value
    spaces = {labels[key] for key in ('herdr.space','herdr.coordinator.space','herdr.task.space') if labels.get(key)}
    if len(spaces) != 1:
        return True  # A managed dispatch with ambiguous ownership cannot bypass a private fence.
    return blocked_role(next(iter(spaces)), labels.get('herdr.role'), labels.get('herdr.chat.slot'),
                        labels.get('herdr.feature'), labels.get('herdr.task'))


def pending(owner=None):
    """Lightweight reboot/admission blocker projection; no core or mutations.

    An unavailable/malformed private journal raises rather than pretending
    this owner has no unresolved restart. Callers must retain that blocker.
    """
    retained = [a for a in unresolved() if owner is None or a['owner'] == owner]
    selected = sorted(retained, key=lambda a:a['at'])[:64]
    for attempt in selected:
        attempt['recoverable'] = False  # Only a fresh owner observation grants recovery.
    return [public(a) for a in selected]


def same_owner(attempt, owner):
    require(attempt['owner'] == owner == F.owner_id(), 'The restart belongs to another owner core.')


def clean_options(argv):
    """Only model/reasoning selection may differ during exact-session resume.
    Account, permissions, sandbox, directory and every other flag stay frozen.
    """
    out, i = [], 0
    while i < len(argv):
        word = argv[i]
        if word in ('--model', '-m', '--effort'):
            require(i + 1 < len(argv), 'A restart setting is incomplete.')
            i += 2
        elif word in ('-c', '--config') and i + 1 < len(argv) and argv[i + 1].startswith('model_reasoning_effort='):
            i += 2
        elif word.startswith(('--model=', '--effort=')):
            i += 1
        else:
            out.append(word)
            i += 1
    return out


SETTING_FLAGS = {
    '-m': 'model', '--model': 'model', '-s': 'perm', '--sandbox': 'perm',
    '-a': 'perm', '--ask-for-approval': 'perm', '--full-auto': 'perm', '--yolo': 'perm',
    '--dangerously-bypass-approvals-and-sandbox': 'perm',
}
SETTING_OVERRIDES = {
    'model': 'model', 'model_reasoning_effort': 'effort', 'service_tier': 'fast',
    'sandbox_mode': 'perm', 'approval_policy': 'perm',
}
PERMISSION_ARGS = {
    'read-only': ['-s', 'read-only', '-a', 'on-request'],
    'auto': ['-s', 'workspace-write', '-a', 'on-request'],
    'full': ['--dangerously-bypass-approvals-and-sandbox'],
}


def settings_args(saved, settings, target):
    require(isinstance(settings, dict) and settings and not set(settings) - {'model', 'effort', 'perm', 'fast'},
            'Invalid Chat settings.')
    for field, value in settings.items():
        if field == 'fast':
            require(type(value) is bool, 'Invalid service tier.')
        elif field == 'perm':
            require(isinstance(value, str) and value in PERMISSION_ARGS, 'Invalid permission mode.')
        else:
            pattern = r'[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}' if field == 'model' else r'[a-z][a-z0-9_-]{0,31}'
            require(isinstance(value, str) and re.fullmatch(pattern, value), 'Invalid model or reasoning setting.')
    # Keep the verified invocation, including its account and registry prefix.
    at = R.agent_index(saved)
    require(at >= 0 and R.kind_of(saved[at]) == 'codex', 'The saved Codex executable could not be verified.')
    out, i = saved[:at + 1], at + 1
    while i < len(saved):
        flag, sep, value = saved[i].partition('=')
        pair = not sep and flag in R.CODEX_VALUE and i + 1 < len(saved)
        if pair:
            value = saved[i + 1]
        field = SETTING_OVERRIDES.get(value.split('=', 1)[0]) if flag in ('-c', '--config') else SETTING_FLAGS.get(flag)
        end = i + (2 if pair else 1)
        if field not in settings:
            out.extend(saved[i:end])
        i = end
    for field, value in settings.items():
        if field == 'model':
            out.extend(['-m', value])
        elif field == 'effort':
            out.extend(['-c', 'model_reasoning_effort=' + json.dumps(value)])
        elif field == 'fast':
            out.extend(['-c', 'service_tier=' + json.dumps('fast' if value else 'default')])
        else:
            out.extend(PERMISSION_ARGS[value])
    if 'perm' in settings:
        from .approvals import launch_argv
        info = target['info']
        out = launch_argv(out, info['space'], info['role'], target['proof']['record']['cwd'])
        require(settings['perm'] != 'full' or PERMISSION_ARGS['full'][0] in out,
                'The current approval policy does not permit Full access.')
    return out


def arguments(payload, target):
    rec = target['proof']['record']
    saved = R.saved_account(rec)
    if 'settings' in payload:
        require(rec['kind'] == 'codex' and payload.get('resume') and not payload.get('automatic') and
                payload.get('chat') and payload.get('expected') and payload.get('stamp') and 'argv' not in payload,
                'Chat settings require a verified, explicit same-session restart.')
        return R.resume_argv('codex', settings_args(saved, payload['settings'], target), rec['session'])
    raw = payload.get('argv')
    if isinstance(raw, str):
        raw = F.parse_payload(raw) if raw else None
    require(raw is None or isinstance(raw, list) and raw and len(raw) <= 256
            and all(isinstance(a, str) and '\0' not in a and len(a) <= 65536 for a in raw), 'Invalid restart arguments.')
    resume = payload.get('resume', False)
    require(resume and rec['kind'] == 'codex', 'Use the existing restart path for a fresh or non-Codex restart.')
    if raw is None:
        raw = R.resume_argv(rec['kind'], saved, rec['session'])
    kind, argv = R.base_argv(raw)
    require(kind == rec['kind'] and clean_options(argv) == clean_options(saved),
            'The restart account or launch policy changed. Only model and reasoning settings may change.')
    require(raw.count(rec['session']) == 1 and 'resume' in raw,
            'The exact saved session is missing from the resume request.')
    return R.resume_argv(kind, argv, rec['session'])


def freeze(core, owner, app, payload):
    old = payload.get('old')
    require(isinstance(old, str) and re.fullmatch(r't[0-9a-z]+', old), 'Supply the owner-local old terminal.')
    require(B.process_start(os.getpid()),
            'This owner cannot verify process instances for a same-session restart. Linux process verification is required; no agent was stopped.')
    report, capability, targets = C.observe(core, owner, app)
    require(capability['available'], 'No reviewed owner terminal-stop contract is available.')
    matches = [t for t in targets.values() if t['info']['address'] == old]
    require(report['owner'] and not report['reasons'] and len(matches) == 1,
            'The exact role, account, session and process instance could not be verified.')
    target = matches[0]
    require(target['info']['role'] in ('assistant', 'feature', 'worker'), 'This is not a managed role.')
    k = B.get(core, old)
    if payload.get('expected') is not None:
        expected = payload['expected']
        require(isinstance(expected, dict) and set(expected) == {'created', 'pid'}
                and all(type(expected[key]) is int and expected[key] > 0 for key in expected)
                and expected == {'created': k.get('created_ms'), 'pid': k.get('pid')},
                'The requested agent process instance changed.')
    if payload.get('stamp') is not None:
        supplied = payload['stamp']
        require(isinstance(supplied, dict) and R.stamp(k, supplied.get('address')) == supplied
                and str(supplied.get('address', '')).split('/')[-1] == old, 'The requested agent instance changed.')
    require(not A.prepared_terminal(k), A.EXACT_RESUME)
    chat = payload.get('chat') or ''
    require(not chat or chat.split('/')[-1] == (k.get('labels') or {}).get('herdr.chat'), 'The requested Chat owner changed.')
    title = None
    if target['info']['role'] == 'feature':
        title = F.lookup(F.rows(app), target['info']['feature'], target['info']['space']).get('name')
    elif target['info']['role'] == 'assistant':
        _, saved_space = B.owned_space(B.local_spaces(core, app)[3], target['info']['space'])
        title = saved_space.get('name') or saved_space.get('title')
    title = title or B.labels(k).get('where') or target['proof'].get('name') or target['info']['space']
    target['displayTitle'] = ''.join(c for c in str(title) if c.isprintable())[:80]
    return report['owner'], target


def new_attempt(core, owner, app, payload):
    with A.transaction(owner) as (_, journal):
        A.check_intent(journal)
        epoch = journal['epoch']
    owner_proof, target = freeze(core, owner, app, payload)
    cmd = arguments(payload, target)
    with A.transaction(owner) as (_, journal):
        A.check_intent(journal, epoch=epoch)
    op = secrets.token_hex(6)
    return dict(version=VERSION, owner=owner, operation=op, at=base.now(), updatedAt=base.now(),
                phase='prepared', ownerProof=owner_proof, target=target, arguments=cmd,
                sameSession=payload.get('resume', False), automatic=payload.get('automatic', False),
                admission=None, error=None, ownership=None, epoch=epoch)


def start(core, owner, app, payload):
    # A short receipt lock prevents duplicate intents; it is never held over
    # stop/launch or over the detached action transport.
    with lock('index.lock') as root:
        active = [a for a in receipts(root) if a['owner'] == owner and a['phase'] not in FINAL
                  and a['target']['info']['address'] == payload.get('old')]
        require(len(active) <= 1, 'Several restart attempts require inspection.')
        if active:
            prior = active[0]
            require(arguments(payload, prior['target']) == prior['arguments'],
                    'This agent already has a restart with different settings. Inspect that attempt.')
            if payload.get('expected') is not None:
                obs = prior['target']['info']['observation']
                require(payload['expected'] == {'created':obs['createdMs'], 'pid':obs['rootPid']},
                        'The requested agent process instance changed.')
            if payload.get('chat'):
                require(payload['chat'].split('/')[-1] == prior['target']['proof']['labels'].get('herdr.chat'),
                        'The requested Chat owner changed.')
            return public(active[0])
        attempt = new_attempt(core, owner, app, payload)
        info = attempt['target']['info']
        peers = [a for a in receipts(root) if a['owner'] == owner and a['phase'] not in FINAL
                 and (a['target']['info']['role'], a['target']['info']['space'], a['target']['info'].get('feature'),
                      a['target']['info'].get('task')) == (info['role'], info['space'], info.get('feature'), info.get('task'))]
        require(not peers, 'This role already has an unresolved restart. Inspect that attempt.')
        save(root, attempt, 'queued')
    detached(attempt)
    return public(read(root, attempt['operation']))


def detached(attempt):
    request = dict(version=VERSION, op='execute', owner=attempt['owner'], operation=attempt['operation'])
    # The outer command's death/timeout cannot own the restart. A lost
    # transport ack is observed through this exact persisted operation.
    try:
        link.start(None, attempt['operation'], ['role-restart', json.dumps(request, separators=(',', ':'))])
    except FAIL:
        pass


def claim_metadata(attempt, claim):
    with A.transaction(attempt['owner']) as (root, journal):
        current = journal.get('attempts', {}).get(claim['token'])
        require(current and current['token'] == claim['token'], 'Restart admission changed.')
        current.update(operation=attempt['operation'], old=attempt['target']['info']['address'])
        A.write(root, journal)
    attempt['admission'] = claim['token']


def settle_observed(attempt):
    token = attempt.get('admission')
    if not token:
        return
    try:
        with A.transaction(attempt['owner']) as (root, journal):
            claim = journal.get('attempts', {}).get(token)
            if claim and claim['token'] == token and claim.get('operation') == attempt['operation']:
                A.settle_attempt(journal, token, 'owner-observed')
                A.write(root, journal)
    except A.Refused:
        pass  # Original owner action still holds execution.


def before_stop(core, attempt, app):
    owner = attempt['owner']
    target = attempt['target']
    require(C.check_owner(core, attempt['ownerProof']), 'The owner core process changed.')
    report, _, targets = C.observe(core, owner, app)
    require(not report['reasons'] and target['identity'] in targets,
            'The frozen role, session, account or process changed before stop.')
    fresh = targets[target['identity']]
    require(fresh['info'] == target['info'] and fresh['proof'] == target['proof'],
            'The frozen restart target changed before stop.')
    # Explicitly verify every child is already independent. No reparent
    # method exists in this supported core contract.
    listed, _ = B.local_rows(core)
    require(all(k.get('parent') != target['info']['address'] or k.get('die_with_parent') is False for k in listed.values()),
            'A dependent Worker prevents this restart.')


def stopped(core, attempt):
    return C.finished(core, {'owner': attempt['ownerProof']}, attempt['target'])


def verify_claim(core, attempt, app):
    t = attempt['target']
    if t['info']['role'] == 'assistant':
        RR.assistant_claim(core, app, t, attempt['owner'])
    elif t['info']['role'] == 'feature':
        RR.matching_feature(app, t)
    else:
        task, folder = B.task_record(t['info']['task'])
        RR.old_worker(t, task, folder)
        return task


def launch_arguments(core, attempt, app):
    t, owner = attempt['target'], attempt['owner']
    task = verify_claim(core, attempt, app)
    R.saved_account(t['proof']['record'])
    require(stopped(core, attempt), 'The previous process is not proven stopped.')
    RR.local_population(core, t)
    labels = {key: value for key, value in t['proof']['labels'].items()
              if value and key not in (R.REMOTE,)}
    # Preserve the exact Chat, tab and durable Feature/role labels; never
    # inherit a recovery record containing old PIDs.
    labels.update({MARK: attempt['operation'], 'herdr.agent': t['info']['kind']})
    labels['herdr.role'] = {'assistant':'coordinator', 'feature':'feature', 'worker':'worker'}[t['info']['role']]
    label_args = [a for key, value in sorted(labels.items()) for a in ('--label', key + '=' + value)]
    parent = None
    if t['info']['role'] == 'worker':
        parent = t['proof']['parent']
        k = B.get(core, parent)
        require(R.foreground_kind(k), 'The Worker owner is no longer running.')
        args = W.agent_process_command(attempt['arguments'], t['proof']['record']['cwd'],
                                       'restart-' + attempt['operation'], label_args,
                                       ['--parent', parent, '--outlive-parent'], t['info']['task'],
                                       scratch=W.task_scratch.existing(task))
    else:
        kept = ['--keep'] if labels.get('herdr.chat') or not labels.get('herdr.tab') else []
        args = ['hc', 'run', '--bg', '--json', *kept, '--no-parent', '--cwd', t['proof']['record']['cwd'],
                *label_args, '--', *W.clean_env(attempt['arguments'])]
    t['resume'] = dict(owner=attempt['ownerProof'], labels=labels, parent=parent, address=None)
    return args


def successor(core, attempt):
    t, owner = attempt['target'], attempt['owner']
    require(C.check_owner(core, attempt['ownerProof']), 'The restart core generation changed.')
    rows, _ = B.local_rows(core, all=True, filters={MARK: attempt['operation']})
    require(len(rows) == 1, 'The exact replacement is missing or ambiguous.')
    address = next(iter(rows))
    intent = t['resume']
    require(intent.get('address') in (None, address), 'The replacement receipt identifies another agent.')
    k = B.get(core, address)
    require(k['state'] == 'live' and B.stable(k) == B.stable(rows[address])
            and all(B.labels(k).get(key) == value for key, value in intent['labels'].items())
            and (k.get('parent') or None) == intent['parent']
            and (not intent['parent'] or k.get('die_with_parent') is False), 'The replacement ownership changed.')
    inst, rec = B.instance(k), B.capture(k, owner)
    saved = t['proof']['record']
    require(rec['kind'] == saved['kind'] and rec['cwd'] == saved['cwd']
            and os.path.realpath(B.account(rec)) == os.path.realpath(B.account(saved))
            and (not attempt['sameSession'] or rec['session'] == saved['session']),
            'The replacement account or session does not match the saved restart.')
    RR.local_population(core, t, successor=address)
    require(stopped(core, attempt), 'The previous process is no longer proven stopped.')
    require(B.detail_stamp(B.get(core, address)) == B.detail_stamp(k) and B.instance(k) == inst,
            'The replacement changed during verification.')
    require(R.session_of(k['foreground']['pid'], strict=True, kind=rec['kind']) == (rec['session'],rec['log'])
            and C.check_owner(core, attempt['ownerProof']), 'The replacement provider changed during verification.')
    return k, rec


def launch_receipted(core, attempt):
    """Prove the one-shot core launch materialized, independently of readiness.

    A provider that cannot open its conversation is a private restart problem,
    not an unending machine-wide dispatch. An absent/ambiguous core terminal
    still leaves the actual dispatch unknown and retains its global claim.
    """
    require(C.check_owner(core, attempt['ownerProof']), 'The launch core generation changed.')
    rows, _ = B.local_rows(core, all=True, filters={MARK:attempt['operation']})
    require(len(rows) == 1, 'The exact launch receipt is missing or ambiguous.')
    address = next(iter(rows))
    intent = attempt['target']['resume']
    require(intent.get('address') in (None,address), 'The launch acknowledgement identifies another terminal.')
    k = B.get(core, address)
    require(B.stable(k) == B.stable(rows[address]) and B.positive(k.get('created_ms'))
            and k.get('state') in ('live','finished') and k.get('cwd') == attempt['target']['proof']['record']['cwd']
            and all(B.labels(k).get(key) == value for key,value in intent['labels'].items())
            and (k.get('parent') or None) == intent['parent'], 'The exact launch ownership changed.')
    receipt = dict(address=address, created=k['created_ms'])
    require(attempt.get('launchReceipt') in (None,receipt), 'The launch terminal generation changed.')
    attempt['launchReceipt'] = receipt
    intent['address'] = address
    return k


def bind(core, attempt, app, k, rec):
    t, owner = attempt['target'], attempt['owner']
    # A provider /clear may retain the exact terminal and process instance.
    # Re-resolve the writer at the final binding edge, not just its PID.
    current, captured = successor(core, attempt)
    require(B.detail_stamp(current) == B.detail_stamp(k)
            and C.proof_value({'record':captured}) == C.proof_value({'record':rec}),
            'The replacement provider changed before ownership binding.')
    # The existing successor writer supports native exact-session chains
    # and legacy Feature terminal bindings with the same catalog lock.
    if t['info']['role'] == 'feature':
        RR.update_feature(app, owner, {'plan': attempt['operation']}, t, k, rec)
    elif t['info']['role'] == 'worker':
        RR.update_worker(owner, app, t, k, rec)
    else:
        RR.assistant_claim(core, app, t, owner)
    require(R.write_record(k, rec), 'The replacement resume receipt could not be saved.')
    latest = B.get(core, k['address'])
    require(R.read_record(latest) == rec and R.stamp(latest, k['address']) == R.stamp(k, k['address']),
            'The replacement resume receipt changed.')
    record_ownership(attempt, k)


def record_ownership(attempt, k):
    t = attempt['target']
    attempt['ownership'] = dict(verified=True, owner=attempt['owner'], role=t['info']['role'], space=t['info']['space'],
                                feature=t['info'].get('feature'), task=t['info'].get('task'),
                                terminal=k['address'], created=k['created_ms'])


def already_bound(core, attempt, app, k, rec):
    """A crash after the last write can be finalized by observation alone."""
    saved = R.read_record(k)
    if not saved or saved.get('how') or any(saved.get(key) != rec.get(key) for key in
            ('session','kind','log','argv','cwd','pid','core','owner','created','agent_pid')):
        return False
    t = attempt['target']
    role = t['info']['role']
    if role == 'assistant':
        RR.assistant_claim(core, app, t, attempt['owner'])
    elif role == 'feature':
        row = F.lookup(F.rows(app), t['info']['feature'], t['info']['space'])
        if any(row.get(key) != value for key, value in
               (('terminal',k['address']),('session',rec['session']),('log',rec['log']),('argv',rec['argv']))):
            return False
        if row.get('creation'):
            if (row.get('sessionOwner') != L.process_identity(k) or not row.get('rebootSuccessors')
                    or row['rebootSuccessors'][-1].get('target') != t['identity']):
                return False
        elif row.get('rebootResume') != t['identity']:
            return False
    else:
        task, _ = B.task_record(t['info']['task'])
        if not any(a.get('address') == k['address'] and a.get('rebootResume') == t['identity']
                   and a.get('session') == rec['session'] for a in task.get('agents', [])):
            return False
    return True


def observe(core, owner, app, attempt, root):
    same_owner(attempt, owner)
    phase = attempt['phase']
    if phase == 'stopping':
        evidence = stopped(core, attempt)
        if evidence:
            attempt['target']['stopped'] = evidence
            save(root, attempt, 'stopped')
            settle_observed(attempt)
    elif phase in ('launching', 'binding', 'completed'):
        if phase == 'launching':
            try:
                launch_receipted(core, attempt)
                save(root, attempt)
                settle_observed(attempt)
            except FAIL:
                pass
        try:
            k, rec = successor(core, attempt)
            # Startup/status are observation only. Binding is an explicit
            # recovery/executor step, never a startup mutation to core.
            if phase == 'completed':
                require(attempt['ownership'] and attempt['ownership']['terminal'] == k['address'], 'The current replacement changed.')
                attempt['ownership']['verified'] = True
            else:
                attempt['target']['resume']['address'] = k['address']
                attempt['error'] = None
                if already_bound(core, attempt, app, k, rec):
                    record_ownership(attempt, k)
                    save(root, attempt, 'completed')
                else:
                    save(root, attempt, 'binding')
                settle_observed(attempt)
        except FAIL as exc:
            previous = attempt.get('error')
            attempt['error'] = safe_error(exc)
            if attempt.get('ownership'):
                attempt['ownership']['verified'] = False
            if previous != attempt['error']:
                save(root, attempt)
    attempt['recoverable'] = recoverable(core, attempt, app)
    return attempt


def recoverable(core, attempt, app):
    """Permission to advance the next *unattempted* effect, from fresh facts."""
    try:
        phase = attempt['phase']
        if phase == 'binding':
            successor(core, attempt)
            return True
        if phase not in ('prepared', 'queued', 'stopped'):
            return False
        gate = A.status(attempt['owner'])
        require(not gate['hold'], A.DENIED)
        if attempt['automatic']:
            cutoff = gate['lanes']['recovery']
            born = attempt['target']['info']['observation']['createdMs']
            require(cutoff is not None and born >= cutoff, 'Automatic recovery needs deliberate rearming.')
        if phase in ('prepared', 'queued'):
            before_stop(core, attempt, app)
        else:
            require(C.check_owner(core, attempt['ownerProof']) and stopped(core, attempt), 'The stopped instance changed.')
            verify_claim(core, attempt, app)
            R.saved_account(attempt['target']['proof']['record'])
            RR.local_population(core, attempt['target'])
        return True
    except FAIL:
        return False


def execute(core, owner, app, op):
    op = operation(op)
    with lock(op + '.lock', blocking=False) as root:
        attempt = read(root, op)
        same_owner(attempt, owner)
        observe(core, owner, app, attempt, root)
        if attempt['phase'] in FINAL:
            return public(attempt)
        try:
            if attempt['phase'] in ('prepared', 'queued'):
                before_stop(core, attempt, app)
                with A.transaction(owner) as (_, journal):
                    if attempt.get('epoch') != journal['epoch'] or journal['hold']:
                        attempt['error'] = 'This queued restart predates owner preparation. Inspect and deliberately recover the unchanged target.'
                        save(root, attempt)
                        return public(attempt)
                lane = 'recovery' if attempt['automatic'] else None
                born = attempt['target']['info']['observation']['createdMs'] if lane else None
                with A.expect(owner,attempt['epoch']), A.admitted('role-restart', lane, owner, born, scope='terminal:' + attempt['target']['info']['address'] + ':' + str(attempt['target']['info']['observation']['createdMs']), launch=True) as claim:
                    claim_metadata(attempt, claim)
                    before_stop(core, attempt, app)
                    save(root, attempt, 'stopping')
                    A.dispatching()
                    core.stop(attempt['target']['info']['address'])
                    # A kill acknowledgement does not prove process death.
                    for _ in range(30):
                        evidence = stopped(core, attempt)
                        if evidence:
                            attempt['target']['stopped'] = evidence
                            save(root, attempt, 'stopped')
                            A.received()
                            break
                        time.sleep(.1)
            if attempt['phase'] == 'stopped':
                args = launch_arguments(core, attempt, app)
                # Refuse any reboot hold that arrived after stop. The saved
                # stopped attempt remains deliberately recoverable later.
                lane = 'recovery' if attempt['automatic'] else None
                born = attempt['target']['info']['observation']['createdMs'] if lane else None
                with A.expect(owner,attempt['epoch']), A.admitted('role-restart', lane, owner, born, scope='terminal:' + attempt['target']['info']['address'] + ':' + str(attempt['target']['info']['observation']['createdMs']), launch=True) as claim:
                    claim_metadata(attempt, claim)
                    require(C.check_owner(core, attempt['ownerProof']), 'The owner changed before launch.')
                    verify_claim(core, attempt, app)
                    RR.local_population(core, attempt['target'])
                    save(root, attempt, 'launching')
                    A.dispatching()
                    result = core.launch(args)
                    require(isinstance(result, dict) and re.fullmatch(r't[0-9a-z]+', str(result.get('address', ''))),
                            'The replacement launch acknowledgement is unavailable.')
                    attempt['target']['resume']['address'] = result['address']
                    launch_receipted(core, attempt)
                    save(root, attempt)
                    A.received(result['address'])
                    for _ in range(30):
                        try:
                            k, rec = successor(core, attempt)
                            save(root, attempt, 'binding')
                            break
                        except FAIL:
                            time.sleep(.1)
            if attempt['phase'] == 'binding':
                k, rec = successor(core, attempt)
                bind(core, attempt, app, k, rec)
                attempt['error'] = None
                save(root, attempt, 'completed')
                settle_observed(attempt)
        except FAIL as exc:
            attempt['error'] = safe_error(exc)
            # Only a pre-effect refusal is a definite failure. Stopped,
            # dispatched and binding receipts remain exact recoveries.
            if attempt['phase'] in ('prepared', 'queued'):
                with A.transaction(owner) as (_, journal):
                    invalidated = attempt.get('epoch') != journal['epoch'] or journal['hold']
                save(root, attempt, None if invalidated else 'failed')
            else:
                save(root, attempt)
        observe(core, owner, app, attempt, root)
        return public(attempt)


def public(attempt):
    info = attempt['target']['info']
    phase = attempt['phase']
    verified = bool(attempt.get('ownership') and attempt['ownership'].get('verified'))
    replacement = (attempt['target'].get('resume') or {}).get('address') if isinstance(attempt['target'].get('resume'), dict) else None
    title = attempt['target'].get('displayTitle') or info['space']
    message = MESSAGE[phase]
    if phase == 'completed' and not verified:
        message = 'The recorded replacement is no longer verified. Inspect this exact attempt.'
    if attempt.get('error') and phase != 'completed':
        message += ' ' + attempt['error']
    result = dict(version=VERSION, owner=attempt['owner'], operation=attempt['operation'], old=info['address'],
                  oldInstance=dict(created=info['observation']['createdMs'], pid=info['observation']['rootPid']),
                  replacement=replacement, phase=phase, title=title, message=message,
                  finished=phase in FINAL, canRecover=bool(attempt.get('recoverable')),
                  ownership=attempt.get('ownership'), at=attempt['at'], updatedAt=attempt['updatedAt'])
    if phase == 'completed' and verified:
        result['address'] = replacement
    return result


def status(core, owner, app, payload):
    root = private_root()
    if payload.get('operation'):
        selected = read(root, payload['operation'])
    else:
        found = [a for a in receipts(root) if a['owner'] == owner and a['target']['info']['address'] == payload.get('old')]
        require(found, 'No restart receipt exists for this old terminal.')
        selected = max(found, key=lambda a: (a['at'], a['operation']))
    # Do not race a still-executing action's writes. The atomic saved frame
    # is useful while it holds the exact per-operation executor lock.
    try:
        with lock(selected['operation'] + '.lock', blocking=False):
            selected = observe(core, owner, app, read(root, selected['operation']), root)
    except A.Refused:
        same_owner(selected, owner)
        selected['recoverable'] = False
    return public(selected)


def startup(owner=None, core=None, app=None):
    """Explicit startup reconciliation: observation only, no start/stop/replay."""
    owner = owner or F.owner_id()
    app = app or F.app_home()
    if core is None:
        with C.StopCore(B.default_socket()) as connected:
            return startup(owner, connected, app)
    root = private_root()
    attempts = []
    retained = [a for a in receipts(root) if a['owner'] == owner]
    active = sorted((a for a in retained if a['phase'] not in FINAL), key=lambda a:a['at'])
    recent = sorted((a for a in retained if a['phase'] in FINAL), key=lambda a:a['updatedAt'], reverse=True)
    for attempt in (active + recent)[:64]:
        attempts.append(status(core, owner, app, {'operation': attempt['operation']}))
    return dict(version=VERSION, owner=owner, restarts=attempts, truncated=len(retained)>64,
                outstanding=len(active))


def owner_call(core, owner, app, payload):
    require(isinstance(payload, dict) and type(payload.get('version')) is int and payload['version'] == VERSION,
            'Unsupported owner restart protocol.')
    fields = {'start': ('old', 'argv', 'chat', 'resume', 'automatic', 'stamp', 'expected', 'settings'), 'status': ('operation', 'old'),
              'recover': ('operation',), 'execute': ('operation',), 'list': (), 'startup': ()}
    op = payload.get('op')
    require(op in fields and not set(payload) - {'version', 'op', 'owner', *fields[op]}, 'Invalid owner restart request.')
    require(payload.get('owner', owner) == owner == F.owner_id(), 'This is not the expected restart owner.')
    for key in ('resume', 'automatic'):
        require(key not in payload or type(payload[key]) is bool, 'Invalid restart flag.')
    if op == 'start':
        return start(core, owner, app, payload)
    if op == 'status':
        return status(core, owner, app, payload)
    if op in ('startup', 'list'):
        return startup(owner, core, app)
    if op == 'execute':
        return execute(core, owner, app, payload.get('operation'))
    result = status(core, owner, app, payload)
    require(result['canRecover'], 'This attempt needs observation; no stop or launch will be repeated.')
    # Deliberate recovery reauthorizes only the still-unattempted edge under
    # the current epoch, after checking this same receipt under its lock.
    with lock(operation(payload.get('operation')) + '.lock', blocking=False) as root:
        attempt = read(root,payload['operation'])
        same_owner(attempt,owner)
        require(recoverable(core,attempt,app), 'The exact restart is not currently recoverable.')
        if attempt['phase'] in ('prepared','queued','stopped'):
            with A.transaction(owner) as (_, journal):
                A.check_intent(journal)
                attempt['epoch'] = journal['epoch']
            attempt['error'] = None
            save(root,attempt)
    # Re-entering the executor is safe: its durable phase, not a frontend
    # retry, selects the next unattempted effect. Per-attempt flock excludes
    # a late original action even if its transport reply was lost.
    detached(attempt)
    return status(core, owner, app, payload)


def supports(payload):
    """Select only the actual Codex same-session path, without executing argv."""
    if not isinstance(payload, dict) or payload.get('resume') is not True:
        return False
    try:
        raw = payload.get('argv')
        if isinstance(raw, str):
            raw = F.parse_payload(raw)
        return (isinstance(raw, list) and all(isinstance(a, str) for a in raw)
                and R.base_argv(raw)[0] == 'codex' and 'resume' in raw)
    except (ValueError, TypeError):
        return False


def cli(argv):
    owner = None
    try:
        require(len(argv) == 1 and len(argv[0].encode()) <= 1024 * 1024, 'Supply one bounded restart JSON argument.')
        require(not base.not_real() and base.WHERE.layout() <= base.layout.LAYOUT,
                'Only the supported default owner environment is allowed.')
        payload = F.parse_payload(argv[0])
        owner = F.owner_id()
        with C.StopCore(B.default_socket()) as core:
            result = owner_call(core, owner, F.app_home(), payload)
        print(json.dumps(result))
        return 0
    except A.Refused as exc:
        print(json.dumps(dict(version=VERSION, **({'owner':owner} if owner else {}), error=str(exc))))
        return 1
    except FAIL:
        # Provider paths, command arguments and host exception payloads are
        # private. Detail is represented by the phase in the durable receipt.
        print(json.dumps(dict(version=VERSION, **({'owner':owner} if owner else {}), error='The owner restart could not be verified. Inspect its exact receipt.')))
        return 1
