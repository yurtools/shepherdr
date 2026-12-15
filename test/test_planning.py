"""Planning decisions use the real owner-local task store and exact document bytes."""

import home_guard  # noqa: F401
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import test_herdr_task as fixtures

sys.path.insert(0, fixtures.BIN)
from herdr_task import decisions, planning, proof


class Planning(unittest.TestCase):
    run_cmd, add, task = fixtures.Scheduled.run_cmd, fixtures.Scheduled.add, fixtures.Scheduled.task

    def setUp(self):
        fixtures.Scheduled.setUp(self)
        self.settings = {"spec_approval": "ask", "approve": "ask", "review_rounds": 0}
        self.mode = "assistant"
        overrides = (
            patch.object(planning, "STORE", self.store_mod.STORE),
            patch.object(planning, "author", lambda *_: self.mode),
            patch.object(planning, "require_assistant", lambda _: None),
            patch.object(planning, "settings_for", lambda *_: {"planning": self.settings, "tasks": {"plan_review_rounds": 0}}),
        )
        for override in overrides:
            override.start()
            self.addCleanup(override.stop)

    def store(self, write=True):
        return self.store_mod.Store(self.store_mod.locate(self.folder), write=write)

    def command(self, action, ref, **kwargs):
        return self.run_cmd(planning.cmd_planning, id=ref, planning_action=action, **kwargs)

    def publish(self, ref, body):
        path = Path(self.tmp) / "revision.md"
        path.write_text(body, encoding="utf-8")
        return self.command("publish", ref, file=str(path))

    def token(self, ref):
        with self.store(write=False) as s:
            return decisions.decision(s, s.find(ref))["decision_token"]

    def accept(self, ref, token):
        return self.run_cmd(self.commands.cmd_accept, id=ref, expect=token)

    def test_spec_accepts_exact_revision_and_retries_once(self):
        ref = self.add("Spec", kind="spec", space="sp1", request="user-action")["ref"]
        self.assertEqual(self.add("Spec", kind="spec", space="sp1", request="user-action")["ref"], ref)
        self.publish(ref, "## First spec")
        self.command("submit", ref, revision=1)
        outdated = self.token(ref)
        self.publish(ref, "## Revised spec")
        self.command("submit", ref, revision=2)
        with self.assertRaisesRegex(self.Fail, "revision changed"):
            self.accept(ref, outdated)
        expected = self.token(ref)
        self.assertFalse(self.accept(ref, expected)["replayed"])
        self.assertTrue(self.accept(ref, expected)["replayed"])
        with self.store(write=False) as s:
            evidence = proof.evidence(s, s.find(ref))
        self.assertEqual(evidence["planning"]["body"], "## Revised spec")
        self.assertEqual(evidence["planning"]["approval"]["source"], "user")
        self.assertEqual(self.command("show", ref, revision=1)["body"], "## First spec")
        self.assertNotIn("## Revised spec", Path(self.store().path).read_text())

    def test_plan_viewer_can_accept_only_the_latest_ready_revision(self):
        ref = self.add("Plan", kind="plan", space="sp1")["ref"]
        with self.store(write=False) as s:
            key = s.key(s.find(ref))

        self.publish(ref, "## First plan")
        self.command("submit", ref, revision=1)
        first = self.command("show", ref, revision=1, task_key=key)
        self.assertEqual(first["decision"]["decision_token"], self.token(ref))

        self.publish(ref, "## Revised plan")
        self.command("submit", ref, revision=2)
        historical = self.command("show", ref, revision=1, task_key=key)
        self.assertEqual(historical["body"], "## First plan")
        self.assertNotIn("decision", historical)
        with self.assertRaisesRegex(self.Fail, "revision changed"):
            self.accept(ref, first["decision"]["decision_token"])

        current = self.command("show", ref, revision=2, task_key=key)
        self.assertFalse(self.accept(ref, current["decision"]["decision_token"])["replayed"])
        approved = self.command("show", ref, revision=2, task_key=key)
        self.assertEqual(approved["phase"], "approved")
        self.assertNotIn("decision", approved)

    def test_plan_waits_for_spec_and_configured_review(self):
        self.settings.update(spec_approval="ready", approve="auto", review_rounds=1)
        spec = self.add("Spec", kind="spec", space="sp1")["ref"]
        self.publish(spec, "## Agreed scope")
        with self.assertRaisesRegex(self.Fail, "current approved spec"):
            self.add("Plan", kind="plan", spec=spec, space="sp1")
        self.assertEqual(self.command("submit", spec, revision=1)["approval"]["source"], "setting")
        plan = self.add("Plan", kind="plan", spec=spec, space="sp1")["ref"]
        row = self.publish(plan, "## Design")
        self.assertEqual(self.command("submit", plan, revision=1)["phase"], "submitted")
        self.assertNotEqual(self.task(plan)["state"], "done")
        with self.store() as s:
            task = s.find(plan)
            with self.assertRaisesRegex(self.Fail, "exact revision"):
                planning.record_review(s, task, 1, "proceed", "Check passed", source="reviewer", digest="old")
            planning.record_review(s, task, 1, "proceed", "Check passed", source="reviewer", digest=row["digest"])
        result = self.command("submit", plan, revision=1)
        self.assertEqual(result["approval"]["source"], "setting")
        self.assertEqual(result["spec"]["ref"], spec)

    def test_read_only_feature_inventory_can_include_archived_documents(self):
        self.settings.update(spec_approval="ready", approve="auto")
        spec = self.add("Spec", kind="spec", space="sp1")["ref"]
        self.publish(spec, "## Agreed scope")
        self.command("submit", spec, revision=1)
        plan = self.add("Plan", kind="plan", spec=spec, space="sp1")["ref"]
        self.publish(plan, "## Assignments")
        self.command("submit", plan, revision=1)
        ordinary = self.add("Ordinary", space="sp1")["ref"]
        with self.store() as s:
            for ref in (spec, plan, ordinary):
                s.find(ref).update(state="done", archived=300)
            s.dirty = True
        refs = lambda **options: {r["ref"] for r in self.run_cmd(self.commands.cmd_list, all=False,
                                  archived=False, read_only=True, **options)["tasks"]}
        self.assertEqual(refs(), set())
        self.assertEqual(refs(include_archived_documents=True), {spec, plan})

    def test_replan_holds_only_affected_implementation_and_requires_new_local_plan(self):
        self.settings["approve"] = "auto"
        plan = self.add("Plan", kind="plan", space="sp1")["ref"]
        self.publish(plan, "## Original plan")
        self.command("submit", plan, revision=1)
        affected = self.add("Affected", plan=plan, space="sp1")["ref"]
        independent = self.add("Independent", plan=plan, space="sp1")["ref"]
        self.publish(affected, "Plan A")
        revised = self.add("Replan", kind="plan", revises=plan, affects=affected, space="sp1")["ref"]
        with self.store() as s:
            with self.assertRaisesRegex(self.Fail, "held for revised plan"):
                planning.check_start(s, s.find(affected))
            planning.check_start(s, s.find(independent))
        self.publish(revised, "## Revised plan")
        self.command("submit", revised, revision=1)
        with self.assertRaisesRegex(self.Fail, "already been approved"):
            self.command("abandon", revised, reason="Use the original")
        self.command("rebrief", affected, plan=revised, prompt="Use new plan")
        with self.store() as s:
            with self.assertRaisesRegex(self.Fail, "Publish this Worker's execution plan"):
                planning.check_worker_ready(s, s.find(affected))
        self.assertEqual(self.publish(affected, "Plan A")["revision"], 2)
        self.assertEqual([row["ref"] for row in self.command("status", revised)["tasks"]], [affected])

    def test_abandon_restores_only_matching_holds_under_current_approval(self):
        self.settings["approve"] = "auto"
        plan = self.add("Original", kind="plan", space="sp1")["ref"]
        self.publish(plan, "## Original decision")
        self.command("submit", plan, revision=1)
        held = self.add("Affected", plan=plan, space="sp1")["ref"]
        other = self.add("Other work", plan=plan, space="sp1")["ref"]
        replacement = self.add("Replacement", kind="plan", revises=plan, affects=held, space="sp1")["ref"]
        self.publish(replacement, "## Replacement proposal")
        with self.store() as s:
            # Simulate an unrelated persisted hold in the same task list.
            s.find(other)["planning"]["hold"] = {"id": 99, "ref": "APP-99"}
            s.dirty = True
        result = self.command("abandon", replacement, reason="The original decision holds")
        self.assertEqual(result["phase"], "abandoned")
        self.assertIsNone(result["approval"])
        self.assertIn("already abandoned", self.command("abandon", replacement, reason="retry")["message"])
        self.assertEqual(self.command("show", replacement)["body"], "## Replacement proposal")
        self.assertNotIn("accept_receipt", self.task(replacement))
        with self.store(write=False) as s:
            planning.check_start(s, s.find(held))
            with self.assertRaisesRegex(self.Fail, "APP-99"):
                planning.check_start(s, s.find(other))


if __name__ == "__main__":
    unittest.main()
