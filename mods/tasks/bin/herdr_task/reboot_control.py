"""Stage 3 owner preparation journal. No route resolution or implicit install.

RED is an explicitly confirmed best-effort *terminal* stop on the supported
core contract, not an exact-instance atomic primitive. Cooperative requests
have separate one-shot delivery receipts. Saved handoffs remain reported and
process exits remain observed; neither is inferred from message delivery.
"""
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

from . import admission as A, base, features as F, reboot as B, revive as R, feature_tasks as FT

VERSION = 1
RED = 'best-effort-terminal-stop'
YELLOW = 'manual-checkpoint'
RISK = 'abrupt-work-loss-and-non-atomic-terminal-stop'
GUIDANCE = ('Request a safe stopping point and saved progress/handoff using the project conventions. '
            'Ask for remaining work, blockers and child status, then pause new work. Do not force a commit, push, '
            'permission answer or process exit, or send into a shell. Delivery and checkpoint acknowledgement are not Task Ready, Done or proof of exit.')
LIMIT = 1000
STATES = ('requested', 'checkpointing', 'acknowledged', 'exiting', 'verified-stopped', 'unknown', 'failed')
FAIL = (B.Unknown, base.Fail, F.CatalogError, OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.SubprocessError)


def require(condition, message):
    if not condition:
        raise A.Refused(message)


def canonical(value):
    return json.loads(json.dumps(value, sort_keys=True, allow_nan=False))


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def identity(value):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{64}', value) is not None


def best_effort(hello=None, schema=None):
    # Only the reviewed public 0.1.21 contract (SHEP-98). An advertised name
    # alone, another generation/version, or a changed parameter list is not
    # validation of terminal.stop semantics. Never infer exact atomicity.
    available = False
    try:
        methods = [m for m in schema['methods'] if m['name'] == 'terminal.kill']
        available = (B.capability(hello, schema)['code'] == 'no-verified-exact-instance-contract'
                     and hello['version'] == '0.1.21' and 'terminal.kill' in hello['methods']
                     and len(methods) == 1 and sorted(p['name'] for p in methods[0]['params']) == ['caller', 'terminal'])
    except (KeyError, ValueError, TypeError, AttributeError):
        pass
    return dict(version=VERSION, mode=RED, available=available, atomic=False, risk=RISK,
                reason='Terminal stop can interrupt work or affect the foreground job. A replacement can race the final check.'
                if available else 'No reviewed compatible owner terminal-stop contract.')


class StopCore(B.OwnerCore):
    """Only this private action adapter adds the documented bare-address stop.
    The inventory adapter still cannot issue mutations through call()."""
    def __init__(self,path):
        super().__init__(path)
        self.path = str(path)

    def launch(self, args):
        # The explicit resume passes only the owner-generated existing run
        # adapter, bound to this verified socket. No user argv or shell paste.
        require(args[:4] == ['hc','run','--bg','--json'], 'Invalid owner resume launch.')
        env = {**R.without_caller(), 'HC_SOCKET': self.path, 'HC_SESSION':'default'}
        for key in ('HC_TERMINAL_SOCKET','HC_SCOPE'):
            env.pop(key,None)
        base.guard(args)
        result = subprocess.run(args,env=env,capture_output=True,text=True,timeout=30)
        require(result.returncode == 0, 'The exact resume launch receipt is unknown.')
        return json.loads(result.stdout)

    def stop(self, address):
        require(isinstance(address, str) and re.fullmatch(r't[0-9a-z]+', address), 'Not a bare terminal ID.')
        return self._request('terminal.kill', {'terminal': address})

    def send_handoff(self, address, text, condition):
        require(isinstance(address, str) and re.fullmatch(r't[0-9a-z]+', address)
                and isinstance(text, str) and 0 < len(text) <= 4096 and condition in ('idle', 'working'),
                'Invalid cooperative agent-message request.')
        # Same owner socket as observation, no caller, force, shell input,
        # process exit, fallback, or retry. The condition is not a PID fence.
        return self._request('terminal.send', {'terminal': address, 'text': text, 'if': condition})


