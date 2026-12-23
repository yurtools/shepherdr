"""Owner-local specification and plan revisions on the task lifecycle."""

import hashlib
import os
from pathlib import Path
import re
import tempfile

from . import admission, base, feature_tasks as FT
from .base import Fail, STORE, now
from .settings import settings_for


DOCUMENT_KINDS = ("spec", "plan")
MAX_BODY = 64 * 1024


def kind(task):
    return task.get("kind") if task.get("kind") in DOCUMENT_KINDS else "work"


def policy_for(s, task):
    cfg = settings_for(s, task.get("space"))
    planning = cfg.get("planning") or {}
    subject = kind(task)
    if subject == "spec":
        return {"approve": "ready" if planning.get("spec_approval", "ready") == "ready" else "ask", "rounds": 0}
    if subject == "plan":
        return {"approve": "auto" if planning.get("approve") == "auto" else "ask",
                "rounds": round_limit(planning.get("review_rounds")),
                "must_fix": planning.get("must_fix", "major"), "proof": planning.get("proof", True)}
    return {"rounds": round_limit(cfg["tasks"].get("plan_review_rounds"))}


def round_limit(value):
    return value if type(value) is int and 0 <= value <= 10 else 0


def same_scope(left, right):
    return all(left.get(name) == right.get(name) for name in ("space", "feature", FT.BINDING))


def scoped_task(s, task, ref, expected=None):
    source = s.find(ref)
    if not same_scope(task, source) or (expected and kind(source) != expected):
        raise Fail("The referenced task does not belong to this Feature or space.")
    return source


def approved_link(s, task, ref, expected):
    source = scoped_task(s, task, ref, expected)
    state = source.get("planning") or {}
    approved = state.get("approval")
    if not approved or source.get("state") != "done" or state.get("superseded_by"):
        raise Fail(f"{s.ref(source)} does not have a current approved {expected}.")
    return {"id": source["id"], "created": source["created"], "ref": s.ref(source),
            "revision": approved["revision"], "digest": approved["digest"]}


def create_record(s, task, args):
    subject = kind(task)
    spec, plan = getattr(args, "spec", None), getattr(args, "plan", None)
    previous, affected = getattr(args, "revises", None), getattr(args, "affects", None)
    request = getattr(args, "request", None)
    if (spec and subject != "plan") or (plan and subject != "work") or (previous and subject == "work"):
        raise Fail("Use --spec on a plan, --plan on implementation work, and --revises on a spec or plan.")
    if affected and (not previous or subject != "plan"):
        raise Fail("Use --affects on a plan that revises an approved plan.")
    if request and (subject == "work" or not re.fullmatch(r"[\w-]{1,120}", request)):
        raise Fail("Use a valid --request identity on a spec or plan.")
    assigned_by_assistant = False
    if os.environ.get("HC_TERMINAL_ID"):
        addr, meta = caller()
        assigned_by_assistant = assistant_for(task, addr, meta)
        if not assigned_by_assistant and (subject != "work" or plan):
            raise Fail("Only the owning Assistant can create a planning document or assign an approved plan.")
    if subject == "plan" and task.get("feature") and not spec and (settings_for(s, task.get("space")).get("planning") or {}).get("enable_spec"):
        raise Fail("Link the approved spec before creating this Feature plan.")
    policy = policy_for(s, task)
    if subject == "work" and not plan and not policy["rounds"] and not assigned_by_assistant:
        return
    record = {"policy": policy, "revisions": [], "reviews": []}
    if request:
        record["request"] = request
    if spec:
        record["spec"] = approved_link(s, task, spec, "spec")
    if plan:
        record["parent_plan"] = approved_link(s, task, plan, "plan")
        check_source(s, scoped_task(s, task, plan, "plan"))
    if previous:
        record["revises"] = approved_link(s, task, previous, subject)
        for existing in s.data["tasks"]:
            if existing is not task and existing.get("state") != "done" and same_scope(existing, task) and (
                existing.get("planning") or {}
            ).get("revises") == record["revises"]:
                raise Fail(f"{s.ref(existing)} already revises this approved result. Reuse that task.")
    if affected:
        for ref in affected.split(","):
            worker = scoped_task(s, task, ref.strip(), "work")
            if (worker.get("planning") or {}).get("parent_plan") != record["revises"]:
                raise Fail(f"{s.ref(worker)} is not linked to the plan being revised.")
            if worker["planning"].get("hold"):
                raise Fail(f"{s.ref(worker)} is already held for another planning decision.")
            if worker.get("state") != "done":
                worker["planning"]["hold"] = {"id": task["id"], "ref": s.ref(task)}
    task["planning"] = record


