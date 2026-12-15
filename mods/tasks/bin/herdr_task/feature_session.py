"""Exact provider capture and rebind for native Feature catalog rows.

The fresh launch receipt is immutable. A separate sessionOwner proves the
current generation; only the accepted remote-session helper may resume a
retained shell. This module never constructs a launch command or sends input.
"""
from . import base, features as F, feature_launch as L, revive as R


def is_native(k):
    labels = k.get('labels') or {}
    return bool(labels.get(L.START))


def owned(owner, row, request):
    validate_receipt(row, request)
    L.core_checked(owner)
    try:
        found = L.candidates(row)
    except base.Fail:
        L.refuse('owner-unavailable', 'Cannot verify the exact Feature terminal history.')
    return validate_owned(owner, row, request, found)


def valid_identity(receipt, launch, folder):
    return (isinstance(receipt, dict) and F.bare(receipt.get('address'))
            and all(type(receipt.get(key)) is int and receipt[key] > 0 for key in ('created','pid','foreground'))
            and receipt.get('kind') == launch.get('kind') and receipt.get('folder') == folder and receipt.get('cwd') == folder)


def receipts(row, request):
    """The initial create receipt is immutable. Explicit verified-stop
    successors have their own durable receipt, never a fresh Feature intent.
    Old exact finished holders can remain in history; no live predecessor
    or unknown second claimant is adopted.
    """
    launch = row.get('launch') or {}
    receipt = launch.get('receipt') or {}
    if (not valid_identity(receipt, launch, row.get('folder')) or not row.get('creation')
            or launch.get('version') != 1 or launch.get('request') != request
            or launch.get('initialSent') is False or launch.get('invalidReceipt')
            or launch.get('reportedTerminal', receipt.get('address')) != receipt.get('address')):
        L.refuse('retained-unknown', 'No consistent original Feature launch receipt exists.')
    history = [receipt]
    successors = row.get('rebootSuccessors', [])
    if not isinstance(successors, list) or len(successors) > 1000:
        L.refuse('retained-unknown', 'The Feature resume history is invalid.')
    for successor in successors:
        if not isinstance(successor,dict):
            L.refuse('retained-unknown', 'The Feature resume receipt is invalid.')
        old, new = successor.get('from'), successor.get('receipt')
        if (not valid_identity(old, launch, row.get('folder')) or not valid_identity(new, launch, row.get('folder'))
                or (old['address'],old['created']) != (history[-1]['address'],history[-1]['created'])
                or any((r['address'],r['created']) == (new['address'],new['created']) for r in history)
                or not row.get('session') or successor.get('session') != row['session']
                or not F.bare(successor.get('plan')) or not F.bare(successor.get('target'))
                or not isinstance(successor.get('stopped'),dict) or successor['stopped'].get('reason') not in ('exited','killed')):
            L.refuse('retained-unknown', 'The Feature resume receipt is invalid.')
        history.append(new)
    if row.get('terminal') != history[-1]['address']:
        L.refuse('retained-unknown', 'The current Feature owner does not match its receipt.')
    return launch, history


def validate_receipt(row, request):
    launch, history = receipts(row, request)
    return launch, history[-1]


def validate_owned(owner, row, request, found):
    """Validate the accepted receipt and candidate set. Inventory supplies
    fresh owner-local observations over its existing read-only connection."""
    launch, history = receipts(row, request)
    receipt = history[-1]
    active = []
    for k in found:
        labels = k.get('labels') or {}
        if (any(labels.get(key) != val for key, val in L.labels_for(owner, row, request).items())
                or labels.get('herdr.task') or labels.get('herdr.task.space')
                or labels.get('herdr.space') not in (None, '', row['space'])
                or k.get('cwd') != row.get('folder') or launch.get('folder') != row.get('folder')):
            L.refuse('retained-unknown', 'The exact kept Feature owner changed.')
        if any(k.get('address') == r['address'] and k.get('created_ms') == r['created'] for r in history[:-1]):
            if k.get('state') != 'finished':
                L.refuse('retained-unknown', 'A previous Feature owner is not finished.')
            continue
        if (k.get('address') != receipt.get('address') or k.get('created_ms') != receipt.get('created')
                or (k.get('state') == 'live' and not R.foreground_kind(k) and k.get('keep') is not True)):
            L.refuse('retained-unknown', 'The exact kept Feature owner changed.')
        active.append(k)
    if len(active) != 1:
        L.refuse('retained-unknown', 'The exact Feature owner is missing or ambiguous.')
    return active[0]


