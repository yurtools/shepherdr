"""Version 1: observe managed agents on their owner, never control them.

An observation (even a repeated PID + start-time observation) is NOT an action
fence. Core 0.1.21 generation 1 has no verified exact-instance control contract.
Do not add send, keys, interrupt, kill, recovery, or a completion/ready inference
here. The owner helper deliberately bypasses the general task entry's migration.
"""
import argparse
import hashlib
import json
import os
import re
import socket
import stat
import time
from pathlib import Path

from . import base, features as F, feature_launch as L, feature_session as S, feature_tasks as FT, revive as R, store
from .settings import ASSISTANT_TEMPLATES, agent_key, codex_home

VERSION = 1
GENERATION = 1
MINIMUM = (0, 1, 14)
MAX_FRAME = 16 * 1024 * 1024
MAX_TERMINALS = 1000
MAX_TASK_LISTS = 1000
READ_METHODS = frozenset(('hello', 'rpc.discover', 'server.status', 'terminal.list', 'terminal.get', 'doc.get'))
NO_CONTRACT = 'No verified core contract for exact-instance delivery, stop, exit evidence and no collateral.'
UNVERIFIED = 'The owner core and its API schema could not be verified.'


class Unknown(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


REASONS = {
    'core-unavailable': 'The owner core is unavailable or cannot be read without starting it.',
    'owner-mismatch': 'The core did not match the expected default owner.',
    'core-schema-unverified': UNVERIFIED,
    'inventory-changed': 'The owner, records or terminal population changed during observation. Refresh the inventory.',
    'incomplete-list': 'The owner terminal list is incomplete, invalid or too large to inspect safely.',
    'terminal-changed': 'The terminal or process identity changed during observation.',
    'terminal-unavailable': 'The exact local terminal details could not be read.',
    'duplicate-identity': 'More than one terminal claims this owner role, process or provider session.',
    'unknown-foreground': 'No current supported agent foreground with a matching status and process identity was observed.',
    'retained-shell': 'A managed label is on a shell, not a verified running agent. Its saved conversation may still exist.',
    'unverified-process': 'The operating system could not provide a stable process creation observation.',
    'unverified-space': 'There is no unique matching owner-local saved space and managed Assistant binding.',
    'unverified-feature': 'The exact owner Feature record, receipt or saved current session could not be verified.',
    'unverified-task': 'The exact canonical task, recorded Worker, space or Feature binding could not be verified.',
    'unverified-session': 'The current provider session and account do not match durable owner records.',
    'unverified-store': 'The saved owner task lists or data layout could not be read safely.',
    'dependent-child': 'A live terminal depends on this terminal, or this terminal depends on a parent. Ending it may have collateral effects.',
    'unmanaged': 'Not a managed Assistant, Feature Assistant or recorded task Worker.',
    'helper': 'A reviewer, helper or independent Advice agent is outside this scope.',
    'not-live': 'The terminal was not live at observation time; this is not proof of an exact agent exit.',
}


def require(condition, code):
    if not condition:
        raise Unknown(code)


def positive(value):
    return type(value) is int and value > 0


def capability(hello=None, schema=None):
    """Same v1 refusal as service/hc/protocol.ts. Never accept an advertised
    name, larger version, or a caller-supplied token as proof of semantics."""
    try:
        version = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)(?:[-+]\S*)?', hello['version'])
        methods = {m['name'] for m in schema['methods']}
        verified = (hello['generation'] == GENERATION and version and tuple(map(int, version.groups())) >= MINIMUM
                    and hello['version'] == schema['info']['version']
                    and isinstance(hello['methods'], list) and isinstance(hello['features'], list)
                    and {'terminal.list', 'terminal.get', 'server.status'} <= methods & set(hello['methods']))
    except (KeyError, TypeError, ValueError, AttributeError):
        verified = False
    return dict(version=VERSION, available=False,
                code='no-verified-exact-instance-contract' if verified else 'core-schema-unverified',
                reason=NO_CONTRACT if verified else UNVERIFIED)


