"""Agents come back after a crash, a power loss or a reboot (SHEP-30).

herdr-core keeps a kept terminal (hc run --keep) through a lost program, but never runs it again:
the terminal comes back with its labels and a plain shell (its argv becomes that shell, its
template goes). So while an Assistant or a task's agent runs, each tick here records on its
terminal (label herdr.resume) how to start it again on its own session: the agent's flags, the
exact session id and log (session_of(), as the chat finds them), its folder, and the terminal's
own process. A terminal whose process changed since (the core gave it a new shell) and where no
agent runs now gets its agent typed back into that shell: the same terminal, labels, chat and
task, resuming that very session. Its session gone (no log, or the CLI says "No conversation
found"): a new one starts there with a short handover (as the chat's lostSession), which its
chat shows as a New session. Each machine's tick does its own terminals only, under the tick's
lock, so one agent never comes back twice."""

import json
import fcntl
import os
import re
import shlex

from . import admission

from .base import HOME, STORE, hc_json, now, run, SHELLS, Fail
from .agents import agent_running, status_word
from .sessions import session_of
from .settings import ASSISTANT_TEMPLATES, bind_account, validate_account, codex_launch, codex_home, claude_home, account_identity, registry_marked, registry_binding, observed_registry, agent_index
from .launch import CLEAN_ENV
from .space_instructions import terminal_tooling

LABEL = "herdr.resume"
# Claude Code: "No conversation found with session ID: …". Codex: "ERROR: No saved session found with ID …"
# (core/chat-view.js LOST).
LOST = re.compile(r"\bno (?:saved )?(?:conversation|session|rollout)\b.*\bfound\b|\b(?:conversation|session)\b.*\bnot found\b", re.I)
# What a new agent hears when its earlier session is gone (core/chat-view.js FRESH and lostMessage).
FRESH = ("Your earlier session is gone, so this is a new one that remembers none of it. Check what is already here "
         "and preserve existing work.")
# What a resumed agent hears when the restart cut its turn short.
CUT = ("Herdr restarted (a crash, power loss or reboot) while you were working, and your session is resumed. "
       "Carry on where you left off.")
# A resume that fails within this long is looked at once more (its screen says why).
LOOK_MS = 10 * 60000

# Flags whose next word is their value (core/agents.js CLAUDE_VALUE, CODEX_VALUE), so it isn't taken
# for a first message.
CLAUDE_VALUE = {"--add-dir", "--mcp-config", "--append-system-prompt", "--system-prompt", "--allowedTools", "--allowed-tools",
                "--disallowedTools", "--disallowed-tools", "--agent", "--agents", "--plugin-dir", "--fallback-model",
                "--output-format", "--input-format", "--name", "--setting-sources", "--betas", "--debug-file",
                "--model", "--effort", "--settings", "--permission-mode"}
CODEX_VALUE = {"-c", "--config", "-m", "--model", "-p", "--profile", "-s", "--sandbox", "-a", "--ask-for-approval",
               "-C", "--cd", "--add-dir", "-i", "--image", "--enable", "--disable", "--local-provider", "--oss"}


def kind_of(word):
    b = os.path.basename(str(word))
    return b if b in ("claude", "codex") else None


def base_argv(argv):
    """(kind, argv) for starting the agent in `argv` again: from its claude or codex word on, without
    what resumed a conversation or its first message (core/agents.js freshArgv), or (None, None)."""
    argv = list(argv or [])
    bound=registry_binding(argv,wrapped=True) if registry_marked(argv) else None
    if bound:
        start,at,binding=bound
        if argv[start:at+1]!=binding["prefix"]:
            raise Fail("The selected installation's saved launch arguments are unavailable.")
        kind,rest,out=binding["agent"],argv[at+1:],list(binding["prefix"])
    else:
        at = next((i for i, a in enumerate(argv) if (i == 0 or not str(a).startswith("-")) and kind_of(a)), None)
        if at is None:
            return None, None
        kind, rest, out = kind_of(argv[at]), argv[at + 1:], [argv[at]]
        if kind == "codex":
            account = next((x for x in argv[:at] if x.startswith("CODEX_HOME=")), None)
            clear = []
            for i in range(at - 1):
                if argv[i] == "-u" and argv[i + 1] in ("CODEX_HOME", "CODEX_API_KEY", "OPENAI_API_KEY", "CODEX_ACCESS_TOKEN", "CODEX_SQLITE_HOME"):
                    clear += ["-u", argv[i + 1]]
            if account or clear:
                out = ["env", *clear, *([account] if account else []), argv[at]]
        if kind=="claude":
            account=next((x for x in argv[:at] if x.startswith("CLAUDE_CONFIG_DIR=")),None)
            if account:out=["env",account,argv[at]]
    i = 0
    while i < len(rest):
        a = rest[i]
        if kind == "claude":
            if a in ("--resume", "-r", "--session-id"):
                i += 2 if i + 1 < len(rest) and not rest[i + 1].startswith("-") else 1
                continue
            if re.match(r"^--(resume|session-id)=", a) or a in ("--continue", "-c", "--fork-session"):
                i += 1
                continue
            if a in CLAUDE_VALUE and i + 1 < len(rest):
                out += [a, rest[i + 1]]
                i += 2
                continue
        else:
            if i == 0 and a in ("resume", "fork"):
                i += 2 if i + 1 < len(rest) and not rest[i + 1].startswith("-") else 1
                continue
            if a == "--last":
                i += 1
                continue
            if a in CODEX_VALUE and i + 1 < len(rest):
                out += [a, rest[i + 1]]
                i += 2
                continue
        # A word that isn't a flag or a flag's value: a session's id or a first message.
        if a.startswith("-"):
            out.append(a)
        i += 1
    return kind, out


