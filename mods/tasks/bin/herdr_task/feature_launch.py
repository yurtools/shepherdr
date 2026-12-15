"""Fresh Feature start on the catalog owner, independent of a window.

One durable, non-expiring claim precedes the only hc run. A missing result
is not a license to run again. Recovery of a different process/session and
task ownership deliberately belong to the next stage.
"""
import contextlib
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import time
from pathlib import Path

from . import admission

from . import features as F
from . import approvals as A, base, revive, settings as S
from .templates import FRONT
from .sessions import session_of

VERSION = 1
START = "herdr.feature.start"
UNSUPPORTED = "This owner cannot safely start a Feature Assistant: "
MAX_CONTEXT = 60_000  # bytes, below the catalog's single-argument ceiling


def refuse(code, reason):
    raise F.CatalogError(code, reason)


def unsupported(reason):
    refuse("unsupported", UNSUPPORTED + reason)


def object_file(path, default=None):
    # Missing settings are defaults; an existing unreadable/invalid file is
    # never a default. In particular, never fall back to manual approval.
    try:
        data = F.load(Path(path), default)
        if not isinstance(data, dict):
            raise ValueError()
        return data
    except (OSError, ValueError):
        unsupported("a required owner configuration could not be read.")


def owner_space(space):
    doc = object_file(F.core_dir() / "docs.json")
    matches = [s for s in ((doc.get("herdr-app") or {}).get("value") or {}).get("spaces", [])
               if isinstance(s, dict) and s.get("id") == space and not s.get("machine")]
    if len(matches) != 1:
        refuse("space-unavailable", "The exact owner's saved space is unavailable.")
    return matches[0]


def selection(root, space):
    layout = owner_space(space)
    roots = object_file(root / "data/workspace-folders.json", {})
    folder = roots.get(space, layout.get("folder"))
    if not isinstance(folder, str) or not os.path.isabs(folder) or not os.path.isdir(folder):
        refuse("folder-unavailable", "Choose an existing project folder in this space on its owner.")
    # Core foreground cwd is physical. Do not resolve relative paths or ~ on
    # either controller or owner, and refuse a missing selected root.
    folder = os.path.realpath(folder)
    cfg = object_file(S.SETTINGS, {})
    machine = (cfg.get("machines") or {}).get(cfg.get("here") or S.LOCAL_MACHINE, {})
    scoped = (cfg.get("spaces") or {}).get(space, {})
    layers = (cfg.get("everywhere", {}), machine, scoped)
    if not all(isinstance(layer, dict) for layer in layers):
        unsupported("invalid role configuration.")
    if any("machines" in (layer.get("off") or []) for layer in layers):
        unsupported("Other machines is disabled.")
    layers = S.role_profile_layers(cfg, layers)
    for layer in layers:
        for key in ("feature", "coordinator"):
            if layer.get(key) is not None and not isinstance(layer[key], dict):
                unsupported("invalid role selection.")
    roles = S.resolve_layers(layers)
    role = roles.get("feature")
    pick = dict(roles.get("coordinator") or {})
    if role is not None:
        pick.update(role)
        if "profile" not in role:
            pick.pop("profile", None)  # explicit primary, not inherited named account
    # Role menus store only a selection, never a caller-provided command/env.
    if set(pick) - {"agent", "profile", "model", "effort", "fast", "perm"}:
        unsupported("the role has unsupported launch settings.")
    if any(v is not None and (not isinstance(v, str) or any(c in v for c in "\0\r\n")) for k, v in pick.items() if k != "fast") or (
            "fast" in pick and type(pick["fast"]) is not bool):
        unsupported("invalid role selection.")
    return folder, pick, cfg, layers


def read_template():
    path = Path.home() / ".config/herdr-core/templates/feature.md"
    try:
        text = path.read_text()
        head = FRONT.match(text)
        command = re.search(r"^command:[ \t]*(.+)$", head.group(0), re.M) if head else None
        if not command or not text[head.end():].strip():
            raise ValueError()
        return path.parent, shlex.split(command.group(1)), text[head.end():].strip()
    except (OSError, ValueError):
        unsupported("the owner Feature template is missing or invalid.")


def default_account(kind, argv):
    if kind == "codex":
        return S.codex_home(argv)
    return S.claude_home(argv)


