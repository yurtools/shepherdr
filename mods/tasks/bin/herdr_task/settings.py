"""The person's settings (~/.config/shepherdr/settings.json and per-folder), the agent each task runs, and
the Settings block a task's brief ends with."""

import json
import os
import re
import shlex
import shutil
import subprocess

from .base import Fail, git, HOME, MAX_RUNNING, WHERE


# What each agent key starts by default. Unknown keys run as themselves; --argv overrides.
AGENTS = {"claude": ["claude"], "codex": ["codex", "--no-daemon"]}


# ---- the person's settings ------------------------------------------------------------------

SETTINGS = os.environ.get("HERDR_TASK_SETTINGS") or WHERE.path("settings")
# The role instructions are herdr-core templates (`hc templates` lists them): assistant.md (the
# coordinator's), worker.md and reviewer.md. Workers and reviewers used ~/.herdr/instructions.
TEMPLATES = os.environ.get("HERDR_TASK_TEMPLATES") or os.path.join(HOME, ".config", "herdr-core", "templates")
OLD_INSTRUCTIONS = os.path.join(HOME, ".herdr", "instructions")
ASSISTANT_TEMPLATES = ("assistant", "coordinator")  # "coordinator": Assistants started before the rename
DEFAULTS = {"tasks": {"merge": "ask", "review_rounds": 0, "must_fix": "major", "max_running": MAX_RUNNING, "worktrees": True,
                      "start_notes": "", "finish_notes": "", "archive_after": 7, "proof": True, "base": "", "branch": "",
                      "worktree_root": "", "plan_review_rounds": 0},
            "storage": {"temp_folder": ""},
            "planning": {"enable_spec": False, "require_plan": False, "spec_approval": "ready", "approve": "ask",
                         "review_rounds": 0, "must_fix": "major", "proof": True},
            "approvals": {"mode": "manual", "coordinator": "inherit", "worker": "inherit", "reviewer": "inherit"},
            "automations": {"enabled": True}, "worker": {}, "planner": {}, "reviewer": {}, "coordinator": {}, "backup": {},
            "agents": {"reactions": True, "suggestions": True, "feedback": True, "feedback_repo": "eliasstravik/shepherdr"}}
LEVELS = ["blocker", "major", "minor"]


# The machine layer's key for the computer whose Herdr window wrote the file. A copy the window
# pushes to another machine says which machine that is in "here" (and holds that machine's
# spaces by their bare ids), so the same lookup works there.
LOCAL_MACHINE = "local"


def read_settings():
    """The settings file as it is ({} when there is none or it can't be read)."""
    try:
        with open(SETTINGS) as f:
            d = json.load(f)
    except (OSError, ValueError):
        return {}
    return d if isinstance(d, dict) else {}


def autopilot_layers(d, space=None):
    """(Everywhere's, the space's own) Autopilot in a settings file d: {every, events, heartbeat, direction},
    each only when set. A space is found by its id on this machine (a pushed copy holds this
    machine's spaces by their bare ids, as herdr-task names them)."""
    def part(layer):
        a = (layer or {}).get("autopilot") if isinstance(layer, dict) else None
        return {k: v for k, v in a.items() if k in ("every", "events", "heartbeat", "direction") and v is not None} if isinstance(a, dict) else {}
    return part(d.get("everywhere")), part((d.get("spaces") or {}).get(space) if space else None)


def write_autopilot(space, values):
    """Sets Autopilot fields at one level of the settings file (space None: Everywhere's); a value
    None unsets it there, so it follows the level above again. Refused on a copy the window
    pushed here: the window's machine holds the truth and would put its own back."""
    d = read_settings()
    if d.get("pushed_from"):
        raise Fail("This machine's Shepherdr settings are a copy from the machine whose window sets them: change Autopilot in Settings there.")
    if space:
        layer = (d.setdefault("spaces", {})).setdefault(space, {})
    else:
        layer = d.setdefault("everywhere", {})
    a = dict(layer.get("autopilot") or {})
    for k, v in values.items():
        if v is None:
            a.pop(k, None)
        else:
            a[k] = v
    if a:
        layer["autopilot"] = a
    else:
        layer.pop("autopilot", None)
    if space and not layer:
        d["spaces"].pop(space, None)
    d["version"] = 1
    os.makedirs(os.path.dirname(SETTINGS), exist_ok=True)
    tmp = f"{SETTINGS}.{os.getpid()}.tmp"
    with open(tmp, "w") as f:
        json.dump(d, f, indent=2)
        f.write("\n")
    os.replace(tmp, SETTINGS)


def reactions_on(space=None, d=None):
    """Settings › Agents › Reactions in a space, for every agent there (reactions.py): the space's
    own, else Everywhere's, else on. A layer's agents.reactions, else what SHEP-42 kept as
    assistant.reactions (when only the Assistant reacted): the window and the web app move it."""
    d = read_settings() if d is None else d
    own = (d.get("spaces") or {}).get(bare(space)) if space else None
    for layer in (own, d.get("everywhere")):
        for key in ("agents", "assistant"):
            a = layer.get(key) if isinstance(layer, dict) else None
            v = a.get("reactions") if isinstance(a, dict) else None
            if isinstance(v, bool):
                return v
    return DEFAULTS["agents"]["reactions"]


def settings_layers(s, space=None, cfg=None):
    """(Everywhere's, this machine's, this folder's) raw settings, least specific first: the
    folder's are those of the space working in it (--space's when several do)."""
    d = read_settings() if cfg is None else cfg
    spaces = d.get("spaces") or {}
    mine = [v for v in spaces.values() if isinstance(v, dict) and v.get("folder") == s.loc["folder"]]
    # Space identity survives project-root changes and worktrees. Never replace an explicit
    # (even deleted) space with another space that happens to share this folder.
    pick = spaces.get(bare(space)) if space else (mine[0] if len(mine) == 1 else None)
    machine = (d.get("machines") or {}).get(d.get("here") or LOCAL_MACHINE)
    return role_profile_layers(d, (d.get("everywhere") or {}, machine or {}, pick or {}))


def settings_for(s, space=None, cfg=None):
    """The settings for this folder's tasks: Shepherdr settings' Everywhere, then this machine's,
    then the override of the space working in this folder (--space's when several do): the most
    specific wins. The window no longer writes agent or task values for a machine (only its
    machine-only rows, read by machine_limits/machine_option); ones set before still apply here. Written by the settings window (~/.config/shepherdr/settings.json); herdr-task only
    reads them."""
    everywhere, machine, pick = settings_layers(s, space, cfg)
    return resolve_layers((everywhere, machine, pick))