def resume_argv(kind, argv, session, message=None):
    """argv (base_argv's) resuming `session`, with a first message when given."""
    tail = [message] if message else []
    if kind == "claude":
        return [*argv, "--resume", session, *tail]
    at = agent_index(argv)
    return [*argv[:at + 1], "resume", *argv[at + 1:], session, *tail]


def lost_message(ref=None, template=None):
    """A new agent's first message once its session is gone (core/chat-view.js lostMessage)."""
    msg = f"<restart>{FRESH}</restart>"
    if ref:
        msg += f"\n\nYou work on task {ref}: read its brief with `herdr-task show {ref}` and carry on from what is already done."
    body = "---".join(re.split(r"^---[ \t]*$", template or "", flags=re.M)[2:]).strip()
    if body:
        msg += f"\n\n{body}"
    return msg


def without_caller():
    """The environment for hc send into a shell: no HC_TERMINAL_ID, so hc names no caller. A caller that is an
    agent makes hc wrap the text in <hc from=…> when the shell reports its status too (herdr-core's tagged()),
    and bash or zsh then fails to run the line (SHEP-202, GitHub #925). The line is the person's, not an agent's."""
    return {k: v for k, v in os.environ.items() if k != "HC_TERMINAL_ID"}


def shell_line(shell, cwd, env, argv, direct=False):
    """The line typed into the recovered shell: into the agent's folder, then the agent. POSIX shells
    and fish (3.1+) take `&&` and VAR=value before a command; others get the agent alone. `direct`:
    it started without the person's shell, so their aliases and functions (a claude() adding flags)
    stay out now too (`command`)."""
    words = " ".join(shlex.quote(str(a)) for a in argv)
    if os.path.basename(shell or "") not in ("bash", "zsh", "sh", "dash", "ksh", "fish"):
        return words
    if direct:
        words = f"command {words}"
    pre = " ".join(f"{k}={shlex.quote(str(v))}" for k, v in sorted((env or {}).items()))
    cmd = f"{pre} {words}" if pre else words
    line = f"cd {shlex.quote(cwd)} && {cmd}" if cwd else cmd
    # The recovered shell has the holder's environment: clear a parent Claude Code session's markers
    # first (SHEP-86, launch.CLEAN_ENV; POSIX shells: fish has no for-in-do).
    return line if os.path.basename(shell or "") == "fish" else f"{CLEAN_ENV} {line}"


def read_record(k):
    try:
        rec = json.loads(((k.get("labels") or {}).get(LABEL)) or "null")
    except ValueError:
        return None
    return rec if isinstance(rec, dict) else None


def write_record(k, rec):
    return run(["hc", "label", k["address"], f"{LABEL}={json.dumps(rec, separators=(',', ':'))}"]).returncode == 0


def watched(k):
    """A local Assistant, Feature or task agent: what comes back."""
    labels = k.get("labels") or {}
    return labels.get("herdr.role") in ("coordinator", "feature") or k.get("template") in ASSISTANT_TEMPLATES or bool(labels.get("herdr.task"))


def task_ref(k):
    """A task agent's task id (herdr-task names its agents shep-30-fix-login)."""
    m = re.match(r"^([a-z][a-z0-9]*)-(\d+)(?:-|$)", k.get("name") or "")
    return f"{m.group(1).upper()}-{m.group(2)}" if m and (k.get("labels") or {}).get("herdr.task") else None


def env_of(k):
    """What the agent's launch set besides its argv: a task's browser (launch.launch)."""
    key = (k.get("labels") or {}).get("herdr.task")
    return {"HERDR_BROWSER_TASK": key} if key else {}