class OwnerCore:
    """Plain documented JSON-RPC on an already-running default local socket.

    Unlike hc connect/get, opening the socket cannot auto-start a core or name
    the caller (terminal.get's caller is also a child-news acknowledgement).
    No alternate session, route, implicit install, or arbitrary RPC dispatch.
    """
    def __init__(self, path):
        self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.socket.settimeout(8)
        self.next = 0
        self.deadline = time.monotonic() + 45
        try:
            self.socket.connect(str(path))
            self.stream = self.socket.makefile('rb')
        except BaseException:
            self.socket.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.stream.close()
        self.socket.close()

    def call(self, method, params=None):
        # This is an internal read adapter, not a proxy for user requests.
        if method not in READ_METHODS:
            raise ValueError('Inventory only reads the owner core.')
        params = params or {}
        allowed = {'hello': {'generation', 'framed'}, 'terminal.list': {'all', 'labels'},
                   'terminal.get': {'terminal'}, 'doc.get': {'name'}}
        if (set(params) - allowed.get(method, set()) or method == 'terminal.get' and not F.bare(params.get('terminal'))
                or method == 'doc.get' and params.get('name') not in ('herdr-app', 'shepherdr')
                or method == 'hello' and params != {'generation': GENERATION, 'framed': False}):
            raise ValueError('Inventory only reads local owner facts without a caller.')
        return self._request(method, params)

    def _request(self, method, params):
        left = self.deadline - time.monotonic()
        require(left > 0, 'core-unavailable')
        self.socket.settimeout(min(8, left))
        self.next += 1
        self.socket.sendall((json.dumps(dict(jsonrpc='2.0', id=self.next, method=method, params=params or {})) + '\n').encode())
        line = self.stream.readline(MAX_FRAME + 1)
        require(bool(line) and len(line) <= MAX_FRAME and line.endswith(b'\n'), 'core-unavailable')
        reply = json.loads(line)
        require(isinstance(reply, dict) and reply.get('id') == self.next and reply.get('jsonrpc') == '2.0'
                and 'result' in reply and 'error' not in reply, 'core-unavailable')
        return reply['result']


def default_socket():
    runtime = os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}'
    require(os.path.isabs(runtime), 'core-unavailable')
    path = Path(runtime) / 'herdr-core/default.sock'
    info = path.lstat()
    require(stat.S_ISSOCK(info.st_mode) and info.st_uid == os.getuid(), 'core-unavailable')
    return path


def process_start(pid):
    """Linux boot + start ticks, read only. A diagnostic observation, NOT a
    stable kernel handle, exec generation, or authority to signal a PID.
    Unsupported platforms/missing proc facts are uncertain, not guessed."""
    if not positive(pid):
        return None
    try:
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        line = Path(f'/proc/{pid}/stat').read_text()
        fields = line[line.rindex(')') + 2:].split()
        if int(line.split(' ', 1)[0]) != pid or fields[0] in ('Z', 'X', 'x') or not boot:
            return None
        return dict(boot=boot, ticks=int(fields[19]))
    except (OSError, ValueError, IndexError):
        return None


def labels(k):
    value = k.get('labels')
    require(isinstance(value, dict) and all(isinstance(x, str) for x in value.values()), 'terminal-unavailable')
    return value


def scope(k):
    l = labels(k)
    role = l.get('herdr.role')
    if l.get('herdr.advice') or role in ('helper', 'reviewer'):
        return 'excluded', None, 'helper'
    if role == 'worker' or l.get('herdr.task'):
        return 'worker', l.get('herdr.task.space'), None
    if role == 'feature' or l.get(L.START) or l.get('herdr.feature'):
        return 'feature', l.get('herdr.coordinator.space') or l.get('herdr.space'), None
    if role == 'coordinator' or k.get('template') in ASSISTANT_TEMPLATES:
        return 'assistant', l.get('herdr.coordinator.space') or l.get('herdr.space'), None
    return 'excluded', None, 'unmanaged'