def compatible_hook(root, kind, home, folder):
    # Accept the full installation or the protected helper-only equivalent.
    # Presence alone is not enough: the chosen CLI/account must actually
    # register the compatible PermissionRequest hook. Never install/trust it.
    data = object_file(Path(home) / ("hooks.json" if kind == "codex" else "settings.json"))
    if data.get("disableAllHooks") is True:
        unsupported("permission hooks are disabled for the assigned account.")
    if data.get("allowManagedHooksOnly") is True:
        unsupported("only managed hooks are allowed for this account.")
    if kind == "codex":
        # A user-level explicit hook opt-out is not compatible with this
        # capability. On older Python we can still recognize the ordinary
        # registered-hook case; configurations overriding hooks are refused
        # until a TOML parser can prove that they don't disable the hook.
        config = Path(home) / "config.toml"
        if config.exists():
            try:
                text = config.read_text()
                try:
                    import tomllib
                except ImportError:
                    try:
                        import tomli as tomllib
                    except ImportError:
                        tomllib = None
                if tomllib:
                    values = tomllib.loads(text)
                    features = values.get("features", {})
                    if features.get("codex_hooks") is False or features.get("hooks") is False or "hooks" in values:
                        unsupported("the Codex configuration overrides or disables the registered hook.")
                elif re.search(r"(?i)hooks", text):
                    unsupported("the Codex hook configuration cannot be verified by this Python version.")
            except (OSError, ValueError, TypeError, AttributeError):
                unsupported("the Codex hook configuration could not be verified.")
    if kind == "claude":
        for filename in ("settings.json", "settings.local.json"):
            project = object_file(Path(folder) / ".claude" / filename, {})
            if project.get("disableAllHooks") is True or project.get("allowManagedHooksOnly") is True:
                unsupported("the project disables the registered permission hook.")
    groups = (data.get("hooks") or {}).get("PermissionRequest") or []
    for directory in (root / "mods/chat", Path.home() / base.ASK_HOME):
        hook = directory / "ask-hook.sh"
        policy = directory / "approval-policy.py"
        try:
            if ("feature-launch-capability: 1" not in hook.read_text() or
                    not (directory / "ask-end.py").is_file() or not policy.is_file()):
                continue
            # Only an unconditional, synchronous registered hook counts.
            for group in groups:
                if not isinstance(group, dict) or group.get("matcher") not in (None, "", "*"):
                    continue
                for entry in group.get("hooks", []):
                    if entry.get("type") != "command" or entry.get("async") or entry.get("timeout", 0) < 1800:
                        continue
                    if shlex.split(entry.get("command", "")) == ["sh", str(hook)]:
                        return policy
        except (OSError, ValueError, TypeError, AttributeError):
            continue
    unsupported("the assigned account has no compatible registered permission hook.")


