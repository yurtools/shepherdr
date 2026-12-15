"""Exact manual closure, its graceful/forced stop, and owner notification."""

import home_guard  # noqa: F401
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import test_planning as fixtures
from herdr_task import news, queues, task_close


class TaskClose(unittest.TestCase):
    setUp = fixtures.Planning.setUp
    run_cmd = fixtures.Planning.run_cmd
    add = fixtures.Planning.add
    task = fixtures.Planning.task
    store = fixtures.Planning.store
    publish = fixtures.Planning.publish
    command = fixtures.Planning.command

    def close(self, ref, **kwargs):
        with self.store(write=False) as s:
            task = s.find(ref)
            options = dict(task_key=s.key(task), created=task["created"], outcome="cancelled",
                           force=False, replacement=None, message=None)
        return self.run_cmd(task_close.cmd_close_task, id=ref, **{**options, **kwargs})

    def test_close_preserves_plan_body_and_does_not_satisfy_dependency(self):
        plan = self.add("Plan", kind="plan", space="sp1")["ref"]
        self.publish(plan, "## Keep this revision")
        self.command("submit", plan, revision=1)
        replacement = self.add("Replacement", kind="plan", space="sp1")["ref"]
        worker = self.add("Dependent", after=plan, space="sp1")["ref"]
        with self.assertRaisesRegex(self.Fail, "task changed"):
            self.close(plan, created=1)
        with self.assertRaisesRegex(self.Fail, "spec review"):
            self.close(plan, outcome="completed-elsewhere")
        result = self.close(plan, outcome="superseded", replacement=replacement, message="Switch to the new plan.")
        self.assertEqual(result["closure"]["replacement"]["ref"], replacement)
        self.assertFalse(result["closure"]["force"])
        closed = self.task(plan)
        self.assertEqual(closed["state"], "done")
        self.assertNotIn("accept_receipt", closed)
        self.assertEqual(self.command("show", plan)["body"], "## Keep this revision")
        self.assertEqual(self.command("show", plan)["phase"], "closed")
        with self.store(write=False) as s:
            self.assertEqual(queues.waiting_for(s, s.find(worker)), [s.find(plan)["id"]])

    def test_force_only_stops_a_recorded_task_agent(self):
        ref = self.add("Implementation", space="sp1")["ref"]
        with self.store() as s:
            task = s.find(ref)
            task["agents"] = [{"address": "t1"}]
            task["state"] = "running"
            s.dirty = True
        self.close(ref)
        with self.store() as s:
            task = s.find(ref)
            mine = {"address": "t1", "agent": "codex", "status": {"state": "working"},
                    "labels": {"herdr.task": s.key(task), "herdr.role": "worker"}}
            other = {**mine, "address": "t2"}
            tick = self.tick
            with patch.object(tick, "live_agents", return_value=[mine, other]), \
                    patch.object(tick, "detail", side_effect=lambda k: k), \
                    patch.object(tick, "refresh_sessions"), patch.object(tick, "stop_note"), \
                    patch.object(tick, "now", return_value=task["done_at"] + tick.DONE_GRACE_MS + 1), \
                    patch.object(tick, "quiet_hc", return_value=SimpleNamespace(returncode=0)) as stop:
                self.assertEqual(tick.end_done(s, task, {}), [])
                stop.assert_not_called()
                task["closure"]["force"] = True
                self.assertEqual(tick.end_done(s, task, {}), [mine])
                stop.assert_called_once_with("kill", mine)

    def test_close_archived_approved_plan_preserves_its_approval_and_timestamp(self):
        self.settings["approve"] = "auto"
        ref = self.add("Approved plan", kind="plan", space="sp1")["ref"]
        self.publish(ref, "## Keep the accepted result")
        self.command("submit", ref, revision=1)
        with self.store() as s:
            s.find(ref)["archived"] = 1
            s.dirty = True
        before = self.task(ref)
        self.close(ref, outcome="closed", force=True, message="Stop the remaining agent.")
        after = self.task(ref)
        self.assertEqual(after["planning"], before["planning"])
        self.assertEqual(after["accept_receipt"], before["accept_receipt"])
        self.assertEqual(after["archived"], before["archived"])
        self.assertEqual(after["done_at"], before["done_at"])
        self.assertEqual(queues.dependency_state(after), "done")
        self.assertEqual(self.command("show", ref)["phase"], "approved")
        self.assertTrue(after["closure"]["force"])

    def test_notice_survives_archive_and_an_offline_owner(self):
        ref = self.add("Implementation", space="sp1")["ref"]
        self.close(ref, message="See the new brief.", force=True)
        with self.store() as s:
            s.find(ref)["archived"] = 1
            s.dirty = True
        lead = []
        path = Path(self.tmp) / "news.json"
        with patch.object(news, "NEWS", str(path)), patch.object(news, "NEWS_SETTLE_MS", 0), \
                patch.object(news, "coordinator_in", side_effect=lambda space: lead[0] if lead else None) as owner, \
                patch.object(news, "news_send", return_value=True) as send, patch.object(news, "hc_json", return_value={}), \
                patch.object(news, "question_news_pass"), patch.object(news, "news_read"), patch.object(news, "held_pass"), \
                patch("herdr_task.home.log_news"), patch("herdr_task.assistant_settings.settings_pass"), \
                patch("herdr_task.reactions.reactions_pass"), patch.object(news, "now") as clock:
            clock.return_value = 1000
            news.news_pass({}, self.folder)
            send.assert_not_called()
            notice, = json.loads(path.read_text())["outbox"]
            self.assertEqual(notice["event"], "closed")
            lead.append("t-owner")
            clock.return_value += news.NEWS_KEEP_MS + 1
            news.news_pass({}, self.folder)
            send.assert_called_once()
            target, text = send.call_args.args
            self.assertEqual(target, "t-owner")
            self.assertIn("force stop requested · See the new brief.", text)
            owner.assert_called_with("sp1")
            news.news_pass({}, self.folder)
            send.assert_called_once()
