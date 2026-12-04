"""CI selects targeted work without silently escalating to full suites."""
import home_guard  # noqa: F401
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("check_scope", ROOT / ".github/check_scope.py")
scope = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scope)


class CheckScope(unittest.TestCase):
    def test_documentation_does_not_need_runtime_suites(self):
        for names in (["README.md"], ["docs/settings.md", "CHANGELOG.md"], ["docs/parity/tasks.md"]):
            with self.subTest(names=names):
                self.assertEqual(scope.classify(names), "docs")

    def test_agent_prompts_are_distinct_from_documentation(self):
        for names in (["templates/worker.md"], ["AGENTS.md"], ["mods/chat/AGENTS.md"],
                      ["docs/settings.md", "templates/feature.md"]):
            with self.subTest(names=names):
                self.assertEqual(scope.classify(names), "prompts")

    def test_runtime_mixed_unknown_and_empty_changes_stay_targeted(self):
        for names in ([], ["mods/chat/main.js"], ["test/test_install.py"], ["docs/fixture.js"],
                      [".github/workflows/check.yml"], ["bun.lock"], ["README.md", "core/tasks.js"],
                      ["templates/worker.json"], ["docs/image.png"]):
            with self.subTest(names=names):
                self.assertEqual(scope.classify(names), "code")

    def test_unusable_events_never_select_full_suites(self):
        cases = [("other", {}), ("pull_request", {}),
                 ("push", {"before": "0" * 40}), ("push", {"before": "--unsafe"})]
        with patch.object(scope.subprocess, "run") as run:
            for name, event in cases:
                with self.subTest(name=name, event=event):
                    self.assertEqual(scope.select(ROOT, name, event)[0], "code")
            run.assert_not_called()

    def test_missing_git_comparison_stays_targeted(self):
        with patch.object(scope.subprocess, "run", side_effect=subprocess.CalledProcessError(128, "git")):
            self.assertEqual(scope.select(ROOT, "push", {"before": "a" * 40})[:2], ("code", ""))

    def test_real_push_pr_and_rename_ranges(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)

            def git(*args):
                return subprocess.check_output(["git", "-C", folder, *args], stderr=subprocess.PIPE).decode().strip()

            git("init", "-q")
            (root / "README.md").write_text("before\n")
            (root / "runtime.js").write_text("runtime\n")
            git("add", ".")
            git("commit", "-qm", "base")
            base = git("rev-parse", "HEAD")
            (root / "README.md").write_text("after\n")
            git("commit", "-qam", "docs")
            self.assertEqual(scope.select(root, "push", {"before": base})[:2], ("docs", base))
            self.assertEqual(scope.select(root, "pull_request", {"pull_request": {"base": {"sha": base}}})[:2],
                             ("docs", base))
            git("update-ref", "refs/remotes/origin/main", base)
            self.assertEqual(scope.select(root, "workflow_dispatch", {"inputs": {"base": "main", "verification": "extended"}})[:2],
                             ("docs", base))
            (root / "docs").mkdir()
            (root / "runtime.js").rename(root / "docs/runtime.md")
            git("add", "-A")
            git("commit", "-qm", "move runtime into docs")
            self.assertEqual(scope.select(root, "push", {"before": base})[0], "code")


class TargetedPlans(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("targeted_checks", ROOT / ".github/targeted_checks.py")
        cls.targeted = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.targeted)

    def test_deleting_runtime_typescript_still_builds(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertTrue(self.targeted.plan(Path(folder), ["web/gone.ts"])[3])

    def test_related_tests_and_syntax_are_selected_without_full_discovery(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for name in ["test/test_widget.py", "bin/widget.py", "core/widget.js", "core/widget.test.js"]:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("# fixture" if path.suffix == ".py" else "// fixture")
            checks, python_tests, bun_tests, build = self.targeted.plan(root, ["bin/widget.py", "core/widget.js"])
            self.assertEqual(python_tests, ["test_widget"])
            self.assertEqual(bun_tests, ["core/widget.test.js"])
            self.assertTrue(build)
            self.assertEqual(checks, [("python", "bin/widget.py"), ("javascript", "core/widget.js")])

    def test_docs_never_build(self):
        self.assertEqual(self.targeted.plan(ROOT, ["docs/develop.md"]), ([], [], [], False))
