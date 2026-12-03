import home_guard  # noqa: F401
import json
import sys
import unittest
import tempfile
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "mods/tasks/bin"))
from herdr_task import agents, output, news, assistant_settings, reactions

FIXTURE = json.loads((ROOT / "test/fixtures/task-helper-status.json").read_text())
NOW = FIXTURE["now"]
KEY = "demo#7"


class Store:
    write, loc, prefix = False, {"folder": "/fixture/repo"}, "DEMO"
    def key(self, task): return KEY
    def ref(self, task): return "DEMO-7"


def records(case):
    worker = {"address": "t1", "state": "live", "status": {"state": "idle"},
              "foreground": {"name": "claude"}, "labels": {"herdr.task": KEY, "herdr.role": "worker"}}
    helper = {"address": case.get("address", "t2"), "state": case.get("state", "live"),
              "parent": case.get("parent", "t1"), "status": {"state": case["status"]},
              "labels": {"herdr.task": case.get("task", KEY), "herdr.role": "reviewer", "herdr.agent": "codex"},
              "agent": "codex", "pid": case.get("pid", 20), "created_ms": NOW - 600_000,
              "status_ms": NOW - 500_000, "foreground": case["foreground"]}
    return worker, helper


class TaskHelperStatus(unittest.TestCase):
    def setUp(self):
        self.task = {"id": 7, "title": "Fixture", "state": "running", "started": NOW - 600_000}
        self.worker, self.helper = records(FIXTURE["cases"][0])
        self.answers = {}
        for mod, name, value in (
            (agents, "now", lambda: NOW), (output, "now", lambda: NOW),
            (agents, "hc_json", self.hc), (agents, "held_ask", lambda *_: None),
            (agents, "agent_log", lambda *_: None),
            (output, "waiting_for", lambda *_: []), (output, "waiting_ext", lambda *_: []),
        ):
            p = patch.object(mod, name, value)
            p.start()
            self.addCleanup(p.stop)

    def hc(self, *args):
        if args[0] == "ls":
            self.assertEqual(args, ("ls", "--label", f"herdr.task={KEY}"))
            # Include bad scope observations deliberately. A list is not a foreground observation.
            return {"terminals": [self.worker, {k: v for k, v in self.helper.items() if k != "foreground"}]}
        if args[0] == "get":
            return self.answers.get(args[1], self.helper if args[1] == self.helper["address"] else None)
        self.fail(f"Unexpected hc call: {args}")

    def result(self):
        return output.view(Store(), self.task, [self.worker])

    def test_shared_cases(self):
        for case in FIXTURE["cases"]:
            with self.subTest(case=case["name"]):
                self.worker, self.helper = records(case)
                v = self.result()
                self.assertEqual(v["status"], case["section"])
                self.assertFalse(v["own_work"], "helper activity is not independent background work")
                if case["helper"] in ("working", "needs"):
                    self.assertEqual(v["helper_activity"][0]["status"], case["status"])
                # hc ls only returns live helpers; a finished record isn't a live subagent.
                expected = None if self.helper["state"] != "live" else case["helper"]
                self.assertEqual(next((s["status"] for s in v["subagents"]), None), expected)
                # Same lifecycle for Ready: a genuine busy helper delays acceptance.
                self.task["state"] = "ready"
                try:
                    self.assertEqual(self.result()["status"], "working" if case["section"] == "working" else "ready")
                finally:
                    self.task["state"] = "running"

    def test_detail_unavailable_and_reconnect(self):
        self.assertEqual(self.result()["status"], "working")
        self.answers["t2"] = None
        v = self.result()
        self.assertEqual((v["status"], v["subagents"][0]["status"]), ("needs", "unknown"))
        self.answers["t2"] = dict(self.helper, foreground={"name": "bash", "argv": ["bash", "-i"]})
        v = self.result()
        self.assertEqual((v["status"], v["subagents"][0]["status"]), ("needs", "done"))
        self.answers["t2"] = dict(self.helper, parent="peer/t1")  # changed during detail read
        v = self.result()
        self.assertEqual((v["status"], v["subagents"]), ("needs", []))
        self.answers["t2"] = dict(self.helper, created_ms=self.helper["created_ms"] + 1)
        self.assertEqual(self.result()["subagents"], [])
        self.answers["t2"] = {"address": "t2", "foreground": {"name": "codex"}}
        self.assertEqual(self.result()["subagents"][0]["status"], "unknown")
        self.answers["t2"] = self.helper
        self.assertEqual(self.result()["status"], "working")

    def test_worker_own_state_is_not_changed(self):
        self.helper["foreground"] = {"name": "bash", "argv": ["bash", "-i"]}
        for status, section in (("working", "working"), ("blocked", "needs"), ("idle", "needs")):
            self.worker["status"] = {"state": status}
            self.assertEqual(self.result()["status"], section)
        self.task["progress"] = {"text": "Waiting on CI checks", "set": NOW - 60_000, "at": NOW - 60_000}
        self.assertEqual(self.result()["status"], "working")

    def test_scheduler_keeps_only_bounded_observations_not_stale_own_work(self):
        # Exercise the real news pass and its record updates. No agent, settings,
        # task dispatch, process inspection or permission request is performed.
        with tempfile.TemporaryDirectory() as scratch:
            data = {"folder": scratch, "tasks": [self.task]}
            self.task["own_work"] = True  # legacy scheduler cache from a busy helper
            class S(Store):
                write, dirty, slug, loc = True, False, "demo", {"folder": scratch}
                def __init__(self, *args, **kwargs): self.data = data
                def __enter__(self): return self
                def __exit__(self, *args): pass
            from contextlib import ExitStack
            with ExitStack() as stack:
                for mod, name, value in (
                    (news, "NEWS", str(Path(scratch) / ".news.json")),
                    (news, "Store", S), (news, "store_files", lambda *_: ["fixture"]),
                    (news, "read_list", lambda *_: data), (news, "locate", lambda *_: {}),
                    (news, "live_agents", lambda *_: [self.worker]), (news, "detail", lambda k: k),
                    (news, "now", lambda: NOW), (news, "agent_log", lambda *_: None),
                    (news, "held_pass", lambda *_: None), (news, "news_read", lambda *_: None),
                    (news.admission, "admitted", lambda *_args, **_kw: nullcontext()),
                    (news.admission, "cutoff", lambda *_: 0),
                    (assistant_settings, "settings_pass", lambda *_: None),
                    (reactions, "reactions_pass", lambda *_: None),
                ):
                    stack.enter_context(patch.object(mod, name, value))
                news.news_pass({}, scratch)
                self.assertNotIn("own_work", self.task)
                self.assertEqual(self.task["helper_activity"][0]["status"], "working")
                self.helper["foreground"] = {"name": "bash", "argv": ["bash", "-i"]}
                news.news_pass({}, scratch)
                self.assertNotIn("own_work", self.task)
                self.assertEqual(self.task["helper_activity"][0]["status"], "done")
                self.answers["t2"] = None
                news.news_pass({}, scratch)
                self.assertNotIn("helper_activity", self.task)