def stable_stamp(stamp):
    value = canonical(stamp)
    # The capture-only scheduler can refresh working/cutoff metadata while
    # held. These do not identify a different provider. Keep all other saved
    # claim fields, including any in-flight recovery marker.
    for pair in value[-1]:
        if pair[0] == R.LABEL and pair[1]:
            rec = json.loads(pair[1])
            if isinstance(rec,dict):
                for k in ('working','admissionObserved'):
                    rec.pop(k,None)
                pair[1] = rec
    return value


def detailed(k):
    stable, stamp = B.detail_stamp(k)
    return [stable_stamp(stable),canonical(stamp)]


def proof_value(proof):
    value = canonical(proof)
    value['record'].pop('working', None)  # a turn is not an execution generation
    if 'stamp' in value:
        value['stamp'][0] = stable_stamp(value['stamp'][0])
    return value


def observe(core, owner, root):
    from . import reboot_handoff as H
    proofs = {}
    report = B.inspect(core, owner, root, proofs=proofs)
    cap = best_effort(*proofs.get('negotiation', (None, None)))
    report['handoffCapability'] = H.capability(*proofs.get('negotiation', (None, None)))
    targets = {}
    for row in report['rows']:
        if row['state'] == 'managed' and report['counts'] is not None:
            require(re.fullmatch(r't[0-9a-z]+',row['address']), 'The owner did not provide a bare terminal ID.')
            proof = proof_value(proofs[row['address']])
            # Include owner/core process, role, account, logical session,
            # generation, binding and durable claim; the hash is only our
            # confirmation identity, not a core action fence.
            info = {key: value for key, value in row.items() if key not in ('status', 'reasons', 'state')}
            ident = digest([report['owner'], info, proof])
            targets[ident] = dict(identity=ident, info=info, proof=proof, state='requested', dispatch='none',
                                  checkpoint=None, stopped=None, resume='pending', agentStatus=row.get('status'))
    return report, cap, targets


def unknown_rows(report):
    return [r for r in report['rows'] if r['state'] == 'uncertain']


def operation(d, payload, active=False):
    op = payload.get('operation')
    plan = payload.get('plan')
    require(A.identifier(op) and F.bare(plan), 'Supply the exact preparation operation and plan.')
    p = d.get('rebootPlans', {}).get(plan)
    require(p and p['operation'] == op and p['owner']['core'] == d['owner'], 'No matching owner preparation plan.')
    if active:
        require(d['hold'] and d['hold']['operation'] == op and not d['hold']['cancelled']
                and p['epoch'] == d['epoch'] and d.get('rebootPlan') == plan, 'The exact active hold or plan changed.')
    return p


def target(p, payload):
    t = payload.get('target')
    require(identity(t) and t in p['targets'], 'The exact frozen target is not in this plan.')
    return p['targets'][t]


def valid_history(d):
    try:
        plans = d['rebootPlans']
        if not isinstance(plans, dict) or len(plans) > LIMIT or d['rebootPlan'] not in plans:
            return False
        for key, p in plans.items():
            if (not F.bare(key) or p['plan'] != key or not A.identifier(p['operation'])
                    or not isinstance(p['owner'],dict) or p['owner']['core'] != d['owner']
                    or type(p['epoch']) is not int or p['epoch'] > d['epoch'] or p['mode'] not in (RED,YELLOW)
                    or type(p['drift']) is not bool or not isinstance(p['targets'],dict) or len(p['targets']) > LIMIT
                    or not isinstance(p['uncertain'],list)):
                return False
            for i, t in p['targets'].items():
                if (not identity(i) or t['identity'] != i or t['state'] not in STATES
                        or t['dispatch'] not in ('none','attempted','receipted','uncertain','not-dispatched')
                        or digest([p['owner'],t['info'],t['proof']]) != i
                        or t['state'] == 'verified-stopped' and not isinstance(t['stopped'],dict)
                        or t['resume'] != 'pending' and (not isinstance(t['resume'],dict) or t['resume'].get('state') not in ('dispatching','unknown','verified'))):
                    return False
                if 'handoff' in t:
                    from . import reboot_handoff as H
                    if not isinstance(t['handoff'], dict) or t['handoff'].get('state') not in H.STATES:
                        return False
        c = d['claim']
        return not c or c['kind'] not in ('reboot-stop','reboot-resume') or c['plan'] in plans and c['token'] in plans[c['plan']]['targets']
    except (KeyError, TypeError, ValueError, AttributeError):
        return False


