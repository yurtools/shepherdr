"""Bounded multi-repository Changes backend. All paths travel as argv, never shell text.

Derived diff/status behavior from Herdr's Changes mod (Apache-2.0; LICENSE-herdr).
The native mod also sends this source to a remote machine's python3 unchanged.
"""
import json
import hashlib
import os
import shutil
import subprocess
import sys
import time
from collections import deque

READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"]
SKIP = {".git", ".hg", ".svn", "node_modules", "vendor", ".venv", "venv", "target", "dist", "build",
        ".terraform", ".gradle", "__pycache__", ".cache", ".next", ".idea", ".yarn", ".pnpm-store"}
MAX_DIRS, MAX_REPOS, MAX_FILES = 24000, 50, 1000
MAX_BYTES = 2_000_000


def git(root, args, write=False):
    # A temporary file bounds memory even when Git produces an enormous status/diff.
    import tempfile
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        p = subprocess.run(["git", *([] if write else READ), *args], cwd=root, stdout=out, stderr=err,
                           stdin=subprocess.DEVNULL, timeout=30 if write else 6,
                           env={**os.environ, "LC_ALL": "C"} if not write else None)
        out.seek(0); err.seek(0)
        data, errors = out.read(MAX_BYTES + 1), err.read(12000)
        if len(data) > MAX_BYTES:
            raise ValueError("Git output exceeds the 2 MB preview limit")
        return p.returncode, data.decode("utf-8", "replace"), errors.decode("utf-8", "replace").strip()


def required(root, args, write=False):
    code, out, err = git(root, args, write)
    # A read can exit zero with an incomplete listing (e.g. a directory
    # could not be opened). Never certify output accompanied by diagnostics.
    if code or (not write and err):
        raise ValueError(err or out.strip() or "Git command failed")
    return out


def canonical(path):
    if not isinstance(path, str) or not os.path.isabs(path) or any(c in path for c in "\0\r\n"):
        raise ValueError("An absolute folder path is required")
    path = os.path.realpath(path)
    if not os.path.isdir(path):
        raise ValueError("Folder does not exist")
    return path


def within(path, root):
    try:
        return os.path.commonpath([path, root]) == root
    except ValueError:
        return False


def top(root):
    code, out, err = git(root, ["rev-parse", "--show-toplevel"])
    if code == 0 and out.strip():
        return os.path.realpath(out.strip())
    if code == 128 and "not a git repository" in err:
        return None
    raise ValueError(err or "Repository root could not be verified")


def receipt(data):
    # Keep the guarded commit request bounded even for a 2 MB diff. The
    # lane itself uses full equality keys; this is the owner-side receipt
    # over the complete canonical result, not a timestamp or count.
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=True,
                                     separators=(",", ":")).encode("ascii")).hexdigest()


def identity(path):
    path = canonical(path)
    st = os.stat(path)
    return [path, str(st.st_dev), str(st.st_ino)]


def repo_identity(root):
    gitdir = required(root, ["rev-parse", "--absolute-git-dir"]).rstrip("\n")
    return [identity(root), identity(gitdir)]


def head_details(root):
    code, branch, err = git(root, ["symbolic-ref", "--quiet", "HEAD"])
    if code not in (0, 1):
        raise ValueError(err or "Branch could not be verified")
    ref = branch.strip()
    code, head, err = git(root, ["rev-parse", "--verify", "HEAD"])
    if code:
        # Only a genuinely unborn symbolic branch is a valid missing HEAD.
        if not ref or git(root, ["show-ref", "--verify", "--quiet", ref])[0] != 1:
            raise ValueError(err or "HEAD could not be verified")
        return ref.removeprefix("refs/heads/"), None, False
    head = head.strip()
    if not head:
        raise ValueError("Missing HEAD revision")
    return (ref.removeprefix("refs/heads/") if ref else required(root, ["rev-parse", "--short", "HEAD"]).strip(),
            head, not ref)


def head_state(root):
    branch, head, _ = head_details(root)
    return branch, head


def repository(folder, path):
    root = canonical(path)
    if not within(root, folder) and root != top(folder):
        raise ValueError("Repository is outside this space")
    if top(root) != root:
        raise ValueError("Folder is no longer a repository root")
    return root


