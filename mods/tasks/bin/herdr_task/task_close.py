"""Owner-scoped manual closure, distinct from approving a result."""

import os

from . import admission, planning
from .base import Fail, now
from .output import say
from .store import open_store


OUTCOMES = {"cancelled": "Cancelled", "superseded": "Superseded",
            "completed-elsewhere": "Completed outside Shepherdr", "closed": "Closed"}


@admission.guard("task-close")
def cmd_close_task(args):
    if os.environ.get("HC_TERMINAL_ID"):
        raise Fail("Close this task from the Tasks panel.")
    if not args.task_key:
        raise Fail("Open the exact task in the Tasks panel.")
    message = (args.message or "").strip()
    if len(message) > 2000:
        raise Fail("Keep the optional message within 2,000 characters.")
    with open_store(args) as s:
        t = s.find(args.id)
        if t["created"] != args.created:
            raise Fail("The task changed. Refresh Tasks and reopen the dialog.")
        completed = t["state"] == "done"
        if completed != (args.outcome == "closed"):
            raise Fail("The task's state changed. Refresh Tasks and reopen the dialog.")
        if not completed and (t.get("merge_queued") or t.get("merge_requested") or t["state"] == "ready" and t.get("auto_merge")):
            raise Fail("A merge is already in progress. Wait for its result before closing this task.")
        if args.outcome == "completed-elsewhere" and planning.kind(t) in planning.DOCUMENT_KINDS:
            raise Fail("Use the plan or spec review to approve a planning document.")
        if admission.pinned_task(s.key(t), t):
            raise Fail("This task has a retained reboot handoff. Resolve it before closing the task.")
        prior = t.get("closure")
        closed = {**(prior or {}), "at": max(now(), (prior or {}).get("at", 0) + 1),
                  "outcome": prior["outcome"] if prior else args.outcome,
                  "message": message or (prior or {}).get("message", ""), "force": args.force}
        if args.replacement:
            replacement = planning.scoped_task(s, t, args.replacement)
            if args.outcome != "superseded" or replacement is t:
                raise Fail("Choose a different replacement task for a superseded task.")
            closed["replacement"] = {"id": replacement["id"], "ref": s.ref(replacement), "created": replacement["created"]}
        t["closure"] = closed
        if prior:
            t.setdefault("closure_history", []).append(prior)
        if not completed:
            planning.close_draft(s, t, closed["at"])
        s.dirty = True
        s.save(durable=True)
        say(args, {"ref": s.ref(t), "closure": closed}, f"{s.ref(t)} closed by the user.")