def record_of(k):
    """How to start the running agent in `k` again on its own session, or None."""
    fg = k.get("foreground") or {}
    pid = fg.get("pid")
    if not pid:
        return None
    # Its launch argv says how it started (in the person's shell, as a task's agent, or not); one typed
    # into a shell (argv: the shell) has only its process's.
    try:
        bound=observed_registry(k)
        kind, argv = base_argv(k.get("argv"))
    except Fail:
        return None
    saved = read_record(k) or {}
    launch = k.get("argv") or []
    shell = any(os.path.basename(str(a)) in SHELLS for a in launch[:launch.index(argv[0])]) if kind else True
    if not kind and bound and saved.get("resumedShell"):
        kind, argv = base_argv(saved.get("argv"))
        shell = saved.get("shell")
    elif not kind:
        kind, argv = base_argv(fg.get("argv"))
        if kind:
            argv[0] = kind
    if not kind or kind=="claude" and not bound and claude_home(argv)!=os.path.join(HOME,".claude"):
        return None
    sid, log = session_of(pid,strict=True,kind=kind,home=bound["home"]) if bound else session_of(pid)
    if not sid:
        return None
    if kind == "codex" and not any(x.startswith("CODEX_HOME=") for x in argv):
        account = None
        try:
            with open(f"/proc/{pid}/environ", "rb") as stream:
                env = dict(x.split(b"=", 1) for x in stream.read().split(b"\0") if b"=" in x)
            account = os.fsdecode(env.get(b"CODEX_HOME", os.fsencode(os.path.join(os.fsdecode(env.get(b"HOME", os.fsencode(HOME))), ".codex"))))
        except (OSError, ValueError):
            if "/sessions/" in str(log):
                account = str(log).rsplit("/sessions/", 1)[0]
        if account:
            argv = ["env", "CODEX_HOME=" + account, *argv]
    rec={"kind": kind, "session": sid, "log": log, "argv": argv, "cwd": fg.get("cwd") or k.get("cwd"),
            "pid": k.get("pid"), "working": status_word(k) in ("working", "blocked"), "shell": shell}
    if saved.get("resumedShell") and saved.get("pid") == rec["pid"] and saved.get("created") == k.get("created_ms"):
        rec.update({key:saved[key] for key in ("resumedShell", "core", "created", "owner")})
    if bound:
        try:saved_account(rec)
        except Fail:return None
    return rec


def task_of(k):
    """A task agent's task (read only), or None (gone, archived)."""
    from .store import read_list
    from .base import STORE
    key = (k.get("labels") or {}).get("herdr.task") or ""
    slug, _, n = key.rpartition("#")
    d = read_list(os.path.join(STORE, slug + ".json")) if slug and n.isdigit() else None
    return next((t for t in (d or {}).get("tasks") or [] if t.get("id") == int(n)), None)


def task_record(k, t):
    """A task agent with no record of its own: the session its task recorded (sessions.refresh_sessions)."""
    from .launch import own_argv
    a = next((a for a in (t.get("agents") or []) + (t.get("reviewers") or []) if a.get("address") == k["address"]), None)
    try:kind, argv = base_argv((a or {}).get("argv"))
    except Fail:return None
    if not kind:
        return None
    if (k.get("labels") or {}).get("herdr.role") != "reviewer":
        argv = own_argv(argv, k.get("cwd"))
    return {"kind": kind, "session": a.get("session"), "log": a.get("log"), "argv": argv, "cwd": k.get("cwd"),
            "pid": None, "working": t.get("state") == "running", "shell": True}


def template_of(name="assistant"):
    """(command, text) of a herdr-core template on this machine."""
    try:
        with open(os.path.join(HOME, ".config", "herdr-core", "templates", f"{name}.md")) as f:
            text = f.read()
    except OSError:
        return None, None
    head = re.match(r"^---\n([\s\S]*?)\n---", text)
    m = re.search(r"^command:[ \t]*(.+)$", head.group(1), re.M) if head else None
    cmd = re.sub(r"^exec\s+", "", m.group(1).strip()) if m else None
    return cmd, text


def restarted(k):
    """A terminal the core gave a new process (a plain shell) since its agent ran there, and where
    no agent runs now."""
    fg = os.path.basename((k.get("foreground") or {}).get("name") or (k.get("argv") or [""])[0])
    return k.get("state") == "live" and fg in SHELLS and not agent_running(k)


def bare_shell(k):
    argv = k.get("argv") or []
    return len(argv) == 1 and os.path.basename(argv[0]) in SHELLS