def doc_path(digest):
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise Fail("Invalid planning document identity.")
    return Path(STORE) / ".planning" / f"{digest}.md"


def save_body(digest, body):
    path = doc_path(digest)
    path.parent.mkdir(mode=0o700, exist_ok=True)
    if path.exists():
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="wb", delete=False) as stream:
        pending = stream.name
        try:
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(pending, path)
        finally:
            Path(pending).unlink(missing_ok=True)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def read_body(digest):
    try:
        with doc_path(digest).open("rb") as stream:
            body = stream.read(MAX_BODY + 1)
        if len(body) <= MAX_BODY and hashlib.sha256(body).hexdigest() == digest:
            return body.decode("utf-8")
    except (OSError, UnicodeError):
        pass
    raise Fail("The exact planning document is unavailable. Refresh its evidence.")


def latest(record):
    return (record.get("revisions") or [{}])[-1]


def revision_of(record, revision):
    found = next((value for value in record["revisions"] if value["revision"] == revision), None)
    if not found:
        raise Fail("No such planning revision in this task.")
    return found


def summary(s, task, *, body=False, revision=None):
    record = task.get("planning")
    if not record:
        return None
    current = latest(record)
    chosen = revision_of(record, revision) if revision is not None else current
    number = chosen.get("revision")
    approval = record.get("approval")
    review = next((r for r in reversed(record["reviews"]) if r["revision"] == number), None)
    phase = "approved" if approval and approval["revision"] == number else (
        "abandoned" if record.get("abandoned") else "superseded" if record.get("spec_superseded_by") else "closed" if task.get("closure") else
        "submitted" if number is not None and record.get("submitted") == number else "draft")
    out = {"kind": kind(task), "phase": phase, "revision": number, "digest": chosen.get("digest"),
           "at": chosen.get("at"), "author": chosen.get("author"), "approval": approval,
           "review": review, "policy": record["policy"]}
    for field in ("spec", "parent_plan", "revises", "hold", "superseded_by", "spec_superseded_by", "abandoned"):
        if field in record:
            out[field] = record[field]
    if task.get("closure"):
        out["closure"] = task["closure"]
    if body and number is not None:
        out["body"] = read_body(chosen["digest"])
    return out


def links_problem(s, task):
    record = task.get("planning") or {}
    for field, subject in (("spec", "spec"), ("parent_plan", "plan"), ("revises", kind(task))):
        link = record.get(field)
        if not link or field == "revises" and task.get("state") == "done":
            continue
        try:
            source = scoped_task(s, task, link["id"], subject)
            receipt = (source.get("planning") or {}).get("approval") or {}
        except Fail:
            return f"The approved {field.replace('_', ' ')} for this task is unavailable."
        if source.get("created") != link["created"] or source.get("state") != "done" or any(
            receipt.get(name) != link[name] for name in ("revision", "digest")
        ):
            return f"The approved {field.replace('_', ' ')} for this task has changed. Update its brief."
        # Replanning keeps independent work on its original plan. A hold is
        # explicit per affected Worker, while a new spec supersedes prior specs.
        if field in ("spec", "revises") and (source.get("planning") or {}).get("superseded_by"):
            return f"The approved {field.replace('_', ' ')} was superseded. Use its current revision."
        if field == "spec" and any(
            kind(other) == "spec" and same_scope(task, other) and other.get("state") != "done"
            and (other.get("planning") or {}).get("revises") == link
            and (other.get("planning") or {}).get("submitted")
            for other in s.data["tasks"]
        ):
            return "A replacement spec is waiting for approval. Use the approved revision when it is ready."
        if field == "parent_plan" and links_problem(s, source):
            return "The implementation plan refers to an outdated spec. Update its brief."
    return None


def check_source(s, task):
    problem = links_problem(s, task)
    if problem:
        raise Fail(problem)


def check_start(s, task):
    if task.get("closure"):
        raise Fail("This task was closed by the user.")
    if kind(task) == "spec":
        raise Fail("The Feature Assistant writes the spec; a spec does not launch a worker.")
    if kind(task) == "plan":
        record = task.get("planning") or {}
        if record.get("approval") or record.get("abandoned") or record.get("spec_superseded_by"):
            raise Fail("This planning task is closed. Create a revision task to continue.")
    check_implementation(s, task)


