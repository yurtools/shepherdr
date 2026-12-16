"""Real temporary Git repositories: discovery, diffs and commits never touch live projects."""
import home_guard  # noqa: F401
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / "mods/workspace-changes/repositories.py"
spec = importlib.util.spec_from_file_location("workspace_changes", SOURCE)
changes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(changes)
exec(compile(SOURCE.with_name("feature-changes.py").read_bytes(), "feature-changes.py", "exec"), vars(changes))


class WorkspaceChanges(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)

    def git(self, root, *args):
        return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.DEVNULL).decode()

    def repo(self, path, commit=True):
        root = self.folder / path; root.mkdir(parents=True, exist_ok=True)
        self.git(root, "init", "-b", "main")
        self.git(root, "config", "user.name", "Fixture")
        self.git(root, "config", "user.email", "fixture@example.invalid")
        (root / "same.txt").write_text("original\n")
        if commit:
            self.git(root, "add", "."); self.git(root, "commit", "-m", "Initial")
        return root

    def test_sibling_repos_identical_paths_have_independent_diffs(self):
        a, b = self.repo("service a"), self.repo("service 'b")
        (a / "same.txt").write_text("alpha\n"); (b / "same.txt").write_text("beta\n")
        result = changes.snapshot(str(self.folder))
        self.assertEqual({r["root"] for r in result["repos"]}, {str(a), str(b)})
        self.assertEqual([r["count"] for r in result["repos"]], [1, 1])
        for repo, word in [(a, "+alpha"), (b, "+beta")]:
            self.assertIn(word, changes.diff(str(self.folder), str(repo), "same.txt")["lines"])

    def test_feature_changes_tracks_worktree_submitted_and_landed_files_across_repos(self):
        backend = self.repo("services/region/team/product/backend")
        ui = self.repo("ui")
        pre = self.git(backend, "rev-parse", "HEAD").strip()
        landed_tree = self.folder / "landed"
        self.git(backend, "worktree", "add", "-b", "task/landed", str(landed_tree))
        (landed_tree / "same.txt").write_text("landed\n")
        self.git(landed_tree, "commit", "-am", "Land a change")
        post = self.git(landed_tree, "rev-parse", "HEAD").strip()
        self.git(backend, "merge", "--ff-only", "task/landed")
        self.git(backend, "worktree", "remove", str(landed_tree))
        self.git(backend, "branch", "-d", "task/landed")

        active_tree = self.folder / "active"
        self.git(backend, "worktree", "add", "-b", "task/active", str(active_tree))
        for value in ("first", "second"):
            (active_tree / "same.txt").write_text(value + "\n")
            self.git(active_tree, "commit", "-am", value)
        (active_tree / "same.txt").write_text("uncommitted\n")
        (active_tree / "new.txt").write_text("new file\n")
        ready_tree = self.folder / "ready"
        ui_start = self.git(ui, "rev-parse", "HEAD").strip()
        self.git(ui, "worktree", "add", "-b", "task/ui", str(ready_tree))
        (ready_tree / "same.txt").write_text("ready file\n")
        self.git(ready_tree, "commit", "-am", "Submit UI")
        submitted = self.git(ready_tree, "rev-parse", "HEAD").strip()
        (ready_tree / "same.txt").write_text("changed after submit\n")

        common = {"space": "space", "feature": "feature", "mode": "worktree", "base": "main"}
        landed = {**common, "id": 1, "created": 1, "state": "done", "merged": True, "branch": "task/landed",
                  "worktree": str(landed_tree), "start": pre, "head": post, "accept_receipt": {
                      "accepted": "merged", "before": {"local": pre}, "after": {"local": post}}}
        native = {"creation": "created", "request": "launch", "session": "session"}
        active = {**common, "feature": "native", "featureOwner": {
                      **native, "owner": "local-core", "space": "space", "feature": "native"},
                  "id": 2, "created": 2, "state": "running", "branch": "task/active", "worktree": str(active_tree), "start": post}
        ready = {**common, "id": 3, "created": 3, "state": "ready", "branch": "task/ui",
                 "worktree": str(ready_tree), "head": submitted, "start": ui_start}
        tasks = self.folder / "task store"; tasks.mkdir()
        foreign = {**active, "id": 5, "featureOwner": {**active["featureOwner"], "creation": "other"}}
        (tasks / "backend.json").write_text(json.dumps({"folder": str(backend), "tasks": [
            landed, active, {**active, "id": 4, "space": "other"}, foreign,
        ]}))
        (tasks / "ui.json").write_text(json.dumps({"folder": str(ui), "tasks": [ready]}))
        request = {"command": "feature-summary", "space": "space", "features": ["feature", "native"],
                   "taskStore": str(tasks), "bindings": {"native": native}}
        snapshot = changes.main(request)
        source = SOURCE.with_name("feature-changes.py").read_text() + "\n" + SOURCE.read_text()
        wire = subprocess.check_output(["python3", "-c", source, json.dumps(request), str(tasks)], text=True)
        self.assertEqual(json.loads(wire), snapshot)
        self.assertFalse(snapshot["partial"])
        contributions = {t["task"][1]: t for t in snapshot["tasks"]}
        self.assertEqual(set(contributions), {1, 2, 3})
        self.assertEqual(contributions[1]["basis"], "Landed changes")
        self.assertEqual(contributions[1]["branch"], "task/landed")
        self.assertEqual(contributions[3]["head"], submitted)
        self.assertEqual([f["path"] for f in contributions[2]["files"]], ["new.txt", "same.txt"])
        def inspect(task):
            return changes.main({**request, "command": "feature-file", "task": task["task"], "created": task["created"],
                                 "start": task["start"], "head": task["head"], "path": "same.txt"})
        self.assertIn("+landed", inspect(contributions[1])["committed"])
        detail = inspect(contributions[2])
        self.assertEqual([commit[1] for commit in detail["commits"]], ["second", "first"])
        self.assertIn("+uncommitted", detail["working"])
        self.assertIn("+ready file", inspect(contributions[3])["committed"])
        self.assertFalse(inspect(contributions[3])["working"])
        with self.assertRaisesRegex(ValueError, "task changed"):
            changes.main({**request, "space": "other", "command": "feature-file", "task": ["backend", 2], "created": 2})

    def test_deep_workspace_catalog_includes_nested_and_sibling_repos(self):
        a = self.repo("shallow")
        b = self.repo("shallow/area/region/product/platform/components/backend/team/repository")
        c = self.repo("sibling")
        (a / "same.txt").write_text("shallow edit\n")
        (b / "same.txt").write_text("nested edit\n")
        (c / "same.txt").write_text("sibling edit\n")
        result = changes.snapshot(str(self.folder))
        self.assertFalse(result["partial"])
        self.assertEqual({r["root"]: r["count"] for r in result["repos"]}, {str(a): 1, str(b): 1, str(c): 1})
        self.assertIn("+nested edit", changes.diff(str(self.folder), str(b), "same.txt")["lines"])

    def test_directory_budget_still_reads_queued_repositories(self):
        a = self.repo("a")
        self.repo("b/c/d")
        with patch.object(changes, "MAX_DIRS", 3):
            result = changes.snapshot(str(self.folder))
        self.assertTrue(result["partial"])
        self.assertTrue(result["discoveryWarnings"])
        self.assertEqual(result["roots"], [str(a)])
        self.assertEqual([repo["root"] for repo in result["repos"]], [str(a)])

    def test_explorer_distinguishes_working_local_and_upstream_files(self):
        root = self.repo("api")
        sibling = self.repo("client")
        self.git(sibling, "switch", "-c", "frontend")
        for path in ("dirty", "staged", "stable", "remote-only", ":(glob)*"):
            (root / path).write_text("base")
        self.git(root, "add", "."); self.git(root, "commit", "-m", "Baseline")
        remote = self.folder / "upstream.git"
        self.git(self.folder, "init", "--bare", str(remote))
        self.git(root, "remote", "add", "origin", str(remote))
        self.git(root, "push", "-u", "origin", "main")
        self.git(self.folder, "clone", "-b", "main", str(remote), "peer")
        peer = self.folder / "peer"
        self.git(peer, "config", "user.name", "Peer"); self.git(peer, "config", "user.email", "peer@example.invalid")
        (peer / "remote-only").write_text("new upstream")
        self.git(peer, "commit", "-am", "Move upstream"); self.git(peer, "push")
        (root / "same.txt").write_text("local commit")
        self.git(root, "commit", "-am", "Local change")
        (root / "dirty").write_text("working"); (root / "new").write_text("untracked")
        (root / "staged").write_text("staged"); self.git(root, "add", "staged")
        paths = ["dirty", "staged", "stable", "remote-only", "same.txt", "new", ":(glob)*"]
        request = {"command": "explorer", "folder": str(self.folder), "groups": [
            {"path": "api", "files": [f"api/{path}" for path in paths]},
            {"path": "client", "files": ["client/same.txt"]},
        ]}
        baseline = changes.main(request)["repos"]
        self.assertEqual(baseline[0]["behind"], 0)  # Only the local tracking ref is read.
        self.git(root, "fetch", "origin")
        a, b = changes.main(request)["repos"]
        self.assertEqual((a["branch"], a["behind"], b["branch"], b["behind"]), ("main", 1, "frontend", 0))
        self.assertEqual({f["path"].split("/", 1)[1]: f["state"] for f in a["files"]}, {
            "dirty": "modified", "staged": "staged", "stable": "pushed", "remote-only": "different",
            "same.txt": "ahead", "new": "untracked", ":(glob)*": "pushed",
        })
        self.assertEqual(b["files"], [{"path": "client/same.txt", "state": "tracked"}])
        collapsed = changes.main({**request, "groups": [{"path": "api", "files": []}]})
        self.assertEqual(collapsed["repos"][0]["behind"], 1)

    def test_explorer_handles_worktrees_nested_repos_and_bad_git_markers(self):
        parent = self.repo("parent")
        child = self.repo("parent/child", commit=False)
        self.git(child, "add", "same.txt")
        self.git(parent, "worktree", "add", "--detach", str(self.folder / "worktree"))
        (self.folder / "broken" / ".git").mkdir(parents=True)
        (self.folder / "alias").symlink_to(child, target_is_directory=True)
        result = changes.main({"command": "explorer", "folder": str(self.folder), "groups": [
            {"path": "parent", "files": ["parent/child/same.txt"]},
            {"path": "parent/child", "files": ["parent/child/same.txt"]},
            {"path": "worktree", "files": []}, {"path": "broken", "files": []}, {"path": "alias", "files": []},
        ]})
        a, b, worktree = result["repos"]
        self.assertEqual(a["files"], [])
        self.assertEqual(b["files"], [{"path": "parent/child/same.txt", "state": "staged"}])
        self.assertEqual(b["branch"], "main")
        self.assertTrue(worktree["detached"])
        self.assertEqual(worktree["branch"], self.git(parent, "rev-parse", "--short", "HEAD").strip())

    def test_commit_changes_only_selected_repo_and_has_literal_path_handling(self):
        a, b = self.repo("a"), self.repo("b")
        for root in (a, b): (root / "same.txt").write_text("modified\n")
        weird = ":(glob)*.txt"; (a / weird).write_text("literal filename\n")
        self.assertIn("+literal filename", changes.diff(str(self.folder), str(a), weird)["lines"])
        before = self.git(b, "rev-parse", "HEAD")
        changes.commit(str(self.folder), str(a), "Selected repo", [])
        self.assertEqual(self.git(a, "status", "--porcelain"), "")
        self.assertEqual(self.git(b, "rev-parse", "HEAD"), before)
        self.assertIn("same.txt", self.git(b, "status", "--porcelain"))

    def test_parent_commit_never_embeds_untracked_nested_repo(self):
        parent = self.repo("parent"); child = self.repo("parent/child")
        (parent / "same.txt").write_text("parent edit\n"); (child / "same.txt").write_text("child edit\n")
        snap = changes.snapshot(str(parent))
        p = next(r for r in snap["repos"] if r["root"] == str(parent))
        self.assertEqual([f["path"] for f in p["files"]], ["same.txt"])
        before = self.git(child, "rev-parse", "HEAD")
        changes.commit(str(parent), str(parent), "Parent only", [])
        self.assertNotIn("child", self.git(parent, "ls-files"))
        self.assertEqual(self.git(child, "rev-parse", "HEAD"), before)
        self.assertIn("same.txt", self.git(child, "status", "--porcelain"))

    def test_parent_rejects_already_staged_embedded_repo(self):
        parent = self.repo("parent"); self.repo("parent/child")
        self.git(parent, "add", "child")
        before = self.git(parent, "rev-parse", "HEAD")
        with self.assertRaisesRegex(ValueError, "already staged"):
            changes.commit(str(parent), str(parent), "Must not commit", [])
        self.assertEqual(self.git(parent, "rev-parse", "HEAD"), before)

    def test_nested_repo_under_skipped_dependency_folder_is_never_embedded(self):
        parent = self.repo("parent"); self.repo("parent/vendor/child")
        (parent / "same.txt").write_text("parent edit\n")
        changes.commit(str(parent), str(parent), "Parent without vendor repo", [])
        self.assertNotIn("vendor", self.git(parent, "ls-files"))
        self.git(parent, "add", "vendor/child")
        with self.assertRaisesRegex(ValueError, "already staged"):
            changes.commit(str(parent), str(parent), "No embedded vendor", [])

    def test_worktrees_and_submodules_are_discovered_as_git_files(self):
        parent = self.repo("parent"); source = self.repo("source")
        work = self.folder / "worktree"
        self.git(source, "worktree", "add", "-b", "parallel", str(work))
        self.git(parent, "-c", "protocol.file.allow=always", "submodule", "add", str(source), "module")
        self.git(parent, "commit", "-am", "Module")
        sub = parent / "module"; (sub / "same.txt").write_text("submodule change\n")
        (work / "same.txt").write_text("worktree change\n")
        snap = changes.snapshot(str(self.folder))
        byroot = {r["root"]: r for r in snap["repos"]}
        self.assertTrue((work / ".git").is_file()); self.assertTrue((sub / ".git").is_file())
        self.assertEqual(byroot[str(work)]["branch"], "parallel")
        self.assertIn("module", [f["path"] for f in byroot[str(parent)]["files"]])
        self.assertIn("same.txt", [f["path"] for f in byroot[str(sub)]["files"]])
        self.git(sub, "config", "user.name", "Fixture"); self.git(sub, "config", "user.email", "fixture@example.invalid")
        self.git(sub, "commit", "-am", "Submodule revision")
        revision = self.git(sub, "rev-parse", "HEAD").strip()
        changes.commit(str(parent), str(parent), "Update module ref", [])
        self.assertIn(revision, self.git(parent, "ls-tree", "HEAD", "module"))
        self.assertEqual(self.git(sub, "rev-parse", "HEAD").strip(), revision)

    def test_exclusions_symlinks_and_no_writes_during_refresh(self):
        a = self.repo("a"); self.repo("node_modules/ignored")
        external = self.repo("outside")
        (a / "link").symlink_to(external, target_is_directory=True)
        (a / "secret-link").symlink_to(external / "same.txt")
        before = (a / ".git/index").stat().st_mtime_ns
        snap = changes.snapshot(str(a))
        self.assertEqual(snap["roots"], [str(a)])
        self.assertEqual((a / ".git/index").stat().st_mtime_ns, before)
        lines = changes.diff(str(a), str(a), "secret-link")["lines"]
        self.assertNotIn("+original", lines)
        self.assertIn(str(external / "same.txt"), " ".join(lines))
        self.assertNotIn(str(self.folder / "node_modules/ignored"), changes.snapshot(str(self.folder))["roots"])

    def test_unborn_repo_staged_and_unstaged_new_files_and_binary(self):
        root = self.repo("new", commit=False)
        self.git(root, "add", "same.txt"); (root / "same.txt").write_text("latest\n")
        (root / "binary.bin").write_bytes(b"a\0b")
        self.assertIn("+latest", changes.diff(str(self.folder), str(root), "same.txt")["lines"])
        self.assertEqual(changes.diff(str(self.folder), str(root), "binary.bin")["lines"], ["Binary file · no text diff"])
        changes.commit(str(self.folder), str(root), "First", [])
        self.assertEqual(self.git(root, "status", "--porcelain"), "")

    def test_moved_repo_known_refresh_and_invalid_outside_targets(self):
        a = self.repo("a"); folder = self.folder / "empty"; folder.mkdir()
        result = changes.snapshot(str(folder), [str(a)])
        self.assertEqual(result["repos"], []); self.assertTrue(result["warnings"])
        with self.assertRaisesRegex(ValueError, "outside"):
            changes.diff(str(folder), str(a), "same.txt")
        for path in ["../outside", "/absolute", "\0bad"]:
            with self.assertRaises(ValueError): changes.diff(str(self.folder), str(a), path)
        a.rename(self.folder / "moved")
        self.assertTrue(changes.snapshot(str(self.folder), [str(a)])["warnings"])

    def test_limits_reported_and_partial_discovery_still_commits_only_selected_repo(self):
        a, b = self.repo("a"), self.repo("b")
        with patch.object(changes, "MAX_REPOS", 1):
            result = changes.snapshot(str(self.folder)); self.assertTrue(result["warnings"])
            (a / "same.txt").write_text("Selected edit\n")
            changes.commit(str(self.folder), str(a), "Selected despite discovery limit", [])
            self.assertEqual(self.git(a, "status", "--porcelain"), "")
            self.assertEqual(self.git(b, "status", "--porcelain"), "")
        for root in (a, b):
            for i in range(4): (root / (str(i) + ".txt")).write_text("new\n")
        with patch.object(changes, "MAX_FILES", 3):
            result = changes.snapshot(str(self.folder))
            self.assertEqual(sum(len(r["files"]) for r in result["repos"]), 3)
            self.assertEqual(sum(r["count"] for r in result["repos"]), 8)
            self.assertTrue(result["warnings"])

    def test_failed_hook_keeps_message_and_other_repo_untouched(self):
        a, b = self.repo("a"), self.repo("b")
        (a / "same.txt").write_text("changed\n")
        hook = a / ".git/hooks/pre-commit"; hook.write_text("#!/bin/sh\nexit 1\n"); hook.chmod(0o755)
        before = self.git(a, "rev-parse", "HEAD")
        with self.assertRaises(ValueError): changes.commit(str(self.folder), str(a), "Blocked", [])
        self.assertEqual(self.git(a, "rev-parse", "HEAD"), before)
        self.assertEqual(self.git(b, "status", "--porcelain"), "")

    def test_enclosing_repo_for_space_inside_repo_and_clean_repo(self):
        root = self.repo("project"); sub = root / "src"; sub.mkdir()
        snap = changes.snapshot(str(sub))
        self.assertEqual(snap["roots"], [str(root)]); self.assertEqual(snap["repos"][0]["count"], 0)

    def test_json_entrypoint_uses_no_shell_for_weird_names(self):
        root = self.repo("repo ; touch NOT_CREATED")
        p = subprocess.run(["python3", str(SOURCE), __import__('json').dumps({"command": "snapshot", "folder": str(self.folder)})], capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stdout)
        self.assertIn(str(root), p.stdout)
        self.assertFalse((self.folder / "NOT_CREATED").exists())

    def test_read_receipts_distinguish_empty_partial_and_replacement(self):
        root = self.repo("a")
        good = changes.snapshot(str(self.folder))
        self.assertFalse(good["partial"])
        self.assertEqual(good["repos"][0]["count"], 0)
        self.assertEqual(good["folderIdentity"], changes.identity(str(self.folder)))
        before = good["repos"][0]["identity"]
        (root / "same.txt").write_text("changed\n")
        orig = changes.status
        with patch.object(changes, "status", side_effect=ValueError("Fixture nonzero status")):
            failed = changes.snapshot(str(self.folder))
            self.assertTrue(failed["partial"])
            self.assertIn("Fixture nonzero status", failed["repos"][0]["error"])
        with patch.object(changes, "MAX_FILES", 0):
            self.assertTrue(changes.snapshot(str(self.folder))["partial"])
        root.rename(self.folder / "retired")
        new = self.repo("a")
        self.assertNotEqual(before, orig(str(new), [str(new)])["identity"])
        self.assertTrue(changes.snapshot(str(self.folder), [str(self.folder / "missing")])["partial"])

    def test_malformed_git_records_are_not_valid_empty(self):
        root = self.repo("a")
        actual = changes.required
        def bad(root, args, write=False):
            if args[0] == "status":
                return " M incomplete"  # no NUL terminator
            return actual(root, args, write)
        with patch.object(changes, "required", side_effect=bad):
            with self.assertRaisesRegex(ValueError, "Incomplete Git status"):
                changes.status(str(root), [str(root)])
            self.assertTrue(changes.snapshot(str(root))["partial"])
        def bad_stats(root, args, write=False):
            if "--numstat" in args:
                return "invalid\0"
            return actual(root, args, write)
        with patch.object(changes, "required", side_effect=bad_stats):
            with self.assertRaisesRegex(ValueError, "Malformed Git statistics"):
                changes.status(str(root), [str(root)])

    def test_zero_exit_with_git_read_diagnostic_is_incomplete(self):
        root = self.repo("a")
        actual = changes.git
        def partial(root, args, write=False):
            if args[0] == "status":
                return 0, "", "warning: could not open directory"
            return actual(root, args, write)
        with patch.object(changes, "git", side_effect=partial):
            snap = changes.snapshot(str(root))
            self.assertTrue(snap["partial"])
            self.assertIn("could not open directory", snap["repos"][0]["error"])

    def test_diff_identity_partial_and_same_stats_changed_preview_refuse_before_write(self):
        root = self.repo("a")
        (root / "same.txt").write_text("alpha\n")
        snap = changes.snapshot(str(root))
        repo = dict(snap["repos"][0]); repo.pop("name")
        preview = changes.diff(str(root), str(root), "same.txt")
        self.assertEqual(preview["identity"], repo["identity"])
        self.assertEqual(preview["head"], repo["head"])
        self.assertFalse(preview["partial"])
        expected = {"folderIdentity": snap["folderIdentity"], "repoReceipt": repo["receipt"],
                    "diff": {"path": "same.txt", "receipt": preview["receipt"]}}
        (root / "same.txt").write_text("bravo\n")  # same line counts, different diff
        actual = changes.required
        def no_write(root, args, write=False):
            self.assertFalse(write, "stale commit must not stage or commit")
            return actual(root, args, write)
        with patch.object(changes, "required", side_effect=no_write):
            with self.assertRaisesRegex(ValueError, "Selected diff changed"):
                changes.commit(str(root), str(root), "Synthetic refusal", [], expected)
            expected.pop("diff")
            (root / "new.txt").write_text("new\n")
            with self.assertRaisesRegex(ValueError, "Repository changed"):
                changes.commit(str(root), str(root), "Synthetic refusal", [], expected)
        (root / "new.txt").write_text("x" * 4001)
        self.assertTrue(changes.diff(str(root), str(root), "new.txt")["partial"])
        self.assertEqual(self.git(root, "diff", "--cached", "--name-only"), "")

    def test_linked_worktree_receipt_differs_even_with_same_head_and_path(self):
        root = self.repo("source")
        work = self.folder / "worktree"
        self.git(root, "worktree", "add", "--detach", str(work))
        for p in (root, work):
            (p / "same.txt").write_text("same fixture\n")
        snap = changes.snapshot(str(self.folder))
        a, b = snap["repos"]
        self.assertEqual(a["head"], b["head"])
        self.assertNotEqual(a["identity"], b["identity"])
        self.assertEqual(a["files"], b["files"])
        self.assertFalse(snap["partial"])


if __name__ == "__main__":
    unittest.main()