def same_provider(row, rec, owner, k):
    """Validate account, logical session, owner and root against saved claim."""
    launch = row['launch']
    if (not rec or rec.get('core') != owner or rec.get('owner') != R.ownership(k)
            or rec.get('created') != k.get('created_ms') or rec.get('cwd') != row['folder']
            or rec.get('kind') != launch['kind'] or not rec.get('session')):
        return False
    if row.get('session') and (row['session'] != rec['session'] or row.get('kind') != rec['kind']
                               or row.get('home') != launch['home']):
        return False
    try:
        R.saved_account(rec)
        if rec['kind'] == 'codex':
            return R.codex_home(rec['argv']) == launch['home']
        # accepted remote recovery supports only the default Claude account
        return L.default_account('claude', rec['argv']) == launch['home']
    except (base.Fail, OSError, ValueError, KeyError, TypeError):
        return False


def sync_locked(root, records, owner, row, request, expected=None, check_only=False, observe=None):
    """Compare the exact process AND log before publishing sessionOwner.

    Mutating calls require the catalog writer. A check-only inventory may
    supply an owner-local read observer and compare its read catalog snapshot
    separately; it cannot capture/rebind or publish. Does not accept caller-
    supplied provider fields. A failed observation retains the previous proof.
    """
    # The inventory observer cannot run a capture/rebind/write. It supplies
    # the same owner validation on a single already-connected read-only core.
    if observe is not None and not check_only:
        raise base.Fail(R.UNREADY)
    current_owner = observe or (lambda: owned(owner, row, request))
    k = current_owner()
    launch = row['launch']
    identity = L.process_identity(k)
    before = R.stamp(k, k['address'])
    if expected is not None and before != expected:
        L.refuse('retained-unknown', 'The Feature process changed before capture.')
    prior = row.get('sessionOwner')
    if prior is not None and (not isinstance(prior,dict) or prior.get('address')!=identity['address'] or prior.get('created')!=identity['created'] or prior.get('kind')!=launch['kind'] or prior.get('cwd')!=row['folder'] or prior.get('folder')!=row['folder'] or not all(type(prior.get(key)) is int and prior[key] > 0 for key in ('pid','foreground'))):
        L.refuse('retained-unknown', 'The previous Feature provider proof is invalid.')
    if k.get('state') == 'finished' or (prior and not identity['kind'] and k.get('pid') == prior['pid'] and not (R.read_record(k) or {}).get('how')):
        L.refuse('stopped', 'The Feature Assistant stopped; its conversation is retained.')
    if (identity['kind'] != launch['kind'] or identity['cwd'] != row['folder']
            or not all(type(identity[key]) is int and identity[key] > 0 for key in ('created','pid','foreground'))):
        L.refuse('retained-unknown', 'The Feature foreground is not a verified agent.')
    saved = R.read_record(k)
    if check_only and (prior is None or identity != prior or launch.get('state') != 'running'):
        L.refuse('retained-unknown', 'Reopen the exact Feature conversation before refreshing it.')
    if prior is None:
        if row.get('session') or identity != launch['receipt']:
            L.refuse('retained-unknown', 'The original Feature process was not captured; no session can be inferred.')
    elif identity != prior:
        # A recovered process is not the initial process. Require the exact
        # previous provider proof plus the accepted recovery record/claim.
        # An interrupted resume may already have the exact foreground but
        # still carry its claim; the strict resolver must attest it below.
        if (not same_provider(row, saved, owner, k) or saved.get('pid') != identity['pid']
                or (saved.get('how') == 'remote-resume' and saved.get('agent_pid') != prior['foreground'])
                or (saved.get('how') != 'remote-resume' and (saved.get('how') or saved.get('agent_pid') != identity['foreground']))):
            L.refuse('retained-unknown', 'The recovered Feature owner has no matching session proof.')
    try:
        rec = R.capture_remote(k, owner)
        if not same_provider(row, rec, owner, k):
            raise base.Fail(R.UNREADY)
        current = current_owner()
        if R.stamp(current, k['address']) != before or R.read_record(current) != saved:
            raise base.Fail(R.UNREADY)
        # A second strict log observation catches a session switch during
        # account resolution even if the foreground PID did not change.
        if R.session_of(identity['foreground'], strict=True, kind=identity['kind']) != (rec['session'], rec['log']):
            raise base.Fail(R.UNREADY)
        if R.stamp(current_owner(), k['address']) != before:
            raise base.Fail(R.UNREADY)
        if check_only:
            # Manual Refresh is a read, never an adoption/label/catalog write.
            # It needs an already-persisted proof for this precise generation.
            if (not same_provider(row, saved, owner, k) or saved.get('how') or saved.get('pid') != identity['pid']
                    or saved.get('agent_pid') != identity['foreground'] or saved.get('log') != rec['log']
                    or saved.get('argv') != rec['argv'] or row.get('log') != rec['log'] or row.get('argv') != rec['argv']):
                raise base.Fail(R.UNREADY)
            current = current_owner()
            if R.stamp(current, k['address']) != before or R.read_record(current) != saved:
                raise base.Fail(R.UNREADY)
            return row
        if saved != rec and not R.write_record(k, rec):
            raise base.Fail(R.UNREADY)
        current = current_owner()
        if R.stamp(current, k['address']) != before or R.read_record(current) != rec:
            raise base.Fail(R.UNREADY)
        if R.session_of(identity['foreground'], strict=True, kind=identity['kind']) != (rec['session'], rec['log']):
            raise base.Fail(R.UNREADY)
        current = current_owner()
        if R.stamp(current, k['address']) != before or R.read_record(current) != rec:
            raise base.Fail(R.UNREADY)
    except base.Fail:
        L.refuse('retained-unknown', 'The exact Feature provider session or account could not be verified.')
    patch = dict(session=rec['session'], kind=rec['kind'], home=launch['home'], log=rec['log'],
                 argv=rec['argv'], sessionOwner=identity)
    if any(row.get(key) != val for key, val in patch.items()) or launch.get('state') != 'running':
        row.update(patch)
        launch['state'] = 'running'
        F.atomic(root / 'data/workspace-features.json', records, durable=True)
    return row