def plan(k, rec, running):
    """What to type into `k` now: (how, argv, direct) or None (direct: shell_line's). `running`: the
    sessions agents run here now."""
    labels = k.get("labels") or {}
    assistant = labels.get("herdr.role") == "coordinator" or k.get("template") in ASSISTANT_TEMPLATES
    # A task's agent only while its task is at work (Working, or Ready for follow-ups): a finished
    # task's stays a shell, as its end would leave it.
    task = task_of(k) if labels.get("herdr.task") else None
    if labels.get("herdr.task") and (task or {}).get("state") not in ("running", "ready"):
        return None
    if rec and rec.get("pid") == k.get("pid"):
        # Typed here already: once more only when the resume said its session is gone.
        if rec.get("how") != "resume" or now() - (rec.get("sent") or 0) > LOOK_MS:
            return None
        screen = run(["hc", "read", k["address"], "--lines", "40"]).stdout
        if not LOST.search("\n".join(screen.split("\n")[-30:])):
            return None
        rec = dict(rec, session=None)
    if not rec:
        # From before records (or lost before the first one): only a terminal the core plainly gave a shell.
        if not bare_shell(k):
            return None
        rec = task_record(k, task) if task else None
    if rec and registry_marked(rec.get("argv")):
        saved_account(rec)
        # A shell paste leaves the holder's old argv in the core. Until
        # post-paste capture can verify the marked identity, use deliberate
        # exact-session restart (new owner launch) instead.
        raise Fail("Automatic shell recovery of this registered installation is unavailable. Use deliberate Resume.")
    if rec and rec.get("session") and rec["session"] in running:
        return ("running", None, False)
    if rec and rec.get("session") and rec.get("log") and os.path.isfile(rec["log"]):
        return ("resume", resume_argv(rec["kind"], rec["argv"], rec["session"], CUT if rec.get("working") else None), not rec.get("shell"))
    # Its session is gone: a new one, with the handover (and an Assistant's role, its template's words).
    command, template = template_of() if assistant else (None, None)
    argv = (rec or {}).get("argv") or (shlex.split(command) if command else None)
    if not argv:
        return None
    # Without a record, an Assistant starts as its template does: without the person's shell.
    message = lost_message(task_ref(k), template)
    tooling = terminal_tooling(k, fresh=True)
    if tooling:
        message += "\n\n" + tooling
    return ("fresh", [*argv, message], not (rec or {}).get("shell"))


def revive_pass(report, capture_only=False):
    """Records each running Assistant's and task agent's session here, and brings back the ones the
    core gave a plain shell."""
    d = hc_json("ls") or {}
    mine = [k for k in d.get("terminals") or [] if "/" not in k.get("address", "") and k.get("state") == "live"]
    terms = [x for x in (hc_json("get", k["address"]) for k in mine)
             if x and (watched(x) or (x.get("labels") or {}).get(REMOTE)
                       or (x.get("labels") or {}).get("herdr.feature.start") or foreground_kind(x))]
    from . import local_recovery
    running, back = set(), []
    occupied = {local_recovery.scope(k) for k in terms if foreground_kind(k)}
    core = None
    # Observation/capture never starts anything and remains available while
    # the owner is held or an ambiguous receipt needs reconciliation.
    try:
        recovery_cutoff = admission.cutoff("recovery") if admission.active() else admission.status()["lanes"]["recovery"]
    except admission.Refused:
        recovery_cutoff = None
    for k in terms:
        rec = read_record(k)
        remote = (k.get("labels") or {}).get(REMOTE)
        # Native Feature rows are captured only through the exact catalog
        # claim. Do not let generic capture overwrite their provider proof.
        from . import feature_session
        if feature_session.is_native(k) or ((k.get("labels") or {}).get("herdr.role") == "feature" and remote):
            if not core:
                core = (hc_json("server", "status") or {}).get("core", {}).get("id")
            if core and remote == core and foreground_kind(k):
                try:
                    row = feature_session.capture_tick(k, core)
                    running.add(row["session"])
                except (Fail, OSError, ValueError, TypeError):
                    pass
            continue
        if remote:
            if not core:
                core = (hc_json("server", "status") or {}).get("core", {}).get("id")
            if remote == core and foreground_kind(k):
                try:
                    new = capture_remote(k,remote)
                    running.add(new["session"])
                    if rec != new:
                        write_record(k,new)
                except Fail:
                    pass
            continue
        if not watched(k):
            if not k.get("keep"):
                try:
                    sid, _ = session_for(k, foreground_kind(k))
                    if sid:
                        running.add(sid)
                except Fail:
                    pass
                continue
            if not core:
                core = (hc_json("server", "status") or {}).get("core", {}).get("id")
            if core:
                try:
                    new = capture_remote(k,core)
                    running.add(new["session"])
                    if rec != new:
                        write_record(k,new)
                except Fail:
                    pass
            continue
        if agent_running(k):
            new = record_of(k)
            if new:
                running.add(new["session"])
                if (rec or {}).get("how") == local_recovery.METHOD:
                    try:
                        if capture_only or not local_recovery.settle(k, rec, new):
                            continue
                    except local_recovery.ERRORS as error:
                        report.setdefault("revive_failed", []).append({"terminal": k["address"], "why": str(error)})
                        continue
                if recovery_cutoff:
                    new["admissionObserved"] = recovery_cutoff
                if {x: v for x, v in (rec or {}).items() if x not in ("how", "sent")} != new:
                    write_record(k, new)
        elif restarted(k):
            back.append((k, rec))
    if not capture_only and back:
        restore_back(back, running, report, occupied)


