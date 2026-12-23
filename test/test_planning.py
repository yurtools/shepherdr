"""Planning decisions use the real owner-local task store and exact document bytes."""

import home_guard  # noqa: F401
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import test_herdr_task as fixtures

sys.path.insert(0, fixtures.BIN)
from herdr_task import archive, decisions, planning, proof, queues
REAL_AUTHOR = planning.author


class Planning(unittest.TestCase):
    run_cmd, add, task = fixtures.Scheduled.run_cmd, fixtures.Scheduled.add, fixtures.Scheduled.task

    def setUp(self):
        fixtures.Scheduled.setUp(self)
        self.settings = {"spec_approval": "ask", "approve": "ask", "review_rounds": 0, "proof": False}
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

    def test_plan_proof_is_required_and_exact_version_remains_valid(self):
        self.settings["proof"] = True
        ref = self.add("Plan", kind="plan", space="sp1")["ref"]
        self.publish(ref, "## Current plan")
        artifacts = []
        root = Path(self.tmp, "artifacts")
        with patch.object(proof, "ARTIFACTS", str(root)), patch.object(proof, "artifacts_of", lambda _: artifacts):
            with self.assertRaisesRegex(self.Fail, "Proof is required"):
                self.command("submit", ref, revision=1)
            self.assertEqual(self.task(ref)["state"], "todo")
            with self.store(write=False) as s:
                task = s.find(ref)
                identity = {"subject": proof.subject(s, task), "role": "assistant", "publisher": "t1"}
                key = s.key(task)
            path = root / "files" / "proof-1" / "v1"
            path.mkdir(parents=True)
            (path / "recipe.json").write_text('{}')
            artifacts.append({"id": "proof-1", "title": ref + ": Proof", "task": ref, "taskKey": key,
                              "at": 1, "version": 1, "files": ["recipe.json"],
                              "versions": [{"v": 1, "kind": "recipe", "publisher": "t1", "proofIdentity": identity}]})
            artifacts[0]["taskKey"] = "other#1"
            with self.assertRaisesRegex(self.Fail, "another task"):
                self.command("submit", ref, revision=1, proof="proof-1")
            artifacts[0]["taskKey"] = key
            identity["role"] = "reviewer"
            with self.assertRaisesRegex(self.Fail, "stale"):
                self.command("submit", ref, revision=1, proof="proof-1")
            identity["role"] = "assistant"
            self.command("submit", ref, revision=1, proof="proof-1")
            token = self.token(ref)
            self.command("submit", ref, revision=1, proof="proof-1")
            self.assertEqual(token, self.token(ref))
            artifacts[0]["version"] = 2
            with self.assertRaisesRegex(self.Fail, "stale"):
                self.accept(ref, token)
            self.assertEqual(self.task(ref)["state"], "ready")
            artifacts[0]["version"] = 1
            self.assertFalse(self.accept(ref, token)["replayed"])
            self.assertTrue(self.accept(ref, token)["replayed"])

    def test_revised_plan_refuses_previous_revision_proof(self):
        self.settings['proof'] = True
        ref = self.add('Plan', kind='plan', space='sp1')['ref']
        self.publish(ref, 'First revision')
        root = Path(self.tmp, 'artifacts')
        with self.store(write=False) as s:
            identity = {'subject': proof.subject(s, s.find(ref)), 'role': 'assistant', 'publisher': 't1'}
        path = root / 'files' / 'proof-1' / 'v1'
        path.mkdir(parents=True)
        (path / 'recipe.json').write_text('{}')
        artifact = {'id': 'proof-1', 'title': ref + ': Proof', 'task': ref, 'at': 1, 'version': 1,
                    'files': ['recipe.json'], 'versions': [{'v': 1, 'kind': 'recipe', 'publisher': 't1',
                    'proofIdentity': identity}]}
        with patch.object(proof, 'ARTIFACTS', str(root)), patch.object(proof, 'artifacts_of', return_value=[artifact]):
            self.publish(ref, 'Second revision')
            with self.assertRaisesRegex(self.Fail, 'stale'):
                self.command('submit', ref, revision=2, proof='proof-1')
            self.assertNotEqual(self.task(ref)['state'], 'ready')

    def test_identity_query_uses_plan_authority(self):
        ref = self.add("Plan", kind="plan", space="sp1")["ref"]
        self.publish(ref, "## Plan")
        assistant = {"address": "t1", "state": "live", "labels": {}}
        with patch.object(planning, "author", REAL_AUTHOR), patch.object(planning, "caller", return_value=("t1", assistant)), \
                patch.object(planning, "assistant_for", return_value=True), patch.dict(os.environ, {"HC_TERMINAL_ID": "t1"}):
            result = self.run_cmd(proof.cmd_identity, id=ref)
            self.assertEqual(result["role"], "assistant")
            self.assertEqual(result["subject"]["revision"], 1)
        with self.store() as s:
            task = s.find(ref)
            task["agents"] = [{"address": "t2"}]
            key = s.key(task)
            s.dirty = True
        planner = {"address": "t2", "state": "live", "labels": {"herdr.task": key, "herdr.task.space": "sp1", "herdr.role": "planner"}}
        with patch.object(planning, "author", REAL_AUTHOR), patch.object(planning, "caller", return_value=("t2", planner)), \
                patch.object(planning, "assistant_for", return_value=False), patch.dict(os.environ, {"HC_TERMINAL_ID": "t2"}):
            self.assertEqual(self.run_cmd(proof.cmd_identity, id=ref)["role"], "planner")
        planner["labels"]["herdr.role"] = "reviewer"
        with patch.object(planning, "author", REAL_AUTHOR), patch.object(planning, "caller", return_value=("t2", planner)), \
                patch.object(planning, "assistant_for", return_value=False), patch.dict(os.environ, {"HC_TERMINAL_ID": "t2"}):
            with self.assertRaisesRegex(self.Fail, "recorded task author"):
                self.run_cmd(proof.cmd_identity, id=ref)

    def test_automatic_plan_approval_requires_current_proof(self):
        self.settings.update(proof=True, approve='auto')
        ref = self.add('Plan', kind='plan', space='sp1')['ref']
        self.publish(ref, '## Plan')
        artifacts = []
        root = Path(self.tmp, 'artifacts')
        with patch.object(proof, 'ARTIFACTS', str(root)), patch.object(proof, 'artifacts_of', lambda _: artifacts):
            with self.assertRaisesRegex(self.Fail, 'Proof is required'):
                self.command('submit', ref, revision=1)
            self.assertNotEqual(self.task(ref)['state'], 'done')
            with self.store(write=False) as s:
                t = s.find(ref)
                receipt = {'subject': proof.subject(s, t), 'role': 'assistant', 'publisher': 't1'}
            path = root / 'files' / 'proof-1' / 'v1'
            path.mkdir(parents=True)
            (path / 'recipe.json').write_text('{}')
            artifacts.append({'id': 'proof-1', 'title': ref + ': Proof', 'task': ref, 'at': 1, 'version': 1,
                              'files': ['recipe.json'], 'versions': [{'v': 1, 'kind': 'recipe',
                              'publisher': 't1', 'proofIdentity': receipt}]})
            result = self.command('submit', ref, revision=1, proof='proof-1')
            self.assertEqual(result['approval']['source'], 'setting')
            self.assertEqual(self.task(ref)['state'], 'done')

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

    def test_approved_replacement_spec_retires_open_plans_and_preserves_worker_holds(self):
        self.settings.update(spec_approval="ready", approve="auto")
        spec = self.add("Spec", kind="spec", space="sp1")["ref"]
        self.publish(spec, "## Original scope")
        self.command("submit", spec, revision=1)
        original = self.add("Approved plan", kind="plan", spec=spec, space="sp1")["ref"]
        self.publish(original, "## Approved assignment")
        self.command("submit", original, revision=1)
        worker = self.add("Worker", plan=original, space="sp1")["ref"]

        self.settings["approve"] = "ask"
        draft = self.add("Draft", kind="plan", revises=original, spec=spec, affects=worker, space="sp1")["ref"]
        self.publish(draft, "## Draft revision")
        ready = self.add("Ready plan", kind="plan", spec=spec, space="sp1")["ref"]
        self.publish(ready, "## Submitted revision")
        self.command("submit", ready, revision=1)
        token = self.token(ready)
        after = self.add("Waiting after the plan", after=ready, space="sp1")["ref"]
        unrelated = self.add("Unrelated plan", kind="plan", space="sp2")["ref"]

        self.settings["spec_approval"] = "ask"
        revised = self.add("Replacement spec", kind="spec", revises=spec, space="sp1")["ref"]
        self.publish(revised, "## Changed scope")
        self.command("submit", revised, revision=1)
        self.assertEqual(self.task(ready)["state"], "ready")
        self.accept(revised, self.token(revised))

        for ref, markdown in [(draft, "## Draft revision"), (ready, "## Submitted revision")]:
            task = self.task(ref)
            with self.store(write=False) as s:
                key = s.key(task)
            document = self.command("show", ref, task_key=key)
            self.assertTrue(task["archived"])
            self.assertEqual(document["phase"], "superseded")
            self.assertEqual(document["spec_superseded_by"]["ref"], revised)
            self.assertEqual(document["body"], markdown)
            self.assertNotIn("decision", document)
            self.assertNotIn("accept_receipt", task)
        with self.assertRaisesRegex(self.Fail, "no longer Ready"):
            self.accept(ready, token)
        self.assertEqual(self.command("show", original)["phase"], "approved")
        self.assertEqual(self.command("show", unrelated)["phase"], "draft")
        with self.store(write=False) as s:
            self.assertEqual(queues.waiting_for(s, s.find(after)), [s.find(ready)["id"]])
            self.assertEqual(queues.dependency_state(s.find(ready)), "superseded")
            with self.assertRaisesRegex(self.Fail, "held for revised plan"):
                planning.check_start(s, s.find(worker))

        self.settings["approve"] = "auto"
        other = self.add("Plan without revised spec", kind="plan", space="sp1")["ref"]
        self.publish(other, "## Other scope")
        self.command("submit", other, revision=1)
        with self.assertRaisesRegex(self.Fail, "replacement spec"):
            self.command("rebrief", worker, plan=other, prompt="Other assignment")
        replacement = self.add("Plan for replacement spec", kind="plan", spec=revised, space="sp1")["ref"]
        self.publish(replacement, "## Revised assignment")
        self.command("submit", replacement, revision=1)
        self.command("rebrief", worker, plan=replacement, prompt="Use the revised assignment")
        self.assertEqual(self.task(worker)["planning"]["parent_plan"]["ref"], replacement)
        self.assertNotIn("hold", self.task(worker)["planning"])

    def test_archive_pass_reconciles_legacy_draft_even_with_auto_archive_disabled(self):
        self.settings["spec_approval"] = "ready"
        spec = self.add("Spec", kind="spec", space="sp1")["ref"]
        self.publish(spec, "## Original scope")
        self.command("submit", spec, revision=1)
        draft = self.add("Old plan", kind="plan", space="sp1", spec=spec)["ref"]
        self.publish(draft, "## First draft")
        self.command("submit", draft, revision=1)
        self.publish(draft, "## Revised draft")
        revised = self.add("Replacement spec", kind="spec", revises=spec, space="sp1")["ref"]
        self.publish(revised, "## Changed scope")
        with patch.object(planning, "retire_superseded_plans"):
            self.command("submit", revised, revision=1)
        self.assertEqual(self.task(draft)["state"], "running")

        with self.store(write=False) as s:
            key = s.key(s.find(draft))
        with patch.object(archive, "settings_for", return_value={"tasks": {"archive_after": "off"}}), \
                patch.object(archive, "busy_task_keys", return_value={key}):
            archive.archive_pass({}, self.folder)
            retired = self.task(draft)
            archive.archive_pass({}, self.folder)
            self.assertEqual(self.task(draft), retired)
        self.assertTrue(retired["archived"])
        self.assertEqual(self.command("show", draft, revision=1)["body"], "## First draft")
        view = self.command("show", draft, revision=2, task_key=key)
        self.assertEqual(view["body"], "## Revised draft")
        self.assertEqual(view["phase"], "superseded")
        self.assertNotIn("decision", view)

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
