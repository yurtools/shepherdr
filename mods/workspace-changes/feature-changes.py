"""Read Feature changes from recorded task ownership and local Git evidence."""

import re


def task_records(store, space, features, bindings, key=None):
    if not os.path.lexists(store):
        return []
    store = canonical(store)
    stamp = identity(store)
    names = sorted(n for n in os.listdir(store) if n.endswith(".json"))
    if len(names) > 256:
        raise ValueError("Task store exceeds the Changes inventory limit")
    rows = []
    for name in names:
        if key is not None and name != key[0] + ".json":
            continue
        path = os.path.join(store, name)
        if os.path.islink(path) or not os.path.isfile(path):
            raise ValueError("A task list is unavailable")
        with open(path, "rb") as stream:
            data = stream.read(16_000_001)
        if len(data) > 16_000_000:
            raise ValueError("A task list exceeds the Changes inventory limit")
        listing = json.loads(data)
        if not isinstance(listing, dict) or not ("folder" in listing or "tasks" in listing):
            continue
        root, tasks = listing.get("folder"), listing.get("tasks")
        if not isinstance(root, str) or not os.path.isabs(root) or not isinstance(tasks, list):
            raise ValueError("Invalid task list")
        prefix = listing.get("prefix") or os.path.basename(root).upper()
        seen = set()
        for task in tasks:
            if not isinstance(task, dict) or type(task.get("id")) != int or task["id"] in seen:
                raise ValueError("Invalid or duplicate task record")
            ident = task["id"]
            seen.add(ident)
            feature = task.get("feature")
            if task.get("space") != space or feature not in features:
                continue
            binding = task.get("featureOwner")
            expected = bindings.get(feature)
            if expected is not None:
                if (not isinstance(binding, dict)
                        or (binding.get("space"), binding.get("feature")) != (space, feature)
                        or not isinstance(binding.get("owner"), str) or not binding["owner"]
                        or any(not value or binding.get(field) != value for field, value in expected.items())):
                    continue
            elif binding is not None:
                continue
            if key is not None and ident != key[1]:
                continue
            if task.get("mode") == "worktree" and task.get("branch"):
                rows.append((root, name[:-5], f"{prefix}-{ident}", task))
    if identity(store) != stamp or names != sorted(n for n in os.listdir(store) if n.endswith(".json")):
        raise ValueError("Task store changed during the read")
    return rows


def exact_commit(root, text):
    if not isinstance(text, str) or not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", text):
        return None
    return optional_revision(root, ["rev-parse", "--verify", "--quiet", text + "^{commit}"])


