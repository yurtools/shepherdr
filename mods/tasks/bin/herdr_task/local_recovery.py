"""One-shot recovery into a retained local terminal, with verified task ownership."""

import os
import re
from pathlib import Path

from . import admission, base, feature_tasks, features, launch, reboot, reboot_startup, revive, store


METHOD = "local-exact-resume"
ERRORS = (admission.Refused, base.Fail, reboot.Unknown, features.CatalogError, OSError, ValueError, TypeError, KeyError, AttributeError)


def scope(k):
    labels = k.get("labels") or {}
    role = labels.get("herdr.role")
    if role == "worker" and labels.get("herdr.task"):
        return "task:" + labels["herdr.task"]
    space = labels.get("herdr.coordinator.space") or labels.get("herdr.space")
    if space and role == "coordinator":
        return f"role:{space}:coordinator"
    if space and role == "feature" and labels.get("herdr.feature"):
        return f"role:{space}:feature-{labels['herdr.feature']}"
    return None


def worker(k, saved):
    labels = k.get("labels") or {}
    key = labels.get("herdr.task")
    task, folder = reboot.task_record(key)
    agent = (task.get("agents") or [{}])[-1]
    if task.get("state") != "running" or agent.get("address") != k["address"]:
        raise base.Fail("The saved Worker is no longer the active task attempt.")
    reboot.verify_worker(k, saved.get("core"), labels.get("herdr.task.space"),
                         features.rows(features.app_home()), saved, task, folder)
    parent = feature_tasks.parent(task, task["space"], agent.get("parent")) if task.get("feature") else agent.get("parent")
    if parent:
        meta = revive.hc_json("get", parent)
        if not meta or "/" in parent or not revive.foreground_kind(meta) or not launch.owns_tasks(meta, task["space"], task.get("feature")):
            raise base.Fail("Waiting for the saved Worker’s owner to reconnect.")
    return key, folder, task.get(feature_tasks.BINDING), agent


def verify_role(k, saved):
    labels = k.get("labels") or {}
    role = labels.get("herdr.role")
    if role == "worker":
        return worker(k, saved)[3]["at"]
    spaces = {labels[key] for key in ("herdr.coordinator.space", "herdr.space") if labels.get(key)}
    if len(spaces) != 1:
        raise base.Fail("The restored terminal has no unique local space.")
    features.check_space(next(iter(spaces)))
    if role == "feature":
        row = features.lookup(features.rows(features.app_home()), labels.get("herdr.feature"), labels.get("herdr.coordinator.space"))
        if (row.get("creation") or row.get("status") != "active" or not row.get("tab") or not row.get("pane")
                or row.get("terminal") != k["address"] or row.get("folder") != k["cwd"]
                or row.get("session") != saved.get("session") or row.get("kind") != saved.get("kind")
                or row.get("kind") == "codex" and row.get("home") != revive.codex_home(saved["argv"], saved["log"])):
            raise base.Fail("The saved Feature view or conversation changed.")
    elif role != "coordinator" or labels.get("herdr.task") or labels.get("herdr.feature"):
        raise base.Fail("The restored terminal has no supported local role.")
    return None


def catalog_feature(k):
    labels = k.get("labels") or {}
    row = features.lookup(features.rows(features.app_home()), labels.get("herdr.feature"), labels.get("herdr.coordinator.space"))
    if (row.get("status") != "active" or row.get("creation") or row.get("terminal") != k["address"]
            or row.get("folder") != k.get("cwd") or row.get("kind") != "codex" or not row.get("pane")):
        return None
    layout = features.load(features.core_dir() / "docs.json", {})
    spaces = ((layout.get("herdr-app") or {}).get("value") or {}).get("spaces") or []

    def matches(node):
        content = node.get("content") or {}
        terminal = content.get("terminal") or (content.get("props") or {}).get("terminal")
        return (node.get("id") == row["pane"] and terminal == k["address"]
                or any(matches(child) for child in node.get("children") or []))

    tabs = [tab for space in spaces if space.get("id") == row["space"] and not space.get("machine")
            for tab in space.get("tabs") or [] if tab.get("id") == row.get("tab")]
    return row if len(tabs) == 1 and matches(tabs[0].get("root") or {}) else None