EXISTING_PROFILE_ROLES = ("coordinator", "feature", "worker", "reviewer")
PROFILE_ROLES = (*EXISTING_PROFILE_ROLES, "planner")
ROLE_KEYS = (*PROFILE_ROLES, "backup")
PROFILE_APPROVAL_FIELDS = (*EXISTING_PROFILE_ROLES, "mode", "policy")
PROFILE_APPROVAL_MODES = ("manual", "rules", "assistant", "codex-review")
PROFILE_UNAVAILABLE = "The assigned Agent Profile is missing or invalid. Choose an available profile in Settings."


def selected_role_profile(cfg, space_layer):
    """Resolve an explicitly selected role bundle, including profiles created before Planner."""
    selected = space_layer.get("roleProfile")
    if selected is None:
        selected = (cfg.get("everywhere") or {}).get("roleProfile")
    if selected is None:
        return None

    registry = cfg.get("roleProfiles")
    profile = registry.get(selected) if isinstance(registry, dict) and isinstance(selected, str) else None
    roles = profile.get("roles") if isinstance(profile, dict) else None
    approvals = profile.get("approvals") if isinstance(profile, dict) else None
    if (not selected or not isinstance(profile, dict) or not isinstance(profile.get("name"), str)
            or not profile["name"].strip() or not isinstance(roles, dict)
            or any(role not in roles or (roles[role] is not None and not isinstance(roles[role], dict))
                   for role in EXISTING_PROFILE_ROLES)
            or roles.get("planner") is not None and not isinstance(roles["planner"], dict)
            or not isinstance(approvals, dict)
            or any(key not in PROFILE_APPROVAL_FIELDS or not (
                isinstance(value, str) if key == "policy"
                else value in PROFILE_APPROVAL_MODES or key in PROFILE_ROLES and value == "inherit"
            ) for key, value in approvals.items())):
        raise Fail(PROFILE_UNAVAILABLE)
    return profile


def role_profile_layers(cfg, layers):
    """Project the selected profile into the existing least-to-most-specific settings layers."""
    layers = tuple(layers)
    profile = selected_role_profile(cfg, layers[-1])
    if profile is None:
        return layers

    included_roles = tuple(role for role in PROFILE_ROLES if role in profile["roles"])
    projected = []
    for layer in layers:
        own = {key: value for key, value in layer.items() if key not in included_roles}
        if isinstance(own.get("approvals"), dict):
            own["approvals"] = {key: value for key, value in own["approvals"].items()
                                if key not in PROFILE_APPROVAL_FIELDS}
        else:
            own.pop("approvals", None)
        projected.append(own)
    # Keep the source of an inherited profile visible in settings notes.
    target = projected[-1] if layers[-1].get("roleProfile") is not None else projected[0]
    target.update({role: profile["roles"][role] for role in included_roles})
    target["approvals"] = {**(target.get("approvals") or {}), **profile["approvals"]}
    return tuple(projected)


def resolve_layers(layers):
    """Match native settings: role choices replace whole; other sections merge by field.
    A null/unset role inherits; null fields inside a chosen role use CLI defaults."""
    out = {k: dict(v) for k, v in DEFAULTS.items()}
    for layer in layers:
        for k, v in (layer or {}).items():
            if k in ROLE_KEYS:
                if isinstance(v, dict):
                    out[k] = dict(v)
            elif isinstance(v, dict) and isinstance(out.get(k), dict):
                out[k].update({kk: vv for kk, vv in v.items() if vv is not None})
            elif k in out and v is not None:
                out[k] = v
    return out


def notes(s, task, which, space=None):
    """A task's "When a task starts" / "finishes" notes (which: "start" or "finish"): its own
    (--start-notes / --finish-notes), else its folder's from Shepherdr settings. Herdr runs
    nothing itself: the notes go into the agents' starting prompts."""
    own = (task.get(f"{which}_notes") or "").strip()
    return own or (settings_for(s, space or task.get("space"))["tasks"].get(f"{which}_notes") or "").strip()


def notes_part(head, text):
    """ "Before you start: ..." on one line, or the head over the notes when they have several."""
    return f"{head}:\n{text}" if "\n" in text else f"{head}: {text}" if text else ""


def worktrees_on(s, space=None):
    """Tasks here get a git worktree each: in a git repo, unless the person's Shepherdr settings
    turn worktrees off for it (then it works in the folder itself, as a folder without git)."""
    return s.loc["kind"] == "repo" and settings_for(s, space)["tasks"].get("worktrees") is not False


REGISTRY_INSTALLATION = "SHEPHERDR_AGENT_INSTALLATION"
REGISTRY_PROFILE = "SHEPHERDR_AGENT_PROFILE"


def selected_registry(pick):
    """Explicit machine-local selection; no legacy/default fallback."""
    if not pick or pick.get("profile") in (None, "") and pick.get("installation") in (None, ""):
        return None
    from . import agent_registry
    try:
        bound = agent_registry.resolve(pick)
        if not bound["capabilities"]["managed"]:
            raise ValueError("Managed launch unavailable")
        return bound
    except agent_registry.RegistryError as error:
        raise Fail(str(error)) from error
    except (ValueError, OSError, KeyError, TypeError) as error:
        raise Fail("The assigned agent installation or account profile is unavailable on this machine") from error


def profile_launch(pick):
    bound = selected_registry(pick)
    return list(bound["prefix"]) if bound else None


def registry_marked(argv):
    return any(isinstance(a,str) and (REGISTRY_INSTALLATION+"=" in a or REGISTRY_PROFILE+"=" in a) for a in (argv or []))


def registry_binding(argv, wrapped=False):
    """Resolve only an exact, contiguous owner-generated prefix. A marker or
    provider-like basename alone is not evidence. Wrapped argv is from the
    core's own launch metadata, not the tool request.
    """
    if not registry_marked(argv):
        return None
    from . import agent_registry
    candidates = []
    if wrapped:
        # Existing role templates use CLEAN_ENV followed by a literal exec.
        # Do not execute or interpret shell expressions: only extract words
        # from that final known generated command, then compare the complete
        # resolved prefix below. Fish's known generated command is separate.
        expanded=[]
        for i,word in enumerate(argv):
            if isinstance(word,str) and REGISTRY_INSTALLATION+"=" in word and REGISTRY_PROFILE+"=" in word:
                if word.startswith("for v in $(env | sed -nE ") and "; export PATH; exec " in word:
                    try:expanded.extend(shlex.split(word.rsplit("; export PATH; exec ",1)[1]))
                    except ValueError as error:raise Fail("Invalid selected launch metadata") from error
                    continue
                if i>=2 and argv[i-1] in ("-ic","-lic") and os.path.basename(argv[i-2])=="fish" and word.endswith("; exec fish -i"):
                    try:expanded.extend(shlex.split(word[:-len("; exec fish -i")]))
                    except ValueError as error:raise Fail("Invalid selected launch metadata") from error
                    continue
            expanded.append(word)
        argv=expanded
    try:
        for i, word in enumerate(argv):
            if word != "env" or (i != 0 and not wrapped):
                continue
            tail = argv[i:]
            at = agent_index(tail)
            if at <= 0 or not os.path.isabs(tail[at]):
                continue
            prefix = tail[:at+1]
            install = [a.split("=",1)[1] for a in prefix if a.startswith(REGISTRY_INSTALLATION+"=")]
            profile = [a.split("=",1)[1] for a in prefix if a.startswith(REGISTRY_PROFILE+"=")]
            if len(install)!=1 or len(profile)!=1:
                continue
            for agent in ("codex", "claude"):
                try:
                    bound = agent_registry.resolve({"agent":agent,"installation":install[0],"profile":profile[0]})
                except agent_registry.RegistryError:
                    continue
                if bound.get("prefix")==prefix and bound.get("capabilities",{}).get("managed"):
                    # A running session retains its recorded argv. Profile
                    # arguments may change independently of account identity.
                    candidates.append((i, at+i, {k:v for k,v in bound.items() if k != 'args'}))
        if len(candidates)!=1:
            raise ValueError("Missing or ambiguous identity")
        return candidates[0]
    except (OSError,ValueError,TypeError,KeyError) as error:
        raise Fail("The saved agent installation or account identity changed. No different account was selected.") from error


