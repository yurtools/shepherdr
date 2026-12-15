"""Task scratch ownership, injected environment, and detached process cleanup."""

import home_guard  # noqa: F401
import os
from pathlib import Path
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mods/tasks/bin"))
from herdr_task import launch, settings, task_scratch


class TaskScratch(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.task = {"id": 17, "state": "running"}
        self.store = SimpleNamespace(
            loc={"folder": str(self.root / "Chess App")}, dirty=False,
            key=lambda task: f"fixture#{task['id']}", ref=lambda task: f"BOX-{task['id']}",
            save=mock.MagicMock(),
        )
        self.config = {
            "everywhere": {"storage": {"temp_folder": str(self.root / "global")}},
            "spaces": {"chess": {"storage": {"temp_folder": str(self.root / "override with spaces")}}},
        }
        patcher = mock.patch.object(settings, "read_settings", return_value=self.config)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_inheritance_workspace_override_and_task_identity_survive_settings_edits(self):
        self.assertEqual(task_scratch.root_for(self.store, "other"), self.root / "global")
        path = task_scratch.prepare(self.store, self.task, "chess")
        self.assertEqual(path.parent, self.root / "override with spaces" / "Chess-App")
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o700)
        self.store.save.assert_called_once_with(durable=True)
        self.config["spaces"].clear()
        self.assertEqual(task_scratch.prepare(self.store, self.task, "chess"), path)
        other = task_scratch.prepare(self.store, {"id": 18}, "chess")
        self.assertEqual(other.parent, self.root / "global" / "Chess-App")

    def test_worker_gets_three_env_variables_and_reviewer_gets_own_scratch(self):
        worker = task_scratch.prepare(self.store, self.task, "chess")
        with mock.patch.dict(os.environ, {"SHELL": "/bin/bash"}):
            command = launch.in_shell([sys.executable, "-c", "import os; print(os.getenv('TMPDIR'), os.getenv('TEMP'), os.getenv('TMP'), sep='\\n')"], worker)
        self.assertEqual(subprocess.run(command, input="", text=True, capture_output=True, timeout=5,
                                        check=True).stdout.splitlines(), [str(worker)] * 3)
        first, second = task_scratch.review_dir(worker), task_scratch.review_dir(worker)
        self.assertEqual(first.parent, worker)
        self.assertEqual(second.parent, worker)
        self.assertNotEqual(first, second)

    @unittest.skipUnless(sys.platform.startswith("linux"), "tests detached process environment under /proc")
    def test_done_cleanup_waits_for_detached_process_and_keeps_neighbor(self):
        path = task_scratch.prepare(self.store, self.task, "chess")
        review = task_scratch.review_dir(path)
        (path / "fixture.log").write_text("disposable")
        other = path.with_name("existing-data")
        other.mkdir()
        (other / "keep").write_text("evidence")
        self.task["state"] = "done"
        report = {}
        command = task_scratch.command(
            [sys.executable, "-c", "import sys; print('ready', flush=True); sys.stdin.read()"], review)
        with subprocess.Popen(command, start_new_session=True, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as detached:
            self.assertEqual(detached.stdout.readline(), "ready\n")
            with mock.patch.object(task_scratch, "hc_json", return_value={"terminals": []}):
                task_scratch.clean_done(self.store, self.task, report)
                self.assertTrue(path.is_dir())
                detached.communicate(timeout=5)
                self.task["scratch"].pop("check_after")
                task_scratch.clean_done(self.store, self.task, report)
        self.assertFalse(path.exists())
        self.assertEqual((other / "keep").read_text(), "evidence")
        self.assertEqual(report, {"scratch_removed": ["BOX-17"]})

    def test_cleanup_rejects_live_inventory_unavailability_and_replaced_directory(self):
        path = task_scratch.prepare(self.store, self.task, "chess")
        self.task["state"] = "done"
        for terminals in (None, {"terminals": [{"state": "live"}]}):
            with mock.patch.object(task_scratch, "hc_json", return_value=terminals):
                task_scratch.clean_done(self.store, self.task, {})
            self.assertTrue(path.is_dir())
            self.task["scratch"].pop("check_after")
        path.rename(path.with_name(path.name + "-original"))
        path.mkdir(mode=0o700)
        with mock.patch.object(task_scratch, "hc_json", return_value={"terminals": []}):
            task_scratch.clean_done(self.store, self.task, {})
        self.assertTrue(path.is_dir())
        self.assertIn("scratch", self.task)