def implementation_problem(s, task):
    if task.get("closure"):
        return "This task was closed by the user."
    hold = (task.get("planning") or {}).get("hold")
    if hold:
        return f"This task is held for revised plan {hold['ref']}. Refresh its assignment."
    return links_problem(s, task)


def check_implementation(s, task):
    problem = implementation_problem(s, task)
    if problem:
        raise Fail(problem)


def check_worker_ready(s, task):
    record = task.get("planning")
    if not record:
        return
    check_implementation(s, task)
    current = latest(record)
    if not current or current["revision"] < record.get("brief_revision", 1):
        raise Fail("Publish this Worker's execution plan before reporting Ready.")
    if record["policy"]["rounds"] and not any(
        item["revision"] == current["revision"] and item["decision"] == "proceed"
        for item in record["reviews"]
    ):
        raise Fail("This Worker plan revision needs its owning Assistant's Proceed decision.")


def caller():
    addr = os.environ.get("HC_TERMINAL_ID")
    if not addr or "/" in addr:
        raise Fail("Use the verified owner-local Assistant or task agent for this planning action.")
    meta = base.hc_json("get", addr) or {}
    if meta.get("address", addr) != addr or meta.get("state") != "live":
        raise Fail("Cannot verify the calling terminal for this planning action.")
    return addr, meta


def assistant_for(task, addr, meta):
    from .launch import owns_tasks
    if task.get("feature"):
        return FT.caller(task.get("space")) == (task["feature"], task.get(FT.BINDING))
    return owns_tasks(meta, task.get("space"))


def author(s, task):
    addr, meta = caller()
    labels = meta.get("labels") or {}
    subject = kind(task)
    if subject in DOCUMENT_KINDS and assistant_for(task, addr, meta):
        if subject == "spec" or not task.get("agents"):
            return "assistant"
        raise Fail("This plan has a Planner; let it publish the revision or hand off the assignment.")
    agent = (task.get("agents") or [{}])[-1]
    if (subject in ("plan", "work") and agent.get("address") == addr and not agent.get("ended")
            and labels.get("herdr.task") == s.key(task) and labels.get("herdr.task.space") == task.get("space")
            and labels.get("herdr.role") in (("planner", "worker") if subject == "plan" else ("worker",))
            and FT.task_worker(meta, task, s.key(task))):
        return "planner" if subject == "plan" else "worker"
    raise Fail("This planning action belongs to the recorded task author.")


def require_assistant(task):
    addr, meta = caller()
    if not assistant_for(task, addr, meta):
        raise Fail("Only the owning Assistant can make this planning decision.")


def publish(s, task, raw):
    who = author(s, task)
    if task.get("state") == "done":
        raise Fail("This result is approved. Start a revision task to change it.")
    check_implementation(s, task)
    record = task.setdefault("planning", {"policy": policy_for(s, task), "revisions": [], "reviews": []})
    digest = hashlib.sha256(raw).hexdigest()
    current = latest(record)
    if current.get("digest") == digest and current["revision"] >= record.get("brief_revision", 1):
        return
    save_body(digest, raw)
    record["revisions"].append({"revision": len(record["revisions"]) + 1, "digest": digest,
                                "author": who, "at": now()})
    record.pop("submitted", None)
    if task.get("state") == "ready" and kind(task) in DOCUMENT_KINDS:
        task["state"] = "running"
        for field in ("ready_at", "ready_turns", "deferred_ready_at", "deferred_at", "deferred_evidence"):
            task.pop(field, None)
    s.dirty = True


def reviews_for(record):
    return [row for row in record["reviews"] if row["decision"] in ("proceed", "revise")]


def review_limits(task):
    rounds = ((task.get("planning") or {}).get("policy") or {}).get("rounds", 0)
    return rounds > 0, rounds


def review_subject(task, revision=None):
    record = task.get("planning") or {}
    submitted = record.get("submitted")
    if not submitted or revision not in (None, submitted) or not review_limits(task)[0]:
        raise Fail("Submit the exact current revision with review enabled first.")
    row = revision_of(record, submitted)
    return {"revision": submitted, "digest": row["digest"], "body": read_body(row["digest"])}