@admission.guard("automatic-recovery", "recovery", skip=True)
def restore_back(back, running, report, occupied=None):
    from . import local_recovery
    occupied = set() if occupied is None else occupied
    for k, rec in back:
        if admission.prepared_terminal(k):
            continue
        cutoff = admission.cutoff("recovery")
        from . import feature_tasks as FT
        labels = k.get("labels") or {}
        role = labels.get("herdr.role")
        if role == "feature" or rec and k.get("keep") is True and role in ("coordinator", "worker"):
            scope = local_recovery.scope(k)
            if scope and scope not in occupied:
                try:
                    session = local_recovery.resume(k, rec, running, cutoff)
                    if session:
                        occupied.add(scope)
                        report.setdefault("revived", []).append({"terminal": k["address"], "how": "resume", "session": session})
                except local_recovery.ERRORS as error:
                    report.setdefault("revive_failed", []).append({"terminal": k["address"], "why": str(error)})
            continue
        if cutoff and max((rec or {}).get("admissionObserved") or 0, k.get("created_ms") or 0) < cutoff:
            continue  # This previously lost conversation needs deliberate Resume.
        if FT.LABEL in labels:
            task = FT.bound_worker(k)
            if not task:
                continue
            try:
                FT.parent(task,task["space"])
            except Fail:
                continue
        try:step = plan(k, rec, running)
        except Fail as error:
            report.setdefault("revive_failed",[]).append({"terminal":k["address"],"why":str(error)})
            continue
        if not step:
            continue
        how, argv, direct = step
        rec = dict(rec or {}, pid=k.get("pid"), how=how, sent=now())
        if argv:
            try:
                argv = bind_account(argv, rec.get("log"))
                validate_account(argv)
            except Fail as error:
                report.setdefault("revive_failed", []).append({"terminal": k["address"], "why": str(error)})
                continue
            shell = (k.get("argv") or [""])[0]
            admission.dispatching(scope="terminal:" + k["address"] + ":" + str(k.get("created_ms")))
            r = run(["hc", "send", k["address"], shell_line(shell, rec.get("cwd") or k.get("cwd"), env_of(k), argv, direct)],
                    env=without_caller())
            if r.returncode != 0:
                admission.uncertain()
                report.setdefault("revive_failed", []).append({"terminal": k["address"], "why": (r.stderr or r.stdout).strip()})
                return
            admission.received()
        # Marked as handled before anything else looks: the next tick types nothing here again.
        write_record(k, rec)
        report.setdefault("revived", []).append({"terminal": k["address"], "how": how, "session": rec.get("session")})


# Remote conversation recovery is explicit. Its marker keeps the legacy local
# automatic revival policy from replacing an exact remote conversation. Both
# paths serialize on .tick.lock; neither treats a successful paste as readiness.
REMOTE = "herdr.resume.remote"
BINDING = ("herdr.space", "herdr.coordinator.space", "herdr.task.space", "herdr.role",
           "herdr.feature", "herdr.task", "herdr.chat.slot", "herdr.chat.origin",
           "herdr.chat", "herdr.tab", "herdr.coordinator.tab")
# View labels can legitimately change when Chat and Terminal swap. The stable
# ownership still must match the exact saved conversation.
OWNER = BINDING[:8]
UNREADY = "Cannot verify the saved remote conversation. No new conversation was started."

def foreground_kind(k):
    fg = k.get("foreground") or {}
    kind = {"codex":"codex", "claude":"claude", "claude-code":"claude"}.get(fg.get("name"))
    app = (k.get("status") or {}).get("app") if isinstance(k.get("status"), dict) else None
    if k.get("state") != "live" or not fg.get("pid") or (app and {"codex":"codex", "claude":"claude", "claude-code":"claude"}.get(app) != kind):
        return None
    return kind

def ownership(k):
    return {key:(k.get("labels") or {}).get(key) for key in OWNER}

def stamp(k, address):
    fg = k.get("foreground") or {}
    return {"address":address, "created":k.get("created_ms"), "pid":k.get("pid"),
            "foreground":fg.get("pid"), "kind":foreground_kind(k), "cwd":fg.get("cwd"),
            "folder":k.get("cwd"), "binding":{key:(k.get("labels") or {}).get(key) for key in BINDING}}