def _process_stamp(pid):
    # Linux /proc records bind a process lifetime (start-time ticks), not
    # only a PID which may have been reused before the next observation.
    if type(pid) is not int or pid<=0:raise ValueError("Missing process identity")
    with open(f"/proc/{pid}/stat","rb") as stream:
        raw=stream.read(8192)
    end=raw.rfind(b")")
    fields=raw[end+2:].split()
    if end<0 or int(raw.split(b" ",1)[0])!=pid or len(fields)<20:
        raise ValueError("Invalid process identity")
    return int(fields[1]),int(fields[19])


def _descendant_chain(root,pid):
    chain={}
    for _ in range(64):
        if pid in chain:break
        chain[pid]=stamp=_process_stamp(pid)
        if pid==root:return chain
        pid=stamp[0]
        if pid<=0:break
    raise ValueError("Foreground is not the original launch's descendant")


def _selected_environment(pid,binding):
    # Inspect only the finite, noncredential binding names. Never decode,
    # retain, print, or forward any other environment value.
    variable="CODEX_HOME" if binding["agent"]=="codex" else "CLAUDE_CONFIG_DIR"
    wanted={REGISTRY_INSTALLATION:binding["installation"],REGISTRY_PROFILE:binding["profile"],variable:binding["home"]}
    wanted={os.fsencode(k):os.fsencode(v) for k,v in wanted.items()}
    with open(f"/proc/{pid}/environ","rb") as stream:
        raw=stream.read(256*1024+1)
    if len(raw)>256*1024:raise ValueError("Process environment is too large")
    found={}
    for entry in raw.split(b"\0"):
        key,sep,value=entry.partition(b"=")
        if sep and key in wanted:
            if key in found:raise ValueError("Ambiguous process identity")
            found[key]=value
    return found==wanted


def _npm_exec_identity(binding, pid, argv0):
    from . import agent_registry
    if binding["agent"] != "codex":
        raise ValueError("Unknown provider replacement")
    runtime = agent_registry.codex_npm_runtime(binding["executable"])
    if not runtime or os.path.realpath(argv0) != runtime:
        raise ValueError("Unknown npm provider replacement")
    # A forged argv is insufficient. Both the actual process executable and
    # the selected package file must still identify the same native inode.
    proc = f"/proc/{pid}/exe"
    actual, expected = os.stat(proc), os.stat(runtime)
    if os.readlink(proc) != runtime or (actual.st_dev, actual.st_ino) != (expected.st_dev, expected.st_ino):
        raise ValueError("Different npm provider executable")
    return runtime, actual.st_dev, actual.st_ino


def observed_registry(meta, session=None):
    """Prove a selected provider foreground. A stock npm shim may exec a
    native child or replace itself with its exact bundled native binary.
    Keep the same-generation, selected identity and exact session checks.
    Other wrappers/platforms without proof remain visibly unavailable.
    """
    raw=meta.get("argv") or []
    if not registry_marked(raw):
        from . import revive
        saved = revive.read_record(meta)
        if (not saved or not saved.get("resumedShell") or meta.get("keep") is not True
                or not revive.bare_shell(meta) or saved.get("pid") != meta.get("pid")
                or saved.get("created") != meta.get("created_ms") or saved.get("owner") != revive.ownership(meta)
                or not registry_marked(saved.get("argv"))):
            return None
        # The core keeps the shell's original argv after an in-place resume.
        # Use the saved selection only as the expected identity and verify
        # the actual process, environment and writer below.
        raw = saved["argv"]
        if saved.get("how"):
            if session is not None and session != saved.get("session"):
                raise Fail("The recovered foreground has a different saved session.")
            session = saved.get("session")
    binding=registry_binding(raw,wrapped=True)[2]
    fg=meta.get("foreground") or {}
    argv=fg.get("argv") or []
    try:
        kind=binding["agent"]
        name=os.path.basename(fg.get("name") or "")
        if not argv or not os.path.isabs(argv[0]):
            raise ValueError("Foreground executable unavailable")
        status=meta["status"].get("app") if isinstance(meta.get("status"), dict) else None
        if name not in (("codex",) if kind=="codex" else ("claude","claude-code")) or status and status not in (("codex",) if kind=="codex" else ("claude","claude-code")):
            raise ValueError("Foreground provider changed")
        if meta.get("state")!="live" or type(meta.get("created_ms")) is not int or meta["created_ms"]<=0:
            raise ValueError("Missing core generation")
        root,pid=meta.get("pid"),fg.get("pid")
        direct=os.path.realpath(argv[0])==os.path.realpath(binding["executable"])
        chain=_descendant_chain(root,pid)
        replacement=None
        if not direct:
            if os.path.basename(argv[0]) not in ("codex","claude","claude-code"):
                raise ValueError("Unknown provider child")
            if root==pid:
                replacement=_npm_exec_identity(binding,pid,argv[0])
        if not _selected_environment(pid,binding):raise ValueError("Selected account changed")
        from . import sessions
        sid,log=sessions.session_of(pid,strict=True,kind=kind,home=binding["home"])
        if (not sid or not log or not os.path.isfile(log) or os.path.realpath(log)!=log or
                not log.startswith(os.path.join(binding["home"],"sessions" if kind=="codex" else "projects")+os.sep)
                or session is not None and sid!=session):
            raise ValueError("Exact selected session is unavailable")
        if _descendant_chain(root,pid)!=chain or not _selected_environment(pid,binding):
            raise ValueError("Process identity changed during observation")
        if replacement is not None and _npm_exec_identity(binding,pid,argv[0])!=replacement:
            raise ValueError("Provider executable changed during observation")
        return binding
    except (OSError,ValueError,TypeError,KeyError,AttributeError,IndexError) as error:
        raise Fail("The selected installation is not the verified foreground process") from error