def record_review(s, task, revision, decision, reason, *, source, digest=None):
    row = review_subject(task, revision)
    if task.get("state") == "done" or kind(task) == "spec":
        raise Fail("This planning result does not await review.")
    if (kind(task) == "plan" and (source != "reviewer" or digest != row["digest"])
            or kind(task) == "work" and source != "assistant"):
        raise Fail("This planning decision requires its configured review owner and exact revision.")
    record = task["planning"]
    previous = next((x for x in reversed(record["reviews"]) if x["revision"] == revision), None)
    if previous and previous["decision"] == decision and previous["reason"] == reason:
        return
    if previous and previous["decision"] in ("proceed", "revise"):
        raise Fail("That revision already has a review decision. Publish another revision to review it.")
    if len(reviews_for(record)) >= record["policy"]["rounds"]:
        raise Fail("This plan has used all its review rounds.")
    record["reviews"].append({"revision": revision, "digest": row["digest"], "decision": decision,
                              "reason": reason, "source": source, "at": now()})
    s.dirty = True


def approval_problem(s, task):
    problem = links_problem(s, task)
    if problem:
        return problem
    record = task["planning"]
    chosen = latest(record)
    if not chosen or record.get("submitted") != chosen["revision"]:
        return "This planning revision changed. Submit and review its current evidence."
    try:
        read_body(chosen["digest"])
    except Fail as error:
        return str(error)
    from .review_attempts import pending
    if pending(task):
        return "The exact plan review attempt has not settled. Finish that review first."
    if review_limits(task)[0] and not any(r["revision"] == chosen["revision"] and r["decision"] == "proceed"
                                          for r in record["reviews"]):
        if len(reviews_for(record)) >= record["policy"]["rounds"]:
            return "This plan has used all its review rounds."
        return "This plan revision is waiting for its configured Reviewer."
    return None


def superseded_plans(tasks):
    specs = {t["id"]: t for t in tasks if kind(t) == "spec" and t.get("state") == "done"
             and (t.get("planning") or {}).get("superseded_by")}
    if not specs:
        return
    for task in tasks:
        if kind(task) != "plan" or task.get("state") == "done":
            continue
        record = task.get("planning") or {}
        link = record.get("spec") or {}
        source = specs.get(link.get("id"))
        if not source or record.get("approval") or not same_scope(task, source):
            continue
        approval = source["planning"].get("approval")
        if approval and link.get("created") == source.get("created") and all(
            approval.get(field) == link.get(field) for field in ("revision", "digest")
        ):
            yield task, source["planning"]["superseded_by"]


def retire_superseded_plans(s):
    for task, replacement in superseded_plans(s.data["tasks"]):
        if admission.pinned_task(s.key(task), task):
            continue
        at = now()
        task["planning"]["spec_superseded_by"] = replacement.copy()
        close_draft(s, task, at)
        task["archived"] = at


def approve(s, task, source, token):
    error = approval_problem(s, task)
    if error:
        raise Fail(error)
    record = task["planning"]
    if kind(task) == "plan" and record["policy"].get("proof"):
        from .proof import require_proof
        saved = task.get("proof") or {}
        if require_proof(s, task, saved.get("id")) != saved:
            raise Fail("The proof changed. Publish current proof and submit the revision again.")
    item = latest(record)
    at = now()
    record["approval"] = {"source": source, "revision": item["revision"], "digest": item["digest"], "at": at}
    task.update(state="done", done_at=at, accepted_at=at)
    task["accept_receipt"] = {"token": token, "accepted": "done", "at": at, "ready_at": task["ready_at"]}
    if record.get("revises"):
        previous = s.find(record["revises"]["id"])
        previous["planning"]["superseded_by"] = {"id": task["id"], "ref": s.ref(task), "revision": item["revision"]}
        if kind(task) == "spec":
            retire_superseded_plans(s)
    s.dirty = True
    s.save(durable=True)


def accept(s, task, expected):
    from .decisions import validate
    if os.environ.get("HC_TERMINAL_ID"):
        raise Fail("Accept planning evidence from the person's Tasks review.")
    if not expected:
        raise Fail("Open the exact submitted planning revision before accepting it.")
    receipt = task.get("accept_receipt") or {}
    if task.get("state") == "done" and receipt.get("token") == expected:
        return True
    if task.get("state") != "ready":
        raise Fail("This planning revision is no longer Ready.")
    validate(s, task, expected)
    approve(s, task, "user", expected)
    return False


