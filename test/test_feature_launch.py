import home_guard  # noqa: F401; only scratch owner files and injected core
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "mods/tasks/bin"))
from herdr_task import features as F, feature_launch as L, base, settings as S, approvals as A, admission


class FreshFeature(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="feature-launch-")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.core = self.home / ".local/state/herdr-core/default"
        self.core.mkdir(parents=True)
        self.write(self.core / "core.json", {"id": "core-owner"})
        self.root = self.home / ".config/herdr-app"
        self.folder = self.home / "owner-project"
        self.folder.mkdir()
        self.selected = self.home / "layout-project"
        self.selected.mkdir()
        self.doc([])
        self.write(self.root / "data/workspace-folders.json", {"space": str(self.folder)})
        self.settings = self.home / "settings.json"
        self.cfg = {"here": "peer", "everywhere": {"coordinator": {"agent": "claude"}}, "machines": {
            "peer": {"coordinator": {"agent": "codex", "profile": "account", "perm": "ask", "model": "owner-model"}},
            "local": {"coordinator": {"agent": "claude", "model": "controller-model"}}},
            "spaces": {"space": {"instructions": {"feature": "Owner-only instructions"}}}}
        self.write(self.settings, self.cfg)
        self.account = self.home / "owner-account"
        self.account.mkdir()
        self.primary = self.home / ".codex"
        self.primary.mkdir()
        self.claude = self.home / ".claude"
        self.claude.mkdir()
        self.write(self.root / "data/agent-profiles.json", {"profiles": [
            {"id": "account", "agent": "codex", "home": str(self.account)}]})
        self.template_dir = self.home / ".config/herdr-core/templates"
        self.template_dir.mkdir(parents=True)
        self.template = self.template_dir / "feature.md"
        self.template.write_text("---\nname: feature\ncommand: claude\n---\nOwner-only feature template.\n")
        self.bin = self.home / ".local/bin"
        self.bin.mkdir(parents=True)
        (self.bin / "herdr-task").write_bytes(base.bundle())
        (self.bin / "herdr-task").chmod(0o755)
        for key in ("codex", "claude", "hc", "jq"):
            p = self.bin / key
            p.write_text("#!/bin/sh\nexit 7\n")
            p.chmod(0o755)
        self.hooks = self.home / base.ASK_HOME
        self.hooks.mkdir(parents=True)
        for name in ("ask-hook.sh", "ask-end.py", "approval-policy.py"):
            shutil.copy(ROOT / "mods/chat" / name, self.hooks / name)
        for home in (self.account, self.primary, self.claude):
            self.configure_hook(home)
        self.terminals = {}
        self.run_calls = []
        self.label_calls = []
        self.log_home = self.account
        self.reply = {"address": "t1", "first_message": {"sent": True}}
        self.make_process = True
        self.started = threading.Event()
        self.release = None
        self.template_at_run = None
        self.real_run = subprocess.run
        for patch in (
            mock.patch.dict(os.environ, {"HOME": str(self.home), "HERDR_TASK_SETTINGS": str(self.settings),
                                         "PATH": str(self.bin) + ":" + os.environ["PATH"]}),
            mock.patch.object(S, "HOME", str(self.home)), mock.patch.object(S, "SETTINGS", str(self.settings)),
            mock.patch.object(base, "hc_json", side_effect=self.hc),
            mock.patch.object(base, "run", side_effect=self.label),
            mock.patch.object(base, "guard", side_effect=self.guard),
            mock.patch.object(L.subprocess, "run", side_effect=self.fake_run),
            mock.patch.object(L, "session_of", side_effect=self.log),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def write(self, path, obj):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(obj))

    def doc(self, tabs):
        self.write(self.core / "docs.json", {"herdr-app": {"value": {"spaces": [
            {"id": "space", "folder": str(self.selected), "tabs": tabs},
            {"id": "other", "folder": str(self.selected), "tabs": []}]}}})

    def configure_hook(self, account):
        self.write(account / ("settings.json" if account == self.claude else "hooks.json"),
                   {"hooks": {"PermissionRequest": [{"hooks": [
                       {"type": "command", "command": f"sh '{self.hooks / 'ask-hook.sh'}'", "timeout": 1800}]}]}})

    def call(self, op, **fields):
        return F.catalog({"version": 1, "owner": "core-owner", "space": "space", "op": op, "id": "feature", **fields})["feature"]

    def create(self, **fields):
        return self.call("create-native", name="Feature A", **fields)

    def start(self, request="request"):
        return self.call("fresh-start", request=request)

    def guard(self, args):
        if args[:2] != ["hc", "run"]:
            raise AssertionError("Only injected fresh-start hc may run.")

    def hc(self, *args):
        if args == ("server", "status"):
            return {"core": {"id": "core-owner"}}
        if args[:2] == ("ls", "--all"):
            key, val = args[3].split("=", 1)
            return {"terminals": [{"address": "other/t1"}, *[
                {"address": k} for k, t in self.terminals.items() if t["labels"].get(key) == val]]}
        if args[0] == "get":
            return self.terminals.get(args[1])
        raise AssertionError(args)

    def label(self, args):
        self.assertEqual(args[:3], ["hc", "label", "t1"])
        self.label_calls.append(args)
        for label in args[3:]:
            key, value = label.split("=", 1)
            self.terminals["t1"]["labels"][key] = value
        return subprocess.CompletedProcess(args, 0, "", "")

    def log(self, pid, strict=False, kind=None):
        self.assertEqual(pid, 21)
        self.assertTrue(strict)
        return ("sid", str(self.log_home / "sessions" / "rollout-sid.jsonl")) if self.log_home else (None, None)

    def fake_run(self, args, **kwargs):
        if args[0] == "python3":
            # The real bundled helper-only policy wrapper, on scratch data.
            self.assertTrue(Path(args[1]).is_relative_to(self.home))
            self.assertEqual(Path(args[1]).name, "approval-policy.py")
            return self.real_run(args, **kwargs)
        self.guard(args)
        self.run_calls.append(args)
        labels = dict(args[i+1].split("=", 1) for i, arg in enumerate(args) if arg == "--label")
        template = self.template_dir / (args[-2]+".md")
        self.template_at_run = template.read_text()
        self.started.set()
        if self.release:
            self.assertTrue(self.release.wait(5))
        if self.make_process:
            self.terminals["t1"] = {"address": "t1", "created_ms": 100, "pid": 20, "cwd": str(self.folder),
                "foreground": {"name": "codex", "pid": 21, "cwd": str(self.folder)},
                "state": "live", "status": {"app": "codex", "state": "idle"}, "labels": labels, "keep": True}
        if self.reply is None:
            raise subprocess.TimeoutExpired(args, 20)
        return subprocess.CompletedProcess(args, 0, json.dumps(self.reply), "")

    def test_registered_linked_launch_refused_before_claim_or_provider(self):
        row=self.create()
        self.write(self.root/"data/agent-profiles.json",{"version":2,"installations":[],"profiles":[
            {"id":"account","name":"Selected account","agent":"codex","home":str(self.account),"installation":"builtin-codex"}]})
        with self.assertRaisesRegex(F.CatalogError,"registered installations require verified owner-side recovery"):
            self.start()
        self.assertEqual(self.call("get"),row)
        self.assertEqual(self.run_calls,[])

    def test_web_create_intent_is_durable_and_only_its_request_can_start(self):
        row = self.call("create-native", request="web-request", name="Web Feature")
        self.assertEqual(row["launchIntent"], "web-request")
        self.assertFalse(row["started"])
        self.assertEqual(self.call("get"), row)
        with self.assertRaises(F.CatalogError):
            self.call("create-native", request="different", name="Web Feature")
        with self.assertRaises(F.CatalogError):
            self.call("fresh-start", request="different")
        self.assertEqual(self.run_calls, [])
        first = self.call("fresh-start", request="web-request")
        self.assertEqual(first["launch"]["request"], "web-request")
        self.call("fresh-start", request="web-request")
        self.assertEqual(len(self.run_calls), 1)

    def test_owner_root_role_profile_template_and_single_context(self):
        row = self.create(context="Chosen objective", source={"session": "session", "message": "reply"}, autoName=True)
        self.assertEqual(row["folder"], str(self.folder))
        self.assertEqual(row["settings"]["profile"], "account")
        self.assertEqual(row["settings"]["model"], "owner-model")
        self.assertEqual(self.create(context="Chosen objective", source={"session": "session", "message": "reply"}, autoName=True), row)
        with self.assertRaisesRegex(F.CatalogError, "different create"):
            self.create(context="Other objective", source={"session": "session", "message": "reply"}, autoName=True)
        result = self.start()
        self.assertTrue(result["started"])
        self.assertEqual(result["launch"]["state"], "running")
        self.assertEqual(result["launch"]["home"], str(self.account))
        self.assertEqual(result["terminal"], "t1")
        self.assertIn("--keep", self.run_calls[0])
        self.assertNotIn("--on", self.run_calls[0])
        self.assertIn("Owner-only feature template.", self.template_at_run)
        self.assertIn("Owner-only instructions", self.template_at_run)
        self.assertIn("CODEX_HOME="+str(self.account), self.template_at_run)
        task = self.run_calls[0][-1]
        self.assertEqual(task.count("Chosen objective"), 1)
        self.assertIn(str(self.bin / "herdr-task"), task)
        self.assertIn('feature-name', task)
        self.assertIn('"space": "space"', task)
        self.assertNotIn("workspace-state", task)
        self.assertEqual(len(list(self.template_dir.glob("*.md"))), 1)
        print("Owner root, account, template and one bounded parent-context handoff verified against fake hc.")

    def test_layout_folder_and_explicit_primary_not_controller_or_inherited_account(self):
        (self.root / "data/workspace-folders.json").unlink()
        self.cfg["spaces"]["space"]["feature"] = {"agent": "codex", "model": "feature-model"}
        self.write(self.settings, self.cfg)
        row = self.create()
        self.assertEqual(row["folder"], str(self.selected))
        self.assertNotIn("profile", row["settings"])
        plan = L.launch_plan(self.root, row)
        self.assertEqual(plan["home"], str(self.primary))
        self.assertIn("CODEX_HOME="+str(self.primary), plan["argv"])
        self.assertNotIn(str(self.account), plan["argv"])

    def test_preflight_refuses_owner_mismatches_and_never_claims_or_launches(self):
        row = self.create()
        cases = [
            (self.template, "bad", "template"),
            (self.account / "hooks.json", "{}", "permission hook"),
            (self.account / "config.toml", '[features]\ncodex_hooks = false\n', "Codex hook"),
            (self.hooks / "ask-hook.sh", "# old incompatible hook", "permission hook"),
            (self.hooks / "approval-policy.py", "# old helper", "approval policy"),
            (self.root / "data/agent-profiles.json", '{"profiles":[]}', "profile"),
            (self.settings, "{bad", "configuration"),
            (self.root / "data/approvals/rules.json", "{bad", "approval policy"),
        ]
        for path, bad, error in cases:
            path.parent.mkdir(parents=True, exist_ok=True)
            old = path.read_bytes() if path.exists() else None
            try:
                path.write_text(bad)
                with self.subTest(path=path.name), self.assertRaisesRegex(F.CatalogError, error):
                    self.start()
                self.assertEqual(self.call("get"), row)
                self.assertEqual(self.run_calls, [])
            finally:
                if old is None:
                    path.unlink()
                else:
                    path.write_bytes(old)
        with mock.patch.object(L.shutil, "which", side_effect=lambda x, **kw: None if x=="codex" else x):
            with self.assertRaisesRegex(F.CatalogError, "codex is not installed"):
                self.start()
        self.assertEqual(self.run_calls, [])
        print("Missing template, hook, profile, CLI and unreadable policy: refused before the launch claim.")

    def test_owner_hold_fences_create_and_old_compound_start_epoch(self):
        row=self.create()
        initial=admission.status()
        admission.control("hold","reboot-fixture",revision=initial["revision"])
        before=F.rows(self.root)
        with self.assertRaises(admission.Refused):
            self.start()
        self.assertEqual(F.rows(self.root),before)
        self.assertFalse(self.run_calls)
        admission.control("release","reboot-fixture")
        with self.assertRaises(admission.Refused):
            L.fresh_start(self.root,"core-owner","space",row["id"],"request",row["admissionEpoch"])
        self.assertFalse(self.run_calls)
        self.assertEqual(self.start()["launch"]["state"],"running")
        print("Exact owner Feature: held start and pre-preparation compound epoch refused; explicit start retained the original record.")

    def test_duplicate_cross_client_claim_lost_reply_and_late_reconciliation(self):
        # Both stage-5 clients bind the original request at create time.
        first_row = self.create(request="request")
        self.assertEqual(self.create(request="request"), first_row)
        with self.assertRaisesRegex(F.CatalogError, "different create request"):
            self.create(request="other-request")
        with self.assertRaisesRegex(F.CatalogError, "different durable create intent"):
            self.start("other-request")
        self.assertEqual(self.run_calls, [])
        self.reply = None
        self.release = threading.Event()
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            one = pool.submit(self.start)
            self.assertTrue(self.started.wait(5))
            two = pool.submit(self.start)
            self.assertEqual(two.result(timeout=5)["launch"]["state"], "starting")
            with self.assertRaisesRegex(F.CatalogError, "different durable create intent"):
                self.start("other-request")
            self.release.set()
            result = one.result(timeout=5)
        self.assertEqual(result["launch"]["state"], "running")
        self.assertNotIn("initialSent", result["launch"])
        self.assertEqual(self.start()["launch"]["receipt"], result["launch"]["receipt"])
        self.assertEqual(len(self.run_calls), 1)
        print("Two concurrent clients and a lost run response: one hc run; exact owner process reconciled.")

    def test_no_launch_replacement_for_lost_or_stopped_or_reused_process(self):
        self.create()
        self.reply = None
        self.make_process = False
        self.assertEqual(self.start()["launch"]["state"], "retained-unknown")
        self.assertEqual(self.start()["launch"]["state"], "retained-unknown")
        self.assertEqual(len(self.run_calls), 1)
        # Late exact owner process appears after the lost response.
        row = self.call("get")
        self.terminals["t1"] = {"address":"t1", "created_ms":100, "pid":20, "cwd":str(self.folder),
            "foreground":{"name":"codex","pid":21,"cwd":str(self.folder)}, "state":"live",
            "labels":L.labels_for("core-owner", row, "request")}
        self.assertEqual(self.start()["launch"]["state"], "running")
        self.terminals["t1"]["state"] = "finished"
        self.assertEqual(self.start()["launch"]["state"], "stopped")
        self.terminals["t1"]["state"] = "live"
        self.terminals["t1"]["foreground"]["name"] = "bash"
        self.assertEqual(self.start()["launch"]["state"], "retained-unknown")
        self.terminals["t1"]["foreground"]["name"] = "codex"
        self.terminals["t1"]["pid"] = 999
        self.assertEqual(self.start()["launch"]["state"], "retained-unknown")
        self.assertEqual(len(self.run_calls), 1)

    def test_wrong_account_and_negative_delivery_receipt_never_authorize_view(self):
        self.create()
        self.log_home = self.primary
        self.reply["first_message"]["sent"] = False
        self.assertEqual(self.start()["launch"]["state"], "retained-unknown")
        self.log_home = self.account
        self.assertEqual(self.start()["launch"]["state"], "failed")
        with self.assertRaisesRegex(F.CatalogError, "not.*verified|no longer verified"):
            self.call("view-find", request="request")
        self.assertEqual(len(self.run_calls), 1)


    def test_other_owner_with_same_bare_ids_resolves_its_own_folder_cli_and_primary(self):
        first = self.create()
        beta = self.home / "beta"
        bcore = beta / ".local/state/herdr-core/default"
        self.write(bcore / "core.json", {"id": "core-beta"})
        folder = beta / "different-project"
        folder.mkdir()
        self.write(bcore / "docs.json", {"herdr-app":{"value":{"spaces":[{"id":"space","folder":str(folder)}]}}})
        settings = beta / "settings.json"
        self.write(settings, {"here":"beta","machines":{"beta":{"coordinator":{"agent":"claude","perm":"manual"}}},
                              "everywhere":{"coordinator":{"agent":"codex","profile":"account"}}})
        tools = beta / ".local/bin"
        shutil.copytree(self.bin, tools)
        hooks = beta / base.ASK_HOME
        shutil.copytree(self.hooks, hooks)
        self.write(beta / ".claude/settings.json", {"hooks":{"PermissionRequest":[{"hooks":[
            {"type":"command","command":f"sh '{hooks / 'ask-hook.sh'}'","timeout":1800}]}]}})
        template = beta / ".config/herdr-core/templates/feature.md"
        template.parent.mkdir(parents=True)
        template.write_text("---\ncommand: claude\n---\nBeta-only template.\n")
        with mock.patch.dict(os.environ, {"HOME":str(beta),"HERDR_TASK_SETTINGS":str(settings),"PATH":str(tools)+":"+os.environ["PATH"]}), \
             mock.patch.object(S,"HOME",str(beta)), mock.patch.object(S,"SETTINGS",str(settings)):
            wire={"version":1,"owner":"core-beta","space":"space","op":"create-native","id":"feature","name":"Beta"}
            row=F.catalog(wire)["feature"]
            self.assertEqual(row["folder"],str(folder))
            self.assertEqual(row["settings"]["agent"],"claude")
            self.assertNotIn("profile",row["settings"])
            plan=L.launch_plan(F.app_home(),row)
            self.assertEqual(plan["kind"],"claude")
            self.assertEqual(plan["home"],str(beta / ".claude"))
            self.assertIn("Beta-only template",plan["body"])
            self.assertNotIn(str(self.account),str(plan["argv"]))
        self.assertEqual(self.call("get"),first)
        self.assertEqual(self.run_calls,[])
        print("Two owner layouts with identical bare IDs resolved different folders, agents and accounts.")

    def test_actual_nonmanual_policy_is_not_downgraded_or_pruned(self):
        self.cfg["everywhere"]["approvals"]={"mode":"rules"}
        self.write(self.settings,self.cfg)
        row=self.create()
        plan=L.launch_plan(self.root,row)
        self.assertEqual(plan["mode"],"rules")
        self.assertIn("on-request",plan["argv"])
        rules=self.root / "data/approvals/rules.json"
        self.write(rules,[{"expires":1}])
        before=rules.read_bytes()
        self.assertEqual(L.launch_plan(self.root,row)["mode"],"rules")
        self.assertEqual(rules.read_bytes(),before)
        self.cfg["everywhere"]["approvals"]={"mode":"codex-review"}
        self.write(self.settings,self.cfg)
        review=L.launch_plan(self.root,row)
        self.assertEqual(review["mode"],"codex-review")
        self.assertIn('approvals_reviewer="auto_review"',review["argv"])
        self.cfg["everywhere"]["approvals"]={"mode":"rules"}
        self.cfg["machines"]["peer"]["coordinator"]["perm"]="full"
        self.write(self.settings,self.cfg)
        with self.assertRaisesRegex(F.CatalogError,"selection changed"):
            self.start()
        # A fresh record using that exact explicit bypass selection is still
        # refused under the configured non-manual policy, never downgraded.
        new=self.call("create-native",id="other",name="Other")
        with self.assertRaisesRegex(F.CatalogError,"approval policy"):
            L.launch_plan(self.root,new)
        self.assertEqual(self.run_calls,[])
    def test_view_claim_binding_revision_and_reused_pane(self):
        self.create()
        row = self.start()
        self.assertIsNone(self.call("view-find", request="request")["observedView"])
        self.assertTrue(self.call("view-reserve", request="request", token="view1", revision=0)["viewGranted"])
        self.assertFalse(self.call("view-reserve", request="request", token="view2", revision=0)["viewGranted"])
        self.doc([{"id":"tab", "root":{"id":"pane", "content":{"terminal":"t1"}}}])
        bound=self.call("view-bind", request="request", revision=0, tab="tab", pane="pane", view="terminal")
        self.assertEqual(bound["viewRevision"], 1)
        self.assertNotIn("viewPending", bound)
        self.assertEqual(bound["tab"], "tab")
        self.assertIn("herdr.coordinator.tab=tab", self.label_calls[-1])
        # Replace with a Chat carrying exact bare durable identity. A companion with
        # identical terminal can't claim primary or rename the other tab.
        marker={"owner":"core-owner","space":"space","id":"feature","request":"request","terminal":"t1"}
        chat={"id":"chat", "content":{"mod":"chat","props":{"featureBinding":marker,"terminal":"t1","role":"feature","space":"space","feature":"feature"}}}
        extra={"id":"extra", "content":{"mod":"chat","props":{"featureBinding":marker,"companion":"beside"}}}
        self.doc([{"id":"tab","root":chat},{"id":"extra-tab","root":extra}])
        self.assertEqual(self.call("view-find", request="request")["observedView"]["pane"], "chat")
        bound=self.call("view-bind", request="request", revision=1, tab="tab", pane="chat", view="chat")
        self.assertEqual(bound["viewRevision"],2)
        self.assertIn("herdr.chat=chat", self.label_calls[-1])
        chat["content"]={"mod":"chat","props":{}}
        self.doc([{"id":"tab","root":chat},{"id":"extra-tab","root":extra}])
        self.assertIsNone(self.call("view-find", request="request")["observedView"])
        with self.assertRaisesRegex(F.CatalogError, "uniquely"):
            self.call("view-bind", request="request", revision=2, tab="tab", pane="chat", view="chat")
        self.assertEqual(len(self.label_calls),2)
        self.assertEqual(self.call("get")["pane"], "chat")  # durable observation, not current authority
        closed=self.call("view-detach",request="request",revision=2)
        self.assertIsNone(closed["pane"])
        self.assertEqual(closed["view"],"chat")
        self.assertEqual(closed["terminal"],"t1")
        self.assertEqual(self.terminals["t1"]["labels"]["herdr.chat"],"")
        print("Owner view claim, bare CAS labels, Chat swap and reused pane refusal verified.")

    def test_historical_record_and_stale_receipt_do_not_launch(self):
        F.catalog({"version":1,"owner":"core-owner","space":"space","op":"create","id":"old"})
        with self.assertRaisesRegex(F.CatalogError, "never-started"):
            self.call("fresh-start", id="old", request="request")
        self.create()
        self.reply["address"]="different"
        self.assertEqual(self.start()["launch"]["state"], "retained-unknown")
        self.assertEqual(self.start()["launch"]["state"], "retained-unknown")
        self.assertEqual(len(self.run_calls),1)


if __name__ == "__main__":
    unittest.main()