def saved_account(rec):
    kind, argv, log = rec.get("kind"), rec.get("argv"), rec.get("log")
    if kind not in ("codex", "claude") or not isinstance(argv, list) or not argv or not all(isinstance(a,str) for a in argv) or not isinstance(log,str):
        raise Fail(UNREADY)
    if not os.path.isfile(log) or not os.path.isabs(log):
        raise Fail("The exact saved session is missing. No new conversation was started.")
    sid = rec.get("session")
    if not isinstance(sid,str) or not re.fullmatch(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}",sid):
        raise Fail(UNREADY)
    binding=registry_binding(argv) if registry_marked(argv) else None
    parsed, base = base_argv(argv)
    if parsed != kind or base != argv:
        raise Fail(UNREADY)
    if binding:
        selected=binding[2]
        root=selected["home"]
        if os.path.realpath(log)!=log or not log.startswith(os.path.join(root,"sessions" if kind=="codex" else "projects")+os.sep):
            raise Fail("The exact saved recording is outside the selected account.")
        if kind=="claude":
            # Main project recording, not a subagent log or a path inferred
            # from the provider's cwd naming convention.
            if os.path.basename(log)!=sid+".jsonl" or os.path.dirname(os.path.dirname(log))!=os.path.join(root,"projects"):
                raise Fail(UNREADY)
            try:
                from pathlib import Path
                candidates=list(Path(root,"projects").glob("*/"+sid+".jsonl"))
                if candidates!=[Path(log)]:raise ValueError()
                with open(log,"rb") as stream:
                    budget=1024*1024
                    for _ in range(256):
                        raw=stream.readline(budget+1);budget-=len(raw)
                        if not raw or budget<0 or not raw.endswith(b"\n"):break
                        row=json.loads(raw)
                        if row.get("isSidechain") or row.get("sessionId") is None:continue
                        if row["sessionId"]!=sid:raise ValueError()
                        if row.get("cwd") is None:continue
                        if row["cwd"]!=rec.get("cwd"):raise ValueError()
                        return argv
            except (OSError,ValueError,TypeError,AttributeError):
                pass
            raise Fail("The exact saved Claude session or project could not be verified.")
    if kind == "codex":
        homes = [a[11:] for a in argv if a.startswith("CODEX_HOME=")]
        if len(homes) != 1 or not os.path.isabs(homes[0]) or not os.path.isdir(homes[0]) or not os.path.realpath(log).startswith(os.path.realpath(os.path.join(homes[0], "sessions")) + os.sep):
            raise Fail("The saved Codex account cannot be verified on this machine.")
        # No guessed profile or credentials inherited from the holder.
        validate_account(argv)
        if not binding and homes[0] != os.path.join(HOME, ".codex"):
            try:
                with open(os.path.join(os.environ.get("HERDR_APP_HOME") or os.path.join(HOME,".config","herdr-app"),"data","agent-profiles.json")) as stream:
                    profiles = [p for p in json.load(stream).get("profiles", []) if p.get("agent") == "codex" and p.get("home") == homes[0]]
                if len(profiles) != 1:
                    raise ValueError()
            except (OSError, ValueError, TypeError, AttributeError):
                raise Fail("The saved Codex account is missing or ambiguous.")
        # The exact logical UUID is in the filename and session metadata.
        if not re.search(r"-" + re.escape(sid) + r"(?:_[0-9a-fA-F-]{36})?\.jsonl$", log):
            raise Fail(UNREADY)
        try:
            with open(log, encoding="utf-8") as stream:
                meta = json.loads(stream.readline(1048576)).get("payload", {})
            if meta.get("id") != sid or meta.get("cwd") != rec.get("cwd") or (isinstance(meta.get("source"),dict) and "subagent" in meta["source"]):
                raise ValueError()
        except (OSError, ValueError, AttributeError):
            raise Fail(UNREADY)
        if binding:return argv
        at = next(i for i,a in enumerate(argv) if kind_of(a) == kind)
        return [*codex_launch(homes[0])[:-1], *argv[at:]]
    # Claude has one supported default account in this workspace. Don't infer a
    # custom account from a project name or fall back to a different log.
    from .sessions import project_dir
    if os.path.realpath(log) != os.path.realpath(os.path.join(project_dir(rec.get("cwd") or ""),sid+".jsonl")):
        raise Fail("The saved Claude Code account or project cannot be verified.")
    return argv

def session_for(k,kind):
    bound=observed_registry(k)
    if bound and bound["agent"]!=kind:raise Fail(UNREADY)
    return session_of(k["foreground"]["pid"],strict=True,kind=kind,home=bound["home"]) if bound else session_of(k["foreground"]["pid"],strict=True,kind=kind)