def sync(root, owner, space, ident, request, expected=None, check_only=False):
    catalog = F.observation(root, owner, space, ident) if check_only else F.writer(root, owner)
    with base.core_reads(), catalog as records:
        row = F.lookup(records, ident, space)
        return sync_locked(root, records, owner, row, request, expected, check_only)


def by_terminal(k, owner, action):
    """Machine-local recovery boundary, shared by scheduler and explicit open.

    A stale role label or another Feature's catalog cannot authorize recovery.
    No wider Assistant/task ownership or Autopilot eligibility is changed.
    """
    labels = k.get('labels') or {}
    root = F.app_home()
    request = labels.get(L.START)
    space, ident = labels.get('herdr.coordinator.space'), labels.get('herdr.feature')
    if not all(F.bare(x) for x in (space, ident, request)):
        raise base.Fail(R.UNREADY)
    try:
        with base.core_reads(), F.writer(root, owner) as records:
            row = F.lookup(records, ident, space)
            current = owned(owner, row, request)
            if R.stamp(current, k['address']) != R.stamp(k, k['address']):
                raise base.Fail(R.UNREADY)
            return action(root, records, row, request, current)
    except F.CatalogError as error:
        raise base.Fail(str(error)) from error


def capture_tick(k, owner):
    labels = k.get('labels') or {}
    root = F.app_home()
    try:
        row = F.lookup(F.rows(root), labels.get('herdr.feature'), labels.get('herdr.coordinator.space'))
        if row.get('creation') and not (row.get('launch') or {}).get('receipt'):
            L.reconcile(root, owner, row['space'], row['id'], labels.get(L.START))
    except F.CatalogError as error:
        raise base.Fail(str(error)) from error
    return by_terminal(k, owner, lambda root, records, row, request, current:
                       sync_locked(root, records, owner, row, request, R.stamp(current, k['address'])))


def reopen(k, owner, request):
    def action(root, records, row, launch_request, current):
        if R.foreground_kind(current):
            synced = sync_locked(root, records, owner, row, launch_request, R.stamp(current, k['address']))
            return {'kind': synced['kind'], 'session': synced['session'], 'pid': synced['sessionOwner']['foreground'], 'cwd': synced['folder']}
        saved, prior = R.read_record(current), row.get('sessionOwner')
        # No fresh start, even after an initial launch lost before capture.
        # Deliberate exit in the same shell remains stopped in R.remote_session.
        if (request.get('captureOnly') or row.get('status') != 'active' or not prior or not row.get('session')
                or not same_provider(row, saved, owner, current) or saved.get('how')
                or saved.get('pid') != prior['pid'] or saved.get('agent_pid') != prior['foreground']):
            raise base.Fail(R.UNREADY)
        result = R._remote_session(request, feature_authorized=True, feature_home=row['home'])
        # The general helper's response alone is not a Feature rebind proof.
        synced = sync_locked(root, records, owner, row, launch_request)
        if result['session'] != synced['session'] or result['pid'] != synced['sessionOwner']['foreground']:
            raise base.Fail(R.UNREADY)
        return result
    return by_terminal(k, owner, action)
