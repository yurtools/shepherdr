"""The real sync sender and receiving Python on scratch machines, with an hc stdin limit.

Only lengths, hashes and operation names are recorded; no helper or template bytes are logged.
"""
import home_guard  # noqa: F401 (first: no real home or core)
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(home_guard.ROOT, "mods", "tasks", "bin"))
from herdr_task import base, layout, machines

# Enforce the actual reported 8 MB limit conservatively (also below 8 MiB).
LIMIT = 8_000_000
VIEWER_BYTES = 8_878_040
REAL_RUN = subprocess.run


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Sync(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="shep-sync-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.local = self.root / "local"
        self.homes = {n: self.root / n for n in ("alpha", "beta")}
        self.links = {n: "connected" for n in self.homes}
        for h in (self.local, *self.homes.values()):
            h.mkdir()
            (h / "tmp").mkdir()
        self.calls = []
        self.inject = None
        self.after = None
        self.allow_migration = False
        self.store = self.local / "tasks"
        self.hold = self.local / "sync-hold"
        self.where = layout.Where(home=str(self.local), env={}, mac=False)
        # Only the isolated fake transport can be reached; the real remote script is
        # run as Python in a scratch home with no hc, live environment, or network.
        for key, val in {
            "HOME": str(self.local), "APP_HOME": str(self.local / "app"),
            "STORE": str(self.store), "MACHINES": str(self.store / ".machines.json"),
            "WHERE": self.where, "PACKAGE": str(self.local / "no-package"),
            "ENTRY": str(self.local / ".local/bin/herdr-task"),
            "guard": self.guard, "hc_json": self.hc_json,
            "secrets_main_here": lambda: False,
            "sync_held": lambda: "test sync hold" if self.hold.exists() else None,
            "bundle": lambda: (self.local / ".local/bin/herdr-task").read_bytes(),
        }.items():
            self.patch(machines, key, val)
        self.patch(machines.subprocess, "run", self.hc)
        program = b"#!/usr/bin/env python3\nprint('scratch helper')\n"
        self.write(self.local, ".local/bin/herdr-task", program)
        self.write(self.local, ".local/bin/herdr-secret", program)
        self.write(self.local, ".local/bin/herdr-browser", program)
        self.write(self.local, "artifact/bin/herdr-artifact", program)
        (self.local / ".local/bin/herdr-artifact").symlink_to(self.local / "artifact/bin/herdr-artifact")
        for rel in ("artifact/ARTIFACTS.md", "artifact/markup.js",
                    "app/mods/chat/ask-hook.sh", "app/mods/chat/ask-end.py",
                    "app/mods/chat/approval-policy.py"):
            self.write(self.local, rel, b"synthetic helper")
        for role in machines.ROLES:
            self.write(self.local, f".config/herdr-core/templates/{role}.md", b"synthetic role")
        self.write(self.local, "artifact/viewer.html", b"v" * VIEWER_BYTES)

    def patch(self, obj, key, val):
        p = mock.patch.object(obj, key, val)
        p.start()
        self.addCleanup(p.stop)

    @staticmethod
    def write(home, rel, data):
        p = home / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    def guard(self, args):
        self.assertEqual(args, ["hc"])

    def hc_json(self, *args):
        if args == ("server", "status"):
            return {"core": {"name": "sender"}}
        self.assertEqual(args, ("machine", "ls"))
        return {"machines": [{"name": n, "state": s} for n, s in self.links.items()]}

    def hc(self, argv, **kwargs):
        self.assertEqual(argv[:3], ["hc", "exec", "--on"])
        name = argv[3]
        self.assertIn(name, self.homes)
        self.assertEqual(argv[4:6], ["--stdin", "--timeout"])
        self.assertEqual(argv[7:10], ["--", "python3", "-c"])
        self.assertEqual(len(argv), 11)
        wire = kwargs["input"]
        if isinstance(wire, str):
            wire = wire.encode("utf-8")
        payload = json.loads(wire)
        op = payload.get("op")
        self.calls.append((name, op, len(wire)))
        if len(wire) > LIMIT:
            return subprocess.CompletedProcess(argv, 1, "", "hc: invalid_params: at most 8 MB piped in")
        if self.inject:
            r = self.inject(name, payload)
            if r is not None:
                return r
        home = self.homes[name]
        env = {"HOME": str(home), "TMPDIR": str(home / "tmp"), "PATH": os.environ["PATH"]}
        if not self.allow_migration:
            env["SHEPHERDR_NO_MIGRATE"] = "1"
        r = REAL_RUN([sys.executable, "-c", argv[-1]], input=wire.decode("utf-8"),
                     capture_output=True, text=True, timeout=30, env=env)
        if self.after:
            r = self.after(name, payload, r)
        return r

    def stamp(self, name):
        p = Path(layout.Where(home=str(self.homes[name]), env={}, mac=False).path("tools"))
        return json.loads(p.read_text()) if p.exists() else {}

    def assert_complete(self, name, manifest):
        home = self.homes[name]
        hashes = {f["path"]: digest((home / f["path"]).read_bytes()) for f in manifest["files"]}
        self.assertEqual(hashes, {f["path"]: f["sha"] for f in manifest["files"]})
        self.assertEqual(self.stamp(name)["version"], manifest["version"])
        self.assertEqual(self.stamp(name)["files"],
                         {f["path"]: {"sha": f["sha"], "at": f["at"]} for f in manifest["files"]})
        for f in manifest["files"]:
            self.assertEqual((home / f["path"]).stat().st_mode & 0o777, f["mode"])
        for link in manifest["links"]:
            p = home / link["path"]
            self.assertTrue(p.is_symlink())
            self.assertEqual(p.resolve(), home / link["target"])
        return hashes

    def sync(self, name="alpha", op="install"):
        return machines.sync([name], op=op)["machines"][0]

    def stages(self, name="alpha"):
        return list((self.homes[name] / "tmp").glob("shepherdr-sync-*"))

    @staticmethod
    def rejection(message="hc: invalid_params: at most 8 MB piped in"):
        return subprocess.CompletedProcess([], 1, "", message)

    def test_fresh_full_bundle_larger_than_transport(self):
        m = machines.manifest()
        r = machines.sync(["alpha"])["machines"][0]
        largest = max(n for _, _, n in self.calls)
        print(f"fresh bundle: state={r['state']}; largest stdin={largest:,} bytes; "
              f"ceiling={LIMIT:,} bytes; viewer={VIEWER_BYTES:,} bytes")
        self.assertEqual(r["state"], "current", r["details"])
        self.assertLessEqual(largest, LIMIT)
        hashes = self.assert_complete("alpha", m)
        print(f"verified {len(hashes)} final SHA-256 hashes and modes; "
              f"viewer SHA-256={hashes[machines.ARTIFACT_HOME + '/viewer.html']}")
        self.assertEqual(set(r["changed"]), set(hashes) | {l["path"] for l in m["links"]})
        self.assertEqual({n for n, _, _ in self.calls}, {"alpha"})
        self.assertFalse((self.homes["beta"] / ".local").exists())
        self.calls.clear()
        self.assertEqual(machines.sync(["alpha"], op="check")["machines"][0]["state"], "current")
        self.assertEqual(machines.sync(["alpha"])["machines"][0]["changed"], [])
        self.assertEqual([op for _, op, _ in self.calls], ["check", "check"])
        self.assertEqual(self.stages(), [])
        for file, mark in ((".local/bin/herdr-task", self.store),
                           (machines.ARTIFACT_HOME + "/bin/herdr-artifact", Path(self.where.path("artifacts")))):
            f = next(f for f in m["files"] if f["path"] == file)
            self.assertEqual((mark / ".remote/alpha").read_text(), hashlib.sha1(f["data"]).hexdigest())
            self.assertFalse((mark / ".remote/beta").exists())

    def test_base64_overhead_and_aggregate_size(self):
        # Even though each file is below the cap, the old base64 JSON
        # is over it: first one expanded file, then multiple medium files.
        for name, sizes in (("alpha", (6_400_001, 0)), ("beta", (3_200_000, 3_200_000))):
            with self.subTest(name=name):
                for rel, size in zip(("artifact/viewer.html", "artifact/markup.js"), sizes):
                    self.write(self.local, rel, b"b" * size)
                m = machines.manifest()
                self.assertLess(max(len(f["data"]) for f in m["files"]), LIMIT)
                self.assertGreater(sum(4 * ((len(f["data"]) + 2) // 3) for f in m["files"]), LIMIT)
                self.calls.clear()
                r = self.sync(name)
                self.assertEqual(r["state"], "current", r["details"])
                self.assertLessEqual(max(n for _, _, n in self.calls), LIMIT)
                self.assert_complete(name, m)

    def test_exact_serialized_stdin_limit(self):
        # JSON escaping counts too; exactly the boundary is allowed, one
        # more byte is refused locally without trying hc.
        script = 'import sys; sys.stdin.read(); print("{}")'
        payload = {"op": "boundary", "data": "é"}
        overhead = len(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        payload["data"] += "x" * (LIMIT - overhead)
        self.assertEqual(machines._remote_python("alpha", script, payload), {})
        self.assertEqual(self.calls, [("alpha", "boundary", LIMIT)])
        payload["data"] += "x"
        with self.assertRaisesRegex(base.Fail, "8000001 bytes"):
            machines._remote_python("alpha", script, payload)
        self.assertEqual(len(self.calls), 1)

    def test_lost_chunk_reply_and_discard_retry(self):
        # The second large-file chunk was written, but hc lost the answer.
        # The discard fails too; the next attempt never uses that directory.
        def lost(name, payload, r):
            if payload["op"] == "chunk" and payload["offset"] > 0:
                self.assertEqual(r.returncode, 0)
                return self.rejection("hc: connection lost during transfer")
            return r

        self.after = lost
        self.inject = lambda name, p: self.rejection("hc: unavailable") if p["op"] == "discard" else None
        r = self.sync()
        self.assertEqual(r["state"], "failed", r)
        self.assertIn("transfer viewer.html", r["details"][0])
        self.assertIn("connection lost", r["details"][0])
        self.assertFalse((self.homes["alpha"] / ".local").exists())
        self.assertEqual(self.stamp("alpha"), {})
        abandoned = self.stages()
        self.assertEqual(len(abandoned), 1)
        self.assertEqual(self.sync(op="check")["state"], "drift")
        self.inject = self.after = None
        self.calls.clear()
        m = machines.manifest()
        r = self.sync()
        self.assertEqual(r["state"], "current", r)
        self.assert_complete("alpha", m)
        self.assertEqual(self.stages(), abandoned)
        self.assertLessEqual(max(n for _, _, n in self.calls), LIMIT)

    def test_corrupted_stage_does_not_install_any_file(self):
        def corrupt(name, payload, r):
            if payload["op"] == "chunk" and payload["offset"] > 0:
                p = self.stages(name)[0] / str(payload["file"])
                with p.open("r+b") as f:
                    f.seek(-1, os.SEEK_END)
                    f.write(b"!")
            return r

        self.after = corrupt
        r = self.sync()
        self.assertEqual(r["state"], "failed", r)
        self.assertIn("staged file hash mismatch", r["details"][0])
        self.assertEqual(self.stamp("alpha"), {})
        self.assertFalse((self.homes["alpha"] / ".local").exists())
        self.assertEqual(self.stages(), [])
        self.after = None
        self.assertEqual(self.sync()["state"], "current")
        self.assert_complete("alpha", machines.manifest())

    def test_lost_install_reply_repairs_local_markers_without_copying(self):
        def lost(name, payload, r):
            if payload["op"] == "install":
                self.assertEqual(r.returncode, 0)
                return self.rejection("hc: connection lost after install")
            return r

        self.after = lost
        m = machines.manifest()
        self.assertEqual(self.sync()["state"], "failed")
        self.assert_complete("alpha", m)
        mark = self.store / ".remote/alpha"
        self.assertFalse(mark.exists())
        self.after = None
        self.calls.clear()
        self.assertEqual(self.sync(op="check")["state"], "current")
        self.assertFalse(mark.exists())
        self.assertEqual(self.sync()["changed"], [])
        self.assertEqual([op for _, op, _ in self.calls], ["check", "check"])
        f = next(f for f in m["files"] if f["path"] == ".local/bin/herdr-task")
        self.assertEqual(mark.read_text(), hashlib.sha1(f["data"]).hexdigest())

    def test_repair_partial_and_preserve_newer_custom_own_copies(self):
        self.assertEqual(self.sync()["state"], "current")
        home = self.homes["alpha"]
        original = self.stamp("alpha")
        paths = {f["path"]: f for f in machines.manifest()["files"]}
        role = ".config/herdr-core/templates/assistant.md"
        browser = ".local/bin/herdr-browser"
        secret = ".local/bin/herdr-secret"
        viewer = machines.ARTIFACT_HOME + "/viewer.html"
        self.write(home, role, b"own role")
        self.write(home, browser, b"newer browser")
        original["files"][browser] = {"sha": digest(b"newer browser"), "at": paths[browser]["at"] + 100_000}
        (home / machines.STAMP).write_text(json.dumps(original))
        (home / secret).unlink()
        self.write(self.local, "artifact/viewer.html", b"updated viewer")
        # Own artifact link goes to a different copy, not the synced helper.
        link = home / ".local/bin/herdr-artifact"
        link.unlink()
        own = home / "own-artifact"
        own.touch()
        link.symlink_to(own)
        check = self.sync(op="check")
        self.assertEqual(check["state"], "drift")
        for reason in ("changed there", "newer there", "missing", "behind"):
            self.assertTrue(any(reason in d for d in check["details"]), check)
        staged = []

        def record(name, payload, r):
            if payload["op"] == "install":
                staged.extend(f["path"] for f in payload["files"] if "staged" in f)
            return r

        self.after = record
        r = self.sync()
        self.assertEqual(r["state"], "drift", r)
        self.assertEqual(set(staged), {secret, viewer})
        self.assertEqual(set(r["changed"]), {secret, viewer})
        self.assertEqual(digest((home / role).read_bytes()), digest(b"own role"))
        self.assertEqual(digest((home / browser).read_bytes()), digest(b"newer browser"))
        self.assertEqual(link.resolve(), own)
        self.assertEqual(digest((home / secret).read_bytes()), paths[secret]["sha"])
        self.assertEqual(digest((home / viewer).read_bytes()), digest(b"updated viewer"))
        stamp = self.stamp("alpha")
        self.assertEqual(stamp["version"], original["version"], "only the last complete version is recorded")
        self.assertEqual(stamp["files"][viewer]["sha"], digest(b"updated viewer"))
        self.assertEqual(stamp["files"][browser], original["files"][browser])
        self.assertNotEqual(machines._load_state()["machines"]["alpha"].get("synced"), machines.manifest()["version"])

    def test_link_only_and_source_no_copy(self):
        self.assertEqual(self.sync()["state"], "current")
        link = self.homes["alpha"] / ".local/bin/herdr-artifact"
        link.unlink()
        self.calls.clear()
        r = self.sync()
        self.assertEqual(r["state"], "current")
        self.assertEqual([op for _, op, _ in self.calls], ["check", "install"])
        self.assertEqual(r["changed"], [".local/bin/herdr-artifact"])
        self.assert_complete("alpha", machines.manifest())
        home = self.homes["beta"]
        (home / ".config/herdr-app/mods/tasks/bin/herdr_task").mkdir(parents=True)
        self.write(home, machines.ARTIFACT_HOME + "/bin/herdr-artifact", b"source copy")
        self.calls.clear()
        self.assertEqual(self.sync("beta")["state"], "source")
        self.assertEqual(self.calls[0][:2], ("beta", "check"))
        self.assertEqual(len(self.calls), 1)
        self.assertFalse((home / ".local/bin/herdr-artifact").exists())
        self.assertEqual(self.stamp("beta"), {})

    def test_recheck_protection_before_install(self):
        role = ".config/herdr-core/templates/assistant.md"

        def change_after_check(name, payload, r):
            if payload["op"] == "check":
                self.write(self.homes[name], role, b"edited while transferring")
            return r

        self.after = change_after_check
        r = self.sync()
        self.assertEqual(r["state"], "drift", r)
        self.assertIn("assistant.md: changed there", r["details"])
        self.assertEqual(digest((self.homes["alpha"] / role).read_bytes()), digest(b"edited while transferring"))
        self.assertIsNone(self.stamp("alpha")["version"])

    def test_partial_install_failed_helper_test_can_be_retried(self):
        rel = ".local/bin/herdr-task"
        self.write(self.local, rel, b"raise SystemExit(9)\n")
        r = self.sync()
        self.assertEqual(r["state"], "failed", r)
        self.assertTrue(any("its test failed" in d for d in r["details"]), r)
        self.assertFalse((self.homes["alpha"] / rel).exists())
        self.assertIsNone(self.stamp("alpha")["version"])
        self.assertEqual(self.sync(op="check")["state"], "drift")
        self.write(self.local, rel, b"print('fixed synthetic helper')\n")
        self.calls.clear()
        self.assertEqual(self.sync()["changed"], [rel])
        self.assertEqual([op for _, op, _ in self.calls].count("chunk"), 1)
        self.assert_complete("alpha", machines.manifest())

    def test_two_targets_failure_isolated_and_hold(self):
        def reject_beta(name, payload):
            if name == "beta" and payload["op"] == "chunk":
                return self.rejection()

        self.inject = reject_beta
        rows = machines.sync()["machines"]
        self.assertEqual({r["machine"]: r["state"] for r in rows}, {"alpha": "current", "beta": "failed"})
        self.assert_complete("alpha", machines.manifest())
        self.assertFalse((self.homes["beta"] / ".local").exists())
        self.assertEqual(self.stages("beta"), [])
        state = machines._load_state()["machines"]
        self.assertEqual(state["alpha"]["synced"], machines.manifest()["version"])
        self.assertNotIn("synced", state["beta"])
        self.hold.touch()
        self.calls.clear()
        self.assertEqual(self.sync("beta")["state"], "held")
        self.assertEqual(self.calls, [])
        self.assertEqual(self.sync("beta", op="check")["state"], "drift")
        self.assertEqual([c[:2] for c in self.calls], [("beta", "check")])
        self.hold.unlink()
        self.inject = None
        self.calls.clear()
        self.assertEqual(self.sync("beta")["state"], "current")
        self.assertEqual({n for n, _, _ in self.calls}, {"beta"})
        self.assert_complete("beta", machines.manifest())

    def test_hold_arrives_while_staging(self):
        def hold(name, payload, r):
            if payload["op"] == "chunk":
                self.hold.touch()
            return r

        self.after = hold
        self.assertEqual(self.sync()["state"], "held")
        self.assertNotIn("install", [op for _, op, _ in self.calls])
        self.assertEqual([op for _, op, _ in self.calls].count("chunk"), 1)
        self.assertEqual(self.stages(), [])
        self.assertFalse((self.homes["alpha"] / ".local").exists())

    def test_failure_status_distinguishes_connected_and_disconnected(self):
        for error, detail in (
                (self.rejection(), "invalid_params"),
                (subprocess.CompletedProcess([], 1, "", "python3: command not found"), "command not found"),
                (subprocess.CompletedProcess([], 0, "not JSON", ""), "unreadable answer"),
                (subprocess.CompletedProcess([], 0, '{"files":{},"links":{},"stamp":{}}', ""), "incomplete sync answer")):
            with self.subTest(detail=detail):
                self.inject = lambda name, p: error
                r = self.sync()
                self.assertEqual(r["state"], "failed", r)
                self.assertIn(detail, r["details"][0])

        def timeout(name, payload):
            raise subprocess.TimeoutExpired("fake hc", 60)

        self.inject = timeout
        r = self.sync()
        self.assertEqual(r["state"], "failed")
        self.assertIn("timed out", r["details"][0])

        def disconnect(name, payload):
            self.links[name] = "disconnected"
            return self.rejection("hc: unavailable: connection closed")

        self.inject = disconnect
        r = self.sync()
        self.assertEqual(r["state"], "unreachable")
        self.assertIn("connection closed", r["details"][0])
        self.assertIn("herdr-core link disconnected", r["details"])
        self.calls.clear()
        self.assertEqual(self.sync()["state"], "unreachable")
        self.assertEqual(self.calls, [])

    def test_real_task_zipapp_self_test_and_stamp(self):
        # The actual branch's bundle is a Python zipapp, not just a shell
        # script. Its --version runs in the guarded scratch destination.
        self.write(self.local, ".local/bin/herdr-task", base.bundle())
        self.allow_migration = True
        viewer = Path(home_guard.ROOT) / "web/dist/artifact-viewer.html"
        if viewer.is_file():
            self.write(self.local, "artifact/viewer.html", viewer.read_bytes())
        m = machines.manifest()
        r = self.sync()
        self.assertEqual(r["state"], "current", r["details"])
        self.assert_complete("alpha", m)
        # The helper's actual self-test does the fresh-home layout move.
        self.assertTrue((self.homes["alpha"] / ".local/share/shepherdr/LAYOUT").is_file())
        self.assertEqual(self.stamp("alpha")["version"], m["version"])

    def test_feature_bundle_on_helper_only_target_and_transitive_sync(self):
        # Real zipapp and real protected template; the receiving machines have no
        # desktop install. The fake hc above executes INSTALL in their own homes.
        self.write(self.local, ".local/bin/herdr-task", base.bundle())
        self.write(self.local, ".config/herdr-core/templates/feature.md",
                   (Path(home_guard.ROOT) / "templates/feature.md").read_bytes())
        guide = f"{machines.TOOLING_DIRECTORY}/SKILL.md"
        self.write(self.local, guide, b"Built-in guide")
        viewer = Path(home_guard.ROOT) / "web/dist/artifact-viewer.html"
        if viewer.is_file():
            self.write(self.local, "artifact/viewer.html", viewer.read_bytes())
        self.allow_migration = True

        def catalog(target, op, **fields):
            home = self.homes[target]
            wire = {"version": 1, "owner": f"core-{target}", "space": "same-space", "op": op, **fields}
            r = REAL_RUN([sys.executable, str(home / ".local/bin/herdr-task"), "feature-catalog", json.dumps(wire)],
                         capture_output=True, text=True, timeout=10,
                         env={"HOME": str(home), "PATH": os.environ["PATH"], "TMPDIR": str(home / "tmp")})
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            return json.loads(r.stdout)

        for name, home in self.homes.items():
            self.write(home, ".local/state/herdr-core/default/core.json", json.dumps({"id": f"core-{name}"}).encode())
            self.write(home, ".local/state/herdr-core/default/docs.json", json.dumps(
                {"herdr-app": {"value": {"spaces": [{"id": "same-space"}]}}}).encode())

        self.assertEqual(self.sync("alpha")["state"], "current")
        self.assert_complete("alpha", machines.manifest())
        self.assertEqual((self.homes["alpha"] / guide).read_bytes(), b"Built-in guide")
        self.assertEqual(catalog("alpha", "capabilities")["capabilities"], {
            "catalog": 1, "featureTemplatePresent": True, "approvalHelperPresent": True, "remoteLaunch": False, "nativeFreshStart": 1, "nativeSession": 1, "nativeTasks": 1, "webIntent": 1, "managedAdmission": 1})
        self.assertEqual(catalog("alpha", "create", id="same-id", name="Only alpha")["feature"]["name"], "Only alpha")
        self.assertFalse((self.homes["alpha"] / ".config/herdr-app/mods").exists())
        # A helper-only sender passes along the *installed* bundle and template
        # from its stamp, not the controller's source or Feature data.
        alpha = self.homes["alpha"]
        entry = alpha / ".local/bin/herdr-task"
        where = layout.Where(home=str(alpha), env={}, mac=False)
        with mock.patch.multiple(machines, HOME=str(alpha), APP_HOME=str(alpha / ".config/herdr-app"),
                                 ENTRY=str(entry), PACKAGE=str(entry / "herdr_task"),
                                 STORE=where.path("tasks"), MACHINES=str(Path(where.path("tasks")) / ".machines.json"),
                                 WHERE=where, bundle=entry.read_bytes):
            m = machines.manifest()
            role = next(f for f in m["files"] if f["path"].endswith("/feature.md"))
            self.assertTrue(role["protect"])
            self.assertEqual(role["at"], self.stamp("alpha")["files"][role["path"]]["at"])
            synced_guide = next(f for f in m["files"] if f["path"] == guide)
            self.assertEqual(synced_guide["data"], b"Built-in guide")
            self.assertEqual(self.sync("beta")["state"], "current")
            self.assert_complete("beta", m)
            self.assertEqual(catalog("beta", "capabilities")["capabilities"]["catalog"], 1)
            self.assertTrue(catalog("beta", "capabilities")["capabilities"]["featureTemplatePresent"])
            self.assertFalse((self.homes["beta"] / ".config/herdr-app/mods").exists())
            self.assertEqual(catalog("beta", "list")["features"], [])
            self.assertEqual(catalog("beta", "create", id="same-id", name="Only beta")["feature"]["name"], "Only beta")
            self.assertEqual(catalog("alpha", "get", id="same-id")["feature"]["name"], "Only alpha")
            self.write(self.homes["beta"], role["path"], b"locally customized Feature template")
            self.write(self.homes["beta"], guide, b"locally customized Shepherdr guide")
            self.assertEqual(self.sync("beta")["state"], "drift")
            self.assertEqual((self.homes["beta"] / role["path"]).read_bytes(), b"locally customized Feature template")
            self.assertEqual((self.homes["beta"] / guide).read_bytes(), b"locally customized Shepherdr guide")
            self.assertEqual(catalog("beta", "get", id="same-id")["feature"]["name"], "Only beta")
        largest = max(n for _, _, n in self.calls)
        self.assertLessEqual(largest, LIMIT)
        self.assertEqual({name for name, _, _ in self.calls}, {"alpha", "beta"})
        print(f"Feature helper-only alpha → beta: real bundle and protected template; independent catalogs; largest stdin={largest:,} / {LIMIT:,} bytes.")

    def test_missing_stamp_repaired_without_retransmitting(self):
        m = machines.manifest()
        self.assertEqual(self.sync()["state"], "current")
        home = self.homes["alpha"]
        before = {f["path"]: (home / f["path"]).stat().st_ino for f in m["files"]}
        (home / machines.STAMP).unlink()
        self.calls.clear()
        r = self.sync()
        self.assertEqual(r["state"], "current", r["details"])
        self.assertEqual(r["changed"], [])
        self.assertEqual([op for _, op, _ in self.calls], ["check", "install"])
        self.assertEqual({f["path"]: (home / f["path"]).stat().st_ino for f in m["files"]}, before)
        self.assert_complete("alpha", m)


if __name__ == "__main__":
    unittest.main()