def public(p):
    # Owner-only provider evidence stays in the admission journal. Don't leak
    # argv, cwd, log files, saved account homes, task records or view claims.
    def row(t):
        value = {k:v for k,v in t.items() if k != 'proof'}
        if isinstance(value['resume'],dict):
            value['resume'] = {k:v for k,v in value['resume'].items() if k != 'labels'}
        return value
    return {**{k:v for k,v in p.items() if k != 'targets'}, 'targets':[row(t) for t in p['targets'].values()]}


def prior_unknowns(p,d):
    # Reconfirming a changed plan is not a declaration that an earlier
    # unobserved exit succeeded. Within one hold retain that uncertainty.
    return sorted({t['identity'] for old in d.get('rebootPlans',{}).values()
                   if old['operation']==p['operation'] and old['epoch']==p['epoch'] and old['plan']!=p['plan']
                   for t in old['targets'].values() if t['state']=='unknown' and
                   not any(same_instance(t,current) and current['state']=='verified-stopped' for current in p['targets'].values())})


def prior_uncertain(p,d):
    # Unknown managed candidates from an earlier plan do not become stopped
    # simply because a later live list is empty. A previously exact process
    # observation may be matched to a later verified finish, never guessed.
    return sorted({row['address'] for old in d.get('rebootPlans',{}).values()
                   if old['operation']==p['operation'] and old['epoch']==p['epoch'] and old['plan']!=p['plan']
                   for row in old['uncertain'] if not any(row.get('observation') and
                       row['address']==t['info']['address'] and row['observation']==t['info']['observation'] and
                       t['state']=='verified-stopped' for t in p['targets'].values())})


def ready(p, d, report):
    try:
        pending = A.pending_restarts(d['owner'])
    except A.Refused:
        return False
    return bool(d['hold'] and not d['hold']['cancelled'] and d['hold']['operation'] == p['operation']
                and d.get('rebootPlan') == p['plan'] and d['epoch'] == p['epoch'] and not d['claim'] and not A.launch_attempts(d) and not pending
                and not p['drift'] and not prior_unknowns(p,d) and not prior_uncertain(p,d) and (p['mode'] != RED or p['confirmation'] is not None)
                and report['owner'] == p['owner'] and report['complete']
                and all(report['counts'][r] == 0 for r in ('assistant', 'feature', 'worker', 'uncertain'))
                and not any(row['state'] == 'excluded' and any(reason['code'] == 'helper' for reason in row['reasons']) for row in report['rows'])
                and all(t['state'] == 'verified-stopped' for t in p['targets'].values()))


def response(p, d, report=None):
    # Never persist a ready=true claim across an owner restart/disconnect.
    admission = A.report(d)
    return dict(owner=d['owner'], plan=public(p), priorUnknown=prior_unknowns(p,d), priorUncertain=prior_uncertain(p,d), hold=d['hold'], epoch=d['epoch'], claim=d['claim'], pendingRestarts=admission['pendingRestarts'],
                attempts=admission['attempts'], admissionDrained=admission['admissionDrained'], restartRecoveryError=admission.get('restartRecoveryError'),
                ready=ready(p, d, report) if report else False, observation=report,
                exactCapability=p['exactCapability'], checkpointCapability=False,
                handoffCapability=p.get('handoffCapability', {'available': False, 'atomic': False,
                    'reason': 'This older plan did not verify a cooperative delivery route. Refresh the preparation.'}), guidance=GUIDANCE)


