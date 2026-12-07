"""One-shot cooperative preparation messages to an observed running agent.

The core's conditional send protects its idle/working state, not an exact
process generation. Revalidate immediately before sending, retain ambiguous
receipts, and never describe delivery as a completed handoff or process exit.
"""
from . import admission as A, base, reboot as B, revive as R

STATES = ('attempting', 'delivered', 'unknown', 'not-dispatched')
PARAMS = {'caller', 'force', 'if', 'terminal', 'text', 'timeout', 'wait'}


def capability(hello=None, schema=None):
    available = False
    try:
        methods = [m for m in schema['methods'] if m['name'] == 'terminal.send']
        available = (B.capability(hello, schema)['code'] == 'no-verified-exact-instance-contract'
                     and hello['version'] in ('0.1.21', '0.1.22', '0.1.23')
                     and 'terminal.send' in hello['methods'] and len(methods) == 1
                     and {p['name'] for p in methods[0]['params']} == PARAMS)
    except (KeyError, TypeError, ValueError, AttributeError):
        pass
    return dict(available=available, atomic=False,
                reason='Cooperative request through the conditional agent-message route; delivery is not a saved handoff or exit.'
                if available else 'No compatible conditional agent-message route was verified. Request a handoff in the verified conversation.')


def message(operation):
    return ('Herdr is preparing for reboot (preparation ' + operation + '). '
            'Reach a safe stopping point in your current assignment. Start no new tasks, agents, or work cycles. '
            'Save current progress and resumable handoff context using this project\'s existing conventions. '
            'Report what is complete, what remains, blockers or uncertainty, and the state of any child work to your owner '
            'and in this conversation. Do not wait indefinitely for children; report their state. '
            'Do not force a commit, push, permission answer, or process exit. '
            'Once the handoff is saved, report that fact and pause further work. '
            'This request does not mark your task accepted or complete.')


def final_check(core, p, t, root):
    from . import reboot_control as C
    # Observation verifies durable bindings, provider session and process facts.
    # It does not stop children or require the agent's owner to be running.
    report, _, current = C.observe(core, p['owner']['core'], root)
    C.require(report['owner'] == p['owner'] and t['identity'] in current,
              'The observed agent or its durable assignment changed. Refresh before requesting a handoff.')
    C.require(report.get('handoffCapability', {}).get('available'), 'The conditional agent-message route changed.')
    k = B.get(core, t['info']['address'])
    C.require(k.get('state') == 'live' and (k.get('foreground') or {}).get('name') not in base.SHELLS
              and C.detailed(k) == t['proof']['stamp'] and B.instance(k) == t['info']['observation']
              and R.session_of(k['foreground']['pid'], strict=True, kind=t['info']['kind']) ==
                  (t['info']['session'], t['proof']['record']['log']),
              'The running provider changed before the handoff request.')
    state = (k.get('status') or {}).get('state')
    C.require(state in ('idle', 'working', 'done'),
              'The agent cannot receive a preparation message now. Resolve its prompt in the verified conversation.')
    return 'working' if state == 'working' else 'idle'


def request(core, owner, root, payload):
    from . import reboot_control as C
    # Only journal writes take the lock. An uncertain message never reserves
    # the machine-wide operation slot or blocks other preparation targets.
    with A.transaction(owner) as (directory, d):
        p = C.operation(d, payload, active=True)
        t = C.target(p, payload)
        C.require(p['mode'] == C.YELLOW and not p['drift'], 'Freeze a cooperative preparation plan first.')
        C.require(p.get('handoffCapability', {}).get('available'),
                  'No compatible conditional agent-message route was verified.')
        if t.get('handoff', {}).get('state') in ('attempting', 'delivered', 'unknown'):
            return C.response(p, d)
        # A lost controller cannot make the same ambiguous delivery safe by
        # inventing another plan or operation ID. Confirmed delivery can be
        # requested again only for a separately selected preparation.
        prior = [old for plan in d.get('rebootPlans', {}).values() for old in plan['targets'].values()
                 if old is not t and C.same_instance(t, old) and old.get('handoff', {}).get('state') in
                 (('attempting', 'unknown', 'delivered') if plan['operation'] == p['operation'] else ('attempting', 'unknown'))]
        if prior:
            t['handoff'] = {**prior[-1]['handoff'], 'inherited': True}
            A.write(directory, d)
            return C.response(p, d)
        t['handoff'] = dict(state='attempting', at=base.now())
        A.write(directory, d)
    # Mark the attempted delivery before external I/O; a crash from this point
    # stays uncertain. A refusal before send is explicitly retryable.
    invoked = False
    try:
        condition = final_check(core, p, t, root)
        # Cancellation may have happened while inspecting the provider.
        with A.transaction(owner) as (_, current):
            C.operation(current, payload, active=True)
        invoked = True
        core.send_handoff(t['info']['address'], message(p['operation']), condition)
        result = dict(state='delivered', at=t['handoff']['at'], deliveredAt=base.now(),
                      reason='Agent-message receipt confirmed; saved handoff and process exit are not inferred.')
    except C.FAIL as exc:
        result = dict(state='unknown' if invoked else 'not-dispatched', at=t['handoff']['at'],
                      reason='Delivery outcome is unknown. Inspect the conversation; do not resend automatically.' if invoked else
                      str(exc) if isinstance(exc, A.Refused) else 'Agent identity or route could not be verified before delivery.')
    with A.transaction(owner) as (directory, d):
        p = C.operation(d, payload)
        t = C.target(p, payload)
        t['handoff'] = result
        A.write(directory, d)
        return C.response(p, d)