def decision_subject(s, task):
    record = task["planning"]
    current = latest(record)
    out = {"kind": kind(task), "task": s.key(task), "revision": current.get("revision"), "digest": current.get("digest"),
           "submitted": record.get("submitted"), "spec": record.get("spec"), "policy": record["policy"]}
    if (task.get("proof") or {}).get("identity"):
        out["proof"] = task["proof"]
    return out


def read_new(path):
    try:
        if path == "-":
            import sys
            raw = sys.stdin.buffer.read(MAX_BODY + 1)
        else:
            with open(path, "rb") as stream:
                raw = stream.read(MAX_BODY + 1)
        if len(raw) <= MAX_BODY and raw.decode("utf-8").strip():
            return raw
    except (OSError, UnicodeError) as error:
        raise Fail(f"Cannot read the UTF-8 planning document: {error}.") from error
    raise Fail(f"Give a non-empty planning document within {MAX_BODY} bytes.")


def submit(s, task, revision, proof=None):
    from .decisions import decision
    from .proof import find_proof, require_proof
    author(s, task)
    check_implementation(s, task)
    record = task.get("planning") or {}
    if latest(record).get("revision") != revision:
        raise Fail("Only the latest published planning revision can be submitted.")
    if task.get("state") == "done":
        if (record.get("approval") or {}).get("revision") == revision:
            return "This planning revision is already approved."
        raise Fail("This task is already complete.")
    record["submitted"] = revision
    s.dirty = True
    if kind(task) == "work":
        return "Worker plan submitted to its Assistant." if record["policy"]["rounds"] else "Worker plan published."
    problem = approval_problem(s, task)
    if problem:
        return problem
    found = (require_proof(s, task, proof) if record["policy"].get("proof") else
             find_proof(s, task, proof) if proof else None)
    if task.get("state") != "ready":
        task.update(state="ready", ready_at=now())
    if found:
        task["proof"] = found
    if record["policy"]["approve"] in ("auto", "ready"):
        approve(s, task, "setting", decision(s, task)["decision_token"])
        return "The configured policy approved this exact revision."
    return "The exact revision is Ready for the person's Accept."


def replaces_spec(s, task, current, original):
    # Every revision task links to an earlier one in this list.
    while current and original and current["id"] > original["id"]:
        previous = scoped_task(s, task, current["id"], "spec")["planning"].get("revises")
        if not previous or previous["id"] >= current["id"]:
            return False
        current = previous
    return bool(current and current == original)


def rebrief(s, task, plan, prompt):
    require_assistant(task)
    record = task.get("planning") or {}
    if kind(task) != "work" or not record.get("hold") or task.get("state") == "done":
        raise Fail("Only an outstanding implementation task held for replanning can be rebriefed here.")
    if not prompt.strip():
        raise Fail("Give the Worker's updated brief.")
    updated = approved_link(s, task, plan, "plan")
    replacement = scoped_task(s, task, plan, "plan")
    if updated["id"] != record["hold"]["id"]:
        holder = scoped_task(s, task, record["hold"]["id"], "plan")
        retired = holder["planning"]
        closed = holder.get("closure")
        target = (closed or {}).get("replacement")
        closed_for_rebrief = closed and (not target or all(updated.get(k) == target[k] for k in ("id", "created")))
        if not closed_for_rebrief and (not retired.get("spec_superseded_by") or not replaces_spec(
            s, task, replacement["planning"].get("spec"), retired.get("spec")
        )):
            raise Fail("Choose the approved revision this task was held for or a plan for its replacement spec.")
    check_source(s, replacement)
    record["parent_plan"] = updated
    record.pop("hold", None)
    record.pop("submitted", None)
    # A review from the former assignment cannot authorize its changed successor.
    record["reviews"] = []
    record["brief_revision"] = len(record["revisions"]) + 1
    task["prompt"] = prompt
    if task.get("state") == "ready":
        from .commands import back_to_work
        back_to_work(s, task, "this assignment changed with its plan")
    s.dirty = True


def close_draft(s, task, at):
    if task.get("planning"):
        task["planning"].pop("submitted", None)
    task.update(state="done", done_at=at)
    for field in ("ready_at", "ready_turns", "deferred_ready_at", "deferred_at", "deferred_evidence",
                  "attention", "queue", "queued_at", "scheduled_for"):
        task.pop(field, None)
    s.dirty = True