def capture_remote(k, core):
    kind = foreground_kind(k)
    if not kind:
        raise Fail(UNREADY)
    pid = k["foreground"]["pid"]
    bound=observed_registry(k)
    sid,log=session_of(pid,strict=True,kind=kind,home=bound["home"]) if bound else session_of(pid,strict=True,kind=kind)
    rec = record_of(k)
    if not rec or not sid or (sid,log) != (rec.get("session"),rec.get("log")) or rec.get("kind") != kind or rec.get("cwd") != k.get("cwd"):
        raise Fail(UNREADY)
    rec.update(core=core, owner=ownership(k), created=k.get("created_ms"), agent_pid=pid)
    saved_account(rec)
    previous = read_record(k)
    if previous and previous.get("core"):
        if previous.get("core") != core or previous.get("created") != rec["created"] or previous.get("owner") != rec["owner"] or previous.get("cwd") != rec["cwd"]:
            raise Fail(UNREADY)
        # A replacement process / claimed resume may never overwrite the
        # original record with an unrelated conversation or account. A /clear
        # inside the same live process is the person's deliberate new session.
        if previous.get("how") or previous.get("pid") != rec["pid"] or previous.get("agent_pid") != pid:
            if previous.get("kind") != kind or previous.get("session") != sid or (account_identity(previous.get("argv") or [],previous.get("log")) != account_identity(rec["argv"],rec.get("log"))):
                raise Fail(UNREADY)
    return rec

def remote_session(request):
    address = request.get('terminal')
    k = hc_json('get', address) if isinstance(address,str) and re.fullmatch(r't[0-9a-z]+',address) else None
    if admission.managed(k) and not request.get('captureOnly'):
        if 'admissionEpoch' in request:
            with admission.expect(request.get('core'), request['admissionEpoch']), admission.admitted('remote-recovery', scope=('terminal:' + k['address'] + ':' + str(k.get('created_ms'))) if not foreground_kind(k) else None, launch=not bool(foreground_kind(k))):
                return route_remote_session(request)
        with admission.admitted('remote-recovery', scope=('terminal:' + k['address'] + ':' + str(k.get('created_ms'))) if not foreground_kind(k) else None, launch=not bool(foreground_kind(k))):
            return route_remote_session(request)
    return route_remote_session(request)


def route_remote_session(request):
    # Native Feature recovery must verify the machine-owned claim before the
    # shared recovery engine can act. Ordinary remote sessions are unchanged.
    from . import feature_session
    address = request.get("terminal")
    if isinstance(address, str) and re.fullmatch(r"t[0-9a-z]+", address):
        k = hc_json("get", address)
        if k and (feature_session.is_native(k) or (k.get("labels") or {}).get("herdr.role") == "feature"):
            core = request.get("core")
            expected = request.get("stamp")
            if not core or not isinstance(expected, dict) or not str(expected.get("address", "")).endswith("/" + address) or stamp(k, expected["address"]) != expected:
                raise Fail(UNREADY)
            return feature_session.reopen(k, core, request)
    return _remote_session(request)


def _remote_session(request, feature_authorized=False, feature_home=None):
    address = request.get('terminal')
    k = hc_json('get',address) if isinstance(address,str) and re.fullmatch(r't[0-9a-z]+',address) else None
    if admission.managed(k) and not request.get('captureOnly'):
        with admission.admitted('remote-recovery-edge', scope=('terminal:' + k['address'] + ':' + str(k.get('created_ms'))) if not foreground_kind(k) else None, launch=not bool(foreground_kind(k))):
            return _remote_session_impl(request,feature_authorized,feature_home)
    return _remote_session_impl(request,feature_authorized,feature_home)