def freeze(core, owner, root, payload):
    op, plan, mode = (payload.get(k) for k in ('operation', 'plan', 'mode'))
    require(A.identifier(op) and F.bare(plan) and mode in (RED, YELLOW), 'Invalid preparation plan.')
    with A.executing():
        with A.transaction(owner) as (_, d):
            hold = d['hold']
            require(hold and hold['operation'] == op and not hold['cancelled'] and (mode == YELLOW or not d['claim']), 'Pause new starts before freezing preparation targets.')
            require(mode == YELLOW or not A.pending_restarts(owner), 'Inspect pending Restart recovery attempts before force-stopping reboot targets.')
            existing = d.get('rebootPlans', {}).get(plan)
            if existing:
                require(existing['operation'] == op and existing['epoch'] == d['epoch'] and existing['mode'] == mode,
                        'This plan ID was already used.')
                return response(existing, d)
            require(len(d.get('rebootPlans', {})) < LIMIT, 'Preparation history limit reached. Retain the existing evidence.')
            rev = d['revision']
        report, cap, targets = observe(core, owner, root)
        require(report['owner'] and report['counts'] is not None, 'Cannot freeze an unavailable or changing owner inventory.')
        require(mode != RED or cap['available'], cap['reason'])
        # Refuse any previously attempted instance even on a later plan. A
        # failed/lost receipt cannot be made safe by a new operation ID.
        with A.transaction(owner) as (directory, d):
            require(d['revision'] == rev, 'Admission changed while freezing. Refresh.')
            require(mode == YELLOW or not A.pending_restarts(owner), 'Restart recovery changed while freezing. Refresh.')
            previous = d.get('rebootPlans', {})
            attempted = [t for p in previous.values() for t in p['targets'].values() if t['dispatch'] in ('attempted', 'receipted', 'uncertain')]
            require(not any(same_instance(t, old) for t in targets.values() for old in attempted),
                    'A previous stop attempt still matches this instance. Observe it; never retry an uncertain call.')
            p = dict(operation=op, plan=plan, owner=report['owner'], epoch=d['epoch'], mode=mode, at=base.now(),
                     capability=cap, exactCapability=report['capability'], targets=targets, uncertain=unknown_rows(report), counts=report['counts'],
                     handoffCapability=report['handoffCapability'],
                     excluded=[r for r in report['rows'] if r['state'] == 'excluded' and
                               any(reason['code'] == 'helper' for reason in r['reasons'])],
                     confirmation=None, drift=False, reason=None)
            d.setdefault('rebootPlans', {})[plan] = p
            d['rebootPlan'] = plan
            A.write(directory, d)
            return response(p, d, report)


def same_instance(t, old):
    # Role/claim labels may have changed since a call. Don't allow the same
    # observed live terminal/foreground to be submitted under a new hash.
    a, b = t['info'], old['info']
    return a['address'] == b['address'] and a['observation'] == b['observation']


def confirmation(value, p):
    # Freeze the entire selected owner scope (including known unreachable
    # owners with null target sets). Controller must verify every other owner;
    # this owner never delegates actions or trusts another owner's proof.
    require(isinstance(value, dict) and set(value) == {'operation', 'scope', 'count', 'risk'}
            and value['operation'] == p['operation'] and value['risk'] == RISK
            and type(value['count']) is int and isinstance(value['scope'], list) and 0 < len(value['scope']) <= LIMIT,
            'Confirm the frozen machine scope, exact identities, count and abrupt/non-atomic risk.')
    scope, n = {}, 0
    for entry in value['scope']:
        require(isinstance(entry, dict) and set(entry) == {'owner', 'plan', 'targets'} and F.bare(entry['owner'])
                and entry['owner'] not in scope, 'Invalid or duplicate owner in the frozen scope.')
        ids = entry['targets']
        if ids is None:
            require(entry['plan'] is None, 'An unreachable owner has unknown targets, not zero.')
        else:
            require(A.identifier(entry['plan']) and isinstance(ids, list) and len(ids) <= LIMIT
                    and all(identity(i) for i in ids) and len(set(ids)) == len(ids), 'Invalid frozen target identities.')
            n += len(ids)
        scope[entry['owner']] = entry
    own = scope.get(p['owner']['core'])
    require(n == value['count'] and own and own['plan'] == p['plan'] and own['targets'] is not None
            and set(own['targets']) == set(p['targets']), 'Confirmed scope or complete target identity set/count changed.')
    return canonical(value)