def stable(k):
    """Ownership and process metadata, excluding mutable status/chat content."""
    l = labels(k)
    return (k.get('address'), k.get('created_ms'), k.get('pid'), k.get('state'), k.get('cwd'),
            k.get('template'), k.get('parent'), k.get('die_with_parent'),
            tuple((key, l.get(key)) for key in (*R.BINDING, R.LABEL, R.REMOTE, L.START, FT.LABEL,
                                                'herdr.owner', 'herdr.agent', 'herdr.advice')))


def detail_stamp(k):
    return stable(k), R.stamp(k, k['address'])


def local_rows(core, all=False, filters=None):
    result = core.call('terminal.list', {'all': all, **({'labels': filters} if filters else {})})
    rows = result.get('terminals') if isinstance(result, dict) else None
    require(isinstance(rows, list) and len(rows) <= MAX_TERMINALS, 'incomplete-list')
    if all:
        require(result.get('hidden_finished') == 0, 'incomplete-list')
    local, foreign = {}, 0
    for k in rows:
        addr = k.get('address') if isinstance(k, dict) else None
        if isinstance(addr, str) and '/' in addr:
            # Never resolve a route alias to its bare terminal. A linked peer
            # has its own independent inventory, including offline/unknown.
            foreign += 1
            continue
        require(F.bare(addr) and addr not in local, 'incomplete-list')
        labels(k)
        local[addr] = k
    return local, foreign


def get(core, addr):
    require(F.bare(addr), 'terminal-unavailable')
    k = core.call('terminal.get', {'terminal': addr})
    require(isinstance(k, dict) and k.get('address') == addr, 'terminal-unavailable')
    labels(k)
    return k


def local_spaces(core, root):
    native = core.call('doc.get', {'name': 'herdr-app'})
    web = core.call('doc.get', {'name': 'shepherdr'})
    shared = F.load(root / 'shared.json', {})
    require(isinstance(shared, dict), 'unverified-space')
    sets = []
    for doc in (native, web):
        require(isinstance(doc, dict) and type(doc.get('version')) is int, 'unverified-space')
        value = doc.get('value')
        if value is None and doc['version'] == 0:
            value = {}
        require(isinstance(value, dict), 'unverified-space')
        spaces = value.get('spaces', [])
        require(isinstance(spaces, list) and all(isinstance(s, dict) for s in spaces), 'unverified-space')
        sets.append([s for s in spaces if not s.get('machine') and F.bare(s.get('id'))])
    # Owner-local only. The web document may live on a different server; do
    # not fetch that document, infer its routes, or adopt an absent owner.
    return native, web, shared, sets


def owned_space(spaces, space):
    found = [(kind, s) for kind, rows in zip(('native', 'service'), spaces) for s in rows if s.get('id') == space]
    require(F.bare(space) and len(found) == 1, 'unverified-space')
    return found[0]


def view_in_space(k, space):
    l = labels(k)
    def walk(node):
        if not isinstance(node, dict):
            return False
        content = node.get('content') or {}
        if content.get('terminal') == k['address'] or (content.get('props') or {}).get('terminal') == k['address']:
            return True
        if l.get('herdr.chat') and node.get('id') == l['herdr.chat'] and content.get('mod') == 'chat':
            return True
        return any(walk(x) for x in node.get('children') or [])
    return any(walk(tab.get('root')) for tab in space.get('tabs') or [])


