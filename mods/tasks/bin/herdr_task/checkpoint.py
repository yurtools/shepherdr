"""Worker-reported milestone evidence, independent of task lifecycle and acceptance."""

import os

from . import planning
from .base import Fail, now
from .output import say
from .store import open_store

FIELDS = ("baseline", "target", "dependencies", "milestone", "check", "result", "limits", "next")
ADVICE = ("Reassess the actual environment and assumptions; if still blocked, hand off a concrete "
          "blocker, evidence and next action.")


def describe(row):
    lines = ["Checkpoint (historical evidence; verify its target and inputs before reuse):"]
    lines.extend(f"{name}: {row.get(name, '')}" for name in FIELDS)
    if row.get("no_progress"):
        lines.append("Advisory: " + ADVICE)
    return "\n".join(lines)


def latest(task):
    rows = task.get("checkpoints") or []
    return describe(rows[-1]) if rows else ""


def cmd_checkpoint(args):
    if args.show:
        with open_store(args, write=False) as s:
            task = s.find(args.id)
            rows = task.get("checkpoints") or []
            say(args, {"ref": s.ref(task), "checkpoints": rows},
                "\n\n".join(describe(row) for row in rows) or "No checkpoints recorded.")
        return
    values = {name: (getattr(args, name, None) or "").strip() for name in FIELDS}
    if any(not value for value in values.values()):
        raise Fail("Supply baseline, target, dependencies, milestone, check, result, limits and next; use 'none' or 'unknown' when applicable.")
    if any(len(value) > 2000 for value in values.values()):
        raise Fail("Keep each checkpoint field within 2000 characters.")
    with open_store(args) as s:
        task = s.find(args.id)
        if task.get("state") not in ("running", "ready"):
            raise Fail("Only a task being worked on can record a checkpoint.")
        if planning.author(s, task) != "worker":
            raise Fail("Only the current task Worker can record a checkpoint.")
        row = {**values, "at": now(), "worker": os.environ["HC_TERMINAL_ID"], "no_progress": bool(args.no_progress)}
        task.setdefault("checkpoints", []).append(row)
        s.dirty = True
        s.save(durable=True)
        say(args, {"ref": s.ref(task), "checkpoint": row, "advisory": ADVICE if args.no_progress else None},
            "Checkpoint recorded." + (" " + ADVICE if args.no_progress else ""))