def discover(folder):
    roots, warnings = set(), []
    enclosing = top(folder)
    if enclosing:
        roots.add(enclosing)
    queue, visited = deque([folder]), 0
    deadline = time.monotonic() + 8
    while queue:
        if len(roots) >= MAX_REPOS or time.monotonic() > deadline:
            warnings.append("Repository discovery limited; narrow the space folder for more results")
            break
        path = queue.popleft(); visited += 1
        if os.path.lexists(os.path.join(path, ".git")):
            found = top(path)
            if found == path:
                roots.add(path)
            else:
                warnings.append("A repository could not be verified during discovery")
        try:
            # Do not enumerate millions of entries, follow symlinks or descend into .git.
            children = []
            with os.scandir(path) as entries:
                for i, entry in enumerate(entries):
                    if i >= 10000:
                        warnings.append("Directory entry limit reached during discovery")
                        break
                    if entry.name not in SKIP and entry.is_dir(follow_symlinks=False):
                        children.append(entry.path)
            # Bound the pending queue too. Finish inspecting the directories
            # already admitted, including repositories deeper in the tree.
            remaining = MAX_DIRS - visited - len(queue)
            if len(children) > remaining:
                warnings.append("Repository discovery limited; narrow the space folder for more results")
            queue.extend(sorted(children)[:remaining])
        except OSError:
            warnings.append("Some folders could not be scanned")
    return sorted(roots), sorted(set(warnings))


def nested_paths(root, roots):
    return [os.path.relpath(p, root).replace(os.sep, "/") for p in roots if p != root and within(p, root)]