def abandon(s, task, reason):
    from .review_attempts import pending
    require_assistant(task)
    record = task.get("planning") or {}
    if kind(task) not in DOCUMENT_KINDS or not record.get("revises"):
        raise Fail("Only an outstanding replacement spec or plan can be abandoned.")
    if record.get("abandoned"):
        return False
    if record.get("spec_superseded_by"):
        raise Fail("This plan was closed when its spec was superseded.")
    if task.get("state") == "done" or record.get("approval"):
        raise Fail("This replacement has already been approved.")
    if pending(task):
        raise Fail("Finish the outstanding Reviewer attempt before abandoning this revision.")
    prior = record["revises"]
    if approved_link(s, task, prior["id"], kind(task)) != prior:
        raise Fail("The prior approved result changed. Its held work cannot resume under it.")
    check_source(s, scoped_task(s, task, prior["id"], kind(task)))
    at = now()
    record["abandoned"] = {"at": at, "reason": reason}
    close_draft(s, task, at)
    held = {"id": task["id"], "ref": s.ref(task)}
    for worker in s.data["tasks"]:
        worker_record = worker.get("planning") or {}
        if same_scope(task, worker) and worker_record.get("hold") == held and worker_record.get("parent_plan") == prior:
            worker_record.pop("hold")
    s.save(durable=True)
    return True


def reason_text(value):
    reason = value.strip()
    if not reason or len(reason) > 8000:
        raise Fail("Give a non-empty reason within 8000 characters.")
    return reason


def cmd_planning(args):
    from .output import say
    from .store import open_store
    action = args.planning_action
    raw = read_new(args.file) if action == "publish" else None
    with open_store(args, write=action not in ("show", "status")) as s:
        task = s.find(args.id)
        message = None
        if action == "publish":
            publish(s, task, raw)
            message = f"Published revision {latest(task['planning'])['revision']} of {s.ref(task)}."
        elif action == "submit":
            message = submit(s, task, args.revision, getattr(args, "proof", None))
        elif action == "review":
            require_assistant(task)
            record_review(s, task, args.revision, args.decision, reason_text(args.reason), source="assistant")
            message = f"Recorded {args.decision} on revision {args.revision} of {s.ref(task)}."
        elif action == "rebrief":
            rebrief(s, task, args.plan, args.prompt)
            message = f"Updated {s.ref(task)} for its approved revision."
        elif action == "abandon":
            changed = abandon(s, task, reason_text(args.reason))
            message = (f"Abandoned {s.ref(task)} and released only its matching holds."
                       if changed else f"{s.ref(task)} was already abandoned.")
        out = summary(s, task, body=action == "show", revision=getattr(args, "revision", None) if action == "show" else None)
        if out is None:
            raise Fail("There is no plan on this task yet.")
        out["ref"] = s.ref(task)
        if action == "show" and getattr(args, "task_key", None):
            out["task"] = {"key": s.key(task), "folder": s.loc["folder"], "title": task["title"], "state": task["state"],
                           "created": task.get("created"), "space": task.get("space"), "feature": task.get("feature"),
                           "featureOwner": task.get("featureOwner"), "proof": task.get("proof")}
            # A viewer can open any historical revision. Only the current
            # Ready plan gets permission evidence for the revision on screen.
            if (out["kind"] == "plan" and out["phase"] == "submitted" and task["state"] == "ready"
                    and not task.get("archived") and out["revision"] == latest(task["planning"])["revision"]):
                from .decisions import decision
                out["decision"] = decision(s, task)
        if action == "status":
            linked = []
            for child in s.data["tasks"]:
                parent = (child.get("planning") or {}).get("parent_plan") or {}
                if parent.get("id") == task["id"] and parent.get("created") == task["created"] and same_scope(task, child):
                    linked.append({"ref": s.ref(child), "title": child["title"], "state": child["state"],
                                   "progress": child.get("progress"), "hold": (child.get("planning") or {}).get("hold"),
                                   "summary": child.get("summary"), "proof": child.get("proof"), "updated":
                                   child.get("done_at") or (child.get("progress") or {}).get("at") or child.get("started")})
            out["tasks"] = linked
            message = "\n".join([f"{s.ref(task)} · {out['phase']} · revision {out['revision']}", *(
                f"{child['ref']} · {'held' if child['hold'] else child['state']} · {child['title']}"
                for child in linked)])
        if message:
            out["message"] = message
        say(args, out, message or out.get("body") or f"{s.ref(task)} · draft")