def current_matches(p, report, new):
    # A finished target is removed from the live inventory, never replaced
    # by another target. Any other disappearance/arrival/drift is a new plan.
    expected = {i for i, t in p['targets'].items() if t['state'] != 'verified-stopped'}
    return (report['owner'] == p['owner'] and report['counts'] is not None
            and set(new) == expected and unknown_rows(report) == p['uncertain'])


def check_owner(core, owner, live=None):
    status = core.call('server.status')
    return (status['core']['id'] == owner['core'] == F.owner_id() and status['version'] == owner['coreVersion']
            and status['pid'] == owner['process']['pid'] and B.process_start(status['pid']) == owner['process']['start']
            and (live is None or status.get('live') == live))


def final_check(core, p, t, root):
    """Last strict read on the SAME verified connection, after journal fsync.
    A final check cannot close the residual core check-to-stop race."""
    info, proof = t['info'], t['proof']
    addr = info['address']
    listed, _ = B.local_rows(core)
    require(addr in listed and all(x.get('parent') != addr or x.get('die_with_parent') is False for x in listed.values()),
            'Terminal or dependent child changed before stop.')
    k = B.get(core, addr)
    require(detailed(k) == proof['stamp'] and B.instance(k) == info['observation']
            and (not k.get('parent') or k.get('die_with_parent') is False), 'Terminal instance or role changed before stop.')
    rec = B.capture(k, p['owner']['core'])
    require(proof_value({'record': rec})['record'] == proof['record'], 'Provider session/account changed before stop.')
    # Recheck the durable owner claim as well as the process. Task progress
    # can change, but its Worker entry, scope, worktree and policy cannot.
    if info['role'] == 'assistant':
        documents = B.local_spaces(core, root)
        B.verify_assistant(k, p['owner']['core'], info['space'], documents, B.saved_matches(k, rec))
        claim = B.verify_space_claim(k, info['space'], documents)
    elif info['role'] == 'feature':
        records = F.rows(root)
        feature = B.verify_feature(core, p['owner']['core'], k, info['space'], root, records, rec)
        claim = B.feature_claim(records[feature])
    else:
        task, folder = B.task_record(info['task'])
        B.verify_worker(k, p['owner']['core'], info['space'], F.rows(root), rec, task, folder)
        claim = B.worker_claim(task, folder, addr)
    require(canonical(claim) == proof['claim'], 'Durable role claim changed before stop.')
    # Re-read the population after the slower durable/provider checks. This
    # catches observed late replacements or new dependent excluded children.
    listed, _ = B.local_rows(core)
    remaining = [x for x in p['targets'].values() if x['state'] != 'verified-stopped']
    expected = {x['info']['address']:x['proof']['stamp'][0] for x in remaining}
    uncertain = {r['address'] for r in p['uncertain']}
    observed = {a for a,k in listed.items() if not B.scope(k)[2] or a in uncertain}
    require(observed == set(expected) | uncertain and all(stable_stamp(B.stable(listed[a])) == stamp for a,stamp in expected.items())
            and all(x.get('parent') != addr or x.get('die_with_parent') is False for x in listed.values()),
            'The frozen population or dependent child changed before stop.')
    require(check_owner(core, p['owner'], len(listed)), 'Owner core generation or population changed before stop.')
    # Last detail response must still identify the same foreground and role.
    k = B.get(core, addr)
    require(detailed(k) == proof['stamp'] and B.instance(k) == info['observation']
            and R.session_of(k['foreground']['pid'], strict=True, kind=info['kind']) == (info['session'], proof['record']['log']),
            'Terminal or provider changed at final stop check.')