def changed_entries(root, roots):
    raw = required(root, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"])
    if raw and not raw.endswith("\0"):
        raise ValueError("Incomplete Git status")
    nested = nested_paths(root, roots)
    for entry in filter(None, raw.split("\0")):
        xy, path = entry[:2], entry[3:]
        if not path or entry[2:3] != " " or any(c not in " MTADRCU?!" for c in xy):
            raise ValueError("Malformed Git status")
        # A nested untracked repo belongs in its own group. Tracked submodule refs remain in the parent.
        if xy == "??" and (path.endswith("/") or any(path.rstrip("/") == p or path.startswith(p + "/") for p in nested)):
            continue
        yield xy, path


def status(root, roots):
    stamp = repo_identity(root)
    branch, head = head_state(root)
    has_head = head is not None
    entries = list(changed_entries(root, roots))
    stats = {}
    commands = [["diff", "HEAD", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"]] if has_head else [
        ["diff", "--cached", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"],
        ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"]]
    for args in commands:
        raw = required(root, args)
        if raw and not raw.endswith("\0"):
            raise ValueError("Incomplete Git statistics")
        for entry in filter(None, raw.split("\0")):
            parts = entry.split("\t", 2)
            if len(parts) != 3 or not parts[2] or any(not (v.isdigit() or v == "-") for v in parts[:2]):
                raise ValueError("Malformed Git statistics")
            a, d, path = parts
            prev = stats.get(path, {"add": 0, "del": 0})
            stats[path] = {"add": prev["add"] + (int(a) if a.isdigit() else 0),
                           "del": prev["del"] + (int(d) if d.isdigit() else 0), "binary": a == "-"}
    files = []
    for xy, path in entries:
        conflict = "U" in xy or xy in ("AA", "DD")
        kind = "U" if conflict else "D" if "D" in xy else "A" if xy == "??" or "A" in xy else "M"
        files.append({"path": path, "status": kind, "fresh": xy == "??", **stats.get(path, {"add": 0, "del": 0})})
    if repo_identity(root) != stamp or head_state(root) != (branch, head):
        raise ValueError("Repository changed during status read")
    data = {"root": root, "identity": stamp, "branch": branch, "head": head, "hasHead": has_head,
            "count": len(files), "files": files[:MAX_FILES]}
    return {**data, "receipt": receipt(data)}


def snapshot(folder, known=None):
    folder_stamp = identity(folder)
    warnings, discovery_warnings = [], []
    if known is None:
        roots, warnings = discover(folder)
        discovery_warnings = list(warnings)
    else:
        if not isinstance(known, list) or len(known) > MAX_REPOS:
            raise ValueError("Invalid repository list")
        roots = []
        for path in known:
            try:
                roots.append(repository(folder, path))
            except (ValueError, subprocess.TimeoutExpired):
                warnings.append("A repository moved or is unavailable; use Refresh to rediscover")
        roots = sorted(set(roots))
    repos, remaining = [], MAX_FILES
    deadline = time.monotonic() + 15
    for root in roots:
        if time.monotonic() > deadline:
            warnings.append("Refresh time limit reached; narrow the space folder")
            break
        try:
            repo = status(root, roots)
        except (ValueError, OSError, subprocess.TimeoutExpired) as e:
            repo = {"root": root, "branch": "", "count": 0, "files": [], "error": str(e)}
        if len(repo["files"]) > remaining or repo["count"] > len(repo["files"]):
            warnings.append("Showing the first 1,000 changed files across repositories")
        repo["files"] = repo["files"][:remaining]; remaining -= len(repo["files"])
        repo["name"] = os.path.relpath(root, folder).replace(os.sep, "/")
        repos.append(repo)
    if identity(folder) != folder_stamp:
        raise ValueError("Space folder changed during status read")
    return {"repos": repos, "roots": roots, "warnings": sorted(set(warnings)), "discoveryWarnings": discovery_warnings,
            "folderIdentity": folder_stamp, "partial": bool(warnings or any(r.get("error") for r in repos))}


def diff(folder, root, path):
    folder_stamp = identity(folder)
    root = repository(folder, root)
    if not isinstance(path, str) or not path or "\0" in path or os.path.isabs(path) or ".." in path.split("/"):
        raise ValueError("Invalid repository file")
    # Read only a file actually listed as changed. Never follow an untracked symlink outside the repo.
    repo = status(root, [root])
    file = next((f for f in repo["files"] if f["path"] == path), None)
    partial = False
    def result(lines):
        if identity(folder) != folder_stamp or repo_identity(root) != repo["identity"] or head_state(root) != (repo["branch"], repo["head"]):
            raise ValueError("Repository changed during diff read")
        data = {"root": root, "path": path, "folderIdentity": folder_stamp, "identity": repo["identity"],
                "head": repo["head"], "lines": lines, "partial": partial}
        return {**data, "receipt": receipt(data)}
    if file is None:
        partial = repo["count"] > len(repo["files"])
        return result(["File is no longer changed"])
    has_head = repo["hasHead"]
    if file["fresh"] or (not has_head and file["status"] == "A"):
        full = os.path.join(root, path)
        if os.path.islink(full):
            lines = ["+" + os.readlink(full)]
        else:
            if not within(os.path.realpath(full), root):
                raise ValueError("Preview is outside the repository")
            if not os.path.isfile(full):
                return result(["Directory or submodule · no text diff"])
            with open(full, "rb") as f:
                data = f.read(400001)
            if b"\0" in data:
                return result(["Binary file · no text diff"])
            text = data[:400000].decode("utf-8", "replace").rstrip("\n").split("\n")
            lines = ["@@ -0,0 +1,%d @@" % len(text)] + ["+" + s for s in text]
            if len(data) > 400000:
                lines.append("Preview truncated at 400 KB")
                partial = True
    else:
        args = ["diff", *(["HEAD"] if has_head else []), "--no-ext-diff", "--no-textconv", "--no-color", "--", ":(literal)" + path]
        out = required(root, args).rstrip("\n").split("\n")
        first = next((i for i, line in enumerate(out) if line.startswith("@@")), None)
        lines = out[first:] if first is not None else ["Binary file or submodule · no text diff"]
    limited = len(lines) > 1500
    partial = partial or limited or any(len(line) > 4000 for line in lines)
    lines = [line[:4000] + ("… (line truncated)" if len(line) > 4000 else "") for line in lines[:1500]]
    if limited:
        lines.append("Showing the first 1,500 diff lines")
    return result(lines)


def commit(folder, root, message, known, expected=None, requested_folder=None):
    root = repository(folder, root)
    if not isinstance(message, str) or not message.strip() or len(message) > 10000 or "\0" in message:
        raise ValueError("Enter a commit message (up to 10,000 characters)")
    # Rediscover immediately before staging; never embed a newly created nested repository.
    roots, warnings = discover(folder)
    if expected is not None and warnings:
        raise ValueError("Repository discovery is incomplete; refresh before committing")
    roots = sorted(set([root, *roots]))
    nested = nested_paths(root, roots)
    index = required(root, ["ls-files", "--stage", "-z"])
    # A staged embedded repo is also mode 160000. Only paths declared in the
    # staged .gitmodules are real submodules, not accidental git-add embeddings.
    modules = git(root, ["config", "--blob", ":.gitmodules", "-z", "--get-regexp", r"^submodule\..*\.path$"])[1]
    declared = {s.split("\n", 1)[1] for s in modules.split("\0") if "\n" in s}
    gitlinks = {s.split("\t", 1)[1] for s in index.split("\0") if s.startswith("160000 ") and "\t" in s} & declared
    # Even repos under skipped dependency/build folders must never be embedded.
    # With --untracked-files=all Git still reports embedded repos as directories.
    entries = required(root, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]).split("\0")
    untracked_repos = [s[3:].rstrip("/") for s in entries if s.startswith("?? ") and s.endswith("/")]
    embedded = {s.split("\t", 1)[1] for s in index.split("\0") if s.startswith("160000 ") and "\t" in s} - declared
    excludes = sorted(set([p for p in nested if p not in gitlinks] + untracked_repos + list(embedded)))
    staged = required(root, ["diff", "--cached", "--name-only", "-z", "--no-renames"])
    if any(path == p or path.startswith(p + "/") for path in staged.split("\0") for p in excludes):
        raise ValueError("Nested repository content is already staged in the parent; review its index first")
    paths = [".", *[":(top,exclude,literal)" + p for p in excludes]]
    # The panel supplies the exact verified folder and selected status. Refuse
    # a replacement or changed status before any write; never retry a commit.
    if expected is not None:
        if expected.get("diff") is not None:
            preview = diff(folder, root, expected["diff"]["path"])
            if preview["partial"] or preview["receipt"] != expected["diff"]["receipt"]:
                raise ValueError("Selected diff changed; refresh before committing")
        if status(root, roots)["receipt"] != expected.get("repoReceipt") or identity(requested_folder or folder) != expected.get("folderIdentity") or repository(folder, root) != root:
            raise ValueError("Repository changed; refresh before committing")
    required(root, ["add", "-A", "--", *paths], write=True)
    required(root, ["commit", "-m", message.strip()], write=True)
    return {"committed": root}


def explorer_path(folder, path):
    if not isinstance(path, str) or any(part in ("", ".", "..") for part in path.split("/")) or "\0" in path:
        raise ValueError("Invalid Files path")
    if os.name == "nt" and any(c in path for c in "\\:"):
        raise ValueError("Invalid Windows Files path")
    return os.path.join(folder, *path.split("/"))


def nul_paths(raw):
    if raw and (not raw.endswith("\0") or "\ufffd" in raw):
        raise ValueError("Incomplete Git file list")
    return raw.split("\0")[:-1]


def optional_revision(root, args):
    code, out, err = git(root, args)
    if code == 0 and out.strip() and not err:
        return out.strip()
    if code == 1 and not out and not err:
        return None
    raise ValueError(err or "Revision could not be verified")


def explorer_files(folder, root, paths, head, upstream):
    # The native pane asks for a page of literal paths. Never enumerate a
    # checkout's full index or working tree just to decorate those rows.
    names, parents = {}, {}
    for path in paths:
        absolute = explorer_path(folder, path)
        parent = os.path.dirname(absolute)
        # The file itself may be a tracked symlink. Its parents must be physical
        # directories in this checkout. Also fence a newly added nested repo.
        if parent not in parents:
            at = parent
            local = within(parent, root) and parent == os.path.realpath(parent)
            while local and at != root:
                local = not os.path.lexists(os.path.join(at, ".git"))
                at = os.path.dirname(at)
            parents[parent] = local
        if parents[parent]:
            names[os.path.relpath(absolute, root).replace(os.sep, "/")] = path
    if not names:
        return []
    selected = ["--", *names]
    changes = {}
    for row in nul_paths(required(root, ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--no-renames",
                                         "--ignore-submodules=all", "--untracked-files=all", *selected])):
        xy, path = row[:2], row[3:]
        if path not in names:
            continue
        if row[2:3] != " " or any(c not in " MTADU?" for c in xy) or xy == "  ":
            raise ValueError("Malformed Git status")
        changes[path] = ("conflict" if "U" in xy or xy in ("AA", "DD") else "untracked" if xy == "??"
                         else "modified" if xy[1] != " " else "staged")
    clean = [p for p in nul_paths(required(root, ["--literal-pathspecs", "ls-files", "-z", "--cached", *selected]))
             if p in names and p not in changes]
    if clean:
        different, local = set(), set()
        if upstream and upstream != head:
            diff = ["--literal-pathspecs", "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"]
            different = set(nul_paths(required(root, [*diff, upstream, head, *selected])))
            if different.intersection(clean):
                base = optional_revision(root, ["merge-base", head, upstream])
                local = (different if not base or base == upstream
                         else set(nul_paths(required(root, [*diff, base, head, *selected]))) if base != head else set())
        for path in clean:
            changes[path] = ("tracked" if not upstream else "pushed" if path not in different
                             else "ahead" if path in local else "different")
    return [{"path": names[p], "state": changes[p]} for p in names if p in changes]


def explorer(folder, groups):
    stamp = identity(folder)
    if not isinstance(groups, list) or len(groups) > 41 or any(
            not isinstance(group, dict) or not isinstance(group.get("files"), list) for group in groups
    ) or sum(len(group["files"]) for group in groups) > 40:
        raise ValueError("Files Git request exceeds one page")
    repos = []
    if shutil.which("git"):
        deadline = time.monotonic() + 7
        for group in groups:
            if time.monotonic() > deadline:
                break
            path = group.get("path")
            candidate = folder if path == "" else explorer_path(folder, path)
            if path != "" and (candidate != os.path.realpath(candidate) or not os.path.lexists(os.path.join(candidate, ".git"))):
                continue
            try:
                root = top(candidate)
                if not root or (path and root != candidate):
                    continue
                repo_stamp = repo_identity(root)
                branch, head, detached = head_details(root)
                upstream_args = ["rev-parse", "--verify", "--quiet", "@{upstream}^{commit}"]
                compare = head and not detached
                upstream = None
                try:
                    upstream = optional_revision(root, upstream_args) if compare else None
                    behind = int(required(root, ["rev-list", "--count", f"{head}..{upstream}"])) if upstream and upstream != head else 0
                except (OSError, ValueError, subprocess.SubprocessError):
                    compare, upstream, behind = False, None, 0
                files = []
                try:
                    files = explorer_files(folder, root, group["files"], head, upstream)
                except (OSError, ValueError, subprocess.SubprocessError):
                    pass  # A bad file-status read need not hide a verified branch.
                if repo_identity(root) == repo_stamp and head_details(root) == (branch, head, detached) and (
                        not compare or optional_revision(root, upstream_args) == upstream):
                    repos.append({"path": path, "branch": branch, "detached": detached, "behind": behind, "files": files})
            except (OSError, ValueError, subprocess.SubprocessError):
                continue  # A broken checkout must not obscure its siblings.
    return {"folderIdentity": stamp, "repos": repos}


def main(request):
    command = request.get("command")
    if command in ("feature-summary", "feature-file") and "feature_changes" in globals():
        return feature_changes(request)
    folder = canonical(request.get("folder"))
    if command == "snapshot":
        result = snapshot(folder, request.get("known"))
    elif command == "explorer":
        result = explorer(folder, request.get("groups"))
    elif command == "diff":
        result = diff(folder, request.get("root"), request.get("path"))
    elif command == "commit":
        return commit(folder, request.get("root"), request.get("message"), request.get("known"), request.get("expected"), request.get("folder"))
    else:
        raise ValueError("Unknown Changes operation")
    if identity(request.get("folder")) != result["folderIdentity"]:
        raise ValueError("Space folder changed during read")
    return result


if __name__ == "__main__":
    try:
        request = json.loads(sys.argv[1])
        if request.get("command") in ("explorer", "feature-summary", "feature-file"):
            os.environ["GIT_NO_LAZY_FETCH"] = "1"
        if request["command"] in ("feature-summary", "feature-file"):
            request["taskStore"] = sys.argv[2]
        print(json.dumps(main(request), ensure_ascii=True))
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=True))
        sys.exit(1)