def verify_assistant(k, owner, sp, documents, rec):
    l = labels(k)
    require(l.get('herdr.role') in ('coordinator', None, '') and not l.get('herdr.task') and not l.get('herdr.feature')
            and not l.get('herdr.task.space') and {l[x] for x in ('herdr.space', 'herdr.coordinator.space') if l.get(x)} == {sp}, 'unverified-space')
    typ, space = owned_space(documents[3], sp)
    w = documents[1].get('value') or {}
    slot = l.get('herdr.chat.slot')
    slots = [d.get('coordinator.slots', {}).get(slot) for d in (documents[2], w) if isinstance(d.get('coordinator.slots', {}), dict)]
    slots = [s for s in slots if s is not None]
    slot_ok = (F.bare(slot) and l.get('herdr.chat.origin') == 'slot:' + slot and bool(slots)
               and all(isinstance(s, dict) and s.get('space') == sp and not s.get('feature') and s.get('folder') == k['cwd'] for s in slots))
    # A linked native Assistant may be opened from a different controller's
    # slot. Require its accepted owner-local remote recovery proof, not the
    # controller's route or a view label alone. Legacy templates need a view
    # or slot in the saved owner space. Service-owned rows have no tab/slot.
    remote_ok = (F.bare(slot) and l.get('herdr.chat.origin') == 'slot:' + slot and l.get(R.REMOTE) == owner
                 and rec.get('core') == owner and not slots and l.get('herdr.role') == 'coordinator')
    require((typ == 'native' and (slot_ok or remote_ok or (not slots and view_in_space(k, space)))) or
            (typ == 'service' and l.get('herdr.role') == 'coordinator' and space.get('folder') == k['cwd']), 'unverified-space')