def absent_process(pid, start):
    """Distinguish an absent/exited/reused Linux process from unreadable proc.
    Never use process observations as signal selectors."""
    try:
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        if boot != start['boot'] or not Path('/proc/self/stat').is_file():
            return False
        try:
            line = Path(f'/proc/{pid}/stat').read_text()
        except FileNotFoundError:
            return True
        fields = line[line.rindex(')') + 2:].split()
        return int(line.split(' ', 1)[0]) == pid and (fields[0] in ('Z', 'X', 'x') or int(fields[19]) != start['ticks'])
    except (OSError, ValueError, KeyError, IndexError):
        return False


def finished(core, p, t):
    """Authoritative retained finished record plus observed process exit.
    Missing record, retained shell, new owner, and a receipt are not proof."""
    try:
        info, proof = t['info'], t['proof']
        obs = info['observation']
        if not check_owner(core, p['owner']):
            return None
        k = B.get(core, info['address'])
        if (k.get('state') != 'finished' or k.get('created_ms') != obs['createdMs']
                or k.get('pid') not in (None, obs['rootPid']) or k.get('foreground')
                or k.get('cwd') != proof['record']['cwd'] or k.get('parent') != proof['parent']
                or k.get('die_with_parent') != proof['dependent'] or k.get('template') != proof['template']
                or any(B.labels(k).get(key) != v for key, v in proof['labels'].items())
                or k.get('reason') not in ('exited', 'killed')
                or not (type(k.get('exit_code')) is int or B.positive(k.get('signal')))):
            return None
        if not (absent_process(obs['rootPid'], obs['rootStart']) and absent_process(obs['foregroundPid'], obs['foregroundStart'])):
            return None
        if B.get(core, info['address']) != k or not check_owner(core, p['owner']):
            return None
        return dict(at=base.now(), reason=k['reason'], exitCode=k.get('exit_code'), signal=k.get('signal'))
    except FAIL:
        return None


def settle_stop(directory, d, p, t, evidence, *, not_dispatched=False):
    if evidence:
        t.update(state='verified-stopped', stopped=evidence)
        A.settle(d, 'verified-stopped')
    elif not_dispatched:
        t.update(state='failed', dispatch='not-dispatched')
        p.update(drift=True, reason='A fresh check refused dispatch. Freeze and confirm again.')
        A.settle(d, 'not-dispatched')
    else:
        t.update(state='unknown', dispatch='uncertain')
        d['claim']['phase'] = 'uncertain'
        p.update(drift=True, reason='Stop outcome is unknown. Observe, never retry it.')
    A.write(directory, d)