def branch_commit(root, branch):
    return optional_revision(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", branch + "^{commit}"])


def task_worktree(root, task):
    path = task.get("worktree")
    if not isinstance(path, str) or not os.path.isabs(path) or not os.path.isdir(path):
        return None
    path = canonical(path)
    if path == root or top(path) != path:
        return None
    def common(folder):
        return os.path.realpath(required(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).strip())
    return path if common(path) == common(root) and head_state(path)[0] == task["branch"] else None


def contribution(row):
    location, slug, ref, task = row
    base = task.get("base") or "main"
    source = task["branch"]
    if not isinstance(source, str) or not isinstance(base, str):
        raise ValueError("Invalid task branch")
    result = {"task": [slug, task["id"]], "created": task.get("created"), "ref": ref,
              "title": task.get("title") or ref, "feature": task.get("feature"), "root": location,
              "base": base, "branch": source, "files": [], "status": "In progress"}
    if task.get("merged"):
        result["status"] = "Merged"
    elif task.get("closure"):
        result["status"] = "Closed without merge"
    elif task.get("merge_requested") or task.get("merge_queued") or task.get("auto_merge"):
        result["status"] = "Merge pending"
    elif task.get("state") == "ready":
        result["status"] = "Ready"
    elif task.get("state") == "done":
        result["status"] = "Done"
    if task.get("nothing_to_merge"):
        return result
    try:
        root = canonical(location)
        if top(root) != root:
            raise ValueError("The recorded repository is unavailable")
        result["root"] = root
        worktree = task_worktree(root, task) if result["status"] in ("In progress", "Closed without merge") else None
        receipt_data = task.get("accept_receipt") or {}
        before, after = receipt_data.get("before") or {}, receipt_data.get("after") or {}
        landed = None
        if result["status"] == "Merged" and receipt_data.get("accepted") in ("merged", "github"):
            for side in ("remote", "local") if receipt_data["accepted"] == "github" else ("local",):
                pair = exact_commit(root, before.get(side)), exact_commit(root, after.get(side))
                if all(pair) and pair[0] != pair[1]:
                    landed = pair
                    break
        submitted = exact_commit(root, task.get("head"))
        live_head = head_state(worktree)[1] if worktree else None
        head = live_head or submitted
        start = exact_commit(root, task.get("start"))
        target = exact_commit(root, before.get("remote") or before.get("local")) or branch_commit(root, base)
        if landed:
            start, head = landed
            basis = "Landed changes"
        elif result["status"] in ("Ready", "Merge pending") and target and head:
            start = optional_revision(root, ["merge-base", target, head]) or start
            basis = "Submitted changes"
        else:
            basis = "Working changes" if worktree else "Recorded task changes"
        if not start and head and target:
            start = optional_revision(root, ["merge-base", target, head])
        if not start or not head:
            raise ValueError("The task’s Git revisions are unavailable")
        paths = set(nul_paths(required(root, ["diff", "--no-renames", "--no-ext-diff", "--no-textconv",
                                              "--name-only", "-z", start, head, "--"])))
        dirty = set()
        if worktree:
            stamp = repo_identity(worktree)
            dirty = {path for _, path in changed_entries(worktree, [worktree])}
            if repo_identity(worktree) != stamp or head_state(worktree) != (source, live_head):
                raise ValueError("The worktree changed during the read")
        files = sorted(paths | dirty)
        if len(files) > MAX_FILES:
            raise ValueError("The task exceeds the Changes file limit")
        result.update(start=start, head=head, basis=basis, worktree=worktree,
                      files=[{"path": path, "working": path in dirty, "committed": path in paths} for path in files])
        if result["status"] == "Merged" and not landed:
            result["notice"] = "Exact landed revisions unavailable"
        if result["status"] == "In progress" and not worktree:
            result["notice"] = "Worktree unavailable"
            result["incomplete"] = True
    except (OSError, ValueError, TypeError, subprocess.SubprocessError) as error:
        result["error"] = str(error).splitlines()[0][:200]
    return result


def feature_changes(request):
    space, features = request.get("space"), request.get("features")
    if not isinstance(space, str) or not space or "/" in space or not isinstance(features, list) or len(features) > 128:
        raise ValueError("Invalid local Feature scope")
    if any(f is not None and (not isinstance(f, str) or not f or "/" in f) for f in features):
        raise ValueError("Invalid Feature identifier")
    bindings = request.get("bindings", {})
    fields = {"creation", "request", "session"}
    if not isinstance(bindings, dict) or any(
        feature not in features or not isinstance(binding, dict) or binding.keys() != fields
        or any(value is not None and not isinstance(value, str) for value in binding.values())
        for feature, binding in bindings.items()
    ):
        raise ValueError("Invalid Feature conversation")
    key = request.get("task")
    if key is not None and (not isinstance(key, list) or len(key) != 2 or not isinstance(key[0], str)
                            or "/" in key[0] or type(key[1]) != int):
        raise ValueError("Invalid task identity")
    rows = task_records(request["taskStore"], space, set(features), bindings, key)
    if request["command"] == "feature-file":
        if key is None or len(rows) != 1 or rows[0][3].get("created") != request.get("created"):
            raise ValueError("The task changed. Refresh Changes.")
        task = contribution(rows[0])
        path = request.get("path")
        file = next((f for f in task["files"] if f["path"] == path), None)
        if not file or task.get("error"):
            raise ValueError(task.get("error") or "This file is no longer changed by the task")
        if (task["start"], task["head"]) != (request.get("start"), request.get("head")):
            raise ValueError("The task revision changed. Refresh Changes.")
        root, start, head = task["root"], task["start"], task["head"]
        literal = ":(literal)" + path
        args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color"]
        patch = required(root, [*args, start, head, "--", literal]).splitlines() if file["committed"] else []
        log = required(root, ["log", "--full-history", "-n", "41", "--format=%H%x09%s", f"{start}..{head}", "--", literal]) if file["committed"] else ""
        commits = [line.split("\t", 1) for line in log.splitlines()]
        working = diff(task["worktree"], task["worktree"], path) if file["working"] else None
        if working and working["head"] != head:
            raise ValueError("The worktree changed during the diff read")
        partial = len(patch) > 1500 or any(len(line) > 4000 for line in patch) or bool(working and working["partial"])
        return {"task": task["task"], "path": path, "basis": task["basis"], "commits": commits[:40], "older": len(commits) > 40,
                "committed": [line[:4000] for line in patch[:1500]], "working": working["lines"] if working else [], "partial": partial}
    rows.sort(key=lambda row: (row[3].get("state") == "done", -(row[3].get("created") or 0)))
    deadline = time.monotonic() + 6
    tasks, files = [], 0
    for row in rows:
        if time.monotonic() > deadline or len(tasks) >= 120 or files >= 2400:
            break
        task = contribution(row)
        tasks.append(task)
        files += len(task["files"])
    return {"tasks": tasks, "partial": len(tasks) != len(rows)}