def codex_launch(home=None):
    """Explicit default means this machine's default home, never the parent's named account."""
    home = home or os.path.join(HOME, ".codex")
    return ["env", "-u", "CODEX_API_KEY", "-u", "OPENAI_API_KEY", "-u", "CODEX_ACCESS_TOKEN",
            "-u", "CODEX_SQLITE_HOME", "CODEX_HOME=" + home, "codex"]


def codex_home(argv, log=None):
    return next((x.split("=", 1)[1] for x in argv if x.startswith("CODEX_HOME=")), None) or \
        (log.rsplit("/sessions/", 1)[0] if log and "/sessions/" in log else os.path.join(HOME, ".codex"))


def claude_home(argv, log=None):
    return next((x.split("=",1)[1] for x in argv if x.startswith("CLAUDE_CONFIG_DIR=")), None) or \
        (log.rsplit("/projects/",1)[0] if log and "/projects/" in log else os.path.join(HOME,".claude"))


def account_identity(argv, log=None):
    binding=registry_binding(argv)
    if binding:
        b=binding[2]
        return (b["agent"],b["home"],b["installation"],b["profile"],b["executable"])
    if not argv:return (None,)
    kind=agent_key(argv)
    if kind=="codex":return (kind,codex_home(argv,log))
    if kind=="claude":return (kind,claude_home(argv,log))
    return (kind,)


def bind_account(argv, log=None):
    """Bound selections retain their exact prefix; legacy Codex logs retain
    their original account. Do not infer a new Claude account from the host's
    ambient environment."""
    if registry_marked(argv):
        registry_binding(argv)
        return argv
    if agent_key(argv) != "codex" or any(x.startswith("CODEX_HOME=") for x in argv):
        return argv
    return codex_launch(codex_home(argv, log))[:-1] + argv


def validate_account(argv):
    """A saved identity must still resolve to the original destination."""
    if registry_marked(argv):
        registry_binding(argv)
        return
    kind=agent_key(argv)
    if kind=="claude":
        if claude_home(argv)!=os.path.join(HOME,".claude"):
            raise Fail("The saved Claude account requires a verified installation and account binding")
        return
    if kind != "codex":
        return
    home = codex_home(argv)
    if home == os.path.join(HOME, ".codex"):
        return
    # Old persisted argv has no installation/profile marker. It may recover
    # only a unique still-configured legacy Codex home (the stock CLI).
    try:
        from . import agent_registry
        rows=[p for p in agent_registry.catalog().get("profiles",[]) if p.get("agent")=="codex" and p.get("home")==home and p.get("installation")=="builtin-codex" and p.get("enabled") is not False]
        if len(rows)==1 and rows[0].get("available"):
            return
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    raise Fail("The assigned Codex account profile is unavailable on this machine")


def argv_for(pick):
    """How to start an agent from a role's settings {agent, model, effort, fast, perm} (or its own
    argv), as the chat's agent picker builds it (mods/chat/agent.js argvFor). None: no setting."""
    if not pick:
        return None
    bound=selected_registry(pick)
    prefix=list(bound['prefix']) if bound else None
    extra=list(bound.get('args', [])) if bound else []
    if pick.get("argv"):
        if prefix:raise Fail("An explicit installation/account cannot be combined with custom argv")
        return [str(x) for x in pick["argv"]]
    agent = pick.get("agent")
    if agent == "claude":
        a = (prefix or ["claude"]) + extra
        if pick.get("model"):
            a += ["--model", pick["model"]]
        if pick.get("effort"):
            a += ["--effort", pick["effort"]]
        a += ["--settings", json.dumps({"fastMode": bool(pick.get("fast"))})]
        perm = pick.get("perm")
        if perm == "bypassPermissions":
            a.append("--dangerously-skip-permissions")
        elif perm:
            a += ["--permission-mode", "default" if perm == "manual" else perm]
        return a
    if agent == "codex":
        a = (prefix or codex_launch()) + extra + ["--no-daemon"]
        if pick.get("model"):
            a += ["-m", pick["model"]]
        if pick.get("effort"):
            a += ["-c", f'model_reasoning_effort="{pick["effort"]}"']
        # always said, so Fast off wins over a service_tier in config.toml (default: the standard tier)
        a += ["-c", 'service_tier="%s"' % ("fast" if pick.get("fast") else "default")]
        perm = pick.get("perm")
        if perm == "full":
            a.append("--dangerously-bypass-approvals-and-sandbox")
        elif perm == "read-only":
            a += ["-s", "read-only", "-a", "on-request"]
        elif perm:
            a += ["-s", "workspace-write", "-a", "on-request"]
        return a
    return [agent] if agent else None


def worker_pick(s, task, space=None, agent=None):
    """What a task's agent runs on, {agent, model, effort, fast, perm}: Settings' worker, then the
    task's own --agent / --model / --effort, then `agent` (start --agent). Another CLI than
    Settings' starts from its own defaults (models and permissions differ per CLI)."""
    roles = settings_for(s, space or task.get("space") or (task.get("queue") or {}).get("space"))
    # Preserve the documented Assistant fallback only when no Worker choice exists. A
    # chosen plain Codex role is complete and must not borrow the Assistant's profile.
    if task.get("kind") == "plan":
        pick = dict(roles["planner"] or {})
        if not pick.get("agent") and not pick.get("argv"):
            pick["agent"] = "codex" if not shutil.which("claude") and shutil.which("codex") else "claude"
        return pick
    pick = dict(roles["worker"] or roles.get("coordinator") or {})
    for key in (task.get("agent"), agent):
        if key and key != pick.get("agent"):
            pick = {"agent": key}
    if not pick.get("agent") and not pick.get("argv"):
        pick["agent"] = "claude"
    for k in ("model", "effort"):
        if task.get(k):
            pick[k] = task[k]
    return pick


def worker_argv(s, task, space=None, agent=None):
    """A task's agent when nobody gave an argv: worker_pick's."""
    pick = worker_pick(s, task, space, agent)
    if pick.get("argv") and not (task.get("model") or task.get("effort")):
        return argv_for(pick)
    pick.pop("argv", None)
    pick.setdefault("agent", "claude")
    return argv_for(pick) or agent_argv(pick["agent"])


