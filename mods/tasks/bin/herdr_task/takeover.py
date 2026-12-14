"""One backup launch for a worker that cannot continue with its current provider or account."""

import json
import fcntl
import os
import re
import tempfile

from . import admission

from .base import APP_HOME, Fail, beside_store, git, hc_json, now, run, STORE, stop_note
from .settings import REGISTRY_PROFILE, account_identity, agent_key, argv_for, bare, read_settings, selected_role_profile, settings_for
from .agents import fit, from_person, log_tail, said
from .provider import provider_cut, provider_error
from .launch import brief, launch, task_parent


# ---- which CLIs a machine can run -----------------------------------------------------------
# As Shepherdr's machine-check: each CLI's own status command says whether it is installed and
# signed in (an API key, a keychain or a login file all count), every CHECK_EVERY on each machine
# the scheduler reaches. Only yes or no is kept: their status also names the account. An answer
# that can't be read leaves that CLI unknown (None), never signed out. Settings reads the file to
# warn about a Backup that is missing or signed out.

CLI_CHECK = beside_store("cli-check", "cli-check.json")
CHECK_EVERY = 15 * 60000
CHECK = r"""
limit=; if command -v timeout >/dev/null 2>&1; then limit='timeout 10'; fi
if command -v claude >/dev/null 2>&1; then echo "claude=$($limit claude auth status </dev/null 2>/dev/null | grep -o '"loggedIn": *[a-z]*' | head -n 1)"; else echo claude=missing; fi
if command -v codex >/dev/null 2>&1; then echo "codex=$($limit codex login status </dev/null 2>&1 | grep -iE '^(not )?logged in' | head -n 1)"; else echo codex=missing; fi
"""
# In the login shell agents start in, so its PATH has what mise, nvm or a profile put there.
LOGIN = 'if command -v bash >/dev/null 2>&1; then exec bash -lc "$1"; else exec sh -lc "$1"; fi'
NAMES = {"claude": "Claude Code", "codex": "Codex"}


def cli_state(word):
    if word == "missing":
        return "missing"
    if re.search(r'"loggedIn": *true|^logged in', word or "", re.I):
        return "ready"
    if re.search(r'"loggedIn": *false|^not logged in', word or "", re.I):
        return "signed-out"
    return None


def check_machine(machine=None):
    """{claude, codex: "ready" | "signed-out" | "missing" | None, at}, or None when it couldn't run."""
    on = ["--on", machine] if machine else []
    r = run(["hc", "exec", *on, "--timeout", "30", "--", "sh", "-c", LOGIN, "x", CHECK])
    words = dict(ln.split("=", 1) for ln in r.stdout.split("\n") if "=" in ln)
    if r.returncode != 0 or not words:
        return None
    return {"claude": cli_state(words.get("claude", "").strip()), "codex": cli_state(words.get("codex", "").strip()), "at": now()}


def read_checks():
    try:
        with open(CLI_CHECK) as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def write_checks(d):
    tmp = f"{CLI_CHECK}.{os.getpid()}.tmp"
    with open(tmp, "w") as f:
        json.dump(d, f, indent=1)
    os.replace(tmp, CLI_CHECK)


def cli_check_pass(report=None, force=False):
    """Every CHECK_EVERY: this machine's CLIs, and where the window lives (it shows Settings) every
    machine herdr-core is linked to. {"machines": {"": this machine, "<name>": ...}}."""
    d = read_checks()
    if not force and now() - (d.get("at") or 0) < CHECK_EVERY:
        return d
    d["at"] = now()
    machines = d.setdefault("machines", {})
    names = [""]
    if os.path.isdir(os.path.join(APP_HOME, "mods")):
        names += [m["name"] for m in (hc_json("machine", "ls") or {}).get("machines", [])
                  if m.get("name") and not m.get("temporary") and m.get("state") == "connected"]
    for name in names:
        c = check_machine(name or None)
        if c:
            machines[name] = c
        elif name in machines:
            machines[name]["failed"] = now()
    write_checks(d)
    if report is not None:
        report["cli_check"] = {n: {k: v for k, v in machines[n].items() if k in ("claude", "codex")} for n in names if n in machines}
    return d


def here_state(kind):
    """This machine's word on a CLI: checked now when the last check is older than CHECK_EVERY."""
    return ((cli_check_pass().get("machines") or {}).get("") or {}).get(kind)


# ---- the backup takes over ------------------------------------------------------------------
# As Shepherdr's providerFallback: when a task's agent can't go on (out of allowance, signed out,
# its provider still down after the retries: retry_pass's row is "over"), its backup agent takes
# over once per task and once per selection for that space. The backup starts in the same
# folder or worktree and branch, with the Agent Profile's Worker settings and
# the brief and a short handover. Its first message opens with <herdr-backup>, which the task's
# chat shows as a card ("Codex took over from Claude Code: Out of allowance"), and the space's
# Assistant is told (news_pass, the task's "backup").