def catalog_record(k, core):
    """Recover a missing recipe only for a pre-boot Feature in its exact saved pane."""
    labels = k.get("labels") or {}
    if labels.get("herdr.role") != "feature" or revive.LABEL in labels or labels.get("herdr.task"):
        return None
    row = catalog_feature(k)
    if not row:
        return None
    boot = reboot_startup.observe(core)
    if not boot or k["created_ms"] >= boot["bootAt"] - reboot_startup.CLOCK_MARGIN_MS:
        return None
    instance = reboot.process_start(k["pid"])
    if not instance or instance["boot"] != boot["generation"]["boot"]:
        return None
    sid, home, argv = row.get("session"), row.get("home"), row.get("argv")
    if (not isinstance(sid, str) or not re.fullmatch(r"[0-9a-fA-F-]{36}", sid)
            or not isinstance(home, str) or not os.path.isabs(home) or not isinstance(argv, list)
            or not all(isinstance(arg, str) for arg in argv) or revive.codex_home(argv) != home):
        return None
    sessions = Path(home) / "sessions"
    logs = [log for suffix in (f"{sid}.jsonl", f"{sid}_*.jsonl")
            for log in sessions.glob(f"*/*/*/rollout-*-{suffix}")]
    if len(logs) != 1:
        return None
    saved = dict(kind="codex", session=sid, log=str(logs[0]), argv=argv, cwd=row["folder"], shell=True)
    revive.saved_account(saved)
    return saved


def reconcile_admission(k, core, owner_scope, terminal_scope):
    """Settle observed pre-restart effects for this exact retained terminal."""
    state = admission.status(core)
    if state.get("hold"):
        return
    candidates = []
    for attempt in state["attempts"].values():
        scopes = admission.attempt_scopes(attempt)
        receipt = attempt.get("receipt")
        if (attempt["kind"] == "role-start" and attempt["phase"] == "receipted" and scopes == {owner_scope}
                and isinstance(receipt, dict) and receipt.get("address") == k["address"]):
            candidates.append(attempt)
        elif (attempt["kind"] == "provider-nudge" and attempt["phase"] == "admitted"
                and attempt.get("lane") == "recovery" and terminal_scope in scopes and receipt is None):
            candidates.append(attempt)
    if not candidates:
        return
    observed = reboot_startup.observe(core)
    if not observed:
        return
    for attempt in candidates:
        token = attempt["token"]
        if state["attempts"].get(token) == attempt and attempt["at"] < observed["before"]:
            state = admission._owner_call(dict(version=admission.VERSION, op="resolve",
                                                token=token, revision=state["revision"], inspected=True), core)


