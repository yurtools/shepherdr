"""Planner account selection and review handoff with an isolated task store."""

import home_guard  # noqa: F401
import hashlib
import json
from pathlib import Path
import shlex
import unittest
from unittest.mock import patch

import test_review_attempts as reviews
from herdr_task import base, launch, planning, sandbox, settings, store, templates


class PlannerRole(unittest.TestCase):
    git, hc, task = reviews.ReviewAttempts.git, reviews.ReviewAttempts.hc, reviews.ReviewAttempts.task
    args, actions = reviews.ReviewAttempts.args, reviews.ReviewAttempts.actions
    helper, done, stopped = reviews.ReviewAttempts.helper, reviews.ReviewAttempts.done, reviews.ReviewAttempts.stopped
    start, check, finish = reviews.ReviewAttempts.start, reviews.ReviewAttempts.check, reviews.ReviewAttempts.finish

    def setUp(self):
        reviews.ReviewAttempts.setUp(self)
        app = self.root / "app"
        (app / "data").mkdir(parents=True)
        roles = ("assistant", "planner", "worker", "reviewer")
        self.homes = {role: self.root / f"{role} account" for role in roles}
        for home in self.homes.values():
            home.mkdir()
        self.manifest = app / "data/agent-profiles.json"
        self.manifest.write_text(json.dumps({"profiles": [
            {"id": role, "agent": "codex", "home": str(home)} for role, home in self.homes.items()
        ]}), encoding="utf-8")
        self.config_path = self.root / "settings.json"
        self.config = {
            "everywhere": {
                "coordinator": self.pick("assistant"),
                "planner": self.pick("planner"),
                "planning": {"approve": "auto", "review_rounds": 1, "must_fix": "blocker", "proof": False},
                "tasks": {"review_rounds": 2, "proof": True, "plan_review_rounds": 1},
            },
            "spaces": {"sp1": {"folder": str(self.repo), "worker": self.pick("worker"),
                                "reviewer": self.pick("reviewer"),
                                "instructions": {"planner": "Fixture planning instruction.",
                                                 "reviewer": "Fixture reviewer instruction."},
                                "tooling": [{"name": "Review testing", "path": "/guides/review/SKILL.md",
                                             "roles": ["reviewer"]}]}},
        }
        self.save_settings()
        template_dir = self.root / "templates"
        template_dir.mkdir()
        for filename in ("planner.md", "worker.md", "reviewer.md"):
            (template_dir / filename).write_bytes((reviews.ROOT / "templates" / filename).read_bytes())
        for override in (
            patch.dict("os.environ", {"HERDR_APP_HOME": str(app)}),
            patch.object(settings, "SETTINGS", str(self.config_path)),
            patch.object(templates, "TEMPLATES", str(template_dir)),
            patch.object(planning, "STORE", str(self.tasks)),
            patch.object(base, "hc_json", lambda *argv: self.hc(*argv)[1]),
            patch.object(sandbox, "check", return_value=None),
        ):
            override.start()
            self.addCleanup(override.stop)

    def pick(self, role):
        return {"agent": "codex", "profile": role, "model": f"{role}-model", "effort": "high"}

    def save_settings(self):
        self.config_path.write_text(json.dumps(self.config), encoding="utf-8")

    def task_store(self):
        return store.Store(store.locate(str(self.repo)))

    def planner_task(self, s):
        task = s.find(self.ref)
        task.update(kind="plan", mode="here", worktree=None)
        task.pop("brief_review", None)
        task.pop("brief_reviewer", None)
        task["planning"] = {"policy": planning.policy_for(s, task), "revisions": [], "reviews": []}
        argv = settings.worker_argv(s, task)
        task["agents"][0].update(agent="codex", argv=argv)
        self.worker.update(cwd=str(self.repo), foreground={"name": "codex", "pid": 111})
        self.worker["labels"].update({"herdr.agent": "codex", "herdr.task.kind": "plan"})
        s.dirty = True
        return task

    def test_selected_planner_launch_account_and_resume_do_not_use_worker_settings(self):
        with self.task_store() as s:
            worker = s.find(self.ref)
            worker_argv = settings.worker_argv(s, worker)
            planner = self.planner_task(s)
            planner_argv = settings.worker_argv(s, planner)
            self.assertEqual(settings.codex_home(worker_argv), str(self.homes["worker"]))
            self.assertEqual(settings.codex_home(planner_argv), str(self.homes["planner"]))
            self.assertIn("planner-model", planner_argv)
            self.assertIn('model_reasoning_effort="high"', planner_argv)
            resumed = launch.resume_argv(planner_argv, "fixture-saved-session")
            self.assertEqual(settings.codex_home(resumed), str(self.homes["planner"]))
            self.assertIn("fixture-saved-session", resumed)
            self.config["spaces"]["sp1"]["planner"] = {"agent": "codex", "profile": "missing"}
            self.save_settings()
            with self.assertRaisesRegex(base.Fail, "unavailable"):
                settings.worker_argv(s, planner)

    def test_planner_brief_keeps_captured_policy_and_shared_reviewer(self):
        with self.task_store() as s:
            worker = s.find(self.ref)
            worker["planning"] = {"policy": planning.policy_for(s, worker)}
            worker_rows = {row["label"]: row["value"] for row in settings.task_settings(s, worker)}
            worker_brief = launch.brief(s, worker)
            planner = self.planner_task(s)

            self.config["everywhere"]["planning"].update(approve="ask", review_rounds=0, proof=True)
            self.save_settings()
            planner_rows = {row["label"]: row["value"] for row in settings.task_settings(s, planner)}
            planner_brief = launch.brief(s, planner)

            self.assertEqual(planner_rows["Approve plan"], "auto")
            self.assertEqual(planner_rows["Review rounds"], 1)
            self.assertEqual(planner_rows["Must fix"], "blocker")
            self.assertFalse(planner_rows["Proof"])
            self.assertEqual(planner_rows["Reviewer"]["profile"], worker_rows["Reviewer"]["profile"])
            self.assertIn("Fixture planning instruction.", planner_brief)
            self.assertIn("/tooling/shepherdr/SKILL.md", planner_brief)
            self.assertIn("/tooling/shepherdr/SKILL.md", worker_brief)
            self.assertNotIn("/guides/review/SKILL.md", planner_brief)
            self.assertIn("planning submit", planner_brief)
            self.assertIn("--decision <proceed|revise>", planner_brief)
            self.assertIn("planning publish", worker_brief)
            self.assertIn("Worker plan review", worker_brief)
            self.assertNotIn("Approve plan", worker_brief)

    def test_assigned_role_profile_accepts_existing_shape_and_resolves_planner_choice(self):
        roles = {role: None for role in settings.EXISTING_PROFILE_ROLES}
        self.config["roleProfiles"] = {"roles": {"name": "Space roles", "roles": roles, "approvals": {}}}
        self.config["spaces"]["sp1"]["roleProfile"] = "roles"
        self.save_settings()
        with self.task_store() as s:
            task = self.planner_task(s)
            self.assertEqual(settings.worker_pick(s, task)["profile"], "planner")
            roles["planner"] = self.pick("reviewer")
            self.save_settings()
            self.assertEqual(settings.worker_pick(s, task)["profile"], "reviewer")

    def test_submitted_plan_launches_same_reviewer_on_exact_document(self):
        body = b"## Design\nReuse the observed readiness check."
        with self.task_store() as s:
            worker = s.find(self.ref)
            worker_reviewer = next(row["value"] for row in settings.task_settings(s, worker) if row["label"] == "Reviewer")
            task = self.planner_task(s)
            spec = s.new("Fixture scope", mode="here")
            spec.update(kind="spec", space=task["space"], state="done")
            spec_body = b"## Approved scope\nPreserve the real deployment check."
            spec_digest = hashlib.sha256(spec_body).hexdigest()
            planning.save_body(spec_digest, spec_body)
            spec["planning"] = {"approval": {"revision": 1, "digest": spec_digest}}
            task["planning"]["spec"] = planning.approved_link(s, task, s.ref(spec), "spec")
            spec_ref = s.ref(spec)
            launch.brief(s, task)
            planner_reviewer = task["brief_reviewer"]
            task["agents"][0]["brief_reviewer"] = planner_reviewer
            planning.publish(s, task, body)
            self.assertIn("waiting for its configured Reviewer", planning.submit(s, task, 1))
            subject = planning.review_subject(task, 1)

        attempt = self.start()
        argv, = self.actions("run")
        launched = list(argv[argv.index("--") + 1:-1])
        self.assertEqual(launched, shlex.split(planner_reviewer["command"]))
        for field in ("agent", "profile", "model", "effort"):
            self.assertEqual(planner_reviewer[field], worker_reviewer[field])
        self.assertEqual(settings.codex_home(launched), str(self.homes["reviewer"]))
        self.assertIn("read-only", launched)
        self.assertIn("revision 1", argv[-1])
        self.assertIn(f"Approved spec {spec_ref}, revision 1", argv[-1])
        self.assertIn(spec_body.decode(), argv[-1])
        self.assertIn("Review mode: plan.", argv[-1])
        self.assertIn("Fixture reviewer instruction.", argv[-1])
        self.assertIn("/guides/review/SKILL.md", argv[-1])
        self.assertIn(subject["digest"], argv[-1])
        self.assertIn(body.decode(), argv[-1])
        self.assertEqual(self.task()["review_attempts"][-1]["head"], subject["digest"])

        helper = self.helper(attempt)
        self.done(helper)
        self.check(attempt)
        self.stopped(helper)
        self.finish(attempt, decision="proceed")
        with self.task_store() as s:
            task = s.find(self.ref)
            planning.submit(s, task, 1)
            self.assertEqual(task["planning"]["approval"]["source"], "setting")
            self.assertEqual(task["planning"]["approval"]["digest"], subject["digest"])

    def test_owning_assistant_can_submit_and_review_without_a_planner_terminal(self):
        with self.task_store() as s:
            task = self.planner_task(s)
            task.update(agents=[], state="todo")
            self.worker.update(labels={"herdr.role": "coordinator", "herdr.coordinator.space": "other"})
            with self.assertRaisesRegex(base.Fail, "recorded task author"):
                planning.publish(s, task, b"## Scoped plan")
            self.worker["labels"]["herdr.coordinator.space"] = "sp1"
            planning.publish(s, task, b"## Scoped plan")
            self.assertIn("waiting for its configured Reviewer", planning.submit(s, task, 1))
            self.assertEqual(planning.summary(s, task)["author"], "assistant")

        self.start()
        argv, = self.actions("run")
        self.assertEqual(argv[argv.index("--parent") + 1], self.worker["address"])
        self.assertEqual(settings.codex_home(argv), str(self.homes["reviewer"]))
        self.assertEqual(self.task()["agents"], [])
