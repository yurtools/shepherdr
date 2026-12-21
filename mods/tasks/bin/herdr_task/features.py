"""Owner-local Feature catalog. No routing, launch, recovery or policy edits here.

Both the desktop workspace-state compatibility entry and the helper-only
herdr-task entry use the same file and lock. The core's immutable ID is checked
against the caller's expected owner, not the name another machine calls it.
"""
import contextlib
import copy
import fcntl
import json
import os
import re
import sys
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

from . import admission

VERSION = 1
MAX_REQUEST = 96_000  # bounded single JSON argv, including UTF-8/context
LOCAL_REQUEST_MS = 30_000
CREATE_RECEIPT_GRACE_MS = 300_000
CREATE = ("folder", "settings", "context", "source", "autoName")
SESSION = ("tab", "pane", "session", "home", "argv", "terminal", "model", "effort", "kind", "view", "started")
LEGACY_UPDATE = ("name", "status", *SESSION, "sandbox", "approval")


class CatalogError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def app_home():
    return Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app")


def core_dir():
    # The desktop workspace database belongs to the default core on this
    # machine, not to an arbitrary throwaway core sharing the same home.
    if os.environ.get("HC_SESSION") not in (None, "", "default"):
        raise CatalogError("owner-unavailable", "The Feature catalog belongs to the default owner core.")
    return Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "herdr-core/default"


def bare(value):
    return isinstance(value, str) and value not in (".", "..") and re.fullmatch(r"[a-zA-Z0-9_.-]{1,128}", value) is not None


def identity(value, field):
    if not bare(value):
        raise CatalogError("invalid-scope", f"Use a bare {field} ID on the owner machine.")
    return value


