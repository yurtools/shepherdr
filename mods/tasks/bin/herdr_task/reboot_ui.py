"""Local controller state for the two Spaces surfaces.

The owner journal remains the authority for every hold, target and receipt.
This separate record preserves the frozen cross-owner scope and invalidation
across window/service restarts. No owner command is executed by this store.
"""
import fcntl
import json
import os
import secrets
import tempfile

from . import admission as A, base, features as F

LIMIT = 96 * 1024


def recovered_value(value, owner, d):
    """Project only the local owner's durable startup receipt. Retain the
    frozen scope, exact target history and any unknown controller receipt.
    A remote owner's cached state is not authority to rearm it."""
    if not isinstance(value, dict):
        return False
    op = value.get('operation')
    if not A.identifier(op):
        return False
    receipt = d.get('startupRecoveries', {}).get(op)
    if not receipt:
        return False
    owners, details = value.get('owners'), value.get('details')
    if not isinstance(owners, list) or not isinstance(details, dict):
        return False
    local = [o for o in owners if o.get('owner') == owner and o.get('machine') is None]
    if len(local) != 1 or owner not in details:
        return False
    detail = details[owner]
    already_recovered = value.get('startupRecovery') == receipt['at']
    if already_recovered:
        # Reopening after an inspection outside this dialog must not keep
        # displaying the old claim. Ignore unrelated live scheduler claims
        # and do not supersede a controller's own in-flight step.
        def outstanding(admission):
            c = admission.get('claim')
            return c if c and c.get('startupInvalidated') == op else None
        if value.get('pending') or outstanding(detail.get('admission') or {}) == outstanding(d):
            return False
    # The receipt ended this operation, not any new hold that may have been
    # placed since it. Keep the new owner's status exact as well.
    detail.update(admission=A.report(d), fresh=False, holdUncertain=False, inventory=None, issue=None)
    plan = d.get('rebootPlans', {}).get((value.get('plans') or {}).get(owner))
    if plan and plan['operation'] == op:
        from .reboot_control import response
        r = response(plan, d)
        # Match the controller's redacted summary; never copy private
        # provider proof or the full owner journal into the UI store.
        for row in r['plan']['targets']:
            row['info'] = {k: v for k, v in row['info'].items() if k in
                           ('address','role','space','task','feature','kind','session','account')}
        detail['reply'] = r
    else:
        detail['reply'] = None
        if (value.get('plans') or {}).get(owner):
            detail['issue'] = 'The recorded owner plan is unavailable. Inspect the owner journal; do not replay it.'
    if isinstance(value.get('plan'), dict):
        value['plan']['invalidated'] = True
    if value.get('confirmation') is not None:
        value['previousConfirmation'] = value['confirmation']
    value['confirmation'] = None
    value['startupRecovery'] = receipt['at']
    if len(owners) == 1 and not value.get('missing'):
        # Pending controller transport evidence is retained, but cannot
        # dispatch again. The owner claim remains a separate exact blocker.
        if value.get('pending'):
            value['previousPending'] = value['pending']
            value['pending'] = None
        value['phase'] = 'released'
    return True


def persist(root, path, current):
    encoded = json.dumps(current, separators=(',', ':'), ensure_ascii=False)
    if len(encoded.encode()) > LIMIT:
        raise A.Refused('The preparation scope is too large. No further action is available.')
    fd, temp = tempfile.mkstemp(dir=root, prefix='.controller-')
    try:
        with os.fdopen(fd, 'w') as f:
            f.write(encoded)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, path)
        parent = os.open(root, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def store(root, owner, request, *, reconcile=False):
    if (not isinstance(request, dict) or type(request.get('version')) is not int or request['version'] != 1
            or request.get('owner') != owner or request.get('op') not in ('get', 'put')):
        raise A.Refused('Invalid local preparation controller request.')
    path = root / 'controller.json'
    with (root / 'controller.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            with path.open() as f:
                current = json.load(f)
        except FileNotFoundError:
            current = dict(version=1, owner=owner, revision=0, value=None)
        if (not isinstance(current, dict) or current.get('version') != 1
                or current.get('owner') != owner or type(current.get('revision')) is not int
                or current['revision'] < 0 or 'value' not in current):
            raise A.Refused('The preparation controller record is unavailable or belongs to another owner.')
        if reconcile:
            # Lock order controller -> short journal; startup never holds
            # the journal while taking this lock. Persist before checking a
            # put's CAS, so late dialogs cannot overwrite the invalidation.
            with A.transaction(owner) as (_, d):
                changed = recovered_value(current['value'], owner, d)
            if changed:
                current['revision'] += 1
                persist(root, path, current)
        if request['op'] == 'put':
            if set(request) != {'version','owner','op','revision','value'} or type(request['revision']) is not int or request['revision'] != current['revision']:
                raise A.Refused('The preparation changed in another view. Reopen before acting.')
            value = request['value']
            if value is not None and not isinstance(value, dict):
                raise A.Refused('Invalid preparation controller value.')
            current = {**current, 'revision': current['revision'] + 1, 'value': value}
            persist(root, path, current)
        elif set(request) != {'version','owner','op'}:
            raise A.Refused('Invalid preparation controller read.')
        return {**current, 'nonce': secrets.token_hex(16)}


def cli(argv):
    try:
        if (len(argv) != 1 or len(argv[0].encode()) > LIMIT or base.not_real()
                or base.WHERE.layout() > base.layout.LAYOUT):
            raise A.Refused('Only the supported default local preparation controller is allowed.')
        owner = F.owner_id()
        request = F.parse_payload(argv[0])
        if request.get('op') == 'get':
            from .reboot_startup import reconcile
            reconcile(owner)
        out = store(A.journal_directory(), owner, request, reconcile=True)
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except (A.Refused, F.CatalogError, OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        print(json.dumps({'version':1, 'error': str(exc) if isinstance(exc, A.Refused) else 'Local preparation controller unavailable.'}))
        return 1