def _remote_session_impl(request, feature_authorized=False, feature_home=None):
    address = request.get("terminal")
    expected = request.get("stamp")
    core = (hc_json("server", "status") or {}).get("core", {}).get("id")
    if not core or core != request.get("core") or not isinstance(address,str) or not re.fullmatch(r"t[0-9a-z]+",address) or not isinstance(expected,dict) or not str(expected.get("address","")).endswith("/"+address):
        raise Fail(UNREADY)
    k = hc_json("get",address)
    if not k or k.get("address") != address or stamp(k,expected["address"]) != expected or k.get("state") != "live":
        raise Fail(UNREADY)
    if not foreground_kind(k) and admission.prepared_terminal(k):
        raise Fail(admission.EXACT_RESUME)
    if not feature_authorized and ((k.get("labels") or {}).get("herdr.feature.start") or (k.get("labels") or {}).get("herdr.role") == "feature"):
        raise Fail(UNREADY)
    # Mark even an unverifiable old shell: never let the scheduler invent a
    # new conversation for this remote owner after an explicit reopen.
    if run(["hc","label",address,f"{REMOTE}={core}"]).returncode != 0:
        raise Fail(UNREADY)
    if foreground_kind(k):
        rec = capture_remote(k,core)
        latest = hc_json("get",address)
        if not latest or stamp(latest,expected["address"]) != expected:
            raise Fail(UNREADY)
        if not write_record(k,rec):
            raise Fail(UNREADY)
        return {"kind":rec["kind"], "session":rec["session"], "pid":k["foreground"]["pid"], "cwd":rec["cwd"]}
    if request.get("captureOnly"):
        raise Fail(UNREADY)
    rec = read_record(k)
    # A genuine keep-recovery replaces the terminal's root process. An agent
    # intentionally exited back to the SAME shell must remain stopped. Old
    # receipts lacking the exact record or owner cannot authorize a launch.
    if not restarted(k) or not bare_shell(k) or (k.get("foreground") or {}).get("name") not in ("bash","sh","zsh","dash","ksh") or not rec or not rec.get("pid") or rec["pid"] == k.get("pid") or rec.get("how") or rec.get("core") != core or rec.get("created") != k.get("created_ms") or rec.get("owner") != ownership(k) or rec.get("cwd") != k.get("cwd") or rec.get("cwd") != (k.get("foreground") or {}).get("cwd") or not os.path.isdir(rec["cwd"]):
        raise Fail(UNREADY)
    argv = saved_account(rec)
    if registry_marked(argv):
        raise Fail("Exact remote recovery of this registered installation requires a deliberate verified Resume.")
    # A native Feature's owner preflight chose the explicit default Claude
    # account. A recovered holder's inherited CLAUDE_CONFIG_DIR is not proof
    # of that account. Keep the accepted exact-session launch, bind its home.
    if feature_authorized and rec['kind'] == 'claude' and not registry_marked(argv):
        if feature_home != os.path.join(HOME, '.claude'):
            raise Fail(UNREADY)
        argv = ['env', 'CLAUDE_CONFIG_DIR=' + feature_home, *argv]
    if (k.get("labels") or {}).get("herdr.task") and (task_of(k) or {}).get("state") not in ("running","ready"):
        raise Fail("This task's agent was stopped. Resume the task deliberately instead.")
    rows = hc_json("ls")
    if not rows or not isinstance(rows.get("terminals"),list):
        raise Fail(UNREADY)
    for row in rows["terminals"]:
        other = row.get("address")
        if not other or other == address or "/" in other or row.get("state") != "live":
            continue
        t = hc_json("get",other)
        if not t:
            raise Fail(UNREADY)
        if foreground_kind(t) == rec["kind"]:
            sid, _ = session_of(t["foreground"]["pid"],strict=True,kind=rec["kind"])
            if not sid or sid == rec["session"]:
                raise Fail("Cannot rule out a second copy of the saved session. No agent was started.")
    latest = hc_json("get",address)
    if not latest or stamp(latest,expected["address"]) != expected or read_record(latest) != rec:
        raise Fail(UNREADY)
    # Persist the claim BEFORE launch: a timeout/failed connection is NOT a
    # reason to send another launch line. No CUT/FRESH message is appended.
    claim = dict(rec, pid=k["pid"], how="remote-resume", sent=now())
    if not write_record(k,claim):
        raise Fail(UNREADY)
    latest = hc_json("get",address)
    if not latest or stamp(latest,expected["address"]) != expected or read_record(latest) != claim:
        raise Fail(UNREADY)
    line = shell_line(k["argv"][0],rec["cwd"],env_of(k),resume_argv(rec["kind"],argv,rec["session"]),not rec.get("shell"))
    if admission.managed(k): admission.dispatching(scope="terminal:" + k["address"] + ":" + str(k.get("created_ms")))
    if run(["hc","send",address,line],env=without_caller()).returncode != 0:
        admission.uncertain()
        raise Fail("Remote resume could not be confirmed. Inspect its terminal before retrying.")
    import time
    for _ in range(30):
        t = hc_json("get",address)
        if not t or t.get("state") != "live" or t.get("pid") != k.get("pid") or t.get("created_ms") != k.get("created_ms") or ownership(t) != ownership(k):
            raise Fail(UNREADY)
        if foreground_kind(t) == rec["kind"]:
            # The CLI can appear before opening its rollout. Wait for the
            # machine-local writer rather than accepting a launch receipt.
            if not session_of(t["foreground"]["pid"],strict=True,kind=rec["kind"])[0]:
                time.sleep(.3)
                continue
            current = capture_remote(t,core)
            if current["session"] != rec["session"] or current["cwd"] != rec["cwd"] or (rec["kind"] == "codex" and codex_home(current["argv"]) != codex_home(rec["argv"])):
                raise Fail(UNREADY)
            latest = hc_json("get", address)
            if not latest or stamp(latest, address) != stamp(t, address) or read_record(latest) != claim:
                raise Fail(UNREADY)
            if not write_record(t,current):
                raise Fail(UNREADY)
            admission.received()
            return {"kind":current["kind"],"session":current["session"],"pid":t["foreground"]["pid"],"cwd":current["cwd"]}
        time.sleep(.3)
    raise Fail("The remote agent did not become ready. Check its terminal, then reopen deliberately.")

def cmd_remote_session(args):
    os.makedirs(STORE,exist_ok=True)
    with open(os.path.join(STORE,".tick.lock"),"a") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:
            raise Fail("Remote recovery is busy. Try reopening in a moment.")
        try:
            request = json.loads(args.request)
        except ValueError:
            raise Fail(UNREADY)
        if not isinstance(request,dict):
            raise Fail(UNREADY)
        print(json.dumps(remote_session(request)))