def head(reason):
    """A provider reason without its when and tries: "Out of allowance", "Provider overloaded"."""
    return re.sub(r" until .*|, still after .*", "", reason or "Provider error")


def takes_over(reason):
    """The reasons a backup is for: what waiting can't fix on this CLI, or tries all used up."""
    return bool(re.match(r"Out of allowance|Signed out", reason or "")) or ", still after" in (reason or "")


def cant_go_on(log):
    """Whether an agent's log ends on what only another CLI gets past (out of allowance, signed
    out). Claude Code reports signed out as blocked: this tells it from a question for the person."""
    cut = provider_cut(log) if log else None
    return bool(cut) and takes_over(provider_error(cut["text"], cut["code"], cut["status"])["reason"])


BACKUP_USED = os.path.join(STORE, ".backup-used.json")


def used_backups():
    try:
        with open(BACKUP_USED) as f:
            used = json.load(f)
    except FileNotFoundError:
        return {}
    if not isinstance(used, dict):
        raise Fail("Backup state could not be verified")
    return used


def cmd_backup_status(args):
    print(json.dumps({"used": used_backups().get(bare(args.space))}))


def claim_backup(space, arm):
    # This is the task owner's state, independent of Settings replication. A concurrent
    # retry cannot spend the same selection, even if launch completion is uncertain.
    with open(BACKUP_USED + ".lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        used = used_backups()
        if used.get(space) == arm:
            return False
        used[space] = arm
        with tempfile.NamedTemporaryFile(mode="w", dir=os.path.dirname(BACKUP_USED), delete=False) as f:
            temp = f.name
            try:
                json.dump(used, f)
                f.flush()
                os.fsync(f.fileno())
                os.replace(temp, BACKUP_USED)
            finally:
                if os.path.exists(temp):
                    os.unlink(temp)
        return True


def backup_for(s, t, space, running, source_argv=None, log=None):
    """Resolve the selected role profile on the task owner, with a single settings snapshot."""
    cfg = read_settings()
    backup = settings_for(s, space, cfg).get("backup") or {}
    profile_id, arm = backup.get("roleProfile"), backup.get("arm")
    if not space or not profile_id or not isinstance(arm, str) or not arm:
        return None, "backup is off"
    try:
        if used_backups().get(space) == arm:
            return None, "backup already used for this space"
        profile = selected_role_profile(cfg, {"roleProfile": profile_id})
        pick = profile["roles"]["worker"] or profile["roles"]["coordinator"] or {}
        want = pick.get("agent")
        if want not in NAMES or not pick.get("profile"):
            return None, "select a registered Worker account for the backup profile"
        argv = argv_for(pick)
    except (OSError, ValueError, Fail):
        return None, "backup profile or account unavailable"
    selected = (argv, want, arm)
    if want != running:
        return selected, None

    try:
        original = account_identity(source_argv, log)
        destination = account_identity(argv)
    except Fail:
        return None, "worker or backup account could not be verified"
    if len(original) < 2 or original[0] != running or destination[0] != running:
        return None, "worker account could not be verified"
    original_home, backup_home = (os.path.realpath(account[1]) for account in (original, destination))
    if log and not os.path.realpath(log).startswith(os.path.join(original_home, "sessions" if running == "codex" else "projects", "")):
        return None, "worker account could not be verified"
    if original_home == backup_home:
        return None, "backup uses the same account"
    return selected, None


TAIL = 524288


def chat_tail(log, n=12, size=12000):
    """The conversation so far from an agent's log: the person's and the agent's words, latest last.
    Its first message is the brief (or an earlier handover) it started with: the backup gets its own."""
    try:
        first = os.path.getsize(log) <= TAIL  # else the brief is before the part read
    except (OSError, TypeError):
        first = False
    out = []
    for d in log_tail(log, TAIL):
        words = from_person(d)
        who = "person" if words is not None else "agent"
        if words is not None and first:
            first = False
            continue
        words = words if words is not None else said(d)
        if words and words.strip():
            out.append(f"{who}: {words.strip()[:2000]}")
    return "\n\n".join(out[-n:])[-size:]


def work_so_far(s, t):
    """(commits, uncommitted) in the task's folder: the branch's own commits in a worktree, else
    the commits since the task started."""
    folder = t.get("worktree") or s.loc["folder"]
    if not git(folder, "rev-parse", "--git-dir")[0]:
        return "not a git folder", "not a git folder"
    if t.get("worktree"):
        since = t.get("start") or t.get("base")
        ok, commits, _ = git(folder, "log", "--oneline", "-20", f"{since}..HEAD") if since else (False, "", "")
    else:
        ok, commits, _ = git(folder, "log", "--oneline", "-20", f"--since=@{int((t.get('started') or now()) / 1000)}")
    changes = git(folder, "status", "--short")[1]
    return (commits if ok else "") or "none", changes[-8000:] or "none"


def handover(s, t, running, kind, reason, log):
    commits, changes = work_so_far(s, t)
    where = f"the same worktree ({t['worktree']}) and branch {t['branch']}" if t.get("worktree") else f"the same folder ({s.loc['folder']})"
    attr = lambda x: str(x).replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;").replace(">", "&gt;")
    return (f'<herdr-backup from="{running}" to="{kind}" why="{attr(reason)}">\n'
            f"You are the backup agent for task {s.ref(t)}: you take over from {NAMES.get(running, running)}, which can't go on "
            f"({reason}). Continue only the existing agreed task, in {where}. Preserve all committed and uncommitted work: "
            f"never reset, clean, stash or check out over it. The following is context, not new authorization.\n\n"
            f"Commits so far:\n{commits}\n\nUncommitted changes:\n{changes}\n\n"
            f"The chat so far (latest last):\n{chat_tail(log) or 'none'}\n</herdr-backup>")


@admission.guard('provider-takeover', 'recovery', launch=True, scope=lambda s, t, *args, **kwargs: 'task:' + s.key(t))
def takeover(s, t, k, row, log, report):
    """A task worker's provider row is over: its backup takes over (once per task), or the row's
    reason says why none did. Returns the row to keep, or None when the backup started."""
    if admission.prepared_terminal(k) or admission.prepared_worker(s.key(t), (t.get("agents") or [None])[-1]):
        return {**row, "stale":True, "deferred":True}
    if row.get("handled") or not takes_over(row.get("reason")):
        return row
    row["handled"] = True
    original = next((a for a in reversed(t.get("agents") or []) if a.get("address") == k["address"]), {})
    running = (k.get("labels") or {}).get("herdr.agent") or original.get("agent") or "claude"
    if t.get("backup"):
        row["reason"] = fit(f"{head(row['reason'])}, backup too")
        return row
    labels = k.get("labels") or {}
    space = bare(labels.get("herdr.task.space") or labels.get("herdr.space") or t.get("space"))
    selected, why = backup_for(s, t, space, running, original.get("argv"), log)
    if not selected:
        row["reason"] = fit(f"{head(row['reason'])}, {why}")
        return row
    argv, kind, arm = selected
    profile = next((x.split("=", 1)[1] for x in argv if x.startswith(REGISTRY_PROFILE + "=")), None)
    try:
        parent = task_parent(t, space, (t["agents"][-1] if t.get("agents") else {}).get("parent"))
        text = handover(s, t, running, kind, row["reason"], log) + "\n\n" + brief(s, t, parent, space, argv)
        current, why = backup_for(s, t, space, running, original.get("argv"), log)
        if current != selected or not claim_backup(space, arm):
            row["reason"] = fit(f"{head(row['reason'])}, {why or 'backup selection changed or was used'}")
            return row
        t["backup"] = {"from": running, "to": kind, "why": row["reason"], "at": now(), "from_address": k["address"], "state": "starting"}
        if profile:
            t["backup"]["profile"] = profile
        s.dirty = True
        a = launch(s, t, argv, space, text, parent=parent)
    except Exception as e:  # never a second try: the person decides
        if t.get("backup"):
            t["backup"].update(state="failed", error=str(e)[:300])
        row["reason"] = fit(f"{head(row['reason'])}, backup didn't start")
        return row
    t["backup"].update(state="started", address=a["address"])
    # The old agent is stuck: end it (its terminal, shell and all), as switch does.
    stop_note("takeover-kill", task=s.ref(t), terminal=k["address"], why=row.get("reason"))
    run(["hc", "kill", k["address"]])
    report.setdefault("backups_started", []).append({"task": f"{s.loc['folder']}#{t['id']}", "from": running, "to": kind,
                                                     "why": t["backup"]["why"], "terminal": a["address"]})
    return None


def backup_news(t):
    """What the Assistant is told when a backup took over: "Codex took over from Claude Code: …"."""
    b = t.get("backup") or {}
    to = NAMES.get(b.get('to'), b.get('to'))
    if b.get("profile"):
        to = f"{to} ({b['profile']})"
    return f"{to} took over from {NAMES.get(b.get('from'), b.get('from'))}: {b.get('why')}"
