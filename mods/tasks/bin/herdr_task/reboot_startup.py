"""Owner-local startup recovery, not execution or exit reconciliation.

The installed core's v1 server.status supplies a PID and uptime_ms, not an
absolute start or a generation UUID. On Linux bind that PID to the existing
default Unix socket peer and the kernel boot ID/start ticks. Independently
bound the wall-clock start using both the kernel and reported uptime. Never
turn an unavailable or inconsistent observation into a release.
"""
import os
import re
import socket
import struct
import time
from pathlib import Path

from . import admission as A, base, features as F, reboot as B

# Reject seconds, microseconds, and implausible/corrupt epoch values. All
# persisted admission/plan times are integer Unix milliseconds (base.now).
MIN_MS = 946684800000
CLOCK_MARGIN_MS = 2000
INIT_MARGIN_MS = 5000


def timestamp(value):
    return type(value) is int and MIN_MS <= value < 10**13


def generation(value):
    return (isinstance(value, dict) and set(value) == {'pid', 'boot', 'ticks'}
            and B.positive(value['pid']) and B.positive(value['ticks'])
            and isinstance(value['boot'], str) and re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', value['boot']) is not None)


def valid_receipts(d):
    history = d.get('startupRecoveries', {})
    if not isinstance(history, dict) or len(history) > 1000 or 'startupRecoveries' in d and not history:
        return False
    for op, r in history.items():
        if (not A.identifier(op) or not isinstance(r, dict) or r.get('operation') != op
                or r.get('owner') != d.get('owner') or not generation(r.get('generation')) or not timestamp(r.get('at'))
                or not timestamp(r.get('coreStartLowerBound')) or r['coreStartLowerBound'] >= r['at']
                or not isinstance(r.get('restoredLanes'), list)
                or any(lane not in A.LANES for lane in r['restoredLanes'])
                or 'previousHold' not in r or 'previousLast' not in r):
            return False
        attempts = r.get('outstandingAttempts', [])
        if not isinstance(attempts, list) or any(not isinstance(a, dict) or not A.identifier(a.get('token'))
                or a.get('phase') not in ('admitted', 'dispatching', 'receipted', 'uncertain') for a in attempts):
            return False
    attempts = d.get('attempts', {})
    if not isinstance(attempts, dict):
        return False
    for c in [d.get('claim'), *attempts.values()]:
        if isinstance(c, dict) and 'startupInvalidated' in c:
            receipt = history.get(c['startupInvalidated']) if A.identifier(c['startupInvalidated']) else None
            recorded = ([receipt.get('outstandingClaim')] + receipt.get('outstandingAttempts', [])) if receipt else []
            if not any(isinstance(r, dict) and r.get('token') == c.get('token') for r in recorded):
                return False
    last = d.get('last')
    if isinstance(last, dict) and 'startupRecovered' in last:
        if last.get('operation') not in history or last['startupRecovered'] is not True:
            return False
    return True


def plan_generation(plan):
    p = plan['owner']['process']
    return {'pid': p['pid'], **p['start']}


def clock_sample():
    # /proc/stat btime is rounded to seconds. A wall-clock jump or a
    # suspend/uptime discrepancy outside these bounds refuses recovery.
    real = time.time_ns() // 1_000_000
    boot = time.clock_gettime_ns(time.CLOCK_BOOTTIME) // 1_000_000
    btime = int(next(line.split()[1] for line in Path('/proc/stat').read_text().splitlines()
                     if line.startswith('btime '))) * 1000
    B.require(abs(real - boot - btime) <= CLOCK_MARGIN_MS, 'unverified-clock')
    return real, boot, btime


def observe_core(core, owner):
    """Read-only; caller owns one already-connected local default socket."""
    hello = core.call('hello', {'generation': B.GENERATION, 'framed': False})
    schema = core.call('rpc.discover')
    B.require(B.capability(hello, schema)['code'] != 'core-schema-unverified'
              and hello['core']['id'] == owner == F.owner_id(), 'owner-mismatch')
    pid, uid, _ = struct.unpack('3i', core.socket.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    B.require(uid == os.getuid() and B.positive(pid), 'owner-mismatch')
    start = B.process_start(pid)
    g = {'pid': pid, **(start or {})}
    B.require(generation(g), 'unverified-process')
    ticks = os.sysconf('SC_CLK_TCK')
    B.require(B.positive(ticks), 'unverified-process')
    proc_ms = g['ticks'] * 1000 // ticks
    bounds = []
    samples = []
    for _ in range(2):
        before = clock_sample()
        status = core.call('server.status')
        after = clock_sample()
        uptime = status.get('uptime_ms')
        B.require(status['core']['id'] == owner and status['version'] == hello['version']
                  and status['pid'] == pid and type(uptime) is int and uptime >= 0
                  and B.process_start(pid) == start, 'unverified-process')
        B.require(0 <= after[0] - before[0] <= CLOCK_MARGIN_MS
                  and 0 <= after[1] - before[1] <= CLOCK_MARGIN_MS
                  and before[2] == after[2]
                  and abs((after[0]-before[0]) - (after[1]-before[1])) <= 100,
                  'unverified-clock')
        # The server's uptime begins at initialization, which can lag the
        # kernel process start. Use the earlier conservative lower bound,
        # never the later app start or newest wall-clock sample.
        process_at = before[2] + proc_ms
        api_at = before[0] - uptime
        B.require(-CLOCK_MARGIN_MS <= api_at - process_at <= INIT_MARGIN_MS
                  and proc_ms <= after[1], 'unverified-clock')
        bounds.append(min(process_at, api_at) - CLOCK_MARGIN_MS)
        samples.append((before, after, uptime))
    B.require(samples[0][2] <= samples[1][2] and samples[0][0][2] == samples[1][0][2]
              and abs(bounds[0] - bounds[1]) <= CLOCK_MARGIN_MS
              and F.owner_id() == owner, 'unverified-clock')
    lower = min(bounds)
    B.require(timestamp(lower), 'unverified-clock')
    return {'owner': owner, 'generation': g, 'before': lower, 'observedAt': samples[-1][1][0],
            'bootAt': samples[-1][1][2], 'ticksPerSecond': ticks}


def observe(owner):
    if base.not_real():
        return None  # guarded tests inject facts, never open the real socket
    try:
        with B.OwnerCore(B.default_socket()) as core:
            return observe_core(core, owner)
    except (B.Unknown, F.CatalogError, OSError, ValueError, TypeError, KeyError,
            AttributeError, StopIteration, struct.error):
        return None


def stamp(owner):
    return observe(owner) if owner else None


def stamp_fields(fact, at):
    # A clock jump or unusually late journal acquisition between sampling
    # and recording makes this new preparation explicitly unverifiable.
    if not fact or not 0 <= at - fact['observedAt'] <= CLOCK_MARGIN_MS:
        return {'generation': None}
    return {'generation': fact['generation'], 'bootAt': fact['bootAt']}


def candidate(d):
    # A release without rearm is a preparation too. Even a fully manually
    # rearmed preparation can leave an obsolete controller/plan behind.
    record = d['hold'] or d['last']
    if not record or (not d['hold'] and record.get('startupRecovered')):
        return None
    return record


def stale(d, fact):
    record = candidate(d)
    if not record or not fact or d['owner'] != fact.get('owner'):
        return False
    lower, g = fact.get('before'), fact.get('generation')
    if (not timestamp(lower) or not generation(g) or not timestamp(fact.get('observedAt'))
            or not timestamp(fact.get('bootAt')) or not B.positive(fact.get('ticksPerSecond'))
            or not fact['bootAt'] - CLOCK_MARGIN_MS <= lower < fact['observedAt']):
        return False
    # For a released preparation, the original hold time may be absent
    # in a legacy journal. A frozen plan is a later bound on the hold;
    # otherwise the release timestamp is the only conservative bound.
    plans = [p for p in d.get('rebootPlans', {}).values() if p['operation'] == record['operation']]
    times = [record.get('at')] if d['hold'] else (
        [record['preparedAt']] if 'preparedAt' in record else [] if plans else [record.get('releasedAt')])
    def older_generation(old, at, boot_at=None):
        if not generation(old) or old == g or not timestamp(at):
            return False
        if boot_at is not None and (not timestamp(boot_at) or boot_at > at):
            return False
        if old['boot'] != g['boot']:
            return at < fact['bootAt']  # the prior boot must actually predate this one
        if boot_at is not None and (not timestamp(boot_at) or abs(boot_at-fact['bootAt']) > CLOCK_MARGIN_MS):
            return False
        old_started = fact['bootAt'] + old['ticks'] * 1000 // fact['ticksPerSecond']
        return old['ticks'] < g['ticks'] and at >= old_started - CLOCK_MARGIN_MS
    if 'generation' in record:
        if (not timestamp(record.get('bootAt')) or not older_generation(
                record['generation'], times[0] if times else record.get('releasedAt'), record['bootAt'])):
            return False
    try:
        for p in plans:
            if not older_generation(plan_generation(p), p['at']):
                return False
            times.append(p['at'])
    except (KeyError, TypeError, ValueError):
        return False
    if not times or not all(timestamp(t) and t < lower for t in times):
        return False
    if not d['hold']:
        released = record.get('releasedAt')
        if not timestamp(released) or released > fact['observedAt'] or any(t > released for t in times):
            return False
        if 'releaseGeneration' in record:
            old_release = record['releaseGeneration']
            release_boot = record.get('releaseBootAt')
            if not generation(old_release) or not timestamp(release_boot):
                return False
            if old_release == g:
                if released < lower or abs(release_boot-fact['bootAt']) > CLOCK_MARGIN_MS:
                    return False
            elif not older_generation(old_release, released, release_boot) or released >= lower:
                return False

    # Target attempts are independent of preparation metadata. A newer or
    # uncertain attempt cannot keep an obsolete reboot pause alive. Only
    # attempts proven older than this generation are invalidated below.
    # An explicit newer lane cutoff stays intact. Zero means active in the
    # scoped schema, rather than an invalid wall timestamp.
    if d['hold']:
        return all(t is None for t in d['lanes'].values())
    return all(t in (None, 0) or timestamp(t) and record['releasedAt'] <= t <= fact['observedAt']
               for t in d['lanes'].values())


def known_generation_live(record, plans):
    # A still-live stamped preparation generation is enough to refuse
    # automatic clearing, not enough to authorize it. Avoid repeatedly
    # negotiating the core during ordinary same-core preparation.
    if base.not_real():
        return False
    stamps = [record.get('generation')]
    for p in plans:
        try:
            stamps.append(plan_generation(p))
        except (KeyError, TypeError, ValueError):
            return False
    return any(generation(g) and B.process_start(g['pid']) == {'boot':g['boot'], 'ticks':g['ticks']}
               for g in stamps)


def reconcile(owner=None):
    """Idempotent transition before owner-local automatic admission.

    No lock is broken, no claim settled, no target outcome inferred. The
    revision CAS prevents a late observation acting on a new hold. The
    normal admission check still runs after this returns.
    """
    try:
        with A.transaction(owner) as (_, d):
            if not d['owner'] or not candidate(d):
                return A.report(d)
            here, revision = d['owner'], d['revision']
            record = candidate(d)
            plans = [p for p in d.get('rebootPlans', {}).values() if p['operation'] == record['operation']]
        if known_generation_live(record, plans):
            return A.status(here)
        # Observe outside both locks. A slow/unavailable read must not
        # monopolize execution and starve ordinary manual starts on an
        # already released owner. The short CAS below protects the write.
        fact = observe(here)
        if not fact:
            return A.status(here)
        with A.executing():
            with A.transaction(here) as (root, d):
                if d['revision'] != revision or not stale(d, fact):
                    return A.report(d)
                cutoff = base.now()
                if not timestamp(cutoff) or not 0 <= cutoff - fact['observedAt'] <= CLOCK_MARGIN_MS:
                    return A.report(d)
                if len(d.get('startupRecoveries', {})) >= 1000:
                    return A.report(d)  # retain all prior receipts, never silently evict
                old = candidate(d)
                op = old['operation']
                # Keep old pending effects fenced, exactly as deliberate
                # rearm does. Use a fresh baseline, not zero. Existing
                # explicit newer rearm decisions stay untouched.
                lanes = [lane for lane, at in d['lanes'].items() if at is None]
                receipt = dict(operation=op, owner=here, generation=fact['generation'], coreStartLowerBound=fact['before'],
                               at=cutoff, previousHold=d['hold'], previousLast=d['last'],
                               restoredLanes=lanes)
                # An old claim is not a lease. Keep its token, receipt,
                # original phase and exact target, and fence any late
                # controller dispatch/finish. Expose uncertainty separately.
                claim = d['claim']
                if claim and timestamp(claim['at']) and claim['at'] < fact['before']:
                    receipt['outstandingClaim'] = dict(token=claim['token'], phase=claim['phase'])
                    claim['startupInvalidated'] = op
                    if claim['kind'] in ('reboot-stop', 'reboot-resume'):
                        t = d['rebootPlans'][claim['plan']]['targets'][claim['token']]
                        receipt['outstandingClaim']['targetState'] = t['state']
                        receipt['outstandingClaim']['dispatch'] = t['dispatch']
                        claim['phase'] = 'uncertain'
                        if claim['kind'] == 'reboot-stop' and t['state'] != 'verified-stopped':
                            t['state'] = 'unknown'
                        elif claim['kind'] == 'reboot-resume' and isinstance(t['resume'], dict):
                            t['resume']['state'] = 'unknown'
                # Each scoped attempt keeps its exact token and outcome
                # evidence. Fence late dispatch/finish only for attempts
                # proven to predate this core; never reserve a global slot.
                attempts = [c for c in d.get('attempts', {}).values()
                            if timestamp(c['at']) and c['at'] < fact['before']]
                if attempts:
                    receipt['outstandingAttempts'] = [dict(token=c['token'], phase=c['phase']) for c in attempts]
                    for c in attempts:
                        c['startupInvalidated'] = op
                        c['launchReady'] = False
                d.setdefault('startupRecoveries', {})[op] = receipt
                if d['hold'] or lanes:
                    d['last'] = dict(operation=op, releasedAt=cutoff, startupRecovered=True)
                    d['epoch'] += 1
                else:
                    # All lanes were deliberately rearmed already. Retire
                    # only obsolete preparation metadata; do not introduce
                    # a new delivery cutoff or invalidate legitimate work.
                    d['last']['startupRecovered'] = True
                d['hold'] = None
                for lane in lanes:
                    d['lanes'][lane] = cutoff
                for p in d.get('rebootPlans', {}).values():
                    if p['operation'] == op:
                        p.update(drift=True, reason='Preparation predates the verified new owner core. Target outcomes are not inferred.')
                A.write(root, d)
                return A.report(d)
    except A.Refused:
        # A live execution lock, changed owner or unreadable record is not
        # permission to clear anything. The ordinary gate will refuse as
        # appropriate; the next local startup/admission may observe again.
        return A.status(owner)