def capture(k, owner):
    try:
        rec = R.capture_remote(k, owner)
        require(R.session_for(k,rec['kind']) == (rec['session'], rec['log']), 'unverified-session')
        return rec
    except (base.Fail, OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise Unknown('unverified-session') from exc


def account(rec):
    return L.default_account(rec['kind'], rec['argv'])


def saved_matches(k, rec):
    saved = R.read_record(k)
    require(saved and not saved.get('how') and all(saved.get(key) == rec[key] for key in ('kind', 'session', 'log', 'argv', 'cwd', 'pid')), 'unverified-session')
    if saved.get('core') or labels(k).get(R.REMOTE):
        require(all(saved.get(key) == rec[key] for key in ('core', 'owner', 'created', 'agent_pid')), 'unverified-session')
    return saved


def native_candidate(core, owner, row, request):
    # Same two history filters as the accepted Feature session resolver. Do
    # not adopt an ambiguous historic claim, and do not take a writer lock.
    found = {}
    for label, value in (('herdr.feature', row['id']), ('herdr.chat.slot', 'feature-' + row['id'])):
        rows, _ = local_rows(core, all=True, filters={label: value})
        for addr in rows:
            k = get(core, addr)
            l = labels(k)
            if l.get('herdr.task') and l.get('herdr.chat.slot') != 'feature-' + row['id']:
                continue
            found[addr] = k
    return S.validate_owned(owner, row, request, list(found.values()))


def verify_feature(core, owner, k, sp, root, records, rec):
    l = labels(k)
    try:
        row = F.lookup(records, l.get('herdr.feature'), sp)
        require(row.get('terminal') == k['address'] and row.get('folder') == k['cwd'] and row.get('session') == rec['session']
                and row.get('kind') == rec['kind'] and (row.get('home') == account(rec) or rec['kind'] == 'claude' and not row.get('home')), 'unverified-feature')
        if row.get('creation'):
            request = row['launch']['request']
            S.sync_locked(root, records, owner, row, request, R.stamp(k, k['address']), check_only=True,
                          observe=lambda: native_candidate(core, owner, row, request))
        else:
            require(FT.legacy_candidate(k, k['address'], sp, row['id']), 'unverified-feature')
        return row['id']
    except (F.CatalogError, base.Fail, OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise Unknown('unverified-feature') from exc


def task_record(key):
    # Reuse the accepted canonical task lookup (never a bare task ref or the
    # selected folder). Read its list too for the durable project/worktree.
    task = FT.recorded_task(key)
    require(task is not None, 'unverified-task')
    d = store.read_list(os.path.join(store.STORE, key.rsplit('#', 1)[0] + '.json'))
    require(store.is_task_list(d) and [t for t in d['tasks'] if str(t.get('id')) == key.rsplit('#', 1)[1]] == [task], 'unverified-task')
    return task, d['folder']


def recorded_claims(records, listed):
    """Reverse hints catch a managed address whose role labels were lost.
    Never adopt it from a historical address; only mark the contradiction.
    The canonical key and exact record are still verified by task_record.
    """
    hints = {}
    def add(addr, role, key):
        if F.bare(addr) and addr in listed:
            hints.setdefault(addr, []).append((role, key))
    for row in records.values():
        if F.bare(row.get('space')):
            add(row.get('terminal'), 'feature', row['id'])
    try:
        folder = Path(store.STORE)
        try:
            paths = sorted(p for p in folder.iterdir() if p.name.endswith('.json'))
        except FileNotFoundError:
            paths = []
        require(len(paths) <= MAX_TASK_LISTS, 'unverified-store')
        for path in paths:
            # Atomic writers replace files; a vanished/malformed list is
            # uncertainty, not evidence that it contained no workers.
            with path.open() as stream:
                d = json.load(stream)
            if not store.is_task_list(d):
                continue
            slug = path.stem
            require(d.get('slug', slug) == slug and re.fullmatch(r'[^/\\#]+', slug) and slug not in ('.', '..'), 'unverified-store')
            for task in d['tasks']:
                require(re.fullmatch(r'[1-9][0-9]*', str(task.get('id'))), 'unverified-store')
                for a in task.get('agents') or []:
                    add(a.get('address'), 'worker', f"{slug}#{task['id']}")
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        raise Unknown('unverified-store') from exc
    return hints


def verify_worker(k, owner, sp, records, rec, task, folder):
    l = labels(k)
    key = l.get('herdr.task')
    require(l.get('herdr.role') == 'worker' and F.bare(sp) and task.get('space') == sp
            and not l.get('herdr.space') and not l.get('herdr.coordinator.space')
            and FT.task_worker(k, task, key), 'unverified-task')
    found = [a for a in task.get('agents') or [] if a.get('address') == k['address']]
    require(len(found) == 1 and not any(a.get('address') == k['address'] for a in task.get('reviewers') or []), 'unverified-task')
    a = found[0]
    require((a.get('parent') or '') == (l.get('herdr.owner') or '') == (k.get('parent') or '')
            and not any(x.get('address') == k.get('parent') for x in task.get('agents') or [])
            and positive(a.get('at')) and k['created_ms'] <= a['at'], 'unverified-task')
    expected_folder = task.get('worktree') if task.get('mode') == 'worktree' else folder
    require(expected_folder == k['cwd'] and a.get('agent') == rec['kind'] and l.get('herdr.agent') == rec['kind']
            and a.get('session') == rec['session'] and a.get('log') == rec['log'] and a.get('argv')
            and agent_key(a['argv']) == rec['kind'] and
            (R.account_identity(a['argv'],a.get('log'))==R.account_identity(rec['argv'],rec.get('log'))
             if R.registry_marked(a['argv']) or R.registry_marked(rec['argv'])
             else rec['kind'] != 'codex' or codex_home(a['argv']) == account(rec)), 'unverified-task')
    if task.get('feature'):
        row = F.lookup(records, task['feature'], sp)
        expected = task.get(FT.BINDING)
        # Durable binding only: an already-recorded Worker does not require
        # its parent to be running, and does not rebind to another Feature.
        require((row.get('creation') and expected and FT.binding(row, owner) == expected) or
                (not row.get('creation') and expected is None), 'unverified-task')
    return key


def row_result(address, role=None, space=None, state='uncertain', code=None):
    return dict(address=address, role=role, space=space if F.bare(space) else None, state=state,
                reasons=[dict(code=code, reason=REASONS[code])] if code else [])


def uncertain(row, code):
    if row['state'] != 'excluded':
        row['state'] = 'uncertain'
        if code not in [r['code'] for r in row['reasons']]:
            row['reasons'].append(dict(code=code, reason=REASONS[code]))


def instance(k):
    st = R.stamp(k, k['address'])
    require(all(positive(st[x]) for x in ('created', 'pid', 'foreground')) and st['kind'] and st['cwd'] == st['folder'], 'unknown-foreground')
    start, fg = process_start(st['pid']), process_start(st['foreground'])
    require(start and fg and start['boot'] == fg['boot'], 'unverified-process')
    return dict(createdMs=st['created'], rootPid=st['pid'], foregroundPid=st['foreground'], rootStart=start, foregroundStart=fg)


def verify_space_claim(k, space, documents):
    typ, saved = owned_space(documents[3], space)
    slot = labels(k).get('herdr.chat.slot')
    slots = [d.get('coordinator.slots', {}).get(slot) for d in (documents[2], documents[1].get('value') or {})
             if isinstance(d.get('coordinator.slots', {}), dict)]
    return dict(kind=typ, space={k:saved.get(k) for k in ('id','folder')},
                slots=[{k:s.get(k) for k in ('space','folder','feature')} if isinstance(s,dict) else s for s in slots])


def worker_claim(task, folder, addr):
    return dict(folder=folder, task={key: task.get(key) for key in
                ('id', 'space', 'mode', 'worktree', 'feature', FT.BINDING, 'approval_mode', 'state')},
                agent={k:next(a for a in task['agents'] if a['address'] == addr).get(k)
                       for k in ('address','at','agent','argv','session','log','parent')})


def feature_claim(row):
    fields = ('id','space','folder','creation','terminal','session','home','kind','log','argv','sessionOwner','rebootSuccessors','status')
    launch = row.get('launch') or {}
    return {**{k:row.get(k) for k in fields},'launch':{k:launch.get(k) for k in
            ('version','request','receipt','reportedTerminal','kind','home','folder','initialSent','invalidReceipt','state')}}


def inspect(core, expected_owner, root, *, proofs=None):
    """Caller supplies an already-connected owner-local read adapter. No
    durable locks, labels, setting changes or process operations are taken."""
    report = dict(version=VERSION, owner=None, capability=capability(), complete=False,
                  observedAt=base.now(), counts=None, linkedRowsOmitted=None, rows=[], reasons=[])
    try:
        hello = core.call('hello', {'generation': GENERATION, 'framed': False})
        schema = core.call('rpc.discover')
        report['capability'] = cap = capability(hello, schema)
        if proofs is not None:
            proofs.clear()
            proofs['negotiation'] = (hello, schema)
        require(cap['code'] != 'core-schema-unverified', 'core-schema-unverified')
        owner = hello['core']['id']
        require(F.bare(owner) and owner == expected_owner == F.owner_id(), 'owner-mismatch')
        status = core.call('server.status')
        require(status['core']['id'] == owner and status['version'] == hello['version'], 'owner-mismatch')
        start = process_start(status.get('pid'))
        report['owner'] = dict(core=owner, session='default', protocolGeneration=hello['generation'],
                               coreVersion=hello['version'], process=dict(pid=status.get('pid'), start=start))
        require(start, 'unverified-process')
        listed, foreign = local_rows(core)
        require(type(status.get('live')) is int and status['live'] == len(listed), 'incomplete-list')
        report['linkedRowsOmitted'] = foreign
        documents = local_spaces(core, root)
        records = F.rows(root)
        claimed = recorded_claims(records, listed)
        observations, task_records, provider = {}, {}, {}
        for addr, summary in sorted(listed.items()):
            role, space, exclusion = scope(summary)
            row = row_result(addr, role if not exclusion else None, space)
            report['rows'].append(row)
            try:
                k = get(core, addr)
                require(stable(k) == stable(summary), 'terminal-changed')
                observations[addr] = detail_stamp(k)
                hints = claimed.get(addr, [])
                if hints:
                    l = labels(k)
                    match = (role, l.get('herdr.task') if role == 'worker' else l.get('herdr.feature'))
                    if hints != [match]:
                        row['recordClaims'] = [dict(role=r, key=key) for r, key in hints]
                        raise Unknown('unverified-task' if any(r == 'worker' for r, _ in hints) else 'unverified-feature')
                if exclusion:
                    row.update(state='excluded', reasons=[dict(code=exclusion, reason=REASONS[exclusion])])
                    continue
                if k.get('state') != 'live':
                    raise Unknown('not-live')
                fg = k.get('foreground') or {}
                if fg.get('name') in base.SHELLS:
                    raise Unknown('retained-shell')
                inst = instance(k)
                row['observation'] = inst
                kind = R.foreground_kind(k)
                row['kind'] = kind
                word = (k.get('status') or {}).get('state')
                row['status'] = word if word in ('idle', 'working', 'done', 'blocked', 'error') else None
                require(labels(k).get(R.REMOTE) in (None, '', owner), 'owner-mismatch')
                require(F.bare(space), 'unverified-space')
                owned_space(documents[3], space)
                rec = capture(k, owner)
                if role == 'assistant':
                    saved = saved_matches(k, rec)
                    verify_assistant(k, owner, space, documents, saved)
                elif role == 'feature':
                    row['feature'] = verify_feature(core, owner, k, space, root, records, rec)
                else:
                    key = labels(k).get('herdr.task')
                    task, folder = task_record(key)
                    task_records[key] = (task, folder)
                    row['task'] = verify_worker(k, owner, space, records, rec, task, folder)
                    if task.get('feature'):
                        row['feature'] = task['feature']
                # No argv, log, message, auth or home paths leave the owner.
                # Account is a correlation label only, not an action token.
                row.update(session=rec['session'], account=hashlib.sha256((kind + '\0' + os.path.realpath(account(rec))).encode()).hexdigest(),
                           state='managed')
                provider[addr] = (rec['session'], rec['log'], kind)
                if proofs is not None:
                    # Private owner evidence only. Include stable role claims,
                    # not mutable progress or status words. Nothing here is a
                    # core-minted execution token.
                    claim = (verify_space_claim(k, space, documents) if role == 'assistant'
                             else feature_claim(records[row['feature']]) if role == 'feature'
                             else worker_claim(task, folder, addr))
                    proofs[addr] = dict(record=rec, stamp=detail_stamp(k), claim=claim,
                                       labels={key: labels(k).get(key) for key in (*R.BINDING, R.REMOTE, L.START, FT.LABEL,
                                                'herdr.owner', 'herdr.agent', 'herdr.advice', 'herdr.approval.mode')},
                                       parent=k.get('parent'), dependent=k.get('die_with_parent'), template=k.get('template'),
                                       name=k.get('name'))
                require(detail_stamp(get(core, addr)) == observations[addr] and instance(k) == inst, 'terminal-changed')
            except Unknown as exc:
                uncertain(row, exc.code)
            except (base.Fail, F.CatalogError, OSError, ValueError, KeyError, TypeError, AttributeError):
                uncertain(row, 'terminal-unavailable')
        # Role uniqueness includes uncertain/stale claimants. Process and
        # session duplication can never be resolved by selecting the first.
        for row in report['rows']:
            if row['state'] == 'excluded':
                continue
            claim = listed[row['address']]
            role, sp = row['role'], row['space']
            peers = [x for x in report['rows'] if x is not row and x['state'] != 'excluded']
            pids = set(p for p in (claim.get('pid'), observations.get(row['address'], (None, {}))[1].get('foreground')) if positive(p))
            duplicate_pid = any(pids.intersection((listed[a].get('pid'), stamp[1].get('foreground')))
                                for a, stamp in observations.items() if a != row['address'])
            if any((role == 'assistant' and x['role'] == role and x['space'] == sp) or
                   (role == 'feature' and x['role'] == role and labels(listed[x['address']]).get('herdr.feature') == labels(claim).get('herdr.feature')) or
                   (row.get('session') and row.get('session') == x.get('session') and row.get('account') == x.get('account'))
                   for x in peers) or duplicate_pid:
                uncertain(row, 'duplicate-identity')
            # The core documents die_with_parent; missing proof is not safe.
            children = [a for a, x in listed.items() if x.get('state') == 'live' and x.get('parent') == row['address'] and x.get('die_with_parent') is not False]
            if children or claim.get('parent') and claim.get('die_with_parent') is not False:
                row['dependentChildren'] = children
                uncertain(row, 'dependent-child')
        # Re-read the source population, records, provider and process facts.
        # These comparisons make a useful snapshot; they cannot close the
        # race between observation and a later operation, even owner-local.
        final, foreign_after = local_rows(core)
        require({a:stable(k) for a,k in final.items()} == {a:stable(k) for a,k in listed.items()} and foreign == foreign_after
                and local_spaces(core, root) == documents and F.rows(root) == records
                and recorded_claims(records, final) == claimed
                and all(task_record(key) == val for key,val in task_records.items()), 'inventory-changed')
        for row in report['rows']:
            if row['state'] == 'managed':
                addr = row['address']
                try:
                    k = get(core, addr)
                    sid, log, kind = provider[addr]
                    require(detail_stamp(k) == observations[addr] and instance(k) == row['observation'] and
                            R.session_for(k,kind) == (sid, log), 'terminal-changed')
                    word = (k.get('status') or {}).get('state')
                    row['status'] = word if word in ('idle', 'working', 'done', 'blocked', 'error') else None
                except (Unknown, base.Fail, OSError, ValueError, KeyError, TypeError, AttributeError):
                    uncertain(row, 'terminal-changed')
        after = core.call('server.status')
        require(after['core']['id'] == owner == F.owner_id() and after['version'] == hello['version'] and after['pid'] == status['pid']
                and after['live'] == status['live'] and after['uptime_ms'] >= status['uptime_ms'] and process_start(after['pid']) == start, 'inventory-changed')
        report['complete'] = all(r['state'] != 'uncertain' for r in report['rows'])
        report['counts'] = counts(report['rows'])
    except (Unknown, base.Fail, F.CatalogError, OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        code = exc.code if isinstance(exc, Unknown) else 'core-unavailable'
        report['reasons'].append(dict(code=code, reason=REASONS[code]))
        for row in report['rows']:
            uncertain(row, 'inventory-changed')
        # Partial rows are useful, but null counts must not be read as zero.
        report['counts'] = None
    return report


def counts(rows):
    return {**{role: sum(r['state'] == 'managed' and r['role'] == role for r in rows) for role in ('assistant', 'feature', 'worker')},
            **{state: sum(r['state'] == state for r in rows) for state in ('uncertain', 'excluded')}}


def unavailable(code):
    return dict(version=VERSION, owner=None, capability=capability(), complete=False, observedAt=base.now(),
                counts=None, linkedRowsOmitted=None, rows=[], reasons=[dict(code=code, reason=REASONS[code])])


def cli(argv):
    p = argparse.ArgumentParser(prog='herdr-task reboot-inventory', description='Read managed-agent observations on this owner core. No controls are available.')
    p.add_argument('--owner', help='Expected owner core ID (required for a linked caller)')
    p.add_argument('--protocol', type=int, choices=[VERSION], default=VERSION)
    p.add_argument('--json', action='store_true', help='JSON report (also the default)')
    args = p.parse_args(argv)
    try:
        require(not base.not_real(), 'owner-mismatch')
        require(base.WHERE.layout() <= base.layout.LAYOUT, 'unverified-store')
        owner = F.owner_id()
        require(F.bare(owner) and (args.owner is None or args.owner == owner), 'owner-mismatch')
        with OwnerCore(default_socket()) as core:
            report = inspect(core, owner, F.app_home())
    except (Unknown, F.CatalogError, OSError, ValueError, TypeError) as exc:
        report = unavailable(exc.code if isinstance(exc, Unknown) else 'core-unavailable')
    print(json.dumps(report, ensure_ascii=False))
    return 0 if report['owner'] and report['counts'] is not None else 1