def argv_model(argv):
    """(model, effort) an agent's argv asks for, as argv_for writes them; None where it doesn't."""
    model = effort = None
    for i, a in enumerate(argv[:-1]):
        nxt = argv[i + 1]
        if a in ("--model", "-m"):
            model = nxt
        elif a == "--effort":
            effort = nxt
        elif a in ("-c", "--config") and nxt.startswith("model_reasoning_effort="):
            effort = nxt.split("=", 1)[1].strip("\"'")
    return model, effort


# ---- the Settings block: the settings that shape a task's work, as words in its brief ---------
# As in Shepherdr: settings only change what goes into an agent's starting prompt. Every brief
# ends with this block, one line per setting; a line that differs from Herdr's default says who
# changed it. The coordinator changes one task's with `add --set key=value` (and --model, --effort,
# --reviewer...). The brief's own words win over the block.

SETTINGS_HEAD = "Settings: (from herdr-task show; where the brief above says otherwise, it wins)"
SET_BY = {"task": "set by the assistant for this task", "folder": "this folder's setting", "machine": "this machine's setting",
          "all": "your setting everywhere"}
MERGE_WORDS = {"ask": "ask the person first: they accept it in the Tasks panel, which merges it",
               "checks": "after checks: once you say ready, Herdr merges it when its checks pass",
               "auto": "on its own: once you say ready, Herdr merges it"}
MUST_WORDS = {"blocker": "blocker", "major": "major and up (blocker, major)", "minor": "everything (blocker, major, minor)"}
# --set's keys (Shepherdr's spellings too) and the task fields they set.
SET_KEYS = {"review": "review", "brief.review": "review", "merge": "merge", "brief.merge": "merge",
            "rounds": "review_rounds", "review.rounds": "review_rounds", "review-rounds": "review_rounds", "review_rounds": "review_rounds",
            "mustfix": "must_fix", "must-fix": "must_fix", "must_fix": "must_fix", "review.mustfix": "must_fix",
            "agent": "agent", "task.agent": "agent", "model": "model", "task.model": "model", "effort": "effort", "task.effort": "effort",
            "reviewer": "reviewer", "reviewer.agent": "reviewer", "reviewer.model": "reviewer_model", "reviewer.effort": "reviewer_effort",
            "reviewer_model": "reviewer_model", "reviewer-model": "reviewer_model",
            "reviewer_effort": "reviewer_effort", "reviewer-effort": "reviewer_effort",
            "proof": "proof", "brief.proof": "proof"}
# The Proof line (as Shepherdr's skill asks of its task agents), on and off.
PROOF_WORDS = {"on": "show verifiable proof in one recipe artifact: each proof with a one-line caption, real and from this work now, "
                     "plus a \"Not proven\" list; then say ready with --proof <its id>",
               "off": "not needed for this task: no proof artifact; say in your summary how you checked it"}
MERGE_VALUES = {"ask": "ask", "ask me first": "ask", "ask first": "ask", "ask the person first": "ask", "wait": "ask",
                "checks": "checks", "after checks": "checks", "after github checks": "checks", "after checks pass": "checks",
                "auto": "auto", "on its own": "auto", "merge it": "auto", "at once": "auto"}
MUST_VALUES = {"blocker": "blocker", "blockers": "blocker", "critical": "blocker", "major": "major",
               "minor": "minor", "trivial": "minor", "everything": "minor"}
EFFORTS = {"none", "minimal", "lowest", "low", "medium", "high", "xhigh", "max", "ultra"}
ONOFF = {"on": "on", "yes": "on", "true": "on", "1": "on", "off": "off", "no": "off", "false": "off", "0": "off"}


def set_task(t, key, value):
    """One --set key=value (or flag) on task t; an empty value or "default" goes back to Settings'."""
    field = SET_KEYS.get(key.strip().lower())
    if not field:
        raise Fail(f"--set takes review, review.rounds, review.mustFix, merge, proof, agent, model, effort or reviewer settings, not {key!r}.")
    v = value.strip().strip("\"'").strip()
    sets = t.setdefault("set", {})
    if not v or v.lower() == "default":
        sets.pop(field, None)
        t.pop(field, None)
        if not sets:
            t.pop("set", None)
        return
    low = v.lower()
    if field in ("review", "proof"):
        if low not in ONOFF:
            raise Fail(f"{field} is on or off.")
        sets[field] = ONOFF[low]
    elif field == "review_rounds":
        m = re.fullmatch(r"(\d+)\s*(rounds?)?", low)
        if not m or not 0 <= int(m.group(1)) <= 10:
            raise Fail("review.rounds is 1 to 10 (0: no review).")
        sets[field] = int(m.group(1))
    elif field == "must_fix":
        if low not in MUST_VALUES:
            raise Fail("review.mustFix is blocker, major or minor.")
        sets[field] = MUST_VALUES[low]
    elif field == "merge":
        if low not in MERGE_VALUES:
            raise Fail('merge is "on its own", "after checks" or "ask me first".')
        sets[field] = MERGE_VALUES[low]
    else:
        # Agents, models and efforts are the task's own fields (worker_pick reads them).
        if field in ("effort", "reviewer_effort") and low not in EFFORTS:
            raise Fail(f"{field.replace('_', ' ')} is one of {', '.join(sorted(EFFORTS))} (or default).")
        sets.pop(field, None)
        t[field] = v
    if not sets:
        t.pop("set", None)


def set_opts(t, args, s=None):
    """add/edit's --set pairs and --agent, --model, --effort, --reviewer, --reviewer-model,
    --reviewer-effort, in that order (a --set pair wins over its flag)."""
    mode=getattr(args,"approval_mode",None)
    if mode=="inherit":t.pop("approval_mode",None)
    elif mode in ("manual","rules","assistant","codex-review"):t["approval_mode"]=mode
    elif mode is not None:raise Fail("Invalid approval mode")
    for flag in ("agent", "model", "effort", "reviewer", "reviewer_model", "reviewer_effort"):
        v = getattr(args, flag, None)
        if v is not None:
            set_task(t, flag, v)
    for pair in getattr(args, "set", None) or []:
        if "=" not in pair:
            raise Fail(f"--set takes key=value, not {pair!r}.")
        k, v = pair.split("=", 1)
        set_task(t, k, v)
    if getattr(args, "reviewer_model", None) or getattr(args, "reviewer", None) or any(
            SET_KEYS.get(p.split("=", 1)[0].strip().lower()) in ("reviewer", "reviewer_model") for p in getattr(args, "set", None) or []):
        check_reviewer_model(t, s)


def by_layer(s, space, section, key, value, default):
    """Who set a setting that differs from Herdr's default: "folder", "machine", "all", or None."""
    if value == default:
        return None
    everywhere, machine, mine = settings_layers(s, space)
    for by, layer in (("folder", mine), ("machine", machine), ("all", everywhere)):
        if key in ((layer.get(section) or {}) if key else {}) or (not key and layer.get(section)):
            return by
    return None


