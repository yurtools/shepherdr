"""An assigned Agent Profile is shared by task launch and approval evaluation."""
import home_guard  # noqa: F401
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mods/tasks/bin"))
from herdr_task import approvals, assistant_settings, settings
from herdr_task.base import Fail


class RoleProfiles(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="role-profiles-")
        self.addCleanup(scratch.cleanup)
        self.file = Path(scratch.name) / "settings.json"
        self.folder = Path(scratch.name) / "project"
        self.folder.mkdir()
        self.store = SimpleNamespace(loc={"folder": str(self.folder)})
        self.cfg = {
            "here": "peer",
            "everywhere": {
                "roleProfile": "general",
                "coordinator": {"agent": "claude", "model": "old-coordinator"},
                "worker": {"agent": "claude", "model": "old-worker"},
                "backup": {"agent": "off"},
                "approvals": {"mode": "codex-review", "policy": "legacy policy"},
            },
            "machines": {"peer": {"worker": {"agent": "claude", "model": "wrong-machine"}}},
            "spaces": {
                "first": {"folder": str(self.folder), "instructions": {"worker": "local prompt"}},
                "second": {"folder": str(self.folder), "worker": {"agent": "claude", "model": "wrong-space"}},
                "special": {"folder": str(self.folder), "roleProfile": "review-first"},
            },
            "roleProfiles": {
                "general": {"name": "General", "roles": {
                    "coordinator": {"agent": "codex", "model": "assistant-model"},
                    "feature": None,
                    "worker": {"agent": "codex", "model": "worker-model"},
                    "reviewer": {"agent": "claude", "model": "reviewer-model"},
                }, "approvals": {"mode": "manual", "worker": "assistant", "policy": "profile policy"}},
                "review-first": {"name": "Review first", "roles": {
                    "coordinator": {"agent": "claude", "model": "special-assistant"},
                    "feature": None, "worker": None, "reviewer": None,
                }, "approvals": {}},
            },
        }
        for patch in (mock.patch.object(settings, "SETTINGS", str(self.file)),
                      mock.patch.dict(os.environ, {"HERDR_TASK_SETTINGS": str(self.file)})):
            patch.start()
            self.addCleanup(patch.stop)
        self.save()

    def save(self):
        self.file.write_text(json.dumps(self.cfg))

    def test_shared_profile_flows_to_new_worker_commands_and_preserves_task_overrides(self):
        for space in ("first", "second"):
            self.assertIn("worker-model", settings.worker_argv(self.store, {"space": space}))
        self.cfg["roleProfiles"]["general"]["roles"]["worker"]["model"] = "upgraded-model"
        self.save()
        for space in ("first", "second"):
            self.assertIn("upgraded-model", settings.worker_argv(self.store, {"space": space}))
        self.assertIn("task-model", settings.worker_argv(self.store, {"space": "first", "model": "task-model"}))
        self.assertIn("special-assistant", settings.worker_argv(self.store, {"space": "special"}))

    def test_profile_clears_old_role_values_and_retains_scoped_instructions(self):
        config = settings.settings_for(self.store, "peer/first")
        self.assertEqual(config["coordinator"]["model"], "assistant-model")
        self.assertIsNone(config.get("feature"))
        self.assertEqual(config["reviewer"]["model"], "reviewer-model")
        self.assertEqual(config["backup"], {"agent": "off"})
        _, _, scope = settings.settings_layers(self.store, "first")
        self.assertEqual(scope["instructions"], {"worker": "local prompt"})
        self.assertEqual(assistant_settings.resolve(assistant_settings.layers(self.cfg, "first"))["worker"], config["worker"])

    def test_hook_uses_profile_approval_modes_and_preserves_explicit_overrides(self):
        ctx = {"space": "first", "role": "worker", "task": "fixture-task", "account": "fixture-account"}
        empty = lambda _file, default: default
        selected = approvals.settings(ctx, empty)
        self.assertEqual(selected["mode"], "assistant")
        self.assertEqual(selected["policy"], "profile policy")
        self.assertEqual(approvals.settings({**ctx, "space": "special"}, empty)["mode"], "manual")
        self.assertEqual(approvals.settings({**ctx, "task_mode": "rules"}, empty)["mode"], "rules")

        def session_override(_file, _default):
            return {approvals.session_key(ctx): {"mode": "manual", "expires": time.time() + 60}}

        self.assertEqual(approvals.settings(ctx, session_override)["mode"], "manual")

    def test_missing_profile_blocks_launch_and_leaves_permission_decision_with_the_person(self):
        self.cfg["spaces"]["first"]["roleProfile"] = "deleted"
        self.save()
        ctx = {"space": "first", "role": "worker"}
        with self.assertRaisesRegex(Fail, "assigned Agent Profile"):
            settings.worker_argv(self.store, {"space": "first"})
        self.assertTrue(approvals.settings(ctx)["_read_error"])
        with self.assertRaisesRegex(Fail, "assigned Agent Profile"):
            approvals.launch_argv(["codex"], "first", "worker", str(self.folder))

    def test_invalid_profile_approval_mode_never_falls_back_to_defaults(self):
        self.cfg["roleProfiles"]["general"]["approvals"]["mode"] = "unsupported"
        self.save()
        with self.assertRaisesRegex(Fail, "assigned Agent Profile"):
            settings.worker_argv(self.store, {"space": "first"})
        self.assertTrue(approvals.settings({"space": "first", "role": "worker"})["_read_error"])

    def test_legacy_settings_keep_existing_precedence_without_assignments(self):
        del self.cfg["everywhere"]["roleProfile"]
        self.save()
        self.assertIn("wrong-machine", settings.worker_argv(self.store, {"space": "first"}))
        self.assertIn("wrong-space", settings.worker_argv(self.store, {"space": "second"}))
        self.assertEqual(approvals.settings({"space": "first", "role": "worker"}, lambda _, default: default)["mode"], "codex-review")


if __name__ == "__main__":
    unittest.main()
