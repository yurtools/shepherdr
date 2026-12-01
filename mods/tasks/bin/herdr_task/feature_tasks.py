"""Task-machine ownership of Feature work, independent of repository/worktree.

Native records use stage 3a's current provider proof. A task stores the
logical conversation, never the current PID or a controller's route alias.
This module observes; it does not recover/start an Assistant.
"""
import json
import os
import subprocess
import re

from . import base, features as F, feature_launch as L, feature_session as S, revive as R

BINDING = "featureOwner"
LABEL = "herdr.feature.binding"
UNAVAILABLE = "The exact Feature Assistant is unavailable. Reopen its conversation before dispatching work."


def binding(row, owner):
    return dict(owner=owner, space=row["space"], feature=row["id"],
                creation=row["creation"], request=row["launch"]["request"], session=row["session"])


def decode(value):
    try:
        return json.loads(value) if value else None
    except (TypeError, ValueError):
        return False  # invalid is not an absent legacy binding


def record(space, feature):
    if not F.bare(space) or not F.bare(feature):
        raise base.Fail("Use the Feature's bare space and ID on its owner machine.")
    try:
        records = F.rows(F.app_home())
        return F.lookup(records, feature, space) if feature in records else None
    except (F.CatalogError, OSError, ValueError) as error:
        raise base.Fail(UNAVAILABLE) from error


def legacy_candidate(meta, address, space, feature):
    labels = (meta or {}).get("labels") or {}
    spaces = {labels[k] for k in ("herdr.space", "herdr.coordinator.space") if labels.get(k)}
    return bool(F.bare(address) and meta and meta.get("address", address) == address
                and spaces == {space} and labels.get("herdr.role") == "feature"
                and labels.get("herdr.feature") == feature and not labels.get("herdr.task")
                and not labels.get("herdr.task.space") and not labels.get(L.START)
                and not labels.get(R.REMOTE) and R.foreground_kind(meta))


def owner(space, feature, expected=None, *, hc=None, allow_native=False, check_only=False):
    """Return (bare address, metadata, durable binding), or raise Fail.

    Native verification always uses the accepted owner-local catalog/session
    helper. A legacy task cannot silently adopt a newly created native row.
    Explicit addresses are only hints; never let one bypass uniqueness.
    """
    hc = hc or base.hc_json
    row = record(space, feature)
    if row and row.get("creation"):
        if expected is None and not allow_native:
            raise base.Fail(UNAVAILABLE)
        try:
            core = F.owner_id()
            request = row["launch"]["request"]
            if expected is not None and binding(row, core) != expected:
                raise base.Fail(UNAVAILABLE)
            row = S.sync(F.app_home(), core, space, feature, request, check_only=check_only)
            proof = binding(row, core)
            if expected is not None and expected != proof:
                raise base.Fail(UNAVAILABLE)
            addr = row["sessionOwner"]["address"]
            k = S.owned(core, row, request)
            if L.process_identity(k) != row["sessionOwner"]:
                raise base.Fail(UNAVAILABLE)
            return addr, k, proof
        except (F.CatalogError, OSError, ValueError, KeyError, TypeError) as error:
            raise base.Fail(UNAVAILABLE) from error
    if expected is not None:
        raise base.Fail(UNAVAILABLE)
    found = hc("ls", "--label", "herdr.feature=" + feature)
    if not isinstance(found, dict) or not isinstance(found.get("terminals"), list):
        raise base.Fail(UNAVAILABLE)
    addresses = {k.get("address") for k in found["terminals"] if F.bare(k.get("address"))}
    candidates = []
    for addr in addresses:
        meta = hc("get", addr)
        if legacy_candidate(meta, addr, space, feature):
            candidates.append((addr, meta, None))
    if len(candidates) != 1:
        raise base.Fail(UNAVAILABLE)
    return candidates[0]


def caller(space, hc=None):
    """Only the verified Feature Assistant may bind a new task. Worker labels
    are not authority to create or transfer a Feature association."""
    hc = hc or base.hc_json
    addr = os.environ.get("HC_TERMINAL_ID")
    if addr and not F.bare(addr):
        raise base.Fail("A caller from another core cannot bind local Feature work.")
    if not addr:
        return None
    meta=hc("get",addr)
    if not isinstance(meta,dict) or meta.get("address",addr)!=addr or meta.get("state")!="live":
        raise base.Fail("Cannot verify the calling terminal's task ownership.")
    labels=meta.get("labels") or {}
    if labels.get("herdr.role") != "feature":
        return None
    feature = labels.get("herdr.feature")
    a, _, proof = owner(space, feature, hc=hc, allow_native=True)
    if a != addr:
        raise base.Fail(UNAVAILABLE)
    return feature, proof


def bind(task, space, *, hc=None, first=False):
    """Check caller scope before task mutation, and optionally bind a first
    dispatch. Existing ownership is never replaced."""
    mine = caller(space, hc)
    if BINDING in task and (not task.get("feature") or not isinstance(task[BINDING],dict)):
        raise base.Fail("The recorded Feature task owner is incomplete.")
    if task.get("feature") or BINDING in task:
        if space != task.get("space") or not F.bare(space):
            raise base.Fail("Feature tasks cannot move to another space.")
        if mine and mine != (task.get("feature"), task.get(BINDING)):
            raise base.Fail("This task belongs to another Feature.")
    elif mine:
        queued_parent=(task.get("queue") or {}).get("parent")
        if (not first or task.get("started") or task.get("agents") or task.get("space") not in (None, "", space)
                or queued_parent and queued_parent != os.environ.get("HC_TERMINAL_ID")):
            raise base.Fail("This task already belongs to other work.")
        task["feature"], proof = mine
        if proof is not None:
            task[BINDING] = proof


