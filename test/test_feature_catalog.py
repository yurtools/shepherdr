import home_guard  # noqa: F401 (no live homes, cores or terminals)
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
ENTRY = ROOT / "mods/tasks/bin/herdr-task"
LEGACY = ROOT / "mods/workspace-launchers/bin/workspace-state"
sys.path.insert(0, str(ENTRY.parent))
from herdr_task import features as F, base, approvals


class FeatureCatalog(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="feature-owner-")
        self.addCleanup(scratch.cleanup)
        self.homes = {}
        for machine in ("here", "alpha", "beta"):
            home = self.homes[machine] = Path(scratch.name) / machine
            core = home / ".local/state/herdr-core/default"
            core.mkdir(parents=True)
            (core / "core.json").write_text(json.dumps({"id": f"core-{machine}"}))
            (core / "docs.json").write_text(json.dumps({"herdr-app": {"value": {"spaces": [
                {"id": "space"}, {"id": "sibling"}, {"id": "foreign", "machine": "elsewhere"}
            ]}}}))

    def env(self, machine):
        return {**os.environ, "HOME": str(self.homes[machine])}

    def app(self, machine):
        return self.homes[machine] / ".config/herdr-app"

    def path(self, machine):
        return self.app(machine) / "data/workspace-features.json"

    def request(self, target, op, **fields):
        return {"version": 1, "owner": f"core-{target}", "space": "space", "op": op, **fields}

    def run_wire(self, machine, wire, entry=ENTRY):
        r = subprocess.run([sys.executable, str(entry), "feature-catalog", json.dumps(wire)],
                           capture_output=True, text=True, env=self.env(machine), timeout=10)
        out = json.loads(r.stdout)
        self.assertEqual(r.returncode, 1 if "error" in out else 0, r.stderr)
        self.assertEqual(out["version"], 1)
        return out

    def call(self, target, op, **fields):
        return self.run_wire(target, self.request(target, op, **fields))

    def legacy(self, machine, command, payload):
        r = subprocess.run([sys.executable, str(LEGACY), command, json.dumps(payload)],
                           capture_output=True, text=True, env=self.env(machine), timeout=10)
        return r.returncode, json.loads(r.stdout)

    def test_identical_ids_on_three_owners_never_collide(self):
        for machine in self.homes:
            fresh = self.call(machine, "list")
            self.assertEqual(fresh["features"], [])
            self.assertFalse(self.path(machine).exists())
            self.assertEqual(self.call(machine, "create", id="same", name=machine,
                                       folder="/same/project", settings={"agent": "codex", "profile": machine})["feature"]["space"], "space")
        self.call("alpha", "rename", id="same", name="Alpha only")
        self.call("beta", "status", id="same", status="completed")
        self.call("here", "session", id="same", session="local-session", terminal="t1",
                  home="/account", argv=["codex", "--model", "fixture"], started=True)
        for machine, expected in (
            ("here", {"name": "here", "status": "active", "session": "local-session", "started": True}),
            ("alpha", {"name": "Alpha only", "status": "active", "started": False}),
            ("beta", {"name": "beta", "status": "completed", "started": False}),
        ):
            row = self.call(machine, "get", id="same")["feature"]
            self.assertEqual(row["settings"]["profile"], machine)
            self.assertEqual({key: row[key] for key in expected}, expected)
            self.assertNotIn("machine", row)
            self.assertNotIn("owner", row)
            self.assertEqual(self.call(machine, "list")["features"], [row])
            self.assertEqual(json.loads(self.path(machine).read_text()), {"same": row})
            self.assertEqual(self.call(machine, "list", space="sibling")["features"], [])
        print("Three scratch owners kept identical bare space and Feature IDs independent.")

    def test_local_feature_open_dispatches_only_to_the_existing_window_and_distinguishes_pending(self):
        feature = self.call('here', 'create', id='fresh', name='Fresh')['feature']
        with mock.patch.dict(os.environ, self.env('here')):
            with mock.patch.object(F.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, '{}', '')) as dispatch:
                result = F.request_local_open({'id': 'fresh', 'space': 'space', 'wait': False}, self.app('here'))
            self.assertTrue(result['pending'])
            nonce = result['request']
            self.assertEqual(dispatch.call_args.args[0], ['herdr-app', 'do', 'tabs-tasks.feature-open-' + nonce])
            path = self.app('here') / 'data/feature-open-requests' / (nonce + '.json')
            self.assertEqual(json.loads(path.read_text())['created'], feature['created'])

            def opened(argv, **kwargs):
                request_path = self.app('here') / 'data/feature-open-requests' / (argv[-1].removeprefix('tabs-tasks.feature-open-') + '.json')
                receipt = json.loads(request_path.read_text())
                F.atomic(request_path, {**receipt, 'phase': 'opened', 'terminal': 't1'})
                return subprocess.CompletedProcess(argv, 0, '{}', '')
            with mock.patch.object(F.subprocess, 'run', side_effect=opened):
                result = F.request_local_open({'id': 'fresh', 'space': 'space'}, self.app('here'))
            self.assertEqual(result['terminal'], 't1')
            self.assertTrue(result['opened'])
            self.assertNotIn('pending', result)

    def test_local_feature_open_refuses_foreign_scope_and_managed_records_without_dispatch(self):
        self.call('here', 'create', id='fresh', name='Fresh')
        with mock.patch.dict(os.environ, self.env('here')), mock.patch.object(F.subprocess, 'run') as dispatch:
            for payload in ({'id': 'fresh', 'space': 'remote/space'}, {'id': 'fresh', 'space': 'sibling'},
                            {'id': 'fresh', 'space': 'space', 'wait': 'yes'}, {'id': 'fresh', 'space': 'space', 'argv': ['codex']}):
                with self.subTest(payload=payload), self.assertRaises(F.CatalogError):
                    F.request_local_open(payload, self.app('here'))
            rows = json.loads(self.path('here').read_text());rows['fresh']['creation'] = 'native-contract'
            F.atomic(self.path('here'), rows)
            with self.assertRaises(F.CatalogError):
                F.request_local_open({'id': 'fresh', 'space': 'space'}, self.app('here'))
            dispatch.assert_not_called()

    def test_local_open_retains_unresolved_requests_and_bounds_settled_history(self):
        self.call('here', 'create', id='fresh', name='Fresh')
        directory = self.app('here') / 'data/feature-open-requests'
        directory.mkdir()
        for number in range(34):
            nonce = f'{number:032x}'
            F.atomic(directory / (nonce + '.json'), dict(version=1, nonce=nonce, phase='opened', at=number))
        nonce = 'f' * 32
        F.atomic(directory / (nonce + '.json'), dict(version=1, nonce=nonce, phase='processing', at=0))
        with mock.patch.dict(os.environ, self.env('here')), mock.patch.object(F.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, '{}', '')):
            F.request_local_open({'id': 'fresh', 'space': 'space', 'wait': False}, self.app('here'))
        self.assertFalse((directory / ('0' * 32 + '.json')).exists())
        self.assertTrue((directory / (nonce + '.json')).exists())
        self.assertEqual(sum(json.loads(path.read_text())['phase'] == 'opened' for path in directory.glob('*.json')), 32)

    def test_local_create_waits_for_the_window_claim_and_uses_one_feature_id(self):
        root = self.app('here')
        name = "Read docs; $(printf ignored)"
        run_helper = subprocess.run

        def create_in_window(argv, **kwargs):
            nonce = argv[-1].removeprefix('tabs-tasks.feature-open-')
            self.assertEqual(argv, ['herdr-app', 'do', f'tabs-tasks.feature-open-{nonce}'])
            path = root / 'data/feature-open-requests' / (nonce + '.json')
            request = F.load(path, {})
            settings = {'agent': 'codex', 'profile': 'space-account'}
            args = {'nonce': nonce, 'folder': '/space/project', 'settings': settings}
            self.assertEqual(request['id'], nonce)
            self.assertEqual(request['name'], name)
            self.assertEqual(request['owner'], 'core-here')
            with self.assertRaises(F.CatalogError):
                F.create_local_open_record(args, root)
            self.assertFalse(self.path('here').exists())
            F.atomic(path, {**request, 'phase': 'processing'})
            helper = run_helper([sys.executable, str(LEGACY), 'feature-create-request', json.dumps(args)],
                                capture_output=True, text=True, env=self.env('here'), timeout=10)
            row = json.loads(helper.stdout)
            self.assertEqual(helper.returncode, 0, row)
            self.assertEqual({k: row[k] for k in ('id', 'name', 'folder', 'settings')},
                             {'id': nonce, 'name': name, 'folder': '/space/project', 'settings': settings})
            self.assertNotIn('creation', row)
            with self.assertRaises(F.CatalogError) as err:
                F.create_local_open_record(args, root)
            self.assertEqual(err.exception.code, 'already-exists')
            F.atomic(path, {**request, 'phase': 'opened', 'terminal': 'local-terminal'})
            return subprocess.CompletedProcess(argv, 0)

        with mock.patch.dict(os.environ, self.env('here')), mock.patch.object(F.subprocess, 'run', side_effect=create_in_window):
            result = F.request_local_open({'space': 'space', 'name': name}, root, create=True)
        self.assertEqual(result, {'id': result['request'], 'request': result['request'], 'space': 'space',
                                  'opened': True, 'terminal': 'local-terminal'})

    def test_local_create_refuses_foreign_space_and_changed_owner(self):
        root = self.app('here')
        with mock.patch.dict(os.environ, self.env('here')), mock.patch.object(F.subprocess, 'run') as dispatch:
            for payload in ({'name': 'New', 'space': 'remote/space'}, {'name': 'New', 'space': 'foreign'},
                            {'name': ' ', 'space': 'space'}, {'name': 'New', 'space': 'space', 'folder': '/arbitrary'}):
                with self.subTest(payload=payload), self.assertRaises(F.CatalogError):
                    F.request_local_open(payload, root, create=True)
            dispatch.assert_not_called()
            dispatch.return_value = subprocess.CompletedProcess([], 0)
            result = F.request_local_open({'space': 'space', 'name': 'New', 'wait': False}, root, create=True)
            path = root / 'data/feature-open-requests' / (result['request'] + '.json')
            request = F.load(path, {})
            F.atomic(path, {**request, 'phase': 'processing', 'owner': 'core-replacement'})
            with self.assertRaises(F.CatalogError):
                F.create_local_open_record({'nonce': result['id']}, root)
            self.assertFalse(self.path('here').exists())

    def test_local_create_preserves_id_when_open_or_dispatch_is_unconfirmed(self):
        root = self.app('here')

        def fail_after_create(argv, **kwargs):
            nonce = argv[-1].removeprefix('tabs-tasks.feature-open-')
            path = root / 'data/feature-open-requests' / (nonce + '.json')
            request = F.load(path, {})
            F.atomic(path, {**request, 'phase': 'processing'})
            F.create_local_open_record({'nonce': nonce}, root)
            F.atomic(path, {**request, 'phase': 'error', 'error': 'native output'})
            return subprocess.CompletedProcess(argv, 1)

        with mock.patch.dict(os.environ, self.env('here')):
            with mock.patch.object(F.subprocess, 'run', side_effect=fail_after_create):
                result = F.request_local_open({'space': 'space', 'name': 'Needs a view'}, root, create=True)
            self.assertEqual(result, {'id': result['request'], 'request': result['request'], 'space': 'space', 'pending': True})
            self.assertIn(result['id'], F.rows(root))
            with mock.patch.object(F.subprocess, 'run', side_effect=subprocess.TimeoutExpired('herdr-app', 10)):
                result = F.request_local_open({'space': 'space', 'name': 'Confirmation lost'}, root, create=True)
            self.assertTrue(result['pending'])
            self.assertNotIn(result['id'], F.rows(root))
            path = root / 'data/feature-open-requests' / (result['request'] + '.json')
            receipt = F.load(path, {})
            self.assertEqual(receipt['phase'], 'queued')
            F.atomic(path, {**receipt, 'at': receipt['at'] - F.CREATE_RECEIPT_GRACE_MS - 1000})
            with mock.patch.object(F.subprocess, 'run', side_effect=FileNotFoundError):
                with self.assertRaises(F.CatalogError) as err:
                    F.request_local_open({'space': 'space', 'name': 'IDE unavailable'}, root, create=True)
            self.assertEqual(err.exception.code, 'window-unavailable')
            self.assertFalse(path.exists())

    def test_actual_owner_scope_unknown_space_and_invalid_fields(self):
        self.call("alpha", "create", id="same")
        before = self.path("alpha").read_bytes()
        cases = [
            ("get", {"owner": "core-beta", "id": "same"}, "owner-mismatch"),
            ("get", {"owner": "alpha/core-alpha", "id": "same"}, "invalid-scope"),
            ("list", {"space": "alpha/space"}, "invalid-scope"),
            ("list", {"space": "missing"}, "space-not-found"),
            ("create", {"space": "foreign", "id": "other"}, "space-not-found"),
            ("get", {"space": "sibling", "id": "same"}, "scope-mismatch"),
            ("rename", {"space": "sibling", "id": "same", "name": "wrong"}, "scope-mismatch"),
            ("status", {"space": "sibling", "id": "same", "status": "completed"}, "scope-mismatch"),
            ("session", {"space": "sibling", "id": "same", "session": "wrong"}, "scope-mismatch"),
            ("get", {"id": "alpha/same"}, "invalid-scope"),
            ("get", {"id": "../same"}, "invalid-scope"),
            ("get", {"id": "same\n"}, "invalid-scope"),
            ("get", {"id": "unknown"}, "not-found"),
            ("create", {"id": "same", "space": "sibling"}, "already-exists"),
            ("create", {"id": "other", "machine": "alpha"}, "invalid-request"),
            ("create", {"id": "other", "folder": "../controller"}, "invalid-request"),
            ("session", {"id": "same", "terminal": "alpha/t1"}, "invalid-scope"),
            ("session", {"id": "same", "pane": "beta/p1"}, "invalid-scope"),
            ("session", {"id": "same", "started": False}, "invalid-request"),
            ("session", {"id": "same", "approval": "disabled"}, "invalid-request"),
            ("session", {"id": "same", "sandbox": "danger-full-access"}, "invalid-request"),
            ("session", {"id": "same", "settings": {"mode": "rules"}}, "invalid-request"),
            ("rename", {"id": "same", "name": " "}, "invalid-title"),
            ("status", {"id": "same", "status": "not-a-status"}, "invalid-request"),
            ("status", {"id": "same"}, "invalid-request"),
        ]
        for op, fields, error in cases:
            with self.subTest(op=op, fields=fields):
                self.assertEqual(self.call("alpha", op, **fields)["error"]["code"], error)
                self.assertEqual(self.path("alpha").read_bytes(), before)
        self.assertEqual(self.call("alpha", "list", version=2)["error"]["code"], "unsupported")

    def test_owner_and_space_missing_are_not_empty_and_owner_rechecked_under_lock(self):
        core = self.homes["here"] / ".local/state/herdr-core/default"
        (core / "docs.json").unlink()
        self.assertEqual(self.call("here", "list")["error"]["code"], "space-unavailable")
        self.assertEqual(self.call("here", "create", id="same")["error"]["code"], "space-unavailable")
        self.assertFalse(self.path("here").exists())
        (core / "core.json").unlink()
        self.assertEqual(self.call("here", "capabilities")["error"]["code"], "owner-unavailable")
        with mock.patch.dict(os.environ, self.env("here")), mock.patch.object(F, "owner_id", side_effect=["core-here", "core-replaced"]):
            with self.assertRaisesRegex(F.CatalogError, "expected owner core"):
                F.catalog(self.request("here", "create", id="same"))
        self.assertFalse(self.path("here").exists())

    def test_oversize_and_remote_self_install_are_refused_before_writing(self):
        self.assertEqual(self.call("here", "create", id="same", context="x" * 96_000)["error"]["code"], "invalid-request")
        r = subprocess.run([sys.executable, str(ENTRY), "--on", "alpha", "feature-catalog",
                            json.dumps(self.request("alpha", "list"))], capture_output=True, text=True, env=self.env("here"))
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("not herdr-task --on", r.stderr)
        self.assertFalse(self.app("here").exists())

    def test_duplicate_and_disjoint_concurrent_writes(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            answers = list(pool.map(lambda _: self.call("here", "create", id="same"), range(12)))
            self.assertEqual(sum("feature" in r for r in answers), 1)
            self.assertEqual([r["error"]["code"] for r in answers if "error" in r], ["already-exists"] * 11)
            updates = [("rename", {"name": "Manual"}), ("status", {"status": "completed"}),
                       ("session", {"session": "logical-id", "started": True}),
                       ("session", {"terminal": "t1", "pane": "p1", "tab": "tab1"})]
            answers = list(pool.map(lambda u: self.call("here", u[0], id="same", **u[1]), updates))
            self.assertTrue(all("feature" in r for r in answers))
        row = self.call("here", "get", id="same")["feature"]
        self.assertEqual((row["name"], row["status"], row["session"], row["terminal"], row["pane"], row["tab"], row["started"]),
                         ("Manual", "completed", "logical-id", "t1", "p1", "tab1", True))
        self.assertEqual(len(self.call("here", "list")["features"]), 1)
        print("Twelve simultaneous creates: one row, eleven explicit duplicate conflicts; four concurrent patches retained.")

    def test_legacy_store_compatibility_and_misplaced_rows(self):
        old = {"id": "old-id", "space": "space", "name": "Old", "settings": {"agent": "claude"},
               "session": "old-session", "created": 5, "status": "active"}
        misplaced = {"id": "misplaced", "space": "alpha/space", "name": "Not relocated", "started": False}
        data = self.path("here")
        data.parent.mkdir(parents=True)
        data.write_text(json.dumps({"old-id": old, "misplaced": misplaced}))
        self.assertEqual(self.call("here", "get", id="old-id")["feature"], old)
        self.assertEqual(self.call("here", "list")["features"], [old])
        self.assertEqual(self.call("here", "get", id="misplaced")["error"]["code"], "misplaced")
        code, out = self.legacy("here", "features", {})
        self.assertEqual(code, 0)
        self.assertEqual(out["misplaced"], [{"id": "misplaced", "space": "alpha/space", "name": "Not relocated"}])
        self.assertTrue(next(r for r in out["features"] if r["id"] == "misplaced")["misplaced"])
        for command in ("feature-get", "feature-update", "feature-name"):
            self.assertNotEqual(self.legacy("here", command, {"id": "misplaced", "name": "wrong"})[0], 0)
        self.assertEqual(self.legacy("here", "feature-update", {"id": "old-id", "name": "New"})[0], 0)
        old_after = self.call("here", "get", id="old-id")["feature"]
        self.assertNotIn("started", old_after)
        self.assertEqual(old_after["session"], "old-session")
        self.assertEqual(old_after["name"], "New")
        self.assertEqual(json.loads(data.read_text())["misplaced"], misplaced)
        self.assertFalse(self.path("alpha").exists())

    def test_corrupt_records_are_not_replaced_with_empty(self):
        p = self.path("here")
        p.parent.mkdir(parents=True)
        for contents in ("{broken", '{"mismatch":{"id":"other","space":"space"}}',
                         '{"same":{"id":"same","space":"space"},"same":{"id":"same","space":"sibling"}}'):
            p.write_text(contents)
            self.assertEqual(self.call("here", "list")["error"]["code"], "invalid-store")
            self.assertEqual(self.call("here", "create", id="same")["error"]["code"], "invalid-store")
            self.assertEqual(p.read_text(), contents)

    def test_self_title_actual_owner_and_manual_precedence(self):
        self.call("here", "create", id="same", autoName=True)
        self.call("here", "create", id="sibling-id", space="sibling", autoName=True)
        metadata = {"state": "live", "address": "t1", "labels": {
            "herdr.role": "feature", "herdr.feature": "same", "herdr.coordinator.space": "space"}}
        with mock.patch.dict(os.environ, {**self.env("here"), "HC_TERMINAL_ID": "t1"}), \
             mock.patch.object(base, "not_real", return_value=None), mock.patch.object(approvals, "hc_get", return_value=metadata):
            for p in ({"id": "sibling-id", "space": "sibling", "name": "Wrong"},
                      {"id": "same", "space": "sibling", "name": "Wrong"},
                      {"id": "same", "space": "space", "name": "Wrong", "status": "completed"}):
                with self.assertRaises(F.CatalogError):
                    F.self_name(p)
            payload = {"id": "same", "space": "space", "name": "Automatic"}
            self.assertEqual(F.self_name(payload)["feature"]["name"], "Automatic")
            self.assertEqual(self.call("here", "rename", id="same", name="Manual title")["feature"]["name"], "Manual title")
            self.assertEqual(F.self_name({**payload, "name": "Late auto"})["feature"]["name"], "Manual title")
            metadata["labels"]["herdr.task"] = "worker"
            with self.assertRaises(F.CatalogError):
                F.self_name(payload)
        # A legacy automatic title also cannot overwrite the strict manual rename.
        self.assertEqual(self.legacy("here", "feature-name", {"id": "same", "name": "Late legacy"})[1]["name"], "Manual title")
        print("Manual title survived late new-helper and legacy automatic titles.")

    def test_concurrent_legacy_auto_title_and_scoped_manual_rename(self):
        self.call("here", "create", id="same", autoName=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            automatic = pool.submit(self.legacy, "here", "feature-name", {"id": "same", "name": "Auto"})
            manual = pool.submit(self.call, "here", "rename", id="same", name="Manual")
            self.assertEqual(automatic.result()[0], 0)
            self.assertEqual(manual.result()["feature"]["name"], "Manual")
        row = self.call("here", "get", id="same")["feature"]
        self.assertEqual(row["name"], "Manual")
        self.assertFalse(row["autoName"])

    def test_capability_is_explicit_and_does_not_launch_or_install(self):
        r = self.call("alpha", "capabilities")
        self.assertEqual(r["capabilities"], {"catalog": 1, "featureTemplatePresent": False,
                                              "approvalHelperPresent": False, "remoteLaunch": False, "nativeFreshStart": 1, "nativeSession": 1, "nativeTasks": 1, "webIntent": 1, "managedAdmission": 1})
        self.assertFalse(self.app("alpha").exists())
        # Even with a template the helper cannot authorize launch yet.
        p = self.homes["alpha"] / ".config/herdr-core/templates/feature.md"
        p.parent.mkdir(parents=True)
        p.write_text("synthetic")
        r = self.call("alpha", "capabilities")
        self.assertTrue(r["capabilities"]["featureTemplatePresent"])
        self.assertFalse(r["capabilities"]["remoteLaunch"])


if __name__ == "__main__":
    unittest.main()