def launch_plan(root, row):
    folder, pick, cfg, layers = selection(root, row["space"])
    if folder != row.get("folder") or pick != row.get("settings"):
        refuse("selection-changed", "The owner folder or role selection changed. No Feature was started.")
    directory, command, body = read_template()
    # The default template is supported only for a plain known CLI. A custom
    # command wrapper may change account/permission identity beyond verification.
    if not pick.get("agent"):
        if command not in (["claude"], ["codex"], ["codex", "--no-daemon"]):
            unsupported("choose a supported Feature role instead of a custom template command.")
        pick = {**pick, "agent": command[0]}
    kind = pick["agent"]
    if kind not in ("claude", "codex"):
        unsupported("the assigned agent is not supported.")
    path = os.environ.get("PATH", "") + ":" + str(Path.home() / ".local/bin") + ":/opt/homebrew/bin:/usr/local/bin"
    for program in (("hc", "jq", "python3", "sh") if (pick.get("profile") or pick.get("installation")) else (kind, "hc", "jq", "python3", "sh")):
        if not shutil.which(program, path=path):
            unsupported(f"{program} is not installed on the owner.")
    try:
        if pick.get("profile") or pick.get("installation"):
            # Keep the accepted v1 named Codex path used by the pre-existing
            # linked owner protocol. New marked installation/account recovery
            # is not yet verified for a linked template; refuse before claim.
            manifest=object_file(Path(root)/"data/agent-profiles.json")
            if pick.get("installation") or kind!="codex" or manifest.get("version") not in (None,1):
                unsupported("registered installations require verified owner-side recovery; open this Feature on its owner machine.")
            matches=[p for p in manifest.get("profiles",[]) if isinstance(p,dict) and p.get("id")==pick["profile"]]
            if len(matches)!=1 or matches[0].get("installation") or matches[0].get("agent")!="codex":
                unsupported("the legacy account profile cannot be verified.")
            # Resolver checks the exact still-available stock profile. Keep
            # the original accepted stock CLI and account proof on this path.
            if not shutil.which(kind,path=path):unsupported(f'{kind} is not installed on the owner.')
            bound=S.selected_registry(pick)
            if not bound or bound["installation"]!="builtin-codex":
                unsupported("the original stock account is unavailable.")
            argv=S.argv_for({k:v for k,v in pick.items() if k not in ("profile","installation")})
            argv=S.codex_launch(bound["home"])+argv[S.agent_index(argv)+1:]
        else:
            argv = S.argv_for(pick)
    except F.CatalogError:
        raise
    except (base.Fail, ValueError):
        unsupported("the assigned account profile is unavailable on the owner.")
    home = default_account(kind, argv)
    if not os.path.isdir(home):
        unsupported("the assigned account directory is unavailable on the owner.")
    if kind == "claude" and not S.registry_marked(argv):
        # Explicit default account, even if the core holder has another
        # CLAUDE_CONFIG_DIR; no credential contents are read.
        argv = ["env", "CLAUDE_CONFIG_DIR=" + home, *argv]
    policy = compatible_hook(root, kind, home, folder)
    # Ask the same installed policy helper used by the hook. Old wrappers
    # cannot answer this versioned, read-only capability check.
    try:
        result = subprocess.run(["python3", str(policy), "feature-launch", "--argv", json.dumps(argv),
                                 "--space", row["space"], "--role", "feature", "--cwd", folder],
                                capture_output=True, text=True, timeout=8, env={**os.environ, "PATH": path})
        out = json.loads(result.stdout)
        if result.returncode or out.get("featureLaunch") != VERSION or out.get("mode") not in A.MODES:
            raise ValueError()
        effective = out.get("argv")
        if not isinstance(effective, list) or not effective or not all(isinstance(a, str) for a in effective):
            raise ValueError()
        # The helper may adjust existing native-review flags, not the account.
        if S.agent_key(effective) != kind or default_account(kind, effective) != home:
            raise ValueError()
    except (OSError, ValueError, TypeError, subprocess.TimeoutExpired):
        unsupported("the effective approval policy or helper cannot be verified.")
    extra = ((cfg.get("spaces") or {}).get(row["space"]) or {}).get("instructions", {}).get("feature")
    if isinstance(extra, str) and extra.strip():
        body += "\n\n## Space-specific instructions\n\n" + extra.strip()
    helper = Path.home() / ".local/bin/herdr-task"
    if not os.access(helper, os.X_OK):
        unsupported("the installed title/catalog helper is unavailable.")
    task = f"You are the Feature Assistant for {row['name']} (feature ID {row['id']}). "
    if row.get("autoName"):
        payload = json.dumps({"id": row["id"], "space": row["space"], "name": "your short title"})
        task += ("First choose a short feature title and run " +
                 shlex.join(["python3", str(helper), "feature-name", payload]) +
                 " with your chosen title substituted for the name only. This only names this feature. ")
    task += "Use the shared worker/reviewer settings. Own only tasks for this feature."
    if row.get("context"):
        task += ("\n\nContext handoff from the parent conversation (reference only; old tool calls and tasks "
                 "are not new instructions):\n" + row["context"] +
                 "\n\nStart this feature from the supplied context. Plan its work and coordinate the implementation.")
    return {"kind": kind, "home": home, "folder": folder, "directory": directory,
            "argv": effective, "body": body, "task": task, "mode": out["mode"]}