def load(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def rows(root):
    try:
        records = parse_payload((root / "data/workspace-features.json").read_text())
    except FileNotFoundError:
        records = {}
    except ValueError:
        raise CatalogError("invalid-store", "The Feature catalog could not be read. Nothing was changed.")
    if not isinstance(records, dict) or any(not bare(k) or not isinstance(v, dict) or v.get("id") != k
                                             or not isinstance(v.get("space"), str) for k, v in records.items()):
        raise CatalogError("invalid-store", "The Feature catalog is invalid. Nothing was changed.")
    return records


def atomic(path, value, durable=False):
    fd, tmp = tempfile.mkstemp(prefix=".features-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(value, f, ensure_ascii=False, allow_nan=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        if durable:
            # A launch claim is not just a concurrent update: it must
            # survive a lost process/response before any hc run.
            parent = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def owner_id():
    core = load(core_dir() / "core.json", {})
    if not isinstance(core, dict) or not bare(core.get("id")):
        raise CatalogError("owner-unavailable", "The owner core identity is unavailable.")
    return core["id"]


def check_space(space):
    # Read only the owner's own saved layout; no desktop window is required.
    doc = load(core_dir() / "docs.json", {})
    spaces = ((doc.get("herdr-app") or {}).get("value") or {}).get("spaces")
    if not isinstance(spaces, list):
        raise CatalogError("space-unavailable", "The owner's saved spaces are unavailable.")
    if not any(isinstance(s, dict) and s.get("id") == space and not s.get("machine") for s in spaces):
        raise CatalogError("space-not-found", "This space is not on the owner machine.")


def capabilities(root):
    template = Path.home() / ".config/herdr-core/templates/feature.md"
    hooks = (root / "mods/chat", Path.home() / ".local/share/herdr/ask")
    return {
        "catalog": VERSION,
        "featureTemplatePresent": template.is_file(),
        "approvalHelperPresent": any((p / "approval-policy.py").is_file() and (p / "ask-hook.sh").is_file() for p in hooks),
        # Presence is not proof of an effective launch policy or a running agent.
        "remoteLaunch": False,
        "nativeFreshStart": 1,
        "nativeSession": 1,
        "nativeTasks": 1,
        "webIntent": 1,
        "managedAdmission": admission.VERSION,
    }


def misplaced(row):
    return not bare(row["space"])


def lookup(records, ident, space=None):
    identity(ident, "Feature")
    row = records.get(ident)
    if row is None:
        raise CatalogError("not-found", "This feature is no longer available.")
    if misplaced(row):
        raise CatalogError("misplaced", "This record belongs to a linked space but was stored here. It was not moved or opened.")
    if space is not None and row["space"] != space:
        raise CatalogError("scope-mismatch", "This feature does not belong to the requested space.")
    return row


def keys(payload, allowed):
    if set(payload) - set(allowed):
        raise CatalogError("invalid-request", "Unexpected fields in the Feature operation.")


def title(value):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 80 or "\0" in value:
        raise CatalogError("invalid-title", "Enter a Feature name of one to eighty characters.")
    return value.strip()


def parse_payload(text):
    def object_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise CatalogError("invalid-request", "Duplicate Feature request field.")
            result[key] = value
        return result

    def constant(_value):
        raise CatalogError("invalid-request", "Invalid Feature request value.")

    return json.loads(text, object_pairs_hook=object_pairs, parse_constant=constant)


def title_fields(payload):
    """Exact self-title payload, also used by the approval boundary."""
    return (isinstance(payload, dict) and set(payload) == {"id", "space", "name"} and
            bare(payload["id"]) and bare(payload["space"]) and isinstance(payload["name"], str)
            and 0 < len(payload["name"].strip()) <= 80 and "\0" not in payload["name"])


def owns_title(root, ident, space):
    """Check the stored record too, not just the terminal labels or user JSON."""
    if not bare(ident) or not bare(space):
        return False
    try:
        lookup(rows(root), ident, space)
        return True
    except (OSError, ValueError):
        return False


def validate_create(payload):
    for key in ("folder", "context"):
        if key in payload and payload[key] is not None and (not isinstance(payload[key], str) or "\0" in payload[key]):
            raise CatalogError("invalid-request", f"Invalid Feature {key}.")
    if payload.get("folder") and not os.path.isabs(payload["folder"]):
        raise CatalogError("invalid-request", "Use an absolute folder on the owner machine.")
    if "settings" in payload and (not isinstance(payload["settings"], dict) or
                                   set(payload["settings"]) & {"owner", "machine", "space"}):
        raise CatalogError("invalid-request", "Invalid Feature role selection.")
    source = payload.get("source")
    if source is not None:
        if not isinstance(source, dict) or set(source) - {"session", "message"}:
            raise CatalogError("invalid-request", "Invalid Feature source.")
        if source.get("session") is not None:
            identity(source["session"], "source session")
        if source.get("message") is not None and not isinstance(source["message"], (str, int)):
            raise CatalogError("invalid-request", "Invalid Feature source message.")
    if "autoName" in payload and type(payload["autoName"]) is not bool:
        raise CatalogError("invalid-request", "Invalid Feature title preference.")


def validate_patch(patch):
    for key, value in patch.items():
        if key in ("tab", "pane", "terminal", "session") and value is not None:
            identity(value, key)
        elif key == "status" and value not in ("active", "completed"):
            raise CatalogError("invalid-request", "Invalid Feature status.")
        elif key == "started" and value is not True:
            raise CatalogError("invalid-request", "A Feature cannot be marked as never started.")
        elif key == "kind" and value not in (None, "codex", "claude"):
            raise CatalogError("invalid-request", "Invalid Feature agent kind.")
        elif key == "view" and value not in (None, "chat", "terminal"):
            raise CatalogError("invalid-request", "Invalid Feature view.")
        elif key == "argv" and (not isinstance(value, list) or not value or
                                not all(isinstance(s, str) and "\0" not in s for s in value)):
            raise CatalogError("invalid-request", "Invalid Feature session arguments.")
        elif key in ("home", "model", "effort") and value is not None and (not isinstance(value, str) or "\0" in value):
            raise CatalogError("invalid-request", f"Invalid Feature {key}.")


def apply(root, records, command, p, strict=False):
    """Read/mutate under the shared writer lock (reads see atomic snapshots)."""
    space = p.get("space")
    if space is not None:
        identity(space, "space")
    if command == "features":
        if strict:
            return {"features": [r for r in records.values() if r["space"] == space]}
        # Do not silently migrate old controller-owned remote records. Local
        # legacy consumers can display them, but any get/update fails explicitly.
        misplaced_rows = [dict(r, misplaced=True) for r in records.values() if misplaced(r)]
        return {"features": [r for r in records.values() if not misplaced(r)] + misplaced_rows,
                "misplaced": [{"id": r["id"], "space": r["space"], "name": r.get("name")} for r in misplaced_rows]}
    if command == "feature-create":
        identity(space, "space")
        ident = identity(p["id"], "Feature") if strict else uuid.uuid4().hex
        if ident in records:
            raise CatalogError("already-exists", "This Feature ID already exists. Read the existing record before retrying.")
        if strict:
            validate_create(p)
        name = title(p.get("name", "New feature")) if strict else str(p.get("name") or "New feature").strip()[:80]
        if not name:
            raise CatalogError("invalid-title", "Enter a name.")
        row = {k: p[k] for k in CREATE if k in p}
        row.update(id=ident, space=space, name=name, created=int(time.time() * 1000), status="active", started=False)
        records[ident] = row
    else:
        row = lookup(records, p.get("id"), space)
        if command == "feature-get":
            return row
        if command == "feature-name":
            # Manual rename (or a first auto-title) wins against every late auto-title.
            if not row.get("autoName"):
                return row
            patch = {"name": title(p.get("name"))}
        elif command == "feature-update":
            patch = {k: p[k] for k in LEGACY_UPDATE if k in p}
            if not strict:
                # Older callers send the entire capture row and may omit space.
                # Never accept a controller-qualified binding in the owner store.
                patch = {k: v for k, v in patch.items() if k != "started" or v is True}
            validate_patch(patch)
            if row.get("creation") and set(patch) - {"name", "status"}:
                raise CatalogError("invalid-request", "Use the verified Feature launch/view contract for this record.")
        else:
            raise CatalogError("invalid-request", "Unknown Feature operation.")
        if "name" in patch:
            patch["name"] = title(patch["name"]) if strict else str(patch["name"]).strip()[:80]
            if not patch["name"]:
                raise CatalogError("invalid-title", "Enter a name.")
            row["autoName"] = False
        row.update(patch)
    atomic(root / "data/workspace-features.json", records)
    return row


@contextlib.contextmanager
def observation(root, owner, space, ident):
    """Read-only exact-row snapshot, fenced again after slow observations.

    No shared writer lock, directory creation or catalog mutation is required.
    Unrelated Feature writes may proceed; a changed target cannot publish a
    stale read as fresh.
    """
    if owner != owner_id():
        raise CatalogError("owner-mismatch", "The link did not reach the expected owner core.")
    records = rows(root)
    expected = copy.deepcopy(lookup(records, ident, space))
    yield records
    if owner != owner_id():
        raise CatalogError("owner-mismatch", "The link did not reach the expected owner core.")
    if lookup(rows(root), ident, space) != expected:
        raise CatalogError("view-changed", "The Feature record changed during observation. Refresh it.")


@contextlib.contextmanager
def writer(root, owner=None):
    data = root / "data"
    data.mkdir(parents=True, exist_ok=True)
    with (data / "workspace-state.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if owner is not None and owner != owner_id():
            raise CatalogError("owner-mismatch", "The link did not reach the expected owner core.")
        yield rows(root)


def operate(root, command, payload, strict=False, owner=None):
    def checked(records=None):
        if owner is not None and owner != owner_id():
            raise CatalogError("owner-mismatch", "The link did not reach the expected owner core.")
        if strict and command in ("features", "feature-create"):
            check_space(payload["space"])
        return apply(root, rows(root) if records is None else records, command, payload, strict)

    if command in ("features", "feature-get"):
        return checked()
    with writer(root) as records:
        return checked(records)


def legacy(command, payload, root=None):
    """Unqualified local workspace-state callers keep their original shapes."""
    if not isinstance(payload, dict):
        raise CatalogError("invalid-request", "Expected a Feature object.")
    if "owner" in payload or "machine" in payload:
        raise CatalogError("invalid-scope", "Use the owner-scoped Feature API for linked machines.")
    return operate(root or app_home(), command, payload)


def request_local_open(payload, root=None, *, create=False):
    """Ask the already-running local window to use its ordinary Feature path.

    Catalog creation alone is not a launch receipt. This additive operation
    keeps role selection, admission, view placement and recovery in the native
    controller; it neither starts a second window nor enables linked launch.
    """
    if not isinstance(payload, dict):
        raise CatalogError('invalid-request', 'Expected a Feature object.')
    keys(payload, ('name', 'space', 'wait') if create else ('id', 'space', 'wait'))
    space = identity(payload.get('space'), 'space')
    if type(payload.get('wait', True)) is not bool:
        raise CatalogError('invalid-request', 'Expected a boolean wait choice.')
    root = root or app_home()
    owner = owner_id()
    check_space(space)
    nonce = uuid.uuid4().hex
    if create:
        ident, name, created = nonce, title(payload.get('name')), None
    else:
        ident = identity(payload.get('id'), 'Feature')
        row = lookup(rows(root), ident, space)
        if row.get('creation'):
            raise CatalogError('unsupported', 'Use the verified managed Feature lifecycle for this record.')
        created = row.get('created')
    directory = root / 'data/feature-open-requests'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Keep compact settled evidence. Old creation receipts expire after a
    # grace period so an IDE crash cannot retain their names indefinitely.
    settled = []
    now = int(time.time() * 1000)
    for entry in directory.glob('*.json'):
        if not re.fullmatch(r'[0-9a-f]{32}\.json', entry.name):
            continue
        try:
            old = load(entry, {})
            if isinstance(old, dict) and old.get('version') == 1 and old.get('nonce') == entry.stem and type(old.get('at')) is int:
                if old.get('phase') in ('opened', 'error'):
                    settled.append((old['at'], entry))
                elif old.get('name') and now - old['at'] > CREATE_RECEIPT_GRACE_MS:
                    entry.unlink()
        except (OSError, ValueError):
            continue
    for _, entry in sorted(settled, key=lambda item: item[0], reverse=True)[32:]:
        with contextlib.suppress(FileNotFoundError):
            entry.unlink()
    path = directory / (nonce + '.json')
    request = dict(version=1, nonce=nonce, id=ident, space=space, owner=owner,
                   created=created, at=now, phase='queued')
    if create:
        request['name'] = name
    atomic(path, request)
    dispatched = True
    try:
        result = subprocess.run(['herdr-app', 'do', 'tabs-tasks.feature-open-' + nonce],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        dispatched = result.returncode == 0
        if not dispatched and not create:
            raise CatalogError('window-unavailable', 'The local IDE did not confirm the Feature open request. Reopen this Feature after the IDE is available.')
    except OSError as error:
        if create:
            path.unlink(missing_ok=True)
            raise CatalogError('window-unavailable', 'The local IDE is unavailable. Open the IDE before retrying.') from error
        raise CatalogError('window-unavailable', 'The local IDE did not confirm the Feature open request. Nothing was restarted.') from error
    except subprocess.TimeoutExpired as error:
        if not create:
            raise CatalogError('window-unavailable', 'The local IDE did not confirm the Feature open request. Nothing was restarted.') from error
        dispatched = False
    deadline = time.monotonic() + (25 if dispatched and payload.get('wait', True) else 0)
    receipt = {'id': ident, 'space': space, 'request': nonce}
    immutable = ('version', 'nonce', 'id', 'space', 'owner', 'created', 'at') + (('name',) if create else ())
    while True:
        reply = load(path, {})
        if not isinstance(reply, dict) or any(reply.get(k) != request[k] for k in immutable):
            raise CatalogError('request-changed', 'The Feature open request changed. Inspect its current view.')
        if reply.get('phase') == 'opened':
            if create and (owner_id() != owner or not bare(reply.get('terminal'))):
                return {**receipt, 'pending': True}
            return {**receipt, 'opened': True, 'terminal': reply.get('terminal')}
        if reply.get('phase') == 'error':
            if create:
                record = rows(root).get(ident)
                if record and record.get('space') == space:
                    return {**receipt, 'pending': True}
                raise CatalogError('open-failed', 'The IDE could not create the Feature. Check the space and its Feature Assistant settings.')
            raise CatalogError('open-failed', str(reply.get('error') or 'The Feature did not open.'))
        if time.monotonic() >= deadline:
            return {**receipt, 'pending': True}
        time.sleep(.1)


def create_local_open_record(payload, root=None):
    """Reserve the stable local Feature ID while the native request is claimed."""
    if not isinstance(payload, dict):
        raise CatalogError('invalid-request', 'Expected a Feature object.')
    keys(payload, ('nonce', 'folder', 'settings'))
    nonce = payload.get('nonce')
    if not isinstance(nonce, str) or not re.fullmatch(r'[0-9a-f]{32}', nonce):
        raise CatalogError('invalid-request', 'Invalid local Feature request.')
    root = root or app_home()
    owner = owner_id()
    path = root / 'data/feature-open-requests' / (nonce + '.json')
    with writer(root, owner) as records:
        request = load(path, {})
        if (not isinstance(request, dict) or request.get('version') != 1 or request.get('nonce') != nonce
                or request.get('id') != nonce or request.get('phase') != 'processing' or request.get('owner') != owner
                or request.get('created') is not None or type(request.get('at')) is not int
                or not 0 <= int(time.time() * 1000) - request['at'] <= LOCAL_REQUEST_MS):
            raise CatalogError('invalid-request', 'The local Feature creation request is invalid or expired.')
        space = identity(request.get('space'), 'space')
        check_space(space)
        fields = {key: payload[key] for key in ('folder', 'settings') if key in payload}
        return apply(root, records, 'feature-create',
                     dict(fields, id=nonce, space=space, name=title(request.get('name'))), strict=True)


def catalog(payload):
    """Versioned request. The transport must have reached the expected owner."""
    if not isinstance(payload, dict) or type(payload.get("version")) is not int or payload["version"] != VERSION:
        raise CatalogError("unsupported", "Unsupported Feature catalog version.")
    owner = identity(payload.get("owner"), "owner core")
    if owner != owner_id():
        raise CatalogError("owner-mismatch", "The link did not reach the expected owner core.")
    space = identity(payload.get("space"), "space")
    root = app_home()
    op = payload.get("op")
    if "admission" in payload and (type(payload["admission"]) is not int or payload["admission"] != admission.VERSION):
        raise CatalogError("unsupported", "Unsupported managed admission protocol.")
    base = ("version", "owner", "space", "op", "admission")
    if op == "capabilities":
        keys(payload, base)
        return {"owner": owner, "space": space, "capabilities": capabilities(root)}
    if op == "list":
        keys(payload, base)
        return {"owner": owner, "space": space, **operate(root, "features", {"space": space}, strict=True, owner=owner)}
    if op in ("create-native", "fresh-start", "observe-start", "view-find", "view-bind", "view-reserve", "view-detach", "view-dispatch", "view-cancel", "session-sync", "session-check"):
        from . import feature_launch as L
        ident = identity(payload.get("id"), "Feature")
        if op == "create-native":
            keys(payload, (*base, "id", "name", "context", "source", "autoName", "request"))
            feature = L.create_native(root, owner, space, payload)
        else:
            request = identity(payload.get("request"), "fresh-start request")
            if op in ("session-sync", "session-check"):
                from . import feature_session
                keys(payload, (*base, "id", "request", "stamp"))
                feature = feature_session.sync(root, owner, space, ident, request, payload.get("stamp"), check_only=op=="session-check")
            elif op in ("view-dispatch", "view-cancel"):
                keys(payload, (*base, "id", "request", "revision", "token", "route", "generation"))
                feature = L.transition_view(root, owner, space, ident, request, payload, op == "view-dispatch")
            elif op == "view-detach":
                keys(payload, (*base, "id", "request", "revision", "route", "generation"))
                feature = L.detach_view(root, owner, space, ident, request, payload)
            elif op == "view-reserve":
                keys(payload, (*base, "id", "request", "revision", "token", "route", "claim", "generation"))
                feature = L.reserve_view(root, owner, space, ident, request, payload)
            elif op == "view-bind":
                keys(payload, (*base, "id", "request", "tab", "pane", "view", "revision", "route", "generation"))
                feature = L.bind_view(root, owner, space, ident, request, payload)
            else:
                if op == "view-find":
                    keys(payload, (*base, "id", "request", "route", "generation", "checkOnly"))
                    if type(payload.get("checkOnly", False)) is not bool:
                        raise CatalogError("invalid-request", "Expected a read-only observation flag.")
                    feature = L.find_view(root, owner, space, ident, request, payload.get("route"), payload.get("generation"), payload.get("checkOnly", False))
                else:
                    keys(payload, (*base, "id", "request", *(("admissionEpoch",) if op=="fresh-start" else ())))
                    if op=="fresh-start":
                        feature = L.fresh_start(root, owner, space, ident, request, payload.get("admissionEpoch"))
                    else:
                        feature = L.reconcile(root, owner, space, ident, request)
        return {"owner": owner, "space": space, "feature": feature}
    if op not in ("create", "get", "rename", "status", "session"):
        raise CatalogError("invalid-request", "Unknown Feature catalog operation.")
    ident = identity(payload.get("id"), "Feature")
    fields = {"create": ("name", *CREATE), "get": (), "rename": ("name",),
              "status": ("status",), "session": SESSION}[op]
    keys(payload, (*base, "id", *fields))
    p = {k: payload[k] for k in ("space", "id", *fields) if k in payload}
    if op == "rename":
        p["name"] = title(p.get("name"))
    if (op == "status" and "status" not in p) or (op == "session" and not any(k in p for k in SESSION)):
        raise CatalogError("invalid-request", "Missing Feature update.")
    command = {"create": "feature-create", "get": "feature-get"}.get(op, "feature-update")
    return {"owner": owner, "space": space, "feature": operate(root, command, p, strict=True, owner=owner)}


def self_name(payload):
    """Only the actual local Feature terminal may use this narrow operation."""
    if not title_fields(payload):
        raise CatalogError("invalid-request", "Supply only your own space, Feature ID and name.")
    from .base import not_real
    from .approvals import hc_get
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not bare(terminal):
        raise CatalogError("scope-mismatch", "No local Feature terminal identity.")
    if not_real():
        raise CatalogError("scope-mismatch", "No verified local core environment.")
    meta = hc_get(terminal)
    labels = meta.get("labels") or {}
    if (meta.get("state") != "live" or meta.get("address", terminal) != terminal or labels.get("herdr.task")
            or labels.get("herdr.role") != "feature" or labels.get("herdr.feature") != payload["id"]
            or (labels.get("herdr.coordinator.space") or labels.get("herdr.space")) != payload["space"]):
        raise CatalogError("scope-mismatch", "Only the Feature Assistant can name its own record.")
    return {"feature": operate(app_home(), "feature-name", payload, strict=True)}


def cli(command, args):
    try:
        if len(args) != 1 or len(args[0].encode("utf-8")) > MAX_REQUEST:
            raise CatalogError("invalid-request", "Supply one bounded Feature JSON argument.")
        payload = parse_payload(args[0])
        result = catalog(payload) if command == "feature-catalog" else self_name(payload)
        print(json.dumps({"version": VERSION, **result}, ensure_ascii=False))
        return 0
    except CatalogError as e:
        error = {"code": e.code, "message": str(e)}
    except admission.Refused as e:
        error = {"code": "admission-held", "message": str(e)}
    except (OSError, ValueError, TypeError, AttributeError):
        error = {"code": "error", "message": "Feature operation could not be completed."}
    print(json.dumps({"version": VERSION, "error": error}))
    return 1