def stop(core, owner, root, payload):
    with A.executing():
        with A.transaction(owner) as (directory, d):
            p = operation(d, payload, active=True)
            t = target(p, payload)
            require(p['mode'] == RED and p['confirmation'] and confirmation(payload.get('confirmation'), p) == p['confirmation'],
                    'Confirm this exact red plan and its residual risk first.')
            if t['state'] == 'verified-stopped' or t['dispatch'] in ('attempted', 'receipted', 'uncertain'):
                return response(p, d)  # no replay, even after lost response
            require(not d['claim'] and not p['drift'] and t['state'] == 'requested', 'A claim or drift blocks further stop dispatch. Reconcile and reconfirm.')
            require(not A.pending_restarts(owner), 'Inspect pending Restart recovery attempts before stopping reboot targets.')
            # Durable one-shot claim BEFORE any call. Cancellation can stop
            # future claims, not retroactively undo an admitted dispatch.
            d['claim'] = dict(token=t['identity'], kind='reboot-stop', lane=None, at=base.now(), epoch=d['epoch'], phase='dispatching', plan=p['plan'])
            t.update(state='exiting', dispatch='attempted', dispatchedAt=base.now())
            A.write(directory, d)
        invoked = False
        evidence = None
        try:
            report, cap, new = observe(core, owner, root)
            require(cap['available'] and current_matches(p, report, new), 'Frozen live target identity set changed.')
            with A.transaction(owner) as (_, d):
                operation(d, payload, active=True)
                require(d['claim'] and d['claim']['token'] == t['identity'] and d['claim']['kind'] == 'reboot-stop'
                        and d['claim']['phase'] == 'dispatching' and d['claim']['plan'] == p['plan'], 'The exact target claim changed.')
            final_check(core, p, t, root)
            invoked = True
            core.stop(t['info']['address'])
            # The result is a receipt, never exit proof. Only a subsequent
            # exact retained finished observation can settle this claim.
            with A.transaction(owner) as (directory, d):
                p = operation(d, payload)
                t = target(p, payload)
                t['dispatch'] = 'receipted'
                A.write(directory, d)
            evidence = finished(core, p, t)
        except FAIL:
            pass
        with A.transaction(owner) as (directory, d):
            p = operation(d, payload)
            t = target(p, payload)
            # Don't repeat any possibly dispatched call. A crash before the
            # final write likewise leaves the durable dispatching claim.
            settle_stop(directory, d, p, t, evidence, not_dispatched=not invoked)
            return response(p, d)


def reconcile(core, owner, root, payload):
    with A.executing():
        with A.transaction(owner) as (_, d):
            p = operation(d, payload)
            revision = d['revision']
        report, _, new = observe(core, owner, root)
        results = {i: finished(core, p, t) for i, t in p['targets'].items() if t['state'] != 'verified-stopped'}
        with A.transaction(owner) as (directory, d):
            require(d['revision'] == revision, 'Preparation changed during reconciliation; refresh.')
            p = operation(d, payload)
            for ident, evidence in results.items():
                t = p['targets'][ident]
                claimed = d['claim'] and d['claim']['kind'] == 'reboot-stop' and d['claim']['plan'] == p['plan'] and d['claim']['token'] == ident
                if evidence:
                    if p['mode'] == RED and p['confirmation'] and t['dispatch'] == 'none':
                        p.update(drift=True,reason='A confirmed target exited before dispatch. Freeze and confirm the remaining identities again.')
                    t.update(state='verified-stopped', stopped=evidence)
                    if claimed:
                        A.settle(d, 'verified-stopped')
                elif claimed:
                    t.update(state='unknown', dispatch='uncertain')
                    d['claim']['phase'] = 'uncertain'
                    p.update(drift=True, reason='Stop outcome is unknown. Observe, never retry it.')
                elif ident not in new and t['state'] != 'failed':
                    t['state'] = 'unknown'
            if not current_matches(p, report, new):
                p.update(drift=True, reason='Owner or frozen target set changed; reconfirm before further dispatch.')
            A.write(directory, d)
            return response(p, d, report)