def resume(k, saved, running, cutoff):
    """The current holder proves this is a new shell, not an exit to the old shell."""
    addr, created, pid = k["address"], k.get("created_ms"), k.get("pid")
    fg = k.get("foreground") or {}
    if (not re.fullmatch(r"t[0-9a-z]+", addr) or k.get("keep") is not True
            or not revive.bare_shell(k) or not revive.restarted(k) or fg.get("pid") != pid
            or not created or not pid):
        return False
    core = features.owner_id()
    previous = saved
    if saved is None:
        saved = catalog_record(k, core)
    elif not saved.get("pid") or saved["pid"] == pid:
        return False
    if (not saved or saved.get("how") or saved.get("created") not in (None, created)
            or saved.get("owner") not in (None, revive.ownership(k))
            or saved.get("cwd") != k.get("cwd") or saved.get("cwd") != fg.get("cwd")
            or not os.path.isdir(saved["cwd"])):
        return False
    if saved.get("core") not in (None, core) or saved.get("session") in running:
        return False
    argv = revive.saved_account(saved)
    # Legacy Feature capture did not stamp the active lane. A verified log
    # written after that cutoff is also evidence of activity in that lane.
    if cutoff and max(saved.get("admissionObserved") or 0, created,
                      os.stat(saved["log"]).st_mtime_ns // 1_000_000) < cutoff:
        return False
    attempt = verify_role(k, saved)
    cmd = revive.shell_line(k["argv"][0], saved["cwd"], revive.env_of(k),
                           revive.resume_argv(saved["kind"], argv, saved["session"]), not saved.get("shell"))
    terminal_scope = f"terminal:{addr}:{created}"
    owner_scope = scope(k)
    if not owner_scope:
        return False
    reconcile_admission(k, core, owner_scope, terminal_scope)
    with admission.admitted("local-session-recovery", scope=owner_scope, launch=True), \
            admission.admitted("local-session-recovery", scope=terminal_scope, launch=True):
        before = revive.stamp(k, addr)
        latest = revive.hc_json("get", addr)
        if (not latest or revive.stamp(latest, addr) != before or revive.read_record(latest) != previous
                or previous is None and catalog_record(latest, core) != saved or verify_role(latest, saved) != attempt):
            return False
        claim = dict(saved, core=core, created=created, owner=revive.ownership(k), pid=pid,
                     argv=argv, how=METHOD, sent=base.now(), workerAttempt=attempt, resumedShell=True)
        if not revive.write_record(latest, claim):
            return False
        latest = revive.hc_json("get", addr)
        if not latest or revive.stamp(latest, addr) != before or revive.read_record(latest) != claim:
            return False
        admission.dispatching(scope=terminal_scope)
        if revive.run(["hc", "send", addr, cmd], env=revive.without_caller()).returncode:
            admission.uncertain()
            raise base.Fail("Resume delivery could not be confirmed. Inspect the retained terminal.")
        admission.received(addr)
    running.add(saved["session"])
    return saved["session"]


def settle(k, saved, current):
    """Only the verified conversation on this shell can renew an interrupted attempt."""
    if (saved.get("how") != METHOD or not current or current["pid"] != saved["pid"]
            or current["cwd"] != saved["cwd"] or current["kind"] != saved["kind"]
            or (current["session"], current["log"]) != (saved["session"], saved["log"])
            or revive.ownership(k) != saved["owner"] or k.get("created_ms") != saved["created"]
            or features.owner_id() != saved["core"]):
        return False
    if revive.account_identity(current["argv"], current["log"]) != revive.account_identity(saved["argv"], saved["log"]):
        return False
    verify_role(k, saved)
    if saved.get("workerAttempt") is not None:
        key, folder, binding, _ = worker(k, saved)
        number = key.rsplit("#", 1)[1]
        with store.Store(store.locate(folder), expected=(binding, key, number), lock_timeout=1) as s:
            task = s.find(number)
            if task.get("state") != "running" or not task.get("agents") or not feature_tasks.task_worker(k, task, key):
                return False
            agent = task["agents"][-1]
            if (agent["address"] != k["address"] or agent.get("session") != saved["session"] or agent.get("log") != saved["log"]
                    or agent.get("at") != saved["workerAttempt"] and agent.get("recoveredAt") != saved["sent"]):
                return False
            if agent.get("recoveredAt") != saved["sent"]:
                latest = revive.hc_json("get", k["address"])
                if (not latest or revive.stamp(latest, k["address"]) != revive.stamp(k, k["address"])
                        or revive.read_record(latest) != saved):
                    return False
                agent["at"] = max(base.now(), agent["at"] + 1)
                agent["recoveredAt"] = saved["sent"]
                agent.pop("ended", None)
                s.dirty = True
                s.save(durable=True)
    return True
