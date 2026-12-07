"""Codex question news uses exact local ownership and durable one-time dispatch claims.

All task/core/service observations are fixtures; no real agent receives input.
"""
import home_guard  # noqa: F401
import copy
import contextlib
import html
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "mods", "tasks", "bin"))
from herdr_task import news, feature_tasks as FT, assistant_settings, reactions, home


class CodexQuestionNews(unittest.TestCase):
    def patch(self, obj, key, value):
        patch = mock.patch.object(obj, key, value)
        patch.start()
        self.addCleanup(patch.stop)

    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.clock = 2_000_000_000_000
        self.file = self.root / "codex-questions.json"
        self.news_file = self.root / ".news.json"
        self.task = {"id": 7, "title": "Preserve the complete task title", "state": "running",
                     "space": "sp1", "feature": "f1", "agents": [{"address": "t-worker", "session": "session-1"}]}
        self.meta = {"address": "t-worker", "state": "live", "created_ms": 100, "pid": 101,
                     "foreground": {"name": "codex", "pid": 102},
                     "labels": {"herdr.task": "repo#7", "herdr.agent": "codex", "herdr.task.space": "sp1", "herdr.feature": "f1"}}
        self.owner = {"address": "t-owner", "state": "live", "labels": {"herdr.role": "feature"}}
        self.sent, self.claims, self.routes, self.state = [], [], [], {}
        self.read_calls = []
        self.contexts = {"repo#7": {"key": "repo#7", "ref": "REPO-7", "folder": str(self.root),
                                     "task": self.task, "live": [self.meta]}}
        self.row = {"id": "question-1", "address": "t-worker", "questionItemId": '["request_user_input_async","call<1>",0]', "state": "open", "notify": True,
                    "at": self.clock, "available": True, "verifiedAt": self.clock,
                    "task": {"slug": "repo", "id": 7, "space": "sp1", "feature": "f1"},
                    "owner": "t-untrusted", "source": {"session": "session-1", "createdMs": 100, "pid": 101, "foregroundPid": 102},
                    "question": {"text": "Which <environment> & account?", "choices": [
                        {"label": "Development", "description": "Use the existing configuration"}, {"label": "Other"}]}}
        self.patch(news, "CODEX_QUESTIONS", str(self.file))
        self.patch(news, "NEWS", str(self.news_file))
        self.patch(news, "now", lambda: self.clock)
        self.patch(news, "hc_json", lambda *args: copy.deepcopy({"t-worker": self.meta, "t-owner": self.owner}.get(args[1])))
        self.patch(news, "parent_for", self.parent)
        self.patch(news, "typing", lambda *_: False)
        self.patch(news, "news_send", self.send)
        self.patch(home, "log_news", lambda *_: None)
        self.patch(FT.base, "core_reads", self.reads)

    @contextlib.contextmanager
    def reads(self):
        fixture = self
        class CallerFreeReads:
            def read(self, method, params):
                fixture.read_calls.append((method, params))
                return copy.deepcopy({"t-worker": fixture.meta, "t-owner": fixture.owner}.get(params["terminal"]))
        yield CallerFreeReads()

    def parent(self, *args):
        self.routes.append(args)
        return "t-owner"

    def send(self, address, text, **_):
        self.claims.append(json.loads(self.news_file.read_text()))
        self.sent.append((address, text))
        return True

    def write(self, rows=None, **fields):
        self.file.write_text(json.dumps({"version": 1, "updatedAt": self.clock,
                                         "rows": rows if rows is not None else [self.row], **fields}))

    def save(self):
        self.news_file.write_text(json.dumps(self.state))

    def run_pass(self):
        report = {}
        news.question_news_pass(report, self.state, self.contexts, self.save)
        return report

    def test_new_ids_notify_once_even_when_task_stays_needs(self):
        self.task["waits"] = "Waiting for a reply"
        self.write()
        self.run_pass()
        self.run_pass()
        second = copy.deepcopy(self.row)
        second["id"] = "question-2"
        second["question"]["text"] = "What repository should I use?"
        self.write([self.row, second])
        self.run_pass()
        # Simulate a process restart from the persisted delivery journal.
        self.state = json.loads(self.news_file.read_text())
        self.run_pass()
        self.assertEqual([a for a, _ in self.sent], ["t-owner", "t-owner"])
        self.assertEqual(self.claims[0]["questions"]["question-1"]["state"], "dispatching")
        self.assertEqual(set(self.state["questions"]), {"question-1", "question-2"})
        self.assertEqual(self.routes[0], (None, "sp1", "f1", None))
        text = self.sent[0][1]
        self.assertIn('event="question"', text)
        self.assertIn('address="t-worker" question="question-1"', text)
        self.assertIn('question-item="[&quot;request_user_input_async&quot;,&quot;call&lt;1&gt;&quot;,0]"', text)
        decoded = html.unescape(text)
        start = decoded.index("<send_user_message_question_reply>") + len("<send_user_message_question_reply>")
        end = decoded.index("</send_user_message_question_reply>")
        self.assertEqual(json.loads(decoded[start:end]), [{"questionItemId": self.row["questionItemId"],
                                                          "question": self.row["question"]["text"], "answer": "EXPLICIT_REPLY"}])
        self.assertNotIn("<send_user_message_question_reply>", text)
        self.assertTrue(all(method == "terminal.get" and set(params) == {"terminal"} for method, params in self.read_calls))
        self.assertIn(self.task["title"], text)
        self.assertIn("Which &lt;environment&gt; &amp; account?", text)
        self.assertIn("1. Development — Use the existing configuration", text)

    def test_stale_snapshot_historical_and_finished_questions_do_not_notify(self):
        for change in ({"notify": False}, {"state": "answered"}, {"state": "sent"}, {"state": "sending"}):
            with self.subTest(change=change):
                self.write([{**self.row, **change}])
                self.run_pass()
        self.write(updatedAt=self.clock - news.QUESTION_FRESH_MS - 1)
        self.run_pass()
        self.assertEqual(self.sent, [])

    def test_fresh_snapshot_cannot_revive_unavailable_or_stale_source(self):
        for change in ({"available": False}, {"available": None}, {"verifiedAt": None},
                       {"verifiedAt": self.clock - news.QUESTION_FRESH_MS - 1}, {"verifiedAt": self.clock + 30001}):
            with self.subTest(change=change):
                self.write([{**self.row, **change}])
                self.run_pass()
        self.assertEqual(self.sent, [])

    def test_replaced_source_and_wrong_task_binding_do_not_notify(self):
        for change in ({"createdMs": 999}, {"pid": 999}, {"foregroundPid": 999}, {"session": "old-session"}):
            with self.subTest(change=change):
                row = {**self.row, "source": {**self.row["source"], **change}}
                self.write([row])
                self.run_pass()
        self.write([{**self.row, "task": {**self.row["task"], "feature": "other-feature"}}])
        self.run_pass()
        self.meta["labels"]["herdr.feature"] = "other-feature"
        self.write()
        self.run_pass()
        self.assertEqual(self.sent, [])

    def test_unknown_dispatch_is_not_replayed(self):
        self.write()
        self.patch(news, "news_send", lambda *_args, **_kw: None)
        report = self.run_pass()
        self.assertEqual(self.state["questions"]["question-1"]["state"], "uncertain")
        self.assertEqual(report["news_unconfirmed"][0]["keys"], ["question-1"])
        self.patch(news, "news_send", self.send)
        self.run_pass()
        self.assertEqual(self.sent, [])

    def test_interrupted_dispatch_claim_is_not_replayed(self):
        self.write()
        self.state = {"questions": {"question-1": {"state": "dispatching", "at": self.clock}}}
        self.run_pass()
        self.assertEqual(self.sent, [])

    def test_missing_or_remote_source_cannot_notify(self):
        for change in ({"source": {}}, {"address": "remote/t-worker"}, {"address": "t-other"}):
            with self.subTest(change=change):
                self.write([{**self.row, **change}])
                self.run_pass()
        self.assertEqual(self.sent, [])

    def test_typing_owner_defers_without_claiming(self):
        self.write()
        self.patch(news, "typing", lambda *_: True)
        self.run_pass()
        self.assertEqual(self.state["questions"], {})
        self.patch(news, "typing", lambda *_: False)
        self.run_pass()
        self.assertEqual(len(self.sent), 1)

    def test_unavailable_caller_free_transport_never_falls_back_to_cli(self):
        @contextlib.contextmanager
        def unavailable():
            yield None
        self.patch(FT.base, "core_reads", unavailable)
        self.patch(news, "hc_json", mock.Mock(side_effect=AssertionError("caller-aware get is forbidden")))
        self.write()
        self.run_pass()
        self.assertEqual(self.sent, [])
        self.assertEqual(self.read_calls, [])

    def test_oversized_or_malformed_snapshot_is_ignored(self):
        self.file.write_bytes(b" " * (news.QUESTION_SNAPSHOT_BYTES + 1))
        self.run_pass()
        self.file.write_bytes(b"\xff")
        self.run_pass()
        self.write([{**self.row, "question": {"text": "x" * 12001}}])
        self.run_pass()
        self.assertEqual(self.sent, [])

    def test_bound_owner_refusal_retries_but_unknown_does_not(self):
        self.task[FT.BINDING] = {"fixture": "binding"}
        self.meta["labels"][FT.LABEL] = json.dumps(self.task[FT.BINDING])
        self.write()
        attempts = []
        self.patch(FT, "guarded_send", lambda *args: attempts.append(args) or False)
        self.run_pass()
        self.assertNotIn("question-1", self.state["questions"])
        self.patch(FT, "guarded_send", lambda *args: attempts.append(args) or None)
        self.run_pass()
        self.assertEqual(self.state["questions"]["question-1"]["state"], "uncertain")
        self.run_pass()
        self.assertEqual(len(attempts), 2)
        self.assertEqual(attempts[0][0], "t-owner")
        self.assertEqual(attempts[0][2], self.task[FT.BINDING])
        self.assertEqual(self.sent, [])

    def test_existing_news_pass_checks_questions_on_first_status_baseline(self):
        context = self.contexts["repo#7"]
        class ScratchStore:
            slug = "repo"
            write = False
            data = {"tasks": [self.task]}
            loc = {"folder": str(self.root)}
            def __init__(self, *_args, **_kw): pass
            def __enter__(self): return self
            def __exit__(self, *_): pass
            def key(self, task): return context["key"]
            def ref(self, task): return context["ref"]
        self.patch(news, "store_files", lambda *_: ["fixture"])
        self.patch(news, "read_list", lambda *_: {"folder": str(self.root), "tasks": [self.task]})
        self.patch(news, "locate", lambda *_: {})
        self.patch(news, "Store", ScratchStore)
        self.patch(news, "live_agents", lambda *_: [self.meta])
        self.patch(news, "detail", lambda value: value)
        self.patch(news, "news_state", lambda *_: ({"status": "needs", "needs": "reply", "why": "same status"}, "needs-you", None))
        self.patch(news, "news_read", lambda *_: None)
        self.patch(news, "held_pass", lambda *_: None)
        self.patch(news.admission, "cutoff", lambda *_: None)
        self.patch(assistant_settings, "settings_pass", lambda *_: None)
        self.patch(reactions, "reactions_pass", lambda *_: None)
        self.write()
        news.news_pass.__wrapped__({}, str(self.root))
        news.news_pass.__wrapped__({}, str(self.root))
        self.assertEqual(len(self.sent), 1)
        self.assertIn('event="question"', self.sent[0][1])


if __name__ == "__main__":
    unittest.main()