def owner_call(core, owner, root, payload):
    require(isinstance(payload, dict) and type(payload.get('version')) is int and payload['version'] == VERSION
            and payload.get('owner') == owner == F.owner_id(), 'Unsupported protocol or different owner.')
    action = payload.get('op')
    fields = {'freeze': ('mode',), 'status': (), 'confirm': ('confirmation',), 'stop': ('target', 'confirmation'),
              'reconcile': (), 'checkpoint': ('target', 'stage'), 'request-handoff': ('target',), 'abandon': ('target', 'inspected'),
              'resume': ('target',), 'resume-reconcile': ('target',), 'resume-abandon': ('target', 'inspected')}
    require(action in fields and not set(payload) - {'version', 'owner', 'op', 'operation', 'plan', *fields[action]}, 'Invalid owner control request.')
    if action in ('resume','resume-reconcile','resume-abandon'):
        from . import reboot_resume
        return reboot_resume.call(core,owner,root,payload)
    if action == 'freeze':
        return freeze(core, owner, root, payload)
    if action == 'stop':
        return stop(core, owner, root, payload)
    if action == 'reconcile':
        return reconcile(core, owner, root, payload)
    if action == 'request-handoff':
        from . import reboot_handoff
        return reboot_handoff.request(core, owner, root, payload)
    # Mutations other than cancel (admission) serialize with execution. Status
    # reports only the durable journal and never says ready from stale data.
    if action == 'status':
        with A.transaction(owner) as (_, d):
            return response(operation(d, payload), d)
    with A.executing(), A.transaction(owner) as (directory, d):
        p = operation(d, payload, active=action != 'abandon')
        if action == 'confirm':
            require(p['mode'] == RED and not p['drift'] and not d['claim'], 'Freeze and drain again before confirming.')
            require(not A.pending_restarts(owner), 'Inspect pending Restart recovery attempts before confirming reboot targets.')
            value = confirmation(payload.get('confirmation'), p)
            require(p['confirmation'] is None or p['confirmation'] == value, 'A frozen confirmation cannot be replaced.')
            p['confirmation'] = value
        elif action == 'checkpoint':
            # Cooperative progress for an unaffected target does not wait on another restart.
            t, stage = target(p, payload), payload.get('stage')
            require(p['mode'] == YELLOW and not p['drift'] and
                    (t['state'], stage) in (('requested', 'checkpointing'), ('checkpointing', 'acknowledged'), ('acknowledged', 'exiting'), (stage, stage))
                    and stage in ('checkpointing', 'acknowledged', 'exiting'), 'Manual checkpoint progress is out of sequence.')
            t.update(state=stage, checkpoint=dict(stage=stage, source='manual-report', at=base.now()))
        elif action == 'abandon':
            t = target(p, payload)
            c = d['claim']
            recovered = d.get('startupRecoveries', {}).get(p['operation'])
            cancelled = (d['hold'] and d['hold']['operation'] == p['operation'] and d['hold']['cancelled'] or
                         not d['hold'] and d['last'] and d['last']['operation'] == p['operation'])
            require((cancelled or recovered and c and c.get('startupInvalidated') == p['operation']) and
                    c and c['kind'] == 'reboot-stop' and c['token'] == t['identity'] and c['plan'] == p['plan']
                    and c['phase'] == 'uncertain' and payload.get('inspected') is True,
                    'Cancel and inspect the exact unresolved stop before releasing it. This is not proof of exit.')
            t.update(state='unknown', dispatch='uncertain')
            A.settle(d, 'inspected-unknown')
        A.write(directory, d)
        return response(p, d)


def cli(argv):
    try:
        require(len(argv) == 1 and len(argv[0].encode()) <= 1024 * 1024, 'Supply one bounded owner control JSON argument.')
        require(not base.not_real() and base.WHERE.layout() <= base.layout.LAYOUT, 'Only the supported default owner environment is allowed.')
        p = F.parse_payload(argv[0])
        owner = F.owner_id()
        # Status/manual journal operations also remain available after core
        # loss. Only observation/action opens the existing owner socket.
        if p.get('op') in ('freeze', 'stop', 'reconcile', 'resume', 'resume-reconcile', 'request-handoff'):
            with StopCore(B.default_socket()) as core:
                out = owner_call(core, owner, F.app_home(), p)
        else:
            out = owner_call(None, owner, F.app_home(), p)
        print(json.dumps({'version': VERSION, **out}, ensure_ascii=False))
        return 0
    except FAIL as exc:
        # Internal read failures may contain account or log paths. Never
        # publish them. Explicit protocol refusals are our own bounded text.
        print(json.dumps({'version': VERSION, 'error': str(exc) if isinstance(exc, A.Refused) else 'Owner control unavailable; inspect the journal before retrying.'}))
        return 1