def parent(task, space, explicit=None, *, hc=None):
    """Verify the recorded Feature before any worker launch/queue mutation.
    Stored historic parents are not passed as explicit addresses."""
    if not task.get("feature") and BINDING not in task:
        return None
    if not F.bare(space) or task.get("space") not in (None, "", space):
        raise base.Fail("Feature tasks cannot move to another space.")
    addr, _, _ = owner(space, task.get("feature"), task.get(BINDING), hc=hc)
    if explicit and addr != explicit:
        raise base.Fail("The supplied parent is not the exact Feature Assistant.")
    return addr


def task_worker(meta, task, key):
    """Guard native Feature task workers against peers, siblings and old bindings."""
    labels = meta.get("labels") or {}
    if not task.get("feature"):
        return not labels.get("herdr.feature") and LABEL not in labels and BINDING not in task
    return bool(F.bare(meta.get("address")) and labels.get("herdr.task") == key
                and labels.get("herdr.task.space") == task.get("space")
                and labels.get("herdr.feature") == task.get("feature")
                and decode(labels.get(LABEL)) == task.get(BINDING)
                and (not task.get(BINDING) or any(a.get("address")==meta.get("address")
                     for a in [*(task.get("agents") or []), *(task.get("reviewers") or [])])))


def feature_addresses(hc=None):
    """Separate enumeration for settings notices, never Autopilot."""
    hc = hc or base.hc_json
    listing = hc("ls", "--label", "herdr.role=feature") or {}
    return {x["address"] for x in listing.get("terminals", []) if F.bare(x.get("address"))}


def guarded_send(address, text, expected, observed):
    """Stage-3a conditional terminal.send on the owner core. No shell send,
    fallback or automatic replay on an ambiguous transport result.

    False = refused before delivery, None = unknown, True = acknowledged.
    """
    try:
        a, k, _ = owner(expected["space"], expected["feature"], expected, check_only=True)
        if a != address or R.stamp(k, a) != R.stamp(observed, address):
            return False
        status = k.get("status") or {}
        state = status.get("state") if isinstance(status, dict) else status
        if state not in ("idle", "working", "done"):
            return False
        request = {"jsonrpc": "2.0", "id": 1, "method": "terminal.send",
                   "params": {"terminal": a, "text": text, "if": "working" if state == "working" else "idle"}}
    except (base.Fail, OSError, ValueError, KeyError, TypeError):
        return False
    try:
        r = conditional_rpc(request)
        for line in r.stdout.splitlines():
            try:
                receipt = json.loads(line)
            except ValueError:
                continue
            if isinstance(receipt, dict) and receipt.get("id") == 1:
                if "result" in receipt:
                    return True
                if "error" in receipt:
                    err=receipt["error"]
                    kind=(err.get("data") or {}).get("kind") if isinstance(err,dict) else None
                    return False if kind in ("blocked","busy","not_idle","not_working","condition_failed") else None
    except (OSError, base.Fail, subprocess.TimeoutExpired):
        pass
    return None


def conditional_rpc(request):
    base.guard(["hc"])
    return subprocess.run(["hc", "connect"], input=json.dumps(request) + "\n",
                          capture_output=True, text=True, timeout=120)


def recorded_task(key):
    """Read a worker's canonical owner-machine list, never a bare task ref."""
    from . import store
    if not isinstance(key, str):
        return None
    match = re.fullmatch(r"([^/\\#]+)#([1-9][0-9]*)", key)
    if not match or match[1] in (".", ".."):
        return None
    d = store.read_list(os.path.join(store.STORE, match[1] + ".json"))
    if not store.is_task_list(d) or d.get("slug", match[1]) != match[1]:
        return None
    found = [t for t in d["tasks"] if str(t.get("id")) == match[2]]
    return found[0] if len(found) == 1 else None


def bound_worker(meta):
    labels = meta.get("labels") or {}
    key = labels.get("herdr.task")
    t = recorded_task(key)
    if not t or not task_worker(meta, t, key) or not t.get(BINDING):
        return None
    return t


def verify_binding(value):
    """Owner-local durable scope fence for task list / human task actions.
    Unlike worker dispatch, read/review does not require a running parent."""
    expected = decode(value) if isinstance(value,str) else value
    if not isinstance(expected,dict) or set(expected) != {"owner","space","feature","creation","request","session"} or not all(isinstance(v,str) and v for v in expected.values()):
        raise base.Fail("Invalid Feature task scope.")
    try:
        L.core_checked(expected["owner"])
        row = record(expected["space"],expected["feature"])
        if not row or binding(row,expected["owner"]) != expected:
            raise base.Fail("The Feature task owner changed.")
    except (F.CatalogError, OSError, ValueError, KeyError, TypeError) as error:
        raise base.Fail(UNAVAILABLE) from error
    return expected