def cli_here(kind):
    """The last sign-in check's word on a CLI here (takeover.py's cli-check, which the scheduler
    keeps every 15 minutes): "ready", "signed-out", "missing" or None (unknown). Only read, never run."""
    from .takeover import read_checks
    return (((read_checks().get("machines") or {}).get("") or {}).get(kind))


CLI_NAMES = {"claude": "Claude Code", "codex": "Codex"}
LOGIN = {"claude": "claude auth login", "codex": "codex login"}


def codex_models(profile=None):
    """The model ids Codex offers here: its models_cache.json, which Codex fetches for the account it is signed in
    with (a ChatGPT account gets fewer than an API key, #948); None when there is none to read."""
    home = os.path.join(HOME, ".codex")
    if profile:
        prefix = profile_launch({"agent": "codex", "profile": profile})
        home = next(x.split("=", 1)[1] for x in prefix if x.startswith("CODEX_HOME="))
    try:
        with open(os.path.join(home, "models_cache.json")) as f:
            d = json.load(f)
    except (OSError, ValueError):
        return None
    ids = [m.get("slug") for m in (d.get("models") or [] if isinstance(d, dict) else []) if isinstance(m, dict) and m.get("slug")]
    return ids or None


def codex_lacks(model, profile=None):
    """The models Codex offers here when `model` isn't one of them (it would refuse to start on it), else None."""
    ids = codex_models(profile) if profile else codex_models()
    return ids if model and ids and model not in ids else None


CLAUDE_MODEL = re.compile(r"^(claude-|opus|sonnet|haiku|fable)", re.I)


def check_reviewer_model(t, s=None):
    """add/edit: a reviewer model Codex here can't use is refused when it is set (#948), not found at review time."""
    m = t.get("reviewer_model")
    rv = dict(settings_for(s, t.get('space')).get('reviewer') or {}) if s is not None else {}
    if t.get('reviewer') and t['reviewer'] != rv.get('agent'):
        rv = {'agent': t['reviewer']}
    if not m or rv.get("agent") == "claude" or (not rv.get("agent") and CLAUDE_MODEL.match(m)):
        return
    ids = codex_lacks(m, rv['profile']) if rv.get('profile') else codex_lacks(m)
    if ids:
        raise Fail(f"Codex here doesn't offer {m} for the account it is signed in with: pick one of {', '.join(ids)} "
                   "(or leave the reviewer model unset for Codex's own default).")