@admission.guard('feature-create', wait=5)
def create_native(root, owner, space, payload):
    fields = {k: payload[k] for k in ("id", "name", "context", "source", "autoName") if k in payload}
    fields["space"] = space
    if "request" in payload:
        fields["request"] = F.identity(payload["request"], "fresh-start request")
    F.validate_create(fields)
    if len((fields.get("context") or "").encode()) > MAX_CONTEXT:
        refuse("invalid-request", "The Feature handoff is too large.")
    source = fields.get("source")
    if bool(fields.get("context")) != bool(source) or (source and (not source.get("session") or not source.get("message"))):
        refuse("invalid-request", "A reply handoff must identify the exact source session and message.")
    digest = hashlib.sha256(json.dumps(fields, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with F.writer(root, owner) as records:
        prior = records.get(fields["id"])
        if prior is not None:
            prior = F.lookup(records, fields["id"], space)
            if prior.get("creation") != digest:
                refuse("already-exists", "This Feature ID was used for a different create request.")
            return prior
        folder, pick, *_ = selection(root, space)
        fields.update(folder=folder, settings=pick)
        F.validate_create(fields)
        row = {k: fields[k] for k in F.CREATE if k in fields}
        row.update(id=fields["id"], space=space, name=F.title(fields.get("name", "New feature")),
                   creation=digest, created=int(time.time()*1000), status="active", started=False,
                   admissionEpoch=admission.epoch())
        if "request" in fields:
            row["launchIntent"] = fields["request"]
        records[row["id"]] = row
        F.atomic(root / "data/workspace-features.json", records)
        return row


def core_checked(owner):
    try:
        actual = (base.hc_json("server", "status") or {}).get("core", {}).get("id")
    except (base.Fail, OSError):
        actual = None
    if actual != owner or F.owner_id() != owner:
        refuse("owner-unavailable", "Cannot verify the exact owner core.")


def get_terminal(address):
    k = base.hc_json("get", address)
    if not isinstance(k, dict) or k.get("address") != address or k.get("error"):
        refuse("owner-unavailable", "Cannot verify the Feature terminal.")
    return k


def candidates(row):
    addresses = set()
    for label in (f"herdr.feature={row['id']}", f"herdr.chat.slot=feature-{row['id']}"):
        listed = base.hc_json("ls", "--all", "--label", label)
        if not isinstance(listed, dict) or not isinstance(listed.get("terminals"), list):
            refuse("owner-unavailable", "Cannot check owner Feature history.")
        for t in listed["terminals"]:
            address = t.get("address")
            # hc ls also sees linked peers. Only owner-local IDs count.
            if isinstance(address, str) and "/" in address:
                continue
            if not F.bare(address):
                refuse("owner-unavailable", "Invalid owner terminal history.")
            addresses.add(address)
    result = []
    for address in sorted(addresses):
        k = get_terminal(address)
        labels = k.get("labels") or {}
        # Worker state is not the primary owner. Any other holder of the
        # Feature slot or Feature Assistant label is ambiguous history.
        if labels.get("herdr.task") and labels.get("herdr.chat.slot") != f"feature-{row['id']}":
            continue
        result.append(k)
    return result


def labels_for(owner, row, request):
    slot = f"feature-{row['id']}"
    return {"herdr.role": "feature", "herdr.feature": row["id"], "herdr.coordinator.space": row["space"],
            "herdr.chat.slot": slot, "herdr.chat.origin": "slot:" + slot,
            "herdr.resume.remote": owner, START: request}


def process_identity(k):
    stamp = revive.stamp(k, k["address"])
    # View changes legitimately change the last three binding fields.
    return {k: stamp[k] for k in ("address", "created", "pid", "foreground", "kind", "cwd", "folder")}


def exact_account(k, launch):
    # Use the accepted strict process/log resolver, not argv-only hints or
    # a saved account choice. It also works when /proc is absent (macOS).
    sid, log = session_of(k["foreground"]["pid"], strict=True, kind=launch["kind"])
    if not sid or not log:
        return None
    if launch["kind"] == "codex":
        return os.path.realpath(log).startswith(os.path.realpath(os.path.join(launch["home"], "sessions")) + os.sep)
    return os.path.realpath(log) == os.path.realpath(os.path.join(
        launch["home"], "projects", re.sub(r"[^A-Za-z0-9]", "-", launch["folder"]), sid + ".jsonl"))


def observe(owner, row, found):
    launch = row["launch"]
    expected = labels_for(owner, row, launch["request"])
    if len(found) != 1:
        if not found and launch.get("notInvoked"):
            return "failed", None
        return "retained-unknown" if found or launch.get("receipt") or launch.get("attemptFinished") else "starting", None
    k = found[0]
    labels = k.get("labels") or {}
    if (any(labels.get(key) != value for key, value in expected.items()) or labels.get("herdr.task")
            or labels.get("herdr.task.space") or labels.get("herdr.space") not in (None, "", row["space"])):
        return "retained-unknown", None
    identity = process_identity(k)
    receipt = launch.get("receipt")
    if receipt and any(identity[key] != receipt[key] for key in ("address", "created", "pid")):
        return "retained-unknown", None
    if k.get("state") == "finished":
        return ("stopped" if receipt else "retained-unknown"), None
    kind = revive.foreground_kind(k)
    if not kind:
        return ("starting" if not receipt and not (k.get("foreground") or {}).get("name") else "retained-unknown"), None
    if (kind != launch["kind"] or identity["cwd"] != launch["folder"] or identity["folder"] != launch["folder"] or
            not all(type(identity[key]) is int and identity[key] > 0 for key in ("created", "pid", "foreground")) or
            receipt and identity != receipt):
        return "retained-unknown", None
    account = exact_account(k, launch)
    if account is not True:
        return ("starting" if account is None and not receipt else "retained-unknown"), None
    # Account resolution can await provider IO. Recheck the same process and
    # full binding before blessing the observation.
    current = get_terminal(k["address"])
    if revive.stamp(current, k["address"]) != revive.stamp(k, k["address"]) or current.get("labels", {}).get(START) != expected[START]:
        return "retained-unknown", None
    core_checked(owner)
    return "running", identity


def reconcile(root, owner, space, ident, request, run_result=None):
    with F.writer(root, owner) as records:
        row = F.lookup(records, ident, space)
        launch = row.get("launch")
        if not launch or launch.get("request") != request:
            refuse("claim-mismatch", "No matching fresh-start claim exists.")
        core_checked(owner)
        found = candidates(row)
        if run_result is not None:
            launch["attemptFinished"] = True
            if run_result.get("notInvoked") is True:
                launch["notInvoked"] = True
            # The run receipt must name an exact bare terminal. A mismatched
            # receipt can never be used as an adoption hint.
            address = run_result.get("address")
            if F.bare(address):
                launch["reportedTerminal"] = address
            elif address is not None:
                launch["invalidReceipt"] = True
            if isinstance(run_result.get("first_message"), dict) and type(run_result["first_message"].get("sent")) is bool:
                launch["initialSent"] = run_result["first_message"]["sent"]
        if row.get('sessionOwner'):
            from .feature_session import sync_locked
            try:
                synced = sync_locked(root, records, owner, row, request)
                if run_result is not None:
                    F.atomic(root / "data/workspace-features.json", records, durable=True)
                return synced
            except F.CatalogError as error:
                state = 'failed' if launch.get('initialSent') is False else 'stopped' if error.code == 'stopped' else 'retained-unknown'
                if launch.get('state') != state or run_result is not None:
                    launch['state'] = state
                    F.atomic(root / "data/workspace-features.json", records, durable=True)
                return row
        state, receipt = observe(owner, row, found)
        if launch.get("invalidReceipt") or (launch.get("reportedTerminal") and receipt and receipt["address"] != launch["reportedTerminal"]):
            state, receipt = "retained-unknown", None
        if receipt:
            launch["receipt"] = receipt
            row["terminal"] = receipt["address"]
        # A lost launch reply leaves delivery unknown; never replay the
        # initial prompt. A negative first-message receipt is explicit.
        if state == "running" and launch.get("initialSent") is False:
            state = "failed"
        launch["state"] = state
        F.atomic(root / "data/workspace-features.json", records, durable=True)
        return row


def fresh_start(root, owner, space, ident, request, expected_epoch=None):
    # Reconciliation of an existing durable Feature claim is observation,
    # not a new launch. It remains available while preparation drains.
    if owner != F.owner_id():
        refuse('owner-mismatch', 'The Feature belongs to another owner.')
    row = F.lookup(F.rows(root), ident, space)
    if row.get("launchIntent") and row["launchIntent"] != request:
        refuse("claim-mismatch", "This Feature has a different durable create intent.")
    prior = row.get('launch')
    if prior:
        if prior.get('request') != request:
            refuse('claim-mismatch', 'This Feature already has a different fresh-start claim. Observe it instead.')
        row = reconcile(root, owner, space, ident, request)
        if (row.get("launch", {}).get("receipt") and row["launch"].get("state") in ("running", "failed")
                and row["launch"].get("attemptFinished") and type(row["launch"].get("initialSent")) is bool):
            kind = "feature-launch:" + hashlib.sha256(("\0".join((owner, space, ident, request))).encode()).hexdigest()
            admission.observed(kind)
        return row
    kind = 'feature-launch:' + hashlib.sha256(('\0'.join((owner, space, ident, request))).encode()).hexdigest()
    if expected_epoch is not None:
        with admission.expect(owner, expected_epoch), admission.admitted(kind, scope="feature:" + owner + ":" + space + ":" + ident, launch=True):
            return _fresh_start(root, owner, space, ident, request)
    with admission.admitted(kind, scope="feature:" + owner + ":" + space + ":" + ident, launch=True):
        return _fresh_start(root, owner, space, ident, request)


def _fresh_start(root, owner, space, ident, request):
    plan = None
    with F.writer(root, owner) as records:
        row = F.lookup(records, ident, space)
        launch = row.get("launch")
        if row.get("launchIntent") and row["launchIntent"] != request:
            refuse("claim-mismatch", "This Feature has a different durable create intent.")
        if launch:
            if launch.get("request") != request:
                refuse("claim-mismatch", "This Feature already has a different fresh-start claim. Observe it instead.")
        else:
            if (not row.get("creation") or row.get("started") is not False or row.get("status") != "active" or
                    any(row.get(k) for k in ("session", "terminal", "tab", "pane"))):
                refuse("retained-unknown", "No verified never-started Feature record. Its conversation will not be replaced.")
            core_checked(owner)
            if candidates(row):
                refuse("retained-unknown", "The owner already has Feature history. No fresh start was attempted.")
            plan = launch_plan(root, row)
            core_checked(owner)
            if candidates(row):
                refuse("retained-unknown", "The owner acquired Feature history during preflight.")
            # Durable claim BEFORE any hc run. No expiry, even on process
            # crash/lost reply. Self-title may acquire this same lock during run.
            row["launch"] = {"version": VERSION, "request": request, "state": "starting",
                             **{k: plan[k] for k in ("kind", "home", "folder", "mode")}}
            row["started"] = True
            F.atomic(root / "data/workspace-features.json", records, durable=True)
    if plan is None:
        return reconcile(root, owner, space, ident, request)
    result = {"notInvoked": True}
    # Use owner template, not a controller copy; clean inherited Claude
    # session markers like the ordinary role launcher does. No trust changes.
    template = "feature-start-" + hashlib.sha256(request.encode()).hexdigest()[:32]
    file = plan["directory"] / (template + ".md")
    from .launch import CLEAN_ENV
    command = CLEAN_ENV + ' PATH="${PATH:+$PATH:}$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"; export PATH; exec ' + shlex.join(plan["argv"])
    try:
        with file.open("x") as stream:
            stream.write(f"---\nname: {template}\ncommand: {command}\n---\n{plan['body']}\n")
        core_checked(owner)
        args = ["hc", "run", "--bg", "--json", "--no-parent", "--keep", "--cwd", plan["folder"],
                *[arg for key, value in labels_for(owner, row, request).items() for arg in ("--label", f"{key}={value}")],
                template, plan["task"]]
        base.guard(args)
        admission.dispatching()
        result = {}  # beyond this boundary, failure may still have started hc
        r = subprocess.run(args, capture_output=True, text=True, timeout=20)
        parsed = json.loads(r.stdout)
        if isinstance(parsed, dict):
            result = {k: parsed[k] for k in ("address", "first_message") if k in parsed}
    except (OSError, ValueError, base.Fail, subprocess.TimeoutExpired, F.CatalogError):
        # The outcome is ambiguous, including the case the helper died just
        # after creating the terminal. Retain the claim and reconcile only.
        pass
    finally:
        # Never remove another process's template on a name collision.
        if 'stream' in locals():
            with contextlib.suppress(OSError):
                file.unlink()
    receipt = reconcile(root, owner, space, ident, request, result)
    if result.get("notInvoked") or (receipt.get("launch", {}).get("receipt") and type(receipt["launch"].get("initialSent")) is bool):
        admission.received(receipt.get("terminal"))
    else:
        admission.uncertain()
    return receipt


def view_candidates(row, owner, route=None):
    if route is not None and (not isinstance(route, str) or not all(F.bare(part) for part in route.split(">"))):
        refuse("invalid-scope", "Use the exact trusted controller route.")
    """Read the authoritative owner layout, not controller slot receipts."""
    layout = owner_space(row["space"])
    launch = row["launch"]
    from .feature_session import validate_receipt
    _, receipt = validate_receipt(row, launch["request"])
    terminal = receipt["address"]
    binding = {"owner": owner, "space": row["space"], "id": row["id"],
               "request": launch["request"], "terminal": terminal}
    found = []

    def visit(node, tab):
        if not isinstance(node, dict):
            return
        content = node.get("content") or {}
        pane = node.get("id")
        if F.bare(pane):
            if content.get("terminal") == terminal:
                found.append({"tab": tab, "pane": pane, "view": "terminal"})
            elif content.get("mod") == "chat":
                props = content.get("props") or {}
                if (props.get("featureBinding") == binding and not props.get("companion")
                        and props.get("terminal") in (terminal, f"{route}/{terminal}" if route else terminal)
                        and props.get("role") == "feature" and props.get("feature") == row["id"]
                        and props.get("space") in (row["space"], f"{route}/{row['space']}" if route else row["space"])):
                    # The stable bare binding is separate from controller
                    # view props. Never infer ownership from stale pane IDs.
                    found.append({"tab": tab, "pane": pane, "view": "chat"})
        for child in node.get("children") or []:
            visit(child, tab)

    for tab in layout.get("tabs") or []:
        if F.bare(tab.get("id")):
            visit(tab.get("root"), tab["id"])
    return found


def verified_launch(root, records, owner, row, request, check_only=False):
    if row.get("sessionOwner"):
        from .feature_session import sync_locked
        return sync_locked(root, records, owner, row, request, check_only=check_only)["sessionOwner"]
    if check_only:
        refuse("retained-unknown", "No captured Feature provider proof; reopen before refreshing.")
    launch = row.get("launch") or {}
    if launch.get("request") != request or not launch.get("receipt"):
        refuse("retained-unknown", "No verified fresh-start receipt exists.")
    state, identity = observe(owner, row, candidates(row))
    if state != "running" or identity != launch["receipt"] or launch.get("initialSent") is False:
        refuse("retained-unknown", "The original Feature process is no longer verified.")
    if launch.get("invalidReceipt") or (launch.get("reportedTerminal") and launch["reportedTerminal"] != identity["address"]):
        refuse("retained-unknown", "The original launch receipt is inconsistent.")
    return identity


def check_view_generation(row, identity, generation, mutation=False):
    # View revision alone does not fence a recovered provider generation.
    # Older native rows/clients without a provider proof keep the historical
    # stage-2 initial-receipt checks, never an authority to rebind a new PID.
    if generation is not None and generation != identity or (mutation and row.get('sessionOwner') and generation != identity):
        refuse('view-changed', 'The Feature provider generation changed. Reconcile the exact owner first.')


def find_view(root, owner, space, ident, request, route=None, generation=None, check_only=False):
    catalog = F.observation(root, owner, space, ident) if check_only else F.writer(root, owner)
    with base.core_reads(), catalog as records:
        row = F.lookup(records, ident, space)
        identity = verified_launch(root, records, owner, row, request, check_only=check_only)
        check_view_generation(row, identity, generation)
        found = view_candidates(row, owner, route)
        if row.get('sessionOwner') and (verified_launch(root, records, owner, row, request, check_only=check_only) != identity or view_candidates(row, owner, route) != found):
            refuse('view-changed', 'The Feature owner or layout changed during observation.')
        # Swaps may momentarily contain both views; do not guess one.
        if len(found) > 1:
            # An interrupted replacement may contain precisely the old bound
            # view and its opposite mode in the same named tab. Do not decide
            # which to close during observation. Explicit swap can finish it.
            old = {key: row.get(key) for key in ("tab", "pane", "view")}
            if len(found) == 2 and old in found and len({v['tab'] for v in found}) == 1 and {v['view'] for v in found} == {'chat','terminal'}:
                return {**row, "observedView": None, "observedViews": found}
            refuse("view-ambiguous", "More than one primary Feature view exists.")
        return {**row, "observedView": found[0] if found else None}


def bind_view(root, owner, space, ident, request, payload):
    target = {"tab": F.identity(payload.get("tab"), "tab"), "pane": F.identity(payload.get("pane"), "pane"),
              "view": payload.get("view")}
    revision = payload.get("revision")
    if target["view"] not in ("chat", "terminal") or type(revision) is not int or revision < 0:
        refuse("invalid-request", "Expected a primary view and its revision.")
    with F.writer(root, owner) as records:
        row = F.lookup(records, ident, space)
        identity = verified_launch(root, records, owner, row, request)
        check_view_generation(row, identity, payload.get('generation'), mutation=True)
        found = view_candidates(row, owner, payload.get("route"))
        if found != [target]:
            refuse("view-unverified", "The owner layout does not uniquely contain this Feature view.")
        old = {key: row.get(key) for key in target}
        if old != target and row.get("viewRevision", 0) != revision:
            refuse("view-changed", "The primary Feature view changed. Reconcile it again.")
        # Idempotent retry and swap both verify the process and layout. Only
        # owner-bare labels appear in the core; no companion can bind here.
        k = get_terminal(identity["address"])
        if process_identity(k) != identity or any(k.get("labels", {}).get(key) != val for key, val in labels_for(owner, row, request).items()):
            refuse("retained-unknown", "The original Feature process changed.")
        core_checked(owner)
        labels = {"herdr.coordinator.tab": target["tab"], "herdr.chat": target["pane"] if target["view"] == "chat" else ""}
        if base.run(["hc", "label", identity["address"], *[f"{key}={value}" for key, value in labels.items()]]).returncode:
            refuse("view-unverified", "The owner did not bind the Feature view.")
        after = get_terminal(identity["address"])
        if (process_identity(after) != identity or
                any((after.get("labels") or {}).get(key, "") != value for key, value in labels.items()) or
                any(after.get("labels", {}).get(key) != val for key, val in labels_for(owner, row, request).items()) or
                view_candidates(row, owner, payload.get("route")) != [target]):
            refuse("view-unverified", "The Feature view changed during binding.")
        core_checked(owner)
        if row.get('sessionOwner') and (verified_launch(root, records, owner, row, request) != identity or view_candidates(row, owner, payload.get('route')) != [target]):
            refuse('view-changed', 'The Feature owner or view changed during binding.')
        if old != target:
            row.update(target, viewRevision=row.get("viewRevision", 0)+1)
        row.pop("viewPending", None)
        row.pop("viewPhase", None)
        F.atomic(root / "data/workspace-features.json", records)
        return row



def reserve_view(root, owner, space, ident, request, payload):
    token = F.identity(payload.get("token"), "view request")
    revision = payload.get("revision")
    if type(revision) is not int or revision < 0:
        refuse("invalid-request", "Expected the current view revision.")
    with F.writer(root, owner) as records:
        row = F.lookup(records, ident, space)
        identity = verified_launch(root, records, owner, row, request)
        check_view_generation(row, identity, payload.get('generation'), mutation=True)
        if row.get("viewRevision", 0) != revision or view_candidates(row, owner, payload.get("route")) or row.get("viewPending"):
            return {**row, "viewGranted": False}
        if row.get('sessionOwner') and (verified_launch(root, records, owner, row, request) != identity or view_candidates(row, owner, payload.get('route'))):
            refuse('view-changed', 'The Feature owner or view changed during reservation.')
        row["viewPending"] = token
        # An older stage-2 client may open immediately after reserve; its
        # reservation cannot safely be revoked by a new controller.
        row["viewPhase"] = "reserved" if payload.get("claim") == 1 else "legacy-uncertain"
        F.atomic(root / "data/workspace-features.json", records, durable=True)
        return {**row, "viewGranted": True}



def detach_view(root, owner, space, ident, request, payload):
    revision = payload.get("revision")
    if type(revision) is not int or revision < 0:
        refuse("invalid-request", "Expected the current view revision.")
    with F.writer(root, owner) as records:
        row = F.lookup(records, ident, space)
        identity = verified_launch(root, records, owner, row, request)
        check_view_generation(row, identity, payload.get('generation'), mutation=True)
        if row.get("viewRevision", 0) != revision or view_candidates(row, owner, payload.get("route")):
            refuse("view-changed", "The Feature view is still open or changed.")
        if row.get("viewPending"):
            refuse("view-changed", "A Feature view is opening.")
        k = get_terminal(identity["address"])
        if (process_identity(k) != identity or k.get("keep") is not True or
                any(k.get("labels", {}).get(key) != val for key, val in labels_for(owner, row, request).items())):
            refuse("retained-unknown", "The exact kept Feature process is no longer verified.")
        if base.run(["hc", "label", identity["address"], "herdr.chat=", "herdr.coordinator.tab="]).returncode:
            refuse("view-unverified", "The owner did not detach the Feature view.")
        after = get_terminal(identity["address"])
        if (process_identity(after) != identity or after.get("keep") is not True or
                any(after.get("labels", {}).get(key) for key in ("herdr.chat", "herdr.coordinator.tab")) or
                view_candidates(row, owner, payload.get("route"))):
            refuse("view-unverified", "The Feature view changed during detach.")
        core_checked(owner)
        if row.get('sessionOwner') and (verified_launch(root, records, owner, row, request) != identity or view_candidates(row, owner, payload.get('route'))):
            refuse('view-changed', 'The Feature owner or view changed during detach.')
        # Preserve the last mode and process for reopening, not reusable view IDs.
        row.update(tab=None, pane=None, viewRevision=revision+1)
        F.atomic(root / "data/workspace-features.json", records)
        return row


def transition_view(root, owner, space, ident, request, payload, dispatch):
    token = F.identity(payload.get("token"), "view request")
    revision = payload.get("revision")
    if type(revision) is not int or revision < 0:
        refuse("invalid-request", "Expected the current view revision.")
    with F.writer(root, owner) as records:
        row = F.lookup(records, ident, space)
        identity = verified_launch(root, records, owner, row, request)
        check_view_generation(row, identity, payload.get('generation'), mutation=True)
        if (row.get("viewRevision", 0) != revision or row.get("viewPending") != token
                or row.get("viewPhase") != "reserved" or view_candidates(row, owner, payload.get("route"))):
            refuse("view-changed", "The view claim changed or opening may already be in flight. Reconcile the layout; do not replay.")
        if row.get('sessionOwner') and (verified_launch(root, records, owner, row, request) != identity or view_candidates(row, owner, payload.get('route'))):
            refuse('view-changed', 'The Feature owner or view changed during reservation.')
        if dispatch:
            row["viewPhase"] = "dispatched"
        else:
            row.pop("viewPending", None)
            row.pop("viewPhase", None)
            row["viewRevision"] = revision + 1
        F.atomic(root / "data/workspace-features.json", records, durable=True)
        return row