def codex_login_now():
    """Codex's own word on its sign-in here, asked now (#947): (True, "") signed in, (False, what it said) when not
    (an unreadable auth file says an error, and Codex then opens its sign-in screen), (None, "") when unknown."""
    if not shutil.which("codex"):
        return None, ""
    try:
        r = subprocess.run(codex_launch() + ["login", "status"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None, ""
    out = f"{r.stdout}\n{r.stderr}"
    if re.search(r"^\s*logged in", out, re.I | re.M):
        return True, ""
    said = next((ln.strip() for ln in out.splitlines() if ln.strip()), "")
    return False, said[:160]


def trust_roots(folder):
    """The folders Codex asks to trust for an agent started in folder: the folder itself and its git
    repository's root, which for a worktree is the main checkout's (Codex: "Trusting will apply to
    the repository root")."""
    if not folder:
        return []
    out = [folder]
    ok, common, _ = git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir")
    if ok and common:
        root = os.path.dirname(common) if os.path.basename(common) == ".git" else \
            git(folder, "rev-parse", "--show-toplevel")[1]
        if root and root not in out:
            out.append(root)
    return out


def reviewer_command(who, model=None, effort=None, folder=None, profile=None, fast=False, home=None, installation=None):
    """The command a worker starts its reviewer with (the brief's Reviewer line): read-only, and for
    Codex on its own app server (--no-daemon, as task agents run: a shared one can keep a sign-in
    since replaced, and every turn then fails, #745). Codex would first stop on its own screens,
    nobody at the keys (#798, #753): "Trust this folder?" in a folder it hasn't seen (the task's
    folder and its repository's root are trusted for this run only, as a table: a dotted
    projects."<path>" key breaks on a dot in the path, as in ~/.local) and "Hooks need review"
    when a hook is new or changed (hooks off: a read-only reviewer needs none, and they would run
    outside its sandbox)."""
    bound=selected_registry({"agent":who,"profile":profile,"installation":installation})
    prefix=list(bound['prefix']) if bound else None
    extra=list(bound.get('args', [])) if bound else []
    if who == "codex":
        a = (prefix or codex_launch(home)) + extra + ["--no-daemon", "--sandbox", "read-only", "--ask-for-approval", "never", "--disable", "hooks"]
        roots = trust_roots(folder)
        if roots:
            a += ["-c", "projects={" + ",".join(f'{json.dumps(r)}={{trust_level="trusted"}}' for r in roots) + "}"]
        a += ["-m", model] if model else []
        a += ["-c", f'model_reasoning_effort="{effort}"'] if effort else []
        a += ["-c", 'service_tier="%s"' % ("fast" if fast else "default")]
    elif who == "claude":
        a = (prefix or (["env","CLAUDE_CONFIG_DIR="+home,"claude"] if home else ["claude"])) + extra + ["--permission-mode", "plan"]
        a += ["--model", model] if model else []
        a += ["--effort", effort] if effort else []
        a += ["--settings", json.dumps({"fastMode": bool(fast)})]
    else:
        return None
    return shlex.join(a)


def task_settings(s, t, space=None, argv=None, live=False):
    """The settings that shape this task's work, each {label, text, value, by}. live: for a brief, so its Reviewer
    line is checked against what Codex says now (sign-in and models), not only the last periodic check."""
    space = space or t.get("space")
    cfg = settings_for(s, space)
    planning_policy = (t.get("planning") or {}).get("policy") or {}
    planner = t.get("kind") == "plan"
    if planner:
        k = {**cfg["tasks"], **cfg["planning"], **planning_policy,
             "review_rounds": planning_policy.get("rounds", cfg["planning"]["review_rounds"])}
        section, sets = "planning", {}
    else:
        k, sets, section = cfg["tasks"], t.get("set") or {}, "tasks"
    lines = []

    def add(label, text, value, by):
        lines.append({"label": label, "text": text, "value": value, "by": by})

    rounds_cfg = int(k.get("review_rounds") or 0)
    # The Review its brief gave (keep_review): a setting changed while it runs is for tasks added
    # later, as the change's notice says (#750); the Assistant's own --set for it still wins.
    kept = t.get("brief_review") if "review" not in sets and "review_rounds" not in sets else None
    if "review" in sets:
        on, rev_by = sets["review"] == "on", "task"
    elif "review_rounds" in sets:
        on, rev_by = sets["review_rounds"] > 0, "task"
    elif kept:
        on, rev_by = bool(kept.get("on")), kept.get("by")
    else:
        on, rev_by = rounds_cfg > 0, by_layer(s, space, section, "review_rounds", rounds_cfg > 0, False)
    here = t.get("mode") != "worktree"
    add("Review", "off" if not on else "on", on, rev_by)
    # What it runs on: the given argv, else its last agent's, else what it would start with.
    argv = argv or (t["agents"][-1].get("argv") if t.get("agents") else None) or worker_argv(s, t, space)
    agent = agent_key(argv)
    if on:
        rv = dict(cfg.get("reviewer") or {})
        if t.get("reviewer") and t["reviewer"] != rv.get("agent"):
            rv = {"agent": t["reviewer"]}
        rv_by = "task" if any(t.get(f) for f in ("reviewer", "reviewer_model", "reviewer_effort")) else \
            by_layer(s, space, "reviewer", None, bool(cfg.get("reviewer")), False)
        for f in ("model", "effort"):
            if t.get(f"reviewer_{f}"):
                rv[f] = t[f"reviewer_{f}"]
        profile_launch(rv)
        other = {"claude": "codex", "codex": "claude"}.get(agent)
        want = rv.get("agent") or (other if other and shutil.which(other) else agent)
        who, said = want, ""
        if not (rv.get("profile") or rv.get("installation")) and want != agent and cli_here(want) == "signed-out":
            # Signed out here, it would sit at its sign-in screen and never review (#745): the task's own CLI does.
            who, rv = agent, {}
        elif not (rv.get("profile") or rv.get("installation")) and want == "codex" and want != agent and live:
            # #947: the periodic check can't read every answer (an unreadable auth file says an error, not "Not logged
            # in"), so a brief asks Codex now; anything but signed in would leave the reviewer on its sign-in screen
            ok, said = codex_login_now()
            if ok is False:
                who, rv = agent, {}
        # #948: a model Codex here doesn't offer this account stops it at once: its own default instead, said
        lacks = (codex_lacks(rv.get("model"), rv["profile"]) if rv.get("profile") else codex_lacks(rv.get("model"))) if who == "codex" and not rv.get("installation") else None
        dropped = rv.get("model")
        if lacks:
            rv = {k: v for k, v in rv.items() if k != "model"}
        text = who + (f", model {rv['model']}" if rv.get("model") else "") + (f", effort {rv['effort']}" if rv.get("effort") else "")
        if lacks:
            text += (f" (Codex's own default model: Codex here doesn't offer {dropped} "
                     "for the account it is signed in with)")
        if who != want:
            text += (f" (your own CLI: {CLI_NAMES.get(want, want)} isn't signed in here"
                     + (f", `{LOGIN.get(want, want + ' login')} status` says \"{said}\"" if said and not re.match(r"not logged in", said, re.I) else "")
                     + f"; the person runs `{LOGIN.get(want, want + ' login')}` on this machine, then asks for the review again)")
        elif not rv.get("agent"):
            text += " (the other CLI)" if who != agent else " (your own CLI: no other is installed)"
        folder = t.get("worktree") or getattr(s, "loc", {}).get("folder")
        # An automatic fallback to the worker's CLI also means the worker's account. An
        # explicit plain Codex Reviewer still means the default account.
        home = (codex_home(argv) if who=="codex" else claude_home(argv)) if who==agent and not rv.get("agent") else None
        binding=registry_binding(argv) if home else None
        if binding:
            rv.update(profile=binding[2]["profile"],installation=binding[2]["installation"])
        cmd = reviewer_command(who, rv.get("model"), rv.get("effort"), folder, rv.get("profile"), rv.get("fast", False), home, rv.get("installation"))
        if cmd:
            text += f"; start it as `{cmd}`"
        add("Reviewer", text, {"agent": who, "model": rv.get("model"), "effort": rv.get("effort"), "command": cmd, **({"profile": rv["profile"]} if rv.get("profile") else {}), **({"installation":rv["installation"]} if rv.get("installation") else {})}, rv_by)
        must = sets.get("must_fix") or (k.get("must_fix") if k.get("must_fix") in LEVELS else "major")
        add("Must fix", MUST_WORDS[must], must, "task" if "must_fix" in sets else by_layer(s, space, section, "must_fix", must, "major"))
        rounds = sets.get("review_rounds") or (kept or {}).get("rounds") or (rounds_cfg if rounds_cfg > 0 else 3)
        more = int(t.get("review_rounds_added") or 0)
        add("Review rounds", f"at most {rounds + more}" + (f" ({more} added by the assistant)" if more else ""), rounds + more,
            "task" if "review_rounds" in sets else (kept or {}).get("rounds_by") if kept else
            by_layer(s, space, section, "review_rounds", rounds, 3))
    policy = sets.get("merge") or (k.get("merge") if k.get("merge") in MERGE_WORDS else "ask")
    m_by = "task" if "merge" in sets else by_layer(s, space, "tasks", "merge", policy, "ask")
    if planner:
        approval = k.get("approve", "ask")
        add("Approve plan", "Right away" if approval == "auto" else "On accept", approval,
            by_layer(s, space, "planning", "approve", approval, "ask"))
    elif here:
        add("Merge", "nothing to merge: you work in the folder itself, and the person accepts it", policy, m_by)
    else:
        add("Merge", MERGE_WORDS[policy], policy, m_by)
        if t.get("base_set"):
            add("Base", f"{t['base']}: your branch starts from it and merges into it", t["base"],
                "folder" if t.get("base_by") == "space" else "task")
    proof = sets["proof"] == "on" if "proof" in sets else k.get("proof") is not False
    add("Proof", PROOF_WORDS["on" if proof else "off"], proof,
        "task" if "proof" in sets else by_layer(s, space, section, "proof", proof, True))
    if not planner and t.get("kind") != "spec":
        rounds = planning_policy.get("rounds", 0)
        add("Worker plan review", f"{rounds} rounds" if rounds else "Off", rounds, None)
    model, effort = argv_model(argv)
    text = agent + (f", model {model}" if model else "") + (f", effort {effort}" if effort else "")
    role = "planner" if planner else "worker"
    a_by = "task" if not planner and any(t.get(f) for f in ("agent", "model", "effort")) else \
        by_layer(s, space, role, None, bool(cfg.get(role)), False)
    add("Agent", text, {"agent": agent, "model": model, "effort": effort}, a_by)
    # Suggested next message (SHEP-186): the reply ends with the words the person would likely send next (templates/worker.md)
    sug = (cfg.get("agents") or {}).get("suggestions") is not False
    add("Suggested next message", "on (your reply ends with the message you'd likely send next, shown greyed out in the box)" if sug
        else "off (no suggested next message)", sug, by_layer(s, space, "agents", "suggestions", sug, True))
    return lines


def settings_block(s, t, space=None, argv=None, live=False, keep_reviewer=False):
    lines = task_settings(s, t, space, argv, live)
    if keep_reviewer:
        # Freeze exactly what the worker was told, including the live sign-in/model
        # fallback and the named account prefix. A later settings read is not its brief.
        t["brief_reviewer"] = next((x["value"] for x in lines if x["label"] == "Reviewer"), None)
    rows = [f"- {x['label']}: {x['text']}" + (f" ({SET_BY[x['by']]})" if x["by"] else "") for x in lines]
    # Codex's sandbox can't start here (SHEP-227, #998): the worker hears it in its brief and tells the person.
    word = sandbox_word(lines, argv or (t["agents"][-1].get("argv") if t.get("agents") else None) or worker_argv(s, t, space))
    if word:
        rows.append(f"- Sandbox: {word}")
    return "\n".join([SETTINGS_HEAD, *rows])


def sandbox_word(lines, argv):
    """The Settings block's Sandbox line when this task's worker or reviewer runs Codex in its
    sandbox and that sandbox can't start on this machine (sandbox.check), else None."""
    from . import sandbox
    rv = next((x["value"] for x in lines if x["label"] == "Reviewer"), None) or {}
    if not (sandbox.sandboxed(argv) or rv.get("agent") == "codex"):
        return None
    broken = sandbox.check()
    return sandbox.notice(broken, short=True) if broken else None


def keep_review(s, t, space=None):
    """A fresh brief gives today's Review: kept on the task (brief_review), so its Settings block,
    ready and reviewed keep agreeing with that brief while it runs (#750)."""
    t.pop("brief_review", None)
    rows = {x["label"]: x for x in task_settings(s, t, space)}
    rev, rounds = rows["Review"], rows.get("Review rounds")
    t["brief_review"] = {"on": bool(rev["value"]), "by": rev["by"]}
    if rounds:
        t["brief_review"].update(rounds=rounds["value"] - int(t.get("review_rounds_added") or 0), rounds_by=rounds["by"])


def review_limits(s, t):
    """(review on, rounds allowed now): the Settings block's Review and Review rounds lines, with
    the rounds the assistant added (review-more)."""
    on, rounds = False, 0
    for x in task_settings(s, t):
        if x["label"] == "Review":
            on = x["value"]
        elif x["label"] == "Review rounds":
            rounds = x["value"]
    return on, rounds


def space_base(s, space=None):
    """The branch a space's new tasks branch from and merge into (Shepherdr settings > Tasks >
    Base branch, per space); "" when unset: the folder's current branch."""
    return str(settings_for(s, space)["tasks"].get("base") or "").strip()


# Shepherdr settings > Tasks > Branch names (tasks.branch, #570): a folder's new task branches.
# {n}: the task's number, {key}: its id (SHEP-4), {slug}: its title's words. Unset: this.
BRANCH_PATTERN = "task/{n}-{slug}"


def branch_pattern_problem(pattern):
    """Why a Branch names pattern can't be used, or None (core/settings.js branchPattern says the same)."""
    p = str(pattern or "").strip()
    if not p:
        return None
    if "{n}" not in p and "{key}" not in p:
        return "Put {n} or {key} in it, so each task's branch is its own."
    if re.search(r"\{(?!(?:n|key|slug)\})[^}]*\}", p):
        return "Only {n}, {key} and {slug} can be filled in."
    sample = p.replace("{n}", "4").replace("{key}", "ABC-4").replace("{slug}", "fix-login")
    if (sample.startswith("-") or sample.startswith("/") or sample.endswith("/") or sample.endswith(".") or sample.endswith(".lock")
            or re.search(r"[\s~^:?*\[\\]|\.\.|@\{|//|/\.", sample)):
        return "That isn't a name git allows for a branch."
    return None


def merge_policy(s, t):
    """How a ready task merges: its own --set merge, else Settings' (auto, checks or ask)."""
    p = (t.get("set") or {}).get("merge") or settings_for(s, t.get("space"))["tasks"].get("merge")
    return p if p in MERGE_WORDS else "ask"

def agent_argv(key, argv_json=None):
    if argv_json:
        argv = json.loads(argv_json)
        if not isinstance(argv, list) or not argv:
            raise Fail("--argv must be a JSON list")
        argv = [str(x) for x in argv]
    else:
        argv = list(AGENTS.get(key, [key]))
    # Codex runs its commands outside hc without --no-daemon.
    if agent_key(argv) == "codex" and "--no-daemon" not in argv:
        argv.append("--no-daemon")
    return argv


def agent_index(argv):
    i = 0
    if argv and os.path.basename(argv[0]) == "env":
        i = 1
        while i < len(argv):
            if argv[i] in ("-u", "--unset"):
                i += 2
            elif "=" in argv[i] or argv[i] == "--":
                i += 1
            else:
                break
    return min(i, len(argv) - 1)


def agent_key(argv):
    binding=registry_binding(argv)
    if binding:return binding[2]["agent"]
    return os.path.basename(argv[agent_index(argv)])


def bare(i):
    """Ids as labels use them: "vm/sp12" -> "sp12"."""
    return i.split("/")[-1] if i else i


def machine_limits(machine=None):
    """A machine's start limits (Settings > Machines; HERD-40): Everywhere's ("everywhere" ->
    "machine"), then that machine's own ("machines" -> its key -> "machine"; "local" is this
    computer, and a file Herdr pushed to another machine names it in "here"). Each is a number,
    or null for off; one not set is Shepherdr's default (machine.HOLD)."""
    from .machine import hold_limits
    try:
        with open(SETTINGS) as f:
            d = json.load(f)
    except (OSError, ValueError):
        d = {}
    key = machine or d.get("here") or "local"
    out = dict((d.get("everywhere") or {}).get("machine") or {})
    out.update(((d.get("machines") or {}).get(key) or {}).get("machine") or {})
    return hold_limits(out)


def machine_option(name, default=None, machine=None):
    """One of a machine's own settings (Settings > Machines; HERD-61: low_priority, worker_memory):
    Everywhere's "machine" layer, then the machine's own; set in neither: default."""
    try:
        with open(SETTINGS) as f:
            d = json.load(f)
    except (OSError, ValueError):
        d = {}
    if not isinstance(d, dict):
        return default
    key = machine or d.get("here") or "local"
    out = default
    for layer in ((d.get("everywhere") or {}).get("machine") or {}, ((d.get("machines") or {}).get(key) or {}).get("machine") or {}):
        if name in layer:
            out = layer[name]
    return out


def machine_name():
    """This machine's name as Herdr's window knows it (a pushed settings file's "here"), else None."""
    try:
        with open(SETTINGS) as f:
            return json.load(f).get("here") or None
    except (OSError, ValueError, AttributeError):
        return None
